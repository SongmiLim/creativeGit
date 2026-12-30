import { useEffect, useState } from "react";

const DELAY = 350;

/** Shows the `data-tip` of whatever the mouse rests on or the keyboard reaches. One for the whole page. */
export function Tooltip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; above: boolean } | null>(null);
  useEffect(() => {
    let timer = 0;
    let current: Element | null = null;
    const hide = () => {
      clearTimeout(timer);
      current = null;
      setTip(null);
    };
    const show = (event: Event) => {
      const target = event.target instanceof Element ? event.target.closest("[data-tip]") : null;
      if (target === current) return;
      hide();
      if (!target || (event instanceof PointerEvent && event.pointerType !== "mouse")) return;
      if (event.type === "focusin" && !target.matches(":focus-visible")) return;
      current = target;
      timer = window.setTimeout(() => {
        const text = target.getAttribute("data-tip");
        if (!text || !target.isConnected) return;
        const { left, right, top, bottom } = target.getBoundingClientRect();
        const above = bottom > innerHeight - 90;
        setTip({ text, x: Math.max(130, Math.min((left + right) / 2, innerWidth - 130)), y: above ? top - 8 : bottom + 8, above });
      }, DELAY);
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && hide();
    document.addEventListener("pointerover", show);
    document.addEventListener("focusin", show);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", show);
      document.removeEventListener("focusin", show);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return tip && <div className={`tip ${tip.above ? "above" : ""}`} role="tooltip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>;
}
