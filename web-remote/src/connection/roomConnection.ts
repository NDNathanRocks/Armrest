import {
  makeEnvelope,
  parseIncoming,
  uuid,
  type DevicePresence,
  type Modifier,
  type OutgoingPayloads,
  type OutgoingType,
  type PointerAction,
  type QuickAction,
} from "../protocol";
import type { AgentInfo } from "../contracts.gen";
import type { RoomAction } from "../state/roomReducer";
import { backoffMs, type Endpoint } from "../utils/config";
import type { Recording } from "../utils/audioRecorder";
import type { Pairing, PairingStorage } from "../utils/storage";
import { MoveBatcher, RELAY_HEARTBEAT_MS, RELAY_STALE_MS, SendBudget, slowRetryMs, untilTomorrowMs, type Move } from "./relayManners";

export const WS_CONNECTING = 0;
export const WS_OPEN = 1;


/** The slice of WebSocket this class uses (lets tests inject a fake). */
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export const browserSocketFactory = (url: string): SocketLike => new WebSocket(url) as unknown as SocketLike;

export interface PairParams {
  roomId: string;
  secret: string;
}

export interface ConnectionOptions {
  endpoint: Endpoint;
  storage: PairingStorage;
  dispatch: (action: RoomAction) => void;
  createSocket: (url: string) => SocketLike;
  deviceName: string;
  /** The pairing this phone already has with that TV, if any. */
  known?: (roomId: string) => Pairing | null;
  onPaired?: (pairing: Pairing) => void;
  /** A saved pairing is being used (the app was reopened): who this phone is. */
  onRestored?: (pairing: Pairing) => void;
  /** ``removedFrom``: an owner took this phone off that TV (undefined: it left by itself). */
  onUnpaired?: (removedFrom?: string) => void;
  rng?: () => number;
  now?: () => number;
  heartbeatMs?: number;
  /** No message for this long means the socket is dead even if it still says OPEN. */
  staleMs?: number;
}

type Mode =
  | { kind: "none" }
  | { kind: "token"; pairing: Pairing }
  | { kind: "pair"; roomId: string; secret: string }
  | { kind: "code"; code: string };

/** "k7qm-4xpa " -> "K7QM4XPA"; null unless it can be a TV code (pc-daemon/pair_codes.py). */
export function normalizeCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-HJ-NP-Z2-9]{8}$/.test(code) ? code : null;
}

const TOKEN_FAILURES_BEFORE_REPAIR_HINT = 3;
export const CODE_FAILED = "That code didn't work. Check it, or ask the TV for a new one (say \"pair a friend\").";
const QR_FAILED = "That QR code no longer works. Scan the one on the TV now.";
// After repeated handshake failures keep trying, but gently: 15 s is quick enough to feel
// recovered once an outage ends, cheap enough that a revoked token costs almost nothing.
const SLOW_RETRY_MS = 15_000;
/** A socket that has not opened by now is given up: after a switch from Wi-Fi to mobile data the
 * browser can leave it "connecting" for minutes. */
export const CONNECT_TIMEOUT_MS = 10_000;
/** Opening the app does not disturb a connect younger than this. */
const FRESH_CONNECT_MS = 3_000;
const QR_NO_ANSWER = "Couldn't reach the TV with that QR code. Scan the one on the TV now.";
/** Every command is acknowledged at once, so this long without a word means a check is due... */
export const HEARD_WITHIN_MS = 2_500;
/** ...and this much more without a pong that the connection is dead. */
export const PONG_WITHIN_MS = 2_500;
/** The same on the direct Wi-Fi link: there the PC reads one message at a time, and closing a tab in
 *  a browser that hangs holds it up for five seconds. That link is slow, not gone. */
export const LAN_PONG_WITHIN_MS = 8_000;
/** Clocks closer than this are the same clock and a slow message. */
const CLOCK_SLACK_MS = 2_000;
/** Most text one paste sends, and the most one message holds (contracts.py InputTextPayload). */
const MAX_PASTE = 2000;
const TEXT_PART = 200;
/** The PC closes a phone's socket with this when an owner removed it (local_api.py). */
const REMOVED = 4403;
/** The same from the relay, which cannot close with a code of its own. From a PC it may be about
 * another phone: up to 0.9 its answer to one went to all of them. */
