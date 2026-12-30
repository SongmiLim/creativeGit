// The sample projects of the first screen. Used by scripts/setup.ts and the local database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Assets } from "./assets.js";
import type { Copies, Sample, SampleImage } from "./copies.js";
import type { Repository, Visitor } from "./repository.js";

const OWNER: Visitor = { keyHash: null, isOwner: true };

function jpegSize(data: Uint8Array): { width: number; height: number } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let at = 2; at < data.length; at += 2 + view.getUint16(at + 2)) {
    const marker = data[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xc3) return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
  }
  throw new Error("Not a JPEG file");
}

/**
 * Adds the samples the owner does not have yet, by name. Returns the names added. A sample left half
 * finished by an interrupted run is removed and added again.
 */
export async function installSamples({ repo, copies, assets }: { repo: Repository; copies: Copies; assets: Assets }, { root = process.cwd(), only }: { root?: string; only?: string } = {}): Promise<string[]> {
  const samples = JSON.parse(readFileSync(join(root, "samples/projects.json"), "utf8")) as (Sample & { folder: string; was?: string })[];
  const mine = (await repo.projects(OWNER)).projects.filter((p) => p.mine);
  for (const { name, was } of samples) { // renamed since it was added
    const old = mine.find((p) => p.name === was);
    if (old && !mine.some((p) => p.name === name)) old.name = (await repo.renameProject(OWNER, old.id, name)).project.name;
  }
  const present = new Set(mine.map((p) => p.name));
  const added = samples.filter((s) => !present.has(s.name) && (!only || s.name === only));
  for (const { folder, was: _, ...sample } of added) {
    for (const id of await repo.unfinished(OWNER, sample.name)) await assets.deleteProject(OWNER, id);
    await copies.install(OWNER, sample, (image): SampleImage => {
      const data = new Uint8Array(readFileSync(join(root, "samples", folder, `${image}.jpg`)));
      return { data, ...jpegSize(data) };
    });
  }
  return added.map((s) => s.name);
}
