import type { AgentInfo, Bookmark, SharedButton, TabEntry, TabInfo, TierUsed } from "../contracts.gen";
import { cancelledText, FIVE, timerAgain, timersAgain } from "../utils/timerAgain";
import type { DevicePresence, Incoming, NowPlaying, TimerInfo, VoicePrefs } from "../protocol";

/**
 * "rejected" is definitive (the relay or PC said pair.denied). "unreachable" is what repeated
 * handshake failures look like: a revoked token, an API throttle and a dead Wi-Fi are
 * indistinguishable from a browser, so it must never claim the pairing is gone.
 */
export type Connection = "idle" | "connecting" | "online" | "offline" | "unreachable" | "rejected";

export interface RoomSnapshot {
  pc_online: boolean;
  mode: "cloud" | "lan";
  now_playing: NowPlaying | null;
  /** The web page on the TV, for "Watch on this phone" (null: none, or a PC that does not say). */
  tab: TabInfo | null;
  /** The TV browser's open tabs, the one on screen first (PC 0.9.0+, "tab_list"). */
  tabs: TabEntry[];
  volume: number;
  muted: boolean;
  timers: TimerInfo[];
  /** Those that ran out and nobody has answered (none from an older PC). */
  ringing: TimerInfo[];
  queue_depth: number;
  driver: string | null;
  devices: DevicePresence[];
  /** The PC allows the touchpad/keyboard (CJ_REMOTE_INPUT). */
  remote_input: boolean;
  /** Spoken replies, saved on the PC so every phone shows the same choice. */
  voice: VoicePrefs;
  /** Browsing preferences, saved on the PC. */
  browser: { adblock: boolean };
  /** Pages saved on the PC with "Save this page". */
  bookmarks: Bookmark[];
  /** This TV's button gallery: buttons an owner's phone shared (PC 0.9.0+, "shared_buttons"). */
  shared_buttons: SharedButton[];
  /** The PC app version (empty for a PC older than 0.3.0, which does not report it). */
  daemon_version: string;
  /** The TV's screen was turned off from a phone (never from an older PC). */
  screen_off: boolean;
  /** A newer released version, when the PC's daily check found one. */
  update_available: string | null;
  /** Which agent runs this TV and what it can do (0.8.0+; null: an older Windows PC). */
  agent: AgentInfo | null;
  rev: number;
}

/** One line of the on-phone debug log. `at` is ms since the epoch (0 = unknown). */
export interface LogEntry {
  id: string;
  at: number;
  level: "ok" | "error" | "info";
  text: string;
  /** Extra lines: what the PC heard. */
  detail?: string;
  /** Which step failed and why, how it was done and how long it took: for a bug report (Copy). */
  tech?: string;
  /** Another phone's doing: its id. */
  who?: string;
}

export interface Toast {
  id: string;
  kind: "ok" | "error" | "info";
  text: string;
  mine: boolean;
  /** A one-tap follow-up the PC offers ("open a new tab and search?"): sent as a text command. */
  suggest?: { label: string; text: string };
  /** This needs the desktop app (the TV runs the browser extension): link to where to get it. */
  getApp?: boolean;
  /** A tab this phone just closed: "Undo" opens its page again. */
  undoTab?: string;
  /** A timer this phone just cancelled: "Undo" says these words, which start it again. */
  undoSay?: string;
  /** A pairing code or QR that did not work: a phone without a TV reads this in the form itself. */
  code?: boolean;
  /** Another phone's doing: its id ("iPhone: Paused"). */
  by?: string;
  /** This friend has just joined. */
  friend?: string;
  /** ...and its id, for its colour. */
  friendId?: string;
  /** An answer to words typed or said on this phone. */
  typed?: boolean;
  /** An answer in words, and nothing done: no tick beside it. */
  told?: boolean;
  /** The control that was pressed shows it already: said to a screen reader only. */
  quiet?: boolean;
  /** Nothing went out: there is no connection. Not said over the card that says why. */
  offline?: boolean;
  /** About this phone itself ("You're an owner now"): stays, whatever the others are doing. */
  news?: boolean;
  /** What it is about: a newer one about the same takes its place. */
  topic?: string;
  /** A timer ran out. */
  bell?: boolean;
  /** ...this one: answered on any phone, it stops on all. */
  timer?: string;
  /** ...and the words for five minutes more. */
  more?: string;
}

