// Racky service worker (browser only; the desktop and Android apps load their files locally).
//
// Caches the app shell and the built assets so Racky opens without a connection. It never caches
// API answers: notes for offline use live in IndexedDB (src/offline.ts), only when this browser keeps
// an offline copy (installed app, or Settings > This device). Each build stamps BUILD below, so a
// new version installs a fresh cache and removes the old one.
const BUILD = "__RACKY_BUILD__";
const SHELL = `racky-shell-${BUILD}`;
const ASSETS = "racky-assets";
// Every page of the app and what it imports (filled in by the build, see vite.config.ts).
const PRECACHE = [/*__RACKY_PRECACHE__*/];
const ASSET_RE = /(?:src|href)="(\/assets\/[^"]+)"/g;
const linked = (html) => [...html.matchAll(ASSET_RE)].map((m) => m[1]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      const res = await fetch("/", { cache: "no-cache", credentials: "same-origin" });
      if (!res.ok) return;
      const html = await res.clone().text();
      await cache.put("/", res);
      const assets = await caches.open(ASSETS);
      const have = new Set((await assets.keys()).map((r) => new URL(r.url).pathname));
      for (const u of new Set([...linked(html), ...PRECACHE])) {
        if (have.has(u)) continue;
        try { await stash(assets, u, await fetch(u)); } catch { /* fetched again when needed */ }
      }
      await cache.addAll(["/racky.png", "/manifest.webmanifest", "/theme-init.js"]).catch(() => {});
    })(),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith("racky-shell-") && key !== SHELL) await caches.delete(key);
      // Drop assets the new build doesn't use; lazy chunks come back on demand.
      const shell = await (await caches.open(SHELL)).match("/");
      if (shell) {
        const keep = new Set([...linked(await shell.text()), ...PRECACHE]);
        const assets = await caches.open(ASSETS);
        for (const req of await assets.keys()) {
          if (!keep.has(new URL(req.url).pathname) && !(await isRecent(assets, req))) await assets.delete(req);
        }
      }
      await self.clients.claim();
    })(),
  );
});

/** Keep a fetched asset, marked with when, so activate can tell old builds' files from recent ones. */
async function stash(cache, req, res) {
  if (!res.ok || res.type !== "basic") return;
  const headers = new Headers(res.headers);
  headers.delete("content-encoding"); // the body below is already decoded
  headers.delete("content-length");
  headers.set("x-racky-cached", String(Date.now()));
  await cache.put(req, new Response(await res.arrayBuffer(), { status: res.status, statusText: res.statusText, headers }));
}

// Assets fetched in the last week stay (other open tabs may still use the previous build).
async function isRecent(cache, req) {
  const res = await cache.match(req);
  const at = Number(res?.headers.get("x-racky-cached") || 0);
  return Date.now() - at < 7 * 86400_000;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never: the API, MCP, live editing, files, the service worker itself.
  if (url.pathname.startsWith("/api/") || url.pathname === "/mcp" || url.pathname === "/sw.js") return;

  // Pages: the network first (fresh, and public pages get their link-preview tags); the cached shell offline.
  if (req.mode === "navigate") {
    event.respondWith(fetch(req).catch(async () => (await caches.match("/", { cacheName: SHELL })) || Response.error()));
    return;
  }

  // Built assets never change (hashed names): cache first, then keep what was fetched.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ASSETS);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        await stash(cache, req, res.clone()).catch(() => {});
        return res;
      })(),
    );
    return;
  }

  // Icons, the manifest and the theme script: from the cache when offline.
  if (url.pathname === "/racky.png" || url.pathname === "/manifest.webmanifest" || url.pathname === "/theme-init.js") {
    event.respondWith(fetch(req).catch(async () => (await caches.match(req)) || Response.error()));
  }
});
