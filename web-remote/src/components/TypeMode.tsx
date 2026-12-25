import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Modifier } from "../protocol";
import type { PointerEmit } from "../utils/gestures";
import { tap } from "../utils/haptics";
import { Icon } from "./Icon";
import { TouchPad } from "./TouchPad";
import { TypeBox } from "./TypeBox";

interface Props {
  disabled: boolean;
  /** The hidden field the phone keyboard types into; App focuses it inside the tap that opens this. */
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onKey: (key: string, mods?: Modifier[]) => void;
  onText: (text: string) => void;
  onPointer: (e: PointerEmit) => void;
  onDone: () => void;
  linkNote?: string | null;
}

/** How much of what was typed the echo line keeps. */
export const ECHO_CHARS = 30;
const BACKSPACE_HOLD_MS = 350;
const BACKSPACE_REPEAT_MS = 80;
const SWIPE_DOWN_PX = 50;

const MODIFIERS: readonly Modifier[] = ["ctrl", "alt", "shift"];

/** The echo after a key: Backspace eats a character, Enter shows as a return mark. */
export function echoAfterKey(echo: string, key: string): string {
  if (key === "backspace") return Array.from(echo).slice(0, -1).join("");
  if (key === "enter") return (echo + "⏎").slice(-ECHO_CHARS);
  return echo;
}

/**
 * Type mode: the phone keyboard, a strip of touchpad right above it and a row of the keys a
 * phone keyboard lacks. The field being typed into is hidden (the words show on the TV), so a
 * short echo shows what was sent. Ctrl / Alt / Shift are sticky: tap one, then a key or letter.
 */
