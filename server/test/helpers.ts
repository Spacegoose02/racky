import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db.js";
import { createApp } from "../src/app.js";
import { upsertUser } from "../src/services/users.js";
import { createToken } from "../src/services/tokens.js";

/** The proxy secret tests run with: `call()` sends it, as Nginx Proxy Manager would, unless `direct` is set. */
export const PROXY_SECRET = "test-proxy-secret";

export function setup(env: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "racky-test-"));
  const config = loadConfig({
    RACKY_DATA_DIR: dir, RACKY_TRUST_PROXY_HEADERS: "true", RACKY_PROXY_SECRET: PROXY_SECRET, RACKY_PROXY_CREATE_USERS: "true", ...env,
  });
  const db = openDb(config.dbPath);
  const ctx = { db, config };
  const app = createApp(ctx);
  const tokenFor = (username: string, scope: "read" | "write" = "write") =>
    createToken(ctx, upsertUser(ctx, username).id, "test", scope).token;

  const call = async (method: string, url: string, opts: { token?: string; user?: string; body?: unknown; raw?: BodyInit; headers?: Record<string, string>; direct?: boolean } = {}) => {
    const headers: Record<string, string> = { ...(opts.direct || !config.proxySecret ? {} : { "x-racky-proxy-secret": config.proxySecret }), ...(opts.headers ?? {}) };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.user) headers["remote-user"] = opts.user;
    let body: BodyInit | undefined = opts.raw;
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    const res = await app.request(url, { method, headers, body, ...(body instanceof ReadableStream ? { duplex: "half" } : {}) } as RequestInit);
    const text = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
    return { status: res.status, body: text as any, headers: res.headers };
  };
  return { ctx, app, call, tokenFor, dir, cleanup: () => { ctx.db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
