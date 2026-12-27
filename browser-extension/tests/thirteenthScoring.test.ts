import { expect, it, vi } from "vitest";
import { EXTENSION_CAPABILITIES } from "../src/agent/capabilities";
import { planText } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";

const soon = (seconds: number) => Date.now() / 1000 + seconds;
const rice = { timer_id: "1", action: "notify", label: "Rice", ends_at: 0 };
const at = (over: Record<string, unknown> = {}) => {
  const env = {
    open: vi.fn(async () => undefined),
    pageAny: vi.fn(async () => null),
    page: vi.fn(async () => true),
    tab: async () => ({ id: 1, url: "https://www.netflix.com/watch/1" }),
    timer: vi.fn(async () => undefined),
    timers: () => [],
    refresh: () => undefined,
    ...over,
  };
  return { env, run: (words: string) => new Executor(env as unknown as Env).run(planText(words)!) };
};

it("says how long a timer has left", async () => {
  const { run } = at({ timers: () => [{ ...rice, ends_at: soon(480.5) }, { ...rice, timer_id: "2", action: "pause", label: "30 minutes", ends_at: soon(1800.5) }] });
  expect((await run("how long is left on the rice timer")).message).toBe("Rice: 8:00 left");
  expect((await run("how long is left")).message).toBe("Rice: 8:00, Sleep: 30:00 left");
  expect(await run("how long is left on the tea timer")).toMatchObject({ ok: false, message: "There is no tea timer." });
});

it("does not cover a film with the answer to a question", async () => {
  const { env, run } = at({ pageAny: vi.fn(async () => ({ is_playing: true, duration_s: 7200, position_s: 3600, title: "Dune" })) });
  expect(await run("how tall is the eiffel tower")).toMatchObject({ ok: false, suggest: { text: "search the web for how tall is the eiffel tower" } });
  expect(env.open).not.toHaveBeenCalled();
  await run("search the web for eiffel tower");
  expect(env.open).toHaveBeenCalled();
  expect((await run("how much time is left")).message).toBe("1:00:00 left of what's playing");
});

it("brings a timer back under its own name", async () => {
  const { env, run } = at();
  expect((await run("bring back the timer with 300 seconds: Rice")).message).toBe("The rice timer is back");
  expect(env.timer).toHaveBeenCalledWith(5, "Rice", "notify", false);
  expect((await run("bring back the sleep timer with 300 seconds: 30 minutes")).message).toBe("The sleep timer is back");
  expect(EXTENSION_CAPABILITIES).toContain("timer_back");
});

it("a thank you is no title", async () => {
  expect((await at().run("thanks")).message).toBe("You're welcome.");
  expect(planText("play it slower")?.steps[0]?.op).toBe("speed");
  expect(planText("set a timer for the pasta for 12 minutes")?.steps[0]?.args["label"]).toBe("Pasta");
});

it("a page that extensions may not look into has nothing playing", async () => {
  const { env, run } = at({ pageAny: vi.fn(async () => { throw new Error("Open a web page on the TV first"); }) });
  expect((await run("how tall is the eiffel tower")).ok).toBe(true);
  expect(env.open).toHaveBeenCalled();
  expect((await run("how long is left")).message).toBe("There is no timer running.");
});

it("all alarms are not all timers", async () => {
  const cancelTimer = vi.fn(async () => true);
  const { run } = at({ cancelTimer, ringing: () => [], timers: () => [rice, { ...rice, timer_id: "2", label: "7 pm" }, { ...rice, timer_id: "3", label: "8 pm" }] });
  await run("cancel all alarms");
  expect(cancelTimer.mock.calls.flat().sort()).toEqual(["2", "3"]);
});
