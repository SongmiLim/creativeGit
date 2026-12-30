import { expect, test } from "vitest";
import type { EngineClient } from "../src/store/engineClient";
import type { GenerateRequest } from "../src/store/merges";
import { sessionMarkdown } from "../src/store/runlog";
import type { Session } from "../src/types";
import { directEngine, png, setup, tips } from "./helpers";

/** The demo pair with a request written: A = form-study (HEAD), B = material-study. */
async function start(engine?: EngineClient) {
  const context = await setup(engine);
  const { merges, demo, repo } = context;
  const session = await merges.start(demo.project.id, tips(demo)["material-study"]!);
  const s = await merges.update(session.id, { userIntent: "A의 형태 + B의 재질" });
  const settled = async (): Promise<Session> => {
    for (;;) {
      const now = await merges.detail(s.id);
      if (now.status !== "running") return now;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const generate = async (request: Omit<GenerateRequest, "engine">) => {
    await merges.generate(s.id, { engine: "mock", ...request });
    return settled();
  };
  return { ...context, s, settled, generate, state: () => repo.state(demo.project.id) };
}

/** An engine that waits until the test lets it finish. */
function pausedEngine() {
  const real = directEngine();
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  const engine: EngineClient = { ...real, merge: async (input) => (calls++, await gate, real.merge(input)) };
  return { engine, release: () => release(), calls: () => calls };
}

test("generate, revise and approve create a two-parent commit", async () => {
  const { merges, generate, state, demo } = await start();
  let s = await generate({ mode: "initial" });
  const first = s.attempts[0]!;
  expect(s.status).toBe("review");
  expect(first).toMatchObject({ isMock: true, evaluation: { isMock: true }, actualPrompt: "A의 형태 + B의 재질" });
  expect((await state()).commits, "attempts must not appear in the graph").toEqual(demo.commits);

  s = await generate({ mode: "revise", sourceAttemptId: first.id, feedback: "형태를 A처럼" });
  const second = s.attempts[1]!;
  expect(second.parentAttemptId).toBe(first.id);
  expect(second.inputAssetIds).toEqual([s.base.assetId, s.incoming.assetId, first.assetId]);
  expect(second.actualPrompt).toBe("A의 형태 + B의 재질\n\n형태를 A처럼");
  expect(second.usedFeedbackIds).toEqual([s.attempts[0]!.feedback[0]!.id]);

  const { mergedCommitId } = await merges.approve(s.id, second.id, "Merge", "merged");
  const after = await state();
  expect(after.commits.at(-1)).toMatchObject({
    id: mergedCommitId, parents: [s.base.id, s.incoming.id], assetId: second.assetId, mergeSessionId: s.id, acceptedAttemptId: second.id,
  });
  expect(tips(after)).toEqual({ ...tips(demo), merged: mergedCommitId });
  expect(after.head).toEqual({ branch: "merged", commitId: mergedCommitId });
  expect(after.commits.slice(0, -1)).toEqual(demo.commits);
});

test("merging into the current branch moves only that branch", async () => {
  const { merges, generate, state, demo } = await start();
  const s = await generate({ mode: "initial" });
  const { mergedCommitId } = await merges.approve(s.id, s.attempts[0]!.id, "Merge", null);
  expect(tips(await state())).toEqual({ ...tips(demo), "form-study": mergedCommitId });
});

test("approving an older candidate uses its image and request", async () => {
  const { merges, generate, state } = await start();
  await generate({ mode: "initial" });
  const s = await generate({ mode: "initial" });
  const [first, second] = s.attempts;
  expect(first!.assetId).not.toBe(second!.assetId);
  await merges.update(s.id, { userIntent: "edited afterwards" });
  await merges.approve(s.id, first!.id, "Merge", "merged");
  const after = await state();
  expect(after.commits.at(-1)!.assetId).toBe(first!.assetId);
  expect(after.sessions[0]!.userIntent).toBe(first!.userIntent);
});

test("a double approval creates one commit, and the session is closed", async () => {
  const { merges, generate, state } = await start();
  const s = await generate({ mode: "initial" });
  const id = s.attempts[0]!.id;
  const results = await Promise.allSettled([merges.approve(s.id, id, "Merge", "one"), merges.approve(s.id, id, "Merge", "two")]);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect((await state()).commits).toHaveLength(6);
  await expect(merges.generate(s.id, { engine: "mock", mode: "initial" })).rejects.toThrow("already approved");
});

test("a failed approval changes nothing", async () => {
  const { merges, generate, state } = await start();
  const s = await generate({ mode: "initial" });
  const before = await state();
  await expect(merges.approve(s.id, s.attempts[0]!.id, "Merge", "main")).rejects.toThrow("already exists");
  await expect(merges.approve(s.id, s.attempts[0]!.id, " ", "ok")).rejects.toThrow("message");
  expect(await state()).toEqual(before);
  expect(await merges.detail(s.id)).toEqual(s);
});

test("a branch that moved is never overwritten", async () => {
  const { merges, repo, generate, state, demo } = await start();
  await generate({ mode: "initial" });
  const tip = tips(demo)["form-study"]!;
  const { commitId } = await repo.commitImage(demo.project.id, png(), { message: "newer", branch: "form-study", expectedTip: tip, createBranch: false });
  const s = await merges.detail((await state()).sessions[0]!.id);
  expect(s.currentBranchProblem).toContain("new commits");
  expect(s.base.id, "A stays fixed").toBe(tip);
  await expect(merges.approve(s.id, s.attempts[0]!.id, "Merge", null)).rejects.toThrow("new branch");
  expect(tips(await state())["form-study"]).toBe(commitId);
  await merges.approve(s.id, s.attempts[0]!.id, "Merge", "merged");
});

test("a detached HEAD can only merge to a new branch, and HEAD cannot merge with itself", async () => {
  const { merges, repo, demo } = await setup();
  await expect(merges.start(demo.project.id, demo.head.commitId!)).rejects.toThrow("other than HEAD");
  await repo.checkout(demo.project.id, { commitId: demo.commits[1]!.id });
  let s = await merges.start(demo.project.id, tips(demo).main!);
  s = await merges.importCandidate(s.id, png());
  await expect(merges.approve(s.id, s.attempts[0]!.id, "Merge", null)).rejects.toThrow("detached");
  await merges.approve(s.id, s.attempts[0]!.id, "Merge", "merged");
});

test("only one generation runs at a time", async () => {
  const paused = pausedEngine();
  const { merges, s, settled } = await start(paused.engine);
  const results = await Promise.allSettled([1, 2].map(() => merges.generate(s.id, { engine: "mock", mode: "initial" })));
  expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  paused.release();
  expect((await settled()).attempts).toHaveLength(1);
  expect(paused.calls()).toBe(1);
});

test("a result that arrives after Cancel is recorded but stays cancelled", async () => {
  const paused = pausedEngine();
  const { merges, s } = await start(paused.engine);
  const running = await merges.generate(s.id, { engine: "mock", mode: "initial" });
  const cancelled = await merges.cancelAttempt(s.id, running.attempts[0]!.id);
  expect(cancelled.status).toBe("draft");
  paused.release();
  await expect.poll(async () => (await merges.detail(s.id)).attempts[0]!.evaluation).toBeTruthy();
  const after = await merges.detail(s.id);
  expect(after).toMatchObject({ status: "draft", attempts: [{ status: "cancelled" }] });
  expect(after.attempts[0]!.assetId).toBeTruthy();
  await expect(merges.approve(s.id, after.attempts[0]!.id, "Merge", "x")).rejects.toThrow("finished candidate");
});

test("work in a living tab is left alone; abandoned work is marked failed and not rerun", async () => {
  const paused = pausedEngine();
  const { merges, db, s, generate } = await start(paused.engine);
  await merges.generate(s.id, { engine: "mock", mode: "initial" });
  await merges.recover();
  expect((await merges.detail(s.id)).status).toBe("running");
  paused.release();
  await expect.poll(async () => (await merges.detail(s.id)).status).toBe("review");

  // A tab that closed mid-way leaves a running record that nobody holds a lock for.
  const abandon = (assetId: string | null) =>
    db.write(async (tx) => {
      const [row] = await tx.objectStore("attempts").index("session").getAll(s.id);
      await tx.objectStore("attempts").put({ ...row!, status: "running", assetId, evaluation: null });
      await tx.objectStore("sessions").put({ ...(await tx.objectStore("sessions").get(s.id))!, status: "running" });
    });
  const { assetId } = (await merges.detail(s.id)).attempts[0]!;
  await abandon(null);
  await merges.recover();
  expect(await merges.detail(s.id)).toMatchObject({ status: "error", attempts: [{ status: "failed" }] });
  await abandon(assetId);
  await merges.recover();
  expect(await merges.detail(s.id), "a finished image is not lost").toMatchObject({ status: "review", attempts: [{ status: "succeeded" }] });
  expect(paused.calls()).toBe(1);
  expect((await generate({ mode: "initial" })).status).toBe("review");
});

test("regenerate repeats the recorded conditions", async () => {
  const { merges, generate } = await start();
  let s = await generate({ mode: "initial" });
  s = await generate({ mode: "revise", sourceAttemptId: s.attempts[0]!.id, feedback: "더 선명하게" });
  await merges.update(s.id, { userIntent: "changed later" });
  s = await generate({ mode: "regenerate", sourceAttemptId: s.attempts[1]!.id });
  const { userIntent, actualPrompt, inputAssetIds, usedFeedbackIds, parentAttemptId, id } = s.attempts[1]!;
  expect(s.attempts[2]).toMatchObject({ userIntent, actualPrompt, inputAssetIds, usedFeedbackIds, parentAttemptId, repeatedAttemptId: id });
});

test("incomplete requests create no attempt", async () => {
  const { merges, generate, s: draft } = await start();
  const s = await generate({ mode: "initial" });
  const sourceAttemptId = s.attempts[0]!.id;
  for (const bad of [{ mode: "revise", sourceAttemptId, feedback: " " }, { mode: "regenerate" }] as const) {
    await expect(merges.generate(s.id, { engine: "mock", ...bad })).rejects.toThrow();
  }
  await merges.update(draft.id, { userIntent: "  " });
  await expect(merges.generate(s.id, { engine: "mock", mode: "initial" })).rejects.toThrow("Describe how");
  expect((await merges.detail(s.id)).attempts).toHaveLength(1);
});

test("judgments are appended", async () => {
  const { merges, generate } = await start();
  let s = await generate({ mode: "initial" });
  const id = s.attempts[0]!.id;
  await merges.judge(s.id, id, "coherence", "agree");
  s = await merges.judge(s.id, id, "coherence", "disagree");
  expect(s.attempts[0]!.feedback.map((f) => f.judgment)).toEqual(["agree", "disagree"]);
  await expect(merges.judge(s.id, id, "nope", "agree")).rejects.toThrow("not found");
});

test("failures are recorded: unknown pair, AI mode off, broken evaluator, bad image", async () => {
  const { merges, demo } = await setup();
  const other = await merges.start(demo.project.id, tips(demo).main!);
  await merges.update(other.id, { userIntent: "x" });
  await merges.generate(other.id, { engine: "mock", mode: "initial" });
  await expect.poll(async () => (await merges.detail(other.id)).status).toBe("error");
  expect((await merges.detail(other.id)).attempts[0]).toMatchObject({ status: "failed", assetId: null, error: expect.stringContaining("준비된 데모 이미지가 없습니다") });
  await merges.generate(other.id, { engine: "live", mode: "initial" });
  await expect.poll(async () => (await merges.detail(other.id)).attempts[1]!.error).toContain("AI를 쓸 수 없습니다");

  const real = directEngine();
  const noEvaluation = await start({ ...real, evaluate: () => Promise.reject(new Error("bad JSON from model")) });
  expect(await noEvaluation.generate({ mode: "initial" })).toMatchObject({
    status: "review", attempts: [{ status: "succeeded", evaluation: null, error: "Evaluation failed: bad JSON from model" }],
  });
  const badImage = await start({ ...real, merge: async (input) => ({ ...(await real.merge(input)), image: new Blob(["oops"]) }) });
  expect((await badImage.generate({ mode: "initial" })).status).toBe("error");
});

test("the Markdown log labels mock results", async () => {
  const { generate } = await start();
  const text = sessionMarkdown(await generate({ mode: "initial" }));
  expect(text).toContain("MOCK, not a real evaluation");
  expect(text).toContain("> A의 형태 + B의 재질");
});

test("a merge survives archiving B's branch, and approving it brings B back to the graph", async () => {
  const { repo, merges, demo } = await setup();
  const { id } = demo.project;
  const tip = tips(demo)["material-study"]!;
  const session = await merges.start(id, tip);
  expect((await repo.archiveBranch(id, "material-study")).commits).toHaveLength(3);
  const { attempts } = await merges.importCandidate(session.id, png("candidate"));
  await merges.approve(session.id, attempts[0]!.id, "Merged", "merged");
  const state = await repo.state(id);
  expect(state.commits).toHaveLength(6);
  expect(state.commits.at(-1)!.parents[1]).toBe(tip);
});

test("two unrelated images merge into a commit whose only origins are those two", async () => {
  const { repo, merges, demo } = await setup();
  const { id } = demo.project;
  const start = (name: string) => repo.commitImage(id, png(name), { message: name, branch: name, expectedTip: null, createBranch: true });
  const lamp = (await start("lamp")).commitId;
  const mushroom = (await start("mushroom")).commitId; // now HEAD
  const session = await merges.start(id, lamp);
  const { attempts } = await merges.importCandidate(session.id, png("both"));
  await merges.approve(session.id, attempts[0]!.id, "Lamp mushroom", "lamp-mushroom");
  for (const name of ["form-study", "main", "material-study"]) await repo.archiveBranch(id, name);
  const state = await repo.state(id);
  expect(state.commits.map((c) => [c.message, c.parents])).toEqual([["lamp", []], ["mushroom", []], ["Lamp mushroom", [mushroom, lamp]]]);
});
