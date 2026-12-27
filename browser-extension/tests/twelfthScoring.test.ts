import { describe, expect, it, vi } from "vitest";
import { minutesUntil, planAnswer, planText, planWithoutAi, timersCalled } from "../src/agent/fastpath";
import { type Env, Executor } from "../src/background/executor";

const film = { is_playing: true, duration_s: 7200, title: "Dune" };
const at = (url: string, over: Partial<Env> = {}) => {
  const env = {
    open: vi.fn(async () => undefined),
    pageAny: vi.fn(async () => film),
    page: vi.fn(async () => true),
    tab: async () => ({ id: 1, url }),
    refresh: () => undefined,
    ...over,
  };
  return { env, run: (words: string) => new Executor(env as unknown as Env).run((planText(words) ?? planWithoutAi(words))!) };
};

describe("a film", () => {
  it("keeps its tab when an address is opened", async () => {
    const { env, run } = at("https://www.netflix.com/watch/1");
    await run("open bbc.co.uk");
    expect(env.pageAny).toHaveBeenCalledWith(expect.anything(), "media", "pause");
    expect(env.open).toHaveBeenCalledWith("https://bbc.co.uk", { newTab: true });
  });

  it("makes way for the next pick of its own site, and a page without one is left", async () => {
    const same = at("https://www.bbc.co.uk/iplayer/1");
    await same.run("open bbc.co.uk");
    expect(same.env.open).toHaveBeenCalledWith("https://bbc.co.uk", { newTab: false });
    const none = at("https://news.example/", { pageAny: (async () => null) as never });
    await none.run("open bbc.co.uk");
    expect(none.env.open).toHaveBeenCalledWith("https://bbc.co.uk", { newTab: false });
  });
});

it("a timer with a long name is taken by that name", () => {
  const choices = ["Cancel the Take the pizza out of the oven timer", "Cancel the 30 minutes sleep timer", "Cancel all timers"];
  expect(planAnswer("Which timer?", choices, choices[0]!)?.steps[0]?.args).toEqual({ label: "Take the pizza out of the oven" });
  expect(planAnswer("Which timer?", choices, "the second one")?.steps[0]?.args).toEqual({ label: "30 minutes", kind: "sleep" });
  const more = ["Add 5 minutes to the Call mom's doctor timer", "Add 5 minutes to the sleep timer"];
  expect(planAnswer("Which timer?", more, more[0]!)?.steps[0]?.args).toEqual({ minutes: 5, label: "Call mom's doctor" });
});

it("what is searched for is what was said", () => {
  const args = (words: string) => JSON.stringify((planText(words) ?? planWithoutAi(words))?.steps[0]?.args);
  expect(args("show me funny cats")).toContain('"funny cats"');
  expect(args("find me some jazz")).toContain('"jazz"');
  expect(args("play will.i.am")).toContain('"will.i.am"');
});

it("an alarm goes by its time", async () => {
  expect(planAnswer("How long should it run?", [], "at 7")?.steps[0]?.args["at"]).toBe("7:00");
  expect(planAnswer("How long should it run?", [], "7")?.steps[0]?.args["minutes"]).toBe(7);
  expect(planAnswer("Which timer?", ["Cancel the 7 pm timer", "Cancel the 8 pm timer", "Cancel all timers"], "7")?.steps[0]?.args).toEqual({ label: "7 pm" });
  expect([timersCalled(["7 pm", "Pasta"], "7"), timersCalled(["7 pm"], "19:00"), timersCalled(["7 pm", "7 am"], "7"), timersCalled(["7 pm"], "7 am")]).toEqual([[0], [0], [], []]);
});

it("an alarm rings the next time the clock says that", async () => {
  const noon = new Date(2026, 4, 1, 12, 0, 0);
  const until = (clock: string) => minutesUntil(clock, noon);
  expect([until("7 pm"), until("7:30"), until("11:30"), until("13:30"), until("noon"), until("midnight")]).toEqual([420, 450, 690, 90, 1440, 720]);
  expect([until("25:00"), until("13 pm"), until("7:75")]).toEqual([null, null, null]);
  expect(minutesUntil("12:30", new Date(2026, 4, 1, 0, 10))).toBe(20);
  const timer = vi.fn(async () => undefined);
  const { run } = at("https://a.example/", { timer, timers: () => [] } as never);
  expect((await run("set an alarm for 7pm")).message).toBe("Alarm set for 7 pm");
  expect((await run("pause at 11 pm")).message).toBe("Pausing at 11 pm");
  expect(timer).toHaveBeenCalledWith(expect.any(Number), "7 pm", "notify", true);
});
