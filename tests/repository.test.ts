import { expect, test } from "vitest";
import { loadAsset, sniffMime } from "../src/store/assets";
import { Database } from "../src/store/db";
import { seedDemo } from "../src/store/demo";
import { Repository } from "../src/store/repository";
import { fakeDecode, loadDemo, png, setup, tips } from "./helpers";

const to = (branch: string, expectedTip: string | null, createBranch = false) => ({ message: "New image", branch, expectedTip, createBranch });

test("the first commit of an empty project is a root", async () => {
  const { repo } = await setup();
  const empty = await repo.createProject("Fresh");
  expect(empty.head).toEqual({ branch: "main", commitId: null });
  const { state } = await repo.commitImage(empty.project.id, png(), to("main", null));
  expect(state.commits[0]!.parents).toEqual([]);
  expect(state.head.commitId).toBe(state.commits[0]!.id);
});

test("a commit moves only its branch and leaves history unchanged", async () => {
  const { repo, demo } = await setup();
  const { commitId, state } = await repo.commitImage(demo.project.id, png(), to("form-study", tips(demo)["form-study"]!));
  expect(tips(state)).toEqual({ ...tips(demo), "form-study": commitId });
  expect(state.commits.at(-1)!.parents).toEqual([tips(demo)["form-study"]]);
  expect(state.commits.slice(0, 5)).toEqual(demo.commits);
});

test("checkout changes HEAD only", async () => {
  const { repo, demo } = await setup();
  const middle = demo.commits[1]!.id;
  expect((await repo.checkout(demo.project.id, { branch: "main" })).head).toEqual({ branch: "main", commitId: tips(demo).main });
  const state = await repo.checkout(demo.project.id, { commitId: middle });
  expect(state).toEqual({ ...demo, head: { branch: null, commitId: middle } });
});

test("a detached HEAD commits to a new branch", async () => {
  const { repo, demo } = await setup();
  const middle = demo.commits[1]!.id;
  await repo.checkout(demo.project.id, { commitId: middle });
  const { commitId, state } = await repo.commitImage(demo.project.id, png(), to("from-middle", middle, true));
  expect(state.head).toEqual({ branch: "from-middle", commitId });
  expect(tips(state)).toEqual({ ...tips(demo), "from-middle": commitId });
});

test("of two tabs committing to the same tip, one is rejected and changes nothing", async () => {
  const { repo, demo } = await setup();
  const target = to("main", tips(demo).main!);
  const results = await Promise.allSettled([repo.commitImage(demo.project.id, png("1"), target), repo.commitImage(demo.project.id, png("2"), target)]);
  expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.code).toBe("branch_moved");
  expect((await repo.state(demo.project.id)).commits).toHaveLength(6);
});

test.each(["", " ", "-x", "한글", "a b", "x".repeat(41), "x?", "MAIN"])("branch name %j is rejected", async (name) => {
  const { repo, demo } = await setup();
  await expect(repo.createBranch(demo.project.id, name, demo.commits[0]!.id, true)).rejects.toThrow();
  expect(await repo.state(demo.project.id)).toEqual(demo);
});

test("archiving hides a branch and its own commits, and restoring brings back the same state", async () => {
  const { db, repo, demo } = await setup();
  const { id } = demo.project;
  const state = await repo.archiveBranch(id, "material-study");
  expect(state.archived).toEqual([{ name: "material-study", commitId: tips(demo)["material-study"] }]);
  expect(Object.keys(tips(state)).sort()).toEqual(["form-study", "main"]);
  expect(state.commits.map((c) => c.message)).toEqual(["Initial loop concept", "Explore a taller silhouette", "Refine asymmetry and silhouette"]);
  expect((await repo.state(id, true)).commits).toEqual(demo.commits);
  expect(await db.read((tx) => tx.objectStore("commits").getAll())).toHaveLength(5);
  expect(await repo.restoreBranch(id, "material-study")).toEqual(demo);
});

