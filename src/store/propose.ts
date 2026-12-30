// Asks the AI for criteria and records the answer, also when it failed. Runs in this tab, like generate().
import type { ManageState, Mode } from "../types";
import { call, request } from "./client";

const MAX_FEEDBACK = 60; // the newest ones; the server accepts no more
const cut = (text: string) => text.slice(0, 600);

export async function propose(mode: Mode, state: ManageState): Promise<ManageState> {
  const rubric = state.versions.at(-1)!;
  const feedback = state.feedback.slice(-MAX_FEEDBACK).map(({ id, type, text, request: asked, failed }) => ({ id, type, text: cut(text), request: cut(asked), failed: failed.slice(0, 20) }));
  const rejected = state.proposals.flatMap((p) => p.items.filter((_, i) => p.decisions && !p.decisions[i]!.accepted).map((i) => `${i.label}: ${i.definition}`)).slice(-50);
  const start = performance.now();
  const record = (result: object) => call("addProposal", {
    proposal: { basedOn: rubric.number, feedbackIds: feedback.map((f) => f.id), groups: [], items: [], isMock: mode === "mock", durationMs: Math.max(1, Math.round(performance.now() - start)), ...result },
  });
  let answer;
  try {
    answer = await request("/api/propose", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode, criteria: rubric.criteria.map(({ id, label, definition, requirement }) => ({ id, label, definition, requirement })), feedback, rejected }),
    });
  } catch (error) {
    await record({ error: (error as Error).message });
    throw error;
  }
  const { groups, items, model, isMock, prompt, config } = answer;
  return record({ groups, items, model, isMock, config, actualPrompt: prompt });
}
