import { useCallback, useEffect, useRef } from "react";
import type { Toast } from "../state/roomReducer";

/** How long "undo", typed or said, still means the last thing that could be undone. */
export const UNDO_BY_WORD_MS = 60_000;

/** The last message that offered "Undo", for the word itself: once, and not long after. */
export function useLastUndo(toasts: readonly Toast[]): () => Toast | null {
  const last = useRef<{ toast: Toast; at: number } | null>(null);
  const offered = toasts.findLast((t) => t.undoTab || t.undoSay);
  useEffect(() => {
    if (offered && last.current?.toast.id !== offered.id) last.current = { toast: offered, at: Date.now() };
  }, [offered]);
  return useCallback(() => {
    const was = last.current;
    last.current = null;
    return was && Date.now() - was.at < UNDO_BY_WORD_MS ? was.toast : null;
  }, []);
}
