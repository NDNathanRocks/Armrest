import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECT_TIMEOUT_MS, HEARD_WITHIN_MS, LAN_PONG_WITHIN_MS, PONG_WITHIN_MS, RoomConnection, type PairParams } from "../connection/roomConnection";
import { initialView, roomReducer, type RoomAction } from "../state/roomReducer";
import { resolveEndpoint, type Endpoint } from "../utils/config";
import type { Pairing, PairingStorage } from "../utils/storage";
import { FakeSocket, flush, incoming } from "./helpers";

const endpoint = resolveEndpoint("wss://relay.example/prod", { protocol: "https:", hostname: "app.test", host: "app.test" });
const saved: Pairing = {
  roomId: "room-abcdef123",
  deviceId: "dev-1",
  deviceToken: "tok.en.1",
  expiresAt: 2_000_000_000,
  deviceName: "Pixel",
};
const params: PairParams = { roomId: "room-abcdef123", secret: "qr-secret-value-123456" };
const elsewhere: PairParams = { ...params, roomId: "room-other4567" };

interface Rig {
  conn: RoomConnection;
  storage: PairingStorage & { saved: Pairing | null; save: ReturnType<typeof vi.fn>; clear: ReturnType<typeof vi.fn> };
  actions: RoomAction[];
  paired: Pairing[];
  unpaired: number[];
  advance(ms: number): void;
}

function setup(initial: Pairing | null = saved, rng: () => number = () => 1, transport: Endpoint["transport"] = endpoint.transport, tvs: Pairing[] = []): Rig {
  FakeSocket.reset();
  let clock = 1_000_000;
  const storage = {
    saved: initial,
    load: vi.fn(async () => storage.saved),
    save: vi.fn(async (p: Pairing) => {
      storage.saved = p;
    }),
    clear: vi.fn(async () => {
      storage.saved = null;
    }),
  };
  const actions: RoomAction[] = [];
  const paired: Pairing[] = [];
  const unpaired: number[] = [];
  const conn = new RoomConnection({
    endpoint: { ...endpoint, transport },
    storage,
    dispatch: (a) => actions.push(a),
    createSocket: (url) => new FakeSocket(url),
    deviceName: "Pixel",
    known: (roomId) => tvs.find((p) => p.roomId === roomId) ?? null,
    onPaired: (p) => paired.push(p),
    onUnpaired: () => unpaired.push(1),
    rng,
    now: () => clock,
  });
  return {
    conn, storage, actions, paired, unpaired,
    advance: (ms) => {
      clock += ms;
      vi.advanceTimersByTime(ms);
    },
  };
}

