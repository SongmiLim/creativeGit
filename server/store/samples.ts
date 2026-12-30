// The sample projects of the first screen. Used by scripts/setup.ts and the local database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

/** Adds the samples the owner does not have yet, by name. Returns the names added. */
export async function installSamples({ repo, copies }: { repo: Repository; copies: Copies }, { root = process.cwd(), only }: { root?: string; only?: string } = {}): Promise<string[]> {
  const samples = JSON.parse(readFileSync(join(root, "samples/projects.json"), "utf8")) as (Sample & { folder: string })[];
  const present = new Set((await repo.projects(OWNER)).projects.filter((p) => p.mine).map((p) => p.name));
  const added = samples.filter((s) => !present.has(s.name) && (!only || s.name === only));
  for (const { folder, ...sample } of added) {
    await copies.install(OWNER, sample, (image): SampleImage => {
      const data = new Uint8Array(readFileSync(join(root, "samples", folder, `${image}.jpg`)));
      return { data, ...jpegSize(data) };
    });
  }
  return added.map((s) => s.name);
}
