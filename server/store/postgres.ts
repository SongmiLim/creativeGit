// The real database: Supabase Postgres through its transaction pooler (port 6543).
import postgres from "postgres";
import type { Database } from "./db.js";

export function postgresDatabase(address: string, ssl: "require" | false = "require"): Database {
  const url = new URL(address);
  url.search = ""; // hosting tools append options that Postgres itself does not know
  // The pooler does not support prepared statements. One connection per server instance is enough.
  const sql = postgres(url.toString(), { prepare: false, max: 1, ssl, idle_timeout: 20, connect_timeout: 10, onnotice: () => {} });
  return {
    transaction: (work) => sql.begin((tx) => work({ query: async (text, params = []) => [...(await tx.unsafe(text, params as any[]))] })) as Promise<any>,
    script: async (text) => void (await sql.begin((tx) => tx.unsafe(text))),
    close: () => sql.end(),
  };
}
