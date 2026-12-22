import { useCallback, useEffect, useRef, useState } from "react";

/** Text that saves itself shortly after typing stops, and when the screen or page closes. */
export function useDraft(initial: string, save: (value: string) => Promise<unknown>, onError: (error: unknown) => void) {
  const [value, setValue] = useState(initial);
  const state = useRef({ value: initial, saved: initial, timer: 0, queue: Promise.resolve() });
  const latest = useRef({ save, onError });
  latest.current = { save, onError };

  /** Resolves once the server has the current text. Rejects if saving failed. */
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
    s.timer = window.setTimeout(() => flush().catch(latest.current.onError), 500);
  };

  useEffect(() => {
    const onHide = () => void flush().catch(() => {});
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      flush().catch(latest.current.onError);
    };
  }, [flush]);

  return { value, change, flush };
}
