import { useEffect, useRef } from "react";
import { GitTerm } from "./ui";

export type MenuItem = { label: string; git?: string; onSelect: () => void; disabled?: boolean };

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus();
    const onPointer = (event: PointerEvent) => !ref.current?.contains(event.target as Node) && onClose();
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("resize", onClose);
      if (document.activeElement === document.body) previous?.focus();
    };
  }, [onClose]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      onClose();
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:enabled")];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    }
  };

  const style = {
    left: Math.max(4, Math.min(x, window.innerWidth - 240)),
    top: Math.max(4, Math.min(y, window.innerHeight - 40 * items.length - 16)),
  };
  return (
    <div ref={ref} className="menu" role="menu" style={style} onKeyDown={onKeyDown}>
      {items.map((item) => (
        <button key={item.label + item.git} role="menuitem" disabled={item.disabled} onClick={() => { onClose(); item.onSelect(); }}>
          {item.label}{item.git && <GitTerm>{item.git}</GitTerm>}
        </button>
      ))}
    </div>
  );
}
