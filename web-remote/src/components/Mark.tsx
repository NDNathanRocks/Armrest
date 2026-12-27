/** The app's own sign, the lit remote: the same shape as its icon (scripts/make_icons.py). */
export function Mark() {
  return (
    <svg viewBox="0 0 14 26" aria-hidden className="h-6 w-auto flex-none">
      <rect width="14" height="26" rx="4.2" fill="var(--color-accent)" />
      <g fill="var(--color-ink)">
        <circle cx="7" cy="7" r="3.4" />
        <circle cx="4.2" cy="16.1" r="1.4" />
        <circle cx="9.8" cy="16.1" r="1.4" />
        <circle cx="4.2" cy="20.8" r="1.4" />
        <circle cx="9.8" cy="20.8" r="1.4" />
      </g>
    </svg>
  );
}
