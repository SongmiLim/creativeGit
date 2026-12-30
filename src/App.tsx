import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, exportFeedback, exportProject, exportSession } from "./api";
import { CommitGraph } from "./components/CommitGraph";
import { ContextMenu, type MenuItem } from "./components/ContextMenu";
import { BranchDialog, ConfirmDialog, ImportDialog, MoveDialog, NicknameDialog, OwnerDialog, ProjectDialog } from "./components/dialogs";
import { Home } from "./components/Home";
import { nickname, ownVersions, signOutOwner } from "./store/client";
import { checkoutTargets, Inspector, type CommitActions } from "./components/Inspector";
import { Resizer } from "./components/Resizer";
import { Tooltip } from "./components/Tooltip";
import { Sidebar } from "./components/Sidebar";
import { ImageBase } from "./components/ui";
import { RubricView } from "./rubric/RubricView";
import { MergeView } from "./merge/MergeView";
import type { LocalSummary } from "./store/local";
import type { AppStatus, Project, ProjectList, RepoState } from "./types";
import { branchesAt, menuPoint, short } from "./util";

// The address holds the current screen, so refresh and the Back button work.
//   #/                       all projects
//   #/<projectId>            repository
//   #/<projectId>/<session>  merge workspace
//   #/<projectId>/rubric     common criteria, for the site owner
const readRoute = () => {
  const [, projectId, sessionId] = location.hash.split("/");
  return { projectId: projectId || null, sessionId: sessionId || null };
};
const go = (projectId = "", sessionId?: string) => {
  location.hash = `/${projectId}${sessionId ? `/${sessionId}` : ""}`;
};

type Modal = { kind: "branch"; commitId: string } | { kind: "import" | "project" | "move" | "nickname" | "owner"; thenMove?: boolean } | { kind: "rename" | "delete"; project: Project };
type Toast = { text: string; isError: boolean };
type OwnVersion = { sourceId: string; state: RepoState; ids: Map<string, string> }; // commit of the original -> of the copy

