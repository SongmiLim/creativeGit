// Turns records into files. Copies recorded values only; it computes no quality scores.
import { grade, MAX_SCORE } from "../../server/loop";
import type { Attempt, Criterion, FeedbackEntry, Note, RepoState, Session, UsedCriterion } from "../types";
import { formatDate, SESSION_LABEL } from "../util";

export type Table = { head: string[]; rows: unknown[][] };

const MODE = { initial: "만들기", regenerate: "다시 만들기", revise: "피드백 반영", import: "가져옴" };
const STATUS = { running: "만드는 중", succeeded: "완성", failed: "실패", cancelled: "취소됨" };
const TYPE = { correction: "고칠 점", preference: "취향", new_requirement: "새 요구" };
const VERDICT = { pass: "통과", needs_revision: "고쳐야 함", uncertain: "모르겠음" };
const JUDGMENT = { agree: "동의", disagree: "동의 안 함", unsure: "모르겠음" };

const quote = (text: string) => (text || "(비어 있음)").split("\n").map((line) => `> ${line}`).join("\n");
const source = (a: Attempt) => (a.isMock ? "예시 이미지 (AI가 만든 결과가 아님)" : a.mode === "import" ? "가져온 이미지" : (a.model ?? "없음"));
const sent = (a: Attempt) => ((a.parameters?.criteria ?? []) as UsedCriterion[]).map((c) => (c.personal ? `${c.label} (내 기준)` : c.label)).join(", ");
const percent = (a: Attempt) => (a.evaluation && a.config?.workflow.loop ? (grade(a.evaluation, a.config.workflow.loop)?.percent ?? "") : "");
const notes = (a: Attempt) => ((a.parameters?.notes ?? []) as Note[]).map((n) => n.text);
const mode = (a: Attempt) => (a.parameters?.auto ? "AI가 다시" : MODE[a.mode]);
const way = (a: Attempt) => (!a.parameters?.base ? "" : a.parameters.base === "mix" ? "어우러지게 섞기" : `그대로 합치기${a.parameters.base === "B" ? " (B에서 시작)" : ""}`);
const written = (a: Attempt) => a.feedback.filter((f) => f.type !== "check" && f.type !== "judgment").map((f) => f.text);

/** For Excel. The BOM keeps Korean readable. */
export function csv({ head, rows }: Table): string {
  const cell = (value: unknown) => {
    const text = String(value ?? "");
    return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`; // a leading ' stops Excel from running it as a formula
  };
  return "\uFEFF" + [head, ...rows].map((row) => row.map(cell).join(",")).join("\r\n");
}

export function markdown(title: string, { head, rows }: Table): string {
  const line = (row: unknown[]) => `| ${row.map((value) => String(value ?? "").replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r?\n/g, "<br>")).join(" | ")} |`;
  return [`# ${title}`, "", ...(rows.length ? [line(head), line(head.map(() => "---")), ...rows.map(line)] : ["아직 없습니다."]), ""].join("\n");
}

/** `all`: the site owner's list, which also has what people keep for themselves. */
export const feedbackTable = (feedback: FeedbackEntry[], all: boolean): Table => ({
  head: ["날짜", "닉네임", "사람 번호", "피드백", "요청문", "프로젝트", "결과 번호", "고쳐야 함", ...(all ? ["앞으로도 반영"] : [])],
  rows: feedback.map((f) => [
    formatDate(f.createdAt), f.author, f.person, f.text, f.request, f.source?.projectName, f.source?.attemptNumber, f.failed.join(", "), ...(all ? [f.kept ? "예" : ""] : []),
  ]),
});

export const criteriaTable = (criteria: Criterion[]): Table => ({
  head: ["묶음", "기준", "확인할 질문", "중요도", "처음 상태", "AI에게 보내는 문장"],
  rows: criteria.map((c) => [c.group, c.label, c.definition, c.requirement === "hard" ? "꼭 지킬 것" : "가능하면", c.startsOff ? "꺼짐" : "켜짐", c.prompt]),
});

/** One row per attempt. */
export const attemptTable = (sessions: Session[]): Table => ({
  head: ["A", "B", "결과 번호", "날짜", "방법", "상태", "합치는 방법", "요청문", "보낸 기준", "AI가 고치라고 한 점", "AI 점수", "AI가 찾은 문제", "이 결과에 남긴 피드백", "만든 것", "걸린 시간(초)", "결정한 결과", "오류"],
  rows: sessions.flatMap((s) => s.attempts.map((a) => [
    s.base.message, s.incoming.message, a.number, formatDate(a.createdAt), mode(a), STATUS[a.status], way(a), a.userIntent, sent(a), notes(a).join("\n"), percent(a),
    (a.evaluation?.rows ?? []).filter((r) => r.verdict === "needs_revision").map((r) => r.evidence).join("\n"),
    written(a).join("\n"), source(a), a.durationMs === null ? "" : (a.durationMs / 1000).toFixed(1), s.status === "approved" && s.selectedAttemptId === a.id ? "예" : "", a.error,
  ])),
});

