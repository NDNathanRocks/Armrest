import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import type { AgentInfo } from "../contracts.gen";
import { abilitiesOf, legacyCapabilities } from "../utils/capabilities";
import { favSupported, findFav } from "../utils/favorites";
import type { Pairing } from "../utils/storage";
import { FakeSocket, incoming } from "./helpers";

const owner: Pairing = { roomId: "living-room1", deviceId: "dev-7", deviceToken: "tok", expiresAt: 2_000_000_000, deviceName: "Phone" };
const me = { device_id: "dev-7", name: "Pixel", online: true, last_seen: 1 };

const EXTENSION: AgentInfo = {
  kind: "extension",
  name: "Chrome extension",
  capabilities: ["media", "sliders", "apps", "tabs", "fullscreen", "subtitles", "speed", "skip_ad", "scroll", "share", "tv_qr", "invite", "bookmarks", "page_pointer", "page_keyboard"],
};

describe("what the TV's agent can do", () => {
  it("an older Windows PC is judged by its version, as before", () => {
    expect(legacyCapabilities("0.3.0").has("sliders")).toBe(true);
    expect(legacyCapabilities("0.3.0").has("apps")).toBe(false);
    expect(legacyCapabilities("0.6.0").has("power")).toBe(true);
    expect(legacyCapabilities("0.7.0").has("invite")).toBe(false);
    expect(legacyCapabilities("").has("media")).toBe(true); // before the PC answers
    expect(legacyCapabilities("").has("sliders")).toBe(false); // a PC from before versions were sent
  });

  it("a listed agent is taken at its word, and only the extension points to the app", () => {
    const ext = abilitiesOf({ agent: EXTENSION, daemon_version: "0.8.0" });
    expect(ext.has("page_pointer")).toBe(true);
    expect(ext.has("touchpad")).toBe(false);
    expect(ext.needsApp("touchpad")).toBe(true);
    expect(ext.needsApp("tabs")).toBe(false);
    const mac = abilitiesOf({ agent: { kind: "mac", capabilities: ["media"] }, daemon_version: "0.8.0" });
    expect(mac.needsApp("power")).toBe(false); // a Mac without it just does not show it
    expect(favSupported(findFav("sleep_display")!, ext)).toBe(false);
    expect(favSupported(findFav("new_tab")!, ext)).toBe(true);
    expect(favSupported(findFav("exit_fullscreen")!, ext)).toBe(true); // version gates are for old PCs only
  });
});

describe("the phone with each kind of agent", () => {
  beforeEach(() => {
    localStorage.clear();
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  async function connected(agent: AgentInfo | undefined, extra: Record<string, unknown> = {}) {
    localStorage.setItem("cj.pairing", JSON.stringify(owner));
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: "0.8.0", devices: [me], ...(agent ? { agent } : {}), ...extra }));
    });
    await screen.findByRole("tablist");
    return sock;
  }

  it("the extension: a pointer inside the tab, and power points to the app", async () => {
    await connected(EXTENSION);
    expect(screen.getByText(/inside the TV's browser tab/)).toBeInTheDocument(); // the pad is on the Remote tab
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const settings = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.click(screen.getByRole("button", { name: /PC power/ }));
    expect(settings).toHaveTextContent("Get the Armrest app for full control");
    expect(settings).not.toHaveTextContent("Voice replies");
    expect(settings).not.toHaveTextContent("Pop-up protection");
    fireEvent.click(screen.getByRole("button", { name: /This phone/ }));
    expect(settings).toHaveTextContent("Chrome extension 0.8.0");
  });

  it("the extension without page control: the touchpad tab says how to get it", async () => {
    await connected({ ...EXTENSION, capabilities: EXTENSION.capabilities!.filter((c) => !c.startsWith("page_")) });
    expect(screen.queryByTestId("touchpad")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Keys/ }));
    expect(screen.getByRole("complementary", { name: "Get the app for full control" })).toHaveTextContent(/Typing and clicks/);
    expect(screen.queryByRole("button", { name: /Type with the keyboard/ })).not.toBeInTheDocument();
  });

  it("the Mac app shows everything it lists, with no upsell", async () => {
    await connected({ kind: "mac", name: "Armrest for Mac", capabilities: ["media", "sliders", "power", "touchpad", "keyboard", "apps"] });
    expect(screen.getByTestId("touchpad")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /^Browse/ }));
    expect(screen.getByRole("region", { name: "Apps" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toHaveTextContent("PC power");
    expect(screen.queryByText("Get the Armrest app for full control")).not.toBeInTheDocument();
  });

  it("before the TV answers, draws the controls it had last time instead of a guess", async () => {
    await connected(EXTENSION);
    cleanup();
    FakeSocket.reset();
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    await act(async () => FakeSocket.last.open()); // connected, but no snapshot yet
    await screen.findByRole("tablist");
    // the extension again: its tab pointer, never the Windows touchpad that would vanish
    expect(screen.getByText(/inside the TV's browser tab/)).toBeInTheDocument();
  });
});
