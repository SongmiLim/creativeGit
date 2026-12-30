import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { CommitGraph } from "./components/CommitGraph";
import { ContextMenu, type MenuItem } from "./components/ContextMenu";
import { BranchDialog, ConfirmDialog, ImportDialog, ProjectDialog } from "./components/dialogs";
import { checkoutTargets, Inspector, type CommitActions } from "./components/Inspector";
import { Sidebar } from "./components/Sidebar";
import { MergeView } from "./merge/MergeView";
import type { AppStatus, Project, RepoState } from "./types";
import { branchesAt, short } from "./util";

// The address holds the current screen, so refresh and the Back button work.
//   #/<projectId>            repository
//   #/<projectId>/<session>  merge workspace
const readRoute = () => {
  const [, projectId, sessionId] = location.hash.split("/");
  return { projectId: projectId || null, sessionId: sessionId || null };
};
const go = (projectId: string, sessionId?: string) => {
  location.hash = `/${projectId}${sessionId ? `/${sessionId}` : ""}`;
};

type Modal = { kind: "branch"; commitId: string } | { kind: "import" | "project" | "reset" };
type Toast = { text: string; isError: boolean };

export function App() {
  const [route, setRoute] = useState(readRoute);
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [repo, setRepo] = useState<RepoState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal | null>(null);
  const [menu, setMenu] = useState<{ target: { commitId: string } | { branch: string }; x: number; y: number } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [loadError, setLoadError] = useState("");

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
      return state.commits.some((c) => c.id === wanted) ? wanted : state.head.commitId;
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
      const list = await api.projects();
      if (!current) return;
      setProjects(list);
      const id = list.find((p) => p.id === route.projectId)?.id ?? list[0]?.id;
      if (!id) return;
      if (id !== route.projectId) return go(id);
      const state = await api.project(id);
      if (current) {
        show(state);
        setLoadError("");
      }
    })().catch((error) => current && setLoadError((error as Error).message));
    return () => {
      current = false;
    };
  }, [route, show]);

  if (!repo || repo.project.id !== route.projectId) {
    return (
      <div className="empty full">
        {loadError ? (
          <div role="alert"><b>{loadError}</b><p><button onClick={() => setRoute(readRoute())}>Try again</button></p></div>
        ) : "Loading…"}
      </div>
    );
  }

  const projectId = repo.project.id;
  const open = (state: RepoState) => {
    show(state, state.head.commitId);
    go(state.project.id);
    setModal(null);
  };
  const actions: CommitActions = {
    checkout: async (target) => {
      try {
        const state = await api.checkout(projectId, target);
        show(state, state.head.commitId);
        say(state.head.branch ? `Checked out ${state.head.branch}` : `Detached HEAD at ${short(state.head.commitId!)}`);
      } catch (error) {
        fail(error);
      }
    },
    branch: (commitId) => setModal({ kind: "branch", commitId }),
    merge: async (commitId) => {
      try {
        go(projectId, (await api.startSession(projectId, commitId)).id);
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
      label: isHead ? "▽ Archive branch (in use as HEAD)" : `▽ Archive branch ${name}`,
      disabled: isHead,
      onSelect: () => api.archiveBranch(projectId, name).then((state) => {
        show(state);
        say(`Archived ${name}. Restore it from Archived on the left.`);
      }, fail),
    };
  };
  const commitMenu = (commitId: string): MenuItem[] => [
    { label: "⑂ Merge into HEAD", disabled: commitId === repo.head.commitId, onSelect: () => actions.merge(commitId) },
    ...checkoutTargets(repo, commitId).map(({ label, target }) => ({ label: `↪ ${label}`, onSelect: () => actions.checkout(target) })),
    { label: "＋ Create branch here", onSelect: () => actions.branch(commitId) },
    ...branchesAt(repo, commitId).map(archiveItem),
  ];
  const branchMenu = (name: string): MenuItem[] => {
    const tip = repo.branches.find((b) => b.name === name)?.commitId;
    return [
      { label: `↪ Checkout ${name}`, disabled: name === repo.head.branch, onSelect: () => actions.checkout({ branch: name }) },
      { label: "＋ Create branch here", disabled: !tip, onSelect: () => actions.branch(tip!) },
      archiveItem(name),
    ];
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="brand-mark" aria-hidden="true">⑂</span>creative<span className="mint">.git</span></div>
        <select
          className="project-select"
          aria-label="Project"
          value={projectId}
          onChange={(event) => (event.target.value === "new" ? setModal({ kind: "project" }) : go(event.target.value))}
        >
          {projects.concat(projects.some((p) => p.id === projectId) ? [] : repo.project).map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
          <option value="new">＋ New project…</option>
        </select>
        <span className={`tag ${repo.head.branch ? "green" : "warn"}`}>
          {repo.head.branch ?? `detached @ ${short(repo.head.commitId!)}`}
        </span>
        <span className="spacer" />
        {repo.project.isDemo && !route.sessionId && <button className="small ghost" onClick={() => setModal({ kind: "reset" })}>Reset demo</button>}
        {!route.sessionId && <button className="primary" onClick={actions.importImage}>＋ Import image</button>}
      </header>

      {route.sessionId ? (
        <MergeView
          key={route.sessionId}
          sessionId={route.sessionId}
          repo={repo}
          status={status}
          say={say}
          onError={fail}
          onBack={(commitId) => {
            if (commitId) setSelectedId(commitId);
            go(projectId);
          }}
        />
      ) : (
        <main className="workspace">
          <Sidebar
            repo={repo}
            onCheckout={(branch) => actions.checkout({ branch })}
            onNewBranch={() => setModal({ kind: "branch", commitId: repo.head.commitId! })}
            onMenu={(branch, x, y) => setMenu({ target: { branch }, x, y })}
            onRestore={(name) => api.restoreBranch(projectId, name).then((state) => {
              show(state, state.branches.find((b) => b.name === name)?.commitId);
              say(`Restored ${name}`);
            }, fail)}
            onOpenSession={actions.openSession}
          />
          <CommitGraph
            repo={repo}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onMenu={(commitId, x, y) => setMenu({ target: { commitId }, x, y })}
            onImport={actions.importImage}
          />
          <Inspector repo={repo} commitId={selectedId} actions={actions} />
        </main>
      )}

      <footer className="statusbar">
        <span>{repo.commits.length} commits · {repo.branches.length} branches</span>
        <span className="spacer" />
        {status && <span>{status.live ? `AI available · ${status.live.model.split("/").pop()}` : "Demo mode · no AI calls"}</span>}
      </footer>

      {menu && (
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
            show(await api.createBranch(projectId, name, modal.commitId, checkout), modal.commitId);
            setModal(null);
            say(`Created ${name}`);
          }}
        />
      )}
      {modal?.kind === "import" && (
        <ImportDialog
          repo={repo}
          onClose={() => setModal(null)}
          onCommit={async (file, target) => {
            const { state, commitId } = await api.commitImage(projectId, file, target);
            show(state, commitId);
            setModal(null);
            say(`Committed to ${state.head.branch}`);
          }}
        />
      )}
      {modal?.kind === "project" && (
        <ProjectDialog onClose={() => setModal(null)} onCreate={async (name) => open(await api.createProject(name))} />
      )}
      {modal?.kind === "reset" && (
        <ConfirmDialog
          title="Reset demo?"
          text="The demo starts over from its original commits. Your other projects are not affected."
          label="Reset demo"
          onClose={() => setModal(null)}
          onConfirm={async () => open(await api.resetDemo())}
        />
      )}
      {toast && <div className={`toast ${toast.isError ? "error" : ""}`} role={toast.isError ? "alert" : "status"}>{toast.text}</div>}
    </div>
  );
}
