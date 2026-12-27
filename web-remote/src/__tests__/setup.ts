import "@testing-library/jest-dom/vitest";
import "fake-indexeddb/auto";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

// Since jsdom 31 its window says it has a mouse, and captures only fingers that really touch it. The
// tests are phones with made-up fingers; the ones about a mouse or a capture bring their own.
const own = { configurable: true, writable: true, value: undefined };
Object.defineProperty(window, "matchMedia", own);
for (const name of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) Object.defineProperty(Element.prototype, name, own);
