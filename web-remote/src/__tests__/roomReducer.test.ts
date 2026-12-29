import { describe, expect, it } from "vitest";
import {
  emptyRoom,
  initialView,
  mergePatch,
  progressText,
  roomReducer,
  selectDevices,
  selectPcOnline,
  type RoomAction,
  type RoomView,
} from "../state/roomReducer";
import { incoming } from "./helpers";

const run = (view: RoomView, ...actions: RoomAction[]): RoomView => actions.reduce(roomReducer, view);
const msg = (...args: Parameters<typeof incoming>): RoomAction => ({ type: "msg", msg: incoming(...args) });

const snapshot = (rev: number, extra: Record<string, unknown> = {}) =>
  msg("state.snapshot", { ...emptyRoom, pc_online: true, rev, ...extra } as never);

describe("snapshots and patches", () => {
  it("a snapshot replaces state and fills defaults", () => {
    const v = run(initialView, msg("state.snapshot", { volume: 30, rev: 4 }));
    expect(v.hasSnapshot).toBe(true);
    expect(v.room).toMatchObject({ volume: 30, rev: 4, muted: false, timers: [], now_playing: null });
  });

  it("applies newer patches and ignores stale or duplicate revisions", () => {
    let v = run(initialView, snapshot(5));
    v = run(v, msg("state.patch", { volume: 70, rev: 6 }));
    expect(v.room.volume).toBe(70);
    const stale = run(v, msg("state.patch", { volume: 5, rev: 6 })); // same rev replayed
    expect(stale).toBe(v);
    expect(run(v, msg("state.patch", { volume: 5, rev: 2 }))).toBe(v);
    expect(run(v, msg("state.patch", { volume: 5 }))).toBe(v); // no rev: untrusted
  });

  it("a revision gap applies the patch but asks for a fresh snapshot", () => {
    let v = run(initialView, snapshot(5));
    v = run(v, msg("state.patch", { muted: true, rev: 9 }));
    expect(v.room.muted).toBe(true);
    expect(v.needsSync).toBe(true);
    expect(run(v, { type: "synced" }).needsSync).toBe(false);
  });

  it("a lower-rev snapshot still wins (the PC restarted)", () => {
    let v = run(initialView, snapshot(500));
    v = run(v, snapshot(1, { volume: 10 }));
    expect(v.room).toMatchObject({ rev: 1, volume: 10 });
    v = run(v, msg("state.patch", { volume: 11, rev: 2 })); // patches work again afterwards
    expect(v.room.volume).toBe(11);
  });

  it("merge patch replaces arrays, merges objects and can clear now_playing", () => {
    expect(mergePatch({ a: { b: 1, c: 2 }, l: [1, 2] }, { a: { b: 9 }, l: [3] })).toEqual({ a: { b: 9, c: 2 }, l: [3] });
    let v = run(initialView, snapshot(1, { now_playing: { title: "x", source: "youtube", is_playing: true } }));
    v = run(v, msg("state.patch", { now_playing: null, rev: 2 }));
    expect(v.room.now_playing).toBeNull();
  });
});

describe("presence", () => {
  const friends = [{ device_id: "d1", name: "Ann", online: true, last_seen: 1 }];

  it("relay presence overrides the PC's own device list and PC status", () => {
    let v = run(initialView, snapshot(1, { devices: [{ device_id: "x", name: "Old", online: true, last_seen: 0 }] }));
    expect(selectDevices(v)[0]?.name).toBe("Old"); // LAN: no relay presence yet
    v = run(v, msg("presence", { devices: friends, pc_online: false }));
    expect(selectDevices(v)).toEqual(friends);
    expect(selectPcOnline(v)).toBe(false);
  });

  it("who is a guest comes from the PC: the relay does not know", () => {
    let v = run(initialView, snapshot(1, { devices: [{ device_id: "d1", name: "Ann", online: false, last_seen: 1, role: "guest" }] }));
    v = run(v, msg("presence", { devices: friends, pc_online: true }));
    expect(selectDevices(v)).toEqual([{ ...friends[0], role: "guest" }]);
  });

  it("a pointer that cannot move is explained, though moves are not tracked", () => {
    const failed = (code: string) => msg("error", { code, message: "Allow Accessibility.", retryable: false }, { reply_to: "a-move" });
    expect(run(initialView, failed("input_failed")).toasts.at(-1)?.text).toBe("Allow Accessibility.");
    expect(run(initialView, failed("other")).toasts).toHaveLength(0);
  });

  it("without a relay, PC online comes from the snapshot", () => {
    expect(selectPcOnline(initialView)).toBe(false);
    expect(selectPcOnline(run(initialView, snapshot(1)))).toBe(true);
  });
});

