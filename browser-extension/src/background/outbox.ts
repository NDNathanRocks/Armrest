/**
 * State changes on their way to the phones, over a relay that is paid per message (the desktop
 * app does the same, pc-daemon/relay_diet.py): nothing while no phone is there, nothing for a film
 * that simply plays on (the phone counts the seconds itself), and for state that never stops
 * changing one message every few seconds, with everything in it.
 */
type Patch = Record<string, unknown>;
type Playing = { is_playing?: boolean; position_s?: number } & Patch;

/** Further off than this, the phone's clock is wrong. */
export const DRIFT_S = 3;
export const BURST = 20;
export const EVERY_MS = 5000;

export class PatchOutbox {
  private waiting: Patch | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private told: { playing: Playing; at: number } | null = null;
  private tokens = BURST;
  private at: number;

  constructor(
    private readonly send: (patch: Patch) => void,
    private readonly someoneThere: () => boolean,
    private readonly now: () => number = Date.now,
  ) {
    this.at = now();
  }

  push(patch: Patch): void {
    if (!this.someoneThere()) return this.forget(); // one that comes asks for the whole state
    if (!this.waiting && this.playsOn(patch)) return;
    this.waiting = { ...this.waiting, ...patch };
    if (this.timer === null) this.flush();
  }

  /** A whole snapshot goes out, or nobody is there: what waited is in it, or not needed. */
  forget(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.waiting = null;
    this.told = null;
  }

  private flush(): void {
    this.timer = null;
    if (!this.waiting) return;
    if (!this.someoneThere()) return this.forget();
    const now = this.now();
    this.tokens = Math.min(BURST, this.tokens + Math.max(0, now - this.at) / EVERY_MS);
    this.at = now;
    if (this.tokens < 1) {
      this.timer = setTimeout(() => this.flush(), Math.ceil((1 - this.tokens) * EVERY_MS));
      return;
    }
    this.tokens -= 1;
    const patch = this.waiting;
    this.waiting = null;
    if ("now_playing" in patch) this.told = patch["now_playing"] ? { playing: patch["now_playing"] as Playing, at: now } : null;
    this.send(patch);
  }

  private playsOn(patch: Patch): boolean {
    const playing = patch["now_playing"] as Playing | null | undefined;
    if (Object.keys(patch).some((k) => k !== "now_playing" && k !== "rev")) return false;
    if (!this.told || !playing?.is_playing) return false;
    if (JSON.stringify({ ...this.told.playing, position_s: 0 }) !== JSON.stringify({ ...playing, position_s: 0 })) return false;
    const expected = (this.told.playing.position_s ?? 0) + (this.now() - this.told.at) / 1000;
    return Math.abs((playing.position_s ?? 0) - expected) <= DRIFT_S;
  }
}
