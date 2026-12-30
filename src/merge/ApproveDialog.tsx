import { useState } from "react";
import { Footer, useSubmit } from "../components/dialogs";
import { Dialog, Thumb } from "../components/ui";
import type { Attempt, RepoState, Session } from "../types";
import { short, unusedName } from "../util";

export function ApproveDialog({ session, attempt, repo, onApprove, onClose }: {
  session: Session;
  attempt: Attempt;
  repo: RepoState;
  onApprove: (message: string, newBranch: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [message, setMessage] = useState("");
  const [destination, setDestination] = useState<"new" | "current">("new");
  const [name, setName] = useState(unusedName(repo, "merged-concept"));
  const { error, busy, submit } = useSubmit(() => onApprove(message, destination === "new" ? name : null));
  return (
    <Dialog title={`${attempt.number}번 결과로 결정하기`} onClose={onClose}>
      <form onSubmit={submit}>
        <Thumb assetId={attempt.assetId!} alt={`${attempt.number}번 결과`} className="dialog-preview" />
        <p className="hint">
          A <span className="mono">{short(session.base.id)}</span>와 B <span className="mono">{short(session.incoming.id)}</span>를 합친 새 버전을 만듭니다.
        </p>
        <label>설명<input autoFocus value={message} maxLength={200} placeholder="무엇을 합쳤나요?" onChange={(e) => setMessage(e.target.value)} /></label>
        <fieldset>
          <legend>저장할 곳</legend>
          <label className="check"><input type="radio" name="destination" checked={destination === "new"} onChange={() => setDestination("new")} /> 새 브랜치 (있던 브랜치는 그대로 둡니다)</label>
          {destination === "new" && <input aria-label="새 브랜치 이름" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />}
          <label className="check">
            <input type="radio" name="destination" disabled={!!session.currentBranchProblem} checked={destination === "current"} onChange={() => setDestination("current")} />
            현재 브랜치{session.startBranch && ` (${session.startBranch})`}
          </label>
          {session.currentBranchProblem && <p className="hint">지금은 고를 수 없습니다: {session.currentBranchProblem}</p>}
        </fieldset>
        <Footer busy={busy} error={error} label="합친 버전 저장하기" onClose={onClose} />
      </form>
    </Dialog>
  );
}
