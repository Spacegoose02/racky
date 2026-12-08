import { timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Actor, Ctx } from "./services/context.js";
import { authenticateToken } from "./services/tokens.js";
import { upsertUser } from "./services/users.js";
import { resolveProxyUser } from "./services/accounts.js";
import { HttpError, sha256 } from "./util.js";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE, sessionUser } from "./services/sessions.js";

export type Env = { Variables: { actor: Actor | null; sessionToken?: string } };

/**
 * Whether this request's identity headers come from the proxy. With RACKY_PROXY_SECRET set, only requests
 * that carry the secret (added by Nginx Proxy Manager) count; anyone reaching the Racky port directly can
 * still sign in with a password, a session or a token, but can't claim to be someone through Remote-User.
 * Without a secret the old behaviour stays (every request is trusted) and startup logs a warning.
 */
export function fromTrustedProxy(ctx: Ctx, header: (name: string) => string | undefined) {
  if (!ctx.config.trustProxyHeaders) return false;
  const secret = ctx.config.proxySecret;
  if (!secret) return true;
  const got = header(ctx.config.proxySecretHeader);
  if (!got) return false;
  // Compare hashes so the lengths match and the comparison takes the same time either way.
  return timingSafeEqual(Buffer.from(sha256(got), "hex"), Buffer.from(sha256(secret), "hex"));
}

/**
 * The caller's IP address. Behind RACKY_TRUSTED_PROXIES proxies, it is that many entries from the right of
 * X-Forwarded-For (entries further left are whatever the client sent, so they can't be trusted). With no
 * proxies, or no header, it is the socket's address.
 */
export function clientIp(ctx: Ctx, c: Context): string {
  const hops = ctx.config.trustedProxies;
  const xff = c.req.header("x-forwarded-for");
  if (hops > 0 && xff) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    const ip = parts[parts.length - hops] ?? parts[0];
    if (ip) return ip;
  }
  try {
    return getConnInfo(c).remote.address || "local";
  } catch {
    return "local"; // in-process requests (tests)
  }
}

/**
 * Works out who is calling, in this order:
 *  1. "Authorization: Bearer rk_..." API token (apps, agents, MCP, scripts)
 *  2. Session cookie from Racky's own username/password sign-in.
 *  3. Identity headers from the forward-auth proxy (Tinyauth via Nginx Proxy Manager), only when
 *     RACKY_TRUST_PROXY_HEADERS=true and (with RACKY_PROXY_SECRET) the request carries the proxy's secret.
 *  4. RACKY_DEV_USER for local development.
 * Sets c.var.actor to null for anonymous requests.
 */
export function identify(ctx: Ctx): MiddlewareHandler<Env> {
  return async (c, next) => {
    let actor: Actor | null = null;
    const auth = c.req.header("authorization");
    const cookie = getCookie(c, SESSION_COOKIE);
    const sessUser = cookie ? sessionUser(ctx, cookie) : null;
    if (auth?.toLowerCase().startsWith("bearer ")) {
      const hit = authenticateToken(ctx, auth.slice(7).trim());
      if (!hit) throw new HttpError(401, "unauthorized", "invalid or revoked token");
      actor = { user: hit.user, scope: hit.scope, via: "token" };
    } else if (sessUser) {
      // Built-in password sign-in (RACKY_ADMIN_PASSWORD).
      actor = { user: sessUser, scope: "write", via: "session" };
      c.set("sessionToken", cookie);
    } else if (c.req.header(ctx.config.proxyUserHeader) && fromTrustedProxy(ctx, (n) => c.req.header(n))) {
      // Tinyauth sign-in links to the matching Racky account (see services/accounts.ts).
      const name = c.req.header(ctx.config.proxyUserHeader)!.trim();
      const user = resolveProxyUser(ctx, name, c.req.header(ctx.config.proxyEmailHeader), c.req.header(ctx.config.proxyNameHeader));
      if (!user) throw new HttpError(403, "no_account", `"${name}" has no Racky account; ask the admin to add or link one`);
      actor = { user, scope: "write", via: "proxy" };
    } else if (ctx.config.devUser) {
      actor = { user: upsertUser(ctx, ctx.config.devUser), scope: "write", via: "dev" };
    }
    if (actor?.user.disabled_at) throw new HttpError(403, "disabled", "this account is disabled");
    c.set("actor", actor);
    await next();
  };
}

export const requireActor: MiddlewareHandler<Env> = async (c, next) => {
  if (!c.get("actor")) throw new HttpError(401, "unauthorized", "sign in or send an API token");
  await next();
};
