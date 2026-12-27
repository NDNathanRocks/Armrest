import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Env, Executor, matchText, pickItem } from "../src/background/executor";
import { KEEPALIVE_MS, RelayConnection, backoffDelay, fitFrame } from "../src/background/relay";
import { AgentService, COMMAND_LIMIT_MS, type ServiceDeps, describeFailure } from "../src/background/service";
import type { Plan } from "../src/agent/fastpath";
import { splitRemoved } from "../src/background/roles";
import { savePage } from "../src/background/savedPages";
import { type Envelope, envelope } from "../src/protocol";

// ----------------------------------------------------------------------------- the relay client
class FakeSocket {
  static last: FakeSocket;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(
    public url: string,
    public protocols: string[],
  ) {
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

describe("the relay connection", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", { OPEN: 1 });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function make() {
    const got: Envelope[] = [];
    const relay = new RelayConnection({
      url: "wss://relay.test/prod",
      credentials: async () => ({ roomId: "room-abcdef12", pcKey: "KEY", secretHash: "f".repeat(64) }),
      onMessage: (m) => got.push(m),
      onOpen: (send) => send(envelope("state.snapshot", "room-abcdef12", {})),
      socket: (url, protocols) => new FakeSocket(url, protocols) as unknown as WebSocket,
      rng: () => 1,
    });
    return { relay, got };
  }

  it("logs in with subprotocols (never the URL), says hello and sends its state", async () => {
    const { relay } = make();
    relay.start();
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeSocket.last;
    expect(ws.url).toBe("wss://relay.test/prod?room=room-abcdef12&role=pc");
    expect(ws.protocols).toEqual(["armrest.v1", "k.KEY", `h.${"f".repeat(64)}`]);
    ws.open();
    expect(ws.sent.map((s) => JSON.parse(s).type)).toEqual(["state.sync", "state.snapshot"]);
    expect(JSON.parse(ws.sent[0]!).payload).toEqual({ relay_info: true });
  });

  it("keeps the worker alive: a free keepalive on a new relay, a ping on an old one", async () => {
    const { relay } = make();
    relay.start();
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeSocket.last;
    ws.open();
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
    expect(JSON.parse(ws.sent.at(-1)!).type).toBe("ping");
    ws.receive(envelope("relay.info", "r", { features: ["unicast", "keepalive"] }));
    expect(relay.features.has("unicast")).toBe(true);
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
    expect(ws.sent.at(-1)).toBe('{"type":"keepalive"}');
    expect(KEEPALIVE_MS).toBeLessThan(30_000); // Chrome stops an idle worker at 30 s
  });

  it("reconnects with jittered backoff after a drop", async () => {
    const { relay } = make();
    relay.start();
    await vi.advanceTimersByTimeAsync(0);
    const first = FakeSocket.last;
    first.open();
    first.close();
    expect(relay.status).toBe("down");
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.last).not.toBe(first);
    expect(backoffDelay(10, () => 1)).toBe(60);
    expect(backoffDelay(0, () => 0)).toBe(0.5);
  });
});

// ----------------------------------------------------------------------------- the service
function deps(over: Partial<ServiceDeps> = {}) {
  const published: Envelope[] = [];
  const run = vi.fn(async () => ({ ok: true, message: "Paused" }));
  const d: ServiceDeps = {
    roomId: () => "r1",
    executor: { run } as unknown as Executor,
    bells: () => ({ ringing: [], rangAgo: Infinity, running: false }),
    role: (id) => (id === "guest" ? "guest" : "owner"),
    setRole: vi.fn(async () => undefined),
    setName: vi.fn(async (_id: string, name: string) => name),
    removePhone: vi.fn(async () => undefined),
    licence: { allows: () => true, refusal: () => "Trial ended" },
    buy: async () => "The Armrest website is open on the TV.",
    inviteCode: async () => ["K7QM4XPA", 540],
    unicast: () => true,
    onlineDevices: () => [],
    input: { enabled: async () => true, pointer: vi.fn(async () => undefined), key: vi.fn(async () => true), text: vi.fn(async () => undefined) },
    slider: vi.fn(async () => ({ ok: true, message: "" })),
    tab: vi.fn(async () => ({ ok: true, message: "" })),
    shared: { share: vi.fn(async () => ({ ok: true, message: "Shared 1 button with every phone here" })), remove: vi.fn(async () => ({ ok: true, message: "Removed from this TV" })) },
    snapshot: () => ({ rev: 3 }),
    publish: (m) => published.push(m),
    ...over,
  };
  return { d, published, run };
}
const button = (action: string, args = {}) => envelope("cmd.button", "r1", { command_id: "c1", idempotency_key: "k", action, args });
const text = (t: string) => envelope("cmd.text", "r1", { command_id: "c2", idempotency_key: "k2", text: t });

