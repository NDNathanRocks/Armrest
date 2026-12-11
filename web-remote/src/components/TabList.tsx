import { useEffect, useState } from "react";
import type { TabEntry } from "../contracts.gen";
import { Icon } from "./Icon";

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

/**
 * A letter tile in a colour of its own per site, so tabs are told apart at a glance. Drawn here
 * rather than fetching each site's icon: that would tell a third party which sites are open.
 */
function SiteTile({ url, title }: { url: string; title: string }) {
  const host = tabHost(url);
  const label = (host.split(".").at(-2) ?? host ?? title).trim() || title.trim();
  let hash = 0;
  for (const ch of host || title) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  return (
    <span
      aria-hidden
      className="flex size-10 flex-none items-center justify-center rounded-xl text-[15px] font-bold uppercase"
      // a fixed white: the light themes remap Tailwind's "white" to ink
      style={host ? { background: `hsl(${hue} 55% 42%)`, color: "#fff" } : { background: "var(--color-surface-2)" }}
    >
      {host ? label.charAt(0) : <Icon name="plus" size={16} />}
    </span>
  );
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
  if (seen !== signature) {
    setSeen(signature);
    setChosen(null);
    setClosing(new Set());
  }
  useEffect(() => {
    if (chosen === null && closing.size === 0) return;
    const undo = setTimeout(() => {
      setChosen(null); // no change from the TV: show the list as it really is
      setClosing(new Set());
    }, 4000);
    return () => clearTimeout(undo);
  }, [chosen, closing]);

  const visible = tabs.filter((t) => !closing.has(t.id));
  const shown = expanded ? visible : visible.slice(0, COLLAPSED_ROWS);
  const hidden = visible.length - shown.length;
  const activeId = chosen ?? visible.find((t) => t.active)?.id ?? null;

  return (
    <section aria-labelledby="tv-tabs-h" className="rise space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 id="tv-tabs-h" className="text-xs font-semibold uppercase tracking-widest text-muted">
          On the TV{visible.length > 0 && <span className="ml-1.5 tabular-nums normal-case tracking-normal">· {visible.length}</span>}
        </h2>
        <button
          type="button"
          disabled={disabled}
          onClick={onNewTab}
          className="press flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-accent disabled:opacity-40"
        >
          <Icon name="plus" size={16} />
          New tab
        </button>
      </div>

      {visible.length === 0 ? (
        <p className="glass rounded-2xl p-4 text-sm text-muted">No web pages are open on the TV. Open a site below, or tap New tab.</p>
      ) : (
        <ul className="glass divide-y divide-line overflow-hidden rounded-2xl" aria-label="Open tabs">
          {shown.map((t) => {
            const active = t.id === activeId;
            const url = t.url ?? "";
            const name = t.title || tabHost(url) || "New tab";
            return (
              <li key={t.id} className={`relative flex items-center ${active ? "bg-accent/10" : ""}`}>
                {active && <span aria-hidden className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-accent" />}
                <button
                  type="button"
                  disabled={disabled}
                  aria-current={active ? "page" : undefined}
                  aria-label={active ? `${name}, on the TV now` : `Show ${name} on the TV`}
                  onClick={() => {
                    if (active) return;
                    setChosen(t.id);
                    onShow(t.id);
                  }}
                  className="press flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2.5 pl-4 pr-1 text-left disabled:opacity-40"
                >
                  <SiteTile url={url} title={name} />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-[15px] ${active ? "font-semibold text-white" : "font-medium text-zinc-100"}`}>{name}</span>
                    <span className="flex items-center gap-1.5 truncate text-xs text-muted">
                      {active && <span className="flex-none rounded-full bg-accent px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-ink">On screen</span>}
                      <span className="truncate">{tabHost(url) || "Empty tab"}</span>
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
                  className="press mr-1.5 flex min-h-11 min-w-11 flex-none items-center justify-center rounded-full text-muted disabled:opacity-40"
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
          className="press flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full text-sm font-medium text-muted"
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
