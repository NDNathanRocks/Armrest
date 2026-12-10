import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, lastTint, loadTheme, resolveTheme, saveTheme, THEME_COLOR, TINTS } from "../utils/theme";

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.tinted;
});

describe("theme", () => {
  it("is dark unless the phone chose otherwise (the app was dark-only before 0.8.0)", () => {
    expect(loadTheme()).toBe("dark");
    saveTheme("light");
    expect(loadTheme()).toBe("light");
    saveTheme("pink");
    expect(loadTheme()).toBe("pink");
    saveTheme("system");
    expect(loadTheme()).toBe("system");
    saveTheme("dark");
    expect(localStorage.getItem("cj.theme")).toBeNull();
    localStorage.setItem("cj.theme", "plaid");
    expect(loadTheme()).toBe("dark");
  });

  it("Auto follows the phone's own light or dark setting", () => {
    expect(resolveTheme("system", true)).toBe("light");
    expect(resolveTheme("system", false)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("pink", false)).toBe("pink");
  });

  it("puts the theme on <html> and colours the browser bar to match", () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
    expect(applyTheme("light")).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(meta.content).toBe(THEME_COLOR.light);
    expect(applyTheme("pink")).toBe("pink");
    expect(document.documentElement.dataset.theme).toBe("pink");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(meta.content).toBe(THEME_COLOR.pink);
    applyTheme("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(meta.content).toBe(THEME_COLOR.dark);
    meta.remove();
  });

  it("every colour is a light theme with its own browser-bar colour, and the last one is remembered", () => {
    expect(lastTint()).toBe("pink");
    for (const tint of TINTS) {
      expect(applyTheme(tint)).toBe(tint);
      expect(document.documentElement.dataset.tinted).toBe("");
      expect(document.documentElement.style.colorScheme).toBe("light");
      expect(THEME_COLOR[tint]).toMatch(/^#[0-9a-f]{6}$/);
    }
    applyTheme("light");
    expect(document.documentElement.dataset.tinted).toBeUndefined();
    saveTheme("teal");
    saveTheme("dark");
    expect(lastTint()).toBe("teal");
    expect(loadTheme()).toBe("dark");
  });
});
