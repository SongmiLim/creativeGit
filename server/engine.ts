// The replaceable merge engine: step interfaces and the order in which they run.
//   POST /api/merge     [plan] -> generate
//   POST /api/evaluate  evaluate
// Bracketed steps run only if the workflow names them. The engine is stateless: it receives
// images and text and returns a result. History lives in the browser.
import { type Base, type Criterion, type MergeConfig, renderTemplate } from "./config.js";
import { configError, ServerError } from "./errors.js";
import { pixelRows, strictest, withMeasured } from "./evaluate.js";
import { BY_CODE, fitsBase } from "./loop.js";
import { changedArea } from "./pixels.js";

export type InputImage = {
  role: "A" | "B" | "candidate";
  assetId: string; // id of the original in the browser's history
  data: Uint8Array<ArrayBuffer>; // PNG, already shrunk to workflow.inputMaxSide
  width: number;
  height: number;
};
export type MergeRequest = {
  intent: string;
  base: Base;
  images: InputImage[]; // the base first (A, B or B, A), then the candidate if this continues from one
  feedback: string[]; // oldest first
  criteria: string[]; // rules that always apply, common ones first. Prompt sets without criteria.md leave them out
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
  score?: number; // 0 to 2; missing if it could not be judged
  evidence: string;
  suggestedChange?: string;
};
/** One question for the evaluator. */
export type Question = Pick<Criterion, "id" | "label" | "definition" | "requirement">;
export type Evaluation = { rows: EvaluationRow[]; model: string; isMock: boolean; onlyObjects?: boolean }; // onlyObjects: the request leaves the rest of the picture as it was
export type Judge = { name: string; model: string; rows: EvaluationRow[]; error?: string }; // error: this judge did not answer
export type Plan = Record<string, unknown>;
type Parameters = Record<string, unknown>;

