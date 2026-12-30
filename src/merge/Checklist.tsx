import type { Attempt, Criterion, RubricState, Verdict } from "../types";
import { ENOUGH_FEEDBACK, newFeedback } from "../util";

const OPTIONS: [Verdict, string][] = [["pass", "통과"], ["needs_revision", "고쳐야 함"], ["uncertain", "모르겠음"]];

/** The person's own verdict per criterion. The AI never fills this in. */
export function Checklist({ attempt, rubric, readOnly, busy, onCheck, onManage }: {
  attempt: Attempt; rubric: RubricState; readOnly: boolean; busy: boolean; onCheck: (criterionId: string, verdict: Verdict | null) => void; onManage: () => void;
}) {
  const verdict = (id: string) => attempt.feedback.findLast((f) => f.type === "check" && f.criterionId === id)?.verdict ?? null;
  const current = rubric.versions.at(-1)!;
  // A finished merge shows what was checked then, even if the criteria have changed since.
  const all = [...new Map(rubric.versions.flatMap((v) => v.criteria.map((c): [string, Criterion] => [c.id, c]))).values()];
  const shown = readOnly ? all.filter((c) => verdict(c.id)) : current.criteria;
  const failed = shown.filter((c) => c.requirement === "hard" && verdict(c.id) === "needs_revision").length;
  const fresh = newFeedback(rubric).length;
  return (
    <div className="checklist" role="group" aria-label="내 평가 기준">
      <div className="row"><b>내 평가 기준</b><span className="spacer" />{!readOnly && <button className="small ghost" onClick={onManage}>기준 관리 →</button>}</div>
      {shown.length === 0 && <p className="hint">확인한 기준이 없습니다.</p>}
      {shown.map((c) => (
        <div key={c.id} className="check-row" role="group" aria-label={c.label}>
          <span title={c.definition}>{c.label}{c.requirement === "hard" && <span className="hard" title="꼭 지킬 것"> *</span>}</span>
          <div className="segmented">
            {OPTIONS.map(([value, label]) => (
              <button key={value} className="small" aria-pressed={verdict(c.id) === value} disabled={readOnly || busy} onClick={() => onCheck(c.id, verdict(c.id) === value ? null : value)}>{label}</button>
            ))}
          </div>
        </div>
      ))}
      {!readOnly && fresh >= ENOUGH_FEEDBACK && <p className="note">새 피드백이 {fresh}개 쌓였습니다. 기준 관리에서 제안을 받아 보세요.</p>}
      {failed > 0 && <p className="note warn">꼭 지킬 기준(*) {failed}개가 고쳐야 함입니다.</p>}
    </div>
  );
}
