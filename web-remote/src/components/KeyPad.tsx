import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Modifier } from "../protocol";
import { tap } from "../utils/haptics";
import { Icon, type IconName } from "./Icon";

interface Props {
  onKey: (key: string, mods?: Modifier[]) => void;
  disabled: boolean;
  /** The user's own buttons ("My buttons"): the drawer's first view when given. */
  mine?: ReactNode;
}

const MODS: readonly { mod: Modifier; label: string }[] = [
  { mod: "ctrl", label: "Ctrl" },
  { mod: "alt", label: "Alt" },
  { mod: "shift", label: "Shift" },
];

/** The strip under the pad: the page-moving keys, small, in keyboard order. */
const STRIP: readonly { key: string; label: string }[] = [
  { key: "home", label: "Home" },
  { key: "pageup", label: "PgUp" },
  { key: "pagedown", label: "PgDn" },
  { key: "end", label: "End" },
  { key: "delete", label: "Del" },
];

/** F1-F12. F11 is the browser's own full screen: it hides the tab strip that fullscreen can leave. */
const FUNCTION_KEYS = Array.from({ length: 12 }, (_, i) => ({ key: `f${i + 1}`, label: `F${i + 1}` }));

interface Shortcut {
  label: string;
  key: string;
  mods: Modifier[];
  icon: IconName;
  group: "Page" | "Tabs" | "View";
}

/** One-tap chords for the browser on the TV. alt+left is "Back". */
export const SHORTCUTS: readonly Shortcut[] = [
  { label: "Back", key: "left", mods: ["alt"], icon: "back", group: "Page" },
  { label: "Forward", key: "right", mods: ["alt"], icon: "forward", group: "Page" },
  { label: "Reload", key: "r", mods: ["ctrl"], icon: "reload", group: "Page" },
  { label: "Address bar", key: "l", mods: ["ctrl"], icon: "search", group: "Page" },
  { label: "New tab", key: "t", mods: ["ctrl"], icon: "plus", group: "Tabs" },
  { label: "Close tab", key: "w", mods: ["ctrl"], icon: "close", group: "Tabs" },
  { label: "Prev tab", key: "tab", mods: ["ctrl", "shift"], icon: "tabLeft", group: "Tabs" },
  { label: "Next tab", key: "tab", mods: ["ctrl"], icon: "tabRight", group: "Tabs" },
  { label: "Zoom in", key: "=", mods: ["ctrl"], icon: "zoomIn", group: "View" },
  { label: "Zoom out", key: "-", mods: ["ctrl"], icon: "zoomOut", group: "View" },
  { label: "Reset zoom", key: "0", mods: ["ctrl"], icon: "zoomReset", group: "View" },
  { label: "Fullscreen (F11)", key: "f11", mods: [], icon: "fullscreen", group: "View" },
  { label: "Switch window", key: "tab", mods: ["alt"], icon: "windows", group: "View" },
];

type Drawer = "mine" | "browser" | "fkeys";
const DRAWER_KEY = "cj.keys.drawer";

function loadDrawer(hasMine: boolean): Drawer {
  try {
    const saved = localStorage.getItem(DRAWER_KEY);
    if (saved === "browser" || saved === "fkeys" || (saved === "mine" && hasMine)) return saved;
  } catch {
    /* blocked storage */
  }
  return hasMine ? "mine" : "browser";
}

/** Holding a key repeats it, like a real keyboard: after this pause, every REPEAT_MS. */
export const KEY_HOLD_DELAY_MS = 420;
export const KEY_REPEAT_MS = 90;

/**
 * A key that sends on click (so the keyboard and screen readers work as usual) and, when
 * `repeat` is set, keeps sending while held. The click that ends a hold is swallowed, so a held
 * key never sends one extra.
 */
