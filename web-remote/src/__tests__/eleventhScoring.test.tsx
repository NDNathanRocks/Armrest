import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { CommandBar } from "../components/CommandBar";
import { FriendsBar, phoneColour } from "../components/FriendsBar";
import { HomeScreenGuide } from "../components/HomeScreenGuide";
import { MiniPlayer } from "../components/MiniPlayer";
import { TimerList } from "../components/TimerList";
import { Track } from "../components/Track";
import type { Speech } from "../hooks/useSpeech";
import { initialView, roomReducer, type RoomView } from "../state/roomReducer";
import { loadTab, saveTab, TAB_KEPT_MS } from "../utils/layout";
import { nameToTell, saveMyName, tidyName } from "../utils/myName";
import { rememberCommand } from "../utils/recents";
import { loadTvs, rememberTv } from "../utils/tvs";
import { FakeSocket, incoming } from "./helpers";

beforeEach(() => {
  localStorage.clear();
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const phone = (device_id: string, name: string, role: "owner" | "guest" = "guest") => ({ device_id, name, role, online: true, last_seen: 1 });
const snapshot = (over: Record<string, unknown> = {}) =>
  incoming("state.snapshot", {
    pc_online: true,
    rev: 1,
    daemon_version: "0.9.0",
    agent: { kind: "windows", name: "PC", capabilities: ["phone_names", "phone_roles", "timers", "timer_cancel"] },
    devices: [phone("dev-7", "iPhone", "owner")],
    ...over,
  } as never);
async function returning(over: Record<string, unknown> = {}) {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  await act(async () => FakeSocket.last.receive(snapshot(over)));
}
type Sent = { type: string; payload: { command_id: string; action?: string; args?: Record<string, unknown>; text?: string } };
const commands = () => (FakeSocket.last.sent as unknown as Sent[]).filter((m) => m.type.startsWith("cmd."));
const names = () => commands().filter((m) => m.payload.action === "set_name").map((m) => m.payload.args!["name"]);
const answer = (message: string, ok = true) =>
  act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: commands().at(-1)!.payload.command_id, ok, message, tier_used: "os", latency_ms: 5 })));
const type = (words: string) => {
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: words } });
  fireEvent.submit(screen.getByLabelText("Type a command").closest("form")!);
};

describe("undo", () => {
  const cancelled = async () => {
    await returning({ timers: [{ timer_id: "t1", action: "notify", label: "20 minutes", ends_at: 1188 }] });
    type("cancel the timer");
    await act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: 2, timers: [] } as never)));
    await answer("Timer cancelled");
  };

  it("by the button is not undone a second time by the word", async () => {
    await cancelled();
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    expect(commands()).toHaveLength(2);
    type("undo");
    expect(commands()).toHaveLength(2);
  });

  it("that did not go out can be tried again", async () => {
    await cancelled();
    const socket = FakeSocket.last;
    socket.readyState = 3; // gone, and nobody has said so yet
    type("undo");
    expect(commands()).toHaveLength(1);
    socket.readyState = 1;
    type("undo");
    expect(commands().at(-1)!.payload.text).toMatch(/^timer 19 minutes/);
  });
});

describe("a name", () => {
  it("that was cleared makes way for what the phone is, on every TV that still has it", async () => {
    saveMyName("Nick");
    saveMyName("Nico");
    saveMyName("");
    expect(nameToTell("Nick 2", "", "iPhone")).toBe("iPhone"); // this TV was off all that time
    expect(nameToTell("iPhone", "", "iPhone")).toBeNull();
    expect(nameToTell("Living room tablet", "", "iPhone")).toBeNull(); // not one this phone gave
    expect(nameToTell("Nick", "Ann", "iPhone")).toBe("Ann");
    await returning({ devices: [phone("dev-7", "Nick", "owner")] });
    expect(names()).toEqual(["Phone"]);
  });

  it("the TV refused is said again on the next connection, not over and over", async () => {
    localStorage.setItem("cj.myName", "Nick");
    await returning();
    await answer("Could not save that", false);
    await act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: 2, devices: [phone("dev-7", "iPhone", "owner"), phone("b", "Pixel")] } as never)));
    expect(names()).toEqual(["Nick"]);
  });

  it("may be an emoji family, and is never cut in half", () => {
    const family = "👨‍👩‍👧";
    expect(tidyName(`Ann ${family}`)).toBe(`Ann ${family}`);
    expect(tidyName(family.repeat(9))).toBe(family.repeat(3)); // 24 fits three whole ones
  });
});

