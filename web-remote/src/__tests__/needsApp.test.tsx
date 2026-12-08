import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Toasts } from "../components/Toasts";
import { initialView, roomReducer, type RoomAction, type RoomView } from "../state/roomReducer";
import { incoming } from "./helpers";

const run = (view: RoomView, ...actions: RoomAction[]): RoomView => actions.reduce(roomReducer, view);
const msg = (...args: Parameters<typeof incoming>): RoomAction => ({ type: "msg", msg: incoming(...args) });
const pending = run(initialView, { type: "sent", messageId: "m", commandId: "c1", at: 1 });

describe("when the TV runs the browser extension", () => {
  it("a whole-computer request offers the Armrest app, to the phone that asked", () => {
    const v = run(
      pending,
      msg("cmd.result", { command_id: "c1", ok: false, message: "Get the Armrest app for full control.", detail: "needs_app" } as never),
    );
    expect(v.toasts.at(-1)).toMatchObject({ getApp: true, mine: true });
    render(<Toasts toasts={v.toasts} onDismiss={() => undefined} />);
    expect(screen.getByRole("link", { name: "Get the Armrest app" }).getAttribute("href")).toBe("/get.html");
  });

  it("recorded voice refused by the extension also offers the app", () => {
    const v = run(initialView, msg("error", { code: "needs_app", message: "Voice needs the Armrest app.", retryable: false } as never));
    expect(v.toasts.at(-1)).toMatchObject({ getApp: true });
  });

  it("an ordinary failure is a plain toast", () => {
    const v = run(pending, msg("cmd.result", { command_id: "c1", ok: false, message: "Nothing to play" } as never));
    expect(v.toasts.at(-1)?.getApp).toBeUndefined();
  });
});
