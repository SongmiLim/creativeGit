import { expect, test } from "vitest";
import { layoutGraph } from "../src/graphLayout";
import type { Commit } from "../src/types";

const commit = (id: string, ...parents: string[]): Commit => ({
  id, parents, assetId: "", message: id, createdAt: "", author: "", byOwner: false, mergeSessionId: null, acceptedAttemptId: null,
});
const cells = (commits: Commit[]) =>
  Object.fromEntries(layoutGraph(commits).nodes.map((n) => [n.commit.id, [n.column, n.lane]]));

test("empty project", () => {
  expect(layoutGraph([]).nodes).toEqual([]);
});

test("branches fan out and a merge sits to the right of both parents", () => {
  const commits = [
    commit("root"), commit("a1", "root"), commit("b1", "root"),
    commit("a2", "a1"), commit("b2", "b1"), commit("m", "a2", "b2"),
  ];
  expect(cells(commits)).toEqual({ root: [0, 0], a1: [1, 0], b1: [1, 1], a2: [2, 0], b2: [2, 1], m: [3, 0] });
  const incoming = layoutGraph(commits).edges.filter((e) => e.isIncoming);
  expect(incoming.map((e) => [e.from.commit.id, e.to.commit.id])).toEqual([["b2", "m"]]);
});

test("cards never overlap, even with many branches from one commit", () => {
  const commits = [commit("root")];
  for (let i = 0; i < 200; i++) commits.push(commit(`c${i}`, commits[(i * 7) % commits.length]!.id));
  const keys = Object.values(cells(commits)).map(String);
  expect(new Set(keys).size).toBe(commits.length);
});

test("unrelated starting images keep to their own rows, even when an older group grows later", () => {
  const commits = [commit("vase"), commit("v1", "vase"), commit("lamp"), commit("mushroom"), commit("l1", "lamp"), commit("v2", "vase"), commit("m", "l1", "mushroom")];
  expect(cells(commits)).toEqual({ vase: [0, 0], v1: [1, 0], v2: [1, 1], lamp: [0, 2], l1: [1, 2], m: [2, 2], mushroom: [0, 3] });
});
