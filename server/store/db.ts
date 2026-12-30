// Postgres access. Works with any driver that can run a transaction (see postgres.ts and local.ts).
import { randomUUID } from "node:crypto";
import { ServerError } from "../errors.js";

export type Row = Record<string, any>;
export type Tx = { query(text: string, params?: unknown[]): Promise<Row[]> };
export type Database = {
  /** All or nothing: any error undoes every change made by `work`. */
  transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  /** Several statements without parameters, all or nothing. */
  script(text: string): Promise<void>;
  close(): Promise<void>;
};

/** One consistent snapshot. */
export const read = <T>(db: Database, work: (tx: Tx) => Promise<T>) =>
  db.transaction(async (tx) => {
    await tx.query("set transaction isolation level repeatable read, read only");
    return work(tx);
  });

/** A request that breaks a rule. The message is shown to the user. */
export const refuse = (code: string, message: string, status = 409) => new ServerError(status, code, message);
export const notFound = (what: string) => refuse("not_found", `찾을 수 없습니다: ${what}`, 404);
export const now = () => new Date().toISOString();
export const newId = () => randomUUID().replaceAll("-", "");

// Rows use snake_case in the database and camelCase here. Column names always come from code,
// never from a request; values always travel as parameters.
const JSON_COLUMNS = new Set(["usedFeedbackIds", "inputAssetIds", "config", "parameters", "plan", "evaluation", "feedback", "criteria", "feedbackIds", "groups", "items", "decisions", "body"]);
const column = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const field = (name: string) => name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
const slot = (name: string, position: number) => `$${position}${JSON_COLUMNS.has(name) ? "::text::jsonb" : ""}`;
const encode = (name: string, value: unknown) =>
  value === undefined || value === null ? null : JSON_COLUMNS.has(name) ? JSON.stringify(value) : value;

function decode(row: Row): any {
  return Object.fromEntries(
    Object.entries(row).map(([name, value]) => [
      field(name),
      value instanceof Date ? value.toISOString() : name === "seed" && value !== null ? Number(value) : value,
    ]),
  );
}

/** Rows whose columns equal `where`. `tail` is trusted SQL such as "order by seq". */
export async function find<T = Row>(tx: Tx, table: string, where: Row, tail = ""): Promise<T[]> {
  const names = Object.keys(where);
  const conditions = names.map((name, i) => `${column(name)} = $${i + 1}`).join(" and ");
  return (await tx.query(`select * from ${table} where ${conditions || "true"} ${tail}`, Object.values(where))).map(decode);
}

export async function insert(tx: Tx, table: string, row: Row): Promise<void> {
  const names = Object.keys(row);
  await tx.query(
    `insert into ${table} (${names.map(column).join(", ")}) values (${names.map((name, i) => slot(name, i + 1)).join(", ")})`,
    names.map((name) => encode(name, row[name])),
  );
}

export async function update(tx: Tx, table: string, where: Row, changes: Row): Promise<void> {
  const names = Object.keys(changes).filter((name) => changes[name] !== undefined);
  if (!names.length) return;
  const keys = Object.keys(where);
  await tx.query(
    `update ${table} set ${names.map((name, i) => `${column(name)} = ${slot(name, i + 1)}`).join(", ")} where ${keys
      .map((name, i) => `${column(name)} = $${names.length + i + 1}`)
      .join(" and ")}`,
    [...names.map((name) => encode(name, changes[name])), ...Object.values(where)],
  );
}
