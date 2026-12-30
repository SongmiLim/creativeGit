import { expect, test } from "vitest";
import type { BeginRequest } from "../../server/store/merges";
import { newId } from "../../server/store/db";
import { sessionMarkdown } from "../../src/store/runlog";
import { ME, result, setup, tips, visitor } from "./helpers";

/** A = form-study (HEAD), B = material-study, with a request written. */
async function start() {
  const context = await setup();
  const { merges, demo, put, repo } = context;
  const { id } = await merges.start(ME, demo.project.id, tips(demo)["material-study"]!);
  const s = await merges.update(ME, id, { userIntent: "A의 형태 + B의 재질" });
  let count = 0;
  const begin = async (request: Omit<BeginRequest, "attemptId">) => {
    const attemptId = newId();
    return { attemptId, job: await merges.begin(ME, id, { attemptId, ...request }) };
  };
  /** What a browser does for one generation. */
  const generate = async (request: Omit<BeginRequest, "attemptId">) => {
    const { attemptId } = await begin(request);
    await merges.record(ME, id, attemptId, result(await put(`candidate ${++count}`)));
    return merges.record(ME, id, attemptId, { evaluation: { rubricVersion: "r", evaluatorModel: "mock", isMock: true, rows: [] }, durationMs: 20 }, "succeeded");
  };
  return { ...context, s, begin, generate, state: () => repo.state(ME, demo.project.id) };
}

test("generate, revise and approve create a two-parent commit", async () => {
  const { merges, generate, state, demo, begin, put } = await start();
  let s = await generate({ mode: "initial" });
  const first = s.attempts[0]!;
  expect(s.status).toBe("review");
  expect(first).toMatchObject({ isMock: true, seed: 2 ** 31 - 1, cost: 0.0125, durationMs: 20, parameters: { size: 1 }, evaluation: { isMock: true } });
  expect((await state()).commits, "attempts must not appear in the graph").toEqual(demo.commits);

  const { attemptId, job } = await begin({ mode: "revise", sourceAttemptId: first.id, feedback: "형태를 A처럼", continueFrom: true });
  expect(job).toMatchObject({ feedback: ["형태를 A처럼"], sequence: 1, userIntent: "A의 형태 + B의 재질", inputAssetIds: [s.base.assetId, s.incoming.assetId, first.assetId] });
  s = await merges.record(ME, s.id, attemptId, result(await put("second")), "succeeded");
  const second = s.attempts[1]!;
  expect(second).toMatchObject({ parentAttemptId: first.id, inputAssetIds: job.inputAssetIds, usedFeedbackIds: [s.attempts[0]!.feedback[0]!.id] });

  const { mergedCommitId } = await merges.approve(ME, s.id, second.id, "Merge", "Kim", "merged");
  const after = await state();
  expect(after.commits.at(-1)).toMatchObject({
    id: mergedCommitId, parents: [s.base.id, s.incoming.id], assetId: second.assetId, author: "Kim", mergeSessionId: s.id, acceptedAttemptId: second.id,
  });
  expect(tips(after)).toEqual({ ...tips(demo), merged: mergedCommitId });
  expect(after.head).toEqual({ branch: "merged", commitId: mergedCommitId });
  expect(after.commits.slice(0, -1)).toEqual(demo.commits);
});

test("others can read a merge but not touch it", async () => {
  const { merges, generate, s } = await start();
  const done = await generate({ mode: "initial" });
  const other = visitor("other");
  expect(await merges.detail(other, s.id)).toEqual(done);
  const attempt = done.attempts[0]!.id;
  const tries = [
    merges.update(other, s.id, { userIntent: "x" }), merges.abandon(other, s.id), merges.begin(other, s.id, { attemptId: newId(), mode: "initial" }),
    merges.record(other, s.id, attempt, { error: "x" }, "failed"), merges.recover(other, s.id, attempt), merges.cancelAttempt(other, s.id, attempt),
    merges.importCandidate(other, s.id, done.base.assetId), merges.saveNote(other, s.id, attempt, "x"), merges.judge(other, s.id, attempt, "coherence", "agree"),
    merges.approve(other, s.id, attempt, "x", "x", "x"),
  ];
  for (const outcome of await Promise.allSettled(tries)) expect(outcome).toMatchObject({ status: "rejected", reason: { code: "read_only" } });
  expect(await merges.detail(ME, s.id)).toEqual(done);
});

