import { createHash } from "node:crypto";
import posix from "node:path/posix";
import { strFromU8, strToU8 } from "fflate";
import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { HttpError, badRequest, forbidden, slugify } from "../util.js";
import { requireNotebook, type NotebookRow } from "./notebooks.js";
import { createNote, updateNote } from "./notes.js";
import { saveAttachment } from "./attachments.js";
import { client } from "./sources.js";
import { importFileMap } from "./transfer.js";
import { BADGE } from "./repoSites.js";
import { isMarkdownFile, MIME_BY_EXT, mimeFor, rewriteLinks } from "./markdown.js";
import { checkUrlShape, readCapped, safeFetch } from "../net.js";

/**
 * Import from a link: a GitHub (or Forgejo/Gitea) file, folder or whole repo, or a public page, notebook
 * or share link on another Racky server. Markdown becomes notes, and the pictures and files it shows are
 * downloaded and attached, so the copy doesn't depend on the other site. Importing the same link again
 * updates the same notes (they're matched by address, like a file import).
 *
 * Every request goes through safeFetch: the link is user input, so private addresses are refused
 * (RACKY_ALLOW_PRIVATE_URLS lets an admin allow a LAN Forgejo or Racky), redirects are checked hop by
 * hop, and everything fetched counts against RACKY_MAX_IMPORT_BYTES.
 */

export const LinkImportInput = z.object({
  url: z.string().trim().min(1).max(2000),
  /** For a private GitHub/Forgejo repo. Used for this import only, never stored. */
  token: z.string().trim().max(500).optional().nullable(),
  pdf: z.enum(["pages", "file"]).optional(),
});

export interface LinkImportResult {
  source: "github" | "forgejo" | "racky";
  title: string;
  created: number;
  updated: number;
  attachments: number;
  notes: number;
}

const MAX_DOCS = 1000;
const MAX_FILE = 50 * 1024 * 1024;
const MAX_REMOTE_IMAGES = 300;
const UA = { "User-Agent": "Racky" };
const KEEP = /\.(png|jpe?g|gif|webp|svg|avif|ico|pdf|mp4|webm|mov|mp3|wav|ogg|zip)$/i;
const SKIP_DIRS = /(^|\/)(node_modules|vendor|\.[^/]+)\//;

export async function importFromLink(ctx: Ctx, actor: Actor, idOrSlug: string, input: z.infer<typeof LinkImportInput>): Promise<LinkImportResult> {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const { nb } = requireNotebook(ctx, actor, idOrSlug, "write");
  if (nb.encryption) throw badRequest("links can't be imported into an end-to-end encrypted notebook: the server can't write there");
  const raw = /^[a-z][a-z0-9+.-]*:\/\//i.test(input.url) ? input.url : `https://${input.url}`;
  const u = checkUrlShape(ctx, raw);
  const io = new Fetcher(ctx);

  const gh = parseGithubLink(u);
  if (gh) return importRepo(ctx, actor, nb, io, { kind: "github", baseUrl: "https://github.com", ...gh }, input);
  if (await isRacky(io, u.origin)) return importRacky(ctx, actor, nb, io, u);
  const fj = parseForgejoLink(u);
  if (fj && (await isForgejo(io, u.origin))) return importRepo(ctx, actor, nb, io, { kind: "forgejo", baseUrl: u.origin, ...fj }, input);
  throw badRequest("that link isn't a GitHub file, folder or repo, or a page on another Racky server");
}

// ---------- fetching, within the import's size budget ----------

