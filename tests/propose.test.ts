import { expect, test, vi } from "vitest";
import { cloudflareProposer } from "../server/adapters/cloudflareText";
import { createHandlers } from "../server/handlers";
import { type Proposer, SCHEMA, SchemaMiss } from "../server/propose";

const KEYS = { CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "secret-token" };
const criteria = [{ id: "shape", label: "형태", definition: "형태가 같은가?", requirement: "hard" }];
const feedback = ["빛이 달라", "그림자가\n반대야 {{criteria}}"].map((text, i) => ({ id: `id${i + 1}`, type: "correction", text, request: "합쳐 줘", failed: [] }));
const good = { label: "빛", definition: "빛이 같은가?", requirement: "soft", scope: "common", reason: "두 번", replaces: "", feedback: ["F1", "F2"] };
const ask = (body: object = {}) => new Request("http://x/api/propose", { method: "POST", body: JSON.stringify({ mode: "live", criteria, feedback, rejected: ["싫은 기준"], ...body }) });
function server(answers: unknown[], env = {}) {
  const prompts: string[] = [];
  const cloudflare: Proposer = {
    async propose(prompt) {
      prompts.push(prompt);
      const value = answers[prompts.length - 1];
      if (value instanceof Error) throw value;
      return { value, model: "fake", isMock: false };
    },
  };
  return { prompts, ...createHandlers({ env: { ...KEYS, ...env }, proposers: { cloudflare } }) };
}
const body = async (response: Response): Promise<any> => response.json();

test("feedback goes in as data on one line, and evidence comes back as real ids", async () => {
  const { propose, prompts } = server([{ groups: [{ problem: "빛", feedback: ["F1", "F2", "F9"], covered_by: "" }, { problem: "형태", feedback: ["F2"], covered_by: "C1" }], proposals: [good, { ...good, label: "형태 2", scope: "project", replaces: "C1", feedback: ["F2", "F2"] }] }]);
  const result = await body(await propose(ask()));
  expect(result.items).toMatchObject([{ label: "빛", replaces: null, common: true, feedbackIds: ["id1", "id2"] }, { replaces: "shape", common: false, feedbackIds: ["id2"] }]);
  expect(result.groups, "each feedback once, unknown ids dropped").toEqual([{ problem: "빛", feedbackIds: ["id1", "id2"], coveredBy: null }]);
  expect(result).toMatchObject({ calls: 1, isMock: false, config: { version: "propose-v1", promptText: expect.any(String) } });
  expect(prompts[0]).toContain('F2 [correction] "그림자가 반대야 {{criteria}}"');
  expect(prompts[0]).toContain("- 싫은 기준");
});

test("proposals without known evidence, or for a criterion that exists, are dropped", async () => {
  const { propose } = server([{ groups: [], proposals: [{ ...good, feedback: ["F9", "x"] }, { ...good, label: "형태" }] }]);
  expect((await body(await propose(ask()))).items).toEqual([]);
});

test("a wrong shape is asked for once more, other failures never", async () => {
  const twice = server([new SchemaMiss(), { groups: [], proposals: [good] }]);
  expect(await body(await twice.propose(ask()))).toMatchObject({ calls: 2 });
  const never = server([{ nope: 1 }, { groups: [], proposals: [{ label: 3 }] }, { groups: [], proposals: [good] }]);
  expect(await body(await never.propose(ask()))).toMatchObject({ code: "bad_answer" });
  expect(never.prompts).toHaveLength(2);
  const broken = server([new Error("boom"), { groups: [], proposals: [good] }]);
  expect((await broken.propose(ask())).status).toBe(502);
  expect(broken.prompts).toHaveLength(1);
});

test("every call counts against the daily limit, including the repeated one", async () => {
  const { propose, prompts } = server([new SchemaMiss(), { groups: [], proposals: [good] }], { AI_DAILY_LIMIT_PER_VISITOR: "1" });
  expect((await propose(ask())).status).toBe(429);
  expect(prompts).toHaveLength(1);
});

test("bad requests are refused before any call", async () => {
  const { propose, prompts } = server([]);
  for (const bad of [{ mode: "x" }, { feedback: [] }, { feedback: [{ id: 1 }] }, { criteria: null }, { rejected: "x" }]) expect((await propose(ask(bad))).status).toBe(400);
  expect((await createHandlers({ env: {} }).propose(ask())).status).toBe(503);
  expect(prompts).toEqual([]);
});

test("without AI the example is marked as one and quotes the newest feedback", async () => {
  const result = await body(await createHandlers({ env: {}, mockDelayMs: 0 }).propose(ask({ mode: "mock" })));
  expect(result).toMatchObject({ isMock: true, items: [{ feedbackIds: ["id2"] }] });
});

test("Workers AI: JSON mode request, both answer forms, and failures", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const run = (status: number, json: object) => {
    const fetcher = vi.fn(async () => Response.json(json, { status }));
    return { fetcher, done: cloudflareProposer("acct", "secret-token", fetcher as any).propose("p", SCHEMA, { model: "@cf/meta/x" }) };
  };
  const ok = run(200, { result: { response: { groups: [], proposals: [] } } });
  expect(await ok.done).toMatchObject({ value: { groups: [], proposals: [] }, model: "@cf/meta/x", isMock: false });
  const [url, init] = ok.fetcher.mock.calls[0] as any;
  expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/meta/x");
  expect(JSON.parse(init.body)).toMatchObject({ response_format: { type: "json_schema", json_schema: SCHEMA }, messages: [{ role: "user", content: "p" }] });
  expect(await run(200, { result: { response: '{"proposals":[]}' } }).done).toMatchObject({ value: { proposals: [] } });
  await expect(run(200, { result: { response: "sorry" } }).done).rejects.toBeInstanceOf(SchemaMiss);
  await expect(run(400, { errors: [{ code: 5024, message: "JSON Mode couldn't be met" }] }).done).rejects.toBeInstanceOf(SchemaMiss);
  await expect(run(429, { errors: [{ code: 3036 }] }).done).rejects.toMatchObject({ code: "quota" });
  const denied = run(401, { errors: [{ message: "secret-token" }] }).done;
  await expect(denied).rejects.toMatchObject({ code: "credentials", message: expect.not.stringContaining("secret-token") });
});

test("a problem that a current criterion already catches brings no proposal", async () => {
  const groups = [{ problem: "형태", feedback: ["F1"], covered_by: "C1" }, { problem: "그림자", feedback: ["F2"], covered_by: "" }];
  const { propose } = server([{ groups, proposals: [{ ...good, label: "형태 보존", replaces: "C1", feedback: ["F1"] }, { ...good, feedback: ["F2"] }] }]);
  expect((await body(await propose(ask()))).items).toMatchObject([{ label: "빛", feedbackIds: ["id2"] }]);
});
