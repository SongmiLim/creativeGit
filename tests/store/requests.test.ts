// Uploads, moving old work, and the HTTP layer of the store.
import { expect, test } from "vitest";
import { LIMITS } from "../../server/store/assets";
import type { LocalProject } from "../../server/store/copies";
import { newId, now } from "../../server/store/db";
import { config, ME, openStore, OWNER, OWNER_KEY, pngBytes, result, setup, sha256, tips, upload, visitor } from "./helpers";

const info = (data: Uint8Array, over: object = {}) => ({ id: sha256(data), mime: "image/png", width: 64, height: 64, bytes: data.length, thumbBytes: 24, ...over });

test("an upload counts only if the files are exactly what was announced", async () => {
  const store = await openStore();
  const { assets, images, repo } = store;
  const { id } = (await repo.createProject(ME, "P")).project;
  const good = pngBytes(64, 64, "good");
  const put = (path: string, body: Uint8Array<ArrayBuffer>) => images.serve(new Request(`http://x${path}`, { method: "PUT", body }));
  const html = new TextEncoder().encode("<script>alert(1)</script>");

  for (const [announced, sent] of [[info(good), pngBytes(64, 64, "evil")], [info(good), good.slice(0, 20)], [info(html), html], [info(good, { mime: "image/jpeg" }), good]] as const) {
    const urls = (await assets.begin(ME, id, announced))!;
    await put(urls.original, sent as Uint8Array<ArrayBuffer>);
    await put(urls.thumb, pngBytes());
    await expect(assets.finish(ME, id, announced.id)).rejects.toMatchObject({ code: "upload_failed" });
    expect(await images.read(`${id}/${announced.id}`)).toBeNull();
  }
  await expect(assets.finish(ME, id, "0".repeat(64))).rejects.toMatchObject({ code: "upload_failed" });

  const urls = (await assets.begin(ME, id, info(good)))!;
  await put(urls.original, good);
  await put(urls.thumb, pngBytes());
  await assets.finish(ME, id, sha256(good));
  await put(urls.original, pngBytes(64, 64, "evil")); // the address still works, but no longer matters
  expect(await images.read(`${id}/${sha256(good)}`)).toEqual(good);
  expect(await assets.begin(ME, id, info(good)), "not sent twice").toBeNull();
});

test("uploads stop at the limits, and deleting a project gives the room back", async () => {
  const { assets, repo } = await openStore();
  const { id } = (await repo.createProject(ME, "P")).project;
  const announce = (n: number, bytes = LIMITS.image, who = ME, project = id) => assets.begin(who, project, { ...info(pngBytes(64, 64, `${n}`)), bytes });
  await expect(announce(0, LIMITS.image + 1)).rejects.toMatchObject({ code: "file_too_large" });
  for (let i = 0; i < 4; i++) await announce(i);
  await expect(announce(5)).rejects.toMatchObject({ code: "storage_full" });
  await announce(3); // the same image is not counted twice
  const mine = (await repo.createProject(OWNER, "Owner")).project.id;
  for (let i = 0; i < 6; i++) await announce(i, LIMITS.image, OWNER, mine);
  await assets.deleteProject(ME, id);
  const next = (await repo.createProject(ME, "Q")).project.id;
  await announce(5, LIMITS.image, ME, next);
});

test("unfinished uploads are limited", async () => {
  const { assets, repo } = await openStore();
  const { id } = (await repo.createProject(ME, "P")).project;
  for (let i = 0; i < 10; i++) await assets.begin(ME, id, info(pngBytes(64, 64, `${i}`)));
  await expect(assets.begin(ME, id, info(pngBytes(64, 64, "last")))).rejects.toMatchObject({ code: "too_many" });
});

/** What the browser-only version stored: a merge, a stopped attempt, an archived branch. */
function local(ids: Record<"a" | "b" | "c", string>) {
  const [a, b, merged, session, attempt, stopped, draft] = Array.from({ length: 7 }, newId) as [string, string, string, string, string, string, string];
  const at = { number: 1, mode: "initial", status: "succeeded", parentAttemptId: null, repeatedAttemptId: null, userIntent: "합쳐 줘", usedFeedbackIds: [], inputAssetIds: [ids.a, ids.b], config, assetId: ids.c, isMock: false, model: "m", parameters: {}, seed: 1, actualPrompt: "p", plan: null, cost: null, durationMs: 5, error: null, draftNote: "", createdAt: now(), evaluation: null, feedback: [] } as const;
  const s = { startBranch: "main", startTip: a, userIntent: "합쳐 줘", createdAt: now(), updatedAt: now() };
  const c = { createdAt: now(), mergeSessionId: null, acceptedAttemptId: null };
  const project = {
    head: { branch: "main", commitId: null },
    branches: [{ name: "main", commitId: merged }, { name: "old", commitId: b, archived: true }],
    commits: [
      { ...c, id: a, assetId: ids.a, parents: [], message: "A" }, { ...c, id: b, assetId: ids.b, parents: [], message: "B" },
      { ...c, id: merged, assetId: ids.c, parents: [a, b], message: "A+B", mergeSessionId: session, acceptedAttemptId: attempt },
    ],
    sessions: [
      { ...s, id: session, baseCommitId: a, incomingCommitId: b, status: "approved", selectedAttemptId: attempt, mergedCommitId: merged, attempts: [{ ...at, id: attempt }] },
      { ...s, id: draft, baseCommitId: a, incomingCommitId: b, status: "running", selectedAttemptId: stopped, mergedCommitId: null, attempts: [{ ...at, id: stopped, status: "running", assetId: null }] },
    ],
  } as unknown as LocalProject;
  return { project, a, b, merged, session, draft };
}

