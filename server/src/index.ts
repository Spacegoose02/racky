import { serve } from "@hono/node-server";
import fs from "node:fs";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { createApp, VERSION } from "./app.js";
import { scheduleBackups } from "./backup.js";

const config = loadConfig();
fs.mkdirSync(config.attachmentsDir, { recursive: true });
const db = openDb(config.dbPath);
const ctx = { db, config };

if (config.devUser) console.warn(`[racky] DEV MODE: every anonymous request is user "${config.devUser}". Never use this in production.`);
if (!config.trustProxyHeaders && !config.devUser)
  console.warn("[racky] RACKY_TRUST_PROXY_HEADERS is off: only API tokens can sign in. Create one with `racky create-token <user> <name>`.");

scheduleBackups(ctx);
const server = serve({ fetch: createApp(ctx).fetch, port: config.port }, (info) => {
  console.log(`[racky] v${VERSION} listening on :${info.port}, data in ${config.dataDir}`);
});

const shutdown = () => {
  server.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
