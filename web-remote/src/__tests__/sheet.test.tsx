import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatLeft } from "../components/InviteSheet";
import { arrowKeys } from "../utils/arrowKeys";
import { Sheet } from "../components/Sheet";
import { scrollLockHolders } from "../hooks/useScrollLock";

function Page({ onClosed = () => undefined }: { onClosed?: () => void }) {
  const [open, setOpen] = useState(false);
  const [inner, setInner] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        <Sheet
          label="Outer"
          title="Outer"
          onClose={() => {
            setOpen(false);
            onClosed();
          }}
        >
          <input aria-label="Name" />
          <button type="button" onClick={() => setInner(true)}>
            More
          </button>
          {inner && (
            <Sheet label="Inner" title="Inner" onClose={() => setInner(false)} close={{ label: "Back" }}>
              <p>Text only</p>
            </Sheet>
          )}
        </Sheet>
      )}
    </>
  );
}

function openIt(onClosed?: () => void) {
  render(<Page onClosed={onClosed} />);
  const opener = screen.getByRole("button", { name: "Open" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Outer" });
  return { opener, dialog, done: within(dialog).getByRole("button", { name: "Done" }) };
}

afterEach(() => vi.unstubAllGlobals());

describe("Sheet", () => {
  it("takes the focus, keeps Tab inside, and gives the focus back", () => {
    const { opener, dialog, done } = openIt();
    expect(done).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(within(dialog).getByRole("button", { name: "More" })).toHaveFocus(); // round to the last
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(done).toHaveFocus(); // and round to the first
    opener.focus(); // however it got out, the next Tab brings it back
    fireEvent.keyDown(opener, { key: "Tab" });
    expect(done).toHaveFocus();
    fireEvent.keyDown(done, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
    expect(scrollLockHolders()).toBe(0);
  });

  it("only the top sheet answers Escape", () => {
    const { dialog } = openIt();
    const more = within(dialog).getByRole("button", { name: "More" });
    more.focus();
    fireEvent.click(more);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Inner" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeInTheDocument();
    expect(more).toHaveFocus();
  });

  it("a field keeps its focus while the page behind re-renders", () => {
    const Again = () => {
      const [n, setN] = useState(0);
      return (
        <Sheet label="S" title={`S ${n}`} onClose={() => undefined}>
          <input aria-label="Name" onChange={() => setN((x) => x + 1)} />
        </Sheet>
      );
    };
    render(<Again />);
    const field = screen.getByLabelText("Name");
    field.focus();
    fireEvent.change(field, { target: { value: "a" } });
    expect(field).toHaveFocus();
  });

  const pull = (dialog: HTMLElement, steps: [y: number, at: number][]) => {
    const handle = within(dialog).getByTestId("sheet-handle");
    const panel = handle.parentElement!;
    Object.defineProperty(panel, "offsetHeight", { configurable: true, value: 500 });
    const fire = (type: string, y: number, at: number) => {
      const e = new MouseEvent(type, { bubbles: true, clientY: y, button: 0 });
      Object.defineProperties(e, { pointerId: { value: 1 }, timeStamp: { value: at } });
      act(() => void handle.dispatchEvent(e));
    };
    fire("pointerdown", ...steps[0]!);
    for (const s of steps.slice(1, -1)) fire("pointermove", ...s);
    return { panel, release: () => fire("pointerup", ...steps.at(-1)!) };
  };

  it("follows a finger on its header, and springs back from a short pull", () => {
    const closed = vi.fn();
    const { dialog } = openIt(closed);
    const { panel, release } = pull(dialog, [[100, 0], [110, 50], [170, 800], [170, 1000]]);
    expect(panel.style.transform).toBe("translateY(60px)");
    release();
    expect(panel.style.transform).toBe("");
    expect(closed).not.toHaveBeenCalled();
  });

  it("closes on a long pull, and on a quick flick", () => {
    const closed = vi.fn();
    const { dialog } = openIt(closed);
    pull(dialog, [[100, 0], [110, 50], [360, 1500], [360, 1800]]).release();
    expect(closed).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    pull(screen.getByRole("dialog"), [[100, 0], [110, 8], [170, 40], [175, 44]]).release();
    expect(closed).toHaveBeenCalledTimes(2);
  });
});

describe("formatLeft", () => {
  it("counts in minutes, and in seconds only at the end", () => {
    expect([600, 541, 540, 61, 60, 5].map(formatLeft)).toEqual(["10 min", "10 min", "9 min", "2 min", "60 s", "5 s"]);
  });
});

describe("arrow keys", () => {
  it("move and choose inside one set of tabs, and wrap round; other keys are left alone", () => {
    const chosen: string[] = [];
    render(
      <div role="tablist" onKeyDown={arrowKeys}>
        {["Remote", "Browse", "Keys"].map((name) => (
          <button key={name} role="tab" onClick={() => chosen.push(name)}>
            {name}
          </button>
        ))}
      </div>,
    );
    const first = screen.getByRole("tab", { name: "Remote" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Browse" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(first).toHaveFocus();
    expect(chosen).toEqual(["Browse", "Keys", "Remote"]);
    expect(fireEvent.keyDown(first, { key: "a" })).toBe(true); // not prevented
  });
});