function Key({
  label,
  onPress,
  disabled,
  repeat = false,
  className,
  children,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
  repeat?: boolean;
  className: string;
  children: ReactNode;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeated = useRef(false);
  const latest = useRef(onPress);
  useEffect(() => {
    latest.current = onPress;
  });
  const stop = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  useEffect(() => {
    if (disabled) stop(); // the connection went while it was held
  }, [disabled]);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      onPointerDown={
        repeat
          ? () => {
              repeated.current = false;
              stop();
              const again = () => {
                repeated.current = true;
                latest.current();
                timer.current = setTimeout(again, KEY_REPEAT_MS);
              };
              timer.current = setTimeout(again, KEY_HOLD_DELAY_MS);
            }
          : undefined
      }
      onPointerUp={repeat ? stop : undefined}
      onPointerLeave={repeat ? stop : undefined}
      onPointerCancel={repeat ? stop : undefined}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (repeated.current) {
          repeated.current = false; // the hold already sent it
          return;
        }
        tap(8);
        onPress();
      }}
      className={className}
    >
      {children}
    </button>
  );
}

/**
 * The Keys tab: a remote-style pad for moving around (arrows round Enter, the editing keys in its
 * corners, the page keys beneath), sticky Ctrl/Alt/Shift, and a drawer with one view at a time:
 * your own buttons, the browser's shortcuts, or the F-keys. Typing lives in Type mode.
 */
