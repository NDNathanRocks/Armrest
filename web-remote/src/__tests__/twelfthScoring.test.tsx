import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { FriendsBar } from "../components/FriendsBar";
import { isBrokenLink } from "../components/QRScanner";
import { QuestionCard, shortChoice } from "../components/QuestionCard";
import { initialView, roomReducer, type RoomView } from "../state/roomReducer";
import { timerAgain } from "../utils/timerAgain";
import { undoSaid } from "../utils/undoByWords";
import { FakeSocket, incoming } from "./helpers";

beforeEach(() => {
  localStorage.clear();
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const phone = (device_id: string, name: string, role: "owner" | "guest" = "guest", online = true) => ({ device_id, name, role, online, last_seen: 1 });
const room = {
  pc_online: true,
  rev: 1,
  daemon_version: "0.9.0",
  volume: 45,
  agent: { kind: "windows", name: "PC", capabilities: ["timers", "timer_cancel", "sliders", "tabs", "tab_list", "tab_reopen"] },
  devices: [phone("dev-7", "iPhone", "owner")],
};
async function returning(over: Record<string, unknown> = {}) {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  await act(async () => FakeSocket.last.receive(incoming("state.snapshot", { ...room, ...over } as never)));
}
type Sent = { type: string; payload: { command_id: string; action?: string; args?: Record<string, unknown>; text?: string } };
const commands = () => (FakeSocket.last.sent as unknown as Sent[]).filter((m) => m.type.startsWith("cmd."));
let rev = 1;
const patch = (over: Record<string, unknown>) => act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: ++rev, ...over } as never)));
const answer = (message: string, ok = true, more: Record<string, unknown> = {}) =>
  act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: commands().at(-1)!.payload.command_id, ok, message, tier_used: "os", latency_ms: 5, ...more } as never)));
const type = (words: string) => {
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: words } });
  fireEvent.submit(screen.getByLabelText("Type a command").closest("form")!);
};
beforeEach(() => {
  rev = 1;
});

describe("the word undo", () => {
  it("takes back a volume", async () => {
    await returning();
    type("volume 20");
    await patch({ volume: 20 });
    await answer("Volume 20%");
    type("undo");
    expect(commands().at(-1)!.payload).toMatchObject({ action: "volume_set", args: { level: 45 } });
    type("undo");
    expect(commands()).toHaveLength(2);
    expect(screen.getByText("Nothing to undo right now")).toBeTruthy();
  });

  it("takes back a timer that was just set, and opens a tab again", async () => {
    await returning({ tabs: [{ id: "A", title: "One", url: "https://a.example/", active: true }] });
    type("set a timer for 25 minutes for the laundry");
    await patch({ timers: [{ timer_id: "t9", action: "notify", label: "Laundry", ends_at: 1500 }] });
    await answer("Laundry timer set for 25 minutes");
    type("undo");
    expect(commands().at(-1)!.payload).toMatchObject({ action: "timer_cancel", args: { timer_id: "t9" } });
    type("close the tab");
    await patch({ tabs: [] });
    await answer("Tab closed");
    type("undo that");
    expect(commands().at(-1)!.payload).toMatchObject({ action: "tab_reopen", args: { tab_id: "A" } });
  });

  it("says what cannot be undone", async () => {
    await returning();
    type("search the web for cats");
    await answer("Searching the web for cats");
    type("undo");
    expect(screen.getByText("I can't undo “search the web for cats”")).toBeTruthy();
  });

  it("knows a jump from a film that plays on, and leaves a friend's change alone", () => {
    const playing = (position_s: number, is_playing = true) => ({ title: "Dune", is_playing, position_s, duration_s: 7200 });
    const base = { volume: 40, muted: false, timers: [], tabs: [], now_playing: playing(100) };
    // the TV said 100 a while ago; the film was at 108 when the words went out
    const undo = (text: string, over: Partial<typeof base>, place: number, now: number) => undoSaid({ text, at: 0, room: base, place: 108 }, { ...base, ...over }, place, now);
    expect(undo("skip 5 minutes", { now_playing: playing(410) }, 418, 10_000)).toEqual({ kind: "seek", to: 108 });
    expect(undo("rewind 10 seconds", { now_playing: playing(98) }, 100, 2000)).toEqual({ kind: "seek", to: 108 });
    for (const jump of ["go to 10 minutes", "go to 25:43", "go to minute 12", "back to 25:43", "back 30 seconds", "back 10s", "play from 10:00"])
      expect(undo(jump, { now_playing: playing(1543) }, 1543, 2000), jump).toEqual({ kind: "seek", to: 108 });
    expect(undo("skip 5 minutes", { now_playing: playing(110) }, 118, 10_000)).toBeNull();
    expect(undo("add 10 minutes to the pasta timer", { now_playing: playing(300) }, 300, 8000)).toBeNull();
    expect(undo("set the volume back to 30 seconds", { now_playing: playing(110) }, 118, 10_000)).toBeNull();
    expect(undo("pause", { now_playing: playing(104, false) }, 104, 4000)).toEqual({ kind: "play" });
    expect(undo("pause", { volume: 10 }, 112, 4000)).toBeNull();
    expect(undo("mute", { muted: true }, 112, 4000)).toEqual({ kind: "mute" });
    for (const loud of ["vol 45", "turn it all the way up"]) expect(undo(loud, { volume: 100 }, 112, 4000), loud).toEqual({ kind: "volume", level: 40 });
    const answer = { text: "40", at: 0, room: base, place: 108 };
    expect(undoSaid({ ...answer, asked: "How loud?" }, { ...base, volume: 70 }, 112, 4000)).toEqual({ kind: "volume", level: 40 });
    expect(undoSaid(answer, { ...base, volume: 70 }, 112, 4000)).toBeNull();
  });
});

