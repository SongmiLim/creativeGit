import { expect, test } from "vitest";
import type { MergeConfig } from "../../server/config";
import { newId } from "../../server/store/db";
import type { Evaluation, Session } from "../../server/types";
import { config, ME, result, setup, tips, visitor } from "./helpers";

const looped = { ...config, workflow: { ...config.workflow, loop: { maxRetries: 2, passPercent: 80 } } } as MergeConfig;
const criteria = [{ id: "hard", label: "꼭", definition: "d", requirement: "hard" as const }, { id: "soft", label: "가능하면", definition: "d", requirement: "soft" as const }];
const check = (hard: number, soft: number): Evaluation => ({
  rubricVersion: "always-v0", evaluatorModel: "judge", isMock: false, criteria,
  rows: [["hard", hard] as const, ["soft", soft] as const].map(([id, score]) => ({ criterionId: id, verdict: score === 2 ? "pass" as const : "needs_revision" as const, score, evidence: "이유", ...(score < 2 && { suggestedChange: `${id} ${score}` }) })),
});

async function start() {
  const context = await setup();
  const { merges, demo, put } = context;
  const { id } = await merges.start(ME, demo.project.id, tips(demo)["material-study"]!);
  await merges.update(ME, id, { userIntent: "섞어 줘" });
  let made = 0;
  const image = async (attemptId: string) => merges.record(ME, id, attemptId, { ...result(await put(`round ${++made}`)), config: looped });
  /** Runs a whole loop with these scores, like a browser. Returns the jobs the server asked for. */
  const loop = async (first: string, scores: [number, number][]) => {
    const jobs = [];
    let current: string | null = first;
    for (const [hard, soft] of scores) {
      expect(current, "the loop stopped early").not.toBeNull();
      await image(current!);
      const next = newId();
      const { job } = await merges.advance(ME, id, current!, { evaluation: check(hard, soft), durationMs: 5 }, next);
      if (job) jobs.push(job);
      current = job ? next : null;
    }
    expect(current, "the loop went on").toBeNull();
    return jobs;
  };
  const begin = async (request: object = { mode: "initial", base: "A", criteria: ["original_kept"] }) => {
    const attemptId = newId();
    await merges.begin(ME, id, { attemptId, ...request } as any);
    return attemptId;
  };
  return { ...context, id, begin, image, loop, detail: () => merges.detail(ME, id) };
}
const shown = (s: Session) => s.attempts.find((a) => a.id === s.selectedAttemptId)!.number;

test("a passing image is shown at once", async () => {
  const { begin, loop, detail } = await start();
  expect(await loop(await begin(), [[2, 2]])).toEqual([]);
  expect(await detail()).toMatchObject({ status: "review", attempts: [{ status: "succeeded", evaluation: { criteria } }] });
});

test("below the bar the next try starts from the originals with the reasons, and the passing one is shown", async () => {
  const { begin, loop, detail } = await start();
  const jobs = await loop(await begin(), [[0, 1], [1, 2], [2, 2]]);
  expect(jobs.map((j) => j.notes)).toEqual([["hard 0", "soft 1"], ["hard 1", "soft 1"]]);
  const s = await detail();
  expect(jobs[0]).toMatchObject({ base: "A", inputAssetIds: [s.base.assetId, s.incoming.assetId], userIntent: "섞어 줘", feedback: [], sequence: 1, criteria: [{ id: "original_kept", requirement: "hard" }], session: { status: "running" } });
  expect(s.status).toBe("review");
  expect(shown(s)).toBe(3);
  expect(s.attempts.map((a) => a.parameters?.auto)).toEqual([undefined, { first: s.attempts[0]!.id, round: 1 }, { first: s.attempts[0]!.id, round: 2 }]);
});

test("a worse try does not end the loop, the limit does, and the best one is shown", async () => {
  const { begin, loop, detail } = await start();
  await loop(await begin(), [[0, 0], [0, 1], [1, 1]]);
  expect(shown(await detail())).toBe(3);
  await loop(await begin(), [[1, 1], [0, 1], [0, 0]]);
  expect(shown(await detail())).toBe(4);
  expect((await detail()).attempts).toHaveLength(6);
});

test("a failed check or a failed retry still leaves the person with an image", async () => {
  const { merges, begin, image, id, detail } = await start();
  const first = await begin();
  await image(first);
  expect(await merges.advance(ME, id, first, { error: "한도" }, newId())).toEqual({ job: null });
  expect(await detail()).toMatchObject({ status: "review", attempts: [{ status: "succeeded", error: "한도", evaluation: null }] });

  const second = await begin();
  await image(second);
  const retry = newId();
  await merges.advance(ME, id, second, { evaluation: check(0, 0) }, retry);
  await merges.record(ME, id, retry, { error: "quota" }, "failed");
  const s = await detail();
  expect([s.status, shown(s)]).toEqual(["review", 2]);

  const third = await begin();
  await image(third);
  const closed = newId();
  await merges.advance(ME, id, third, { evaluation: check(0, 0) }, closed);
  await merges.recover(ME, id, closed); // the tab was closed
  expect(await detail()).toMatchObject({ status: "review", selectedAttemptId: third });
});

test("cancelling ends the loop, and only the creator can move it on, once", async () => {
  const { merges, begin, image, id, detail } = await start();
  const first = await begin();
  await expect(merges.advance(ME, id, first, { evaluation: check(0, 0) }, newId())).rejects.toMatchObject({ code: "already_finished" }); // no image yet
  await image(first);
  await expect(merges.advance(visitor("other"), id, first, { evaluation: check(0, 0) }, newId())).rejects.toMatchObject({ code: "read_only" });
  await merges.cancelAttempt(ME, id, first);
  expect(await merges.advance(ME, id, first, { evaluation: check(0, 0) }, newId())).toEqual({ job: null });
  await expect(merges.advance(ME, id, first, { evaluation: check(0, 0) }, newId())).rejects.toMatchObject({ code: "already_finished" });
  expect((await detail()).attempts).toMatchObject([{ status: "cancelled", evaluation: { evaluatorModel: "judge" } }]);
});

test("stopping a retry shows the best image so far", async () => {
  const { merges, begin, image, id, detail } = await start();
  const first = await begin();
  await image(first);
  const retry = newId();
  await merges.advance(ME, id, first, { evaluation: check(1, 1) }, retry);
  await merges.cancelAttempt(ME, id, retry);
  expect(await detail()).toMatchObject({ status: "review", selectedAttemptId: first });
});

test("the person's feedback stays with every retry, repeating keeps the notes, and AI rows can be judged", async () => {
  const { merges, begin, loop, id, detail } = await start();
  await loop(await begin(), [[2, 2]]);
  const [first] = (await detail()).attempts;
  const jobs = await loop(await begin({ mode: "revise", sourceAttemptId: first!.id, feedback: "더 붉게" }), [[1, 1], [2, 2]]);
  expect(jobs[0]).toMatchObject({ feedback: ["더 붉게"], notes: ["hard 1", "soft 1"] });
  const auto = (await detail()).attempts.at(-1)!;
  const again = await begin({ mode: "regenerate", sourceAttemptId: auto.id });
  const s = await detail();
  expect(s.attempts.at(-1)!.parameters).toMatchObject({ notes: auto.parameters!.notes });
  expect(s.attempts.at(-1)!.parameters).not.toHaveProperty("auto"); // a loop of its own
  await merges.cancelAttempt(ME, id, again);
  expect((await merges.judge(ME, id, auto.id, "hard", "disagree")).attempts.find((a) => a.id === auto.id)!.feedback).toMatchObject([{ criterionId: "hard", judgment: "disagree" }]);
});