it("a ninth TV takes the place of the oldest, not its own", () => {
  const pairing = (n: number) => ({ roomId: `room-${n}`, deviceId: "d", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" });
  for (let n = 1; n <= 9; n++) rememberTv(pairing(n));
  expect(loadTvs().map((t) => t.pairing.roomId)).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map((n) => `room-${n}`));
});

it("the app on the home screen becomes an owner with one tap, on the page that told how", () => {
  const onOwner = vi.fn();
  const guide = (phones: ReturnType<typeof phone>[]) => <HomeScreenGuide owner phones={phones} onOwner={onOwner} />;
  const { rerender } = render(guide([phone("bob", "Pixel")]));
  fireEvent.click(screen.getByRole("button", { name: /home screen/ }));
  expect(screen.queryByRole("button", { name: /make it an owner/ })).toBeNull(); // the friend who was here already
  rerender(guide([phone("bob", "Pixel"), phone("app", "iPhone 2")]));
  expect(screen.getByText("“iPhone 2” has just joined as a guest")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "It's mine: make it an owner" }));
  expect(onOwner).toHaveBeenCalledWith("app");
  rerender(guide([phone("bob", "Pixel"), phone("app", "iPhone 2", "owner")]));
  expect(screen.getByText("Done. “iPhone 2” is an owner too.")).toBeInTheDocument();
});

describe("after a search", () => {
  const say = (view: RoomView, id: string, message: string, text = "x"): RoomView =>
    [
      { type: "sent", messageId: `m-${id}`, commandId: id, text, at: 1 } as const,
      { type: "msg", msg: incoming("cmd.result", { command_id: id, ok: true, message, tier_used: "os", latency_ms: 5 }) } as const,
    ].reduce<RoomView>((v, a) => roomReducer(v, a), view);

  it("the phone says what comes next, until something plays or another page is open", () => {
    for (const words of ["Searched YouTube for lofi", "Searching for dune", "Showing results for dune", "Searching the web for cats"]) {
      const found = say(initialView, "a", words);
      expect(found.searched, words).toBe(true);
      expect(say(found, "b", "Opened Netflix").searched).toBe(false);
      const plays = { type: "msg", msg: incoming("state.patch", { rev: 9, now_playing: { title: "Dune", is_playing: true } } as never) } as const;
      expect(roomReducer(found, plays).searched).toBe(false);
    }
    expect(say(initialView, "a", "Opened Netflix").searched).toBe(false);
  });

  it("on the card that is empty", async () => {
    await returning();
    type("search youtube for lofi");
    await answer("Searched YouTube for lofi");
    expect(within(screen.getByRole("region", { name: "Now playing" })).getByText("The results are on the TV")).toBeInTheDocument();
    expect(screen.getByText(/play the first one/)).toBeInTheDocument();
  });
});

describe("a passing word", () => {
  it("takes the title's place in the playback bar for a moment", () => {
    vi.useFakeTimers();
    const onSaid = vi.fn();
    const bar = (said?: { id: string; text: string }) => (
      <MiniPlayer playing={{ title: "Dune", is_playing: true, source: "other" } as never} shown level={40} muted={false} said={said} onSaid={onSaid} onPress={vi.fn()} onOpen={vi.fn()} />
    );
    const { rerender } = render(bar({ id: "t", text: "Ann: Subtitles on" }));
    expect(screen.queryByText("Dune")).toBeNull();
    expect(screen.getByRole("button", { name: "Pause" })).toBeEnabled();
    act(() => void vi.advanceTimersByTime(3000));
    expect(onSaid).toHaveBeenCalledWith("t");
    rerender(bar());
    expect(screen.getByText("Dune")).toBeInTheDocument();
  });
});

