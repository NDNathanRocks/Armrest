import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Abilities } from "../utils/capabilities";
import type { Modifier } from "../protocol";
import {
  FAV_GROUPS,
  LIBRARY,
  MAX_CUSTOM,
  MAX_SLOTS,
  MAX_ROWS,
  MOD_LABEL,
  NAMED_KEYS,
  ROW,
  SLOTS,
  addRow,
  append,
  assign,
  blockedReason,
  dropSlot,
  removeRow,
  comboLabel,
  favSupported,
  findFav,
  loadCustomKeys,
  makeCustomKey,
  makeCustomSay,
  saveCustomKeys,
  swap,
  type CustomButton,
  type Fav,
} from "../utils/favorites";
import { tap } from "../utils/haptics";
import { Icon } from "./Icon";

interface Props {
  slots: readonly (string | null)[];
  /** False: nothing can be sent (not connected). */
  connected: boolean;
  /** Keys need the PC's remote-input setting on. */
  keysAllowed: boolean;
  /** The PC app version: buttons it is too old for are hidden or greyed. */
  abilities: Abilities;
  onSend: (fav: Fav) => void;
  onChange: (slots: (string | null)[]) => void;
  /** The heading: "Favourites" on the Remote tab, "My buttons" on the Keys tab. */
  title?: string;
  /** The grid grows: an add tile follows the last slot and removing a button takes its slot away. */
  growable?: boolean;
  /** The grid grows by whole rows: Edit offers "Add a row" and "Remove the last row". */
  rows?: boolean;
  /** Something around the grid already names it (the Keys drawer): keep the heading for screen readers only. */
  quietTitle?: boolean;
}

const LONG_PRESS_MS = 550;
/** How far a finger moves before a press in Edit becomes a drag (a smaller move is still a tap). */
const DRAG_PX = 8;

interface Drag {
  from: number;
  pointer: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  moving: boolean;
  over: number | null;
}

/** The grid's columns: five buttons a row, four on a very narrow phone. */
export const GRID_COLS = "grid grid-cols-4 gap-2 min-[360px]:grid-cols-5";

/**
 * Rows of buttons the user fills from the library. Long-press or Edit to change them; in Edit, drag
 * a button onto another (or onto a gap) to swap them, or tap it for Move earlier / later. The Remote
 * tab's grid starts with two rows and grows by a row at a time; a growable grid (the Keys tab)
 * takes a button at a time.
 */
