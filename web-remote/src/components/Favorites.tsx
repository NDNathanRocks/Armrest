import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useEvenLabels } from "../hooks/useEvenLabels";
import type { Abilities } from "../utils/capabilities";
import type { Modifier } from "../protocol";
import type { SharedButton } from "../contracts.gen";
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
  buttonSignature,
  describeButton,
  dropSlot,
  fromShared,
  unshared,
  removeRow,
  comboLabel,
  favSupported,
  findFav,
  loadCustomKeys,
  makeCustomKey,
  makeCustomSay,
  saveCustomKeys,
  swap,
  withoutEmptyRows,
  type CustomButton,
  type Fav,
} from "../utils/favorites";
import { tap } from "../utils/haptics";
import { EASE_OUT } from "../utils/tokens.gen";
import { Sheet } from "./Sheet";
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
  /** Beside the heading. */
  aside?: ReactNode;
  /** This TV's button gallery (PC 0.9.0+): buttons shared by an owner's phone, to copy. */
  shared?: readonly SharedButton[];
  /** Put this phone's buttons in the TV's gallery (absent: a guest, or a TV without one). */
  onShare?: (list: CustomButton[]) => void;
  /** Take a button out of the TV's gallery (owners). */
  /** The TV's screen was turned off from a phone: that button turns it on. */
  screenOff?: boolean;
  onUnshare?: (id: string) => void;
}

const LONG_PRESS_MS = 550;
/** How far a finger moves before a press in Edit becomes a drag (a smaller move is still a tap). */
const DRAG_PX = 8;
/** In Edit, a finger held this long on a button picks it up; moving sooner (up or down) scrolls
 * the page instead, so the grid never traps a scroll. A sideways move picks it up at once. */
const LIFT_MS = 180;

interface Drag {
  from: number;
  pointer: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  moving: boolean;
  over: number | null;
  /** Picked up: the finger now moves the button, not the page. */
  lifted: boolean;
}

/** Grids that already made their entrance since the app opened. */
const shownBefore = new Set<string>();

