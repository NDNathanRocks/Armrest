import type { Bookmark } from "../contracts.gen";
import { Icon } from "./Icon";

interface Props {
  items: Bookmark[];
  disabled: boolean;
  /** A web page is on the TV: there is something to save. */
  canSave?: boolean;
  /** The address of the page on the TV. */
  onTv?: string;
  /** Send a command to the TV (the same words you could say). */
  onCommand: (text: string) => void;
}

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The same page, whatever it was scrolled to. */
const page = (url: string): string => url.replace(/#.*$/, "").replace(/\/$/, "");

/** Pages saved with "Save this page": tap one and the TV opens it in the tab it is showing. */
export function BookmarkList({ items, disabled, canSave = true, onTv, onCommand }: Props) {
  const saved = !!onTv && items.some((item) => page(item.url) === page(onTv));
  return (
    <section aria-labelledby="saved-h" className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 id="saved-h" className="heading">
          Saved pages
        </h2>
        <button
          type="button"
          disabled={disabled || !canSave}
          aria-disabled={saved || undefined}
          onClick={() => !saved && onCommand("save this page")}
          className="press -mr-3 flex min-h-11 items-center gap-1.5 rounded-key px-3 text-sm font-semibold text-accent disabled:opacity-40"
        >
          <span className={saved ? "[&_path]:fill-current" : ""}>
            <Icon name="heart" size={16} />
          </span>
          {saved ? "This page is saved" : "Save the TV's page"}
        </button>
      </div>
      {items.length === 0 ? (
        <p className="card-surface rounded-card p-4 text-sm text-muted">
          Pages you come back to, one tap away. Save the page on the TV (or say &ldquo;save this page&rdquo;).
        </p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.id} className="flex items-stretch gap-2">
              <button
                type="button"
                disabled={disabled}
                onClick={() => onCommand(`open my bookmark ${item.id}`)}
                className="press keycap min-h-14 min-w-0 flex-1 justify-start rounded-key px-4 text-left"
              >
                <span className="min-w-0">
                  <span className="block truncate text-base font-medium text-fg">{item.title}</span>
                  <span className="block truncate text-xs text-muted">{host(item.url)}</span>
                </span>
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Remove ${item.title}`}
                onClick={() => onCommand(`remove the bookmark ${item.id}`)}
                className="press keycap min-h-14 min-w-12 flex-none rounded-key text-muted"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
