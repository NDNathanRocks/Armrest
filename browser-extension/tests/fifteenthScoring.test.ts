import { expect, it, vi } from "vitest";
import { planText, whichHalf } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";
import type { TimerInfo } from "../src/protocol";

function tv(timers: TimerInfo[] = []) {
  const started = vi.fn();
  const cancelled = vi.fn(() => true);
  const env = {
    pageAny: vi.fn(async (_ok: unknown, what: string) => (what === "subtitles" ? { ok: true, state: "on" } : null)),
    page: vi.fn(async () => null),
    refresh: () => undefined,
    tab: async () => ({ id: 1, url: "https://www.youtube.com/" }),
    timer: started,
    timers: () => timers,
    ringing: () => [],
    timerSeen: () => false,
    cancelTimer: cancelled,
  };
  const executor = new Executor(env as unknown as Env);
  return { say: async (words: string) => executor.run(planText(words)!), started, cancelled };
}
const timer = (label: string, minutes: number): TimerInfo => ({ timer_id: label, action: "notify", label, ends_at: Date.now() / 1000 + minutes * 60 });

it("an alarm says which half of the day", async () => {
  expect(whichHalf("7:30", new Date(2026, 0, 1, 19, 30))).toBe("7:30 pm");
  expect(whichHalf("7:00", new Date(2026, 0, 2, 7, 0))).toBe("7 am");
  expect(whichHalf("19:30", new Date(2026, 0, 1, 19, 30))).toBe("19:30");
  const { say, started } = tv();
  const done = await say("wake me at 7");
  expect(done.message).toMatch(/^Alarm set for 7 [ap]m$/);
  expect(started.mock.calls[0]![1]).toMatch(/^7 [ap]m$/);
});

it("an alarm is called one, and counted without the seconds", async () => {
  const { say, cancelled } = tv([timer("6:45 pm", 785), timer("Bins", 20)]);
  expect(await say("how long is left")).toMatchObject({ message: expect.stringMatching(/^Bins: (20:00|19:59) left, 6:45 pm alarm in 13 hours 5 minutes$/), detail: "answer" });
  expect((await say("cancel the timer")).ask!.choices).toEqual(expect.arrayContaining(["Cancel the 6:45 pm alarm", "Cancel the Bins timer"]));
  expect(planText("cancel the 6:45 pm alarm")).not.toBeNull();
  await say("cancel the alarm");
  expect(cancelled).toHaveBeenCalledWith("6:45 pm");
});

it("an answer is told, not ticked; the screen is the app's to turn on", async () => {
  const { say } = tv();
  expect(await say("hello")).toMatchObject({ ok: true, detail: "answer" });
  expect((await say("screen on")).ok).toBe(false);
  expect((await say("turn on spanish subtitles")).message).toBe("Subtitles on (Spanish)");
});
