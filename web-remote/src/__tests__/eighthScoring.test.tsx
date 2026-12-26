import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FriendsBar } from "../components/FriendsBar";
import { NowPlayingCard } from "../components/NowPlayingCard";
import { OpenLink } from "../components/OpenLink";
import { PairPanel } from "../components/PairPanel";
import { QRScanner } from "../components/QRScanner";
import { COLLAPSED_ROWS, TabList, steady } from "../components/TabList";
import { timerAgain } from "../utils/timerAgain";
import { Toasts } from "../components/Toasts";
import { VolumeSlider } from "../components/VolumeSlider";
import type { NowPlaying, TabEntry } from "../contracts.gen";
import { initialView, roomReducer, type RoomAction, type RoomView, type Toast } from "../state/roomReducer";
import { incoming } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// ---- the open tabs

const tab = (id: string, active = false): TabEntry => ({ id, title: `Page ${id}`, url: `https://${id.toLowerCase()}.example/`, active });
const tabProps = { disabled: false, onShow: vi.fn(), onClose: vi.fn(), onNewTab: vi.fn() };
const titles = () => screen.getAllByRole("listitem").map((li) => li.textContent?.match(/Page \w+/)?.[0]);
const onScreen = () => screen.getAllByRole("listitem").filter((li) => li.textContent?.includes("On screen")).map((li) => li.textContent?.match(/Page \w+/)?.[0]);

it("a tab that is tapped stays under the thumb and is the one on screen, whatever order the TV lists", () => {
  const { rerender } = render(<TabList {...tabProps} tabs={[tab("A", true), tab("B"), tab("C")]} />);
  fireEvent.click(screen.getByRole("button", { name: /Page C .*show on the TV/ }));
  expect(onScreen()).toEqual(["Page C"]);
  rerender(<TabList {...tabProps} tabs={[tab("C"), tab("A", true), tab("B")]} />); // reordered, not yet reported
  expect(onScreen()).toEqual(["Page C"]);
  rerender(<TabList {...tabProps} tabs={[tab("C", true), tab("A"), tab("B")]} />);
  expect(onScreen()).toEqual(["Page C"]);
  expect(titles()).toEqual(["Page A", "Page B", "Page C"]);
  rerender(<TabList {...tabProps} tabs={[tab("B", true), tab("C"), tab("A")]} />); // a friend's choice counts at once
  expect(onScreen()).toEqual(["Page B"]);
});

it("the tab on screen is never folded away", () => {
  const many = Array.from({ length: COLLAPSED_ROWS + 2 }, (_, i) => tab(`T${i}`, i === 0));
  const { rerender } = render(<TabList {...tabProps} tabs={many} />);
  const last = `T${COLLAPSED_ROWS + 1}`;
  rerender(<TabList {...tabProps} tabs={many.map((t) => ({ ...t, active: t.id === last }))} />);
  expect(onScreen()).toEqual([`Page ${last}`]);
  expect(screen.getAllByRole("listitem")).toHaveLength(COLLAPSED_ROWS);
});

it("new tabs go where the TV lists them", () => {
  expect(steady(["A", "B", "C"], ["N", "C", "A"])).toEqual(["A", "N", "C"]);
  expect(steady(["A"], ["A", "X", "Y"])).toEqual(["A", "X", "Y"]);
  expect(steady([], ["X", "Y"])).toEqual(["X", "Y"]);
});

// ---- the clock

const film = (over: Partial<NowPlaying> = {}): NowPlaying => ({ title: "Alien", app: "youtube", is_playing: true, position_s: 60, duration_s: 6000, ...over }) as NowPlaying;
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("after a skip the clock runs on from there, through the TV's late reports", () => {
  const { rerender } = render(<NowPlayingCard playing={film()} pending={null} jump={{ by: 10, n: 0 }} onSeek={vi.fn()} />);
  rerender(<NowPlayingCard playing={film()} pending={null} jump={{ by: 10, n: 1 }} onSeek={vi.fn()} />);
  expect(screen.getByText("1:10")).toBeInTheDocument();
  wait(1000);
  expect(screen.getByText("1:11")).toBeInTheDocument(); // it does not stand still
  rerender(<NowPlayingCard playing={film({ position_s: 61 })} pending={null} jump={{ by: 10, n: 1 }} onSeek={vi.fn()} />); // from before the skip
  expect(screen.getByText("1:11")).toBeInTheDocument();
  rerender(<NowPlayingCard playing={film({ position_s: 71 })} pending={null} jump={{ by: 10, n: 1 }} onSeek={vi.fn()} />);
  wait(3000);
  expect(screen.getByText("1:14")).toBeInTheDocument();
});

it("a skip that never happened on the TV is taken back", () => {
  const { rerender } = render(<NowPlayingCard playing={film()} pending={null} jump={{ by: 10, n: 0 }} onSeek={vi.fn()} />);
  rerender(<NowPlayingCard playing={film()} pending={null} jump={{ by: 10, n: 1 }} onSeek={vi.fn()} />);
  wait(3000);
  expect(screen.getByText("1:03")).toBeInTheDocument();
});

// ---- the volume