export function TypeMode({ disabled, inputRef, onKey, onText, onPointer, onDone, linkNote }: Props) {
  const [echo, setEcho] = useState("");
  const [mods, setMods] = useState<Modifier[]>([]);
  const panel = useRef<HTMLDivElement | null>(null);

  const keepFocus = () => {
    const field = inputRef.current;
    if (field && document.activeElement !== field) field.focus({ preventScroll: true });
  };

  const sendKey = (key: string) => {
    onKey(key, mods.length ? mods : []);
    if (mods.length) setMods([]);
    setEcho((e) => echoAfterKey(e, key));
  };
  const sendText = (text: string) => {
    if (mods.length && Array.from(text).length === 1) {
      onKey(text.toLowerCase(), mods); // Ctrl + c: a shortcut, not a letter
      setMods([]);
      return;
    }
    onText(text);
    setEcho((e) => (e + text).slice(-ECHO_CHARS));
  };

  // iOS: a touch anywhere on the panel must not move focus off the hidden field (the keyboard
  // would close). Buttons act on pointerdown, so cancelling the touch's default costs nothing.
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const hold = (e: TouchEvent) => e.preventDefault();
    el.addEventListener("touchstart", hold, { passive: false });
    return () => el.removeEventListener("touchstart", hold);
  }, []);

  // swipe down on the handle row to finish
  const swipeFrom = useRef<number | null>(null);

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label="Type mode"
      className="fixed inset-x-0 z-50 rounded-t-card bg-surface shadow-float"
      style={{ bottom: "var(--kb, 0px)" }}
    >
      <div className="mx-auto max-w-md space-y-2 px-3 pb-2 pt-1.5">
        <div
          className="flex touch-none items-center gap-2"
          onPointerDown={(e) => {
            swipeFrom.current = e.clientY;
          }}
          onPointerUp={(e) => {
            if (swipeFrom.current !== null && e.clientY - swipeFrom.current > SWIPE_DOWN_PX) onDone();
            swipeFrom.current = null;
          }}
          onPointerCancel={() => (swipeFrom.current = null)}
        >
          <span aria-hidden className="mx-auto mb-1 mt-0.5 block h-1 w-10 rounded-full bg-line" />
        </div>
        <p className="flex min-h-6 items-center gap-2 px-1 text-sm" aria-live="polite" data-testid="echo">
          <span className="text-muted">Sent</span>
          <span className="min-w-0 flex-1 truncate text-fg">{echo || <span className="text-muted">nothing yet</span>}</span>
        </p>
        <div className="grid grid-cols-7 gap-1.5" role="toolbar" aria-label="Keys">
          <KeyButton label="Esc" disabled={disabled} onPress={() => sendKey("esc")} refocus={keepFocus} />
          <KeyButton label="Tab" disabled={disabled} onPress={() => sendKey("tab")} refocus={keepFocus} />
          <KeyButton label={<Icon name="back" size={20} />} aria="Left" disabled={disabled} onPress={() => sendKey("left")} refocus={keepFocus} />
          <KeyButton label={<Icon name="up" size={20} />} aria="Up" disabled={disabled} onPress={() => sendKey("up")} refocus={keepFocus} />
          <KeyButton label={<Icon name="down" size={20} />} aria="Down" disabled={disabled} onPress={() => sendKey("down")} refocus={keepFocus} />
          <KeyButton label={<Icon name="forward" size={20} />} aria="Right" disabled={disabled} onPress={() => sendKey("right")} refocus={keepFocus} />
          <KeyButton label={<Icon name="backspace" size={20} />} aria="Backspace (hold to repeat)" disabled={disabled} onPress={() => sendKey("backspace")} refocus={keepFocus} repeat />
          {MODIFIERS.map((m) => (
            <KeyButton
              key={m}
              label={m === "ctrl" ? "Ctrl" : m === "alt" ? "Alt" : "Shift"}
              pressed={mods.includes(m)}
              disabled={disabled}
              onPress={() => setMods((now) => (now.includes(m) ? now.filter((x) => x !== m) : [...now, m]))}
              refocus={keepFocus}
            />
          ))}
          <button
            type="button"
            // on pointerdown like the keys: the panel cancels touchstart, so iOS sends no click
            onPointerDown={(e) => {
              e.preventDefault();
              onDone();
            }}
            onClick={(e) => {
              if (e.detail === 0) onDone();
            }}
            className="press col-span-4 min-h-11 rounded-key bg-accent shadow-key text-sm font-bold text-ink"
          >
            Done
          </button>
        </div>
        <TouchPad variant="strip" disabled={disabled} onPointer={onPointer} keepFocus={inputRef} linkNote={linkNote} />
      </div>
      <TypeBox hidden inputRef={inputRef} disabled={disabled} onKey={(k) => sendKey(k)} onText={sendText} />
    </div>
  );
}

/**
 * A toolbar key that acts on pointerdown and never takes focus, so the keyboard stays up.
 * Enter/Space from a hardware keyboard (a click with no pointer) works too.
 */
function KeyButton({
  label,
  aria,
  pressed,
  disabled,
  repeat,
  onPress,
  refocus,
}: {
  label: ReactNode;
  aria?: string;
  pressed?: boolean;
  disabled: boolean;
  repeat?: boolean;
  onPress: () => void;
  refocus: () => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(onPress);
  useEffect(() => {
    latest.current = onPress;
  });
  const stop = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={aria}
      aria-pressed={pressed}
      onPointerDown={(e) => {
        e.preventDefault(); // no focus change
        if (disabled) return;
        tap(8);
        latest.current();
        refocus();
        if (repeat) {
          stop();
          const again = () => {
            latest.current();
            timer.current = setTimeout(again, BACKSPACE_REPEAT_MS);
          };
          timer.current = setTimeout(again, BACKSPACE_HOLD_MS);
        }
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onClick={(e) => {
        if (e.detail === 0) latest.current(); // keyboard activation; pointer presses already acted
      }}
      onContextMenu={(e) => e.preventDefault()}
      style={{ touchAction: "none", WebkitUserSelect: "none", userSelect: "none" }}
      className={`press keycap min-h-11 text-sm font-semibold ${pressed ? "keycap-lit" : ""}`}
    >
      {label}
    </button>
  );
}
