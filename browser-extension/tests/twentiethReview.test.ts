import { describe, expect, it, vi } from "vitest";
import { clockName, planMoment, planText } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";
import { MAX_TIMERS, SleepTimers } from "../src/background/timers";
import type { TimerInfo } from "../src/protocol";

const notify = (label: string, id = label): TimerInfo => ({ timer_id: id, action: "notify", label, ends_at: Date.now() / 1000 + 600 });

/** The executor with real timers behind it. */
async function tv(ringing: string[], running: string[], page: Record<string, unknown> = {}) {
  const kept = new Map<string, unknown>([["timers.v1", running.map((l) => notify(l))], ["timers.rung.v1", ringing.map((l) => ({ timer: notify(l), at: Date.now() / 1000 }))]]);
  const timers = new SleepTimers({
    store: { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: unknown) => void kept.set(k, v) } as never,
    pause: async () => true,
    tell: () => true,
    onChange: () => undefined,
    setAlarm: () => undefined,
    clearAlarm: () => undefined,
  });
  await timers.seen(""); // (what was saved is read)
  const seek = vi.fn();
  const env = {
    pageAny: vi.fn(async (_ok: unknown, what: string) => (what === "seek" ? (seek(), true) : { is_playing: true, duration_s: 7200, position_s: 6000, ...page })),
    page: vi.fn(async () => true),
    refresh: () => undefined,
    tab: async () => ({ id: 1, url: "https://www.youtube.com/watch?v=x" }),
    timer: (m: number, l: string, a: "pause" | "notify") => timers.start(m, l, a),
    timers: () => timers.running(),
    ringing: () => timers.ringing(),
    timerSeen: (id: string) => timers.seen(id),
    cancelTimer: (...ids: string[]) => timers.cancel(...ids),
    extendTimer: (id: string, m: number) => timers.extend(id, m),
    setTimer: (id: string, m: number, l: string) => timers.setLeft(id, m, l),
  };
  const executor = new Executor(env as unknown as Env);
  const say = async (words: string) => executor.run((planMoment(words, { ringing: timers.ringing(), rangAgo: timers.rangAgo(), running: timers.running().length > 0 }) ?? planText(words))!);
  return { say, seek, now: () => [timers.running().map((t) => t.label), timers.ringing().map((t) => t.label)] };
}

describe("a bell and the numbers people speak", () => {
  it.each(["five more minutes", "another five minutes", "add 5 minutes to the pasta timer"])("%s", async (words) => {
    const { say, now } = await tv(["Pasta"], ["Egg"]);
    expect((await say(words)).message).toBe("Pasta timer set for 5 minutes");
    expect(now()).toEqual([["Egg", "Pasta"], []]);
  });
  it("snooze for ten minutes", async () => {
    expect((await (await tv(["Pasta"], [])).say("snooze for ten minutes")).message).toBe("Pasta timer set for 10 minutes");
  });
});

it("all timers are also those that ring; all alarms leave the others alone", async () => {
  const kitchen = await tv(["Pasta"], ["Egg", "Rice"]);
  expect((await kitchen.say("stop all timers")).message).toBe("Timers cancelled");
  expect(kitchen.now()).toEqual([[], []]);
  const morning = await tv(["7 am", "Pasta"], ["Egg"]);
  expect((await morning.say("stop all alarms")).message).toBe("Alarms cancelled");
  expect(morning.now()).toEqual([["Egg"], ["Pasta"]]);
});

it("another timer is no answer to a bell", async () => {
  const { say, now } = await tv(["10 minutes"], []);
  await say("set a timer for 20 minutes");
  expect(now()).toEqual([["20 minutes"], ["10 minutes"]]);
});

it("an alarm that moves says the new time", async () => {
  const at = new Date();
  at.setHours(19, 0, 0, 0);
  const evening = await tv([], []);
  await evening.say("set an alarm for 7 pm");
  expect((await evening.say("add 5 minutes")).message).toBe("Added 5 minutes to the alarm");
  expect(evening.now()[0]).toEqual(["7:05 pm"]);
  const noon = await tv(["noon"], []);
  await noon.say("snooze");
  expect(noon.now()).toEqual([["5 minutes"], []]);
  const name = (hour: number, minute: number, like: string) => clockName(new Date(2026, 0, 1, hour, minute), like);
  expect([name(12, 5, "noon"), name(0, 5, "midnight"), name(8, 0, "7 AM"), name(13, 5, "12:55"), name(19, 50, "19:45"), name(0, 40, "0:30")]).toEqual(["12:05 pm", "12:05 am", "8 am", "1:05", "19:50", "0:40"]);
});

it("there is an end to how many timers run", async () => {
  const { say, now } = await tv([], Array.from({ length: MAX_TIMERS }, (_, i) => `Tea ${i}`));
  expect(await say("set a timer for 5 minutes")).toMatchObject({ ok: false, message: "20 timers are running. Cancel one first." });
  expect(now()[0]).toHaveLength(MAX_TIMERS);
});

it("a jump past the end is refused however it is said", async () => {
  const { say, seek } = await tv([], []);
  expect(await say("forward 30 minutes")).toMatchObject({ ok: false, message: "Only 20:00 of this one is left" });
  expect(seek).not.toHaveBeenCalled();
  expect((await say("forward 10 minutes")).ok).toBe(true);
});
