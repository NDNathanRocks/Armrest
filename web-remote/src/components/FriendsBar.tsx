import { useState } from "react";
import type { DevicePresence } from "../protocol";
import { Icon } from "./Icon";
import { NameForm } from "./NameForm";

/** The first thing a reader sees as one letter: an emoji family is one, not half of a code pair. */
function firstLetter(word: string): string {
  if (typeof Intl.Segmenter !== "function") return Array.from(word)[0] ?? "";
  for (const { segment } of new Intl.Segmenter().segment(word)) return segment;
  return "";
}

export function initials(name: string): string {
  const words = name.replace(/[()[\]{}"'#.,]/g, " ").split(/\s+/).filter(Boolean);
  // "iPhone (2)" is an I: the number is in the name beside it, and in the colour
  const parts = words.some((w) => !/^\d+$/.test(w)) ? words.filter((w) => !/^\d+$/.test(w)) : words;
  const first = firstLetter(parts[0] ?? "?");
  const second = parts.length > 1 ? firstLetter(parts[parts.length - 1] ?? "") : "";
  return (first + second).toUpperCase();
}

/**
 * Most phones only say what they are, so two friends are both "iPhone": the second gets a number.
 * The TV gives it, and keeps it; for an older TV it goes by their ids, the same on every phone.
 */
export function phoneNames(devices: readonly DevicePresence[]): Map<string, string> {
  const count = new Map<string, number>();
  const names = new Map<string, string>();
  // (one the TV has not named yet comes last: it must not take a friend's name for a moment)
  const order = (d: DevicePresence) => `${d.role ? 0 : 1}${d.device_id}`;
  for (const d of [...devices].sort((a, b) => (order(a) < order(b) ? -1 : 1))) {
    const name = d.name.trim() || "Phone";
    const n = (count.get(name.toLowerCase()) ?? 0) + 1;
    count.set(name.toLowerCase(), n);
    names.set(d.device_id, n > 1 ? `${name} ${n}` : name);
  }
  return names;
}

/** Eight hues that are told apart at a glance. One lightness for all (oklch), so white letters read on each. */
const HUES = [25, 70, 115, 160, 205, 250, 295, 340] as const; // (as in pc-daemon/roles.py)
const hueOf = new Map<string, number>();

/** The TV gives each phone its colour (0.9.1+), the same for everybody; for an older one each phone
 * chooses for itself: those who are here first. */
export function knowColours(devices: readonly DevicePresence[]): void {
  for (const d of devices) if (typeof d.hue === "number") hueOf.set(d.device_id, d.hue);
  const ids = devices.map((d) => d.device_id);
  for (const d of [...devices.filter((o) => o.online), ...devices]) phoneColour(d.device_id, ids);
}

/** Each phone's own colour, by its id: a new name does not change it, and phones that are here
 * together have different ones for as long as there are colours left. */
export function phoneColour(id: string, here: readonly string[] = []): string {
  let hue = hueOf.get(id);
  if (hue === undefined) {
    let hash = 0;
    for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const taken = here.flatMap((other) => (other !== id && hueOf.has(other) ? [hueOf.get(other)!] : []));
    const gap = (h: number) => Math.min(360, ...taken.map((t) => Math.min(Math.abs(h - t), 360 - Math.abs(h - t))));
    const first = hash % HUES.length;
    const inTurn = [...HUES.slice(first), ...HUES.slice(0, first)]; // its own colour, unless that is taken
    hue = gap(inTurn[0]!) >= 90 ? inTurn[0]! : inTurn.reduce((best, h) => (gap(h) > gap(best) ? h : best));
    hueOf.set(id, hue);
  }
  return `oklch(0.45 0.11 ${hue})`;
}

/** What a chip opens may start below the edge. */
function intoView(box: HTMLElement | null): void {
  const quiet = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  box?.scrollIntoView?.({ block: "nearest", behavior: quiet ? "auto" : "smooth" });
}

/** Phones that are not here now, before "Show more". */
const AWAY_SHOWN = 1;

interface Props {
  devices: DevicePresence[];
  selfId: string | null;
  /** The TV cannot be reached: who is there now is not known. */
  unknown?: boolean;
  /** Show "Invite" (an owner's phone, PC 0.8.0+): opens the invite QR on this phone. */
  onInvite?: () => void;
  /** ...and take one off the TV's list (the TV lists "phone_remove"). */
  onRemove?: (id: string) => void;
  /** An owner's phone can make another an owner or a guest (the TV lists "phone_roles"). */
  onRole?: (deviceId: string, role: "owner" | "guest") => void;
  /** Your own phone can say whose it is (the TV lists "phone_names"). */
  onName?: (name: string) => void;
  /** What you are called now; "" while the phone only says what it is. */
  myName?: string;
}

export function FriendsBar({ devices, selfId, unknown = false, onInvite, onRole, onRemove, onName, myName = "" }: Props) {
  const [picked, setPicked] = useState<string | null>(null);
  const online = devices.filter((d) => d.online);
  const names = phoneNames(devices);
  knowColours(devices);
  // phones that left long ago would bury the ones that are here: the latest few, then the rest on request
  const left = devices.filter((d) => !d.online).sort((a, b) => b.last_seen - a.last_seen);
  const [all, setAll] = useState(false);
  const hidden = new Set(all ? [] : left.slice(AWAY_SHOWN).map((d) => d.device_id));
  // who is here comes first, and those who left stand apart
  const gone = devices.filter((d) => !d.online && !hidden.has(d.device_id));
  const groups = unknown ? [[...online, ...gone]] : [online, gone];
  const chosen = onRole && devices.find((d) => d.device_id === picked && d.device_id !== selfId && d.role);
  // under the row its name is in: none of them moves
  const about = (
    <>
    {onName && picked !== null && picked === selfId && (
      <div ref={intoView} className="fade scroll-mb-24 space-y-2 rounded-key p-3 ring-1 ring-line">
        <p className="text-sm">Friends and the TV will see this name.</p>
        <NameForm
          name={myName}
          focus
          disabled={unknown}
          onCancel={() => setPicked(null)}
          onName={(name) => {
            setPicked(null);
            onName(name);
          }}
        />
      </div>
    )}
    {chosen && (
      <RoleChoice
        key={chosen.device_id}
        guest={chosen.role === "guest"}
        name={names.get(chosen.device_id) ?? chosen.name}
        onCancel={() => setPicked(null)}
        onRole={(role) => {
          setPicked(null);
          onRole?.(chosen.device_id, role);
        }}
        onRemove={
          onRemove
            ? () => {
                setPicked(null);
                onRemove(chosen.device_id);
              }
            : undefined
        }
      />
    )}
    </>
  );
  if (devices.length === 0 && !onInvite) return null;
  return (
    <section aria-label="Connected friends" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="heading">
          {unknown ? "Phones" : `Connected · ${online.length}`}
        </h2>
        {onInvite && (
          <button
            type="button"
            onClick={onInvite}
            className="press keycap min-h-11 gap-1.5 px-4 text-sm font-semibold"
          >
            <Icon name="plus" size={16} />
            Invite a friend
          </button>
        )}
      </div>
      {groups.map((listed, away) => (listed.length > 0 || (away === 0 && gone.length === 0)) && (
      <div key={away} className={away ? "pt-1" : ""}>
      {away > 0 && <h3 className="mb-2 text-xs font-medium text-muted">Not here now</h3>}
      <ul className="flex flex-wrap gap-2">
        {listed.map((d) => {
          const self = d.device_id === selfId;
          const look = `flex min-h-11 max-w-full items-center gap-2 rounded-full bg-surface py-1 pl-2 pr-4 text-left text-sm ring-1 ${d.online && !unknown ? "text-fg" : "text-muted"}`;
          return (
            <li key={d.device_id} className="max-w-full">
              {(self ? onName : onRole && d.role) ? (
                <button
                  type="button"
                  aria-expanded={picked === d.device_id}
                  onClick={() => setPicked(picked === d.device_id ? null : d.device_id)}
                  className={`press ${look} ${picked === d.device_id ? "ring-accent" : "ring-line"}`}
                >
                  <Person device={d} name={names.get(d.device_id) ?? d.name} self={self} unknown={unknown} />
                  {self && !myName && <span className="flex flex-none items-center gap-1 text-xs font-medium text-fg-2"><Icon name="pencil" size={12} />Add your name</span>}
                </button>
              ) : (
                <div className={`${look} ring-line`}>
                  <Person device={d} name={names.get(d.device_id) ?? d.name} self={self} unknown={unknown} />
                </div>
              )}
            </li>
          );
        })}
        {away === groups.length - 1 && left.length > AWAY_SHOWN && (
          <li>
            <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="press min-h-11 rounded-full px-4 text-sm font-medium text-muted underline underline-offset-2">
              {all ? "Show fewer" : `${hidden.size} more not here now`}
            </button>
          </li>
        )}
      </ul>
      {listed.some((d) => d.device_id === picked) && <div className="mt-2 empty:hidden">{about}</div>}
      </div>
      ))}
    </section>
  );
}

function Person({ device, name, self = false, unknown }: { device: DevicePresence; name: string; self?: boolean; unknown: boolean }) {
  const role = device.role === "guest" ? "Guest" : device.role === "owner" ? "Owner" : "";
  return (
    <>
      <span className="relative flex h-7 w-7 flex-none items-center justify-center rounded-full text-xs font-semibold text-[#fff]" style={{ background: phoneColour(device.device_id) }} aria-hidden>
        {initials(name)}
        {!unknown && <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-line ${device.online ? "bg-good" : "bg-muted"}`} />}
      </span>
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>{" "}
      {self && <span className="flex-none text-xs text-muted">(you)</span>}{" "}
      {role && <span className={`flex-none text-xs ${role === "Owner" ? "font-semibold text-accent" : "text-muted"}`}>{role}</span>}{" "}
      {unknown ? null : device.online ? <span className="sr-only">online</span> : <span className="flex-none text-xs text-muted">away</span>}
    </>
  );
}

function RoleChoice({ guest, name, onCancel, onRole, onRemove }: { guest: boolean; name: string; onCancel: () => void; onRemove?: () => void; onRole: (role: "owner" | "guest") => void }) {
  const [asking, setAsking] = useState(false);
  // the question takes the place of the choice: under it, it would open behind the bar at the bottom
  if (asking && onRemove) {
    return (
      <div className="fade scroll-mb-24 space-y-3 rounded-key p-3 ring-1 ring-line" role="alertdialog" aria-label={`Remove ${name}`}>
        <p className="text-sm">{`Remove ${name}? It needs a new code to come back.`}</p>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" autoFocus onClick={() => setAsking(false)} className="press keycap min-h-11 text-sm font-medium">
            Cancel
          </button>
          <button type="button" onClick={onRemove} className="press keycap min-h-11 bg-bad-fill px-2 text-sm font-semibold text-on-bad">
            Remove
          </button>
        </div>
      </div>
    );
  }
  return (
    <div ref={intoView} className="fade scroll-mb-24 space-y-3 rounded-key p-3 ring-1 ring-line" role="group" aria-label={name}>
      <p className="text-sm">
        {guest
          ? `${name} is a guest: playback, volume, tabs and voice. An owner also gets the touchpad, the keyboard and this TV's settings.`
          : `${name} is an owner. A guest keeps playback, volume, tabs and voice, and loses the touchpad, the keyboard and this TV's settings.`}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={onCancel} className="press keycap min-h-11 text-sm font-medium">
          Cancel
        </button>
        <button type="button" onClick={() => onRole(guest ? "owner" : "guest")} className={`press keycap min-h-11 text-sm font-semibold ${guest ? "keycap-lit" : ""}`}>
          {guest ? "Make owner" : "Make guest"}
        </button>
      </div>
      {onRemove && (
        <button type="button" onClick={() => setAsking(true)} className="press keycap min-h-11 w-full px-3 text-sm font-medium">
          Remove this phone
        </button>
      )}
    </div>
  );
}
