import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { shortChoice } from "../components/QuestionCard";
import { BELL_MS, Toasts } from "../components/Toasts";
import { Track } from "../components/Track";
import { initialView, roomReducer } from "../state/roomReducer";
import { rememberCommand } from "../utils/recents";
import { cancelledText, fiveMore, timerAgain } from "../utils/timerAgain";
import { FakeSocket, incoming } from "./helpers";

let rev = 1;
beforeEach(() => {
  localStorage.clear();
  FakeSocket.reset();
  rev = 1;
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const timer = (label: string, over: Record<string, unknown> = {}) => ({ timer_id: label, action: "notify" as const, label, ends_at: 480, ...over });
async function returning(over: Record<string, unknown> = {}, more: string[] = ["timer_back"]) {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  await act(async () =>
    FakeSocket.last.receive(
      incoming("state.snapshot", {
        pc_online: true,
        rev: 1,
        volume: 45,
        daemon_version: "0.9.0",
        agent: { kind: "windows", name: "PC", capabilities: ["timers", "timer_cancel", "sliders", "tabs", "tab_list", "tab_reopen", ...more] },
        devices: [{ device_id: "dev-7", name: "iPhone", role: "owner", online: true, last_seen: 1 }],
        ...over,
      } as never),
    ),
  );
}
type Sent = { type: string; payload: { command_id: string; action?: string; args?: Record<string, unknown>; text?: string } };
const commands = () => (FakeSocket.last.sent as unknown as Sent[]).filter((m) => m.type.startsWith("cmd."));
const patch = (over: Record<string, unknown>) => act(async () => FakeSocket.last.receive(incoming("state.patch", { rev: ++rev, ...over } as never)));
const answer = (message: string, ok = true) =>
  act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: commands().at(-1)!.payload.command_id, ok, message, tier_used: "os", latency_ms: 5 } as never)));
const type = (words: string) => {
  fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: words } });
  fireEvent.submit(screen.getByLabelText("Type a command").closest("form")!);
};
const box = () => screen.getByTestId("command-pill");

describe("the command box answers the last words, and nothing older", () => {
  it("lets go of the old answer as soon as new words go out", async () => {
    await returning();
    type("volume 20");
    await answer("Volume 20%");
    expect(within(box()).getByText("Volume 20%")).toBeTruthy();
    type("play lofi");
    expect(screen.queryByText("Volume 20%")).toBeNull();
  });

  it("says which timer was cancelled, with Undo beside it, and nowhere else", async () => {
    await returning({ timers: [timer("Rice")] });
    type("cancel rice timer");
    await patch({ timers: [] });
    await answer("Timer cancelled");
    expect(within(box()).getByText("Rice timer cancelled")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    fireEvent.click(within(box()).getByRole("button", { name: "Undo" }));
    expect(commands().at(-1)!.payload.text).toMatch(/^bring back the timer with \d+ seconds: Rice$/);
    await answer("The rice timer is back");
    expect(within(box()).getByText("The rice timer is back")).toBeTruthy();
  });

  it("also after undo, which works through a button", async () => {
    await returning();
    type("set a laundry timer for 25 minutes");
    await patch({ timers: [timer("Laundry", { ends_at: 1500 })] });
    await answer("Laundry timer set for 25 minutes");
    type("undo");
    await patch({ timers: [] });
    await answer("Timer cancelled");
    expect(within(box()).getByText("Laundry timer cancelled")).toBeTruthy();
    type("mute");
    await patch({ muted: true });
    await answer("Muted");
    type("undo");
    await answer("Unmuted");
    expect(within(box()).getByText("Unmuted")).toBeTruthy();
  });

  it("gives a long answer the room to be read", async () => {
    await returning();
    type("what can you tell me about tonight");
    const long = "There is a storm on its way, so tonight is a good night to stay in and watch something long.";
    await answer(long);
    const line = within(box()).getByText(long);
    expect(line.className).not.toContain("line-clamp");
  });
});

it("a tab closed by words comes back by the button beside its answer", async () => {
  const tabs = (ids: string[]) => ids.map((id) => ({ id, title: id, url: `https://${id}.example/`, active: id === "b" }));
  await returning({ tabs: tabs(["a", "b"]) });
  type("close the tab");
  await patch({ tabs: tabs(["a"]) });
  await answer("Tab closed");
  fireEvent.click(within(box()).getByRole("button", { name: "Undo" }));
  expect(commands().at(-1)!.payload).toMatchObject({ action: "tab_reopen", args: { tab_id: "b" } });
});

it("what a friend is asked is not told here", async () => {
  await returning();
  await act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: "x", ok: true, message: "Which timer?", by: "dev-2", ask: { question: "Which timer?", choices: ["Tea"] }, tier_used: "os", latency_ms: 5 } as never)));
  expect(screen.queryByText(/Which timer/)).toBeNull();
});

