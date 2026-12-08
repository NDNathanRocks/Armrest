import { APP_NAME, GET_URL } from "../brand";
import { Icon } from "./Icon";

interface Props {
  /** One sentence on what the app adds: "The touchpad and keyboard work across the whole computer." */
  detail: string;
  compact?: boolean;
}

/**
 * Shown in place of a whole-computer control when the TV runs the browser extension: the
 * extension controls the browser only, the desktop app the whole computer. Never an error.
 */
export function GetTheApp({ detail, compact = false }: Props) {
  return (
    <aside className={`glass flex items-center gap-3 rounded-2xl text-sm ${compact ? "p-3" : "p-4"}`} aria-label="Get the app for full control">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent/15 text-accent" aria-hidden>
        <Icon name="download" size={18} />
      </span>
      <span className="min-w-0 flex-1 text-zinc-300">
        <b className="block text-white">Get the {APP_NAME} app for full control</b>
        {detail}
      </span>
      <a
        href={GET_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="press min-h-11 shrink-0 content-center rounded-full bg-accent px-4 font-semibold text-zinc-950"
      >
        Get it
      </a>
    </aside>
  );
}
