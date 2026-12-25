import { useEffect, useRef, useState } from "react";
import type { TabInfo } from "../contracts.gen";
import type { NowPlaying } from "../protocol";
import { continueUrl, linkHost } from "../utils/links";
import { Icon } from "./Icon";

interface Props {
  tab: TabInfo;
  playing: NowPlaying | null;
}

/**
 * "Watch on this phone": the TV's page opens in this phone's own browser (or its YouTube app), a
 * YouTube video from where the TV is. Nothing is sent to the PC: the TV keeps its tab as it is.
 */
export function WatchOnPhone({ tab, playing }: Props) {
  const [copied, setCopied] = useState(false);
  // When the PC last reported the position, so a playing video's link starts where it is by now.
  const reportedAt = useRef(0);
  const report = `${tab.url}|${playing?.position_s ?? ""}|${playing?.is_playing ?? ""}`;
  useEffect(() => {
    reportedAt.current = Date.now();
  }, [report]);

  const ownPosition = playing && !playing.app ? playing : null; // Spotify & co are not this page
  const linkNow = (): string | null => {
    let position = ownPosition?.position_s ?? 0;
    if (ownPosition?.is_playing && reportedAt.current) position += (Date.now() - reportedAt.current) / 1000;
    return continueUrl(tab.url, position);
  };
  const here = window.matchMedia?.("(pointer: fine)").matches ? "computer" : window.matchMedia?.("(width >= 48rem) and (height >= 30rem)").matches ? "tablet" : "phone";
  const href = continueUrl(tab.url, ownPosition?.position_s ?? 0);
  if (!href) return null;

  return (
    <section
      aria-label={`Watch on this ${here}`}
      className="card-surface rise flex items-center gap-3 rounded-card p-3"
    >
      <span className="flex h-10 w-10 flex-none items-center justify-center rounded-key bg-key text-accent shadow-key" aria-hidden>
        <Icon name="phoneIn" size={20} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-base font-semibold">Watch on this {here}</p>
        <p className="truncate text-xs text-muted">{tab.title || linkHost(tab.url)}</p>
      </div>
      <button
        type="button"
        aria-label="Copy the TV's link"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(linkNow() ?? href);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            /* no clipboard (an old browser): Open still works */
          }
        }}
        className="press keycap min-h-11 min-w-11 flex-none"
      >
        <Icon name={copied ? "check" : "copy"} size={16} />
      </button>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          const now = linkNow();
          if (now) e.currentTarget.href = now; // read when the link opens: the latest position
        }}
        className="press flex min-h-11 flex-none items-center rounded-key bg-accent shadow-key px-4 text-sm font-semibold text-ink"
      >
        Open
      </a>
    </section>
  );
}
