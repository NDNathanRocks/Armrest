import { useEffect, useMemo, useRef, useState } from "react";
import { createThrottle } from "../utils/throttle";
import { tap } from "../utils/haptics";
import { Icon, type IconName } from "./Icon";
import { Slider } from "./Slider";
import { Track } from "./Track";

interface Props {
  level: number;
  muted: boolean;
  disabled: boolean;
  /** Send a level (already throttled). */
  onLevel: (level: number) => void;
  onToggleMute: () => void;
}

/** How long after letting go the bar keeps your value instead of the PC's older report. */
const HOLD_MS = 1500;

export function VolumeSlider({ level, muted, disabled, onLevel, onToggleMute }: Props) {
  const throttle = useMemo(() => createThrottle(onLevel), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    throttle.setSend(onLevel);
  });
  useEffect(() => () => throttle.cancel(), [throttle]);

  // The value you just chose wins over the PC's report for a moment (the report lags behind).
  const [held, setHeld] = useState<{ value: number; until: number } | null>(null);
  useEffect(() => {
    if (!held) return;
    const id = setTimeout(() => setHeld(null), Math.max(0, held.until - Date.now()));
    return () => clearTimeout(id);
  }, [held]);
  // ...but not over a friend's: a level this phone never sent is somebody else's, and newer
  const [mine, setMine] = useState<number[]>([]);
  const [heard, setHeard] = useState(level);
  if (level !== heard) {
    setHeard(level);
    if (held && !mine.some((v) => Math.abs(v - level) <= 1)) setHeld(null);
  }
  const hold = (value: number) => {
    setMine((sent) => [...(held ? sent : [level]), value].slice(-60));
    setHeld({ value, until: Date.now() + HOLD_MS });
  };
  const shown = held ? held.value : level;
  const off = muted && !held;

  const lastTick = useRef(-1);
  const icon: IconName = off || shown <= 0 ? "speakerMute" : shown < 50 ? "speakerLow" : "speakerHigh";

  return (
    <section aria-label="Volume" className="card-surface flex items-center gap-3 rounded-card p-2 pr-4 short:p-1 short:pr-4">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          tap();
          onToggleMute();
        }}
        aria-label="Mute"
        aria-pressed={muted}
        className="press keycap h-12 w-12 flex-none short:h-11"
      >
        <Icon name={icon} />
      </button>
      <Slider
        label="Volume"
        value={shown}
        max={100}
        step={1}
        disabled={disabled}
        valueText={`${Math.round(shown)} percent${muted ? ", muted" : ""}`}
        onChange={(v) => {
          const r = Math.round(v);
          hold(r);
          if (Math.floor(r / 10) !== lastTick.current) {
            lastTick.current = Math.floor(r / 10);
            tap(6);
          }
          throttle.push(r);
        }}
        onCommit={(v) => {
          const r = Math.round(v);
          hold(r);
          throttle.flush(r);
        }}
        className="relative h-11 flex-1 cursor-pointer"
      >
        {({ fraction, dragging }) => <Track fraction={fraction} off={off || shown <= 0} dragging={dragging} height={28} rest={6} glide="180ms ease-out" />}
      </Slider>
      <output aria-live="off" className={`w-13 flex-none text-right font-semibold tabular-nums ${off ? "text-sm text-fg-2" : "text-base text-fg"}`}>
        {off ? "Muted" : `${Math.round(shown)}%`}
      </output>
    </section>
  );
}