test("old work moves with its ids and merge history, and only once", async () => {
  const store = await openStore();
  const { repo, copies, merges } = store;
  const id = newId();
  await copies.moveStart(ME, { id, name: "Vase" });
  await copies.moveStart(ME, { id, name: "Vase" }); // repeated after an interruption
  expect((await repo.projects(visitor("other"))).projects, "invisible until complete").toEqual([]);
  const [a, b, c] = [await upload(store, ME, id, "a"), await upload(store, ME, id, "b"), await upload(store, ME, id, "c")];
  const old = local({ a, b, c });

  const broken = structuredClone(old.project);
  broken.commits[2]!.parents = [old.a, newId()];
  await expect(copies.moveFinish(ME, id, "Kim", broken)).rejects.toMatchObject({ code: "bad_project" });
  await copies.moveFinish(ME, id, "Kim", old.project);

  const state = await repo.state(visitor("other"), id);
  expect(state.commits.map((x) => [x.id, x.message, x.author])).toEqual([[old.a, "A", "Kim"], [old.b, "B", "Kim"], [old.merged, "A+B", "Kim"]]);
  expect(state.archived.map((x) => x.name)).toEqual(["old"]);
  expect(await merges.detail(ME, old.session)).toMatchObject({ status: "approved", mergedCommitId: old.merged, attempts: [{ model: "m", assetId: c }] });
  expect(await merges.detail(ME, old.draft)).toMatchObject({ status: "error", attempts: [{ status: "failed" }] });
  await expect(copies.moveStart(ME, { id, name: "Vase" })).rejects.toMatchObject({ code: "already_moved" });
  await expect(copies.moveFinish(ME, id, "Kim", old.project)).rejects.toMatchObject({ code: "already_moved" });
});

async function http() {
  const store = await setup();
  const send = async (call: unknown, args: unknown = {}, headers: Record<string, string> = {}) => {
    const response = await store.handle(new Request("http://site.example/api/store", { method: "POST", body: JSON.stringify({ call, args }), headers }));
    return { status: response.status, body: (await response.json()) as any };
  };
  return { ...store, send };
}

test("the owner is recognised by the key alone, and keys never come back", async () => {
  const { send, demo } = await http();
  const key = { "x-creative-git-key": OWNER_KEY };
  expect((await send("projects", {}, key)).body.isOwner).toBe(true);
  for (const wrong of ["", "x", OWNER_KEY.replace("o", "x"), `${OWNER_KEY}0`]) {
    expect((await send("projects", {}, { "x-creative-git-key": wrong })).body.isOwner).toBe(false);
  }
  const text = JSON.stringify([(await send("projects", {}, key)).body, (await send("project", { projectId: demo.project.id }, key)).body]);
  expect(text).not.toContain(OWNER_KEY);
  expect(text).not.toContain(ME.keyHash);
});

test("malformed requests are refused before they reach the store", async () => {
  const { send, demo } = await http();
  const projectId = demo.project.id;
  for (const [call, args] of [
    ["constructor", {}], ["nope", {}], [3, {}], ["projects", null], ["project", {}], ["project", { projectId: "'; drop table commits; --" }], ["project", { projectId: { id: projectId } }],
    ["createBranch", { projectId, name: 5, commitId: demo.commits[0]!.id, checkout: true }], ["checkout", { projectId, branch: ["main"] }],
    ["record", { sessionId: newId(), attemptId: newId(), outcome: { cost: "free" } }], ["record", { sessionId: newId(), attemptId: newId(), outcome: { config: [] } }],
    ["moveFinish", { projectId, author: "x", project: { head: {}, branches: {}, commits: [], sessions: [] } }], ["createProject", { name: "a\0b" }],
  ] as const) {
    expect((await send(call, args)).status, `${String(call)} ${JSON.stringify(args)}`).toBe(400);
  }
  expect((await send("createProject", { name: "x".repeat(250_000) })).status).toBe(413);
  expect((await send("projects", {}, { origin: "http://evil.example", host: "site.example" })).status).toBe(403);
});

test("the browser cannot set fields that the server decides", async () => {
  const { send, merges, demo, put } = await http();
  const session = await merges.start(ME, demo.project.id, tips(demo).main!);
  await merges.update(ME, session.id, { userIntent: "x" });
  const attemptId = newId();
  await merges.begin(ME, session.id, { attemptId, mode: "initial" });
  const headers = { "x-creative-git-key": "m".repeat(43) };
  expect((await send("record", { sessionId: session.id, attemptId, outcome: {} }, headers)).body.code).toBe("read_only");
  const after = await merges.record(ME, session.id, attemptId, result(await put("x")), "succeeded");
  expect(after.attempts[0]).toMatchObject({ number: 1, userIntent: "x", mode: "initial" });
});

test("one visitor cannot create projects without end", async () => {
  const { handle } = await openStore({ dailyProjects: 2 });
  const create = async (key: string) =>
    (await handle(new Request("http://x/api/store", { method: "POST", headers: { "x-creative-git-key": key, "x-real-ip": "1.2.3.4" }, body: JSON.stringify({ call: "createProject", args: { name: "P" } }) }))).status;
  expect([await create("a".repeat(43)), await create("b".repeat(43)), await create("c".repeat(43)), await create(OWNER_KEY)]).toEqual([200, 200, 429, 200]);
});
