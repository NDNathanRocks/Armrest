import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PairCodes, codeHash } from "../src/background/pairCodes";
import { AgentService, type ServiceDeps } from "../src/background/service";
import { MAX_HELD, TYPING_WAIT_MS, TypingOrder } from "../src/background/typingOrder";
import { type Envelope, envelope } from "../src/protocol";

describe("typing order", () => {
  it("holds what arrives early until what was typed before it is there", () => {
    const line = new TypingOrder<string>();
    expect(line.arrive("a", 0, "w")).toEqual(["w"]);
    expect(line.arrive("a", 2, "r")).toEqual([]);
    expect(line.arrive("a", 1, "o")).toEqual(["o", "r"]);
    expect(line.waiting).toBe(false);
  });

  it("goes on without a lost key, starts over with a new connection, and is bounded", () => {
    const line = new TypingOrder<number>();
    line.arrive("a", 1, 1);
    expect(line.giveUp()).toEqual([1]);
    expect(line.arrive("a", 0, 0)).toEqual([0]); // late is better than lost
    line.arrive("a", 9, 9);
    expect(line.arrive("b", 0, 100)).toEqual([9, 100]);
    let typed: number[] = [];
    for (let n = 2; n <= MAX_HELD + 2; n++) typed = typed.concat(line.arrive("b", n, n));
    expect(typed).toHaveLength(MAX_HELD + 1);
  });
});

describe("typing through the extension", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function rig() {
    const typed: string[] = [];
    const published: Envelope[] = [];
    const roles: Record<string, "owner" | "guest"> = {};
    const s = new AgentService({
      roomId: () => "r1",
      role: (id: string) => roles[id] ?? "owner",
      licence: { allows: () => true, refusal: () => "" },
      input: {
        enabled: async () => true,
        pointer: async () => undefined,
        key: async (name: string) => typed.push(`<${name}>`) > 0,
        text: async (t: string) => void typed.push(t),
      },
      publish: (m: Envelope) => published.push(m),
    } as unknown as ServiceDeps);
    return { s, typed, published, roles };
  }
  const text = (t: string, seq: number) => envelope("input.text", "r1", { text: t, run: "x", seq });
  const key = (k: string, seq: number) => envelope("input.key", "r1", { key: k, mods: [], run: "x", seq });

  it("types a correction that arrived backwards the right way round", async () => {
    const { s, typed } = rig();
    await s.handle(text("wp", 0), "dev-1");
    await s.handle(text("ord", 2), "dev-1");
    expect(typed).toEqual(["wp"]);
    await s.handle(key("backspace", 1), "dev-1");
    expect(typed).toEqual(["wp", "<backspace>", "ord"]);
  });

  it("types the rest when a key was lost, and says why not to that phone only", async () => {
    const { s, typed, published, roles } = rig();
    await s.handle(text("b", 1), "dev-1");
    await vi.advanceTimersByTimeAsync(TYPING_WAIT_MS + 1);
    expect(typed).toEqual(["b"]);
    await s.handle(text("d", 3), "dev-1");
    roles["dev-1"] = "guest";
    await vi.advanceTimersByTimeAsync(TYPING_WAIT_MS + 1);
    expect(typed).toEqual(["b"]);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ type: "error", to: "dev-1", payload: { code: "guest" } });
  });

  it("answers an error to the phone that asked only", async () => {
    const { s, roles } = rig();
    roles["dev-2"] = "guest";
    const [err] = await s.handle(envelope("input.key", "r1", { key: "a", mods: [] }), "dev-2");
    expect(err).toMatchObject({ type: "error", to: "dev-2" });
  });
});

describe("a pairing code after the room was deleted", () => {
  it("is never shown or announced again", async () => {
    const letters = ["K7QM4XPA", "BBBBCCCC"];
    const codes = new PairCodes(() => 1000, () => letters.shift()!);
    codes.confirm((await codes.fresh()).hash);
    expect(await codes.shown()).toBe("K7QM-4XPA");
    codes.forget();
    const told: string[] = [];
    codes.onNew = (hash) => told.push(hash);
    codes.announce();
    expect(await codes.shown()).toBeNull();
    expect(told).toEqual([await codeHash("BBBBCCCC")]);
  });
});
