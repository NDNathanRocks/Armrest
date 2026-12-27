import { useEffect, useRef } from "react";

/** How far each bar reaches at full voice: tall in the middle, like a lamp's cone on a wall. */
const REACH = [0.3, 0.45, 0.62, 0.8, 0.92, 1, 0.92, 0.8, 0.62, 0.45, 0.3];

/**
 * The bars move with your voice, so you can see the microphone hears you. `level` gives 0..1, or
 * null where the browser cannot tell: then the bars just breathe.
 */
export function VoiceMeter({ level }: { level: () => number | null }) {
  const bars = useRef<HTMLDivElement | null>(null);
  const read = useRef(level);
  useEffect(() => {
    read.current = level;
  });

  useEffect(() => {
    const el = bars.current;
    if (!el) return;
    let frame = 0;
    let shown = 0;
    const draw = () => {
      const heard = read.current();
      el.dataset.live = heard === null ? "" : "1";
      if (heard !== null) {
        // up at once with a syllable, down slowly: it reads as a voice, not as noise
        shown = heard > shown ? shown + (heard - shown) * 0.6 : shown + (heard - shown) * 0.14;
        [...el.children].forEach((bar, i) => {
          (bar as HTMLElement).style.transform = `scaleY(${Math.max(0.12, shown * (REACH[i] ?? 1))})`;
        });
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div ref={bars} className="voice-meter mt-3 flex h-12 items-center justify-center gap-1.5" aria-hidden data-testid="voice-meter">
      {REACH.map((reach, i) => (
        <span key={i} className="h-full w-1.5 rounded-full bg-accent" style={{ transform: `scaleY(${reach * 0.5})`, animationDelay: `${i * 90}ms` }} />
      ))}
    </div>
  );
}
