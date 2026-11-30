import fs from "node:fs";
import path from "node:path";

export interface Config {
  port: number;
  dataDir: string;
  dbPath: string;
  attachmentsDir: string;
  maxUploadBytes: number;
  /** Trust identity headers set by the reverse proxy / forward-auth (Tinyauth). */
  trustProxyHeaders: boolean;
  proxyUserHeader: string;
  proxyEmailHeader: string;
  proxyNameHeader: string;
  /** Tinyauth users with no matching Racky account get one made automatically (else they're refused). */
  proxyCreateUsers: boolean;
  /** Microsoft app (client) id for OneNote import. Admins can also set it in Settings. */
  onenoteClientId: string | null;
  /** Usernames that are always admins. */
  adminUsers: string[];
  /** Development only: every request without credentials is this user. Never set in production. */
  devUser: string | null;
  publicUrl: string | null;
  /**
   * First admin account. RACKY_ADMIN_PASSWORD sets its password when it has none yet
   * (first start); after that passwords are managed in Racky (Settings > Users).
   */
  loginUser: string;
  loginPassword: string | null;
  /** Set the Secure flag on the session cookie (when served over https). */
  secureCookies: boolean;
  webDir: string | null;
}

function bool(v: string | undefined, def: boolean): boolean {
  if (v === undefined || v === "") return def;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = path.resolve(env.RACKY_DATA_DIR ?? "./data");
  return {
    port: Number(env.PORT ?? env.RACKY_PORT ?? 8080),
    dataDir,
    dbPath: path.join(dataDir, "racky.db"),
    attachmentsDir: path.join(dataDir, "attachments"),
    maxUploadBytes: Number(env.RACKY_MAX_UPLOAD_BYTES ?? 1024 * 1024 * 1024),
    trustProxyHeaders: bool(env.RACKY_TRUST_PROXY_HEADERS, false),
    proxyUserHeader: (env.RACKY_PROXY_USER_HEADER ?? "Remote-User").toLowerCase(),
    proxyEmailHeader: (env.RACKY_PROXY_EMAIL_HEADER ?? "Remote-Email").toLowerCase(),
    proxyNameHeader: (env.RACKY_PROXY_NAME_HEADER ?? "Remote-Name").toLowerCase(),
    proxyCreateUsers: bool(env.RACKY_PROXY_CREATE_USERS, true),
    onenoteClientId: env.RACKY_ONENOTE_CLIENT_ID?.trim() || null,
    adminUsers: (env.RACKY_ADMIN_USERS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    devUser: env.RACKY_DEV_USER?.trim() || null,
    publicUrl: env.RACKY_PUBLIC_URL?.replace(/\/$/, "") || null,
    loginUser: env.RACKY_ADMIN_USER?.trim() || "admin",
    loginPassword: env.RACKY_ADMIN_PASSWORD || null,
    secureCookies: bool(env.RACKY_SECURE_COOKIES, (env.RACKY_PUBLIC_URL ?? "").startsWith("https://")),
    webDir: env.RACKY_WEB_DIR ? path.resolve(env.RACKY_WEB_DIR) : defaultWebDir(),
  };
}

/** web/dist next to the server, when it has been built. */
function defaultWebDir(): string | null {
  const dir = path.resolve(import.meta.dirname, "../../web/dist");
  return fs.existsSync(path.join(dir, "index.html")) ? dir : null;
}
