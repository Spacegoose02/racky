import { serve } from "@hono/node-server";
import fs from "node:fs";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { createApp, VERSION } from "./app.js";
import { scheduleBackups } from "./backup.js";
import { scheduleSourceSync } from "./services/sources.js";
import { scheduleWatches } from "./services/repoSites.js";
import { startBots, stopAllBots } from "./services/bots.js";
import { getUser } from "./services/users.js";
import { anyPasswords } from "./services/accounts.js";
import { attachLive } from "./services/live.js";

const config = loadConfig();
if (config.loginPassword === "change-me") {
  console.error('[racky] RACKY_ADMIN_PASSWORD is still "change-me". Set a password of your own (or leave it empty to use Tinyauth only) and start again.');
  process.exit(1);
}
if (config.trustProxyHeaders && !config.proxySecret)
  console.warn(
    "[racky] WARNING: RACKY_TRUST_PROXY_HEADERS=true without RACKY_PROXY_SECRET: anyone who can reach this port can sign in as anyone " +
      "by sending a Remote-User header. Set RACKY_PROXY_SECRET and have the proxy send it as X-Racky-Proxy-Secret (docs/deploy-unraid.md).",
  );
fs.mkdirSync(config.attachmentsDir, { recursive: true });
const db = openDb(config.dbPath);
const ctx = { db, config };

if (config.devUser) console.warn(`[racky] DEV MODE: every anonymous request is user "${config.devUser}". Never use this in production.`);
const app = createApp(ctx); // also creates the first admin from RACKY_ADMIN_PASSWORD
if (!config.trustProxyHeaders && !config.devUser && !anyPasswords(ctx))
  console.warn(
    "[racky] No way to sign in from a browser: set RACKY_ADMIN_PASSWORD (simple login) or RACKY_TRUST_PROXY_HEADERS=true (Tinyauth). API tokens still work.",
  );

scheduleBackups(ctx);
startBots(ctx);
const ownerActor = (userId: string) => {
  const user = getUser(ctx, userId);
  return user ? { user, scope: "write" as const, via: "token" as const } : null;
};
scheduleSourceSync(ctx, ownerActor);
scheduleWatches(ctx, ownerActor);
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`[racky] v${VERSION} listening on :${info.port}, data in ${config.dataDir}`);
});
const live = attachLive(ctx, server as import("node:http").Server);

const shutdown = () => {
  stopAllBots();
  live.close(); // saves what's being edited
  server.close();
  ctx.db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
