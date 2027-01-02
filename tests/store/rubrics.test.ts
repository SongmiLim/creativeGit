import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { newId } from "../../server/store/db";
import { installSchema } from "../../server/store/schema";
import { fitsBase } from "../../server/loop";
import { usesToday } from "../../server/store/usage";
import type { NewProposal } from "../../server/store/rubrics";
import { csv, markdown } from "../../src/store/runlog";
import type { UsedCriterion } from "../../server/types";
import { ME, OWNER, OWNER_KEY, result, setup, tips, visitor } from "./helpers";

const NEW = { label: "빛 방향", definition: "빛의 방향이 그대로인가?", requirement: "soft" as const, prompt: "Keep the light." };
const STARTER = JSON.parse(readFileSync("rubrics/default-v2.json", "utf8")).criteria;

/** One result with a written feedback and a failed check, and a proposal the owner could record. */
async function start() {
  const context = await setup();
  const { merges, rubrics, demo, put } = context;
  const { id: sessionId } = await merges.start(ME, demo.project.id, tips(demo)["material-study"]!);
  await merges.update(ME, sessionId, { userIntent: "합쳐 줘" });
  const attemptId = newId();
  await merges.begin(ME, sessionId, { attemptId, mode: "initial" });
  await merges.record(ME, sessionId, attemptId, result(await put("one")), "succeeded");
  await merges.check(ME, sessionId, attemptId, "original_kept", "pass");
  await merges.check(ME, sessionId, attemptId, "original_kept", "needs_revision");
  const second = newId();
  await merges.begin(ME, sessionId, { attemptId: second, mode: "revise", sourceAttemptId: attemptId, feedback: "빛이 반대쪽에서 와", author: "말랑한 수달" });
  await merges.record(ME, sessionId, second, result(await put("two")), "succeeded");
  const state = await rubrics.manage(OWNER);
  const feedbackIds = state.feedback.map((f) => f.id);
  const proposal = (items: NewProposal["items"]): NewProposal => ({ basedOn: 1, feedbackIds, groups: [{ problem: "빛", feedbackIds, coveredBy: null }], items, isMock: true, model: "m", config: null, actualPrompt: "p", error: null, durationMs: 5 });
  const item = { ...NEW, reason: "반복", replaces: null as string | null, feedbackIds };
  return { ...context, sessionId, attemptId, state, proposal, item };
}
const used = (attempt: { parameters: Record<string, unknown> | null }) => attempt.parameters!.criteria as UsedCriterion[];

test("the default file has a set for each way of merging, all switched on, each with a sentence for the model", () => {
  expect(STARTER).toHaveLength(14);
  expect(((["A", "B", "mix"]) as const).map((base) => STARTER.filter((c: any) => !c.startsOff && fitsBase(c, base)).length)).toEqual([8, 8, 7]);
  for (const key of ["id", "label", "definition", "prompt"]) expect(new Set(STARTER.map((c: any) => c[key])).size, key).toBe(14);
});

test("a check from before the new default set keeps its name", async () => {
  const { db, rubrics, attemptId } = await start();
  await db.transaction((tx) => tx.query("update attempts set feedback = replace(feedback::text, 'original_kept', 'shape_kept')::jsonb where id = $1", [attemptId]));
  expect((await rubrics.manage(OWNER)).feedback[0]!.failed).toEqual(["형태 유지"]);
});

test("the overview has everyone's feedback and the last check on each result", async () => {
  const { state } = await start();
  expect(state.versions).toMatchObject([{ number: 1, author: "", criteria: STARTER }]);
  expect(state.checks).toEqual({ original_kept: { pass: 0, needs_revision: 1, uncertain: 0 } });
  expect(state.feedback).toMatchObject([{ text: "빛이 반대쪽에서 와", author: "말랑한 수달", request: "합쳐 줘", failed: ["원래 모양과 재질 그대로"], kept: false, source: { attemptNumber: 1, projectName: "Loop Sculpture" } }]);
});

test("anyone can read the feedback of open projects, but no personal criteria and nothing hidden", async () => {
  const { rubrics, repo, merges, demo, sessionId, attemptId } = await start();
  await rubrics.addPersonal(visitor("other"), "남의 취향", "Lee", null);
  expect((await rubrics.manage(visitor("other"))).feedback, "their own is there").toHaveLength(2);
  const open = await rubrics.manage(visitor("third"));
  expect(open).toMatchObject({ isOwner: false, feedback: [{ text: "빛이 반대쪽에서 와", kept: false }] });
  expect(open.feedback).toHaveLength(1);
  expect((await rubrics.manage(OWNER)).feedback).toHaveLength(2);
  await merges.saveNote(ME, sessionId, attemptId, "아직 쓰는 중");
  expect((await merges.detail(ME, sessionId)).attempts[0]!.draftNote).toBe("아직 쓰는 중");
  expect((await merges.detail(visitor("third"), sessionId)).attempts[0]!.draftNote).toBe("");
  await repo.setHidden(OWNER, demo.project.id, true);
  expect((await rubrics.manage(visitor("third"))).feedback).toEqual([]);
  expect((await rubrics.manage(OWNER)).feedback).toHaveLength(2);
});

