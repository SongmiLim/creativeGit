// Proposes evaluation criteria from written feedback. Stateless, like engine.ts: text in, proposals out.
// The model sees short ids (C1, F1). Whatever it says about ids it was not given is dropped.
import type { Criterion, ProposalConfig } from "./config.js";
import { renderTemplate } from "./config.js";
import { ServerError, stepError } from "./errors.js";
import type { FeedbackType, ProposalItem } from "./types.js";

export type ProposalInput = {
  criteria: Criterion[];
  feedback: { id: string; type: FeedbackType; text: string; request: string; failed: string[] }[];
  rejected: string[];
};
export type Answer = { value: unknown; model: string; isMock: boolean };
export interface Proposer {
  /** Throws `SchemaMiss` if the model answered, but not in the given shape. */
  propose(prompt: string, schema: object, parameters: Record<string, unknown>): Promise<Answer>;
}
export class SchemaMiss extends Error {}

const text = { type: "string" };
export const SCHEMA = {
  type: "object",
  properties: {
    groups: { // makes the model sort the feedback before it proposes; not stored
      type: "array", minItems: 1,
      items: { type: "object", properties: { problem: text, feedback: { type: "array", items: text }, covered_by: text }, required: ["problem", "feedback", "covered_by"] },
    },
    proposals: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: text, definition: text, requirement: { type: "string", enum: ["hard", "soft"] }, reason: text, replaces: text,
          feedback: { type: "array", items: text },
        },
        required: ["label", "definition", "requirement", "reason", "replaces", "feedback"],
      },
    },
  },
  required: ["groups", "proposals"],
};
const MAX_ITEMS = 4;

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const list = (lines: string[]) => lines.join("\n") || "(none)";

export function buildPrompt(template: string, { criteria, feedback, rejected }: ProposalInput): string {
  return renderTemplate(template, {
    criteria: list(criteria.map((c, i) => `C${i + 1} [${c.requirement}] ${oneLine(c.label)}: ${oneLine(c.definition)}`)),
    rejected: list(rejected.map((r) => `- ${oneLine(r)}`)),
    feedback: list(feedback.map((f, i) =>
      `F${i + 1} [${f.type}] ${JSON.stringify(oneLine(f.text))} | request: ${JSON.stringify(oneLine(f.request).slice(0, 200))} | failed: ${f.failed.join(", ") || "none recorded"}`)),
  });
}

/** Turns the model's answer into proposals. Null: the answer does not have the agreed shape. */
export function readAnswer(value: any, { criteria, feedback }: ProposalInput): ProposalItem[] | null {
  if (!Array.isArray(value?.proposals)) return null;
  const items: ProposalItem[] = [];
  for (const raw of value.proposals.slice(0, MAX_ITEMS)) {
    const texts = [raw?.label, raw?.definition, raw?.reason];
    if (texts.some((t) => typeof t !== "string" || !t.trim()) || !["hard", "soft"].includes(raw.requirement) || !Array.isArray(raw.feedback)) return null;
    const feedbackIds = [...new Set(raw.feedback.map((ref: unknown) => feedback[Number(/^F(\d+)$/.exec(String(ref))?.[1]) - 1]?.id))].filter((id): id is string => Boolean(id));
    if (!feedbackIds.length) continue; // no evidence, no proposal
    const replaces = criteria[Number(/^C(\d+)$/.exec(String(raw.replaces))?.[1]) - 1]?.id ?? null;
    const [label, definition, reason] = texts.map(oneLine) as [string, string, string];
    if (!replaces && criteria.some((c) => c.label === label)) continue; // already there
    items.push({ label: label.slice(0, 60), definition: definition.slice(0, 300), requirement: raw.requirement, reason: reason.slice(0, 500), replaces, feedbackIds });
  }
  return items;
}

/**
 * Asks once, and once more only if the answer has the wrong shape. `spend` counts each call against
 * the daily limit and throws when it is used up. Any other failure is never repeated.
 */
export async function runProposal(proposer: Proposer, config: ProposalConfig, input: ProposalInput, spend: () => Promise<void>) {
  const prompt = buildPrompt(config.promptText, input);
  for (let call = 1; call <= 2; call++) {
    await spend();
    try {
      const { value, model, isMock } = await proposer.propose(prompt, SCHEMA, config.proposer.parameters ?? {});
      const items = readAnswer(value, input);
      if (items) return { items, model, isMock, prompt, calls: call };
    } catch (error) {
      if (!(error instanceof SchemaMiss)) throw error instanceof ServerError ? error : stepError("AI가 제안을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.");
    }
  }
  throw stepError("AI가 정해진 형식으로 답하지 못했습니다. 잠시 후 다시 시도해 주세요.", "bad_answer");
}