const connections = (r: Rig) => r.actions.filter((a) => a.type === "connection").map((a) => (a as { connection: string }).connection);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("connecting", () => {
  it("returning phone: connects with its token and asks for state on open", async () => {
    const r = setup();
    await r.conn.start(null);
    const sock = FakeSocket.last;
    const url = new URL(sock.url);
    expect(url.searchParams.get("token")).toBe("tok.en.1");
    expect(url.searchParams.get("room")).toBe("room-abcdef123");
    expect(url.searchParams.has("pair")).toBe(false);
    sock.open();
    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0]).toMatchObject({ v: 1, type: "state.sync", from: "dev-1", room_id: "room-abcdef123", payload: {} });
    expect(connections(r)).toEqual(["connecting", "online"]);
  });

  it("an unpaired phone with no QR stays idle and opens no socket", async () => {
    const r = setup(null);
    await r.conn.start(null);
    expect(FakeSocket.instances).toHaveLength(0);
    expect(connections(r)).toEqual(["idle"]);
  });

  it("starting twice (React StrictMode) leaves exactly one live connection", async () => {
    const r = setup();
    const first = r.conn.start(null);
    const second = r.conn.start(null);
    await Promise.all([first, second]);
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe("pairing", () => {
  it("another TV clears the first one's screen; pairing the same TV again does not", async () => {
    const r = setup();
    await r.conn.start(null);
    const resets = () => r.actions.filter((a) => a.type === "reset").length;
    await r.conn.start({ ...params, roomId: "room-abcdef123" });
    expect(resets()).toBe(0);
    await r.conn.start({ ...params, roomId: "room-other4567" });
    expect(resets()).toBe(1);
  });

  it("scanning the QR pairs, stores the token, then connects with the token afterwards", async () => {
    const r = setup(null);
    await r.conn.start(params);
    const first = FakeSocket.last;
    const url = new URL(first.url);
    expect(url.searchParams.get("pair")).toBe("1");
    expect(url.searchParams.has("token")).toBe(false);
    first.open();
    expect(first.sent[0]).toMatchObject({
      type: "pair.request",
      payload: { room_secret: "qr-secret-value-123456", device_name: "Pixel" },
    });
    first.receive(incoming("pair.granted", { device_id: "dev-9", device_token: "new.jwt.tok", expires_at: 2_100_000_000 }));
    await flush();
    expect(r.storage.save).toHaveBeenCalledWith({
      roomId: "room-abcdef123", deviceId: "dev-9", deviceToken: "new.jwt.tok", expiresAt: 2_100_000_000, deviceName: "Pixel",
    });
    expect(r.paired).toHaveLength(1);
    expect(first.types()).toEqual(["pair.request", "state.sync"]); // then fetch the TV state
    expect(first.sent[1]).toMatchObject({ from: "dev-9" });

    first.drop();
    r.advance(1000);
    const second = FakeSocket.last;
    expect(second).not.toBe(first);
    expect(new URL(second.url).searchParams.get("token")).toBe("new.jwt.tok");
    expect(new URL(second.url).searchParams.has("pair")).toBe(false); // the secret is never reused
  });

  it("a wrong QR (pair.denied) stops retrying and reports rejection", async () => {
    const r = setup(null);
    await r.conn.start(params);
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("pair.denied", { reason: "invalid_secret" }));
    await flush();
    expect(r.actions.some((a) => a.type === "msg" && a.msg.type === "pair.denied")).toBe(true);
    expect(r.unpaired).toHaveLength(1);
    r.advance(120_000);
    expect(FakeSocket.instances).toHaveLength(1); // no reconnect storm with a bad secret
    expect(r.storage.save).not.toHaveBeenCalled();
  });

  const query = (name: string) => new URL(FakeSocket.last.url).searchParams.get(name);
  const said = (r: Rig) => r.actions.flatMap((a) => (a.type === "toast" ? [a.toast.text] : []));

  it("scanning the QR of a TV it is paired with keeps the phone who it is (an owner stays the owner)", async () => {
    const r = setup(saved);
    await r.conn.start(params);
    expect(query("token")).toBe("tok.en.1");
    expect(r.paired).toEqual([saved]); // done with the link: the secret leaves the address bar
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("state.snapshot", { rev: 1 } as never));
    await flush();
    expect(said(r)).toEqual(["Already paired with this TV"]);
    expect(FakeSocket.last.types()).toEqual(["state.sync"]);
  });

  it("the same for a TV it knows but is not using now", async () => {
    const other = { ...saved, roomId: "room-other4567", deviceToken: "tok.other" };
    const r = setup(saved, undefined, undefined, [other]);
    await r.conn.start({ ...params, roomId: "room-other4567" });
    expect(query("token")).toBe("tok.other");
    expect(r.storage.saved).toEqual(other);
  });

  it("but pairs anew when that TV says it does not know the phone, or does not let it in", async () => {
    const told = setup(saved);
    await told.conn.start(params);
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("pair.denied", { reason: "revoked" }));
    await flush();
    expect(query("pair")).toBe("1");
    const shut = setup(saved);
    await shut.conn.start(params);
    for (let i = 0; i < 2; i++) {
      FakeSocket.last.drop();
      shut.advance(5_000);
    }
    expect(query("pair")).toBe("1");
    expect(told.unpaired.concat(shut.unpaired)).toEqual([]);
  });

  it("when only the network was down, the phone it was gets another chance before it pairs anew", async () => {
    const r = setup(saved);
    await r.conn.start(params);
    for (let i = 0; i < 2; i++) {
      FakeSocket.last.drop();
      r.advance(5_000);
    }
    expect(query("pair")).toBe("1");
    FakeSocket.last.open(); // the network is back
    await flush();
    expect(FakeSocket.instances.flatMap((s) => s.types())).not.toContain("pair.request");
    expect(query("token")).toBe("tok.en.1");
    // refused now: that is a refusal, so the link is used after all
    FakeSocket.last.drop();
    r.advance(5_000);
    expect(query("pair")).toBe("1");
    FakeSocket.last.open();
    await flush();
    expect(FakeSocket.last.types()).toEqual(["pair.request"]);
  });

  it("an older PC's answer to another phone that was removed is not about this one", async () => {
    const r = setup(saved);
    await r.conn.start(null);
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("error", { code: "revoked", message: "This phone was removed", retryable: false }, { from: "pc", reply_to: "someone-elses" }));
    await flush();
    expect(r.storage.saved).not.toBeNull();
    expect(r.unpaired).toHaveLength(0);
  });

  it.each([
    ["on the Wi-Fi", () => FakeSocket.last.drop(4403)],
    ["over the relay", () => FakeSocket.last.receive(incoming("error", { code: "revoked", message: "This phone was removed", retryable: false }, { from: "relay" }))],
  ])("a phone an owner removed %s says so at once, instead of trying for ever", async (_, remove) => {
    const r = setup(saved);
    await r.conn.start(null);
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("state.snapshot", { rev: 1 } as never));
    remove();
    await flush();
    expect(connections(r).at(-1)).toBe("rejected");
    expect(r.storage.saved).toBeNull();
    const sockets = FakeSocket.instances.length;
    r.advance(60_000);
    expect(FakeSocket.instances).toHaveLength(sockets);
    expect(r.unpaired).toHaveLength(1);
  });

  it("a code for a TV it is paired with does not make it a second phone", async () => {
    const r = setup(saved, undefined, undefined, [saved]);
    r.conn.startWithCode("AAAA2222");
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("pair.granted", { device_id: "dev-2", device_token: "tok.new", expires_at: 2_000_000_000, room_id: saved.roomId }));
    await flush();
    expect(query("token")).toBe("tok.en.1");
    FakeSocket.last.open();
    const d = (device_id: string, role: string) => ({ device_id, name: "iPhone", online: true, last_seen: 1, role });
    FakeSocket.last.receive(incoming("state.snapshot", { rev: 1, devices: [d("dev-1", "owner"), d("dev-2", "guest")] } as never));
    await flush();
    expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: "cmd.button", payload: { action: "phone_remove", args: { device_id: "dev-2" } } });
    // and should the TV refuse the old one, the new one is the way in
    const gone = setup(saved, undefined, undefined, [saved]);
    gone.conn.startWithCode("AAAA2222");
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("pair.granted", { device_id: "dev-2", device_token: "tok.new", expires_at: 2_000_000_000, room_id: saved.roomId }));
    await flush();
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("pair.denied", { reason: "revoked" }));
    await flush();
    expect(query("token")).toBe("tok.new");
    expect(gone.storage.saved?.deviceId).toBe("dev-2");
  });

  it("refreshed tokens pushed by the relay replace the stored one", async () => {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("pair.granted", { device_id: "dev-1", device_token: "fresh.tok.2", expires_at: 2_200_000_000 }, { from: "relay" }));
    await flush();
    expect(r.storage.saved?.deviceToken).toBe("fresh.tok.2");
    expect(FakeSocket.last.types()).toEqual(["state.sync"]); // not re-sent: this was not first pairing
  });
});

