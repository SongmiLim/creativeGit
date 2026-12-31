import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { cloudflareGenerator, outputSize } from "../server/adapters/cloudflare";
import { DEMO_PAIR } from "../server/demoPair";
import type { Adapters, MergeRequest } from "../server/engine";
import { ServerError } from "../server/errors";
import { createHandlers } from "../server/handlers";
import { MemoryLimiter } from "../server/limits";
import { pngBytes } from "./store/helpers";

afterEach(() => vi.restoreAllMocks());
const KEYS = { CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "secret-token" };

type Body = { mode?: string; base?: string; intent?: unknown; feedback?: unknown; criteria?: unknown; roles?: string[]; file?: Uint8Array<ArrayBuffer>; headers?: Record<string, string> };
function request({ mode = "live", intent = "keep {{plan}} text", base, feedback = [], criteria, roles = ["A", "B"], file = pngBytes(), headers = {} }: Body = {}) {
  const form = new FormData();
  form.append("request", JSON.stringify({ mode, intent, base, feedback, criteria, images: roles.map((role) => ({ role, assetId: role })) }));
  roles.forEach((_, i) => form.append(`image_${i}`, new Blob([file])));
  return new Request("http://site.example/api/merge", { method: "POST", body: form, headers });
}

/** Server with a test workflow in live mode and a generator that calls no provider. */
function fakeServer(workflow: object = {}, env: Record<string, string> = {}, error?: Error, usesToday?: (model: string) => Promise<number>) {
  const root = mkdtempSync(join(tmpdir(), "creative-git-config-"));
  for (const name of ["workflows", "prompts", "rubrics"]) cpSync(name, join(root, name), { recursive: true });
  writeFileSync(join(root, "prompts/passthrough-v0/initial.md"), "{{intent}} | {{plan}}\n");
  const full = { version: "test-v1", inputMaxSide: 496, prompt: "passthrough-v0", generator: { adapter: "fake", parameters: { size: 1 } }, ...workflow };
  writeFileSync(join(root, "workflows/test-v1.json"), JSON.stringify(full));
  const calls: unknown[] = [];
  const adapters: Partial<Adapters> = {
    planner: { fake: { plan: async () => ({ retain: ["silhouette"] }) } },
    generator: {
      fake: {
        async generate(prompt, { images }, parameters) {
          calls.push([prompt, images.map((i) => i.role).join(), parameters]);
          if (error) throw error;
          return { data: new Uint8Array([1, 2, 3]), model: "fake-1", isMock: false, seed: 7, cost: 0.01 };
        },
      },
    },
  };
  return { calls, ...createHandlers({ root, adapters, usesToday, env: { CREATIVE_GIT_LIVE_WORKFLOW: "test-v1", ...env } }) };
}

test("mock data matches the demo images", () => {
  const hash = (name: string) => createHash("sha256").update(readFileSync(`samples/loop/${name}.jpg`)).digest("hex");
  expect(DEMO_PAIR).toEqual([hash("a"), hash("b")]);
});

test("without keys only mock mode exists, and keys never reach the browser", async () => {
  const off = createHandlers({ env: {} });
  expect(await (await off.status(new Request("http://x/api/status"))).json()).toMatchObject({ mock: { workflow: "mock-v0" }, live: null });
  expect((await off.merge(request())).status).toBe(503);
  const on = await (await createHandlers({ env: KEYS }).status(new Request("http://x/api/status"))).text();
  expect(JSON.parse(on).live).toMatchObject({ workflow: "baseline-v3", loop: { maxRetries: 2, passPercent: 90 }, model: "@cf/black-forest-labs/flux-2-klein-4b" });
  expect(on).not.toContain("secret-token");
  expect(JSON.parse(await (await createHandlers({ env: { ...KEYS, AI_DAILY_LIMIT: "0" } }).status(new Request("http://x"))).text()).live).toBeNull();
});

test("steps follow the workflow, and user text is not a template", async () => {
  const server = fakeServer({ planner: { adapter: "fake" } });
  const body: any = await (await server.merge(request())).json();
  const prompt = 'keep {{plan}} text | {"retain":["silhouette"]}';
  expect(server.calls).toEqual([[prompt, "A,B", { size: 1 }]]);
  expect(body).toMatchObject({
    image: "AQID", model: "fake-1", seed: 7, cost: 0.01, isMock: false, prompt, plan: { retain: ["silhouette"] },
    config: { promptVersion: "passthrough-v0", prompts: { initial: "{{intent}} | {{plan}}" }, workflow: { version: "test-v1" } },
  });
});

