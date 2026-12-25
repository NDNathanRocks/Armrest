import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useScrollLock } from "../hooks/useScrollLock";
import { EASE_SHEET } from "../utils/tokens.gen";

interface Props {
  /** The dialog's name for screen readers. */
  label: string;
  title: ReactNode;
  onClose: () => void;
  /** The closing button (default "Done"). `onClick` when it should go back a step instead. */
  close?: { label: string; name?: string; onClick?: () => void };
  /** Beside the title, before the closing button. */
  actions?: ReactNode;
  /** Reading matter that wants the whole screen (the log). */
  tall?: boolean;
  children: ReactNode;
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
/** Let go past this share of the sheet, or flick faster than this (px per ms), and it closes. */
const CLOSE_SHARE = 0.4;
const CLOSE_SPEED = 0.5;
const DRAG_SLOP = 6;

/** Open sheets, the newest last: only that one answers Escape and Tab. */
const open: symbol[] = [];

function calm(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
function wide(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(min-width: 48rem)").matches;
}

/** A lifeless copy of the open sheet, exactly as it is drawn now, on the page in its place. */
function pictureOf(root: HTMLElement, scrim: HTMLElement | null, panel: HTMLElement) {
  const picture = root.cloneNode(true) as HTMLElement;
  picture.inert = true;
  picture.ariaHidden = "true";
  picture.style.pointerEvents = "none";
  for (const name of ["role", "aria-modal", "aria-label"]) picture.removeAttribute(name);
  const [shade, copy] = [...picture.children] as HTMLElement[];
  const from = getComputedStyle(panel);
  Object.assign(copy!.style, { transition: "none", transform: from.transform, opacity: from.opacity });
  if (scrim && shade) Object.assign(shade.style, { transition: "none", opacity: getComputedStyle(scrim).opacity });
  for (const el of picture.querySelectorAll("[id],[data-testid]")) {
    el.removeAttribute("id");
    el.removeAttribute("data-testid");
  }
  for (const el of picture.querySelectorAll(".unfold")) el.setAttribute("data-still", ""); // or it would open once more
  document.body.append(picture);
  copy!.lastElementChild!.scrollTop = panel.lastElementChild!.scrollTop;
  return { picture, scrim: shade, panel: copy! };
}

/**
 * Every sheet in the app. On a phone it rises from the bottom and its header can be dragged down to
 * close it; on a wide screen it is a dialog in the middle. Focus moves in, stays in while it is
 * open, and goes back to the button that opened it.
 *
 * It sits on the page itself, not where it is written: an animated ancestor (the tab panel, the
 * Keys drawer) would otherwise become the "screen" the fixed sheet is placed in.
 */
export function Sheet({ label, title, onClose, close, actions, tall, children }: Props) {
  useScrollLock();
  const root = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const leaving = useRef(false);
  // The parent makes a new onClose on every render: the listeners below must not restart for that,
  // or typing in a sheet loses its field each time the keyboard changes the page's size.
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });

  /**
   * The sheet is gone for the app at once: a picture of it slides away. So a tap during those
   * 220 ms works like any other, also on the button that opens this same sheet again.
   */
  const leave = useRef((speed = 0) => {
    if (leaving.current) return;
    leaving.current = true;
    const panel = sheet.current;
    const done = () => latest.current();
    if (!root.current || !panel || typeof panel.animate !== "function") return done();
    const quiet = calm();
    const height = panel.offsetHeight;
    const at = new DOMMatrix(getComputedStyle(panel).transform).m42;
    // a flick keeps its speed: the rest of the way at that pace, within reason
    const ms = quiet ? 120 : speed > 0 ? Math.max(120, Math.min(240, (height - at) / speed)) : 220;
    const { picture, scrim: shade, panel: copy } = pictureOf(root.current, scrim.current, panel);
    const away = quiet ? { opacity: 0 } : wide() ? { opacity: 0, transform: "scale(0.98)" } : { transform: `translateY(${height}px)` };
    shade?.animate({ opacity: 0 }, { duration: ms, easing: "ease-out", fill: "forwards" });
    const gone = () => picture.remove();
    copy.animate(away, { duration: ms, easing: EASE_SHEET, fill: "forwards" }).finished.then(gone, gone);
    done();
  });

