/**
 * Dark, light or pink. The choice is this phone's (not the TV's), kept in localStorage; "system"
 * follows the phone's own light/dark setting and changes with it. Dark is the default: the app was
 * dark-only before 0.8.0 and a phone in light mode should not change under its owner after an update.
 * Pink is a light theme in pink (index.css builds it on top of light).
 */
export type ThemeChoice = "dark" | "light" | "pink" | "system";
export type Theme = "dark" | "light" | "pink";

const KEY = "cj.theme";
const LIGHT_QUERY = "(prefers-color-scheme: light)";
/** The browser bar's colour for each theme (index.html's meta theme-color starts dark). */
export const THEME_COLOR: Record<Theme, string> = { dark: "#0e0f13", light: "#f3f4f8", pink: "#fdeef4" };

export function loadTheme(): ThemeChoice {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "light" || saved === "pink" || saved === "system" || saved === "dark") return saved;
  } catch {
    /* blocked storage */
  }
  return "dark";
}

export function saveTheme(choice: ThemeChoice): void {
  try {
    if (choice === "dark") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    /* private mode: lasts until the page closes */
  }
}

function systemLight(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(LIGHT_QUERY).matches;
}

export function resolveTheme(choice: ThemeChoice, light = systemLight()): Theme {
  if (choice === "system") return light ? "light" : "dark";
  return choice;
}

/** Put the theme on <html> (index.css reads data-theme) and on the browser's bar. */
export function applyTheme(choice: ThemeChoice, doc: Document = document): Theme {
  const theme = resolveTheme(choice);
  doc.documentElement.dataset.theme = theme;
  doc.documentElement.style.colorScheme = theme === "dark" ? "dark" : "light";
  doc.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[theme]);
  return theme;
}

/** "system": re-apply when the phone switches between light and dark. Returns the unsubscribe. */
export function followSystem(choice: ThemeChoice, onChange: () => void): () => void {
  if (choice !== "system" || typeof window.matchMedia !== "function") return () => undefined;
  const media = window.matchMedia(LIGHT_QUERY);
  media.addEventListener?.("change", onChange);
  return () => media.removeEventListener?.("change", onChange);
}
