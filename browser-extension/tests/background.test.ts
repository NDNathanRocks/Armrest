import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityStore } from "../src/background/identity";
import { DRAG_SILENCE_MS, IDLE_DETACH_MS, INPUT_KEY, PageInput, STEP_LIMIT_MS } from "../src/background/input";
import { choosePlayers } from "../src/background/players";
import { MemoryStore } from "../src/background/store";
import { SleepTimers, TOO_LATE_S } from "../src/background/timers";
import type { TimerInfo } from "../src/protocol";

describe("sleep timers", () => {
  const rig = (store: MemoryStore, now = 1000) => {
    const said: string[] = [];
    const seen: TimerInfo[][] = [];
    const alarms: [string, number][] = [];
    const cleared: string[] = [];
    const pause = vi.fn(async () => true);
    const link = { up: true };
    const make = () =>
      new SleepTimers({ store, now: () => now, pause, tell: (m) => link.up && said.push(m) > 0, onChange: (l) => seen.push(l), setAlarm: (n, w) => void alarms.push([n, w]), clearAlarm: (n) => void cleared.push(n) });
    return { make, said, seen, alarms, cleared, pause, link, later: (s: number) => (now += s) };
  };

  it("a timer due while the browser had stopped the worker still pauses, and keeps the others", async () => {
    const store = new MemoryStore();
    const r = rig(store);
    const before = r.make();
    await Promise.all([before.start(30, "30 minutes", "pause"), before.start(60, "1 hour", "notify")]);
    expect(r.alarms.map(([, when]) => when)).toEqual([2800_000, 4600_000]);
    r.later(1801);
    const woken = r.make(); // a new worker: its first call comes before the list is read back
    await woken.done(r.alarms[0]![0].slice(6));
    expect(r.pause).toHaveBeenCalledTimes(1);
    expect(r.said).toEqual(["Sleep timer: paused the TV"]);
    expect((store.data.get("timers.v1") as TimerInfo[]).map((t) => t.label)).toEqual(["1 hour"]);
    await woken.done("gone");
    expect(r.pause).toHaveBeenCalledTimes(1);
  });

  it("sets its alarms again after a restart, which may have lost them", async () => {
    const store = new MemoryStore();
    const r = rig(store);
    await r.make().start(30, "30 minutes", "pause");
    const [first] = r.alarms.splice(0);
    await r.make().done("another");
    expect(r.alarms).toEqual([first]);
  });

  it("tells the phones once connected, when the alarm woke a worker that was not", async () => {
    const r = rig(new MemoryStore());
    const timers = r.make();
    await timers.start(60, "Pizza", "notify");
    r.link.up = false;
    await timers.done(r.alarms[0]![0].slice(6));
    expect(r.said).toEqual([]);
    r.link.up = true;
    timers.connected();
    timers.connected();
    expect(r.said).toEqual(["Time's up: Pizza"]);
  });

  it("does not claim to have paused when nothing was", async () => {
    const r = rig(new MemoryStore());
    const timers = r.make();
    await timers.start(1, "a", "pause");
    await timers.start(2, "b", "pause");
    r.pause.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("restricted"));
    for (const [name] of [...r.alarms]) await timers.done(name.slice(6));
    expect(r.said).toEqual(["Sleep timer ended. Nothing was playing.", "Sleep timer ended, but this page can't be paused from here."]);
  });

  it("one timer, or all of them, can be stopped before the end", async () => {
    const r = rig(new MemoryStore());
    const timers = r.make();
    for (const [min, label] of [[1, "a"], [2, "b"], [3, "c"]] as const) await timers.start(min, label, "notify");
    const [first] = r.alarms.map(([n]) => n);
    expect(await timers.cancel(first!.slice(6))).toBe(true);
    expect(r.seen.at(-1)!.map((t) => t.label)).toEqual(["b", "c"]);
    expect(r.cleared).toEqual([first]);
    expect(await timers.cancel(first!.slice(6))).toBe(false); // already gone
    expect(await timers.cancel()).toBe(true);
    expect(r.seen.at(-1)).toEqual([]);
    expect(r.cleared).toEqual(r.alarms.map(([n]) => n));
    expect(await timers.cancel()).toBe(false);
    await timers.done(first!.slice(6)); // an alarm already on its way
    expect(r.said).toEqual([]);
  });

  it("a timer that ran out while the computer was off is dropped", async () => {
    const store = new MemoryStore();
    const r = rig(store);
    await r.make().start(30, "30 minutes", "pause");
    r.later(1800 + TOO_LATE_S + 1);
    await r.make().done(r.alarms[0]![0].slice(6));
    expect(r.pause).not.toHaveBeenCalled();
  });
});

describe("the room on the first run", () => {
  it("is one room, however many ask at once", async () => {
    const store = new IdentityStore(new MemoryStore());
    const [a, b] = await Promise.all([store.load(), store.load()]);
    expect(a.roomId).toBe(b.roomId);
    expect((await store.load()).roomSecret).toBe(a.roomSecret);
  });
});

