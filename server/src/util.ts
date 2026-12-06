import { randomBytes, createHash } from "node:crypto";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

export const notFound = (what = "resource") => new HttpError(404, "not_found", `${what} not found`);
export const forbidden = (msg = "forbidden") => new HttpError(403, "forbidden", msg);
export const badRequest = (msg: string) => new HttpError(400, "bad_request", msg);

/** Time-sortable id: 12 hex chars of ms timestamp + 12 random hex chars. */
export function newId(): string {
  return Date.now().toString(16).padStart(12, "0") + randomBytes(6).toString("hex");
}

export const now = () => new Date().toISOString();

export function slugify(input: string): string {
  const s = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return s || "untitled";
}

// Top-level web routes; notebooks can't use these as their URL.
const RESERVED_SLUGS = new Set([
  "api", "assets", "login", "logout", "admin", "settings", "p", "s", "static", "health", "mcp",
  "n", "nb", "new", "search", "trash", "tags", "tag", "timeline", "kb", "go", "today", "daily", "inbox", "graph", "clip", "ask", "sites", "racky-clipper-zip", "favicon-ico", "racky-png", "robots-txt",
]);
export const isReservedSlug = (s: string) => RESERVED_SLUGS.has(s);

/**
 * Extract #tags from markdown, Memos-style. Supports nested tags (#work/racky).
 * Ignores code spans/blocks, headings ("# Title") and URL fragments.
 */
export function extractTags(markdown: string): string[] {
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
  const tags = new Set<string>();
  const re = /(^|[\s(])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu;
  for (const m of stripped.matchAll(re)) {
    const tag = m[2]!.toLowerCase();
    if (/^\d+$/.test(tag)) continue; // "#1" is not a tag
    tags.add(tag);
  }
  return [...tags].sort();
}

/** Text encrypted in the browser for an end-to-end encrypted notebook: "racky-e2e:v1:<notebook id>:<base64>". */
export const E2E_PREFIX = "racky-e2e:v1:";
export const isCipher = (s: string | null | undefined) => !!s && s.startsWith(E2E_PREFIX);

export function deriveTitle(content: string): string {
  // Front matter (--- key: value ---) holds properties, not the title.
  const body = content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const firstLine = body.split("\n").find((l) => l.trim().length > 0) ?? "";
  return firstLine.replace(/^#+\s*/, "").trim().slice(0, 120) || "Untitled";
}

export function newToken(): string {
  return "rk_" + randomBytes(24).toString("base64url");
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
