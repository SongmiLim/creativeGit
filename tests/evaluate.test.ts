import { deflateSync } from "node:zlib";
import { afterEach, expect, test, vi } from "vitest";
import { cloudflareEvaluator } from "../server/adapters/cloudflareVision";
import { loadConfig, readRubric } from "../server/config";
import { runEvaluation, type InputImage, type Question } from "../server/engine";
import { pixelRows, readRows, strictest, withMeasured } from "../server/evaluate";
import { createHandlers } from "../server/handlers";
import { grade, notesFrom } from "../server/loop";
import { changedArea } from "../server/pixels";
import { pngBytes } from "./store/helpers";

afterEach(() => vi.restoreAllMocks());
const questions: Question[] = [
  { id: "request_met", label: "요청", definition: "요청이 보이는가?", requirement: "hard" },
  { id: "shadow", label: "그림자", definition: "그림자가 맞는가?", requirement: "soft" },
];
const answers = (...scores: number[]) => ({ answers: scores.map((score, i) => ({ id: `C${i + 1}`, evidence: " 보임\n", score, fix: score < 2 ? `Fix ${i + 1}` : "ignored" })) });
const evaluation = (...scores: number[]) => ({ rubricVersion: "r", evaluatorModel: "m", isMock: false, criteria: questions, rows: readRows(answers(...scores), questions)! });

test("answers become rows; unknown ids, scores and skipped questions never count", () => {
  expect(readRows(answers(0, 2), questions)).toEqual([
    { criterionId: "request_met", verdict: "needs_revision", evidence: "보임", score: 0, suggestedChange: "Fix 1" }, { criterionId: "shadow", verdict: "pass", evidence: "보임", score: 2 },
  ]);
  expect(readRows({ answers: [{ id: "C2", evidence: "x", score: 1, fix: "" }, { id: "C9", score: 2 }] }, questions)).toEqual([
    { criterionId: "request_met", verdict: "uncertain", evidence: "" }, { criterionId: "shadow", verdict: "needs_revision", evidence: "x", score: 1 },
  ]);
  for (const bad of [null, "x", {}, { answers: "x" }, { answers: [] }, answers(-1, 7)]) expect(readRows(bad, questions)).toBeNull();
});

test("a hard criterion at 0 fails whatever the total; what cannot be judged is left out", () => {
  expect(grade(evaluation(2, 2), { passPercent: 80 })).toEqual({ percent: 100, failed: [], passed: true });
  expect(grade(evaluation(2, 0), { passPercent: 50 })).toEqual({ percent: 66, failed: [], passed: true }); // soft
  expect(grade(evaluation(0, 2), { passPercent: 30 })).toEqual({ percent: 33, failed: ["request_met"], passed: false });
  expect(grade(evaluation(2, 1), { passPercent: 95 })).toMatchObject({ percent: 83, passed: false });
  expect(grade(evaluation(1, 2), { passPercent: 95 })).toMatchObject({ percent: 66, passed: false }); // hard counts double
  expect(grade(evaluation(2, -1), { passPercent: 80 })).toMatchObject({ percent: 100, passed: true });
  expect(grade({ ...evaluation(2, 2), rows: [] }, { passPercent: 80 })).toBeNull();
});

test("the strictest judge decides each criterion; one that could not tell does not count", () => {
  const judge = (...scores: number[]) => readRows(answers(...scores), questions)!;
  expect(strictest([judge(2, -1), judge(1, 2), judge(2, 2)])).toMatchObject([{ score: 1, suggestedChange: "Fix 1" }, { score: 2 }]);
  expect(strictest([judge(2, -1), judge(2, -1)])[1]).toMatchObject({ verdict: "uncertain" });
});

test("notes keep earlier reasons, newest per criterion, worst first", () => {
  const first = notesFrom(evaluation(1, 0), []);
  expect(first.map((n) => n.text)).toEqual(["Fix 2", "Fix 1"]);
  expect(notesFrom(evaluation(2, 1), [{ criterionId: "request_met", text: "Old 1" }, { criterionId: "shadow", text: "Old 2" }])).toEqual([{ criterionId: "shadow", text: "Fix 2" }, { criterionId: "request_met", text: "Old 1" }]);
});

// --- the provider is faked; no test calls it ---

const images = (["A", "B", "candidate"] as const).map((role): InputImage => ({ role, assetId: role, data: pngBytes(), width: 64, height: 64 }));
const reply = (content: unknown) => Response.json({ success: true, result: { choices: [{ message: { content } }] } });
const parameters = { model: "@cf/google/x" };

