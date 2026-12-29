/**
 * The extension's connection to the relay: the same room protocol as the desktop app
 * (pc-daemon/cloud_relay_client.py), with two browser-specific parts:
 *
 * - Login: a browser cannot set request headers on a WebSocket, so the pc_key and the secret's
 *   hash travel as WebSocket subprotocols ("armrest.v1", "k.<key>", "h.<hash>"). The relay
 *   answers with "armrest.v1" only, so the key is never echoed.
 * - Keepalive: Chrome stops an idle extension service worker after 30 s, and its socket with
 *   it. While a session lasts (session.ts), a call to Chrome itself every 25 s keeps it, which
 *   costs nothing. The relay only needs a word every few minutes, as API Gateway drops a socket
 *   idle for 10. A relay that lists "keepalive" in relay.info swallows {"type":"keepalive"} there
 *   (no Lambda, no reply); an older relay gets a ping instead.
 */
import { type Envelope, envelope, parseEnvelope } from "../protocol";
import { byteLength } from "./savedPages";

export type RelayStatus = "connecting" | "up" | "down";
export const AWAKE_MS = 25_000;
export const KEEPALIVE_MS = 8 * 60_000;
const MAX_FRAME_BYTES = 30 * 1024; // API Gateway's frame limit is 32 KB
/** The lists a phone can do without the end of, and the end it misses least (as on the desktop
 * app): the oldest saved pages, the tabs furthest from the one on screen, the last buttons. */
const TRIMMABLE = { bookmarks: "shift", tabs: "pop", shared_buttons: "pop" } as const;

/** The message as text for one frame; room state too long for it loses the ends of its lists. */
export function fitFrame(msg: Envelope): string | null {
  const data = JSON.stringify(msg);
  if (byteLength(data) <= MAX_FRAME_BYTES) return data;
  if (msg.type !== "state.snapshot" && msg.type !== "state.patch") return null;
  const payload = { ...(msg.payload as Record<string, unknown>) };
  const lists = Object.keys(TRIMMABLE).filter((k) => Array.isArray(payload[k])) as (keyof typeof TRIMMABLE)[];
  for (const k of lists) payload[k] = [...(payload[k] as unknown[])];
  const size = new Map(lists.map((k) => [k, byteLength(payload[k])]));
  let over = byteLength(data) - MAX_FRAME_BYTES;
  while (over > 0) {
    const longest = lists.filter((k) => (payload[k] as unknown[]).length).sort((a, b) => size.get(b)! - size.get(a)!)[0];
    if (!longest) return null;
    const gone = byteLength((payload[longest] as unknown[])[TRIMMABLE[longest]]()) + 1;
    size.set(longest, size.get(longest)! - gone);
    over -= gone;
  }
  return JSON.stringify({ ...msg, payload });
}

export const STABLE_AFTER_MS = 30_000;

/** Full-jitter exponential backoff, as the desktop app (at least 0.5 s, at most 60 s). */
export function backoffDelay(attempt: number, rng: () => number = Math.random, base = 1, cap = 60, floor = 0.5): number {
  const ceiling = Math.min(cap, base * 2 ** Math.min(attempt, 30));
  return Math.max(floor, rng() * ceiling);
}

export interface Credentials {
  roomId: string;
  pcKey: string;
  secretHash: string;
}

export interface RelayOptions {
  url: string;
  credentials: () => Promise<Credentials>;
  onMessage: (msg: Envelope) => void;
  onOpen: (send: (msg: Envelope) => boolean) => void;
  onStatus?: (status: RelayStatus) => void;
  /** Any call to an extension API: it keeps the service worker running for another 30 s. */
  stayAwake?: () => void;
  socket?: (url: string, protocols: string[]) => WebSocket;
  rng?: () => number;
  now?: () => number;
}

export class RelayConnection {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private openedAt = 0;
  private spokeAt = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private keepalive: ReturnType<typeof setInterval> | null = null;
  private stopped = true;
  /** Bumped by stop(): a connect still loading credentials from before then gives up. */
  private generation = 0;
  /** A connect is loading credentials (no socket yet): ensure() must not start another. */
  private loading = false;
  private roomId = "";
  status: RelayStatus = "down";
  /** relay.info features of the relay we are talking to (empty: an older relay). */
  features = new Set<string>();