test("a visitor sees proposals without what was built on private words", async () => {
  const { rubrics, proposal, item } = await start();
  await rubrics.addPersonal(visitor("other"), "남의 취향", "Lee", null);
  const ids = (await rubrics.manage(OWNER)).feedback.map((f) => f.id);
  const secret = ids[1]!;
  const mixed = { ...item, label: "섞인 것", reason: "남의 취향이 반복됨", feedbackIds: ids };
  await rubrics.addProposal(OWNER, { ...proposal([item, mixed]), feedbackIds: ids, groups: [{ problem: "취향", feedbackIds: [secret], coveredBy: null }, { problem: "빛", feedbackIds: ids, coveredBy: null }], actualPrompt: "남의 취향" });
  const seen = await rubrics.manage(ME);
  expect(seen.proposals[0]).toMatchObject({ groups: [{ problem: "빛", feedbackIds: [ids[0]] }], items: [{ reason: "반복" }, { reason: "", feedbackIds: [ids[0]] }] });
  expect(JSON.stringify(seen)).not.toContain("남의 취향");
  expect(JSON.stringify(seen)).not.toContain(secret);
  expect((await rubrics.manage(OWNER)).proposals[0]!.actualPrompt).toBe("남의 취향");
});

test("files for Excel and Markdown survive awkward text", () => {
  const table = { head: ["a"], rows: [["=1+1"], ['x"y'], ["p|q\nr"], [null]] };
  expect(csv(table)).toBe('\uFEFF"a"\r\n"\'=1+1"\r\n"x""y"\r\n"p|q\nr"\r\n""');
  expect(markdown("t", table)).toContain("| p\\|q<br>r |");
});

test("personal criteria belong to one browser, can be removed, and are counted by person for the owner", async () => {
  const { rubrics, state } = await start();
  const other = visitor("other");
  const feedbackId = state.feedback[0]!.id;
  await rubrics.addPersonal(ME, " 그림자는\n연하게 ", "Kim", feedbackId);
  const { personal } = await rubrics.addPersonal(ME, "그림자는 연하게", "Kim", null); // the same words again
  expect(personal).toMatchObject([{ text: "그림자는 연하게", feedbackId }]);
  expect((await rubrics.criteria(other)).personal).toEqual([]);
  await expect(rubrics.removePersonal(other, personal[0]!.id)).rejects.toMatchObject({ code: "not_found" });
  await rubrics.addPersonal(other, "그림자 약하게", "Lee", null);
  const { feedback } = await rubrics.manage(OWNER);
  expect(feedback, "one that repeats a feedback only marks it").toHaveLength(2);
  expect(feedback).toMatchObject([{ id: feedbackId, kept: true, person: feedback[0]!.person }, { text: "그림자 약하게", kept: true, source: null }]);
  expect(feedback[1]!.person).not.toBe(feedback[0]!.person);
  expect((await rubrics.removePersonal(ME, personal[0]!.id)).personal).toEqual([]);
  expect((await rubrics.manage(OWNER)).feedback[0]!.kept).toBe(false);
  await expect(rubrics.addPersonal(ME, "  ", "Kim", null)).rejects.toMatchObject({ code: "bad_criterion" });
  await expect(rubrics.addPersonal({ keyHash: null, isOwner: false }, "x", "Kim", null)).rejects.toMatchObject({ status: 401 });
  for (let i = 0; i < 20; i++) await rubrics.addPersonal(ME, `기준 ${i}`, "Kim", null);
  await expect(rubrics.addPersonal(ME, "하나 더", "Kim", null)).rejects.toMatchObject({ code: "too_many" });
});

