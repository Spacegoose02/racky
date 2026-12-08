// Where the web UI is running: a normal browser tab, or inside the Tauri desktop/Android app.

declare global {
  interface Window { __TAURI_INTERNALS__?: unknown }
}

/** True inside the Racky desktop or Android app. */
export const isApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const isAndroid = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

/** A short name for this device, used to label the app's API token. */
export function deviceName() {
  const ua = navigator.userAgent;
  const os = /Android/i.test(ua) ? "Android" : /Windows/i.test(ua) ? "Windows" : /Mac OS/i.test(ua) ? "Mac" : /Linux/i.test(ua) ? "Linux" : "device";
  return `Racky app on ${os}`;
}

export { siteDomainSlug } from "./util";
