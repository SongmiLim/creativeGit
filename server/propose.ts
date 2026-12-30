// Proposes evaluation criteria from written feedback. Stateless, like engine.ts: text in, proposals out.
// The model sees short ids (C1, F1). Whatever it says about ids it was not given is dropped.
import type { Criterion, ProposalConfig } from "./config.js";
import { renderTemplate } from "./config.js";
import { ServerError, stepError } from "./errors.js";
import type { FeedbackGroup, FeedbackType, ProposalItem } from "./types.js";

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
    groups: { // makes the model sort the feedback before it proposes
      type: "array", minItems: 1,
      items: { type: "object", properties: { problem: text, feedback: { type: "array", items: text }, covered_by: text }, required: ["problem", "feedback", "covered_by"] },
    },
    proposals: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: text, definition: text, rule: text, requirement: { type: "string", enum: ["hard", "soft"] }, reason: text, replaces: text,
          feedback: { type: "array", items: text },
        },
        required: ["label", "definition", "rule", "requirement", "reason", "replaces", "feedback"],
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

/** Turns the model's answer into groups and proposals. Null: the answer does not have the agreed shape. */
export function readAnswer(value: any, { criteria, feedback }: ProposalInput): { groups: FeedbackGroup[]; items: ProposalItem[] } | null {
  if (!Array.isArray(value?.proposals) || !Array.isArray(value.groups)) return null;
  const criterion = (ref: unknown) => criteria[Number(/^C(\d+)$/.exec(String(ref))?.[1]) - 1]?.id ?? null;
  const known = (refs: unknown[]) => [...new Set(refs.map((ref) => feedback[Number(/^F(\d+)$/.exec(String(ref))?.[1]) - 1]?.id))].filter((id): id is string => Boolean(id));
  const groups: FeedbackGroup[] = [];
  const placed = new Set<string>(); // every feedback belongs to one group at most
  for (const raw of value.groups.slice(0, 30)) {
    if (typeof raw?.problem !== "string" || !raw.problem.trim() || !Array.isArray(raw.feedback)) return null;
    const feedbackIds = known(raw.feedback).filter((id) => !placed.has(id));
    feedbackIds.forEach((id) => placed.add(id));
    if (feedbackIds.length) groups.push({ problem: oneLine(raw.problem).slice(0, 100), feedbackIds, coveredBy: criterion(raw.covered_by) });
  }
  const caught = new Set(groups.filter((g) => g.coveredBy).flatMap((g) => g.feedbackIds));
  const items: ProposalItem[] = [];
  for (const raw of value.proposals.slice(0, MAX_ITEMS)) {
    const texts = [raw?.label, raw?.definition, raw?.reason];
    if (texts.some((t) => typeof t !== "string" || !t.trim()) || !["hard", "soft"].includes(raw.requirement) || !Array.isArray(raw.feedback)) return null;
    const feedbackIds = known(raw.feedback);
    if (!feedbackIds.length) continue; // no evidence, no proposal
    if (feedbackIds.every((id) => caught.has(id))) continue; // a current criterion catches all of it, so there is nothing to add
    const replaces = criterion(raw.replaces);
    const [label, definition, reason] = texts.map(oneLine) as [string, string, string];
    if (!replaces && criteria.some((c) => c.label === label)) continue; // already there
    items.push({ label: label.slice(0, 60), definition: definition.slice(0, 300), requirement: raw.requirement, prompt: typeof raw.rule === "string" ? oneLine(raw.rule).slice(0, 300) : "", reason: reason.slice(0, 500), replaces, feedbackIds });
  }
  return { groups, items };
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
      const answer = readAnswer(value, input);
      if (answer) return { ...answer, model, isMock, prompt, calls: call };
    } catch (error) {
      if (!(error instanceof SchemaMiss)) throw error instanceof ServerError ? error : stepError("AI가 제안을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.");
    }
  }
  throw stepError("AI가 정해진 형식으로 답하지 못했습니다. 잠시 후 다시 시도해 주세요.", "bad_answer");
}
