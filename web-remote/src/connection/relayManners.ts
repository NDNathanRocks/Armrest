/**
 * How this phone behaves on the relay, which is paid per message and shared by everybody. On the
 * home Wi-Fi link none of this applies: messages there cost nothing.
 */

/** Touchpad moves go out this often: a finger makes 25 a second, and the relay carries each twice. */
export const RELAY_POINTER_MS = 120;
/** Commands check the line themselves (watch), so this only has to notice a quiet screen's. */
export const RELAY_HEARTBEAT_MS = 60_000;
export const RELAY_STALE_MS = 150_000;

/** After repeated failures: 15 s for the first minute, then twice as long each time, to 5 minutes. */
export function slowRetryMs(tries: number): number {
  return Math.min(300_000, 15_000 * 2 ** Math.max(0, tries - 3));
}

/** Until the relay counts anew (midnight UTC), and up to 10 minutes: not every phone at once. */
export function untilTomorrowMs(now: number, rng: () => number = Math.random): number {
  const day = 86_400_000;
  return day - (now % day) + rng() * 600_000;
}

/** The last safety net: more than a hand can do is a fault here, and stays in this phone. */
export class SendBudget {
  private tokens: number;
  private at: number;
  constructor(
    private readonly now: () => number,
    private readonly perSecond = 12,
    private readonly burst = 60,
  ) {
    this.tokens = burst;
    this.at = now();
  }
  take(): boolean {
    const now = this.now();
    this.tokens = Math.min(this.burst, this.tokens + (Math.max(0, now - this.at) / 1000) * this.perSecond);
    this.at = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export interface Move {
  dx?: number;
  dy?: number;
  scroll?: number;
}

/** What one message may carry (contracts.py InputPointerPayload). */
const MOST = { dx: 400, dy: 400, scroll: 30 };

/** A flick too big for one message, in as many as it takes. */
export function inParts(move: Move): Move[] {
  const keys = (["dx", "dy", "scroll"] as const).filter((k) => move[k] !== undefined);
  const n = Math.max(1, ...keys.map((k) => Math.ceil(Math.abs(move[k]!) / MOST[k])));
  return Array.from({ length: n }, () => Object.fromEntries(keys.map((k) => [k, move[k]! / n])) as Move);
}

/** Adds moves up and hands them on at most once per ``ms``: the cursor ends where the finger did. */
export class MoveBatcher {
  private waiting: Move | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = -Infinity;
  constructor(
    private readonly send: (move: Move) => void,
    private readonly now: () => number,
    private readonly ms = RELAY_POINTER_MS,
  ) {}
  push(move: Move): void {
    const w: Move = this.waiting ?? {};
    for (const k of ["dx", "dy", "scroll"] as const) if (move[k] !== undefined) w[k] = (w[k] ?? 0) + move[k];
    this.waiting = w;
    const left = this.ms - (this.now() - this.last);
    if (left <= 0) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), left);
  }
  /** Before a click: it must land where the finger has gone. */
  flush(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const move = this.waiting;
    this.waiting = null;
    if (!move) return;
    this.last = this.now();
    for (const part of inParts(move)) this.send(part);
  }
  drop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.waiting = null;
  }
}