describe("answering phones", () => {
  it("acks a button at once, then every phone sees the result", async () => {
    const { d, published, run } = deps();
    const s = new AgentService(d);
    const replies = await s.handle(button("play_pause"), "dev-1");
    expect(replies.map((r) => [r.type, r.payload])).toEqual([["cmd.ack", { command_id: "c1", status: "accepted" }]]);
    await vi.waitFor(() => expect(published).toHaveLength(1));
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ steps: [expect.objectContaining({ op: "media_key" })] }), "dev-1", expect.any(AbortSignal));
    expect(published[0]!.payload).toMatchObject({ command_id: "c1", ok: true, message: "Paused" });
    expect(published[0]!.to).toBeUndefined();
  });

  it("shows or closes a tab from the phone's tab list at once, and refuses a made-up id", async () => {
    const { d, published } = deps();
    const s = new AgentService(d);
    expect(await s.handle(button("tab_activate", { tab_id: "42" }), "dev-1")).toEqual([]);
    expect(d.tab).toHaveBeenCalledWith("tab_activate", 42);
    expect(published.at(-1)!.payload).toMatchObject({ command_id: "c1", ok: true });
    await s.handle(button("tab_close", { tab_id: "7" }), "dev-1");
    expect(d.tab).toHaveBeenLastCalledWith("tab_close", 7);
    const bad = await s.handle(button("tab_activate", { tab_id: "javascript:x" }), "dev-1");
    expect(bad[0]!.payload).toMatchObject({ code: "bad_message" });
  });

  it("shares buttons with the TV's gallery for owners only", async () => {
    const { d, published } = deps();
    const s = new AgentService(d);
    const buttons = JSON.stringify([{ label: "Reopen", kind: "key", key: "t", mods: ["ctrl", "shift"] }]);
    expect(await s.handle(button("buttons_share", { buttons }), "dev-1")).toEqual([]);
    expect(d.shared.share).toHaveBeenCalledWith([{ label: "Reopen", kind: "key", key: "t", mods: ["ctrl", "shift"] }], "dev-1");
    expect(published.at(-1)!.payload).toMatchObject({ ok: true });
    await s.handle(button("button_unshare", { button_id: "sb_ab12cd" }), "dev-1");
    expect(d.shared.remove).toHaveBeenCalledWith("sb_ab12cd");
    // a guest can't slip a button onto the others' phones, or take one away
    expect((await s.handle(button("buttons_share", { buttons }), "guest"))[0]!.payload).toMatchObject({ code: "guest" });
    expect((await s.handle(button("button_unshare", { button_id: "sb_ab12cd" }), "guest"))[0]!.payload).toMatchObject({ code: "guest" });
    const bad = await s.handle(button("buttons_share", { buttons: "[{\"kind\":\"key\",\"key\":\"win\"}]" }), "dev-1");
    expect(bad[0]!.payload).toMatchObject({ code: "bad_message" });
    expect(d.shared.share).toHaveBeenCalledTimes(1);
  });

  it("says plainly when a phrase needs the desktop app", async () => {
    const { d } = deps();
    const replies = await new AgentService(d).handle(text("what's the best film to watch with kids tonight on this"), "dev-1");
    expect(replies[1]!.payload).toMatchObject({ ok: false, detail: "needs_app" });
    expect(String((replies[1]!.payload as { message: string }).message)).toMatch(/Armrest app/);
  });

  it("takes the next words of the phone that was asked as its answer, and only of that phone", async () => {
    const run = vi.fn(async (plan: Plan) =>
      plan.steps[0]!.op === "ask"
        ? { ok: true, message: "?", ask: { question: String(plan.steps[0]!.args["question"]), choices: [] } }
        : { ok: true, message: "Done" },
    );
    const { d, published } = deps({ executor: { run } as unknown as ServiceDeps["executor"] });
    const s = new AgentService(d);
    const say = async (words: string, from = "dev-1") => {
      const before = published.length;
      await s.handle(text(words), from);
      await vi.waitFor(() => expect(published.length).toBe(before + 1));
      return (run.mock.lastCall![0] as Plan).steps[0];
    };
    await say("set a sleep timer");
    expect(await say("45 minutes", "dev-2")).toMatchObject({ args: { action: "notify" } });
    expect(await say("45 minutes")).toMatchObject({ op: "timer_start", args: { minutes: 45, action: "pause" } });
    expect(await say("45 minutes")).toMatchObject({ args: { action: "notify" } }); // answered: a plain timer again
    await say("volume 400 and pause");
    expect(await say("35")).toMatchObject({ op: "volume_set", args: { level: 35 } });
  });

  it("refuses a guest the keyboard and settings, but not media", async () => {
    const { d } = deps();
    const s = new AgentService(d);
    expect((await s.handle(envelope("input.key", "r1", { key: "a", mods: [] }), "guest"))[0]!.payload).toMatchObject({ code: "guest" });
    expect((await s.handle(text("press f11"), "guest"))[0]!.payload).toMatchObject({ code: "guest" });
    expect((await s.handle(button("mute"), "guest"))[0]!.type).toBe("cmd.ack");
  });

  it("an expired trial refuses commands but Buy still works", async () => {
    const { d } = deps({ licence: { allows: () => false, refusal: () => "Trial ended" } });
    const s = new AgentService(d);
    expect((await s.handle(button("mute"), "dev-1"))[0]!.payload).toMatchObject({ code: "trial_ended" });
    expect((await s.handle(button("buy"), "dev-1"))[0]!.payload).toMatchObject({ ok: true });
  });

  it("invites go to the owner that asked only, and never to a guest", async () => {
    const { d } = deps();
    const s = new AgentService(d);
    const [reply] = await s.handle(button("invite"), "dev-owner");
    expect(reply!.to).toBe("dev-owner");
    expect(reply!.payload).toMatchObject({ ok: true, invite: { code: "K7QM4XPA", expires_s: 540 } });
    expect((await s.handle(button("invite"), "guest"))[0]!.payload).toMatchObject({ code: "guest" });
    const old = deps({ unicast: () => false, onlineDevices: () => [{ device_id: "guest", name: "G", online: true, last_seen: 0 }] });
    expect((await new AgentService(old.d).handle(button("invite"), "dev-owner"))[0]!.payload).toMatchObject({ code: "guest_present" });
  });

  it("sliders skip the queue; recorded voice points to the phone keyboard's mic", async () => {
    const { d } = deps();
    const s = new AgentService(d);
    expect(await s.handle(button("volume_set", { level: 30 }), "dev-1")).toEqual([]);
    expect(d.slider).toHaveBeenCalledWith("volume_set", 30);
    const audio = await s.handle(envelope("audio.begin", "r1", { command_id: "a", idempotency_key: "k", mime: "audio/webm" }), "dev-1");
    expect(audio[0]!.payload).toMatchObject({ code: "needs_app" });
  });

  it("touchpad input needs Typing and clicks turned on", async () => {
    const { d } = deps({ input: { enabled: async () => false, pointer: vi.fn(), key: vi.fn(), text: vi.fn() } });
    const r = await new AgentService(d).handle(envelope("input.pointer", "r1", { dx: 3, dy: 0 }), "dev-1");
    expect(r[0]!.payload).toMatchObject({ code: "input_disabled" });
  });

  it("explains errors in words a person can act on", () => {
    expect(describeFailure(Object.assign(new Error("x"), { reason: "no_access" })).message).toMatch(/Allow/);
    expect(describeFailure(new Error("Cannot access contents of url")).detail).toBe("no_access");
  });
});