test("merging into the current branch moves only that branch", async () => {
  const { merges, generate, state, demo } = await start();
  const s = await generate({ mode: "initial" });
  const { mergedCommitId } = await merges.approve(ME, s.id, s.attempts[0]!.id, "Merge", "Kim", null);
  expect(tips(await state())).toEqual({ ...tips(demo), "form-study": mergedCommitId });
});

test("approving an older candidate uses its image and request", async () => {
  const { merges, generate, state } = await start();
  await generate({ mode: "initial" });
  const s = await generate({ mode: "initial" });
  const [first, second] = s.attempts;
  expect(first!.assetId).not.toBe(second!.assetId);
  await merges.update(ME, s.id, { userIntent: "edited afterwards" });
  await merges.approve(ME, s.id, first!.id, "Merge", "Kim", "merged");
  const after = await state();
  expect(after.commits.at(-1)!.assetId).toBe(first!.assetId);
  expect(after.sessions[0]!.userIntent).toBe(first!.userIntent);
});

test("a double approval creates one commit, and the session is closed", async () => {
  const { merges, generate, state, begin } = await start();
  const s = await generate({ mode: "initial" });
  const id = s.attempts[0]!.id;
  const results = await Promise.allSettled([merges.approve(ME, s.id, id, "Merge", "Kim", "one"), merges.approve(ME, s.id, id, "Merge", "Kim", "two")]);
  expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect((await state()).commits).toHaveLength(6);
  await expect(begin({ mode: "initial" })).rejects.toThrow("이미 완료한");
});

test("a failed approval changes nothing", async () => {
  const { merges, generate, state } = await start();
  const s = await generate({ mode: "initial" });
  const before = await state();
  const id = s.attempts[0]!.id;
  await expect(merges.approve(ME, s.id, id, "Merge", "Kim", "main")).rejects.toThrow("이미 있습니다");
  await expect(merges.approve(ME, s.id, id, " ", "Kim", "ok")).rejects.toThrow("설명");
  await expect(merges.approve(ME, s.id, id, "Merge", "", "ok")).rejects.toThrow("닉네임");
  expect(await state()).toEqual(before);
  expect(await merges.detail(ME, s.id)).toEqual(s);
});

test("a branch that moved is never overwritten", async () => {
  const { merges, generate, state, demo, commit, s: { id } } = await start();
  await generate({ mode: "initial" });
  const tip = tips(demo)["form-study"]!;
  const { commitId } = await commit({ branch: "form-study", expectedTip: tip });
  const s = await merges.detail(ME, id);
  expect(s.currentBranchProblem).toContain("새 버전");
  expect(s.base.id, "A stays fixed").toBe(tip);
  await expect(merges.approve(ME, s.id, s.attempts[0]!.id, "Merge", "Kim", null)).rejects.toThrow("새 브랜치");
  expect(tips(await state())["form-study"]).toBe(commitId);
  await merges.approve(ME, s.id, s.attempts[0]!.id, "Merge", "Kim", "merged");
});

test("a detached HEAD can only merge to a new branch, and HEAD cannot merge with itself", async () => {
  const { merges, repo, demo, put } = await setup();
  const { id } = demo.project;
  await expect(merges.start(ME, id, demo.head.commitId!)).rejects.toThrow("현재 버전이 아닌");
  await repo.checkout(ME, id, { commitId: demo.commits[1]!.id });
  let s = await merges.start(ME, id, tips(demo).main!);
  s = await merges.importCandidate(ME, s.id, await put());
  await expect(merges.approve(ME, s.id, s.attempts[0]!.id, "Merge", "Kim", null)).rejects.toThrow("이어지지 않은");
  await merges.approve(ME, s.id, s.attempts[0]!.id, "Merge", "Kim", "merged");
});

