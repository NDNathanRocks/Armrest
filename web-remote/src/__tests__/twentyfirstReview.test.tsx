import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { AskFirst } from "../components/AskFirst";
import { NameForm } from "../components/NameForm";
import { NextTimer, TimerList } from "../components/TimerList";
import { cancelledText, timerAgain, timersAgain } from "../utils/timerAgain";
import { FakeSocket, incoming } from "./helpers";

// The twenty-first full review and the sixteenth scoring (PREMIUM_PASS.md, BB and BC)
let rev = 1;
beforeEach(() => {
  localStorage.clear();
  FakeSocket.reset();
  rev = 1;
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => vi.unstubAllGlobals());

const phone = (id: string, name: string, role?: string) => ({ device_id: id, name, ...(role ? { role } : {}), online: true, last_seen: 1 });
const timer = (id: string, label: string, ends_at: number, over: Record<string, unknown> = {}) => ({ timer_id: id, action: "notify" as const, label, ends_at, ...over });
async function arriving(over: Record<string, unknown> = {}) {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  const agent = { kind: "windows", name: "PC", capabilities: ["timers", "timer_cancel", "timer_back", "sliders", "power", "touchpad", "display_sleep", "fullscreen", "tab_list"] };
  await act(async () => FakeSocket.last.receive(incoming("state.snapshot", { pc_online: true, rev: 1, volume: 45, daemon_version: "0.9.0", agent, devices: [phone("dev-7", "iPhone", "owner"), phone("x", "Maya", "guest")], ...over } as never)));
}
type Sent = { type: string; payload: { command_id: string; action?: string; text?: string } };
const commands = () => (FakeSocket.last.sent as unknown as Sent[]).filter((m) => m.type.startsWith("cmd."));
const last = () => commands().at(-1)!.payload;
const patch = (over: Record<string, unknown>) => act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: ++rev, ...over } as never)));
const answer = (message: string, over: Record<string, unknown> = {}) =>
  act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: last().command_id, ok: true, message, by: "dev-7", ...over } as never)));
const box = () => screen.getByLabelText("Type a command").closest("form")!;
const say = (text: string) => {
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: text } });
  fireEvent.submit(box());
};

it("the relay's plain name for a phone is not a new name for it", async () => {
  await arriving();
  await patch({ devices: [phone("dev-7", "iPhone"), phone("x", "iPhone")] }); // the PC is away: no roles
  expect(screen.queryByText(/is now/)).toBeNull();
  await patch({ devices: [phone("dev-7", "iPhone", "owner"), phone("x", "Maya", "guest")] }); // and back
  expect(screen.queryByText(/is now/)).toBeNull();
  await patch({ devices: [phone("dev-7", "iPhone", "owner"), phone("x", "Ana", "guest")] });
  expect(screen.getByText("Maya is now Ana")).toBeInTheDocument();
});

it("a named alarm is an alarm, and comes back as one", () => {
  const med = timer("m", "Medicine", 52_000, { alarm: true });
  render(<TimerList timers={[med]} now={() => 1_000_000} onCancel={vi.fn()} />);
  expect(screen.getByRole("heading")).toHaveTextContent(/^Alarms$/);
  expect(screen.getByRole("button", { name: "Cancel the alarm: Medicine" })).toBeEnabled();
  expect(cancelledText(med)).toBe("Medicine alarm cancelled");
  expect(cancelledText({ ...med, label: "Take the bins out" })).toBe("Alarm cancelled: Take the bins out");
  expect(timerAgain(med, 1_000_000, true)).toBe("bring back the alarm with 51000 seconds: Medicine");
  expect(timerAgain(timer("p", "Pasta", 1_600), 1_000_000, true)).toBe("bring back the timer with 600 seconds: Pasta");
});

it("several timers cancelled at once come back at once", async () => {
  await arriving({ timers: [timer("a", "Pasta", 601), timer("b", "Eggs", 301), timer("c", "9 am", 40_001)] });
  say("cancel all timers");
  await patch({ timers: [timer("c", "9 am", 40_001)] });
  await answer("Timers cancelled. The 9 am alarm stays");
  expect(box()).toHaveTextContent("Timers cancelled. The 9 am alarm stays");
  fireEvent.click(within(box()).getByRole("button", { name: "Undo" }));
  expect(last().text).toBe("bring back the timer with 600 seconds: Pasta\nbring back the timer with 300 seconds: Eggs");
  // more than fit in one message: nothing is offered rather than half of them
  expect(timersAgain(Array.from({ length: 12 }, (_, i) => timer(`${i}`, `A long name ${i}`, 2_000)), 1_000_000)).toBeUndefined();
});

