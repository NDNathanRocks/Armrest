// The theme chosen in the app (see its utils/theme.ts), before the page is drawn.
(() => {
  let chosen = null;
  try {
    chosen = localStorage.getItem("cj.theme");
  } catch {
    /* blocked storage */
  }
  if (chosen === "system") {
    chosen = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  document.documentElement.dataset.theme = chosen || "dark";
})();
