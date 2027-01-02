import { type ReactNode, useState } from "react";
import { BY_CODE, MAX_SCORE } from "../../server/loop";
import type { Attempt, EvaluationRow, Feedback, FeedbackType, Judgment } from "../types";
import { useDraft } from "./useDraft";

const VERDICT = {
  pass: { label: "통과", tag: "green" },
  needs_revision: { label: "고쳐야 함", tag: "warn" },
  uncertain: { label: "판단 어려움", tag: "" },
};
export const FEEDBACK_LABEL: Record<FeedbackType, string> = {
  correction: "잘못됨: 요청한 것과 다릅니다",
  preference: "취향: 다른 느낌이 좋겠습니다",
  new_requirement: "새 요구: 원하는 것이 바뀌었습니다",
};

type Props = {
  attempt: Attempt; // status is "succeeded"
  checklist: ReactNode;
  readOnly: boolean;
  busy: boolean;
  canGenerate: boolean; // false until the server has said whether AI is on
  onJudge: (criterionId: string, judgment: Judgment | null) => void;
  saveNote: (note: string) => Promise<unknown>;
  requestChanged: boolean; // the request or the base was changed after this attempt
  earlierFeedback: number; // how many are already written in this merge
  onRegenerate: (feedback: string, type: FeedbackType, continueFrom: boolean) => Promise<void>;
  onApprove: () => void;
  onError: (error: unknown) => void;
};

