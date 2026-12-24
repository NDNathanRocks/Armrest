import { useEffect } from "react";
import { APP_NAME, GET_URL } from "../brand";
import { Icon } from "./Icon";
import type { Toast } from "../state/roomReducer";

/** A problem, or something to read. */
export const TOAST_MS = 4000;
/** "Paused": a glance is enough. */
export const GLANCE_MS = 2200;
/** A toast that asks a question stays long enough to read and answer. */
export const SUGGEST_TOAST_MS = 15000;
/** Long enough to notice the wrong tab went. */
export const UNDO_TOAST_MS = 7000;

interface ItemProps {
  toast: Toast;
  onDismiss: (id: string) => void;
  onSuggest?: (text: string) => void;
  onUndo?: (url: string) => void;
}

/** It only confirms: nothing to press, so it shows at the top, clear of the keys in use. */
const glance = (t: Toast): boolean => t.kind !== "error" && !t.suggest && !t.getApp && !t.undoUrl;

function ToastItem({ toast, onDismiss, onSuggest, onUndo }: ItemProps) {
  const short = toast.kind === "ok" && !toast.undoUrl && toast.text.length < 40;
  const ms = toast.suggest || toast.getApp ? SUGGEST_TOAST_MS : toast.undoUrl ? UNDO_TOAST_MS : short ? GLANCE_MS : TOAST_MS;
  useEffect(() => {
    const id = setTimeout(() => onDismiss(toast.id), ms);
    return () => clearTimeout(id);
  }, [toast.id, ms, onDismiss]);

  if (toast.suggest) {
    const { label, text } = toast.suggest;
    return (
      <li className="pointer-events-auto toast rounded-card bg-surface p-4 text-base shadow-float ring-2 ring-accent">
        <p className="font-medium text-fg">{toast.text}</p>
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={() => {
              onSuggest?.(text);
              onDismiss(toast.id);
            }}
            className="min-h-11 flex-1 rounded-key bg-accent shadow-key px-4 text-sm font-bold text-ink press"
          >
            {label}
          </button>
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            className="press keycap min-h-11 px-4 text-sm"
          >
            Not now
          </button>
        </div>
      </li>
    );
  }
  if (toast.getApp) {
    return (
      <li className="pointer-events-auto toast rounded-card bg-surface p-4 text-base shadow-float">
        <p className="font-medium text-fg">{toast.text}</p>
        <div className="mt-3 flex gap-2">
          <a
            href={GET_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onDismiss(toast.id)}
            className="flex min-h-11 flex-1 items-center justify-center rounded-key bg-accent shadow-key px-4 text-sm font-bold text-ink press"
          >
            Get the {APP_NAME} app
          </a>
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            className="press keycap min-h-11 px-4 text-sm"
          >
            OK
          </button>
        </div>
      </li>
    );
  }
  if (toast.undoUrl) {
    const url = toast.undoUrl;
    return (
      <li className="toast pointer-events-auto mx-auto flex max-w-full items-center gap-1 rounded-bed bg-key-2 pl-5 pr-1 text-sm font-semibold text-fg shadow-float">
        <span className="min-w-0 truncate py-3">{toast.text}</span>
        <button
          type="button"
          onClick={() => {
            onUndo?.(url);
            onDismiss(toast.id);
          }}
          className="press min-h-11 flex-none rounded-key px-4 text-accent"
        >
          Undo
        </button>
      </li>
    );
  }
  if (toast.kind !== "error") {
    // small, and taps go through it to what is underneath
    return <li className="toast toast-top grid min-h-13 w-full place-items-center break-words rounded-bed bg-key-2 px-5 py-3 text-center text-sm font-semibold text-fg shadow-float">{toast.text}</li>;
  }
  return (
    <li className={`toast pointer-events-auto flex items-center gap-1 rounded-key bg-bad-fill pl-4 text-base font-medium text-on-bad shadow-float`} onClick={() => onDismiss(toast.id)}>
      <span className="min-w-0 flex-1 break-words py-3">{toast.text}</span>
      <button type="button" aria-label="Dismiss" className="press flex size-11 flex-none items-center justify-center rounded-key">
        <Icon name="close" size={16} />
      </button>
    </li>
  );
}

export function Toasts({
  toasts,
  onDismiss,
  onSuggest,
  onUndo,
  raised = false,
}: {
  toasts: Toast[];
  /** Something else sits on the bottom edge: stay above it. */
  raised?: boolean;
  onDismiss: (id: string) => void;
  onSuggest?: (text: string) => void;
  /** Open the page of a tab that was closed again. */
  onUndo?: (url: string) => void;
}) {
  return (
    <div role="status" aria-live="polite">
    <ul className="pointer-events-none fixed inset-x-0 top-0 z-[60] mx-auto mt-[calc(env(safe-area-inset-top)+0.75rem)] flex max-w-md flex-col gap-2 px-4">
      {toasts.filter(glance).map((t) => (
        <ToastItem key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </ul>
    <ul
      className={`pointer-events-none fixed inset-x-0 bottom-0 z-[60] mx-auto ${raised ? "mb-[calc(env(safe-area-inset-bottom)+5.5rem)]" : "mb-[calc(env(safe-area-inset-bottom)+1rem)]"} flex max-w-md flex-col gap-2 px-4`}
    >
      {toasts.filter((t) => !glance(t)).map((t) => (
        <ToastItem key={t.id} toast={t} onDismiss={onDismiss} onSuggest={onSuggest} onUndo={onUndo} />
      ))}
    </ul>
    </div>
  );
}
