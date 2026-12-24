import { useEffect, useState } from "react";
import { useListMotion } from "../hooks/useListMotion";
import type { TimerInfo } from "../protocol";
import { Icon } from "./Icon";
import { Unfold } from "./Unfold";

export function remainingLabel(endsAtSeconds: number, nowMs: number): string {
  const left = Math.max(0, Math.round(endsAtSeconds - nowMs / 1000));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  const mm = String(m).padStart(h > 0 ? 2 : 1, "0");
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

interface Props {
  timers: TimerInfo[];
  now?: () => number;
  disabled?: boolean;
  /** Stop a timer before it ends (the TV lists "timer_cancel"). */
  onCancel?: (id: string) => void;
}

export function TimerList({ timers, now = Date.now, disabled = false, onCancel }: Props) {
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

  const rows = useListMotion<HTMLUListElement>(ids);

  const [last, setLast] = useState(timers); // still drawn while the list folds away
  if (timers.length > 0 && timers !== last) setLast(timers);
  const shown = timers.length > 0 ? timers : last;
  return (
    <Unfold open={timers.length > 0} inColumn>
    <section aria-label="Active timers" className="space-y-2">
      <h2 className="heading">Timers</h2>
      <ul ref={rows} className="space-y-2">
        {shown.map((t) => (
          <li key={t.timer_id} className={`flex min-h-12 items-center card-surface rounded-key pl-4 ${onCancel ? "pr-1" : "pr-4"}`}>
            <span className="min-w-0 flex-1 break-words py-3 text-sm text-fg">
              {t.label}
              {t.action === "pause" && <span className="ml-2 text-xs text-muted">then pause</span>}
            </span>
            <span className="flex-none pl-3 text-lg font-semibold tabular-nums text-accent">{remainingLabel(t.ends_at, tick)}</span>
            {onCancel && (
              <button type="button" disabled={disabled} aria-label={`Cancel the timer: ${t.label}`} onClick={() => onCancel(t.timer_id)} className="press ml-1 flex size-11 flex-none items-center justify-center rounded-key text-muted disabled:opacity-40">
                <Icon name="close" size={16} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
    </Unfold>
  );
}
