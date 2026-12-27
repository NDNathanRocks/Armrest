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
    <aside className={`card-surface flex items-center gap-3 rounded-card text-sm ${compact ? "p-3" : "p-4"}`} aria-label="Get the app for full control">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-key bg-key text-accent shadow-key" aria-hidden>
        <Icon name="download" size={18} />
      </span>
      <span className="min-w-0 flex-1 text-fg-2">
        <b className="block text-fg">Get the {APP_NAME} app for full control</b>
        {detail}
      </span>
      <a
        href={GET_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="press min-h-11 shrink-0 content-center rounded-key bg-accent shadow-key px-4 font-semibold text-ink"
      >
        Get it
      </a>
    </aside>
  );
}
