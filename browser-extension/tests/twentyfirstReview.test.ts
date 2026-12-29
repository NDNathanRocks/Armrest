import { afterEach, expect, it, vi } from "vitest";
import { planMoment, planText } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";
import { type Credentials, RelayConnection } from "../src/background/relay";
import { isAlarm, MAX_TIMERS, SleepTimers } from "../src/background/timers";
import type { TimerInfo } from "../src/protocol";

const notify = (label: string): TimerInfo => ({ timer_id: label, action: "notify", label, ends_at: Date.now() / 1000 + 600 });

/** The executor with real timers behind it; what rings began to ``agoS`` seconds ago. */
async function tv(ringing: string[], running: string[], page: Record<string, unknown> = {}, agoS = 300) {
  const kept = new Map<string, unknown>([["timers.v1", running.map(notify)], ["timers.rung.v1", ringing.map((l) => ({ timer: notify(l), at: Date.now() / 1000 - agoS }))]]);
  const timers = new SleepTimers({
    store: { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: unknown) => void kept.set(k, v) } as never,
    pause: async () => true,
    tell: () => true,
    onChange: () => undefined,
    setAlarm: () => undefined,
    clearAlarm: () => undefined,
  });
  await timers.seen(""); // (what was saved is read)
  const env = {
    pageAny: vi.fn(async (useful: (r: unknown) => boolean) => {
      const snap = { is_playing: true, duration_s: 7200, position_s: 6000, ...page };
      return useful(snap) ? snap : null;
    }),
    open: vi.fn(async () => undefined),
    nav: vi.fn(async () => true),
    refresh: () => undefined,
    timer: (...a: Parameters<Env["timer"]>) => timers.start(...a),
    timers: () => timers.running(),
    ringing: () => timers.ringing(),
    timerSeen: (id: string) => timers.seen(id),
    cancelTimer: (...ids: string[]) => timers.cancel(...ids),
    extendTimer: (id: string, m: number) => timers.extend(id, m),
    setTimer: (id: string, m: number, l: string) => timers.setLeft(id, m, l),
  };
  const executor = new Executor(env as unknown as Env);
  const say = async (words: string) => executor.run((planMoment(words, { ringing: timers.ringing(), rangAgo: timers.rangAgo(), running: timers.running().length > 0 }) ?? planText(words))!);
  return { say, env, timers, now: () => [timers.running().map((t) => t.label), timers.ringing().map((t) => t.label)] };
}

it("“stop the alarm” never stops a timer, and means the alarm that rings", async () => {
  const kitchen = await tv([], ["Pasta"]);
  expect(await kitchen.say("cancel the alarm")).toMatchObject({ ok: false, message: "There is no alarm." });
  expect(kitchen.now()).toEqual([["Pasta"], []]);
  const morning = await tv(["7 am"], ["9 am", "10 am", "Pasta"]);
  expect((await morning.say("stop the alarm")).message).toBe("Alarm stopped");
  expect(morning.now()).toEqual([["9 am", "10 am", "Pasta"], []]);
  expect((await morning.say("stop the alarm")).ask?.choices).toEqual(["Cancel the 9 am alarm", "Cancel the 10 am alarm", "Cancel everything"]);
  const bell = await tv(["Pasta"], ["Egg"]);
  expect((await bell.say("stop the alarm")).message).toBe("Pasta timer stopped");
});

it("all timers leave the alarm that wakes someone; everything is everything", async () => {
  const { say, now } = await tv([], ["9 am", "Pasta", "Egg"]);
  expect((await say("cancel all timers")).message).toBe("Timers cancelled. The 9 am alarm stays");
  expect(await say("cancel all timers")).toMatchObject({ ok: false, message: "There is no timer to cancel. The 9 am alarm stays." });
  expect((await say("cancel everything")).message).toBe("Timers and alarms cancelled");
  expect(now()).toEqual([[], []]);
});

