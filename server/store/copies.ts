// Whole projects at once: forking someone's project, installing the samples, and moving work that
// an earlier version of the app kept in the browser.
import { createHash } from "node:crypto";
import type { Attempt, Criterion, Session } from "../types.js";
import { type AssetInfo, type AssetRow, type Assets, checkRoom, pathsOf, sniffMime } from "./assets.js";
import { type Database, find, insert, newId, now, read, refuse, type Tx, update } from "./db.js";
import type { ImageStore } from "./images.js";
import { addProject, checkAuthor, checkBranchName, editProject, type Repository, requireAsset, setHead, type Visitor } from "./repository.js";

type CommitCopy = { id: string; assetId: string; parents: string[]; message: string; author: string; byOwner: boolean; createdAt: string; mergeSessionId?: string | null; acceptedAttemptId?: string | null };
type Contents = {
  head: { branch: string | null; commitId: string | null };
  branches: { name: string; commitId: string | null; archived?: boolean }[];
  commits: CommitCopy[]; // parents before children
  criteria?: Criterion[];
};

/** A project as the earlier version of the app stored it in the browser. */
export type LocalSession = Omit<Session, "projectId" | "base" | "incoming" | "currentBranchProblem"> & { baseCommitId: string; incomingCommitId: string; attempts: Attempt[] };
export type LocalProject = Omit<Contents, "commits"> & { commits: Omit<CommitCopy, "author" | "byOwner">[]; sessions: LocalSession[] };

export type SampleImage = { data: Uint8Array; width: number; height: number };
export type Sample = {
  name: string;
  author: string;
  head: string;
  branches: Record<string, string>; // name -> image of its newest commit
  commits: { image: string; parent?: string; message: string }[];
};

/** Fills an empty project. The database checks that every reference exists. */
async function fill(tx: Tx, projectId: string, { head, branches, commits, criteria }: Contents): Promise<void> {
  for (const [i, { parents, ...commit }] of commits.entries()) {
    await requireAsset(tx, projectId, commit.assetId);
    await insert(tx, "commits", { ...commit, projectId, seq: i + 1, parentA: parents[0], parentB: parents[1] });
  }
  await tx.query("delete from branches where project_id = $1", [projectId]);
  const start = Date.now();
  for (const [i, { name, commitId, archived = false }] of branches.entries()) {
    checkBranchName(name);
    // A millisecond apart, because branches are listed by age.
    await insert(tx, "branches", { projectId, key: name.toLowerCase(), name, commitId, archived, createdAt: new Date(start + i).toISOString() });
  }
  if (criteria) await insert(tx, "rubrics", { projectId, number: 1, criteria, note: "원본 프로젝트의 기준으로 시작", author: "", byOwner: false, createdAt: now() });
  await setHead(tx, projectId, head.branch ? { branch: head.branch } : { commit: head.commitId! });
}

export class Copies {
  constructor(private db: Database, private images: ImageStore, private repo: Repository, private assets: Assets) {}

  /** Copies the visible branches and commits with their images. Merge records stay with the original; its criteria in use come along. */
  async fork(who: Visitor, sourceId: string): Promise<string> {
    const source = await this.repo.state(who, sourceId);
    const ids = new Map(source.commits.map((c) => [c.id, newId()]));
    const renamed = (id: string | null) => id && ids.get(id)!;
    const used = new Set(source.commits.map((c) => c.assetId));
    const [rubric] = await read(this.db, (tx) => find<{ criteria: Criterion[] }>(tx, "rubrics", { projectId: sourceId }, "order by number desc limit 1"));
    const assets = (await read(this.db, (tx) => find<AssetRow>(tx, "assets", { projectId: sourceId, stored: true }))).filter((a) => used.has(a.id));
    return this.build(who, { name: source.project.name, forkedFrom: source.project.name }, assets, (id, target) =>
      Promise.all(pathsOf(sourceId, id).map((path, i) => this.images.copy(path, pathsOf(target, id)[i]!))),
    {
      criteria: rubric?.criteria,
      head: { branch: source.head.branch, commitId: renamed(source.head.commitId) },
      branches: source.branches.map((b) => ({ name: b.name, commitId: renamed(b.commitId) })),
      commits: source.commits.map(({ assetId, message, author, byOwner, createdAt, id, parents }) => ({
        id: ids.get(id)!, assetId, message, author, byOwner, createdAt, parents: parents.map((p) => ids.get(p)!),
      })),
    });
  }