export function sessionMarkdown(s: Session): string {
  const out = [
    `# 합치기 기록 ${s.id.slice(0, 7)}`, "",
    `- 상태: ${SESSION_LABEL[s.status]}`,
    `- A: ${s.base.message} \`${s.base.id.slice(0, 7)}\``,
    `- B: ${s.incoming.message} \`${s.incoming.id.slice(0, 7)}\``,
    `- 합친 버전: ${s.mergedCommitId ? `\`${s.mergedCommitId.slice(0, 7)}\`` : "없음"}`,
    `- 시작: ${formatDate(s.createdAt)}`, "", "## 요청문", "", quote(s.userIntent), "",
  ];
  const number = (id: string) => s.attempts.find((a) => a.id === id)?.number;
  for (const a of s.attempts) {
    out.push(`## ${a.number}번 결과 (${mode(a)}, ${STATUS[a.status]})`, "", `- 만든 것: ${source(a)}`);
    if (a.parameters?.base) out.push(`- 합치는 방법: ${way(a)}`);
    if (sent(a)) out.push(`- 보낸 기준: ${sent(a)}`);
    if (notes(a).length) out.push(`- AI가 고치라고 한 점: ${notes(a).join(" / ")}`);
    if (a.parentAttemptId) out.push(`- ${number(a.parentAttemptId)}번 결과에서 이어서 고침`);
    if (a.repeatedAttemptId) out.push(`- ${number(a.repeatedAttemptId)}번 결과와 같은 조건`);
    if (a.config) {
      out.push(
        `- 버전: workflow ${a.config.workflow.version}, prompt ${a.config.promptVersion}, rubric ${a.config.rubric?.version ?? "없음"}`,
        `- 시간: ${a.durationMs} ms, 비용: ${a.cost === null ? "모름" : `$${a.cost.toFixed(4)}`}, seed: ${a.seed ?? "없음"}`,
      );
    }
    if (a.error) out.push(`- 오류: ${a.error}`);
    if (a.actualPrompt) out.push("", "AI에게 보낸 글:", "", quote(a.actualPrompt));
    if (a.evaluation) {
      out.push("", `평가 (${a.evaluation.isMock ? "예시, 실제 평가가 아님" : `AI ${a.evaluation.evaluatorModel}${percent(a) === "" ? "" : `, ${percent(a)}점`}`}):`, "");
      for (const row of a.evaluation.rows) {
        const label = [...(a.evaluation.criteria ?? []), ...(a.config?.rubric?.criteria ?? [])].find((c) => c.id === row.criterionId)?.label ?? row.criterionId;
        out.push(`- ${label}: ${VERDICT[row.verdict]}${row.score === undefined ? "" : ` ${row.score}/${MAX_SCORE}`}. ${row.evidence}`);
      }
      for (const j of a.evaluation.judges ?? []) out.push(`- 채점자 ${j.name} (${j.model}): ${j.error ?? j.rows.map((r) => `${r.criterionId} ${r.score ?? "-"}`).join(", ")}`);
    }
    if (a.feedback.length) out.push("", "사람의 피드백:", "");
    for (const f of a.feedback) {
      if (f.type === "check") out.push(`- 기준 체크 ${f.criterionId}: ${f.verdict ? VERDICT[f.verdict] : "취소"}`);
      else if (f.type === "judgment") out.push(`- AI 평가 ${f.criterionId}: ${f.judgment ? JUDGMENT[f.judgment] : "취소"}`);
      else out.push(`- ${TYPE[f.type]}${f.author ? ` (${f.author})` : ""}:`, "", quote(f.text), "");
    }
    if (a.draftNote.trim()) out.push("", "아직 보내지 않은 메모:", "", quote(a.draftNote));
    out.push("");
  }
  return out.join("\n");
}

export function projectMarkdown(state: RepoState, sessions: Session[]): string {
  const versions = markdown(state.project.name, {
    head: ["버전", "설명", "만든 사람", "날짜", "어디서 왔나"],
    rows: state.commits.map((c) => [c.id.slice(0, 7), c.message, c.author, formatDate(c.createdAt), c.parents.map((id) => id.slice(0, 7)).join(" + ") || "새로 시작"]),
  });
  return [versions, ...sessions.map((s) => sessionMarkdown(s).replace(/^#/gm, "##"))].join("\n");
}
