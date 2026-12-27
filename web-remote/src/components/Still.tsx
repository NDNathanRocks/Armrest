/**
 * No picture came with what is playing: a frame of film in the site's own colour, with its first
 * letter for a sun. The hills are the ones on the TV in Room.
 */
export function Still({ tint, letter, className }: { tint: string; letter: string; className: string }) {
  const shade = (part: number) => `color-mix(in oklab, ${tint} ${part}%, #0d1512)`;
  return (
    <svg aria-hidden data-testid="still" viewBox="0 0 128 72" preserveAspectRatio="xMidYMid slice" className={className} fill="none">
      <rect width="128" height="72" fill={shade(34)} />
      <circle cx="64" cy="33" r="40" fill={shade(46)} />
      <circle cx="64" cy="33" r="20" fill={shade(82)} />
      <path d="M0 58c18-10 32-9 48-3s34 8 50-1 20-6 30-3v21H0z" fill={shade(24)} />
      <path d="M0 66c22-8 42-7 64-2s44 2 64-4v12H0z" fill={shade(12)} />
      <text x="64" y="41" textAnchor="middle" fontSize="23" fontWeight="700" fill="#fff" style={{ textTransform: "uppercase" }}>
        {letter}
      </text>
    </svg>
  );
}
