/**
 * This browser's room: made here on first run and never shipped (like pc-daemon/room.py).
 *
 * room_id names the room, room_secret is in the QR (phones trade it for their own token at the
 * relay), pc_key proves to the relay that this agent owns the room. They live in the extension's
 * own storage, which web pages and other extensions cannot read; the relay only ever sees
 * hashes of the secret and key. Removing the extension removes them.
 */
import { type KeyValueStore, chromeLocal } from "./store";

export interface Identity {
  roomId: string;
  roomSecret: string;
  pcKey: string;
  createdAt: number;
  /** Device ids this browser cut off (kept so a revoked phone stays out). */
  revoked: string[];
}

const KEY = "identity.v1";

/** Python's secrets.token_urlsafe(n): n random bytes, base64url, no padding. */
export function tokenUrlsafe(bytes: number): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  let text = "";
  for (const b of raw) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fresh(): Identity {
  return {
    roomId: tokenUrlsafe(9),
    roomSecret: tokenUrlsafe(24),
    pcKey: tokenUrlsafe(32),
    createdAt: Date.now() / 1000,
    revoked: [],
  };
}

const valid = (x: unknown): x is Identity => {
  const i = x as Partial<Identity> | null;
  return !!i && typeof i.roomId === "string" && typeof i.roomSecret === "string" && typeof i.pcKey === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(i.roomId);
};

export class IdentityStore {
  private current: Identity | null = null;
  private loading: Promise<Identity> | null = null;
  constructor(private readonly store: KeyValueStore = chromeLocal) {}

  async load(): Promise<Identity> {
    if (this.current) return this.current;
    // asked twice at once on the first run: both must get the same new room
    this.loading ??= this.read().finally(() => (this.loading = null));
    return this.loading;
  }

  private async read(): Promise<Identity> {
    const saved = await this.store.get(KEY);
    if (valid(saved)) {
      this.current = { ...saved, revoked: Array.isArray(saved.revoked) ? saved.revoked : [] };
    } else {
      this.current = fresh();
      await this.store.set(KEY, this.current);
    }
    return this.current;
  }

  /** "Reset the QR code": a new secret, so printed or photographed QR codes stop pairing.
   * The room and its paired phones stay. */
  async rotateSecret(): Promise<Identity> {
    const now = await this.load();
    this.current = { ...now, roomSecret: tokenUrlsafe(24) };
    await this.store.set(KEY, this.current);
    return this.current;
  }

  async addRevoked(ids: Iterable<string>): Promise<void> {
    const now = await this.load();
    const merged = [...new Set([...now.revoked, ...ids])].slice(-100);
    this.current = { ...now, revoked: merged };
    await this.store.set(KEY, this.current);
  }

  /** "Forget this browser": a brand-new room; every phone must pair again. */
  async reset(): Promise<Identity> {
    this.current = fresh();
    await this.store.set(KEY, this.current);
    return this.current;
  }
}

export function pairingUrl(appUrl: string, identity: Identity): string {
  const query = new URLSearchParams({ room: identity.roomId, secret: identity.roomSecret });
  return `${appUrl.replace(/\/$/, "")}/?${query.toString()}`;
}
