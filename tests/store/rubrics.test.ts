import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { newId } from "../../server/store/db";
import { installSchema } from "../../server/store/schema";
import type { NewProposal } from "../../server/store/rubrics";
import { ME, OWNER, OWNER_KEY, result, setup, tips, visitor } from "./helpers";

const NEW = { label: "빛 방향", definition: "빛의 방향이 그대로인가?", requirement: "soft" as const };

/** One result with a written feedback and a failed check. */
async function start() {
  const context = await setup();
  const { merges, rubrics, demo, put } = context;
  const projectId = demo.project.id;
  const { id: sessionId } = await merges.start(ME, projectId, tips(demo)["material-study"]!);
  await merges.update(ME, sessionId, { userIntent: "합쳐 줘" });
  const attemptId = newId();
  await merges.begin(ME, sessionId, { attemptId, mode: "initial" });
  await merges.record(ME, sessionId, attemptId, result(await put("one")), "succeeded");
  const first = (await rubrics.state(ME, projectId)).versions[0]!;
  await merges.check(ME, sessionId, attemptId, first.criteria[0]!.id, "pass");
  await merges.check(ME, sessionId, attemptId, first.criteria[0]!.id, "needs_revision");
  await merges.begin(ME, sessionId, { attemptId: newId(), mode: "revise", sourceAttemptId: attemptId, feedback: "빛이 반대쪽에서 와", author: "말랑한 수달" });
  const state = await rubrics.state(ME, projectId);
  const feedbackIds = state.feedback.map((f) => f.id);
  const proposal = (items: NewProposal["items"]): NewProposal => ({ basedOn: 1, feedbackIds, groups: [{ problem: "빛", feedbackIds, coveredBy: null }], items, isMock: true, model: "m", config: null, actualPrompt: "p", error: null, durationMs: 5 });
  const item = { ...NEW, reason: "반복", replaces: null as string | null, feedbackIds };
  return { ...context, projectId, sessionId, attemptId, state, proposal, item };
}

test("a project starts with the recommended criteria, and the last check on a result counts", async () => {
  const { state } = await start();
  expect(state.versions).toMatchObject([{ number: 1, author: "" }]);
  const [shape] = state.versions[0]!.criteria;
  expect(state.checks).toEqual({ [shape!.id]: { pass: 0, needs_revision: 1, uncertain: 0 } });
  expect(state.feedback).toMatchObject([{ text: "빛이 반대쪽에서 와", author: "말랑한 수달", request: "합쳐 줘", failed: [shape!.label], attemptNumber: 1 }]);
});

test("a proposal changes nothing until a person decides, once", async () => {
  const { rubrics, projectId, proposal, item, state } = await start();
  const [shape] = state.versions[0]!.criteria;
  const proposed = await rubrics.addProposal(ME, projectId, proposal([item, { ...item, label: "형태", replaces: shape!.id }, { ...item, label: "거절할 것" }]));
  expect(proposed.versions).toHaveLength(1);
  expect(proposed.proposals[0]!.groups).toMatchObject([{ problem: "빛", coveredBy: null }]);
  const { id } = proposed.proposals[0]!;
  const yes = { ...NEW, accepted: true, reason: "" };
  await expect(rubrics.decide(ME, projectId, id, [yes], "Kim")).rejects.toMatchObject({ code: "undecided" });
  const decided = await rubrics.decide(ME, projectId, id, [{ ...yes, label: "빛 방향 유지" }, { ...yes, label: "형태" }, { ...yes, label: "거절할 것", accepted: false, reason: "취향" }], "Kim");
  const next = decided.versions[1]!;
  expect(next).toMatchObject({ number: 2, author: "Kim", proposalId: id });
  expect(next.criteria.map((c) => c.label)).toEqual(["형태", ...state.versions[0]!.criteria.slice(1).map((c) => c.label), "빛 방향 유지"]);
  expect(next.criteria[0]!.id, "a reworded criterion is a new one").not.toBe(shape!.id);
  expect(decided.versions[0]!.criteria, "old versions stay").toEqual(state.versions[0]!.criteria);
  expect(decided.proposals[0]!.decisions![2]).toMatchObject({ accepted: false, reason: "취향" });
  await expect(rubrics.decide(ME, projectId, id, [yes, yes, yes], "Kim")).rejects.toMatchObject({ code: "already_decided" });
});

