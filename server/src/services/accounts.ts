import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Actor, Ctx, User } from "./context.js";
import { HttpError, badRequest, forbidden, newId, notFound, now, sha256 } from "../util.js";
import { liveHooks } from "./liveHooks.js";
import { getUser, getUserByName } from "./users.js";

/**
 * Racky accounts. Every person has a Racky account (username + password, managed by an admin).
 * A Tinyauth sign-in links to an existing account: by its linked Tinyauth name, then the same
 * username, then the same email (only with RACKY_PROXY_SECRET). Unknown Tinyauth users get a new account (RACKY_PROXY_CREATE_USERS,
 * default off) or are refused.
 */

// ---------- passwords (scrypt) ----------
const N = 16384, R = 8, P = 1, LEN = 32;

export function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(pw: string, stored: string | null) {
  if (!stored) return false;
  const [kind, n, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = scryptSync(pw, Buffer.from(salt, "base64"), want.length, { N: Number(n), r: Number(r), p: Number(p) });
  return timingSafeEqual(got, want);
}

// A hash to compare against when the user doesn't exist, so timing doesn't reveal usernames.
const DUMMY = hashPassword(randomBytes(12).toString("hex"));

export const PasswordRule = z.string().min(8, "password must be at least 8 characters").max(500);
const Username = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._@-]+$/, "username may use letters, numbers and . _ @ -");

/** Username + password sign-in. Returns the user or null (wrong, unknown or disabled). */
export function checkPassword(ctx: Ctx, username: string, password: string): User | null {
  const u = getUserByName(ctx, username.trim());
  const ok = verifyPassword(password, u?.password_hash ?? DUMMY);
  if (!u || !ok || u.disabled_at) return null;
  ctx.db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").run(now(), u.id);
  return getUser(ctx, u.id)!;
}

export function anyPasswords(ctx: Ctx) {
  return !!ctx.db.prepare("SELECT 1 FROM users WHERE password_hash IS NOT NULL AND disabled_at IS NULL LIMIT 1").get();
}

/** First start: make the admin account from RACKY_ADMIN_USER / RACKY_ADMIN_PASSWORD if it has no password yet. */
export function bootstrapAdmin(ctx: Ctx) {
  const { loginUser, loginPassword } = ctx.config;
  if (!loginPassword) return;
  const u = getUserByName(ctx, loginUser);
  if (u?.password_hash) return;
  if (u) {
    ctx.db.prepare("UPDATE users SET password_hash = ?, is_admin = 1 WHERE id = ?").run(hashPassword(loginPassword), u.id);
  } else {
    createAccount(ctx, { username: loginUser, password: loginPassword, isAdmin: true });
  }
}

