import { useState } from "react";
import { AuthorField, Footer, useSubmit } from "../components/dialogs";
import { Dialog, Thumb } from "../components/ui";
import { authorName } from "../store/client";
import type { Attempt, RepoState, Session } from "../types";
import { short, unusedName } from "../util";

export function ApproveDialog({ session, attempt, repo, onApprove, onClose }: {
  session: Session;
  attempt: Attempt;
  repo: RepoState;
  onApprove: (message: string, author: string, newBranch: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [message, setMessage] = useState("");
  const [author, setAuthor] = useState(authorName.get);
  const [destination, setDestination] = useState<"new" | "current">("new");
  const [name, setName] = useState(unusedName(repo, "merged-concept"));
  const { error, busy, submit } = useSubmit(() => onApprove(message, author, destination === "new" ? name : null));
  return (
    <Dialog title={`Approve attempt ${attempt.number}`} onClose={onClose}>
      <form onSubmit={submit}>
        <Thumb assetId={attempt.assetId!} alt={`Attempt ${attempt.number}`} className="dialog-preview" />
        <p className="hint">
          Creates a merge commit with parents A <span className="mono">{short(session.base.id)}</span> and B <span className="mono">{short(session.incoming.id)}</span>.
        </p>
        <label>Commit message<input autoFocus value={message} maxLength={200} placeholder="What did you combine?" onChange={(e) => setMessage(e.target.value)} /></label>
        <AuthorField value={author} onChange={setAuthor} />
        <fieldset>
          <legend>Save to</legend>
          <label className="check"><input type="radio" name="destination" checked={destination === "new"} onChange={() => setDestination("new")} /> New branch (existing branches stay as they are)</label>
          {destination === "new" && <input aria-label="New branch name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />}
          <label className="check">
            <input type="radio" name="destination" disabled={!!session.currentBranchProblem} checked={destination === "current"} onChange={() => setDestination("current")} />
            Current branch{session.startBranch && ` (${session.startBranch})`}
          </label>
          {session.currentBranchProblem && <p className="hint">Unavailable: {session.currentBranchProblem}</p>}
        </fieldset>
        <Footer busy={busy} error={error} label="Create merge commit" onClose={onClose} />
      </form>
    </Dialog>
  );
}
