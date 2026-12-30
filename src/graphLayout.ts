import type { Commit } from "./types";

export const CARD = { width: 166, height: 169 };
const GAP = { x: 52, y: 48 };
const MARGIN = { x: 42, y: 52 };

export type Placed = { commit: Commit; column: number; lane: number; x: number; y: number };
export type Edge = { from: Placed; to: Placed; isIncoming: boolean };

/**
 * Left to right by generation. A commit continues its first parent's lane; when that cell is
 * taken it moves down to the next free lane, which is how branches fan out. Every commit without
 * parents starts a group with lanes of its own, so unrelated images never look connected.
 * `commits` must list parents before children.
 */
export function layoutGraph(commits: Commit[]) {
  const cells = new Map<string, { column: number; lane: number; group: number }>();
  const taken = new Set<string>();
  const heights: number[] = []; // lanes used by each group
  for (const commit of commits) {
    const parents = commit.parents.map((id) => cells.get(id)!);
    const column = parents.length ? Math.max(...parents.map((p) => p.column)) + 1 : 0;
    const group = parents[0]?.group ?? heights.push(0) - 1;
    let lane = parents[0]?.lane ?? 0;
    while (taken.has(`${group}:${column}:${lane}`)) lane++;
    taken.add(`${group}:${column}:${lane}`);
    heights[group] = Math.max(heights[group]!, lane + 1);
    cells.set(commit.id, { column, lane, group });
  }
  const firstLane = heights.map((_, group) => heights.slice(0, group).reduce((sum, height) => sum + height, 0));
  const placed = new Map<string, Placed>();
  for (const commit of commits) {
    const cell = cells.get(commit.id)!;
    const lane = firstLane[cell.group]! + cell.lane;
    placed.set(commit.id, {
      commit,
      column: cell.column,
      lane,
      x: MARGIN.x + cell.column * (CARD.width + GAP.x),
      y: MARGIN.y + lane * (CARD.height + GAP.y),
    });
  }
  const nodes = [...placed.values()];
  const edges: Edge[] = nodes.flatMap((to) =>
    to.commit.parents.map((id, index) => ({ from: placed.get(id)!, to, isIncoming: index > 0 })),
  );
  const right = Math.max(0, ...nodes.map((n) => n.x + CARD.width));
  const bottom = Math.max(0, ...nodes.map((n) => n.y + CARD.height));
  return { nodes, edges, width: right + MARGIN.x, height: bottom + MARGIN.y };
}
