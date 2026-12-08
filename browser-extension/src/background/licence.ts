/**
 * Is this copy licensed? The same rules and keys as the desktop app (pc-daemon/licensing.py):
 *
 * - Before 1.0.0 everything is a free preview: no trial clock, nothing to show.
 * - From 1.0.0: an Armrest licence key (Ed25519-signed, checked offline against the same public
 *   key), otherwise a 14-day trial from the first run. A clock turned back does not restart it.
 * - An expired trial still pairs phones and shows the TV's state; commands are refused with a
 *   message saying how to buy, and Buy still works.
 *
 * One key works on every Armrest agent (Windows, Mac, the extension).
 */
import { verifyAsync } from "@noble/ed25519";
import type { KeyValueStore } from "./store";

export const TRIAL_DAYS = 14;
export const KEY_PREFIX = "ARMREST1.";
const DAY_S = 86_400;
// The public half of the key pair that signs licence keys (pc-daemon/licensing.py PUBLIC_KEY_B64).
export const PUBLIC_KEY_B64 = "O8kB2-iAedL-NRTMvMAsdLtZEg7ULTmXtAT3bRO8ZFA";
const RECORD = "licence.v1";

export type Status = "active" | "trial" | "expired";
export interface Licence {
  status: Status;
  source: "key" | "trial" | "preview";
  daysLeft: number | null;
  holder: string | null;
}

export const isPreview = (version: string): boolean => Number.parseInt(version.split(".")[0] ?? "0", 10) < 1;

function b64d(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** The name on a genuine key, or null (a typo, forged, or for another key pair). */
export async function verifyKey(text: string, publicKeyB64 = PUBLIC_KEY_B64): Promise<{ name: string; order: string } | null> {
  const key = text.replace(/\s+/g, "");
  if (!key.startsWith(KEY_PREFIX) || key.split(".").length !== 3) return null;
  const [, body, sig] = key.split(".") as [string, string, string];
  try {
    if (!(await verifyAsync(b64d(sig), new TextEncoder().encode(body), b64d(publicKeyB64)))) return null;
    const data = JSON.parse(new TextDecoder().decode(b64d(body))) as { n?: unknown; o?: unknown };
    return { name: String(data.n ?? "").slice(0, 64), order: String(data.o ?? "").slice(0, 64) };
  } catch {
    return null;
  }
}

export function trialLicence(firstRun: number, now: number, days = TRIAL_DAYS): Licence {
  const left = Math.ceil(days - Math.max(0, now - firstRun) / DAY_S);
  if (left <= 0) return { status: "expired", source: "trial", daysLeft: 0, holder: null };
  return { status: "trial", source: "trial", daysLeft: Math.min(left, days), holder: null };
}

interface Record_ {
  first_run?: number;
  last_seen?: number;
  key?: string;
}

export class LicenceManager {
  current: Licence = { status: "active", source: "preview", daysLeft: null, holder: null };

  constructor(
    private readonly store: KeyValueStore,
    private readonly version: string,
    private readonly clock: () => number = () => Date.now() / 1000,
    private readonly publicKey = PUBLIC_KEY_B64,
  ) {}

  private async record(): Promise<Record_> {
    const r = (await this.store.get(RECORD)) as Record_ | undefined;
    return r && typeof r === "object" ? r : {};
  }

  async refresh(): Promise<Licence> {
    if (isPreview(this.version)) {
      this.current = { status: "active", source: "preview", daysLeft: null, holder: null };
      return this.current;
    }
    const data = await this.record();
    const now = this.clock();
    if (typeof data.first_run !== "number") data.first_run = now;
    if (typeof data.last_seen !== "number" || now > data.last_seen) data.last_seen = now;
    await this.store.set(RECORD, data);
    if (data.key) {
      const info = await verifyKey(data.key, this.publicKey);
      if (info) {
        this.current = { status: "active", source: "key", daysLeft: null, holder: info.name || null };
        return this.current;
      }
    }
    this.current = trialLicence(data.first_run, Math.max(now, data.last_seen));
    return this.current;
  }

  /** Save a genuine key; null when it is not one. */
  async enterKey(text: string): Promise<Licence | null> {
    if (!(await verifyKey(text, this.publicKey))) return null;
    const data = await this.record();
    data.key = text.replace(/\s+/g, "");
    await this.store.set(RECORD, data);
    return this.refresh();
  }

  allows(): boolean {
    return this.current.status !== "expired";
  }

  refusal(): string {
    return "Your free Armrest trial has ended. Tap Buy to keep using it.";
  }

  /** What the phones see (RoomState.license); null = nothing to show. */
  state(): { status: "trial" | "expired"; days_left: number | null } | null {
    return this.current.status === "active" ? null : { status: this.current.status, days_left: this.current.daysLeft };
  }
}
