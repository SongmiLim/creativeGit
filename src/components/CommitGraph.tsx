import { useEffect, useMemo, useRef, useState } from "react";
import { CARD, layoutGraph } from "../graphLayout";
import type { RepoState } from "../types";
import { branchesAt, short } from "../util";
import { Thumb } from "./ui";

const LANE_COLORS = ["#7f9f83", "#8d7dbb", "#b39a6b", "#6b9ca3", "#a9808a"];
const clampZoom = (zoom: number) => Math.min(1.5, Math.max(0.4, zoom));

type Props = {
  repo: RepoState;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onMenu: (id: string, x: number, y: number) => void;
  onImport: () => void;
};

export function CommitGraph({ repo, selectedId, onSelect, onMenu, onImport }: Props) {
  const [zoom, setZoom] = useState(1);
  const stage = useRef<HTMLDivElement>(null);
  const { nodes, edges, width, height } = useMemo(() => layoutGraph(repo.commits), [repo.commits]);

  // Keep the selection visible, e.g. right after a commit or a merge.
  useEffect(() => {
    stage.current
      ?.querySelector(`[data-commit="${selectedId}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId, repo.commits.length]);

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
    <section className="canvas" aria-label="Commit graph">
      <div className="canvas-bar">
        <h1>Commit graph</h1>
        <span className="spacer" />
        <button className="small ghost" aria-label="Zoom out" onClick={() => setZoom((z) => clampZoom(z - 0.1))}>−</button>
        <span className="mono muted">{Math.round(zoom * 100)}%</span>
        <button className="small ghost" aria-label="Zoom in" onClick={() => setZoom((z) => clampZoom(z + 0.1))}>＋</button>
        <button className="small" onClick={fit} disabled={!nodes.length}>Fit</button>
      </div>
      <div className="stage" ref={stage}>
        {nodes.length === 0 && (
          <div className="empty">
            <div>
              <b>No commits yet</b>
              <p>Import an image to create the first commit.</p>
              <button className="primary" onClick={onImport}>＋ Import image</button>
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
                  aria-label={`${commit.message}${isHead ? ", current HEAD" : ""}`}
                  aria-pressed={commit.id === selectedId}
                  onClick={() => onSelect(commit.id)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    onSelect(commit.id);
                    // The keyboard menu key reports no useful pointer position.
                    const box = event.currentTarget.getBoundingClientRect();
                    const byKeyboard = event.button !== 2;
                    onMenu(commit.id, byKeyboard ? box.left + 20 : event.clientX, byKeyboard ? box.top + 40 : event.clientY);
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
                  {isHead && <span className="head-mark">HEAD</span>}
                  <span className="card-title">{commit.message}</span>
                  <span className="card-meta">
                    <span className="mono">{short(commit.id)}</span>
                    {isMerge ? <span className="mint">⑂ Merge</span> : <span>Commit</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="legend">
        <span><i className="swatch head" /> HEAD</span>
        <span><i className="swatch selected" /> Selected</span>
        <span>Right-click a commit for actions</span>
      </div>
    </section>
  );
}