export function Favorites({ slots, connected, keysAllowed, abilities, onSend, onChange, title = "Favourites", growable = false, rows = false, quietTitle = false }: Props) {
  const [editing, setEditing] = useState(false);
  // the slot being filled; `slots.length` on a growable grid means "a new slot at the end"
  const [picking, setPicking] = useState<number | null>(null);
  const adding = growable && picking === slots.length;
  const [custom, setCustom] = useState<CustomButton[]>(loadCustomKeys);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const tiles = useRef<(HTMLButtonElement | null)[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dropped = useRef(false); // the click that ends a drag must not open the picker

  /** The slot under the finger, by the tiles' places on screen (the dragged one excluded). */
  const slotAt = (x: number, y: number, from: number): number | null => {
    for (let i = 0; i < slots.length; i++) {
      const el = tiles.current[i];
      if (i === from || !el) continue;
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return i;
    }
    return null;
  };
  const dragStart = (i: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!e.isPrimary) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ from: i, pointer: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moving: false, over: null });
  };
  const dragMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    const moving = drag.moving || Math.hypot(dx, dy) > DRAG_PX;
    if (!moving) return;
    const over = slotAt(e.clientX, e.clientY, drag.from);
    if (over !== drag.over) tap(8);
    setDrag({ ...drag, dx, dy, moving, over });
  };
  const dragEnd = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    if (drag.moving) {
      dropped.current = true;
      if (drag.over !== null) {
        onChange(swap(slots, drag.from, drag.over));
        tap(15);
      }
    }
    setDrag(null);
  };

  const startHold = () => {
    held.current = false;
    hold.current = setTimeout(() => {
      held.current = true;
      tap(25);
      setEditing(true);
    }, LONG_PRESS_MS);
  };
  const stopHold = () => {
    if (hold.current) clearTimeout(hold.current);
    hold.current = null;
  };
  useEffect(() => stopHold, []);

  const usable = (fav: Fav) => connected && favSupported(fav, abilities) && (fav.send.kind !== "key" || keysAllowed);
  const changeCustom = (next: CustomButton[]) => {
    setCustom(next);
    saveCustomKeys(next);
  };

  return (
    <section aria-label={title} className="space-y-2.5">
      <div className={`flex items-center px-1 ${quietTitle ? "-mt-1 justify-end" : "justify-between"}`}>
        <h2 className={quietTitle ? "sr-only" : "text-xs font-semibold uppercase tracking-widest text-muted"}>{title}</h2>
        <button
          type="button"
          onClick={() => {
            setEditing((e) => !e);
            setPicking(null);
            setDrag(null);
          }}
          aria-pressed={editing}
          className="press flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold text-accent"
        >
          <Icon name={editing ? "check" : "pencil"} size={14} />
          {editing ? "Done" : "Edit"}
        </button>
      </div>

      {editing && <p className="-mt-1 px-1 text-xs text-muted">Drag a button onto another to swap them. Tap one to change or move it.</p>}

      <div className={GRID_COLS}>
        {slots.map((_, i) => {
          const fav = findFav(slots[i] ?? null, custom);
          const tile = "glass-btn press relative flex aspect-square flex-col items-center justify-center gap-1 rounded-[18px] px-0.5 text-center text-[10.5px] font-medium leading-tight";
          if (!fav) {
            return (
              <button
                key={i}
                ref={(el) => {
                  tiles.current[i] = el;
                }}
                type="button"
                onClick={() => {
                  setEditing(true);
                  setPicking(i);
                }}
                aria-label={`Add a favourite to slot ${i + 1}`}
                className={`${tile} !bg-transparent !shadow-none !text-zinc-500 !border-dashed !border-white/15 ${editing ? "" : "opacity-50"} ${drag?.over === i ? "scale-90 !border-accent !text-accent !opacity-100 transition-[scale]" : ""}`}
              >
                <Icon name="plus" size={18} />
              </button>
            );
          }
          const lifted = drag?.from === i && drag.moving;
          return (
            <button
              key={i}
              ref={(el) => {
                tiles.current[i] = el;
              }}
              type="button"
              disabled={!editing && !usable(fav)}
              aria-label={editing ? `Change ${fav.label}` : fav.label}
              onPointerDown={editing ? dragStart(i) : startHold}
              onPointerMove={editing ? dragMove : undefined}
              onPointerUp={editing ? dragEnd : stopHold}
              onPointerLeave={editing ? undefined : stopHold}
              onPointerCancel={editing ? () => setDrag(null) : stopHold}
              onContextMenu={(e) => e.preventDefault()}
              onClick={() => {
                if (held.current) {
                  held.current = false;
                  return;
                }
                if (dropped.current) {
                  dropped.current = false;
                  return;
                }
                if (editing) setPicking(i);
                else {
                  tap();
                  onSend(fav);
                }
              }}
              style={{
                animationDelay: `${(i % ROW) * 35 + Math.floor(i / ROW) * 70}ms`,
                // in Edit a finger drags the button instead of scrolling the page
                touchAction: editing ? "none" : undefined,
                // animations hold `transform`, so they stop while the button follows the finger
                ...(lifted ? { animation: "none", transform: `translate(${drag.dx}px, ${drag.dy}px) scale(1.08)`, zIndex: 20 } : {}),
              }}
              className={`${tile} rise ${editing ? "jiggle" : ""} ${lifted ? "!shadow-xl" : ""} ${drag?.over === i ? "scale-90 !ring-2 !ring-accent transition-[scale]" : ""}`}
            >
              {fav.icon ? <Icon name={fav.icon} size={20} /> : <span className="text-sm font-bold">{fav.label}</span>}
              {fav.icon && <span className="line-clamp-2 px-0.5">{fav.label}</span>}
            </button>
          );
        })}
        {growable && slots.length < MAX_SLOTS && (
          <button
            key="add"
            type="button"
            onClick={() => {
              setEditing(true);
              setPicking(slots.length);
            }}
            aria-label="Add a button"
            className="glass-btn press relative flex aspect-square flex-col items-center justify-center gap-1 rounded-[18px] !border-dashed !border-accent/50 !bg-transparent !shadow-none px-0.5 text-center text-[10.5px] font-medium leading-tight !text-accent"
          >
            <Icon name="plus" size={18} />
            Add
          </button>
        )}
      </div>

      {rows && editing && (
        <div className="flex gap-2" role="group" aria-label="Rows">
          <button
            type="button"
            disabled={slots.length >= ROW * MAX_ROWS}
            onClick={() => onChange(addRow(slots))}
            className="press glass-btn min-h-11 flex-1 gap-1.5 !rounded-2xl text-sm font-medium !text-accent"
          >
            <Icon name="plus" size={16} /> Add a row
          </button>
          {slots.length > SLOTS && (
            <button
              type="button"
              onClick={() => onChange(removeRow(slots))}
              className="press glass-btn min-h-11 flex-1 gap-1.5 !rounded-2xl text-sm font-medium !text-muted"
            >
              <Icon name="trash" size={16} /> Remove last row
            </button>
          )}
        </div>
      )}

      {picking !== null && (
        <Picker
          current={slots[picking] ?? null}
          used={slots}
          custom={custom}
          abilities={abilities}
          keysAllowed={keysAllowed}
          onPick={(id) => {
            if (id === null) onChange(growable ? dropSlot(slots, picking) : assign(slots, picking, null));
            else onChange(adding ? append(slots, id) : assign(slots, picking, id));
            setPicking(null);
          }}
          onCreate={(made) => {
            changeCustom([...custom, made]);
            onChange(adding ? append(slots, made.id) : assign(slots, picking, made.id));
            setPicking(null);
          }}
          onDelete={(id) => {
            changeCustom(custom.filter((c) => c.id !== id));
            if (slots.includes(id)) onChange(slots.map((s) => (s === id ? null : s)));
          }}
          onClose={() => setPicking(null)}
          onMove={
            slots[picking] && picking < slots.length
              ? (step) => {
                  const to = picking + step;
                  if (to < 0 || to >= slots.length) return;
                  onChange(swap(slots, picking, to));
                  setPicking(to);
                }
              : undefined
          }
          canMove={{ earlier: picking > 0, later: picking < slots.length - 1 }}
        />
      )}
    </section>
  );
}

