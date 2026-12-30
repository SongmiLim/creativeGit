import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import { CommitGraph } from "./components/CommitGraph";
import { ContextMenu, type MenuItem } from "./components/ContextMenu";
import { BranchDialog, ConfirmDialog, ImportDialog, MoveDialog, NicknameDialog, OwnerDialog, ProjectDialog } from "./components/dialogs";
import { Home } from "./components/Home";
import { nickname, signOutOwner } from "./store/client";
import { checkoutTargets, Inspector, type CommitActions } from "./components/Inspector";
import { Sidebar } from "./components/Sidebar";
import { ImageBase } from "./components/ui";
import { MergeView } from "./merge/MergeView";
import type { LocalSummary } from "./store/local";
import type { AppStatus, Project, ProjectList, RepoState } from "./types";
import { branchesAt, menuPoint, short } from "./util";

// The address holds the current screen, so refresh and the Back button work.
//   #/                       all projects
//   #/<projectId>            repository
//   #/<projectId>/<session>  merge workspace
const readRoute = () => {
  const [, projectId, sessionId] = location.hash.split("/");
  return { projectId: projectId || null, sessionId: sessionId || null };
};
const go = (projectId = "", sessionId?: string) => {
  location.hash = `/${projectId}${sessionId ? `/${sessionId}` : ""}`;
};

type Modal = { kind: "branch"; commitId: string } | { kind: "import" | "project" | "move" | "nickname" | "owner"; thenMove?: boolean } | { kind: "rename" | "delete"; project: Project };
type Toast = { text: string; isError: boolean };

