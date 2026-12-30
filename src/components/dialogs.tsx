import { useEffect, useState, type FormEvent } from "react";
import { api, type CommitTarget } from "../api";
import { nickname, randomNickname, signInOwner } from "../store/client";
import type { LocalSummary } from "../store/local";
import type { RepoState } from "../types";
import { fileProblem, IMAGE_TYPES, unusedName } from "../util";
import { Dialog } from "./ui";

/** Runs a submit once at a time and shows its error inside the dialog. */
export function useSubmit(action: () => Promise<void>) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (problem) {
      setError((problem as Error).message);
      setBusy(false);
    }
  };
  return { error, busy, submit };
}

export function Footer({ busy, error, label, onClose, disabled }: { busy: boolean; error: string; label: string; onClose: () => void; disabled?: boolean }) {
  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dialog-footer">
        <button type="button" onClick={onClose}>취소</button>
        <button className="primary" disabled={busy || disabled}>{busy ? "처리 중…" : label}</button>
      </div>
    </>
  );
}

export function BranchDialog({ repo, commitId, onCreate, onClose }: {
  repo: RepoState;
  commitId: string;
  onCreate: (name: string, checkout: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(unusedName(repo, "exploration"));
  const [checkout, setCheckout] = useState(true);
  const { error, busy, submit } = useSubmit(() => onCreate(name, checkout));
  const commit = repo.commits.find((c) => c.id === commitId);
  return (
    <Dialog title="다른 방향으로 시도하기" onClose={onClose}>
      <form onSubmit={submit}>
        <p lang="ko">“{commit?.message}”에서 갈라지는 새 브랜치를 만듭니다. 지금 브랜치는 그대로 남습니다.</p>
        <label>브랜치 이름<input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={checkout} onChange={(e) => setCheckout(e.target.checked)} /> 만든 뒤 바로 여기서 이어서 작업하기</label>
        <Footer busy={busy} error={error} label="만들기" onClose={onClose} />
      </form>
    </Dialog>
  );
}

const PUBLIC_NOTICE = "올린 이미지는 이 사이트에 온 누구나 볼 수 있습니다. 개인적인 이미지는 올리지 마세요.";

export function ImportDialog({ repo, onCommit, onClose }: {
  repo: RepoState;
  onCommit: (file: File, target: CommitTarget) => Promise<void>;
  onClose: () => void;
}) {
  const { branch: headBranch, commitId: headCommit } = repo.head;
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState("");
  const [destination, setDestination] = useState<"head" | "new" | "existing" | "root">(headBranch ? "head" : "new");
  const [newName, setNewName] = useState(unusedName(repo, "exploration"));
  const [existing, setExisting] = useState("");

  useEffect(() => {
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  const { error, busy, submit } = useSubmit(async () => {
    const problem = file ? fileProblem(file) : "이미지를 골라 주세요.";
    if (problem) throw new Error(problem);
    if (destination === "root") {
      await onCommit(file!, { message, branch: newName, expectedTip: null, createBranch: true });
    } else if (headBranch) {
      await onCommit(file!, { message, branch: headBranch, expectedTip: headCommit, createBranch: false });
    } else if (destination === "new") {
      await onCommit(file!, { message, branch: newName, expectedTip: headCommit, createBranch: true });
    } else {
      const target = repo.branches.find((b) => b.name === existing);
      if (!target) throw new Error("브랜치를 골라 주세요.");
      await onCommit(file!, { message, branch: target.name, expectedTip: target.commitId, createBranch: false });
    }
  });

  return (
    <Dialog title="이미지 추가하기" onClose={onClose}>
      <form onSubmit={submit}>
        {!headBranch && <p lang="ko">지금 버전은 브랜치가 이어지지 않은 곳이라, 이미지를 저장할 브랜치를 골라야 합니다.</p>}
        {!headCommit && <p><b>{headBranch}</b> 브랜치의 첫 이미지입니다.</p>}
        <label>
          이미지 (PNG, JPG, WebP)
          <input
            type="file"
            accept={IMAGE_TYPES.join(",")}
            onChange={(event) => {
              const chosen = event.target.files?.[0] ?? null;
              setFile(chosen);
              if (chosen && !message) setMessage(chosen.name.replace(/\.[^.]+$/, ""));
            }}
          />
        </label>
        {file && url && <img className="dialog-preview" src={url} alt="고른 파일" />}
        <label>설명<input value={message} maxLength={200} onChange={(e) => setMessage(e.target.value)} /></label>
        {headCommit && (
          <fieldset>
            <legend>저장할 곳</legend>
            {headBranch ? (
              <label className="check"><input type="radio" name="destination" checked={destination === "head"} onChange={() => setDestination("head")} /> 현재 버전에서 이어가기 ({headBranch})</label>
            ) : (
              <>
                <label className="check"><input type="radio" name="destination" checked={destination === "new"} onChange={() => setDestination("new")} /> 이 버전에서 새 브랜치 만들기</label>
                <label className="check"><input type="radio" name="destination" checked={destination === "existing"} onChange={() => setDestination("existing")} /> 있는 브랜치의 최신 버전에 잇기</label>
              </>
            )}
            {destination === "existing" && (
              <select aria-label="있는 브랜치" value={existing} onChange={(e) => setExisting(e.target.value)}>
                <option value="">브랜치 고르기</option>
                {repo.branches.map((b) => <option key={b.name}>{b.name}</option>)}
              </select>
            )}
            <label className="check"><input type="radio" name="destination" checked={destination === "root"} onChange={() => setDestination("root")} /> 여기 있는 이미지와 상관없이 새로 시작하기</label>
            {(destination === "new" || destination === "root") && <input aria-label="새 브랜치 이름" value={newName} maxLength={40} onChange={(e) => setNewName(e.target.value)} />}
          </fieldset>
        )}
        <p className="note" lang="ko">{PUBLIC_NOTICE}</p>
        <Footer busy={busy} error={error} label="추가하기" onClose={onClose} disabled={!file} />
      </form>
    </Dialog>
  );
}

/** Creates a project, or renames the one called `current`. */
export function ProjectDialog({ current, onSave, onClose }: { current?: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(current ?? "");
  const { error, busy, submit } = useSubmit(() => onSave(name));
  return (
    <Dialog title={current ? "프로젝트 이름 바꾸기" : "새 프로젝트"} onClose={onClose}>
      <form onSubmit={submit}>
        <label>프로젝트 이름<input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
        <Footer busy={busy} error={error} label={current ? "바꾸기" : "만들기"} onClose={onClose} />
      </form>
    </Dialog>
  );
}

export function NicknameDialog({ isOwner, onSaved, onOwner, onSignOut, onClose }: { isOwner: boolean; onSaved: () => void; onOwner: () => void; onSignOut: () => void; onClose: () => void }) {
  const [name, setName] = useState(nickname.get);
  const { error, busy, submit } = useSubmit(async () => {
    nickname.set(name);
    onSaved();
  });
  return (
    <Dialog title="내 닉네임" onClose={onClose}>
      <form onSubmit={submit}>
        <p lang="ko">커밋에 작성자로 남는 이름입니다. 이미 만든 커밋의 이름은 바뀌지 않습니다.</p>
        <label>닉네임<input autoFocus value={name} maxLength={40} autoComplete="nickname" onChange={(e) => setName(e.target.value)} /></label>
        <div className="row">
          <button type="button" className="small" onClick={() => setName(randomNickname())}>↻ 다시 뽑기</button>
          <span className="spacer" />
          {isOwner
            ? <><span className="tag green">주인</span><button type="button" className="small ghost" onClick={onSignOut}>이 브라우저에서 주인 해제</button></>
            : <button type="button" className="small ghost" onClick={onOwner}>사이트 주인이에요</button>}
        </div>
        <Footer busy={busy} error={error} label="저장" disabled={!name.trim()} onClose={onClose} />
      </form>
    </Dialog>
  );
}

/** Tells the server that this browser belongs to the owner of the site. */
export function OwnerDialog({ onConfirmed, onClose }: { onConfirmed: () => void; onClose: () => void }) {
  const [key, setKey] = useState("");
  const { error, busy, submit } = useSubmit(async () => {
    await signInOwner(key);
    onConfirmed();
  });
  return (
    <Dialog title="사이트 주인이에요" onClose={onClose}>
      <form onSubmit={submit}>
        <p lang="ko">소유자 키(.env의 OWNER_KEY)를 넣으면 이 브라우저의 작업이 사이트 주인의 작업으로 표시됩니다. 한 번만 하면 됩니다.</p>
        <input type="text" name="username" autoComplete="username" value="owner" readOnly hidden />
        <label>소유자 키<input autoFocus type="password" name="password" autoComplete="current-password" value={key} onChange={(e) => setKey(e.target.value)} /></label>
        <Footer busy={busy} error={error} label="확인" disabled={!key.trim()} onClose={onClose} />
      </form>
    </Dialog>
  );
}

/** Copies a project of the earlier, browser-only version to the server. */
export function MoveDialog({ projects, isOwner, onSignIn, onMoved, onClose }: { projects: LocalSummary[]; isOwner: boolean; onSignIn: () => void; onMoved: (id: string) => void; onClose: () => void }) {
  const [id, setId] = useState(projects[0]?.id ?? "");
  const [progress, setProgress] = useState("");
  const { error, busy, submit } = useSubmit(async () => {
    await api.moveToServer(id, (done, total) => setProgress(`이미지 ${done} / ${total}`));
    onMoved(id);
  });
  return (
    <Dialog title="예전 작업 옮기기" onClose={onClose}>
      <form onSubmit={submit}>
        <p lang="ko">예전에 이 브라우저에만 저장한 작업입니다. 고른 프로젝트의 이미지, 요청문, 병합 기록이 서버로 복사되고 <b>누구나 볼 수 있게 됩니다.</b> 브라우저의 원본은 지우지 않습니다.</p>
        {!isOwner && (
          <div className="note" lang="ko">
            이 사이트의 주인이라면 먼저 확인해 주세요. 지금 옮기면 방문자의 작업으로 저장됩니다.
            <p><button type="button" className="small" onClick={onSignIn}>사이트 주인이에요</button></p>
          </div>
        )}
        <fieldset>
          <legend>프로젝트</legend>
          {projects.map((p) => (
            <label key={p.id} className="check"><input type="radio" name="project" checked={id === p.id} onChange={() => setId(p.id)} /> {p.name} (버전 {p.commitCount}개)</label>
          ))}
        </fieldset>
        {busy && progress && <p className="hint" role="status">{progress}</p>}
        <Footer busy={busy} error={error} label="서버로 옮기기" onClose={onClose} />
      </form>
    </Dialog>
  );
}

export function ConfirmDialog({ title, text, label, onConfirm, onClose }: { title: string; text: string; label: string; onConfirm: () => Promise<void>; onClose: () => void }) {
  const { error, busy, submit } = useSubmit(onConfirm);
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit}>
        <p>{text}</p>
        <Footer busy={busy} error={error} label={label} onClose={onClose} />
      </form>
    </Dialog>
  );
}
