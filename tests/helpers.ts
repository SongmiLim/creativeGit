import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import type { Decoder } from "../src/store/assets";
import { Database, newId } from "../src/store/db";
import type { LoadImage } from "../src/store/demo";
import { seedDemo } from "../src/store/demo";
import type { EngineClient } from "../src/store/engineClient";
import { Merges } from "../src/store/merges";
import { Repository } from "../src/store/repository";
import type { RepoState } from "../src/types";
import { createHandlers } from "../server/handlers";

/** A PNG header with the given size. Enough for code that never looks at pixels. */
export function pngBytes(width = 64, height = 64, salt = "") {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return new Uint8Array(Buffer.concat([head, Buffer.from(salt)]));
}
export const png = (salt = "") => new Blob([pngBytes(64, 64, salt)], { type: "image/png" });

/** Stands in for the canvas. "broken" in the data makes decoding fail. */
export const fakeDecode: Decoder = async (blob) => {
  if ((await blob.text()).includes("broken")) throw new Error("cannot decode");
  return { width: 64, height: 64, close() {}, toBlob: async () => new Blob([pngBytes()]) };
};
export const loadDemo: LoadImage = async (name) => new Blob([readFileSync(`public/demo/${name}.jpg`)]);
export const tips = (state: RepoState) => Object.fromEntries(state.branches.map((b) => [b.name, b.commitId]));

/** The real server handlers, called without a network. */
export function directEngine(handlers = createHandlers({ env: {}, mockDelayMs: 0 })): EngineClient {
  const call = async (handler: (r: Request) => Promise<Response>, body?: FormData) => {
    const response = await handler(new Request("http://localhost/api", body && { method: "POST", body }));
    const data: any = await response.json();
    if (!response.ok) throw new Error(data.message);
    return data;
  };
  const form = ({ images, ...fields }: Parameters<EngineClient["merge"]>[0]) => {
    const body = new FormData();
    body.append("request", JSON.stringify({ ...fields, images }));
    images.forEach((image, i) => body.append(`image_${i}`, image.png));
    return body;
  };
  return {
    status: () => call(handlers.status),
    async merge(input) {
      const { image, ...rest } = await call(handlers.merge, form(input));
      return { ...rest, image: new Blob([Buffer.from(image, "base64")]) };
    },
    evaluate: (input) => call(handlers.evaluate, form(input)),
  };
}

export async function setup(engine: EngineClient = directEngine()) {
  const name = newId();
  const db = await Database.open(name);
  const repo = new Repository(db, fakeDecode);
  const demo = await repo.state((await seedDemo(db, fakeDecode, loadDemo))!);
  return { name, db, repo, demo, merges: new Merges(db, fakeDecode, engine) };
}