class Fetcher {
  left: number;
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private ctx: Ctx) {
    this.left = ctx.config.maxImportBytes;
  }
  private tooBig = () => new HttpError(413, "too_large", `the link holds more than ${this.ctx.config.maxImportBytes} bytes of files: link a single folder or page instead`);
  /** At most 6 requests at a time, so a big repo doesn't open hundreds of connections. */
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.active >= 6) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try {
      return await job();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
  /** The body, counted against the budget. A single file over MAX_FILE fails on its own (`soft`) without failing the import. */
  async body(res: Response, soft = false): Promise<Uint8Array | null> {
    const cap = Math.min(MAX_FILE, this.left);
    try {
      const data = await readCapped(res.body, cap, () => (soft && cap === MAX_FILE ? new SoftTooBig() : this.tooBig()));
      this.left -= data.byteLength;
      return data;
    } catch (e) {
      if (e instanceof SoftTooBig) return null;
      throw e;
    }
  }
  get(url: string, init: RequestInit = {}) {
    return this.run(() => safeFetch(this.ctx, url, { ...init, headers: { ...UA, ...(init.headers as Record<string, string> | undefined) } }));
  }
  async json<T>(url: string): Promise<T | null> {
    const r = await this.get(url, { headers: { Accept: "application/json" } });
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) {
      void r.body?.cancel();
      if (r.status === 404 || r.ok) return null;
      throw new HttpError(502, "upstream", `${r.status} from ${new URL(url).host}`);
    }
    try {
      return JSON.parse(strFromU8((await this.body(r))!)) as T;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      return null;
    }
  }
  /** A picture or file from anywhere on the web, or null if it isn't one (or is gone). */
  async download(url: string, opts: { images?: boolean; headers?: Record<string, string> } = {}) {
    let r: Response;
    try {
      r = await this.get(url, { headers: opts.headers });
    } catch (e) {
      if (e instanceof HttpError && e.status === 413) throw e;
      return null;
    }
    const type = (r.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!r.ok || (opts.images && !type.startsWith("image/")) || type.startsWith("text/html")) {
      void r.body?.cancel();
      return null;
    }
    const data = await this.body(r, true);
    if (!data) return null;
    const disposition = r.headers.get("content-disposition") ?? "";
    const named = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="([^"]+)"/i.exec(disposition)?.[1];
    let filename = named ? safeDecode(named) : safeDecode(posix.basename(new URL(url).pathname)) || "file";
    if (!/\.[a-z0-9]{2,5}$/i.test(filename)) filename += extFor(type);
    return { data, mime: type && type !== "application/octet-stream" ? type : mimeFor(filename), filename };
  }
}
class SoftTooBig extends Error {}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const extFor = (mime: string) => {
  const hit = Object.entries(MIME_BY_EXT).find(([, m]) => m === mime);
  return hit ? `.${hit[0]}` : "";
};
const shortHash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);
/** Where `to` sits as seen from the note at `fromKey` (both paths inside the import). */
const relFrom = (fromKey: string, to: string) => posix.relative(posix.dirname(fromKey), to) || posix.basename(to);

// ---------- recognising links ----------

type RepoLink = { owner: string; repo: string; refPath: string[] };

/** github.com/o/r, .../tree/<ref>/<path>, .../blob/<ref>/<file>, .../raw/<ref>/<file>, raw.githubusercontent.com/o/r/<ref>/<file>. */
export function parseGithubLink(u: URL): RepoLink | null {
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split("/").filter(Boolean).map(safeDecode);
  if (host === "raw.githubusercontent.com") {
    if (parts.length < 4) throw badRequest("that raw.githubusercontent.com link doesn't name a file");
    return { owner: parts[0]!, repo: parts[1]!, refPath: parts.slice(2) };
  }
  if (host !== "github.com" && host !== "www.github.com") return null;
  if (parts.length < 2) throw badRequest("link to a repo, a folder or a file, like https://github.com/owner/repo/tree/main/docs");
  const repo = parts[1]!.replace(/\.git$/, "");
  if (parts.length === 2) return { owner: parts[0]!, repo, refPath: [] };
  if (!["tree", "blob", "raw"].includes(parts[2]!) || parts.length < 4)
    throw badRequest("link to a repo, a folder or a file, like https://github.com/owner/repo/tree/main/docs");
  return { owner: parts[0]!, repo, refPath: parts.slice(3) };
}

