import { useCallback, useEffect, useRef, useState } from "react";

/** Text that saves itself while typing. Local writes are cheap, so there is no delay to lose text in. */
export function useDraft(initial: string, save: (value: string) => Promise<unknown>, onError: (error: unknown) => void) {
  const [value, setValue] = useState(initial);
  const state = useRef({ value: initial, saved: initial, queue: Promise.resolve() });
  const latest = useRef({ save, onError });
  latest.current = { save, onError };

  /** Resolves once the current text is stored. Rejects if saving failed. */
  const flush = useCallback(() => {
    const s = state.current;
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
    flush().catch(latest.current.onError);
  };

  // The last save may still be on its way when the screen closes.
  useEffect(() => () => void flush().catch(latest.current.onError), [flush]);

  return { value, change, flush };
}