/** Mounted with key={attempt.id}, so each attempt keeps its own note. */
export function ReviewPanel({ attempt, checklist, readOnly, busy, canGenerate, onJudge, saveNote, requestChanged, earlierFeedback, onRegenerate, onApprove, onError }: Props) {
  const note = useDraft(attempt.draftNote, saveNote, onError);
  const [type, setType] = useState<FeedbackType>("correction");
  // An imported image is there to be worked on, so it is the usual starting point.
  const [continues, setContinues] = useState(attempt.mode === "import");
  const hasNote = note.value.trim() !== "";
  const { evaluation } = attempt;
  const criterion = (id: string) => [...(evaluation?.criteria ?? []), ...(attempt.config?.rubric?.criteria ?? [])].find((c) => c.id === id);
  const good = evaluation && !evaluation.isMock ? evaluation.rows.filter((row) => row.verdict !== "needs_revision") : []; // folded: what needs work comes first
  const judges = evaluation?.judges ?? [];
  const answered = judges.filter((j) => !j.error);
  const people = answered.filter((j) => j.model !== BY_CODE);
  const models = evaluation?.evaluatorModel.split(", ").map((m) => m.split("/").pop()).join(", ");
  const latestJudgment = (id: string) =>
    attempt.feedback.findLast((f) => f.type === "judgment" && f.criterionId === id)?.judgment ?? "";
  const comments = attempt.feedback.filter((f): f is Feedback & { type: FeedbackType } => f.type !== "judgment" && f.type !== "check");

  const rowView = (row: EvaluationRow) => {
    const { label = row.criterionId, definition = "" } = criterion(row.criterionId) ?? {};
    return (
      <div key={row.criterionId} className="criterion">
        <div className="row">
          <b title={definition}>{label}</b>
          <span className="spacer" />
          {row.score !== undefined && <span className="mono">{row.score}/{MAX_SCORE}</span>}
          <span className={`tag ${VERDICT[row.verdict].tag}`}>{VERDICT[row.verdict].label}</span>
        </div>
        <p>{row.evidence}</p>
        {people.length > 1 && row.score !== undefined && <p className="mono">{answered.filter((j) => people.includes(j) || j.rows.some((r) => r.criterionId === row.criterionId)).map((j) => `${j.name} ${j.rows.find((r) => r.criterionId === row.criterionId)?.score ?? "-"}`).join(" · ")}</p>}
        {row.suggestedChange && <p>고칠 점: {row.suggestedChange}</p>}
        <select
          aria-label={`내 판단: ${label}`}
          value={latestJudgment(row.criterionId)}
          disabled={readOnly || busy}
          onChange={(event) => onJudge(row.criterionId, (event.target.value || null) as Judgment | null)}
        >
          <option value="">내 판단: 아직 안 함</option>
          <option value="agree">내 판단: 동의</option>
          <option value="disagree">내 판단: 동의하지 않음</option>
          <option value="unsure">내 판단: 모르겠음</option>
        </select>
      </div>
    );
  };

  return (
    <>
      {comments.map((f) => (
        <div key={f.id} className="note"><b>{FEEDBACK_LABEL[f.type].split(":")[0]}</b><br />{f.text}</div>
      ))}

      {readOnly ? (
        note.value && <div className="note"><b>보내지 않은 메모</b><br />{note.value}</div>
      ) : (
        <>
          <b>이 결과가 마음에 드나요?</b>
          <button className="primary" disabled={busy} onClick={() => note.flush().then(onApprove, onError)}>⑂ {attempt.number}번 결과로 결정하기</button>
          <p className="hint">결정한 결과만 새 버전이 됩니다. 나머지 시도는 기록으로 남습니다.</p>
          <label>
            고치고 싶다면 (피드백)
            <textarea rows={3} value={note.value} maxLength={4000} placeholder="무엇을 바꾸고 무엇을 그대로 둘까요?" onChange={(e) => note.change(e.target.value)} />
          </label>
          {hasNote && (
            <select aria-label="피드백 종류" value={type} onChange={(e) => setType(e.target.value as FeedbackType)}>
              {Object.entries(FEEDBACK_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          )}
          {hasNote && (
            <label className="check" data-tip="원본 대신 이 결과를 조금 고칩니다. 여러 번 하면 원본에서 멀어질 수 있습니다"><input type="checkbox" checked={continues} onChange={(e) => setContinues(e.target.checked)} />이 결과에서 이어서 고치기</label>
          )}
          <button
            disabled={busy || !canGenerate || (!hasNote && attempt.mode === "import")}
            onClick={async () => {
              try {
                await note.flush();
                await onRegenerate(note.value.trim(), type, continues);
              } catch (error) {
                onError(error);
              }
            }}
          >↻ 다시 만들기</button>
          <p className="hint" lang="ko">
            {hasNote
              ? continues
                ? "이 결과에서 적은 부분만 고칩니다. 여러 번 이어서 고치면 원본에서 멀어질 수 있습니다. 피드백은 이 시도에 저장됩니다."
                : `원본 A와 B에서 다시 만듭니다. ${earlierFeedback ? `지금까지의 피드백 ${earlierFeedback}개도 함께 반영합니다.` : "적은 피드백을 반영합니다."} 피드백은 이 시도에 저장됩니다.`
              : attempt.mode === "import"
                ? "가져온 이미지는 피드백을 적어야 다시 만들 수 있습니다."
                : requestChanged
                  ? `바꾼 요청으로 A와 B에서 다시 만듭니다.${earlierFeedback ? ` 지금까지의 피드백 ${earlierFeedback}개도 반영합니다.` : ""}`
                  : "같은 요청으로 다른 결과를 만듭니다. 마음에 안 드는 점을 적으면 그 점을 고칩니다."}
          </p>
        </>
      )}

      {evaluation ? (
        <>
          {evaluation.isMock ? (
            <p className="note warn">예시 평가입니다. 미리 써 둔 문장이며 AI가 판단한 것이 아닙니다.</p>
          ) : (
            <p className="note">{judges.length ? `채점자 AI ${people.length}명이 서로의 답을 모른 채 따로 채점했고, 가장 낮은 점수를 씁니다.${people.length < answered.length ? " 원본이 그대로인지는 코드로도 픽셀을 비교해, 그 점수와 채점자들의 가운데 점수 중 낮은 쪽을 씁니다." : ""}` : `${models}의 AI 평가입니다.`} 틀릴 수 있으며 결정은 직접 합니다.</p>
          )}
          {judges.filter((j) => j.error).map((j) => <p key={j.name} className="note warn">채점자 ‘{j.name}’은(는) 이번에 답하지 못했습니다. {j.error}</p>)}
          <div>
            {evaluation.rows.filter((row) => !good.includes(row)).map(rowView)}
          </div>
          {good.length > 0 && <details className="record"><summary>통과했거나 해당 없는 기준 {good.length}개</summary>{good.map(rowView)}</details>}
        </>
      ) : (
        <p className="note">{attempt.error ?? "AI 평가가 없습니다. 직접 보고 판단해 주세요."}</p>
      )}

      {checklist}
    </>
  );
}