describe("commands, progress and toasts", () => {
  const sent = (commandId: string, messageId = `m-${commandId}`): RoomAction => ({
    type: "sent", messageId, commandId, label: "Sending...",
  });

  it("tracks progress only for this phone's commands", () => {
    let v = run(initialView, sent("c1"));
    v = run(v, msg("agent.progress", { command_id: "c1", node: "vision_fallback", status: "start", detail: "" }));
    v = run(v, msg("agent.progress", { command_id: "friends-cmd", node: "stt", status: "start", detail: "" }));
    expect(v.pending).toEqual({ c1: "Looking at the screen..." });
  });

  it("a result clears pending and toasts; friends' results are marked not-mine", () => {
    let v = run(initialView, sent("c1"));
    v = run(v, msg("cmd.result", { command_id: "c1", ok: true, message: "Playing lofi", tier_used: "dom", latency_ms: 5 }));
    v = run(v, msg("cmd.result", { command_id: "other", ok: false, message: "Nope", tier_used: "none", latency_ms: 5 }));
    expect(v.pending).toEqual({});
    expect(v.toasts).toMatchObject([
      { kind: "ok", text: "Playing lofi", mine: true },
      { kind: "error", text: "Nope", mine: false },
    ]);
  });

  it("rejected acks surface; accepted and duplicate acks stay quiet", () => {
    const quiet = run(initialView, msg("cmd.ack", { command_id: "c", status: "accepted" }), msg("cmd.ack", { command_id: "c", status: "duplicate" }));
    expect(quiet.toasts).toEqual([]);
    const loud = run(initialView, sent("c"), msg("cmd.ack", { command_id: "c", status: "rejected" }));
    expect(loud.toasts[0]).toMatchObject({ kind: "error", mine: true });
    expect(loud.pending).toEqual({});
  });

  it("shows errors that answer our messages (or have no target) and hides friends' errors", () => {
    let v = run(initialView, sent("c1", "msg-mine"));
    v = run(v, msg("error", { code: "x", message: "friend problem", retryable: false }, { reply_to: "msg-theirs" }));
    expect(v.toasts).toEqual([]);
    v = run(v, msg("error", { code: "unauthorized", message: "mine", retryable: false }, { reply_to: "msg-mine" }));
    v = run(v, msg("error", { code: "pc_offline", message: "raw", retryable: true }));
    expect(v.toasts.map((t) => t.text)).toEqual(["mine", "The PC is offline. Using the browser extension? Press Connect there."]);
  });

  it("keeps only the newest three problems and supports dismiss", () => {
    let v = initialView;
    for (let i = 0; i < 6; i++) v = run(v, { type: "toast", toast: { id: `t${i}`, kind: "error", text: `${i}`, mine: true } });
    expect(v.toasts.map((t) => t.id)).toEqual(["t3", "t4", "t5"]);
    expect(run(v, { type: "dismiss", id: "t4" }).toasts.map((t) => t.id)).toEqual(["t3", "t5"]);
  });

  it("a plain confirmation makes way for the next one, a problem and a question stay", () => {
    const toast = (id: string, over: object = {}) => ({ type: "toast" as const, toast: { id, kind: "ok" as const, text: id, mine: true, ...over } });
    let v = run(initialView, toast("Paused"));
    v = run(v, toast("broken", { kind: "error" }));
    v = run(v, toast("ask", { suggest: { label: "Search", text: "search" } }));
    v = run(v, toast("Playing"));
    expect(v.toasts.map((t) => t.id)).toEqual(["broken", "ask", "Playing"]);
  });

  it("never shows an empty message", () => {
    let v = run(initialView, { type: "sent", messageId: "m1", commandId: "c1", label: "Sending..." });
    v = run(v, msg("cmd.result", { command_id: "c1", ok: true, message: "", tier_used: "dom", latency_ms: 1 }));
    expect(v.toasts.every((t) => t.text !== "")).toBe(true);
    v = run(v, { type: "toast", toast: { id: "x", kind: "ok", text: " ", mine: true } });
    v = run(v, { type: "toast", toast: { id: "y", kind: "error", text: "", mine: true } });
    expect(v.toasts.slice(-2).map((t) => t.text)).toEqual(["Done", "That didn't work"]);
  });

  it("keeps the words of a typed command that failed, so they can be changed", () => {
    let v = run(initialView, { type: "sent", messageId: "m1", commandId: "c1", label: "Sending...", text: "paly lofi" });
    v = run(v, { type: "sent", messageId: "m2", commandId: "c2", label: "Sending..." });
    v = run(v, msg("cmd.result", { command_id: "c2", ok: false, message: "No", tier_used: "dom", latency_ms: 1 }));
    expect(v.failed).toBeNull(); // a button has no words
    v = run(v, msg("cmd.result", { command_id: "c1", ok: false, message: "Sorry", tier_used: "dom", latency_ms: 1 }));
    expect(v.failed).toMatchObject({ text: "paly lofi" });
  });

  it("bounds the remembered sent ids", () => {
    let v = initialView;
    for (let i = 0; i < 100; i++) v = run(v, { type: "sent", messageId: `m${i}` });
    expect(v.sent).toHaveLength(40);
    expect(v.sent.at(-1)).toBe("m99");
  });

  it("pair.denied marks the connection rejected", () => {
    const v = run(initialView, msg("pair.denied", { reason: "invalid_secret" }));
    expect(v.connection).toBe("rejected");
    expect(v.toasts[0]?.kind).toBe("error");
  });

  it("reset returns to the initial view (what was said before it cannot be undone after it)", () => {
    expect(run(run(initialView, snapshot(3)), { type: "reset" })).toStrictEqual({ ...initialView, steps: initialView.steps + 1 });
  });

  it("progress text is friendly and includes what was heard", () => {
    expect(progressText("stt", "done", "pause")).toBe('Heard: "pause"');
    expect(progressText("dom_executor", "start", "")).toBe("Doing it...");
    expect(progressText("mystery", "start", "")).toBe("mystery...");
  });
});

