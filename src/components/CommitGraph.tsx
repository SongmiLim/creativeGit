import { useEffect, useMemo, useRef, useState } from "react";
import { CARD, layoutGraph } from "../graphLayout";
import type { RepoState } from "../types";
import { branchesAt, menuPoint, short } from "../util";
import { Icon } from "./Icon";
import { GitTerm, Thumb } from "./ui";

const LANE_COLORS = ["#7f9f83", "#8d7dbb", "#b39a6b", "#6b9ca3", "#a9808a"];
const clampZoom = (zoom: number) => Math.min(1.5, Math.max(0.4, zoom));

type Props = {
  repo: RepoState;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onMenu: (id: string, x: number, y: number) => void;
  onImport: () => void;
};

export function CommitGraph({ repo, selectedId, onSelect, onMenu, onImport }: Props) {
  const [zoom, setZoom] = useState(1);
  const stage = useRef<HTMLDivElement>(null);
  const { nodes, edges, width, height } = useMemo(() => layoutGraph(repo.commits), [repo.commits]);

  // Returns nothing on purpose: newer browsers give a promise, which React would take for a cleanup function.
  const reveal = (id: string | null): void => {
    stage.current?.querySelector(`[data-commit="${id}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  // Open where the work goes on. After that, keep the selection visible, e.g. right after a merge.
  useEffect(() => reveal(repo.head.commitId), [repo.project.id, repo.head.commitId]);
  useEffect(() => reveal(selectedId), [selectedId, repo.commits.length]);

  // React attaches wheel listeners as passive, which cannot stop the browser's own zoom.
  useEffect(() => {
    const element = stage.current!;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZoom((value) => clampZoom(value - Math.sign(event.deltaY) * 0.1));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const fit = () => {
    const { clientWidth, clientHeight } = stage.current!;
    setZoom(clampZoom(Math.min(1, clientWidth / width, clientHeight / height)));
    stage.current!.scrollTo(0, 0);
  };

  return (
    <section className="canvas" aria-label="버전 그래프">
      <div className="canvas-bar">
        <h1>버전 그래프</h1>
        <span className="spacer" />
        <button className="icon" aria-label="축소" onClick={() => setZoom((z) => clampZoom(z - 0.1))}><Icon name="minus" /></button>
        <span className="mono muted">{Math.round(zoom * 100)}%</span>
        <button className="icon" aria-label="확대" onClick={() => setZoom((z) => clampZoom(z + 0.1))}><Icon name="plus" /></button>
        <button className="small" data-tip="그래프 전체가 보이게 크기를 맞춥니다" onClick={fit} disabled={!nodes.length}>맞추기</button>
      </div>
      <div className="stage" ref={stage} onClick={(event) => { if (!(event.target as Element).closest("button")) onSelect(null); }}>
        {nodes.length === 0 && (
          <div className="empty">
            <div>
              <b>아직 이미지가 없습니다</b>
              {repo.project.mine && <p>첫 이미지를 추가해 보세요.</p>}
              {repo.project.mine && <button className="primary" onClick={onImport}>＋ 이미지 추가하기</button>}
            </div>
          </div>
        )}
        <div style={{ width: width * zoom, height: height * zoom }}>
          <div className="graph" style={{ width, height, transform: `scale(${zoom})` }}>
            <svg width={width} height={height} aria-hidden="true">
              {edges.map(({ from, to, isIncoming }) => {
                const [x1, y1] = [from.x + CARD.width, from.y + CARD.height / 2];
                const [x2, y2] = [to.x, to.y + CARD.height / 2];
                const middle = (x1 + x2) / 2;
                const color = LANE_COLORS[(isIncoming ? from.lane : to.lane) % LANE_COLORS.length];
                return (
                  <g key={`${from.commit.id}-${to.commit.id}`}>
                    <path d={`M${x1} ${y1} C${middle} ${y1},${middle} ${y2},${x2} ${y2}`} stroke={color} strokeWidth="1.8" fill="none" />
                    <circle cx={x2} cy={y2} r="3" fill={color} />
                  </g>
                );
              })}
            </svg>
            {nodes.map(({ commit, x, y }) => {
              const isHead = commit.id === repo.head.commitId;
              const refs = branchesAt(repo, commit.id);
              const isMerge = commit.parents.length > 1;
              return (
                <button
                  key={commit.id}
                  data-commit={commit.id}
                  className={`card ${commit.id === selectedId ? "selected" : ""} ${isHead ? "head" : ""}`}
                  style={{ left: x, top: y, width: CARD.width, height: CARD.height }}
                  aria-label={`${commit.message}${isHead ? ", 현재 버전" : ""}`}
                  aria-pressed={commit.id === selectedId}
                  onClick={() => onSelect(commit.id)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    onSelect(commit.id);
                    const { x, y } = menuPoint(event);
                    onMenu(commit.id, x, y);
                  }}
                >
                  {refs.length > 0 && (
                    <span className="card-refs">
                      {refs.map((name) => (
                        <span key={name} className={`tag ${name === repo.head.branch ? "green" : ""}`}>{name}</span>
                      ))}
                    </span>
                  )}
                  <Thumb assetId={commit.assetId} alt="" className="card-image" />
                  {isHead && <span className="head-mark">현재 버전</span>}
                  <span className="card-title">{commit.message}</span>
                  <span className="card-meta">
                    <span className="mono">{short(commit.id)}</span>
                    {isMerge ? <span className="mint">⑂ 합친 버전</span> : <span>버전</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="legend">
        <span><i className="swatch head" /> 현재 버전<GitTerm>HEAD</GitTerm></span>
        <span><i className="swatch selected" /> 선택한 이미지</span>
        <span>이미지를 누르면 자세한 내용이, 우클릭하면 메뉴가 나옵니다</span>
      </div>
    </section>
  );
}
