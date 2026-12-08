import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "highlight.js/styles/github-dark.css";
import "./styles.css";
import "./themes.css";
import { applyTheme } from "./theme";
import { isApp, siteDomainSlug } from "./platform";

import { loadRememberedKeys } from "./crypto";
import { preloadMarkdown } from "./components/Markdown";

applyTheme();
void loadRememberedKeys();
if (isApp) void import("./appBridge").then((m) => m.installAppBridge());
// Browser only: the service worker keeps the app shell, so Racky opens offline (public/sw.js).
else if (import.meta.env.PROD && "serviceWorker" in navigator && !siteDomainSlug())
  addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => {}));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Fetch the markdown renderer right after the first paint, so notes rarely wait for it.
setTimeout(preloadMarkdown, 0);