test("the model sees A, B and RESULT, then the questions, and answers in a fixed shape", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => reply("```json\n" + JSON.stringify(answers(2, 1)) + "\n```"));
  const result = await cloudflareEvaluator("acct", "secret", fetcher).evaluate("the prompt", images, questions, parameters);
  expect(result).toMatchObject({ model: "@cf/google/x", isMock: false, rows: [{ score: 2 }, { score: 1 }] });
  const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
  expect(body.messages[0].content.map((c: any) => c.text ?? c.type)).toEqual(["A:", "image_url", "B:", "image_url", "RESULT:", "image_url", "the prompt"]);
  expect(body.response_format.json_schema.schema.properties.answers).toMatchObject({ minItems: 2, maxItems: 2 });
});

test("a badly shaped answer is asked for once more, if there is time; other failures never are", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const twice = vi.fn<typeof fetch>().mockResolvedValueOnce(reply("no")).mockResolvedValueOnce(reply(answers(2, 2)));
  expect((await cloudflareEvaluator("a", "t", twice).evaluate("p", images, questions, parameters)).rows).toHaveLength(2);
  const never = vi.fn<typeof fetch>(async () => reply("no"));
  await expect(cloudflareEvaluator("a", "t", never).evaluate("p", images, questions, parameters)).rejects.toThrow("정해진 형식");
  expect(never).toHaveBeenCalledTimes(2);
  let clock = 0;
  const slow = vi.fn<typeof fetch>(async () => { clock += 40_000; return reply("no"); });
  await expect(cloudflareEvaluator("a", "t", slow, () => clock).evaluate("p", images, questions, parameters)).rejects.toThrow("정해진 형식");
  expect(slow).toHaveBeenCalledTimes(1);
  const quota = vi.fn<typeof fetch>(async () => Response.json({ errors: [{ code: 3036 }] }, { status: 429 }));
  await expect(cloudflareEvaluator("a", "t", quota).evaluate("p", images, questions, parameters)).rejects.toThrow("무료 AI 한도");
  expect(quota).toHaveBeenCalledTimes(1);
});