  useEffect(() => {
    const me = Symbol("sheet");
    open.push(me);
    const opener = document.activeElement as HTMLElement | null;
    closeButton.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== me) return;
      if (e.key === "Escape") {
        e.preventDefault();
        leave.current();
        return;
      }
      if (e.key !== "Tab" || !sheet.current) return;
      const items = [...sheet.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      const now = document.activeElement;
      const inside = sheet.current.contains(now);
      if (e.shiftKey ? now === first || !inside : now === last || !inside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      open.splice(open.indexOf(me), 1);
      if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
  }, []);

  // Dragging the header: the sheet is the finger (no easing), written straight to the element.
  const drag = useRef<{ id: number; from: number; y: number; at: number; speed: number; moving: boolean } | null>(null);
  const place = (y: number) => {
    const panel = sheet.current;
    if (!panel) return;
    // upwards there is nothing more to show: it gives a little and resists
    const shift = y < 0 ? y * 0.15 : y;
    panel.style.transform = `translateY(${shift}px)`;
    if (scrim.current) scrim.current.style.opacity = String(Math.max(0, 1 - Math.max(0, y) / panel.offsetHeight));
  };
  const settle = () => {
    for (const el of [sheet.current, scrim.current]) {
      if (!el) continue;
      el.style.transition = "";
      el.style.transform = "";
      el.style.opacity = "";
    }
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || wide() || leaving.current) return;
    drag.current = { id: e.pointerId, from: e.clientY, y: e.clientY, at: e.timeStamp, speed: 0, moving: false };
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moving) {
      if (Math.abs(e.clientY - d.from) < DRAG_SLOP) return;
      d.moving = true;
      d.from = e.clientY;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      for (const el of [sheet.current, scrim.current]) if (el) el.style.transition = "none";
    }
    const ms = e.timeStamp - d.at;
    if (ms > 0) d.speed = 0.7 * ((e.clientY - d.y) / ms) + 0.3 * d.speed;
    d.y = e.clientY;
    d.at = e.timeStamp;
    place(e.clientY - d.from);
  };
  const onUp = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moving) return;
    const travelled = e.clientY - d.from;
    const speed = e.timeStamp - d.at > 80 ? 0 : d.speed; // held still before letting go: not a flick
    if (speed > CLOSE_SPEED || (travelled > (sheet.current?.offsetHeight ?? Infinity) * CLOSE_SHARE && speed > -CLOSE_SPEED)) leave.current(Math.max(speed, 0));
    else settle();
  };
  const onCancel = () => {
    if (drag.current?.moving) settle();
    drag.current = null;
  };

  return createPortal(
    <div ref={root} role="dialog" aria-modal="true" aria-label={label} className="fixed inset-0 z-50 flex flex-col justify-end md:items-center md:justify-center md:p-6">
      <button
        ref={scrim}
        type="button"
        aria-hidden
        tabIndex={-1}
        data-testid="sheet-backdrop"
        className="sheet-scrim absolute inset-0 cursor-default touch-none bg-scrim"
        onClick={() => leave.current()}
      />
      <div
        ref={sheet}
        className={`sheet relative mx-auto flex w-full max-w-md flex-col overflow-hidden rounded-t-sheet bg-canvas shadow-float md:max-w-lg md:rounded-sheet ${
          tall ? "h-[94%] md:h-[80%]" : "max-h-[90%] md:max-h-[86%]"
        }`}
      >
        <header
          className="relative flex flex-none touch-none items-center gap-2 px-4 pb-2 pt-5 md:pt-4"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onCancel}
          data-testid="sheet-handle"
        >
          <span className="absolute left-1/2 top-2 h-1 w-10 -translate-x-1/2 rounded-full bg-muted/60 md:hidden" aria-hidden />
          <h2 className="min-w-0 flex-1 text-xl font-semibold tracking-tight">{title}</h2>
          {actions}
          <button ref={closeButton} type="button" aria-label={close?.name} onClick={close?.onClick ?? (() => leave.current())} className="press keycap min-h-11 px-4 text-sm font-semibold">
            {close?.label ?? "Done"}
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] pt-2 sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
