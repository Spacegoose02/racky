import type { MiddlewareHandler } from "hono";
import type { Actor, Ctx } from "./services/context.js";
import { authenticateToken } from "./services/tokens.js";
import { upsertUser } from "./services/users.js";
import { resolveProxyUser } from "./services/accounts.js";
import { HttpError } from "./util.js";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE, sessionUser } from "./services/sessions.js";

export type Env = { Variables: { actor: Actor | null } };

/**
 * Works out who is calling, in this order:
 *  1. "Authorization: Bearer rk_..." API token (apps, agents, MCP, scripts)
 *  2. Identity headers from the forward-auth proxy (Tinyauth via Nginx Proxy Manager),
 *     only when RACKY_TRUST_PROXY_HEADERS=true. The Racky port must then be reachable
 *     only through the proxy, or anyone could forge the header.
 *  3. Session cookie from Racky's own username/password sign-in.
 *  4. RACKY_DEV_USER for local development.
 * Sets c.var.actor to null for anonymous requests.
 */
export function identify(ctx: Ctx): MiddlewareHandler<Env> {
  return async (c, next) => {
    let actor: Actor | null = null;
    const auth = c.req.header("authorization");
    if (auth?.toLowerCase().startsWith("bearer ")) {
      const hit = authenticateToken(ctx, auth.slice(7).trim());
      if (!hit) throw new HttpError(401, "unauthorized", "invalid or revoked token");
      actor = { user: hit.user, scope: hit.scope, via: "token" };
    } else if (getCookie(c, SESSION_COOKIE) && sessionUser(ctx, getCookie(c, SESSION_COOKIE)!)) {
      // Built-in password sign-in (RACKY_ADMIN_PASSWORD).
      actor = { user: sessionUser(ctx, getCookie(c, SESSION_COOKIE)!)!, scope: "write", via: "session" };
    } else if (ctx.config.trustProxyHeaders && c.req.header(ctx.config.proxyUserHeader)) {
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