test("feedback uses the revise prompt", async () => {
  const server = fakeServer();
  await server.merge(request({ intent: "x", feedback: ["redder"], roles: ["A", "B", "candidate"] }));
  expect(server.calls).toEqual([["x\n\nredder", "A,B,candidate", { size: 1 }]]);
});

test("the prompt names the base and tells a fresh start from a continued one", async () => {
  const server = fakeServer({ prompt: "baseline-v1" });
  const sent = async (body: Body) => {
    expect((await server.merge(request({ intent: "x {{base}}", ...body }))).status).toBe(200);
    return (server.calls.at(-1) as string[])[0]!;
  };
  expect(await sent({})).toMatch(/^Image 0 is A\. Image 1 is B\.\nEdit image 0\.[^]*\n\nRequest: x \{\{base\}\}$/);
  expect(await sent({ base: "B", roles: ["B", "A"] })).toMatch(/^Image 0 is B\. Image 1 is A\.\nEdit image 0\./);
  expect(await sent({ base: "mix" })).toContain("combines features of both");
  const again = await sent({ feedback: ["first", "second"] });
  expect(again).toMatch(/Edit image 0\.[^]*- first\n- second$/);
  expect(again).not.toContain("Image 2");
  const continued = await sent({ feedback: ["redder"], roles: ["A", "B", "candidate"] });
  expect(continued).toMatch(/Edit image 2\.[^]*Feedback: redder$/);
  expect(continued).not.toContain("Edit image 0");
});

test("criteria are added to every kind of prompt, as data, and leave no trace when there are none", async () => {
  const server = fakeServer({ prompt: "baseline-v2" });
  const criteria = ["Keep {{intent}}.", "그림자는 연하게"];
  const rules = "\n\nRules that always apply, unless the request or a note says otherwise:\n- Keep {{intent}}.\n- 그림자는 연하게";
  const sent = async (body: Body) => {
    expect((await server.merge(request({ intent: "x", ...body }))).status).toBe(200);
    return (server.calls.at(-1) as string[])[0]!;
  };
  for (const body of [{}, { base: "mix" }, { feedback: ["y"] }, { feedback: ["y"], roles: ["A", "B", "candidate"] }]) {
    const without = await sent(body);
    expect(without).not.toContain("Rules");
    expect(await sent({ ...body, criteria })).toBe(without + rules);
  }
  expect((await server.merge(request({ criteria: "x" }))).status).toBe(400);
});

test("prompts that only know A first refuse the other ways instead of misnaming images", async () => {
  const server = fakeServer();
  for (const body of [{ base: "B", roles: ["B", "A"] }, { base: "mix" }, { feedback: ["x"] }]) expect((await server.merge(request(body))).status).toBe(500);
  expect(server.calls).toEqual([]);
});

test.each<[string, Body]>([
  ["unknown base", { base: "C" }],
  ["images in the wrong order for the base", { base: "B" }],
  ["empty request", { intent: " " }],
  ["long request", { intent: "x".repeat(4001) }],
  ["feedback that is not a list", { feedback: "x" }],
  ["missing B", { roles: ["A"] }],
  ["not a PNG", { file: new Uint8Array(100) }],
  ["too many pixels", { file: pngBytes(497, 100) }],
  ["unknown mode", { mode: "toString" }],
])("rejects %s before calling a model", async (_, body) => {
  const server = fakeServer();
  expect((await server.merge(request(body))).status).toBe(400);
  expect(server.calls).toEqual([]);
});

test("the better model comes first until its share of the day is used, and only a busy one is replaced", async () => {
  const generator = { adapter: "fake", preferred: [{ model: "best", perDay: 2 }], parameters: { model: "usual", size: 1 } };
  const models = (calls: unknown[]) => calls.map((c: any) => c[2].model);
  const server = fakeServer({ generator });
  for (let i = 0; i < 3; i++) expect((await server.merge(request())).status).toBe(200);
  expect(models(server.calls)).toEqual(["best", "best", "usual"]);

  const known = fakeServer({ generator }, {}, undefined, async () => 2); // a new server that finds two in the records
  const body: any = await (await known.merge(request())).json();
  expect([models(known.calls), body.parameters]).toEqual([["usual"], { model: "usual", size: 1 }]);
  const unknown = fakeServer({ generator }, {}, undefined, async () => { throw new Error("no database"); });
  await unknown.merge(request());
  expect(models(unknown.calls)).toEqual(["usual"]);

  const busy = fakeServer({ generator }, {}, new ServerError(502, "busy", "busy"));
  await busy.merge(request());
  expect(models(busy.calls)).toEqual(["best", "usual"]);
  const broken = fakeServer({ generator }, {}, new ServerError(502, "timeout", "late"));
  expect((await broken.merge(request())).status).toBe(502);
  expect(models(broken.calls)).toEqual(["best"]);
});

