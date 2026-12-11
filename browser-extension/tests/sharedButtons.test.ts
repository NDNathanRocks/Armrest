import { describe, expect, it } from "vitest";
import { MAX_SHARED_BUTTONS, type SharedButton, loadShared, parseDrafts, share, shareMessage } from "../src/background/sharedButtons";

let n = 0;
const id = () => `sb_test${++n}`;

describe("the TV's button gallery", () => {
  it("adds new buttons, renames a duplicate and keeps the modifier order tidy", () => {
    const first = share([], [{ label: "Reopen", kind: "key", key: "t", mods: ["shift", "ctrl"] }, { label: "", kind: "say", text: "play lofi" }], "Pixel", id);
    expect(first.added).toBe(2);
    expect(first.items[0]).toMatchObject({ kind: "key", mods: ["ctrl", "shift"], by: "Pixel" });
    const again = share(first.items, [{ label: "Undo close", kind: "key", key: "t", mods: ["ctrl", "shift"] }, { label: "", kind: "say", text: "Play  LOFI" }], "Pixel", id);
    expect(again).toMatchObject({ added: 0, known: 2 });
    expect(again.items.map((b) => b.label)).toEqual(["Undo close", ""]);
    expect(shareMessage(again)).toEqual({ ok: true, message: "Already on this TV" });
  });

  it("leaves out shortcuts the TV refuses and never pushes a button out", () => {
    expect(share([], [{ label: "", kind: "key", key: "delete", mods: ["ctrl", "alt"] }], "Pixel", id).added).toBe(0);
    const full: SharedButton[] = Array.from({ length: MAX_SHARED_BUTTONS }, (_, i) => ({ id: `sb_full${i}`, by: "", label: "", kind: "say", text: `open ${i}` }));
    const got = share(full, [{ label: "", kind: "say", text: "one more" }], "Pixel", id);
    expect(got.items).toHaveLength(MAX_SHARED_BUTTONS);
    expect(shareMessage(got).ok).toBe(false);
  });

  it("parses only well-formed drafts", () => {
    expect(parseDrafts(JSON.stringify([{ kind: "say", text: "pause" }]))).toEqual([{ label: "", kind: "say", text: "pause" }]);
    for (const bad of ["nope", "[]", JSON.stringify([{ kind: "key", key: "F4" }]), JSON.stringify([{ kind: "say", text: "x", extra: 1 }]), 42]) {
      expect(parseDrafts(bad)).toBeNull();
    }
  });

  it("drops damaged stored entries", () => {
    expect(loadShared([{ id: "sb_good1", by: "", label: "", kind: "say", text: "pause" }, { id: "../x", by: "", kind: "say", text: "x" }, "junk"])).toHaveLength(1);
    expect(loadShared("junk")).toEqual([]);
  });
});