  constructor(private readonly opts: RelayOptions) {}

  get connected(): boolean {
    return this.status === "up";
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    this.loading = false;
    this.clearTimers();
    this.ws?.close(1000, "stopped");
    this.ws = null;
    this.setStatus("down");
  }

  /** Reconnect now (network back, woke from sleep, the QR secret changed). */
  restart(): void {
    this.stop();
    this.attempt = 0;
    this.start();
  }

  /** Make sure a socket exists (the alarm that wakes a stopped service worker calls this). */
  ensure(): void {
    if (this.stopped) this.start();
    else if (!this.ws && !this.retry && !this.loading) void this.connect();
  }

  send(msg: Envelope): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const data = fitFrame(msg);
    if (data === null) return false;
    this.ws.send(data);
    return true;
  }

  private setStatus(status: RelayStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.opts.onStatus?.(status);
  }

  private clearTimers(): void {
    if (this.retry) clearTimeout(this.retry);
    if (this.keepalive) clearInterval(this.keepalive);
    this.retry = null;
    this.keepalive = null;
  }

  private async connect(): Promise<void> {
    if (this.stopped || !this.opts.url) return;
    const gen = this.generation;
    this.setStatus("connecting");
    this.loading = true;
    let creds: Credentials;
    try {
      creds = await this.opts.credentials();
    } catch {
      if (gen !== this.generation) return;
      this.loading = false;
      this.scheduleRetry();
      return;
    }
    // stopped or restarted meanwhile: that newer connect (if any) owns the socket, and these
    // credentials may be a forgotten room's
    if (gen !== this.generation) return;
    this.loading = false;
    this.roomId = creds.roomId;
    const url = `${this.opts.url}?${new URLSearchParams({ room: creds.roomId, role: "pc" }).toString()}`;
    const protocols = ["armrest.v1", `k.${creds.pcKey}`, `h.${creds.secretHash}`];
    let ws: WebSocket;
    try {
      ws = this.opts.socket ? this.opts.socket(url, protocols) : new WebSocket(url, protocols);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.openedAt = (this.opts.now ?? Date.now)();
      this.features = new Set();
      this.setStatus("up");
      // hello: the relay answers with room.key, presence and (0.8.0+) relay.info
      this.send(envelope("state.sync", creds.roomId, { relay_info: true }));
      this.spokeAt = this.openedAt;
      this.keepalive = setInterval(() => this.beat(), AWAKE_MS);
      this.opts.onOpen((msg) => this.send(msg));
    };
    ws.onmessage = (event) => {
      if (this.ws !== ws) return; // a replaced socket's last words
      const msg = parseEnvelope(event.data);
      if (!msg) return;
      if (msg.type === "relay.info") {
        const features = (msg.payload as { features?: unknown }).features;
        this.features = new Set(Array.isArray(features) ? features.filter((f): f is string => typeof f === "string") : []);
      }
      this.opts.onMessage(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.keepalive) clearInterval(this.keepalive);
      this.keepalive = null;
      // a connection that lasted a while was fine: start the backoff over
      if (this.openedAt > 0 && (this.opts.now ?? Date.now)() - this.openedAt >= STABLE_AFTER_MS) this.attempt = 0;
      this.openedAt = 0;
      this.setStatus("down");
      this.scheduleRetry();
    };
    ws.onerror = () => undefined; // onclose follows
  }

  private beat(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.opts.stayAwake?.();
    const now = (this.opts.now ?? Date.now)();
    if (now - this.spokeAt < KEEPALIVE_MS) return;
    this.spokeAt = now;
    if (this.features.has("keepalive")) this.ws.send('{"type":"keepalive"}');
    else this.send(envelope("ping", this.roomId, {}));
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retry) return;
    // (a browser does not say why it was refused: after many tries, leave it for longer)
    const delay = backoffDelay(this.attempt, this.opts.rng, 1, this.attempt > 8 ? 300 : 60) * 1000;
    this.attempt++;
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.connect();
    }, delay);
  }
}
