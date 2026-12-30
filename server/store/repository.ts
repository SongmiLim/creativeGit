// Version control: projects, commits, branches and HEAD. Knows nothing about AI.
//
// Everyone may look at every project; only its creator may change it.
// Commits are only ever added. The database refuses to change one, and deletes them only with their project.
import type { Commit, Project, ProjectCard, ProjectList, RepoState } from "../types.js";
import { type Database, find, insert, newId, notFound, now, read, refuse, type Tx, update } from "./db.js";

/** Who is asking. A browser is known by the hash of its random key; the site owner by OWNER_KEY. */
export type Visitor = { keyHash: string | null; isOwner: boolean };

export type ProjectRow = Omit<Project, "mine" | "byOwner"> & {
  creatorId: string;
  ready: boolean;
  headBranch: string | null; // exactly one of these two is set
  headCommit: string | null;
  createdAt: string;
};
export type CommitRow = Commit & { projectId: string; seq: number };
type BranchRow = { projectId: string; key: string; name: string; commitId: string | null; createdAt: string; archived: boolean };

const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/;
const MAX_MESSAGE = 200;
const MAX_AUTHOR = 40;
const MAX_COMMITS = 1000; // per project
const MAX_PROJECTS = 20; // per visitor

// --- people and access --------------------------------------------------------

export async function creatorId(tx: Tx, who: Visitor): Promise<string | null> {
  if (who.isOwner) return (await find(tx, "creators", { isOwner: true }))[0]?.id ?? null;
  return who.keyHash && ((await find(tx, "creators", { keyHash: who.keyHash }))[0]?.id ?? null);
}

/** The caller's id, creating it on first use. */
export async function ensureCreator(tx: Tx, who: Visitor): Promise<string> {
  if (!who.isOwner && !who.keyHash) throw refuse("no_key", "브라우저가 사이트 데이터를 저장하도록 허용해 주세요.", 401);
  await tx.query("select pg_advisory_xact_lock(1)"); // two first requests at once must not create two people
  const known = await creatorId(tx, who);
  if (known) return known;
  const id = newId();
  await insert(tx, "creators", { id, keyHash: who.isOwner ? null : who.keyHash, isOwner: who.isOwner, createdAt: now() });
  return id;
}

/** A project this visitor may look at. */
export async function viewProject(tx: Tx, who: Visitor, id: string): Promise<ProjectRow & { mine: boolean; byOwner: boolean }> {
  const [project] = await find<ProjectRow>(tx, "projects", { id });
  if (!project) throw notFound("프로젝트");
  const mine = project.creatorId === (await creatorId(tx, who));
  if (!mine && (!project.ready || (project.hidden && !who.isOwner))) throw notFound("프로젝트");
  const [creator] = await find(tx, "creators", { id: project.creatorId });
  return { ...project, mine, byOwner: creator!.isOwner };
}

/** A project this visitor may change. Holds it until the transaction ends, so changes happen one at a time. */
export async function editProject(tx: Tx, who: Visitor, id: string): Promise<ProjectRow> {
  await tx.query("select id from projects where id = $1 for update", [id]);
  const project = await viewProject(tx, who, id);
  if (!project.mine) throw refuse("read_only", "다른 사람의 작업은 보기만 할 수 있습니다.", 403);
  return project;
}

// --- building blocks, all inside a transaction that holds the project -----------

export async function getCommit(tx: Tx, projectId: string, id: string): Promise<CommitRow> {
  const [row] = await find(tx, "commits", { projectId, id });
  if (!row) throw notFound("버전");
  return toCommit(row);
}
const toCommit = ({ parentA, parentB, ...row }: any): CommitRow => ({ ...row, parents: [parentA, parentB].filter((id) => id !== null) });

export async function getBranch(tx: Tx, projectId: string, name: string): Promise<BranchRow> {
  const [branch] = await find<BranchRow>(tx, "branches", { projectId, key: name.toLowerCase() });
  if (!branch || branch.archived) throw notFound(`${name} 브랜치`);
  return branch;
}

export const headCommitId = async (tx: Tx, project: ProjectRow): Promise<string | null> =>
  project.headCommit ?? (await getBranch(tx, project.id, project.headBranch!)).commitId;

