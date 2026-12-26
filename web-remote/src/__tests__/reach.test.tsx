/** Pairing that failed, a lost TV, timers, friends and the slim bar: always a way on. */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandBar } from "../components/CommandBar";
import { FriendsBar } from "../components/FriendsBar";
import { MiniPlayer } from "../components/MiniPlayer";
import { ViewStage } from "../components/ViewStage";
import { QRScanner } from "../components/QRScanner";
import { TimerList } from "../components/TimerList";
import { GLANCE_MS, Toasts, TOAST_MS } from "../components/Toasts";
import { useArrivals } from "../hooks/useArrivals";
import type { Speech } from "../hooks/useSpeech";
import type { DevicePresence } from "../protocol";

describe("a pairing code that is refused", () => {
  it("stays in the field, to be put right", () => {
    const onCode = vi.fn();
    const props = { hasPairParams: false, paired: false, onScan: vi.fn(), onCode };
    const tried = { code: "K7QM4XPB", invite: false };
    const { rerender } = render(<QRScanner connection="idle" {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /Type the code instead/ }));
    fireEvent.change(screen.getByLabelText("Pairing code"), { target: { value: "k7qm4xpb" } });
    fireEvent.click(screen.getByRole("button", { name: "Pair" }));
    rerender(<QRScanner connection="connecting" pairing tried={tried} {...props} />);
    rerender(<QRScanner connection="rejected" tried={tried} {...props} />);
    const box = screen.getByLabelText("Pairing code");
    expect(box).toHaveValue("K7QM-4XPB");
    expect(box).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(box, { target: { value: "k7qm4xpa" } });
    expect(box).toHaveAttribute("aria-invalid", "false");
    fireEvent.click(screen.getByRole("button", { name: "Pair" }));
    expect(onCode.mock.calls).toEqual([["K7QM4XPB", false], ["K7QM4XPA", false]]);
  });
});