it("a sleep timer is called one in the list", async () => {
  await returning({ timers: [timer("40 minutes", { action: "pause" })] });
  expect(screen.getByText("Sleep timer")).toBeTruthy();
});

describe("undo is about the last thing only", () => {
  it("does not reach back to a timer cancelled before other commands", async () => {
    await returning({ timers: [timer("Tea")] });
    type("cancel tea timer");
    await patch({ timers: [] });
    await answer("Timer cancelled");
    type("play interstellar");
    await answer("Playing interstellar");
    type("undo");
    expect(commands()).toHaveLength(2);
    expect(within(box()).getByText("I can't undo “play interstellar”")).toBeTruthy();
  });

  it("nor after a button, and once is once", async () => {
    await returning({ timers: [timer("Tea")] });
    type("cancel tea timer");
    await patch({ timers: [] });
    await answer("Timer cancelled");
    type("undo");
    expect(commands()).toHaveLength(2);
    await answer("The tea timer is back");
    type("undo");
    expect(commands()).toHaveLength(2);
    expect(within(box()).getByText("Nothing to undo right now")).toBeTruthy();
  });
});

describe("timers", () => {
  it("come back under their own name, where the TV can do that", () => {
    expect(timerAgain(timer("5 minutes", { ends_at: 299 }), 0, true)).toBe("bring back the timer with 299 seconds: 5 minutes");
    expect(timerAgain(timer("30 minutes", { action: "pause" }), 0, true)).toBe("bring back the sleep timer with 480 seconds: 30 minutes");
    expect(timerAgain(timer("5 minutes", { ends_at: 299 }), 0)).toBe("timer 4 minutes and 59 seconds");
  });

  it("are called by name when they are cancelled", () => {
    const said = (label: string, action = "notify") => cancelledText({ label, action } as never);
    expect([said("Rice"), said("7 pm"), said("10 minutes"), said("Call mom now"), said("30 minutes", "pause")]).toEqual([
      "Rice timer cancelled", "7 pm alarm cancelled", "Timer cancelled", "Timer cancelled: Call mom now", "Sleep timer cancelled",
    ]);
  });

  it("ring until someone has seen it, and give five minutes more", () => {
    vi.useFakeTimers();
    const [onDismiss, onSuggest] = [vi.fn(), vi.fn()];
    const bell = { id: "b", kind: "info" as const, text: "Time's up: Eggs", mine: true, news: true, bell: true, more: fiveMore(timer("Eggs"))! };
    render(<Toasts toasts={[bell]} onDismiss={onDismiss} onSuggest={onSuggest} />);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "5 more minutes" }));
    expect(onSuggest).toHaveBeenCalledWith("set a eggs timer for 300 seconds");
    act(() => void vi.advanceTimersByTime(BELL_MS));
    expect(onDismiss).toHaveBeenCalledWith("b");
    expect([fiveMore(timer("7 pm")), fiveMore(timer("30 minutes", { action: "pause" }))]).toEqual(["timer 5 minutes", undefined]);
  });
});

it("a bell is answered when a friend gives it more time", () => {
  const bell = { id: "b", kind: "info" as const, text: "Time's up: Eggs", mine: true, news: true, bell: true, more: "set a eggs timer for 300 seconds" };
  const rung = roomReducer({ ...initialView, hasSnapshot: true }, { type: "toast", toast: bell });
  const after = (label: string) => roomReducer(rung, { type: "msg", msg: incoming("state.patch", { rev: 1, timers: [timer(label)] } as never) as never }).toasts;
  expect(after("Pasta")).toHaveLength(1);
  expect(after("Eggs")).toHaveLength(0);
});

