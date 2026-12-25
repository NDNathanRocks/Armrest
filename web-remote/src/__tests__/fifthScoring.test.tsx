import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Toasts, isGlance } from "../components/Toasts";
import { Welcome } from "../components/Welcome";
import { useInstant } from "../hooks/useInstant";
import { timeIsUp, useTimersDone } from "../hooks/useTimersDone";
import { initialView, roomReducer, type Toast } from "../state/roomReducer";
import { findAddress } from "../utils/links";
import { incoming } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const instant = (reported: boolean | undefined, failure?: string) => {
  const hook = renderHook(({ r, f }: { r: boolean | undefined; f: string | undefined }) => useInstant(r, f), { initialProps: { r: reported, f: failure } });
  return { shown: () => hook.result.current[0], press: () => act(() => hook.result.current[1]()), tv: (r: boolean | undefined, f?: string) => hook.rerender({ r, f }) };
};

it("play / pause changes with the press, not with the answer", () => {
  const play = instant(true);
  play.press();
  expect(play.shown()).toBe(false);
  play.tv(false); // the TV agrees
  expect(play.shown()).toBe(false);
  play.tv(true); // a friend pressed play
  expect(play.shown()).toBe(true);
});

it("pressed twice it does not flicker while both answers come in", () => {
  const play = instant(true);
  play.press();
  play.press();
  expect(play.shown()).toBe(true);
  play.tv(false);
  expect(play.shown()).toBe(true);
  play.tv(true);
  expect(play.shown()).toBe(true);
});

it("goes back to what the TV says when the press failed, or nothing came of it", () => {
  const failed = instant(true);
  failed.press();
  failed.tv(true, "problem-1");
  expect(failed.shown()).toBe(true);
  const lost = instant(true);
  lost.press();
  act(() => void vi.advanceTimersByTime(4_100));
  expect(lost.shown()).toBe(true);
  const idle = instant(undefined);
  idle.press(); // nothing is on: nothing to turn over
  expect(idle.shown()).toBe(false);
});

it("says when a timer ran out, not when it was cancelled, and leaves the shutdown to its own row", () => {
  const onDone = vi.fn();
  const timer = (timer_id: string, ends_at: number, action = "notify") => ({ timer_id, label: timer_id, ends_at, action }) as never;
  let now = 100_000;
  const all = [timer("pasta", 160), timer("later", 900), timer("off", 160, "shutdown")];
  const hook = renderHook(({ timers, room }) => useTimersDone(timers, room, () => now, onDone), { initialProps: { timers: all, room: "r1" } });
  hook.rerender({ timers: [all[0]!, all[2]!], room: "r1" }); // "later" cancelled
  expect(onDone).not.toHaveBeenCalled();
  now = 160_200;
  hook.rerender({ timers: [], room: "r1" });
  expect(onDone.mock.calls.map(([t]) => (t as { timer_id: string }).timer_id)).toEqual(["pasta"]);
  hook.rerender({ timers: [timer("tea", 160)], room: "r1" });
  hook.rerender({ timers: [], room: "r2" }); // another TV's list
  expect(onDone).toHaveBeenCalledTimes(1);
});

it("says what a finished timer does to the TV", () => {
  const done = (action: string, label: string) => timeIsUp({ timer_id: "t", ends_at: 1, action, label } as never);
  expect(done("notify", "Pasta")).toBe("Time's up: Pasta");
  expect(done("pause", "1 minute")).toBe("Sleep timer: time's up, the TV pauses");
  expect(done("sleep_display", "1 hour")).toBe("Sleep timer: time's up, the screen goes off");
});

it("a notice worth keeping goes into the activity log as well", () => {
  const toast: Toast = { id: "t", kind: "info", text: "Time's up: pasta", mine: true, news: true };
  expect(roomReducer(initialView, { type: "toast", toast, at: 5 }).log.at(-1)).toMatchObject({ text: "Time's up: pasta", level: "ok" });
  expect(roomReducer(initialView, { type: "toast", toast }).log).toEqual([]);
});

it("what a friend did stays a short word with their name, however long the title", () => {
  const long = `Playing ${"a very long documentary title ".repeat(4)}`;
  const toast: Toast = { id: "t", kind: "ok", text: long, mine: false, by: "p2" };
  expect(isGlance(toast)).toBe(true);
  render(<Toasts toasts={[toast]} names={new Map([["p2", "iPhone 2"]])} onDismiss={vi.fn()} />);
  expect(screen.getByRole("listitem")).toHaveTextContent(/^I2iPhone 2: Playing a very long/);
});

it("the shutdown's own row says it all: no advice about words beside a button", () => {
  const capable = roomReducer(initialView, { type: "msg", msg: incoming("state.snapshot", { rev: 1, agent: { kind: "windows", name: "PC", capabilities: ["phone_remove"] } } as never) });
  const said = incoming("cmd.result", { command_id: "c9", ok: true, message: "Shutting down in 60 seconds. Say “cancel the shutdown” to stop it", by: "p2" });
  expect(roomReducer(capable, { type: "msg", msg: said }).toasts).toMatchObject([{ quiet: true }]);
  expect(roomReducer(initialView, { type: "msg", msg: said }).toasts[0]!.quiet).toBeUndefined(); // an older PC has no row
});

it("a typed address needs no https://", () => {
  expect(findAddress("youtube.com")).toBe("https://youtube.com/");
  expect(findAddress(" vimeo.com/12345 ")).toBe("https://vimeo.com/12345");
  expect(findAddress("https://example.com/a")).toBe("https://example.com/a");
  for (const no of ["pause", "play lofi.mp3 now", "1.5", "a@b.com", "javascript:alert(1)"]) expect(findAddress(no)).toBeNull();
});

it("the first minute says what this phone may do", () => {
  const { rerender } = render(<Welcome guest={false} onDone={vi.fn()} />);
  expect(screen.getByRole("heading")).toHaveTextContent("This phone is your remote now");
  rerender(<Welcome guest onDone={vi.fn()} />);
  expect(screen.getByRole("heading")).toHaveTextContent("You're a guest here");
});
