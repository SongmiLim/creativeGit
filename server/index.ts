import { createHandlers } from "./handlers.js";
import { createStore, storeUnavailable } from "./store/handler.js";
import { supabaseImages } from "./store/images.js";
import { postgresDatabase } from "./store/postgres.js";
import { usesToday } from "./store/usage.js";

const { DATABASE_URL, SUPABASE_URL, SUPABASE_SECRET_KEY, OWNER_KEY } = process.env;
const db = DATABASE_URL ? postgresDatabase(DATABASE_URL) : null;
export const handlers = createHandlers({ usesToday: db ? usesToday(db) : undefined });
export const store =
  db && SUPABASE_URL && SUPABASE_SECRET_KEY
    ? createStore({ db, images: supabaseImages(SUPABASE_URL, SUPABASE_SECRET_KEY), ownerKey: OWNER_KEY }).handle
    : storeUnavailable;

/** Reads the project list once, so the database counts as used. Changes nothing and tells callers nothing. */
export async function keepAwake(): Promise<Response> {
  const answer = await store(new Request("http://localhost/api/store", { method: "POST", body: JSON.stringify({ call: "projects", args: {} }) }));
  return Response.json({ ok: answer.ok }, { status: answer.status, headers: { "Cache-Control": "no-store" } });
}
