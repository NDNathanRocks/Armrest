import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

export interface SliderState {
  /** 0..1 position of the thumb. */
  fraction: number;
  dragging: boolean;
}

interface Props {
  label: string;
  value: number;
  max: number;
  /** Keyboard / screen-reader step. */
  step?: number;
  disabled?: boolean;
  /** Text read out for the value, e.g. "45 percent" or "1:20 of 3:45". */
  valueText?: string;
  /** While dragging (and for each key press). */
  onChange: (value: number) => void;
  /** Once, when the finger lifts or a key press settles. */
  onCommit: (value: number) => void;
  className?: string;
  children?: (state: SliderState) => ReactNode;
}

/** A finger never comes down quite still. */
const SLOP_PX = 6;

/**
 * A touch slider that works anywhere on the bar (like iOS Control Centre): press, drag, release.
 * Pointer capture keeps the drag alive when the finger leaves the bar. A finger that lands here on
 * its way up or down the page scrolls it and changes nothing: only a sideways move, or a tap, does.
 * It is also a real ARIA slider for keyboards and screen readers.
 */
export function Slider({ label, value, max, step = 1, disabled, valueText, onChange, onCommit, className = "", children }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setShown] = useState<number | null>(null);
  /** The same, at once: a flick's moves and its end can all arrive before React has drawn any. */
  const dragging = useRef(false);
  const setDrag = (v: number | null) => {
    dragging.current = v !== null;
    setShown(v);
  };
  /** Where a finger came down that has not yet shown what it wants. */
  const landed = useRef<{ x: number; y: number } | null>(null);
  const shown = drag ?? value;
  const fraction = max > 0 ? Math.max(0, Math.min(1, shown / max)) : 0;

  const fromPointer = (e: PointerEvent): number => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return shown;
    return Math.max(0, Math.min(max, ((e.clientX - rect.left) / rect.width) * max));
  };
  const move = (e: PointerEvent) => {
    const v = fromPointer(e);
    setDrag(v);
    onChange(v);
  };
  const release = (e: PointerEvent) => {
    const tapped = landed.current !== null;
    landed.current = null;
    if (!dragging.current && !tapped) return;
    const v = fromPointer(e);
    setDrag(null);
    onCommit(v);
  };
  const nudge = (e: KeyboardEvent) => {
    const big = Math.max(step, max / 10);
    const delta = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: big, PageDown: -big }[e.key];
    let next: number | null = null;
    if (delta !== undefined) next = shown + delta;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = max;
    if (next === null) return;
    e.preventDefault();
    const v = Math.max(0, Math.min(max, next));
    onChange(v);
    onCommit(v);
  };

  return (
    <div
      ref={track}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(shown)}
      aria-valuetext={valueText}
      aria-disabled={disabled || undefined}
      data-dragging={drag !== null || undefined}
      className={`touch-pan-y select-none outline-none focus-visible:ring-2 focus-visible:ring-accent ${disabled ? "pointer-events-none opacity-40" : ""} ${className}`}
      onPointerDown={(e) => {
        if (disabled) return;
        if (e.pointerType === "touch") {
          landed.current = { x: e.clientX, y: e.clientY };
          return;
        }
        e.currentTarget.setPointerCapture?.(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => {
        const start = landed.current;
        if (start) {
          const across = Math.abs(e.clientX - start.x);
          const along = Math.abs(e.clientY - start.y);
          if (Math.max(across, along) < SLOP_PX) return;
          landed.current = null;
          if (along > across) return; // on its way past
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } else if (!dragging.current) return;
        move(e);
      }}
      onPointerUp={release}
      onPointerCancel={() => {
        landed.current = null;
        setDrag(null); // the page took the finger to scroll
      }}
      onKeyDown={nudge}
    >
      {children?.({ fraction, dragging: drag !== null })}
    </div>
  );
}
