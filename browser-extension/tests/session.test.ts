import { beforeEach, describe, expect, it, vi } from "vitest";
import { BURST, EVERY_MS, PatchOutbox } from "../src/background/outbox";
import { AWAKE_MS, KEEPALIVE_MS, RelayConnection } from "../src/background/relay";
import { AFTER_USE_MS, UseSession, WAIT_FOR_PHONE_MS } from "../src/background/session";
import { MemoryStore } from "../src/background/store";

let now = 1_000_000;
beforeEach(() => void (now = 1_000_000));
const clock = () => now;

describe("a session", () => {
  it("does not start by itself, and a phone cannot start one", async () => {
    const s = new UseSession(new MemoryStore(), clock);
    await s.load();
    expect(s.active).toBe(false);
    await s.used();
    expect(s.active).toBe(false);
  });

  it("ends ten minutes after the press when no phone comes", async () => {
    const s = new UseSession(new MemoryStore(), clock);
    await s.begin();
    now += WAIT_FOR_PHONE_MS - 1;
    expect(s.active).toBe(true);
    now += 1;
    expect(s.active).toBe(false);
  });

  it("outlasts a long film once a phone is used, and then ends", async () => {
    const s = new UseSession(new MemoryStore(), clock);
    await s.begin();
    await s.used();
    now += 2.9 * 3600_000;
    expect(s.active).toBe(true);
    await s.used();
    now += AFTER_USE_MS;
    expect(s.active).toBe(false);
  });

  it("goes on in a worker Chrome started again, and Connect does not shorten it", async () => {
    const store = new MemoryStore();
    const first = new UseSession(store, clock);
    await first.begin();
    await first.used();
    const second = new UseSession(store, clock);
    await second.load();
    await second.begin();
    now += AFTER_USE_MS - 1;
    expect(second.active).toBe(true);
    await second.end();
    const third = new UseSession(store, clock);
    await third.load();
    expect(third.active).toBe(false);
  });

  it("a busy touchpad does not write with every move", async () => {
    const store = new MemoryStore();
    const set = vi.spyOn(store, "set");
    const s = new UseSession(store, clock);
    await s.begin();
    for (let i = 0; i < 500; i++) {
      now += 40;
      await s.used();
    }
    expect(set.mock.calls.length).toBe(2);
  });
});

describe("state for the phones", () => {
  const film = (position_s: number, more = {}) => ({ now_playing: { title: "Film", is_playing: true, position_s, duration_s: 7200, ...more } });
  function box(there = () => true) {
    vi.useFakeTimers({ now });
    const sent: Record<string, unknown>[] = [];
    return { sent, out: new PatchOutbox((p) => void sent.push(p), there) };
  }

  it("a film that plays on costs nothing: an hour of it is one message", () => {
    const { sent, out } = box();
    for (let s = 0; s < 3600; s += 2) {
      out.push({ ...film(100 + s + (s % 3) * 0.4), rev: s });
      vi.advanceTimersByTime(2000);
    }
    expect(sent).toHaveLength(1);
    out.push(film(200)); // somebody jumped back
    out.push(film(200, { is_playing: false })); // and paused
    expect(sent).toHaveLength(3);
  });

  it("nothing goes out while no phone is there", () => {
    let there = false;
    const { sent, out } = box(() => there);
    out.push({ volume: 3 });
    expect(sent).toEqual([]);
    there = true;
    out.push({ volume: 4 });
    expect(sent).toEqual([{ volume: 4 }]);
  });

  it("a title that scrolls for an hour is a message every few seconds, and the last one is right", () => {
    const { sent, out } = box();
    for (let i = 0; i < 18_000; i++) {
      out.push({ tab: { title: `t${i}` }, rev: i });
      vi.advanceTimersByTime(200);
    }
    vi.advanceTimersByTime(EVERY_MS);
    expect(sent.length).toBeLessThanOrEqual(BURST + 3600_000 / EVERY_MS + 1);
    expect(sent.at(-1)).toEqual({ tab: { title: "t17999" }, rev: 17_999 });
  });
});

it("an hour's connection costs a handful of messages, and keeps the worker awake for free", async () => {
  vi.useFakeTimers({ now });
  const sent: string[] = [];
  const ws = { readyState: WebSocket.OPEN as number, send: (d: string) => void sent.push(d), close: () => undefined } as unknown as WebSocket;
  const stayAwake = vi.fn();
  const relay = new RelayConnection({
    url: "ws://relay.test/prod",
    credentials: async () => ({ roomId: "room-aaaaaaaa", pcKey: "k", secretHash: "h" }),
    onMessage: () => undefined,
    onOpen: () => undefined,
    socket: () => ws,
    stayAwake,
  });
  relay.start();
  await vi.advanceTimersByTimeAsync(0);
  ws.onopen?.({} as Event);
  ws.onmessage?.({ data: JSON.stringify({ v: 1, type: "relay.info", id: "i", room_id: "room-aaaaaaaa", from: "relay", ts: 1, reply_to: null, payload: { features: ["keepalive"] } }) } as MessageEvent);
  sent.length = 0;
  await vi.advanceTimersByTimeAsync(3600_000);
  expect(sent.length).toBeGreaterThanOrEqual(6); // API Gateway drops a socket idle for 10 minutes
  expect(sent.length).toBeLessThanOrEqual(8); // it was 144
  expect(new Set(sent)).toEqual(new Set(['{"type":"keepalive"}']));
  expect(stayAwake.mock.calls.length).toBe(3600_000 / AWAKE_MS);
  expect(KEEPALIVE_MS + AWAKE_MS).toBeLessThan(10 * 60_000);
  relay.stop();
});
