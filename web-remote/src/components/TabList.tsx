import { useEffect, useState } from "react";
import type { TabEntry } from "../contracts.gen";
import { useListMotion } from "../hooks/useListMotion";
import { Icon } from "./Icon";
import { SiteTile } from "./SiteTile";

interface Props {
  tabs: TabEntry[];
  disabled: boolean;
  /** Show this tab on the TV. */
  onShow: (id: string) => void;
  onClose: (id: string) => void;
  onNewTab: () => void;
}

/** How many rows show before "Show all": the list stays a glance, not a scroll. */
export const COLLAPSED_ROWS = 6;

export function tabHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function siteLetter(url: string): string {
  const host = tabHost(url);
  return (host.split(".").at(-2) ?? host).charAt(0);
}

/** The ids in the order they had, with new ones where the TV lists them. */
export function steady(before: string[], now: string[]): string[] {
  const kept = before.filter((id) => now.includes(id));
  now.forEach((id, i) => {
    if (kept.includes(id)) return;
    const next = now.slice(i + 1).find((other) => kept.includes(other));
    kept.splice(next === undefined ? kept.length : kept.indexOf(next), 0, id);
  });
  return kept;
}

/**
 * The TV browser's open tabs, the one on screen first: tap one to put it on the TV, ✕ to close
 * it. Browsers keep their tab strip out of an extension's (and the touchpad's) reach, so this is
 * how tabs are switched from the sofa.
 */
export function TabList({ tabs, disabled, onShow, onClose, onNewTab }: Props) {
  const [expanded, setExpanded] = useState(false);
  // Answers come back in a moment; until then the tapped tab looks chosen (or gone).
  const [chosen, setChosen] = useState<string | null>(null);
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  // a new list from the TV replaces the guesses (React's "adjust state on a prop change")
  const signature = tabs.map((t) => `${t.id}:${t.active ? 1 : 0}`).join(",");
  const [seen, setSeen] = useState(signature);
  const onScreen = tabs.find((t) => t.active)?.id ?? null;
  const [wasOnScreen, setWasOnScreen] = useState(onScreen);
  // The TV puts the tab on screen first. Here the rows stay where they are while they are looked
  // at: a row that is tapped must not leave from under the thumb. New ones go where the TV has them.
  const [order, setOrder] = useState(() => tabs.map((t) => t.id));
  if (seen !== signature) {
    setSeen(signature);
    setOrder(steady(order, tabs.map((t) => t.id)));
    // only news of what is on screen settles the guess: a list in another order says nothing yet
    if (onScreen !== wasOnScreen || (chosen !== null && !tabs.some((t) => t.id === chosen))) setChosen(null);
    setWasOnScreen(onScreen);
    // a second tab closed just after the first is still in this list: it stays out of sight
    setClosing(new Set([...closing].filter((id) => tabs.some((t) => t.id === id))));
  }
  useEffect(() => {
    if (chosen === null && closing.size === 0) return;
    const undo = setTimeout(() => {
      setChosen(null); // no change from the TV: show the list as it really is
      setClosing(new Set());
    }, 4000);
    return () => clearTimeout(undo);
  }, [chosen, closing]);

  const visible = tabs.filter((t) => !closing.has(t.id)).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const top = visible.slice(0, COLLAPSED_ROWS);
  const live = visible.find((t) => t.id === (chosen ?? onScreen));
  // the one on screen is never among the rows that are folded away
  const shown = expanded ? visible : live && !top.includes(live) ? [live, ...top.slice(0, -1)] : top;
  const hidden = visible.length - shown.length;
  const rows = useListMotion<HTMLUListElement>(shown.map((t) => t.id).join());
  const activeId = chosen ?? visible.find((t) => t.active)?.id ?? null;

  return (
    <section aria-labelledby="tv-tabs-h" className="rise space-y-2">
      <div className="flex items-center justify-between">
        <h2 id="tv-tabs-h" className="heading">
          On the TV{visible.length > 0 && <span className="tabular-nums"> · {visible.length}</span>}
        </h2>
        <button
          type="button"
          disabled={disabled}
          onClick={onNewTab}
          className="press -mr-3 flex min-h-11 items-center gap-1.5 rounded-key px-3 text-sm font-semibold text-accent disabled:opacity-40"
        >
          <Icon name="plus" size={16} />
          New tab
        </button>
      </div>

      {visible.length === 0 ? (
        <p className="card-surface rounded-card p-4 text-sm text-muted">No web pages are open on the TV. Open a site below, or tap New tab.</p>
      ) : (
        <ul ref={rows} className="relative card-surface divide-y divide-line overflow-hidden rounded-card" aria-label="Open tabs">
          {shown.map((t) => {
            const active = t.id === activeId;
            const url = t.url ?? "";
            const name = t.title || tabHost(url) || "New tab";
            const site = tabHost(url) || "Empty tab";
            return (
              <li key={t.id} className={`relative flex items-center ${active ? "bg-accent/10" : ""}`}>
                <button
                  type="button"
                  disabled={disabled}
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    if (active) return;
                    setChosen(t.id);
                    onShow(t.id);
                  }}
                  className="press flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2.5 pl-4 pr-1 text-left disabled:opacity-40"
                >
                  <SiteTile site={tabHost(url)} letter={siteLetter(url)} icon="plus" className="size-10 rounded-key text-base" />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-base ${active ? "font-semibold text-fg" : "font-medium text-fg"}`}>{name}</span>{" "}
                    <span className="flex items-center gap-1.5 truncate text-xs text-muted">
                      {active && <span className="flex-none rounded-full bg-accent px-1.5 py-px text-xs font-semibold text-ink">On screen</span>}{" "}
                      <span className="truncate">{site}</span>{" "}
                      {!active && <span className="sr-only">show on the TV</span>}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Close ${name}`}
                  onClick={() => {
                    setClosing((now) => new Set(now).add(t.id));
                    onClose(t.id);
                  }}
                  className="press mr-1.5 flex min-h-11 min-w-11 flex-none items-center justify-center rounded-key text-muted disabled:opacity-40"
                >
                  <Icon name="close" size={16} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {(hidden > 0 || (expanded && visible.length > COLLAPSED_ROWS)) && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          className="press flex min-h-11 w-full items-center justify-center gap-1.5 rounded-key text-sm font-medium text-muted"
        >
          {expanded ? "Show fewer" : `Show all ${visible.length} tabs`}
          <span className={`transition-transform ${expanded ? "rotate-180" : ""}`}>
            <Icon name="chevronDown" size={16} />
          </span>
        </button>
      )}
    </section>
  );
}
