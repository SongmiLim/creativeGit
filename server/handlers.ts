// Request handlers for /api. Standard Request/Response, used by Vercel (api/*.ts) and by the local
// Vite server (vite.config.ts).
import { cloudflareGenerator } from "./adapters/cloudflare.js";
import { cloudflareEvaluator } from "./adapters/cloudflareVision.js";
import { cloudflareProposer } from "./adapters/cloudflareText.js";
import { mockAdapters } from "./adapters/mock.js";
import { type Base, type Criterion, loadConfig, loadProposalConfig, type MergeConfig } from "./config.js";
import { type Adapters, checkAdapters, type InputImage, type MergeRequest, type Question, runEvaluation, runMerge } from "./engine.js";
import { badRequest, configError, ServerError } from "./errors.js";
import { MemoryLimiter, type UsageLimiter } from "./limits.js";
import { grade, MAX_SCORE } from "./loop.js";
import { type ProposalInput, type Proposer, runProposal } from "./propose.js";

type Env = Record<string, string | undefined>;
export type Mode = "mock" | "live";
/** Sent while the other judges are still at work. worst: what it found most lacking. */
export type JudgeReport = { name: string; percent: number | null; worst?: string; error?: string };
export const LINES = "application/x-ndjson"; // one JSON value per line, each sent as soon as it is known
type Options = { root?: string; env?: Env; adapters?: Partial<Adapters>; proposers?: Record<string, Proposer>; limiter?: UsageLimiter; mockDelayMs?: number; usesToday?: (model: string) => Promise<number> };