it("a bar that is half full is half as long", () => {
  const { container } = render(<Track fraction={0.5} dragging={false} height={36} rest={10} glide="1s linear" />);
  expect((container.querySelector(".bg-accent") as HTMLElement).style.transform).toBe("translateX(calc(-100% + max(50%, 16px)))");
});

it("recent commands are worth saying again", () => {
  for (const once of ["turn it down a bit", "play the first one", "how long left on tea", "thanks", "play it slower"]) expect(rememberCommand(once), once).toEqual([]);
  expect(rememberCommand("volume 30")).toEqual(["volume 30"]);
  expect(shortChoice("Volume 30", "Say or type things like these:")).toBe("Volume 30");
});

describe("the nineteenth review", () => {
  const tabs = (ids: string[]) => ids.map((id) => ({ id, title: id, url: `https://${id}.example/`, active: id === "b" }));

  it("Undo beside a tab closed by its key brings back that tab, not the volume of earlier", async () => {
    await returning({ tabs: tabs(["a", "b"]) });
    type("volume 80");
    await patch({ volume: 80 });
    await answer("Volume 80%");
    fireEvent.click(screen.getByRole("button", { name: /Close tab/ }));
    await patch({ tabs: tabs(["a"]) });
    await answer("Tab closed");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(commands().at(-1)!.payload).toMatchObject({ action: "tab_reopen", args: { tab_id: "b" } });
  });

  it("the word undo does not reach past a button pressed since", async () => {
    await returning();
    type("volume 80");
    await patch({ volume: 80 });
    await answer("Volume 80%");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await answer("Next");
    const before = commands().length;
    type("undo");
    expect(commands()).toHaveLength(before);
    expect(within(box()).getByText("Nothing to undo right now")).toBeTruthy();
  });

  it("a length picked from the question can be undone by the word", async () => {
    await returning();
    type("timer");
    const id = commands().at(-1)!.payload.command_id;
    await act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: id, ok: true, message: "How long?", ask: { question: "How long should it run?", choices: ["Timer 5 minutes"] }, tier_used: "os", latency_ms: 5 } as never)));
    fireEvent.click(screen.getByRole("button", { name: "Timer 5 minutes" }));
    await patch({ timers: [timer("5 minutes", { ends_at: 300 })] });
    await answer("Timer set for 5 minutes");
    type("undo");
    expect(commands().at(-1)!.payload).toMatchObject({ action: "timer_cancel" });
  });

  it("an older TV is not asked for what it cannot do", async () => {
    await returning({ tabs: tabs(["a", "b"]), agent: { kind: "windows", name: "PC", capabilities: ["timers", "tabs", "tab_list"] } });
    type("close the tab");
    await patch({ tabs: tabs(["a"]) });
    await answer("Tab closed");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    const before = commands().length;
    type("undo");
    expect(commands()).toHaveLength(before);
    expect(within(box()).getByText("I can't undo “close the tab”")).toBeTruthy();
  });

  it("a bell without a name is answered too, and leaves room for what friends do", () => {
    const bell = { id: "b", kind: "info" as const, text: "Time's up: 10 minutes", mine: true, news: true, bell: true, more: fiveMore(timer("10 minutes"))! };
    const rung = roomReducer({ ...initialView, hasSnapshot: true }, { type: "toast", toast: bell });
    const more = incoming("state.patch", { rev: 1, timers: [timer("5 minutes")] } as never) as never;
    expect(roomReducer(rung, { type: "msg", msg: more }).toasts).toHaveLength(0);
    const friend = incoming("cmd.result", { command_id: "x", ok: true, message: "Paused", by: "dev-2" } as never) as never;
    expect(roomReducer(rung, { type: "msg", msg: friend }).toasts.map((t) => t.text)).toEqual(["Time's up: 10 minutes", "Paused"]);
  });
});