test("rejecting everything keeps the criteria", async () => {
  const { rubrics, projectId, proposal, item } = await start();
  const { proposals } = await rubrics.addProposal(ME, projectId, proposal([item]));
  expect((await rubrics.decide(ME, projectId, proposals[0]!.id, [{ ...NEW, accepted: false, reason: "" }], "Kim")).versions).toHaveLength(1);
});

test("a proposal needs evidence that was really written in this project", async () => {
  const { rubrics, projectId, proposal, item } = await start();
  await expect(rubrics.addProposal(ME, projectId, proposal([{ ...item, feedbackIds: [] }]))).rejects.toMatchObject({ code: "no_evidence" });
  await expect(rubrics.addProposal(ME, projectId, proposal([{ ...item, feedbackIds: [newId()] }]))).rejects.toMatchObject({ code: "no_evidence" });
  await expect(rubrics.addProposal(ME, projectId, { ...proposal([]), feedbackIds: [newId()], groups: [] })).rejects.toMatchObject({ code: "not_found" });
  await expect(rubrics.addProposal(ME, projectId, proposal([{ ...item, replaces: "nope" }]))).rejects.toMatchObject({ code: "not_found" });
});

test("own edits make a version; unchanged criteria keep their id, and a stale page is refused", async () => {
  const { rubrics, projectId, state } = await start();
  const [a, b] = state.versions[0]!.criteria;
  const { versions } = await rubrics.save(ME, projectId, 1, [{ ...a!, requirement: "soft" }, { ...b!, definition: "다른 질문?" }, NEW], "정리", "Kim");
  expect(versions[1]!.criteria[0]).toMatchObject({ id: a!.id, requirement: "soft" });
  expect(versions[1]!.criteria[1]!.id).not.toBe(b!.id);
  await expect(rubrics.save(ME, projectId, 1, [NEW], "", "Kim")).rejects.toMatchObject({ code: "rubric_changed" });
  await expect(rubrics.save(ME, projectId, 2, versions[1]!.criteria, "", "Kim")).rejects.toMatchObject({ code: "no_change" });
  await expect(rubrics.save(ME, projectId, 2, [], "", "Kim")).rejects.toMatchObject({ code: "bad_criterion" });
  await expect(rubrics.save(ME, projectId, 2, [NEW, NEW], "", "Kim")).rejects.toMatchObject({ code: "bad_criterion" });
});

test("others can read the criteria but not change them, and a copy brings the current ones along", async () => {
  const { rubrics, merges, copies, repo, assets, projectId, sessionId, attemptId, proposal, item } = await start();
  const mine = await rubrics.save(ME, projectId, 1, [NEW], "", "Kim");
  const { proposals } = await rubrics.addProposal(ME, projectId, proposal([item]));
  const other = visitor("other");
  expect(await rubrics.state(other, projectId)).toMatchObject({ mine: false, versions: mine.versions });
  for (const attempt of [
    rubrics.save(other, projectId, 2, [NEW], "", "x"), rubrics.addProposal(other, projectId, proposal([item])),
    rubrics.decide(other, projectId, proposals[0]!.id, [{ ...NEW, accepted: true, reason: "" }], "x"), merges.check(other, sessionId, attemptId, mine.versions[1]!.criteria[0]!.id, "pass"),
  ]) await expect(attempt).rejects.toMatchObject({ status: 403 });
  const copy = await rubrics.state(other, await copies.fork(other, projectId));
  expect(copy).toMatchObject({ mine: true, proposals: [], feedback: [], versions: [{ number: 1, criteria: mine.versions[1]!.criteria }] });
  await assets.deleteProject(ME, projectId);
  await expect(repo.state(ME, projectId)).rejects.toMatchObject({ code: "not_found" });
});