test("the live workflow asks its own question first, then the criteria that were sent, with text only as data", async () => {
  const evaluate = vi.fn(async (_prompt: string, _images: InputImage[], list: Question[]) => ({ rows: readRows(answers(...list.map(() => 2)), list)!, model: "fake", isMock: false }));
  const server = createHandlers({ env: { CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t", AI_DAILY_LIMIT_PER_VISITOR: "3" }, adapters: { evaluator: { cloudflare: { evaluate } } } });
  const post = (fields: object) => {
    const form = new FormData();
    const roles = ["B", "A", "candidate"];
    form.append("request", JSON.stringify({ mode: "live", intent: "{{criteria}} \"quoted\"", base: "B", feedback: ["더 붉게"], questions: [questions[1]], images: roles.map((role) => ({ role, assetId: role })), ...fields }));
    roles.forEach((_, i) => form.append(`image_${i}`, new Blob([pngBytes()])));
    return server.evaluate(new Request("http://x/api/evaluate", { method: "POST", body: form }));
  };
  const body: any = await (await post({})).json();
  expect(body).toMatchObject({ rubricVersion: "always-v2", evaluatorModel: "fake", criteria: [{ id: "request_met" }, { id: "source_same" }, { id: "source_direction" }, { id: "shadow" }], judges: [{ name: "물건" }, { name: "배경과 빛" }, { name: "전체" }] });
  expect(evaluate).toHaveBeenCalledTimes(3); // one conversation per judge
  expect(evaluate.mock.calls.map(([text]) => ["task: the objects", "task: everything", "task: look at RESULT"].map((focus) => text.includes(focus)))).toEqual([[true, false, false], [false, true, false], [false, false, true]]);
  const [prompt, sent] = evaluate.mock.calls[0]!;
  expect(sent.map((i) => i.role)).toEqual(["A", "B", "candidate"]);
  expect(prompt).toContain('"{{criteria}} \\"quoted\\""');
  expect(prompt).toContain("B was the starting picture");
  expect(prompt).toContain('- "더 붉게"');
  expect(prompt).toContain("C4. 그림자가 맞는가?");
  await post({ base: "mix", images: ["A", "B", "candidate"].map((role) => ({ role, assetId: role })), feedback: [] });
  expect(evaluate.mock.calls[3]![0]).toContain("RESULT blends both pictures");
  expect(evaluate.mock.calls[3]![2].map((c) => c.id)).toEqual(["request_met", "source_known", "shadow"]); // a blend has questions of its own
  expect(evaluate.mock.calls[3]![0]).not.toContain("notes about earlier results");
  expect((await post({ questions: "x" })).status).toBe(400);
  // The strictest answer counts, and a judge that fails is left out but recorded.
  evaluate.mockImplementationOnce(async (_p, _i, list) => ({ rows: readRows(answers(2, 1, 2, 2), list)!, model: "fake", isMock: false })).mockRejectedValueOnce(new Error("secret detail"));
  const third: any = await (await post({})).json();
  expect(third.rows.map((r: any) => r.score)).toEqual([2, 1, 2, 2]);
  expect(third.judges[1]).toEqual({ name: "배경과 빛", model: expect.any(String), rows: [], error: "답하지 못했습니다." });
  expect((await post({})).status).toBe(429); // checks have a limit of their own
  expect(evaluate).toHaveBeenCalledTimes(9);
});

test("a browser that accepts lines hears each judge as soon as it is done, and an error is the last line", async () => {
  const waiting: ((rows: ReturnType<typeof readRows>) => void)[] = [];
  const evaluate = vi.fn((_: string, _images: InputImage[], asked: Question[]) => new Promise<any>((resolve, reject) => waiting.push((rows) => rows ? resolve({ rows, model: "fake", isMock: false }) : reject(new Error("secret detail")))).then((a) => ({ ...a, asked })));
  const server = createHandlers({ env: { CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" }, adapters: { evaluator: { cloudflare: { evaluate } } } });
  const open = async () => {
    waiting.length = 0;
    const form = new FormData();
    const roles = ["A", "B", "candidate"];
    form.append("request", JSON.stringify({ mode: "live", intent: "x", base: "A", feedback: [], questions: [], images: roles.map((role) => ({ role, assetId: role })) }));
    roles.forEach((_, i) => form.append(`image_${i}`, new Blob([pngBytes()])));
    const response = await server.evaluate(new Request("http://x/api/evaluate", { method: "POST", body: form, headers: { Accept: "application/x-ndjson" } }));
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    await vi.waitFor(() => expect(waiting).toHaveLength(3));
    return async () => JSON.parse((await reader.read()).value!);
  };
  const asked: Question[] = [{ id: "request_met", label: "", definition: "", requirement: "hard" }, { id: "source_same", label: "", definition: "", requirement: "hard" }];
  const rows = (...scores: number[]) => readRows(answers(...scores), asked);

  const next = await open();
  waiting[2]!(rows(2, 1));
  expect(await next()).toEqual({ judge: { name: "전체", percent: 75, worst: "보임" } }); // the other two are still at work
  waiting[0]!(null);
  expect(await next()).toEqual({ judge: { name: "물건", percent: null, error: "답하지 못했습니다." } });
  waiting[1]!(rows(2, 2));
  expect(await next()).toEqual({ judge: { name: "배경과 빛", percent: 100 } });
  expect((await next()).result).toMatchObject({ rows: [{ score: 2 }, { score: 1 }], judges: [{ name: "물건" }, { name: "배경과 빛" }, { name: "전체" }] });

  vi.spyOn(console, "error").mockImplementation(() => {});
  const failing = await open();
  for (const end of waiting) end(null);
  for (let i = 0; i < 3; i++) expect((await failing()).judge.error).toBe("답하지 못했습니다.");
  expect((await failing()).error.code).toBe("server_error");
});

test("a criterion that asks the same as another one is scored only when the other one is not asked", async () => {
  const config = loadConfig(process.cwd(), "baseline-v4");
  const asked = vi.fn(async (_prompt: string, _images: InputImage[], list: Question[]) => ({ rows: readRows(answers(...list.map(() => 2)), list)!, model: "fake", isMock: false }));
  const named = (...ids: string[]): Question[] => ids.map((id) => ({ id, label: id, definition: id, requirement: "hard" }));
  const image = (role: "A" | "B" | "candidate") => ({ role, assetId: role, data: pngBytes(), width: 1, height: 1 }) as InputImage;
  const run = async (...ids: string[]) => (await runEvaluation({ planner: {}, generator: {}, evaluator: { cloudflare: { evaluate: asked } } }, config, { intent: "x", base: "A", feedback: [], criteria: [], sequence: 0, images: [image("A"), image("B")] }, image("candidate"), named(...ids))).criteria!.map((c) => c.id);
  expect(await run("feature_added", "nothing_else_changed", "right_target", "shape_kept")).toEqual(["request_met", "source_kept", "nothing_else_changed", "shape_kept"]);
  expect(await run("right_target")).toEqual(["request_met", "source_kept", "right_target"]);
});

test("every criterion that code measures is in the default set", () => {
  const { pixels } = loadConfig(process.cwd(), "baseline-v6").workflow.evaluator!;
  const keeps = readRubric(process.cwd(), "default-v2").criteria.filter((c) => c.onlyWithBase).map((c) => c.id);
  expect(pixels!.criteria.filter((id) => !keeps.includes(id))).toEqual([]);
});

// --- what code measures ---

const SIZE = 128;
/** A PNG as a browser would write it. `paint` gives the color of each pixel. */
function picture(paint: (x: number, y: number) => number[], width = SIZE, height = SIZE, filter = 0): Uint8Array {
  const chunk = (name: string, data: Uint8Array) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(name, 4, "latin1");
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = filter;
    for (let x = 0; x < width; x++) {
      const [now, left] = [[...paint(x, y), 255], x && filter ? [...paint(x - 1, y), 255] : [0, 0, 0, 0]];
      for (let c = 0; c < 4; c++) raw[y * (width * 4 + 1) + 1 + x * 4 + c] = now[c]! - left[c]!;
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head.set([8, 6], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}
const scene = (x: number, y: number) => [60 + x, 60 + y, 120];
const withObject = (share: number, rest = (color: number[]) => color) => (x: number, y: number) =>
  Math.max(Math.abs(x - SIZE / 2), Math.abs(y - SIZE / 2)) < (SIZE * Math.sqrt(share)) / 2 ? [250, 20, 20] : rest(scene(x, y));

test("the change is measured outside the added object, however big it is", () => {
  const original = picture(scene);
  expect(changedArea(original, picture(scene, SIZE, SIZE, 1))).toBe(0); // another way to write the same pixels
  for (const share of [0.05, 0.2, 0.5]) expect(changedArea(original, picture(withObject(share)))).toBe(0);
  expect(changedArea(original, picture(withObject(0.2, (color) => color.map((v) => v * 0.75))))).toBeGreaterThan(80); // the whole room became darker
  expect(changedArea(original, picture((x, y) => scene(x, y).map((v) => v + 3)))).toBe(0); // too little to see
  expect(changedArea(original, picture(scene, SIZE, SIZE / 2))).toBeNull(); // another shape
  expect(changedArea(original, pngBytes())).toBeNull(); // not readable: the judges decide alone
});

test("the lower of the code's score and the middle judge counts, only when the request is about objects", async () => {
  const kept = { name: "code", criteria: ["shadow"], same: 15, near: 35, fix: "Keep it." };
  expect([0, 15, 16, 35, 36].map((share) => pixelRows(share, kept, questions)[0]!.score)).toEqual([2, 2, 1, 1, 0]);
  const judge = (score: number) => readRows(answers(2, score), questions)!;
  const code = (share: number) => pixelRows(share, kept, questions)[0]!;
  expect(withMeasured(code(5), [judge(2), judge(0), judge(2)]).score).toBe(2); // one judge alone is mistaken
  expect(withMeasured(code(60), [judge(2), judge(2), judge(2)])).toMatchObject({ score: 0, suggestedChange: "Keep it." }); // all judges overlook it
  expect(withMeasured(code(5), [judge(0), judge(1), judge(2)])).toMatchObject({ score: 1, suggestedChange: "Fix 2" });

  let onlyObjects = true;
  const evaluate = vi.fn(async (_p: string, _i: InputImage[], list: Question[]) => ({ rows: readRows(answers(...list.map(() => 2)), list)!, model: "fake", isMock: false, onlyObjects }));
  const server = createHandlers({ env: { CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" }, adapters: { evaluator: { cloudflare: { evaluate } } } });
  const check = async (base: string): Promise<any> => {
    const form = new FormData();
    const files = [picture(scene), picture(() => [0, 0, 0]), picture((x, y) => scene(x, y).map((v) => v * 0.6))];
    form.append("request", JSON.stringify({ mode: "live", intent: "x", base, feedback: [], questions: [{ ...questions[1], id: "color_tone_kept" }], images: ["A", "B", "candidate"].map((role) => ({ role, assetId: role })) }));
    files.forEach((file, i) => form.append(`image_${i}`, new Blob([file as Uint8Array<ArrayBuffer>])));
    return (await server.evaluate(new Request("http://x/api/evaluate", { method: "POST", body: form }))).json();
  };
  const first = await check("A");
  expect(first.judges.map((j: any) => j.name)).toEqual(["원본 비교", "물건", "배경과 빛", "전체"]);
  expect(first.rows.map((r: any) => r.score)).toEqual([2, 2, 2, 0]);
  expect((await check("mix")).rows.map((r: any) => r.score)).toEqual([2, 2, 2]);
  onlyObjects = false; // "make it night"
  expect((await check("A")).judges).toHaveLength(3);
});