const MAX_TEXT = 4000;
const MAX_BODY = 4_000_000; // Vercel rejects bodies and responses above 4.5 MB
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function limit(env: Env, name: string, fallback: number): number {
  const value = Number(env[name] || fallback);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function createHandlers({ root = process.cwd(), env = process.env, adapters: extra, proposers: extraProposers, limiter, mockDelayMs = 900, usesToday = async () => 0 }: Options = {}) {
  // Register adapters here. Workflow files choose among them by name.
  const mock = mockAdapters(root, mockDelayMs);
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
  const adapters: Adapters = {
    planner: { ...extra?.planner },
    generator: { mock: mock.generator, ...(account && token && { cloudflare: cloudflareGenerator(account, token) }), ...extra?.generator },
    evaluator: { mock: mock.evaluator, ...(account && token && { cloudflare: cloudflareEvaluator(account, token) }), ...extra?.evaluator },
  };
  const proposers: Record<string, Proposer> = { mock: mock.proposer, ...(account && token && { cloudflare: cloudflareProposer(account, token) }), ...extraProposers };
  const proposals: Record<Mode, string> = { mock: "propose-mock-v0", live: "propose-v2" };
  const workflows: Record<Mode, string> = { mock: "mock-v0", live: env.CREATIVE_GIT_LIVE_WORKFLOW || "baseline-v6" };
  const dailyTotal = limit(env, "AI_DAILY_LIMIT", 60);
  const perVisitor = limit(env, "AI_DAILY_LIMIT_PER_VISITOR", 20);
  const generations = limiter ?? new MemoryLimiter(dailyTotal, perVisitor);
  const checks = new MemoryLimiter(dailyTotal, perVisitor); // of their own, so that checking never uses up images
  const liveEnabled = dailyTotal > 0 && Boolean((account && token) || extra?.generator);

  const checkMode = (mode: unknown): Mode => {
    if (mode !== "mock" && mode !== "live") throw badRequest("Unknown mode.");
    if (mode === "live" && !liveEnabled) throw new ServerError(503, "live_unavailable", "지금은 이 사이트에서 AI를 쓸 수 없습니다. 페이지를 새로고침해 주세요.");
    return mode;
  };
  const config = (raw: unknown) => {
    const mode = checkMode(raw);
    const loaded = loadConfig(root, workflows[mode]);
    checkAdapters(adapters, loaded);
    return loaded;
  };
  const takeCall = async (request: Request, usage: UsageLimiter = generations) => {
    const visitor = request.headers.get("x-real-ip") ?? "local"; // set by Vercel, not by the visitor
    const refusal = await usage.take(visitor);
    if (refusal) throw new ServerError(429, "daily_limit", refusal);
  };

  /**
   * The better models first, each until its images for the day are used up. A busy model has not run
   * and costs nothing, so the next one may take over. No other failure is ever repeated.
   */
  const reserved = new Map<string, number>(); // by day and model; the records of the site only know finished images
  const runBest = async (settings: MergeConfig, request: MergeRequest) => {
    const { generator } = settings.workflow;
    for (const { model, perDay } of generator.preferred ?? []) {
      const key = `${new Date().toISOString().slice(0, 10)} ${model}`;
      const recorded = await usesToday(model).catch(() => perDay); // unknown: do not risk the day's allowance
      const taken = reserved.get(key) ?? 0;
      if (Math.max(recorded, taken) >= perDay) continue;
      reserved.set(key, taken + 1);
      try {
        return await runMerge(adapters, { ...settings, workflow: { ...settings.workflow, generator: { ...generator, parameters: { ...generator.parameters, model } } } }, request);
      } catch (error) {
        if (!(error instanceof ServerError) || error.code !== "busy") throw error;
        reserved.set(key, (reserved.get(key) ?? 1) - 1);
      }
    }
    return runMerge(adapters, settings, request);
  };

  return {
    status: route(async () => {
      const describe = (mode: Mode) => {
        const { workflow } = config(mode);
        return { workflow: workflow.version, inputMaxSide: workflow.inputMaxSide, model: String(workflow.generator.parameters?.model ?? workflow.generator.adapter), loop: workflow.loop ?? null };
      };
      return { mock: describe("mock"), live: liveEnabled ? describe("live") : null };
    }),

    /** [plan] -> generate. The prompt depends on the base, the feedback and whether a candidate is sent. */
    merge: route(async (request) => {
      const { fields, images } = await readForm(request);
      const settings = config(fields.mode);
      const mergeRequest = parseRequest(fields, images, settings.workflow.inputMaxSide);
      if (fields.mode === "live") await takeCall(request);
      const { image, ...rest } = await runBest(settings, mergeRequest);
      const data = Buffer.from(image.data).toString("base64");
      if (data.length > MAX_BODY) throw new ServerError(502, "too_large", "The generated image is too large to send back. Lower maxSide in the workflow.");
      return { ...rest, image: data, model: image.model, isMock: image.isMock, seed: image.seed, cost: image.cost, config: settings };
    }),

    /**
     * Judges one candidate against the workflow's rubric and the criteria it was made with. The candidate is the last image.
     * A browser that accepts LINES gets { judge } for each judge and then { result } or { error }.
     */
    evaluate: route(async (request) => {
      const { fields, images } = await readForm(request);
      const settings = config(fields.mode);
      const candidate = images.pop();
      if (!candidate) throw badRequest("A candidate image is required.");
      const mergeRequest = parseRequest(fields, images, settings.workflow.inputMaxSide);
      const questions = parseQuestions(fields.questions);
      if (fields.mode === "live") await takeCall(request, checks);
      const judge = (report?: (judge: JudgeReport) => void) => runEvaluation(adapters, settings, mergeRequest, candidate, questions, report && (({ name, rows, error }, criteria) => {
        const worst = rows.filter((row) => row.score !== undefined && row.score < MAX_SCORE).sort((a, b) => a.score! - b.score!)[0]?.evidence;
        report({ name, percent: grade({ rows, criteria }, { passPercent: 100 })?.percent ?? null, worst, error });
      }));
      return request.headers.get("accept") === LINES ? lines((send) => judge((report) => send({ judge: report }))) : judge();
    }),

    /** Proposes evaluation criteria from written feedback. Nothing is changed: a person decides. */
    propose: route(async (request) => {
      const fields = await readJson(request);
      const mode = checkMode(fields.mode);
      const input = parseProposal(fields);
      const settings = loadProposalConfig(root, proposals[mode]);
      const { adapter } = settings.proposer;
      if (!Object.hasOwn(proposers, adapter)) throw configError(`No proposer adapter is named "${adapter}"`);
      return { ...(await runProposal(proposers[adapter]!, settings, input, async () => mode === "live" ? takeCall(request) : undefined)), config: settings };
    }),
  };
}

/** Answers in lines. The status is sent first, so a later failure is a line too. */
function lines(work: (send: (line: unknown) => void) => Promise<unknown>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (line: unknown) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        } catch {
          // The browser has left.
        }
      };
      await work(send).then((result) => send({ result }), (error) => send({ error: explain(error) }));
      try {
        controller.close();
      } catch {
        // The browser has left.
      }
    },
  });
  return new Response(body, { headers: { "Content-Type": LINES, "Cache-Control": "no-store" } });
}

function explain(error: unknown): { code: string; message: string } {
  if (error instanceof ServerError) return { code: error.code, message: error.message };
  console.error(error); // details stay in the server log
  return { code: "server_error", message: "서버에 문제가 생겼습니다. 잠시 후 다시 시도해 주세요." };
}

