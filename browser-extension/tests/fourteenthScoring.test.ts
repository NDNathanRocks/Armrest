import { describe, expect, it, vi } from "vitest";
import { EXTENSION_CAPABILITIES } from "../src/agent/capabilities";
import { type Bells, planMoment, planText } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";
import { SleepTimers } from "../src/background/timers";
import type { TimerInfo } from "../src/protocol";

const pasta: TimerInfo = { timer_id: "a", action: "notify", label: "Pasta", ends_at: 0 };
const moment = (words: string, now: Partial<Bells> = {}) => {
  const step = planMoment(words, { ringing: [pasta], rangAgo: 5, running: false, ...now })?.steps[0];
  return step && [step.op, step.args];
};

describe("a bell is answered in words", () => {
  it.each(["stop", "Stop!", "ok", "got it", "dismiss", "stop the timer", "turn the alarm off", "stop the pasta timer", "cancel all timers"])("%s", (words) => {
    expect(moment(words)).toEqual(["timer_seen", { timer_id: "a" }]);
  });
  it.each([["snooze", 5], ["snooze for 10 minutes", 10], ["5 more minutes", 5], ["add 3 minutes", 3]])("%s", (words, minutes) => {
    expect(moment(words)).toEqual(["timer_seen", { timer_id: "a", minutes }]);
  });
  it("and other words are about something else", () => {
    for (const words of ["pause", "stop the rice timer", "play lofi", "volume 20"]) expect(moment(words)).toBeUndefined();
    for (const words of ["stop", "ok", "stop the timer", "add 5 minutes"]) expect(moment(words, { rangAgo: 200, running: true })).toBeUndefined();
    expect(moment("stop", { ringing: [] })).toBeUndefined();
  });
});

it("one answer is enough for every phone, even after the worker slept", async () => {
  expect(EXTENSION_CAPABILITIES).toContain("timer_seen");
  const kept = new Map<string, unknown>();
  const store = { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: unknown) => void kept.set(k, v) };
  let ringing: string[] = [];
  let now = 1000;
  const make = () =>
    new SleepTimers({
      store: store as never,
      now: () => now,
      pause: async () => true,
      tell: () => true,
      onChange: (_running, rung) => (ringing = rung.map((t) => t.label)),
      setAlarm: () => undefined,
      clearAlarm: () => undefined,
    });
  const timers = make();
  await timers.start(10, "10 minutes", "notify");
  await timers.start(10, "30 minutes", "pause");
  for (const t of timers.running()) await timers.done(t.timer_id);
  expect(ringing).toEqual(["10 minutes"]);
  const woken = make();
  await woken.start(1, "Tea", "notify");
  expect(ringing).toEqual(["10 minutes"]);
  await woken.start(5, "5 minutes", "notify"); // an older phone's "+5 min"
  expect(ringing).toEqual([]);
  await woken.done(woken.running()[0]!.timer_id);
  expect(ringing).toEqual(["Tea"]);
  expect(woken.rangAgo()).toBe(0);
  await woken.seen(woken.ringing()[0]!.timer_id);
  expect(ringing).toEqual([]);
  now += 1;
  await woken.setLeft(woken.running()[0]!.timer_id, 20, "20 minutes");
  expect(woken.running()[0]).toMatchObject({ label: "20 minutes", ends_at: now + 1200 });
});

const at = (over: Record<string, unknown> = {}) => {
  const env = {
    pageAny: vi.fn(async () => ({ is_playing: true, duration_s: 2520, position_s: 10 })),
    page: vi.fn(async () => true),
    tab: async () => ({ id: 1, url: "https://www.youtube.com/watch?v=x" }),
    timer: vi.fn(async () => undefined),
    timers: () => [],
    ringing: () => [pasta],
    timerSeen: vi.fn(async () => undefined),
    extendTimer: vi.fn(async () => true),
    setTimer: vi.fn(async () => undefined),
    refresh: () => undefined,
    ...over,
  };
  const ex = new Executor(env as unknown as Env);
  return { env, run: (words: string) => ex.run(planMoment(words, { ringing: env.ringing(), rangAgo: 1, running: false }) ?? planText(words)!) };
};

it("stops the bell, or rings again later", async () => {
  const { env, run } = at();
  expect((await run("stop")).message).toBe("Pasta timer stopped");
  expect(env.timerSeen).toHaveBeenCalledWith("a");
  expect((await run("snooze")).message).toBe("Pasta timer set for 5 minutes");
  expect(env.timer).toHaveBeenCalledWith(5, "Pasta", "notify", false);
});

it("does what people simply say", async () => {
  const running = { ...pasta, timer_id: "b", label: "10 minutes", ends_at: Date.now() / 1000 + 600 };
  const { env, run } = at({ ringing: () => [], timers: () => [running] });
  expect((await run("5 more minutes")).message).toBe("Added 5 minutes to the timer");
  expect(env.extendTimer).toHaveBeenCalledWith("b", 5);
  expect((await run("make it 20 minutes")).message).toBe("Timer changed to 20 minutes");
  expect(env.setTimer).toHaveBeenCalledWith("b", 20, "20 minutes");
  const tea = at({ ringing: () => [], timers: () => [{ ...running, label: "Tea" }] });
  expect((await tea.run("5 more minutes")).message).toBe("Added 5 minutes to the tea timer");
  expect((await tea.run("make it 20 minutes")).message).toBe("Tea timer changed to 20 minutes");
  expect((await run("what's the time")).message).toMatch(/^It's \d{1,2}:\d\d [ap]m$/);
  expect((await run("goodnight")).ask?.choices).toEqual(["Sleep timer 30 minutes", "Pause"]);
  expect((await run("set an alarm for 7 am")).message).toBe("Alarm set for 7 am");
  expect(await run("go to 1:05:00")).toMatchObject({ ok: false, message: "This one is only 42:00 long" });
  expect(await run("snooze")).toMatchObject({ ok: false, message: "No timer is ringing." });
});