it("an alarm with a name is one", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 0, 1, 12) }); // near 7 pm, 5 minutes more is past 24 hours
  const { say, timers, now } = await tv([], []);
  await say("set an alarm for 7 pm called medicine");
  expect(timers.running().map((t) => [t.label, isAlarm(t)])).toEqual([["Medicine", true]]);
  expect((await say("when is my alarm")).message).toMatch(/^Medicine alarm in /);
  expect((await say("add 5 minutes to the alarm")).message).toBe("Added 5 minutes to the alarm");
  await say("set a pasta timer for 10 minutes");
  expect((await say("cancel the alarm")).ok).toBe(true);
  expect(now()[0]).toEqual(["Pasta"]);
  expect((await say("add 5 minutes to the alarm")).message).toBe("There is no alarm.");
  expect((await say("bring back the alarm with 3600 seconds: Medicine")).message).toBe("The medicine alarm is back");
  expect(timers.running().filter(isAlarm).map((t) => t.label)).toEqual(["Medicine"]);
});

it("a snooze that cannot be leaves the bell ringing", async () => {
  const { say, timers, now } = await tv(["7 am"], [], {}, 1);
  expect((await say("snooze for 25 hours")).message).toBe("Timers can run for up to 24 hours");
  for (let i = 0; i < MAX_TIMERS; i++) await timers.start(10 + i, `Pot ${i}`, "notify");
  expect(await say("snooze")).toMatchObject({ ok: false });
  expect(now()[1]).toEqual(["7 am"]);
});

it("several timers come back together, and a tab by words", async () => {
  const { say, env, now } = await tv([], []);
  expect((await say("bring back the timer with 240 seconds: Pasta\nbring back the timer with 600 seconds: Egg")).message).toBe("The timers are back");
  expect(now()[0]).toEqual(["Pasta", "Egg"]);
  expect((await say("reopen the last tab")).message).toBe("The tab is back");
  expect(env.nav).toHaveBeenCalledWith("reopen_tab");
  env.nav.mockResolvedValue(false);
  expect((await say("reopen tab")).message).toBe("There is no closed tab to bring back.");
});

it("a question never replaces a paused film", async () => {
  const { say, env } = await tv([], [], { is_playing: false });
  expect((await say("what is the capital of peru")).suggest?.text).toMatch(/^search the web for/);
  expect(env.open).not.toHaveBeenCalled();
  expect((await say("how much is left of the film")).message).toBe("20:00 left of what's playing");
});

it("what follows “and” is no part of the name when it is a command", () => {
  expect(planText("set a timer for 10 minutes for pasta and play dune on youtube")?.steps.map((s) => s.op)).toEqual(["timer_start", "navigate"]);
  expect(planText("set a timer for 10 minutes called fish and chips")?.steps[0]?.args["label"]).toBe("Fish and chips");
});

afterEach(() => vi.useRealTimers());

it("a relay that keeps refusing is asked less and less often", async () => {
  vi.useFakeTimers();
  const at: number[] = [];
  const creds: Credentials = { roomId: "room-aaaaaaaa", pcKey: "k", secretHash: "a".repeat(64) };
  const relay = new RelayConnection({
    url: "ws://relay.test/prod",
    credentials: async () => creds,
    onMessage: () => undefined,
    onOpen: () => undefined,
    rng: () => 0.5,
    socket: () => {
      at.push(Date.now());
      const s = { readyState: 0, onclose: null as (() => void) | null, send: () => undefined, close: () => undefined };
      setTimeout(() => s.onclose?.(), 1); // refused: it never opened
      return s as unknown as WebSocket;
    },
  });
  relay.start();
  while (at.length < 8) await vi.advanceTimersByTimeAsync(100);
  relay.stop();
  const waits = at.slice(1).map((t, i) => t - at[i]!);
  expect(waits.at(-1)!).toBeGreaterThan(waits[0]! * 4);
});
