// Which criteria this browser has switched on or off. Only a choice for the next generation: what was
// really sent is recorded with each attempt on the server.
import type { Base, Criterion } from "../../server/config";
import { fitsBase } from "../../server/loop";
import type { CriteriaState } from "../types";

const SWITCHES = "creative-git-criteria"; // id -> on; only those that differ from the default
const ASKED = "creative-git-asked"; // feedback whose writer has answered "from now on?"
const load = <T,>(key: string, empty: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? empty;
  } catch {
    return empty;
  }
};

const CHECK = "creative-git-ai-check";
/** Whether an AI looks at each result first and has it made again. On unless switched off. */
export const aiCheck = {
  load: () => load<boolean>(CHECK, true),
  save: (on: boolean) => localStorage.setItem(CHECK, String(on)),
};

export type Switches = Record<string, boolean>;
export const switches = {
  load: () => load<Switches>(SWITCHES, {}),
  save: (value: Switches) => localStorage.setItem(SWITCHES, JSON.stringify(value)),
};
export const asked = {
  has: (id: string) => load<string[]>(ASKED, []).includes(id),
  add: (id: string) => localStorage.setItem(ASKED, JSON.stringify([...load<string[]>(ASKED, []), id].slice(-300))),
};

export const isOn = (c: Pick<Criterion, "id" | "startsOff">, chosen: Switches) => chosen[c.id] ?? !c.startsOff;
/** Common criteria that make sense for this base. */
export const usable = ({ common }: CriteriaState, base: Base) => common.filter((c) => fitsBase(c, base));
export const switchedOn = (state: CriteriaState, chosen: Switches, base: Base) => [...usable(state, base), ...state.personal].filter((c) => isOn(c, chosen)).map((c) => c.id);
