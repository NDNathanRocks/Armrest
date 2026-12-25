import { SiteTile } from "./SiteTile";

/** One tap opens a streaming site on the TV ("open netflix" is understood by the PC itself, no AI). */
export interface StreamingApp {
  name: string;
  /** What the PC is told; the PC's fast path knows every one of these (pc-daemon/agent/fastpath.py). */
  command: string;
}

export const APPS: readonly StreamingApp[] = [
  { name: "YouTube", command: "open youtube" },
  { name: "Netflix", command: "open netflix" },
  { name: "Prime Video", command: "open prime video" },
  { name: "Disney+", command: "open disney plus" },
  { name: "YT Music", command: "open youtube music" },
  { name: "Spotify", command: "open spotify" },
  { name: "Twitch", command: "open twitch" },
  { name: "Plex", command: "open plex" },
  { name: "Crunchyroll", command: "open crunchyroll" },
];

interface Props {
  disabled: boolean;
  onOpen: (command: string) => void;
}

export function AppsRow({ disabled, onOpen }: Props) {
  return (
    <section aria-label="Apps" className="rise -mx-4 md:mx-0">
      <ul className="no-scrollbar row-fade flex gap-2 overflow-x-auto px-4 pb-2 md:grid md:grid-cols-3 md:px-0 md:pb-0">
        {APPS.map((app) => (
          <li key={app.name} className="shrink-0">
            <button
              type="button"
              disabled={disabled}
              onClick={() => onOpen(app.command)}
              aria-label={`Open ${app.name}`}
              className="press keycap flex min-h-11 items-center gap-2.5 rounded-key pl-2 pr-4 text-sm font-semibold md:min-h-28 md:w-full md:flex-col md:justify-center md:gap-3 md:rounded-card md:px-2"
            >
              <SiteTile site={app.command} letter={app.name.charAt(0)} icon="tv" className="size-7 rounded-sm text-sm md:size-12 md:rounded-key md:text-xl md:[&>svg]:size-7" />
              {app.name}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