test("commits that another branch or a detached HEAD leads to stay listed", async () => {
  const { repo, demo } = await setup();
  const { id } = demo.project;
  expect((await repo.archiveBranch(id, "main")).commits).toEqual(demo.commits); // an ancestor of the others
  await repo.checkout(id, { commitId: tips(demo)["material-study"]! });
  expect((await repo.archiveBranch(id, "material-study")).commits).toHaveLength(5);
  expect((await repo.checkout(id, { branch: "form-study" })).commits).toHaveLength(3);
});

test("HEAD cannot be archived, and an archived branch cannot be used until restored", async () => {
  const { repo, demo } = await setup();
  const { id } = demo.project;
  await expect(repo.archiveBranch(id, "form-study")).rejects.toMatchObject({ code: "branch_checked_out" });
  await expect(repo.archiveBranch(id, "nope")).rejects.toMatchObject({ code: "not_found" });
  const archived = await repo.archiveBranch(id, "main");
  await expect(repo.checkout(id, { branch: "main" })).rejects.toMatchObject({ code: "not_found" });
  await expect(repo.commitImage(id, png(), to("main", tips(demo).main!))).rejects.toMatchObject({ code: "not_found" });
  await expect(repo.createBranch(id, "Main", demo.commits[0]!.id, false)).rejects.toThrow("An archived branch named main");
  expect(await repo.state(id)).toEqual(archived);
});

test("an unrelated image starts a new branch without a parent", async () => {
  const { repo, demo } = await setup();
  const { commitId, state } = await repo.commitImage(demo.project.id, png("lamp"), to("lamp", null, true));
  expect(state.commits.at(-1)).toMatchObject({ id: commitId, parents: [] });
  expect(state.head).toEqual({ branch: "lamp", commitId });
  expect(tips(state)).toEqual({ ...tips(demo), lamp: commitId });
  await expect(repo.commitImage(demo.project.id, png("mushroom"), to("lamp", null, true))).rejects.toMatchObject({ code: "branch_exists" });
});

test("commits of another project are not reachable", async () => {
  const { repo, demo } = await setup();
  const other = (await repo.createProject("Other")).project.id;
  const foreign = demo.commits[0]!.id;
  await expect(repo.checkout(other, { commitId: foreign })).rejects.toThrow("not found");
  await expect(repo.commitImage(other, png(), to("x", foreign, true))).rejects.toThrow("not found");
});

test.each([new Blob([]), new Blob(["not an image"]), new Blob(["GIF89a"], { type: "image/png" }), png("broken")])("bad files are rejected", async (file) => {
  const { repo, demo } = await setup();
  await expect(repo.commitImage(demo.project.id, file, to("main", tips(demo).main!))).rejects.toThrow("valid PNG");
  expect(await repo.state(demo.project.id)).toEqual(demo);
});

test("the format comes from the file's bytes", () => {
  const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  expect(sniffMime(bytes("\xff\xd8\xff\xe0"))).toBe("image/jpeg");
  expect(sniffMime(bytes("RIFF\x10\x00\x00\x00WEBPVP8 "))).toBe("image/webp");
  expect(sniffMime(bytes("RIFF\x10\x00\x00\x00WAVEfmt "))).toBeNull();
});

test("the original bytes are kept, and everything survives reopening", async () => {
  const { name, db, repo, demo } = await setup();
  const { state } = await repo.commitImage(demo.project.id, png("original"), to("main", tips(demo).main!));
  db.close();
  const again = await Database.open(name);
  expect(await new Repository(again, fakeDecode).state(demo.project.id)).toEqual(state);
  const asset = await loadAsset(again, state.commits.at(-1)!.assetId);
  expect(await asset.blob.text()).toBe(await png("original").text());
  expect(asset.mime).toBe("image/png");
});

test("resetting the demo keeps other projects", async () => {
  const { db, repo, demo } = await setup();
  const mine = await repo.createProject("Mine");
  const fresh = await seedDemo(db, fakeDecode, loadDemo);
  expect((await repo.projects()).map((p) => p.id)).toEqual([mine.project.id, fresh]);
  await expect(repo.state(demo.project.id)).rejects.toThrow("not found");
  expect(await seedDemo(db, fakeDecode, loadDemo, true)).toBeNull();
});
