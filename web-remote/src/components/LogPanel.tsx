import { useState } from "react";
import { Sheet } from "./Sheet";
import type { LogEntry } from "../state/roomReducer";

interface Props {
  entries: LogEntry[];
  onClear: () => void;
  onClose: () => void;
}

const DOT: Record<LogEntry["level"], string> = {
  ok: "bg-good",
  error: "bg-bad",
  info: "bg-muted",
};

function clock(at: number): string {
  if (!at) return "--:--:--";
  return new Date(at).toLocaleTimeString([], { hour12: false });
}

/** Plain-text version of the log, for pasting into a chat or a bug report. */
export function logToText(entries: LogEntry[]): string {
  return entries
    .map((e) => `${clock(e.at)} ${e.level.toUpperCase()} ${e.text}${e.detail ? `\n    ${e.detail.replace(/\n/g, "\n    ")}` : ""}`)
    .join("\n");
}

export function LogPanel({ entries, onClear, onClose }: Props) {
  const [copied, setCopied] = useState(false);
  const newestFirst = [...entries].reverse();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(logToText(entries));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the text is still on screen */
    }
  };

  return (
    <Sheet
      label="Log"
      title="What happened"
      onClose={onClose}
      tall
      close={{ label: "Close", name: "Close log" }}
      actions={
        entries.length > 0 && (
          <>
            <button type="button" onClick={() => void copy()} className="press keycap min-h-11 px-3 text-sm">
              {copied ? "Copied" : "Copy"}
            </button>
            <button type="button" onClick={onClear} className="press keycap min-h-11 px-3 text-sm">
              Clear
            </button>
          </>
        )
      }
    >
      {newestFirst.length === 0 ? (
        <p className="mt-10 text-center text-sm text-muted">Nothing yet. Commands and problems will show up here.</p>
      ) : (
        <ul className="divide-y divide-line">
          {newestFirst.map((e) => (
            <li key={e.id} className="py-3">
              <div className="flex items-start gap-2">
                <span aria-hidden className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${DOT[e.level]}`} />
                <div className="min-w-0 flex-1 select-text">
                  <p className="break-words text-sm text-fg">{e.text}</p>
                  {e.detail && <p className="mt-1 whitespace-pre-wrap break-words font-mono text-xs text-muted">{e.detail}</p>}
                </div>
                <time className="shrink-0 text-xs tabular-nums text-muted">{clock(e.at)}</time>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
