import { useEffect, useLayoutEffect, useReducer } from "react";

/** The TV rounds its reports and they take a moment: a smaller step back than this is not shown. */
const JITTER_S = 2;

interface Clock {
  /** What the TV last said. */
  reported: number;
  running: boolean;
  /** Where it was, and when (this phone's clock). */
  from: number;
  at: number;
  /** The time it is drawn for. */
  now: number;
}
type Event = { type: "tick"; now: number } | { type: "report"; position: number; running: boolean; now: number };

const shown = (c: Clock, now: number): number => c.from + (c.running ? Math.max(0, now - c.at) / 1000 : 0);

function step(clock: Clock, event: Event): Clock {
  if (event.type === "tick") return { ...clock, now: event.now };
  const { position, running, now } = event;
  const here = shown(clock, now);
  // only "paused" or "playing": it stops, or goes on, where it is
  const same = position === clock.reported;
  const jitter = running && clock.running && here > position && here - position < JITTER_S;
  return { reported: position, running, from: same || jitter ? here : position, at: now, now };
}

/**
 * Where the video is, in seconds, between the TV's reports. While the TV is out of reach the
 * clock on screen stands still, but the time goes on: back again, it shows where the video is by
 * now and not where it was.
 */
export function usePlayClock(position: number, running: boolean, stale: boolean): number {
  const [clock, tell] = useReducer(step, undefined, () => {
    const now = Date.now();
    return { reported: position, running, from: position, at: now, now };
  });
  const seen = clock.reported === position && clock.running === running;
  useLayoutEffect(() => {
    if (!seen) tell({ type: "report", position, running, now: Date.now() });
  }, [seen, position, running]);
  const ticking = running && !stale;
  useEffect(() => {
    if (!ticking) return;
    const tick = () => tell({ type: "tick", now: Date.now() });
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [ticking]);
  return shown(clock, clock.now);
}
