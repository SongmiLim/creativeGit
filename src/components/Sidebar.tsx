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
        {canChange && <button className="small ghost" onClick={onNewBranch} disabled={!repo.head.commitId} aria-label="현재 버전에서 다른 방향으로 시도하기" title="다른 방향으로 시도하기 (branch)">＋</button>}
      </div>
      {repo.branches.map(({ name }) => {
        const active = name === repo.head.branch;
        return (
          <button
            key={name}
            className={`branch ${active ? "active" : ""}`}
            aria-current={active}
            title={!canEdit ? `${name}의 최신 이미지 보기` : active ? "우클릭하면 메뉴가 나옵니다" : `${name}에서 이어서 작업하기 (checkout). 우클릭하면 메뉴가 나옵니다`}
            onClick={() => (!active || !canEdit) && onCheckout(name)}
            onContextMenu={(event) => {
              event.preventDefault();
              const { x, y } = menuPoint(event);
              onMenu(name, x, y);
            }}
          >
            <span className="ellipsis">{name}</span>
            {active && <span className="hint">현재</span>}
          </button>
        );
      })}
      {canEdit && !repo.head.branch && repo.head.commitId && (
        <p className="note warn" lang="ko">브랜치가 이어지지 않은 버전(<span className="mono">{short(repo.head.commitId)}</span>)에서 작업 중입니다. 이미지를 추가하려면 브랜치를 골라야 합니다.</p>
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