export function route(handle: (request: Request) => Promise<unknown>) {
  return async (request: Request): Promise<Response> => {
    try {
      // Other websites must not spend this site's quota through a visitor's browser.
      const origin = request.headers.get("origin");
      const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
      if (origin && host && URL.parse(origin)?.host !== host) throw new ServerError(403, "bad_origin", "허용되지 않은 요청입니다.");
      const answer = await handle(request);
      return answer instanceof Response ? answer : Response.json(answer, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return Response.json(explain(error), { status: error instanceof ServerError ? error.status : 500 });
    }
  };
}

type Fields = Record<string, unknown>;

/** The body is a form: `request` (JSON) and one PNG file per entry of request.images. */
async function readForm(request: Request): Promise<{ fields: Fields; images: InputImage[] }> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) throw new ServerError(413, "too_large", "이미지가 너무 커서 보낼 수 없습니다.");
  let form: FormData;
  let fields: Fields;
  try {
    form = await request.formData();
    fields = JSON.parse(String(form.get("request")));
  } catch {
    throw badRequest("The request is not valid.");
  }
  if (!fields || typeof fields !== "object" || !Array.isArray(fields.images) || fields.images.length > 4) throw badRequest("The request is not valid.");
  const images = await Promise.all(
    fields.images.map(async (info, i): Promise<InputImage> => {
      const file = form.get(`image_${i}`);
      if (!(file instanceof Blob) || !["A", "B", "candidate"].includes(info?.role) || typeof info.assetId !== "string") throw badRequest("The request is not valid.");
      const data = new Uint8Array(await file.arrayBuffer());
      if (data.length < 24 || PNG.some((byte, k) => data[k] !== byte)) throw badRequest("Input images must be PNG files.");
      const view = new DataView(data.buffer);
      return { role: info.role, assetId: info.assetId, data, width: view.getUint32(16), height: view.getUint32(20) };
    }),
  );
  return { fields, images };
}

async function readJson(request: Request): Promise<Fields> {
  const text = await request.text();
  if (text.length > 200_000) throw new ServerError(413, "too_large", "The request is too large.");
  try {
    const fields = JSON.parse(text);
    if (fields && typeof fields === "object") return fields;
  } catch {
    // refused below
  }
  throw badRequest("The request is not valid.");
}

function parseProposal({ criteria, feedback, rejected = [] }: Fields): ProposalInput {
  const isText = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
  const texts = (v: unknown, count: number, max: number) => Array.isArray(v) && v.length <= count && v.every((t) => isText(t, max));
  const ok =
    Array.isArray(criteria) && criteria.length <= 50 && criteria.every((c) => isText(c?.id, 200) && isText(c.label, 60) && isText(c.definition, 300) && ["hard", "soft"].includes(c.requirement)) &&
    Array.isArray(feedback) && feedback.length <= 60 && texts(rejected, 50, 400) &&
    feedback.every((f) => isText(f?.id, 200) && ["correction", "preference", "new_requirement"].includes(f.type) && isText(f.text, 600) && isText(f.request, 600) && texts(f.failed, 20, 200));
  if (!ok) throw badRequest("The request is not valid.");
  if (!(feedback as unknown[]).length) throw badRequest("먼저 결과에 피드백을 남겨 주세요.");
  return { criteria: criteria as Criterion[], feedback: feedback as ProposalInput["feedback"], rejected: rejected as string[] };
}

function parseQuestions(raw: unknown = []): Question[] {
  const isText = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
  const ok = Array.isArray(raw) && raw.length <= 80 && raw.every((q) => isText(q?.id, 200) && isText(q.label, 300) && isText(q.definition, 300) && ["hard", "soft"].includes(q.requirement));
  if (!ok) throw badRequest("The questions are not valid.");
  return (raw as Question[]).map(({ id, label, definition, requirement }) => ({ id, label, definition, requirement }));
}

function parseRequest(fields: Fields, images: InputImage[], maxSide: number): MergeRequest {
  const { intent, base = "A", feedback = [], criteria = [], sequence = 0 } = fields;
  if (typeof intent !== "string" || !intent.trim() || intent.length > MAX_TEXT) throw badRequest("A와 B를 어떻게 합칠지 적어 주세요.");
  if (!Array.isArray(feedback) || feedback.length > 40 || feedback.some((f) => typeof f !== "string" || f.length > MAX_TEXT)) throw badRequest("The feedback is not valid.");
  if (!Array.isArray(criteria) || criteria.length > 80 || criteria.some((c) => typeof c !== "string" || c.length > 300)) throw badRequest("The criteria are not valid.");
  if (base !== "A" && base !== "B" && base !== "mix") throw badRequest("Unknown base.");
  const roles = images.map((image) => image.role).join();
  const originals = base === "B" ? "B,A" : "A,B"; // the base comes first
  if (roles !== originals && roles !== `${originals},candidate`) throw badRequest("A and B are required.");
  if (images.some(({ width, height }) => !width || !height || Math.max(width, height) > maxSide)) {
    throw badRequest(`Input images can be up to ${maxSide} pixels per side.`);
  }
  return { intent: intent.trim(), base: base as Base, feedback, criteria, images, sequence: Number(sequence) || 0 };
}
