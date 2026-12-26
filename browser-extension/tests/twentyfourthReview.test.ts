import { afterEach, expect, it, vi } from "vitest";
import { planAnswer, planMoment, planText } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";
import { isAlarm, SleepTimers } from "../src/background/timers";
import type { TimerInfo } from "../src/protocol";
import { allow_next as next, allow_prev as prev } from "../src/site/snippets.gen.js";

// What the twenty-fourth full review found (PREMIUM_PASS.md, BH)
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
    extendTimer: (id: string, m: number) => timers.extend(id, m),
    setTimer: (id: string, m: number, l: string) => timers.setLeft(id, m, l),
  };
  const executor = new Executor(env as unknown as Env);
  const say = async (words: string) => executor.run((planMoment(words, { ringing: timers.ringing(), rangAgo: timers.rangAgo(), running: timers.running().length > 0 }) ?? planText(words))!);
  return { say, timers, onChange };
}

afterEach(() => vi.unstubAllGlobals());

it("an alarm and a timer with one name are two things", async () => {
  const { say, timers } = await tv([]);
  await say("set a timer for 20 minutes");
  await say("set an alarm for 20 minutes");
  const asked = (await say("cancel the timer")).ask!;
  expect(asked.choices).toContain("Cancel the 20 minutes alarm");
  await say("add 5 minutes to the 20 minute alarm");
  expect(timers.running().map((t) => [isAlarm(t), Math.round((t.ends_at - Date.now() / 1000) / 60)]).sort()).toEqual([[false, 20], [true, 25]]);
  for (const words of ["Cancel the 20 minutes alarm", "cancel the 20 minute alarm", "the 20 minutes alarm"])
    expect(planAnswer(asked.question, asked.choices!, words)!.steps[0]!.args, words).toEqual({ label: "20 minutes", alarm: true });
  const more = (await say("add 5 minutes to the timer")).ask;
  if (more) expect(planAnswer(more.question, more.choices!, "the 20 minutes alarm")!.steps[0]!.args).toMatchObject({ label: "20 minutes", alarm: true });
  await say("cancel the 20 minutes alarm");
  expect(timers.running().map(isAlarm)).toEqual([false]);
});

it("“set an alarm” sets an alarm", async () => {
  const { say } = await tv([]);
  const { question, choices } = (await say("set an alarm")).ask!;
  expect(question).toBe("When should it ring?");
  expect(planAnswer(question, choices!, "20 minutes")!.steps[0]!.args).toMatchObject({ minutes: 20, alarm: true });
  expect(planAnswer(question, choices!, "7 am")!.steps[0]!.args).toMatchObject({ at: "7 am" });
});

it("“previous” on Netflix goes back to the start its own way: a changed video time stops it with an error", () => {
  const touched = vi.fn();
  const video = Object.assign(document.createElement("video"), { getBoundingClientRect: () => ({ width: 900, height: 500 }) as DOMRect });
  Object.defineProperties(video, { duration: { value: 3000 }, paused: { value: false }, readyState: { value: 4 }, currentTime: { get: () => 60, set: touched } });
  document.body.replaceChildren(video);
  const seek = vi.fn();
  const player = { seek, getDuration: () => 3_000_000, getCurrentTime: () => 60_000 };
  const videoPlayer = { getAllPlayerSessionIds: () => ["watch-1"], getVideoPlayerBySessionId: () => player };
  vi.stubGlobal("location", { hostname: "www.netflix.com" });
  vi.stubGlobal("netflix", { appContext: { state: { playerApp: { getAPI: () => ({ videoPlayer }) } } } });
  expect(prev()).toBe(true);
  expect(seek).toHaveBeenCalledWith(0);
  expect(touched).not.toHaveBeenCalled();
  expect(next()).toBe(false);
  vi.stubGlobal("netflix", undefined); // the player changed: still hands off
  expect(prev()).toBe(false);
  expect(touched).not.toHaveBeenCalled();
  vi.stubGlobal("location", { hostname: "videos.example" });
  prev();
  expect(touched).toHaveBeenCalledWith(0);
});
