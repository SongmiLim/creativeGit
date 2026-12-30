// Version control: projects, commits, branches and HEAD. Knows nothing about AI.
//
// History rule: commits are only ever added. No code path updates or deletes one.
import type { RepoState } from "../types";
import { type Decoder, prepareAsset, saveAsset } from "./assets";
import { AppError, type BranchRow, type CommitRow, type Database, newId, notFound, now, type ProjectRow, type Tx } from "./db";

const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/;
const MAX_MESSAGE = 200;

export async function getProject(tx: Tx, id: string): Promise<ProjectRow> {
  const project = await tx.objectStore("projects").get(id);
  if (!project || project.archived) throw notFound("Project");
  return project;
}

export async function getCommit(tx: Tx, projectId: string, id: string): Promise<CommitRow> {
  const commit = await tx.objectStore("commits").get(id);
  if (commit?.projectId !== projectId) throw notFound("Commit");
  return commit;
}

export async function getBranch(tx: Tx, projectId: string, name: string): Promise<BranchRow> {
  const branch = await tx.objectStore("branches").get([projectId, name.toLowerCase()]);
  if (!branch || branch.archived) throw notFound(`Branch ${name}`);
  return branch;
}

export async function headCommitId(tx: Tx, project: ProjectRow): Promise<string | null> {
  return project.headCommit ?? (await getBranch(tx, project.id, project.headBranch!)).commitId;
}

export async function setHead(tx: Tx, projectId: string, head: { branch: string } | { commit: string }): Promise<void> {
  const project = await getProject(tx, projectId);
  await tx.objectStore("projects").put({
    ...project,
    headBranch: "branch" in head ? head.branch : null,
    headCommit: "commit" in head ? head.commit : null,
  });
}

export async function addBranch(tx: Tx, projectId: string, rawName: string, commitId: string | null): Promise<string> {
  const name = rawName.trim();
  if (!BRANCH_NAME.test(name)) {
    throw new AppError("bad_branch_name", "Branch names use letters, digits, - _ . / and start with a letter or digit (40 max).");
  }
  const key = name.toLowerCase();
  const existing = await tx.objectStore("branches").get([projectId, key]);
  if (existing) {
    throw new AppError("branch_exists", `${existing.archived ? "An archived branch" : "A branch"} named ${existing.name} already exists.`);
  }
  await tx.objectStore("branches").add({ projectId, key, name, commitId, createdAt: now() });
  return name;
}

/** Compare-and-swap, so a stale tab cannot overwrite newer work. */
export async function moveBranch(tx: Tx, projectId: string, name: string, expected: string | null, target: string): Promise<void> {
  const branch = await getBranch(tx, projectId, name);
  if (branch.commitId !== expected) {
    throw new AppError("branch_moved", `${name} has moved since you started. Reload, or save to a new branch.`);
  }
  await tx.objectStore("branches").put({ ...branch, commitId: target });
}

/** Adds an immutable commit. Parents must already exist, so cycles are impossible. */
export async function addCommit(
  tx: Tx,
  projectId: string,
  commit: { assetId: string; parents: string[]; message: string; mergeSessionId?: string; acceptedAttemptId?: string },
): Promise<string> {
  const message = commit.message.trim();
  if (!message) throw new AppError("message_required", "Add a commit message.");
  if (message.length > MAX_MESSAGE) throw new AppError("message_too_long", `Keep the message under ${MAX_MESSAGE} characters.`);
  for (const parent of commit.parents) await getCommit(tx, projectId, parent);
  const seq = (await tx.objectStore("commits").index("project").count(projectId)) + 1;
  const id = newId();
  await tx.objectStore("commits").add({
    id, seq, projectId, message, assetId: commit.assetId, parents: commit.parents, createdAt: now(),
    mergeSessionId: commit.mergeSessionId ?? null, acceptedAttemptId: commit.acceptedAttemptId ?? null,
  });
  return id;
}

export async function addProject(tx: Tx, name: string, isDemo = false): Promise<string> {
  const id = newId();
  await tx.objectStore("projects").add({
    id, name, isDemo, archived: false, headBranch: "main", headCommit: null, createdAt: now(),
  });
  await addBranch(tx, id, "main", null);
  return id;
}

/** The given commits and all their ancestors. */
function reachable(commits: CommitRow[], from: (string | null)[]): Set<string> {
  const parents = new Map(commits.map((c) => [c.id, c.parents]));
  const found = new Set<string>();
  const queue = from.filter((id) => id !== null);
  while (queue.length) {
    const id = queue.pop()!;
    if (found.has(id)) continue;
    found.add(id);
    queue.push(...(parents.get(id) ?? []));
  }
  return found;
}

export class Repository {
  constructor(private db: Database, private decode: Decoder) {}

  async projects() {
    const rows = await this.db.read((tx) => tx.objectStore("projects").getAll());
    return rows
      .filter((p) => !p.archived)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(({ id, name, isDemo }) => ({ id, name, isDemo }));
  }