export function App() {
  const [route, setRoute] = useState(readRoute);
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [list, setList] = useState<ProjectList | null>(null);
  const [local, setLocal] = useState<LocalSummary[]>([]); // work an earlier version kept in this browser
  const [repo, setRepo] = useState<RepoState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal | null>(null);
  const [menu, setMenu] = useState<{ target: { commitId: string } | { branch: string } | { project: Project }; x: number; y: number } | null>(null);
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
  const fork = (project: Project) => {
    say(`Copying ${project.name}…`);
    return api.fork(project.id).then((state) => {
      open(state);
      say("Forked. This copy is yours to change.");
    }, fail);
  };
  const refresh = () => setRoute(readRoute());
  const projectMenu = (p: Project): MenuItem[] => [
    { label: "⑂ Fork", onSelect: () => fork(p) },
    ...(p.mine ? [{ label: "✎ Rename", onSelect: () => setModal({ kind: "rename", project: p }) }] : []),
    ...(list?.isOwner && !p.mine
      ? [{ label: p.hidden ? "Show to everyone" : "Hide from everyone", onSelect: () => api.setHidden(p.id, !p.hidden).then(refresh, fail) }]
      : []),
    ...(p.mine || list?.isOwner ? [{ label: "✕ Delete project", onSelect: () => setModal({ kind: "delete", project: p }) }] : []),
  ];
  const projectDialogs = (
    <>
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
          title={`Delete ${modal.project.name}?`}
          text="Its images, branches and merge history are deleted for good. This cannot be undone."
          label="Delete project"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            await api.deleteProject(modal.project.id);
            setModal(null);
            say(`Deleted ${modal.project.name}`);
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
            say(`Your commits will be signed ${nickname.get()}`);
          }}
          onOwner={() => setModal({ kind: "owner" })}
          onSignOut={() => {
            signOutOwner();
            setModal(null);
            refresh();
            say("This browser is a visitor again");
          }}
        />
      )}
      {modal?.kind === "owner" && (
        <OwnerDialog
          onClose={() => setModal(null)}
          onConfirmed={() => {
            setModal(modal.thenMove ? { kind: "move" } : null);
            refresh();
            say("This browser now works as the owner");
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
            say("Moved to the server");
          }}
        />
      )}
      {toast && <div className={`toast ${toast.isError ? "error" : ""}`} role={toast.isError ? "alert" : "status"}>{toast.text}</div>}
    </>
  );
  const brand = <button className="brand" onClick={() => go()} aria-label="All projects"><span className="brand-mark" aria-hidden="true">⑂</span>creative<span className="mint">.git</span></button>;
  const me = (
    <button className="small me" onClick={() => setModal({ kind: "nickname" })} aria-label={`Your nickname: ${nickname.get()}`} title="Change your nickname">
      <span className="ellipsis">{nickname.get()}</span>{list?.isOwner && <span className="tag green">Owner</span>}<span aria-hidden="true">✎</span>
    </button>
  );
  const footer = (left: ReactNode) => (
    <footer className="statusbar">
      <span>{left}</span>
      <span className="spacer" />
      {status && <span>{status.live ? `AI available · ${status.live.model.split("/").pop()}` : "Demo mode · no AI calls"}</span>}
    </footer>
  );

  const shown = route.projectId ? repo?.project.id === route.projectId : list !== null;
  if (loadError || !shown) {
    return (
      <div className="empty full">
        {loadError ? (
          <div role="alert">
            <b>{loadError}</b>
            <p className="row"><button onClick={refresh}>Try again</button>{route.projectId && <button onClick={() => go()}>All projects</button>}</p>
          </div>
        ) : "Loading…"}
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
          localCount={local.length}
          onOpen={go}
          onNew={() => setModal({ kind: "project" })}
          onMove={() => setModal({ kind: "move" })}
          onMenu={(project, x, y) => setMenu({ target: { project }, x, y })}
        />
        {footer(`${list!.projects.length} projects`)}
        {projectDialogs}
      </div>
    );
  }

  const projectId = repo.project.id;
  const canEdit = repo.project.mine;
  const projects: Project[] = list?.projects ?? [];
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
  const commitMenu = (commitId: string): MenuItem[] => !canEdit ? [{ label: "⑂ Fork this project to edit", onSelect: () => fork(repo.project) }] : [
    { label: "⑂ Merge into HEAD", disabled: commitId === repo.head.commitId, onSelect: () => actions.merge(commitId) },
    ...checkoutTargets(repo, commitId).map(({ label, target }) => ({ label: `↪ ${label}`, onSelect: () => actions.checkout(target) })),
    { label: "＋ Create branch here", onSelect: () => actions.branch(commitId) },
    ...branchesAt(repo, commitId).map(archiveItem),
  ];
  const branchMenu = (name: string): MenuItem[] => {
    if (!canEdit) return commitMenu("");
    const tip = repo.branches.find((b) => b.name === name)?.commitId;
    return [
      { label: `↪ Checkout ${name}`, disabled: name === repo.head.branch, onSelect: () => actions.checkout({ branch: name }) },
      { label: "＋ Create branch here", disabled: !tip, onSelect: () => actions.branch(tip!) },
      archiveItem(name),
    ];
  };

  return (
    <ImageBase value={repo.imageBase}>
    <div className="app">
      <header className="topbar">
        {brand}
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
        <button className="small ghost" aria-label="Project actions" onClick={(event) => {
          const { x, y } = menuPoint(event);
          setMenu({ target: { project: repo.project }, x, y });
        }}>⋯</button>
        <span className={`tag ${repo.head.branch ? "green" : "warn"}`}>
          {repo.head.branch ?? `detached @ ${short(repo.head.commitId!)}`}
        </span>
        <span className="spacer" />
        {me}
        {!canEdit && <span className="tag">View only</span>}
        {!canEdit && <button className="primary" onClick={() => fork(repo.project)}>⑂ Fork to edit</button>}
        {canEdit && !route.sessionId && <button className="primary" onClick={actions.importImage}>＋ Import image</button>}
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
            onCheckout={(branch) => (canEdit ? actions.checkout({ branch }) : setSelectedId(repo.branches.find((b) => b.name === branch)!.commitId))}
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

      {footer(`${repo.commits.length} commits · ${repo.branches.length} branches`)}

      {menu && !("project" in menu.target) && (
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
      {projectDialogs}
    </div>
    </ImageBase>
  );
}
