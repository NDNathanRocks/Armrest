import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollLockHolders, useScrollLock } from "../hooks/useScrollLock";

function Sheet() {
  useScrollLock();
  return <div role="dialog" />;
}

afterEach(cleanup);

describe("useScrollLock", () => {
  it("pins the page while a sheet is open and puts it back where it was", () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    Object.defineProperty(window, "scrollY", { value: 300, configurable: true });
    const { unmount } = render(<Sheet />);
    expect(document.body.style.position).toBe("fixed");
    expect(document.body.style.top).toBe("-300px");
    unmount();
    expect(document.body.getAttribute("style")).toBeNull();
    expect(scrollTo).toHaveBeenCalledWith(0, 300);
    scrollTo.mockRestore();
  });

  it("stays locked until the last of two stacked sheets closes", () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    const a = render(<Sheet />);
    const b = render(<Sheet />);
    expect(scrollLockHolders()).toBe(2);
    a.unmount();
    expect(document.body.style.position).toBe("fixed");
    b.unmount();
    expect(scrollLockHolders()).toBe(0);
    expect(document.body.style.position).toBe("");
    scrollTo.mockRestore();
  });
});
