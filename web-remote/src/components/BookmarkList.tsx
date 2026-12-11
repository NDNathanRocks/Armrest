import type { Bookmark } from "../contracts.gen";
import { Icon } from "./Icon";

interface Props {
  items: Bookmark[];
  disabled: boolean;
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

/** Pages saved with "Save this page": tap one and the TV opens it in the tab it is showing. */
export function BookmarkList({ items, disabled, onCommand }: Props) {
  return (
    <section aria-labelledby="saved-h" className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 id="saved-h" className="text-xs font-semibold uppercase tracking-widest text-muted">
          Saved pages
        </h2>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onCommand("save this page")}
          className="press flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-accent disabled:opacity-40"
        >
          <Icon name="heart" size={16} />
          Save the TV&apos;s page
        </button>
      </div>
      {items.length === 0 ? (
        <p className="glass rounded-2xl p-4 text-sm text-muted">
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
                className="press glass-btn min-h-14 min-w-0 flex-1 !justify-start !rounded-2xl px-4 text-left"
              >
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-medium text-zinc-100">{item.title}</span>
                  <span className="block truncate text-xs text-muted">{host(item.url)}</span>
                </span>
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Remove ${item.title}`}
                onClick={() => onCommand(`remove the bookmark ${item.id}`)}
                className="press glass-btn min-h-14 min-w-12 flex-none !rounded-2xl text-muted"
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
