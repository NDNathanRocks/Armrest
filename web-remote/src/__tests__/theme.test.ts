import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, loadTheme, resolveTheme, saveTheme, THEME_COLOR } from "../utils/theme";

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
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
    localStorage.setItem("cj.theme", "purple");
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
});