it("a friend's volume shows at once, an old report of my own does not", () => {
  const p = { muted: false, disabled: false, onLevel: vi.fn(), onToggleMute: vi.fn() };
  const { rerender } = render(<VolumeSlider {...p} level={40} />);
  const bar = screen.getByRole("slider", { name: "Volume" });
  fireEvent.keyDown(bar, { key: "PageUp" });
  fireEvent.keyDown(bar, { key: "PageUp" });
  expect(bar).toHaveAttribute("aria-valuenow", "60");
  rerender(<VolumeSlider {...p} level={50} />); // the first of my two, late
  expect(bar).toHaveAttribute("aria-valuenow", "60");
  rerender(<VolumeSlider {...p} level={15} />); // somebody else's
  expect(bar).toHaveAttribute("aria-valuenow", "15");
});

// ---- timers

const run = (view: RoomView, ...actions: RoomAction[]): RoomView => actions.reduce(roomReducer, view);
const result = (command_id: string, message: string, ok = true): RoomAction => ({ type: "msg", msg: incoming("cmd.result", { command_id, ok, message }) });
const bell = (text: string): RoomView => ({ ...initialView, toasts: [{ id: "b", kind: "info", text, mine: true, news: true, bell: true } as Toast] });

it("a finished timer is announced once", () => {
  expect(run(bell("Time's up: Pasta"), result("t1", "Time's up: Pasta")).toasts.map((t) => t.text)).toEqual(["Time's up: Pasta"]);
  // how the sleep timer went is the TV's to say
  const slept = run(bell("Sleep timer: time's up"), result("t2", "Sleep timer: nothing was playing"));
  expect(slept.toasts.map((t) => t.text)).toEqual(["Sleep timer: nothing was playing"]);
  expect(run(bell("Time's up: Pasta"), result("t3", "Time's up: Tea")).toasts).toHaveLength(2);
});

it("a cancelled timer can be started again with the time it had left", () => {
  const at = (action: string, label: string, left: number) => timerAgain({ timer_id: "x", action, label, ends_at: 1000 + left }, 1_000_000);
  expect(at("notify", "Pasta", 432)).toBe("set a pasta timer for 432 seconds");
  expect(at("notify", "10 minutes", 545)).toBe("timer 9 minutes and 5 seconds");
  expect(at("notify", "10 minutes", 45)).toBe("timer 45 seconds");
  expect(at("pause", "30 minutes", 1500)).toBe("sleep timer 25 minutes");
  expect(at("shutdown", "Shutting down", 60)).toBeUndefined();
  expect(at("notify", "Pasta", 2)).toBeUndefined();
  const gone = run(initialView, { type: "sent", messageId: "m", commandId: "c", button: "timer_cancel", undoTab: { say: "timer 9 minutes" } }, result("c", "Timer cancelled"));
  expect(gone.toasts).toMatchObject([{ text: "Timer cancelled", undoSay: "timer 9 minutes" }]);
  const say = vi.fn();
  render(<Toasts toasts={gone.toasts} onDismiss={vi.fn()} onUndo={say} />);
  fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
  expect(say).toHaveBeenCalledWith(expect.objectContaining({ undoSay: "timer 9 minutes" }));
});

it("Time's up can be closed", () => {
  const onDismiss = vi.fn();
  render(<Toasts toasts={bell("Time's up: Pasta").toasts} onDismiss={onDismiss} />);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(onDismiss).toHaveBeenCalledWith("b");
});

// ---- links, pairing, friends

it("anything typed in the link box can be sent, and what is no link is said to be none", () => {
  render(<OpenLink disabled={false} onOpen={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Link to open on the TV"), { target: { value: "hello there" } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(screen.getByText(/doesn't look like a web link/)).toBeInTheDocument();
});

it("a refused code is ready to be put right", () => {
  const p = { onScan: vi.fn(), onCode: vi.fn() };
  const { rerender } = render(<PairPanel {...p} />);
  fireEvent.click(screen.getByRole("button", { name: /Type the code/ }));
  const box = screen.getByLabelText("Pairing code");
  fireEvent.change(box, { target: { value: "K7QM4XPA" } });
  screen.getByRole("button", { name: "Pair" }).focus();
  rerender(<PairPanel {...p} refused="K7QM4XPA" />);
  expect(screen.getByLabelText("Pairing code")).toHaveFocus();
  expect(screen.getByText(/Invite a friend/)).toBeInTheDocument(); // the button's own words
});

it("only a phone that was paired hears that it may have been taken off", () => {
  const p = { connection: "rejected" as const, hasPairParams: false, onScan: vi.fn(), onCode: vi.fn() };
  const { rerender } = render(<QRScanner {...p} paired />);
  expect(screen.getByRole("alert")).toHaveTextContent(/An owner may have taken it off/);
  rerender(<QRScanner {...p} paired={false} />);
  expect(screen.getByRole("alert")).not.toHaveTextContent(/An owner/);
});

it("who has left stands apart from who is here", () => {
  const phone = (device_id: string, online: boolean) => ({ device_id, name: device_id, online, last_seen: 1, role: "guest" as const });
  render(<FriendsBar devices={[phone("Ann", true), phone("Bo", false)]} selfId="Ann" />);
  expect(screen.getByText("Connected · 1")).toBeInTheDocument();
  const [here, away] = screen.getAllByRole("list");
  expect(here).toHaveTextContent("Ann");
  expect(here).not.toHaveTextContent("Bo");
  expect(screen.getByRole("heading", { name: "Not here now" })).toBeInTheDocument();
  expect(away).toHaveTextContent("Bo");
});
