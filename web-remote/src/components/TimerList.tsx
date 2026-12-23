import { useEffect, useState } from "react";
import { useListMotion } from "../hooks/useListMotion";
import type { TimerInfo } from "../protocol";

export function remainingLabel(endsAtSeconds: number, nowMs: number): string {
  const left = Math.max(0, Math.ceil(endsAtSeconds - nowMs / 1000));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  const mm = String(m).padStart(h > 0 ? 2 : 1, "0");
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

export function TimerList({ timers, now = Date.now }: { timers: TimerInfo[]; now?: () => number }) {
  const [tick, setTick] = useState(now());
  useEffect(() => {
    if (timers.length === 0) return;
    const id = setInterval(() => setTick(now()), 1000);
    return () => clearInterval(id);
  }, [timers.length, now]);

  const rows = useListMotion<HTMLUListElement>(timers.map((t) => t.timer_id).join());

  if (timers.length === 0) return null;
  return (
    <section aria-label="Active timers" className="rise space-y-2">
      <h2 className="heading">Timers</h2>
      <ul ref={rows} className="space-y-2">
        {timers.map((t) => (
          <li key={t.timer_id} className="flex items-center justify-between card-surface rounded-key px-4 py-3">
            <span className="min-w-0 break-words text-sm text-fg">
              {t.label}
              {t.action === "pause" && <span className="ml-2 text-xs text-muted">then pause</span>}
            </span>
            <span className="flex-none pl-3 text-lg font-semibold tabular-nums text-accent">{remainingLabel(t.ends_at, tick)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
