import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Favorites } from "../components/Favorites";
import type { SharedButton } from "../contracts.gen";
import { legacyAbilities } from "../utils/capabilities";
import { buttonSignature, loadCustomKeys, saveCustomKeys, shareArgs, unshared, type CustomButton } from "../utils/favorites";

const REOPEN: CustomButton = { id: "custom_reopen", label: "Reopen", key: "t", mods: ["ctrl", "shift"] };
const MOVIE: SharedButton = { id: "sb_movie1", label: "Movie night", kind: "say", text: "volume 30 and fullscreen", by: "Pixel" };
const SAME_AS_REOPEN: SharedButton = { id: "sb_reopen", label: "Undo close", kind: "key", key: "t", mods: ["shift", "ctrl"], by: "Pixel" };

function openPicker(props: Partial<Parameters<typeof Favorites>[0]> = {}) {
  const onChange = vi.fn();
  render(
    <Favorites
      abilities={legacyAbilities("0.8.0")}
      slots={[null, null, null, null, null, null, null, null, null, null]}
      connected
      keysAllowed
      onSend={() => undefined}
      onChange={onChange}
      {...props}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add a favourite to slot 1" }));
  return { onChange, dialog: screen.getByRole("dialog", { name: "Choose a favourite" }) };
}

beforeEach(() => {
  localStorage.clear();
  saveCustomKeys([REOPEN]);
});
afterEach(cleanup);

describe("the TV's button gallery", () => {
  it("a shared button is copied into this phone's buttons and put in the slot", () => {
    const { onChange, dialog } = openPicker({ shared: [MOVIE] });
    const gallery = within(dialog).getByRole("region", { name: "From this TV" });
    fireEvent.click(within(gallery).getByRole("button", { name: /Movie night, “volume 30 and fullscreen”, add to your phone/ }));
    const mine = loadCustomKeys();
    expect(mine).toHaveLength(2);
    expect(mine[1]).toMatchObject({ kind: "say", label: "Movie night", text: "volume 30 and fullscreen" });
    expect(mine[1]!.id).toMatch(/^custom_/); // this phone's own from now on
    expect(onChange.mock.calls.at(-1)![0][0]).toBe(mine[1]!.id);
  });

  it("one this phone already has is used as it is, not copied twice", () => {
    const { onChange, dialog } = openPicker({ shared: [SAME_AS_REOPEN] });
    fireEvent.click(within(dialog).getByRole("button", { name: /Undo close, Ctrl\+Shift\+T, already on your phone/ }));
    expect(loadCustomKeys()).toHaveLength(1);
    expect(onChange.mock.calls.at(-1)![0][0]).toBe("custom_reopen");
  });

  it("an owner shares the buttons the TV doesn't have yet, and can take one back", () => {
    const onShare = vi.fn();
    const onUnshare = vi.fn();
    const { dialog } = openPicker({ shared: [MOVIE], onShare, onUnshare });
    fireEvent.click(within(dialog).getByRole("button", { name: "Share all with this TV" }));
    expect(onShare).toHaveBeenCalledWith([REOPEN]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove Movie night from this TV" }));
    expect(onUnshare).toHaveBeenCalledWith("sb_movie1");
  });

  it("says when everything is already shared", () => {
    const { dialog } = openPicker({ shared: [SAME_AS_REOPEN], onShare: vi.fn() });
    expect(within(dialog).getByRole("button", { name: "Shared with this TV" })).toBeDisabled();
  });

  it("a guest can copy but neither share nor remove", () => {
    const { dialog } = openPicker({ shared: [MOVIE] });
    expect(within(dialog).queryByRole("button", { name: /with this TV/ })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /from this TV/ })).toBeNull();
  });

  it("no gallery section on a TV without shared buttons", () => {
    const { dialog } = openPicker();
    expect(within(dialog).queryByRole("region", { name: "From this TV" })).toBeNull();
  });
});

describe("sharing helpers", () => {
  it("match buttons by what they do and leave out shortcuts the PC refuses", () => {
    expect(buttonSignature(REOPEN)).toBe(buttonSignature(SAME_AS_REOPEN));
    const refused: CustomButton = { id: "custom_bad", label: "", key: "delete", mods: ["ctrl", "alt"] };
    expect(unshared([REOPEN, refused], [])).toEqual([REOPEN]);
    expect(JSON.parse(shareArgs([REOPEN]).buttons)).toEqual([{ label: "Reopen", kind: "key", key: "t", mods: ["ctrl", "shift"] }]);
  });
});
