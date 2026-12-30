// IndexedDB access. Every change goes through `write`, one transaction at a time across all tabs.
import { type DBSchema, type IDBPDatabase, type IDBPTransaction, openDB } from "idb";
import type { Attempt, Commit, SessionStatus } from "../types";

export type ProjectRow = {
  id: string;
  name: string;
  isDemo: boolean;
  archived: boolean;
  // HEAD: exactly one of these is set.
  headBranch: string | null;
  headCommit: string | null;
  createdAt: string;
};
export type AssetRow = {
  id: string; // sha256 of the original file
  mime: string;
  width: number;
  height: number;
  bytes: number;
  blob: Blob; // the original, unchanged
  thumb: Blob;
  createdAt: string;
};
export type CommitRow = Commit & { projectId: string; seq: number };
export type BranchRow = { projectId: string; key: string; name: string; commitId: string | null; createdAt: string; archived?: boolean };
export type SessionRow = {
  id: string;
  projectId: string;
  baseCommitId: string;
  incomingCommitId: string;
  startBranch: string | null; // null when HEAD was detached
  startTip: string;
  userIntent: string;
  status: SessionStatus;
  selectedAttemptId: string | null;
  mergedCommitId: string | null;
  createdAt: string;
  updatedAt: string;
};
export type AttemptRow = Attempt & { sessionId: string };

interface Schema extends DBSchema {
  projects: { key: string; value: ProjectRow };
  assets: { key: string; value: AssetRow };
  commits: { key: string; value: CommitRow; indexes: { project: string } };
  branches: { key: [string, string]; value: BranchRow; indexes: { project: string } };
  sessions: { key: string; value: SessionRow; indexes: { project: string } };
  attempts: { key: string; value: AttemptRow; indexes: { session: string } };
}
type StoreName = "projects" | "assets" | "commits" | "branches" | "sessions" | "attempts";
const STORES: StoreName[] = ["projects", "assets", "commits", "branches", "sessions", "attempts"];
export type Tx = IDBPTransaction<Schema, StoreName[], "readwrite">;

export class AppError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
export const notFound = (what: string) => new AppError("not_found", `${what} not found.`);
export const now = () => new Date().toISOString();
export const newId = () => crypto.randomUUID().replaceAll("-", "");

export class Database {
  private constructor(private idb: IDBPDatabase<Schema>) {}

  static async open(name = "creative-git"): Promise<Database> {
    const idb = await openDB<Schema>(name, 1, {
      upgrade(db) {
        db.createObjectStore("projects", { keyPath: "id" });
        db.createObjectStore("assets", { keyPath: "id" });
        db.createObjectStore("commits", { keyPath: "id" }).createIndex("project", "projectId");
        db.createObjectStore("branches", { keyPath: ["projectId", "key"] }).createIndex("project", "projectId");
        db.createObjectStore("sessions", { keyPath: "id" }).createIndex("project", "projectId");
        db.createObjectStore("attempts", { keyPath: "id" }).createIndex("session", "sessionId");
      },
      // A newer version of the app opened in another tab: let it upgrade.
      blocking: (_current, _blocked, event) => (event.target as IDBDatabase).close(),
    });
    return new Database(idb);
  }

  close() {
    this.idb.close();
  }

  /** One consistent snapshot. */
  read<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return work(this.idb.transaction(STORES, "readonly") as unknown as Tx);
  }

  /**
   * All or nothing: any error undoes every change made by `work`.
   * Inside `work`, await only database calls. Anything else (fetch, hashing) ends the transaction.
   */
  async write<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    const tx = this.idb.transaction(STORES, "readwrite");
    const done = tx.done;
    done.catch(() => {});
    let result: T;
    try {
      result = await work(tx);
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // already aborted by the failed request
      }
      await done.catch(() => {});
      throw error;
    }
    try {
      await done;
    } catch (error) {
      throw (error as Error)?.name === "QuotaExceededError"
        ? new AppError("storage_full", "This browser's storage is full, so nothing was saved.")
        : error;
    }
    return result;
  }
}