/** "Hand the remote to a friend": the TV's one-use pairing code, as this phone shows it. */
export interface InviteView {
  code: string;
  /** Seconds it still works for, counted from when it arrived (the sheet notes that moment). */
  expiresS: number;
  /** The reply's id: a new one means a new answer, even with the same code. */
  id: string;
}

/** A question from the assistant, waiting for the next thing this phone says or taps. */
export interface AskCard {
  id: string;
  question: string;
  choices: string[];
  /** Open the mic by itself: only after a spoken command. */
  listen: boolean;
  /** How long it stays open, counted from its arrival: the phone's clock may not match the PC's. */
  expiresMs: number;
}

export interface RoomView {
  connection: Connection;
  /** The assistant's open question for this phone, if any. */
  ask: AskCard | null;
  /** The last snapshot/patches from the PC. */
  room: RoomSnapshot;
  hasSnapshot: boolean;
  /** Relay presence (authoritative for who is connected) - null when there is no relay (LAN). */
  relayPcOnline: boolean | null;
  relayDevices: DevicePresence[] | null;
  /** command_id -> latest human-readable progress, for commands this phone issued. */
  pending: Record<string, string>;
  /** command_id -> when it was sent (ms), so a command the PC never answers can time out. */
  pendingAt: Record<string, number>;
  /** Last ping round trip in ms (null until measured): the touchpad warns on a slow link. */
  rttMs: number | null;
  /** A pairing code this phone asked for to hand the remote to a friend (PC 0.8.0+). */
  invite: InviteView | null;
  /** The invite request waiting for its answer: that answer is never a toast. */
  inviteAsked: string | null;
  /** Why the PC will not hand out a code right now (a guest phone is connected): shown on the sheet. */
  inviteBlocked: string | null;
  toasts: Toast[];
  /** A patch arrived with a revision gap: ask the PC for a fresh snapshot. */
  needsSync: boolean;
  /** Recent ids of messages this phone sent, to recognise errors that answer them. */
  sent: string[];
  /** message id -> the command it carried, so an error that answers it also ends the command. */
  commandOf: Record<string, string>;
  /** command_id -> the words it was, while it runs. */
  textOf: Record<string, string>;
  /** The last words the TV could do nothing with, for the command bar to give back. */
  failed: { id: string; text: string } | null;
  /** The last words that did what they said, for the "Recent" row. */
  worked: { id: string; text: string } | null;
  /** The last thing the TV did here was a search: its results are there to choose from. */
  searched: boolean;
  /** Timers that are gone from the list: the words that start them again, and when (the TV's time). ``text``: what is said of a single one. */
  gone: { say: string; at: number; text: string } | null;
  /** A tab that is gone from the list, and when (the TV's time). */
  shut: { id: string; at: number } | null;
  /** How many things this phone has told the TV to do: "undo" means the last one only. */
  steps: number;
  /** Which step a command was that has no answer yet, and the latest steps that did nothing. */
  stepOf: Record<string, number>;
  idle: number[];
  /** Commands sent for words of this phone, as a button ("undo"): answered where the words were. */
  boxed: string[];
  /** command_id -> the page of the tab it closes, for "Undo". */
  undoOf: Record<string, string | { say: string }>;
  /** command_id -> the button it was. */
  buttonOf: Record<string, string>;
  /** Why the last pairing code did not work, until the next try. */
  codeProblem: string | null;
  /** How far this phone's clock is ahead of the TV's, in ms (timers are in the TV's time). */
  clockAheadMs: number;
  /** Recent requests for a pairing code: their answers belong to the invite sheet, never a toast. */
  invites: string[];
  /** Newest last. Bounded; shown by the Log button so problems can be debugged from the couch. */
  log: LogEntry[];
}

export type RoomAction =
  | { type: "connection"; connection: Connection; at?: number }
  | { type: "clear_log" }
  | { type: "sent"; messageId: string; commandId?: string; label?: string; at?: number; text?: string; undoTab?: string | { say: string }; button?: string; boxed?: boolean }
  | { type: "expire"; now: number; maxAgeMs: number }
  /** The connection died before anything sent since then was heard: those commands are gone. */
  | { type: "lost"; since: number; now: number }
  | { type: "clock"; aheadMs: number }
  | { type: "msg"; msg: Incoming }
  /** ``at``: also worth an entry in the log. */
  | { type: "toast"; toast: Toast; at?: number }
  | { type: "dismiss"; id: string }
  | { type: "dismiss_ask" }
  | { type: "synced" }
  | { type: "rtt"; ms: number }
  | { type: "invite_asked"; commandId: string }
  | { type: "invite_closed" }
  | { type: "reset" };

