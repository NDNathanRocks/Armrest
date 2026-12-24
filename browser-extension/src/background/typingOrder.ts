/**
 * Typing from a phone, put back in the order it was typed: the extension's version of
 * pc-daemon/typing_order.py. The cloud relay may deliver two messages sent a moment apart the
 * wrong way round, so a phone numbers its keys and text (run: one connection, seq: 0, 1, 2 ...).
 */
export const MAX_HELD = 64;
/** How long typing that arrived early waits for the key before it. */
export const TYPING_WAIT_MS = 300;

export class TypingOrder<T> {
  private run = "";
  private next = 0;
  private held = new Map<number, T>();

  get waiting(): boolean {
    return this.held.size > 0;
  }

  /** What may be typed now, in order (nothing, while an earlier one is missing). */
  arrive(run: string, seq: number, item: T): T[] {
    const due: T[] = [];
    if (run !== this.run) {
      due.push(...this.giveUp()); // the phone connected again: numbers start over
      this.run = run;
      this.next = 0;
    }
    if (seq < this.next) return [...due, item]; // given up on, but here after all
    this.held.set(seq, item);
    while (this.held.has(this.next)) {
      due.push(this.held.get(this.next)!);
      this.held.delete(this.next++);
    }
    if (this.held.size > MAX_HELD) due.push(...this.giveUp());
    return due;
  }

  /** Stop waiting for what is missing: everything held, in order. */
  giveUp(): T[] {
    const seqs = [...this.held.keys()].sort((a, b) => a - b);
    const due = seqs.map((s) => this.held.get(s)!);
    if (seqs.length) this.next = seqs[seqs.length - 1]! + 1;
    this.held.clear();
    return due;
  }
}
