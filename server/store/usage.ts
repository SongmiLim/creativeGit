import type { Database } from "./db.js";

/** How many attempts since 00:00 UTC, when the free AI allowance starts again, were made with a model. */
export const usesToday = (db: Database) => async (model: string): Promise<number> => {
  const [row] = await db.transaction((tx) =>
    tx.query("select count(*)::int as uses from attempts where model = $1 and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'", [model]));
  return row!.uses;
};
