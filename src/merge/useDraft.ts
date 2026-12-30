import { useCallback, useEffect, useRef, useState } from "react";

const PAUSE = 400; // ms without typing before a save

/** Text that saves itself: after a short pause, and at once when the screen or the page closes. */
export function useDraft(initial: string, save: (value: string) => Promise<unknown>, onError: (error: unknown) => void) {
  const [value, setValue] = useState(initial);
  const state = useRef({ value: initial, saved: initial, queue: Promise.resolve(), timer: 0 });
  const latest = useRef({ save, onError });
  latest.current = { save, onError };

  /** Resolves once the current text is stored. Rejects if saving failed. */
  const flush = useCallback(() => {
    const s = state.current;
    clearTimeout(s.timer);
    // One save at a time, so an older text can never overwrite a newer one.
    const run = s.queue.then(async () => {
      if (s.value === s.saved) return;
      const text = s.value;
      await latest.current.save(text);
      s.saved = text;
    });
    s.queue = run.catch(() => {});
    return run;
  }, []);

  const change = (text: string) => {
    const s = state.current;
    setValue(text);
    s.value = text;
    clearTimeout(s.timer);
    s.timer = window.setTimeout(() => flush().catch(latest.current.onError), PAUSE);
  };

  useEffect(() => {
    const save = () => void flush().catch(() => {});
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      flush().catch(latest.current.onError);
    };
  }, [flush]);

  return { value, change, flush };
}
