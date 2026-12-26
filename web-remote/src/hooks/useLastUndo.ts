import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Toast } from "../state/roomReducer";

/** How long "undo", typed or said, still means the last thing that could be undone. */
export const UNDO_BY_WORD_MS = 60_000;

/** The last message that offered "Undo", for the word itself: not long after, and until it is done. */
export function useLastUndo(toasts: readonly Toast[]): { last: () => Toast | null; done: (id: string) => void } {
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
  return useMemo(() => ({ last: recall, done }), [recall, done]);
}
