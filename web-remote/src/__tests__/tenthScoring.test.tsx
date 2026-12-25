import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { OpenLink } from "../components/OpenLink";
import { isCalled, tidyName } from "../utils/myName";
import { timerAgain } from "../utils/timerAgain";
import { FakeSocket, incoming } from "./helpers";

beforeEach(() => {
  localStorage.clear();
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => vi.unstubAllGlobals());

const me = (name: string) => ({ device_id: "dev-7", name, online: true, last_seen: 1, role: "owner" });
async function returning(over: Record<string, unknown> = {}, capabilities = ["phone_names", "timers", "timer_cancel"]) {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  await act(async () =>
    FakeSocket.last.receive(
      incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: "0.9.0", agent: { kind: "windows", name: "PC", capabilities }, devices: [me("iPhone")], ...over } as never),
    ),
  );
}
type Sent = { type: string; payload: { command_id: string; action?: string; args?: Record<string, unknown>; text?: string } };
const commands = () => (FakeSocket.last.sent as unknown as Sent[]).filter((m) => m.type.startsWith("cmd."));
const answer = (message: string) =>
  act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: commands().at(-1)!.payload.command_id, ok: true, message, tier_used: "os", latency_ms: 5 })));
const type = (words: string) => {
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: words } });
  fireEvent.submit(screen.getByLabelText("Type a command").closest("form")!);
};
const names = () => commands().filter((m) => m.payload.action === "set_name").map((m) => m.payload.args!["name"]);

it("tapping your own chip gives this phone your name, on this TV and the next", async () => {
  await returning();
  fireEvent.click(within(screen.getByLabelText("Connected friends")).getByRole("button", { name: /Add your name/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Your name" }), { target: { value: "  Nick   B " } });
  fireEvent.submit(screen.getByRole("form", { name: "Change your name" }));
  expect(names()).toEqual(["Nick B"]);
  expect(localStorage.getItem("cj.myName")).toBe("Nick B");
  await act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: 2, devices: [me("Nick B 2")] } as never)));
  expect(names()).toHaveLength(1); // "Nick B 2" is that name here
  expect(screen.queryByText("Add your name")).toBeNull();
});

it("a TV that does not know the name yet is told once; an older one is not asked", async () => {
  localStorage.setItem("cj.myName", "Nick");
  await returning();
  expect(names()).toEqual(["Nick"]);
});
it("an older TV has no name to change", async () => {
  localStorage.setItem("cj.myName", "Nick");
  await returning({}, ["timers"]);
  expect(names()).toEqual([]);
  expect(screen.queryByText("Add your name")).toBeNull();
});

it("a name is plain, short text", () => {
  expect(tidyName(" Ni\u202eck\n ")).toBe("Nick");
  expect(tidyName("x".repeat(60))).toHaveLength(24);
  expect(isCalled("Nick 2", "Nick")).toBe(true);
  expect(isCalled("Nicky", "Nick")).toBe(false);
});

it("a timer cancelled in words can be undone, by the button or by the word", async () => {
  const ends = 1 + 1187; // (the messages here are sent at second 1)
  await returning({ timers: [{ timer_id: "t1", action: "notify", label: "20 minutes", ends_at: ends }] });
  type("cancel the timer");
  await act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: 2, timers: [] } as never)));
  await answer("Timer cancelled");
  expect(screen.getByRole("button", { name: /Undo/ })).toBeTruthy();
  type("undo");
  expect(commands().at(-1)!.payload.text).toMatch(/^timer 19 minutes and 47 seconds$/);
  type("Undo that");
  expect(commands()).toHaveLength(2);
  expect(screen.getByText("Nothing to undo right now.")).toBeTruthy();
});

it("a timer comes back with exactly the time it had left", () => {
  const again = (label: string, left: number) => timerAgain({ timer_id: "x", action: "notify", label, ends_at: left }, 0);
  expect(again("20 minutes", 1187)).toBe("timer 19 minutes and 47 seconds");
  expect(again("Check the oven", 600)).toBe("remind me in 10 minutes to check the oven");
});

it("words where a link belongs can be searched for, and the note does not stay", () => {
  vi.useFakeTimers();
  const onSearch = vi.fn();
  render(<OpenLink disabled={false} onOpen={vi.fn()} onSearch={onSearch} />);
  const box = screen.getByLabelText("Link to open on the TV");
  const wrong = () => {
    fireEvent.change(box, { target: { value: "not a link" } });
    fireEvent.submit(box.closest("form")!);
  };
  wrong();
  act(() => void vi.advanceTimersByTime(8000));
  expect(screen.queryByRole("alert")).toBeNull();
  wrong();
  fireEvent.click(screen.getByRole("button", { name: /Search the web/ }));
  expect(onSearch).toHaveBeenCalledWith("not a link");
  expect(screen.queryByRole("alert")).toBeNull();
  vi.useRealTimers();
});
