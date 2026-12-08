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
  /**
   * Shared secret the proxy sends in proxySecretHeader. When set, identity headers are trusted only on
   * requests that carry it, so the Racky port can stay reachable directly (password sign-in) without
   * anyone being able to forge Remote-User.
   */
  proxySecret: string | null;
  proxySecretHeader: string;
  /** Tinyauth users with no matching Racky account get one made automatically (else they're refused). */
  proxyCreateUsers: boolean;
  /** How many reverse proxies sit in front of Racky: the client IP is that many entries from the right of X-Forwarded-For. */
  trustedProxies: number;
  /** Hostnames on a private network that repo sources, Raccboard and chat downloads may still reach (e.g. a LAN Forgejo). */
  allowPrivateUrls: string[];
  /** Key for secrets stored in the database (32 bytes, base64 or hex). Unset: a key file in dataDir. */
  secretKey: string | null;
  /** Largest notebook import (zip or markdown) accepted, in bytes. */
  maxImportBytes: number;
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
  /** Edits by the same person from the same source within this many minutes update one revision (0 = never). */
  revisionMergeMinutes: number;
  /** History older than this many days is thinned to one revision per day (0 = keep everything). */
  revisionKeepDays: number;
  /** The newest revisions of each note that thinning never touches. */
  revisionKeepLast: number;
  /** Notes in the trash longer than this many days are deleted for good, with their files (0 = never). */
  trashDays: number;
}

const num = (v: string | undefined, def: number) =>
  v === undefined || v.trim() === "" || !Number.isFinite(Number(v)) ? def : Math.max(0, Number(v));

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
    proxySecret: env.RACKY_PROXY_SECRET?.trim() || null,
    proxySecretHeader: (env.RACKY_PROXY_SECRET_HEADER?.trim() || "X-Racky-Proxy-Secret").toLowerCase(),
    proxyCreateUsers: bool(env.RACKY_PROXY_CREATE_USERS, false),
    trustedProxies: trustedProxies(env),
    allowPrivateUrls: (env.RACKY_ALLOW_PRIVATE_URLS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase().replace(/^\[|\]$/g, ""))
      .filter(Boolean),
    secretKey: env.RACKY_SECRET_KEY?.trim() || null,
    maxImportBytes: Number(env.RACKY_MAX_IMPORT_BYTES ?? 200 * 1024 * 1024),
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
    revisionMergeMinutes: num(env.RACKY_REVISION_MERGE_MINUTES, 5),
    revisionKeepDays: num(env.RACKY_REVISION_KEEP_DAYS, 30),
    revisionKeepLast: num(env.RACKY_REVISION_KEEP_LAST, 50),
    trashDays: num(env.RACKY_TRASH_DAYS, 30),
  };
}

/** RACKY_TRUSTED_PROXIES, else 1 behind https or Tinyauth (Nginx Proxy Manager), else 0. */
function trustedProxies(env: NodeJS.ProcessEnv): number {
  const raw = env.RACKY_TRUSTED_PROXIES?.trim();
  const n = Number(raw);
  if (raw && Number.isInteger(n) && n >= 0) return n;
  return (env.RACKY_PUBLIC_URL ?? "").startsWith("https://") || bool(env.RACKY_TRUST_PROXY_HEADERS, false) ? 1 : 0;
}

/** web/dist next to the server, when it has been built. */
function defaultWebDir(): string | null {
  const dir = path.resolve(import.meta.dirname, "../../web/dist");
  return fs.existsSync(path.join(dir, "index.html")) ? dir : null;
}
