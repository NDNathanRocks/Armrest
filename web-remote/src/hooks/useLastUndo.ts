import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Toast } from "../state/roomReducer";
import { undoSaid, type Said, type Undone } from "../utils/undoByWords";

/** How long "undo", typed or said, still means the last thing that could be undone. */
export const UNDO_BY_WORD_MS = 60_000;

interface LastUndo {
  /** The last message that offered "Undo". */
  last: () => Toast | null;
  done: (id: string) => void;
  /** Words went out: this is what the room was like. */
  sent: (text: string, room: Said["room"]) => void;
  /** The last words, and what takes back what they did (null: nothing can). */
  said: (room: Said["room"]) => { text: string; back: Undone | null } | null;
  /** Taken back: "undo" once more has nothing left to do. */
  forget: () => void;
}

/** What the word "undo" means now: not long after, and until it is done. */
export function useLastUndo(toasts: readonly Toast[]): LastUndo {
  const words = useRef<Said | null>(null);
  const last = useRef<{ toast: Toast; at: number } | null>(null);
  const offered = toasts.findLast((t) => t.undoTab || t.undoSay);
  useEffect(() => {
    if (offered && last.current?.toast.id !== offered.id) last.current = { toast: offered, at: Date.now() };
  }, [offered]);
  const recall = useCallback(() => {
    const was = last.current;
    return was && Date.now() - was.at < UNDO_BY_WORD_MS ? was.toast : null;
  }, []);
  // (its id is kept: the message may still be on screen, and must not count as a new offer)
  const done = useCallback((id: string) => {
    if (last.current?.toast.id === id) last.current = { ...last.current, at: 0 };
  }, []);
  return useMemo(
    () => ({
      last: recall,
      done,
      sent: (text, room) => {
        words.current = { text, at: Date.now(), room };
      },
      said: (room) => {
        const was = words.current;
        const now = Date.now();
        if (!was || now - was.at >= UNDO_BY_WORD_MS) return null;
        const offeredSince = (last.current?.at ?? 0) > was.at; // ("cancel the timer": its message has the button)
        return { text: was.text, back: offeredSince ? null : undoSaid(was, room, now) };
      },
      forget: () => {
        words.current = null;
      },
    }),
    [recall, done],
  );
}