  async install(who: Visitor, sample: Sample, load: (image: string) => SampleImage): Promise<string> {
    const files = new Map(sample.commits.map(({ image }) => {
      const file = load(image);
      return [image, { ...file, id: createHash("sha256").update(file.data).digest("hex"), commitId: newId() }] as const;
    }));
    const byId = new Map([...files.values()].map((f) => [f.id, f]));
    const assets = [...files.values()].map(({ id, data, width, height }) => ({ id, mime: sniffMime(data)!, width, height, bytes: data.length, thumbBytes: data.length }));
    const start = Date.now();
    return this.build(who, { name: sample.name }, assets, async (id, target) => {
      const { data } = byId.get(id)!;
      for (const path of pathsOf(target, id)) await this.images.write(path, data, sniffMime(data)!);
    }, {
      head: { branch: sample.head, commitId: null },
      branches: Object.entries(sample.branches).map(([name, image]) => ({ name, commitId: files.get(image)!.commitId })),
      commits: sample.commits.map(({ image, parent, message }, i) => ({
        id: files.get(image)!.commitId, assetId: files.get(image)!.id, message, author: sample.author, byOwner: who.isOwner,
        parents: parent ? [files.get(parent)!.commitId] : [], createdAt: new Date(start + i).toISOString(),
      })),
    });
  }

  /** The new project stays invisible until every image is in place. A failure removes it again. */
  private async build(
    who: Visitor, project: { name: string; forkedFrom?: string }, assets: AssetInfo[],
    place: (assetId: string, projectId: string) => Promise<unknown>, contents: Contents,
  ): Promise<string> {
    const id = await this.db.transaction(async (tx) => {
      const target = await addProject(tx, who, { ...project, ready: false });
      const { creatorId } = await editProject(tx, who, target);
      await checkRoom(tx, who, creatorId, assets.reduce((sum, a) => sum + a.bytes + a.thumbBytes, 0));
      for (const { id, mime, width, height, bytes, thumbBytes } of assets) {
        await insert(tx, "assets", { projectId: target, id, mime, width, height, bytes, thumbBytes, stored: true, createdAt: now() });
      }
      return target;
    });
    try {
      for (let i = 0; i < assets.length; i += 6) await Promise.all(assets.slice(i, i + 6).map((a) => place(a.id, id)));
      await this.db.transaction(async (tx) => {
        await fill(tx, id, contents);
        await update(tx, "projects", { id }, { ready: true });
      });
    } catch (error) {
      await this.assets.deleteProject(who, id).catch(() => {});
      throw error;
    }
    return id;
  }

  /** Step 1 of moving a project out of the browser. Its images are uploaded next, one by one. */
  async moveStart(who: Visitor, project: { id: string; name: string }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [known] = await find(tx, "projects", { id: project.id });
      if (!known) return void (await addProject(tx, who, { ...project, ready: false }));
      if ((await editProject(tx, who, project.id)).ready) throw refuse("already_moved", "이미 옮긴 프로젝트입니다.");
    });
  }

  /** Step 2: the history itself. All or nothing, so it can be repeated after a failure. */
  async moveFinish(who: Visitor, projectId: string, author: string, local: LocalProject): Promise<void> {
    const name = checkAuthor(author);
    try {
      await this.db.transaction(async (tx) => {
        if ((await editProject(tx, who, projectId)).ready) throw refuse("already_moved", "이미 옮긴 프로젝트입니다.");
        for (const s of local.sessions) {
          const stopped = s.status === "running";
          await insert(tx, "sessions", {
            id: s.id, projectId, baseCommitId: s.baseCommitId, incomingCommitId: s.incomingCommitId, startBranch: s.startBranch, startTip: s.startTip,
            userIntent: s.userIntent, status: stopped ? "error" : s.status, selectedAttemptId: s.selectedAttemptId, mergedCommitId: s.mergedCommitId,
            createdAt: s.createdAt, updatedAt: s.updatedAt,
          });
          for (const a of s.attempts) {
            await insert(tx, "attempts", {
              id: a.id, projectId, sessionId: s.id, number: a.number, mode: a.mode, status: a.status === "running" ? "failed" : a.status,
              parentAttemptId: a.parentAttemptId, repeatedAttemptId: a.repeatedAttemptId, userIntent: a.userIntent, usedFeedbackIds: a.usedFeedbackIds,
              inputAssetIds: a.inputAssetIds, config: a.config, assetId: a.assetId, isMock: a.isMock, model: a.model, parameters: a.parameters, seed: a.seed,
              actualPrompt: a.actualPrompt, plan: a.plan, cost: a.cost, durationMs: a.durationMs, error: a.error, draftNote: a.draftNote,
              createdAt: a.createdAt, evaluation: a.evaluation, feedback: a.feedback,
            });
          }
        }
        await fill(tx, projectId, {
          ...local,
          commits: local.commits.map((c) => ({
            id: c.id, assetId: c.assetId, parents: c.parents, message: c.message, createdAt: c.createdAt,
            mergeSessionId: c.mergeSessionId, acceptedAttemptId: c.acceptedAttemptId, author: name, byOwner: who.isOwner,
          })),
        });
        await update(tx, "projects", { id: projectId }, { ready: true });
      });
    } catch (error) {
      // 22 and 23: the database found a value or a reference that breaks a rule
      if (/^2[23]/.test(String((error as { code?: unknown }).code))) {
        console.error("Move refused", (error as Error).message);
        throw refuse("bad_project", "이 프로젝트의 기록이 올바르지 않아 옮기지 못했습니다.", 400);
      }
      throw error;
    }
  }
}