describe("reconnecting", () => {
  it("backs off exponentially while the network is down, and resets once a message arrives", async () => {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    FakeSocket.last.drop();
    expect(connections(r).at(-1)).toBe("offline");
    r.advance(999);
    expect(FakeSocket.instances).toHaveLength(1);
    r.advance(1); // attempt 0 -> 1000 ms (rng=1)
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.last.open();
    FakeSocket.last.drop(); // dropped again with no traffic -> attempt 1 -> 2000 ms
    r.advance(1999);
    expect(FakeSocket.instances).toHaveLength(2);
    r.advance(1);
    expect(FakeSocket.instances).toHaveLength(3);
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("state.snapshot", { rev: 1 }));
    FakeSocket.last.drop();
    r.advance(1000); // a healthy session resets the ladder back to 1 s
    expect(FakeSocket.instances).toHaveLength(4);
  });

  it("jitter spreads reconnects so friends do not stampede after an outage", async () => {
    const delays = new Set<number>();
    for (const roll of [0.1, 0.4, 0.9]) {
      const r = setup(saved, () => roll);
      await r.conn.start(null);
      FakeSocket.last.open();
      FakeSocket.last.drop();
      for (let ms = 0; ms <= 1000; ms += 50) {
        if (FakeSocket.instances.length > 1) {
          delays.add(ms);
          break;
        }
        r.advance(50);
      }
    }
    expect(delays.size).toBeGreaterThan(1);
  });

  it("three failed handshakes in a row: report unreachable (not rejected), retry slowly", async () => {
    const r = setup();
    await r.conn.start(null);
    for (let i = 0; i < 3; i++) {
      FakeSocket.last.drop(1006); // closed before ever opening
      r.advance(30_000);
    }
    expect(connections(r)).toContain("unreachable");
    expect(connections(r)).not.toContain("rejected"); // never claims the pairing is gone
    const count = FakeSocket.instances.length;
    FakeSocket.last.drop(1006);
    r.advance(14_999);
    expect(FakeSocket.instances).toHaveLength(count);
    r.advance(1);
    expect(FakeSocket.instances).toHaveLength(count + 1); // still tries every 15 s
  });

  it("a new QR code gets its own three tries, whatever the saved TV did before", async () => {
    const r = setup();
    await r.conn.start(null);
    for (let i = 0; i < 3; i++) {
      FakeSocket.last.drop(1006);
      r.advance(30_000);
    }
    await r.conn.start({ roomId: "newRoom12345", secret: "s".repeat(32) });
    const count = FakeSocket.instances.length;
    FakeSocket.last.drop(1006); // one hiccup
    await Promise.resolve(); // (giving up would read the saved pairing first)
    r.advance(1000);
    expect(FakeSocket.instances).toHaveLength(count + 1); // tried again
    expect(FakeSocket.last.url).toContain("newRoom12345");
  });

  it("onVisible reconnects immediately when the socket died while the phone slept", async () => {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    FakeSocket.last.drop();
    r.conn.onVisible();
    expect(FakeSocket.instances).toHaveLength(2); // no waiting for the backoff timer
  });

  it("onVisible on a healthy socket just resyncs; on a silent one it reconnects", async () => {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("pong", {}));
    r.advance(2000);
    r.conn.onVisible();
    expect(FakeSocket.last.types()).toEqual(["state.sync", "state.sync"]);
    expect(FakeSocket.instances).toHaveLength(1);
    r.advance(11_000); // the browser froze the socket in the background; it still says OPEN
    r.conn.onVisible();
    expect(FakeSocket.instances).toHaveLength(2);
  });
});

