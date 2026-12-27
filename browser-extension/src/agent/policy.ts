/**
 * The same rules as the desktop app (pc-daemon/agent/policy.py and remote_input.py), so pairing,
 * guests and remote input behave alike on every agent.
 */
import type { ArgValue } from "./fastpath";

/** Opened from phrases ("open netflix"): first-party streaming hosts only. */
export const MEDIA_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "netflix.com",
  "www.netflix.com",
  "open.spotify.com",
  "disneyplus.com",
  "www.disneyplus.com",
  "primevideo.com",
  "www.primevideo.com",
  "twitch.tv",
  "www.twitch.tv",
  "app.plex.tv",
  "crunchyroll.com",
  "www.crunchyroll.com",
  "hulu.com",
  "www.hulu.com",
  "play.max.com",
  "tv.apple.com",
]);

/** What a guest phone may not do: drive the keyboard, reset the QR, change this TV's settings,
 * delete saved pages, or power. Media, volume, search and streaming sites stay open. */
// show_qr too: a guest scanning the pairing QR with another phone would come back as an owner
export const GUEST_BLOCKED_OPS = new Set(["press_key", "type", "qr_control", "show_qr", "browser_pref", "voice_pref", "power"]);
export const GUEST_REFUSAL = "Guests can't do that. Ask the person who owns this TV.";

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function urlAllowed(url: string): boolean {
  const u = parse(url);
  return !!u && u.protocol === "https:" && !u.username && MEDIA_HOSTS.has(u.hostname.toLowerCase());
}

/**
 * The TV page's address as every phone of the room may see it, for "Watch on this phone" (as
 * pc-daemon/service.py shareable_url). A login or reset link can carry secrets, so: no
 * user:password@, no #fragment, and the ?query only on the media sites (YouTube needs ?v=).
 */
export function shareableUrl(url: string): string | null {
  const u = parse(url);
  if (!u || (u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) return null;
  const bare = `${u.protocol}//${u.host}${u.pathname}`;
  const shared = u.search && urlAllowed(bare) ? bare + u.search : bare;
  return shared.length <= 2048 ? shared : null;
}

/** A link a phone's owner shared: any http(s) page, no logins in it, nothing the browser runs. */
export function sharedUrlAllowed(url: string): boolean {
  const u = parse(url);
  return !!u && (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname && !u.username;
}

export function guestRefusal(steps: { op: string; args: Record<string, ArgValue> }[]): string | null {
  for (const { op, args } of steps) {
    if (GUEST_BLOCKED_OPS.has(op)) return GUEST_REFUSAL;
    if (op === "bookmark" && args["action"] === "remove") return GUEST_REFUSAL;
    if (op === "open_url" && !urlAllowed(String(args["url"] ?? ""))) return "Guests can share links from streaming sites only.";
  }
  return null;
}

// --------------------------------------------------------------------------- remote input
export const REMOTE_KEY = /^(?:[a-z0-9=-]|enter|backspace|delete|tab|esc|space|left|right|up|down|home|end|pageup|pagedown|f[1-9]|f1[0-2])$/;
export const MAX_TYPED_CHARS = 200;
const DENIED = new Set(["ctrl+shift+esc", "ctrl+esc", "alt+esc", "alt+f4", "ctrl+shift+delete", "ctrl+shift+backspace"]);
const ORDER = ["ctrl", "alt", "shift"];

export function keyComboAllowed(key: string, mods: readonly string[]): boolean {
  if (!REMOTE_KEY.test(key)) return false;
  const held = new Set(mods);
  if ([...held].some((m) => !ORDER.includes(m))) return false;
  if (held.has("ctrl") && held.has("alt")) return false;
  const chord = [...ORDER.filter((m) => held.has(m)), key].join("+");
  return !DENIED.has(chord);
}

export function sanitizeTypedText(text: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\r\n|\r/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
  return Array.from(clean).slice(0, MAX_TYPED_CHARS).join(""); // whole characters, as the phone counts them
}
