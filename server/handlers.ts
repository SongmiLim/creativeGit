// Request handlers for /api. Standard Request/Response, used by Vercel (api/*.ts) and by the local
// Vite server (vite.config.ts).
import { cloudflareGenerator } from "./adapters/cloudflare.js";
import { mockAdapters } from "./adapters/mock.js";
import { loadConfig } from "./config.js";
import { type Adapters, checkAdapters, type InputImage, type MergeRequest, type Plan, runEvaluation, runMerge } from "./engine.js";
import { badRequest, ServerError } from "./errors.js";
import { MemoryLimiter, type UsageLimiter } from "./limits.js";

type Env = Record<string, string | undefined>;
export type Mode = "mock" | "live";
type Options = { root?: string; env?: Env; adapters?: Partial<Adapters>; limiter?: UsageLimiter; mockDelayMs?: number };

const MAX_TEXT = 4000;
const MAX_BODY = 4_000_000; // Vercel rejects bodies and responses above 4.5 MB
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function limit(env: Env, name: string, fallback: number): number {
  const value = Number(env[name] || fallback);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function createHandlers({ root = process.cwd(), env = process.env, adapters: extra, limiter, mockDelayMs = 900 }: Options = {}) {
  // Register adapters here. Workflow files choose among them by name.
  const mock = mockAdapters(root, mockDelayMs);
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
  const adapters: Adapters = {
    planner: { ...extra?.planner },
    generator: { mock: mock.generator, ...(account && token && { cloudflare: cloudflareGenerator(account, token) }), ...extra?.generator },
    evaluator: { mock: mock.evaluator, ...extra?.evaluator },
  };
  const workflows: Record<Mode, string> = { mock: "mock-v0", live: env.CREATIVE_GIT_LIVE_WORKFLOW || "baseline-v0" };
  const dailyTotal = limit(env, "AI_DAILY_LIMIT", 60);
  const usage = limiter ?? new MemoryLimiter(dailyTotal, limit(env, "AI_DAILY_LIMIT_PER_VISITOR", 10));
  const liveEnabled = dailyTotal > 0 && Boolean((account && token) || extra?.generator);

  const config = (mode: unknown) => {
    if (mode !== "mock" && mode !== "live") throw badRequest("Unknown mode.");
    if (mode === "live" && !liveEnabled) throw new ServerError(503, "live_unavailable", "AI mode is not set up on this server. Use mock mode.");
    const loaded = loadConfig(root, workflows[mode]);
    checkAdapters(adapters, loaded);
    return loaded;
  };
  const takeCall = async (request: Request) => {
    const visitor = request.headers.get("x-real-ip") ?? "local"; // set by Vercel, not by the visitor
    const refusal = await usage.take(visitor);
    if (refusal) throw new ServerError(429, "daily_limit", refusal);
  };

  return {
    status: route(async () => {
      const describe = (mode: Mode) => {
        const { workflow } = config(mode);
        return { workflow: workflow.version, inputMaxSide: workflow.inputMaxSide, model: String(workflow.generator.parameters?.model ?? workflow.generator.adapter) };
      };
      return { mock: describe("mock"), live: liveEnabled ? describe("live") : null };
    }),

    /** [plan] -> generate. With feedback, the workflow's revise prompt is used. */
    merge: route(async (request) => {
      const { fields, images } = await readForm(request);
      const settings = config(fields.mode);
      const mergeRequest = parseRequest(fields, images, settings.workflow.inputMaxSide);
      if (fields.mode === "live") await takeCall(request);
      const { image, ...rest } = await runMerge(adapters, settings, mergeRequest);
      const data = Buffer.from(image.data).toString("base64");
      if (data.length > MAX_BODY) throw new ServerError(502, "too_large", "The generated image is too large to send back. Lower maxSide in the workflow.");
      return { ...rest, image: data, model: image.model, isMock: image.isMock, seed: image.seed, cost: image.cost, config: settings };
    }),

    /** Judges one candidate against the workflow's rubric. The candidate is the last image. */
    evaluate: route(async (request) => {
      const { fields, images } = await readForm(request);
      const settings = config(fields.mode);
      const candidate = images.pop();
      if (!candidate) throw badRequest("A candidate image is required.");
      const mergeRequest = parseRequest(fields, images, settings.workflow.inputMaxSide);
      if (fields.mode === "live") await takeCall(request);
      const plan = fields.plan && typeof fields.plan === "object" ? (fields.plan as Plan) : null;
      const evaluation = await runEvaluation(adapters, settings, mergeRequest, candidate, plan);
      return { rubricVersion: settings.rubric!.version, evaluatorModel: evaluation.model, isMock: evaluation.isMock, rows: evaluation.rows };
    }),
  };
}

function route(handle: (request: Request) => Promise<unknown>) {
  return async (request: Request): Promise<Response> => {
    try {
      // Other websites must not spend this site's quota through a visitor's browser.
      const origin = request.headers.get("origin");
      const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
      if (origin && host && URL.parse(origin)?.host !== host) throw new ServerError(403, "bad_origin", "Request blocked.");
      return Response.json(await handle(request), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof ServerError) return Response.json({ code: error.code, message: error.message }, { status: error.status });
      console.error(error); // details stay in the server log
      return Response.json({ code: "server_error", message: "The server failed unexpectedly. See the server log." }, { status: 500 });
    }
  };
}

type Fields = Record<string, unknown>;

/** The body is a form: `request` (JSON) and one PNG file per entry of request.images. */
async function readForm(request: Request): Promise<{ fields: Fields; images: InputImage[] }> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) throw new ServerError(413, "too_large", "The images are too large to send.");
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

function parseRequest(fields: Fields, images: InputImage[], maxSide: number): MergeRequest {
  const { intent, feedback = [], sequence = 0 } = fields;
  if (typeof intent !== "string" || !intent.trim() || intent.length > MAX_TEXT) throw badRequest("Describe how A and B should be merged.");
  if (!Array.isArray(feedback) || feedback.length > 20 || feedback.some((f) => typeof f !== "string" || f.length > MAX_TEXT)) throw badRequest("The feedback is not valid.");
  const roles = images.map((image) => image.role).join();
  if (roles !== "A,B" && roles !== "A,B,candidate") throw badRequest("A and B are required.");
  if (images.some(({ width, height }) => !width || !height || Math.max(width, height) > maxSide)) {
    throw badRequest(`Input images can be up to ${maxSide} pixels per side.`);
  }
  return { intent: intent.trim(), feedback, images, sequence: Number(sequence) || 0 };
}
