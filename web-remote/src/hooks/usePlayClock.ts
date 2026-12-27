import { useEffect, useLayoutEffect, useReducer, useState } from "react";

/** The TV rounds its reports and they take a moment: a smaller step back than this is not shown. */
const JITTER_S = 2;
/** After a jump from here the TV's reports lag: this long, only one near the new place counts. */
const LAG_MS = 2500;
const NEAR_S = 4;

interface Clock {
  /** What the TV last said. */
  reported: number;
  running: boolean;
  /** Where it was, and when (this phone's clock). */
  from: number;
  at: number;
  /** The time it is drawn for. */
  now: number;
  /** Someone here jumped: until then the TV may still say the old place, kept in case it stays so. */
  jump: { until: number; old: number; heard: number } | null;
}
type Event = { type: "tick"; now: number } | { type: "report"; position: number; running: boolean; now: number } | { type: "jump"; to: number; now: number };

const shown = (c: Clock, now: number): number => c.from + (c.running ? Math.max(0, now - c.at) / 1000 : 0);

function step(clock: Clock, event: Event): Clock {
  if (event.type === "jump") {
    const old = clock.jump?.old ?? shown(clock, event.now);
    return { ...clock, from: event.to, at: event.now, now: event.now, jump: { until: event.now + LAG_MS, old, heard: clock.jump?.heard ?? event.now } };
  }
  if (event.type === "tick") {
    const { jump, running } = clock;
    if (!jump || event.now < jump.until) return { ...clock, now: event.now };
    // the TV never went there: back to where it says it is
    return { ...clock, from: jump.old + (running ? (event.now - jump.heard) / 1000 : 0), at: event.now, now: event.now, jump: null };
  }
  const { position, running, now } = event;
  const here = shown(clock, now);
  if (clock.jump && now < clock.jump.until && Math.abs(position - here) > NEAR_S)
    return { ...clock, reported: position, running, from: here, at: now, now, jump: position === clock.reported ? clock.jump : { ...clock.jump, old: position, heard: now } };
  // only "paused" or "playing": it stops, or goes on, where it is
  const same = position === clock.reported;
  const jitter = running && clock.running && here > position && here - position < JITTER_S;
  return { reported: position, running, from: same || jitter ? here : position, at: now, now, jump: null };
}

/**
 * Where the video is, in seconds, between the TV's reports. While the TV is out of reach the
 * clock on screen stands still, but the time goes on: back again, it shows where the video is by
 * now and not where it was. The second one moves it at once, for a jump made on this phone.
 */
export function usePlayClock(position: number, running: boolean, stale: boolean): [number, (to: number) => void] {
  const [clock, tell] = useReducer(step, undefined, () => {
    const now = Date.now();
    return { reported: position, running, from: position, at: now, now, jump: null };
  });
  const [jumpTo] = useState(() => (to: number) => tell({ type: "jump", to, now: Date.now() }));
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
  const until = clock.jump?.until;
  useEffect(() => {
    if (until === undefined) return;
    const id = setTimeout(() => tell({ type: "tick", now: Date.now() }), Math.max(0, until - Date.now()));
    return () => clearTimeout(id);
  }, [until]);
  return [shown(clock, clock.now), jumpTo];
}
