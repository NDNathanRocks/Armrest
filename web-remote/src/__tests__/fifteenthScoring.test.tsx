import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import cases from "../../../shared/fixtures/fastpath_cases.json";
import App from "../App";
import { BookmarkList } from "../components/BookmarkList";
import { shortChoice } from "../components/QuestionCard";
import { TimerList } from "../components/TimerList";
import { LIBRARY } from "../utils/favorites";
import { FakeSocket, incoming } from "./helpers";

let rev = 1;
beforeEach(() => {
  localStorage.clear();
  FakeSocket.reset();
  rev = 1;
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => vi.unstubAllGlobals());

const phone = (id: string, name: string, role = "owner") => ({ device_id: id, name, role, online: true, last_seen: 1 });
async function arriving(over: Record<string, unknown> = {}) {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  const agent = { kind: "windows", name: "PC", capabilities: ["timers", "timer_cancel", "timer_back", "sliders", "power", "touchpad", "display_sleep", "fullscreen"] };
  await act(async () => FakeSocket.last.receive(incoming("state.snapshot", { pc_online: true, rev: 1, volume: 45, daemon_version: "0.9.0", agent, devices: [phone("dev-7", "iPhone"), phone("x", "iPhone")], ...over } as never)));
}
type Sent = { type: string; payload: { command_id: string; action?: string; text?: string } };
const last = () => (FakeSocket.last.sent as unknown as Sent[]).filter((m) => m.type.startsWith("cmd.")).at(-1)!.payload;
const patch = (over: Record<string, unknown>) => act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: ++rev, ...over } as never)));
const answer = (message: string, over: Record<string, unknown> = {}) =>
  act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: last().command_id, ok: true, message, by: "dev-7", ...over } as never)));
const box = () => screen.getByLabelText("Type a command").closest("form")!;

it("an alarm looks like one, and nobody counts the seconds of an hour", () => {
  const at = (action: "notify", label: string, s: number) => ({ timer_id: label, action, label, ends_at: 1000 + s });
  const { rerender } = render(<TimerList timers={[at("notify", "6:45 pm", 47_100), at("notify", "Pasta", 90)]} now={() => 1_000_000} onCancel={vi.fn()} />);
  expect(screen.getByRole("heading")).toHaveTextContent("Timers and alarms");
  expect(screen.getByText("Alarm · 6:45 pm").closest("li")).toHaveTextContent("in 13 h 5 min");
  expect(screen.getByText("Pasta").closest("li")).toHaveTextContent("1:30");
  expect(screen.getByRole("button", { name: "Cancel the alarm: 6:45 pm" })).toBeEnabled();
  rerender(<TimerList timers={[at("notify", "6:45 pm", 47_100)]} now={() => 1_000_000} />);
  expect(screen.getByRole("heading")).toHaveTextContent(/^Alarms$/);
  rerender(<TimerList timers={[at("notify", "6:45 pm", 2_190)]} now={() => 1_000_000} />);
  expect(screen.getByRole("listitem")).toHaveTextContent("in 37 min");
  expect(shortChoice("Cancel the 7 am alarm")).toBe("7 am alarm");
});

it("a screen that was turned off can be turned on", async () => {
  await arriving();
  fireEvent.click(screen.getByRole("button", { name: "Screen off" }));
  expect(last().action).toBe("sleep_display");
  await patch({ screen_off: true });
  fireEvent.click(screen.getByRole("button", { name: "Screen on" }));
  expect(last().text).toBe("screen on");
  await patch({ screen_off: false });
  expect(screen.getByRole("button", { name: "Screen off" })).toBeEnabled();
});

it("what every button is called can also be said", () => {
  const said = new Map(cases.phrases.map((c) => [c.text, c.plan as unknown] as const));
  const keys = new Set(["Keys"]);
  for (const fav of LIBRARY) if (!keys.has(fav.group)) expect(said.get(fav.label.toLowerCase()), fav.label).toBeTruthy();
});

it("what this phone did is said in the command box, an answer without a tick", async () => {
  await arriving();
  fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
  await answer("Full screen");
  expect(box()).toHaveTextContent("Full screen");
  const ticked = box().querySelector(".text-good");
  expect(ticked).not.toBeNull();
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: "hello" } });
  fireEvent.submit(box());
  await answer("Hello! What will it be?", { detail: "answer" });
  expect(box()).toHaveTextContent("Hello! What will it be?");
  expect(box().querySelector(".text-good")).toBeNull();
});

it("the newest thing this phone did has the box, and an undo is not left over from before it", async () => {
  await arriving({ timers: [{ timer_id: "t", action: "notify", label: "Pasta", ends_at: 601 }] });
  fireEvent.click(screen.getByRole("button", { name: "Cancel the timer: Pasta" }));
  await answer("Timer cancelled");
  expect(box()).toHaveTextContent("Undo");
  fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
  await answer("Full screen");
  expect(box()).toHaveTextContent("Full screen");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull(); // (not somewhere else either)
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: "play lofi" } });
  fireEvent.submit(box());
  await answer("Playing lofi");
  expect(screen.queryByText("Pasta timer cancelled")).toBeNull();
});

it("a friend's new name is told, and only that", async () => {
  await arriving();
  await patch({ devices: [phone("dev-7", "iPhone"), phone("x", "Maya")] });
  expect(screen.getByText("iPhone 2 is now Maya")).toBeInTheDocument();
  await patch({ devices: [phone("dev-7", "Sam"), phone("x", "Maya")] });
  expect(screen.queryByText(/is now Sam/)).toBeNull();
});

it("the page on the TV is shown as saved", () => {
  const items = [{ id: "1", title: "BBC", url: "https://www.bbc.co.uk/news/" }];
  const send = vi.fn();
  const { rerender } = render(<BookmarkList items={items as never} disabled={false} onTv="https://www.bbc.co.uk/news" onCommand={send} />);
  fireEvent.click(screen.getByRole("button", { name: "This page is saved" }));
  expect(send).not.toHaveBeenCalled();
  rerender(<BookmarkList items={items as never} disabled={false} onTv="https://www.bbc.co.uk/sport" onCommand={send} />);
  fireEvent.click(screen.getByRole("button", { name: "Save the TV's page" }));
  expect(send).toHaveBeenCalledWith("save this page");
});
