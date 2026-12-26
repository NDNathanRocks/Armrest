import { useEffect, useState } from "react";
import { useListMotion } from "../hooks/useListMotion";
import type { TimerInfo } from "../protocol";
import { BY_THE_CLOCK } from "../utils/timerAgain";
import { Icon } from "./Icon";
import { Unfold } from "./Unfold";

/** How long it still takes; from an hour on nobody waits for the seconds ("1 h 28 min"). */
export function remainingLabel(endsAtSeconds: number, nowMs: number): string {
  const left = Math.max(0, Math.round(endsAtSeconds - nowMs / 1000));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** It rings at a time of the day: an alarm, not a timer. */
const isAlarm = (t: TimerInfo): boolean => t.action === "notify" && BY_THE_CLOCK.test(t.label);

/** So many timers, and how many more there are. */
const AT_A_GLANCE = 2;

interface Props {
  timers: TimerInfo[];
  now?: () => number;
  disabled?: boolean;
  /** Stop a timer before it ends (the TV lists "timer_cancel"). */
  onCancel?: (id: string) => void;
  /** A guest may stop a timer, not a shutdown. */
  guest?: boolean;
}

export function TimerList({ timers, now = Date.now, disabled = false, onCancel, guest = false }: Props) {
  const [tick, setTick] = useState(now());
  const ids = timers.map((t) => t.timer_id).join();
  const [seen, setSeen] = useState(ids);
  if (seen !== ids) {
    setSeen(ids);
    setTick(now()); // the clock stands still while there is no timer: a new one starts from this moment
  }
  useEffect(() => {
    if (timers.length === 0) return;
    const id = setInterval(() => setTick(now()), 1000);
    return () => clearInterval(id);
  }, [timers.length, now]);

  const [last, setLast] = useState(timers); // still drawn while the list folds away
  if (timers.length > 0 && timers !== last) setLast(timers);
  const all = timers.length > 0 ? timers : last;
  // the first to ring are what matters; the rest would push the page away
  const [expanded, setExpanded] = useState(false);
  const soonest = [...all].sort((a, b) => a.ends_at - b.ends_at).slice(0, AT_A_GLANCE);
  const folds = all.length > AT_A_GLANCE + 1;
  const shown = folds && !expanded ? all.filter((t) => t.action === "shutdown" || soonest.includes(t)) : all;
  const alarms = all.filter(isAlarm).length;
  const what = alarms === 0 ? "timers" : alarms === all.length ? "alarms" : "timers and alarms";
  const rows = useListMotion<HTMLUListElement>(shown.map((t) => t.timer_id).join());
  return (
    <Unfold open={timers.length > 0} inColumn>
    <section aria-label={`Active ${what}`} className="space-y-2">
      <h2 className="heading">{what[0]!.toUpperCase() + what.slice(1)}</h2>
      <ul ref={rows} className="space-y-2">
        {shown.map((t) => t.action === "shutdown" ? (
          <li key={t.timer_id} className={`flex min-h-14 items-center gap-3 rounded-key bg-key-2 pl-4 shadow-key ring-1 ring-warn/40 ${onCancel && !guest ? "pr-1.5" : "pr-4"}`}>
            <span className="flex-none text-warn" aria-hidden>
              <Icon name="power" size={18} />
            </span>
            <span className="min-w-0 flex-1 text-sm font-semibold">Shutting down the PC</span>
            <span className="flex-none text-lg font-semibold tabular-nums text-warn">{remainingLabel(t.ends_at, tick)}</span>
            {onCancel && !guest && (
              <button type="button" disabled={disabled} aria-label="Cancel the shutdown" onClick={() => onCancel(t.timer_id)} className="press keycap keycap-lit min-h-11 flex-none px-4 text-sm font-semibold">
                Cancel
              </button>
            )}
          </li>
        ) : (
          <li key={t.timer_id} data-kind={isAlarm(t) ? "alarm" : "timer"} className={`flex min-h-12 items-center card-surface rounded-key pl-4 ${onCancel ? "pr-1" : "pr-4"}`}>
            {isAlarm(t) && (
              <span className="mr-3 flex-none text-accent" aria-hidden>
                <Icon name="bell" size={18} />
              </span>
            )}
            <span className="min-w-0 flex-1 break-words py-3 text-sm text-fg">
              {isAlarm(t) && "Alarm · "}
              {t.action === "pause" && /^\d/.test(t.label) ? "Sleep timer" : t.label}
              {t.action === "pause" && <span className="ml-2 text-xs text-muted">then pause</span>}
              {t.action === "sleep_display" && t.label !== "Screen off" && <span className="ml-2 text-xs text-muted">then screen off</span>}
            </span>
            {isAlarm(t) ? (
              <span className="flex-none pl-3 text-sm tabular-nums text-muted">in {t.ends_at - tick / 1000 < 3600 ? `${Math.max(1, Math.ceil((t.ends_at - tick / 1000) / 60))} min` : remainingLabel(t.ends_at, tick)}</span>
            ) : (
              <span className="flex-none pl-3 text-lg font-semibold tabular-nums text-accent">{remainingLabel(t.ends_at, tick)}</span>
            )}
            {onCancel && (
              <button type="button" disabled={disabled} aria-label={`Cancel the ${isAlarm(t) ? "alarm" : "timer"}: ${t.label}`} onClick={() => onCancel(t.timer_id)} className="press ml-1 flex size-11 flex-none items-center justify-center rounded-key text-muted disabled:opacity-40">
                <Icon name="close" size={16} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {folds && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="press min-h-11 w-full rounded-key text-sm font-medium text-muted">
          {expanded ? "Show fewer" : `Show all ${all.length} ${what}`}
        </button>
      )}
    </section>
    </Unfold>
  );
}
