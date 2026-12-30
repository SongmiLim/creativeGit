// A complete store without any account, for `npm run dev` and the tests: Postgres compiled to run
// inside Node (PGlite), and image files in memory or in a folder. Never part of the deployed site.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Database } from "./db.js";
import type { ImageStore } from "./images.js";

/** `folder` keeps the data between runs; without it everything stays in memory. */
export async function localDatabase(folder?: string): Promise<Database> {
  if (folder) mkdirSync(folder, { recursive: true });
  const pg = await PGlite.create(folder ? join(folder, "db") : undefined);
  const { rows } = await pg.query<{ found: boolean }>("select to_regclass('public.creators') is not null as found");
  if (!rows[0]!.found) await pg.exec(readFileSync("server/store/schema.sql", "utf8"));
  return {
    transaction: (work) => pg.transaction((tx) => work({ query: async (text, params = []) => (await tx.query(text, params)).rows as any[] })),
    script: async (text) => void (await pg.transaction((tx) => tx.exec(text))),
    close: () => pg.close(),
  };
}

const PREFIX = "/api/local-images";

export type LocalImages = ImageStore & { serve(request: Request): Promise<Response> };

/** Stands in for Supabase Storage, with the same steps: PUT to an upload address, then a public GET. */
export function localImages(folder?: string): LocalImages {
  const memory = new Map<string, Uint8Array>();
  const file = (path: string) => join(folder!, "images", path);
  const put = (path: string, data: Uint8Array) => {
    if (!folder) return void memory.set(path, data);
    mkdirSync(dirname(file(path)), { recursive: true });
    writeFileSync(file(path), data);
  };
  const get = (path: string) => (folder ? (existsSync(file(path)) ? new Uint8Array(readFileSync(file(path))) : null) : (memory.get(path) ?? null));
  return {
    publicBase: PREFIX,
    uploadUrl: async (path) => `${PREFIX}/${path}`,
    read: async (path) => get(path),
    write: async (path, data) => put(path, data),
    copy: async (from, to) => put(to, get(from)!),
    remove: async (paths) => paths.forEach((path) => (folder ? rmSync(file(path), { force: true }) : memory.delete(path))),
    async serve(request) {
      const path = new URL(request.url).pathname.slice(PREFIX.length + 1);
      if (!/^(incoming\/)?[0-9a-f]{32}\/[0-9a-f]{64}(-thumb)?$/.test(path)) return new Response(null, { status: 404 });
      if (request.method === "PUT") {
        if (!path.startsWith("incoming/")) return new Response(null, { status: 403 });
        put(path, new Uint8Array(await request.arrayBuffer()));
        return Response.json({});
      }
      const data = get(path);
      return data ? new Response(new Uint8Array(data)) : new Response(null, { status: 404 });
    },
  };
}
