/** What the twenty-seventh full review found (PREMIUM_PASS.md, BL). */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { planText } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";
import { RING_S, SleepTimers } from "../src/background/timers";

function kitchen() {
  const kept = new Map<string, unknown>();
  const [said, alarms, rings] = [[] as string[], new Map<string, number>(), [] as string[][]];
  const timers = new SleepTimers({
    store: { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: unknown) => void kept.set(k, v) } as never,
    pause: async () => (said.push("paused"), true),
    tell: (m) => said.push(m) > 0,
    onChange: (_, ringing) => void rings.push(ringing.map((t) => t.label)),
    setAlarm: (n, w) => void alarms.set(n, w),
    clearAlarm: (n) => void alarms.delete(n),
  });
  const env = {
    refresh: () => undefined,
    timer: (...a: Parameters<Env["timer"]>) => timers.start(...a),
    timers: () => timers.running(),
    ringing: () => timers.ringing(),
    setTimer: (id: string, m: number, l: string) => timers.setLeft(id, m, l),
  };
  const executor = new Executor(env as unknown as Env);
  return { timers, said, alarms, rings, say: async (words: string) => executor.run(planText(words)!) };
}

beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 0, 1, 12) }));
afterEach(() => vi.useRealTimers());

it("a short timer rings on time, whenever Chrome's alarm comes (BL5)", async () => {
  const { timers, said } = kitchen();
  await timers.start(10 / 60, "Eggs", "notify");
  await vi.advanceTimersByTimeAsync(9_000);
  expect(said).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(said).toEqual(["Time's up: Eggs"]);
  await timers.done("whichever"); // Chrome's, half a minute late
  expect(said).toHaveLength(1);
});

it("more time is more time, and a cancelled one stays quiet (BL5)", async () => {
  const { timers, said } = kitchen();
  await timers.start(1, "Eggs", "notify");
  await timers.extend(timers.running()[0]!.timer_id, 1);
  await vi.advanceTimersByTimeAsync(90_000);
  expect(said).toEqual([]);
  await timers.cancel(timers.running()[0]!.timer_id);
  await vi.advanceTimersByTimeAsync(90_000);
  expect(said).toEqual([]);
});

it("more time in its last instant counts (BM4)", async () => {
  const { timers, said } = kitchen();
  await timers.start(1, "Eggs", "notify");
  const id = timers.running()[0]!.timer_id;
  await Promise.all([timers.extend(id, 5), timers.done(id, timers.running()[0]!.ends_at)]); // the wait was over meanwhile
  expect(said).toEqual([]);
  await vi.advanceTimersByTimeAsync(6 * 60_000 + 500);
  expect(said).toEqual(["Time's up: Eggs"]);
});

it("a bell nobody answers ends on every phone (BL1)", async () => {
  const { timers, alarms, rings } = kitchen();
  await timers.start(1, "Pasta", "notify");
  const id = timers.running()[0]!.timer_id;
  await vi.advanceTimersByTimeAsync(60_500);
  expect(rings.at(-1)).toEqual(["Pasta"]);
  expect(alarms.get(`bell:${id}`)).toBeGreaterThan(Date.now() + (RING_S - 5) * 1000);
  await vi.advanceTimersByTimeAsync(RING_S * 1000);
  await timers.seen(id); // what that alarm does
  expect(rings.at(-1)).toEqual([]);
});

it("what ended while the computer slept does nothing (BL4)", async () => {
  const { timers, said } = kitchen();
  await timers.start(60, "1 hour", "pause");
  const id = timers.running()[0]!.timer_id;
  vi.setSystemTime(Date.now() + 9 * 3600_000);
  await timers.done(id);
  expect(said).toEqual([]);
  expect(timers.running()).toEqual([]);
});

it.each([
  ["sleep timer 30 minutes", "set the sleep timer to 60 minutes", "Sleep timer changed to 1 hour", 1],
  ["timer 10 minutes", "make the timer 20 minutes", "Timer changed to 20 minutes", 1],
  ["pasta timer 10 minutes", "make the timer 20 minutes", "Pasta timer changed to 20 minutes", 1],
  ["pasta timer 10 minutes", "set the pasta timer to 20 minutes", "Pasta timer changed to 20 minutes", 1],
  ["timer 10 minutes", "set the pasta timer for 20 minutes", "Pasta timer set for 20 minutes", 2],
  ["alarm at 7 am", "make the alarm 8 am", "Alarm changed to 8 am", 1],
  ["alarm at 7 am", "change the 7 am alarm to 8 am", "Alarm changed to 8 am", 1],
  ["alarm at 7 am", "change the 9 am alarm to 8 am", "There is no 9 am alarm.", 1],
  ["alarm at 7 am", "set the alarm for 8 am", "Alarm set for 8 am", 2],
])("%s, then %s (BL6)", async (first, then, message, left) => {
  const { say, timers } = kitchen();
  await say(first);
  expect((await say(then)).message).toBe(message);
  expect(timers.running()).toHaveLength(left);
});
