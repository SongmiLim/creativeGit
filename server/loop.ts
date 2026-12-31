// Decides, from an AI check, whether an image is good enough to show or is made once more.
// Pure functions without I/O, shared by the server, which decides, and the screens, which explain.
import type { LoopSpec } from "./config.js";
import type { Evaluation } from "./types.js";

export const MAX_SCORE = 2; // 2 = yes, 1 = partly, 0 = no. No score: could not be judged, so it does not count
const MAX_NOTES = 8;

export type Grade = { percent: number; failed: string[]; passed: boolean }; // failed: "hard" criteria that scored 0
/** Null: nothing was scored, so there is nothing to decide on. */
export function grade({ rows, criteria = [] }: Evaluation, { passPercent }: Pick<LoopSpec, "passPercent">): Grade | null {
  const scored = rows.filter((row) => row.score !== undefined);
  if (!scored.length) return null;
  const percent = Math.round((scored.reduce((sum, row) => sum + row.score!, 0) / (scored.length * MAX_SCORE)) * 100);
  const failed = scored.filter((row) => row.score === 0 && criteria.find((c) => c.id === row.criterionId)?.requirement === "hard").map((row) => row.criterionId);
  return { percent, failed, passed: !failed.length && percent >= passPercent };
}

export type Note = { criterionId: string; text: string };
/** What to tell the image model. Notes from earlier rounds stay, unless the same criterion has a newer one. */
export function notesFrom({ rows }: Evaluation, earlier: Note[]): Note[] {
  const now = rows.filter((row) => row.score !== undefined && row.score < MAX_SCORE && row.suggestedChange)
    .sort((a, b) => a.score! - b.score!).map((row) => ({ criterionId: row.criterionId, text: row.suggestedChange! }));
  const fresh = new Set(now.map((note) => note.criterionId));
  const all = [...now, ...earlier.filter((note) => !fresh.has(note.criterionId))];
  return all.filter((note, i) => all.findIndex((other) => other.text === note.text) === i).slice(0, MAX_NOTES);
}
