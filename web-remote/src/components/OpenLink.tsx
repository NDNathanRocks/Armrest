import { useEffect, useState } from "react";
import { findAddress } from "../utils/links";
import { Icon } from "./Icon";

interface Props {
  disabled: boolean;
  onOpen: (url: string) => void;
  /** Words instead of a link: look them up on the web. */
  onSearch?: (words: string) => void;
}

/** How long the note about a wrong link stays. */
const PROBLEM_MS = 8000;

/**
 * Open a link on the TV: paste it (iPhone: copy it in YouTube, Netflix... then paste here). On
 * Android, Share > Armrest from any app does the same without opening this box.
 */
export function OpenLink({ disabled, onOpen, onSearch }: Props) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const link = findAddress(text);
  useEffect(() => {
    if (!problem) return;
    const id = setTimeout(() => setProblem(null), PROBLEM_MS);
    return () => clearTimeout(id);
  }, [problem]);
  const canPaste = typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function";

  const open = (url: string | null) => {
    if (!url) {
      setProblem("That doesn't look like a web link.");
      return;
    }
    onOpen(url);
    setText("");
    setProblem(null);
  };

  return (
    <form
      aria-label="Open a link on the TV"
      className="card-surface rounded-card p-3 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-accent"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setProblem(null); // on to something else
      }}
      onSubmit={(e) => {
        e.preventDefault();
        open(link);
      }}
    >
      <div className="flex items-center gap-2">
        <span className="text-muted" aria-hidden>
          <Icon name="link" size={18} />
        </span>
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setProblem(null);
          }}
          placeholder="Paste a link to open on the TV"
          aria-label="Link to open on the TV"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          enterKeyHint="go"
          className="min-h-11 min-w-0 flex-1 text-ellipsis bg-transparent text-base outline-none placeholder:text-muted"
        />
        {text.trim() ? (
          <button type="submit" disabled={disabled} className="press min-h-11 rounded-key bg-accent shadow-key px-4 text-sm font-semibold text-ink disabled:opacity-40">
            Open
          </button>
        ) : (
          canPaste && (
            <button
              type="button"
              disabled={disabled}
              onClick={async () => {
                try {
                  open(findAddress(await navigator.clipboard.readText()));
                } catch {
                  setProblem("Paste it into the box instead (long-press, then Paste).");
                }
              }}
              className="press keycap min-h-11 rounded-key px-4 text-sm disabled:opacity-40"
            >
              Paste
            </button>
          )
        )}
      </div>
      {problem && (
        <p className="mt-1 px-1 text-xs text-warn" role="alert">
          {problem}
        </p>
      )}
      {problem && onSearch && text.trim() && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            onSearch(text.trim());
            setText("");
            setProblem(null);
          }}
          className="press mt-1 flex min-h-11 max-w-full items-center gap-2 rounded-key px-1 text-sm font-semibold text-accent disabled:opacity-40"
        >
          <Icon name="search" size={16} />
          <span className="truncate">Search the web for “{text.trim()}”</span>
        </button>
      )}
    </form>
  );
}
