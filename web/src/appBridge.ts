// Glue for the desktop/Android app (Tauri). Loaded only when running inside the app.
import { openUrl } from "@tauri-apps/plugin-opener";
import { listen } from "@tauri-apps/api/event";
import { auth } from "./api";

/** Attachment links need the API token, which a plain link can't send. */
async function download(url: string) {
  const res = await fetch(url, { headers: auth.token ? { Authorization: `Bearer ${auth.token}` } : {} });
  if (!res.ok) throw new Error(`download failed (${res.status})`);
  const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get("content-disposition") ?? "")?.[1];
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await res.blob()), download: name ? decodeURIComponent(name) : "download" });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

export function installAppBridge() {
  // Links to other sites open in the system browser; Racky files download with the token.
  document.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest?.("a");
    if (!a || a.hasAttribute("download") || e.defaultPrevented) return;
    const href = a.getAttribute("href") ?? "";
    if (!/^https?:\/\//i.test(href)) return;
    e.preventDefault();
    if (auth.server && href.startsWith(auth.server + "/api/attachments/")) void download(href).catch((err) => console.error(err));
    else void openUrl(href);
  }, true);

  // Tray menu / global hotkey: open the quick capture box.
  void listen("quick-note", () => {
    if (!location.hash.match(/^#\/?$/)) location.hash = "#/";
    const focus = (tries = 20) => {
      const box = document.querySelector<HTMLTextAreaElement>(".composer textarea");
      if (box) box.focus();
      else if (tries) setTimeout(() => focus(tries - 1), 50);
    };
    focus();
  });
}