test("other websites are blocked", async () => {
  const server = fakeServer();
  const from = (origin: string) => server.merge(request({ headers: { host: "site.example", origin } }));
  expect((await from("https://evil.example")).status).toBe(403);
  expect((await from("https://site.example")).status).toBe(200);
});

test("daily limits stop calls per visitor and in total, then reset", async () => {
  const server = fakeServer({}, { AI_DAILY_LIMIT: "3", AI_DAILY_LIMIT_PER_VISITOR: "2" });
  const as = async (ip: string) => (await server.merge(request({ headers: { "x-real-ip": ip } }))).status;
  expect([await as("1"), await as("1"), await as("1"), await as("2"), await as("3")]).toEqual([200, 200, 429, 200, 429]);
  expect(server.calls).toHaveLength(3);

  let day = "2026-01-01T23:59:00Z";
  const limiter = new MemoryLimiter(1, 1, () => new Date(day));
  expect(limiter.take("a")).toBeNull();
  expect(limiter.take("a")).toContain("오늘");
  day = "2026-01-02T00:00:00Z";
  expect(limiter.take("a")).toBeNull();
});

test.each([
  [{ generator: { adapter: "missing" } }, "missing"],
  [{ generator: { adapter: "constructor" } }, "constructor"],
  [{ prompt: "missing" }, "prompts/missing/initial.md"],
  [{ evaluator: { adapter: "mock" } }, "needs a rubric"],
  [{ inputMaxSide: 5000 }, "inputMaxSide"],
])("bad configuration names the problem: %j", async (workflow, text) => {
  const response = await fakeServer(workflow).merge(request());
  expect(response.status).toBe(500);
  expect(((await response.json()) as any).message).toContain(text);
});

test("unexpected errors do not leak details", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const response = await fakeServer({}, {}, new Error("secret-token")).merge(request());
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("secret-token");
});

// --- Cloudflare adapter. The provider is faked; no test calls it. ----------------------------

const images = (["A", "B"] as const).map((role) => ({ role, assetId: role, data: pngBytes(300, 400), width: 300, height: 400 }));
const merge: MergeRequest = { intent: "x", base: "A", images, feedback: [], criteria: [], sequence: 0 };
const parameters = { model: "@cf/black-forest-labs/flux-2-klein-4b", maxSide: 1024 };

test("Cloudflare request and result", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ success: true, result: { image: "AQID" } }));
  const result = await cloudflareGenerator("acct", "secret-token", fetcher).generate("a prompt", merge, parameters);
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/black-forest-labs/flux-2-klein-4b");
  expect(init!.headers).toEqual({ Authorization: "Bearer secret-token" });
  const form = init!.body as FormData;
  expect([...form.keys()]).toEqual(["prompt", "width", "height", "seed", "input_image_0", "input_image_1"]);
  expect([form.get("prompt"), form.get("width"), form.get("height")]).toEqual(["a prompt", "768", "1024"]);
  expect([...result.data]).toEqual([1, 2, 3]);
  expect(result).toMatchObject({ isMock: false, cost: null, seed: Number(form.get("seed")) });
});

test.each([
  [429, 3036, "무료 AI 한도를 모두 썼습니다"],
  [429, 4006, "무료 AI 한도를 모두 썼습니다"], // what it really answered on 2026-12-31
  [429, 3040, "혼잡"],
  [401, 10000, "AI 키가 올바르지 않아"],
  [400, 5006, "요청을 거부했습니다(5006)"],
])("Cloudflare error %i/%i is explained and not retried", async (status, code, text) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ success: false, errors: [{ code, message: "?" }] }, { status }));
  await expect(cloudflareGenerator("a", "t", fetcher).generate("p", merge, parameters)).rejects.toThrow(text);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("output keeps A's proportions within the allowed sizes", () => {
  expect(outputSize({ width: 496, height: 496 }, 1024)).toEqual({ width: 1024, height: 1024 });
  expect(outputSize({ width: 496, height: 40 }, 1024)).toEqual({ width: 1024, height: 256 });
});

test("the scheduled call reports a database that does not answer, and nothing else", async () => {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", "");
  const { keepAwake } = await import("../server/index");
  const answer = await keepAwake();
  expect(answer.status).toBe(503);
  expect(await answer.json()).toEqual({ ok: false });
  vi.unstubAllEnvs();
});
