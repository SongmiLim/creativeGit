// Loads workflows/, prompts/ and rubrics/. The full contents are returned with every result, so
// the browser can store exactly what produced each attempt.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configError } from "./errors.js";

export type StepSpec = { adapter: string; parameters?: Record<string, unknown> };
/** After a check: at most `maxRetries` new images, while the score is below `passPercent` or a hard criterion scores 0. */
export type LoopSpec = { maxRetries: number; passPercent: number };
/** One judge: a separate conversation that cannot see the others. `focus` names a prompt file; `parameters` replace those of the evaluator. */
export type JudgeSpec = { name: string; focus: string; parameters?: Record<string, unknown> };
/** Code compares the result with its starting picture and scores `criteria` next to the judges: 2 up to `same` percent changed, 1 up to `near`, else 0. `fix` goes to the image model. */
export type PixelSpec = { name: string; criteria: string[]; same: number; near: number; fix: string };
export type Workflow = {
  version: string;
  description?: string;
  inputMaxSide: number; // the browser shrinks input images to this many pixels
  planner: StepSpec | null;
  // `preferred` models are used first, best one first, up to `perDay` images a day for the whole site.
  generator: StepSpec & { preferred?: { model: string; perDay: number }[] };
  // With a prompt, it also judges the criteria sent with the generation. `sameAs`: { id: other } leaves `id` out of the score when `other` is asked too, so that one flaw does not count twice.
  evaluator: (StepSpec & { prompt?: string; judges?: JudgeSpec[]; pixels?: PixelSpec; sameAs?: Record<string, string> }) | null;
  loop?: LoopSpec | null;
  prompt: string;
  rubric: string | null;
};
export type Criterion = { id: string; label: string; definition: string; requirement: "hard" | "soft"; sourceRef?: string;
  // Common criteria only:
  group?: string; // heading on the screen
  prompt?: string; // the sentence sent with a generation; without it, the definition is sent
  onlyWithBase?: boolean; // about keeping one image as it was, so not for a mix
  onlyInMix?: boolean; // about blending both, so not when one image is kept
  startsOff?: boolean; // each person has to switch it on
};
export type Rubric = { version: string; criteria: Criterion[] };
/** What the result starts from: one of the two images, or a mix of both. */
export type Base = "A" | "B" | "mix";
export type MergeConfig = {
  workflow: Workflow;
  promptVersion: string;
  // `continue` and the two base texts came with baseline-v1. Older prompt sets only know "A, then B".
  prompts: { initial: string; revise: string; continue?: string; edit?: string; mix?: string; criteria?: string };
  evaluationPrompts?: EvaluationPrompts;
  rubric: Rubric | null;
};
export type EvaluationPrompts = Record<"evaluate" | "edit" | "mix" | "feedback", string> & { focus: string[] }; // one per judge

export type ProposalConfig = { version: string; description?: string; proposer: StepSpec; prompt: string; promptText: string };

const PLACEHOLDER = /\{\{(\w+)\}\}/g;
const PROMPT_VARIABLES = new Set(["intent", "feedback", "plan", "base", "first", "second", "criteria", "focus"]);

function read(root: string, path: string): string {
  try {
    return readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n");
  } catch {
    throw configError(`Missing file: ${path}`);
  }
}

function readJson(root: string, folder: string, version: string): Record<string, any> {
  const path = `${folder}/${version}.json`;
  let value;
  try {
    value = JSON.parse(read(root, path));
  } catch (error) {
    throw error instanceof SyntaxError ? configError(`${path}: ${error.message}`) : error;
  }
  if (value?.version !== version) throw configError(`${path}: "version" must be "${version}"`);
  return value;
}

export function readRubric(root: string, version: string): Rubric {
  const rubric = readJson(root, "rubrics", version);
  const where = `rubrics/${version}.json`;
  if (!Array.isArray(rubric.criteria) || !rubric.criteria.length) {
    throw configError(`${where}: "criteria" must be a non-empty list`);
  }
  for (const item of rubric.criteria) {
    for (const key of ["id", "label", "definition"]) {
      if (typeof item?.[key] !== "string") throw configError(`${where}: every criterion needs a text "${key}"`);
    }
    if (!["hard", "soft"].includes(item.requirement)) {
      throw configError(`${where}: ${item.id}: "requirement" must be "hard" or "soft"`);
    }
  }
  if (new Set(rubric.criteria.map((c: Criterion) => c.id)).size !== rubric.criteria.length) {
    throw configError(`${where}: criterion ids must be unique`);
  }
  return rubric as Rubric;
}

