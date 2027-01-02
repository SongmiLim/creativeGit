// What each judge has said so far about the image being checked in this tab. Only for the wait:
// the finished answers are kept with the attempt.
import { useSyncExternalStore } from "react";
import type { JudgeReport } from "../../server/handlers";

let current: Record<string, JudgeReport[]> = {}; // by attempt
const NONE: JudgeReport[] = [];
const listeners = new Set<() => void>();
const change = (next: typeof current) => {
  current = next;
  for (const listener of listeners) listener();
};

export const judging = {
  add: (attemptId: string, report: JudgeReport) => change({ ...current, [attemptId]: [...(current[attemptId] ?? []), report] }),
  clear: (attemptId: string) => {
    const { [attemptId]: _, ...rest } = current;
    change(rest);
  },
};

export const useJudging = (attemptId: string | undefined): JudgeReport[] =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, () => (attemptId && current[attemptId]) || NONE);
