/**
 * The short code under the QR (K7QM-4XPA), as pc-daemon/pair_codes.py makes it: 8 characters
 * that cannot be confused, 10 minutes, one use. The relay only sees its SHA-256 and confirms it
 * (pair.code.ok) before the TV page shows it. The code itself is kept in memory only.
 */
import { sha256Hex } from "./identity";

export const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LEN = 8;
export const CODE_TTL_S = 600;
export const REFRESH_BEFORE_S = 90;

export const normalizeCode = (code: string): string => [...code.toUpperCase()].filter((ch) => /[A-Z0-9]/.test(ch)).join("");
export const displayCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;
export const codeHash = (code: string): Promise<string> => sha256Hex(normalizeCode(code));

function randomCode(): string {
  // rejection sampling: every character equally likely
  const out: string[] = [];
  while (out.length < CODE_LEN) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && out.length < CODE_LEN) out.push(ALPHABET[b % ALPHABET.length]!);
    }
  }
  return out.join("");
}

interface Live {
  code: string;
  hash: string;
  expiresAt: number;
  confirmed: boolean;
}

export class PairCodes {
  private current: Live | null = null;
  /** Register this hash with the relay for this many seconds (set by the relay client). */
  onNew: (hash: string, ttl: number) => void = () => undefined;
  /** The code changed or was confirmed: the TV page and popup redraw. */
  onChange: () => void = () => undefined;

  constructor(
    private readonly clock: () => number = () => Date.now() / 1000,
    private readonly newCode: () => string = randomCode,
  ) {}

  async fresh(): Promise<Live> {
    const now = this.clock();
    if (!this.current || this.current.expiresAt - now < REFRESH_BEFORE_S) await this.rotate();
    return this.current!;
  }

  /** A new code (a phone just paired, someone lost owner rights, or the old one ran out). */
  async rotate(): Promise<void> {
    const code = this.newCode();
    this.current = { code, hash: await codeHash(code), expiresAt: this.clock() + CODE_TTL_S, confirmed: false };
    this.onNew(this.current.hash, CODE_TTL_S);
    this.onChange();
  }

  /** The room is gone, and its code with it: the next one asked for is new. */
  forget(): void {
    this.current = null;
    this.onChange();
  }

  /** Tell the relay the current code again (after a reconnect). */
  announce(): void {
    const c = this.current;
    if (c && c.expiresAt > this.clock()) this.onNew(c.hash, Math.floor(c.expiresAt - this.clock()));
  }

  confirm(hash: string): void {
    if (this.current && this.current.hash === hash && !this.current.confirmed) {
      this.current = { ...this.current, confirmed: true };
      this.onChange();
    }
  }

  /** The code for the TV page ("K7QM-4XPA"), or null until the relay knows it. */
  async shown(): Promise<string | null> {
    const c = await this.fresh();
    return c.confirmed ? displayCode(c.code) : null;
  }

  /** For "Invite a friend": the live code and its seconds left, or null until confirmed. */
  async invite(): Promise<[string, number] | null> {
    const c = await this.fresh();
    return c.confirmed ? [c.code, Math.max(1, Math.floor(c.expiresAt - this.clock()))] : null;
  }
}
