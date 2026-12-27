/**
 * What this is, before a word is read: the phone on the sofa's arm, the film on the TV, one lamp.
 * Drawn in the theme's own colours. The PC's setup shows the same room (pc-daemon/assets/room.svg).
 *
 * `resting`: nothing plays, so the TV is dark. The lamp is on ("lit"), going on right now
 * ("waking"), or off because the TV cannot be reached ("dark").
 */
export function Room({ resting }: { resting?: "lit" | "waking" | "dark" }) {
  const lamp = resting === "dark" ? "var(--color-key-2)" : "var(--color-accent)";
  return (
    <svg
      viewBox="0 0 360 158"
      aria-hidden
      data-room={resting}
      className={`room block overflow-visible ${resting ? "absolute inset-0 size-full" : "w-full max-md:[@media(max-height:600px)]:max-h-19"}`}
      fill="none"
    >
      <defs>
        <radialGradient id="room-light">
          <stop offset="0" stopColor="var(--color-lamp)" />
          <stop offset="1" stopColor="var(--color-lamp)" stopOpacity="0" />
        </radialGradient>
        <clipPath id="room-screen">
          <rect x="37" y="15" width="168" height="94" rx="5" />
        </clipPath>
      </defs>
      {resting !== "dark" && <circle className="room-light" cx="312" cy="46" r="128" fill="url(#room-light)" />}
      {/* the TV on its sideboard */}
      <rect x="14" y="124" width="222" height="20" rx="6" fill="var(--color-key)" />
      <path d="M30 144h10l-3 14h-5zM210 144h10l-2 14h-5z" fill="var(--color-key)" />
      <path d="M100 124l5-12h32l5 12z" fill="var(--color-key-2)" />
      <rect x="31" y="9" width="180" height="106" rx="10" fill="var(--color-well)" stroke="var(--color-key-2)" strokeWidth="2" />
      <g clipPath="url(#room-screen)">
        {resting ? (
          <path d="M37 15h62l-54 94h-8z" fill="var(--color-key)" opacity="0.35" />
        ) : (
        <>
        <rect x="37" y="15" width="168" height="94" fill="var(--color-key)" />
        <circle cx="150" cy="60" r="21" fill="var(--color-accent)" />
        <path d="M37 78c24-20 44-20 66-4s44 12 62-2 28-10 40-2v40H37z" fill="var(--color-key-2)" />
        <path d="M37 96c30-14 58-12 88-4s56 4 80-6v24H37z" fill="var(--color-well)" />
        <rect x="49" y="97" width="144" height="4" rx="2" fill="var(--color-key-2)" />
        <rect className="room-played" x="49" y="97" width="62" height="4" rx="2" fill="var(--color-accent)" />
        </>
        )}
      </g>
      {/* the lamp */}
      <path d="M322 62v80" stroke="var(--color-key-2)" strokeWidth="4" />
      <path className="room-shade" d="M309 24h26l14 40h-54z" fill={lamp} />
      {/* the sofa's arm, and the phone on it */}
      <path d="M232 158v-16a24 24 0 0 1 24-24h80a24 24 0 0 1 24 24v16z" fill="var(--color-key)" />
      <path d="M240 139a18 18 0 0 1 17-14h78a18 18 0 0 1 17 14" stroke="var(--color-key-2)" strokeWidth="2" strokeLinecap="round" />
      <g transform="rotate(-13 272 86)">
        <rect x="249" y="44" width="46" height="84" rx="9" fill="var(--color-canvas)" stroke="var(--color-fg-2)" strokeWidth="2" />
        <rect x="256" y="53" width="13" height="13" rx="3" fill="var(--color-key-2)" />
        <path d="M273 56.500h15M273 62.500h9" stroke="var(--color-fg-2)" strokeWidth="2.500" strokeLinecap="round" />
        <rect x="260" y="73" width="24" height="18" rx="6" fill="var(--color-accent)" />
        {resting ? <path d="M269.500 78l6.500 4-6.500 4z" fill="var(--color-ink)" /> : <path d="M269.500 78v8M274.500 78v8" stroke="var(--color-ink)" strokeWidth="2.500" strokeLinecap="round" />}
        <path d="M257 100h30" stroke="var(--color-key-2)" strokeWidth="4" strokeLinecap="round" />
        <path d="M257 100h17" stroke="var(--color-accent)" strokeWidth="4" strokeLinecap="round" />
        <rect x="256" y="108" width="14" height="11" rx="3.500" fill="var(--color-key)" />
        <rect x="274" y="108" width="14" height="11" rx="3.500" fill="var(--color-key)" />
      </g>
      {!resting && <path className="room-word" d="M238 63a16 16 0 0 0-8 12M231 52a30 30 0 0 0-14 20" stroke="var(--color-accent)" strokeWidth="3" strokeLinecap="round" />}
    </svg>
  );
}
