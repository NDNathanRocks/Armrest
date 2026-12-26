import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandBar } from "../components/CommandBar";
import { badgeInfo } from "../components/ConnectionBadge";
import { phoneColour, phoneNames } from "../components/FriendsBar";
import { LogPanel, logToText } from "../components/LogPanel";
import { QRScanner } from "../components/QRScanner";
import { GLANCE_MS, Toasts } from "../components/Toasts";
import type { Speech } from "../hooks/useSpeech";
import { initialView, roomReducer, selectDevices, type RoomAction, type RoomView } from "../state/roomReducer";
import { crossFade } from "../utils/theme";
import { incoming } from "./helpers";

const run = (view: RoomView, ...actions: RoomAction[]): RoomView => actions.reduce(roomReducer, view);
const result = (id: string, ok: boolean, message: string, by?: string): RoomAction => ({
  type: "msg",
  msg: incoming("cmd.result", { command_id: id, ok, message, ...(by ? { by } : {}) }),
});
const pressed = (id: string, button: string): RoomAction => ({ type: "sent", messageId: `m-${id}`, commandId: id, button });
const playing = { ...initialView, room: { ...initialView.room, now_playing: { title: "Lofi", source: "youtube", is_playing: true, position_s: 1, duration_s: 9 } } } as RoomView;

describe("several phones, one TV", () => {
  it("what went wrong on a friend's phone is told there, and nowhere else", () => {
    const v = run(initialView, result("theirs", false, "Guests can't do that.", "dev-2"));
    expect(v.toasts).toEqual([]);
    expect(v.log).toEqual([]);
    const rejected = run(initialView, { type: "msg", msg: incoming("cmd.ack", { command_id: "theirs", status: "rejected", reason: "rate_limited" }) });
    expect(rejected.toasts).toEqual([]);
  });

  it("what nobody asked for (a sleep timer) and an older TV's answers are still shown", () => {
    expect(run(initialView, result("t", false, "This page can't be paused from here.")).toasts).toHaveLength(1);
  });

  it("a friend's doing carries the friend's name, in the message and in Activity", () => {
    const v = run(initialView, result("theirs", true, "Paused", "dev-2"));
    const names = new Map([["dev-2", "Sam's iPhone"]]);
    const { unmount } = render(<Toasts toasts={v.toasts} names={names} onDismiss={vi.fn()} />);
    expect(screen.getByRole("listitem")).toHaveTextContent("Sam's iPhone: Paused");
    unmount();
    render(<LogPanel entries={v.log} names={names} onClear={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Sam's iPhone:")).toBeInTheDocument();
  });

  it("an answer that comes after this phone gave up waiting is still its own", () => {
    const v = run(initialView, { ...pressed("c1", "next"), at: 1 } as RoomAction, { type: "expire", now: 99_000, maxAgeMs: 1 }, result("c1", false, "Too late", "me"));
    expect(v.toasts.at(-1)).toMatchObject({ text: "Too late" });
    expect(v.toasts.at(-1)?.by).toBeUndefined();
  });

  it("a second iPhone never renames the first, not even for a moment", () => {
    const d = (device_id: string, role?: "guest") => ({ device_id, name: "iPhone", online: true, last_seen: 1, ...(role ? { role } : {}) });
    const names = phoneNames([d("a-new"), d("z-old", "guest")] as never);
    expect(names.get("z-old")).toBe("iPhone");
    expect(names.get("a-new")).toBe("iPhone 2");
  });

  it("phones that are here together get colours far apart", () => {
    const ids = ["p-1", "p-2", "p-3", "p-4"];
    const hue = (id: string) => Number(/ ([\d.]+)\)$/.exec(phoneColour(id, ids))?.[1]);
    const hues = ids.map(hue);
    for (const [i, a] of hues.entries()) for (const b of hues.slice(i + 1)) expect(Math.min(Math.abs(a - b), 360 - Math.abs(a - b))).toBeGreaterThan(40);
  });

  it("takes the names the TV gives", () => {
    const view = {
      ...initialView,
      relayDevices: [{ device_id: "a", name: "iPhone", online: true, last_seen: 1 }],
      room: { ...initialView.room, devices: [{ device_id: "a", name: "iPhone 2", online: true, last_seen: 1, role: "guest" }] },
    } as unknown as RoomView;
    expect(selectDevices(view)[0]).toMatchObject({ name: "iPhone 2", role: "guest" });
  });

  it("news about this phone stays while friends press on", () => {
    const v = run(
      initialView,
      result("a", true, "Pixel is now an owner", "dev-2"),
      { type: "toast", toast: { id: "n", kind: "info", text: "You're an owner now.", mine: true, news: true } },
      result("b", true, "Paused", "dev-2"),
    );
    expect(v.toasts.map((t) => t.text)).toEqual(["You're an owner now."]);
  });
});

describe("a press that shows its own effect", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is only said to a screen reader; without a player to show it, it is said to all", () => {
    const v = run(playing, pressed("c1", "play_pause"), result("c1", true, "Paused", "me"));
    expect(v.toasts[0]).toMatchObject({ text: "Paused", quiet: true });
    const onDismiss = vi.fn();
    render(<Toasts toasts={v.toasts} onDismiss={onDismiss} />);
    expect(screen.getByRole("listitem")).toHaveClass("sr-only");
    act(() => void vi.advanceTimersByTime(GLANCE_MS));
    expect(onDismiss).toHaveBeenCalledWith(v.toasts[0]!.id);
    expect(run(initialView, pressed("c1", "play_pause"), result("c1", true, "Paused", "me")).toasts[0]?.quiet).toBeUndefined();
  });

  it("a problem is always shown, and the same one twice is one", () => {
    const v = run(playing, pressed("c1", "play_pause"), result("c1", false, "Nope", "me"), pressed("c2", "play_pause"), result("c2", false, "Nope", "me"));
    expect(v.toasts).toHaveLength(1);
    expect(v.toasts[0]).toMatchObject({ kind: "error", text: "Nope" });
  });

  it("a friend's doing goes into the header's place when it has one, this phone's own stays near the thumb", () => {
    const header = document.body.appendChild(document.createElement("div"));
    const v = run(initialView, pressed("c1", "fullscreen"), result("c1", true, "Full screen", "me"));
    const { rerender } = render(<Toasts toasts={v.toasts} header={header} place="foot" onDismiss={vi.fn()} />);
    expect(screen.getByText("Full screen")).toBeInTheDocument();
    expect(header).toHaveTextContent("");
    rerender(<Toasts toasts={run(v, result("c2", true, "Paused", "friend")).toasts} header={header} place="foot" onDismiss={vi.fn()} />);
    expect(header).toHaveTextContent("Paused");
    header.remove();
  });
});