const REVOKED = "revoked";
/** This home used up its share of the relay: it lets nobody from here in before tomorrow. */
const DAILY_LIMIT = "daily_limit";
const TOO_FAST = "That was a lot at once. Try again in a moment.";
const NO_ANSWER = "Couldn't reach the TV. Check your connection and try the code again.";

export class RoomConnection {
  private mode: Mode = { kind: "none" };
  /** Scanned again a TV this phone is paired with: it stays who it is (an owner stays the owner).
   * This is the way in should the TV not know it any more. */
  private spare: Mode | null = null;
  /** The pairing given up while nothing got through: perhaps it was only the network. Once the
   * other way in gets through, the network is there, and this one gets a last chance first. */
  private doubt: { own: Pairing; double: string | null } | null = null;
  /** That last chance: the network is there, so a refusal now is a refusal. */
  private lastChance = false;
  /** The second copy of this phone that pairing by code made on the TV: to be taken off its list. */
  private double: string | null = null;
  private socket: SocketLike | null = null;
  private generation = 0;
  private attempts = 0;
  private handshakeFailures = 0;
  private opened = false;
  private lastMessageAt = 0;
  /** The room whose state is on screen. */
  private shown = "";
  private connectStartedAt = 0;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the first command went out that nothing has been heard after. */
  private unheardSince: number | null = null;
  /** This phone's clock against the TV's: the smallest difference seen, as delays only add to it. */
  private clockAhead = Infinity;
  private clockTold = 0;
  /** ping id -> when it went out, to time the round trip when the pong names it (reply_to). */
  private pings = new Map<string, number>();
  /** Keys and text are numbered per connection when this TV can put them back in order. */
  private typing: { run: string; next: number } | null = null;
  private orderedTyping = false;
  /** Tries since "unreachable", each a longer wait on the relay. */
  private slowTries = 0;
  /** The relay said the day's share is used up: leave it alone until then. */
  private restUntil = 0;
  private readonly paid: boolean;
  private readonly budget: SendBudget;
  private readonly moves: MoveBatcher;
  private readonly rng: () => number;
  private readonly now: () => number;

  constructor(private readonly opts: ConnectionOptions) {
    this.rng = opts.rng ?? Math.random;
    this.now = opts.now ?? Date.now;
    this.paid = opts.endpoint.transport === "cloud";
    this.budget = new SendBudget(this.now);
    this.moves = new MoveBatcher((m) => void this.sendMove(m), this.now);
  }

  // ------------------------------------------------------------------ lifecycle

  /** Scanning the QR (params) pairs, or finds the pairing this phone already has with that TV;
   * otherwise a saved pairing reconnects silently. */
  async start(params: PairParams | null): Promise<void> {
    const gen = ++this.generation;
    this.clearTimers();
    this.attempts = 0; // failures with another TV or an older QR code do not count against this one
    this.handshakeFailures = 0;
    this.spare = null;
    this.double = null;
    this.doubt = null;
    this.lastChance = false;
    const saved = await this.opts.storage.load();
    if (gen !== this.generation) return; // stopped (or restarted by StrictMode) while loading
    const own = params && (saved?.roomId === params.roomId ? saved : (this.opts.known?.(params.roomId) ?? null));
    if (params && own) {
      this.show(own.roomId);
      await this.keep(own, { kind: "pair", roomId: params.roomId, secret: params.secret });
      if (gen !== this.generation) return;
    } else if (params) {
      this.show(params.roomId);
      this.mode = { kind: "pair", roomId: params.roomId, secret: params.secret };
    } else if (saved) {
      this.show(saved.roomId);
      this.mode = { kind: "token", pairing: saved };
      this.opts.onRestored?.(saved);
    }
    else {
      this.mode = { kind: "none" };
      this.opts.dispatch({ type: "connection", connection: "idle", at: this.now() });
      return;
    }
    this.connect();
  }

