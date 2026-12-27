import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { BookmarkList } from "../components/BookmarkList";
import { TabList } from "../components/TabList";
import { Toasts } from "../components/Toasts";
import { Welcome } from "../components/Welcome";
import cases from "../../../shared/fixtures/fastpath_cases.json";
import type { TabEntry } from "../contracts.gen";
import { initialView, roomReducer, type RoomView } from "../state/roomReducer";
import { timerAgain } from "../utils/timerAgain";
import { loadRecents, rememberCommand } from "../utils/recents";
import { FakeSocket, incoming } from "./helpers";

beforeEach(() => {
  localStorage.clear();
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => vi.unstubAllGlobals());

const snapshot = (over: Record<string, unknown> = {}) =>
  incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: "0.9.0", devices: [{ device_id: "dev-7", name: "iPhone", online: true, last_seen: 1, role: "owner" }], ...over });

async function returning(over: Record<string, unknown> = {}) {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  await act(async () => FakeSocket.last.receive(snapshot(over)));
}
const lastId = () => (FakeSocket.last.sent.findLast((m) => String(m["type"]).startsWith("cmd."))!["payload"] as { command_id: string }).command_id;
const answer = (message: string, ok = true) =>
  act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: lastId(), ok, message, tier_used: "os", latency_ms: 5 })));
const type = (words: string) => {
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: words } });
  fireEvent.submit(screen.getByLabelText("Type a command").closest("form")!);
};

describe("the recent row", () => {
  it("keeps what worked, and never a way to switch the PC off", async () => {
    await returning();
    type("florble wibble");
    await answer("I didn't catch that", false);
    type("turn off the pc");
    await answer("Shutting down in 1 minute");
    type("mute the tv");
    await answer("Muted");
    expect(loadRecents()).toEqual(["mute the tv"]);
  });

  it("forgets one an earlier version kept", () => {
    localStorage.setItem("cj.recentCommands", JSON.stringify(["turn off the pc", "Shut down my computer", "lock the pc", "play sleepless in seattle", "turn off subtitles"]));
    expect(loadRecents()).toEqual(["play sleepless in seattle", "turn off subtitles"]);
    expect(rememberCommand("put the pc to sleep")).toEqual(["play sleepless in seattle", "turn off subtitles"]);
  });
});

it("no way of saying it to switch the PC off, restart, lock or put it to sleep is kept", () => {
  const { phrases } = cases as unknown as { phrases: { text: string; plan: { steps: { op: string; args: { action?: string } }[] } | null }[] };
  const power = phrases.filter(({ plan }) => plan?.steps.some((s) => s.op === "power" && s.args.action !== "cancel_shutdown")).map((c) => c.text);
  expect(power.length).toBeGreaterThan(3);
  const more = ["shut", "power", "turn", "switch"].flatMap((verb) => ["the pc", "my laptop", "my computer", "this pc"].flatMap((pc) => [`${verb} ${pc} down`, `${verb} ${pc} off`]));
  localStorage.setItem("cj.recentCommands", "[]");
  for (const words of [...power, ...more]) expect(rememberCommand(words), words).toEqual([]);
  for (const words of ["turn the volume down", "turn off subtitles", "play shutter island", "play power rangers"]) expect(rememberCommand(words), words).toContain(words);
});

it("a space the keyboard adds after a word does not keep a command from the row", async () => {
  await returning();
  type("mute the tv ");
  await answer("Muted");
  expect(loadRecents()).toEqual(["mute the tv"]);
});

it("a timer whose name the TV would not take in front comes back as a reminder, and one word without it", () => {
  const again = (label: string) => timerAgain({ timer_id: "x", action: "notify", label, ends_at: 300 }, 0);
  expect(again("Pasta")).toBe("set a pasta timer for 300 seconds");
  for (const label of ["New york", "The oven", "Another one"]) expect(again(label)).toBe(`remind me in 5 minutes to ${label.toLowerCase()}`);
  for (const label of ["End", "10 minutes"]) expect(again(label)).toBe("timer 5 minutes");
});

describe("messages", () => {
  it("an answer read in the command box does not follow you to the next tab", async () => {
    await returning();
    type("mute the tv");
    await answer("Muted by you");
    expect(screen.getAllByText("Muted by you")).toHaveLength(1);
    fireEvent.click(screen.getByRole("tab", { name: /Browse/ }));
    expect(screen.queryByText("Muted by you")).toBeNull();
  });

  it("what was said before a sheet opens is gone, and what is said over it stands at the top", async () => {
    await returning();
    fireEvent.click(screen.getByRole("tab", { name: /Browse/ }));
    act(() => FakeSocket.last.receive(incoming("error", { code: "input_failed", message: "The pointer is stuck" })));
    expect(screen.getByText("The pointer is stuck")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.queryByText("The pointer is stuck")).toBeNull();
    act(() => FakeSocket.last.receive(incoming("error", { code: "input_failed", message: "Stuck again" })));
    expect(screen.getByText("Stuck again").closest("[data-over-sheet]")).not.toBeNull();
  });
});