const voice = { supported: true, engine: "record", active: false, armed: false, elapsedMs: 0, toggle: vi.fn(), disarm: vi.fn() } as unknown as Speech;

it("words that did not work leave the mic in reach, can be cleared, and typing replaces them", () => {
  const { rerender } = render(<CommandBar disabled={false} voice={voice} micMode="tap" onSend={vi.fn()} />);
  rerender(<CommandBar disabled={false} voice={voice} micMode="tap" onSend={vi.fn()} failed={{ id: "f", text: "florble" }} />);
  const field = screen.getByLabelText<HTMLInputElement>("Type a command");
  expect(field).toHaveValue("florble");
  expect(screen.getByRole("button", { name: "Tap to talk" })).toBeEnabled();
  fireEvent.focus(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, 7]);
  fireEvent.change(field, { target: { value: "florble it" } });
  expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
});

it("the clear button empties the field", () => {
  const { rerender } = render(<CommandBar disabled={false} voice={voice} micMode="tap" onSend={vi.fn()} />);
  rerender(<CommandBar disabled={false} voice={voice} micMode="tap" onSend={vi.fn()} failed={{ id: "f", text: "florble" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(screen.getByLabelText("Type a command")).toHaveValue("");
});

it("says when it is the phone that has no network", () => {
  expect(badgeInfo({ ...initialView, connection: "offline" }, "cloud", true).label).toBe("Phone is offline");
  expect(badgeInfo({ ...initialView, connection: "online", relayPcOnline: true }, "cloud", true).label).toBe("Connected");
  render(<QRScanner connection="unreachable" hasPairParams={false} paired phoneOffline onScan={vi.fn()} onCode={vi.fn()} />);
  expect(screen.getByRole("heading")).toHaveTextContent("This phone is offline");
});

it("after a refused code the form stays put while the next one is tried", () => {
  const props = { hasPairParams: false, paired: false, onScan: vi.fn(), onCode: vi.fn() };
  const { rerender } = render(<QRScanner {...props} connection="idle" />);
  const tried = { code: "ZZZZ9999", invite: false };
  fireEvent.click(screen.getByRole("button", { name: /Type the code instead/ }));
  fireEvent.change(screen.getByLabelText("Pairing code"), { target: { value: "ZZZZ9999" } });
  fireEvent.click(screen.getByRole("button", { name: "Pair" }));
  rerender(<QRScanner {...props} connection="connecting" pairing tried={tried} />);
  const field = screen.getByLabelText("Pairing code");
  expect(screen.getByRole("button", { name: "Pairing…" })).toBeDisabled();
  expect(screen.queryByRole("alert")).toBeNull();
  rerender(<QRScanner {...props} connection="idle" tried={tried} />);
  expect(screen.getByLabelText("Pairing code")).toBe(field);
  expect(screen.getByRole("alert")).toBeInTheDocument();
});

it("Activity keeps the technical line for the copied report", () => {
  const v = run(initialView, pressed("c1", "next"), { type: "msg", msg: incoming("cmd.result", { command_id: "c1", ok: true, message: "Next", tier_used: "dom", latency_ms: 9 }) });
  render(<LogPanel entries={v.log} onClear={vi.fn()} onClose={vi.fn()} />);
  expect(screen.queryByText(/ 9 ms/)).toBeNull();
  expect(logToText(v.log)).toContain("on the page, 9 ms");
});

it("another theme cross-fades as one picture where the phone can, and just changes where not", async () => {
  const change = vi.fn();
  crossFade(change);
  expect(change).toHaveBeenCalledTimes(1);
  let end = () => undefined as void;
  const finished = new Promise<void>((done) => (end = done));
  const doc = { documentElement: document.documentElement, startViewTransition: (run: () => void) => (run(), { finished }) } as unknown as Document;
  crossFade(change, doc);
  expect(change).toHaveBeenCalledTimes(2);
  expect(document.documentElement).toHaveClass("theme-change");
  end();
  await finished;
  await Promise.resolve();
  await Promise.resolve();
  expect(document.documentElement).not.toHaveClass("theme-change");
});