export const setHead = (tx: Tx, projectId: string, head: { branch: string } | { commit: string }) =>
  update(tx, "projects", { id: projectId }, { headBranch: "branch" in head ? head.branch : null, headCommit: "commit" in head ? head.commit : null });

export function checkBranchName(raw: string): string {
  const name = raw.trim();
  if (!BRANCH_NAME.test(name)) {
    throw refuse("bad_branch_name", "브랜치 이름에는 글자, 숫자, - _ . / 를 쓸 수 있고 글자나 숫자로 시작해야 합니다(최대 40자).", 400);
  }
  return name;
}

export async function addBranch(tx: Tx, projectId: string, rawName: string, commitId: string | null): Promise<string> {
  const name = checkBranchName(rawName);
  const key = name.toLowerCase();
  const [existing] = await find<BranchRow>(tx, "branches", { projectId, key });
  if (existing) {
    throw refuse("branch_exists", `${existing.name} 브랜치가 이미 ${existing.archived ? "보관함에 " : ""}있습니다.`);
  }
  await insert(tx, "branches", { projectId, key, name, commitId, createdAt: now() });
  return name;
}

/** Compare-and-swap, so a stale tab cannot overwrite newer work. */
export async function moveBranch(tx: Tx, projectId: string, name: string, expected: string | null, target: string): Promise<void> {
  const branch = await getBranch(tx, projectId, name);
  if (branch.commitId !== expected) {
    throw refuse("branch_moved", `그사이 ${name} 브랜치에 새 버전이 생겼습니다. 새로고침하거나 새 브랜치에 저장해 주세요.`);
  }
  await update(tx, "branches", { projectId, key: branch.key }, { commitId: target });
}

export function checkAuthor(raw: string): string {
  const author = raw.trim();
  if (!author || author.length > MAX_AUTHOR) throw refuse("author_required", `닉네임을 적어 주세요(최대 ${MAX_AUTHOR}자).`, 400);
  return author;
}

export async function requireAsset(tx: Tx, projectId: string, id: string): Promise<string> {
  if (!(await find(tx, "assets", { projectId, id, stored: true }))[0]) throw notFound("이미지");
  return id;
}

/** Adds an immutable commit. Parents must already exist, so cycles are impossible. */
export async function addCommit(
  tx: Tx,
  projectId: string,
  commit: { assetId: string; parents: string[]; message: string; author: string; byOwner: boolean; mergeSessionId?: string; acceptedAttemptId?: string },
): Promise<string> {
  const message = commit.message.trim();
  if (!message) throw refuse("message_required", "설명을 적어 주세요.", 400);
  if (message.length > MAX_MESSAGE) throw refuse("message_too_long", `설명은 ${MAX_MESSAGE}자까지 쓸 수 있습니다.`, 400);
  const author = checkAuthor(commit.author);
  for (const parent of commit.parents) await getCommit(tx, projectId, parent);
  await requireAsset(tx, projectId, commit.assetId);
  const [{ last }] = (await tx.query("select coalesce(max(seq), 0)::int as last from commits where project_id = $1", [projectId])) as [{ last: number }];
  if (last >= MAX_COMMITS) throw refuse("too_many", `한 프로젝트에 버전을 ${MAX_COMMITS}개까지 만들 수 있습니다.`);
  const id = newId();
  await insert(tx, "commits", {
    id, projectId, seq: last + 1, message, author, byOwner: commit.byOwner, assetId: commit.assetId, parentA: commit.parents[0], parentB: commit.parents[1],
    mergeSessionId: commit.mergeSessionId, acceptedAttemptId: commit.acceptedAttemptId, createdAt: now(),
  });
  return id;
}

function checkProjectName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > 80) throw refuse("bad_project_name", "프로젝트 이름을 적어 주세요(최대 80자).", 400);
  return name;
}