/** Forgejo and Gitea: host/o/r, .../src/branch/<ref>/<path>, .../raw/branch/<ref>/<file> (also tag/ and commit/). */
export function parseForgejoLink(u: URL): RepoLink | null {
  const parts = u.pathname.split("/").filter(Boolean).map(safeDecode);
  if (parts.length === 2) return { owner: parts[0]!, repo: parts[1]!.replace(/\.git$/, ""), refPath: [] };
  if (parts.length >= 5 && (parts[2] === "src" || parts[2] === "raw") && ["branch", "tag", "commit"].includes(parts[3]!))
    return { owner: parts[0]!, repo: parts[1]!, refPath: parts.slice(4) };
  return null;
}

async function isRacky(io: Fetcher, origin: string) {
  try {
    const h = await io.json<{ ok?: unknown; version?: unknown }>(`${origin}/api/health`);
    return h?.ok === true && typeof h.version === "string";
  } catch (e) {
    // A blocked or unknown address won't be anything else either.
    if (e instanceof HttpError && (e.code === "blocked_address" || e.message.startsWith("can't find"))) throw e;
    return false;
  }
}

async function isForgejo(io: Fetcher, origin: string) {
  try {
    const v = await io.json<{ version?: unknown }>(`${origin}/api/v1/version`);
    return typeof v?.version === "string";
  } catch {
    return false;
  }
}

// ---------- repos ----------

