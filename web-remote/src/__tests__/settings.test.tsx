import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import type { AgentInfo } from "../contracts.gen";
import { emptyRoom, normalizeRoom } from "../state/roomReducer";
import { FakeSocket, incoming } from "./helpers";

beforeEach(() => {
  FakeSocket.reset();
  localStorage.clear();
  vi.stubGlobal("WebSocket", FakeSocket);
  localStorage.setItem(
    "cj.pairing",
    JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-1", deviceToken: "t", expiresAt: 2_000_000_000, deviceName: "Pixel" }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function openSettings(voice?: Record<string, unknown>) {
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  await act(async () => FakeSocket.last.open());
  await act(async () => FakeSocket.last.receive(incoming("state.snapshot", { pc_online: true, rev: 1, ...(voice ? { voice } : {}) })));
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  return FakeSocket.last;
}

/** Settings groups start closed: open one by its heading. */
const openGroup = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));

const texts = (sock: FakeSocket) =>
  sock.sent.filter((m) => m["type"] === "cmd.text").map((m) => (m["payload"] as { text: string }).text);

describe("voice reply settings", () => {
  it("shows the choices the TV reports and sends them as ordinary commands", async () => {
    const sock = await openSettings({ enabled: true, style: "friendly", voice: "us_female", buttons: false, engine: "edge" });
    expect(screen.queryByRole("switch", { name: "Voice replies" })).not.toBeInTheDocument(); // closed at first
    openGroup(/Voice & audio/);
    expect(screen.getByRole("switch", { name: "Voice replies" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Friendly" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Aria/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Speaking with Microsoft neural voices/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Brief" }));
    fireEvent.click(screen.getByRole("button", { name: /Aurora/ }));
    fireEvent.click(screen.getByRole("switch", { name: "Speak after button taps" }));
    fireEvent.click(screen.getByRole("button", { name: "Hear it" }));
    fireEvent.click(screen.getByRole("switch", { name: "Voice replies" }));
    expect(texts(sock)).toEqual([
      "set the style to brief",
      "use the british female voice",
      "speak for button taps",
      "test the voice",
      "turn voice replies off",
    ]);
  });

  it("is on by default before the TV has said anything, and hides the details when off", async () => {
    await openSettings();
    openGroup(/Voice & audio/);
    expect(screen.getByRole("switch", { name: "Voice replies" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Butler" })).toHaveAttribute("aria-pressed", "true");
    // the TV turns it off (e.g. someone said "stop talking"): every phone follows
    await act(async () =>
      FakeSocket.last.receive(incoming("state.patch", { rev: 2, voice: { enabled: false, style: "jarvis", voice: "british_male", buttons: false, engine: "none" } })),
    );
    expect(screen.getByRole("switch", { name: "Voice replies" })).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Hear it" })).not.toBeInTheDocument();
  });

  it("changes the mic mode and closes with Escape", async () => {
    await openSettings();
    openGroup(/Voice & audio/);
    fireEvent.click(screen.getByRole("button", { name: "Hold to talk" }));
    expect(localStorage.getItem("cj.micMode")).toBe("hold");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
  });

  it("is not available before pairing", () => {
    localStorage.clear();
    render(<App />);
    expect(screen.queryByRole("button", { name: "Settings" })).not.toBeInTheDocument();
  });
});

describe("room state from an older PC", () => {
  it("fills in voice defaults when the PC does not send them", () => {
    expect(normalizeRoom({ volume: 10 }).voice).toEqual(emptyRoom.voice);
    expect(normalizeRoom({ voice: { enabled: false } as never }).voice).toMatchObject({ enabled: false, style: "jarvis" });
  });
});

describe("suggestions", () => {
  it("offers ideas while nothing plays and remembers what you typed", async () => {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    await act(async () => FakeSocket.last.open());
    await act(async () => FakeSocket.last.receive(incoming("state.snapshot", { pc_online: true, rev: 1 })));
    fireEvent.click(await screen.findByRole("button", { name: "Turn on subtitles" }));
    expect(texts(FakeSocket.last)).toEqual(["Turn on subtitles"]);

    fireEvent.change(screen.getByLabelText("Type a command"), { target: { value: "go fullscreen" } });
    fireEvent.submit(screen.getByLabelText("Type a command").closest("form")!);
    expect(localStorage.getItem("cj.recentCommands")).toBeNull(); // not before the TV has done it
    const id = (FakeSocket.last.sent.findLast((m) => m["type"] === "cmd.text")!["payload"] as { command_id: string }).command_id;
    await act(async () => FakeSocket.last.receive(incoming("cmd.result", { command_id: id, ok: true, message: "Fullscreen on", tier_used: "dom", latency_ms: 9 })));
    expect(JSON.parse(localStorage.getItem("cj.recentCommands") ?? "[]")).toEqual(["go fullscreen"]);
  });
});

describe("ad blocking setting", () => {
  it("shows the PC's choice and flips it with an ordinary command", async () => {
    const sock = await openSettings();
    openGroup(/TV screen/);
    const toggle = screen.getByRole("switch", { name: "Pop-up protection" });
    expect(toggle).toBeChecked(); // on until the PC says otherwise
    fireEvent.click(toggle);
    expect(texts(sock)).toEqual(["turn off ad blocking"]);
    await act(async () => sock.receive(incoming("state.patch", { browser: { adblock: false }, rev: 2 })));
    expect(screen.getByRole("switch", { name: "Pop-up protection" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("switch", { name: "Pop-up protection" }));
    expect(texts(sock)).toEqual(["turn off ad blocking", "turn on ad blocking"]);
  });
});

describe("QR code settings", () => {
  it("shows, hides and (after confirming) resets the QR on the TV", async () => {
    const sock = await openSettings();
    openGroup(/TV screen/);
    fireEvent.click(screen.getByRole("button", { name: "Show QR" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide QR" }));
    // it asks on the page, with the safe answer under the keyboard's focus
    fireEvent.click(screen.getByRole("button", { name: "Reset QR code" }));
    const question = screen.getByRole("alertdialog", { name: "Reset QR code" });
    expect(question).toHaveTextContent(/Old QR codes stop working/);
    expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(texts(sock)).toEqual(["show the qr code", "hide the qr code"]); // declined: nothing sent
    expect(screen.getByRole("button", { name: "Reset QR code" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Reset QR code" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Reset QR code" }));
    expect(texts(sock).at(-1)).toBe("reset the qr code");
  });
});

describe("removing guests", () => {
  it("on a PC that can, a new QR also removes guests, and an owner can remove every other phone", async () => {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    const agent: AgentInfo = { kind: "windows", name: "Armrest for Windows", capabilities: ["tv_qr", "remove_guests", "adblock"] };
    await act(async () => sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, agent })));
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    openGroup(/TV screen/);
    expect(screen.queryByRole("button", { name: "Reset QR code" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New QR code · remove guests" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove every other phone" }));
    expect(texts(sock)).toEqual([]); // both ask first
    fireEvent.click(screen.getByRole("button", { name: "New QR code" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove phones" }));
    expect(texts(sock)).toEqual(["reset the qr code", "remove every other phone"]);
  });
});

describe("settings layout", () => {
  it("opens one group at a time, with the heading saying whether it is open", async () => {
    await openSettings();
    const audio = screen.getByRole("button", { name: /Voice & audio/ });
    expect(audio).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(audio);
    expect(audio).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("switch", { name: "Voice replies" })).toBeInTheDocument();
    openGroup(/TV screen/);
    expect(audio).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("switch", { name: "Voice replies" })).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Pop-up protection" })).toBeInTheDocument();
  });

  it("keeps the TV name field focused while the app re-renders (the keyboard opening)", async () => {
    localStorage.setItem(
      "cj.tvs",
      JSON.stringify([
        { label: "Living room", pairing: { roomId: "room-abcdef123", deviceId: "dev-1", deviceToken: "t", expiresAt: 2_000_000_000, deviceName: "Pixel" } },
        { label: "Bedroom", pairing: { roomId: "room-other4567", deviceId: "dev-2", deviceToken: "u", expiresAt: 2_000_000_000, deviceName: "Pixel" } },
      ]),
    );
    const sock = await openSettings();
    const field = screen.getByRole("textbox", { name: "Name of Bedroom" });
    field.focus();
    // anything that re-renders the app: a state patch, or the keyboard changing the viewport
    await act(async () => sock.receive(incoming("state.patch", { rev: 2, volume: 40 })));
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "Kids' room" } });
    fireEvent.blur(field);
    expect(JSON.parse(localStorage.getItem("cj.tvs") ?? "[]")[1].label).toBe("Kids' room");
  });

  it("switches between dark, light, a colour and the phone's own setting", async () => {
    await openSettings();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("radiogroup", { name: "Colour" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("cj.theme")).toBe("light");
    // Colour asks which one: it starts on pink and offers the others
    fireEvent.click(screen.getByRole("radio", { name: "Colour" }));
    expect(document.documentElement.dataset.theme).toBe("pink");
    expect(screen.getByRole("radio", { name: "Colour" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Pink" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Purple" }));
    expect(document.documentElement.dataset.theme).toBe("purple");
    expect(localStorage.getItem("cj.theme")).toBe("purple");
    fireEvent.click(screen.getByRole("radio", { name: "Auto" }));
    expect(localStorage.getItem("cj.theme")).toBe("system");
    expect(screen.getByText(/Follows this phone/)).toBeInTheDocument();
    // back to Colour: the colour picked last, not pink again
    fireEvent.click(screen.getByRole("radio", { name: "Colour" }));
    expect(document.documentElement.dataset.theme).toBe("purple");
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("cj.theme")).toBeNull();
  });

  it("opens the activity log from Settings (it is no longer in the header)", async () => {
    await openSettings();
    expect(screen.queryByRole("button", { name: /^Log/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Activity/ }));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    expect(screen.getByRole("dialog", { name: /log/i })).toBeInTheDocument();
  });
});
