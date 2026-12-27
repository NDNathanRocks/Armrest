import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { Favorites } from "../components/Favorites";
import { NextTimer } from "../components/TimerList";
import { withoutEmptyRows } from "../utils/favorites";
import { timersAgain } from "../utils/timerAgain";
import { FakeSocket, incoming } from "./helpers";

// The twenty-second full review and the seventeenth scoring (PREMIUM_PASS.md, BD and BE)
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
async function arriving(over: Record<string, unknown> = {}, role = "owner") {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  const agent = { kind: "windows", name: "PC", capabilities: ["timers", "timer_cancel", "timer_back", "timer_seen", "sliders", "power", "touchpad", "phone_roles", "display_sleep", "fullscreen", "tab_list"] };
  await act(async () => FakeSocket.last.receive(incoming("state.snapshot", { pc_online: true, rev: 1, volume: 45, daemon_version: "0.9.0", agent, devices: [phone("dev-7", "iPhone", role), phone("x", "Maya", "guest")], ...over } as never)));
}
type Sent = { type: string; payload: { command_id: string; action?: string; text?: string; args?: Record<string, unknown> } };
const commands = () => (FakeSocket.last.sent as unknown as Sent[]).filter((m) => m.type.startsWith("cmd."));
const last = () => commands().at(-1)!.payload;
const receive = (type: string, payload: Record<string, unknown>) => act(async () => FakeSocket.last.receive(incoming(type as never, payload as never)));
const patch = (over: Record<string, unknown>) => receive("state.patch", { rev: ++rev, ...over });
const answer = (message: string, over: Record<string, unknown> = {}) => receive("cmd.result", { command_id: last().command_id, ok: true, message, by: "dev-7", ...over });
const box = () => screen.getByLabelText("Type a command").closest("form")!;
const say = (text: string) => {
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: text } });
  fireEvent.submit(box());
};

it.each([
  ["refused", () => receive("cmd.ack", { command_id: last().command_id, status: "rejected", reason: "queue_full" })],
  ["lost", () => act(async () => FakeSocket.last.receive(incoming("error" as never, { code: "internal", message: "It broke", retryable: true } as never, { reply_to: (FakeSocket.last.sent.at(-1) as { id: string }).id })))],
])("“undo” passes over words the TV %s", async (_how, refuse) => {
  await arriving();
  say("volume 80");
  await patch({ volume: 80 });
  await answer("Volume 80%");
  say("play lofi");
  await refuse();
  say("undo");
  expect(last()).toMatchObject({ action: "volume_set", args: { level: 45 } });
});

it("one timer cancelled by “all timers” can be undone, whichever message comes first", async () => {
  await arriving({ timers: [timer("a", "Pasta", 601)] });
  say("cancel all timers");
  await answer("Timers cancelled");
  await patch({ timers: [] });
  fireEvent.click(within(box()).getByRole("button", { name: "Undo" }));
  expect(last().text).toBe("bring back the timer with 600 seconds: Pasta");
});

it("everything cancelled brings back its timers, up to what one message holds", async () => {
  await arriving({ timers: [timer("a", "Pasta", 601), timer("b", "Egg", 301)] });
  say("cancel everything");
  await patch({ timers: [] });
  await answer("Everything cancelled");
  expect(within(box()).getByRole("button", { name: "Undo" })).toBeInTheDocument();
  const many = (n: number) => timersAgain(Array.from({ length: n }, (_, i) => timer(`${i}`, `T${i}`, 2_000)), 1_000_000);
  expect(many(8)!.split("\n")).toHaveLength(8);
  expect(many(9)).toBeUndefined();
});

it("a bell rings on the phones that were here, and not on one that comes later", async () => {
  const pasta = timer("a", "Pasta", -60); // (by the TV's clock, which these messages start at 0)
  window.history.replaceState(null, "", "/?room=room-abcdef123&secret=qr-secret-value-123456");
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  await receive("pair.granted", { device_id: "dev-7", device_token: "the.jwt.token", expires_at: 2_000_000_000 });
  const agent = { kind: "windows", name: "PC", capabilities: ["timers", "timer_seen", "phone_roles"] };
  await receive("state.snapshot", { pc_online: true, rev: 1, daemon_version: "0.9.0", agent, devices: [phone("dev-7", "iPhone", "guest")], ringing: [pasta] });
  expect(screen.getByText("You're a guest here")).toBeInTheDocument();
  expect(screen.queryByText("Time's up: Pasta")).toBeNull();
  await patch({ ringing: [pasta, timer("b", "Egg", 30)] });
  expect(screen.getByText("Time's up: Egg")).toBeInTheDocument();
});

it("a phone made an owner is not also greeted as one", async () => {
  await arriving({}, "guest");
  expect(screen.getByText("You're a guest here")).toBeInTheDocument();
  await patch({ devices: [phone("dev-7", "iPhone", "owner"), phone("x", "Maya", "guest")] });
  expect(screen.getByText(/^You're an owner now/)).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText(/This phone is your remote now/)).toBeNull());
  await waitFor(() => expect(screen.queryByText("You're a guest here")).toBeNull());
});

it("a row of favourites nobody used goes with “Done”; a gap in a used row stays", () => {
  const row = (...ids: (string | null)[]) => Array.from({ length: 5 }, (_, i) => ids[i] ?? null);
  const two = [...row("a", "b", "c", "d", "e"), ...row("f", null, "h")];
  expect(withoutEmptyRows([...two, ...row()])).toEqual(two);
  expect(withoutEmptyRows([...two, ...row(), ...row("z")])).toEqual([...two, ...row("z")]);
  expect(withoutEmptyRows([...row("a"), ...row()])).toEqual([...row("a"), ...row()]); // never fewer than two
  expect(Favorites).toBeTypeOf("function");
});

it("the timer beside the favourites has its name, when someone gave it one", () => {
  const show = (t: ReturnType<typeof timer>) => <NextTimer timers={[t]} now={() => 1_000_000} onShow={vi.fn()} />;
  const { rerender } = render(show(timer("a", "Pasta", 1_090)));
  expect(screen.getByRole("button")).toHaveTextContent(/^Pasta\s*1:30$/);
  rerender(show(timer("b", "5 minutes", 1_090)));
  expect(screen.getByRole("button")).toHaveTextContent(/^1:30$/);
});
