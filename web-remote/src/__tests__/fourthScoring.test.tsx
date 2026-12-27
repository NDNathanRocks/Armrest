import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FriendsBar, phoneColour } from "../components/FriendsBar";
import { QRScanner } from "../components/QRScanner";
import { SettingsSheet } from "../components/SettingsSheet";
import { SiteTile } from "../components/SiteTile";
import { TimerList } from "../components/TimerList";
import { Toasts } from "../components/Toasts";
import { initialView, roomReducer, type RoomAction } from "../state/roomReducer";
import { incoming } from "./helpers";

it("the next command clears the last one's error", () => {
  const steps: RoomAction[] = [
    { type: "sent", messageId: "m1", commandId: "c1", text: "florble" },
    { type: "msg", msg: incoming("cmd.result", { command_id: "c1", ok: false, message: "Sorry, I did not catch that." }) },
  ];
  const failed = steps.reduce(roomReducer, initialView);
  expect(failed.toasts).toHaveLength(1);
  expect(roomReducer(failed, { type: "sent", messageId: "p" }).toasts).toHaveLength(1); // the touchpad is not a command
  expect(roomReducer(failed, { type: "sent", messageId: "m2", commandId: "c2", text: "play lofi" }).toasts).toEqual([]);
});

it("a shutdown counts down with a Cancel button; a guest sees it and cannot stop it", () => {
  const timers = [{ timer_id: "shutdown", label: "Shutting down", ends_at: 160, action: "shutdown" }];
  const onCancel = vi.fn();
  const { rerender } = render(<TimerList timers={timers} now={() => 100_000} onCancel={onCancel} />);
  expect(screen.getByRole("listitem")).toHaveTextContent(/Shutting down the PC\s*1:00/);
  fireEvent.click(screen.getByRole("button", { name: "Cancel the shutdown" }));
  expect(onCancel).toHaveBeenCalledWith("shutdown");
  rerender(<TimerList timers={timers} now={() => 100_000} onCancel={onCancel} guest />);
  expect(screen.queryByRole("button")).toBeNull();
});

it("Settings counts down with the TV, not by itself: a cancel elsewhere ends it", () => {
  const sheet = (shutdownMs?: number) => (
    <SettingsSheet voice={{ enabled: true, buttons: false, engine: "edge", style: "short", voice: "" } as never} adblock micMode="hold" micModeApplies={false} version="0.9.0" disabled={false} onCommand={vi.fn()} onMicMode={vi.fn()} onUnpair={vi.fn()} onClose={vi.fn()} onPower={vi.fn()} shutdownMs={shutdownMs} />
  );
  const { rerender } = render(sheet(Date.now() + 30_000));
  fireEvent.click(screen.getByRole("button", { name: /PC power/ }));
  expect(screen.getByRole("button", { name: /^Cancel the shutdown · (29|30) s left$/ })).toBeInTheDocument();
  rerender(sheet(0));
  expect(screen.queryByRole("button", { name: /shutdown/ })).toBeNull(); // nothing to cancel any more
  rerender(sheet(undefined)); // an older PC does not say whether one is coming: then it can always be asked
  expect(screen.getByRole("button", { name: "Cancel a shutdown" })).toBeInTheDocument();
});

it("an owner can take a phone off the list, after a question", () => {
  const onRemove = vi.fn();
  const phone = (device_id: string, online: boolean) => ({ device_id, name: `Phone ${device_id}`, online, last_seen: 1, role: "guest" as const });
  render(<FriendsBar devices={[phone("me", true), phone("old", false)]} selfId="me" onRole={vi.fn()} onRemove={onRemove} />);
  fireEvent.click(screen.getByRole("button", { name: /Phone old/ }));
  fireEvent.click(screen.getByRole("button", { name: "Remove this phone" }));
  expect(onRemove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(onRemove).toHaveBeenCalledWith("old");
});

it("a second Pixel 9 is \"Pixel 9 (2)\", in a colour of its own", () => {
  expect(phoneColour("id-2", ["id-1", "id-2"])).not.toBe(phoneColour("id-1", ["id-1", "id-2"]));
});

it("passing words stand with the other messages, off the keys, when nothing on the page can say them", () => {
  render(<Toasts toasts={[{ id: "t", kind: "ok", text: "Louder", mine: false }]} place="foot" onDismiss={vi.fn()} />);
  const word = screen.getByText("Louder");
  expect(word.closest("ul")).toHaveClass("bottom-0", "pointer-events-none");
});

it("a phone without a network is not offered to pair again: that cannot work", () => {
  render(<QRScanner connection="unreachable" hasPairParams={false} paired phoneOffline onScan={vi.fn()} onCode={vi.fn()} onRetry={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Pair again" })).toBeNull();
  expect(screen.getByRole("button", { name: "Try now" })).toBeInTheDocument();
});

it("YouTube and YouTube Music are told apart by a sign, others by their letter", () => {
  const tile = (site: string) => render(<SiteTile site={site} letter="Y" icon="tv" className="" />).container.firstElementChild!;
  expect(tile("music.youtube.com").querySelector("svg")!.innerHTML).not.toBe(tile("youtube.com").querySelector("svg")!.innerHTML);
  expect(tile("netflix.com")).toHaveAttribute("data-letter", "Y");
});
