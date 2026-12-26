import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../App";
import { CommandBar } from "../components/CommandBar";
import { badgeInfo } from "../components/ConnectionBadge";
import { initialView, roomReducer } from "../state/roomReducer";
import { incoming } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

it("the PC is not called offline before it had a chance to speak", () => {
  const online = { ...initialView, connection: "online" as const };
  expect(badgeInfo(online, "cloud").label).toBe("Connecting\u2026");
  expect(badgeInfo({ ...online, relayPcOnline: false }, "cloud")).toEqual({ label: "PC offline", tone: "bad" });
  const heard = roomReducer(online, { type: "msg", msg: incoming("state.snapshot", { rev: 1, pc_online: true } as never) });
  expect(badgeInfo(heard, "lan").label).toBe("Connected \u00b7 Wi-Fi");
});

it("knows an answer to its own words from an answer to a button", () => {
  const sent = (text?: string) => roomReducer({ ...initialView, connection: "online" }, { type: "sent", commandId: "c1", label: "x", at: 1, ...(text ? { text } : {}) } as never);
  const done = incoming("cmd.result", { command_id: "c1", ok: true, message: "Opened Netflix" });
  expect(roomReducer(sent("open netflix"), { type: "msg", msg: done }).toasts[0]).toMatchObject({ text: "Opened Netflix", typed: true });
  expect(roomReducer(sent(), { type: "msg", msg: done }).toasts[0]!.typed).toBeUndefined();
});

it("the answer stands where the words were typed, and makes room for the next ones", () => {
  vi.useFakeTimers();
  const onAnswered = vi.fn();
  const voice = { supported: true, active: false, armed: false, engine: "record", disarm: vi.fn(), toggle: vi.fn() } as never;
  render(<CommandBar disabled={false} voice={voice} micMode="tap" onSend={() => true} answer={{ id: "t1", text: "Opened Netflix" }} onAnswered={onAnswered} />);
  const field = screen.getByLabelText("Type a command");
  expect(screen.getByText("Opened Netflix")).toBeInTheDocument();
  expect(field).toHaveAttribute("placeholder", "");
  fireEvent.change(field, { target: { value: "p" } });
  expect(screen.queryByText("Opened Netflix")).toBeNull();
  act(() => void vi.advanceTimersByTime(2_700));
  expect(onAnswered).toHaveBeenCalledWith("t1");
});

it("someone new sees how to start at once", () => {
  render(<App />);
  expect(screen.getByRole("heading", { name: /Your PC, within arm/ })).toBeInTheDocument();
});
