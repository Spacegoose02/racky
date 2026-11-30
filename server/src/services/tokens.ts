import type { Ctx, User } from "./context.js";
import { newId, newToken, now, sha256, notFound } from "../util.js";
import { getUser } from "./users.js";

interface TokenRow {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  scope: "read" | "write";
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

const view = (t: TokenRow) => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  scope: t.scope,
  createdAt: t.created_at,
  lastUsedAt: t.last_used_at,
  revokedAt: t.revoked_at,
});

/** Creates an API token. The plaintext is returned once and only its hash is stored. */
export function createToken(ctx: Ctx, userId: string, name: string, scope: "read" | "write" = "write") {
  const token = newToken();
  const id = newId();
  ctx.db
    .prepare("INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, scope, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(id, userId, name, sha256(token), token.slice(0, 10), scope, now());
  const row = ctx.db.prepare("SELECT * FROM api_tokens WHERE id = ?").get(id) as TokenRow;
  return { ...view(row), token };
}

export function listTokens(ctx: Ctx, userId: string) {
  const rows = ctx.db
    .prepare("SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC")
    .all(userId) as TokenRow[];
  return rows.map(view);
}

export function revokeToken(ctx: Ctx, userId: string, id: string) {
  const r = ctx.db
    .prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
    .run(now(), id, userId);
  if (r.changes === 0) throw notFound("token");
}

export function authenticateToken(ctx: Ctx, token: string): { user: User; scope: "read" | "write" } | null {
  const row = ctx.db
    .prepare("SELECT * FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL")
    .get(sha256(token)) as TokenRow | undefined;
  if (!row) return null;
  const user = getUser(ctx, row.user_id);
  if (!user) return null;
  ctx.db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").run(now(), row.id);
  return { user, scope: row.scope };
}
