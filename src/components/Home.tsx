import exampleA from "../../samples/house/chair-2.jpg";
import exampleB from "../../samples/house/lighting-2.jpg";
import exampleResult from "../assets/example-result.jpg"; // made by FLUX.2 klein 9B on 2026-12-31 from the two images before it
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

/** The first screen: what this is, with a real result, then every project as a card. */
export function Home({ list: { projects, isOwner }, localCount, hasMenu, onOpen, onNew, onMove, onMenu }: Props) {
  const groups = [
    { title: isOwner ? "내 프로젝트" : "추천 프로젝트", items: projects.filter((p) => p.byOwner) },
    { title: "내 프로젝트", items: projects.filter((p) => p.mine && !p.byOwner) },
    { title: "방문자 프로젝트", items: projects.filter((p) => !p.mine && !p.byOwner) },
  ];
  const example = projects.find((p) => p.byOwner && p.name === "3D House"); // has both images of the example
  return (
    <main className="home">
      <div className="hero" lang="ko">
        <div className="hero-text">
          <h1>이미지도 코드처럼<br />갈라 보고, 합치고</h1>
          <p className="muted">시안마다 버전을 남기고, 마음에 드는 두 장을 AI로 합칩니다. 원본은 언제나 그대로입니다.</p>
          <div className="row">
            {example && <button className="primary" onClick={() => onOpen(example.id)}>이 예시로 해 보기</button>}
            <button onClick={onNew}><Icon name="plus" />새 프로젝트</button>
          </div>
        </div>
        <figure className="hero-example">
          <div className="hero-images">
            <div><img src={exampleA} alt="밝은 방에 놓인 노란 의자" /><span>A</span></div>
            <Icon name="plus" />
            <div><img src={exampleB} alt="밤 조명을 켠 빈 방" /><span>B</span></div>
            <Icon name="arrow" />
            <div className="result"><img src={exampleResult} alt="밤 조명을 켠 방에 놓인 노란 의자" /><span>결과</span></div>
          </div>
          <figcaption>“A의 방과 의자는 그대로 두고 B의 조명 분위기로 바꿔줘” · AI가 만든 결과</figcaption>
        </figure>
      </div>
      {localCount > 0 && <button className="small" onClick={onMove}>↑ 예전 작업 옮기기 ({localCount})</button>}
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