test("an attempt gets the criteria that are switched on, and keeps their wording for a repeat", async () => {
  const { rubrics, merges, sessionId, put } = await start();
  const mine = (await rubrics.addPersonal(ME, "그림자는 연하게", "Kim", null)).personal[0]!.id;
  const theirs = (await rubrics.addPersonal(visitor("other"), "남의 기준", "Lee", null)).personal[0]!.id;
  const criteria = [mine, theirs, "finish_clean", "original_kept", "gone"];
  const run = async (request: object) => {
    const attemptId = newId();
    const job = await merges.begin(ME, sessionId, { attemptId, mode: "initial", criteria, ...request });
    const session = await merges.record(ME, sessionId, attemptId, result(await put(attemptId)), "succeeded");
    return { job, attempt: session.attempts.at(-1)! };
  };
  const text = (id: string) => STARTER.find((c: any) => c.id === id).prompt;
  const first = await run({});
  const sent = ({ job }: { job: { criteria: { text: string }[] } }) => job.criteria.map((c) => c.text);
  expect(sent(first), "common first; unknown ones and other people's are left out").toEqual([text("original_kept"), text("finish_clean"), "그림자는 연하게"]);
  expect(used(first.attempt)).toMatchObject([{ id: "original_kept", label: "원래 모양과 재질 그대로", personal: false }, { id: "finish_clean" }, { id: mine, personal: true }]);
  expect(first.attempt.parameters, "the generator's own parameters stay").toMatchObject({ base: "A", size: 1 });
  expect(sent(await run({ base: "mix" })), "nothing is kept as it was in a mix").toEqual([text("finish_clean"), "그림자는 연하게"]);
  expect(sent(await run({ base: "mix", criteria: ["original_kept", "both_visible"] }))).toEqual([text("both_visible")]);
  expect(sent(await run({ criteria: ["original_kept", "both_visible"] })), "and nothing is blended otherwise").toEqual([text("original_kept")]);

  await rubrics.removePersonal(ME, mine);
  await rubrics.save(OWNER, 1, [NEW], "", "Kim");
  expect((await run({ mode: "regenerate", sourceAttemptId: first.attempt.id, criteria: [] })).job.criteria).toEqual(first.job.criteria);
  expect((await run({})).job.criteria).toEqual([]);
  expect((await run({ criteria: undefined })).job.criteria).toEqual([]);
});

test("a proposal changes nothing until the owner decides, once", async () => {
  const { rubrics, proposal, item } = await start();
  const proposed = await rubrics.addProposal(OWNER, proposal([item, { ...item, label: "형태", replaces: "original_kept" }, { ...item, label: "거절할 것" }]));
  expect(proposed.versions).toHaveLength(1);
  expect(proposed.proposals[0]!).toMatchObject({ groups: [{ problem: "빛", coveredBy: null }], decisions: null });
  const { id } = proposed.proposals[0]!;
  const yes = { ...NEW, accepted: true, reason: "" };
  await expect(rubrics.decide(OWNER, id, [yes], "Kim")).rejects.toMatchObject({ code: "undecided" });
  const decided = await rubrics.decide(OWNER, id, [{ ...yes, label: "빛 방향 유지" }, { ...yes, label: "형태" }, { ...yes, label: "거절할 것", accepted: false, reason: "취향" }], "Kim");
  const next = decided.versions[1]!;
  expect(next).toMatchObject({ number: 2, author: "Kim", proposalId: id });
  expect(next.criteria).toHaveLength(15);
  expect(next.criteria.at(-1)).toMatchObject({ label: "빛 방향 유지", prompt: "Keep the light." });
  const shape = next.criteria.find((c) => c.label === "형태")!;
  expect(shape.id, "a reworded criterion is a new one").not.toBe("original_kept");
  expect(shape, "but stays in its place").toMatchObject({ group: "원래 그대로", onlyWithBase: true });
  expect(decided.versions[0]!.criteria, "old versions stay").toEqual(STARTER);
  expect(decided.proposals[0]!.decisions![2]).toMatchObject({ accepted: false, reason: "취향" });
  await expect(rubrics.decide(OWNER, id, [yes, yes, yes], "Kim")).rejects.toMatchObject({ code: "already_decided" });
  expect((await rubrics.criteria(ME)).common, "everyone uses the new version").toEqual(next.criteria);
});

test("rejecting everything keeps the criteria", async () => {
  const { rubrics, proposal, item } = await start();
  const { proposals } = await rubrics.addProposal(OWNER, proposal([item]));
  expect((await rubrics.decide(OWNER, proposals[0]!.id, [{ ...NEW, accepted: false, reason: "" }], "Kim")).versions).toHaveLength(1);
});

test("a proposal needs evidence that someone really wrote", async () => {
  const { rubrics, proposal, item } = await start();
  await expect(rubrics.addProposal(OWNER, proposal([{ ...item, feedbackIds: [] }]))).rejects.toMatchObject({ code: "no_evidence" });
  await expect(rubrics.addProposal(OWNER, proposal([{ ...item, feedbackIds: [newId()] }]))).rejects.toMatchObject({ code: "no_evidence" });
  await expect(rubrics.addProposal(OWNER, { ...proposal([]), feedbackIds: [newId()], groups: [] })).rejects.toMatchObject({ code: "not_found" });
  await expect(rubrics.addProposal(OWNER, proposal([{ ...item, replaces: "nope" }]))).rejects.toMatchObject({ code: "not_found" });
});

