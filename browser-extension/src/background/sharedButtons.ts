/**
 * This TV's button gallery (the desktop app's pc-daemon/shared_buttons.py): buttons an owner's
 * phone shares with every phone of the TV. Pure, so the rules are tested without Chrome; the
 * service worker keeps the list in chrome.storage and in the room state.
 */
import { keyComboAllowed, REMOTE_KEY } from "../agent/policy";

export const MAX_SHARED_BUTTONS = 24;
const MAX_SHARE_ARG = 12_000;
const MODS = ["ctrl", "alt", "shift"] as const;
type Mod = (typeof MODS)[number];
export const SHARED_ID = /^sb_[A-Za-z0-9]{4,24}$/;

export interface Draft {
  label: string;
  kind: "key" | "say";
  key?: string;
  mods?: Mod[];
  text?: string;
}

export interface SharedButton extends Draft {
  id: string;
  by: string;
}

/** The buttons_share argument, checked as strictly as the desktop app checks it; null if bad. */
export function parseDrafts(raw: unknown): Draft[] | null {
  if (typeof raw !== "string" || raw.length > MAX_SHARE_ARG) return null;
  let items: unknown;
  try {
    items = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_SHARED_BUTTONS) return null;
  const out: Draft[] = [];
  for (const item of items) {
    const d = draft(item);
    if (!d) return null;
    out.push(d);
  }
  return out;
}

function draft(v: unknown): Draft | null {
  if (typeof v !== "object" || v === null) return null;
  const c = v as Record<string, unknown>;
  const allowed = new Set(["label", "kind", "key", "mods", "text"]);
  if (Object.keys(c).some((k) => !allowed.has(k))) return null;
  const label = c.label === undefined ? "" : c.label;
  if (typeof label !== "string" || label.length > 40) return null;
  if (c.kind === "say") {
    if (typeof c.text !== "string" || !c.text.trim() || c.text.length > 200 || c.key != null) return null;
    if (c.mods !== undefined && !(Array.isArray(c.mods) && c.mods.length === 0)) return null;
    return { label, kind: "say", text: c.text };
  }
  if (c.kind === "key") {
    if (typeof c.key !== "string" || !REMOTE_KEY.test(c.key) || c.text != null) return null;
    const mods = c.mods ?? [];
    if (!Array.isArray(mods) || mods.length > 3 || !mods.every((m) => (MODS as readonly unknown[]).includes(m))) return null;
    return { label, kind: "key", key: c.key, mods: mods as Mod[] };
  }
  return null;
}

/** What a button does: two that do the same are one button in the gallery. */
export function signature(b: Draft): string {
  if (b.kind === "say") return `say:${(b.text ?? "").toLowerCase().split(/\s+/).filter(Boolean).join(" ")}`;
  return `key:${b.key}:${MODS.filter((m) => b.mods?.includes(m)).join("+")}`;
}

export interface ShareOutcome {
  items: SharedButton[];
  added: number;
  known: number;
  full: boolean;
}

/** Add drafts to the gallery: duplicates take the new name, shortcuts the TV refuses are left
 * out, and nothing is pushed out to make room. */
export function share(items: readonly SharedButton[], drafts: readonly Draft[], by: string, newId: () => string): ShareOutcome {
  const next = [...items];
  let added = 0;
  let known = 0;
  let full = false;
  for (const d of drafts) {
    if (d.kind === "key" && !keyComboAllowed(d.key ?? "", d.mods ?? [])) continue;
    const at = next.findIndex((b) => signature(b) === signature(d));
    if (at >= 0) {
      known++;
      if (d.label && d.label !== next[at]!.label) next[at] = { ...next[at]!, label: d.label };
      continue;
    }
    if (next.length >= MAX_SHARED_BUTTONS) {
      full = true;
      continue;
    }
    const base = { id: newId(), by: by.slice(0, 64), label: d.label.trim() };
    next.push(d.kind === "say" ? { ...base, kind: "say", text: d.text!.trim() } : { ...base, kind: "key", key: d.key!, mods: MODS.filter((m) => d.mods?.includes(m)) });
    added++;
  }
  return { items: next, added, known, full };
}

export function shareMessage(o: ShareOutcome): { ok: boolean; message: string } {
  if (o.added === 0 && o.full) return { ok: false, message: `This TV already has ${MAX_SHARED_BUTTONS} shared buttons. Remove one first.` };
  if (o.added === 0) return o.known ? { ok: true, message: "Already on this TV" } : { ok: false, message: "Those shortcuts can't be shared" };
  return { ok: true, message: `Shared ${o.added} button${o.added === 1 ? "" : "s"} with every phone here` };
}

/** A stored gallery: only well-formed entries survive (damaged storage is an empty gallery). */
export function loadShared(raw: unknown): SharedButton[] {
  if (!Array.isArray(raw)) return [];
  const out: SharedButton[] = [];
  for (const v of raw) {
    if (typeof v !== "object" || v === null) continue;
    const { id, by, ...rest } = v as Record<string, unknown>;
    const d = draft(rest);
    if (d && typeof id === "string" && SHARED_ID.test(id) && typeof by === "string") out.push({ ...d, id, by: by.slice(0, 64) });
  }
  return out.slice(0, MAX_SHARED_BUTTONS);
}