test("only one generation runs at a time", async () => {
  const { begin, merges, s } = await start();
  const results = await Promise.allSettled([begin({ mode: "initial" }), begin({ mode: "initial" })]);
  expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect((await merges.detail(ME, s.id)).attempts).toHaveLength(1);
});

test("a result that arrives after Cancel is recorded but stays cancelled", async () => {
  const { begin, merges, s, put } = await start();
  const { attemptId } = await begin({ mode: "initial" });
  expect((await merges.cancelAttempt(ME, s.id, attemptId)).status).toBe("draft");
  const after = await merges.record(ME, s.id, attemptId, result(await put("late")), "succeeded");
  expect(after).toMatchObject({ status: "draft", attempts: [{ status: "cancelled", assetId: expect.any(String) }] });
  await expect(merges.approve(ME, s.id, attemptId, "Merge", "Kim", "x")).rejects.toThrow("완성된 결과");
});

test("a finished attempt cannot be rewritten", async () => {
  const { generate, merges, put } = await start();
  const s = await generate({ mode: "initial" });
  const other = await put("other");
  await expect(merges.record(ME, s.id, s.attempts[0]!.id, result(other), "succeeded")).rejects.toMatchObject({ code: "already_finished" });
  await expect(merges.record(ME, s.id, s.attempts[0]!.id, { error: "x" }, "failed")).rejects.toMatchObject({ code: "already_finished" });
  expect(await merges.detail(ME, s.id)).toEqual(s);
});

test("an abandoned attempt fails, unless its image had already arrived", async () => {
  const { begin, merges, s, put } = await start();
  const first = await begin({ mode: "initial" });
  await merges.recover(ME, s.id, first.attemptId);
  expect(await merges.detail(ME, s.id)).toMatchObject({ status: "error", attempts: [{ status: "failed" }] });
  const second = await begin({ mode: "initial" });
  await merges.record(ME, s.id, second.attemptId, result(await put("done")));
  await merges.recover(ME, s.id, second.attemptId);
  expect(await merges.detail(ME, s.id), "a finished image is not lost").toMatchObject({ status: "review", attempts: [{}, { status: "succeeded" }] });
});

test("revising starts from the originals with all feedback so far, unless it continues from a result", async () => {
  const { merges, generate, begin } = await start();
  let s = await generate({ mode: "initial" });
  s = await generate({ mode: "revise", sourceAttemptId: s.attempts[0]!.id, feedback: "one", base: "A" });
  await merges.check(ME, s.id, s.attempts[1]!.id, "shape_kept", "pass");
  s = await generate({ mode: "revise", sourceAttemptId: s.attempts[1]!.id, feedback: "two", base: "B" });
  const third = s.attempts[2]!;
  expect(third).toMatchObject({ parentAttemptId: null, inputAssetIds: [s.incoming.assetId, s.base.assetId], parameters: { base: "B", size: 1 } });
  expect(third.usedFeedbackIds).toEqual([s.attempts[0]!.feedback[0]!.id, s.attempts[1]!.feedback.find((f) => f.text === "two")!.id]);

  s = await generate({ mode: "regenerate", sourceAttemptId: third.id, base: "A" });
  expect(s.attempts[3], "the recorded base is repeated").toMatchObject({ inputAssetIds: third.inputAssetIds, usedFeedbackIds: third.usedFeedbackIds, parameters: { base: "B" } });
  s = await generate({ mode: "revise", sourceAttemptId: third.id, base: "mix" });
  expect(s.attempts[4], "no new text is needed when there is earlier feedback").toMatchObject({ usedFeedbackIds: third.usedFeedbackIds, parameters: { base: "mix" } });

  for (let i = 0; i < 3; i++) s = await generate({ mode: "revise", sourceAttemptId: s.attempts[0]!.id, feedback: String(i).repeat(3000) });
  const { job } = await begin({ mode: "revise", sourceAttemptId: s.attempts[0]!.id, feedback: "last" });
  expect(job.feedback.map((f) => f.slice(0, 4)), "too much text: the oldest is left out").toEqual(["1111", "2222", "last"]);
});

