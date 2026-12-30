import type { KeyboardEvent, PointerEvent } from "react";

// Widths live in CSS variables, so the panels need no state. styles.css keeps them within the
// window; without a stored value it uses its own default.
const KEY = "creative-git-widths";
const root = document.documentElement;
const load = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
};
function apply(panel: string, width: number | null) {
  if (width === null) root.style.removeProperty(`--w-${panel}`);
  else root.style.setProperty(`--w-${panel}`, `${Math.round(width)}px`);
}
function store(panel: string, width: number | null) {
  const { [panel]: _, ...rest } = load();
  localStorage.setItem(KEY, JSON.stringify(width === null ? rest : { ...rest, [panel]: Math.round(width) }));
}
for (const [panel, width] of Object.entries(load())) if (Number.isFinite(width)) apply(panel, width);

type Props = {
  panel: "sidebar" | "detail" | "source" | "review" | "criteria";
  side: "left" | "right"; // where the panel is, seen from this line
  label: string;
};

/** The line between two panels. Drag it, or use the arrow keys; a double click brings the default back. */
export function Resizer({ panel, side, label }: Props) {
  const neighbour = (line: HTMLElement) => (side === "left" ? line.previousElementSibling : line.nextElementSibling)!;
  const widthOf = (line: HTMLElement) => neighbour(line).getBoundingClientRect().width;
  const announce = (line: HTMLElement) => line.setAttribute("aria-valuenow", String(Math.round(widthOf(line))));
  /** CSS may allow less than was asked for. What is really shown is stored. */
  const finish = (line: HTMLElement) => {
    const shown = widthOf(line);
    apply(panel, shown);
    store(panel, shown);
    announce(line);
  };

  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault(); // no text selection
    const line = event.currentTarget;
    const from = event.clientX;
    const width = widthOf(line);
    let moved = false;
    line.setPointerCapture(event.pointerId);
    line.classList.add("dragging");
    const move = (e: globalThis.PointerEvent) => {
      moved = true;
      apply(panel, Math.max(0, width + (side === "left" ? e.clientX - from : from - e.clientX)));
    };
    line.addEventListener("pointermove", move);
    line.addEventListener("lostpointercapture", () => {
      line.removeEventListener("pointermove", move);
      line.classList.remove("dragging");
      if (moved) finish(line);
    }, { once: true });
  };
  const press = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const grows = (event.key === "ArrowRight") === (side === "left");
    apply(panel, widthOf(event.currentTarget) + (grows ? 20 : -20));
    finish(event.currentTarget);
  };
  return (
    <div
      className="resizer" role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
      data-tip="끌어서 너비 조절, 두 번 누르면 처음 크기로"
      ref={(line) => { if (line) announce(line); }}
      onPointerDown={drag}
      onKeyDown={press}
      onDoubleClick={(event) => {
        apply(panel, null);
        store(panel, null);
        announce(event.currentTarget);
      }}
    />
  );
}
