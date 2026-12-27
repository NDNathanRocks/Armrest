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

it("a reminder to go to sleep is no sleep timer (BI1)", async () => {
  const { say, timers } = await tv([]);
  await say("set a sleep timer for 1 hour");
  await say("remind me to go to sleep in 30 minutes");
  const minutes = () => Object.fromEntries(timers.running().map((t) => [t.action, Math.round((t.ends_at - Date.now() / 1000) / 60)]));
  await say("add 5 minutes to the go to sleep timer");
  expect(minutes()).toEqual({ pause: 60, notify: 35 });
  await say("make the go to sleep timer 10 minutes");
  expect(minutes()).toEqual({ pause: 60, notify: 10 });
  await say("make the 1 hour sleep timer 20 minutes");
  expect(minutes()).toEqual({ pause: 20, notify: 10 });
  await say("cancel the go to sleep timer");
  expect(minutes()).toEqual({ pause: 20 });
  await say("remind me to go to sleep at 11 pm");
  const { question, choices } = (await say("cancel the timer")).ask!;
  expect(planAnswer(question, choices!, "Cancel the Go to sleep alarm")!.steps[0]!.args).toEqual({ label: "Go to sleep", alarm: true });
  expect((await say("cancel the 7 am alarm")).message).toBe("There is no 7 am alarm.");
});

it("a bare number says when the alarm rings (BI2)", async () => {
  const { say } = await tv([]);
  const { question, choices } = (await say("set an alarm")).ask!;
  const args = (words: string) => planAnswer(question, choices!, words)!.steps[0]!.args;
  for (const [words, minutes] of [["30", 30], ["thirty", 30], ["10", 10]] as const) expect(args(words), words).toMatchObject({ minutes, alarm: true });
  for (const [words, at] of [["7", "7:00"], ["at 10", "10:00"]] as const) expect(args(words), words).toMatchObject({ at });
});

it("the answer names the timer that changed (BK5, BK6)", async () => {
  const { say } = await tv([]);
  await say("remind me to go to sleep in 20 minutes");
  expect((await say("add 5 minutes to the go to sleep timer")).message).toBe("Added 5 minutes to the go to sleep timer");
  expect((await say("make the go to sleep timer 30 minutes")).message).toBe("Go to sleep timer changed to 30 minutes");
  await say("sleep timer 45 minutes");
  await say("sleep timer 90 minutes");
  expect((await say("add 5 minutes to the 45 minutes sleep timer")).message).toBe("Added 5 minutes to the 45 minutes sleep timer");
  expect((await say("how long is left on the 90 minutes sleep timer")).ok).toBe(true);
});

it("“in 5” is no hour of the day (BK7)", async () => {
  const { say } = await tv([]);
  const { question, choices } = (await say("set an alarm")).ask!;
  expect(planAnswer(question, choices!, "in 5")!.steps[0]!.args).toMatchObject({ minutes: 5, alarm: true });
});
