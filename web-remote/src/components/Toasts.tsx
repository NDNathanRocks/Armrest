import { useEffect } from "react";
import { APP_NAME, GET_URL } from "../brand";
import { Icon } from "./Icon";
import type { Toast } from "../state/roomReducer";

const KIND = {
  ok: "bg-key-2 text-fg",
  error: "bg-bad-fill text-on-bad",
  info: "bg-key-2 text-fg",
} as const;

export const TOAST_MS = 4000;
/** A toast that asks a question stays long enough to read and answer. */
export const SUGGEST_TOAST_MS = 15000;

interface ItemProps {
  toast: Toast;
  onDismiss: (id: string) => void;
  onSuggest?: (text: string) => void;
}

function ToastItem({ toast, onDismiss, onSuggest }: ItemProps) {
  const ms = toast.suggest || toast.getApp ? SUGGEST_TOAST_MS : TOAST_MS;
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
  return (
    <li className={`toast pointer-events-auto flex items-center gap-1 rounded-key pl-4 text-base font-medium shadow-float ${KIND[toast.kind]}`} onClick={() => onDismiss(toast.id)}>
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
}: {
  toasts: Toast[];
  onDismiss: (id: string) => void;
  onSuggest?: (text: string) => void;
}) {
  return (
    <div role="status" aria-live="polite">
    <ul
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] mx-auto mb-[calc(env(safe-area-inset-bottom)+1rem)] flex max-w-md flex-col gap-2 px-4"
    >
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} onDismiss={onDismiss} onSuggest={onSuggest} />
      ))}
    </ul>
    </div>
  );
}