describe("what was not understood", () => {
  const lost = async () => {
    await returning();
    type("the raccoon one");
    await answer("Sorry, I did not catch that.", false, { suggest: { label: "Search YouTube for “the raccoon one”", text: "search youtube for the raccoon one" } });
  };

  it("is said in the command box, with the one tap that may help", async () => {
    await lost();
    const pill = screen.getByTestId("command-pill");
    expect(within(pill).getByText("Sorry, I did not catch that.")).toBeTruthy();
    fireEvent.click(within(pill).getByRole("button", { name: /Search YouTube/ }));
    expect(commands().at(-1)!.payload.text).toBe("search youtube for the raccoon one");
    expect(screen.getByLabelText("Type a command")).toHaveProperty("value", "");
  });

  it("does not follow you to the next page", async () => {
    await lost();
    fireEvent.click(screen.getByRole("tab", { name: /Browse/ }));
    expect(screen.queryByText("Sorry, I did not catch that.")).toBeNull();
  });

  it("makes way when the connection goes", () => {
    const offer = { id: "s", kind: "error" as const, text: "Sorry", mine: true, suggest: { label: "Search", text: "x" } };
    const view: RoomView = { ...initialView, connection: "online", toasts: [offer] };
    expect(roomReducer(view, { type: "connection", connection: "offline" }).toasts).toEqual([]);
  });
});

it("a page of results is still there after the volume was changed", async () => {
  await returning();
  type("search youtube for cats");
  await answer("Showing results for cats");
  type("volume 30");
  await answer("Volume 30%");
  expect(screen.getByText(/play the first one/)).toBeTruthy();
  type("open netflix");
  await answer("Opened Netflix");
  expect(screen.queryByText(/play the first one/)).toBeNull();
});

it("every answer fits on the card, and says itself in full to a reader", () => {
  expect(["Timer 5 minutes", "Sleep timer 1 hour", "Cancel the Pasta timer", "Cancel all timers", "Add 5 minutes to the sleep timer", "Volume 20", "Mute", "Play lofi"].map((c) => shortChoice(c, c.startsWith("V") ? "How loud?" : ""))).toEqual([
    "5 minutes", "1 hour", "Pasta", "All of them", "Sleep", "20%", "Mute", "Play lofi",
  ]);
  const onAnswer = vi.fn();
  const ask = { id: "q", question: "Which timer?", choices: ["Cancel the Pasta timer", "Cancel all timers"], listen: false, expiresMs: 1000 };
  render(<QuestionCard ask={ask} disabled={false} listening={false} onAnswer={onAnswer} onDismiss={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Cancel the Pasta timer" }));
  expect(onAnswer).toHaveBeenCalledWith("Cancel the Pasta timer");
});

it("the choice for a phone opens before the phones that are not here", () => {
  render(<FriendsBar devices={[phone("a", "Me", "owner"), phone("b", "Maria"), phone("c", "Old one", "guest", false)]} selfId="a" onRole={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: /Maria/ }));
  const panel = screen.getByRole("group", { name: "Maria" });
  expect(panel.compareDocumentPosition(screen.getByText("Not here now")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("a reminder comes back with its words, and a screen timer comes back", () => {
  const again = (label: string, action: "notify" | "sleep_display" | "pause" = "notify") => timerAgain({ timer_id: "x", action, label, ends_at: 480 }, 0);
  expect(again("Take the pizza out of the oven")).toBe("remind me in 8 minutes to take the pizza out of the oven");
  expect(again("Call mom's doctor")).toBe("remind me in 8 minutes to call mom's doctor");
  expect(again("30 minutes", "sleep_display")).toBe("turn off the tv in 8 minutes");
  expect([again("7:30 pm"), again("Noon"), again("11 pm", "pause"), again("11:30 pm", "sleep_display")]).toEqual(["set an alarm for 7:30 pm", "set an alarm for noon", "pause at 11 pm", "turn off the tv at 11:30 pm"]);
});

it("a link with a part missing says so", () => {
  expect(isBrokenLink("?room=abc")).toBe(true);
  expect(isBrokenLink("?code=1")).toBe(true);
  expect(isBrokenLink("")).toBe(false);
  expect(isBrokenLink("?do=play_pause")).toBe(false);
  window.history.replaceState(null, "", "/?room=abc");
  render(<App />);
  return waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Part of that link is missing/), { timeout: 3000 });
});
