import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { PairPanel } from "../components/PairPanel";
import { browserPairingStorage } from "../utils/storage";
import { FakeSocket, incoming } from "./helpers";

beforeEach(async () => {
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
  await browserPairingStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});
const phone = (role: string) => ({ device_id: "dev-1", name: "iPhone", online: true, last_seen: 1, role });
const settle = (ms = 50) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

it("a guest stays a guest while a restarted PC does not know yet who is here", async () => {
  localStorage.setItem("cj.pairing", JSON.stringify({ roomId: "room-abcdef123", deviceId: "dev-1", deviceToken: "t", expiresAt: 2e9, deviceName: "iPhone" }));
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  const tv = FakeSocket.last;
  const snapshot = (rev: number, devices: unknown[]) =>
    act(async () => tv.receive(incoming("state.snapshot", { pc_online: true, rev, daemon_version: "1.0.0", devices } as never)));
  await act(async () => tv.open());
  await snapshot(9, [phone("guest")]);
  await snapshot(2, []);
  expect(screen.queryByText(/owner now/)).toBeNull();
  expect(screen.queryByRole("tab", { name: /Keys/ })).toBeNull();
  await act(async () => tv.receive(incoming("state.patch", { rev: 3, devices: [phone("guest")] } as never)));
  expect(screen.queryByText(/guest now/)).toBeNull();
  expect(localStorage.getItem("cj.guest.v1")).toContain("room-abcdef123");
  await act(async () => tv.receive(incoming("state.patch", { rev: 4, devices: [phone("owner")] } as never)));
  expect(screen.getByText(/You're an owner now/)).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: /Keys/ })).toBeInTheDocument();
});

it("an invite link that was used already says so", async () => {
  window.history.replaceState(null, "", "/?code=K7QM-4XPA");
  render(<App />);
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  expect(screen.getByText("Pairing with your TV…")).toBeInTheDocument();
  await act(async () => FakeSocket.last.drop(1006));
  await settle();
  expect(screen.getByRole("alert")).toHaveTextContent("This invite no longer works");
  expect(screen.getByLabelText("Pairing code")).toHaveValue("K7QM-4XPA");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("button", { name: "Scan the code on the TV" })).toBeEnabled();
});

it("so does one that was scanned while the pairing panel stays on screen", () => {
  const props = { onScan: vi.fn(), onCode: vi.fn(), problem: "This invite no longer works" };
  const { rerender } = render(<PairPanel {...props} />);
  rerender(<PairPanel {...props} busy refused="K7QM4XPA" />);
  expect(screen.queryByRole("alert")).toBeNull();
  rerender(<PairPanel {...props} refused="K7QM4XPA" />);
  expect(screen.getByRole("alert")).toHaveTextContent("This invite no longer works");
});

it("a code that worked is not held against the next pairing", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /Type the code instead/ }));
  fireEvent.change(screen.getByLabelText("Pairing code"), { target: { value: "ZZZZ9999" } });
  fireEvent.click(screen.getByRole("button", { name: "Pair" }));
  await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  const tv = FakeSocket.last;
  await act(async () => tv.open());
  await act(async () => tv.receive(incoming("pair.granted", { device_id: "dev-1", device_token: "tok", expires_at: 2e9, room_id: "room-abcdef123" } as never)));
  await act(async () => tv.receive(incoming("state.snapshot", { pc_online: true, rev: 1, devices: [phone("owner")] } as never)));
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Forget this phone" }));
  fireEvent.click(screen.getByRole("button", { name: "Forget" }));
  expect(await screen.findByRole("button", { name: "Scan the code on the TV" })).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});