it("the keyboard's own mic is asked for in plain words, and nothing claims to listen before it does", () => {
  const disarm = vi.fn();
  const voice: Speech = { engine: "keyboard", supported: true, active: false, elapsedMs: 0, armed: true, toggle: vi.fn(), cancel: vi.fn(), holdStart: vi.fn(), holdEnd: vi.fn(), arm: vi.fn(), disarm };
  render(<CommandBar disabled={false} voice={voice} micMode="tap" onSend={() => true} />);
  expect(screen.getByText("Tap the mic on your keyboard and speak")).toBeInTheDocument();
  expect(screen.queryByPlaceholderText(/Listening/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(disarm).toHaveBeenCalled();
});

it("the command box says when it holds words, so a friend's doing is told elsewhere", () => {
  const onBusy = vi.fn();
  const voice: Speech = { engine: "record", supported: true, active: false, elapsedMs: 0, armed: false, toggle: vi.fn(), cancel: vi.fn(), holdStart: vi.fn(), holdEnd: vi.fn(), arm: vi.fn(), disarm: vi.fn() };
  const { unmount } = render(<CommandBar disabled={false} voice={voice} micMode="tap" onSend={() => true} onBusy={onBusy} />);
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: "p" } });
  expect(onBusy).toHaveBeenLastCalledWith(true);
  unmount();
  expect(onBusy).toHaveBeenLastCalledWith(false);
});

it("a phone keeps its colour when it gets a name, and has one of its own", () => {
  const ids = ["one", "two", "three", "four", "five"];
  const devices = ids.map((id) => phone(id, "iPhone"));
  const { rerender } = render(<FriendsBar devices={devices} selfId="one" />);
  const before = ids.map((id) => phoneColour(id));
  expect(new Set(before).size).toBe(ids.length);
  rerender(<FriendsBar devices={devices.map((d) => ({ ...d, name: `Name ${d.device_id}` }))} selfId="one" />);
  expect(ids.map((id) => phoneColour(id))).toEqual(before);
});

it("a bar at nothing still ends in a whole round end, and the knob stays inside", () => {
  const { container, rerender } = render(<Track fraction={0} dragging={false} height={28} rest={6} glide="1s linear" />);
  const fill = () => (container.firstElementChild!.firstElementChild as HTMLElement).style.transform;
  expect(fill()).toBe("translateX(calc(-1 * (100% - 16px) - 0px))"); // 16 px of it are left to see
  rerender(<Track fraction={1} dragging={false} height={28} rest={6} glide="1s linear" />);
  expect(fill()).toMatch(/^translateX\(calc\(0(px)? \* \(100% - 16px\) - 0px\)\)$/);
});

it("more than three timers fold to the first ones that ring, and a shutdown is never folded away", () => {
  const timer = (n: number, action = "notify") => ({ timer_id: `t${n}`, label: `Timer ${n}`, ends_at: 1000 - n, action });
  render(<TimerList timers={[timer(1), timer(2), timer(3), timer(4), { ...timer(0, "shutdown"), ends_at: 5000 }]} now={() => 0} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByText("Timer 4")).toBeInTheDocument();
  expect(screen.getByText("Shutting down the PC")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show all 5 timers" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
});

it("what is only done once is not offered again", () => {
  for (const once of ["close this tab", "Cancel the pasta timer", "undo", "add 5 minutes to the timer", "the second one"]) expect(rememberCommand(once), once).toEqual([]);
  expect(rememberCommand("play lofi on youtube")).toEqual(["play lofi on youtube"]);
});

it("after a long while the app opens on the remote", () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  saveTab("saved");
  vi.advanceTimersByTime(60_000);
  expect(loadTab()).toBe("saved");
  vi.advanceTimersByTime(TAB_KEPT_MS);
  expect(loadTab()).toBe("remote");
  localStorage.removeItem("cj.tab.at"); // saved by an older version
  expect(loadTab()).toBe("saved");
});
