import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inParts, slowRetryMs, untilTomorrowMs } from "../connection/relayManners";
import { RoomConnection } from "../connection/roomConnection";
import { initialView, roomReducer, type RoomAction } from "../state/roomReducer";
import { resolveEndpoint, type Endpoint } from "../utils/config";
import type { Pairing } from "../utils/storage";
import { FakeSocket, incoming } from "./helpers";

const endpoint = resolveEndpoint("wss://relay.example/prod", { protocol: "https:", hostname: "app.test", host: "app.test" });
const pairing: Pairing = { roomId: "room-abcdef123", deviceId: "dev-1", deviceToken: "t", expiresAt: 2e9, deviceName: "Pixel" };

async function connected(transport: Endpoint["transport"] = "cloud") {
  FakeSocket.reset();
  const actions: RoomAction[] = [];
  const conn = new RoomConnection({
    endpoint: { ...endpoint, transport },
    storage: { load: async () => pairing, save: async () => undefined, clear: async () => undefined },
    dispatch: (a) => actions.push(a),
    createSocket: (url) => new FakeSocket(url),
    deviceName: "Pixel",
    rng: () => 0,
  });
  await conn.start(null);
  FakeSocket.last.open();
  FakeSocket.last.receive(incoming("state.snapshot", { rev: 1 }));
  return { conn, actions };
}
const moves = () => FakeSocket.last.sent.filter((m) => m["type"] === "input.pointer").map((m) => m["payload"] as { dx?: number; dy?: number; action?: string });

beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 11, 28, 20) }));
afterEach(() => vi.useRealTimers());

describe("the touchpad over the relay", () => {
  it("sends a third of the messages, and the cursor still ends where the finger did", async () => {
    const { conn } = await connected();
    for (let i = 0; i < 100; i++) {
      conn.sendPointer({ dx: 7, dy: -3 });
      vi.advanceTimersByTime(40);
    }
    vi.advanceTimersByTime(200);
    expect(moves().length).toBeLessThanOrEqual(35);
    expect(moves().reduce((n, m) => n + (m.dx ?? 0), 0)).toBe(700);
    expect(moves().reduce((n, m) => n + (m.dy ?? 0), 0)).toBe(-300);
  });

  it("a click comes after the moves before it, at once", async () => {
    const { conn } = await connected();
    conn.sendPointer({ dx: 5, dy: 0 });
    conn.sendPointer({ dx: 6, dy: 0 });
    conn.sendPointer({ action: "click" });
    expect(moves()).toEqual([{ dx: 5 }, { dx: 6 }, { action: "click" }]);
  });

  it("on the home Wi-Fi every move goes at once", async () => {
    const { conn } = await connected("lan");
    for (let i = 0; i < 10; i++) conn.sendPointer({ dx: 1, dy: 1 });
    expect(moves()).toHaveLength(10);
  });

  it("a big flick is not cut short", () => {
    expect(inParts({ dx: 900, dy: 30 })).toEqual([{ dx: 300, dy: 10 }, { dx: 300, dy: 10 }, { dx: 300, dy: 10 }]);
    expect(inParts({ dx: 0, dy: 0 })).toHaveLength(1); // a finger that holds still
  });
});

describe("a fault in this phone", () => {
  it("stays here: a loop sends no more than a burst, and says so", async () => {
    const { conn, actions } = await connected();
    for (let i = 0; i < 1000; i++) conn.sendButton("play_pause");
    expect(FakeSocket.last.sent.length).toBeLessThanOrEqual(60);
    expect(actions.some((a) => a.type === "toast" && /a lot at once/.test(a.toast.text))).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(conn.sendButton("play_pause")).toBe(true);
  });
});

describe("a relay that lets nobody in", () => {
  it("is tried less and less often: 15 s at first, 5 minutes in the end", async () => {
    expect([0, 3, 4, 5, 6, 7, 20].map(slowRetryMs)).toEqual([15_000, 15_000, 30_000, 60_000, 120_000, 240_000, 300_000]);
    await connected();
    const day = 24 * 3600_000;
    for (let t = 0; t < day; t += 5000) {
      if (FakeSocket.last.readyState !== 3) FakeSocket.last.drop();
      vi.advanceTimersByTime(5000);
    }
    expect(FakeSocket.instances.length).toBeLessThan(310); // it was 5,760
  });

  it("after the daily limit it is left alone until the new day", async () => {
    expect(untilTomorrowMs(Date.UTC(2026, 11, 28, 23), () => 0)).toBe(3600_000);
    const { conn, actions } = await connected();
    const text = "Today's free limit is used up. It works again tomorrow.";
    FakeSocket.last.receive(incoming("error", { code: "daily_limit", message: text, retryable: false }, { from: "relay" }));
    FakeSocket.last.drop();
    conn.onVisible();
    vi.advanceTimersByTime(4 * 3600_000 - 1000);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    expect(FakeSocket.instances).toHaveLength(2);
    const view = actions.reduce(roomReducer, initialView);
    expect(view.toasts.map((t) => t.text)).toContain(text); // and it said why
  });

  it("but Try now tries, and so does another network", async () => {
    const { conn } = await connected();
    FakeSocket.last.receive(incoming("error", { code: "daily_limit", message: "x", retryable: false }, { from: "relay" }));
    FakeSocket.last.drop();
    conn.retry();
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.last.drop();
    conn.onOnline();
    expect(FakeSocket.instances).toHaveLength(3);
  });
});

it("says where to wake the browser extension", () => {
  const away = { type: "msg", msg: incoming("error", { code: "pc_offline", message: "x", retryable: true }) } as RoomAction;
  const agent = { kind: "extension", capabilities: [] } as never;
  const view = roomReducer({ ...initialView, room: { ...initialView.room, agent } }, away);
  expect(view.toasts.at(-1)?.text).toMatch(/Click its button in the browser, then Connect/);
});