describe("a friend stops a timer", () => {
  const timer = { timer_id: "t1", label: "Pasta", ends_at: 1_000 + 600, action: "notify" };
  const withTimer: RoomView = roomReducer(initialView, { type: "msg", msg: incoming("state.snapshot", { rev: 1, timers: [timer] }) as never });
  const gone = { ...incoming("state.patch", { rev: 2, timers: [] }), ts: 1_000 };
  const news = { ...incoming("cmd.result", { command_id: "x", ok: true, message: "Timer cancelled", by: "dev-2" }), ts: 1_000 };
  const after = (...msgs: object[]) => msgs.reduce<RoomView>((v, msg) => roomReducer(v, { type: "msg", msg: msg as never }), withTimer).toasts;

  it("can be undone here, whichever news comes first", () => {
    expect(after(gone, news)[0]).toMatchObject({ by: "dev-2", undoSay: "set a pasta timer for 600 seconds" });
    expect(after(news, gone)[0]).toMatchObject({ by: "dev-2", undoSay: "set a pasta timer for 600 seconds" });
  });

  it("says who it was, beside Undo", () => {
    const onUndo = vi.fn();
    render(<Toasts toasts={after(gone, news)} names={new Map([["dev-2", "Pixel 10"]])} onDismiss={vi.fn()} onUndo={onUndo} />);
    expect(screen.getByText("Pixel 10: Pasta timer cancelled")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledWith(expect.objectContaining({ undoSay: "set a pasta timer for 600 seconds" }));
  });

  it("an old one that is gone is not taken for it", () => {
    expect(after(gone, { ...news, ts: 1_060 })[0]?.undoSay).toBeUndefined();
  });
});

it("the welcome holds its place until the TV says who this phone is", () => {
  const { rerender, container } = render(<Welcome guest={false} known={false} onDone={vi.fn()} />);
  const held = container.querySelector("[data-hold]")!.getAttribute("data-hold");
  expect(screen.getByRole("heading")).toHaveTextContent("You're in");
  rerender(<Welcome guest known onDone={vi.fn()} />);
  expect(screen.getByRole("heading")).toHaveTextContent("You're a guest here");
  expect(container.querySelector("[data-hold]")).toHaveTextContent(held!); // the longer text has its room already
});

it("a friend who joins is greeted with the face they have on the list", async () => {
  await returning();
  const sam = { device_id: "dev-9", name: "Sam's Pixel", online: true, last_seen: 2, role: "guest" };
  const me = { device_id: "dev-7", name: "iPhone", online: true, last_seen: 1, role: "owner" };
  await act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: 2, devices: [me, sam] })));
  const words = screen.getByText("Sam's Pixel joined");
  expect(within(words.closest("li")!).getByText("SP")).toHaveClass("arrive");
});

it("a closed tab fades where it stood while the others close the gap", () => {
  const animate = vi.fn();
  HTMLElement.prototype.animate = animate as never;
  HTMLElement.prototype.getAnimations = (() => []) as never;
  vi.stubGlobal("DOMMatrixReadOnly", class { m42 = 0; });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.useFakeTimers();
  try {
    const tab = (id: string): TabEntry => ({ id, title: `Page ${id}`, url: `https://${id}.example/`, active: id === "a" });
    const { container } = render(<TabList tabs={[tab("a"), tab("b")]} disabled={false} onShow={vi.fn()} onClose={vi.fn()} onNewTab={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Close Page b" }));
    const ghost = container.querySelector("[data-ghost]")!;
    expect(ghost).toHaveTextContent("Page b");
    expect(ghost).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button", { name: "Close Page b" })).toBeNull(); // only a picture
    act(() => vi.advanceTimersByTime(200));
    expect(container.querySelector("[data-ghost]")).toBeNull();
  } finally {
    vi.useRealTimers();
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
    delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
  }
});

it("an empty tab is not offered for saving", () => {
  render(<BookmarkList items={[]} disabled={false} canSave={false} onCommand={vi.fn()} />);
  expect(screen.getByRole("button", { name: /Save the TV's page/ })).toBeDisabled();
});
