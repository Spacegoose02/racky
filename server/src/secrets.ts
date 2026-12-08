import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Ctx } from "./services/context.js";
import type { Config } from "./config.js";

/**
 * Secrets Racky keeps for later use (repo and Raccboard tokens, bot tokens, AI and transcription keys,
 * OneNote sign-ins) are stored encrypted with AES-256-GCM, as "enc:v1:" + base64(iv | ciphertext | tag).
 * The key is RACKY_SECRET_KEY (32 bytes, base64 or hex) or, when that isn't set, a key file made on first
 * start at <data>/secret.key. Back that file up together with the database: without it the stored secrets
 * can't be read (people would have to enter them again). Values stored before this still read as plain text
 * and are encrypted at startup.
 */

const PREFIX = "enc:v1:";
const keys = new Map<string, Buffer>();

function parseKey(s: string): Buffer {
  const k = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  if (k.length !== 32) throw new Error("RACKY_SECRET_KEY must be 32 bytes, written as 64 hex characters or base64");
  return k;
}

export function secretKey(config: Pick<Config, "secretKey" | "dataDir">): Buffer {
  const id = config.secretKey ? `env:${config.secretKey}` : `file:${config.dataDir}`;
  let k = keys.get(id);
  if (k) return k;
  if (config.secretKey) {
    k = parseKey(config.secretKey);
  } else {
    const file = path.join(config.dataDir, "secret.key");
    if (fs.existsSync(file)) {
      k = parseKey(fs.readFileSync(file, "utf8").trim());
    } else {
      k = randomBytes(32);
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(file, k.toString("base64") + "\n", { mode: 0o600, flag: "wx" });
    }
  }
  keys.set(id, k);
  return k;
}

export const isSealed = (v: string | null | undefined) => !!v && v.startsWith(PREFIX);

/** Encrypt a secret for the database. Already encrypted values and empty ones pass through. */
export function seal(ctx: Ctx, value: string): string;
export function seal(ctx: Ctx, value: string | null | undefined): string | null;
export function seal(ctx: Ctx, value: string | null | undefined): string | null {
  if (!value) return value ?? null;
  if (isSealed(value)) return value;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", secretKey(ctx.config), iv);
  const body = Buffer.concat([c.update(value, "utf8"), c.final()]);
  return PREFIX + Buffer.concat([iv, body, c.getAuthTag()]).toString("base64");
}

/** Decrypt a stored secret. Plain (not yet encrypted) values are returned as they are. */
export function reveal(ctx: Ctx, value: string): string;
export function reveal(ctx: Ctx, value: string | null | undefined): string | null;
export function reveal(ctx: Ctx, value: string | null | undefined): string | null {
  if (!value) return value ?? null;
  if (!isSealed(value)) return value;
  const raw = Buffer.from(value.slice(PREFIX.length), "base64");
  try {
    const d = createDecipheriv("aes-256-gcm", secretKey(ctx.config), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8");
  } catch {
    throw new Error("a stored secret can't be decrypted: is secret.key (or RACKY_SECRET_KEY) the one this database was made with?");
  }
}

/** Settings in app_settings that hold secrets. */
export const SECRET_SETTINGS = new Set(["ai_key", "transcribe_key"]);
/** Keys inside capture_hooks.config that hold secrets. */
export const SECRET_HOOK_FIELDS = ["botToken"] as const;

/** Bot configs: encrypt / decrypt their token fields. */
export function sealConfig<T extends object>(ctx: Ctx, c: T): T {
  const out = { ...c } as Record<string, unknown>;
  for (const k of SECRET_HOOK_FIELDS) if (typeof out[k] === "string") out[k] = seal(ctx, out[k] as string);
  return out as T;
}
export function revealConfig<T extends object>(ctx: Ctx, c: T): T {
  const out = { ...c } as Record<string, unknown>;
  for (const k of SECRET_HOOK_FIELDS) if (typeof out[k] === "string") out[k] = reveal(ctx, out[k] as string);
  return out as T;
}

/** One-time (idempotent) startup pass: encrypt secrets that were stored as plain text. */
export function encryptStoredSecrets(ctx: Ctx) {
  const db = ctx.db;
  let n = 0;
  db.transaction(() => {
    const cols: [table: string, key: string, col: string][] = [
      ["sources", "id", "token"],
      ["source_watches", "id", "token"],
      ["raccboard_accounts", "user_id", "token"],
      ["onenote_accounts", "user_id", "access_token"],
      ["onenote_accounts", "user_id", "refresh_token"],
    ];
    for (const [table, key, col] of cols) {
      const rows = db.prepare(`SELECT ${key} AS k, ${col} AS v FROM ${table} WHERE ${col} IS NOT NULL AND ${col} != '' AND ${col} NOT LIKE '${PREFIX}%'`).all() as { k: string; v: string }[];
      for (const r of rows) n += db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${key} = ?`).run(seal(ctx, r.v), r.k).changes;
    }
    for (const r of db.prepare(`SELECT key, value FROM app_settings`).all() as { key: string; value: string }[]) {
      if (SECRET_SETTINGS.has(r.key) && !isSealed(r.value)) n += db.prepare("UPDATE app_settings SET value = ? WHERE key = ?").run(seal(ctx, r.value), r.key).changes;
    }
    for (const r of db.prepare("SELECT id, config FROM capture_hooks WHERE kind IN ('telegram', 'discord')").all() as { id: string; config: string }[]) {
      let c: Record<string, unknown>;
      try { c = JSON.parse(r.config); } catch { continue; }
      if (!SECRET_HOOK_FIELDS.some((k) => typeof c[k] === "string" && !isSealed(c[k] as string))) continue;
      n += db.prepare("UPDATE capture_hooks SET config = ? WHERE id = ?").run(JSON.stringify(sealConfig(ctx, c)), r.id).changes;
    }
  })();
  if (n) console.log(`[racky] encrypted ${n} stored secret${n === 1 ? "" : "s"}`);
  return n;
}