// ---------- Tinyauth linking ----------
/** Find the Racky account for a Tinyauth identity, or make one. Null means "refuse". */
export function resolveProxyUser(ctx: Ctx, proxyName: string, email?: string | null, displayName?: string | null): User | null {
  const name = proxyName.trim();
  const em = email?.trim() || null;
  const u =
    (ctx.db.prepare("SELECT * FROM users WHERE proxy_username = ? COLLATE NOCASE").get(name) as User | undefined) ??
    // Same username, unless that account is explicitly linked to a different Tinyauth name.
    (ctx.db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE AND (proxy_username IS NULL OR proxy_username = ? COLLATE NOCASE)").get(name, name) as User | undefined) ??
    // By email only when the proxy proves itself with RACKY_PROXY_SECRET: without it the email header could be forged.
    (em && ctx.config.proxySecret ? (ctx.db.prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE AND proxy_username IS NULL").get(em) as User | undefined) : undefined);
  if (u) {
    ctx.db
      .prepare("UPDATE users SET email = COALESCE(email, ?), display_name = COALESCE(display_name, ?), last_seen_at = ? WHERE id = ?")
      .run(em, displayName?.trim() || null, now(), u.id);
    return getUser(ctx, u.id)!;
  }
  if (!ctx.config.proxyCreateUsers) return null;
  const free = !getUserByName(ctx, name);
  return createAccount(ctx, {
    username: free ? name : `${name}-${randomBytes(2).toString("hex")}`,
    email: em,
    displayName: displayName?.trim() || null,
    proxyUsername: name,
    isAdmin: ctx.config.adminUsers.includes(name.toLowerCase()),
  });
}

// ---------- admin: manage accounts ----------
export const AccountCreate = z.object({
  username: Username,
  password: PasswordRule.optional(),
  displayName: z.string().trim().max(100).nullable().optional(),
  email: z.string().trim().email().max(200).nullable().optional().or(z.literal("")),
  isAdmin: z.boolean().optional(),
  proxyUsername: z.string().trim().max(200).nullable().optional(),
});
export const AccountUpdate = AccountCreate.extend({ username: Username.optional(), disabled: z.boolean().optional() });

export function accountView(u: User) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    email: u.email,
    isAdmin: !!u.is_admin,
    disabled: !!u.disabled_at,
    hasPassword: !!u.password_hash,
    proxyUsername: u.proxy_username,
    createdAt: u.created_at,
    lastSeenAt: u.last_seen_at,
  };
}

export function requireAdmin(actor: Actor) {
  if (!actor.user.is_admin) throw forbidden("admins only");
  if (actor.scope === "read") throw forbidden("token is read-only");
}

function createAccount(ctx: Ctx, a: { username: string; password?: string; email?: string | null; displayName?: string | null; isAdmin?: boolean; proxyUsername?: string | null }) {
  const id = newId();
  const ts = now();
  const first = !(ctx.db.prepare("SELECT 1 FROM users LIMIT 1").get());
  ctx.db
    .prepare(
      `INSERT INTO users (id, username, email, display_name, is_admin, created_at, last_seen_at, password_hash, proxy_username)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(id, a.username, a.email || null, a.displayName || null, first || a.isAdmin ? 1 : 0, ts, null, a.password ? hashPassword(a.password) : null, a.proxyUsername || null);
  return getUser(ctx, id)!;
}

function checkFree(ctx: Ctx, input: { username?: string; proxyUsername?: string | null }, exceptId?: string) {
  if (input.username) {
    const hit = getUserByName(ctx, input.username);
    if (hit && hit.id !== exceptId) throw new HttpError(409, "taken", `username "${input.username}" is taken`);
  }
  if (input.proxyUsername) {
    const hit = ctx.db.prepare("SELECT id FROM users WHERE proxy_username = ? COLLATE NOCASE").get(input.proxyUsername) as { id: string } | undefined;
    if (hit && hit.id !== exceptId) throw new HttpError(409, "taken", `Tinyauth name "${input.proxyUsername}" is linked to another account`);
  }
}

export function listAccounts(ctx: Ctx, actor: Actor) {
  requireAdmin(actor);
  return (ctx.db.prepare("SELECT * FROM users ORDER BY username COLLATE NOCASE").all() as User[]).map(accountView);
}

export function adminCreateAccount(ctx: Ctx, actor: Actor, input: z.infer<typeof AccountCreate>) {
  requireAdmin(actor);
  checkFree(ctx, input);
  return accountView(createAccount(ctx, { ...input, email: input.email || null }));
}

function activeAdmins(ctx: Ctx) {
  return (ctx.db.prepare("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND disabled_at IS NULL").get() as { n: number }).n;
}

export function adminUpdateAccount(ctx: Ctx, actor: Actor, id: string, input: z.infer<typeof AccountUpdate>) {
  requireAdmin(actor);
  const u = getUser(ctx, id);
  if (!u) throw notFound("user");
  checkFree(ctx, input, id);
  const losesAdmin = (input.isAdmin === false || input.disabled === true) && u.is_admin && !u.disabled_at;
  if (losesAdmin && activeAdmins(ctx) <= 1) throw badRequest("Racky needs at least one active admin");
  if (id === actor.user.id && input.disabled) throw badRequest("you can't disable your own account");
  const sets: string[] = [];
  const binds: unknown[] = [];
  const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); binds.push(v); };
  if (input.username !== undefined) set("username", input.username);
  if (input.displayName !== undefined) set("display_name", input.displayName || null);
  if (input.email !== undefined) set("email", input.email || null);
  if (input.isAdmin !== undefined) set("is_admin", input.isAdmin ? 1 : 0);
  if (input.proxyUsername !== undefined) set("proxy_username", input.proxyUsername || null);
  if (input.password !== undefined) set("password_hash", hashPassword(input.password));
  if (input.disabled !== undefined) set("disabled_at", input.disabled ? now() : null);
  if (sets.length) ctx.db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...binds, id);
  // A new password or a disabled account signs out its browser sessions.
  if (input.password !== undefined || input.disabled) ctx.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
  if (input.disabled) liveHooks.closeUser(id);
  return accountView(getUser(ctx, id)!);
}

// ---------- self ----------
export const PasswordChange = z.object({ current: z.string().max(500).optional(), password: PasswordRule });

/** Changing your password signs out your other browser sessions; `keepSession` (this browser's cookie) stays signed in. */
export function changeOwnPassword(ctx: Ctx, actor: Actor, input: z.infer<typeof PasswordChange>, keepSession?: string) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const u = getUser(ctx, actor.user.id)!;
  // Someone who signed in through Tinyauth may set a first password without one.
  if (u.password_hash && !verifyPassword(input.current ?? "", u.password_hash)) throw new HttpError(400, "wrong_password", "current password is wrong");
  ctx.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(input.password), u.id);
  ctx.db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(u.id, keepSession ? sha256(keepSession) : "");
}

/** Sign out everywhere: every browser session and every API token (apps, agents) of this account. */
export function signOutEverywhere(ctx: Ctx, actor: Actor) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const sessions = ctx.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(actor.user.id).changes;
  const tokens = ctx.db.prepare("UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(now(), actor.user.id).changes;
  liveHooks.closeUser(actor.user.id);
  return { sessions, tokens };
}

/** People you can share with: active accounts, minimal fields. */
export function directory(ctx: Ctx) {
  return (ctx.db.prepare("SELECT id, username, display_name FROM users WHERE disabled_at IS NULL ORDER BY username COLLATE NOCASE").all() as Pick<User, "id" | "username" | "display_name">[])
    .map((u) => ({ id: u.id, username: u.username, displayName: u.display_name }));
}

// ---------- linking and merging ----------
/**
 * Move everything one account owns into another, then delete the first: notebooks, notes, history,
 * files, shares, tokens. Works over every column that references users(id), so new tables are covered.
 * The surviving account keeps its own password; it takes over the other's Tinyauth link if it has none.
 */
export function mergeAccounts(ctx: Ctx, fromId: string, intoId: string) {
  if (fromId === intoId) throw badRequest("can't merge an account into itself");
  const from = getUser(ctx, fromId);
  const into = getUser(ctx, intoId);
  if (!from || !into) throw notFound("user");
  const tables = (ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);
  ctx.db.transaction(() => {
    for (const t of tables) {
      const fks = ctx.db.prepare(`PRAGMA foreign_key_list("${t}")`).all() as { table: string; from: string; to: string }[];
      for (const fk of fks.filter((f) => f.table === "users")) {
        // OR IGNORE: where both accounts had the same row (e.g. both members of a notebook), keep the survivor's.
        ctx.db.prepare(`UPDATE OR IGNORE "${t}" SET "${fk.from}" = ? WHERE "${fk.from}" = ?`).run(intoId, fromId);
        ctx.db.prepare(`DELETE FROM "${t}" WHERE "${fk.from}" = ?`).run(fromId);
      }
    }
    // Owning a notebook and being its member is redundant.
    ctx.db.prepare("DELETE FROM notebook_members WHERE user_id = ? AND notebook_id IN (SELECT id FROM notebooks WHERE owner_id = ?)").run(intoId, intoId);
    const link = into.proxy_username ?? from.proxy_username ?? (from.password_hash ? null : from.username);
    ctx.db.prepare("DELETE FROM users WHERE id = ?").run(fromId);
    ctx.db
      .prepare("UPDATE users SET proxy_username = ?, is_admin = MAX(is_admin, ?), email = COALESCE(email, ?), display_name = COALESCE(display_name, ?) WHERE id = ?")
      .run(link, from.is_admin, from.email, from.display_name, intoId);
  })();
  return accountView(getUser(ctx, intoId)!);
}

export const MergeInput = z.object({ intoId: z.string().min(1) });

/** Admin: merge account :id into another (e.g. a Tinyauth-made account into the person's real one). */
export function adminMerge(ctx: Ctx, actor: Actor, fromId: string, intoId: string) {
  requireAdmin(actor);
  if (fromId === actor.user.id) throw badRequest("merge your own account from the other one's row instead");
  return mergeAccounts(ctx, fromId, intoId);
}

export const LinkInput = z.object({ username: z.string().max(200), password: z.string().max(500) });

/**
 * Signed in through Tinyauth: link this Tinyauth identity to an existing Racky account by proving
 * its password. Anything made in the Tinyauth-only account moves over. Returns the linked account.
 */
export function linkToAccount(ctx: Ctx, actor: Actor, proxyName: string, input: z.infer<typeof LinkInput>) {
  const target = checkPassword(ctx, input.username, input.password);
  if (!target) throw new HttpError(400, "wrong_password", "wrong username or password");
  if (target.id === actor.user.id) {
    ctx.db.prepare("UPDATE users SET proxy_username = ? WHERE id = ?").run(proxyName, target.id);
    return accountView(getUser(ctx, target.id)!);
  }
  const holder = ctx.db.prepare("SELECT id FROM users WHERE proxy_username = ? COLLATE NOCASE").get(proxyName) as { id: string } | undefined;
  if (holder && holder.id !== actor.user.id) throw new HttpError(409, "taken", "this Tinyauth name is linked to another account");
  ctx.db.prepare("UPDATE users SET proxy_username = NULL WHERE id = ?").run(actor.user.id);
  const merged = mergeAccounts(ctx, actor.user.id, target.id);
  ctx.db.prepare("UPDATE users SET proxy_username = ? WHERE id = ?").run(proxyName, target.id);
  return { ...merged, proxyUsername: proxyName };
}