describe("back-pressure and lost answers", () => {
  const sent = (commandId: string, at: number): RoomAction => ({
    type: "sent", messageId: `m-${commandId}`, commandId, label: "Sending...", at,
  });

  it.each([
    ["rate_limited", /too many taps/i],
    ["queue_full", /TV is busy/i],
    [undefined, /rejected/i],
  ])("a rejected ack with reason %s tells the user what to do", (reason, pattern) => {
    const payload = { command_id: "c", status: "rejected" as const, ...(reason ? { reason } : {}) };
    const v = run(run(initialView, sent("c", 0)), msg("cmd.ack", payload as never));
    expect(v.toasts[0]?.text).toMatch(pattern);
    expect(v.pending).toEqual({});
    expect(v.pendingAt).toEqual({});
  });

  it("a command the PC never answers times out instead of spinning forever", () => {
    let v = run(initialView, sent("old", 1_000), sent("fresh", 40_000));
    v = run(v, { type: "expire", now: 50_000, maxAgeMs: 45_000 });
    expect(Object.keys(v.pending)).toEqual(["fresh"]); // 49 s old expired, 10 s old kept
    expect(v.pendingAt).toEqual({ fresh: 40_000 });
    expect(v.toasts.at(-1)).toMatchObject({ kind: "error", text: expect.stringMatching(/No answer/) });
  });

  it("expire is a no-op (same reference) when nothing is stale", () => {
    const v = run(initialView, sent("c", 10_000));
    expect(run(v, { type: "expire", now: 20_000, maxAgeMs: 45_000 })).toBe(v);
    expect(run(initialView, { type: "expire", now: 1, maxAgeMs: 1 })).toBe(initialView);
  });

  it("a late result after expiry is harmless", () => {
    let v = run(initialView, sent("c", 0));
    v = run(v, { type: "expire", now: 100_000, maxAgeMs: 45_000 });
    v = run(v, msg("cmd.result", { command_id: "c", ok: true, message: "Done", tier_used: "dom", latency_ms: 1 }));
    expect(v.pending).toEqual({});
    expect(v.toasts.some((t) => t.text === "Done")).toBe(true);
  });

  it("results clear the sent timestamp too", () => {
    let v = run(initialView, sent("c", 5));
    v = run(v, msg("cmd.result", { command_id: "c", ok: true, message: "ok", tier_used: "dom", latency_ms: 1 }));
    expect(v.pendingAt).toEqual({});
  });
});

