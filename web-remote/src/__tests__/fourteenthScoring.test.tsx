import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { NowPlayingCard } from "../components/NowPlayingCard";
import { shortChoice } from "../components/QuestionCard";
import { useEvenLabels } from "../hooks/useEvenLabels";
import { initialView, roomReducer } from "../state/roomReducer";
import { siteLetter } from "../utils/siteLetter";
import { FakeSocket, incoming } from "./helpers";

let rev = 1;
beforeEach(() => {
  localStorage.clear();
  FakeSocket.reset();
  rev = 1;
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => vi.unstubAllGlobals());

const ended = (label: string, id = label) => ({ timer_id: id, action: "notify" as const, label, ends_at: 1 }); // (the messages here are sent at second 1)
async function returning(over: Record<string, unknown> = {}, role = "owner") {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  const agent = { kind: "windows", name: "PC", capabilities: ["timers", "timer_cancel", "timer_back", "timer_seen", "sliders", "power", "touchpad"] };
  const devices = [{ device_id: "dev-7", name: "iPhone", role, online: true, last_seen: 1 }];
  await act(async () => FakeSocket.last.receive(incoming("state.snapshot", { pc_online: true, rev: 1, volume: 45, daemon_version: "0.9.0", agent, devices, ...over } as never)));
}
type Sent = { type: string; payload: { command_id: string; action?: string; args?: Record<string, unknown>; text?: string } };
const commands = () => (FakeSocket.last.sent as unknown as Sent[]).filter((m) => m.type.startsWith("cmd."));
const patch = (over: Record<string, unknown>) => act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: ++rev, ...over } as never)));
const type = (words: string) => {
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: words } });
  fireEvent.submit(screen.getByLabelText("Type a command").closest("form")!);
};

it("a bell answered here is answered everywhere", async () => {
  await returning({ timers: [ended("Pasta")] });
  await patch({ timers: [], ringing: [ended("Pasta")] });
  expect(screen.getByText("Time's up: Pasta")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(commands().at(-1)!.payload).toMatchObject({ action: "timer_seen", args: { timer_id: "Pasta" } });
  expect(screen.queryByText("Time's up: Pasta")).toBeNull();
});

it("a bell answered elsewhere stops here, and one that was answered while this phone slept never starts", async () => {
  await returning({ timers: [ended("Pasta"), ended("7 am")] });
  await patch({ timers: [ended("7 am")], ringing: [ended("Pasta")] });
  expect(screen.getByText("Time's up: Pasta")).toBeTruthy();
  await patch({ ringing: [] });
  expect(screen.queryByText("Time's up: Pasta")).toBeNull();
  await patch({ timers: [] });
  expect(screen.queryByText("It's 7 am")).toBeNull();
});

it("an alarm says what time it is", async () => {
  await returning({ timers: [ended("7 AM")] });
  await patch({ timers: [], ringing: [ended("7 AM")] });
  expect(screen.getByText("It's 7 am")).toBeTruthy();
});

it("undo calls off a shutdown that counts down", async () => {
  await returning();
  type("shut down the pc");
  await patch({ timers: [{ timer_id: "shutdown", action: "shutdown", label: "Shutting down", ends_at: 61 }] });
  type("undo");
  expect(commands().at(-1)!.payload.text).toBe("cancel the shutdown");
});

it("once the TV is back, nothing says that it is not", () => {
  const lost = { ...initialView, connection: "offline" as const, toasts: [{ id: "1", kind: "error" as const, text: "Not connected yet. Try again in a moment.", mine: true, offline: true }] };
  expect(roomReducer(lost, { type: "connection", connection: "online" }).toasts).toEqual([]);
});

it("one film after another: the old picture stays under the new one, without a curtain", () => {
  const film = (title: string) => ({ title, source: "youtube" as const, is_playing: true, position_s: 1, duration_s: 100, thumbnail_url: `https://i.ytimg.com/${title}.jpg` });
  const card = (title: string | null) => <NowPlayingCard playing={title ? film(title) : null} pending={null} />;
  const { container, rerender } = render(card(null));
  rerender(card("a"));
  expect(container.querySelector(".curtain")).toBeTruthy();
  rerender(card("b"));
  expect(container.querySelector(".curtain")).toBeNull();
  expect([...container.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual(["https://i.ytimg.com/a.jpg", "https://i.ytimg.com/b.jpg"]);
  expect(container.querySelector("section")!.className).not.toMatch(/\brise\b/);
});

it("a sleep timer among other things to do keeps its name", () => {
  expect(shortChoice("Sleep timer 30 minutes", "Good night! And the TV?")).toBe("Sleep timer 30 minutes");
  expect(shortChoice("Sleep timer 30 minutes", "Pause the TV in how long?")).toBe("30 minutes");
});

it("a site goes by its own letter", () => {
  expect(["bbc.co.uk", "music.youtube.com", "netflix.com", "localhost", "abc.net.au"].map(siteLetter)).toEqual(["b", "y", "n", "l", "a"]);
});

it("favourites come before the touchpad, where a thumb still moves the page", async () => {
  await returning();
  const [favourites, pad] = ["Favourites", "Touchpad"].map((n) => screen.getAllByLabelText(n, { selector: "section, div" })[0]!);
  expect(favourites!.compareDocumentPosition(pad!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(favourites!).getAllByRole("button").length).toBeGreaterThan(1);
});

it("icons stand level in a row where one name wraps, and only there", () => {
  const heights = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.textContent!.includes(" ") ? 30 : 15;
  });
  const tops = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { top: Number(this.dataset["top"] ?? 0) } as DOMRect;
  });
  function Grid() {
    const box = useRef<HTMLDivElement>(null);
    useEvenLabels(box);
    const names: [string, number][] = [["Mute", 0], ["Back", 1], ["Stop", 100], ["Scroll down", 100]];
    return <div ref={box}>{names.map(([name, top]) => <button key={name} data-top={top}><span data-label>{name}</span></button>)}</div>;
  }
  render(<Grid />);
  expect(["Mute", "Back", "Stop", "Scroll down"].map((n) => screen.getByText(n).style.minHeight)).toEqual(["", "", "30px", ""]);
  heights.mockRestore();
  tops.mockRestore();
});

it("a bell still rings on a phone that comes back late, or was only just opened", async () => {
  await returning({ timers: [], ringing: [{ ...ended("Pasta"), ends_at: -300 }] });
  expect(screen.getByText("Time's up: Pasta")).toBeTruthy();
  await patch({ volume: 20 });
  expect(screen.getAllByText("Time's up: Pasta")).toHaveLength(1);
});

it("a bell that a friend answered while this phone slept is over when it wakes", async () => {
  await returning({ timers: [ended("Pasta")] });
  await patch({ timers: [], ringing: [ended("Pasta")] });
  expect(screen.getByText("Time's up: Pasta")).toBeTruthy();
  await act(async () => FakeSocket.last.receive(incoming("state.snapshot", { pc_online: true, rev: 9, daemon_version: "0.9.0", timers: [], ringing: [] } as never)));
  expect(screen.queryByText("Time's up: Pasta")).toBeNull();
});
