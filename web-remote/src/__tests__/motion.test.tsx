import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceMeter } from "../components/VoiceMeter";
import { useListMotion } from "../hooks/useListMotion";

function List({ ids }: { ids: string[] }) {
  const ref = useListMotion<HTMLUListElement>(ids.join());
  return (
    <ul ref={ref}>
      {ids.map((id) => (
        <li key={id} data-id={id} />
      ))}
    </ul>
  );
}

describe("motion", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
    Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
  });

  const gone: { id: string; frames: Keyframe[] }[] = []; // the pictures that closed rows leave
  function layout(reduced: boolean) {
    const calls: { id: string; frames: Keyframe[] }[] = [];
    gone.length = 0;
    // 60 px rows, in the order they stand in the list
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return [...(this.parentElement?.children ?? [])].indexOf(this) * 60;
    });
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
    vi.stubGlobal("DOMMatrixReadOnly", class { m42 = 0; });
    Object.assign(HTMLElement.prototype, {
      getAnimations: () => [],
      animate(this: HTMLElement, frames: Keyframe[]) {
        (this.dataset["ghost"] ? gone : calls).push({ id: this.dataset["id"] ?? "", frames });
      },
    });
    return calls;
  }

  it("closing a row lets the ones below glide up; a new row fades in", () => {
    const calls = layout(false);
    const { rerender } = render(<List ids={["a", "b", "c"]} />);
    expect(calls).toEqual([]); // the first show is the page's own entrance
    rerender(<List ids={["a", "c", "d"]} />);
    expect(calls.map((c) => c.id)).toEqual(["c", "d"]);
    expect(gone).toEqual([{ id: "b", frames: [{ opacity: 1 }, { opacity: 0 }] }]);
    expect(calls[0]?.frames[0]).toEqual({ transform: "translateY(60px)" });
    expect(calls[1]?.frames[0]).toMatchObject({ opacity: 0 });
  });

  it("the card shrinks with its rows, so none is cut off on its way", () => {
    const calls = layout(false);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.children.length * 60;
    });
    const { rerender } = render(<List ids={["a", "b", "c"]} />);
    rerender(<List ids={["a", "c"]} />);
    expect(calls.at(-1)?.frames).toEqual([{ height: "180px" }, { height: "120px" }]);
  });

  it("with reduced motion nothing moves, new rows only fade", () => {
    const calls = layout(true);
    const { rerender } = render(<List ids={["a", "b", "c"]} />);
    rerender(<List ids={["c", "d"]} />);
    expect(calls).toEqual([{ id: "d", frames: [{ opacity: 0 }, {}] }]);
    expect(gone).toEqual([]);
  });

  it("the voice bars follow the microphone, and breathe only when its level is unknown", () => {
    let draw: FrameRequestCallback = () => undefined;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => ((draw = cb), 1));
    let level: number | null = null;
    const { getByTestId } = render(<VoiceMeter level={() => level} />);
    const meter = getByTestId("voice-meter");
    const middle = meter.children[5] as HTMLElement;
    draw(0);
    expect(meter.dataset["live"]).toBe("");
    level = 1;
    draw(0);
    expect(meter.dataset["live"]).toBe("1");
    const loud = Number(/[\d.]+/.exec(middle.style.transform)?.[0]);
    level = 0;
    for (let i = 0; i < 40; i++) draw(0);
    expect(loud).toBeGreaterThan(0.5);
    expect(middle.style.transform).toBe("scaleY(0.12)");
  });
});
