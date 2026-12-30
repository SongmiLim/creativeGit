import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { installSamples } from "../../server/store/samples";
import { ME, openStore, OWNER, setup, tips, upload, visitor } from "./helpers";

const OTHER = visitor("someone else");

test("the samples are installed once, belong to the owner, and show their branches", async () => {
  const store = await openStore();
  expect(await installSamples(store)).toEqual(["3D House", "Robot Character", "Loop Sculpture"]);
  expect(await installSamples(store)).toEqual([]);
  await store.db.transaction((tx) => tx.query("update projects set ready = false where name = 'Loop Sculpture'")); // as if interrupted
  expect(await installSamples(store)).toEqual(["Loop Sculpture"]);
  const loop = (await store.repo.projects(OWNER)).projects.find((p) => p.name === "Loop Sculpture")!;
  await store.repo.renameProject(OWNER, loop.id, "Loop Object Study"); // its name until 2026-12-31
  expect(await installSamples(store), "renamed, not added again").toEqual([]);
  const { projects, isOwner } = await store.repo.projects(ME);
  expect(isOwner).toBe(false);
  expect(projects.map((p) => [p.name, p.commitCount, p.branches])).toEqual([
    ["3D House", 10, ["main", "bed", "chair", "texture", "lighting"]],
    ["Robot Character", 9, ["main", "head", "arms", "color", "face"]],
    ["Loop Sculpture", 5, ["main", "form-study", "material-study"]],
  ]);
  expect(projects[0]).toMatchObject({ mine: false, byOwner: true, author: "songmiLim" });
  const house = await store.repo.state(ME, projects[0]!.id);
  expect(house.commits.every((c) => c.byOwner)).toBe(true);
  expect(projects[0]!.cover, "the newest image a branch leads to, not the empty room").toContain(house.commits.at(-1)!.assetId);
  expect(await store.images.read(projects[0]!.cover!.replace(`${store.images.publicBase}/`, ""))).toBeTruthy();
});

test("a fork is a full, independent copy that its creator may change", async () => {
  const { repo, demo, sample, commit, images } = await setup();
  const original = await repo.state(ME, sample.id);
  expect(demo.project).toMatchObject({ name: "Loop Sculpture", forkedFrom: "Loop Sculpture", mine: true, byOwner: false });
  const plain = (state: typeof demo) => state.commits.map(({ message, author, assetId, createdAt, byOwner, parents }) => ({ message, author, assetId, createdAt, byOwner, parents: parents.map((p) => state.commits.find((c) => c.id === p)!.message) }));
  expect(plain(demo)).toEqual(plain(original));
  expect(demo.commits.some((c) => original.commits.some((o) => o.id === c.id))).toBe(false);
  for (const c of demo.commits) expect(await images.read(`${demo.project.id}/${c.assetId}`)).toBeTruthy();
  await commit({ branch: "main", expectedTip: tips(demo).main! });
  expect(await repo.state(ME, sample.id)).toEqual(original);
});

test("everyone can look, only the creator can change", async () => {
  const { repo, assets, copies, merges, demo } = await setup();
  const { id } = demo.project;
  const nobody = { keyHash: null, isOwner: false };
  for (const who of [OTHER, nobody, OWNER]) {
    expect(await repo.state(who, id)).toEqual({ ...demo, project: { ...demo.project, mine: false } });
    const tries = [
      repo.checkout(who, id, { branch: "main" }), repo.createBranch(who, id, "x", demo.commits[0]!.id, true), repo.archiveBranch(who, id, "main"),
      repo.restoreBranch(who, id, "main"), repo.renameProject(who, id, "Mine now"), merges.start(who, id, tips(demo).main!),
      repo.commitImage(who, id, demo.commits[0]!.assetId, { message: "x", author: "x", branch: "main", expectedTip: tips(demo).main!, createBranch: false }),
      assets.begin(who, id, { id: "0".repeat(64), mime: "image/png", width: 1, height: 1, bytes: 9, thumbBytes: 9 }), assets.finish(who, id, demo.commits[0]!.assetId),
      copies.moveStart(who, { id, name: "x" }), copies.moveFinish(who, id, "x", { head: demo.head, branches: [], commits: [], sessions: [] }),
    ];
    for (const result of await Promise.allSettled(tries)) expect(result).toMatchObject({ status: "rejected", reason: { code: "read_only" } });
  }
  await expect(assets.deleteProject(OTHER, id)).rejects.toMatchObject({ code: "read_only" });
  await expect(repo.setHidden(OTHER, id, true)).rejects.toMatchObject({ code: "owner_only" });
  await expect(repo.setHidden(ME, id, true)).rejects.toMatchObject({ code: "owner_only" });
  await expect(repo.createProject(nobody, "x")).rejects.toMatchObject({ code: "no_key" });
  expect(await repo.state(ME, id)).toEqual(demo);
});

