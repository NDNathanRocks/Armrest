import { useEffect, useRef, useState, type RefObject } from "react";
import type { PointerAction } from "../protocol";
import { arrowKeys } from "../utils/arrowKeys";
import { TouchpadGesture, type PointerEmit } from "../utils/gestures";
import { tap } from "../utils/haptics";
import { Icon } from "./Icon";
import { Switch } from "./Switch";

interface Props {
  onPointer: (e: PointerEmit) => void;
  disabled: boolean;
  /**
   * full: the home screen, under the player. fill: as tall as its column (landscape). strip: the
   * short pad above the keyboard in Type mode (no header or buttons: Type mode has its own toolbar).
   */
  variant?: "full" | "fill" | "strip";
  /** Type mode: touching the pad must not take focus from this field, or the keyboard closes. */
  keepFocus?: RefObject<HTMLElement | null>;
  /** Show the keyboard button in the header: enter Type mode. */
  onType?: () => void;
  /** A slow link to the PC (cloud relay round trip), shown so lag is not blamed on the pad. */
  linkNote?: string | null;
}

/** Cursor speed choices; acceleration is on for all of them (slow finger = precise). */
export const PAD_SPEEDS = { slow: 1.1, normal: 1.6, fast: 2.4 } as const;
export type PadSpeed = keyof typeof PAD_SPEEDS;
const SPEED_KEY = "cj.touchpad.speed";
const HINT_KEY = "cj.touchpad.hinted";
const HOLD_KEY = "cj.touchpad.hold";

function loadHoldToDrag(): boolean {
  try {
    return localStorage.getItem(HOLD_KEY) !== "0";
  } catch {
    return true;
  }
}

function saveHoldToDrag(on: boolean): void {
  try {
    localStorage.setItem(HOLD_KEY, on ? "1" : "0");
  } catch {
    /* private mode: lasts until the page closes */
  }
}