export function loadConfig(root: string, version: string): MergeConfig {
  const where = `workflows/${version}.json`;
  const workflow = readJson(root, "workflows", version) as Workflow;
  for (const step of ["planner", "generator", "evaluator"] as const) {
    if (workflow[step] == null && step !== "generator") workflow[step] = null;
    else if (typeof workflow[step]?.adapter !== "string") throw configError(`${where}: "${step}" needs an "adapter"`);
  }
  const { preferred = [] } = workflow.generator;
  if (!Array.isArray(preferred) || preferred.some((p) => typeof p?.model !== "string" || !Number.isInteger(p.perDay))) throw configError(`${where}: "preferred" needs a "model" and "perDay"`);
  if (!Number.isInteger(workflow.inputMaxSide) || workflow.inputMaxSide < 64 || workflow.inputMaxSide > 1024) {
    throw configError(`${where}: "inputMaxSide" must be a whole number from 64 to 1024`);
  }
  const { loop, evaluator } = workflow;
  if (loop && (!evaluator || !Number.isInteger(loop.maxRetries) || loop.maxRetries < 0 || loop.maxRetries > 5 || !(loop.passPercent > 0 && loop.passPercent <= 100))) {
    throw configError(`${where}: "loop" needs an evaluator, "maxRetries" from 0 to 5 and "passPercent" from 1 to 100`);
  }
  const judges = evaluator?.judges ?? [];
  if (!Array.isArray(judges) || judges.length > 5 || judges.some((j) => typeof j?.name !== "string" || typeof j.focus !== "string") || (judges.length && !evaluator?.prompt)) {
    throw configError(`${where}: "judges" needs an evaluator prompt and at most 5 entries with a "name" and a "focus"`);
  }
  const { pixels } = evaluator ?? {};
  if (pixels && (!judges.length || typeof pixels.name !== "string" || typeof pixels.fix !== "string" || !Array.isArray(pixels.criteria) || !(pixels.same >= 0 && pixels.same <= pixels.near && pixels.near <= 100))) {
    throw configError(`${where}: "pixels" needs judges, a "name", "criteria", a "fix" and limits with 0 <= "same" <= "near" <= 100`);
  }
  const sameAs = evaluator?.sameAs;
  if (sameAs !== undefined && (!sameAs || typeof sameAs !== "object" || Object.values(sameAs).some((id) => typeof id !== "string" || id in sameAs))) {
    throw configError(`${where}: "sameAs" must map a criterion id to another one that is not left out itself`);
  }
  const prompt = (name: string, folder = workflow.prompt) => {
    const path = `prompts/${folder}/${name}.md`;
    const text = read(root, path).trim();
    for (const [, variable] of text.matchAll(PLACEHOLDER)) {
      if (!PROMPT_VARIABLES.has(variable!)) throw configError(`${path}: unknown variable {{${variable}}}`);
    }
    return text;
  };
  const hasCriteria = existsSync(join(root, `prompts/${workflow.prompt}/criteria.md`));
  const hasBases = existsSync(join(root, `prompts/${workflow.prompt}/base-edit.md`));
  if (workflow.evaluator && !workflow.rubric) throw configError(`${where}: an evaluator needs a rubric`);
  return {
    workflow,
    promptVersion: workflow.prompt,
    prompts: { initial: prompt("initial"), revise: prompt("revise"), ...(hasBases && { continue: prompt("continue"), edit: prompt("base-edit"), mix: prompt("base-mix") }), ...(hasCriteria && { criteria: prompt("criteria") }) },
    ...(evaluator?.prompt && { evaluationPrompts: { evaluate: prompt("evaluate", evaluator.prompt), edit: prompt("base-edit", evaluator.prompt), mix: prompt("base-mix", evaluator.prompt), feedback: prompt("feedback", evaluator.prompt), focus: judges.map((j) => prompt(j.focus, evaluator.prompt)) } }),
    rubric: workflow.rubric ? readRubric(root, workflow.rubric) : null,
  };
}

/** The step that proposes criteria. The whole prompt is returned, so it can be stored with the result. */
export function loadProposalConfig(root: string, version: string): ProposalConfig {
  const config = readJson(root, "workflows", version);
  if (typeof config.proposer?.adapter !== "string") throw configError(`workflows/${version}.json: "proposer" needs an "adapter"`);
  return { ...config, promptText: read(root, `prompts/${config.prompt}/propose.md`).trim() } as ProposalConfig;
}

/** One pass, so text typed by the user is never treated as a template. */
export const renderTemplate = (template: string, values: Record<string, string>) =>
  template.replace(PLACEHOLDER, (_, name: string) => values[name] ?? "").trim();