describe("a TV that cannot be reached", () => {
  it("can be tried again now, or paired again", () => {
    const onRetry = vi.fn();
    render(<QRScanner connection="unreachable" hasPairParams={false} paired onScan={vi.fn()} onCode={vi.fn()} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "Try now" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Pair again" }));
    expect(screen.getByRole("button", { name: /Type the code instead/ })).toBeInTheDocument();
  });
});

describe("pairing again while the TV cannot be reached", () => {
  const props = { hasPairParams: false, paired: true, onScan: vi.fn(), onCode: vi.fn(), onRetry: vi.fn() };

  it("keeps the half-typed code through each new try, and goes once the TV answers", () => {
    const { rerender } = render(<QRScanner {...props} connection="unreachable" />);
    fireEvent.click(screen.getByRole("button", { name: "Pair again" }));
    fireEvent.click(screen.getByRole("button", { name: /Type the code instead/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Pairing code" }), { target: { value: "K7QM4" } });
    for (const connection of ["connecting", "offline", "connecting", "unreachable"] as const) {
      rerender(<QRScanner {...props} connection={connection} />);
      expect(screen.getByRole("textbox", { name: "Pairing code" })).toHaveValue("K7QM-4");
    }
    rerender(<QRScanner {...props} connection="online" />);
    expect(screen.queryByRole("textbox")).toBeNull();
    rerender(<QRScanner {...props} connection="connecting" />); // later, an ordinary reconnect
    expect(screen.queryByText("Can't reach your TV")).toBeNull();
  });
});

describe("messages", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("a short confirmation goes sooner than a problem, and has nothing to press", () => {
    const onDismiss = vi.fn();
    render(
      <Toasts
        toasts={[
          { id: "ok", kind: "ok", text: "Paused", mine: true },
          { id: "bad", kind: "error", text: "No tab", mine: true },
        ]}
        onDismiss={onDismiss}
      />,
    );
    const ok = screen.getByText("Paused").closest("li")!;
    expect(within(ok).queryByRole("button")).toBeNull();
    act(() => void vi.advanceTimersByTime(GLANCE_MS));
    expect(onDismiss.mock.calls).toEqual([["ok"]]);
    act(() => void vi.advanceTimersByTime(TOAST_MS - GLANCE_MS));
    expect(onDismiss).toHaveBeenLastCalledWith("bad");
  });
});

describe("timers", () => {
  const timers = [{ timer_id: "t1", label: "30 minutes", ends_at: 2_000, action: "pause" }];

  it("can be cancelled when the TV can do that", () => {
    const onCancel = vi.fn();
    const { rerender } = render(<TimerList timers={timers} now={() => 1_000_000} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel the timer: 30 minutes" }));
    expect(onCancel).toHaveBeenCalledWith("t1");
    rerender(<TimerList timers={timers} now={() => 1_000_000} />); // an older PC
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Sleep timer")).toBeInTheDocument();
  });
});

const phone = (id: string, online = true, last_seen = 1): DevicePresence => ({ device_id: id, name: `Phone ${id}`, online, last_seen, role: "guest" }) as DevicePresence;

describe("friends", () => {
  it("phones that left are folded away, the latest first", () => {
    const list = [phone("me"), ...[1, 2, 3, 4, 5].map((n) => phone(`old${n}`, false, n))];
    render(<FriendsBar devices={list} selfId="me" />);
    expect(screen.getByText("Phone old5")).toBeInTheDocument();
    expect(screen.queryByText("Phone old1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "4 more not here now" }));
    expect(screen.getByText("Phone old1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.queryByText("Phone old1")).toBeNull();
  });

  it("the choice for a phone opens under the names, without moving any of them", () => {
    render(<FriendsBar devices={[phone("me"), phone("a"), phone("b")]} selfId="me" onRole={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Phone a/ }));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    const choice = screen.getByRole("group", { name: "Phone a" });
    expect(screen.getByRole("list").compareDocumentPosition(choice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("greets a phone that joins, once, and nobody who was already there", () => {
    const joined = vi.fn();
    const Probe = ({ devices, ready = true }: { devices: DevicePresence[]; ready?: boolean }) => {
      useArrivals(devices, ready, "me", joined);
      return null;
    };
    const { rerender } = render(<Probe devices={[]} ready={false} />);
    rerender(<Probe devices={[phone("me"), phone("a")]} />);
    expect(joined).not.toHaveBeenCalled();
    rerender(<Probe devices={[phone("me"), phone("a"), phone("b")]} />);
    rerender(<Probe devices={[phone("me"), phone("a")]} />);
    rerender(<Probe devices={[phone("me"), phone("a"), phone("b")]} />); // it only lost its connection
    rerender(<Probe devices={[phone("a"), phone("c", false)]} />); // not here
    rerender(<Probe devices={[]} ready={false} />);
    rerender(<Probe devices={[phone("d")]} />); // joined while we were away
    expect(joined.mock.calls).toEqual([["Phone b", "b"]]);
  });
});

describe("the slim bar", () => {
  const playing = { title: "Lofi", source: "youtube" as const, is_playing: true, position_s: 1, duration_s: 9 };

  it("is not there until it is needed, then only while the big keys are away", () => {
    const onPress = vi.fn();
    const props = { playing, onPress, onOpen: vi.fn(), level: 40, muted: false };
    const { rerender } = render(<MiniPlayer {...props} shown={false} />);
    expect(screen.queryByText("Lofi")).toBeNull();
    rerender(<MiniPlayer {...props} shown />);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: "Louder" }));
    expect(onPress.mock.calls).toEqual([["play_pause"], ["vol_up"]]);
    expect(screen.getByText("Volume 40%")).toBeInTheDocument();
    rerender(<MiniPlayer {...props} level={50} shown />); // the TV has said how loud it is by now
    expect(screen.getByText("Volume 50%")).toBeInTheDocument();
    rerender(<MiniPlayer {...props} shown={false} />);
    expect(screen.getByLabelText("Playback bar")).toHaveAttribute("inert");
  });
});

describe("a command the TV did not understand", () => {
  const voice = { engine: "none", supported: false, active: false, elapsedMs: 0, armed: false, toggle: vi.fn(), cancel: vi.fn(), holdStart: vi.fn(), holdEnd: vi.fn(), arm: vi.fn() } as unknown as Speech;
  const bar = (failed: { id: string; text: string } | null) => <CommandBar disabled={false} voice={voice} micMode="tap" onSend={() => true} failed={failed} />;

  it("is back in the field, but never over something newly typed", () => {
    const { rerender } = render(bar(null));
    const field = () => screen.getByRole<HTMLInputElement>("textbox");
    rerender(bar({ id: "1", text: "paly lofi" }));
    expect(field()).toHaveValue("paly lofi");
    fireEvent.change(field(), { target: { value: "pause" } });
    rerender(bar({ id: "2", text: "something else" }));
    expect(field()).toHaveValue("pause");
  });
});

describe("a view sliding in", () => {
  it("is cut off at the screen's edge until the slide has really ended", () => {
    const { container } = render(
      <ViewStage>
        <div className="view">
          <span data-testid="row" />
        </div>
      </ViewStage>,
    );
    const stage = container.firstElementChild!;
    // jsdom has no AnimationEvent, so React listens there for the event's older name
    const ends = (el: Element) => fireEvent(el, new Event("webkitAnimationEnd", { bubbles: true }));
    expect(stage).toHaveClass("overflow-x-clip");
    ends(screen.getByTestId("row")); // something inside it
    expect(stage).toHaveClass("overflow-x-clip");
    ends(container.querySelector(".view")!);
    expect(stage).not.toHaveClass("overflow-x-clip"); // at rest a row that is too wide would show
  });
});
