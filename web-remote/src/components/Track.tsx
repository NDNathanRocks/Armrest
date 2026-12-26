interface Props {
  fraction: number;
  dragging: boolean;
  /** How tall it is under the finger, and how much of that is hidden above and below at rest (px). */
  height: number;
  rest: number;
  /** How the fill moves when the finger does not: "180ms ease-out", or "1s linear" for a clock. */
  glide: string;
  /** The size of a knob drawn on top: the fill ends under its middle. */
  knob?: number;
  /** The level is kept, but nothing is heard. */
  off?: boolean;
}

/**
 * A slider's bar. It swells under the finger and its fill slides along: clipped and moved, never
 * resized, so nothing is laid out again and the round end keeps its shape: at nothing it is still a
 * whole round end, not a sliver of one.
 */
export function Track({ fraction, dragging, height, rest, glide, knob, off = false }: Props) {
  const end = knob ?? (dragging ? height : height - 2 * rest);
  // under a knob the fill ends at its middle; without one, half full is half the bar
  const x = knob ? `calc(${fraction - 1} * (100% - ${end}px) - ${knob / 2}px)` : `calc(max(${fraction * 100}%, ${end}px) - 100%)`;
  const clipPath = `inset(${dragging ? 0 : rest}px 0 round ${height / 2}px)`;
  const swell = "clip-path var(--t-quick) var(--ease-out)";
  return (
    <div className="well absolute inset-x-0 top-1/2 -translate-y-1/2" style={{ height, clipPath, transition: swell }}>
      <div
        className={`absolute inset-0 ${off ? "bg-muted" : "bg-accent"}`}
        style={{ clipPath, transform: `translateX(${x})`, transition: dragging ? swell : `${swell}, transform ${glide}` }}
      />
    </div>
  );
}
