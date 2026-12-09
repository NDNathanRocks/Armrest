import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { applyTheme, loadTheme } from "./utils/theme";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing from index.html");

applyTheme(loadTheme()); // before the first paint, so a light phone never flashes dark

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
