import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import type { Ctx, User } from "./context.js";
import { newId, now, sha256 } from "../util.js";
import { getUser, upsertUser } from "./users.js";

export const SESSION_COOKIE = "racky_session";
const DAYS = 30;

function sameSecret(a: string, b: string) {
  // Compare hashes so length differences don't leak through timing.
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Checks the built-in admin login. Returns the user, or null. */
export function checkLogin(ctx: Ctx, username: string, password: string): User | null {
  const { loginUser, loginPassword } = ctx.config;
  if (!loginPassword) return null;
  const okUser = sameSecret(username.trim().toLowerCase(), loginUser.toLowerCase());
  const okPass = sameSecret(password, loginPassword);
  if (!okUser || !okPass) return null;
  const user = upsertUser(ctx, loginUser);
  if (!user.is_admin) ctx.db.prepare("UPDATE users SET is_admin = 1 WHERE id = ?").run(user.id);
  return getUser(ctx, user.id)!;
}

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
  return row ? getUser(ctx, row.user_id) ?? null : null;
}

export function endSession(ctx: Ctx, token: string) {
  ctx.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}
