// Experiment log export. Copies recorded values only; it computes no quality scores.
import type { Session, UsedCriterion } from "../types";

const quote = (text: string) => (text || "(empty)").split("\n").map((line) => `> ${line}`).join("\n");

export function sessionMarkdown(s: Session): string {
  const out = [
    `# Merge session ${s.id.slice(0, 7)}`, "",
    `- Status: ${s.status}`,
    `- A (base): ${s.base.message} \`${s.base.id.slice(0, 7)}\``,
    `- B (incoming): ${s.incoming.message} \`${s.incoming.id.slice(0, 7)}\``,
    `- Merge commit: ${s.mergedCommitId?.slice(0, 7) ?? "none"}`,
    `- Created: ${s.createdAt}`, "", "## Request", "", quote(s.userIntent), "",
  ];
  const number = (id: string) => s.attempts.find((a) => a.id === id)?.number;
  for (const a of s.attempts) {
    const source = a.isMock ? "MOCK" : a.mode === "import" ? "imported image" : (a.model ?? "none");
    out.push(`## Attempt ${a.number} (${a.mode}, ${a.status})`, "", `- Source: ${source}`);
    if (a.parameters?.base) out.push(`- Base: ${a.parameters.base}`);
    const criteria = (a.parameters?.criteria ?? []) as UsedCriterion[];
    if (criteria.length) out.push(`- Criteria sent (${criteria.length}): ${criteria.map((c) => (c.personal ? `${c.label} (personal)` : c.label)).join(", ")}`);
    if (a.parentAttemptId) out.push(`- Revised from attempt ${number(a.parentAttemptId)}`);
    if (a.repeatedAttemptId) out.push(`- Same conditions as attempt ${number(a.repeatedAttemptId)}`);
    if (a.config) {
      out.push(
        `- Workflow ${a.config.workflow.version}, prompt ${a.config.promptVersion}, rubric ${a.config.rubric?.version ?? "none"}`,
        `- Time: ${a.durationMs} ms, cost: ${a.cost === null ? "unknown" : `$${a.cost.toFixed(4)}`}, seed: ${a.seed ?? "none"}`,
      );
    }
    if (a.error) out.push(`- Error: ${a.error}`);
    if (a.actualPrompt) out.push("", "Prompt sent:", "", quote(a.actualPrompt));
    if (a.evaluation) {
      out.push("", `Evaluation (${a.evaluation.isMock ? "MOCK, not a real evaluation" : "AI"}):`, "");
      for (const row of a.evaluation.rows) {
        const label = a.config?.rubric?.criteria.find((c) => c.id === row.criterionId)?.label ?? row.criterionId;
        out.push(`- ${label}: ${row.verdict}${row.score ? ` ${row.score}/5` : ""}. ${row.evidence}`);
      }
    } else if (a.status === "succeeded") out.push("", "Not evaluated.");
    if (a.feedback.length) out.push("", "Human feedback:", "");
    for (const f of a.feedback) {
      if (f.type === "check") out.push(`- Check ${f.criterionId}: ${f.verdict ?? "taken back"}`);
      else if (f.type === "judgment") out.push(`- ${f.criterionId}: ${f.judgment ?? "not reviewed"}`);
      else out.push(`- ${f.type}${f.author ? ` by ${f.author}` : ""}:`, "", quote(f.text), "");
    }
    if (a.draftNote.trim()) out.push("", "Unsent note:", "", quote(a.draftNote));
    out.push("");
  }
  return out.join("\n");
}
