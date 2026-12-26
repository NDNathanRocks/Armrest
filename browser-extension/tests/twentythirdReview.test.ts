import { expect, it, vi } from "vitest";
import { planMoment, planText } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";
import { isAlarm, SleepTimers } from "../src/background/timers";
import type { TimerInfo } from "../src/protocol";

// What the twenty-third full review found (PREMIUM_PASS.md, BF)
const notify = (label: string, alarm = false): TimerInfo => ({ timer_id: label, action: "notify", label, ends_at: Date.now() / 1000 + 600, ...(alarm ? { alarm } : {}) });

async function tv(running: TimerInfo[], ringing: TimerInfo[] = []) {
  const kept = new Map<string, unknown>([["timers.v1", running], ["timers.rung.v1", ringing.map((timer) => ({ timer, at: Date.now() / 1000 }))]]);
  const onChange = vi.fn();
  const timers = new SleepTimers({
    store: { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: unknown) => void kept.set(k, v) } as never,
    pause: async () => true,
    tell: () => true,
    onChange,
    setAlarm: () => undefined,
    clearAlarm: () => undefined,
  });
  await timers.seen(""); // (what was saved is read)
  const env = {
    refresh: () => undefined,
    timer: (...a: Parameters<Env["timer"]>) => timers.start(...a),
    timers: () => timers.running(),
    ringing: () => timers.ringing(),
    timerSeen: (id: string) => timers.seen(id),
    cancelTimer: (...ids: string[]) => timers.cancel(...ids),
    setTimer: (id: string, m: number, l: string) => timers.setLeft(id, m, l),
  };
  const executor = new Executor(env as unknown as Env);
  const say = async (words: string) => executor.run((planMoment(words, { ringing: timers.ringing(), rangAgo: timers.rangAgo(), running: timers.running().length > 0 }) ?? planText(words))!);
  return { say, timers, onChange };
}

it("a reminder is found again by its name", async () => {
  const { say, timers } = await tv([notify("Egg")]);
  await say("remind me about the pasta in 10 minutes");
  expect(timers.running().map((t) => t.label)).toContain("Pasta");
  expect((await say("cancel the pasta timer")).ok).toBe(true);
  expect(timers.running().map((t) => t.label)).toEqual(["Egg"]);
});

it("an alarm by its length, or with another one, is still an alarm", async () => {
  const { say, timers } = await tv([]);
  expect((await say("set an alarm for 20 minutes")).message).toBe("Alarm in 20 minutes");
  expect((await say("how long is left on the alarm")).message).toBe("Alarm in 20 minutes");
  expect((await say("make it 30 minutes")).message).toBe("Alarm changed to 30 minutes");
  expect(timers.running().map(isAlarm)).toEqual([true]);
  expect((await say("cancel the alarm")).ok).toBe(true);
  await say("set a pasta timer for 10 minutes");
  await say("make it 30 minutes");
  expect(timers.running().map(isAlarm)).toEqual([false]);
});