test("the owner can hide a visitor's project; its creator still sees it", async () => {
  const { repo, demo } = await setup();
  const { id } = demo.project;
  await repo.setHidden(OWNER, id, true);
  await expect(repo.state(OTHER, id)).rejects.toMatchObject({ code: "not_found" });
  const sees = async (who: typeof ME) => (await repo.projects(who)).projects.some((p) => p.id === id);
  expect([await sees(OTHER), await sees(ME), await sees(OWNER)]).toEqual([false, true, true]);
  await repo.setHidden(OWNER, id, false);
  expect(await sees(OTHER)).toBe(true);
});

test("a project is renamed, and deleted with its images", async () => {
  const { repo, assets, images, demo, sample, db } = await setup();
  const { id } = demo.project;
  expect((await repo.renameProject(ME, id, " Vase ")).project.name).toBe("Vase");
  await expect(repo.renameProject(ME, id, " ")).rejects.toMatchObject({ code: "bad_project_name" });
  await assets.deleteProject(ME, id);
  await expect(repo.state(ME, id)).rejects.toMatchObject({ code: "not_found" });
  expect(await images.read(`${id}/${demo.commits[0]!.assetId}`)).toBeNull();
  const left = await db.transaction((tx) => tx.query("select count(*)::int as n from commits where project_id = $1", [id]));
  expect(left[0]!.n).toBe(0);
  expect((await repo.state(ME, sample.id)).commits).toHaveLength(5);
  expect(await images.read(`${sample.id}/${demo.commits[0]!.assetId}`)).toBeTruthy();
});

test("the first commit of an empty project is a root and keeps its author", async () => {
  const store = await openStore();
  const empty = await store.repo.createProject(ME, "Fresh");
  expect(empty.head).toEqual({ branch: "main", commitId: null });
  const { id } = empty.project;
  const assetId = await upload(store, ME, id);
  const target = { message: "First", branch: "main", expectedTip: null, createBranch: false };
  await expect(store.repo.commitImage(ME, id, assetId, { ...target, author: "  " })).rejects.toMatchObject({ code: "author_required" });
  const { state } = await store.repo.commitImage(ME, id, assetId, { ...target, author: " 송미 " });
  expect(state.commits[0]).toMatchObject({ parents: [], author: "송미", byOwner: false });
  expect(state.head.commitId).toBe(state.commits[0]!.id);
});

test("a commit moves only its branch and leaves history unchanged", async () => {
  const { demo, commit } = await setup();
  const { commitId, state } = await commit({ branch: "form-study", expectedTip: tips(demo)["form-study"]! });
  expect(tips(state)).toEqual({ ...tips(demo), "form-study": commitId });
  expect(state.commits.at(-1)!.parents).toEqual([tips(demo)["form-study"]]);
  expect(state.commits.slice(0, 5)).toEqual(demo.commits);
});

test("checkout changes HEAD only, and a detached HEAD commits to a new branch", async () => {
  const { repo, demo, commit } = await setup();
  const { id } = demo.project;
  const middle = demo.commits[1]!.id;
  expect((await repo.checkout(ME, id, { branch: "main" })).head).toEqual({ branch: "main", commitId: tips(demo).main });
  expect(await repo.checkout(ME, id, { commitId: middle })).toEqual({ ...demo, head: { branch: null, commitId: middle } });
  const { commitId, state } = await commit({ branch: "from-middle", expectedTip: middle, createBranch: true });
  expect(state.head).toEqual({ branch: "from-middle", commitId });
  expect(tips(state)).toEqual({ ...tips(demo), "from-middle": commitId });
});

test("of two tabs committing to the same tip, one is rejected and changes nothing", async () => {
  const { repo, demo, commit } = await setup();
  const target = { branch: "main", expectedTip: tips(demo).main! };
  const results = await Promise.allSettled([commit(target, "1"), commit(target, "2")]);
  expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.code).toBe("branch_moved");
  expect((await repo.state(ME, demo.project.id)).commits).toHaveLength(6);
});

test("bad branch names are rejected", async () => {
  const { repo, demo } = await setup();
  for (const name of ["", " ", "-x", "한글", "a b", "x".repeat(41), "x?", "MAIN"]) {
    await expect(repo.createBranch(ME, demo.project.id, name, demo.commits[0]!.id, true), name).rejects.toThrow();
  }
  expect(await repo.state(ME, demo.project.id)).toEqual(demo);
});

test("archiving hides a branch and its own commits, and restoring brings back the same state", async () => {
  const { repo, demo } = await setup();
  const { id } = demo.project;
  const state = await repo.archiveBranch(ME, id, "material-study");
  expect(state.archived).toEqual([{ name: "material-study", commitId: tips(demo)["material-study"] }]);
  expect(Object.keys(tips(state)).sort()).toEqual(["form-study", "main"]);
  expect(state.commits.map((c) => c.message)).toEqual(["Initial loop concept", "Explore a taller silhouette", "Refine asymmetry and silhouette"]);
  expect((await repo.state(ME, id, true)).commits).toEqual(demo.commits);
  expect(await repo.restoreBranch(ME, id, "material-study")).toEqual(demo);
});

