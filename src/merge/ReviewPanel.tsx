import { useState } from "react";
import type { Attempt, Feedback, FeedbackType, Judgment } from "../types";
import { useDraft } from "./useDraft";

const VERDICT = {
  pass: { label: "Pass", tag: "green" },
  needs_revision: { label: "Needs revision", tag: "warn" },
  uncertain: { label: "Can't tell", tag: "" },
};
export const FEEDBACK_LABEL: Record<FeedbackType, string> = {
  correction: "Correction: this is not what I asked for",
  preference: "Preference: I would like it different",
  new_requirement: "New requirement: my goal changed",
};

type Props = {
  attempt: Attempt; // status is "succeeded"
  readOnly: boolean;
  busy: boolean;
  canGenerate: boolean; // false until the server has said whether AI is on
  onJudge: (criterionId: string, judgment: Judgment | null) => void;
  saveNote: (note: string) => Promise<unknown>;
  onRevise: (feedback: string, type: FeedbackType) => Promise<void>;
  onRegenerate: () => void;
  onApprove: () => void;
  onError: (error: unknown) => void;
};

/** Mounted with key={attempt.id}, so each attempt keeps its own note. */
export function ReviewPanel({ attempt, readOnly, busy, canGenerate, onJudge, saveNote, onRevise, onRegenerate, onApprove, onError }: Props) {
  const note = useDraft(attempt.draftNote, saveNote, onError);
  const [type, setType] = useState<FeedbackType>("correction");
  const { evaluation } = attempt;
  const criterion = (id: string) => attempt.config?.rubric?.criteria.find((c) => c.id === id);
  const latestJudgment = (id: string) =>
    attempt.feedback.findLast((f) => f.type === "judgment" && f.criterionId === id)?.judgment ?? "";
  const comments = attempt.feedback.filter((f): f is Feedback & { type: FeedbackType } => f.type !== "judgment");

  return (
    <>
      {evaluation ? (
        <>
          {evaluation.isMock ? (
            <p className="note warn">Mock evaluation. These are pre-written example judgments, not an AI review.</p>
          ) : (
            <p className="note">AI evaluation by {evaluation.evaluatorModel}. Advice only, the decision is yours.</p>
          )}
          <div>
            {evaluation.rows.map((row) => {
              const { label = row.criterionId, definition = "" } = criterion(row.criterionId) ?? {};
              return (
                <div key={row.criterionId} className="criterion">
                  <div className="row">
                    <b title={definition}>{label}</b>
                    <span className="spacer" />
                    {row.score && <span className="mono">{row.score}/5</span>}
                    <span className={`tag ${VERDICT[row.verdict].tag}`}>{VERDICT[row.verdict].label}</span>
                  </div>
                  <p>{row.evidence}</p>
                  {row.suggestedChange && <p>Suggestion: {row.suggestedChange}</p>}
                  <select
                    aria-label={`Your judgment: ${label}`}
                    value={latestJudgment(row.criterionId)}
                    disabled={readOnly || busy}
                    onChange={(event) => onJudge(row.criterionId, (event.target.value || null) as Judgment | null)}
                  >
                    <option value="">You: not reviewed</option>
                    <option value="agree">You: agree</option>
                    <option value="disagree">You: disagree</option>
                    <option value="unsure">You: unsure</option>
                  </select>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <p className="note">{attempt.error ?? "Not evaluated. Review this image yourself."}</p>
      )}

      {comments.map((f) => (
        <div key={f.id} className="note"><b>{FEEDBACK_LABEL[f.type].split(":")[0]}</b><br />{f.text}</div>
      ))}

      {readOnly ? (
        note.value && <div className="note"><b>Unsent note</b><br />{note.value}</div>
      ) : (
        <>
          <label>
            Your feedback
            <textarea rows={3} value={note.value} maxLength={4000} placeholder="What should change? What must stay?" onChange={(e) => note.change(e.target.value)} />
          </label>
          <select aria-label="Feedback type" value={type} onChange={(e) => setType(e.target.value as FeedbackType)}>
            {Object.entries(FEEDBACK_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <div className="split">
            <button
              disabled={busy || !canGenerate || attempt.mode === "import"}
              title={attempt.mode === "import" ? "Imported images have no conditions to repeat" : "Same conditions, another candidate"}
              onClick={onRegenerate}
            >↻ Regenerate</button>
            <button
              disabled={busy || !canGenerate || !note.value.trim()}
              title="Starts from this candidate and applies your feedback"
              onClick={async () => {
                try {
                  await note.flush();
                  await onRevise(note.value, type);
                } catch (error) {
                  onError(error);
                }
              }}
            >✧ Revise</button>
          </div>
          <button className="primary" disabled={busy} onClick={() => note.flush().then(onApprove, onError)}>⑂ Approve attempt {attempt.number}…</button>
          <p className="hint">Only the approved candidate becomes a commit. The other attempts stay in this session.</p>
        </>
      )}
    </>
  );
}
