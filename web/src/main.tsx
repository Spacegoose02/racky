import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "highlight.js/styles/github-dark.css";
import "./styles.css";
import "./themes.css";
import { applyTheme } from "./theme";
import { isApp } from "./platform";

import { loadRememberedKeys } from "./crypto";

applyTheme();
void loadRememberedKeys();
if (isApp) void import("./appBridge").then((m) => m.installAppBridge());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