const MAX_TOASTS = 3;
const MAX_SENT = 40;
const MAX_IDLE = 20;
const MAX_LOG = 80;
/** How the TV carried a command out, for the activity log. */
const HOW: Record<TierUsed, string> = {
  dom: "on the page, ",
  js: "on the page, ",
  vision: "by looking at the screen, ",
  os: "on the computer, ",
  none: "",
};

export const emptyRoom: RoomSnapshot = {
  pc_online: false,
  mode: "cloud",
  now_playing: null,
  tab: null,
  tabs: [],
  volume: 50,
  muted: false,
  timers: [],
  ringing: [],
  queue_depth: 0,
  driver: null,
  devices: [],
  remote_input: true,
  voice: { enabled: true, style: "jarvis", voice: "british_male", buttons: false, engine: "none" },
  browser: { adblock: true },
  bookmarks: [],
  shared_buttons: [],
  daemon_version: "",
  screen_off: false,
  update_available: null,
  agent: null,
  rev: 0,
};

export const initialView: RoomView = {
  connection: "idle",
  ask: null,
  room: emptyRoom,
  hasSnapshot: false,
  relayPcOnline: null,
  relayDevices: null,
  pending: {},
  pendingAt: {},
  rttMs: null,
  invite: null,
  inviteAsked: null,
  inviteBlocked: null,
  toasts: [],
  needsSync: false,
  sent: [],
  commandOf: {},
  textOf: {},
  failed: null,
  worked: null,
  searched: false,
  gone: null,
  shut: null,
  steps: 0,
  stepOf: {},
  idle: [],
  boxed: [],
  undoOf: {},
  buttonOf: {},
  codeProblem: null,
  clockAheadMs: 0,
  invites: [],
  log: [],
};

/** Message time in ms (the sender stamps seconds; 0 when missing). */
function msgTime(msg: { ts: number }): number {
  return msg.ts > 0 ? Math.round(msg.ts * 1000) : 0;
}

function withLog(view: RoomView, entry: LogEntry): RoomView {
  return { ...view, log: [...view.log, entry].slice(-MAX_LOG) };
}

const CONNECTION_TEXT: Record<Connection, string> = {
  idle: "Not paired",
  connecting: "Connecting…",
  online: "Connected",
  offline: "Connection lost, trying again",
  unreachable: "Can't reach the TV, still trying",
  rejected: "Pairing was refused",
};

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** RFC 7386 JSON merge patch. null sets null (our nullable fields), arrays replace. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isPlain(patch)) return patch;
  const base: Record<string, unknown> = isPlain(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    base[key] = isPlain(value) && isPlain(base[key]) ? mergePatch(base[key], value) : value;
  }
  return base;
}

