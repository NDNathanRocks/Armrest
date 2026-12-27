import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { KEY_HOLD_DELAY_MS, KEY_REPEAT_MS, KeyPad, SHORTCUTS } from "../components/KeyPad";
import { TypeBox } from "../components/TypeBox";
import { LogPanel, logToText } from "../components/LogPanel";
import { SCROLL_HOLD_DELAY_MS, SCROLL_REPEAT_MS, TouchPad } from "../components/TouchPad";
import { initialView, roomReducer, type RoomAction, type RoomView } from "../state/roomReducer";
import { incoming } from "./helpers";

const run = (view: RoomView, ...actions: RoomAction[]): RoomView => actions.reduce(roomReducer, view);
const msg = (...args: Parameters<typeof incoming>): RoomAction => ({ type: "msg", msg: incoming(...args) });
const pendingView = (id: string): RoomView => run(initialView, { type: "sent", messageId: "m", commandId: id, at: 1 });

describe("debug log (reducer)", () => {
  it("records connection changes once, not on every retry of the same state", () => {
    const v = run(
      initialView,
      { type: "connection", connection: "connecting", at: 1000 },
      { type: "connection", connection: "connecting", at: 2000 },
      { type: "connection", connection: "online", at: 3000 },
    );
    expect(v.log.map((e) => e.text)).toEqual(["Connecting…", "Connected"]);
  });

  it("a failed command logs what was heard and why it failed", () => {
    const v = run(
      pendingView("c1"),
      msg("cmd.result", {
        command_id: "c1",
        ok: false,
        message: "Sorry, that did not work. Try again.",
        heard: "play episode five",
        detail: "browser.navigate via llm [navigate]; step0/dom: url is not on the media allowlist",
        tier_used: "none",
        latency_ms: 812.4,
      } as never),
    );
    const entry = v.log.at(-1);
    expect(entry).toMatchObject({ level: "error", text: "Sorry, that did not work. Try again." });
    expect(entry?.detail).toBe("You said “play episode five”");
    expect(entry?.tech).toContain("url is not on the media allowlist");
    expect(entry?.tech).toContain("812 ms");
  });

  it("a friend's command result is not logged here", () => {
    const v = run(initialView, msg("cmd.result", { command_id: "someone-else", ok: false, message: "x" } as never));
    expect(v.log).toEqual([]);
  });

  it("timeouts and PC errors are logged; touchpad rate limiting is not", () => {
    let v = run(pendingView("c1"), { type: "expire", now: 99_000_000, maxAgeMs: 1 });
    expect(v.log.at(-1)?.text).toBe("No answer from the PC");
    v = run(
      { ...initialView, sent: ["orig"] },
      msg("error", { code: "key_not_allowed", message: "ctrl+esc is blocked", retryable: false } as never, { reply_to: "orig" } as never),
    );
    expect(v.log.at(-1)).toMatchObject({ level: "error", text: "ctrl+esc is blocked", tech: "code: key_not_allowed" });
    const quiet = run(
      { ...initialView, sent: ["orig"] },
      msg("error", { code: "rate_limited", message: "Slow down", retryable: true } as never, { reply_to: "orig" } as never),
    );
    expect(quiet.log).toEqual([]);
  });

  it("the log is bounded and survives unpairing", () => {
    let v = initialView;
    for (let i = 0; i < 200; i++) v = run(v, { type: "connection", connection: i % 2 ? "online" : "offline", at: i });
    expect(v.log.length).toBeLessThanOrEqual(80);
    expect(run(v, { type: "reset" }).log).toEqual(v.log);
    expect(run(v, { type: "clear_log" }).log).toEqual([]);
  });
});