describe("suggestions from the PC", () => {
  const result = (command_id: string) =>
    msg("cmd.result", {
      command_id,
      ok: false,
      message: "I couldn't find a search bar on this page.",
      suggest: { label: "Open a new tab and search YouTube", text: "search for x on youtube in a new tab" },
    } as never);

  it("is attached to the toast of the phone that asked", () => {
    const v = run({ ...initialView, pending: { c1: "Sending..." } }, result("c1"));
    expect(v.toasts.at(-1)?.suggest).toEqual({
      label: "Open a new tab and search YouTube",
      text: "search for x on youtube in a new tab",
    });
  });

  it("is not offered to a friend's phone", () => {
    const v = run(initialView, result("someone-elses"));
    expect(v.toasts.at(-1)?.suggest).toBeUndefined();
  });
});

describe("an error answers the command it is about", () => {
  const asked = run(initialView, { type: "sent", messageId: "m1", commandId: "c1", label: "Sending...", at: 1 });
  const refusal = (code: string, to = "m1") => msg("error", { code, message: "Slow down", retryable: false } as never, { reply_to: to } as never);

  it("ends it at once, so no false 'No answer from the PC' follows", () => {
    const v = run(asked, refusal("bad_message"));
    expect(v.pending).toEqual({});
    expect(v.toasts.map((t) => t.text)).toEqual(["Slow down"]);
    const later = run(v, { type: "expire", now: 99_000_000, maxAgeMs: 45_000 });
    expect(later.toasts.map((t) => t.text)).toEqual(["Slow down"]);
  });

  it("is said once when both ends of a recording are refused", () => {
    let v = run(asked, { type: "sent", messageId: "m2", commandId: "c1", label: "Sending...", at: 1 });
    v = run(v, refusal("pc_offline"), refusal("pc_offline", "m2"));
    expect(v.toasts.map((t) => t.text)).toEqual(["The PC is offline. Using the browser extension? Press Connect there."]);
  });

  it("a button pressed too fast says so; a touchpad burst stays quiet", () => {
    expect(run(asked, refusal("rate_limited")).toasts[0]?.text).toMatch(/too many taps/);
    const key = run(initialView, { type: "sent", messageId: "m1" });
    expect(run(key, refusal("rate_limited")).toasts).toEqual([]);
  });
});

describe("asking for a pairing code while the TV is slow", () => {
  const ask = (id: string): RoomAction[] => [
    { type: "sent", messageId: `m-${id}`, commandId: id, label: "Getting a code...", at: 1 },
    { type: "invite_asked", commandId: id },
  ];
  const answer = (id: string) => msg("cmd.result", { command_id: id, ok: true, message: "", invite: { code: "K7QM4XPA", expires_s: 500 } } as never);
  const notYet = (id: string) => msg("cmd.result", { command_id: id, ok: false, message: "Getting a code, one moment..." } as never);

  it("takes the answer to an earlier try, and leaves nothing pending to time out", () => {
    const v = run(initialView, ...ask("c1"), ...ask("c2"), answer("c1"));
    expect(v.invite?.code).toBe("K7QM4XPA");
    const done = run(v, notYet("c2"));
    expect(done.invite?.code).toBe("K7QM4XPA");
    expect(done.pending).toEqual({});
    expect(done.toasts).toEqual([]);
  });

  it("closing the sheet forgets the question", () => {
    const v = run(initialView, ...ask("c1"), { type: "invite_closed" });
    expect(v.pending).toEqual({});
    expect(run(v, answer("c1"))).toMatchObject({ invite: null, toasts: [] });
  });
});
