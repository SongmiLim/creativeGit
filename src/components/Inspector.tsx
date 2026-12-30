import { useState } from "react";
import type { RepoState } from "../types";
import { branchesAt, formatDate, short } from "../util";
import { GitTerm, Lightbox, Thumb } from "./ui";

export type CommitActions = {
  checkout: (target: { branch: string } | { commitId: string }) => void;
  branch: (commitId: string) => void;
  merge: (commitId: string) => void;
  openSession: (sessionId: string) => void;
  importImage: () => void;
};

/** Branches here if there are any, otherwise the bare commit (detached HEAD). */
export function checkoutTargets(repo: RepoState, commitId: string) {
  const targets = branchesAt(repo, commitId)
    .filter((name) => name !== repo.head.branch)
    .map((name) => ({ git: `checkout ${name}`, target: { branch: name } }));
  if (targets.length || commitId === repo.head.commitId) return targets;
  return [{ git: "checkout", target: { commitId } }];
}

export function Inspector({ repo, canChange, commitId, actions }: { repo: RepoState; canChange: boolean; commitId: string | null; actions: CommitActions }) {
  const [zoomed, setZoomed] = useState(false);
  const commit = repo.commits.find((c) => c.id === commitId);
  if (!commit) return <aside className="inspector" aria-label="선택한 이미지"><p className="hint">Select a commit to see its details.</p></aside>;

  const isHead = commit.id === repo.head.commitId;
  const session = repo.sessions.find((s) => s.id === commit.mergeSessionId);
  const head = repo.commits.find((c) => c.id === repo.head.commitId);
  const parents = commit.parents.map((id) => repo.commits.find((c) => c.id === id)!);

  return (
    <aside className="inspector" aria-label="선택한 이미지">
      <div className="row">
        <span className="label">선택한 이미지<GitTerm>commit</GitTerm></span>
        <span className="spacer" />
        {isHead && <span className="tag green">현재 버전</span>}
      </div>
      <button className="image-button" onClick={() => setZoomed(true)} aria-label="View full size">
        <Thumb assetId={commit.assetId} alt={commit.message} className="preview" />
      </button>
      <h2>{commit.message}</h2>
      <dl>
        <dt>ID</dt>
        <dd className="mono" title={commit.id}>{short(commit.id)}</dd>
        <dt>Author</dt>
        <dd>{commit.author} {commit.byOwner && <span className="tag green" title="Verified: made by the owner of this site">Owner</span>}</dd>
        <dt>Created</dt>
        <dd>{formatDate(commit.createdAt)}</dd>
        <dt>Branches</dt>
        <dd>{branchesAt(repo, commit.id).join(", ") || "—"}</dd>
        <dt>Parents</dt>
        <dd>
          {parents.length === 0 && "— (starting image)"}
          {parents.map((parent, i) => (
            <div key={parent.id}>{parents.length > 1 && (i === 0 ? "A · " : "B · ")}<span className="mono">{short(parent.id)}</span> {parent.message}</div>
          ))}
        </dd>
        {session && (
          <>
            <dt>Request</dt>
            <dd>{session.userIntent || "—"}</dd>
            <dt>Attempts</dt>
            <dd>{session.attemptCount}</dd>
          </>
        )}
      </dl>
      <div className="actions">
        {session && <button className="primary" onClick={() => actions.openSession(session.id)}>View merge history</button>}
        {canChange && !isHead && head && (
          <>
            <button className={session ? "" : "primary"} onClick={() => actions.merge(commit.id)}>⑂ 이 이미지와 합치기<GitTerm>merge</GitTerm></button>
            <p className="hint">A(현재 버전): {head.message}<br />B(이 이미지): {commit.message}</p>
          </>
        )}
        {canChange && checkoutTargets(repo, commit.id).map(({ git, target }) => (
          <button key={git} onClick={() => actions.checkout(target)}>↪ 여기서 이어서 작업하기<GitTerm>{git}</GitTerm></button>
        ))}
        {canChange && isHead && <button onClick={actions.importImage}>＋ Commit new image</button>}
        {canChange && <button onClick={() => actions.branch(commit.id)}>＋ 다른 방향으로 시도하기<GitTerm>branch</GitTerm></button>}
      </div>
      {zoomed && <Lightbox assetId={commit.assetId} title={commit.message} onClose={() => setZoomed(false)} />}
    </aside>
  );
}