export function normalizeRoom(partial: Partial<RoomSnapshot>): RoomSnapshot {
  // `voice` is nested: an older PC sends none, a newer one may send only the fields that changed
  return {
    ...emptyRoom,
    ...partial,
    voice: { ...emptyRoom.voice, ...partial.voice },
    browser: { ...emptyRoom.browser, ...partial.browser },
  };
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

const TOO_FAST = "Easy there - too many taps. Wait a moment.";

/** The words of a command that failed, or what was there before when it had none (a button). */
function gaveUp(view: RoomView, commandId: string, id: string): RoomView["failed"] {
  const text = view.textOf[commandId];
  return text ? { id, text } : view.failed;
}

/** The command got its answer, whatever it was: nothing is pending for it any more. */
function settle(view: RoomView, commandId: string): RoomView {
  return { ...view, pending: omit(view.pending, commandId), pendingAt: omit(view.pendingAt, commandId) };
}

/** These commands will get no answer: stop waiting, say so, and give typed words back. */
function giveUp(view: RoomView, ids: string[], now: number, why: { id: string; said: string; text: string; detail: string }): RoomView {
  if (ids.length === 0) return view;
  const failed = ids.reduce<RoomView["failed"]>((kept, id) => gaveUp({ ...view, failed: kept }, id, why.id), view.failed);
  return withLog(
    {
      ...ids.reduce(settle, view),
      failed,
      idle: idly(view, ids),
      toasts: pushToast(view.toasts, { id: why.id, kind: "error", text: why.said, mine: true }),
    },
    { id: why.id, at: now, level: "error", text: why.text, detail: why.detail },
  );
}

/** A plain "Paused" makes way for the next one; a problem or a question stays until read. */
export const passing = (t: Toast): boolean => t.kind !== "error" && !t.suggest && !t.getApp && !t.undoTab && !t.undoSay && !t.news;

/** What a friend did, or that they came. */
export const friendly = (t: Toast): boolean => !!t.by || !!t.friend;

/** Buttons whose effect this phone shows by itself: the key, the slider or the list changes. */
const SHOWS_ITSELF = new Set(["mute", "vol_up", "vol_down", "tab_activate", "timer_cancel", "timer_seen", "set_role", "phone_remove"]);
/** The same, while there is something playing to show it on. */
const SHOWS_ON_PLAYER = new Set(["play_pause", "seek_fwd_10", "seek_back_10"]);
/** The TV's words for it. */
const TIMER_CANCELLED = "Timer cancelled";
const TIMERS_CANCELLED = /^(?:Timers|Alarms|Timers and alarms|Everything) cancelled/;
const GONE_MS = 3000;
/** The PC's and the extension's words for a closed tab. */
const TAB_CLOSED = new Set(["Tab closed", "Closed the tab"]);
/** The TV's words after a search. */
const SEARCHED = /^(?:Search(?:ed|ing)|Showing results)\b/;
/** The TV's words for what leaves a page of results as it is. */
const KEEPS_RESULTS = /\b(?:volume|muted?|unmuted|sound|louder|quieter|timers?|alarms?|screen (?:off|on)|pausing (?:in|at)|scrolled)\b/i;
/** Buttons that put another page in place of the results. */
const LEAVES_RESULTS = new Set(["open_url", "tab_activate", "tab_close", "tab_reopen", "new_tab", "next_tab", "prev_tab", "go_back", "back"]);
const showsItself = (view: RoomView, commandId: string): boolean => {
  const button = view.buttonOf[commandId] ?? "";
  return SHOWS_ITSELF.has(button) || (SHOWS_ON_PLAYER.has(button) && view.room.now_playing !== null);
};

/** The PC's words about its shutdown: a row with a button for owners says it already. */
const countsDown = (view: RoomView, message: string): boolean =>
  message.startsWith("Shutting down in") && (view.room.agent?.capabilities ?? []).includes("phone_remove");

const undoFor = (undo: string | { say: string } | undefined): Partial<Toast> => (!undo ? {} : typeof undo === "string" ? { undoTab: undo } : { undoSay: undo.say });

/** The TV's own words for a timer this phone has announced already (useTimersDone). */
const announced = (toasts: Toast[], message: string): Toast | undefined =>
  toasts.find((t) => t.bell && (t.text === message || (t.text.startsWith("Sleep timer: time's up") && message.startsWith("Sleep timer"))));

function pushToast(toasts: Toast[], toast: Toast): Toast[] {
  const next = toast.text.trim() ? toast : { ...toast, text: toast.kind === "error" ? "That didn't work" : "Done" };
  if (next.by && toasts.some((t) => t.news && !t.bell)) return toasts; // first what happened to this phone
  // the same problem twice is one problem
  // (what only a screen reader is told does not take away what is being read)
  const makesWay = (t: Toast) => passing(t) && ((passing(next) && !next.quiet) || !!next.news || !!next.undoTab || !!next.undoSay);
  const same = (t: Toast) => t.id === next.id || (!!next.topic && t.topic === next.topic) || (t.kind === "error" && next.kind === "error" && t.text === next.text);
  const kept = [...toasts.filter((t) => !same(t) && !makesWay(t)), next];
  while (kept.length > MAX_TOASTS) kept.splice(Math.max(0, kept.findIndex((t) => !t.bell)), 1); // a bell waits for its phone
  return kept;
}

const NODE_LABELS: Record<string, string> = {
  stt: "Listening",
  intent_router: "Understanding",
  dom_executor: "Doing it",
  vision_fallback: "Looking at the screen",
  post_action_verifier: "Checking",
  recovery_node: "Retrying",
};

export function progressText(node: string, status: string, detail: string): string {
  if (node === "stt" && status === "done" && detail) return `Heard: "${detail}"`;
  return `${NODE_LABELS[node] ?? node}...`;
}

export function roomReducer(view: RoomView, action: RoomAction): RoomView {
  switch (action.type) {
    case "reset":
      // keep the log: it explains how we got here. (And "undo" is not about another TV.)
      return { ...initialView, log: view.log, steps: view.steps + 1 };
    case "clear_log":
      return { ...view, log: [] };
    case "invite_asked":
      return { ...view, inviteAsked: action.commandId, invites: [...view.invites, action.commandId].slice(-MAX_SENT) };
    case "invite_closed":
      // whatever was still being asked no longer matters: it must not end as "No answer"
      return {
        ...view.invites.reduce(settle, view),
        invite: null,
        inviteAsked: null,
        inviteBlocked: null,
      };
    case "rtt":
      // smoothed, so one slow ping does not flash the warning
      return { ...view, rttMs: view.rttMs === null ? action.ms : Math.round(view.rttMs * 0.6 + action.ms * 0.4) };
    case "connection": {
      if (action.connection === view.connection) return view;
      const retried = action.connection === "connecting" || action.connection === "online";
      // an offer that needs the TV makes way for the news that it is out of reach
      // (and once it is back, nobody needs to hear that it was not)
      const toasts = view.toasts.filter((t) => (action.connection === "online" ? !t.offline : !t.suggest));
      const next = { ...view, connection: action.connection, toasts, codeProblem: retried ? null : view.codeProblem };
      return withLog(next, {
        id: `conn-${action.at ?? 0}-${action.connection}`,
        at: action.at ?? 0,
        level: action.connection === "online" ? "ok" : "info",
        text: CONNECTION_TEXT[action.connection],
      });
    }
    case "toast": {
      const told = {
        ...view,
        codeProblem: action.toast.code ? action.toast.text : view.codeProblem,
        toasts: pushToast(view.toasts, action.toast),
      };
      return action.at === undefined ? told : withLog(told, { id: action.toast.id, at: action.at, level: "ok", text: action.toast.text });
    }
    case "clock":
      return { ...view, clockAheadMs: action.aheadMs };
    case "dismiss_ask":
      return { ...view, ask: null };
    case "dismiss":
      return { ...view, toasts: view.toasts.filter((t) => t.id !== action.id) };
    case "synced":
      return { ...view, needsSync: false };
    case "sent": {
      const sent = [...view.sent, action.messageId].slice(-MAX_SENT);
      const pending = action.commandId
        ? { ...view.pending, [action.commandId]: action.label ?? "Sending..." }
        : view.pending;
      const pendingAt =
        action.commandId && action.at !== undefined
          ? { ...view.pendingAt, [action.commandId]: action.at }
          : view.pendingAt;
      const commandOf = Object.fromEntries(Object.entries(view.commandOf).filter(([id]) => sent.includes(id)));
      if (action.commandId) commandOf[action.messageId] = action.commandId;
      const textOf = Object.fromEntries(Object.entries(view.textOf).filter(([id]) => id in pending));
      if (action.commandId && action.text) textOf[action.commandId] = action.text;
      const undoOf = Object.fromEntries(Object.entries(view.undoOf).filter(([id]) => id in pending));
      if (action.commandId && action.undoTab) undoOf[action.commandId] = action.undoTab;
      const buttonOf = Object.fromEntries(Object.entries(view.buttonOf).filter(([id]) => id in pending));
      if (action.commandId && action.button) buttonOf[action.commandId] = action.button;
      // what went wrong before is not about this one
      // ...and to new words belongs a new answer: the last one must not look like it
      const words = !!action.text || !!action.boxed;
      const toasts = action.commandId ? view.toasts.filter((t) => t.kind !== "error" && !(words && (t.typed || (t.mine && (passing(t) || t.undoTab || t.undoSay))))) : view.toasts;
      const boxed = view.boxed.filter((id) => id in pending);
      if (action.commandId && action.boxed) boxed.push(action.commandId);
      const steps = view.steps + 1;
      const stepOf = Object.fromEntries(Object.entries(view.stepOf).filter(([id]) => id in pending));
      if (action.commandId) stepOf[action.commandId] = steps;
      return { ...view, steps, stepOf, boxed, toasts, sent, commandOf, textOf, undoOf, buttonOf, pending, pendingAt };
    }
    case "expire": {
      // The PC answers within ~25 s (its hard ceiling). A command still pending long after that
      // lost its result (dropped event, PC restart): stop showing a spinner forever.
      const stale = Object.keys(view.pending).filter(
        (id) => (view.pendingAt[id] ?? action.now) < action.now - action.maxAgeMs,
      );
      return giveUp(view, stale, action.now, {
        id: `expired-${action.now}`,
        said: "No answer from the PC - check the TV and try again",
        text: "No answer from the PC",
        detail: "The command was sent but no result came back. The PC may be asleep, or Armrest closed.",
      });
    }
    case "lost": {
      const gone = Object.keys(view.pending).filter((id) => (view.pendingAt[id] ?? 0) >= action.since);
      return giveUp(view, gone, action.now, {
        id: `lost-${action.now}`,
        said: "This phone lost its connection. Check the TV before you try again.",
        text: "Not delivered",
        detail: "Nothing was heard after sending it, so the connection was started again.",
      });
    }
    case "msg":
      return reduceMessage(view, action.msg);
  }
}

/** Words that never reached the TV did nothing: "undo" means what came before them. */
const idly = (view: RoomView, commands: string[]): number[] => [...view.idle, ...commands.flatMap((id) => (id in view.textOf ? (view.stepOf[id] ?? []) : []))].slice(-MAX_IDLE);

/** A bell that someone answered is over here too. */
function quietBells(view: RoomView): RoomView {
  const over = (t: Toast) => !!t.timer && !view.room.ringing.some((r) => r.timer_id === t.timer);
  return view.toasts.some(over) ? { ...view, toasts: view.toasts.filter((t) => !over(t)) } : view;
}

function reduceMessage(view: RoomView, msg: Incoming): RoomView {
  switch (msg.type) {
    case "state.snapshot":
      // A snapshot always wins, even with a lower rev: the PC may have restarted.
      return quietBells({ ...view, room: normalizeRoom(msg.payload as Partial<RoomSnapshot>), hasSnapshot: true, needsSync: false, searched: false });
    case "state.patch": {
      const rev = msg.payload["rev"];
      if (typeof rev !== "number" || rev <= view.room.rev) return view; // stale or malformed
      const merged = mergePatch(view.room, msg.payload) as RoomSnapshot;
      const left = view.room.timers.filter((t) => !merged.timers.some((m) => m.timer_id === t.timer_id));
      const back = !!view.room.agent?.capabilities?.includes("timer_back");
      const say = left.length === 1 ? timerAgain(left[0]!, msgTime(msg), back) : back ? timersAgain(left, msgTime(msg)) : undefined;
      if (say) {
        const text = left.length === 1 ? cancelledText(left[0]!) : "";
        const about = (t: Toast) => TIMERS_CANCELLED.test(t.text) || (!!text && t.text === TIMER_CANCELLED);
        // the news that a friend stopped it may have come first
        const told = view.toasts.map((t) => ((t.by || t.typed) && !t.undoSay && about(t) ? { ...t, text: t.text === TIMER_CANCELLED ? text : t.text, undoSay: say } : t));
        view = { ...view, toasts: told, gone: { say, at: msgTime(msg), text } };
      }
      // someone gave it five minutes more: the bell on the other phones is answered
      const fresh = merged.timers.filter((t) => !view.room.timers.some((m) => m.timer_id === t.timer_id));
      const answered = (t: Toast) =>
        !!t.more && fresh.some((n) => (t.more === "timer 5 minutes" || t.more!.endsWith(`: ${FIVE}`) ? n.label === FIVE : t.text.toLowerCase().endsWith(`: ${n.label.toLowerCase()}`)));
      if (view.toasts.some(answered)) view = { ...view, toasts: view.toasts.filter((t) => !answered(t)) };
      // a tab this phone closed, by words or by a key: the news may have come first here too
      const shut = view.room.tabs.filter((t) => t.url && !merged.tabs.some((m) => m.id === t.id));
      if (shut.length === 1 && view.room.agent?.capabilities?.includes("tab_reopen")) {
        const { id } = shut[0]!;
        const told = view.toasts.map((t) => (t.mine && !t.undoTab && TAB_CLOSED.has(t.text) ? { ...t, undoTab: id } : t));
        view = { ...view, toasts: told, shut: { id, at: msgTime(msg) } };
      }
      return quietBells({ ...view, room: normalizeRoom(merged), searched: view.searched && !merged.now_playing, needsSync: view.needsSync || rev > view.room.rev + 1 });
    }
    case "presence":
      return { ...view, relayDevices: msg.payload.devices ?? [], relayPcOnline: msg.payload.pc_online ?? false };
    case "agent.progress": {
      const { command_id, node, status, detail } = msg.payload;
      if (!(command_id in view.pending)) return view; // someone else's command
      return { ...view, pending: { ...view.pending, [command_id]: progressText(node, status, detail ?? "") } };
    }
    case "cmd.ack": {
      if (msg.payload.status !== "rejected") return view;
      if (!(msg.payload.command_id in view.pending)) return view; // a friend's: their phone says so
      const pending = omit(view.pending, msg.payload.command_id);
      const pendingAt = omit(view.pendingAt, msg.payload.command_id);
      // Say why: a phone that is too fast, or a TV that is swamped, needs different advice.
      const text =
        msg.payload.reason === "rate_limited"
          ? TOO_FAST
          : msg.payload.reason === "queue_full"
            ? "The TV is busy. Try again in a few seconds."
            : "Command rejected";
      const next = { ...view, pending, pendingAt, idle: idly(view, [msg.payload.command_id]), failed: gaveUp(view, msg.payload.command_id, msg.id), toasts: pushToast(view.toasts, { id: msg.id, kind: "error", text, mine: true }) };
      return withLog(next, { id: msg.id, at: msgTime(msg), level: "error", text, tech: `rejected: ${msg.payload.reason ?? "unknown"}` });
    }
    case "cmd.result": {
      const { command_id, ok, message, heard, detail, tier_used, latency_ms, suggest, ask, invite, by } = msg.payload;
      const mine = command_id in view.pending;
      // (an answer that came after this phone gave up waiting is still this phone's)
      const theirs = !!by && !mine && !Object.values(view.commandOf).includes(command_id);
      const said = mine ? undefined : announced(view.toasts, message);
      if (said) return { ...view, toasts: view.toasts.map((t) => (t === said ? { ...t, text: message } : t)) }; // once is enough; the TV knows best how it went
      if (invite || view.invites.includes(command_id)) {
        // an invite is shown by its sheet, never as a toast, and never on a friend's phone
        if (!view.invites.includes(command_id)) return view;
        const settled = settle(view, command_id);
        // the sheet asks again while it waits: a slow answer to an earlier try is as good
        if (invite && view.inviteAsked !== null) {
          return { ...settled, inviteAsked: null, invite: { code: invite.code, expiresS: invite.expires_s, id: msg.id } };
        }
        // not ready yet (ok false, no invite): the code on screen has just been used up, and the
        // sheet asks again in a moment
        return command_id === view.inviteAsked ? { ...settled, inviteAsked: null, invite: null } : settled;
      }
      if (theirs && !ok) return view; // what went wrong on a friend's phone is told there
      const pending = omit(view.pending, command_id);
      const pendingAt = omit(view.pendingAt, command_id);
      const typed = mine ? view.textOf[command_id] : undefined;
      const inBox = mine && (command_id in view.textOf || view.boxed.includes(command_id));
      const stopped = (theirs || inBox) && (message === TIMER_CANCELLED || TIMERS_CANCELLED.test(message)) && view.gone && Math.abs(msgTime(msg) - view.gone.at) < GONE_MS ? view.gone : undefined;
      const shut = mine && TAB_CLOSED.has(message) && !view.undoOf[command_id] && view.shut && Math.abs(msgTime(msg) - view.shut.at) < GONE_MS ? view.shut.id : undefined;
      const card: AskCard | null =
        mine && ask
          ? {
              id: msg.id,
              question: ask.question,
              choices: ask.choices ?? [],
              listen: ask.listen ?? false,
              expiresMs: (ask.expires_s ?? 60) * 1000,
            }
          : null;
      const next = {
        ...view,
        pending,
        pendingAt,
        idle: typed && (!ok || detail === "answer") && !ask ? idly(view, [command_id]) : view.idle, // nothing was done: "undo" means what came before
        failed: ok || !mine ? view.failed : gaveUp(view, command_id, msg.id),
        worked: ok && typed && !ask ? { id: msg.id, text: typed } : view.worked,
        gone: stopped ? null : view.gone,
        shut: shut ? null : view.shut,
        searched: ok && (typed || LEAVES_RESULTS.has(view.buttonOf[command_id] ?? "") || theirs) ? SEARCHED.test(message) || (view.searched && (detail === "answer" || KEEPS_RESULTS.test(message))) : view.searched,
        ask: mine ? card : view.ask, // my next result closes my open question
        // a friend is asked something: that is between them and the TV
        toasts: theirs && ask ? view.toasts : card ? view.toasts.filter((t) => !t.typed) : pushToast(view.toasts, {
          id: msg.id,
          kind: ok ? "ok" : "error",
          text: (message === TIMER_CANCELLED && stopped?.text) || message,
          mine,
          // only the phone that asked is offered the follow-up, not its friends
          ...(mine && suggest ? { suggest: { label: suggest.label, text: suggest.text } } : {}),
          ...(ok && detail === "answer" ? { told: true } : {}),
          ...(mine && !ok && detail === "needs_app" ? { getApp: true } : {}),
          ...(ok ? undoFor(view.undoOf[command_id]) : {}),
          ...(stopped ? { undoSay: stopped.say } : {}),
          ...(shut ? { undoTab: shut } : {}),
          ...(inBox ? { typed: true } : {}),
          ...(theirs ? { by } : {}),
          ...(ok && ((mine && !inBox && !view.undoOf[command_id] && showsItself(view, command_id)) || countsDown(view, message)) ? { quiet: true } : {}),
        }),
      };
      if (theirs) return withLog(next, { id: msg.id, at: msgTime(msg), level: "ok", text: message, who: by });
      if (!mine) return next;
      return withLog(next, {
        id: msg.id,
        at: msgTime(msg),
        level: ok ? "ok" : "error",
        text: message,
        ...(heard ? { detail: typed ? `Sent “${typed}”` : `You said “${heard}”` } : {}),
        tech: `${detail && detail !== "answer" ? `${detail}\n` : ""}${HOW[tier_used ?? "none"]}${Math.round(latency_ms ?? 0)} ms`,
      });
    }
    case "error": {
      // Errors broadcast by the PC for a friend's message carry that message's id: ignore those.
      // Touchpad moves are not tracked, so what stops the pointer altogether is always shown.
      if (msg.reply_to !== null && !view.sent.includes(msg.reply_to) && msg.payload.code !== "input_failed") return view;
      const command = msg.reply_to === null ? undefined : view.commandOf[msg.reply_to];
      if (command !== undefined && !(command in view.pending)) return view; // already answered
      if (command === undefined && msg.payload.code === "rate_limited") return view; // touchpad bursts: noise, not news
      if (command !== undefined) view = { ...settle(view, command), idle: idly(view, [command]), failed: gaveUp(view, command, msg.id) };
      if (msg.payload.code === "guest_present" || (msg.payload.code === "guest" && view.inviteAsked !== null)) {
        // the invite sheet says why, instead of a toast each time it would ask again
        return { ...view, inviteAsked: null, invite: null, inviteBlocked: msg.payload.message };
      }
      const text = msg.payload.code === "pc_offline" ? pcAway(view) : msg.payload.code === "rate_limited" ? TOO_FAST : msg.payload.message;
      return withLog(
        {
          ...view,
          toasts: pushToast(view.toasts, { id: msg.id, kind: "error", text, mine: true, ...(msg.payload.code === "needs_app" ? { getApp: true } : {}) }),
        },
        { id: msg.id, at: msgTime(msg), level: "error", text, tech: `code: ${msg.payload.code}` },
      );
    }
    case "pair.denied":
      return {
        ...view,
        connection: "rejected",
        toasts: pushToast(view.toasts, { id: msg.id, kind: "error", text: "Pairing failed: scan the QR code again", mine: true }),
      };
    case "pair.granted": // what was said about the last code no longer matters
      return { ...view, codeProblem: null, toasts: view.toasts.filter((t) => !t.code) };
    case "pong":
      return view; // handled by the connection layer
  }
}

/**
 * Devices to show: relay presence wins in cloud mode, the PC's own list in LAN mode. The relay
 * knows who is here but not who is a guest: only the PC does, so the roles come from its list.
 */
export function selectDevices(view: RoomView): DevicePresence[] {
  if (!view.relayDevices) return view.room.devices;
  const known = new Map(view.room.devices.map((d) => [d.device_id, d]));
  return view.relayDevices.map((d) => {
    const here = known.get(d.device_id); // its name here too: "iPhone 2"
    return here?.role ? { ...d, role: here.role, name: here.name || d.name, hue: here.hue } : d;
  });
}

/** The browser extension connects only when asked to, on the computer: say where. */
function pcAway(view: RoomView): string {
  const kind = view.room.agent?.kind;
  if (kind === "extension") return "Armrest is resting on the computer. Click its button in the browser, then Connect.";
  return kind ? "The PC is offline" : "The PC is offline. Using the browser extension? Press Connect there.";
}

/** The PC is "online" if the relay says so, or (LAN) if we hold a recent snapshot from it. */
export function selectPcOnline(view: RoomView): boolean {
  return view.relayPcOnline ?? (view.hasSnapshot && view.room.pc_online);
}