/** A button glides to its place from (x, y) away. */
function settle(tile: HTMLElement | null | undefined, x: number, y: number, scale: number): void {
  if (!tile || typeof tile.animate !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  tile.animate([{ transform: `translate(${x}px, ${y}px) scale(${scale})`, zIndex: 10 }, { transform: "none", zIndex: 10 }], { duration: 220, easing: EASE_OUT });
}

/** The grid's columns: five buttons a row, four on a very narrow phone. */
export const GRID_COLS = "grid grid-cols-4 gap-2 min-[360px]:grid-cols-5";

/**
 * Rows of buttons the user fills from the library. Long-press or Edit to change them; in Edit, drag
 * a button onto another (or onto a gap) to swap them, or tap it for Move earlier / later. The Remote
 * tab's grid starts with two rows and grows by a row at a time; a growable grid (the Keys tab)
 * takes a button at a time.
 */
export function Favorites({
  slots,
  connected,
  keysAllowed,
  abilities,
  onSend,
  onChange,
  title = "Favourites",
  growable = false,
  rows = false,
  quietTitle = false,
  shared = [],
  onShare,
  onUnshare,
  screenOff = false,
  aside,
}: Props) {
  const [editing, setEditing] = useState(false);
  // the slot being filled; `slots.length` on a growable grid means "a new slot at the end"
  const [picking, setPicking] = useState<number | null>(null);
  const adding = growable && picking === slots.length;
  const [custom, setCustom] = useState<CustomButton[]>(loadCustomKeys);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const [entering] = useState(() => !shownBefore.has(title)); // the first time only: later it is just there
  useEffect(() => void shownBefore.add(title), [title]);
  const tiles = useRef<(HTMLButtonElement | null)[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dropped = useRef(false); // the click that ends a drag must not open the picker
  const liftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liftedRef = useRef(false); // read by the native touchmove listener below
  const grid = useRef<HTMLDivElement>(null);
  useEvenLabels(grid);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!editing) return;
    // "Edit" may be at the bottom edge, with everything it opens out of sight below
    const quiet = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    box.current?.scrollIntoView?.({ block: "nearest", behavior: quiet ? "auto" : "smooth" });
  }, [editing]);
  const clearLift = () => {
    if (liftTimer.current) clearTimeout(liftTimer.current);
    liftTimer.current = null;
  };
  const endDrag = () => {
    clearLift();
    liftedRef.current = false;
    setDrag(null);
  };
  // Once a button is picked up the page must not scroll under it. React's touch handlers are
  // passive, so this one is attached by hand to be allowed to cancel the scroll.
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const hold = (e: TouchEvent) => {
      if (liftedRef.current && e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchmove", hold, { passive: false });
    return () => el.removeEventListener("touchmove", hold);
  }, []);
  useEffect(() => clearLift, []);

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
  const lift = () => {
    liftedRef.current = true;
    tap(10);
    setDrag((d) => (d ? { ...d, lifted: true } : d));
  };
  const dragStart = (i: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!e.isPrimary) return;
    // a touch that dragged or long-pressed may never send its click: a new press starts clean
    held.current = dropped.current = false;
    clearLift();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const mouse = e.pointerType === "mouse"; // a mouse never scrolls by dragging: lifted at once
    liftedRef.current = mouse;
    setDrag({ from: i, pointer: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moving: false, over: null, lifted: mouse });
    if (!mouse) liftTimer.current = setTimeout(lift, LIFT_MS);
  };
  const dragMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    const far = Math.hypot(dx, dy) > DRAG_PX;
    if (!liftedRef.current) {
      if (!far) return;
      if (Math.abs(dx) > Math.abs(dy)) {
        clearLift(); // sideways: the page cannot scroll that way, so this is a drag
        liftedRef.current = true;
      } else {
        endDrag(); // up or down before the hold: the finger is scrolling the page
        return;
      }
    }
    const moving = drag.moving || far;
    if (!moving) return;
    const over = slotAt(e.clientX, e.clientY, drag.from);
    if (over !== drag.over) tap(8);
    setDrag({ ...drag, dx, dy, moving, over, lifted: true });
  };
  const dragEnd = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    if (drag.moving) {
      dropped.current = true;
      if (drag.over !== null) {
        const { from, over, dx, dy } = drag;
        const [a, b] = [tiles.current[from], tiles.current[over]];
        const apart = a && b ? { x: b.offsetLeft - a.offsetLeft, y: b.offsetTop - a.offsetTop } : null;
        flushSync(() => {
          onChange(swap(slots, from, over));
          endDrag();
        });
        tap(15);
        // each button goes to its new place from where it was seen last: one from under the finger
        if (apart) {
          settle(tiles.current[over], dx - apart.x, dy - apart.y, 1.08);
          settle(tiles.current[from], apart.x, apart.y, 0.9);
        }
        return;
      }
    }
    endDrag();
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
    <section ref={box} aria-label={title} className="scroll-mb-24 scroll-mt-20 space-y-2.5">
      <div className={`flex items-center ${quietTitle ? "-mt-1 justify-end" : "justify-between"}`}>
        <h2 className={quietTitle ? "sr-only" : "heading"}>{title}</h2>
        {!editing && aside}
        <button
          type="button"
          onClick={() => {
            if (editing && rows) {
              const kept = withoutEmptyRows(slots);
              if (kept.length !== slots.length) onChange(kept);
            }
            setEditing(!editing);
            setPicking(null);
            endDrag();
          }}
          aria-pressed={editing}
          className="press -mr-3 flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-key px-3 text-sm font-semibold text-accent"
        >
          <Icon name={editing ? "check" : "pencil"} size={14} />
          {editing ? "Done" : "Edit"}
        </button>
      </div>

      {editing && <p className="-mt-1 text-xs text-muted">Hold a button, then drag it onto another to swap them. Tap one to change or move it.</p>}

      <div ref={grid} className={GRID_COLS}>
        {slots.map((_, i) => {
          const own = findFav(slots[i] ?? null, custom);
          const fav: Fav | undefined | null = own?.id === "sleep_display" && screenOff && !editing ? { ...own, label: "Screen on", icon: "sun" } : own;
          const shape = "press relative flex aspect-square flex-col gap-1 rounded-bed px-0.5 text-center text-xs font-medium leading-tight";
          const tile = `keycap ${shape}`;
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
                className={`${shape} keyhole ${drag?.over === i ? "scale-90 border-accent text-accent transition-[scale]" : ""}`}
              >
                <Icon name="plus" size={18} />
              </button>
            );
          }
          const lifted = drag?.from === i && drag.moving;
          const picked = drag?.from === i && drag.lifted && !drag.moving;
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
              onPointerCancel={editing ? endDrag : stopHold}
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
                // in Edit a vertical swipe still scrolls the page; a hold or a sideways move drags
                touchAction: editing ? "pan-y" : undefined,
                // animations hold `transform`, so they stop while the button follows the finger
                ...(lifted ? { animation: "none", transform: `translate(${drag.dx}px, ${drag.dy}px) scale(1.08)`, zIndex: 20 } : {}),
              }}
              className={`${tile} ${entering ? "rise" : ""} ${editing && !picked ? "jiggle" : ""} ${picked ? "scale-110 shadow-float transition-[scale]" : ""} ${lifted ? "shadow-float" : ""} ${drag?.over === i ? "scale-90 outline-3 outline-offset-2 outline-accent transition-[scale]" : ""}`}
            >
              {fav.icon ? <Icon name={fav.icon} size={20} /> : <span className="text-sm font-bold">{fav.label}</span>}
              {fav.icon && <span data-label className="line-clamp-2 px-0.5">{fav.label}</span>}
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
            className="keyhole press relative aspect-square flex-col gap-1 rounded-bed px-0.5 text-center text-xs font-medium leading-tight text-accent"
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
            className="press keycap min-h-11 flex-1 gap-1.5 rounded-key text-sm font-medium text-accent"
          >
            <Icon name="plus" size={16} /> Add a row
          </button>
          {slots.length > SLOTS && (
            <button
              type="button"
              onClick={() => onChange(removeRow(slots))}
              className="press keycap min-h-11 flex-1 gap-1.5 rounded-key text-sm font-medium text-muted"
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
          shared={shared}
          onShare={onShare}
          onUnshare={onUnshare}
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
  shared,
  onShare,
  onUnshare,
}: {
  shared: readonly SharedButton[];
  onShare?: (list: CustomButton[]) => void;
  onUnshare?: (id: string) => void;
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
  const choices = useRef<HTMLDivElement>(null);
  useEvenLabels(choices);

  const choice = (fav: Fav, extra?: ReactNode) => {
    const inUse = used.includes(fav.id);
    return (
      <div key={fav.id} className="relative">
        <button
          type="button"
          onClick={() => onPick(fav.id)}
          aria-label={fav.label}
          aria-current={fav.id === current || undefined}
          className={`keycap press flex min-h-[4.5rem] w-full flex-col items-center justify-center gap-1 rounded-bed px-1 text-center text-xs leading-tight ${fav.id === current ? "ring-2 ring-accent" : ""} `}
        >
          {fav.icon ? <Icon name={fav.icon} size={20} /> : <span className="text-sm font-bold">{fav.label}</span>}
          {fav.icon && <span data-label className="line-clamp-2">{fav.label}</span>}
          {inUse && fav.id !== current && <span className="absolute left-2 top-2 size-1.5 rounded-full bg-accent" aria-hidden />}
        </button>
        {extra}
      </div>
    );
  };

  return (
    <Sheet
      label="Choose a favourite"
      title={creating ? "New button" : "Choose a button"}
      onClose={onClose}
      close={creating ? { label: "Back", onClick: () => setCreating(false) } : { label: "Close" }}
    >
        {onMove && !creating && (
          <div className="mb-4 grid grid-cols-2 gap-2" role="group" aria-label="Move this button">
            <button
              type="button"
              disabled={!canMove?.earlier}
              onClick={() => onMove(-1)}
              className="press keycap min-h-11 gap-1.5 rounded-key text-sm font-medium disabled:opacity-40"
            >
              <Icon name="back" size={16} /> Move earlier
            </button>
            <button
              type="button"
              disabled={!canMove?.later}
              onClick={() => onMove(1)}
              className="press keycap min-h-11 gap-1.5 rounded-key text-sm font-medium disabled:opacity-40"
            >
              Move later <Icon name="forward" size={16} />
            </button>
            <button type="button" onClick={() => onPick(null)} className="press keycap col-span-2 min-h-11 gap-1.5 rounded-key text-sm font-medium text-bad">
              <Icon name="trash" size={16} /> Remove this button
            </button>
          </div>
        )}
        {creating ? (
          <ShortcutEditor onSave={onCreate} />
        ) : (
          <div ref={choices}>
          {used.some((id) => id && id !== current) && (
            <p className="mb-3 flex items-center gap-2 px-1 text-xs text-muted">
              <span className="size-1.5 flex-none rounded-full bg-accent" aria-hidden /> A dot: you have this button already
            </p>
          )}
          {FAV_GROUPS.map((group) => {
            if (group === "Custom") {
              const toShare = unshared(custom, shared);
              return (
                <div key={group}>
                  {shared.length > 0 && <Gallery shared={shared} custom={custom} current={current} onPick={onPick} onCreate={onCreate} onUnshare={onUnshare} />}
                  <div className="mb-4">
                    <div className="mb-2 flex min-h-11 items-center justify-between gap-2 px-1">
                      <h3 className="heading">Your buttons</h3>
                      {onShare && custom.length > 0 && (
                        <button
                          type="button"
                          disabled={toShare.length === 0}
                          onClick={() => onShare(toShare)}
                          className="press flex min-h-11 items-center gap-1.5 rounded-key px-3 text-xs font-semibold text-accent disabled:text-muted"
                        >
                          <Icon name={toShare.length ? "share" : "check"} size={14} />
                          {toShare.length ? `Share ${toShare.length === custom.length ? "all" : toShare.length} with this TV` : "Shared with this TV"}
                        </button>
                      )}
                    </div>
                    {!keysAllowed && <p className="mb-2 px-1 text-xs text-muted">Shortcuts press keys on the PC, so they need the touchpad and keys turned on for this phone. Commands always work.</p>}
                    <div className="grid grid-cols-3 gap-3">
                      {custom.map((c) => {
                        const fav = findFav(c.id, custom);
                        if (!fav) return null;
                        return choice(
                          fav,
                          <button
                            type="button"
                            aria-label={`Delete ${fav.label}`}
                            onClick={() => onDelete(c.id)}
                            className="press absolute -right-2.5 -top-2.5 flex size-11 items-center justify-center text-bad"
                          >
                            <span className="grid size-7 place-items-center rounded-full bg-key-2 shadow-key">
<Icon name="close" size={12} />
</span>
                          </button>,
                        );
                      })}
                      {custom.length < MAX_CUSTOM && (
                        <button
                          type="button"
                          onClick={() => setCreating(true)}
                          className="keyhole press min-h-[4.5rem] flex-col gap-1 rounded-bed px-1 text-center text-xs leading-tight text-accent"
                        >
                          <Icon name="plus" size={20} />
                          New button
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            }
            const shown = LIBRARY.filter((f) => f.group === group && favSupported(f, abilities));
            if (shown.length === 0) return null;
            return (
              <div key={group} className="mb-4">
                <h3 className="mb-2 px-1 heading">{group}</h3>
                <div className="grid grid-cols-4 gap-2">{shown.map((fav) => choice(fav))}</div>
              </div>
            );
          })}</div>
        )}
    </Sheet>
  );
}

/** This TV's gallery: buttons an owner's phone shared. Tapping one copies it into this phone's
 * own buttons (and puts it in the slot); owners can take one out of the gallery. */
function Gallery({
  shared,
  custom,
  current,
  onPick,
  onCreate,
  onUnshare,
}: {
  shared: readonly SharedButton[];
  custom: readonly CustomButton[];
  current: string | null;
  onPick: (id: string) => void;
  onCreate: (made: CustomButton) => void;
  onUnshare?: (id: string) => void;
}) {
  return (
    <section aria-label="From this TV" className="mb-4">
      <h3 className="mb-1 px-1 heading">From this TV</h3>
      <p className="mb-2 px-1 text-xs text-muted">Buttons shared on this TV. Tap one to add it to your phone.</p>
      <div className="grid grid-cols-3 gap-3">
        {shared.map((b) => {
          const mine = custom.find((c) => buttonSignature(c) === buttonSignature(b));
          const what = describeButton(b);
          const name = b.label || what;
          const here = mine !== undefined && mine.id === current;
          return (
            <div key={b.id} className="relative">
              <button
                type="button"
                disabled={!mine && custom.length >= MAX_CUSTOM}
                onClick={() => {
                  if (mine) return onPick(mine.id);
                  const made = fromShared(b);
                  if (made) onCreate(made);
                }}
                aria-label={`${name}${b.label ? `, ${what}` : ""}${mine ? ", already on your phone" : ", add to your phone"}`}
                aria-current={here || undefined}
                className={`keycap press flex min-h-[4.5rem] w-full flex-col items-center justify-center gap-0.5 rounded-bed px-1 text-center text-xs leading-tight disabled:opacity-40 ${here ? "ring-2 ring-accent" : ""}`}
              >
                <Icon name={b.kind === "say" ? "chat" : "keyboard"} size={18} />
                <span className="line-clamp-1 w-full break-all">{name}</span>
                {b.label && <span className="line-clamp-1 w-full break-all text-xs text-muted">{what}</span>}
              </button>
              {mine && (
                <span aria-hidden className="absolute -left-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-ink">
                  <Icon name="check" size={11} />
                </span>
              )}
              {onUnshare && (
                <button
                  type="button"
                  aria-label={`Remove ${name} from this TV`}
                  onClick={() => onUnshare(b.id)}
                  className="press absolute -right-2.5 -top-2.5 flex size-11 items-center justify-center text-bad"
                >
                  <span className="grid size-7 place-items-center rounded-full bg-key-2 shadow-key">
<Icon name="close" size={12} />
</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

const LETTERS = [..."abcdefghijklmnopqrstuvwxyz0123456789"].map((k) => [k, k.toUpperCase()] as const);

/** A new button of your own: a keyboard shortcut, or a command you would otherwise type or say. */
function ShortcutEditor({ onSave }: { onSave: (made: CustomButton) => void }) {
  const [kind, setKind] = useState<"key" | "say">("key");
  return (
    <div className="space-y-4">
      <div className="well grid grid-cols-2 gap-1 rounded-bed p-1" role="group" aria-label="Kind of button">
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
            className={`press min-h-11 rounded-key text-sm ${kind === id ? "bg-key font-semibold text-fg shadow-key" : "text-muted"}`}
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
      <p className="text-sm text-muted">Anything you would type or say, e.g. &ldquo;open my bookmark netflix&rdquo; or &ldquo;play lofi on YouTube&rdquo;.</p>
      <label className="block">
        <span className="heading mb-1.5 block px-1">Command</span>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={200}
          placeholder="volume 30 and fullscreen"
          autoCapitalize="none"
          className="field w-full text-base"
        />
      </label>
      <label className="block">
        <span className="heading mb-1.5 block px-1">Name (optional)</span>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={40}
          placeholder="e.g. Movie night"
          className="field w-full text-base"
        />
      </label>
      <button type="submit" disabled={!text.trim()} className="press min-h-12 w-full rounded-key bg-accent shadow-key font-semibold text-ink disabled:opacity-40">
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
      <p className="text-sm text-muted">Pick the keys to press together on the PC, e.g. Ctrl + Shift + T to reopen a closed tab.</p>
      <fieldset>
        <legend className="mb-2 px-1 heading">Hold</legend>
        <div className="flex gap-2">
          {(["ctrl", "alt", "shift"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mods.includes(m)}
              onClick={() => toggle(m)}
              className={`press min-h-11 flex-1 keycap text-sm font-semibold ${mods.includes(m) ? "keycap-lit" : ""}`}
            >
              {MOD_LABEL[m]}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="block">
        <span className="heading mb-1.5 block px-1">Key</span>
        <select value={key} onChange={(e) => setKey(e.target.value)} className="field w-full text-base">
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
        <span className="heading mb-1.5 block px-1">Name (optional)</span>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={40}
          placeholder={key ? comboLabel(key, mods) : "e.g. Reopen tab"}
          className="field w-full text-base"
        />
      </label>
      <div className="card-surface flex items-center justify-between rounded-card p-3" aria-live="polite">
        <span className="text-sm text-muted">Presses</span>
        <span className="font-mono text-base font-semibold">{key ? comboLabel(key, mods) : "—"}</span>
      </div>
      {blocked && (
        <p role="alert" className="text-sm text-bad">
          {blocked}
        </p>
      )}
      <button type="submit" disabled={!key || blocked !== null} className="press min-h-12 w-full rounded-key bg-accent shadow-key font-semibold text-ink disabled:opacity-40">
        Add shortcut
      </button>
    </form>
  );
}
