import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { legacyAbilities } from "../utils/capabilities";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { Favorites } from "../components/Favorites";
import { NowPlayingCard } from "../components/NowPlayingCard";
import { Slider } from "../components/Slider";
import { VolumeSlider } from "../components/VolumeSlider";
import { WatchOnPhone } from "../components/WatchOnPhone";
import {
  DEFAULT_FAVORITES,
  DEFAULT_KEY_FAVORITES,
  LIBRARY,
  MAX_ROWS,
  MAX_SLOTS,
  ROW,
  SLOTS,
  addRow,
  removeRow,
  append,
  dropSlot,
  assign,
  blockedReason,
  comboLabel,
  loadCustomKeys,
  loadFavorites,
  saveFavorites,
  swap,
} from "../utils/favorites";
import { resetAppCache } from "../utils/resetCache";
import { createThrottle } from "../utils/throttle";
import { versionAtLeast } from "../utils/version";
import { FakeSocket, incoming } from "./helpers";

/** jsdom has no layout: give the slider track a 200 px box starting at x = 0. */
function sizeTrack(el: HTMLElement): void {
  el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 200, bottom: 40, width: 200, height: 40, x: 0, y: 0, toJSON: () => ({}) });
  el.setPointerCapture = () => undefined;
}

describe("Slider", () => {
  it("follows the finger anywhere on the bar and commits on release", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(<Slider label="Volume" value={0} max={100} onChange={onChange} onCommit={onCommit} />);
    const bar = screen.getByRole("slider", { name: "Volume" });
    sizeTrack(bar);
    fireEvent.pointerDown(bar, { clientX: 50, pointerId: 1 });
    fireEvent.pointerMove(bar, { clientX: 150, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(75);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(bar, { clientX: 150, pointerId: 1 });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(75);
  });

  it("clamps to the ends of the bar", () => {
    const onChange = vi.fn();
    render(<Slider label="S" value={0} max={100} onChange={onChange} onCommit={() => undefined} />);
    const bar = screen.getByRole("slider");
    sizeTrack(bar);
    fireEvent.pointerDown(bar, { clientX: -80, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(0);
    fireEvent.pointerMove(bar, { clientX: 900, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(100);
  });

  it("works from the keyboard and exposes its value to screen readers", () => {
    const onCommit = vi.fn();
    render(<Slider label="Volume" value={40} max={100} step={5} valueText="40 percent" onChange={() => undefined} onCommit={onCommit} />);
    const bar = screen.getByRole("slider");
    expect(bar).toHaveAttribute("aria-valuenow", "40");
    expect(bar).toHaveAttribute("aria-valuetext", "40 percent");
    fireEvent.keyDown(bar, { key: "ArrowRight" });
    expect(onCommit).toHaveBeenLastCalledWith(45);
    fireEvent.keyDown(bar, { key: "End" });
    expect(onCommit).toHaveBeenLastCalledWith(100);
  });

  it("ignores touches while disabled", () => {
    const onChange = vi.fn();
    render(<Slider label="S" value={0} max={100} disabled onChange={onChange} onCommit={() => undefined} />);
    const bar = screen.getByRole("slider");
    sizeTrack(bar);
    fireEvent.pointerDown(bar, { clientX: 100, pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
    expect(bar).toHaveAttribute("aria-disabled", "true");
  });
});

describe("VolumeSlider", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends the level while dragging (throttled) and the final one on release", () => {
    const onLevel = vi.fn();
    render(<VolumeSlider level={20} muted={false} disabled={false} onLevel={onLevel} onToggleMute={() => undefined} />);
    const bar = screen.getByRole("slider", { name: "Volume" });
    sizeTrack(bar);
    fireEvent.pointerDown(bar, { clientX: 20, pointerId: 1 }); // 10 %
    for (let x = 30; x <= 160; x += 10) fireEvent.pointerMove(bar, { clientX: x, pointerId: 1 });
    expect(onLevel.mock.calls.length).toBeLessThan(4); // a fast drag is not one message per pixel
    fireEvent.pointerUp(bar, { clientX: 160, pointerId: 1 });
    expect(onLevel).toHaveBeenLastCalledWith(80);
  });

  it("keeps your value over the PC's older report for a moment, then follows the PC", () => {
    const { rerender } = render(<VolumeSlider level={20} muted={false} disabled={false} onLevel={() => undefined} onToggleMute={() => undefined} />);
    const bar = screen.getByRole("slider");
    sizeTrack(bar);
    fireEvent.pointerDown(bar, { clientX: 100, pointerId: 1 });
    fireEvent.pointerUp(bar, { clientX: 100, pointerId: 1 });
    rerender(<VolumeSlider level={20} muted={false} disabled={false} onLevel={() => undefined} onToggleMute={() => undefined} />);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "50");
    act(() => void vi.advanceTimersByTime(2000));
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "20");
  });

  it("the speaker button mutes, and a muted PC shows zero", () => {
    const onToggleMute = vi.fn();
    render(<VolumeSlider level={60} muted disabled={false} onLevel={() => undefined} onToggleMute={onToggleMute} />);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", expect.stringContaining("muted"));
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(onToggleMute).toHaveBeenCalledOnce();
  });
});

describe("seek slider on the Now Playing card", () => {
  const playing = { title: "Long film", source: "youtube" as const, is_playing: true, position_s: 100, duration_s: 1000 };

  it("scrubs to a time and sends it on release", () => {
    const onSeek = vi.fn();
    render(<NowPlayingCard playing={playing} pending={null} onSeek={onSeek} />);
    const bar = screen.getByRole("slider", { name: "Seek" });
    sizeTrack(bar);
    fireEvent.pointerDown(bar, { clientX: 100, pointerId: 1 }); // halfway = 500 s
    fireEvent.pointerUp(bar, { clientX: 100, pointerId: 1 });
    expect(onSeek).toHaveBeenLastCalledWith(500);
    expect(bar).toHaveAttribute("aria-valuetext", "8:20 of 16:40");
  });

  it("a drag survives the PC reporting a new position mid-drag (each seek makes it report)", () => {
    const onSeek = vi.fn();
    const { rerender } = render(<NowPlayingCard playing={playing} pending={null} onSeek={onSeek} />);
    const bar = screen.getByRole("slider", { name: "Seek" });
    sizeTrack(bar);
    fireEvent.pointerDown(bar, { clientX: 40, pointerId: 1 });
    rerender(<NowPlayingCard playing={{ ...playing, position_s: 200 }} pending={null} onSeek={onSeek} />);
    const still = screen.getByRole("slider", { name: "Seek" });
    expect(still).toBe(bar); // the same element: the drag was not cut short
    fireEvent.pointerMove(still, { clientX: 150, pointerId: 1 });
    fireEvent.pointerUp(still, { clientX: 150, pointerId: 1 });
    expect(onSeek).toHaveBeenLastCalledWith(750);
  });

  it("is a plain progress bar when the PC cannot seek or the length is unknown", () => {
    const { rerender } = render(<NowPlayingCard playing={playing} pending={null} />);
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    rerender(<NowPlayingCard playing={{ ...playing, duration_s: 0 }} pending={null} onSeek={() => undefined} />);
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });
});

describe("favourites", () => {
  it("the library has unique ids and the defaults all exist", () => {
    const ids = LIBRARY.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(DEFAULT_FAVORITES).toHaveLength(SLOTS);
    for (const id of DEFAULT_FAVORITES) expect(ids).toContain(id);
  });

  it("the Remote grid grows and shrinks by whole rows, and an old eight-slot grid gets the new defaults", () => {
    expect(addRow(DEFAULT_FAVORITES)).toHaveLength(SLOTS + ROW);
    expect(removeRow(addRow(DEFAULT_FAVORITES))).toEqual([...DEFAULT_FAVORITES]);
    expect(removeRow(DEFAULT_FAVORITES)).toHaveLength(SLOTS); // never fewer than two rows
    let full: (string | null)[] = [...DEFAULT_FAVORITES];
    for (let i = 0; i < 20; i++) full = addRow(full);
    expect(full).toHaveLength(ROW * MAX_ROWS);
    saveFavorites(addRow(DEFAULT_FAVORITES));
    expect(loadFavorites()).toHaveLength(SLOTS + ROW); // an added empty row is kept
    // saved by 0.7.0 (eight fixed slots): topped up to two rows of five from the new defaults
    localStorage.setItem("cj.favorites.v1", JSON.stringify(["mute", "fullscreen", null, null, null, null, null, "seek_fwd_10"]));
    expect(loadFavorites()).toEqual(["mute", "fullscreen", null, null, null, null, null, "seek_fwd_10", "reload", "next_tab"]);
  });

  it("Edit offers Add a row and Remove last row on the Remote grid", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Favorites rows abilities={legacyAbilities("0.4.0")} slots={[...DEFAULT_FAVORITES]} connected keysAllowed onSend={() => undefined} onChange={onChange} />,
    );
    expect(screen.queryByRole("button", { name: /Add a row/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("button", { name: /Remove last row/ })).not.toBeInTheDocument(); // two rows is the least
    fireEvent.click(screen.getByRole("button", { name: /Add a row/ }));
    const grown = onChange.mock.calls.at(-1)![0] as (string | null)[];
    expect(grown).toHaveLength(SLOTS + ROW);
    rerender(<Favorites rows abilities={legacyAbilities("0.4.0")} slots={grown} connected keysAllowed onSend={() => undefined} onChange={onChange} />);
    expect(screen.getAllByRole("button", { name: /Add a favourite to slot/ })).toHaveLength(ROW);
    fireEvent.click(screen.getByRole("button", { name: /Remove last row/ }));
    expect(onChange.mock.calls.at(-1)![0]).toEqual([...DEFAULT_FAVORITES]);
  });

  it("swap() moves a button to another slot, a gap included, and ignores slots that do not exist", () => {
    expect(swap(["a", "b", null], 0, 1)).toEqual(["b", "a", null]);
    expect(swap(["a", "b", null], 0, 2)).toEqual([null, "b", "a"]);
    expect(swap(["a", "b"], 0, 5)).toEqual(["a", "b"]);
  });

  it("in Edit, a swipe up or down scrolls the page; holding a button first picks it up", () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn();
      const slots = ["mute", "fullscreen", "play_pause", null, null, null, null, null, null, null];
      render(<Favorites abilities={legacyAbilities("0.4.0")} slots={slots} connected keysAllowed onSend={() => undefined} onChange={onChange} />);
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      const tiles = screen.getAllByRole("button", { name: /^(Change|Add a favourite)/ });
      tiles.forEach((el, i) => {
        // two rows of five 60 px tiles
        const left = (i % 5) * 60;
        const top = Math.floor(i / 5) * 60;
        el.getBoundingClientRect = () => ({ left, right: left + 56, top, bottom: top + 56, width: 56, height: 56, x: left, y: top, toJSON: () => ({}) });
      });
      const mute = screen.getByRole("button", { name: "Change Mute" });
      const touch = { pointerId: 1, isPrimary: true, pointerType: "touch" };
      // straight down at once: a scroll, the button stays put
      fireEvent.pointerDown(mute, { ...touch, clientX: 20, clientY: 20 });
      fireEvent.pointerMove(mute, { ...touch, clientX: 21, clientY: 80 });
      fireEvent.pointerUp(mute, { ...touch, clientX: 21, clientY: 80 });
      expect(onChange).not.toHaveBeenCalled();
      // held first: the same move drags it onto the slot below
      fireEvent.pointerDown(mute, { ...touch, clientX: 20, clientY: 20 });
      act(() => vi.advanceTimersByTime(250));
      fireEvent.pointerMove(mute, { ...touch, clientX: 21, clientY: 80 });
      fireEvent.pointerUp(mute, { ...touch, clientX: 21, clientY: 80 });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0]![0][5]).toBe("mute");
    } finally {
      vi.useRealTimers();
    }
  });

  it("in Edit, dragging a button onto another swaps them (and is not taken for a tap)", () => {
    const onChange = vi.fn();
    const slots = ["mute", "fullscreen", "play_pause", null, null, null, null, null, null, null];
    render(<Favorites abilities={legacyAbilities("0.4.0")} slots={slots} connected keysAllowed onSend={() => undefined} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByText(/drag it onto another/)).toBeInTheDocument();
    const tiles = screen.getAllByRole("button", { name: /^(Change|Add a favourite)/ });
    tiles.forEach((el, i) => {
      // a row of 60 px tiles
      el.getBoundingClientRect = () => ({ left: i * 60, right: i * 60 + 56, top: 0, bottom: 56, width: 56, height: 56, x: i * 60, y: 0, toJSON: () => ({}) });
    });
    const first = screen.getByRole("button", { name: "Change Mute" });
    fireEvent.pointerDown(first, { pointerId: 1, isPrimary: true, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(first, { pointerId: 1, isPrimary: true, clientX: 80, clientY: 22 });
    fireEvent.pointerMove(first, { pointerId: 1, isPrimary: true, clientX: 140, clientY: 22 });
    fireEvent.pointerUp(first, { pointerId: 1, isPrimary: true, clientX: 140, clientY: 22 });
    fireEvent.click(first);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0].slice(0, 3)).toEqual(["play_pause", "fullscreen", "mute"]);
    expect(screen.queryByRole("dialog", { name: "Choose a favourite" })).toBeNull(); // the drop is not a tap
  });

  it("the first tap after a drag counts, also when the phone sent no click for the drag", () => {
    const slots = ["mute", "fullscreen", "play_pause", null, null, null, null, null, null, null];
    render(<Favorites abilities={legacyAbilities("0.4.0")} slots={slots} connected keysAllowed onSend={() => undefined} onChange={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const first = screen.getByRole("button", { name: "Change Mute" });
    const touch = { pointerId: 1, isPrimary: true, pointerType: "touch" };
    fireEvent.pointerDown(first, { ...touch, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(first, { ...touch, clientX: 80, clientY: 22 });
    fireEvent.pointerUp(first, { ...touch, clientX: 80, clientY: 22 });
    fireEvent.pointerDown(first, { ...touch, clientX: 20, clientY: 20 });
    fireEvent.pointerUp(first, { ...touch, clientX: 20, clientY: 20 });
    fireEvent.click(first);
    expect(screen.getByRole("dialog", { name: "Choose a favourite" })).toBeInTheDocument();
  });

  it("a button can also be moved from its sheet: Move earlier / Move later", () => {
    const onChange = vi.fn();
    const slots = ["mute", "fullscreen", null, null, null, null, null, null, null, null];
    const { rerender } = render(<Favorites abilities={legacyAbilities("0.4.0")} slots={slots} connected keysAllowed onSend={() => undefined} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Change Mute" }));
    expect(screen.getByRole("button", { name: /Move earlier/ })).toBeDisabled(); // already first
    fireEvent.click(screen.getByRole("button", { name: /Move later/ }));
    const moved = onChange.mock.calls.at(-1)![0] as (string | null)[];
    expect(moved.slice(0, 2)).toEqual(["fullscreen", "mute"]);
    rerender(<Favorites abilities={legacyAbilities("0.4.0")} slots={moved} connected keysAllowed onSend={() => undefined} onChange={onChange} />);
    expect(screen.getByRole("button", { name: /Move earlier/ })).toBeEnabled(); // the sheet followed it
  });

  it("assign() never puts a button in two slots", () => {
    const next = assign(["a", "b", null], 2, "a");
    expect(next).toEqual([null, "b", "a"]);
  });

  it("saves and restores, and recovers from corrupt storage", () => {
    saveFavorites(["mute", null, "fullscreen"]);
    expect(loadFavorites().slice(0, 3)).toEqual(["mute", null, "fullscreen"]);
    expect(loadFavorites()).toHaveLength(SLOTS);
    localStorage.setItem("cj.favorites.v1", "{not json");
    expect(loadFavorites()).toEqual([...DEFAULT_FAVORITES]);
    localStorage.setItem("cj.favorites.v1", JSON.stringify(["nope", "mute"]));
    expect(loadFavorites().slice(0, 2)).toEqual([null, "mute"]); // unknown ids are dropped
  });

  it("shows two rows of five, sends the pressed one and edits through the picker", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();
    render(<Favorites abilities={legacyAbilities("0.4.0")} slots={[...DEFAULT_FAVORITES]} connected keysAllowed onSend={onSend} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Close tab" }));
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ id: "close_tab" }));

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Change Close tab" }));
    expect(onSend).toHaveBeenCalledTimes(1); // editing does not press anything
    fireEvent.click(screen.getByRole("button", { name: "Duplicate tab" }));
    expect(onChange).toHaveBeenCalledWith(["fullscreen", "subtitles", "duplicate_tab", "skip_ad", "back", "new_tab", "panic", "sleep_display", "reload", "next_tab"]);
  });

  it("an empty slot offers the picker, and Remove empties a slot", () => {
    const onChange = vi.fn();
    render(<Favorites abilities={legacyAbilities("0.4.0")} slots={["mute", null, null, null, null, null, null, null]} connected keysAllowed onSend={() => undefined} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a favourite to slot 2" }));
    expect(screen.getByRole("dialog", { name: "Choose a favourite" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "F5" }));
    expect(onChange).toHaveBeenCalledWith(["mute", "key_f5", null, null, null, null, null, null]);

    fireEvent.click(screen.getByRole("button", { name: "Change Mute" }));
    fireEvent.click(screen.getByRole("button", { name: /Remove/ }));
    expect(onChange).toHaveBeenLastCalledWith([null, null, null, null, null, null, null, null]);
  });

  it("disables everything when disconnected, and key buttons when remote input is off", () => {
    const { rerender } = render(<Favorites abilities={legacyAbilities("0.4.0")} slots={["mute", "key_f11"]} connected={false} keysAllowed onSend={() => undefined} onChange={() => undefined} />);
    expect(screen.getByRole("button", { name: "Mute" })).toBeDisabled();
    rerender(<Favorites abilities={legacyAbilities("0.4.0")} slots={["mute", "key_f11"]} connected keysAllowed={false} onSend={() => undefined} onChange={() => undefined} />);
    expect(screen.getByRole("button", { name: "Mute" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Fullscreen (F11)" })).toBeDisabled();
  });

  it("builds a keyboard shortcut button, presses it, keeps it after a reload, and deletes it", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();
    const slots = ["mute", null, null, null, null, null, null, null];
    const { unmount } = render(<Favorites abilities={legacyAbilities("0.4.0")} slots={slots} connected keysAllowed onSend={onSend} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a favourite to slot 2" }));
    fireEvent.click(screen.getByRole("button", { name: /New button/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ctrl" }));
    fireEvent.click(screen.getByRole("button", { name: "Shift" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Key" }), { target: { value: "t" } });
    expect(screen.getByText("Ctrl+Shift+T")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: /Name/ }), { target: { value: "Reopen tab" } });
    fireEvent.click(screen.getByRole("button", { name: "Add shortcut" }));

    const made = loadCustomKeys();
    expect(made).toEqual([expect.objectContaining({ label: "Reopen tab", key: "t", mods: ["ctrl", "shift"] })]);
    const id = made[0]!.id;
    expect(onChange).toHaveBeenCalledWith(["mute", id, null, null, null, null, null, null]);
    saveFavorites(["mute", id]);
    expect(loadFavorites().slice(0, 2)).toEqual(["mute", id]); // a custom id survives a reload
    unmount();

    render(<Favorites abilities={legacyAbilities("0.4.0")} slots={["mute", id]} connected keysAllowed onSend={onSend} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Reopen tab" }));
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ send: { kind: "key", key: "t", mods: ["ctrl", "shift"] } }));

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Change Reopen tab" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Reopen tab" }));
    expect(loadCustomKeys()).toEqual([]);
    expect(onChange).toHaveBeenLastCalledWith(["mute", null]);
  });

  it("saves a command as a button: it sends the words like the command bar, even without keys", () => {
    const onSend = vi.fn();
    const onChange = vi.fn();
    render(<Favorites abilities={legacyAbilities("0.6.0")} slots={[null]} connected keysAllowed={false} onSend={onSend} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a favourite to slot 1" }));
    fireEvent.click(screen.getByRole("button", { name: /New button/ }));
    fireEvent.click(screen.getByRole("button", { name: "Command" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Command" }), { target: { value: "volume 30 and fullscreen" } });
    fireEvent.change(screen.getByRole("textbox", { name: /Name/ }), { target: { value: "Movie night" } });
    fireEvent.click(screen.getByRole("button", { name: "Add button" }));
    const made = loadCustomKeys();
    expect(made).toEqual([expect.objectContaining({ kind: "say", label: "Movie night", text: "volume 30 and fullscreen" })]);
    const id = made[0]!.id;
    expect(onChange).toHaveBeenCalledWith([id]);
    cleanup();
    render(<Favorites abilities={legacyAbilities("0.6.0")} slots={[id]} connected keysAllowed={false} onSend={onSend} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Movie night" })); // enabled: it is words, not keys
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ send: { kind: "text", text: "volume 30 and fullscreen" } }));
  });

  it("the Keys tab grid keeps its own slots, with its own defaults, and grows past eight", () => {
    expect(loadFavorites("keys")).toEqual(DEFAULT_KEY_FAVORITES);
    saveFavorites(["mute", "key_f5"], "keys");
    expect(loadFavorites("keys").slice(0, 3)).toEqual(["mute", "key_f5", null]);
    expect(loadFavorites("keys")).toHaveLength(SLOTS); // never fewer than the Remote grid
    expect(loadFavorites("remote")).toEqual(DEFAULT_FAVORITES); // the Remote tab is untouched
    const twelve = [...DEFAULT_KEY_FAVORITES, "mute", "next", "prev", "key_f1"];
    saveFavorites(twelve, "keys");
    expect(loadFavorites("keys")).toEqual(twelve);
    saveFavorites([...twelve, null, null], "keys");
    expect(loadFavorites("keys")).toEqual(twelve); // trailing empties are not kept
    expect(loadFavorites("remote")).toHaveLength(SLOTS); // the Remote grid never grows
    expect(append(twelve, "panic")).toEqual([...twelve, "panic"]);
    expect(append(twelve, "mute")).toEqual([...DEFAULT_KEY_FAVORITES, null, "next", "prev", "key_f1", "mute"]); // moved, not doubled
    expect(dropSlot(twelve, 0)).toEqual(twelve.slice(1));
    expect(dropSlot(DEFAULT_KEY_FAVORITES, 0)[0]).toBeNull(); // at eight, a slot is emptied instead
    expect(append(Array.from({ length: MAX_SLOTS }, () => null), "mute")).toHaveLength(MAX_SLOTS);
  });

  it("My buttons: the add tile appends a slot, Remove takes the slot away", () => {
    const onChange = vi.fn();
    const slots = [...DEFAULT_KEY_FAVORITES, "mute"];
    render(<Favorites title="My buttons" growable abilities={legacyAbilities("0.6.0")} slots={slots} connected keysAllowed onSend={() => undefined} onChange={onChange} />);
    expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument(); // the ninth slot shows
    fireEvent.click(screen.getByRole("button", { name: "Add a button" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onChange).toHaveBeenCalledWith([...slots, "next"]);
    fireEvent.click(screen.getByRole("button", { name: "Change Mute" }));
    fireEvent.click(screen.getByRole("button", { name: /Remove/ }));
    expect(onChange).toHaveBeenLastCalledWith([...DEFAULT_KEY_FAVORITES]);
  });

  it("reads shortcut buttons saved before saved commands existed", () => {
    localStorage.setItem("cj.favorites.custom.v1", JSON.stringify([{ id: "custom_old", label: "", key: "t", mods: ["ctrl"] }]));
    expect(loadCustomKeys()).toEqual([{ id: "custom_old", label: "", key: "t", mods: ["ctrl"] }]);
    localStorage.setItem("cj.favorites.custom.v1", JSON.stringify([{ id: "custom_bad", label: "x", kind: "say", text: "" }]));
    expect(loadCustomKeys()).toEqual([]); // an empty command is not a button
  });

  it("refuses shortcuts the PC blocks", () => {
    expect(blockedReason("f4", ["alt"])).toMatch(/Alt\+F4/);
    expect(blockedReason("delete", ["ctrl", "alt"])).toMatch(/Ctrl\+Alt/);
    expect(blockedReason("esc", ["ctrl"])).not.toBeNull();
    expect(blockedReason("t", ["ctrl", "shift"])).toBeNull();
    expect(comboLabel("left", ["alt"])).toBe("Alt+←");
  });

  it("hides buttons an older PC cannot do, and greys them if already placed", () => {
    render(<Favorites abilities={legacyAbilities("0.3.0")} slots={["exit_fullscreen", null]} connected keysAllowed onSend={() => undefined} onChange={() => undefined} />);
    expect(screen.getByRole("button", { name: "Exit fullscreen" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add a favourite to slot 2" }));
    expect(screen.queryByRole("button", { name: "Duplicate tab" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New tab" })).toBeInTheDocument();
  });
});

describe("helpers", () => {
  it("versionAtLeast compares numbers, not strings", () => {
    expect(versionAtLeast("0.3.0", "0.3.0")).toBe(true);
    expect(versionAtLeast("0.10.1", "0.3.0")).toBe(true);
    expect(versionAtLeast("0.2.9", "0.3.0")).toBe(false);
    expect(versionAtLeast("1.0.0", "0.3.0")).toBe(true);
    expect(versionAtLeast("", "0.3.0")).toBe(false); // a PC too old to report a version
    expect(versionAtLeast("junk", "0.3.0")).toBe(false);
  });

  it("throttle sends the newest value at most once per interval, and flush sends at once", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const t = createThrottle(send, 100);
    t.push(1);
    t.push(2);
    t.push(3);
    expect(send).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(100));
    expect(send).toHaveBeenLastCalledWith(3);
    t.push(4);
    t.flush(9);
    expect(send).toHaveBeenLastCalledWith(9);
    act(() => void vi.advanceTimersByTime(500));
    expect(send).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});

describe("reset app cache", () => {
  it("clears service workers and caches, keeps pairing and favourites, then reloads", async () => {
    localStorage.setItem("cj.pairing", "keep-me");
    saveFavorites(["mute"]);
    localStorage.setItem("cj.recentCommands", '["x"]');
    const unregister = vi.fn().mockResolvedValue(true);
    const del = vi.fn().mockResolvedValue(true);
    const reload = vi.fn();
    await resetAppCache({
      serviceWorker: { getRegistrations: async () => [{ unregister }, { unregister }] },
      caches: { keys: async () => ["a", "b", "c"], delete: del },
      reload,
    });
    expect(unregister).toHaveBeenCalledTimes(2);
    expect(del).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem("cj.pairing")).toBe("keep-me");
    expect(loadFavorites()[0]).toBe("mute");
    expect(localStorage.getItem("cj.recentCommands")).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("still reloads when the browser has no service worker or Cache Storage", async () => {
    const reload = vi.fn();
    await resetAppCache({ reload });
    expect(reload).toHaveBeenCalledOnce();
  });

  it("still reloads when a step throws", async () => {
    const reload = vi.fn();
    await resetAppCache({
      serviceWorker: { getRegistrations: async () => Promise.reject(new Error("blocked")) },
      caches: { keys: async () => Promise.reject(new Error("blocked")), delete: async () => true },
      reload,
    });
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe("the remote page", () => {
  beforeEach(() => {
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
    window.history.replaceState(null, "", "/?room=room-abcdef123&secret=qr-secret-value-123456");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  async function pairedRemote(daemonVersion: string | undefined) {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(incoming("pair.granted", { device_id: "dev-7", device_token: "the.jwt.token", expires_at: 2_000_000_000 }));
    });
    await act(async () => {
      sock.receive(
        incoming("state.snapshot", {
          pc_online: true,
          mode: "lan",
          volume: 42,
          muted: false,
          rev: 3,
          ...(daemonVersion ? { daemon_version: daemonVersion } : {}),
          now_playing: { title: "Lofi Beats", source: "youtube", is_playing: true, position_s: 5, duration_s: 100 },
          devices: [{ device_id: "dev-7", name: "Pixel", online: true, last_seen: 1 }],
        }),
      );
    });
    await screen.findByRole("button", { name: "Play / Pause" });
    return sock;
  }

  it("lays out the page: seek, transport, volume, the command bar, then the touchpad and favourites", async () => {
    await pairedRemote("0.3.0");
    const order = ["Now playing", "Transport", "Volume", "Touchpad", "Favourites"].map((name) => {
      const el = screen.getAllByLabelText(name, { selector: "section, div" })[0]!;
      return el;
    });
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.getByRole("slider", { name: "Seek" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Volume" })).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getAllByRole("button", { name: /Add a favourite|Mute|Fullscreen/ }).length).toBeGreaterThan(0);
    // the command bar sits in the page, in reach without scrolling: after the volume, before the
    // touchpad, and no dock pinned over the bottom
    const bar = screen.getByTestId("command-pill");
    expect(order[2]!.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.compareDocumentPosition(order[3]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId("dock")).not.toBeInTheDocument();
  });

  it("PC power is for owners of a 0.6.0 PC; sleep and shut down ask first", async () => {
    const sock = await pairedRemote("0.6.0");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /PC power/ }));
    const sent = () => sock.sent.filter((m) => m["type"] === "cmd.button").map((m) => (m["payload"] as { action: string }).action);
    fireEvent.click(screen.getByRole("button", { name: "Lock" }));
    expect(sent().at(-1)).toBe("pc_lock");
    fireEvent.click(screen.getByRole("button", { name: /Shut down/ }));
    expect(screen.getByRole("alertdialog", { name: "Confirm" })).toHaveTextContent(/1 minute/);
    expect(sent().at(-1)).toBe("pc_lock"); // nothing yet
    fireEvent.click(screen.getByRole("button", { name: "Shut down" }));
    expect(sent().at(-1)).toBe("pc_shutdown");
    fireEvent.click(screen.getByRole("button", { name: /^Cancel the shutdown · \d+ s left$/ })); // now the one that matters
    expect(sent().at(-1)).toBe("pc_cancel_shutdown");
    expect(screen.getByRole("button", { name: "Cancel a shutdown" })).toBeInTheDocument(); // back to the quiet one
  });

  it("an older PC gets no power buttons and no link box", async () => {
    await pairedRemote("0.5.0");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.queryByText("PC power")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("tab", { name: /^Browse/ }));
    expect(screen.queryByLabelText("Link to open on the TV")).toBeNull();
  });

  it("opens a pasted link on the TV from the Saved tab", async () => {
    const sock = await pairedRemote("0.6.0");
    fireEvent.click(screen.getByRole("tab", { name: /^Browse/ }));
    fireEvent.change(screen.getByLabelText("Link to open on the TV"), { target: { value: "look https://youtu.be/abc ok" } });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(sock.sent.at(-1)).toMatchObject({ type: "cmd.button", payload: { action: "open_url", args: { url: "https://youtu.be/abc" } } });
  });

  it("the Keys tab has ten more buttons of your own above the keyboard", async () => {
    const sock = await pairedRemote("0.6.0");
    fireEvent.click(screen.getByRole("tab", { name: "Keys & shortcuts" }));
    const grid = screen.getByRole("region", { name: "My buttons" });
    expect(grid.querySelectorAll("button[aria-label]").length).toBeGreaterThanOrEqual(10);
    fireEvent.click(screen.getByRole("button", { name: "Fullscreen (F11)" }));
    expect(sock.sent.at(-1)).toMatchObject({ type: "input.key", payload: { key: "f11" } });
  });

  it("says which app is playing when it is not the TV browser", async () => {
    const sock = await pairedRemote("0.6.0");
    await act(async () => {
      sock.receive(
        incoming("state.patch", { rev: 4, now_playing: { title: "Blinding Lights · The Weeknd", is_playing: true, app: "Spotify", position_s: 1, duration_s: 200 } }),
      );
    });
    expect(await screen.findByText(/Spotify · Playing/)).toBeInTheDocument();
  });

  it("sends a slider value as a button command with a number, without tracking it as a task", async () => {
    const sock = await pairedRemote("0.3.0");
    const bar = screen.getByRole("slider", { name: "Volume" });
    sizeTrack(bar);
    sock.sent.length = 0;
    fireEvent.pointerDown(bar, { clientX: 150, pointerId: 1 });
    fireEvent.pointerUp(bar, { clientX: 150, pointerId: 1 });
    const volume = sock.sent.filter((m) => m["type"] === "cmd.button");
    expect(volume.at(-1)).toMatchObject({ payload: { action: "volume_set", args: { level: 75 } } });
  });

  it("falls back to buttons when the PC app is older than the sliders", async () => {
    await pairedRemote(undefined);
    expect(screen.queryByRole("slider", { name: "Volume" })).not.toBeInTheDocument();
    expect(screen.queryByRole("slider", { name: "Seek" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Volume up" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("the touchpad is on the Remote tab; the Keys tab holds typing, your buttons and the special keys", async () => {
    await pairedRemote("0.3.0");
    expect(screen.getByTestId("touchpad")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Type with the keyboard" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Keys & shortcuts" }));
    expect(screen.getByRole("tab", { name: "Keys & shortcuts" })).toHaveTextContent("Keys");
    expect(screen.queryByTestId("touchpad")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Tap here to type on the TV/ })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "My buttons" })).toBeInTheDocument(); // the drawer opens on your own buttons
    expect(screen.getByRole("group", { name: "Arrow keys" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "F-keys" }));
    expect(await screen.findByRole("group", { name: "Function keys" })).toBeInTheDocument();
  });

  it("Getting the newest version is in Settings and asks first", async () => {
    await pairedRemote("0.3.0");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /This phone/ }));
    fireEvent.click(screen.getByRole("button", { name: "Get the newest version" }));
    expect(screen.getByRole("button", { name: /Yes, reload/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Get the newest version" })).toBeInTheDocument();
    expect(screen.getByText(/PC app 0\.3\.0/)).toBeInTheDocument();
  });

  it("announces a newer release, and the notice can be dismissed", async () => {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(incoming("pair.granted", { device_id: "dev-7", device_token: "t", expires_at: 2_000_000_000 }));
    });
    await act(async () => {
      sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: "0.3.0", update_available: "0.4.0" }));
    });
    expect(await screen.findByText("0.4.0")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Get it" })).toHaveAttribute("rel", expect.stringContaining("noopener"));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss update notice" }));
    expect(screen.queryByText("0.4.0")).not.toBeInTheDocument();
  });

  it("shows trial days left, says when the trial has ended, and Buy asks the PC", async () => {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(incoming("pair.granted", { device_id: "dev-7", device_token: "t", expires_at: 2_000_000_000 }));
    });
    await act(async () => {
      sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: "1.0.0", license: { status: "trial", days_left: 3 } }));
    });
    expect(await screen.findByText(/Free trial:/)).toHaveTextContent("Free trial: 3 days left.");
    await act(async () => {
      sock.receive(incoming("state.patch", { rev: 2, license: { status: "expired", days_left: 0 } }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent("trial has ended");
    fireEvent.click(screen.getByRole("button", { name: "Buy" }));
    expect(sock.sent.at(-1)).toMatchObject({ type: "cmd.button", payload: { action: "buy" } });
    await act(async () => {
      sock.receive(incoming("state.patch", { rev: 3, license: null })); // bought
    });
    expect(screen.queryByRole("button", { name: "Buy" })).not.toBeInTheDocument();
  });

  it("offers the Apps row to a 0.4.0+ PC only, and a tap opens the site on the TV", async () => {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(incoming("pair.granted", { device_id: "dev-7", device_token: "t", expires_at: 2_000_000_000 }));
    });
    await act(async () => {
      sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: "0.3.0" }));
    });
    fireEvent.click(await screen.findByRole("tab", { name: /^Browse/ })); // the apps live on the Browse tab
    expect(screen.queryByRole("button", { name: "Open Netflix" })).not.toBeInTheDocument();
    await act(async () => {
      sock.receive(incoming("state.patch", { rev: 2, daemon_version: "0.4.0" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Open Netflix" }));
    expect(sock.sent.at(-1)).toMatchObject({ type: "cmd.text", payload: { text: "open netflix" } });
  });

  it("a guest phone gets no touchpad and no Keys, and is told why", async () => {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(incoming("pair.granted", { device_id: "dev-7", device_token: "t", expires_at: 2_000_000_000 }));
    });
    const me = { device_id: "dev-7", name: "Me", online: true, last_seen: 1 };
    await act(async () => {
      sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: "1.0.0", devices: [me] }));
    });
    expect(await screen.findByRole("region", { name: "Touchpad" })).toBeInTheDocument(); // on the Remote tab
    await act(async () => {
      sock.receive(incoming("state.patch", { rev: 2, devices: [{ ...me, role: "guest" }] }));
    });
    expect(screen.queryByRole("region", { name: "Touchpad" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Keys & shortcuts" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close tab" })).not.toBeInTheDocument(); // the owner's pages stay
    expect(screen.getByRole("button", { name: "Skip ad" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "You're a guest here" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Got it" })); // said once for each TV
    expect(screen.queryByRole("heading", { name: "You're a guest here" })).not.toBeInTheDocument();
    await act(async () => {
      sock.receive(incoming("state.patch", { rev: 3, devices: [{ ...me, role: "owner" }] }));
    });
    expect(screen.getByRole("tab", { name: "Keys & shortcuts" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close tab" })).toBeInTheDocument();
  });

  it("shows no licence banner for a PC that sends none (paid, or older than 1.0.0)", async () => {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(incoming("pair.granted", { device_id: "dev-7", device_token: "t", expires_at: 2_000_000_000 }));
    });
    await act(async () => {
      sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: "0.3.0" }));
    });
    await screen.findByRole("tablist");
    expect(screen.queryByRole("button", { name: "Buy" })).not.toBeInTheDocument();
  });
});

describe("Share to TV (Android share menu)", () => {
  const pairing = { roomId: "room-abcdef123", deviceId: "dev-7", deviceToken: "t.o.k", expiresAt: 2_000_000_000, deviceName: "Pixel" };
  beforeEach(() => {
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
    localStorage.setItem("cj.pairing", JSON.stringify(pairing));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  async function shareTo(version: string) {
    window.history.replaceState(null, "", "/share?title=Song&text=" + encodeURIComponent("Listen https://youtu.be/abc"));
    render(<App />);
    expect(window.location.pathname).toBe("/"); // a reload must not open it twice
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(incoming("state.snapshot", { pc_online: true, rev: 1, daemon_version: version }));
    });
    return sock;
  }

  it("opens the shared link on the TV once the phone is connected", async () => {
    const sock = await shareTo("0.6.0");
    await waitFor(() => expect(sock.sent.some((m) => m["type"] === "cmd.button")).toBe(true));
    const opened = sock.sent.filter((m) => m["type"] === "cmd.button");
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ payload: { action: "open_url", args: { url: "https://youtu.be/abc" } } });
  });

  it("tells an older PC's owner to update instead", async () => {
    const sock = await shareTo("0.5.0");
    expect(await screen.findByText(/to 0.6.0 or later to open shared links/)).toBeInTheDocument();
    expect(sock.sent.filter((m) => m["type"] === "cmd.button")).toHaveLength(0);
  });
});

describe("Watch on this phone", () => {
  it("opens the TV's page on this phone, a YouTube video from where the TV is, without telling the PC", () => {
    render(
      <WatchOnPhone
        tab={{ url: "https://www.youtube.com/watch?v=abc", title: "A video" }}
        playing={{ title: "A video", source: "youtube", is_playing: false, position_s: 75, duration_s: 300 }}
      />,
    );
    const link = screen.getByRole("link", { name: "Open" });
    expect(link).toHaveAttribute("href", "https://www.youtube.com/watch?v=abc&t=75s");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText("A video")).toBeInTheDocument();
  });

  it("shows nothing for a page that is not a web address", () => {
    const { container } = render(<WatchOnPhone tab={{ url: "javascript:alert(1)", title: "x" }} playing={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
