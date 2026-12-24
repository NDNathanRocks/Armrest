import type { AgentInfo } from "../contracts.gen";
import type { QuickAction } from "../protocol";
import { versionAtLeast } from "./version";

/** What the TV's agent can do (contracts.py Capability). */
export type Capability = NonNullable<AgentInfo["capabilities"]>[number];
export type AgentKind = AgentInfo["kind"];

/**
 * The phone does not care which agent runs the TV (Windows app, Mac app or the browser
 * extension), only what it can do. Agents since 0.8.0 list that; an older Windows PC sends no
 * list, so it is worked out from its version, exactly as the phone did before.
 */
export interface Abilities {
  kind: AgentKind;
  name: string;
  has: (cap: Capability) => boolean;
  /** A whole-computer feature this agent lacks but the desktop app has: say where to get it. */
  needsApp: (cap: Capability) => boolean;
  /** For finer gates inside a capability on PCs before 0.8.0 (they list nothing). */
  atLeast: (version: string) => boolean;
}

/** Only the desktop app can do these: on the extension the phone says "Get the Armrest app". */
const WHOLE_COMPUTER: ReadonlySet<Capability> = new Set<Capability>([
  "touchpad",
  "keyboard",
  "system_volume",
  "app_media",
  "power",
  "display_sleep",
  "assistant",
  "voice_audio",
  "voice_replies",
]);

// The version each feature first shipped in, for Windows PCs before 0.8.0 (no capability list).
const LEGACY: readonly (readonly [Capability, string])[] = [
  ["media", "0"],
  ["system_volume", "0"],
  ["tabs", "0"],
  ["fullscreen", "0"],
  ["subtitles", "0"],
  ["skip_ad", "0"],
  ["scroll", "0"],
  ["assistant", "0"],
  ["voice_audio", "0"],
  ["voice_replies", "0"],
  ["touchpad", "0"],
  ["keyboard", "0"],
  ["display_sleep", "0"],
  ["tv_qr", "0"],
  ["bookmarks", "0"],
  ["timers", "0"],
  ["adblock", "0"],
  ["panic", "0"],
  ["sliders", "0.3.0"],
  ["apps", "0.4.0"],
  ["speed", "0.4.0"],
  ["power", "0.6.0"],
  ["share", "0.6.0"],
  ["app_media", "0.6.0"],
  ["invite", "0.8.0"],
];

export function legacyCapabilities(version: string): Set<Capability> {
  // No version: a PC from before versions were sent (the first releases) has only the basics.
  const known = /^\d/.test(version);
  return new Set(LEGACY.filter(([, since]) => since === "0" || (known && versionAtLeast(version, since))).map(([cap]) => cap));
}

/**
 * What to draw before the TV has answered: what it could do last time (rememberAgent), else a
 * current Windows PC. Guessing an old PC showed the old controls and then swapped in the new
 * ones, which looked like an old version of the app loading first.
 */
export const CURRENT_PC: AgentRoom = { agent: null, daemon_version: "0.8.0" };

type AgentRoom = { agent?: AgentInfo | null; daemon_version: string };
const AGENT_KEY = "cj.agents.v1";

function readAgents(): Record<string, AgentRoom> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(AGENT_KEY) ?? "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, AgentRoom>) : {};
  } catch {
    return {};
  }
}

/** Keep what a TV's agent can do, to draw the right controls before it answers next time. */
export function rememberAgent(roomId: string, room: AgentRoom): void {
  const known = readAgents();
  const entry: AgentRoom = { agent: room.agent ?? null, daemon_version: room.daemon_version };
  if (JSON.stringify(known[roomId]) === JSON.stringify(entry)) return;
  try {
    localStorage.setItem(AGENT_KEY, JSON.stringify({ ...known, [roomId]: entry }));
  } catch {
    /* private mode: the first paint just assumes a current PC */
  }
}

/** What this TV's agent could do last time, if this phone has seen it. */
export function recallAgent(roomId: string | null | undefined): AgentRoom | null {
  if (!roomId) return null;
  const entry = readAgents()[roomId];
  return entry && typeof entry.daemon_version === "string" ? entry : null;
}

const GUEST_KEY = "cj.guest.v1";
const WELCOMED_KEY = "cj.guestWelcome.v1";

function readRooms(key: string): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(raw) ? raw.filter((r): r is string => typeof r === "string") : [];
  } catch {
    return [];
  }
}

/** Was this phone a guest on that TV last time? The page is drawn that way until the TV answers. */
export const recallGuest = (roomId: string | null | undefined): boolean => !!roomId && readRooms(GUEST_KEY).includes(roomId);

/** Has this phone read what a guest may do on that TV? */
export const wasWelcomed = (roomId: string | null | undefined): boolean => !!roomId && readRooms(WELCOMED_KEY).includes(roomId);

export function markWelcomed(roomId: string): void {
  try {
    localStorage.setItem(WELCOMED_KEY, JSON.stringify([...readRooms(WELCOMED_KEY), roomId]));
  } catch {
    /* private mode: it shows again next visit */
  }
}

export function rememberGuest(roomId: string, guest: boolean): void {
  const rooms = readRooms(GUEST_KEY);
  if (rooms.includes(roomId) === guest) return;
  try {
    localStorage.setItem(GUEST_KEY, JSON.stringify(guest ? [...rooms, roomId] : rooms.filter((r) => r !== roomId)));
  } catch {
    /* private mode */
  }
}

export function abilitiesOf(room: { agent?: AgentInfo | null; daemon_version: string }): Abilities {
  const agent = room.agent;
  const caps: Set<string> = agent ? new Set(agent.capabilities ?? []) : legacyCapabilities(room.daemon_version);
  const kind: AgentKind = agent?.kind ?? "windows";
  return {
    kind,
    name: agent?.name ?? "",
    has: (cap) => caps.has(cap),
    needsApp: (cap) => kind === "extension" && WHOLE_COMPUTER.has(cap) && !caps.has(cap),
    atLeast: (version) => agent != null || versionAtLeast(room.daemon_version, version),
  };
}

/** Old PCs (and tests) that only know a version. */
export const legacyAbilities = (version: string): Abilities => abilitiesOf({ daemon_version: version });

/** The capability a button needs; buttons every agent understands need none. */
export function actionCapability(action: QuickAction): Capability | null {
  switch (action) {
    case "sleep_display":
      return "display_sleep";
    case "show_qr":
      return "tv_qr";
    case "panic":
      return "panic";
    case "fullscreen":
    case "exit_fullscreen":
      return "fullscreen";
    case "subtitles":
      return "subtitles";
    case "skip_ad":
      return "skip_ad";
    case "scroll_up":
    case "scroll_down":
      return "scroll";
    case "back":
    case "forward":
    case "reload":
    case "new_tab":
    case "next_tab":
    case "prev_tab":
    case "close_tab":
    case "duplicate_tab":
      return "tabs";
    case "pc_lock":
    case "pc_sleep":
    case "pc_shutdown":
    case "pc_cancel_shutdown":
      return "power";
    case "open_url":
      return "share";
    case "invite":
      return "invite";
    case "volume_set":
    case "seek_to":
      return "sliders";
    default:
      return null;
  }
}
