/**
 * Dark, light or a colour (pink, purple...). The choice is this phone's (not the TV's), kept in
 * localStorage; "system" follows the phone's own light/dark setting and changes with it. Dark is the
 * default: the app was dark-only before 0.8.0 and a phone in light mode should not change under its
 * owner after an update. A colour is a light theme in that colour (index.css builds each on top of
 * light; Pink is drawn by hand and the others are generated from it).
 */
export const TINTS = ["pink", "purple", "blue", "teal", "green", "orange"] as const;
export type Tint = (typeof TINTS)[number];
export type ThemeChoice = "dark" | "light" | "system" | Tint;
export type Theme = "dark" | "light" | Tint;

const KEY = "cj.theme";
const TINT_KEY = "cj.tint";
const LIGHT_QUERY = "(prefers-color-scheme: light)";
/** The browser bar's colour for each theme (index.html's meta theme-color starts dark). */
export const THEME_COLOR: Record<Theme, string> = {
  dark: "#0e0f13",
  light: "#f3f4f8",
  pink: "#fdeef4",
  purple: "#f2f1fe",
  blue: "#eaf4ff",
  teal: "#e6f7f4",
  green: "#ecf6eb",
  orange: "#feefea",
};
/** Each colour's accent, for its swatch in Settings (index.css --color-accent). */
export const TINT_SWATCH: Record<Tint, string> = {
  pink: "#db2777",
  purple: "#9452e9",
  blue: "#0276fb",
  teal: "#0e9090",
  green: "#099745",
  orange: "#c75801",
};
export const TINT_LABEL: Record<Tint, string> = {
  pink: "Pink",
  purple: "Purple",
  blue: "Blue",
  teal: "Teal",
  green: "Green",
  orange: "Orange",
};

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

/** Put the theme on <html> (index.css reads data-theme, and data-tinted for every colour) and on the browser's bar. */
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
