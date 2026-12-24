import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { displayCode, inviteLink } from "../components/InviteSheet";
import { pairCodeFromScan } from "../components/PairPanel";
import { readPairCode } from "../components/QRScanner";
import { initialView, roomReducer } from "../state/roomReducer";
import type { Pairing } from "../utils/storage";
import { FakeSocket, incoming } from "./helpers";

const owner: Pairing = { roomId: "living-room1", deviceId: "dev-7", deviceToken: "tok", expiresAt: 2_000_000_000, deviceName: "Phone" };
const me = { device_id: "dev-7", name: "Pixel", online: true, last_seen: 1 };

describe("invite links", () => {
  it("reads and checks ?code=, from the address bar or a scanned QR", () => {
    expect(readPairCode("?code=k7qm-4xpa")).toBe("K7QM4XPA");
    expect(readPairCode("?code=nope")).toBeNull();
    expect(readPairCode("")).toBeNull();
    expect(pairCodeFromScan(inviteLink("K7QM4XPA", "https://armrest-app.pages.dev"))).toBe("K7QM4XPA");
    expect(pairCodeFromScan("https://armrest-app.pages.dev/?room=room-abcdef12&secret=qr-secret-value-123456")).toBeNull();
    expect(displayCode("K7QM4XPA")).toBe("K7QM-4XPA");
  });

  it("only the phone that asked keeps the invite, and nobody gets a toast for it", () => {
    let view = roomReducer(initialView, { type: "sent", messageId: "m1", commandId: "c1", label: "x", at: 1 });
    view = roomReducer(view, { type: "invite_asked", commandId: "c1" });
    const reply = incoming("cmd.result", { command_id: "c1", ok: true, message: "Invite ready", invite: { code: "K7QM4XPA", expires_s: 540 } });
    const mine = roomReducer(view, { type: "msg", msg: reply });
    expect(mine.invite).toMatchObject({ code: "K7QM4XPA", expiresS: 540 });
    expect(mine.toasts).toHaveLength(0);
    expect(mine.pending).toEqual({});
    const friend = roomReducer(initialView, { type: "msg", msg: reply });
    expect(friend.invite).toBeNull();
    expect(friend.toasts).toHaveLength(0);
  });
});

describe("hand the remote to a friend", () => {
  beforeEach(() => {
    localStorage.clear();
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  });

  async function connected(version: string, role?: "guest") {
    localStorage.setItem("cj.pairing", JSON.stringify(owner));
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: version, devices: [{ ...me, ...(role ? { role } : {}) }] }));
    });
    await screen.findByRole("tablist");
    return sock;
  }

  const invites = (sock: FakeSocket) =>
    sock.sent.filter((m) => m["type"] === "cmd.button" && (m["payload"] as { action: string }).action === "invite");

  it("shows the PC's code as a QR and a code, and fetches a new one after a friend joins", async () => {
    const sock = await connected("0.8.0");
    fireEvent.click(screen.getByRole("button", { name: /Invite a friend/ }));
    expect(screen.getByRole("dialog", { name: "Invite a friend" })).toHaveTextContent("Getting a code");
    const ask = invites(sock).at(-1)!;
    const commandId = (ask["payload"] as { command_id: string }).command_id;
    await act(async () => {
      sock.receive(incoming("cmd.result", { command_id: commandId, ok: true, message: "Invite ready", invite: { code: "K7QM4XPA", expires_s: 540 } }));
    });
    expect(screen.getByTestId("invite-code")).toHaveTextContent("K7QM-4XPA");
    expect(screen.getByRole("img", { name: "Invite QR code" })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Invite a friend" })).toHaveTextContent(/Works once, for 9 min/);

    const before = invites(sock).length;
    await act(async () => {
      sock.receive(incoming("state.patch", { rev: 2, devices: [me, { device_id: "dev-8", name: "Sam", online: true, last_seen: 2 }] }));
    });
    expect(invites(sock).length).toBe(before + 1); // the used code is replaced
    expect(screen.getByText("Sam has the remote")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog", { name: "Invite a friend" })).not.toBeInTheDocument();
  });

  it("shares the link with the share sheet", async () => {
    const shareFn = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "share", { configurable: true, value: shareFn });
    const sock = await connected("0.8.0");
    fireEvent.click(screen.getByRole("button", { name: /Invite a friend/ }));
    const commandId = (invites(sock).at(-1)!["payload"] as { command_id: string }).command_id;
    await act(async () => {
      sock.receive(incoming("cmd.result", { command_id: commandId, ok: true, message: "", invite: { code: "K7QM4XPA", expires_s: 540 } }));
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Share link" })));
    expect(shareFn).toHaveBeenCalledWith(expect.objectContaining({ url: `${window.location.origin}/?code=K7QM4XPA` }));
    delete (navigator as unknown as Record<string, unknown>)["share"];
  });

  it("asks again while the PC has no code ready", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const sock = await connected("0.8.0");
    fireEvent.click(screen.getByRole("button", { name: /Invite a friend/ }));
    const commandId = (invites(sock).at(-1)!["payload"] as { command_id: string }).command_id;
    await act(async () => {
      sock.receive(incoming("cmd.result", { command_id: commandId, ok: false, message: "Getting a code, one moment..." }));
    });
    expect(screen.queryByText(/one moment/)).not.toBeInTheDocument(); // no toast
    const before = invites(sock).length;
    await act(async () => vi.advanceTimersByTime(1600));
    expect(invites(sock).length).toBeGreaterThan(before);
  });

  it("offline, it says so instead of getting a code for ever", async () => {
    const sock = await connected("0.8.0");
    fireEvent.click(screen.getByRole("button", { name: /Invite a friend/ }));
    await act(async () => sock.drop());
    const sheet = screen.getByRole("dialog", { name: "Invite a friend" });
    expect(sheet).toHaveTextContent("lost its connection to the TV");
    expect(sheet).not.toHaveTextContent("Getting a code");
  });

  it("is not offered to a guest, or by a PC older than 0.8.0", async () => {
    await connected("0.7.0");
    expect(screen.queryByRole("button", { name: /Invite a friend/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.queryByRole("button", { name: /Hand the remote to a friend/ })).not.toBeInTheDocument();
  });

  it("a guest phone gets no invite button", async () => {
    await connected("0.8.0", "guest");
    expect(screen.queryByRole("button", { name: /Invite a friend/ })).not.toBeInTheDocument();
  });

  it("opening an invite link pairs with the code and takes it out of the address bar", async () => {
    window.history.replaceState(null, "", "/?code=K7QM-4XPA");
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0));
    await act(async () => FakeSocket.last.open());
    // on the LAN the code goes in the first message (through the relay it is in the URL too)
    expect(FakeSocket.last.sent[0]).toMatchObject({ type: "pair.request", payload: { pair_code: "K7QM4XPA" } });
    expect(window.location.search).toBe("");
  });
});

describe("a guest phone in the room", () => {
  it("the PC's refusal is shown on the sheet once, not as a toast, and asking stops", () => {
    let view = roomReducer(initialView, { type: "sent", messageId: "m1", commandId: "c1", label: "x", at: 1 });
    view = roomReducer(view, { type: "invite_asked", commandId: "c1" });
    const refusal = incoming(
      "error",
      { code: "guest_present", message: "A guest phone is connected", retryable: false },
      { reply_to: "m1" },
    );
    view = roomReducer(view, { type: "msg", msg: refusal });
    expect(view.inviteBlocked).toBe("A guest phone is connected");
    expect(view.toasts).toHaveLength(0);
    expect(roomReducer(view, { type: "invite_closed" }).inviteBlocked).toBeNull();
  });
});
