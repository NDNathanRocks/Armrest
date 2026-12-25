import { useEffect, useState } from "react";

/** Longer than this without the TV's word, and what it last said is shown again. */
const TRUST_MS = 4000;

/**
 * A switch that answers the thumb at once: it shows what was asked for until the TV says so too.
 * On a slow connection the answer takes a second, and a key that waits for it feels broken. Each
 * press expects one change from the TV, so pressing twice does not flicker in between. When a
 * command fails (`failure`: the latest problem's id) the TV's own word counts again.
 */
export function useInstant(reported: boolean | undefined, failure: string | undefined): [boolean, () => void] {
  const [guess, setGuess] = useState<{ value: boolean; changes: number } | null>(null);
  const [last, setLast] = useState(reported);
  const [failed, setFailed] = useState(failure);
  if (reported !== last) {
    setLast(reported);
    setGuess((g) => (g && g.changes > 1 && reported !== undefined ? { ...g, changes: g.changes - 1 } : null));
  }
  if (failure !== failed) {
    setFailed(failure);
    if (failure !== undefined) setGuess(null);
  }
  useEffect(() => {
    if (!guess) return;
    const id = setTimeout(() => setGuess(null), TRUST_MS);
    return () => clearTimeout(id);
  }, [guess]);
  const flip = () => {
    if (reported !== undefined) setGuess((g) => ({ value: !(g ? g.value : reported), changes: (g?.changes ?? 0) + 1 }));
  };
  return [guess ? guess.value : reported === true, flip];
}