it("results stay offered after an alarm, the screen and a question", async () => {
  await arriving();
  for (const [message, detail] of [["Alarm set for 7 am", ""], ["Screen on", ""], ["Lima is the capital of Peru.", "answer"]]) {
    say("search youtube for lofi");
    await answer("Searching YouTube for lofi");
    expect(screen.getByText("The results are on the TV")).toBeInTheDocument();
    say("something else");
    await answer(message!, { detail });
    expect(screen.getByText("The results are on the TV")).toBeInTheDocument();
  }
});

it("“undo” passes over words that did nothing, and nothing to undo is no success", async () => {
  await arriving();
  say("undo");
  expect(box()).toHaveTextContent("Nothing to undo right now");
  expect(box().querySelector(".text-good")).toBeNull();
  say("volume 80");
  await patch({ volume: 80 });
  await answer("Volume 80%");
  say("do a barrel roll");
  await answer("I didn't understand that.", { ok: false });
  const before = commands().length;
  say("undo");
  expect(commands().length).toBe(before + 1);
  expect(last()).toMatchObject({ action: "volume_set", args: { level: 45 } });
});

it("the favourites stay where they are when a film or a timer comes and goes", async () => {
  await arriving();
  const order = () => {
    const at = (el: Element) => [...document.querySelectorAll("#view *")].indexOf(el);
    return [screen.getByLabelText("Type a command"), screen.getByRole("heading", { name: "Favourites" })].map(at);
  };
  const [field, favourites] = order();
  expect(favourites).toBeGreaterThan(field!);
  const after = (el: Element) => screen.getByRole("heading", { name: "Favourites" }).compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
  await patch({ timers: [timer("a", "Pasta", 601), timer("b", "9 am", 40_001)] });
  expect(after(screen.getByRole("heading", { name: "Timers and alarms" }))).toBeTruthy();
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  fireEvent.click(screen.getByRole("button", { name: /^Timer: Pasta, .*Show all 2$/ }));
  expect(scroll).toHaveBeenCalled();
});

it("the pill beside the favourites is the first to ring", () => {
  const { container, rerender } = render(<NextTimer timers={[]} now={() => 1_000_000} onShow={vi.fn()} />);
  expect(container).toBeEmptyDOMElement();
  rerender(<NextTimer timers={[timer("b", "9 am", 40_000), timer("a", "Pasta", 1_090)]} now={() => 1_000_000} onShow={vi.fn()} />);
  expect(screen.getByRole("button")).toHaveTextContent("1:30");
});

it("the page on the TV is saved when the TV says so", async () => {
  await arriving({ tab: { url: "https://www.youtube.com/watch", title: "Lofi", saved: true }, bookmarks: [{ id: "1", title: "Lofi", url: "https://www.youtube.com/watch?v=1" }] });
  fireEvent.click(screen.getByRole("tab", { name: /Browse/ }));
  expect(screen.getByRole("button", { name: "This page is saved" })).toBeInTheDocument();
  await patch({ tab: { url: "https://www.youtube.com/watch", title: "Another", saved: false } });
  expect(screen.getByRole("button", { name: "Save the TV's page" })).toBeInTheDocument();
});

it("a question at the end of a sheet is brought into sight", () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  render(<AskFirst label="Forget this phone" question="Forget the pairing?" confirm="Forget" onConfirm={vi.fn()} />);
  fireEvent.click(screen.getByRole("button"));
  expect(scroll).toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
});

it("a name that is as long as it gets says so", () => {
  render(<NameForm name="Bartholomew" onName={vi.fn()} />);
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "x".repeat(24) } });
  expect(screen.getByRole("status")).toHaveTextContent("A name can have up to 24 letters.");
});

it("owner and guest: only the last word on it", async () => {
  await arriving();
  await patch({ devices: [phone("dev-7", "iPhone", "guest"), phone("x", "Maya", "owner")] });
  expect(screen.getByText(/You're a guest now/)).toBeInTheDocument();
  await patch({ devices: [phone("dev-7", "iPhone", "owner"), phone("x", "Maya", "owner")] });
  expect(screen.getByText(/You're an owner now/)).toBeInTheDocument();
  expect(screen.queryByText(/You're a guest now/)).toBeNull();
});

it("without a connection the place in the film stays in sight, and cannot be moved", async () => {
  await arriving({ now_playing: { title: "Dune", is_playing: false, position_s: 60, duration_s: 600 } });
  expect(screen.getByRole("slider", { name: "Seek" })).not.toHaveAttribute("aria-disabled");
  await patch({ pc_online: false });
  const seek = screen.getByRole("slider", { name: "Seek" });
  expect(seek).toHaveAttribute("aria-disabled", "true");
});
