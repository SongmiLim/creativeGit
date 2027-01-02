import type { Base } from "../../server/config";
import { fitsBase } from "../../server/loop";
import type { Attempt, CriteriaState, UsedCriterion, Verdict } from "../types";

const OPTIONS: [Verdict, string][] = [["pass", "통과"], ["needs_revision", "고쳐야 함"], ["uncertain", "모르겠음"]];

/** The person's own verdict per common criterion. Optional. The AI never fills this in. */
export function Checklist({ attempt, criteria, readOnly, busy, onCheck, onManage }: {
  attempt: Attempt; criteria: CriteriaState; readOnly: boolean; busy: boolean; onCheck: (criterionId: string, verdict: Verdict | null) => void; onManage: () => void;
}) {
  const verdict = (id: string) => attempt.feedback.findLast((f) => f.type === "check" && f.criterionId === id)?.verdict ?? null;
  const used = (attempt.parameters?.criteria as UsedCriterion[] | undefined)?.map((c) => c.id);
  // The criteria this result was made with, and any that were checked.
  const shown = criteria.common.filter((c) => verdict(c.id) || (!readOnly && (used ? used.includes(c.id) : !c.startsOff && fitsBase(c, (attempt.parameters?.base as Base | undefined) ?? "A"))));
  const done = shown.filter((c) => verdict(c.id)).length;
  return (
    <details className="record">
      <summary>기준 체크 {done}/{shown.length}</summary>
      <div className="checklist" role="group" aria-label="기준 체크">
        {shown.map((c) => (
          <div key={c.id} className="check-row" role="group" aria-label={c.label}>
            <span data-tip={c.definition}>{c.label}</span>
            <div className="segmented">
              {OPTIONS.map(([value, label]) => (
                <button key={value} className="small" aria-pressed={verdict(c.id) === value} disabled={readOnly || busy} onClick={() => onCheck(c.id, verdict(c.id) === value ? null : value)}>{label}</button>
              ))}
            </div>
          </div>
        ))}
        {!readOnly && <button className="small ghost" onClick={onManage}>공통 기준 관리 →</button>}
      </div>
    </details>
  );
}
