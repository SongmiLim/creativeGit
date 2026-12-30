// Creates the tables that are missing. Existing ones are never changed.
import { readFileSync } from "node:fs";
import type { Database } from "./db.js";

const PARTS = [["creators", "schema.sql"], ["rubrics", "schema-rubrics.sql"], ["common_rubrics", "schema-common.sql"], ["criteria_records", "schema-records.sql"]] as const; // a table of each file, in order

/** Returns the files that were run. */
export async function installSchema(db: Database): Promise<string[]> {
  const added: string[] = [];
  for (const [table, file] of PARTS) {
    const [row] = await db.transaction((tx) => tx.query("select to_regclass($1) is not null as found", [`public.${table}`]));
    if (row!.found) continue;
    await db.script(readFileSync(`server/store/${file}`, "utf8"));
    added.push(file);
  }
  return added;
}
