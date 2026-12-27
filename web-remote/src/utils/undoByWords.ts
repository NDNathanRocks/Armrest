import type { RoomSnapshot } from "../state/roomReducer";

/** The room as it was when words were sent from this phone. */
export interface Said {
  text: string;
  at: number;
  room: Pick<RoomSnapshot, "volume" | "muted" | "timers" | "tabs" | "now_playing">;
  /** Where the film was then: the TV reports it every few seconds only. */
  place: number;
  /** The question they answered: "7 am" made a timer, "40" set the volume. */
  asked?: string;
}

export type Undone =
  | { kind: "volume"; level: number }
  | { kind: "mute" }
  | { kind: "timer"; id: string }
  | { kind: "tab"; id: string }
  | { kind: "seek"; to: number }
  | { kind: "play" };

const TIMER = /timer|remind|alarm|wake/i;
const LOUD = /\bvol\b|volume|loud|quiet|mute|sound|silence|\bturn (?:it|the \w+)? ?(?:all the way )?(?:up|down)\b/i;
const JUMP = /\b(?:skip|forward|rewind|jump|seek|restart|start over|beginning|go to (?:minute |the )?\d[\d:.]*\w*|(?:play|start) from|back (?:to )?(?:\d[\d:.]*\w*|an? |half|the start)|go back|(?:minutes?|seconds?) back)\b/i;

/** A jump, and not the film simply playing on. */
const JUMPED_S = 5;

/**
 * What takes back words said a moment ago: the difference they made, if it is of the kind they
 * asked for (a friend may have changed something else meanwhile). Null when nothing can.
 */
export function undoSaid({ text, at, room: before, place: from, asked = "" }: Said, room: Said["room"], place: number, now: number): Undone | null {
  if (/how loud/i.test(asked) || LOUD.test(text)) {
    if (room.volume !== before.volume) return { kind: "volume", level: before.volume };
    if (room.muted !== before.muted) return { kind: "mute" };
  }
  if (/how long|when should/i.test(asked) || TIMER.test(text) || /sleep|\b(?:in|at) (?:\d|an? |half|noon|midnight)|\d (?:h|m|s)/i.test(text)) {
    const added = room.timers.filter((t) => t.action !== "shutdown" && !before.timers.some((b) => b.timer_id === t.timer_id));
    if (added.length === 1) return { kind: "timer", id: added[0]!.timer_id };
  }
  if (/\bclose\b/i.test(text)) {
    const closed = before.tabs.filter((b) => !room.tabs.some((t) => t.id === b.id));
    if (closed.length === 1) return { kind: "tab", id: closed[0]!.id };
  }
  const [was, is] = [before.now_playing, room.now_playing];
  if (was && is && was.title === is.title) {
    const playedOn = from + (was.is_playing ? (now - at) / 1000 : 0);
    if (!TIMER.test(text) && JUMP.test(text) && Math.abs(place - playedOn) > JUMPED_S) return { kind: "seek", to: Math.max(0, Math.round(from)) };
    if (/pause|play|resume|stop|continue/i.test(text) && !!was.is_playing !== !!is.is_playing) return { kind: "play" };
  }
  return null;
}