export function App() {
  const [route, setRoute] = useState(readRoute);
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [list, setList] = useState<ProjectList | null>(null);
  const [local, setLocal] = useState<LocalSummary[]>([]); // work an earlier version kept in this browser
  const [repo, setRepo] = useState<RepoState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal | null>(null);
  const [menu, setMenu] = useState<{ target: { commitId: string } | { branch: string } | { project: Project } | { download: true }; x: number; y: number } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [loadError, setLoadError] = useState("");
  const started = useRef<OwnVersion | null>(null); // a new version whose first change has not succeeded yet
  const copying = useRef(false);

  const say = useCallback((text: string, isError = false) => setToast({ text, isError }), []);
  const fail = useCallback((error: unknown) => say((error as Error).message, true), [say]);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.isError ? 7000 : 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const show = useCallback((state: RepoState, select?: string | null) => {
    setRepo(state);
    setSelectedId((current) => {
      const wanted = select ?? current;
      return state.commits.some((c) => c.id === wanted) ? wanted! : null;
    });
  }, []);

  useEffect(() => {
    // Generating waits for this answer, so keep asking until the server replies.
    let timer = 0;
    let stopped = false;
    const ask = async (first: boolean) => {
      try {
        const value = await api.status();
        if (!stopped) setStatus(value);
      } catch (error) {
        if (stopped) return;
        if (first) fail(error);
        timer = window.setTimeout(ask, 5000, false);
      }
    };
    ask(true);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [fail]);

  // Reload on every route change: a merge may have added commits meanwhile.
  useEffect(() => {
    let current = true;
    (async () => {
      setLoadError("");
      const [projects, state] = await Promise.all([api.projects(), route.projectId ? api.project(route.projectId) : null]);
      if (!current) return;
      setList(projects);
      if (state) show(state);
    })().catch((error) => current && setLoadError((error as Error).message));
    return () => {
      current = false;
    };
  }, [route, show]);

  // Projects that exist only in this browser. They can be moved from the first screen.
  useEffect(() => {
    if (!list || route.projectId) return;
    const known = new Set(list.projects.map((p) => p.id));
    api.localProjects().then((found) => setLocal(found.filter((p) => !known.has(p.id))), () => {});
  }, [list, route.projectId]);

  const open = (state: RepoState) => {
    show(state, state.head.commitId);
    go(state.project.id);
    setModal(null);
  };
  const refresh = () => setRoute(readRoute());
  const projectMenu = (p: Project): MenuItem[] => [
    ...(p.mine ? [{ label: "✎ 이름 바꾸기", onSelect: () => setModal({ kind: "rename", project: p }) }] : []),
    ...(list?.isOwner && !p.mine
      ? [{ label: p.hidden ? "다시 공개하기" : "모두에게 숨기기", onSelect: () => api.setHidden(p.id, !p.hidden).then(refresh, fail) }]
      : []),
    ...(p.mine || list?.isOwner ? [{ label: "✕ 프로젝트 지우기", onSelect: () => setModal({ kind: "delete", project: p }) }] : []),
  ];
  const projectDialogs = (
    <>
      <Tooltip />
      {menu && "project" in menu.target && <ContextMenu x={menu.x} y={menu.y} onClose={closeMenu} items={projectMenu(menu.target.project)} />}
      {modal?.kind === "project" && (
        <ProjectDialog onClose={() => setModal(null)} onSave={async (name) => open(await api.createProject(name))} />
      )}
      {modal?.kind === "rename" && (
        <ProjectDialog
          current={modal.project.name}
          onClose={() => setModal(null)}
          onSave={async (name) => {
            await api.renameProject(modal.project.id, name);
            setModal(null);
            refresh();
          }}
        />
      )}
      {modal?.kind === "delete" && (
        <ConfirmDialog
          title={`${modal.project.name} 프로젝트를 지울까요?`}
          text="이미지, 브랜치, 합친 기록이 모두 지워지고 되돌릴 수 없습니다."
          label="지우기"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            await api.deleteProject(modal.project.id);
            setModal(null);
            say(`${modal.project.name} 프로젝트를 지웠습니다.`);
            if (route.projectId) go();
            else refresh();
          }}
        />
      )}
      {modal?.kind === "nickname" && (
        <NicknameDialog
          isOwner={list?.isOwner ?? false}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            say(`이제 ${nickname.get()} 이름으로 저장됩니다.`);
          }}
          onOwner={() => setModal({ kind: "owner" })}
          onSignOut={() => {
            signOutOwner();
            setModal(null);
            refresh();
            say("이제 방문자로 씁니다.");
          }}
        />
      )}
      {modal?.kind === "owner" && (
        <OwnerDialog
          onClose={() => setModal(null)}
          onConfirmed={() => {
            setModal(modal.thenMove ? { kind: "move" } : null);
            refresh();
            say("이제 사이트 주인으로 씁니다.");
          }}
        />
      )}
      {modal?.kind === "move" && (
        <MoveDialog
          projects={local}
          isOwner={list?.isOwner ?? false}
          onSignIn={() => setModal({ kind: "owner", thenMove: true })}
          onClose={() => setModal(null)}
          onMoved={(id) => {
            setModal(null);
            go(id);
            say("서버로 옮겼습니다.");
          }}
        />
      )}
      {toast && <div className={`toast ${toast.isError ? "error" : ""}`} role={toast.isError ? "alert" : "status"}>{toast.text}</div>}
    </>
  );
  const brand = <button className="brand" onClick={() => go()} aria-label="모든 프로젝트"><span className="brand-mark" aria-hidden="true">⑂</span>creative<span className="mint">.git</span></button>;
  const me = (
    <button className="small me" onClick={() => setModal({ kind: "nickname" })} aria-label={`내 닉네임: ${nickname.get()}`} data-tip="닉네임 바꾸기">
      <span className="ellipsis">{nickname.get()}</span>{list?.isOwner && <span className="tag green">주인</span>}<span aria-hidden="true">✎</span>
    </button>
  );
  const sessionId = route.sessionId === "rubric" ? null : route.sessionId;
  const downloads: MenuItem[] = [
    { label: "모두의 피드백 (엑셀용 CSV)", onSelect: () => exportFeedback().catch(fail) },
    ...(route.projectId ? [{ label: "이 프로젝트 기록 (JSON)", onSelect: () => exportProject(route.projectId!).catch(fail) }] : []),
    ...(sessionId ? [
      { label: "이 합치기 기록 (Markdown)", onSelect: () => exportSession(sessionId, "md").catch(fail) },
      { label: "이 합치기 기록 (JSON)", onSelect: () => exportSession(sessionId, "json").catch(fail) },
    ] : []),
  ];
  const footer = (left: ReactNode) => (
    <footer className="statusbar">
      {list?.isOwner && <button className="small ghost download" aria-label="기록 내려받기" data-tip="기록 내려받기 (관리자)" onClick={(event) => {
        const { left: x, top: y } = event.currentTarget.getBoundingClientRect();
        setMenu({ target: { download: true }, x, y: y - 170 });
      }}>⤓</button>}
      {menu && "download" in menu.target && <ContextMenu x={menu.x} y={menu.y} onClose={closeMenu} items={downloads} />}
      <span>{left}</span>
      <span className="spacer" />
      {status && <span>{status.live ? `AI 사용 가능 · ${status.live.model.split("/").pop()}` : "데모 모드 · AI를 쓰지 않음"}</span>}
    </footer>
  );

  const shown = route.projectId ? repo?.project.id === route.projectId : list !== null;
  if (loadError || !shown) {
    return (
      <div className="empty full">
        {loadError ? (
          <div role="alert">
            <b>{loadError}</b>
            <p className="row"><button onClick={refresh}>다시 시도</button>{route.projectId && <button onClick={() => go()}>모든 프로젝트</button>}</p>
          </div>
        ) : "불러오는 중…"}
      </div>
    );
  }
  if (!route.projectId || !repo) {
    return (
      <div className="app">
        <header className="topbar">
          {brand}
          <span className="spacer" />
          {me}
        </header>
        <Home
          list={list!}
          hasMenu={(p) => projectMenu(p).length > 0}
          localCount={local.length}
          onOpen={go}
          onNew={() => setModal({ kind: "project" })}
          onMove={() => setModal({ kind: "move" })}
          onMenu={(project, x, y) => setMenu({ target: { project }, x, y })}
        />
        {footer(`프로젝트 ${list!.projects.length}개`)}
        {projectDialogs}
      </div>
    );
  }

  const projectId = repo.project.id;
  const canEdit = repo.project.mine;
  const detailId = repo.commits.find((c) => c.id === selectedId)?.id; // right after a merge the new commit is not loaded yet
  const projects: Project[] = list?.projects ?? [];
  const ownId = canEdit ? undefined : projects.find((p) => p.mine && p.id === ownVersions.get(projectId))?.id;
  const canChange = canEdit || !ownId;

  /**
   * Runs a change. In someone else's project it first makes this browser's own version, so the
   * original never changes. `to` translates a commit id. If the change fails, the next try reuses the copy.
   */
  const change = async <T,>(work: (state: RepoState, to: (id: string) => string) => Promise<T>, done: string | ((result: T) => string)): Promise<T> => {
    const text = (result: T) => (typeof done === "string" ? done : done(result));
    if (canEdit) {
      const result = await work(repo, (id) => id);
      say(text(result));
      return result;
    }
    if (copying.current) throw new Error("내 작업을 만드는 중입니다. 잠시만 기다려 주세요.");
    copying.current = true;
    try {
      if (started.current?.sourceId !== projectId) {
        say("원본은 그대로 두고 내 작업을 만드는 중입니다…");
        const state = await api.fork(projectId);
        ownVersions.set(projectId, state.project.id);
        // Copies keep the order. Images tell whether the original changed since this page loaded it.
        if (repo.commits.some((c, i) => c.assetId !== state.commits[i]?.assetId)) {
          open(state);
          throw new Error("그사이 원본이 바뀌었습니다. 최신 내용으로 내 작업을 만들었으니 다시 시도해 주세요.");
        }
        started.current = { sourceId: projectId, state, ids: new Map(repo.commits.map((c, i) => [c.id, state.commits[i]!.id])) };
      }
      const { state, ids } = started.current!;
      const result = await work(state, (id) => ids.get(id)!);
      started.current = null;
      say(`원본은 그대로 두고 내 작업으로 저장했습니다. ${text(result)}`);
      return result;
    } finally {
      copying.current = false;
    }
  };
  /** Shows a changed project, which may be the new version rather than the one on screen. */
  const showChanged = (state: RepoState, select?: string | null) => {
    show(state, select);
    if (state.project.id !== projectId) go(state.project.id);
  };

  const actions: CommitActions = {
    checkout: (target) => change(
      ({ project }, to) => api.checkout(project.id, "commitId" in target ? { commitId: to(target.commitId) } : target),
      (state) => (state.head.branch ? `이제 ${state.head.branch}에서 이어서 작업합니다.` : "이제 이 버전에서 작업합니다."),
    ).then((state) => showChanged(state, state.head.commitId), fail),
    branch: (commitId) => setModal({ kind: "branch", commitId }),
    merge: async (commitId) => {
      try {
        if (canEdit) return go(projectId, (await api.startSession(projectId, commitId)).id);
        const session = await change(({ project }, to) => api.startSession(project.id, to(commitId)), "");
        go(session.projectId, session.id);
      } catch (error) {
        fail(error);
      }
    },
    openSession: (id) => go(projectId, id),
    importImage: () => setModal({ kind: "import" }),
  };

  const archiveItem = (name: string): MenuItem => {
    const isHead = name === repo.head.branch;
    return {
      label: isHead ? "▽ 브랜치 보관하기 (현재 버전은 안 됨)" : `▽ ${name} 브랜치 보관하기`,
      disabled: isHead,
      onSelect: () => api.archiveBranch(projectId, name).then((state) => {
        show(state);
        say(`${name} 브랜치를 보관했습니다. 왼쪽 보관함에서 되살릴 수 있습니다.`);
      }, fail),
    };
  };
  const commitMenu = (commitId: string): MenuItem[] => !canChange ? [{ label: "▶ 내 작업 이어서 하기", onSelect: () => go(ownId) }] : [
    { label: "⑂ 이 이미지와 합치기", git: "merge", disabled: commitId === repo.head.commitId, onSelect: () => actions.merge(commitId) },
    ...checkoutTargets(repo, commitId).map(({ git, target }) => ({ label: "↪ 여기서 이어서 작업하기", git, onSelect: () => actions.checkout(target) })),
    { label: "＋ 다른 방향으로 시도하기", git: "branch", onSelect: () => actions.branch(commitId) },
    ...(canEdit ? branchesAt(repo, commitId).map(archiveItem) : []),
  ];
  const branchMenu = (name: string): MenuItem[] => {
    if (!canChange) return commitMenu("");
    const tip = repo.branches.find((b) => b.name === name)?.commitId;
    return [
      { label: "↪ 여기서 이어서 작업하기", git: `checkout ${name}`, disabled: name === repo.head.branch, onSelect: () => actions.checkout({ branch: name }) },
      { label: "＋ 다른 방향으로 시도하기", git: "branch", disabled: !tip, onSelect: () => actions.branch(tip!) },
      ...(canEdit ? [archiveItem(name)] : []),
    ];
  };

  return (
    <ImageBase value={repo.imageBase}>
    <div className="app">
      <header className="topbar">
        {brand}
        <select
          className="project-select"
          aria-label="프로젝트"
          value={projectId}
          onChange={(event) => (event.target.value === "new" ? setModal({ kind: "project" }) : go(event.target.value))}
        >
          {projects.concat(projects.some((p) => p.id === projectId) ? [] : repo.project).map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
          <option value="new">＋ 새 프로젝트…</option>
        </select>
        {projectMenu(repo.project).length > 0 && <button className="small ghost" aria-label="프로젝트 메뉴" onClick={(event) => {
          const { x, y } = menuPoint(event);
          setMenu({ target: { project: repo.project }, x, y });
        }}>⋯</button>}
        <span className={`tag ${repo.head.branch ? "green" : "warn"}`}>
          {repo.head.branch ?? `브랜치 없음 @ ${short(repo.head.commitId!)}`}
        </span>
        <span className="spacer" />
        {me}
        {!canChange && <button className="primary" onClick={() => go(ownId)}>▶ 내 작업 이어서 하기</button>}
        {canChange && !route.sessionId && <button className="primary" onClick={actions.importImage}>＋ 이미지 추가하기</button>}
      </header>

      {route.sessionId === "rubric" ? (
        <RubricView status={status} say={say} onError={fail} onBack={() => go(projectId)} onOpenSession={go} />
      ) : route.sessionId ? (
        <MergeView
          key={route.sessionId}
          sessionId={route.sessionId}
          repo={repo}
          status={status}
          say={say}
          onError={fail}
          onManageRubric={() => go(projectId, "rubric")}
          onBack={(commitId) => {
            if (commitId) setSelectedId(commitId);
            go(projectId);
          }}
        />
      ) : (
        <main className={`workspace ${detailId ? "" : "no-detail"}`}>
          <Sidebar
            repo={repo}
            canChange={canChange}
            onCheckout={(branch) => (canEdit ? actions.checkout({ branch }) : setSelectedId(repo.branches.find((b) => b.name === branch)!.commitId))}
            onNewBranch={() => setModal({ kind: "branch", commitId: repo.head.commitId! })}
            onMenu={(branch, x, y) => setMenu({ target: { branch }, x, y })}
            onRestore={(name) => api.restoreBranch(projectId, name).then((state) => {
              show(state, state.branches.find((b) => b.name === name)?.commitId);
              say(`${name} 브랜치를 되살렸습니다.`);
            }, fail)}
            onOpenSession={actions.openSession}
            onRubric={list?.isOwner ? () => go(projectId, "rubric") : null}
          />
          <Resizer panel="sidebar" side="left" label="브랜치 목록 너비" />
          <CommitGraph
            repo={repo}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onMenu={(commitId, x, y) => setMenu({ target: { commitId }, x, y })}
            onImport={actions.importImage}
          />
          {detailId && (
            <>
              <Resizer panel="detail" side="right" label="상세 정보 너비" />
              <Inspector repo={repo} canChange={canChange} commitId={detailId} actions={actions} onClose={() => setSelectedId(null)} />
            </>
          )}
        </main>
      )}

      {footer(`버전 ${repo.commits.length}개 · 브랜치 ${repo.branches.length}개`)}

      {menu && !("project" in menu.target) && !("download" in menu.target) && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={"branch" in menu.target ? branchMenu(menu.target.branch) : commitMenu(menu.target.commitId)}
        />
      )}
      {modal?.kind === "branch" && (
        <BranchDialog
          repo={repo}
          commitId={modal.commitId}
          onClose={() => setModal(null)}
          onCreate={async (name, checkout) => {
            const [state, commitId] = await change(async ({ project }, to) => [await api.createBranch(project.id, name, to(modal.commitId), checkout), to(modal.commitId)] as const, `${name} 브랜치를 만들었습니다.`);
            showChanged(state, commitId);
            setModal(null);
          }}
        />
      )}
      {modal?.kind === "import" && (
        <ImportDialog
          repo={repo}
          onClose={() => setModal(null)}
          onCommit={async (file, target) => {
            const { state, commitId } = await change(
              ({ project }, to) => api.commitImage(project.id, file, { ...target, expectedTip: target.expectedTip && to(target.expectedTip) }),
              (result) => `${result.state.head.branch}에 추가했습니다.`,
            );
            showChanged(state, commitId);
            setModal(null);
          }}
        />
      )}
      {projectDialogs}
    </div>
    </ImageBase>
  );
}