export async function addProject(tx: Tx, who: Visitor, project: { id?: string; name: string; forkedFrom?: string; ready?: boolean }): Promise<string> {
  const name = checkProjectName(project.name);
  const creator = await ensureCreator(tx, who);
  if (!who.isOwner && (await find(tx, "projects", { creatorId: creator })).length >= MAX_PROJECTS) {
    throw refuse("too_many", `프로젝트는 ${MAX_PROJECTS}개까지 만들 수 있습니다. 먼저 하나를 지워 주세요.`);
  }
  const id = project.id ?? newId();
  await insert(tx, "projects", {
    id, creatorId: creator, name, forkedFrom: project.forkedFrom, ready: project.ready ?? true, headBranch: "main", createdAt: now(),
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

// --- requests -----------------------------------------------------------------

export class Repository {
  constructor(private db: Database, private imageBase: string) {}

  /** The owner's work first, then the visitor's own, then everyone else's. */
  projects(who: Visitor): Promise<ProjectList> {
    return read(this.db, async (tx) => {
      const me = await creatorId(tx, who);
      const rows = await tx.query(
        `select p.id, p.name, p.forked_from as "forkedFrom", p.hidden, p.creator_id = $1 as mine, c.is_owner as "byOwner",
           face.asset_id as cover, tip.author, (select count(*)::int from commits where project_id = p.id) as "commitCount",
           (select coalesce(jsonb_agg(name order by created_at, name), '[]') from branches where project_id = p.id and not archived) as branches
         from projects p join creators c on c.id = p.creator_id
         left join branches b on b.project_id = p.id and b.name = p.head_branch
         left join commits tip on tip.id = coalesce(p.head_commit, b.commit_id)
         left join lateral ( -- the most finished image a branch leads to: a merged one if there is any, then the newest
           select c.asset_id from branches t join commits c on c.id = t.commit_id
           where t.project_id = p.id and not t.archived order by (c.parent_b is not null) desc, c.seq desc limit 1
         ) face on true
         where p.ready and (p.creator_id = $1 or not p.hidden or $2::boolean)
         order by c.is_owner desc, (p.creator_id = $1) desc, p.created_at, p.id`,
        [me ?? "", who.isOwner],
      );
      const projects = (rows as ProjectCard[]).map((p) => ({ ...p, cover: p.cover && `${this.imageBase}/${p.id}/${p.cover}-thumb` }));
      return { projects, isOwner: who.isOwner };
    });
  }

  /** This person's projects of that name that were never completed. */
  unfinished(who: Visitor, name: string): Promise<string[]> {
    return read(this.db, async (tx) => {
      const me = await creatorId(tx, who);
      return me ? (await find<ProjectRow>(tx, "projects", { creatorId: me, name, ready: false })).map((p) => p.id) : [];
    });
  }

  async createProject(who: Visitor, name: string): Promise<RepoState> {
    return this.state(who, await this.db.transaction((tx) => addProject(tx, who, { name })));
  }

  renameProject(who: Visitor, projectId: string, name: string): Promise<RepoState> {
    return this.change(who, projectId, (tx) => update(tx, "projects", { id: projectId }, { name: checkProjectName(name) }));
  }

  /**
   * Everything the workspace screen needs, read from one snapshot. Commits that only archived
   * branches lead to are left out, unless `everything` is set.
   */
  state(who: Visitor, projectId: string, everything = false): Promise<RepoState> {
    return read(this.db, async (tx) => {
      const project = await viewProject(tx, who, projectId);
      const commits = (await find(tx, "commits", { projectId }, "order by seq")).map(toCommit);
      const allBranches = await find<BranchRow>(tx, "branches", { projectId }, "order by created_at, name");
      const branches = allBranches.filter((b) => !b.archived);
      const head = project.headCommit ?? branches.find((b) => b.name === project.headBranch)!.commitId;
      const listed = reachable(commits, [head, ...(everything ? allBranches : branches).map((b) => b.commitId)]);
      const brief = ({ name, commitId }: BranchRow) => ({ name, commitId });
      // The text may have been edited after the accepted candidate was made.
      const sessions = await tx.query(
        `select s.id, s.base_commit_id as "baseCommitId", s.incoming_commit_id as "incomingCommitId", s.status,
           case when s.status = 'approved' then a.user_intent else s.user_intent end as "userIntent",
           (select count(*)::int from attempts where session_id = s.id) as "attemptCount"
         from sessions s left join attempts a on a.id = s.selected_attempt_id
         where s.project_id = $1 order by s.updated_at desc`,
        [projectId],
      );
      const { id, name, forkedFrom, hidden, mine, byOwner } = project;
      return {
        project: { id, name, forkedFrom, hidden, mine, byOwner },
        imageBase: `${this.imageBase}/${projectId}`,
        head: { branch: project.headBranch, commitId: head },
        branches: branches.map(brief),
        archived: allBranches.filter((b) => b.archived).map(brief),
        commits: commits.filter((c) => listed.has(c.id)).map(({ projectId: _, seq: __, ...commit }) => commit),
        sessions: sessions as RepoState["sessions"],
      };
    });
  }

  /** Runs one change while holding the project, then returns the new state. */
  private async change(who: Visitor, projectId: string, work: (tx: Tx, project: ProjectRow) => Promise<unknown>): Promise<RepoState> {
    await this.db.transaction(async (tx) => work(tx, await editProject(tx, who, projectId)));
    return this.state(who, projectId);
  }

  checkout(who: Visitor, projectId: string, target: { branch: string } | { commitId: string }): Promise<RepoState> {
    return this.change(who, projectId, async (tx) =>
      "branch" in target
        ? setHead(tx, projectId, { branch: (await getBranch(tx, projectId, target.branch)).name })
        : setHead(tx, projectId, { commit: (await getCommit(tx, projectId, target.commitId)).id }),
    );
  }

  createBranch(who: Visitor, projectId: string, name: string, commitId: string, checkout: boolean): Promise<RepoState> {
    return this.change(who, projectId, async (tx) => {
      await getCommit(tx, projectId, commitId);
      const branch = await addBranch(tx, projectId, name, commitId);
      if (checkout) await setHead(tx, projectId, { branch });
    });
  }

  /** Puts a branch away. Nothing is deleted, and `restoreBranch` brings it back as it was. */
  archiveBranch(who: Visitor, projectId: string, name: string): Promise<RepoState> {
    return this.change(who, projectId, async (tx, project) => {
      const branch = await getBranch(tx, projectId, name);
      if (project.headBranch === branch.name) {
        throw refuse("branch_checked_out", `현재 브랜치(${branch.name})는 보관할 수 없습니다. 다른 브랜치로 옮긴 뒤 보관해 주세요.`);
      }
      await update(tx, "branches", { projectId, key: branch.key }, { archived: true });
    });
  }

  restoreBranch(who: Visitor, projectId: string, name: string): Promise<RepoState> {
    return this.change(who, projectId, async (tx) => {
      const [branch] = await find<BranchRow>(tx, "branches", { projectId, key: name.toLowerCase() });
      if (!branch) throw notFound(`${name} 브랜치`);
      await update(tx, "branches", { projectId, key: branch.key }, { archived: false });
    });
  }

  /**
   * Commits an uploaded image and checks out its branch. The caller always names the branch, so a
   * detached HEAD can never receive a commit silently. A new branch without `expectedTip` starts
   * something unrelated: its commit has no parent.
   */
  async commitImage(
    who: Visitor,
    projectId: string,
    assetId: string,
    target: { message: string; author: string; branch: string; expectedTip: string | null; createBranch: boolean },
  ): Promise<{ commitId: string; state: RepoState }> {
    let commitId = "";
    const state = await this.change(who, projectId, async (tx) => {
      const { expectedTip, message, author } = target;
      let branch: string;
      if (target.createBranch) {
        if (expectedTip) await getCommit(tx, projectId, expectedTip);
        branch = await addBranch(tx, projectId, target.branch, expectedTip);
      } else {
        branch = (await getBranch(tx, projectId, target.branch)).name;
      }
      commitId = await addCommit(tx, projectId, { assetId, parents: expectedTip ? [expectedTip] : [], message, author, byOwner: who.isOwner });
      await moveBranch(tx, projectId, branch, expectedTip, commitId);
      await setHead(tx, projectId, { branch });
    });
    return { commitId, state };
  }

  // --- what the site owner decides ----------------------------------------------

  /** Takes someone's project out of public view, or puts it back. */
  async setHidden(who: Visitor, projectId: string, hidden: boolean): Promise<RepoState> {
    if (!who.isOwner) throw refuse("owner_only", "사이트 주인만 할 수 있습니다.", 403);
    await this.db.transaction(async (tx) => {
      await viewProject(tx, who, projectId);
      await update(tx, "projects", { id: projectId }, { hidden });
    });
    return this.state(who, projectId);
  }
}
