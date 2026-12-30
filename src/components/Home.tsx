import type { ProjectCard, ProjectList } from "../types";
import { menuPoint } from "../util";

type Props = {
  list: ProjectList;
  localCount: number;
  hasMenu: (project: ProjectCard) => boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onMove: () => void;
  onMenu: (project: ProjectCard, x: number, y: number) => void;
};

/** The first screen: every project as a card. */
export function Home({ list: { projects, isOwner }, localCount, hasMenu, onOpen, onNew, onMove, onMenu }: Props) {
  const groups = [
    { title: isOwner ? "Your projects" : "Featured projects", items: projects.filter((p) => p.byOwner) },
    { title: "Your projects", items: projects.filter((p) => p.mine && !p.byOwner) },
    { title: "Projects by visitors", items: projects.filter((p) => !p.mine && !p.byOwner) },
  ];
  return (
    <main className="home">
      <div className="home-head">
        <div>
          <h1>Projects</h1>
          <p className="muted" lang="ko">마음에 드는 프로젝트를 열어 이미지를 추가하고 합쳐 보세요. 원본은 바뀌지 않습니다.</p>
        </div>
        <span className="spacer" />
        {localCount > 0 && <button onClick={onMove}>↑ Move work from this browser ({localCount})</button>}
        <button className="primary" onClick={onNew}>＋ New project</button>
      </div>
      {groups.filter((group) => group.items.length > 0).map(({ title, items }) => (
        <section key={title} aria-label={title}>
          <h2>{title}</h2>
          <div className="projects">
            {items.map((p) => (
              <article key={p.id} className="project" onContextMenu={(event) => {
                event.preventDefault();
                if (hasMenu(p)) onMenu(p, event.clientX, event.clientY);
              }}>
                <button className="project-open" onClick={() => onOpen(p.id)} aria-label={`Open ${p.name}`}>
                  {p.cover ? <img src={p.cover} alt="" loading="lazy" draggable={false} /> : <span className="no-cover">No images yet</span>}
                  <b className="ellipsis">{p.name}</b>
                </button>
                <p className="hint">{p.author ? `by ${p.author} · ` : ""}{p.commitCount} commits</p>
                <div className="project-branches">
                  {p.branches.slice(0, 6).map((name) => <span key={name} className="tag">{name}</span>)}
                  {p.branches.length > 6 && <span className="tag">+{p.branches.length - 6}</span>}
                </div>
                <div className="row">
                  {p.forkedFrom && <span className="hint ellipsis">Based on {p.forkedFrom}</span>}
                  {p.hidden && <span className="tag warn">Hidden</span>}
                  <span className="spacer" />
                  {hasMenu(p) && <button className="small ghost" aria-label={`Actions for ${p.name}`} onClick={(event) => {
                    const { x, y } = menuPoint(event);
                    onMenu(p, x, y);
                  }}>⋯</button>}
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}
      {projects.length === 0 && <div className="empty"><div><b>No projects yet</b><p>Create the first one.</p></div></div>}
    </main>
  );
}
