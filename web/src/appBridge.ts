// Glue for the desktop/Android app (Tauri). Loaded only when running inside the app.
import { openUrl } from "@tauri-apps/plugin-opener";
import { listen } from "@tauri-apps/api/event";
import { attachmentBlob, auth } from "./api";

/** Attachment links need the API token, which a plain link can't send. */
async function download(url: string, name: string) {
  // Kept on the device after the first download, so files open offline too.
  const blob = await attachmentBlob(url);
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name || "download" });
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
    if (auth.server && href.startsWith(auth.server + "/api/attachments/")) void download(href, (a.textContent ?? "").trim()).catch((err) => console.error(err));
    else void openUrl(href);
  }, true);

  // Android share menu: MainActivity hands shared text and links to the page.
  const w = window as unknown as { __rackyShare?: (s: { text?: string; subject?: string }) => void; __rackyPendingShare?: { text?: string; subject?: string }[] };
  w.__rackyShare = (s) => {
    const text = [s.subject && !s.text?.includes(s.subject) ? `**${s.subject}**` : "", s.text ?? ""].filter(Boolean).join("\n").trim();
    if (!text) return;
    if (!location.hash.match(/^#\/?$/)) location.hash = "#/";
    const send = (tries = 40) => {
      if (document.querySelector(".composer textarea")) dispatchEvent(new CustomEvent("racky:compose", { detail: text }));
      else if (tries) setTimeout(() => send(tries - 1), 100);
    };
    send();
  };
  for (const s of w.__rackyPendingShare ?? []) w.__rackyShare(s);
  w.__rackyPendingShare = [];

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