describe("the touchpad and keyboard", () => {
  let sent: { method: string; type?: string; x?: number; text?: string }[];
  let attaches: number;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    sent = [];
    attaches = 0;
    let attached = false;
    vi.stubGlobal("chrome", {
      storage: { local: { get: async () => ({ [INPUT_KEY]: true }) } },
      permissions: { contains: async () => true },
      tabs: { query: async () => [{ id: 7, url: "https://example.com/" }] },
      scripting: {
        executeScript: async (o: { args?: [string, unknown[]] }) => [{ result: o.args?.[0] === "viewport" ? { w: 1000, h: 600 } : true }],
      },
      debugger: {
        onDetach: { addListener: () => undefined },
        attach: async () => {
          if (attached) throw new Error("Another debugger is already attached to the tab with id: 7.");
          attached = true;
          attaches++;
        },
        detach: async () => {
          attached = false;
        },
        sendCommand: async (_t: unknown, method: string, p: Record<string, unknown>) => void sent.push({ method, ...p }),
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("the first swipe attaches once and a click lands where it ended", async () => {
    const input = new PageInput();
    const moves = [1, 2, 3, 4, 5].map(() => input.pointer({ dx: 10 }));
    await Promise.all([...moves, input.pointer({ action: "click" })]);
    expect(attaches).toBe(1);
    expect(sent.filter((s) => s.type === "mouseMoved").length).toBeLessThan(5); // joined, not queued up
    expect(sent.find((s) => s.type === "mousePressed")?.x).toBe(550); // the middle, plus all five
  });

  it("typed letters keep their order", async () => {
    const input = new PageInput();
    await Promise.all([..."hello"].map((c) => input.text(c)));
    expect(sent.map((s) => s.text).join("")).toBe("hello");
  });

  it("lets go of the button when the dragging phone goes quiet", async () => {
    const input = new PageInput();
    await input.pointer({ action: "drag_start" });
    await vi.advanceTimersByTimeAsync(DRAG_SILENCE_MS - 1000);
    await input.pointer({ dx: 5 }); // still dragging
    await vi.advanceTimersByTimeAsync(DRAG_SILENCE_MS - 1000);
    expect(sent.some((s) => s.type === "mouseReleased")).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent.filter((s) => s.type === "mouseReleased")).toHaveLength(1);
    await input.pointer({ action: "drag_end" }); // the phone's own, late: nothing left to let go
    expect(sent.filter((s) => s.type === "mouseReleased")).toHaveLength(1);
  });

  it("never clicks by itself where a page script stands in for the mouse", async () => {
    const calls: string[] = [];
    chrome.debugger.attach = async () => Promise.reject(new Error("Cannot attach to this target."));
    chrome.scripting.executeScript = (async (o: { args?: [string, unknown[]] }) => {
      if (o.args) calls.push(o.args[0]);
      return [{ result: o.args?.[0] === "viewport" ? { w: 1000, h: 600 } : true }];
    }) as never;
    const input = new PageInput();
    await input.pointer({ action: "drag_start" });
    await vi.advanceTimersByTimeAsync(DRAG_SILENCE_MS + 1000);
    expect(calls).not.toContain("synthClick");
    await input.pointer({ action: "drag_start" });
    await input.pointer({ action: "drag_end" }); // the phone's own: a tap where it ended
    expect(calls).toContain("synthClick");
  });

  it("a page that never answers does not hold up what comes after it", async () => {
    let stuck = true;
    const send = chrome.debugger.sendCommand;
    chrome.debugger.sendCommand = ((...a: Parameters<typeof send>) => (stuck ? new Promise(() => undefined) : send(...a))) as never;
    const input = new PageInput();
    const first = expect(input.pointer({ dx: 5 })).rejects.toThrow("page_busy");
    const next = input.text("hi");
    await vi.advanceTimersByTimeAsync(10);
    stuck = false;
    await vi.advanceTimersByTimeAsync(STEP_LIMIT_MS);
    await first;
    await next;
    expect(sent.at(-1)).toMatchObject({ text: "hi" });
  });

  it("lets go before the debugger is taken off the page", async () => {
    const input = new PageInput();
    await input.pointer({ action: "drag_start" });
    await input.detach();
    expect(sent.at(-1)?.type).toBe("mouseReleased");
    expect(IDLE_DETACH_MS).toBeGreaterThan(DRAG_SILENCE_MS);
  });
});

describe("which player play / pause is for", () => {
  const main = { frameId: 0, playing: true, durationS: 3600 };
  const advert = { frameId: 7, playing: false, durationS: 30 };

  it("pausing never starts the second player, and playing starts the main one only", () => {
    expect(choosePlayers([advert, main], "toggle")).toEqual({ action: "pause", frameIds: [0] });
    expect(choosePlayers([advert, { ...main, playing: false }], "toggle")).toEqual({ action: "play", frameIds: [0] });
    expect(choosePlayers([main, { ...advert, playing: true }], "pause")).toEqual({ action: "pause", frameIds: [0, 7] });
    expect(choosePlayers([advert, main], "play")).toEqual({ action: "play", frameIds: [0] });
    expect(choosePlayers([], "toggle")).toBeNull();
  });
});
