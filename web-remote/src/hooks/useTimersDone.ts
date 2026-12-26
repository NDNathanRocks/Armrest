import { useEffect, useRef } from "react";
import type { TimerInfo } from "../contracts.gen";
import { BY_THE_CLOCK } from "../utils/timerAgain";

/** The TV takes a finished timer off its list a moment before or after its time. */
const EARLY_MS = 1500;
/** A phone that slept through the end is told, unless that was long ago. */
const LATE_MS = 120_000;

/** What the phones say when a timer ran out. */
export function timeIsUp({ action, label }: TimerInfo): string {
  if (action === "pause") return "Sleep timer: time's up, the TV pauses";
  if (action === "sleep_display") return "Sleep timer: time's up, the screen goes off";
  if (BY_THE_CLOCK.test(label)) return `It's ${label.toLowerCase()}`;
  return `Time's up: ${label}`;
}

/** Tells of every bell once, also when this phone comes back late or was only just opened. */
export function useBells(ringing: TimerInfo[], onBell: (timer: TimerInfo) => void): void {
  const told = useRef<ReadonlySet<string>>(new Set());
  const latest = useRef(onBell);
  useEffect(() => {
    latest.current = onBell;
  });
  useEffect(() => {
    const before = told.current;
    told.current = new Set(ringing.map((t) => t.timer_id));
    for (const t of ringing) if (!before.has(t.timer_id)) latest.current(t);
  }, [ringing]);
}

/** Tells of timers that ran out (not of those someone cancelled). */
export function useTimersDone(timers: TimerInfo[], roomId: string | null, now: () => number, onDone: (timer: TimerInfo) => void): void {
  const before = useRef<{ roomId: string | null; timers: TimerInfo[] }>({ roomId: null, timers: [] });
  const latest = useRef({ now, onDone });
  useEffect(() => {
    latest.current = { now, onDone };
  });
  useEffect(() => {
    const was = before.current;
    before.current = { roomId, timers };
    if (was.roomId !== roomId) return;
    const here = new Set(timers.map((t) => t.timer_id));
    for (const t of was.timers) {
      const over = latest.current.now() - t.ends_at * 1000;
      if (!here.has(t.timer_id) && t.action !== "shutdown" && over > -EARLY_MS && over < LATE_MS) latest.current.onDone(t);
    }
  }, [timers, roomId]);
}
