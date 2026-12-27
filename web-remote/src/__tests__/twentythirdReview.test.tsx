import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { Sheet } from "../components/Sheet";
import { cancelledText, fiveMore } from "../utils/timerAgain";
import { FakeSocket, incoming } from "./helpers";

// The twenty-third full review and the eighteenth scoring (PREMIUM_PASS.md, BF and BG)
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

it("five minutes more of an alarm is an alarm", () => {
  const at = (label: string, alarm = true) => timer("a", label, 1, { alarm });
  expect(fiveMore(at("7 pm", false), true)).toBe("bring back the alarm with 300 seconds: 5 minutes");
  expect(fiveMore(at("20 minutes"), true)).toBe("bring back the alarm with 300 seconds: 5 minutes");
  expect(fiveMore(at("Take my pills"), true)).toBe("bring back the alarm with 300 seconds: Take my pills");
  expect(fiveMore(at("Pasta", false), true)).toBe("set a pasta timer for 300 seconds");
  expect(fiveMore(at("7 pm", false))).toBe("timer 5 minutes"); // an older TV
  expect(cancelledText(at("5 minutes"))).toBe("Alarm cancelled");
});

it("...and answers the bell on every phone", async () => {
  await arriving({ timers: [], ringing: [timer("a", "7 pm", 1, { alarm: true })] });
  expect(screen.getByText("It's 7 pm")).toBeInTheDocument();
  await patch({ timers: [timer("b", "5 minutes", 301, { alarm: true })] });
  expect(screen.queryByText("It's 7 pm")).toBeNull();
});

it("“undo” passes over words that failed after others were sent, and those lost on the way", async () => {
  await arriving();
  say("blah blah");
  const first = last().command_id;
  say("volume 20");
  await receive("cmd.result", { command_id: first, ok: false, message: "I didn't understand that.", by: "dev-7" });
  await patch({ volume: 20 });
  await answer("Volume 20%");
  say("undo");
  expect(last()).toMatchObject({ action: "volume_set", args: { level: 45 } });
});

it("an answer to “When should it ring?” can be undone, and is no command to repeat (BI3, BI4)", async () => {
  await arriving({ agent: { kind: "windows", name: "PC", capabilities: ["timers", "timer_cancel", "sliders"] } });
  const box = () => screen.getByLabelText("Type a command");
  const type = (words: string) => {
    fireEvent.change(box(), { target: { value: words } });
    fireEvent.submit(box().closest("form")!);
    return (FakeSocket.last.sent.at(-1)!["payload"] as { command_id: string }).command_id;
  };
  const answer = (command_id: string, more: object) => act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id, ok: true, message: "", tier_used: "os", latency_ms: 5, ...more } as never)));
  await answer(type("set an alarm"), { message: "When?", ask: { question: "When should it ring?", choices: ["Set an alarm for 7 am"] } });
  const id = type("7 am");
  await patch({ timers: [timer("a", "7 am", 9000, { alarm: true })] });
  await answer(id, { message: "Alarm set for 7 am" });
  expect(localStorage.getItem("cj.recentCommands") ?? "").not.toContain("7 am");
  type("undo");
  expect(JSON.stringify(FakeSocket.last.sent.at(-1))).toMatch(/timer_cancel|cancel/);
  expect(document.body.textContent).not.toContain("I can't undo");
});

it("the countdown to a shutdown never starts above a minute, however long Settings was open", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  await arriving({ agent: { kind: "windows", name: "PC", capabilities: ["timers", "timer_cancel", "power", "phone_remove", "sliders"] } });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: /PC power/ }));
  now.mockReturnValue(1_040_000);
  await patch({ timers: [timer("shutdown", "Shutting down", 101, { action: "shutdown" })] });
  const said = Number(/· (\d+) s left/.exec(document.body.textContent!)![1]);
  expect(said).toBeGreaterThan(0);
  expect(said).toBeLessThanOrEqual(60);
  now.mockRestore();
});

it("a bell makes room for itself above any sheet", async () => {
  await arriving({ ringing: [timer("a", "Rice", 1)] });
  expect(document.body).toHaveAttribute("data-bell");
  const list = () => screen.getByText("Time's up: Rice").closest("ul")!;
  expect(list()).not.toHaveAttribute("data-over-sheet");
  const sheet = render(<Sheet label="New button" title="New button" onClose={vi.fn()}>x</Sheet>);
  expect(list()).toHaveAttribute("data-over-sheet");
  sheet.unmount();
  expect(list()).not.toHaveAttribute("data-over-sheet");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(document.body).not.toHaveAttribute("data-bell");
});