export function KeyPad({ onKey, disabled, mine }: Props) {
  const [mods, setMods] = useState<Modifier[]>([]);
  const [drawer, setDrawer] = useState<Drawer>(() => loadDrawer(mine !== undefined));
  const view: Drawer = drawer === "mine" && mine === undefined ? "browser" : drawer;

  const toggle = (mod: Modifier) => setMods((m) => (m.includes(mod) ? m.filter((x) => x !== mod) : [...m, mod]));
  /** Latched modifiers apply to the next key only, like a sticky key. */
  const press = (key: string, extra: Modifier[] = []) => {
    onKey(key, [...new Set([...mods, ...extra])]);
    setMods([]);
  };
  // the page must not get shorter under the finger that switches: a low view keeps the height
  const box = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState(0);
  const choose = (next: Drawer) => {
    setRoom(box.current?.offsetHeight ?? 0);
    setDrawer(next);
    try {
      localStorage.setItem(DRAWER_KEY, next);
    } catch {
      /* private mode */
    }
  };

  const arrow = "press-soft absolute inset-0 flex text-fg disabled:opacity-40 active:text-accent";
  const corner = "press keycap absolute flex h-12 w-12 flex-col rounded-key text-xs font-semibold";
  const cap = "press keycap min-h-11 rounded-key text-sm font-medium";
  const tile = "keycap press flex aspect-square flex-col items-center justify-center gap-1 rounded-bed px-0.5 text-center text-xs font-medium leading-tight";
  const latched = mods.length > 0;

  const views: readonly (readonly [Drawer, string])[] = [
    ...(mine !== undefined ? ([["mine", "My buttons"]] as const) : []),
    ["browser", "Browser"],
    ["fkeys", "F-keys"],
  ];

  return (
    <section aria-label="Keyboard" className="@container">
      {/* side by side only where this column has the room (not next to the touchpad on a phone) */}
      <div className="grid grid-cols-1 gap-4 @xl:grid-cols-2 @xl:items-start">
      <div className="card-surface rise relative rounded-card px-4 pb-4 pt-5">
        <div className="relative mx-auto aspect-square w-[min(15.5rem,76%)]">
          {/* the ring: four arrow wedges round a big Enter */}
          <div className="absolute inset-0 rounded-full bg-key shadow-key" aria-hidden />
          <div role="group" aria-label="Arrow keys" className="absolute inset-0 overflow-hidden rounded-full">
            <Key label="Key up" repeat disabled={disabled} onPress={() => press("up")} className={`${arrow} wedge wedge-up items-start justify-center pt-[8%]`}>
              <Icon name="up" size={26} />
            </Key>
            <Key label="Key down" repeat disabled={disabled} onPress={() => press("down")} className={`${arrow} wedge wedge-down items-end justify-center pb-[8%]`}>
              <Icon name="down" size={26} />
            </Key>
            <Key label="Key left" repeat disabled={disabled} onPress={() => press("left")} className={`${arrow} wedge wedge-left items-center justify-start pl-[8%]`}>
              <Icon name="back" size={26} />
            </Key>
            <Key label="Key right" repeat disabled={disabled} onPress={() => press("right")} className={`${arrow} wedge wedge-right items-center justify-end pr-[8%]`}>
              <Icon name="forward" size={26} />
            </Key>
          </div>
          <Key
            label="Key enter"
            disabled={disabled}
            onPress={() => press("enter")}
            className="press keycap keycap-lit absolute inset-[30%] flex-col gap-0.5 rounded-full"
          >
            <Icon name="enter" size={22} />
            <span className="text-xs font-bold tracking-wide">Enter</span>
          </Key>
        </div>

        {/* the editing keys in the card's corners, where thumbs land */}
        <Key label="Key esc" disabled={disabled} onPress={() => press("esc")} className={`${corner} left-3 top-3`}>
          Esc
        </Key>
        <Key label="Key backspace" repeat disabled={disabled} onPress={() => press("backspace")} className={`${corner} right-3 top-3`}>
          <Icon name="backspace" size={20} />
        </Key>
        <Key label="Key tab" disabled={disabled} onPress={() => press("tab")} className={`${corner} bottom-[4.25rem] left-3`}>
          <Icon name="tabKey" size={18} />
          Tab
        </Key>
        <Key label="Key space" disabled={disabled} onPress={() => press("space")} className={`${corner} bottom-[4.25rem] right-3`}>
          <span className="mb-1 mt-1 block h-1 w-6 rounded-full border-x-2 border-b-2 border-current" aria-hidden />
          Space
        </Key>

        <div role="group" aria-label="Page keys" className="mt-4 grid grid-cols-5 gap-1.5">
          {STRIP.map((k) => (
            <Key key={k.key} label={`${k.label}, key ${k.key}`} disabled={disabled} onPress={() => press(k.key)} className={`${cap} text-xs`}>
              {k.label}
            </Key>
          ))}
        </div>
      </div>

      <div className="min-w-0 space-y-4">
      <div className="space-y-2">
        <div role="group" aria-label="Modifiers" className="flex items-center gap-2">
          {MODS.map(({ mod, label }) => (
            <button
              key={mod}
              type="button"
              disabled={disabled}
              aria-pressed={mods.includes(mod)}
              onClick={() => toggle(mod)}
              className={`press keycap min-h-11 flex-1 text-sm font-semibold ${mods.includes(mod) ? "keycap-lit" : ""}`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="min-h-4 px-1 text-center text-xs text-muted" aria-live="polite">
          {latched ? (
            <span className="text-accent">
              {mods.map((m) => MODS.find((x) => x.mod === m)?.label).join(" + ")} + the next key you press
            </span>
          ) : (
            "Tap Ctrl, Alt or Shift, then a key: they hold for one key."
          )}
        </p>
      </div>

      <div className="space-y-3">
        <div role="group" aria-label="Show" className={`well grid gap-1 rounded-bed p-1 ${views.length === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
          {views.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              onClick={() => choose(id)}
              className={`min-h-11 rounded-key text-sm font-semibold transition-colors ${view === id ? "bg-key text-fg shadow-key" : "text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div ref={box} style={{ minHeight: room }}>
        <div key={view} className="fade">
          {view === "mine" && mine}

          {view === "browser" && (
            <div role="group" aria-label="Browser shortcuts" className="space-y-3">
              {(["Page", "Tabs", "View"] as const).map((group) => (
                <div key={group}>
                  <h3 className="mb-1.5 px-1 heading">{group}</h3>
                  <div className="grid grid-cols-4 gap-2 min-[360px]:grid-cols-5">
                    {SHORTCUTS.filter((s) => s.group === group).map((s) => (
                      <Key key={s.label} label={s.label} disabled={disabled} onPress={() => press(s.key, s.mods)} className={tile}>
                        <Icon name={s.icon} size={20} />
                        <span className="line-clamp-2">{s.label.replace(" (F11)", "")}</span>
                      </Key>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {view === "fkeys" && (
            <div className="space-y-2">
              <div role="group" aria-label="Function keys" className="grid grid-cols-6 gap-1.5">
                {FUNCTION_KEYS.map((k) => (
                  <Key key={k.key} label={`Key ${k.key}`} disabled={disabled} onPress={() => press(k.key)} className={cap}>
                    {k.label}
                  </Key>
                ))}
              </div>
              <p className="px-1 text-center text-xs text-muted">F5 reloads the page · F11 fills the screen with the browser</p>
            </div>
          )}
        </div>
        </div>
      </div>
      </div>
      </div>
    </section>
  );
}
