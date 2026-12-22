import type { Commit } from "./types";

export const CARD = { width: 166, height: 169 };
const GAP = { x: 52, y: 48 };
const MARGIN = { x: 42, y: 52 };

export type Placed = { commit: Commit; column: number; lane: number; x: number; y: number };
export type Edge = { from: Placed; to: Placed; isIncoming: boolean };

/**
 * Left to right by generation. A commit continues its first parent's lane; when that cell is
 * taken it moves down to the next free lane, which is how branches fan out.
 * `commits` must list parents before children.
 */
export function layoutGraph(commits: Commit[]) {
  const placed = new Map<string, Placed>();
  const taken = new Set<string>();
  for (const commit of commits) {
    const parents = commit.parents.map((id) => placed.get(id)!);
    const column = parents.length ? Math.max(...parents.map((p) => p.column)) + 1 : 0;
    let lane = parents[0]?.lane ?? 0;
    while (taken.has(`${column}:${lane}`)) lane++;
    taken.add(`${column}:${lane}`);
    placed.set(commit.id, {
      commit,
      column,
      lane,
      x: MARGIN.x + column * (CARD.width + GAP.x),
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