async function importRepo(
  ctx: Ctx, actor: Actor, nb: NotebookRow, io: Fetcher,
  link: RepoLink & { kind: "github" | "forgejo"; baseUrl: string },
  input: z.infer<typeof LinkImportInput>,
): Promise<LinkImportResult> {
  const repoName = `${link.owner}/${link.repo}`;
  const token = input.token || null;
  const gc = client(ctx, { repo: repoName, kind: link.kind, base_url: link.baseUrl, token });

  // Which part of the path is the branch? Branch names can hold slashes (feature/x), so try the shortest first.
  let refPath = link.refPath;
  if (refPath[0] === "refs" && (refPath[1] === "heads" || refPath[1] === "tags")) refPath = refPath.slice(2);
  let ref = "", base = "", tree: { path: string }[] | null = null, lastErr: unknown = null;
  let missing: { ref: string; path: string } | null = null;
  const candidates = refPath.length
    ? Array.from({ length: Math.min(refPath.length, 5) }, (_, i) => ({ ref: refPath.slice(0, i + 1).join("/"), path: refPath.slice(i + 1).join("/") }))
    : [{ ref: await gc.defaultBranch(), path: "" }];
  for (const c of candidates) {
    try {
      const t = await gc.tree(c.ref);
      if (c.path && !t.some((e) => e.path === c.path || e.path.startsWith(c.path + "/"))) {
        missing ??= c;
        continue;
      }
      ({ ref, path: base } = c);
      tree = t;
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!tree) {
    if (missing) throw badRequest(`${missing.path} isn't in ${repoName} on ${missing.ref}`);
    throw lastErr ?? badRequest(`that isn't in ${repoName}`);
  }
  const blobs = new Set(tree.map((e) => e.path));
  const isFile = !!base && blobs.has(base);
  const folder = isFile ? posix.dirname(base).replace(/^\.$/, "") : base;
  const inFolder = (p: string) => !folder || p.startsWith(folder + "/");
  const keyOf = (p: string) => (inFolder(p) ? (folder ? p.slice(folder.length + 1) : p) : `_files/${p}`);

  let docs: string[];
  let loose = false;
  if (isFile && !isMarkdownFile(base) && !/\.txt$/i.test(base)) {
    docs = [];
    loose = true; // one picture or PDF: it becomes a note showing it (a PDF becomes pages)
  } else if (isFile) docs = [base];
  else {
    docs = [...blobs].filter((p) => isMarkdownFile(p) && inFolder(p) && !SKIP_DIRS.test(folder ? p.slice(folder.length) : "/" + p)).sort();
    if (!docs.length) throw badRequest(folder ? `there are no markdown files in ${folder}` : `${repoName} has no markdown files`);
    if (docs.length > MAX_DOCS) throw badRequest(`${docs.length} markdown files is too many to import at once (max ${MAX_DOCS}): link a folder instead`);
  }
  const selected = new Set(docs);

  const files: Record<string, Uint8Array> = {};
  const fetchRepoFile = async (r: string, p: string) => {
    const res = await io.run(() => gc.file(r, p));
    return io.body(res, true);
  };
  // Files the notes show (and remote pictures), fetched once each however many notes show them.
  const assets = new Map<string, Promise<string | null>>();
  const repoAsset = (p: string, r = ref) => {
    const k = r === ref ? keyOf(p) : `_files/${r}/${p}`;
    if (!assets.has(k))
      assets.set(k, fetchRepoFile(r, p).then((d) => (d ? ((files[k] = d), k) : null)).catch((e) => { if (e instanceof HttpError && e.status === 413) throw e; return null; }));
    return assets.get(k)!;
  };
  let remoteImages = 0;
  const webImage = (url: string) => {
    if (!assets.has(url)) {
      if (++remoteImages > MAX_REMOTE_IMAGES) return Promise.resolve(null);
      assets.set(url, io.download(url, { images: true }).then((got) => {
        if (!got) return null;
        const key = `_files/web/${shortHash(url)}-${got.filename.replace(/[^\w.-]+/g, "-")}`;
        files[key] = got.data;
        return key;
      }));
    }
    return assets.get(url)!;
  };
  const sameRepo = (u: URL) => {
    const l = link.kind === "github" ? safeParse(() => parseGithubLink(u)) : u.origin === link.baseUrl ? parseForgejoLink(u) : null;
    return l && l.owner.toLowerCase() === link.owner.toLowerCase() && l.repo.toLowerCase() === link.repo.toLowerCase() && l.refPath.length > 1 ? l : null;
  };

  if (loose) {
    const d = await fetchRepoFile(ref, base);
    if (!d) throw new HttpError(413, "too_large", `${base} is bigger than ${MAX_FILE} bytes`);
    files[posix.basename(base)] = d;
  }
  await Promise.all(docs.map(async (p) => {
    const d = await fetchRepoFile(ref, p);
    if (!d) return;
    const docKey = keyOf(p);
    const md = await rewriteLinks(strFromU8(d), async (target, isImage) => {
      if (/^https?:\/\//i.test(target)) {
        if (!isImage || BADGE.test(target)) return null; // badges stay live
        const u = safeParse(() => new URL(target));
        const same = u && sameRepo(u);
        // A picture of this repo linked in full (github.com/o/r/blob/main/x.png?raw=true): fetch it with the token.
        const key = same ? await repoAsset(same.refPath.slice(1).join("/"), same.refPath[0]) : await webImage(target);
        return key ? relFrom(docKey, key) : null;
      }
      if (/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) return null;
      const [pathPart, hash = ""] = target.split("#") as [string, string?];
      const clean = safeDecode(pathPart.split("?")[0]!);
      const resolved = clean.startsWith("/") ? posix.normalize(clean.slice(1)) : posix.normalize(posix.join(posix.dirname(p), clean));
      if (!resolved || resolved.startsWith("..")) return null;
      const anchor = hash ? `#${hash}` : "";
      if (selected.has(resolved)) return relFrom(docKey, keyOf(resolved)) + anchor;
      // Pictures, and files worth keeping a copy of (PDFs, media, archives); code and LICENSE stay links.
      if (blobs.has(resolved) && (isImage || KEEP.test(resolved)) && !isMarkdownFile(resolved)) {
        const key = await repoAsset(resolved);
        if (key) return relFrom(docKey, key);
      }
      // A page or folder of the repo that isn't part of this import: link to it on the forge.
      if (blobs.has(resolved) || [...blobs].some((b) => b.startsWith(resolved.replace(/\/$/, "") + "/"))) return gc.webUrl(ref, resolved) + anchor;
      return null;
    }, { absolute: true });
    files[docKey] = strToU8(md);
  }));
  if (!Object.keys(files).some((k) => !k.startsWith("_files/")))
    throw badRequest("nothing to import");

  const r = await importFileMap(ctx, actor, nb, files, { loose, pdf: input.pdf });
  const title = base ? `${repoName}: ${base}` : repoName;
  return { source: link.kind, title, ...r };
}

const safeParse = <T>(fn: () => T): T | null => {
  try {
    return fn();
  } catch {
    return null;
  }
};

// ---------- other Racky servers ----------

type RemoteNote = { id: string; slug: string; title: string; kind?: string; parentId?: string | null; position?: number | null; pinned?: boolean; content?: string };

/**
 * Racky addresses: /<notebook>, /<notebook>/<page>, /s/<share link>[/<page>], and on a doc-site domain
 * (docs.example.com) /<page> or the home page. Versions (/v/<label>) import the current pages.
 */
async function importRacky(ctx: Ctx, actor: Actor, nb: NotebookRow, io: Fetcher, u: URL): Promise<LinkImportResult> {
  const origin = u.origin;
  let parts = u.pathname.split("/").filter(Boolean).map(safeDecode);
  if (parts[0] === "nb" || parts[0] === "n")
    throw badRequest("that's a signed-in page on the other server: link its public page, or make a share link for it there");

  // A doc-site domain serves one notebook; its page says which.
  let siteSlug: string | null = null;
  if (parts[0] !== "s") {
    const page = await io.get(u.toString(), { headers: { Accept: "text/html" } });
    if (page.ok && (page.headers.get("content-type") ?? "").includes("html")) {
      const html = strFromU8((await readCapped(page.body, 512 * 1024, () => new Error("too big")).catch(() => new Uint8Array())));
      siteSlug = /<meta name="racky-site" content="([^"]+)"/.exec(html)?.[1] ?? null;
    } else void page.body?.cancel();
  }
  if (siteSlug) parts = [siteSlug, ...parts];
  const strip = (p: string[]) => (p[1] === "v" ? [p[0]!, ...p.slice(3)] : p);

  type Listing = { notebook?: { title?: string; slug?: string }; notes?: RemoteNote[]; note?: RemoteNote; kind?: string };
  let notesBase: string; // + /<note> gives one page with its text
  let attQuery = "";
  let title = "";
  let list: RemoteNote[] | null = null;
  let only: RemoteNote | null = null;
  let remoteSlug: string | null = null;
  if (parts[0] === "s") {
    if (!parts[1]) throw badRequest("that share link is incomplete");
    const tok = encodeURIComponent(parts[1]);
    notesBase = `${origin}/api/s/${tok}`;
    attQuery = `?s=${tok}`;
    const l = await io.json<Listing>(`${origin}/api/s/${tok}`);
    if (!l) throw badRequest("that share link doesn't work (it may have expired or been turned off)");
    title = l.notebook?.title ?? "";
    if (l.kind === "note" && l.note) only = l.note;
    else {
      list = l.notes ?? [];
      if (parts[2]) only = list.find((n) => n.slug === parts[2] || n.id === parts[2]) ?? null;
      if (parts[2] && !only) throw badRequest("that page isn't in the shared notebook");
    }
  } else {
    const p = strip(parts);
    if (!p[0]) throw badRequest("link to a page or a notebook on the other Racky server");
    remoteSlug = p[0];
    notesBase = `${origin}/api/public/${encodeURIComponent(p[0])}`;
    const l = await io.json<Listing>(notesBase);
    if (l) {
      list = l.notes ?? [];
      title = l.notebook?.title ?? "";
    }
    if (p[1]) {
      const one = await io.json<Listing>(`${notesBase}/${encodeURIComponent(p[1])}`);
      if (!one?.note) throw badRequest("that page isn't public on the other server");
      only = one.note;
      title = one.notebook?.title ?? title;
    } else if (!l) throw badRequest("that notebook isn't public on the other server");
  }

  // One page brings its sub-pages along; a notebook brings every page.
  let wanted: RemoteNote[];
  if (only) {
    const kids = new Map<string, RemoteNote[]>();
    for (const n of list ?? []) if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
    wanted = [{ ...only, parentId: null }];
    for (let i = 0; i < wanted.length && wanted.length <= MAX_DOCS; i++) wanted.push(...(kids.get(wanted[i]!.id) ?? []));
    title = only.title || title;
  } else wanted = list ?? [];
  if (!wanted.length) throw badRequest("there are no public pages there");
  if (wanted.length > MAX_DOCS) throw badRequest(`${wanted.length} pages is too many to import at once (max ${MAX_DOCS}): link a page instead`);

  // Parents before their sub-pages.
  const byId = new Map(wanted.map((n) => [n.id, n]));
  const depth = (n: RemoteNote, seen = 0): number => (n.parentId && byId.has(n.parentId) && seen < 50 ? 1 + depth(byId.get(n.parentId)!, seen + 1) : 0);
  wanted.sort((a, b) => depth(a) - depth(b));

  const full = await Promise.all(wanted.map(async (n) =>
    n.content !== undefined ? n : { ...n, ...((await io.json<{ note?: RemoteNote }>(`${notesBase}/${encodeURIComponent(n.slug || n.id)}`))?.note ?? {}) },
  ));
  const slugs = new Map(full.map((n) => [n.slug, slugify(n.slug || n.title) || slugify(n.id)]));

  const uploaded = new Map<string, Promise<string | null>>();
  let attachments = 0, created = 0, updated = 0, remoteImages = 0;
  const attach = (url: string, images: boolean) => {
    if (!uploaded.has(url)) {
      if (!url.startsWith(`${origin}/api/attachments/`) && ++remoteImages > MAX_REMOTE_IMAGES) return Promise.resolve(null);
      uploaded.set(url, io.download(url, { images }).then(async (got) => {
        if (!got) return null;
        const a = await saveAttachment(ctx, actor, { filename: got.filename, mime: got.mime, body: new Blob([got.data as Uint8Array<ArrayBuffer>]).stream() });
        attachments++;
        return a.url;
      }));
    }
    return uploaded.get(url)!;
  };

  const local = new Map<string, string>(); // remote id -> local id
  for (const n of full) {
    if (typeof n.content !== "string" || n.content.startsWith("racky-e2e:")) continue;
    const content = await rewriteLinks(n.content, async (target, isImage) => {
      const abs = safeParse(() => new URL(target, origin + "/"));
      if (!abs || !/^https?:$/.test(abs.protocol) || target.startsWith("#")) return null;
      // Pictures and files stored on that server.
      const att = abs.origin === origin && /^\/api\/attachments\/[^/]+$/.exec(abs.pathname);
      if (att) return attach(`${origin}${abs.pathname}${attQuery}`, false);
      if (/^https?:\/\//i.test(target)) return isImage && !BADGE.test(target) ? attach(abs.toString(), true) : null;
      // Links to its pages: to the imported copy when it came along, else to the page over there.
      const [a, b] = abs.pathname.split("/").filter(Boolean).map(safeDecode);
      const pageSlug = siteSlug ? a : a === remoteSlug ? b : undefined;
      if (pageSlug && slugs.has(pageSlug)) return `/${nb.slug}/${slugs.get(pageSlug)}${abs.hash}`;
      return abs.toString();
    }, { absolute: true });

    const slug = slugs.get(n.slug)!;
    const kind = (["note", "memo", "guide"] as const).find((k) => k === n.kind) ?? "note";
    const parentId = (n.parentId && local.get(n.parentId)) || null;
    const fields = { content, title: n.title || undefined, kind, parentId, position: n.position ?? null, pinned: !!n.pinned };
    const existing = ctx.db.prepare("SELECT id FROM notes WHERE notebook_id = ? AND slug = ? AND deleted_at IS NULL").get(nb.id, slug) as { id: string } | undefined;
    if (existing) {
      updateNote(ctx, actor, existing.id, fields, "import");
      local.set(n.id, existing.id);
      updated++;
    } else {
      const made = createNote(ctx, actor, { notebookId: nb.id, slug, ...fields }, "import");
      local.set(n.id, made.id);
      created++;
    }
  }
  if (!local.size) throw badRequest("nothing to import (encrypted pages can't be copied)");
  return { source: "racky", title: title || u.host, created, updated, attachments, notes: local.size };
}
