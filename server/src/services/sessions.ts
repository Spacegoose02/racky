import { randomBytes } from "node:crypto";
import type { Ctx, User } from "./context.js";
import { newId, now, sha256 } from "../util.js";
import { getUser } from "./users.js";

export const SESSION_COOKIE = "racky_session";
const DAYS = 30;

export function createSession(ctx: Ctx, userId: string) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + DAYS * 86400_000);
  ctx.db
    .prepare("INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at) VALUES (?,?,?,?,?)")
    .run(newId(), userId, sha256(token), now(), expires.toISOString());
  return { token, expires, maxAge: DAYS * 86400 };
}

export function sessionUser(ctx: Ctx, token: string): User | null {
  const row = ctx.db
    .prepare("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?")
    .get(sha256(token), now()) as { user_id: string } | undefined;
  const u = row ? getUser(ctx, row.user_id) : undefined;
  return u && !u.disabled_at ? u : null;
}

export function endSession(ctx: Ctx, token: string) {
  ctx.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}
