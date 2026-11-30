import type { Ctx, User } from "./context.js";
import { newId, now } from "../util.js";

export function getUser(ctx: Ctx, id: string): User | undefined {
  return ctx.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as User | undefined;
}

export function getUserByName(ctx: Ctx, username: string): User | undefined {
  return ctx.db.prepare("SELECT * FROM users WHERE username = ?").get(username) as User | undefined;
}

/** Find or create a user from identity asserted by the proxy (Tinyauth) or the dev setting. */
export function upsertUser(ctx: Ctx, username: string, email?: string | null, displayName?: string | null): User {
  const isAdmin = ctx.config.adminUsers.includes(username.toLowerCase()) ? 1 : 0;
  const existing = getUserByName(ctx, username);
  const ts = now();
  if (existing) {
    ctx.db
      .prepare(
        `UPDATE users SET email = COALESCE(?, email), display_name = COALESCE(?, display_name),
         is_admin = MAX(is_admin, ?), last_seen_at = ? WHERE id = ?`,
      )
      .run(email ?? null, displayName ?? null, isAdmin, ts, existing.id);
    return getUser(ctx, existing.id)!;
  }
  const id = newId();
  // The very first user becomes admin so a fresh install is manageable.
  const first = (ctx.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n === 0;
  ctx.db
    .prepare(
      "INSERT INTO users (id, username, email, display_name, is_admin, created_at, last_seen_at) VALUES (?,?,?,?,?,?,?)",
    )
    .run(id, username, email ?? null, displayName ?? null, first ? 1 : isAdmin, ts, ts);
  return getUser(ctx, id)!;
}

export function publicUser(u: User) {
  return { id: u.id, username: u.username, email: u.email, displayName: u.display_name, isAdmin: !!u.is_admin };
}
