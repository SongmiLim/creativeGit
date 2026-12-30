import type { ProjectCard, ProjectList } from "../types";
import { menuPoint } from "../util";
import { Icon } from "./Icon";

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
    { title: isOwner ? "내 프로젝트" : "추천 프로젝트", items: projects.filter((p) => p.byOwner) },
    { title: "내 프로젝트", items: projects.filter((p) => p.mine && !p.byOwner) },
    { title: "방문자 프로젝트", items: projects.filter((p) => !p.mine && !p.byOwner) },
  ];
  return (
    <main className="home">
      <div className="home-head">
        <div>
          <h1>프로젝트</h1>
          <p className="muted" lang="ko">마음에 드는 프로젝트를 열어 이미지를 추가하고 합쳐 보세요. 원본은 바뀌지 않습니다.</p>
        </div>
        <span className="spacer" />
        {localCount > 0 && <button onClick={onMove}>↑ 예전 작업 옮기기 ({localCount})</button>}
        <button className="primary" onClick={onNew}>＋ 새 프로젝트</button>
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
                <button className="project-open" onClick={() => onOpen(p.id)} aria-label={`${p.name} 열기`}>
                  {p.cover ? <img src={p.cover} alt="" loading="lazy" draggable={false} /> : <span className="no-cover">아직 이미지가 없습니다</span>}
                  <b className="ellipsis">{p.name}</b>
                </button>
                <p className="hint">{p.author ? `만든 사람 ${p.author} · ` : ""}버전 {p.commitCount}개</p>
                <div className="project-branches">
                  {p.branches.slice(0, 6).map((name) => <span key={name} className="tag">{name}</span>)}
                  {p.branches.length > 6 && <span className="tag">+{p.branches.length - 6}</span>}
                </div>
                <div className="row">
                  {p.forkedFrom && <span className="hint ellipsis">{p.forkedFrom}에서 시작</span>}
                  {p.hidden && <span className="tag warn">숨김</span>}
                  <span className="spacer" />
                  {hasMenu(p) && <button className="icon" aria-label={`${p.name} 메뉴`} onClick={(event) => {
                    const { x, y } = menuPoint(event);
                    onMenu(p, x, y);
                  }}><Icon name="more" /></button>}
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}
      {projects.length === 0 && <div className="empty"><div><b>아직 프로젝트가 없습니다</b><p>첫 프로젝트를 만들어 보세요.</p></div></div>}
    </main>
  );
}
