/* eslint-disable @typescript-eslint/no-explicit-any -- a stand-in for Chrome */
import { expect, it, vi } from "vitest";
const store: Record<string, unknown> = {};
let tabs: any[] = [];
let windowClosed = false;
const alarms = new Set<string>();
const ev = () => { const l: any[] = []; return { addListener: (f: any) => l.push(f), l }; };
const area = () => ({ get: async (k: any) => { const ks = typeof k === "string" ? [k] : k; return Object.fromEntries(ks.filter((x: string) => x in store).map((x: string) => [x, store[x]])); }, set: async (o: any) => { Object.assign(store, structuredClone(o)); }, remove: async (k: string) => void delete store[k] });
const socks: any[] = [];
class WS { static OPEN = 1; readyState = 1; sent: any[] = []; onopen: any; onmessage: any; onclose: any; constructor() { socks.push(this); setTimeout(() => this.onopen?.(), 0); } send(d: string) { this.sent.push(JSON.parse(d)); } close() { this.readyState = 3; } }
const TV = "chrome-extension://x/tv.html";
function setup() {
  let next = 100;
  vi.stubGlobal("WebSocket", WS);
  vi.stubGlobal("chrome", {
    storage: { local: area(), session: area() },
    permissions: { contains: async () => false, onAdded: ev(), onRemoved: ev() },
    runtime: { id: "x", getPlatformInfo: async () => ({}), getURL: (p: string) => `chrome-extension://x/${p}`, onConnect: ev(), onInstalled: ev() },
    windows: { WINDOW_ID_NONE: -1, onFocusChanged: ev(), get: async () => ({ id: 1, state: "normal" }), update: async () => ({}) },
    alarms: { create: async (n: string) => void alarms.add(n), clear: async (n: string) => alarms.delete(n), onAlarm: ev() },
    scripting: {},
    tabs: {
      onActivated: ev(), onUpdated: ev(), onCreated: ev(), onRemoved: ev(), onMoved: ev(),
      query: async (q: any) => tabs.filter((t) => (q.active === undefined || t.active === q.active) && (!q.url || t.url === q.url)),
      get: async (id: number) => tabs.find((t) => t.id === id),
      create: async (o: any) => { tabs.forEach((t) => (t.active = false)); const t = { id: next++, windowId: 1, active: true, url: o.url ?? "chrome://newtab/", title: "" }; tabs.push(t); return t; },
      remove: async (id: number) => { tabs = tabs.filter((t) => t.id !== id); if (tabs.length && !tabs.some((t) => t.active)) tabs.at(-1).active = true; if (!tabs.length) windowClosed = true; },
      update: async (id: number) => { tabs.forEach((t) => (t.active = t.id === id)); },
    },
  });
}
/** One of the extension's own pages, and a press on it. */
const page = () => {
  const port = { name: "ui", sender: { id: "x" }, onDisconnect: ev(), onMessage: ev(), postMessage: vi.fn() };
  (chrome.runtime.onConnect as any).l.forEach((f: any) => f(port));
  return { press: (what: string) => port.onMessage.l.forEach((f: any) => f({ do: what })), last: () => port.postMessage.mock.calls.at(-1)?.[0] };
};
const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const env = (type: string, from: string, payload: any) => JSON.stringify({ v: 1, type, id: crypto.randomUUID(), ts: 0, room_id: "r", from, reply_to: null, payload });
it("hiding the QR never closes the browser with its last tab", async () => {
  setup();
  tabs = [{ id: 1, windowId: 1, active: true, url: "https://example.com/", title: "Ex" }];
  await import("../src/background/index");
  await wait(200);
  const setupPage = page();
  await wait();
  expect(socks).toHaveLength(0); // nothing connects by itself, not even with the page open
  expect(alarms.has("keepalive")).toBe(false);
  expect(setupPage.last().awake).toBe(false);
  setupPage.press("connect");
  await vi.waitFor(() => expect(socks).toHaveLength(1), 5000); // (a busy computer takes longer than one wait)
  await wait();
  const s = socks[0];
  const say = async (text: string) => {
    s.onmessage({ data: env("cmd.text", "own", { command_id: crypto.randomUUID(), text }) });
    await wait();
  };
  s.onmessage({ data: env("presence", "relay", { devices: [{ device_id: "own", name: "iPhone", online: true, last_seen: 0 }] }) });
  await wait();
  await say("toggle the qr code");
  expect(tabs.map((t) => t.url)).toContain(TV);
  s.onmessage({ data: env("cmd.button", "own", { command_id: crypto.randomUUID(), action: "tab_close", args: { tab_id: "1" } }) });
  await wait();
  expect(tabs.map((t) => t.url)).toEqual([TV]);
  await say("toggle the qr code");
  expect(tabs).toHaveLength(1);
  expect(tabs[0].url).not.toBe(TV);
  expect(windowClosed).toBe(false);
  expect(s.sent.filter((m: any) => m.type === "cmd.result").at(-1).payload.message).toBe("QR code toggled");
});

it("a phone removed from an owner's phone takes the pairing code it saw with it", async () => {
  const s = socks[0]; // the same browser, still connected
  const phone = (id: string) => ({ device_id: id, name: id, online: true, last_seen: 0 });
  s.onmessage({ data: env("presence", "relay", { devices: [phone("own"), phone("friend")] }) });
  await wait();
  const codes = () => s.sent.filter((m: any) => m.type === "pair.code").map((m: any) => m.payload.code_hash);
  const before = codes();
  s.onmessage({ data: env("cmd.button", "own", { command_id: crypto.randomUUID(), action: "phone_remove", args: { device_id: "friend" } }) });
  await wait();
  expect(s.sent.filter((m: any) => m.type === "device.revoke").map((m: any) => m.payload.device_id)).toEqual(["friend"]);
  expect(codes()).toHaveLength(before.length + 1);
  expect(codes().at(-1)).not.toBe(before.at(-1));
});

it("Disconnect ends it: no socket, no alarm, and nothing brings it back but a press", async () => {
  const p = page();
  p.press("rest");
  await wait();
  expect(socks).toHaveLength(1);
  expect(socks[0].readyState).toBe(3);
  expect(alarms.has("keepalive")).toBe(false);
  expect(p.last()).toMatchObject({ awake: false, relay: "down" });
  self.dispatchEvent(new Event("online")); // the network comes and goes all day
  await wait();
  expect(socks).toHaveLength(1);
  p.press("show-qr");
  await vi.waitFor(() => expect(socks).toHaveLength(2));
});

it("once today's free limit is used up it stops, and says so", async () => {
  const p = page();
  await wait();
  socks[1].onmessage({ data: env("error", "relay", { code: "daily_limit", message: "Today's free limit is used up.", retryable: false }) });
  await wait();
  expect(p.last()).toMatchObject({ awake: false, limited: true });
  await wait(700);
  expect(socks).toHaveLength(2);
});
