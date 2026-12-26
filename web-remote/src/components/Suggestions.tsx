interface Props {
  disabled: boolean;
  recents: string[];
  onSend: (text: string) => void;
}

/** Things worth trying, shown while nothing is playing. A tap sends it like any typed command. */
const IDEAS = [
  "Play lofi on YouTube Music",
  "Set a sleep timer for 30 minutes",
  "Search for The Big Bang Theory",
  "Turn on subtitles",
  "Go fullscreen",
] as const;

export function Suggestions({ disabled, recents, onSend }: Props) {
  const shown = recents.length > 0 ? recents : IDEAS;
  return (
    <section aria-label={recents.length > 0 ? "Recent commands" : "Try saying"} className="space-y-2">
      <h2 className="heading">{recents.length > 0 ? "Recent" : "Try saying"}</h2>
      <ul className="no-scrollbar row-fade -mx-4 flex gap-2 overflow-x-auto px-4 pb-2 md:mx-0 md:flex-wrap md:px-0">
        {shown.map((text) => (
          <li key={text} className="flex-none">
            <button
              type="button"
              disabled={disabled}
              onClick={() => onSend(text)}
              className="press keycap block min-h-11 max-w-[17rem] truncate px-4 text-sm text-fg disabled:opacity-40"
            >
              {text.charAt(0).toUpperCase() + text.slice(1)}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
