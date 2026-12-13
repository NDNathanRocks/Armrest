import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Credentials, RelayConnection, backoffDelay } from "../src/background/relay";

/** A WebSocket stand-in the test opens, messages and closes by hand. */
class FakeSocket {
  readyState: number = WebSocket.CONNECTING;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = WebSocket.CLOSED;
  }
  open(): void {
    this.readyState = WebSocket.OPEN;
    this.onopen?.();
  }
  receive(msg: object): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(): void {
    this.readyState = WebSocket.CLOSED;
    this.onclose?.();
  }
}

const CREDS_A: Credentials = { roomId: "room-aaaaaaaa", pcKey: "key-a", secretHash: "a".repeat(64) };
const CREDS_B: Credentials = { roomId: "room-bbbbbbbb", pcKey: "key-b", secretHash: "b".repeat(64) };

function setup(credentials: () => Promise<Credentials>) {
  const sockets: FakeSocket[] = [];
  const messages: string[] = [];
  const relay = new RelayConnection({
    url: "ws://relay.test/prod",
    credentials,
    onMessage: (msg) => messages.push(msg.type),
    onOpen: () => undefined,
    socket: (url, protocols) => {
      const s = new FakeSocket(url, protocols);
      sockets.push(s);
      return s as unknown as WebSocket;
    },
    rng: () => 0,
  });
  return { relay, sockets, messages };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** The n-th socket opened (fails the test if there is none). */
function nth(sockets: FakeSocket[], n: number): FakeSocket {
  const s = sockets[n];
  if (!s) throw new Error(`no socket #${n}`);
  return s;
}

describe("RelayConnection", () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.useRealTimers());

  it("logs in with subprotocols and says hello", async () => {
    const { relay, sockets } = setup(async () => CREDS_A);
    relay.start();
    await flush();
    expect(sockets).toHaveLength(1);
    expect(nth(sockets, 0).url).toContain("room=room-aaaaaaaa");
    expect(nth(sockets, 0).url).toContain("role=pc");
    expect(nth(sockets, 0).protocols).toEqual(["armrest.v1", "k.key-a", `h.${"a".repeat(64)}`]);
    nth(sockets, 0).open();
    expect(relay.status).toBe("up");
    expect(JSON.parse(nth(sockets, 0).sent[0] ?? "null")).toMatchObject({ type: "state.sync", payload: { relay_info: true } });
    relay.stop();
  });

  it("a restart while credentials load opens one socket, with the new credentials", async () => {
    // e.g. "forget this browser": identity.reset() then relay.restart() while a connect was in
    // flight. The stale connect must not open a socket with the old room's key.
    let release: (c: Credentials) => void = () => undefined;
    let creds = CREDS_A;
    const { relay, sockets } = setup(
      () =>
        new Promise<Credentials>((resolve) => {
          const current = creds;
          release = () => resolve(current);
        }),
    );
    relay.start();
    const releaseFirst = release;
    creds = CREDS_B;
    relay.restart();
    const releaseSecond = release;
    releaseSecond(CREDS_B);
    releaseFirst(CREDS_A);
    await flush();
    expect(sockets).toHaveLength(1);
    expect(nth(sockets, 0).url).toContain("room=room-bbbbbbbb");
    relay.stop();
  });

  it("the keepalive alarm does not start a second connect while one is loading credentials", async () => {
    let release: () => void = () => undefined;
    const { relay, sockets } = setup(
      () =>
        new Promise<Credentials>((resolve) => {
          release = () => resolve(CREDS_A);
        }),
    );
    relay.start();
    const first = release;
    relay.ensure();
    relay.ensure();
    first();
    release();
    await flush();
    expect(sockets).toHaveLength(1);
    relay.stop();
  });

  it("a stop while credentials load opens nothing", async () => {
    let release: () => void = () => undefined;
    const { relay, sockets } = setup(
      () =>
        new Promise<Credentials>((resolve) => {
          release = () => resolve(CREDS_A);
        }),
    );
    relay.start();
    relay.stop();
    release();
    await flush();
    expect(sockets).toHaveLength(0);
    expect(relay.status).toBe("down");
  });

  it("ignores messages from a socket it has replaced", async () => {
    const { relay, sockets, messages } = setup(async () => CREDS_A);
    relay.start();
    await flush();
    nth(sockets, 0).open();
    relay.restart();
    await flush();
    nth(sockets, 0).receive({ v: 1, type: "presence", id: "x", payload: {} });
    expect(messages).toEqual([]);
    nth(sockets, 1).open();
    nth(sockets, 1).receive({ v: 1, type: "presence", id: "y", payload: {} });
    expect(messages).toEqual(["presence"]);
    relay.stop();
  });

  it("reconnects after the socket drops", async () => {
    vi.useFakeTimers();
    const { relay, sockets } = setup(async () => CREDS_A);
    relay.start();
    await vi.advanceTimersByTimeAsync(0);
    nth(sockets, 0).open();
    nth(sockets, 0).drop();
    expect(relay.status).toBe("down");
    await vi.advanceTimersByTimeAsync(600);
    expect(sockets).toHaveLength(2);
    relay.stop();
  });
});

describe("backoffDelay", () => {
  it("stays between the floor and the cap", () => {
    expect(backoffDelay(0, () => 0)).toBe(0.5);
    expect(backoffDelay(50, () => 0.999)).toBeLessThanOrEqual(60);
    expect(backoffDelay(3, () => 1)).toBe(8);
  });
});
