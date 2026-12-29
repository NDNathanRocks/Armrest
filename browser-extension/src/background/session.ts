/**
 * When the extension is connected to the relay. The relay is paid per message and shared by
 * everybody, so nothing connects by itself: a press on Connect or on one of the QR buttons starts
 * a session, and it ends when nobody uses it. A phone cannot wake a resting extension, so once a
 * phone has been used the session outlasts a long film.
 */
import type { KeyValueStore } from "./store";

const KEY = "session.until.v1";
export const WAIT_FOR_PHONE_MS = 10 * 60_000;
export const AFTER_USE_MS = 3 * 3600_000;
/** Use moves the end on at most this often: a touchpad must not write with every move. */
const WRITE_EVERY_MS = 60_000;

export class UseSession {
  private until = 0;
  /** ``store`` is forgotten when the browser closes: it never starts up connected. */
  constructor(
    private readonly store: KeyValueStore,
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    const saved = await this.store.get(KEY).catch(() => null);
    if (typeof saved === "number") this.until = Math.max(this.until, saved);
  }

  get active(): boolean {
    return this.until > this.now();
  }

  /** Connect or a QR button was pressed. */
  begin(): Promise<void> {
    return this.extend(WAIT_FOR_PHONE_MS);
  }

  /** A phone came, or did something. */
  used(): Promise<void> {
    return this.active ? this.extend(AFTER_USE_MS) : Promise.resolve();
  }

  end(): Promise<void> {
    this.until = 0;
    return this.store.remove(KEY);
  }

  private extend(ms: number): Promise<void> {
    const until = this.now() + ms;
    if (until - this.until < WRITE_EVERY_MS) return Promise.resolve();
    this.until = until;
    return this.store.set(KEY, until);
  }
}
