// Work that earlier versions of the app kept in this browser (IndexedDB). Only read, never changed,
// so moving a project to the server leaves the original where it was.
import { type IDBPDatabase, openDB } from "idb";
import type { LocalProject } from "../../server/store/copies";
import { type Decoder, prepareAsset } from "./assets";
import { call, uploadAsset } from "./client";

const NAME = "creative-git";
export type LocalSummary = { id: string; name: string; commitCount: number };

async function withLocal<T>(fallback: T, work: (db: IDBPDatabase) => Promise<T>): Promise<T> {
  if (!(await indexedDB.databases()).some((db) => db.name === NAME)) return fallback; // opening would create it
  const db = await openDB(NAME);
  try {
    return db.objectStoreNames.contains("projects") ? await work(db) : fallback;
  } finally {
    db.close();
  }
}

/** Untouched copies of the old demo are left out: the site already has that project. */
export const localProjects = () =>
  withLocal<LocalSummary[]>([], async (db) => {
    const found = [];
    for (const { id, name, isDemo, archived } of await db.getAll("projects")) {
      const commitCount = await db.countFromIndex("commits", "project", id);
      const used = !isDemo || commitCount > 5 || (await db.countFromIndex("sessions", "project", id)) > 0;
      if (!archived && commitCount && used) found.push({ id, name, commitCount });
    }
    return found;
  });

export async function moveToServer(id: string, author: string, decode: Decoder, onProgress: (done: number, total: number) => void): Promise<void> {
  const { name, project, assets } = (await withLocal(null, async (db) => {
    const row = await db.get("projects", id);
    const commits = (await db.getAllFromIndex("commits", "project", id)).sort((a, b) => a.seq - b.seq);
    const sessions = await Promise.all(
      (await db.getAllFromIndex("sessions", "project", id)).map(async (s) => ({
        ...s, attempts: (await db.getAllFromIndex("attempts", "session", s.id)).sort((a, b) => a.number - b.number),
      })),
    );
    const branches = (await db.getAllFromIndex("branches", "project", id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const used = new Set<string>([...commits, ...sessions.flatMap((s) => s.attempts)].map((x) => x.assetId).filter(Boolean));
    const contents: LocalProject = {
      head: { branch: row.headBranch, commitId: row.headCommit },
      branches: branches.map((b) => ({ name: b.name, commitId: b.commitId, archived: b.archived ?? false })),
      commits,
      sessions,
    };
    return { name: row.name as string, project: contents, assets: await Promise.all([...used].map((key) => db.get("assets", key))) };
  }))!;
  await call("moveStart", { projectId: id, name });
  let done = 0;
  onProgress(done, assets.length);
  for (const { blob } of assets) {
    await uploadAsset(id, await prepareAsset(blob, decode));
    onProgress(++done, assets.length);
  }
  await call("moveFinish", { projectId: id, author, project });
}