describe("liveness", () => {
  it("sends a heartbeat ping every 25 s on the home Wi-Fi, and every minute over the relay", async () => {
    for (const [transport, every] of [["lan", 25_000], ["cloud", 60_000]] as const) {
      const r = setup(saved, () => 1, transport);
      await r.conn.start(null);
      FakeSocket.last.open();
      r.advance(every);
      FakeSocket.last.receive(incoming("pong", {}));
      r.advance(every - 1);
      expect(FakeSocket.last.types()).toEqual(["state.sync", "ping"]);
      r.advance(1);
      expect(FakeSocket.last.types()).toEqual(["state.sync", "ping", "ping"]);
    }
  });

  it("times the round trip of a ping by the pong that names it, and smooths it", async () => {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    r.advance(60_000);
    const ping = FakeSocket.last.sent.at(-1)!;
    expect(ping["type"]).toBe("ping");
    FakeSocket.last.receive(incoming("pong", {}, { reply_to: "someone-else" })); // not ours: ignored
    r.advance(240);
    FakeSocket.last.receive(incoming("pong", {}, { reply_to: ping["id"] as string }));
    await Promise.resolve();
    const rtts = r.actions.filter((a) => a.type === "rtt");
    expect(rtts).toEqual([{ type: "rtt", ms: 240 }]);
    let view = roomReducer(initialView, { type: "rtt", ms: 240 });
    expect(view.rttMs).toBe(240);
    view = roomReducer(view, { type: "rtt", ms: 40 });
    expect(view.rttMs).toBe(160); // one quick ping does not erase a slow link at once
  });

  it("restart drops this room's state and reconnects with the newly saved pairing", async () => {
    const r = setup();
    await r.conn.start(null);
    const first = FakeSocket.last;
    first.open();
    r.storage.saved = { ...saved, roomId: "bedroom-tv1", deviceToken: "bedroom-token" };
    await r.conn.restart();
    expect(first.closedWith).toBe(1000);
    expect(r.actions.some((a) => a.type === "reset")).toBe(true);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.last.url).toContain("bedroom-token");
  });

  it("a half-open socket (no traffic for 70 s) is torn down and replaced", async () => {
    const r = setup(saved, () => 1, "lan");
    await r.conn.start(null);
    const dead = FakeSocket.last;
    dead.open();
    for (let i = 0; i < 3; i++) r.advance(25_000);
    expect(dead.closedWith).toBe(4000);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.last.open(); // one that never opens is given up after CONNECT_TIMEOUT_MS
    dead.drop(); // a late close event from the dead socket must not disturb the new one
    r.advance(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("ignores garbage and unknown messages", async () => {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    const before = r.actions.length;
    FakeSocket.last.receive("{not json");
    FakeSocket.last.receive({ v: 1, type: "room.key", id: "x", payload: {} });
    await flush();
    expect(r.actions).toHaveLength(before);
  });
});

describe("sending", () => {
  async function online(): Promise<Rig> {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    return r;
  }

  it("button presses carry fresh ids and idempotency keys (a double tap is two commands)", async () => {
    const r = await online();
    expect(r.conn.sendButton("vol_up")).toBe(true);
    expect(r.conn.sendButton("vol_up")).toBe(true);
    const [a, b] = FakeSocket.last.sent.slice(1) as Array<{ payload: Record<string, string> }>;
    expect(a?.payload).toMatchObject({ action: "vol_up", args: {} });
    expect(a?.payload["idempotency_key"]).not.toBe(b?.payload["idempotency_key"]);
    expect(a?.payload["command_id"]).not.toBe(b?.payload["command_id"]);
    const sentActions = r.actions.filter((x) => x.type === "sent");
    expect(sentActions).toHaveLength(2);
    expect(sentActions.every((x) => x.type === "sent" && x.at === 1_000_000)).toBe(true); // timestamped for expiry
  });

  it("text commands are trimmed and bounded; blanks are ignored", async () => {
    const r = await online();
    expect(r.conn.sendText("   ")).toBe(false);
    expect(r.conn.sendText("  pause  ")).toBe(true);
    expect(r.conn.sendText("x".repeat(900))).toBe(true);
    const texts = FakeSocket.last.sent.filter((m) => m["type"] === "cmd.text").map((m) => (m["payload"] as { text: string }).text);
    expect(texts[0]).toBe("pause");
    expect(texts[1]).toHaveLength(500);
  });

  it("voice is sent as begin, ordered chunks, end - all under one command id", async () => {
    const r = await online();
    expect(r.conn.sendAudio({ chunks: ["AAAA", "BBBB", "CC=="], mime: "audio/webm", durationMs: 1800 })).toBe(true);
    const sent = FakeSocket.last.sent.slice(1) as Array<{ type: string; payload: Record<string, unknown> }>;
    expect(sent.map((m) => m.type)).toEqual(["audio.begin", "audio.chunk", "audio.chunk", "audio.chunk", "audio.end"]);
    expect(sent.filter((m) => m.type === "audio.chunk").map((m) => m.payload["seq"])).toEqual([0, 1, 2]);
    expect(new Set(sent.map((m) => m.payload["command_id"])).size).toBe(1);
    expect(sent[0]?.payload).toMatchObject({ mime: "audio/webm" });
    expect(sent.at(-1)?.payload).toMatchObject({ total_chunks: 3, duration_ms: 1800 });
    expect(r.actions.some((a) => a.type === "sent" && a.label === "Listening...")).toBe(true);
  });

  it("when offline, commands fail loudly instead of queueing silently", async () => {
    const r = setup();
    await r.conn.start(null); // socket exists but never opened
    expect(r.conn.sendButton("next")).toBe(false);
    expect(r.conn.sendAudio({ chunks: ["AAAA"], mime: "audio/webm", durationMs: 500 })).toBe(false);
    const toasts = r.actions.filter((a) => a.type === "toast");
    expect(toasts).toHaveLength(2);
    expect(FakeSocket.last.sent).toEqual([]);
  });
});

describe("shutdown", () => {
  it("stop() cancels timers and detaches the socket", async () => {
    const r = setup();
    await r.conn.start(null);
    const sock = FakeSocket.last;
    sock.open();
    r.conn.stop();
    expect(sock.closedWith).toBe(1000);
    sock.drop();
    r.advance(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("unpair() forgets the token, closes the socket and never reconnects", async () => {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    await r.conn.unpair();
    expect(r.storage.clear).toHaveBeenCalled();
    expect(r.storage.saved).toBeNull();
    expect(r.actions.at(-1)).toEqual({ type: "reset" });
    expect(r.unpaired).toHaveLength(1);
    r.advance(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(r.conn.sendButton("next")).toBe(false);
  });
});

describe("pairing with the TV's short code", () => {
  const granted = (extra: Record<string, unknown> = {}) =>
    incoming("pair.granted", { device_id: "dev-9", device_token: "tok.9", expires_at: 2_000_000_000, ...extra });

  it("connects with the code alone and learns its room from the relay", async () => {
    const r = setup(null);
    r.conn.startWithCode("K7QM4XPA");
    const sock = FakeSocket.last;
    const url = new URL(sock.url);
    expect(url.searchParams.get("code")).toBe("K7QM4XPA");
    expect(url.searchParams.get("pair")).toBe("1");
    expect(url.searchParams.has("room")).toBe(false);
    sock.open();
    expect(sock.sent[0]).toMatchObject({ type: "pair.request", payload: { pair_code: "K7QM4XPA", device_name: "Pixel" } });
    expect(sock.sent[0]?.["payload"]).not.toHaveProperty("room_secret");
    sock.receive(granted({ room_id: "room-from-code1" }));
    await flush();
    expect(r.storage.saved).toMatchObject({ roomId: "room-from-code1", deviceId: "dev-9", deviceToken: "tok.9" });
    expect(r.paired).toHaveLength(1);
    expect(sock.types()).toContain("state.sync"); // then asks for the TV state like a QR pairing
  });

  it("a refused code is never retried, says so, and goes back to the TV this phone had", async () => {
    const r = setup(saved);
    r.conn.startWithCode("AAAA2222");
    FakeSocket.last.drop(1006); // the relay refused the handshake (wrong / used / expired code)
    await flush();
    const toast = r.actions.find((a) => a.type === "toast") as { toast: { text: string } } | undefined;
    expect(toast?.toast.text).toMatch(/code didn't work/);
    expect(new URL(FakeSocket.last.url).searchParams.get("token")).toBe("tok.en.1"); // the saved TV again
    r.advance(120_000);
    expect(FakeSocket.instances.filter((s) => s.url.includes("code="))).toHaveLength(1);
  });

  it("an old QR code does not cost the phone the TV it has", async () => {
    const r = setup(saved);
    await r.conn.start(elsewhere);
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("pair.denied", { reason: "invalid_secret" }));
    await flush();
    const toast = r.actions.find((a) => a.type === "toast") as { toast: { text: string } } | undefined;
    expect(toast?.toast.text).toMatch(/no longer works/);
    expect(new URL(FakeSocket.last.url).searchParams.get("token")).toBe("tok.en.1");
    expect(r.unpaired).toHaveLength(0);
  });

  it("without a saved TV, a refused code leaves the pairing page up", async () => {
    const r = setup(null);
    r.conn.startWithCode("AAAA2222");
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("pair.denied", { reason: "invalid_code" }));
    await flush();
    expect(connections(r).at(-1)).toBe("idle");
    expect(r.unpaired).toHaveLength(0); // nothing was unpaired: there was nothing
  });

  it("sends a link to open with the button", async () => {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    expect(r.conn.sendButton("open_url", { url: "https://youtu.be/abc" })).toBe(true);
    expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: "cmd.button", payload: { action: "open_url", args: { url: "https://youtu.be/abc" } } });
  });
});

describe("normalizeCode", () => {
  it("accepts what people type and refuses what cannot be a code", async () => {
    const { normalizeCode } = await import("../connection/roomConnection");
    expect(normalizeCode(" k7qm-4xpa ")).toBe("K7QM4XPA");
    expect(normalizeCode("K7QM4XP")).toBeNull(); // too short
    expect(normalizeCode("K7QM4XP0")).toBeNull(); // 0 is never used (it looks like O)
  });
});

describe("a network that changes under the phone", () => {
  it("gives up on a socket that never opens and tries again", async () => {
    // Wi-Fi to mobile data mid-connect: the browser may say nothing for minutes
    const r = setup();
    await r.conn.start(null);
    expect(FakeSocket.instances).toHaveLength(1);
    r.advance(CONNECT_TIMEOUT_MS);
    expect(FakeSocket.instances[0]?.closedWith).not.toBeNull();
    expect(connections(r)).toEqual(["connecting", "offline"]);
    r.advance(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.last.open();
    r.advance(CONNECT_TIMEOUT_MS * 2);
    expect(FakeSocket.instances).toHaveLength(2); // open in time: left alone
  });

  it("reconnects at once when the network comes back while a socket is still connecting", async () => {
    const r = setup();
    await r.conn.start(null);
    r.conn.onOnline();
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("does not restart a connect that has only just begun when the app is opened", async () => {
    const r = setup();
    await r.conn.start(null);
    r.conn.onVisible();
    expect(FakeSocket.instances).toHaveLength(1);
    r.advance(4000);
    r.conn.onVisible();
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("scanning another TV closes the first TV's socket", async () => {
    const r = setup();
    await r.conn.start(null);
    const first = FakeSocket.last;
    first.open();
    await r.conn.start({ roomId: "room-other", secret: "qr-secret-value-654321" });
    expect(first.closedWith).not.toBeNull();
  });

  it("unpairing while a new token is being saved stays unpaired", async () => {
    const r = setup();
    await r.conn.start(elsewhere);
    const sock = FakeSocket.last;
    sock.open();
    let finish: () => void = () => undefined;
    r.storage.save.mockImplementationOnce(() => new Promise<void>((done) => (finish = done)));
    sock.receive(incoming("pair.granted", { device_id: "dev-9", device_token: "t", expires_at: 2_000_000_000 }));
    await flush();
    await r.conn.unpair();
    finish();
    await flush();
    expect(r.paired).toHaveLength(0);
    r.conn.onVisible();
    expect(FakeSocket.last).toBe(sock); // no reconnect to the TV just removed
  });
});

describe("typing", () => {
  const tv = (capabilities?: string[]) =>
    incoming("state.snapshot", { rev: 1, ...(capabilities ? { agent: { kind: "windows", name: "PC", capabilities } } : {}) } as never);
  const typed = (sock: FakeSocket) => sock.sent.filter((m) => String(m["type"]).startsWith("input.")).map((m) => m["payload"] as Record<string, unknown>);

  async function online(capabilities?: string[]) {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    FakeSocket.last.receive(tv(capabilities));
    await flush();
    return r;
  }

  it("numbers keys and text for a TV that puts them in order, from 0 on each connection", async () => {
    const r = await online(["keyboard", "ordered_typing"]);
    r.conn.sendTyped("wp");
    r.conn.sendKey("backspace");
    r.conn.sendTyped("ord");
    const first = typed(FakeSocket.last);
    expect(first.map((p) => p["seq"])).toEqual([0, 1, 2]);
    expect(new Set(first.map((p) => p["run"])).size).toBe(1);
    FakeSocket.last.drop();
    r.advance(5000);
    FakeSocket.last.open();
    r.conn.sendKey("enter");
    const [again] = typed(FakeSocket.last);
    expect(again?.["seq"]).toBe(0);
    expect(again?.["run"]).not.toBe(first[0]?.["run"]);
  });

  it("sends an older TV exactly what it knows (it refuses unknown fields)", async () => {
    const r = await online();
    r.conn.sendKey("enter");
    r.conn.sendTyped("a");
    expect(typed(FakeSocket.last)).toEqual([{ key: "enter", mods: [] }, { text: "a" }]);
  });

  it("types a long paste in parts without cutting a character, and says where it stops", async () => {
    const r = await online(["ordered_typing"]);
    const text = "a".repeat(199) + "😀".repeat(30);
    r.conn.sendTyped(text);
    const parts = typed(FakeSocket.last).map((p) => String(p["text"]));
    expect(parts.join("")).toBe(text);
    expect(parts.every((p) => Array.from(p).length <= 200)).toBe(true);
    r.conn.sendTyped("b".repeat(5000));
    expect(typed(FakeSocket.last)).toHaveLength(12);
    expect(r.actions.at(-1)).toMatchObject({ type: "toast", toast: { text: "Only the first 2000 characters were typed" } });
  });
});

describe("a QR whose TV never answers (its room was deleted)", () => {
  const fail = async (r: Rig) => {
    for (let i = 0; i < 3; i++) {
      FakeSocket.last.drop();
      await flush();
      r.advance(9000);
      await flush();
    }
  };

  it("goes back to the TV this phone already has", async () => {
    const r = setup();
    await r.conn.start(elsewhere);
    await fail(r);
    expect(new URL(FakeSocket.last.url).searchParams.get("token")).toBe("tok.en.1");
    expect(r.actions.some((a) => a.type === "toast" && /QR code/.test(a.toast.text))).toBe(true);
  });

  it("keeps trying, gently, when it has none", async () => {
    const r = setup(null);
    await r.conn.start(params);
    await fail(r);
    const tries = FakeSocket.instances.length;
    r.advance(15_000);
    expect(FakeSocket.instances.length).toBeGreaterThan(tries);
    expect(r.unpaired).toEqual([]);
  });
});

describe("a phone that loses its network", () => {
  const online = async () => {
    const r = setup();
    await r.conn.start(null);
    FakeSocket.last.open();
    FakeSocket.last.receive(incoming("state.snapshot", { rev: 1 }));
    return r;
  };
  const lost = (r: Rig) => r.actions.filter((a) => a.type === "lost");

  it("says so the moment the phone notices, and comes back by itself", async () => {
    const r = await online();
    r.conn.onOffline();
    expect(connections(r).at(-1)).toBe("offline");
    expect(FakeSocket.last.closedWith).toBe(4000);
    r.conn.onOnline();
    FakeSocket.last.open();
    expect(connections(r).at(-1)).toBe("online");
    expect(lost(r)).toHaveLength(0); // nothing was on its way
  });

  it("a press nobody answers is given up after five seconds, not forty-five", async () => {
    const r = await online();
    r.advance(10);
    const sock = FakeSocket.last;
    r.conn.sendButton("play_pause");
    r.advance(HEARD_WITHIN_MS);
    expect(sock.types().at(-1)).toBe("ping"); // perhaps only the TV is slow
    r.advance(PONG_WITHIN_MS);
    expect(lost(r)).toHaveLength(1);
    expect(FakeSocket.last).not.toBe(sock); // and a new connection is begun at once
    const view = r.actions.reduce(roomReducer, initialView);
    expect(view.pending).toEqual({});
    expect(view.toasts.at(-1)?.text).toMatch(/lost its connection/);
  });

  it("on the direct Wi-Fi link a PC that is busy closing a tab is not taken for gone", async () => {
    const r = setup(saved, () => 1, "lan");
    await r.conn.start(null);
    const sock = FakeSocket.last;
    sock.open();
    sock.receive(incoming("state.snapshot", { rev: 1 }));
    r.advance(10);
    r.conn.sendButton("tab_close", { tab_id: "t1" });
    r.advance(HEARD_WITHIN_MS + 5_000); // the browser hangs, and the PC says so only now
    sock.receive(incoming("cmd.result", { command_id: "x", ok: false, message: "The browser isn't answering." }));
    r.advance(20_000);
    expect(FakeSocket.last).toBe(sock);
    r.conn.sendButton("play_pause");
    r.advance(HEARD_WITHIN_MS + LAN_PONG_WITHIN_MS); // but silence for this long is a dead link
    expect(FakeSocket.last).not.toBe(sock);
  });

  it("a TV that is only slow is waited for", async () => {
    const r = await online();
    r.advance(10);
    const sock = FakeSocket.last;
    r.conn.sendText("play something hard to find");
    r.advance(HEARD_WITHIN_MS);
    sock.receive(incoming("pong", {}, { reply_to: String(sock.sent.at(-1)!["id"]) }));
    r.advance(20_000);
    expect(FakeSocket.last).toBe(sock);
    expect(lost(r)).toHaveLength(0);
  });

  it("what went into a connection that is replaced is given up, not left on Sending", async () => {
    const r = await online();
    r.advance(9_000);
    r.conn.sendButton("play_pause");
    r.advance(1_500);
    r.conn.onVisible(); // back in the app after ten quiet seconds: it connects afresh
    expect(lost(r)).toHaveLength(1);
  });

  it("another TV is measured against its own clock", async () => {
    const r = await online();
    FakeSocket.last.receive({ ...incoming("state.patch", { rev: 2 }), ts: 1_000_000 / 1000 + 3600 }); // that PC runs an hour fast
    r.storage.saved = { ...saved, roomId: "room-other4567" };
    await r.conn.restart();
    FakeSocket.last.open();
    FakeSocket.last.receive({ ...incoming("state.snapshot", { rev: 1 }), ts: 1_000_000 / 1000 - 90 });
    expect(r.actions.filter((a) => a.type === "clock").at(-1)).toMatchObject({ aheadMs: 90_000 });
  });

  it("learns how far its own clock is ahead of the TV's", async () => {
    const r = await online();
    const at = (ts: number) => ({ ...incoming("state.patch", { rev: 2 }), ts });
    FakeSocket.last.receive(at(1_000_000 / 1000 - 90)); // the phone runs 90 s fast
    expect(r.actions.filter((a) => a.type === "clock").at(-1)).toMatchObject({ aheadMs: 90_000 });
  });
});