  async createProject(rawName: string): Promise<RepoState> {
    const name = rawName.trim();
    if (!name || name.length > 80) throw new AppError("bad_project_name", "Enter a project name (80 characters maximum).");
    return this.state(await this.db.write((tx) => addProject(tx, name)));
  }

  /**
   * Everything the workspace screen needs, read from one snapshot. Commits that only archived
   * branches lead to are left out, unless `everything` is set.
   */
  state(projectId: string, everything = false): Promise<RepoState> {
    return this.db.read(async (tx) => {
      const project = await getProject(tx, projectId);
      const commits = await tx.objectStore("commits").index("project").getAll(projectId);
      const allBranches = (await tx.objectStore("branches").index("project").getAll(projectId))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name));
      const branches = allBranches.filter((b) => !b.archived);
      const head = await headCommitId(tx, project);
      const listed = reachable(commits, [head, ...(everything ? allBranches : branches).map((b) => b.commitId)]);
      const brief = ({ name, commitId }: BranchRow) => ({ name, commitId });
      const sessions = await tx.objectStore("sessions").index("project").getAll(projectId);
      const summaries = [];
      for (const s of sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
        const attemptCount = await tx.objectStore("attempts").index("session").count(s.id);
        // The text may have been edited after the accepted candidate was made.
        const accepted = s.mergedCommitId && s.selectedAttemptId ? await tx.objectStore("attempts").get(s.selectedAttemptId) : null;
        summaries.push({
          id: s.id, baseCommitId: s.baseCommitId, incomingCommitId: s.incomingCommitId, status: s.status,
          userIntent: accepted?.userIntent ?? s.userIntent, attemptCount,
        });
      }
      return {
        project: { id: project.id, name: project.name, isDemo: project.isDemo },
        head: { branch: project.headBranch, commitId: head },
        branches: branches.map(brief),
        archived: allBranches.filter((b) => b.archived).map(brief),
        commits: commits.filter((c) => listed.has(c.id)).sort((a, b) => a.seq - b.seq).map(({ projectId: _, seq: __, ...commit }) => commit),
        sessions: summaries,
      };
    });
  }

  async checkout(projectId: string, target: { branch: string } | { commitId: string }): Promise<RepoState> {
    await this.db.write(async (tx) => {
      if ("branch" in target) return setHead(tx, projectId, { branch: (await getBranch(tx, projectId, target.branch)).name });
      return setHead(tx, projectId, { commit: (await getCommit(tx, projectId, target.commitId)).id });
    });
    return this.state(projectId);
  }

  async createBranch(projectId: string, name: string, commitId: string, checkout: boolean): Promise<RepoState> {
    await this.db.write(async (tx) => {
      await getProject(tx, projectId);
      await getCommit(tx, projectId, commitId);
      const branch = await addBranch(tx, projectId, name, commitId);
      if (checkout) await setHead(tx, projectId, { branch });
    });
    return this.state(projectId);
  }

  /** Puts a branch away. Nothing is deleted, and `restoreBranch` brings it back as it was. */
  async archiveBranch(projectId: string, name: string): Promise<RepoState> {
    await this.db.write(async (tx) => {
      const project = await getProject(tx, projectId);
      const branch = await getBranch(tx, projectId, name);
      if (project.headBranch === branch.name) {
        throw new AppError("branch_checked_out", `${branch.name} is checked out. Check out another branch first.`);
      }
      await tx.objectStore("branches").put({ ...branch, archived: true });
    });
    return this.state(projectId);
  }

  async restoreBranch(projectId: string, name: string): Promise<RepoState> {
    await this.db.write(async (tx) => {
      await getProject(tx, projectId);
      const branch = await tx.objectStore("branches").get([projectId, name.toLowerCase()]);
      if (!branch) throw notFound(`Branch ${name}`);
      await tx.objectStore("branches").put({ ...branch, archived: false });
    });
    return this.state(projectId);
  }

  /**
   * Commits an image and checks out its branch. The caller always names the branch, so a detached
   * HEAD can never receive a commit silently. A new branch without `expectedTip` starts something
   * unrelated: its commit has no parent.
   */
  async commitImage(
    projectId: string,
    file: Blob,
    target: { message: string; branch: string; expectedTip: string | null; createBranch: boolean },
  ): Promise<{ commitId: string; state: RepoState }> {
    const asset = await prepareAsset(file, this.decode);
    const commitId = await this.db.write(async (tx) => {
      await getProject(tx, projectId);
      const { expectedTip, message } = target;
      let branch: string;
      if (target.createBranch) {
        if (expectedTip) await getCommit(tx, projectId, expectedTip);
        branch = await addBranch(tx, projectId, target.branch, expectedTip);
      } else {
        branch = (await getBranch(tx, projectId, target.branch)).name;
      }
      const assetId = await saveAsset(tx, asset);
      const id = await addCommit(tx, projectId, { assetId, parents: expectedTip ? [expectedTip] : [], message });
      await moveBranch(tx, projectId, branch, expectedTip, id);
      await setHead(tx, projectId, { branch });
      return id;
    });
    return { commitId, state: await this.state(projectId) };
  }
}
