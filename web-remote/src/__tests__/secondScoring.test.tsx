import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Speech } from "../hooks/useSpeech";
import { CommandBar } from "../components/CommandBar";
import { AppsRow } from "../components/AppsRow";
import { FriendsBar, phoneColour, phoneNames } from "../components/FriendsBar";
import { PairPanel } from "../components/PairPanel";
import { Slider } from "../components/Slider";
import { TimerList } from "../components/TimerList";
import { Toasts } from "../components/Toasts";
import { initialView, roomReducer, type RoomView } from "../state/roomReducer";
import { incoming } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a slider under a scrolling thumb", () => {
  const setup = () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(<Slider label="Volume" value={30} max={100} onChange={onChange} onCommit={onCommit} />);
    const bar = screen.getByRole("slider");
    bar.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
    const finger = (type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel", x: number, y: number) =>
      fireEvent[type](bar, { pointerId: 1, pointerType: "touch", clientX: x, clientY: y });
    return { onChange, onCommit, finger };
  };

  it("changes nothing when the finger goes up or down", () => {
    const { onChange, onCommit, finger } = setup();
    finger("pointerDown", 180, 100);
    finger("pointerMove", 181, 130);
    finger("pointerMove", 120, 180); // once it scrolls, it scrolls
    finger("pointerUp", 120, 180);
    finger("pointerDown", 180, 100);
    finger("pointerCancel", 180, 100); // the browser took the finger
    finger("pointerUp", 180, 100);
    expect(onChange).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("follows a sideways finger, and a tap still jumps", () => {
    const { onChange, onCommit, finger } = setup();
    finger("pointerDown", 60, 100);
    finger("pointerMove", 80, 103);
    expect(onChange).toHaveBeenLastCalledWith(40);
    finger("pointerMove", 100, 160); // it may wander once it has begun
    finger("pointerUp", 100, 160);
    expect(onCommit).toHaveBeenLastCalledWith(50);
    finger("pointerDown", 150, 100);
    finger("pointerUp", 151, 101);
    expect(onCommit).toHaveBeenLastCalledWith(75.5);
  });
});

it("a flick whose moves and end arrive in one go still ends the drag", () => {
  const onCommit = vi.fn();
  render(<Slider label="Volume" value={30} max={100} onChange={vi.fn()} onCommit={onCommit} />);
  const bar = screen.getByRole("slider");
  bar.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
  act(() => {
    // one batch: React draws nothing in between
    for (const [type, x] of [["pointerdown", 60], ["pointermove", 90], ["pointermove", 120], ["pointerup", 140]] as const) {
      bar.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 50 }), { pointerId: 1, pointerType: "touch" }));
    }
  });
  expect(onCommit).toHaveBeenCalledExactlyOnceWith(70);
  expect(bar).not.toHaveAttribute("data-dragging");
});

it("a used invite code leaves the screen when the next one is not ready yet", () => {
  const code = (id: string) => incoming("cmd.result", { command_id: id, ok: true, message: "", invite: { code: "K7QM4XPA", expires_s: 600 } });
  let v = roomReducer(initialView, { type: "invite_asked", commandId: "i1" });
  v = roomReducer(v, { type: "msg", msg: code("i1") });
  expect(v.invite?.code).toBe("K7QM4XPA");
  v = roomReducer(v, { type: "invite_asked", commandId: "i2" }); // a friend has just joined with it
  v = roomReducer(v, { type: "msg", msg: incoming("cmd.result", { command_id: "i2", ok: false, message: "Getting a code, one moment..." }) });
  expect(v).toMatchObject({ invite: null, inviteAsked: null, toasts: [] });
});

it("a pairing code with 0, 1, I or O says why it cannot be right", () => {
  const onCode = vi.fn();
  render(<PairPanel onScan={vi.fn()} onCode={onCode} />);
  fireEvent.click(screen.getByRole("button", { name: "Type the code instead" }));
  const box = screen.getByRole("textbox", { name: "Pairing code" });
  fireEvent.change(box, { target: { value: "K7OM4XPA" } });
  expect(screen.getByRole("alert")).toHaveTextContent("never use 0, 1, I or O");
  expect(box).toHaveAttribute("aria-invalid", "true");
  fireEvent.change(box, { target: { value: "K7QM4XPA" } });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Pair" }));
  expect(onCode).toHaveBeenCalledWith("K7QM4XPA", false);
});

