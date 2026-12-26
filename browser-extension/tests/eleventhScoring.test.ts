import { describe, expect, it, vi } from "vitest";
import { planText } from "../src/agent/fastpath";
import { type Env, Executor, searchOffer } from "../src/background/executor";
import { AgentService, type ServiceDeps } from "../src/background/service";
import { SleepTimers } from "../src/background/timers";
import { envelope, type Envelope } from "../src/protocol";

const running = [
  { timer_id: "p", label: "Pasta", ends_at: 1000, action: "notify" as const },
  { timer_id: "s", label: "30 minutes", ends_at: 500, action: "pause" as const },
];
const run = (words: string, over: Partial<Env>) => new Executor(over as Env).run(planText(words)!);

describe("more time for a timer", () => {
  it("asks which, adds to the one that is meant, and says so", async () => {
    const extendTimer = vi.fn(async () => true);
    const env = { timers: () => running, extendTimer, refresh: () => undefined };
    const which = await run("add 5 minutes to the timer", env);
    expect(which.ask?.choices).toEqual(["Add 5 minutes to the Pasta timer", "Add 5 minutes to the sleep timer"]);
    expect(extendTimer).not.toHaveBeenCalled();
    expect((await run(which.ask!.choices![1]!, env)).message).toBe("Added 5 minutes to the sleep timer");
    expect(extendTimer).toHaveBeenCalledWith("s", 5);
    expect((await run("add 5 minutes to the timer", { ...env, timers: () => [] })).message).toBe("There is no timer running.");
    expect((await run("add 5 minutes to the pasta timer", { ...env, extendTimer: async () => false })).message).toMatch(/24 hours/);
  });

  it("moves its alarm, and never past a day", async () => {
    const saved: Record<string, unknown> = {};
    const setAlarm = vi.fn(async (_name: string, _when: number) => undefined);
    const timers = new SleepTimers({
      store: { get: async (k: string) => saved[k], set: async (k: string, v: unknown) => void (saved[k] = v) },
      setAlarm,
      clearAlarm: async () => undefined,
      now: () => 1_000_000,
      onFire: async () => undefined,
      onChange: () => undefined,
    } as never);
    await timers.start(10, "Pasta", "notify");
    const [first] = timers.running();
    expect(await timers.extend(first!.timer_id, 5)).toBe(true);
    const [longer] = timers.running();
    expect(longer!.timer_id).toBe(first!.timer_id);
    expect(longer!.ends_at - first!.ends_at).toBe(300);
    expect(setAlarm.mock.lastCall![1]).toBe(longer!.ends_at * 1000);
    expect(await timers.extend(first!.timer_id, 24 * 60)).toBe(false);
    expect(await timers.extend("gone", 5)).toBe(false);
  });
});

it("what is not understood can be searched for", () => {
  expect(searchOffer("Play the one with the talking raccoon")).toEqual({
    label: "Search YouTube for “the one with the talking racc…”",
    text: "search youtube for the one with the talking raccoon",
  });
  expect(searchOffer("x")).toBeUndefined();
});

it("a guest is told whom to ask, and an emoji family is a name", async () => {
  const setName = vi.fn(async (_id: string, name: string) => name);
  const deps = {
    roomId: () => "r1",
    executor: { run: vi.fn() } as unknown as Executor,
    role: () => "guest",
    ownerName: () => "Ann",
    setName,
    licence: { allows: () => true, refusal: () => "" },
    onlineDevices: () => [{ device_id: "g", name: "Pixel", online: true, last_seen: 1 }],
    unicast: () => true,
    publish: () => undefined,
  } as unknown as ServiceDeps;
  const service = new AgentService(deps);
  const button = (action: string, args = {}) => envelope("cmd.button", "r1", { command_id: "c", idempotency_key: Math.random().toString(), action, args } as never) as Envelope;
  const said = await service.handle(button("show_qr"), "g");
  expect(JSON.stringify(said)).toContain("Guests can't do that. Ask Ann.");
  await service.handle(button("set_name", { name: "Ann 👨‍👩‍👧" }), "g");
  expect(setName).toHaveBeenCalledWith("g", "Ann 👨‍👩‍👧");
  await service.handle(button("set_name", { name: "a\u202eb" }), "g");
  expect(setName).toHaveBeenCalledTimes(1);
});