test("commits that another branch or a detached HEAD leads to stay listed", async () => {
  const { repo, demo } = await setup();
  const { id } = demo.project;
  expect((await repo.archiveBranch(ME, id, "main")).commits).toEqual(demo.commits); // an ancestor of the others
  await repo.checkout(ME, id, { commitId: tips(demo)["material-study"]! });
  expect((await repo.archiveBranch(ME, id, "material-study")).commits).toHaveLength(5);
  expect((await repo.checkout(ME, id, { branch: "form-study" })).commits).toHaveLength(3);
});

test("HEAD cannot be archived, and an archived branch cannot be used until restored", async () => {
  const { repo, demo, commit } = await setup();
  const { id } = demo.project;
  await expect(repo.archiveBranch(ME, id, "form-study")).rejects.toMatchObject({ code: "branch_checked_out" });
  await expect(repo.archiveBranch(ME, id, "nope")).rejects.toMatchObject({ code: "not_found" });
  const archived = await repo.archiveBranch(ME, id, "main");
  await expect(repo.checkout(ME, id, { branch: "main" })).rejects.toMatchObject({ code: "not_found" });
  await expect(commit({ branch: "main", expectedTip: tips(demo).main! })).rejects.toMatchObject({ code: "not_found" });
  await expect(repo.createBranch(ME, id, "Main", demo.commits[0]!.id, false)).rejects.toThrow("main 브랜치가 이미 보관함에");
  expect(await repo.state(ME, id)).toEqual(archived);
});

test("an unrelated image starts a new branch without a parent", async () => {
  const { commit } = await setup();
  const { commitId, state } = await commit({ branch: "lamp", expectedTip: null, createBranch: true }, "lamp");
  expect(state.commits.at(-1)).toMatchObject({ id: commitId, parents: [] });
  expect(state.head).toEqual({ branch: "lamp", commitId });
  await expect(commit({ branch: "lamp", expectedTip: null, createBranch: true }, "mushroom")).rejects.toMatchObject({ code: "branch_exists" });
});

test("commits and images of another project are not reachable", async () => {
  const store = await setup();
  const { repo, demo } = store;
  const other = (await repo.createProject(ME, "Other")).project.id;
  const foreign = demo.commits[0]!;
  await expect(repo.checkout(ME, other, { commitId: foreign.id })).rejects.toThrow("찾을 수 없습니다: 버전");
  const target = { message: "x", author: "x", branch: "x", createBranch: true };
  await expect(repo.commitImage(ME, other, foreign.assetId, { ...target, expectedTip: null })).rejects.toThrow("찾을 수 없습니다: 이미지");
  const assetId = await upload(store, ME, other);
  await expect(repo.commitImage(ME, other, assetId, { ...target, expectedTip: foreign.id })).rejects.toThrow("찾을 수 없습니다: 버전");
});

test("the database itself refuses to rewrite history or break references", async () => {
  const { db, demo, repo, sample } = await setup();
  const { id } = demo.project;
  const root = demo.commits[0]!.id;
  const foreign = (await repo.state(ME, sample.id)).commits[0]!.id;
  const commit = "insert into commits (id, project_id, seq, message, author, by_owner, asset_id, parent_a, parent_b, created_at) values";
  const asset = demo.commits[0]!.assetId;
  for (const [text, reason] of [
    [`update commits set message = 'x' where id = '${root}'`, "never changed"],
    [`delete from commits where id = '${tips(demo).main}'`, "never changed"],
    [`${commit} ('a', '${id}', 90, 'x', 'x', false, '${asset}', 'missing', null, now())`, "foreign key"],
    [`${commit} ('a', '${id}', 90, 'x', 'x', false, '${asset}', '${foreign}', null, now())`, "foreign key"],
    [`${commit} ('a', '${id}', 90, 'x', 'x', false, '${asset}', null, '${root}', now())`, "check constraint"],
    [`${commit} ('a', '${id}', 90, 'x', 'x', false, '${"0".repeat(64)}', null, null, now())`, "foreign key"],
    [`update branches set commit_id = '${foreign}' where project_id = '${id}'`, "foreign key"],
    [`update projects set head_commit = '${root}' where id = '${id}'`, "check constraint"],
  ] as const) {
    await expect(db.transaction((tx) => tx.query(text)), text).rejects.toThrow(reason);
  }
  expect(await repo.state(ME, id)).toEqual(demo);
  const open = await db.transaction((tx) => tx.query("select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity"));
  expect(open, "Supabase's public API must not see any table").toEqual([]);
  expect(readFileSync("server/store/schema.sql", "utf8")).not.toMatch(/create policy/i);
});