function hintDone(): boolean {
  try {
    return localStorage.getItem(HINT_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberHintDone(): void {
  try {
    localStorage.setItem(HINT_KEY, "1");
  } catch {
    /* private mode: shown again next time */
  }
}

/** Scroll buttons: one notch on the tap, then while held, one notch every REPEAT_MS after a pause. */
export const SCROLL_HOLD_DELAY_MS = 350;
export const SCROLL_REPEAT_MS = 140;

export function loadPadSpeed(): PadSpeed {
  try {
    const saved = localStorage.getItem(SPEED_KEY);
    if (saved && saved in PAD_SPEEDS) return saved as PadSpeed;
  } catch {
    /* blocked storage */
  }
  return "normal";
}

function savePadSpeed(speed: PadSpeed): void {
  try {
    localStorage.setItem(SPEED_KEY, speed);
  } catch {
    /* private mode: lasts until the page closes */
  }
}

/** A relative-motion touchpad for the PC cursor. The page itself must never scroll under it. */
export function TouchPad({ onPointer, disabled, variant = "full", keepFocus, onType, linkNote }: Props) {
  const gesture = useRef<TouchpadGesture | null>(null);
  const emit = useRef(onPointer);
  const pad = useRef<HTMLDivElement | null>(null);
  const glowSpot = useRef<HTMLElement | null>(null);
  const [speed, setSpeed] = useState<PadSpeed>(loadPadSpeed);
  const [holdToDrag, setHoldToDrag] = useState(loadHoldToDrag);
  const [dragging, setDragging] = useState(false);
  // the how-to line goes once the cursor has moved: they know how it works now
  const [hinted, setHinted] = useState(hintDone);
  const hintedRef = useRef(hinted);
  useEffect(() => {
    emit.current = onPointer;
  });
  useEffect(() => {
    gesture.current = new TouchpadGesture({
      speed: PAD_SPEEDS[speed],
      accel: 1,
      holdToDrag,
      emit: (e) => {
        if (e.action === "drag_start" || e.action === "drag_end") setDragging(e.action === "drag_start");
        if (e.action === "click" || e.action === "right_click" || e.action === "drag_start") tap(8);
        if (!hintedRef.current && (e.dx || e.dy)) {
          hintedRef.current = true;
          rememberHintDone();
          setHinted(true);
        }
        emit.current(e);
      },
    });
    return () => gesture.current?.cancel();
  }, [speed, holdToDrag]);

  // A lift nobody told us about (the phone locked, a call, another app) must not leave the TV's
  // mouse button down.
  useEffect(() => {
    const letGo = () => {
      gesture.current?.cancel();
      if (pad.current) pad.current.dataset.touching = "";
    };
    if (disabled) letGo();
    window.addEventListener("blur", letGo);
    window.addEventListener("pagehide", letGo);
    document.addEventListener("visibilitychange", letGo);
    return () => {
      window.removeEventListener("blur", letGo);
      window.removeEventListener("pagehide", letGo);
      document.removeEventListener("visibilitychange", letGo);
    };
  }, [disabled]);

  // iOS moves focus (and drops the keyboard) on touchstart, before any pointer handler can stop
  // it. A native, non-passive listener can: preventDefault there cancels the focus change and the
  // emulated mouse events, while pointer events (the gestures) still arrive.
  useEffect(() => {
    const el = pad.current;
    if (!el || !keepFocus) return;
    const hold = (e: TouchEvent) => e.preventDefault();
    el.addEventListener("touchstart", hold, { passive: false });
    return () => el.removeEventListener("touchstart", hold);
  }, [keepFocus]);

  const click = (action: PointerAction) => () => {
    tap(8);
    onPointer({ action });
  };
  const button = "press keycap min-h-11 min-w-0 flex-1 gap-1.5 rounded-key px-1 text-sm font-medium leading-tight @max-xs:text-xs @max-xs:[&_svg]:hidden";
  const strip = variant === "strip";
  const fill = variant === "fill";
  const padSize = strip ? "" : fill ? "min-h-40 flex-1" : "h-[min(16rem,36vh)] min-h-48 md:h-auto md:max-h-[min(40rem,64vh)] md:min-h-80 md:flex-1";
  // the soft glow under the finger: set on the element directly, so moving never re-renders
  const glow = (e: { clientX: number; clientY: number }, on?: boolean) => {
    const el = pad.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    if (glowSpot.current) glowSpot.current.style.transform = `translate(${e.clientX - box.left}px, ${e.clientY - box.top}px)`;
    if (on !== undefined) el.dataset.touching = on ? "1" : "";
  };

  return (
    <section aria-label="Touchpad" className={fill ? "@container flex h-full min-h-0 flex-col gap-2.5" : strip ? "" : "space-y-2.5 md:flex md:h-full md:flex-col md:gap-2.5 md:space-y-0"}>
      {!strip && (
      <div className="flex flex-wrap items-center justify-end gap-2">
        <h2 className="mr-auto heading @max-sm:sr-only">Touchpad</h2>
        {onType && (
          <button
            type="button"
            disabled={disabled}
            onClick={onType}
            aria-label="Type with the keyboard"
            className="press keycap ml-auto min-h-11 min-w-11"
          >
            <Icon name="keyboard" size={18} />
          </button>
        )}
        <div role="radiogroup" aria-label="Cursor speed" onKeyDown={arrowKeys} className="well flex rounded-bed p-1 text-sm">
          {(Object.keys(PAD_SPEEDS) as PadSpeed[]).map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={speed === s}
              tabIndex={speed === s ? 0 : -1}
              onClick={() => {
                setSpeed(s);
                savePadSpeed(s);
              }}
              className={`min-h-11 min-w-11 rounded-key px-2.5 font-semibold capitalize transition-colors ${speed === s ? "bg-key text-fg shadow-key" : "text-muted"}`}
            >
              {s}
            </button>
          ))}
        </div>
      </div>
      )}
      <div
        ref={pad}
        role="application"
        aria-label="Touchpad area: drag to move the cursor, tap to click, two fingers to scroll"
        data-testid="touchpad"
        className={`pad-surface relative touch-none select-none overflow-hidden shadow-key rounded-card ${padSize} ${disabled ? "opacity-40" : ""}`}
        style={strip ? { height: "calc(var(--vvh, 100vh) * 0.35)" } : undefined}
        onPointerDown={(e) => {
          if (keepFocus) {
            e.preventDefault(); // keep the keyboard up while the pad is used
            const field = keepFocus.current;
            if (field && document.activeElement !== field) field.focus({ preventScroll: true });
          }
          if (disabled) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          glow(e, true);
          // the first finger on the screen: any other we still count has lifted unseen
          if (e.isPrimary && gesture.current?.busy) gesture.current.cancel();
          gesture.current?.down(e.pointerId, e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.isPrimary) glow(e);
          gesture.current?.move(e.pointerId, e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          if (e.isPrimary) glow(e, false);
          gesture.current?.up(e.pointerId);
        }}
        onPointerCancel={(e) => {
          glow(e, false);
          gesture.current?.cancel();
        }}
        onLostPointerCapture={(e) => gesture.current?.up(e.pointerId)}
        onContextMenu={(e) => e.preventDefault()}
      >
        <i ref={glowSpot} className="pad-glow" aria-hidden />
        {!hinted && (
          <p className="pointer-events-none absolute inset-0 flex items-center justify-center px-6 text-center text-sm leading-relaxed">
            <span className="flex max-w-md flex-wrap justify-center gap-x-4 rounded-key bg-key px-4 py-2">
              {["Drag to move", "Tap to click", "Two fingers to scroll or right-click", ...(holdToDrag ? ["Hold, then drag to select"] : [])].map((how) => (
                <span key={how} className="whitespace-nowrap text-fg-2">
                  {how}
                </span>
              ))}
            </span>
          </p>
        )}
        {dragging && (
          <p className="pointer-events-none absolute inset-x-0 top-3 text-center text-xs font-semibold text-fg-2" role="status">
            Dragging. Lift your finger to let go.
          </p>
        )}
        {linkNote && (
          <p className="pointer-events-none absolute inset-x-0 bottom-2 px-4 text-center text-xs text-warn" role="status">
            {linkNote}
          </p>
        )}
      </div>
      {!strip && (
      <div className="flex gap-3">
        <ScrollButton direction={-1} disabled={disabled} onPointer={onPointer} className={button} />
        <ScrollButton direction={1} disabled={disabled} onPointer={onPointer} className={button} />
        <button type="button" disabled={disabled} onClick={click("right_click")} className={button}>
          <Icon name="rightClick" size={16} /> Right click
        </button>
      </div>
      )}
      {variant === "full" && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-fg-2" aria-hidden>
            Press and hold to drag
          </span>
          <Switch
            label="Press and hold to drag"
            checked={holdToDrag}
            disabled={false}
            onChange={(on) => {
              setHoldToDrag(on);
              saveHoldToDrag(on);
            }}
          />
        </div>
      )}
    </section>
  );
}

/**
 * Scroll up / down. A tap scrolls one notch; holding the button keeps scrolling slowly, so a long
 * page can be read without tapping a hundred times. Timers stop on release, leave or cancel.
 */
function ScrollButton({
  direction,
  disabled,
  onPointer,
  className,
}: {
  direction: -1 | 1;
  disabled: boolean;
  onPointer: (e: PointerEmit) => void;
  className: string;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(onPointer);
  useEffect(() => {
    latest.current = onPointer;
  });
  const stop = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  useEffect(() => {
    if (disabled) stop(); // the connection went while it was held
  }, [disabled]);
  const start = () => {
    if (disabled) return;
    stop();
    latest.current({ scroll: direction });
    const repeat = () => {
      latest.current({ scroll: direction });
      timer.current = setTimeout(repeat, SCROLL_REPEAT_MS);
    };
    timer.current = setTimeout(repeat, SCROLL_HOLD_DELAY_MS);
  };
  const label = direction < 0 ? "Scroll up" : "Scroll down";
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      title="Hold to keep scrolling"
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !e.repeat) start();
      }}
      onKeyUp={stop}
      onContextMenu={(e) => e.preventDefault()}
      style={{ touchAction: "none", WebkitUserSelect: "none", userSelect: "none" }}
      className={className}
    >
      <Icon name={direction < 0 ? "up" : "down"} size={16} />
      {direction < 0 ? "Scroll up" : "Scroll down"}
    </button>
  );
}
