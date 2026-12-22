// Sample project based on the images in the HTML reference.
import { type Decoder, prepareAsset, saveAsset } from "./assets";
import type { Database } from "./db";
import { addBranch, addCommit, addProject, moveBranch, setHead } from "./repository";

export const DEMO_IMAGES = ["initial", "a1", "b1", "a", "b"] as const;
export type LoadImage = (name: (typeof DEMO_IMAGES)[number]) => Promise<Blob>;

export const loadDemoImage: LoadImage = async (name) => {
  const response = await fetch(`/demo/${name}.jpg`);
  if (!response.ok) throw new Error("Could not load the demo images. Check your connection.");
  return response.blob();
};

/** Creates a fresh demo. Earlier demos are hidden, not deleted. Returns null if skipped. */
export async function seedDemo(db: Database, decode: Decoder, load: LoadImage, onlyIfEmpty = false): Promise<string | null> {
  const assets = await Promise.all(DEMO_IMAGES.map(async (name) => prepareAsset(await load(name), decode)));
  return db.write(async (tx) => {
    const projects = await tx.objectStore("projects").getAll();
    if (onlyIfEmpty && projects.length) return null; // another tab was faster
    for (const p of projects) if (p.isDemo && !p.archived) await tx.objectStore("projects").put({ ...p, archived: true });

    const project = await addProject(tx, "Loop Object Study", true);
    const commit = async (name: (typeof DEMO_IMAGES)[number], parents: string[], message: string) =>
      addCommit(tx, project, { assetId: await saveAsset(tx, assets[DEMO_IMAGES.indexOf(name)]!), parents, message });

    const root = await commit("initial", [], "Initial loop concept");
    const tall = await commit("a1", [root], "Explore a taller silhouette");
    const metal = await commit("b1", [root], "Explore polished metal");
    const form = await commit("a", [tall], "Refine asymmetry and silhouette");
    const violet = await commit("b", [metal], "Explore violet lacquer material");
    await moveBranch(tx, project, "main", null, root);
    await addBranch(tx, project, "form-study", form);
    await addBranch(tx, project, "material-study", violet);
    await setHead(tx, project, { branch: "form-study" });
    return project;
  });
}
