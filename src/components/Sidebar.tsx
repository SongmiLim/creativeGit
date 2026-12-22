import { exportProject } from "../api";
import type { RepoState } from "../types";
import { short } from "../util";

type Props = {
  repo: RepoState;
  onCheckout: (branch: string) => void;
  onNewBranch: () => void;
  onOpenSession: (id: string) => void;
};

export function Sidebar({ repo, onCheckout, onNewBranch, onOpenSession }: Props) {
  const open = repo.sessions.filter((s) => s.status !== "approved" && s.status !== "cancelled");
  return (
    <aside className="sidebar" aria-label="Branches and sessions">
      <div className="side-head">
        <h2 className="label">Branches</h2>
        <button className="small ghost" onClick={onNewBranch} disabled={!repo.head.commitId} aria-label="Create branch at HEAD">＋</button>
      </div>
      {repo.branches.map(({ name }) => {
        const active = name === repo.head.branch;
        return (
          <button key={name} className={`branch ${active ? "active" : ""}`} aria-current={active} title={`Check out ${name}`} onClick={() => !active && onCheckout(name)}>
            <span className="ellipsis">{name}</span>
            {active && <span className="mono">HEAD</span>}
          </button>
        );
      })}
      {!repo.head.branch && repo.head.commitId && (
        <p className="note warn">Detached HEAD at <span className="mono">{short(repo.head.commitId)}</span>. New images need a branch.</p>
      )}
      <div className="side-head section">
        <h2 className="label">Open merges</h2>
      </div>
      {open.length === 0 && <p className="hint">None</p>}
      {open.map((session) => (
        <button key={session.id} className="branch" onClick={() => onOpenSession(session.id)}>
          <span className="mono">{short(session.baseCommitId)} + {short(session.incomingCommitId)}</span>
          <span className="hint">{session.status}</span>
        </button>
      ))}
      <div className="side-foot">
        <button className="small ghost" onClick={() => exportProject(repo.project.id)}>↓ Export project log</button>
        <p className="hint">Saved only in this browser. Clearing site data deletes it.</p>
      </div>
    </aside>
  );
}