describe("LogPanel", () => {
  const entries = [
    { id: "1", at: 0, level: "ok" as const, text: "Connected" },
    { id: "2", at: 0, level: "error" as const, text: "No answer", detail: "line a\nline b" },
  ];

  it("shows newest first with details, and can clear and close", () => {
    const onClear = vi.fn();
    const onClose = vi.fn();
    render(<LogPanel entries={entries} onClear={onClear} onClose={onClose} />);
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("No answer");
    expect(items[0]).toHaveTextContent("line b");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    fireEvent.click(screen.getByRole("button", { name: "Close log" }));
    expect(onClear).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("explains an empty log and renders text for copying", () => {
    render(<LogPanel entries={[]} onClear={() => undefined} onClose={() => undefined} />);
    expect(screen.getByText(/Nothing yet/)).toBeInTheDocument();
    expect(logToText(entries)).toContain("ERROR No answer\n    line a\n    line b");
  });
});

describe("KeyPad", () => {
  it("sends named keys and browser shortcuts (alt+left is Back)", () => {
    const onKey = vi.fn();
    render(<KeyPad onKey={onKey} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Key esc" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onKey.mock.calls).toEqual([
      ["esc", []],
      ["left", ["alt"]],
    ]);
    expect(SHORTCUTS.find((s) => s.label === "Prev tab")).toMatchObject({ key: "tab", mods: ["ctrl", "shift"] });
  });

  it("has F1-F12 and a one-tap F11 full screen", () => {
    const onKey = vi.fn();
    render(<KeyPad onKey={onKey} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "F-keys" }));
    for (let n = 1; n <= 12; n++) {
      expect(screen.getByRole("button", { name: `Key f${n}` })).toHaveTextContent(`F${n}`);
    }
    fireEvent.click(screen.getByRole("button", { name: "Key f11" }));
    fireEvent.click(screen.getByRole("button", { name: "Browser" }));
    fireEvent.click(screen.getByRole("button", { name: "Fullscreen (F11)" }));
    expect(onKey.mock.calls).toEqual([
      ["f11", []],
      ["f11", []],
    ]);
  });

  it("modifiers latch for one key, then release", () => {
    const onKey = vi.fn();
    render(<KeyPad onKey={onKey} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Alt" }));
    expect(screen.getByRole("button", { name: "Alt" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Key left" }));
    fireEvent.click(screen.getByRole("button", { name: "Key left" }));
    expect(onKey.mock.calls).toEqual([
      ["left", ["alt"]],
      ["left", []],
    ]);
    expect(screen.getByRole("button", { name: "Alt" })).toHaveAttribute("aria-pressed", "false");
  });

  it("typing in the box sends text; Enter and Backspace become keys", async () => {
    const onKey = vi.fn();
    const onText = vi.fn();
    render(<TypeBox onKey={onKey} onText={onText} disabled={false} />);
    const box = screen.getByRole("textbox", { name: "Type on the TV" });
    await userEvent.click(box);
    await userEvent.keyboard("hi");
    expect(onText.mock.calls.map((c) => c[0]).join("")).toBe("hi");
    await userEvent.keyboard("{Backspace}");
    expect(onKey).toHaveBeenCalledWith("backspace", []);
    await userEvent.keyboard("{Enter}");
    expect(onKey).toHaveBeenCalledWith("enter", []);
  });

  it("holding an arrow or Backspace repeats it; the click that ends the hold sends no extra", () => {
    vi.useFakeTimers();
    try {
      const onKey = vi.fn();
      render(<KeyPad onKey={onKey} disabled={false} />);
      const up = screen.getByRole("button", { name: "Key up" });
      fireEvent.pointerDown(up);
      act(() => void vi.advanceTimersByTime(KEY_HOLD_DELAY_MS + KEY_REPEAT_MS * 2 + 10));
      fireEvent.pointerUp(up);
      fireEvent.click(up);
      expect(onKey.mock.calls).toEqual([
        ["up", []],
        ["up", []],
        ["up", []],
      ]);
      act(() => void vi.advanceTimersByTime(1000));
      expect(onKey).toHaveBeenCalledTimes(3); // stopped on release
      fireEvent.click(screen.getByRole("button", { name: "Key esc" })); // a plain tap still sends once
      expect(onKey).toHaveBeenLastCalledWith("esc", []);
      expect(onKey).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the drawer shows one view at a time, starts on your buttons, and remembers the last view", () => {
    const { unmount } = render(<KeyPad onKey={vi.fn()} disabled={false} mine={<p>my grid</p>} />);
    expect(screen.getByText("my grid")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Function keys" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "F-keys" }));
    expect(screen.queryByText("my grid")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "F-keys" })).toHaveAttribute("aria-pressed", "true");
    unmount();
    render(<KeyPad onKey={vi.fn()} disabled={false} mine={<p>my grid</p>} />);
    expect(screen.getByRole("group", { name: "Function keys" })).toBeInTheDocument();
  });

  it("says what a latched modifier will do", () => {
    render(<KeyPad onKey={vi.fn()} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Ctrl" }));
    fireEvent.click(screen.getByRole("button", { name: "Shift" }));
    expect(screen.getByText(/Ctrl \+ Shift \+ the next key/)).toBeInTheDocument();
  });

  it("is inert while disconnected", () => {
    const onKey = vi.fn();
    render(<KeyPad onKey={onKey} disabled />);
    fireEvent.click(screen.getByRole("button", { name: "Key esc" }));
    expect(onKey).not.toHaveBeenCalled();
  });
});

describe("TouchPad", () => {
  const actions = (onPointer: ReturnType<typeof vi.fn>) => onPointer.mock.calls.map(([e]) => (e as { action?: string }).action).filter(Boolean);

  it("says while it drags, and lets go when the finger lifts or the page is left", () => {
    vi.useFakeTimers();
    try {
      const onPointer = vi.fn();
      render(<TouchPad onPointer={onPointer} disabled={false} />);
      const pad = screen.getByTestId("touchpad");
      const hold = () => {
        fireEvent.pointerDown(pad, { pointerId: 1, clientX: 10, clientY: 10 });
        act(() => void vi.advanceTimersByTime(700));
      };
      hold();
      expect(screen.getByText(/Dragging/)).toBeInTheDocument();
      fireEvent.pointerUp(pad, { pointerId: 1, clientX: 10, clientY: 10 });
      expect(screen.queryByText(/Dragging/)).toBeNull();
      act(() => void vi.advanceTimersByTime(3000));
      for (const leave of [() => fireEvent.blur(window), () => fireEvent.lostPointerCapture(pad, { pointerId: 1 })]) {
        onPointer.mockClear();
        hold();
        act(() => void leave());
        expect(actions(onPointer)).toEqual(["drag_start", "drag_end"]);
        expect(screen.queryByText(/Dragging/)).toBeNull();
        act(() => void vi.advanceTimersByTime(3000));
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("press and hold to drag can be switched off, and stays off", () => {
    vi.useFakeTimers();
    try {
      const onPointer = vi.fn();
      const { unmount } = render(<TouchPad onPointer={onPointer} disabled={false} />);
      fireEvent.click(screen.getByRole("switch", { name: "Press and hold to drag" }));
      unmount();
      render(<TouchPad onPointer={onPointer} disabled={false} />);
      expect(screen.getByRole("switch", { name: "Press and hold to drag" })).not.toBeChecked();
      fireEvent.pointerDown(screen.getByTestId("touchpad"), { pointerId: 1, clientX: 10, clientY: 10 });
      act(() => void vi.advanceTimersByTime(3000));
      expect(actions(onPointer)).toEqual([]);
    } finally {
      vi.useRealTimers();
      localStorage.clear();
    }
  });

  it("tapping the pad clicks; the buttons send a right click and scroll notches", () => {
    const onPointer = vi.fn();
    render(<TouchPad onPointer={onPointer} disabled={false} />);
    const pad = screen.getByTestId("touchpad");
    fireEvent.pointerDown(pad, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(pad, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(onPointer).toHaveBeenCalledWith({ action: "click" });
    fireEvent.click(screen.getByRole("button", { name: "Right click" }));
    expect(onPointer).toHaveBeenCalledWith({ action: "right_click" });
    // the plain click buttons are gone: tapping the pad is the click
    expect(screen.queryByRole("button", { name: /Left click|Double click/ })).toBeNull();
    const down = screen.getByRole("button", { name: "Scroll down" });
    fireEvent.pointerDown(down);
    fireEvent.pointerUp(down);
    expect(onPointer).toHaveBeenCalledWith({ scroll: 1 });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Scroll up" }));
    fireEvent.pointerUp(screen.getByRole("button", { name: "Scroll up" }));
    expect(onPointer).toHaveBeenCalledWith({ scroll: -1 });
  });

  it("holding a scroll button keeps scrolling slowly until it is released", () => {
    vi.useFakeTimers();
    try {
      const onPointer = vi.fn();
      render(<TouchPad onPointer={onPointer} disabled={false} />);
      const down = screen.getByRole("button", { name: "Scroll down" });
      fireEvent.pointerDown(down);
      expect(onPointer).toHaveBeenCalledTimes(1);
      act(() => void vi.advanceTimersByTime(SCROLL_HOLD_DELAY_MS - 50));
      expect(onPointer).toHaveBeenCalledTimes(1); // a quick tap is one notch only
      act(() => void vi.advanceTimersByTime(50 + SCROLL_REPEAT_MS * 3));
      expect(onPointer).toHaveBeenCalledTimes(5);
      fireEvent.pointerUp(down);
      act(() => void vi.advanceTimersByTime(SCROLL_REPEAT_MS * 5));
      expect(onPointer).toHaveBeenCalledTimes(5); // released: no more notches
      expect(onPointer.mock.calls.every((c) => c[0].scroll === 1)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores touches while disconnected", () => {
    const onPointer = vi.fn();
    render(<TouchPad onPointer={onPointer} disabled />);
    const pad = screen.getByTestId("touchpad");
    fireEvent.pointerDown(pad, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(pad, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(onPointer).not.toHaveBeenCalled();
  });
});
