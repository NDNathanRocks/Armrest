/**
 * Owner and guest phones, as on the desktop app (pc-daemon/roles.py). The first phone paired to
 * this browser is its owner; every phone paired after it is a guest until the owner says
 * otherwise in Armrest's setup page. A QR code seen on the TV must not hand out what only the
 * owner should have. Phones paired before this rule existed stay owners (they all were).
 */
import type { DevicePresence } from "../protocol";
import type { Role } from "./service";

export interface Roles {
  /** Every phone this browser has met, with its role. */
  of: Record<string, Role>;
  /** False until the phones paired before roles were recorded have been adopted as owners. */
  adopted: boolean;
}

export function roleOf(roles: Roles, id: string): Role {
  const known = roles.of[id];
  if (known) return known;
  // not met yet: an owner only while there is none (the very first phone, or an old install)
  return !roles.adopted || !Object.values(roles.of).includes("owner") ? "owner" : "guest";
}

/** The relay's list of every paired phone: new ones get a role. Null when nothing changed. */
export function meet(roles: Roles, ids: Iterable<string>): Roles | null {
  const of = { ...roles.of };
  let changed = !roles.adopted;
  for (const id of ids) {
    if (of[id]) continue;
    of[id] = !roles.adopted || !Object.values(of).includes("owner") ? "owner" : "guest";
    changed = true;
  }
  return changed ? { of, adopted: true } : null;
}

/** Which phones a new QR code cuts off: the guests, or (``keep``) everyone but the asker. */
export function toRemove(roles: Roles, listed: Iterable<string>, keep?: string): string[] {
  const ids = new Set([...listed, ...Object.keys(roles.of)]);
  return [...ids].filter((id) => (keep ? id !== keep : roleOf(roles, id) === "guest")).sort();
}

/** The relay's list without the phones this browser removed; ``again``: those it still lists. */
export function splitRemoved(everyone: DevicePresence[], removed: string[]): { list: DevicePresence[]; again: string[] } {
  const again = everyone.map((d) => d.device_id).filter((id) => removed.includes(id));
  return { list: everyone.filter((d) => !again.includes(d.device_id)), again };
}

/** What each phone is called here: the name it gave, and that name or "iPhone 2". */
export type Names = Record<string, [given: string, label: string]>;

/** The phones with their names here: two that say "iPhone" are told apart, and nobody who joins
 * later renames the ones who were here first (pc-daemon/roles.py ``label``). */
export function nameAll(names: Names, list: readonly DevicePresence[]): { names: Names; list: DevicePresence[]; changed: boolean } {
  const next = Object.fromEntries(Object.entries(names).filter(([id]) => list.some((d) => d.device_id === id)));
  let changed = Object.keys(next).length !== Object.keys(names).length;
  const named = list.map((d) => {
    const given = d.name.trim() || "Phone";
    if (next[d.device_id]?.[0] !== given) {
      delete next[d.device_id];
      const taken = new Set(Object.values(next).map(([, label]) => label.toLowerCase()));
      let label = given;
      for (let n = 2; taken.has(label.toLowerCase()); n++) label = /\d$/.test(given) ? `${given} (${n})` : `${given} ${n}`;
      next[d.device_id] = [given, label];
      changed = true;
    }
    return { ...d, name: next[d.device_id]![1] };
  });
  return { names: next, list: named, changed };
}