// ----------------------------------------------------------------------------- the executor
function fakeEnv(over: Partial<Env> = {}): Env & { opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    page: vi.fn(async (name: string) => {
      if (name === "items") return [];
      if (name === "playFirstResult") return true;
      if (name === "fill") return true;
      if (name === "pageSearch") return { ok: false };
      return null;
    }) as unknown as Env["page"],
    pageAny: vi.fn(async (_useful: unknown, name: string) => {
      if (name === "media") return { ok: true, playing: false };
      if (name === "volume") return { volume: 40, muted: false };
      if (name === "seek") return true;
      if (name === "subtitles") return { ok: true, state: "on" };
      return null;
    }) as unknown as Env["pageAny"],
    netflixSeek: vi.fn(async () => true),
    track: vi.fn(async () => true),
    tab: async () => ({ id: 1, url: "https://www.youtube.com/watch?v=x", title: "Lofi" }),
    open: vi.fn(async (url: string) => {
      opened.push(url);
    }),
    nav: vi.fn(async () => true),
    windowFullscreen: vi.fn(async () => undefined),
    waitForLoad: async () => undefined,
    key: vi.fn(async () => true),
    inputAllowed: async () => false,
    bookmarks: { list: () => [], add: async (b) => ({ id: "b1", ...b }), remove: async () => undefined },
    timer: vi.fn(async () => undefined),
    timers: () => [],
    cancelTimer: vi.fn(async () => true),
    extendTimer: vi.fn(async () => true),
    setTimer: vi.fn(async () => undefined),
    ringing: () => [],
    timerSeen: vi.fn(async () => undefined),
    qr: vi.fn(async () => undefined),
    refresh: () => undefined,
    ...over,
  };
}