export interface MergePlanner {
  plan(request: MergeRequest, parameters: Parameters): Promise<Plan>;
}
export interface ImageGenerator {
  generate(prompt: string, request: MergeRequest, parameters: Parameters): Promise<GeneratedImage>;
}
export interface Evaluator {
  /** `images`: A, B, candidate. `prompt` is empty for workflows whose evaluator has none. */
  evaluate(prompt: string, images: InputImage[], questions: Question[], parameters: Parameters): Promise<Evaluation>;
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

function promptFor({ prompts, workflow }: MergeConfig, { intent, base, images, feedback, criteria }: MergeRequest, plan: Plan | null): string {
  const continues = images.some((image) => image.role === "candidate");
  // Older prompts call image 0 "A" and image 2 "the candidate", which would be wrong here.
  if (!prompts.edit && workflow.generator.adapter !== "mock" && (base !== "A" || (feedback.length && !continues))) {
    throw configError(`prompts/${workflow.prompt} cannot start from "${base}" or regenerate from the originals. Use baseline-v1 or later.`);
  }
  const names = { first: images[0]!.role, second: images[1]!.role };
  const template = !feedback.length ? prompts.initial : continues ? (prompts.continue ?? prompts.revise) : prompts.revise;
  return renderTemplate(template, {
    ...names, intent, plan: plan ? JSON.stringify(plan) : "",
    base: renderTemplate((base === "mix" ? prompts.mix : prompts.edit) ?? "", names),
    criteria: criteria.length ? renderTemplate(prompts.criteria ?? "", { criteria: criteria.map((text) => `- ${text}`).join("\n") }) : "",
    feedback: continues ? feedback.join("\n") : feedback.map((text) => (prompts.edit ? `- ${text}` : text)).join("\n"),
  });
}

export async function runMerge(adapters: Adapters, config: MergeConfig, request: MergeRequest) {
  const planner = pick(adapters, config, "planner");
  const generator = pick(adapters, config, "generator")!;
  const plan = planner ? await planner.plan(request, config.workflow.planner!.parameters ?? {}) : null;
  const prompt = promptFor(config, request, plan);
  const parameters = config.workflow.generator.parameters ?? {};
  return { image: await generator.generate(prompt, request, parameters), prompt, parameters, plan };
}

/**
 * Asks the rubric's questions first, then the criteria this image was made with, each once. With several judges,
 * each answers in its own conversation at the same time. If some fail, the others decide; if all fail, so does the check.
 * `onJudge` hears each judge as soon as it is done.
 *
 * With `pixels`, code also scores the criteria about keeping the starting picture. Most judges must agree that the
 * request only concerns objects: new light, for example, changes every pixel.
 */
export async function runEvaluation(adapters: Adapters, config: MergeConfig, request: MergeRequest, candidate: InputImage, sent: Question[], onJudge: (judge: Judge, criteria: Question[]) => void = () => {}) {
  const evaluator = pick(adapters, config, "evaluator");
  if (!evaluator) throw configError("This workflow has no evaluator.");
  const texts = config.evaluationPrompts;
  const always = config.rubric!.criteria.filter((c) => fitsBase(c, request.base)).map(({ id, label, definition, requirement }): Question => ({ id, label, definition, requirement }));
  const all = texts ? [...always, ...sent.filter((c) => always.every((a) => a.id !== c.id))] : always;
  const sameAs = config.workflow.evaluator!.sameAs ?? {};
  const criteria = all.filter(({ id }) => !all.some((other) => other.id === sameAs[id]));
  const { intent, base, feedback } = request;
  const promptWith = (focus: string) => texts ? renderTemplate(texts.evaluate, {
    focus,
    intent: JSON.stringify(intent), // quoted, so that it reads as data
    base: renderTemplate(base === "mix" ? texts.mix : texts.edit, { base }),
    feedback: feedback.length ? renderTemplate(texts.feedback, { feedback: feedback.map((text) => `- ${JSON.stringify(text)}`).join("\n") }) : "",
    criteria: criteria.map((c, i) => `C${i + 1}. ${c.definition.replace(/\s+/g, " ")}`).join("\n"),
  }) : "";
  const image = (role: "A" | "B") => request.images.find((i) => i.role === role)!;
  const { parameters = {}, judges: specs = [] } = config.workflow.evaluator!;
  const ask = (focus: string, own: Parameters = {}) => evaluator.evaluate(promptWith(focus), [image("A"), image("B"), candidate], criteria, { ...parameters, ...own });
  const rubricVersion = config.rubric!.version;
  if (!specs.length) {
    const { rows, model, isMock } = await ask("");
    return { rubricVersion, evaluatorModel: model, isMock, rows, criteria };
  }
  const { pixels } = config.workflow.evaluator!;
  const changed = pixels && base !== "mix" ? changedArea(image(base).data, candidate.data) : null;
  const measured = pixels && changed !== null ? pixelRows(changed, pixels, criteria) : [];
  const byCode: Judge | null = measured.length ? { name: pixels!.name, model: BY_CODE, rows: measured } : null;
  let told = false;
  const settled = await Promise.all(specs.map(async ({ name, parameters: own }, i) => {
    const done = await ask(texts!.focus[i]!, own).then(
      (answer) => ({ answer, judge: { name, model: answer.model, rows: answer.rows } as Judge }),
      (reason: unknown) => ({ reason, judge: { name, model: String(own?.model ?? parameters.model ?? ""), rows: [], error: reason instanceof ServerError ? reason.message : "답하지 못했습니다." } as Judge }),
    );
    const compare = byCode && "answer" in done && done.answer.onlyObjects;
    if (compare && !told) onJudge(byCode, criteria);
    told ||= Boolean(compare);
    onJudge(done.judge, criteria);
    return done;
  }));
  const answers = settled.flatMap((s) => ("answer" in s ? [s.answer] : []));
  if (!answers.length) throw (settled[0] as { reason: unknown }).reason;
  const compares = byCode && answers.filter((a) => a.onlyObjects).length * 2 > answers.length;
  const judges = compares ? [byCode, ...settled.map((s) => s.judge)] : settled.map((s) => s.judge);
  const byJudge = answers.map((a) => a.rows);
  const rows = strictest(byJudge).map((row) => {
    const own = compares && measured.find((m) => m.criterionId === row.criterionId);
    return own ? withMeasured(own, byJudge) : row;
  });
  return { rubricVersion, evaluatorModel: [...new Set(answers.map((a) => a.model))].join(", "), isMock: answers.some((a) => a.isMock), rows, criteria, judges };
}