test("the owner can add an accepted criterion for new projects; existing ones keep theirs", async () => {
  const { merges, rubrics, copies, repo, sample, item, proposal: _ } = await start();
  // The owner's own project, with one feedback.
  const { project, branches } = await repo.state(OWNER, sample.id);
  const session = await merges.start(OWNER, project.id, branches.find((b) => b.name === "material-study")!.commitId!);
  await merges.update(OWNER, session.id, { userIntent: "x" });
  const imported = await merges.importCandidate(OWNER, session.id, session.base.assetId);
  await merges.begin(OWNER, session.id, { attemptId: newId(), mode: "revise", sourceAttemptId: imported.attempts[0]!.id, feedback: "그림자" });
  const before = await rubrics.state(OWNER, project.id);
  const starter = before.common[0]!.criteria;
  expect(before).toMatchObject({ canEditCommon: true, common: [{ number: 1 }] });
  const waiting = await copies.fork(visitor("early"), sample.id); // has no stored criteria yet

  const feedbackIds = before.feedback.map((f) => f.id);
  const [shape] = starter;
  const items = [{ ...item, feedbackIds }, { ...item, feedbackIds, label: "형태 2", replaces: shape!.id }, { ...item, feedbackIds, label: "의자 팔걸이" }];
  const { proposals } = await rubrics.addProposal(OWNER, project.id, { basedOn: 1, feedbackIds, groups: [], items, isMock: true, model: "m", config: null, actualPrompt: "p", error: null, durationMs: 5 });
  const yes = { ...NEW, accepted: true, reason: "", common: true };
  const after = await rubrics.decide(OWNER, project.id, proposals[0]!.id, [yes, { ...yes, label: "형태 2" }, { ...yes, label: "의자 팔걸이", common: false }], "Kim");
  expect(after.versions[1]!.criteria).toHaveLength(starter.length + 2);
  expect(after.common.map((v) => v.criteria.map((c) => c.label))).toEqual([starter.map((c) => c.label), ["형태 2", ...starter.slice(1).map((c) => c.label), NEW.label]]);

  expect((await rubrics.state(visitor("early"), waiting)).versions[0]!.criteria, "made before the change").toEqual(starter);
  const { project: fresh } = await repo.createProject(ME, "New one");
  expect((await rubrics.state(ME, fresh.id)).versions).toMatchObject([{ number: 1, criteria: after.common[1]!.criteria, note: "공통 기준(v2)으로 시작" }]);

  const edited = await rubrics.saveCommon(OWNER, project.id, 2, [NEW], "", "Kim");
  expect(edited.common).toHaveLength(3);
  expect((await rubrics.state(ME, fresh.id)).versions[0]!.criteria).toEqual(after.common[1]!.criteria);
  await expect(rubrics.saveCommon(OWNER, project.id, 2, [NEW], "", "Kim")).rejects.toMatchObject({ code: "rubric_changed" });
});

test("a visitor cannot change the common criteria, and nothing is half saved", async () => {
  const { rubrics, projectId, proposal, item } = await start();
  const { proposals, common } = await rubrics.addProposal(ME, projectId, proposal([item]));
  await expect(rubrics.decide(ME, projectId, proposals[0]!.id, [{ ...NEW, accepted: true, reason: "", common: true }], "Kim")).rejects.toMatchObject({ code: "owner_only" });
  await expect(rubrics.saveCommon(ME, projectId, 1, [NEW], "", "Kim")).rejects.toMatchObject({ code: "owner_only" });
  expect(await rubrics.state(ME, projectId)).toMatchObject({ canEditCommon: false, common, versions: [{ number: 1 }], proposals: [{ decisions: null }] });
});

test("requests are checked before they reach the store", async () => {
  const { handle, projectId } = await start();
  const send = async (call: string, args: object) => (await handle(new Request("http://x/api/store", { method: "POST", headers: { "X-Creative-Git-Key": OWNER_KEY }, body: JSON.stringify({ call, args: { projectId, ...args } }) }))).status;
  expect(await send("rubric", {})).toBe(200);
  expect(await send("saveRubric", { basedOn: 1, criteria: "x", note: "", author: "a" })).toBe(400);
  expect(await send("saveRubric", { basedOn: 1, criteria: [{ ...NEW, requirement: "maybe" }], note: "", author: "a" })).toBe(400);
  expect(await send("addProposal", { proposal: { basedOn: 1, feedbackIds: ["x"], groups: [], items: [], isMock: true } })).toBe(400);
  expect(await send("decideProposal", { proposalId: newId(), decisions: [{ ...NEW, reason: "" }], author: "a" })).toBe(400);
});

test("a database from before this feature gets the new tables and keeps its projects", async () => {
  const { db, rubrics, repo, demo } = await setup();
  await db.script("drop table proposals, rubrics, common_rubrics cascade");
  expect(await installSchema(db)).toEqual(["schema-rubrics.sql", "schema-common.sql"]);
  expect(await installSchema(db)).toEqual([]);
  expect((await repo.state(ME, demo.project.id)).commits).toEqual(demo.commits);
  const starter = JSON.parse(readFileSync("rubrics/starter-v1.json", "utf8")).criteria;
  expect((await rubrics.state(ME, demo.project.id)).versions[0]!.criteria).toEqual(starter);
});
