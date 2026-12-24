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
      <ul className="no-scrollbar flex gap-2 overflow-x-auto px-4 pb-2 md:flex-wrap md:px-0">
        {APPS.map((app) => (
          <li key={app.name} className="shrink-0">
            <button
              type="button"
              disabled={disabled}
              onClick={() => onOpen(app.command)}
              aria-label={`Open ${app.name}`}
              className="press keycap flex min-h-11 items-center gap-2.5 rounded-key pl-2 pr-4 text-sm font-semibold"
            >
              <SiteTile site={app.command} letter={app.name.charAt(0)} icon="tv" className="size-7 rounded-sm text-sm" />
              {app.name}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
