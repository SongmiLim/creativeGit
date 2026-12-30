import { useState } from "react";
import type { RepoState } from "../types";
import { branchesAt, formatDate, short } from "../util";
import { Icon } from "./Icon";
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

export function Inspector({ repo, canChange, commitId, actions, onClose }: { repo: RepoState; canChange: boolean; commitId: string; actions: CommitActions; onClose: () => void }) {
  const [zoomed, setZoomed] = useState(false);
  const commit = repo.commits.find((c) => c.id === commitId);
  if (!commit) return null;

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
        <button className="icon" aria-label="상세 정보 닫기" data-tip="닫기" onClick={onClose}><Icon name="close" /></button>
      </div>
      <button className="image-button" onClick={() => setZoomed(true)} aria-label="크게 보기">
        <Thumb assetId={commit.assetId} alt={commit.message} className="preview" />
      </button>
      <h2>{commit.message}</h2>
      <dl>
        <dt>ID</dt>
        <dd className="mono" title={commit.id}>{short(commit.id)}</dd>
        <dt>만든 사람</dt>
        <dd>{commit.author} {commit.byOwner && <span className="tag green" data-tip="이 사이트의 주인이 만든 것으로 확인됨">주인</span>}</dd>
        <dt>만든 날</dt>
        <dd>{formatDate(commit.createdAt)}</dd>
        <dt>브랜치</dt>
        <dd>{branchesAt(repo, commit.id).join(", ") || "—"}</dd>
        <dt>이전 버전</dt>
        <dd>
          {parents.length === 0 && "— (시작 이미지)"}
          {parents.map((parent, i) => (
            <div key={parent.id}>{parents.length > 1 && (i === 0 ? "A · " : "B · ")}<span className="mono">{short(parent.id)}</span> {parent.message}</div>
          ))}
        </dd>
        {session && (
          <>
            <dt>요청문</dt>
            <dd>{session.userIntent || "—"}</dd>
            <dt>시도</dt>
            <dd>{session.attemptCount}번</dd>
          </>
        )}
      </dl>
      <div className="actions">
        {session && <button className="primary" onClick={() => actions.openSession(session.id)}>합친 과정 보기</button>}
        {canChange && !isHead && head && (
          <>
            <button className={session ? "" : "primary"} data-tip="현재 버전과 이 이미지를 AI로 합칩니다" onClick={() => actions.merge(commit.id)}>⑂ 이 이미지와 합치기<GitTerm>merge</GitTerm></button>
            <p className="hint">A(현재 버전): {head.message}<br />B(이 이미지): {commit.message}</p>
          </>
        )}
        {canChange && checkoutTargets(repo, commit.id).map(({ git, target }, _, all) => (
          <button key={git} data-tip="이 이미지를 현재 버전으로 삼아 다음 작업을 이어 갑니다" onClick={() => actions.checkout(target)}>↪ 여기서 이어서 작업하기<GitTerm>{all.length > 1 ? git : "checkout"}</GitTerm></button>
        ))}
        {canChange && isHead && <button onClick={actions.importImage}>＋ 다음 버전 올리기<GitTerm>commit</GitTerm></button>}
        {canChange && <button data-tip="원래 흐름은 그대로 두고 새 갈래를 만듭니다" onClick={() => actions.branch(commit.id)}>＋ 다른 방향으로 시도하기<GitTerm>branch</GitTerm></button>}
      </div>
      {zoomed && <Lightbox assetId={commit.assetId} title={commit.message} onClose={() => setZoomed(false)} />}
    </aside>
  );
}
