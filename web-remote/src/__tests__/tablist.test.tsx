import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { COLLAPSED_ROWS, TabList } from "../components/TabList";
import type { AgentInfo, TabEntry } from "../contracts.gen";
import { FakeSocket, incoming } from "./helpers";

const tabs: TabEntry[] = [
  { id: "A", title: "Blinding Lights", url: "https://music.youtube.com/watch?v=1", active: true },
  { id: "B", title: "Inbox", url: "https://mail.example.com/", active: false },
  { id: "C", title: "", url: "", active: false },
];

function list(over: Partial<Parameters<typeof TabList>[0]> = {}) {
  const props = { tabs, disabled: false, onShow: vi.fn(), onClose: vi.fn(), onNewTab: vi.fn(), ...over };
  render(<TabList {...props} />);
  return props;
}

describe("the TV's tab list", () => {
  it("marks the tab on screen and shows another with a tap", () => {
    const p = list();
    expect(screen.getByRole("button", { name: "Blinding Lights On screen music.youtube.com" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("music.youtube.com")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New tab Empty tab show on the TV" })).toBeTruthy(); // a blank tab still has a name
    fireEvent.click(screen.getByRole("button", { name: "Blinding Lights On screen music.youtube.com" }));
    expect(p.onShow).not.toHaveBeenCalled(); // already there
    fireEvent.click(screen.getByRole("button", { name: "Inbox mail.example.com show on the TV" }));
    expect(p.onShow).toHaveBeenCalledWith("B");
    // chosen at once, before the TV answers
    expect(screen.getByRole("button", { name: "Inbox On screen mail.example.com" })).toBeTruthy();
  });

  it("closes a tab, hiding it straight away, and opens a new one", () => {
    const p = list();
    fireEvent.click(screen.getByRole("button", { name: "Close Inbox" }));
    expect(p.onClose).toHaveBeenCalledWith("B");
    expect(screen.queryByText("Inbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(p.onNewTab).toHaveBeenCalled();
  });

  it("puts the guess back when the TV does not change", () => {
    vi.useFakeTimers();
    try {
      list();
      fireEvent.click(screen.getByRole("button", { name: "Close Inbox" }));
      expect(screen.queryByText("Inbox")).toBeNull();
      act(() => vi.advanceTimersByTime(4500));
      expect(screen.getByText("Inbox")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a long list to a glance until asked", () => {
    const many = Array.from({ length: COLLAPSED_ROWS + 3 }, (_, i): TabEntry => ({ id: `T${i}`, title: `Page ${i}`, url: `https://s${i}.example/`, active: i === 0 }));
    list({ tabs: many });
    expect(screen.getAllByRole("listitem")).toHaveLength(COLLAPSED_ROWS);
    fireEvent.click(screen.getByRole("button", { name: `Show all ${many.length} tabs` }));
    expect(screen.getAllByRole("listitem")).toHaveLength(many.length);
  });

  it("says what to do when nothing is open, and is inert while disconnected", () => {
    list({ tabs: [], disabled: true });
    expect(screen.getByText(/No web pages are open on the TV/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "New tab" })).toBeDisabled();
  });
});

describe("the Browse tab", () => {
  beforeEach(() => {
    FakeSocket.reset();
    localStorage.clear();
    vi.stubGlobal("WebSocket", FakeSocket);
    localStorage.setItem(
      "cj.pairing",
      JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-1", deviceToken: "t", expiresAt: 2_000_000_000, deviceName: "Pixel" }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  async function open(agent: AgentInfo | null, version = "0.9.0") {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: version, agent, tabs })));
    fireEvent.click(await screen.findByRole("tab", { name: /^Browse/ }));
    return sock;
  }

  it("lists the TV's tabs on a PC that can, and switches with a tap", async () => {
    const sock = await open({ kind: "windows", name: "Armrest for Windows", capabilities: ["tabs", "tab_list", "bookmarks"] });
    fireEvent.click(screen.getByRole("button", { name: "Inbox mail.example.com show on the TV" }));
    const sent = sock.sent.filter((m) => m["type"] === "cmd.button");
    expect(sent.at(-1)?.["payload"]).toMatchObject({ action: "tab_activate", args: { tab_id: "B" } });
  });

  it("offers the tabs before and after on a PC that can't list its tabs", async () => {
    await open(null, "0.8.0");
    expect(screen.queryByRole("list", { name: "Open tabs" })).toBeNull();
    expect(screen.getByRole("button", { name: "Next tab" })).toBeTruthy();
  });
});