  /** Go on as the phone this TV already knows, with another way in should it not. */
  private async keep(own: Pairing, spare: Mode): Promise<void> {
    this.mode = { kind: "token", pairing: own };
    this.spare = spare;
    await this.opts.storage.save(own);
    this.opts.onPaired?.(own);
  }

  /** The TV does not know this phone any more after all. */
  private useSpare(refused = true): boolean {
    if (this.mode.kind !== "token" || !this.spare) return false;
    this.doubt = refused || this.lastChance ? null : { own: this.mode.pairing, double: this.double };
    this.lastChance = false;
    this.mode = this.spare;
    this.spare = null;
    this.double = null;
    this.handshakeFailures = 0;
    if (this.mode.kind === "token") {
      void this.opts.storage.save(this.mode.pairing);
      this.opts.onPaired?.(this.mode.pairing);
    }
    this.connect();
    return true;
  }

  /** Another TV: what the last one was playing must not stay up until this one answers. */
  private show(roomId: string): void {
    if (this.shown !== roomId) this.forgetClock(); // another PC, another clock
    if (this.shown && this.shown !== roomId) this.opts.dispatch({ type: "reset" });
    this.shown = roomId;
  }

  private forgetClock(): void {
    this.clockAhead = Infinity;
    this.clockTold = 0;
  }

  stop(): void {
    this.generation++;
    this.clearTimers();
    this.detachSocket(1000);
  }

  /** Another TV became the saved pairing: drop this room's state and connect to that one in place. */
  async restart(): Promise<void> {
    this.stop();
    this.pings.clear();
    this.forgetClock();
    this.opts.dispatch({ type: "reset" });
    await this.start(null);
  }

  /** The short code typed from under the TV's QR. One try: a wrong code ends with pair.denied. */
  startWithCode(code: string): void {
    this.generation++;
    this.clearTimers();
    this.detachSocket(1000);
    this.handshakeFailures = 0;
    this.spare = null;
    this.double = null;
    this.doubt = null;
    this.lastChance = false;
    this.mode = { kind: "code", code };
    this.connect();
  }

  async unpair(): Promise<void> {
    this.stop();
    this.mode = { kind: "none" };
    await this.opts.storage.clear();
    this.opts.dispatch({ type: "reset" });
    this.opts.onUnpaired?.();
  }

  // ------------------------------------------------------------------ connecting

