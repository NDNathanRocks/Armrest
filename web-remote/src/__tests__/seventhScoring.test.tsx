import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommandBar } from "../components/CommandBar";
import { FriendsBar, initials } from "../components/FriendsBar";
import { NowPlayingCard } from "../components/NowPlayingCard";
import { Toasts } from "../components/Toasts";
import { VolumeSlider } from "../components/VolumeSlider";
import { initialView, roomReducer } from "../state/roomReducer";
import { incoming } from "./helpers";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

const film = { title: "Lofi Girl", source: "youtube" as const, is_playing: true, position_s: 60, duration_s: 600 };

it("Pause stops the clock where it is, and Play goes on from there", () => {
  const { rerender } = render(<NowPlayingCard playing={film} pending={null} />);
  wait(5000);
  rerender(<NowPlayingCard playing={{ ...film, is_playing: false }} pending={null} />); // the thumb, before the TV
  expect(screen.getByText("1:05")).toBeInTheDocument();
  wait(4000);
  expect(screen.getByText("1:05")).toBeInTheDocument();
  rerender(<NowPlayingCard playing={film} pending={null} />);
  wait(2000);
  expect(screen.getByText("1:07")).toBeInTheDocument();
});

it("a report that is a second behind does not turn the clock back, a real jump does", () => {
  const { rerender } = render(<NowPlayingCard playing={film} pending={null} />);
  wait(5000);
  rerender(<NowPlayingCard playing={{ ...film, position_s: 64 }} pending={null} />);
  expect(screen.getByText("1:05")).toBeInTheDocument();
  rerender(<NowPlayingCard playing={{ ...film, position_s: 20 }} pending={null} />);
  expect(screen.getByText("0:20")).toBeInTheDocument();
});

it("muted says so, and keeps the level for later", () => {
  render(<VolumeSlider level={40} muted disabled={false} onLevel={vi.fn()} onToggleMute={vi.fn()} />);
  expect(screen.getByText("Muted")).toBeInTheDocument();
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "40 percent, muted");
});

it("initials are letters, whatever the browser adds to a phone's name", () => {
  expect(initials("iPhone (2)")).toBe("I");
  expect(initials("Phone (Bob)")).toBe("PB");
  expect(initials("Pixel 9 Pro")).toBe("PP");
  expect(initials("42")).toBe("4");
});

it("nobody is called connected while the TV cannot be reached", () => {
  const ann = { device_id: "a", name: "Ann", online: true, last_seen: 0 };
  const { rerender } = render(<FriendsBar devices={[ann]} selfId={null} unknown />);
  expect(screen.getByRole("heading")).toHaveTextContent(/^Phones$/);
  expect(screen.queryByText("online")).toBeNull();
  rerender(<FriendsBar devices={[ann]} selfId={null} />);
  expect(screen.getByRole("heading")).toHaveTextContent("Connected \u00b7 1");
});

it("why the words did nothing stands under them, until they are changed", () => {
  const sent = roomReducer({ ...initialView, connection: "online" }, { type: "sent", commandId: "c1", label: "x", at: 1, text: "blorp" } as never);
  const failed = roomReducer(sent, { type: "msg", msg: incoming("cmd.result", { command_id: "c1", ok: false, message: "Sorry, I did not catch that." }) });
  expect(failed.toasts[0]).toMatchObject({ kind: "error", typed: true });

  const onAnswered = vi.fn();
  const voice = { supported: true, active: false, armed: false, engine: "record", disarm: vi.fn(), toggle: vi.fn() } as never;
  const props = { disabled: false, voice, micMode: "tap" as const, onSend: () => true, onAnswered };
  const { rerender } = render(<CommandBar {...props} />);
  rerender(<CommandBar {...props} failed={failed.failed} trouble={failed.toasts[0]} />);
  expect(screen.getByText("Sorry, I did not catch that.")).toBeInTheDocument();
  const field = screen.getByLabelText("Type a command");
  expect(field).toHaveValue("blorp");
  fireEvent.change(field, { target: { value: "blorp!" } });
  expect(onAnswered).toHaveBeenCalledWith(failed.toasts[0]!.id);
});

it("a question clears the answer to the words before it", () => {
  const send = (view: typeof initialView, commandId: string) => roomReducer(view, { type: "sent", commandId, label: "x", at: 1, text: "timer" } as never);
  const done = roomReducer(send(initialView, "c1"), { type: "msg", msg: incoming("cmd.result", { command_id: "c1", ok: true, message: "Opened Netflix" }) });
  expect(done.toasts).toHaveLength(1);
  const asked = roomReducer(send(done, "c2"), { type: "msg", msg: incoming("cmd.result", { command_id: "c2", ok: true, message: "How long?", ask: { question: "How long?", choices: ["Timer 5 minutes"] } } as never) });
  expect(asked.ask).toMatchObject({ question: "How long?" });
  expect(asked.toasts).toHaveLength(0);
});

it("a timer that ran out rings", () => {
  render(<Toasts toasts={[{ id: "t", kind: "info", text: "Time's up: Pasta", mine: true, news: true, bell: true }]} onDismiss={vi.fn()} />);
  expect(screen.getByText("Time's up: Pasta").parentElement!.querySelector(".ring-bell")).not.toBeNull();
});
