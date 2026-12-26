import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Toast } from "../state/roomReducer";
import { undoSaid, type Said, type Undone } from "../utils/undoByWords";

/** How long "undo", typed or said, still means the last thing that could be undone. */
export const UNDO_BY_WORD_MS = 60_000;

interface LastUndo {
  /** The last message that offered "Undo", if nothing was done since. */
  last: () => Toast | null;
  done: (id: string) => void;
  /** Words went out: this is what the room was like, and the question they answered, if any. */
  sent: (text: string, room: Said["room"], asked?: string) => void;
  /** The last words, if nothing was done since, and what takes back what they did (null: nothing can). */
  said: (room: Said["room"]) => { text: string; back: Undone | null } | null;
  /** Taken back: "undo" once more has nothing left to do. */
  forget: () => void;
}

/** What the word "undo" means now: not long after, and until it is done. */
export function useLastUndo(toasts: readonly Toast[], playing: Said["room"]["now_playing"], steps: number, idle: readonly number[]): LastUndo {
  // when the TV last said where the film is: it has played on since
  const report = useRef({ position: 0, running: false, at: 0 });
  const [position, running] = [playing?.position_s ?? 0, !!playing?.is_playing];
  useEffect(() => {
    report.current = { position, running, at: Date.now() };
  }, [position, running, playing?.title]);
  const placeNow = useCallback(() => {
    const { position: reported, running: on, at } = report.current;
    return reported + (on ? (Date.now() - at) / 1000 : 0);
  }, []);
  const words = useRef<(Said & { step: number })[]>([]);
  const last = useRef<{ toast: Toast; at: number; steps: number } | null>(null);
  const count = useRef({ steps, idle });
  /** Whether anything was done after that step: words that did nothing count for nothing. */
  const acted = useCallback((since: number) => count.current.steps - since > count.current.idle.filter((s) => s > since).length, []);
  const offered = toasts.findLast((t) => t.undoTab || t.undoSay);
  useEffect(() => {
    if (offered && last.current?.toast.id !== offered.id) last.current = { toast: offered, at: Date.now(), steps };
    count.current = { steps, idle };
  }, [offered, steps, idle]);
  const recall = useCallback(() => {
    const was = last.current;
    return was && !acted(was.steps) && Date.now() - was.at < UNDO_BY_WORD_MS ? was.toast : null;
  }, [acted]);
  // (its id is kept: the message may still be on screen, and must not count as a new offer)
  const done = useCallback((id: string) => {
    if (last.current?.toast.id === id) last.current = { ...last.current, at: 0 };
  }, []);
  return useMemo(
    () => ({
      last: recall,
      done,
      sent: (text, room, asked = "") => {
        const step = count.current.steps + 1; // (they are a step themselves)
        words.current = [...words.current.filter((w) => w.step < step), { text, at: Date.now(), room, place: placeNow(), time: /how long|when should/i.test(asked), step }].slice(-5);
      },
      said: (room) => {
        const was = words.current.findLast((w) => !count.current.idle.includes(w.step));
        const now = Date.now();
        if (!was || acted(was.step) || now - was.at >= UNDO_BY_WORD_MS) return null;
        return { text: was.text, back: undoSaid(was, room, placeNow(), now) };
      },
      forget: () => {
        words.current = [];
      },
    }),
    [recall, done, placeNow, acted],
  );
}
