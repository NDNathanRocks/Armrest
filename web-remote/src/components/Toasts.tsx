import { useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { APP_NAME, GET_URL } from "../brand";
import { initials, phoneColour } from "./FriendsBar";
import { Icon } from "./Icon";
import { friendly, passing, type Toast } from "../state/roomReducer";

/** A problem, or something to read. */
export const TOAST_MS = 4000;
/** "Paused": a glance is enough. */
export const GLANCE_MS = 2200;
/** A toast that asks a question stays long enough to read and answer. */
export const SUGGEST_TOAST_MS = 15000;
/** Long enough to notice the wrong tab went. */
export const UNDO_TOAST_MS = 7000;
/** "Time's up": until someone has seen it, or it is long past. */
export const BELL_MS = 600_000;
/** About this phone itself: worth reading twice. */
export const NEWS_TOAST_MS = 6500;
/** Two short lines in the header; anything longer is something to read, at the bottom. */
const GLANCE_LENGTH = 60;

/** Where a passing word goes when nothing on the page says it (the header, the command box, the
 * playback bar): over the touchpad of a phone on its side, at the very top over a sheet, or at the
 * foot with the other messages. Never on a key in use. */
export type GlancePlace = "pad" | "top" | "foot";
const PLACE: Record<Exclude<GlancePlace, "foot">, string> = {
  pad: "left-0 w-1/2 mt-[calc(env(safe-area-inset-top)+5.25rem)] justify-items-center px-4",
  top: "inset-x-0 mt-[calc(env(safe-area-inset-top)+0.75rem)] justify-items-center px-4",
};

interface ItemProps {
  toast: Toast;
  /** "Time's up" was seen here: it need not ring anywhere else. */
  onAnswerBell?: (toast: Toast) => void;
  /** Whose doing it is, when a friend's. */
  name?: string;
  onDismiss: (id: string) => void;
  onSuggest?: (text: string) => void;
  onUndo?: (toast: Toast) => boolean | void;
}

/** It only confirms: nothing to press and little to read. What a friend did, and a long title, is cut
 * rather than laid over the controls: the player shows it in full. */
export const isGlance = (t: Toast): boolean => passing(t) && !t.quiet && (!!t.by || t.text.startsWith("Playing ") || t.text.length <= GLANCE_LENGTH);

function useGone(id: string, ms: number, onDismiss: (id: string) => void): void {
  useEffect(() => {
    const timer = setTimeout(() => onDismiss(id), ms);
    return () => clearTimeout(timer);
  }, [id, ms, onDismiss]);
}

/** "Paused", or "iPhone: Paused" with that phone's colour when a friend did it. */
function Glance({ toast, name, inHeader, foot = false, onDismiss }: { toast: Toast; name?: string; inHeader: boolean; foot?: boolean; onDismiss: (id: string) => void }) {
  useGone(toast.id, toast.friend ? TOAST_MS : GLANCE_MS, onDismiss);
  const who = toast.friend ?? (toast.by ? name : undefined);
  return (
    <li
      className={`toast ${foot ? "self-center" : "toast-top"} flex max-w-full items-center gap-2 text-sm font-semibold leading-tight text-fg ${inHeader ? "" : "rounded-full bg-key-2 px-4 py-2.5 shadow-float"}`}
    >
      {who && (
        <span aria-hidden className={`flex size-6 flex-none items-center justify-center rounded-full text-[0.625rem] text-[#fff] ${toast.friend ? "arrive" : ""}`} style={{ background: phoneColour(toast.friendId ?? toast.by ?? who) }}>
          {initials(who)}
        </span>
      )}
      <span className={`${inHeader ? "line-clamp-2 break-words" : "truncate"} min-w-0`}>
        {toast.by && name ? `${name}: ` : ""}
        {toast.text}
      </span>
    </li>
  );
}

function Quiet({ toast, onDismiss }: { toast: Toast; onDismiss: (id: string) => void }) {
  useGone(toast.id, GLANCE_MS, onDismiss);
  return <li className="sr-only">{toast.text}</li>;
}

function ToastItem({ toast, name, onDismiss, onAnswerBell, onSuggest, onUndo }: ItemProps) {
  const ms = toast.suggest || toast.getApp ? SUGGEST_TOAST_MS : toast.undoTab || toast.undoSay ? UNDO_TOAST_MS : toast.more ? BELL_MS : toast.news ? NEWS_TOAST_MS : TOAST_MS;
  useGone(toast.id, ms, onDismiss);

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
  if (toast.undoTab || toast.undoSay) {
    return (
      <li className="toast pointer-events-auto flex w-full items-center justify-between gap-1 rounded-bed bg-key-2 pl-5 pr-1 text-sm font-semibold text-fg shadow-float">
        <span className="min-w-0 truncate py-3">{toast.by && name ? `${name}: ` : ""}{toast.text}</span>
        <button
          type="button"
          onClick={() => {
            if (onUndo?.(toast) !== false) onDismiss(toast.id); // (nothing went out: it can be tried again)
          }}
          className="press min-h-11 flex-none rounded-key px-4 text-accent"
        >
          Undo
        </button>
      </li>
    );
  }
  if (toast.kind !== "error") {
    if (toast.bell) {
      return (
        <li className="toast pointer-events-auto flex min-h-14 w-full items-center gap-3 rounded-bed bg-key-2 pl-5 pr-1.5 text-base font-semibold text-fg shadow-float ring-2 ring-accent">
          <span className="ring-bell flex-none text-accent" aria-hidden>
            <Icon name="bell" size={24} />
          </span>
          <span className="min-w-0 flex-1 break-words py-3">{toast.text}</span>
          {toast.more && (
            <button
              type="button"
              aria-label="5 more minutes"
              onClick={() => {
                onSuggest?.(toast.more!);
                onDismiss(toast.id);
              }}
              className="press keycap min-h-11 flex-none px-3 text-sm font-semibold"
            >
              +5 min
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => {
              onAnswerBell?.(toast);
              onDismiss(toast.id);
            }}
            className="press flex size-11 flex-none items-center justify-center rounded-key"
          >
            <Icon name="close" size={16} />
          </button>
        </li>
      );
    }
    // taps go through it to what is underneath
    return (
      <li className={`toast grid min-h-13 w-full place-items-center break-words rounded-bed bg-key-2 px-5 py-3 text-center text-sm font-semibold text-fg shadow-float ${toast.news ? "ring-2 ring-accent" : ""}`}>
        {toast.text}
      </li>
    );
  }
  return (
    <li className={`toast pointer-events-auto flex items-center gap-1 rounded-bed bg-key-2 pl-4 text-base font-medium text-fg shadow-float ring-2 ring-bad/70`} onClick={() => onDismiss(toast.id)}>
      <span className="mr-2 flex-none text-bad" aria-hidden>
        <Icon name="alert" size={22} />
      </span>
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
  onAnswerBell,
  onSuggest,
  onUndo,
  raised = false,
  names,
  header = null,
  place = "top",
  overSheet = false,
}: {
  toasts: Toast[];
  /** Something else sits on the bottom edge: stay above it. */
  raised?: boolean;
  onDismiss: (id: string) => void;
  onAnswerBell?: (toast: Toast) => void;
  onSuggest?: (text: string) => void;
  /** Bring back a tab that was closed, or a timer. */
  onUndo?: (toast: Toast) => boolean | void;
  /** What the phones here are called, by id. */
  names?: ReadonlyMap<string, string>;
  /** The spot in the header where a friend's doing is shown, while it is in sight. */
  header?: HTMLElement | null;
  place?: GlancePlace;
  /** A sheet is open: its buttons are at the bottom, so what is said now is said at the top. */
  overSheet?: boolean;
}) {
  const glances = toasts.filter(isGlance);
  // a bell waits until it is answered: an open sheet makes room for it (index.css)
  const rings = toasts.some((t) => t.bell && !t.quiet);
  useLayoutEffect(() => {
    document.body.toggleAttribute("data-bell", rings);
    return () => document.body.removeAttribute("data-bell");
  }, [rings]);
  const say = (some: Toast[], inHeader: boolean) => some.map((t) => (
    <Glance key={t.id} toast={t} name={t.by ? names?.get(t.by) : undefined} inHeader={inHeader} foot={!inHeader && place === "foot"} onDismiss={onDismiss} />
  ));
  const elsewhere = say(header ? glances.filter((t) => !friendly(t)) : glances, false);
  return (
    <>
      {header && createPortal(<ul className="absolute inset-0 grid items-center">{say(glances.filter(friendly), true)}</ul>, header)}
      {createPortal(
      // (on the page itself, or an open sheet would darken what is said)
      <div role="status" aria-live="polite">
        {place !== "foot" && <ul className={`pointer-events-none fixed top-0 z-[60] grid ${PLACE[place]}`}>{elsewhere}</ul>}
        <ul>
          {toasts.filter((t) => t.quiet).map((t) => (
            <Quiet key={t.id} toast={t} onDismiss={onDismiss} />
          ))}
        </ul>
        <ul
          data-over-sheet={overSheet || undefined}
          className={`pointer-events-none fixed inset-x-0 z-[60] mx-auto ${overSheet ? "top-0 mt-[calc(env(safe-area-inset-top)+0.75rem)]" : "bottom-0"} ${overSheet ? "" : raised ? "mb-[calc(env(safe-area-inset-bottom)+5.5rem)]" : "mb-[calc(env(safe-area-inset-bottom)+1rem)]"} flex max-w-md flex-col gap-2 px-4 ${place === "pad" ? "short:bottom-auto short:top-0 short:mx-0 short:mb-0 short:mt-[calc(env(safe-area-inset-top)+5.25rem)] short:w-[46vw] short:pl-[max(1rem,env(safe-area-inset-left))]" : ""}`}
        >
          {place === "foot" && elsewhere}
          {toasts.filter((t) => !t.quiet && !isGlance(t)).map((t) => (
            <ToastItem key={t.id} toast={t} name={t.by ? names?.get(t.by) : undefined} onDismiss={onDismiss} onAnswerBell={onAnswerBell} onSuggest={onSuggest} onUndo={onUndo} />
          ))}
        </ul>
      </div>,
      document.body,
      )}
    </>
  );
}
