#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { upsertUser } from "./services/users.js";
import { createToken } from "./services/tokens.js";
import { runBackup } from "./backup.js";

const [cmd, ...args] = process.argv.slice(2);
if (cmd !== "create-token" && cmd !== "backup") {
  console.log("racky commands:\n  create-token <username> [name] [read|write]\n  backup");
  process.exit(cmd ? 1 : 0);
}
const config = loadConfig();
const ctx = { db: openDb(config.dbPath), config };

switch (cmd) {
  case "create-token": {
    const [username, name = "cli", scope = "write"] = args;
    if (!username || (scope !== "read" && scope !== "write")) {
      console.error("usage: racky create-token <username> [token-name] [read|write]");
      process.exit(1);
    }
    const user = upsertUser(ctx, username);
    const t = createToken(ctx, user.id, name, scope);
    console.log(`Token for ${user.username} (${scope}). Shown once, store it safely:\n${t.token}`);
    break;
  }
  case "backup":
    console.log("Backup written to", await runBackup(ctx));
    break;
}
ctx.db.close();