it("a new timer starts at what was asked, however long the page has been open", () => {
  vi.setSystemTime(1_800_000_000_000);
  const { rerender } = render(<TimerList timers={[]} />);
  act(() => void vi.advanceTimersByTime(25 * 60_000));
  rerender(<TimerList timers={[{ timer_id: "a", label: "tea", ends_at: Date.now() / 1000 + 300.3, action: "notify" }]} />);
  expect(screen.getByText("5:00")).toBeInTheDocument();
  act(() => void vi.advanceTimersByTime(1000));
  expect(screen.getByText("4:59")).toBeInTheDocument();
});

it("two phones of the same make are told apart, the same way on every phone", () => {
  const phone = (device_id: string, name: string, role: "owner" | "guest") => ({ device_id, name, role, online: true, last_seen: 1 });
  const devices = [phone("b", "iPhone", "guest"), phone("a", "iPhone", "owner"), phone("c", "Pixel", "guest")];
  expect([...phoneNames(devices).entries()].sort()).toEqual([["a", "iPhone"], ["b", "iPhone 2"], ["c", "Pixel"]]);
  expect(phoneNames([...devices].reverse()).get("b")).toBe("iPhone 2");
  render(<FriendsBar devices={devices} selfId="a" onRole={vi.fn()} />);
  expect(screen.getByRole("button", { name: /iPhone 2 Guest/ })).toBeInTheDocument();
  expect(screen.getByText("Owner")).toBeInTheDocument();
  for (const id of ["a", "b", "phone-77"]) expect(phoneColour(id)).toMatch(/^oklch\(0\.45 0\.11 /); // white reads on every hue
});

it("the letter on a site's tile is a drawing, not part of the button's words", () => {
  render(<AppsRow disabled={false} onOpen={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Open YouTube" })).toHaveTextContent(/^YouTube$/);
});

describe("what the TV could not do", () => {
  const typed = (): RoomView => roomReducer(initialView, { type: "sent", messageId: "m1", commandId: "c1", at: 1000, text: "play a long typed sentence" });

  it("typed words come back for every kind of no", () => {
    for (const code of ["pc_offline", "rate_limited", "trial_ended"]) {
      const msg = incoming("error", { code, message: "x", retryable: true }, { reply_to: "m1" });
      expect(roomReducer(typed(), { type: "msg", msg }).failed?.text).toBe("play a long typed sentence");
    }
    expect(roomReducer(typed(), { type: "expire", now: 100_000, maxAgeMs: 45_000 }).failed?.text).toBe("play a long typed sentence");
    expect(roomReducer(typed(), { type: "lost", since: 1000, now: 6000 }).failed?.text).toBe("play a long typed sentence");
  });

  it("are not sent again by themselves while the keyboard is dictating", () => {
    const onSend = vi.fn(() => true);
    const voice = { engine: "keyboard", supported: true, active: false, armed: true, elapsedMs: 0, toggle: vi.fn(), cancel: vi.fn(), holdStart: vi.fn(), holdEnd: vi.fn(), arm: vi.fn(), disarm: vi.fn() } as unknown as Speech;
    const { rerender } = render(<CommandBar disabled={false} voice={voice} micMode="tap" onSend={onSend} />);
    rerender(<CommandBar disabled={false} voice={voice} micMode="tap" onSend={onSend} failed={{ id: "f1", text: "play the thing that failed" }} />);
    act(() => void vi.advanceTimersByTime(5000));
    expect(onSend).not.toHaveBeenCalled();
  });
});

it("a closed tab can be had back, and only by the phone that closed it", () => {
  const sent = roomReducer(initialView, { type: "sent", messageId: "m1", commandId: "c1", at: 1, undoTab: "T1" });
  const closed = incoming("cmd.result", { command_id: "c1", ok: true, message: "Closed Example" });
  const mine = roomReducer(sent, { type: "msg", msg: closed });
  expect(roomReducer(initialView, { type: "msg", msg: closed }).toasts[0]?.undoTab).toBeUndefined();
  const onUndo = vi.fn();
  render(<Toasts toasts={mine.toasts} onDismiss={vi.fn()} onUndo={onUndo} />);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(onUndo).toHaveBeenCalledWith(expect.objectContaining({ undoTab: "T1" }));
});

it("a refused code no longer shows once the phone is paired", () => {
  const toast = { id: "t", kind: "error" as const, text: "That code didn't work", mine: true, code: true };
  const refused = roomReducer(initialView, { type: "toast", toast });
  expect(refused.codeProblem).toBe("That code didn't work");
  const paired = roomReducer(refused, { type: "msg", msg: incoming("pair.granted", { device_id: "d", device_token: "t", expires_at: 1 }) });
  expect(paired).toMatchObject({ toasts: [], codeProblem: null });
});