describe("running plans in the browser", () => {
  it("plays YouTube searches and opens the streaming apps", async () => {
    const env = fakeEnv();
    const ex = new Executor(env);
    const { planText } = await import("../src/agent/fastpath");
    expect(await ex.run(planText("play lofi beats on youtube")!)).toEqual({ ok: true, message: "Playing lofi beats" });
    expect(env.opened[0]).toBe("https://www.youtube.com/results?search_query=lofi%20beats");
    expect((await ex.run(planText("open netflix")!)).message).toBe("Opening netflix.com");
  });

  it("media, volume, subtitles and seeking", async () => {
    const ex = new Executor(fakeEnv());
    const { planButton, planText } = await import("../src/agent/fastpath");
    expect((await ex.run(planButton("play_pause"))).message).toBe("Paused");
    expect((await ex.run(planText("volume 40")!)).message).toBe("Volume 40%");
    expect((await ex.run(planText("spanish subtitles")!)).message).toBe("Subtitles on (Spanish)");
    expect((await ex.run(planText("skip ahead 2 minutes")!)).message).toBe("Skipped ahead 2 minutes");
  });

  it("half a command gets a question back, and says what a timer was set to", async () => {
    const running = ["Pasta", "10 minutes"].map((label, i) => ({ timer_id: `t${i}`, label, ends_at: 1, action: "notify" as const }));
    const env = fakeEnv({ timers: () => running });
    const ex = new Executor(env);
    const { planText } = await import("../src/agent/fastpath");
    expect((await ex.run(planText("timer")!)).ask?.choices).toContain("Timer 10 minutes");
    expect(await ex.run(planText("volume 400")!)).toMatchObject({ ok: true, ask: { question: "The volume goes from 0 to 100. How loud?" } });
    expect((await ex.run(planText("sleep timer 90 minutes")!)).message).toBe("Pausing in 1 hour 30 minutes");
    expect((await ex.run(planText("set a pasta timer for 1 minute")!)).message).toBe("Pasta timer set for 1 minute");
    const which = await ex.run(planText("cancel the timer")!);
    expect(which.ask).toEqual({ question: "Which timer?", choices: ["Cancel the Pasta timer", "Cancel the 10 minutes timer", "Cancel all timers"] });
    expect(env.cancelTimer).not.toHaveBeenCalled();
    await ex.run(planText(which.ask!.choices![1]!)!);
    expect(env.cancelTimer).toHaveBeenLastCalledWith("t1");
    // "the sleep timer" is none of these, and no timer runs for no time or for weeks
    expect(await ex.run(planText("cancel the sleep timer")!)).toMatchObject({ ok: false, message: "There is no sleep timer." });
    expect(env.cancelTimer).toHaveBeenCalledTimes(1);
    vi.mocked(env.timer).mockClear();
    expect(await ex.run(planText("timer 999 hours")!)).toMatchObject({ ok: false, message: "Timers can run for up to 24 hours" });
    expect(await ex.run(planText("timer 0")!)).toMatchObject({ ok: false, message: "A timer needs some time to run." });
    expect(env.timer).not.toHaveBeenCalled();
    expect((await ex.run(planText("cancel the egg timer")!)).message).toBe("There is no egg timer.");
    await ex.run(planText(which.ask!.choices![2]!)!);
    expect(vi.mocked(env.cancelTimer).mock.calls.slice(1)).toEqual([["t0", "t1"]]); // (in one go: one Undo)
  });

  it("asks which timer before it does the rest, and takes any way of saying its length", async () => {
    const running = [
      { timer_id: "s", label: "30 minutes", ends_at: 1, action: "pause" as const },
      { timer_id: "n", label: "30 minutes", ends_at: 2, action: "notify" as const },
      { timer_id: "h", label: "60 minutes", ends_at: 3, action: "notify" as const },
    ];
    const env = fakeEnv({ timers: () => running });
    const ex = new Executor(env);
    const { planAnswer, planText } = await import("../src/agent/fastpath");
    for (const words of ["cancel the timer and set a timer for 5 minutes", "pause and cancel the timer"]) {
      const { ask } = await ex.run(planText(words)!);
      expect(ask?.choices).toEqual(["Cancel the sleep timer", "Cancel the 30 minutes timer", "Cancel the 60 minutes timer", "Cancel all timers"]);
    }
    expect(env.timer).not.toHaveBeenCalled();
    expect(env.cancelTimer).not.toHaveBeenCalled();
    const choices = ["Cancel the sleep timer", "Cancel the 30 minutes timer", "Cancel the 60 minutes timer", "Cancel all timers"];
    for (const [said, id] of [["30 minute", "n"], ["the thirty minute one", "n"], ["the 1 hour one", "h"], ["the first one", "s"], ["last", "h"], ["the sleep one", "s"]] as const) {
      await ex.run(planAnswer("Which timer?", choices, said)!);
      expect(env.cancelTimer).toHaveBeenLastCalledWith(id);
    }
    expect((await ex.run(planAnswer("Which timer?", choices, "45 minutes")!)).message).toBe("There is no 45 minutes timer.");
    expect(env.timer).not.toHaveBeenCalled();
  });

  it("opening a site never costs anyone the film they are in", async () => {
    const { planText } = await import("../src/agent/fastpath");
    const openWith = async (film: object | null) => {
      const pageAny = vi.fn(async (useful: (x: never) => boolean, name: string) => (name === "snapshot" ? (film && useful(film as never) ? film : null) : { ok: true, playing: false }));
      const env = fakeEnv({ pageAny: pageAny as unknown as Env["pageAny"] });
      await new Executor(env).run(planText("open netflix")!);
      return { how: vi.mocked(env.open).mock.calls[0]![1], paused: pageAny.mock.calls.some((c) => c[1] === "media") };
    };
    expect(await openWith({ is_playing: true, duration_s: 6000 })).toEqual({ how: { site: true, newTab: true }, paused: true });
    expect(await openWith({ is_playing: false, duration_s: 6000 })).toEqual({ how: { site: true, newTab: true }, paused: false }); // paused: it keeps its place
    expect(await openWith({ is_playing: null, duration_s: 0 })).toEqual({ how: { site: true, newTab: false }, paused: false });
  });

  it("opens a site from the QR page, where Armrest can reach nothing", async () => {
    const { planText } = await import("../src/agent/fastpath");
    const env = fakeEnv({ pageAny: vi.fn(async () => Promise.reject(new Error("restricted"))) as unknown as Env["pageAny"] });
    for (const words of ["open netflix", "open netflix in a new tab", "open youtube"]) expect((await new Executor(env).run(planText(words)!)).ok).toBe(true);
    expect(env.open).toHaveBeenCalledTimes(3);
  });

  it("a search on a site starts from its front page, never in a film that is open there", async () => {
    const { planText } = await import("../src/agent/fastpath");
    const env = fakeEnv();
    await new Executor(env).run(planText("search netflix for dune")!);
    expect(vi.mocked(env.open).mock.calls[0]![1]).toEqual({ site: false, newTab: false });
  });

  it("the search waits for the site it was meant for, and for its search box", async () => {
    vi.useFakeTimers();
    try {
      const { planText } = await import("../src/agent/fastpath");
      const did: string[] = [];
      let looks = 0;
      const env = fakeEnv({
        pageAny: vi.fn(async () => null) as unknown as Env["pageAny"],
        open: vi.fn(async () => void did.push("open")),
        waitForLoad: vi.fn(async () => void did.push("loaded")),
        page: vi.fn(async (name: string) => (did.push(name), { ok: ++looks === 3 })) as unknown as Env["page"],
        tab: async () => ({ id: 1, url: did.includes("loaded") ? "https://www.netflix.com/" : "https://www.youtube.com/watch?v=1", title: "" }) as never,
      });
      const run = new Executor(env).run(planText("search netflix for dune")!);
      await vi.advanceTimersByTimeAsync(5000);
      expect((await run).message).toBe("Searching for dune");
      expect(did).toEqual(["open", "loaded", "pageSearch", "pageSearch", "pageSearch"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("music that plays on a site's front page plays on when the site is asked for again", async () => {
    const { planText } = await import("../src/agent/fastpath");
    const pageAny = vi.fn(async (_: unknown, name: string) => (name === "snapshot" ? { is_playing: true, duration_s: 200 } : { ok: true }));
    const env = fakeEnv({ pageAny: pageAny as unknown as Env["pageAny"], tab: async () => ({ id: 1, url: "https://www.netflix.com/browse", title: "Netflix" }) as never });
    expect((await new Executor(env).run(planText("open netflix")!)).ok).toBe(true);
    expect(env.open).not.toHaveBeenCalled();
    expect(pageAny.mock.calls.some((c) => c[1] === "media")).toBe(false);
  });

  it("says what is playing", async () => {
    const { planText } = await import("../src/agent/fastpath");
    const plan = planText("what's playing?")!;
    expect((await new Executor(fakeEnv()).run(plan)).message).toBe("Nothing is playing right now");
    const pageAny = (async () => ({ is_playing: true, title: "Lofi beats" })) as unknown as Env["pageAny"];
    expect((await new Executor(fakeEnv({ pageAny })).run(plan)).message).toBe("Playing now: Lofi beats");
  });

  it("whole-computer requests point to the app instead of failing silently", async () => {
    const ex = new Executor(fakeEnv());
    const { planText } = await import("../src/agent/fastpath");
    const out = await ex.run(planText("shut down the computer")!);
    expect(out).toMatchObject({ ok: false, detail: "needs_app" });
    expect(out.message).toMatch(/Get the Armrest app for full control/);
  });

  it("a page without a search box offers YouTube in a new tab", async () => {
    const env = fakeEnv({ tab: async () => ({ id: 1, url: "https://example.com/", title: "x" }) });
    const out = await new Executor(env).run((await import("../src/agent/fastpath")).planText("search cats")!);
    expect(out.suggest).toEqual({ label: "Search YouTube in a new tab", text: "search cats on youtube in a new tab" });
  });

  it("finds things on the page by what they say, and episodes by number", () => {
    const items = [
      { index: 0, text: "Home", group: "", onscreen: true },
      { index: 1, text: "Season 1", group: "", onscreen: true },
      { index: 2, text: "Episode 4: The Long Night", group: "", onscreen: true },
      { index: 3, text: "Cats compilation", group: "result", onscreen: true },
      { index: 4, text: "Dogs compilation", group: "result", onscreen: true },
    ];
    expect(matchText(items, "season 1")?.index).toBe(1);
    expect(matchText(items, "season")?.index).toBe(1);
    expect(pickItem(items, { episode: 4 })?.index).toBe(2);
    expect(pickItem(items, { result: 2 })?.index).toBe(4);
  });
});

describe("an owner's phone manages the others", () => {
  const phones = ["dev-1", "home", "guest"].map((id) => ({ device_id: id, name: id, online: true, last_seen: 1 }));

  it("makes another phone an owner, never itself, and never for a guest", async () => {
    const { d } = deps({ onlineDevices: () => phones });
    const s = new AgentService(d);
    const [done] = await s.handle(button("set_role", { device_id: "home", role: "owner" }), "dev-1");
    expect(done!.payload).toMatchObject({ ok: true, message: "home is now an owner" });
    expect(d.setRole).toHaveBeenCalledWith("home", "owner");
    expect((await s.handle(button("set_role", { device_id: "dev-1", role: "guest" }), "dev-1"))[0]!.payload).toMatchObject({ ok: false });
    expect((await s.handle(button("set_role", { device_id: "guest", role: "owner" }), "guest"))[0]!.payload).toMatchObject({ code: "guest" });
    expect((await s.handle(button("set_role", { device_id: "home", role: "king" }), "dev-1"))[0]!.payload).toMatchObject({ code: "bad_message" });
    expect(d.setRole).toHaveBeenCalledTimes(1);
  });
});

it("a phone takes itself off the list; only an owner's takes off another", async () => {
  const phones = ["dev-1", "guest", "old"].map((id) => ({ device_id: id, name: id, online: id !== "old", last_seen: 1 }));
  const { d } = deps({ onlineDevices: () => phones });
  const s = new AgentService(d);
  const remove = async (id: string, from: string) => (await s.handle(button("phone_remove", { device_id: id }), from))[0]!.payload;
  expect(await remove("old", "guest")).toMatchObject({ code: "guest" });
  expect(d.removePhone).not.toHaveBeenCalled();
  expect(await remove("guest", "guest")).toMatchObject({ ok: true });
  expect(await remove("old", "dev-1")).toMatchObject({ ok: true, message: "old removed" });
  expect(vi.mocked(d.removePhone).mock.calls).toEqual([["guest"], ["old"]]);
  expect(await remove("nobody", "dev-1")).toMatchObject({ ok: true, message: "That phone is already gone" });
});

describe("a phone removed while the relay was out of reach", () => {
  it("is not listed again, and the relay is told again", () => {
    const [here, gone] = ["here", "gone"].map((id) => ({ device_id: id, name: id, online: true, last_seen: 1 }));
    expect(splitRemoved([here!, gone!], ["gone", "long-ago"])).toEqual({ list: [here], again: ["gone"] });
  });
});

describe("a page that never answers", () => {
  afterEach(() => vi.useRealTimers());

  it("does not hold up the commands after it", async () => {
    vi.useFakeTimers();
    const run = vi.fn<() => Promise<{ ok: boolean; message: string }>>();
    run.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValue({ ok: true, message: "Paused" });
    const { d, published } = deps({ executor: { run } as unknown as Executor });
    const s = new AgentService(d);
    await s.handle(button("next"), "dev-1");
    await s.handle(button("play_pause"), "dev-1");
    await vi.advanceTimersByTimeAsync(COMMAND_LIMIT_MS + 10);
    expect(published.map((m) => (m.payload as { ok: boolean }).ok)).toEqual([false, true]);
  });
});

describe("what the fifth review found", () => {
  afterEach(() => vi.useRealTimers());

  it("Stop does not wait behind a command that hangs, and ends it", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const run = vi.fn((_plan: unknown, _from: string, stop: AbortSignal) => {
      if (run.mock.calls.length > 1) return Promise.resolve({ ok: true, message: "Paused" });
      signal = stop;
      return new Promise<never>(() => undefined);
    });
    const { d, published } = deps({ executor: { run } as unknown as Executor });
    const s = new AgentService(d);
    await s.handle(text("play lofi on youtube"), "dev-1");
    await vi.advanceTimersByTimeAsync(10);
    await s.handle(button("panic"), "dev-1");
    await vi.advanceTimersByTimeAsync(10);
    expect(signal?.aborted).toBe(true);
    expect(published.map((m) => (m.payload as { message: string }).message).sort()).toEqual(["Paused", "Stopped"]);
  });

  it("Stop also drops what was waiting its turn", async () => {
    let finish = () => undefined as void;
    const run = vi.fn(() => new Promise<{ ok: boolean; message: string }>((done) => (finish = () => done({ ok: true, message: "ran" }))));
    const { d, published } = deps({ executor: { run } as unknown as Executor });
    const s = new AgentService(d);
    await s.handle(text("play lofi on youtube"), "dev-1");
    await s.handle(text("open netflix"), "dev-1");
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await s.handle(button("panic"), "dev-1");
    finish();
    await vi.waitFor(() => expect(published).toHaveLength(3));
    expect(run).toHaveBeenCalledTimes(2); // the first command and Stop itself
    expect(published.map((m) => (m.payload as { message: string }).message).sort()).toEqual(["Stopped", "Stopped", "ran"]);
  });

  it("nothing starts playing after Stop", async () => {
    const { planText } = await import("../src/agent/fastpath");
    const stop = new AbortController();
    const env = fakeEnv({ waitForLoad: async () => stop.abort() });
    const out = await new Executor(env).run(planText("play lofi on youtube")!, "", stop.signal);
    expect(out).toMatchObject({ ok: false, message: "Stopped" });
    expect(env.page).not.toHaveBeenCalledWith("playFirstResult");
  });

  it("tapping Buy again opens one page", async () => {
    const buy = vi.fn(async () => "open");
    const s = new AgentService(deps({ buy }).d);
    for (let i = 0; i < 20; i++) await s.handle(button("buy"), "guest");
    expect(buy).toHaveBeenCalledTimes(1);
  });

  it("a saved page opens and goes by its id, which is what the phone sends", async () => {
    const { planText } = await import("../src/agent/fastpath");
    const remove = vi.fn(async () => undefined);
    const page = { id: "633ff36e-2be", title: "Lofi radio", url: "https://www.youtube.com/watch?v=x" };
    const env = fakeEnv({ bookmarks: { list: () => [page], add: async (b) => ({ id: "b1", ...b }), remove } });
    const ex = new Executor(env);
    expect(await ex.run(planText("open my bookmark 633ff36e-2be")!)).toMatchObject({ ok: true });
    expect(env.opened).toEqual([page.url]);
    expect(await ex.run(planText("remove the bookmark 633ff36e-2be")!)).toMatchObject({ ok: true });
    expect(remove).toHaveBeenCalledWith(page.id);
  });
});

describe("room state fits one relay frame", () => {
  it("drops the oldest saved pages and the furthest tabs, and nothing else", () => {
    const bookmarks = Array.from({ length: 100 }, (_, i) => ({ id: `p${i}`, title: "\u00e9".repeat(120), url: `https://x.example/${"a".repeat(1900)}` }));
    const tabs = Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, title: "T".repeat(120), url: "u".repeat(300) }));
    const msg = envelope("state.snapshot", "r1", { rev: 1, volume: 33, bookmarks, tabs });
    const data = fitFrame(msg)!;
    expect(new TextEncoder().encode(data).length).toBeLessThanOrEqual(30 * 1024);
    const left = (JSON.parse(data) as { payload: { volume: number; bookmarks: { id: string }[]; tabs: { id: string }[] } }).payload;
    expect(left.volume).toBe(33);
    expect(left.bookmarks.at(-1)!.id).toBe("p99");
    expect(left.tabs[0]!.id).toBe("t0");
    expect(bookmarks).toHaveLength(100);
    expect(fitFrame(envelope("cmd.result", "r1", { message: "x".repeat(40_000) }))).toBeNull();
  });

  it("saving a page says why it can't", () => {
    let list = savePage([], { title: "Cats", url: "https://cats.example/" }, "a");
    expect(list).toEqual([{ id: "a", title: "Cats", url: "https://cats.example/" }]);
    expect(() => savePage(list, { title: "x", url: `https://a.example/${"a".repeat(2000)}` }, "b")).toThrow("too long");
    expect(() => {
      for (let i = 0; i < 100; i++) list = savePage(list, { title: "x", url: `https://a.example/${i}/${"a".repeat(1500)}` }, `c${i}`);
    }).toThrow("Remove one first");
    expect(list.length).toBeLessThan(15);
  });
});
