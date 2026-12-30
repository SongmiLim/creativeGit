import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Outcome } from "../../server/store/merges";
import { createStore } from "../../server/store/handler";
import type { Database } from "../../server/store/db";
import { localDatabase, localImages } from "../../server/store/local";
import { postgresDatabase } from "../../server/store/postgres";
import type { Visitor } from "../../server/store/repository";
import { installSamples } from "../../server/store/samples";
import type { MergeConfig } from "../../server/config";
import type { RepoState } from "../../server/types";

/** A PNG header with the given size. Enough for code that never looks at pixels. */
export function pngBytes(width = 64, height = 64, salt = "") {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return new Uint8Array(Buffer.concat([head, Buffer.from(salt)]));
}
export const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
export const tips = (state: RepoState) => Object.fromEntries(state.branches.map((b) => [b.name, b.commitId]));

export const OWNER_KEY = "owner".padEnd(43, "0");
export const OWNER: Visitor = { keyHash: null, isOwner: true };
export const visitor = (name: string): Visitor => ({ keyHash: sha256(name), isOwner: false });
export const ME = visitor("me");

let database: Promise<Database> | undefined; // one per test file, because starting it is slow
function openDatabase(): Promise<Database> {
  const address = process.env.TEST_DATABASE_URL;
  if (!address) return localDatabase();
  if (!/^(127\.0\.0\.1|localhost)$/.test(new URL(address).hostname)) throw new Error("TEST_DATABASE_URL must be a local server");
  return Promise.resolve(postgresDatabase(address, false));
}

/**
 * An empty store. TEST_DATABASE_URL runs the same tests against a real Postgres server; every test
 * drops all tables first, so never point it at a database you need.
 */
export async function openStore({ dailyProjects = 1000 } = {}) {
  const db = await (database ??= openDatabase());
  await db.transaction(async (tx) => {
    for (const { tablename } of await tx.query("select tablename from pg_tables where schemaname = 'public'")) await tx.query(`drop table "${tablename}" cascade`);
    await tx.query("drop function if exists keep_commits");
  });
  await db.script(readFileSync("server/store/schema.sql", "utf8"));
  const images = localImages();
  const store = createStore({ db, images, ownerKey: OWNER_KEY, dailyProjects });
  return { db, images, ...store };
}

/** Uploads like a browser does: announce, PUT, confirm. */
export async function upload({ assets, images }: Pick<Awaited<ReturnType<typeof openStore>>, "assets" | "images">, who: Visitor, projectId: string, salt = "") {
  const data = pngBytes(64, 64, salt);
  const thumb = pngBytes(16, 16);
  const id = sha256(data);
  const urls = await assets.begin(who, projectId, { id, mime: "image/png", width: 64, height: 64, bytes: data.length, thumbBytes: thumb.length });
  if (urls) {
    for (const [url, body] of [[urls.original, data], [urls.thumb, thumb]] as const) await images.serve(new Request(`http://x${url}`, { method: "PUT", body }));
    await assets.finish(who, projectId, id);
  }
  return id;
}

/** ME with a fork of the loop sample: HEAD is form-study, five commits, three branches. */
export async function setup() {
  const store = await openStore();
  await installSamples(store, { only: "Loop Object Study" });
  const { projects } = await store.repo.projects(ME);
  const sample = projects.find((p) => p.name === "Loop Object Study")!;
  const demo = await store.repo.state(ME, await store.copies.fork(ME, sample.id));
  const commit = async (target: { message?: string; branch: string; expectedTip: string | null; createBranch?: boolean }, salt = "") =>
    store.repo.commitImage(ME, demo.project.id, await upload(store, ME, demo.project.id, salt), { message: "New image", author: "Kim", createBranch: false, ...target });
  return { ...store, sample, demo, commit, put: (salt?: string) => upload(store, ME, demo.project.id, salt) };
}

export const config = {
  workflow: { version: "mock-v0", evaluator: { adapter: "mock" } }, promptVersion: "p", prompts: { initial: "", revise: "" },
  rubric: { version: "r", criteria: [{ id: "coherence", label: "Coherence", definition: "d", requirement: "soft" }] },
} as unknown as MergeConfig;
export const result = (assetId: string): Outcome => ({ assetId, isMock: true, model: "mock", config, seed: 2 ** 31 - 1, cost: 0.0125, actualPrompt: "prompt", parameters: { size: 1 }, durationMs: 12 });