function Picker({
  current,
  used,
  custom,
  abilities,
  keysAllowed,
  onPick,
  onCreate,
  onDelete,
  onClose,
  onMove,
  canMove,
}: {
  current: string | null;
  used: readonly (string | null)[];
  custom: readonly CustomButton[];
  abilities: Abilities;
  keysAllowed: boolean;
  onPick: (id: string | null) => void;
  onCreate: (made: CustomButton) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
  /** Swap this button with its neighbour (-1 earlier, +1 later); absent for an empty slot. */
  onMove?: (step: -1 | 1) => void;
  canMove?: { earlier: boolean; later: boolean };
}) {
  const [creating, setCreating] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const choice = (fav: Fav, extra?: ReactNode) => {
    const inUse = used.includes(fav.id);
    return (
      <div key={fav.id} className="relative">
        <button
          type="button"
          onClick={() => onPick(fav.id)}
          aria-label={fav.label}
          aria-current={fav.id === current || undefined}
          className={`glass-btn press flex min-h-[4.5rem] w-full flex-col items-center justify-center gap-1 rounded-2xl px-1 text-center text-[11px] leading-tight ${fav.id === current ? "!ring-2 !ring-accent" : ""} ${inUse && fav.id !== current ? "opacity-50" : ""}`}
        >
          {fav.icon ? <Icon name={fav.icon} size={20} /> : <span className="text-sm font-bold">{fav.label}</span>}
          {fav.icon && <span className="line-clamp-2">{fav.label}</span>}
        </button>
        {extra}
      </div>
    );
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Choose a favourite" className="fade fixed inset-0 z-50 flex flex-col justify-end bg-black/60">
      <button type="button" aria-label="Close" tabIndex={-1} className="flex-1 cursor-default" onClick={onClose} />
      <div className="sheet mx-auto max-h-[85%] w-full max-w-md overflow-y-auto rounded-t-[32px] bg-canvas px-4 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] pt-3 ring-1 ring-white/10">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20" aria-hidden />
        <header className="mb-3 flex items-center gap-2">
          <h2 className="flex-1 text-lg font-semibold">{creating ? "New button" : "Choose a button"}</h2>
          {current && !creating && (
            <button type="button" onClick={() => onPick(null)} className="press flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm text-rose-300">
              <Icon name="trash" size={16} /> Remove
            </button>
          )}
          <button ref={closeRef} type="button" onClick={creating ? () => setCreating(false) : onClose} className="press min-h-11 rounded-full px-3 text-sm text-zinc-300">
            {creating ? "Back" : "Close"}
          </button>
        </header>
        {onMove && !creating && (
          <div className="mb-4 grid grid-cols-2 gap-2" role="group" aria-label="Move this button">
            <button
              type="button"
              disabled={!canMove?.earlier}
              onClick={() => onMove(-1)}
              className="press glass-btn min-h-11 gap-1.5 !rounded-2xl text-sm font-medium disabled:opacity-40"
            >
              <Icon name="back" size={16} /> Move earlier
            </button>
            <button
              type="button"
              disabled={!canMove?.later}
              onClick={() => onMove(1)}
              className="press glass-btn min-h-11 gap-1.5 !rounded-2xl text-sm font-medium disabled:opacity-40"
            >
              Move later <Icon name="forward" size={16} />
            </button>
          </div>
        )}
        {creating ? (
          <ShortcutEditor onSave={onCreate} />
        ) : (
          FAV_GROUPS.map((group) => {
            if (group === "Custom") {
              return (
                <div key={group} className="mb-4">
                  <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-widest text-muted">Your buttons</h3>
                  {!keysAllowed && <p className="mb-2 px-1 text-xs text-zinc-400">Shortcuts press keys on the PC, so they need the touchpad and keys turned on for this phone. Commands always work.</p>}
                  <div className="grid grid-cols-4 gap-2">
                    {custom.map((c) => {
                      const fav = findFav(c.id, custom);
                      if (!fav) return null;
                      return choice(
                        fav,
                        <button
                          type="button"
                          aria-label={`Delete ${fav.label}`}
                          onClick={() => onDelete(c.id)}
                          className="press absolute -right-1 -top-1 flex h-7 w-7 items-center justify-center rounded-full bg-zinc-800 text-rose-300 ring-1 ring-white/15"
                        >
                          <Icon name="close" size={12} />
                        </button>,
                      );
                    })}
                    {custom.length < MAX_CUSTOM && (
                      <button
                        type="button"
                        onClick={() => setCreating(true)}
                        className="press flex min-h-[4.5rem] flex-col items-center justify-center gap-1 rounded-2xl px-1 text-center text-[11px] leading-tight text-accent ring-1 ring-dashed ring-accent/50"
                      >
                        <Icon name="plus" size={20} />
                        New button
                      </button>
                    )}
                  </div>
                </div>
              );
            }
            const shown = LIBRARY.filter((f) => f.group === group && favSupported(f, abilities));
            if (shown.length === 0) return null;
            return (
              <div key={group} className="mb-4">
                <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-widest text-muted">{group}</h3>
                <div className="grid grid-cols-4 gap-2">{shown.map((fav) => choice(fav))}</div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

const LETTERS = [..."abcdefghijklmnopqrstuvwxyz0123456789"].map((k) => [k, k.toUpperCase()] as const);

/** A new button of your own: a keyboard shortcut, or a command you would otherwise type or say. */
function ShortcutEditor({ onSave }: { onSave: (made: CustomButton) => void }) {
  const [kind, setKind] = useState<"key" | "say">("key");
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-1 rounded-2xl p-1 ring-1 ring-white/10" role="group" aria-label="Kind of button">
        {(
          [
            ["key", "Keyboard shortcut"],
            ["say", "Command"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={kind === id}
            onClick={() => setKind(id)}
            className={`press min-h-11 rounded-xl text-sm ${kind === id ? "bg-white/15 font-semibold text-white" : "text-muted"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {kind === "key" ? <KeyEditor onSave={onSave} /> : <SayEditor onSave={onSave} />}
    </div>
  );
}

/** A command saved as a button: sent exactly like typing it in the command bar. */
function SayEditor({ onSave }: { onSave: (made: CustomButton) => void }) {
  const [text, setText] = useState("");
  const [label, setLabel] = useState("");
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSave(makeCustomSay(label, text));
      }}
    >
      <p className="text-sm text-zinc-400">Anything you would type or say, e.g. &ldquo;open my bookmark netflix&rdquo; or &ldquo;play lofi on YouTube&rdquo;.</p>
      <label className="block">
        <span className="mb-2 block px-1 text-xs font-semibold uppercase tracking-widest text-muted">Command</span>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={200}
          placeholder="volume 30 and fullscreen"
          autoCapitalize="none"
          className="glass-btn min-h-12 w-full rounded-2xl px-3 text-base outline-none placeholder:text-zinc-500"
        />
      </label>
      <label className="block">
        <span className="mb-2 block px-1 text-xs font-semibold uppercase tracking-widest text-muted">Name (optional)</span>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={40}
          placeholder="e.g. Movie night"
          className="glass-btn min-h-12 w-full rounded-2xl px-3 text-base outline-none placeholder:text-zinc-500"
        />
      </label>
      <button type="submit" disabled={!text.trim()} className="press min-h-12 w-full rounded-full bg-accent font-semibold text-zinc-950 disabled:opacity-40">
        Add button
      </button>
    </form>
  );
}

/** Build a keyboard shortcut: hold-keys (Ctrl, Alt, Shift) plus one key, and an optional name. */
function KeyEditor({ onSave }: { onSave: (made: CustomButton) => void }) {
  const [mods, setMods] = useState<Modifier[]>([]);
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const blocked = key ? blockedReason(key, mods) : null;
  const toggle = (m: Modifier) => setMods((now) => (now.includes(m) ? now.filter((x) => x !== m) : [...now, m]));

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!key || blocked) return;
        onSave(makeCustomKey(label, key, mods));
      }}
    >
      <p className="text-sm text-zinc-400">Pick the keys to press together on the PC, e.g. Ctrl + Shift + T to reopen a closed tab.</p>
      <fieldset>
        <legend className="mb-2 px-1 text-xs font-semibold uppercase tracking-widest text-muted">Hold</legend>
        <div className="flex gap-2">
          {(["ctrl", "alt", "shift"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mods.includes(m)}
              onClick={() => toggle(m)}
              className={`press min-h-11 flex-1 rounded-2xl text-sm font-semibold ring-1 ${mods.includes(m) ? "bg-accent text-zinc-950 ring-accent" : "glass-btn ring-white/10"}`}
            >
              {MOD_LABEL[m]}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="block">
        <span className="mb-2 block px-1 text-xs font-semibold uppercase tracking-widest text-muted">Key</span>
        <select value={key} onChange={(e) => setKey(e.target.value)} className="glass-btn min-h-12 w-full rounded-2xl px-3 text-base outline-none">
          <option value="">Choose a key…</option>
          <optgroup label="Letters and numbers">
            {LETTERS.map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </optgroup>
          <optgroup label="Special keys">
            {NAMED_KEYS.map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      <label className="block">
        <span className="mb-2 block px-1 text-xs font-semibold uppercase tracking-widest text-muted">Name (optional)</span>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={40}
          placeholder={key ? comboLabel(key, mods) : "e.g. Reopen tab"}
          className="glass-btn min-h-12 w-full rounded-2xl px-3 text-base outline-none placeholder:text-zinc-500"
        />
      </label>
      <div className="glass flex items-center justify-between rounded-2xl p-3" aria-live="polite">
        <span className="text-sm text-zinc-400">Presses</span>
        <span className="font-mono text-base font-semibold">{key ? comboLabel(key, mods) : "—"}</span>
      </div>
      {blocked && (
        <p role="alert" className="text-sm text-rose-300">
          {blocked}
        </p>
      )}
      <button type="submit" disabled={!key || blocked !== null} className="press min-h-12 w-full rounded-full bg-accent font-semibold text-zinc-950 disabled:opacity-40">
        Add shortcut
      </button>
    </form>
  );
}
