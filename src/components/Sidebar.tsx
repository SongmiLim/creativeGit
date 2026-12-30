import { exportProject } from "../api";
import type { RepoState } from "../types";
import { menuPoint, short } from "../util";

type Props = {
  repo: RepoState;
  canChange: boolean; // also in someone else's project, where a change starts an own version
  onCheckout: (branch: string) => void;
  onNewBranch: () => void;
  onMenu: (branch: string, x: number, y: number) => void;
  onRestore: (branch: string) => void;
  onOpenSession: (id: string) => void;
};

export function Sidebar({ repo, canChange, onCheckout, onNewBranch, onMenu, onRestore, onOpenSession }: Props) {
  const canEdit = repo.project.mine;
  const open = repo.sessions.filter((s) => s.status !== "approved" && s.status !== "cancelled");
  return (
    <aside className="sidebar" aria-label="Branches and sessions">
      <div className="side-head">
        <h2 className="label">Branches</h2>
        {canChange && <button className="small ghost" onClick={onNewBranch} disabled={!repo.head.commitId} aria-label="Create branch at HEAD">＋</button>}
      </div>
      {repo.branches.map(({ name }) => {
        const active = name === repo.head.branch;
        return (
          <button
            key={name}
            className={`branch ${active ? "active" : ""}`}
            aria-current={active}
            title={!canEdit ? `Show the latest commit of ${name}` : active ? "Right-click for actions" : `Check out ${name}. Right-click for actions`}
            onClick={() => (!active || !canEdit) && onCheckout(name)}
            onContextMenu={(event) => {
              event.preventDefault();
              const { x, y } = menuPoint(event);
              onMenu(name, x, y);
            }}
          >
            <span className="ellipsis">{name}</span>
            {active && <span className="mono">HEAD</span>}
          </button>
        );
      })}
      {canEdit && !repo.head.branch && repo.head.commitId && (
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
      {canEdit && repo.archived.length > 0 && (
        <details className="archived">
          <summary>Archived ({repo.archived.length})</summary>
          {repo.archived.map(({ name }) => (
            <div key={name} className="row">
              <span className="ellipsis" title={name}>{name}</span>
              <span className="spacer" />
              <button className="small ghost" aria-label={`Restore ${name}`} onClick={() => onRestore(name)}>Restore</button>
            </div>
          ))}
        </details>
      )}
      <div className="side-foot">
        <button className="small ghost" onClick={() => exportProject(repo.project.id)}>↓ Export project log</button>
        <p className="hint" lang="ko">{canEdit ? "누구나 볼 수 있고, 나만 바꿀 수 있습니다." : "자유롭게 추가하고 합쳐 보세요. 원본은 바뀌지 않고 내 작업으로 따로 저장됩니다."}</p>
      </div>
    </aside>
  );
}