  private connect(): void {
    if (this.mode.kind === "none") return;
    this.clearTimers();
    this.detachSocket(1000); // one socket at a time: scanning another TV leaves the first
    const { endpoint, deviceName } = this.opts;
    const mode = this.mode;
    const url =
      mode.kind === "token"
        ? endpoint.tokenUrl({ roomId: mode.pairing.roomId, token: mode.pairing.deviceToken, name: deviceName })
        : mode.kind === "code"
          ? endpoint.codeUrl({ code: mode.code, name: deviceName })
          : endpoint.pairUrl({ roomId: mode.roomId, name: deviceName });
    this.opts.dispatch({ type: "connection", connection: "connecting", at: this.now() });
    let sock: SocketLike;
    try {
      sock = this.opts.createSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = sock;
    this.opened = false;
    this.connectStartedAt = this.now();
    const gen = this.generation;
    const live = () => this.socket === sock && gen === this.generation;
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (!live() || this.opened) return;
      this.detachSocket(4000);
      if (this.mode.kind === "code") this.codeFailed(NO_ANSWER);
      else this.handleClosed();
    }, CONNECT_TIMEOUT_MS);
    sock.onopen = () => {
      if (!live()) return;
      this.clearConnectTimer();
      if (this.doubt) {
        const { own, double } = this.doubt;
        this.doubt = null;
        this.lastChance = true;
        this.handshakeFailures = 0;
        void this.keep(own, this.mode).then(() => {
          if (gen !== this.generation) return;
          this.double = double;
          this.connect();
        });
        return;
      }
      this.opened = true;
      this.typing = { run: uuid(), next: 0 };
      this.lastMessageAt = this.now();
      this.opts.dispatch({ type: "connection", connection: "online", at: this.now() });
      if (this.mode.kind === "pair") {
        this.send("pair.request", { room_secret: this.mode.secret, device_name: this.opts.deviceName });
      } else if (this.mode.kind === "code") {
        this.send("pair.request", { pair_code: this.mode.code, device_name: this.opts.deviceName });
      } else {
        this.send("state.sync", {});
      }
      this.startHeartbeat();
    };
    sock.onmessage = (ev) => {
      if (live()) void this.handleMessage(ev.data);
    };
    sock.onclose = (ev) => {
      if (!live()) return;
      if (ev.code === REMOVED && this.opened && this.mode.kind === "token") void this.removed(this.mode.pairing);
      else this.handleClosed();
    };
    sock.onerror = () => undefined; // onclose always follows and drives the retry
  }

  private async handleMessage(data: unknown): Promise<void> {
    this.lastMessageAt = this.now();
    this.unheardSince = null;
    this.clearWatch();
    this.attempts = 0;
    this.handshakeFailures = 0;
    this.slowTries = 0;
    const msg = parseIncoming(data);
    if (!msg) return;
    if (msg.type === "error" && msg.from === "relay" && msg.payload.code === DAILY_LIMIT) {
      this.restUntil = this.now() + untilTomorrowMs(this.now(), this.rng); // it closes the socket now
    }
    if (msg.type === "pair.denied" && this.useSpare()) return;
    if (this.mode.kind === "token" && this.spare && msg.type === "state.snapshot") {
      this.spare = null; // it does
      this.lastChance = false;
      this.opts.dispatch({ type: "toast", toast: { id: uuid(), kind: "info", text: "Already paired with this TV", mine: true } });
    }
    if (msg.type === "pair.granted") {
      const roomId =
        this.mode.kind === "pair"
          ? this.mode.roomId
          : this.mode.kind === "token"
            ? this.mode.pairing.roomId
            : this.mode.kind === "code"
              ? (msg.payload.room_id ?? msg.room_id) // the code named the room for us
              : "";
      if (!roomId) return;
      const pairing: Pairing = {
        roomId,
        deviceId: msg.payload.device_id,
        deviceToken: msg.payload.device_token,
        expiresAt: msg.payload.expires_at,
        deviceName: this.opts.deviceName,
      };
      const gen = this.generation;
      const own = this.mode.kind === "code" ? (this.opts.known?.(roomId) ?? null) : null;
      if (own && own.deviceId !== pairing.deviceId) {
        // a code for a TV this phone is already paired with
        this.show(roomId);
        await this.keep(own, { kind: "token", pairing });
        this.double = pairing.deviceId;
        if (gen === this.generation) this.connect();
        return;
      }
      await this.opts.storage.save(pairing);
      if (gen !== this.generation) return; // removed, or another TV picked, while it was saved
      if (this.shown && this.shown !== roomId) {
        this.show(roomId);
        this.opts.dispatch({ type: "connection", connection: "online", at: this.now() });
      } else this.shown = roomId;
      const firstPairing = this.mode.kind === "pair" || this.mode.kind === "code";
      this.mode = { kind: "token", pairing };
      this.opts.onPaired?.(pairing);
      this.opts.dispatch({ type: "msg", msg });
      if (firstPairing) this.send("state.sync", {}); // ask for the current TV state
      return;
    }
    if (msg.type === "pong") {
      const sentAt = msg.reply_to ? this.pings.get(msg.reply_to) : undefined;
      if (sentAt !== undefined) {
        this.pings.delete(msg.reply_to as string);
        this.opts.dispatch({ type: "rtt", ms: Math.max(0, this.now() - sentAt) });
      }
      return;
    }
    if (msg.type === "error" && msg.from === "relay" && msg.payload.code === REVOKED && this.mode.kind === "token") {
      await this.removed(this.mode.pairing);
      return;
    }
    if (msg.type === "pair.denied" && this.mode.kind === "code") {
      this.codeFailed();
      return;
    }
    if (msg.type === "pair.denied") {
      const gen = this.generation;
      const saved = await this.opts.storage.load();
      if (gen !== this.generation) return;
      if (saved) {
        this.codeFailed(QR_FAILED); // an old picture of a QR code must not cost the phone its TV
        return;
      }
      this.mode = { kind: "none" };
      this.clearTimers();
      this.detachSocket(1000);
      this.opts.dispatch({ type: "msg", msg });
      this.opts.onUnpaired?.();
      return;
    }
    if (msg.type === "state.snapshot" || (msg.type === "state.patch" && "agent" in msg.payload)) {
      const agent = msg.payload["agent" as keyof typeof msg.payload] as AgentInfo | null | undefined; // absent: an older PC
      this.orderedTyping = agent?.capabilities?.includes("ordered_typing") ?? false;
    }
    if (msg.type === "state.snapshot" || msg.type === "state.patch") {
      this.compareClocks(msg.ts);
      this.dropDouble(msg.payload.devices as DevicePresence[] | undefined, this.mode);
    }
    this.opts.dispatch({ type: "msg", msg });
  }

  private dropDouble(devices: DevicePresence[] | undefined, mode: Mode): void {
    const listed = this.double && devices?.some((d) => d.device_id === this.double);
    if (!listed || mode.kind !== "token") return;
    const me = devices?.find((d) => d.device_id === mode.pairing.deviceId);
    if (me?.role === "owner") this.sendButton("phone_remove", { device_id: this.double! });
    this.double = null; // (a guest may not: an owner can)
  }

  private compareClocks(sentAtS: number): void {
    if (!(sentAtS > 0)) return;
    this.clockAhead = Math.min(this.clockAhead, this.now() - sentAtS * 1000);
    const ahead = Math.abs(this.clockAhead) < CLOCK_SLACK_MS ? 0 : this.clockAhead;
    if (Math.abs(ahead - this.clockTold) < 500) return;
    this.clockTold = ahead;
    this.opts.dispatch({ type: "clock", aheadMs: ahead });
  }

  /** The place of this key or text among those typed, for a TV that asks for it. */
  private place(): { run?: string; seq?: number } {
    return this.orderedTyping && this.typing ? { run: this.typing.run, seq: this.typing.next } : {};
  }

  private sendInOrder<K extends "input.key" | "input.text">(type: K, payload: OutgoingPayloads[K]): boolean {
    const id = this.send(type, { ...payload, ...this.place() });
    if (!id) return this.notConnected();
    if (this.typing) this.typing.next++;
    this.opts.dispatch({ type: "sent", messageId: id });
    return true;
  }

  /** An owner took this phone off the TV's list: say so, instead of trying for ever. */
  private async removed(pairing: Pairing): Promise<void> {
    this.mode = { kind: "none" };
    this.clearTimers();
    this.giveUpUnheard();
    this.detachSocket(1000);
    const gen = this.generation;
    await this.opts.storage.clear();
    if (gen !== this.generation) return;
    this.opts.dispatch({ type: "connection", connection: "rejected", at: this.now() });
    this.opts.onUnpaired?.(pairing.roomId);
  }

  private handleClosed(): void {
    this.clearConnectTimer();
    this.stopHeartbeat();
    this.giveUpUnheard();
    this.socket = null;
    if (this.mode.kind === "none") return;
    if (this.mode.kind === "code") {
      // Refused at the door (wrong, used or expired code, or too many tries): never retry it.
      this.codeFailed();
      return;
    }
    if (!this.opened && this.mode.kind === "token") {
      // The handshake itself failed: a revoked/expired token looks exactly like this.
      this.handshakeFailures++;
    }
    if (!this.opened && this.mode.kind === "pair" && ++this.handshakeFailures >= TOKEN_FAILURES_BEFORE_REPAIR_HINT) {
      void this.giveUpOnQr(); // perhaps a QR from a TV whose room was deleted
      return;
    }
    if (this.handshakeFailures >= (this.lastChance ? 1 : 2) && this.useSpare(false)) return;
    const unreachable = this.handshakeFailures >= TOKEN_FAILURES_BEFORE_REPAIR_HINT;
    this.opts.dispatch({ type: "connection", connection: unreachable ? "unreachable" : "offline", at: this.now() });
    this.scheduleReconnect(this.resting() || (unreachable ? this.slowRetry() : undefined));
  }

  /** The scanned TV does not answer: back to the one this phone has, or keep trying without one. */
  private async giveUpOnQr(): Promise<void> {
    const gen = this.generation;
    const saved = await this.opts.storage.load();
    if (gen !== this.generation) return;
    if (saved) {
      this.codeFailed(QR_NO_ANSWER);
      return;
    }
    this.opts.dispatch({ type: "connection", connection: "offline", at: this.now() });
    this.scheduleReconnect(this.slowRetry());
  }

  private slowRetry(): number {
    return this.paid ? slowRetryMs(this.slowTries++) : SLOW_RETRY_MS;
  }

  /** How long the relay asked to be left alone, if it did. */
  private resting(): number | undefined {
    const left = this.restUntil - this.now();
    return left > 0 ? left : undefined;
  }

  private scheduleReconnect(fixedDelayMs?: number): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    const delay = fixedDelayMs ?? backoffMs(this.attempts, this.rng);
    this.attempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  // ------------------------------------------------------------------ liveness

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const every = this.opts.heartbeatMs ?? (this.paid ? RELAY_HEARTBEAT_MS : 25_000);
    const stale = this.opts.staleMs ?? (this.paid ? RELAY_STALE_MS : 70_000);
    this.heartbeatTimer = setInterval(() => {
      if (this.now() - this.lastMessageAt > stale) {
        this.forceReconnect(); // half-open socket: the network died without a close frame
        return;
      }
      this.ping();
    }, every);
  }

  private ping(): void {
    const id = this.send("ping", {});
    if (!id) return;
    if (this.pings.size > 8) this.pings.clear(); // pongs that never came
    this.pings.set(id, this.now());
  }

  /** A command went out. A phone that has just lost its network still says it is connected. */
  private watch(): void {
    this.unheardSince ??= this.now();
    if (this.watchTimer !== null) return;
    this.watchTimer = setTimeout(() => {
      this.ping(); // the TV may be slow, but the way there answers at once
      this.watchTimer = setTimeout(() => {
        this.watchTimer = null;
        this.forceReconnect();
      }, this.opts.endpoint.transport === "lan" ? LAN_PONG_WITHIN_MS : PONG_WITHIN_MS);
    }, HEARD_WITHIN_MS);
  }

  private clearWatch(): void {
    if (this.watchTimer !== null) clearTimeout(this.watchTimer);
    this.watchTimer = null;
  }

  /** What was sent and never heard of is not on its way any more: say so now, not in 45 s. */
  private giveUpUnheard(): void {
    this.clearWatch();
    if (this.unheardSince === null) return;
    this.opts.dispatch({ type: "lost", since: this.unheardSince, now: this.now() });
    this.unheardSince = null;
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private forceReconnect(): void {
    this.giveUpUnheard(); // what went into the old connection will not be answered in the new one
    this.attempts = 0;
    this.detachSocket(4000);
    this.stopHeartbeat();
    this.clearReconnect();
    this.connect();
  }

  /** Phone woke up / app foregrounded. Mobile browsers freeze sockets in the background. */
  onVisible(): void {
    if (this.mode.kind === "none") return;
    const sock = this.socket;
    if (!sock && this.resting()) return; // ("Try now" still tries)
    if (!sock || sock.readyState > WS_OPEN) {
      this.attempts = 0;
      this.clearReconnect();
      this.connect();
    } else if (sock.readyState === WS_OPEN) {
      if (this.now() - this.lastMessageAt > 10_000) this.forceReconnect();
      else this.send("state.sync", {});
    } else if (this.now() - this.connectStartedAt > FRESH_CONNECT_MS) {
      this.forceReconnect(); // stuck connecting, perhaps on a network that is gone
    }
  }

  /** The phone itself says its network is gone: the socket would claim to be open for a minute. */
  onOffline(): void {
    if (this.mode.kind === "none" || !this.socket || this.socket.readyState > WS_OPEN) return;
    if (!this.opened) return; // still connecting: the connect timer handles that
    this.detachSocket(4000);
    this.attempts = 0;
    this.handleClosed();
  }

  onOnline(): void {
    this.restUntil = 0; // perhaps from another address, with a share of its own
    // a socket begun on the old network will not open on the new one
    if (this.mode.kind !== "none" && this.socket?.readyState === WS_CONNECTING) this.forceReconnect();
    else this.onVisible();
  }

  /** "Try now": at once, not when the next wait is over. */
  retry(): void {
    if (this.mode.kind === "none" || this.socket?.readyState === WS_OPEN) return;
    this.forceReconnect();
  }

  requestSync(): void {
    this.send("state.sync", {});
  }

  // ------------------------------------------------------------------ sending

  private from(): string {
    return this.mode.kind === "token" ? this.mode.pairing.deviceId : "phone";
  }

  private roomId(): string {
    return this.mode.kind === "token" ? this.mode.pairing.roomId : this.mode.kind === "pair" ? this.mode.roomId : "";
  }

  private send<K extends OutgoingType>(type: K, payload: OutgoingPayloads[K]): string | null {
    const sock = this.socket;
    if (!sock || sock.readyState !== WS_OPEN) return null;
    if (this.paid && !this.budget.take()) return null;
    const env = makeEnvelope(type, this.roomId(), this.from(), payload, this.now);
    sock.send(JSON.stringify(env));
    return env.id;
  }

  private notConnected(): false {
    const open = this.socket?.readyState === WS_OPEN; // then it was this phone's own limit
    this.opts.dispatch({
      type: "toast",
      toast: { id: uuid(), kind: "error", text: open ? TOO_FAST : "Not connected yet. Try again in a moment.", mine: true, ...(open ? {} : { offline: true }) },
    });
    return false;
  }

  /** ``boxed``: pressed by the word "undo", so the answer goes to the command box.
   * ``undoTab``: the id of a tab this closes, offered back once it is gone; or the words that start a cancelled timer again. */
  sendButton(action: QuickAction, args: Record<string, string | number | boolean> = {}, undoTab?: string | { say: string }, boxed = false): boolean {
    const commandId = uuid();
    const id = this.send("cmd.button", { command_id: commandId, idempotency_key: uuid(), action, args });
    if (!id) return this.notConnected();
    this.watch();
    this.opts.dispatch({ type: "sent", messageId: id, commandId, label: "Sending...", at: this.now(), button: action, ...(undoTab ? { undoTab } : {}), ...(boxed ? { boxed } : {}) });
    return true;
  }

  /** "Hand the remote to a friend": ask the PC (0.8.0+) for its pairing code. */
  requestInvite(): boolean {
    const commandId = uuid();
    const id = this.send("cmd.button", { command_id: commandId, idempotency_key: uuid(), action: "invite", args: {} });
    if (!id) return this.notConnected();
    this.watch();
    this.opts.dispatch({ type: "sent", messageId: id, commandId, label: "Getting a code...", at: this.now() });
    this.opts.dispatch({ type: "invite_asked", commandId });
    return true;
  }

  /**
   * A slider value (volume level, seek position). Applied by the PC at once with no reply, so it
   * is not tracked as a command; only a refusal (rate limit, nothing to seek in) comes back.
   */
  sendSlider(action: "volume_set" | "seek_to", value: number): boolean {
    const args: Record<string, number> =
      action === "volume_set" ? { level: Math.round(Math.max(0, Math.min(100, value))) } : { position_s: Math.max(0, Math.round(value * 10) / 10) };
    const id = this.send("cmd.button", { command_id: uuid(), idempotency_key: uuid(), action, args });
    if (!id) return this.notConnected();
    this.opts.dispatch({ type: "sent", messageId: id });
    return true;
  }

  sendText(text: string): boolean {
    const trimmed = text.trim().slice(0, 500);
    if (!trimmed) return false;
    const commandId = uuid();
    const id = this.send("cmd.text", { command_id: commandId, idempotency_key: uuid(), text: trimmed });
    if (!id) return this.notConnected();
    this.watch();
    this.opts.dispatch({ type: "sent", messageId: id, commandId, label: "Sending...", at: this.now(), text: trimmed });
    return true;
  }

  /** Touchpad movement/clicks. Fire-and-forget: never tracked, never toasts. */
  sendPointer(p: { dx?: number; dy?: number; scroll?: number; action?: PointerAction }): boolean {
    if (!this.paid) return this.sendMove(p);
    if (this.socket?.readyState !== WS_OPEN) return false;
    if (!p.action) {
      this.moves.push(p);
      return true;
    }
    this.moves.flush();
    return this.sendMove(p);
  }

  private sendMove(p: Move & { action?: PointerAction }): boolean {
    const payload: OutgoingPayloads["input.pointer"] = {};
    if (p.dx) payload.dx = Math.max(-400, Math.min(400, Math.round(p.dx)));
    if (p.dy) payload.dy = Math.max(-400, Math.min(400, Math.round(p.dy)));
    if (p.scroll) payload.scroll = Math.max(-30, Math.min(30, Math.round(p.scroll)));
    if (p.action) payload.action = p.action;
    if (Object.keys(payload).length === 0) {
      if (p.dx === undefined) return true;
      payload.dx = 0; // a finger holding still: keeps the drag alive on the TV
    }
    return this.send("input.pointer", payload) !== null;
  }

  /** A key or chord (alt+left ...). Tracked so a refusal from the PC reaches this phone. */
  sendKey(key: string, mods: Modifier[] = []): boolean {
    // the generated schema type is a tuple union (0-3 items); the contract caps it at three
    const limited = mods.slice(0, 3) as NonNullable<OutgoingPayloads["input.key"]["mods"]>;
    return this.sendInOrder("input.key", { key, mods: limited });
  }

  /** Literal typed text from the phone keyboard; a long paste goes in parts. */
  sendTyped(text: string): boolean {
    const letters = Array.from(text); // whole characters: an emoji is never cut in two
    if (letters.length === 0) return false;
    for (let i = 0; i < Math.min(letters.length, MAX_PASTE); i += TEXT_PART) {
      if (!this.sendInOrder("input.text", { text: letters.slice(i, Math.min(i + TEXT_PART, MAX_PASTE)).join("") })) return false;
    }
    if (letters.length > MAX_PASTE) {
      this.opts.dispatch({
        type: "toast",
        toast: { id: uuid(), kind: "error", text: `Only the first ${MAX_PASTE} characters were typed`, mine: true },
      });
    }
    return true;
  }

  sendAudio(rec: Recording): boolean {
    const commandId = uuid();
    const begin = this.send("audio.begin", { command_id: commandId, idempotency_key: uuid(), mime: rec.mime });
    if (!begin) return this.notConnected();
    // both ends carry the command: the TV may refuse the recording at its first word
    this.opts.dispatch({ type: "sent", messageId: begin, commandId, label: "Listening...", at: this.now() });
    rec.chunks.forEach((b64, seq) => this.send("audio.chunk", { command_id: commandId, seq, b64 }));
    const end = this.send("audio.end", {
      command_id: commandId,
      total_chunks: rec.chunks.length,
      duration_ms: rec.durationMs,
    });
    this.watch();
    if (end) this.opts.dispatch({ type: "sent", messageId: end, commandId, label: "Listening...", at: this.now() });
    return true;
  }

  // ------------------------------------------------------------------ helpers

  /** A typed code did not work: say so, and go back to the TV this phone already had, if any. */
  private codeFailed(text: string = CODE_FAILED): void {
    this.mode = { kind: "none" };
    this.clearTimers();
    this.detachSocket(1000);
    this.opts.dispatch({ type: "toast", toast: { id: uuid(), kind: "error", text, mine: true, code: true } });
    void this.start(null); // a saved pairing reconnects; with none the app shows the pairing page
  }

  private detachSocket(code: number): void {
    this.moves.drop();
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null;
      try {
        sock.close(code);
      } catch {
        /* already closed */
      }
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private clearTimers(): void {
    this.clearReconnect();
    this.clearConnectTimer();
    this.clearWatch();
    this.stopHeartbeat();
  }
}
