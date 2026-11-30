#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { getUserByName, upsertUser } from "./services/users.js";
import { hashPassword } from "./services/accounts.js";
import { createToken } from "./services/tokens.js";
import { runBackup } from "./backup.js";

const [cmd, ...args] = process.argv.slice(2);
if (cmd !== "create-token" && cmd !== "backup" && cmd !== "reset-password") {
  console.log("racky commands:\n  create-token <username> [name] [read|write]\n  reset-password <username> <new-password>\n  backup");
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
  case "reset-password": {
    const [username, password] = args;
    const user = username ? getUserByName(ctx, username) : undefined;
    if (!user || !password || password.length < 8) {
      console.error("usage: racky reset-password <existing-username> <new-password (8+ chars)>");
      process.exit(1);
    }
    ctx.db.prepare("UPDATE users SET password_hash = ?, disabled_at = NULL WHERE id = ?").run(hashPassword(password), user.id);
    ctx.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
    console.log(`Password for ${user.username} changed.`);
    break;
  }
  case "backup":
    console.log("Backup written to", await runBackup(ctx));
    break;
}
ctx.db.close();