test("regenerate repeats the recorded conditions", async () => {
  const { merges, generate } = await start();
  let s = await generate({ mode: "initial" });
  s = await generate({ mode: "revise", sourceAttemptId: s.attempts[0]!.id, feedback: "더 선명하게" });
  await merges.update(ME, s.id, { userIntent: "changed later" });
  s = await generate({ mode: "regenerate", sourceAttemptId: s.attempts[1]!.id });
  const { userIntent, inputAssetIds, usedFeedbackIds, parentAttemptId, id } = s.attempts[1]!;
  expect(s.attempts[2]).toMatchObject({ userIntent, inputAssetIds, usedFeedbackIds, parentAttemptId, repeatedAttemptId: id });
});

test("incomplete requests create no attempt", async () => {
  const { merges, generate, begin } = await start();
  const s = await generate({ mode: "initial" });
  await expect(begin({ mode: "revise", sourceAttemptId: s.attempts[0]!.id, feedback: " " })).rejects.toThrow();
  await expect(begin({ mode: "regenerate" })).rejects.toThrow();
  await merges.update(ME, s.id, { userIntent: "  " });
  await expect(begin({ mode: "initial" })).rejects.toThrow("어떻게 합칠지");
  expect((await merges.detail(ME, s.id)).attempts).toHaveLength(1);
});

test("judgments are appended, and the Markdown log labels mock results", async () => {
  const { merges, generate } = await start();
  let s = await generate({ mode: "initial" });
  const id = s.attempts[0]!.id;
  await merges.judge(ME, s.id, id, "coherence", "agree");
  s = await merges.judge(ME, s.id, id, "coherence", "disagree");
  expect(s.attempts[0]!.feedback.map((f) => f.judgment)).toEqual(["agree", "disagree"]);
  await expect(merges.judge(ME, s.id, id, "nope", "agree")).rejects.toThrow("찾을 수 없습니다");
  const text = sessionMarkdown(s);
  expect(text).toContain("MOCK, not a real evaluation");
  expect(text).toContain("> A의 형태 + B의 재질");
});

test("a merge survives archiving B's branch, and approving it brings B back to the graph", async () => {
  const { repo, merges, demo, put } = await setup();
  const { id } = demo.project;
  const tip = tips(demo)["material-study"]!;
  const session = await merges.start(ME, id, tip);
  expect((await repo.archiveBranch(ME, id, "material-study")).commits).toHaveLength(3);
  const { attempts } = await merges.importCandidate(ME, session.id, await put("candidate"));
  await merges.approve(ME, session.id, attempts[0]!.id, "Merged", "Kim", "merged");
  const state = await repo.state(ME, id);
  expect(state.commits).toHaveLength(6);
  expect(state.commits.at(-1)!.parents[1]).toBe(tip);
});

test("two unrelated images merge into a commit whose only origins are those two", async () => {
  const { repo, merges, demo, commit, put } = await setup();
  const { id } = demo.project;
  const begin = (name: string) => commit({ message: name, branch: name, expectedTip: null, createBranch: true }, name);
  const lamp = (await begin("lamp")).commitId;
  const mushroom = (await begin("mushroom")).commitId; // now HEAD
  const session = await merges.start(ME, id, lamp);
  const { attempts } = await merges.importCandidate(ME, session.id, await put("both"));
  await merges.approve(ME, session.id, attempts[0]!.id, "Lamp mushroom", "Kim", "lamp-mushroom");
  for (const name of ["form-study", "main", "material-study"]) await repo.archiveBranch(ME, id, name);
  const state = await repo.state(ME, id);
  expect(state.commits.map((c) => [c.message, c.parents])).toEqual([["lamp", []], ["mushroom", []], ["Lamp mushroom", [mushroom, lamp]]]);
});
