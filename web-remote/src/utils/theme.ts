import { THEME_COLOR, TINTS, type Tint } from "./tokens.gen";

export { THEME_COLOR, TINT_LABEL, TINT_SWATCH, TINTS, type Tint } from "./tokens.gen";

/**
 * Dark, light or a colour (pink, purple...). The choice is this phone's (not the TV's), kept in
 * localStorage; "system" follows the phone's own light/dark setting and changes with it. Dark is the
 * default: the app was dark-only before 0.8.0 and a phone in light mode should not change under its
 * owner after an update. A colour is a light theme in that colour. The colours themselves
 * are in shared/design/tokens.json.
 */
export type ThemeChoice = "dark" | "light" | "system" | Tint;
export type Theme = "dark" | "light" | Tint;

const KEY = "cj.theme";
const TINT_KEY = "cj.tint";
const LIGHT_QUERY = "(prefers-color-scheme: light)";
export function isTint(value: unknown): value is Tint {
  return typeof value === "string" && (TINTS as readonly string[]).includes(value);
}

export function loadTheme(): ThemeChoice {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "light" || saved === "system" || saved === "dark" || isTint(saved)) return saved;
  } catch {
    /* blocked storage */
  }
  return "dark";
}

export function saveTheme(choice: ThemeChoice): void {
  try {
    if (choice === "dark") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
    if (isTint(choice)) localStorage.setItem(TINT_KEY, choice);
  } catch {
    /* private mode: lasts until the page closes */
  }
}

/** The colour picked last, so "Colour" comes back to it after a spell in dark mode. */
export function lastTint(): Tint {
  try {
    const saved = localStorage.getItem(TINT_KEY);
    if (isTint(saved)) return saved;
  } catch {
    /* blocked storage */
  }
  return "pink";
}

function systemLight(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(LIGHT_QUERY).matches;
}

export function resolveTheme(choice: ThemeChoice, light = systemLight()): Theme {
  if (choice === "system") return light ? "light" : "dark";
  return choice;
}

/** Put the theme on <html> (the generated tokens read data-theme) and on the browser's bar. */
export function applyTheme(choice: ThemeChoice, doc: Document = document): Theme {
  const theme = resolveTheme(choice);
  const root = doc.documentElement;
  root.dataset.theme = theme;
  if (isTint(theme)) root.dataset.tinted = "";
  else delete root.dataset.tinted;
  root.style.colorScheme = theme === "dark" ? "dark" : "light";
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

/** ``change`` puts another theme on, as one cross-fade of the whole screen (where the phone can). */
export function crossFade(change: () => void, doc: Document = document): void {
  const root = doc.documentElement;
  if (typeof doc.startViewTransition !== "function") {
    change();
    return;
  }
  root.classList.add("theme-change");
  const fade = doc.startViewTransition(change);
  // (a second choice while this one fades ends it early: then its "finished" still comes)
  void fade.finished.catch(() => undefined).then(() => root.classList.remove("theme-change"));
}