test("own edits make a version; unchanged criteria keep their id, and a stale page is refused", async () => {
  const { rubrics } = await start();
  const [a, b] = STARTER;
  const { versions } = await rubrics.save(OWNER, 1, [{ ...a, requirement: "soft", startsOff: true }, { ...b, definition: "다른 질문?" }, NEW], "정리", "Kim");
  expect(versions[1]!.criteria[0]).toMatchObject({ id: a.id, requirement: "soft", startsOff: true, group: a.group });
  expect(versions[1]!.criteria[1]!.id).not.toBe(b.id);
  await expect(rubrics.save(OWNER, 1, [NEW], "", "Kim")).rejects.toMatchObject({ code: "rubric_changed" });
  await expect(rubrics.save(OWNER, 2, versions[1]!.criteria, "", "Kim")).rejects.toMatchObject({ code: "no_change" });
  await expect(rubrics.save(OWNER, 2, [], "", "Kim")).rejects.toMatchObject({ code: "bad_criterion" });
  await expect(rubrics.save(OWNER, 2, [NEW, NEW], "", "Kim")).rejects.toMatchObject({ code: "bad_criterion" });
});

test("a visitor can do everything with the common criteria, and going back restores the same ones", async () => {
  const { rubrics, proposal, item } = await start();
  const { proposals, versions } = await rubrics.addProposal(ME, proposal([item]));
  await rubrics.decide(ME, proposals[0]!.id, [{ ...NEW, accepted: true, reason: "" }], "x");
  await rubrics.save(visitor("other"), 2, [NEW], "", "x");
  const after = await rubrics.save(ME, 3, versions[0]!.criteria, "v1으로 되돌림", "x");
  expect(after.versions).toHaveLength(4);
  const known = (list: any[]) => list.map((c) => [c.id, c.group, c.prompt, Boolean(c.startsOff)]);
  expect(known(after.versions[3]!.criteria)).toEqual(known(STARTER));
  await expect(rubrics.save({ keyHash: null, isOwner: false }, 4, [NEW], "", "x")).rejects.toMatchObject({ status: 401 });
});

test("requests are checked before they reach the store", async () => {
  const { handle, demo } = await start();
  const send = async (call: string, args: object, key = OWNER_KEY) => (await handle(new Request("http://x/api/store", { method: "POST", headers: { "X-Creative-Git-Key": key }, body: JSON.stringify({ call, args }) }))).status;
  expect(await send("criteria", {})).toBe(200);
  expect(await send("manage", {})).toBe(200);
  expect(await send("manage", {}, "someone".padEnd(43, "0"))).toBe(200);
  expect(await send("projectHistory", { projectId: demo.project.id })).toBe(200);
  expect(await send("saveCommon", { basedOn: 1, criteria: "x", note: "", author: "a" })).toBe(400);
  expect(await send("saveCommon", { basedOn: 1, criteria: [{ ...NEW, requirement: "maybe" }], note: "", author: "a" })).toBe(400);
  expect(await send("addPersonal", { text: 3, author: "a" })).toBe(400);
  expect(await send("addPersonal", { text: "x", author: "a", feedbackId: "x" })).toBe(400);
  expect(await send("addProposal", { proposal: { basedOn: 1, feedbackIds: ["x"], groups: [], items: [], isMock: true } })).toBe(400);
  expect(await send("decideProposal", { proposalId: newId(), decisions: [{ ...NEW, reason: "" }], author: "a" })).toBe(400);
});

test("today's images are counted by model", async () => {
  const { db } = await start();
  expect([await usesToday(db)("mock"), await usesToday(db)("other")]).toEqual([2, 0]);
  await db.transaction((tx) => tx.query("update attempts set created_at = now() - interval '25 hours'"));
  expect(await usesToday(db)("mock")).toBe(0);
});

test("a database from before this feature gets the new tables and keeps its projects", async () => {
  const { db, rubrics, repo, demo } = await setup();
  await db.script("drop table proposals, rubrics, common_rubrics, criteria_records cascade");
  expect(await installSchema(db)).toEqual(["schema-rubrics.sql", "schema-common.sql", "schema-records.sql"]);
  expect(await installSchema(db)).toEqual([]);
  expect((await repo.state(ME, demo.project.id)).commits).toEqual(demo.commits);
  expect((await rubrics.criteria(ME)).common).toEqual(STARTER);
});
