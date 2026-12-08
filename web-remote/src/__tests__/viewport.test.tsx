import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readViewport, settleAfterRotation, useViewport, writeViewportVars } from "../hooks/useViewport";

/** A stand-in for window.visualViewport that tests can resize. */
class FakeVisualViewport extends EventTarget {
  constructor(
    public height: number,
    public offsetTop = 0,
  ) {
    super();
  }
}

function installViewport(vv: FakeVisualViewport | null, innerHeight: number) {
  Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: innerHeight });
}

afterEach(() => {
  installViewport(null, 768);
  document.documentElement.style.removeProperty("--vvh");
  document.documentElement.style.removeProperty("--kb");
});

describe("readViewport", () => {
  it("is the whole window with no keyboard", () => {
    expect(readViewport({ innerHeight: 800, visualViewport: new FakeVisualViewport(800) })).toMatchObject({ vvh: 800, kb: 0 });
  });

  it("measures the keyboard as innerHeight - visual height - offsetTop", () => {
    expect(readViewport({ innerHeight: 800, visualViewport: new FakeVisualViewport(460, 40) })).toMatchObject({ vvh: 460, kb: 300 });
  });

  it("never goes below zero (pinch zoom scrolled down)", () => {
    expect(readViewport({ innerHeight: 800, visualViewport: new FakeVisualViewport(500, 400) }).kb).toBe(0);
  });

  it("falls back to innerHeight without a visualViewport", () => {
    expect(readViewport({ innerHeight: 640, visualViewport: null })).toMatchObject({ vvh: 640, kb: 0 });
  });

  it("writes --vvh and --kb", () => {
    writeViewportVars({ vvh: 500, kb: 280 });
    expect(document.documentElement.style.getPropertyValue("--vvh")).toBe("500px");
    expect(document.documentElement.style.getPropertyValue("--kb")).toBe("280px");
  });
});

function Probe({ onInfo }: { onInfo: (i: { vvh: number; kb: number }) => void }) {
  onInfo(useViewport());
  return null;
}

describe("useViewport", () => {
  it("follows the visual viewport as the keyboard opens and closes", () => {
    const vv = new FakeVisualViewport(800);
    installViewport(vv, 800);
    const seen: { vvh: number; kb: number }[] = [];
    render(<Probe onInfo={(i) => seen.push(i)} />);
    expect(seen.at(-1)).toMatchObject({ vvh: 800, kb: 0 });

    act(() => {
      vv.height = 480;
      vv.dispatchEvent(new Event("resize"));
    });
    expect(seen.at(-1)).toMatchObject({ vvh: 480, kb: 320 });
    expect(document.documentElement.style.getPropertyValue("--kb")).toBe("320px");

    act(() => {
      vv.height = 800;
      vv.dispatchEvent(new Event("scroll"));
    });
    expect(seen.at(-1)).toMatchObject({ vvh: 800, kb: 0 });
    expect(document.documentElement.style.getPropertyValue("--vvh")).toBe("800px");
  });

  it("on rotation, blurs the focused field and re-scrolls one frame later", () => {
    installViewport(new FakeVisualViewport(800), 800);
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    render(<Probe onInfo={() => undefined} />);
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    act(() => {
      window.dispatchEvent(new Event("orientationchange"));
    });
    expect(document.activeElement).not.toBe(input);
    expect(scrollTo).toHaveBeenCalledWith(0, window.scrollY);
    input.remove();
    scrollTo.mockRestore();
    raf.mockRestore();
  });

  it("settleAfterRotation leaves the page alone when nothing is focused", () => {
    const scrollTo = vi.fn();
    const win = { requestAnimationFrame: (cb: FrameRequestCallback) => (cb(0), 1), scrollTo, scrollY: 12 } as unknown as Window;
    settleAfterRotation(win, document);
    expect(scrollTo).toHaveBeenCalledWith(0, 12);
  });
});

describe("form fields never trigger iOS zoom", () => {
  // iOS Safari zooms into any field under 16px on focus and stays zoomed, which also strands
  // the fixed dock after a rotation. Every input/textarea/select must be text-base or larger.
  const dir = join(__dirname, "..", "components");
  const files = [...readdirSync(dir).map((f) => join(dir, f)), join(__dirname, "..", "App.tsx")].filter((f) => f.endsWith(".tsx"));
  for (const file of files) {
    it(`${file.split(/[\\/]/).at(-1)}`, () => {
      const src = readFileSync(file, "utf-8");
      // from the tag to its className (arrow functions in props contain ">", so not up to ">")
      const fields = src.match(/<(input|textarea|select)\b[\s\S]*?className="[^"]*"/g) ?? [];
      for (const field of fields) {
        if (/type="(checkbox|radio|file|range|hidden)"/.test(field)) continue;
        const classes = field.slice(field.lastIndexOf('className="'));
        expect(classes, field).not.toMatch(/(^|[\s"])text-(xs|sm|\[1[0-5]px\])(?=[\s"])/);
      }
    });
  }
});
