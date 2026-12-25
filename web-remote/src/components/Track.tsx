interface Props {
  fraction: number;
  dragging: boolean;
  /** How tall it is under the finger, and how much of that is hidden above and below at rest (px). */
  height: number;
  rest: number;
  /** How the fill moves when the finger does not: "180ms ease-out", or "1s linear" for a clock. */
  glide: string;
  /** The level is kept, but nothing is heard. */
  off?: boolean;
}

/**
 * A slider's bar. It swells under the finger and its fill slides along: clipped and moved, never
 * resized, so nothing is laid out again and the round end keeps its shape.
 */
export function Track({ fraction, dragging, height, rest, glide, off = false }: Props) {
  const clipPath = `inset(${dragging ? 0 : rest}px 0 round ${height / 2}px)`;
  const swell = "clip-path var(--t-quick) var(--ease-out)";
  return (
    <div className="well absolute inset-x-0 top-1/2 -translate-y-1/2" style={{ height, clipPath, transition: swell }}>
      <div
        className={`absolute inset-0 ${off ? "bg-muted" : "bg-accent"}`}
        style={{ clipPath, transform: `translateX(${(fraction - 1) * 100}%)`, transition: dragging ? swell : `${swell}, transform ${glide}` }}
      />
    </div>
  );
}
