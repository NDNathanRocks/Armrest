/**
 * Android keyboards (Gboard and friends) "compose" a whole word and only commit it at the end,
 * so waiting for compositionend makes the TV lag a word behind. Instead, each time the composed
 * word changes, send the difference from what the TV already has: backspaces for the characters
 * that changed, then the new ones. "hel" -> "help" is one "p"; "teh" -> "the" is two backspaces
 * and "he".
 */
export interface CompositionDelta {
  backspaces: number;
  insert: string;
}

export function diffComposition(sent: string, next: string): CompositionDelta {
  // by code point, so an emoji is one backspace, not two
  const a = Array.from(sent);
  const b = Array.from(next);
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  return { backspaces: a.length - same, insert: b.slice(same).join("") };
}

/** Text the TV ends up with after a delta, for the "last typed" echo and for tests. */
export function applyDelta(text: string, delta: CompositionDelta): string {
  const chars = Array.from(text);
  return chars.slice(0, Math.max(0, chars.length - delta.backspaces)).join("") + delta.insert;
}
