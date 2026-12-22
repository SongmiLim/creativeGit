// The replaceable merge engine: step interfaces and the order in which they run.
//   POST /api/merge     [plan] -> generate
//   POST /api/evaluate  evaluate
// Bracketed steps run only if the workflow names them. The engine is stateless: it receives
// images and text and returns a result. History lives in the browser.
import { type MergeConfig, renderPrompt, type Rubric } from "./config.js";
import { configError } from "./errors.js";

export type InputImage = {
  role: "A" | "B" | "candidate";
  assetId: string; // id of the original in the browser's history
  data: Uint8Array<ArrayBuffer>; // PNG, already shrunk to workflow.inputMaxSide
  width: number;
  height: number;
};
export type MergeRequest = {
  intent: string;
  images: InputImage[]; // A, B, then the candidate to start from (revise only)
  feedback: string[];
  sequence: number; // how many images this session has generated so far
};
export type GeneratedImage = {
  data: Uint8Array;
  model: string;
  isMock: boolean;
  seed: number | null;
  cost: number | null; // USD; null = unknown
};
export type EvaluationRow = {
  criterionId: string;
  verdict: "pass" | "needs_revision" | "uncertain";
  score?: number;
  evidence: string;
  suggestedChange?: string;
};
export type Evaluation = { rows: EvaluationRow[]; model: string; isMock: boolean };
export type Plan = Record<string, unknown>;
type Parameters = Record<string, unknown>;

export interface MergePlanner {
  plan(request: MergeRequest, parameters: Parameters): Promise<Plan>;
}
export interface ImageGenerator {
  generate(prompt: string, request: MergeRequest, parameters: Parameters): Promise<GeneratedImage>;
}
export interface Evaluator {
  evaluate(request: MergeRequest, candidate: InputImage, rubric: Rubric, plan: Plan | null, parameters: Parameters): Promise<Evaluation>;
}
export type Adapters = {
  planner: Record<string, MergePlanner>;
  generator: Record<string, ImageGenerator>;
  evaluator: Record<string, Evaluator>;
};

function pick<K extends keyof Adapters>(adapters: Adapters, config: MergeConfig, step: K): Adapters[K][string] | null {
  const spec = config.workflow[step];
  if (!spec) return null;
  const all: Adapters[K] = adapters[step];
  if (!Object.hasOwn(all, spec.adapter)) throw configError(`No ${step} adapter is named "${spec.adapter}"`);
  return all[spec.adapter] as Adapters[K][string];
}

export function checkAdapters(adapters: Adapters, config: MergeConfig): void {
  for (const step of ["planner", "generator", "evaluator"] as const) pick(adapters, config, step);
}

export async function runMerge(adapters: Adapters, config: MergeConfig, request: MergeRequest) {
  const planner = pick(adapters, config, "planner");
  const generator = pick(adapters, config, "generator")!;
  const plan = planner ? await planner.plan(request, config.workflow.planner!.parameters ?? {}) : null;
  const prompt = renderPrompt(config.prompts[request.feedback.length ? "revise" : "initial"], {
    intent: request.intent,
    feedback: request.feedback.join("\n"),
    plan: plan ? JSON.stringify(plan) : "",
  });
  const parameters = config.workflow.generator.parameters ?? {};
  return { image: await generator.generate(prompt, request, parameters), prompt, parameters, plan };
}

export async function runEvaluation(
  adapters: Adapters, config: MergeConfig, request: MergeRequest, candidate: InputImage, plan: Plan | null,
): Promise<Evaluation> {
  const evaluator = pick(adapters, config, "evaluator");
  if (!evaluator) throw configError("This workflow has no evaluator.");
  return evaluator.evaluate(request, candidate, config.rubric!, plan, config.workflow.evaluator!.parameters ?? {});
}
