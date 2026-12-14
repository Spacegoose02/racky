import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { HttpError, badRequest, forbidden, newId, notFound, now, slugify } from "../util.js";
import { requireNotebook } from "./notebooks.js";
import { checkUrlShape, safeFetch } from "../net.js";
import { reveal, seal } from "../secrets.js";
import { createNote, deleteNote, updateNote } from "./notes.js";
import { saveAttachment } from "./attachments.js";
import { buildSite } from "./repoSites.js";
import { firstHeading, globToRegExp, isMarkdownFile, mimeFor, prettyName, resolveRelative, rewriteLinks } from "./markdown.js";

/**
 * Pull markdown docs from a GitHub or Forgejo/Gitea repo into a notebook and keep them in sync.
 * Each markdown file becomes a note (address = file path), images it uses become attachments,
 * and links between docs point at the Racky pages. Files deleted upstream go to the trash.
 * Edits made in Racky are overwritten on the next sync (the old text stays in history).
 */

interface SourceRow {
  id: string;
  owner_id: string;
  notebook_id: string;
  kind: "github" | "forgejo";
  base_url: string;
  repo: string;
  ref: string | null;
  paths: string;
  token: string | null;
  interval_hours: number;
  last_sync_at: string | null;
  last_status: string | null;
  last_error: string | null;
  created_at: string;
  /** 1 = this source builds a doc site: a landing page from the repo, and docs/ folders as sections. */
  site: number;
}

export const SourceInput = z.object({
  /** Repo web address, e.g. https://github.com/owner/repo or https://git.sgiu.net/owner/repo */
  url: z.string().url(),
  notebookId: z.string().min(1),
  ref: z.string().max(200).optional().nullable(),
  paths: z.array(z.string().min(1).max(200)).max(50).optional(),
  token: z.string().max(500).optional().nullable(),
  intervalHours: z.number().min(0).max(24 * 30).optional(),
  site: z.boolean().optional(),
});
export const SourceUpdate = SourceInput.partial();

const DOWNLOADS = /\.(png|jpe?g|gif|webp|svg|avif|ico|pdf|zip|tar|gz|tgz|7z|rar|exe|msi|apk|dmg|deb|rpm|appimage|mp4|webm|mov|mp3|wav)$/i;
const DEFAULT_PATHS = ["README.md", "docs/**"];

export function parseRepoUrl(url: string): { kind: "github" | "forgejo"; baseUrl: string; repo: string } {
  const u = new URL(url);
  const parts = u.pathname.replace(/\.git$/, "").split("/").filter(Boolean);
  if (parts.length < 2) throw badRequest("use the repo address, like https://github.com/owner/repo");
  const repo = `${parts[0]}/${parts[1]}`;
  const kind = u.hostname === "github.com" || u.hostname === "www.github.com" ? "github" : "forgejo";
  return { kind, baseUrl: `${u.protocol}//${u.host}`, repo };
}

const view = (s: SourceRow) => ({
  id: s.id,
  notebookId: s.notebook_id,
  kind: s.kind,
  url: `${s.base_url}/${s.repo}`,
  repo: s.repo,
  ref: s.ref,
  paths: JSON.parse(s.paths) as string[],
  hasToken: !!s.token,
  intervalHours: s.interval_hours,
  lastSyncAt: s.last_sync_at,
  lastStatus: s.last_status,
  lastError: s.last_error,
  createdAt: s.created_at,
  site: !!s.site,
});

function raw(ctx: Ctx, id: string) {
  return ctx.db.prepare("SELECT * FROM sources WHERE id = ?").get(id) as SourceRow | undefined;
}

function requireSource(ctx: Ctx, actor: Actor, id: string) {
  const s = raw(ctx, id);
  if (!s || s.owner_id !== actor.user.id) throw notFound("source");
  return s;
}

export function listSources(ctx: Ctx, actor: Actor) {
  return (ctx.db.prepare("SELECT * FROM sources WHERE owner_id = ? ORDER BY created_at").all(actor.user.id) as SourceRow[]).map(view);
}

export function createSource(ctx: Ctx, actor: Actor, input: z.infer<typeof SourceInput>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const { nb } = requireNotebook(ctx, actor, input.notebookId, "write");
  checkUrlShape(ctx, input.url); // the address is resolved and checked again on every fetch
  const { kind, baseUrl, repo } = parseRepoUrl(input.url);
  const id = newId();
  ctx.db
    .prepare(
      `INSERT INTO sources (id, owner_id, notebook_id, kind, base_url, repo, ref, paths, token, interval_hours, created_at, site)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(id, actor.user.id, nb.id, kind, baseUrl, repo, input.ref || null, JSON.stringify(input.paths?.length ? input.paths : DEFAULT_PATHS), seal(ctx, input.token || null), input.intervalHours ?? 6, now(), input.site ? 1 : 0);
  return view(raw(ctx, id)!);
}

export function updateSource(ctx: Ctx, actor: Actor, id: string, patch: z.infer<typeof SourceUpdate>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const s = requireSource(ctx, actor, id);
  if (patch.url) checkUrlShape(ctx, patch.url);
  const parsed = patch.url ? parseRepoUrl(patch.url) : { kind: s.kind, baseUrl: s.base_url, repo: s.repo };
  const nbId = patch.notebookId ? requireNotebook(ctx, actor, patch.notebookId, "write").nb.id : s.notebook_id;
  ctx.db
    .prepare("UPDATE sources SET notebook_id=?, kind=?, base_url=?, repo=?, ref=?, paths=?, token=?, interval_hours=?, site=? WHERE id=?")
    .run(
      nbId,
      parsed.kind,
      parsed.baseUrl,
      parsed.repo,
      patch.ref !== undefined ? patch.ref || null : s.ref,
      patch.paths ? JSON.stringify(patch.paths.length ? patch.paths : DEFAULT_PATHS) : s.paths,
      patch.token !== undefined ? seal(ctx, patch.token || null) : s.token,
      patch.intervalHours ?? s.interval_hours,
      patch.site !== undefined ? (patch.site ? 1 : 0) : s.site,
      s.id,
    );
  return view(raw(ctx, s.id)!);
}

/** Removing a source keeps the imported notes; they just stop syncing. */
export function deleteSource(ctx: Ctx, actor: Actor, id: string) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  requireSource(ctx, actor, id);
  ctx.db.prepare("DELETE FROM sources WHERE id = ?").run(id);
}

// ---------------- provider access ----------------

interface TreeEntry { path: string; sha: string; type: string }
export interface RepoInfo {
  defaultBranch: string; description: string; stars: number; webUrl: string; homepage: string;
  updatedAt: string; releases: number | null; latestTag: string | null;
}

export function client(ctx: Ctx, s: Pick<SourceRow, "repo" | "kind" | "base_url" | "token">) {
  // Every request (and redirect) is checked against private addresses: the repo address is user input.
  const f = (url: string, init: RequestInit) => safeFetch(ctx, url, init);
  const [owner, name] = s.repo.split("/") as [string, string];
  const apiBase = s.kind === "github" ? "https://api.github.com" : `${s.base_url}/api/v1`;
  const headers: Record<string, string> = { "User-Agent": "Racky", Accept: s.kind === "github" ? "application/vnd.github+json" : "application/json" };
  const token = reveal(ctx, s.token);
  if (token) headers.Authorization = s.kind === "github" ? `Bearer ${token}` : `token ${token}`;

  const get = async (url: string) => {
    const r = await f(url, { headers });
    if (!r.ok) {
      const limited = (r.status === 403 || r.status === 429) && r.headers.get("x-ratelimit-remaining") === "0";
      const hint = limited ? " (GitHub's hourly limit for requests without a token is used up: add a token, or try again later)"
        : r.status === 404 ? " (not found: check the address, branch, or add a token for a private repo)" : r.status === 401 || r.status === 403 ? " (access denied: check the token)" : "";
      throw new HttpError(502, "upstream", `${r.status} from ${new URL(url).host}${hint}`);
    }
    return r;
  };
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");

  return {
    async defaultBranch(): Promise<string> {
      const r = await get(`${apiBase}/repos/${owner}/${name}`);
      return ((await r.json()) as { default_branch: string }).default_branch;
    },
    /** What the repo says about itself, for its doc site's landing page. */
    async info(): Promise<RepoInfo> {
      const r = (await (await get(`${apiBase}/repos/${owner}/${name}`)).json()) as Record<string, unknown>;
      const info: RepoInfo = {
        defaultBranch: String(r.default_branch ?? "main"),
        description: typeof r.description === "string" ? r.description.trim() : "",
        stars: Number(r.stargazers_count ?? r.stars_count ?? 0),
        webUrl: String(r.html_url ?? `${s.base_url}/${s.repo}`),
        homepage: typeof (r.homepage ?? r.website) === "string" ? String(r.homepage ?? r.website).trim() : "",
        updatedAt: String(r.pushed_at ?? r.updated_at ?? ""),
        releases: typeof r.release_counter === "number" ? r.release_counter : null,
        latestTag: null,
      };
      // Releases are extra: a repo without any (or an older server) still syncs.
      try {
        const latest = await f(`${apiBase}/repos/${owner}/${name}/releases/latest`, { headers });
        if (latest.ok) info.latestTag = ((await latest.json()) as { tag_name?: string }).tag_name ?? null;
        if (!latest.ok) info.releases ??= 0;
        else if (info.releases === null) {
          const list = await f(`${apiBase}/repos/${owner}/${name}/releases?per_page=100&limit=50`, { headers });
          if (list.ok) info.releases = ((await list.json()) as unknown[]).length;
        }
      } catch { /* leave them out */ }
      return info;
    },
    async tree(ref: string): Promise<TreeEntry[]> {
      const url = s.kind === "github"
        ? `${apiBase}/repos/${owner}/${name}/git/trees/${encodeURIComponent(ref)}?recursive=1`
        : `${apiBase}/repos/${owner}/${name}/git/trees/${encodeURIComponent(ref)}?recursive=true&per_page=10000`;
      const r = await get(url);
      const body = (await r.json()) as { tree: TreeEntry[] };
      return body.tree.filter((e) => e.type === "blob");
    },
    async file(ref: string, p: string): Promise<Response> {
      const url = s.kind === "github"
        ? `https://raw.githubusercontent.com/${owner}/${name}/${encodeURIComponent(ref)}/${enc(p)}`
        : `${apiBase}/repos/${owner}/${name}/raw/${enc(p)}?ref=${encodeURIComponent(ref)}`;
      return get(url);
    },
    webUrl(ref: string, p: string) {
      return s.kind === "github" ? `https://github.com/${s.repo}/blob/${ref}/${enc(p)}` : `${s.base_url}/${s.repo}/src/branch/${ref}/${enc(p)}`;
    },
  };
}

/** Address of a doc inside the notebook: docs/setup/install.md -> setup-install, README.md -> readme. */
export function slugForPath(p: string) {
  const noExt = p.replace(/\.(md|markdown|mdx)$/i, "").replace(/^docs\//i, "");
  return slugify(noExt.replace(/\/(readme|index)$/i, ""));
}

const syncing = new Set<string>();

export async function syncSource(ctx: Ctx, actor: Actor, id: string) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const s = requireSource(ctx, actor, id);
  if (syncing.has(s.id)) throw new HttpError(409, "busy", "this source is already syncing");
  syncing.add(s.id);
  try {
    const result = await doSync(ctx, actor, s);
    ctx.db.prepare("UPDATE sources SET last_sync_at=?, last_status=?, last_error=NULL WHERE id=?").run(now(), `${result.created} new, ${result.updated} updated, ${result.removed} removed`, s.id);
    return { ...result, source: view(raw(ctx, s.id)!) };
  } catch (e) {
    ctx.db.prepare("UPDATE sources SET last_sync_at=?, last_status='error', last_error=? WHERE id=?").run(now(), (e as Error).message, s.id);
    throw e;
  } finally {
    syncing.delete(s.id);
  }
}

async function doSync(ctx: Ctx, actor: Actor, s: SourceRow) {
  const { nb } = requireNotebook(ctx, actor, s.notebook_id, "write");
  const c = client(ctx, s);
  const info = s.site ? await c.info() : null;
  const ref = s.ref || info?.defaultBranch || (await c.defaultBranch());
  const tree = await c.tree(ref);
  const blobs = new Map(tree.map((e) => [e.path, e]));
  const globs = (JSON.parse(s.paths) as string[]).map(globToRegExp);
  const docs = tree.filter((e) => isMarkdownFile(e.path) && globs.some((g) => g.test(e.path)));
  const docSlug = new Map(docs.map((d) => [d.path, slugForPath(d.path)]));

  const known = new Map(
    (ctx.db.prepare("SELECT * FROM source_files WHERE source_id = ?").all(s.id) as { path: string; sha: string; note_id: string | null; attachment_id: string | null }[]).map((r) => [r.path, r]),
  );
  const upsertFile = ctx.db.prepare(
    "INSERT INTO source_files (source_id, path, sha, note_id, attachment_id) VALUES (?,?,?,?,?) ON CONFLICT(source_id, path) DO UPDATE SET sha=excluded.sha, note_id=excluded.note_id, attachment_id=excluded.attachment_id",
  );
  let created = 0, updated = 0, unchanged = 0, removed = 0, files = 0;

  // Images and files used by the docs are copied in as attachments (works for private repos too).
  const assetFor = async (repoPath: string, noteId: string | null): Promise<string | null> => {
    const entry = blobs.get(repoPath);
    if (!entry) return null;
    const prev = known.get(repoPath);
    if (prev?.attachment_id && prev.sha === entry.sha) {
      const still = ctx.db.prepare("SELECT 1 FROM attachments WHERE id = ?").get(prev.attachment_id);
      if (still) return `/api/attachments/${prev.attachment_id}`;
    }
    const r = await c.file(ref, repoPath);
    const att = await saveAttachment(ctx, actor, { noteId, filename: repoPath.split("/").pop()!, mime: mimeFor(repoPath), body: r.body });
    upsertFile.run(s.id, repoPath, entry.sha, null, att.id);
    known.set(repoPath, { path: repoPath, sha: entry.sha, note_id: null, attachment_id: att.id });
    files++;
    return att.url;
  };

  for (const doc of docs) {
    const prev = known.get(doc.path);
    const existing = prev?.note_id ? (ctx.db.prepare("SELECT id, deleted_at FROM notes WHERE id = ?").get(prev.note_id) as { id: string; deleted_at: string | null } | undefined) : undefined;
    if (existing && !existing.deleted_at && prev!.sha === doc.sha) { unchanged++; continue; }

    const text = await (await c.file(ref, doc.path)).text();
    const content = await rewriteLinks(text, async (target, isImage) => {
      const { file, hash } = resolveRelative(doc.path, target);
      if (isMarkdownFile(file) && docSlug.has(file)) return `/${nb.slug}/${docSlug.get(file)}${hash}`;
      // Images and downloads are copied in; source files link to the repo instead.
      if (blobs.has(file) && (isImage || DOWNLOADS.test(file))) return (await assetFor(file, existing?.id ?? null)) ?? null;
      return blobs.has(file) || isMarkdownFile(file) ? c.webUrl(ref, file) + hash : null;
    });
    const isReadme = /^readme\.(md|markdown)$/i.test(doc.path);
    // On a doc site the landing page carries the repo's name, so the README is the "Overview".
    const title = isReadme && s.site ? "Overview" : firstHeading(content) ?? prettyName(doc.path);

    let noteId: string;
    if (existing && !existing.deleted_at) {
      updateNote(ctx, actor, existing.id, { content, title }, "import");
      noteId = existing.id;
      updated++;
    } else {
      const slug = docSlug.get(doc.path)!;
      const clash = ctx.db.prepare("SELECT id FROM notes WHERE notebook_id = ? AND slug = ? AND deleted_at IS NULL").get(nb.id, slug) as { id: string } | undefined;
      if (clash) {
        updateNote(ctx, actor, clash.id, { content, title }, "import");
        noteId = clash.id;
        updated++;
      } else {
        noteId = createNote(ctx, actor, { notebookId: nb.id, content, title, slug, kind: "guide", pinned: isReadme && !s.site }, "import").id;
        created++;
      }
    }
    upsertFile.run(s.id, doc.path, doc.sha, noteId, null);
    // Attachments uploaded before the note existed belong to it now.
    ctx.db.prepare("UPDATE attachments SET note_id = ? WHERE note_id IS NULL AND owner_id = ? AND id IN (SELECT attachment_id FROM source_files WHERE source_id = ?)").run(noteId, actor.user.id, s.id);
  }

  // Docs deleted upstream (or no longer matched) go to the trash.
  const current = new Set(docs.map((d) => d.path));
  // A doc site also keeps its own pages: the landing page and one page per docs/ folder.
  const own = s.site ? await buildSite(ctx, actor, s, nb, docs.map((d) => d.path), info!, known, upsertFile) : new Set<string>();
  for (const [p, row] of known) {
    if (!row.note_id || current.has(p) || own.has(p)) continue;
    try { deleteNote(ctx, actor, row.note_id); removed++; } catch { /* already gone */ }
    ctx.db.prepare("DELETE FROM source_files WHERE source_id = ? AND path = ?").run(s.id, p);
  }

  return { ref, docs: docs.length, created, updated, unchanged, removed, files };
}

/** Background sync for sources with an interval. */
export function scheduleSourceSync(ctx: Ctx, getActor: (userId: string) => Actor | null) {
  const tick = async () => {
    const due = ctx.db
      .prepare(
        `SELECT * FROM sources WHERE interval_hours > 0 AND (last_sync_at IS NULL OR
           julianday('now') - julianday(last_sync_at) >= interval_hours / 24.0 OR
           (last_status = 'error' AND julianday('now') - julianday(last_sync_at) >= 1 / 24.0))
         ORDER BY last_sync_at IS NOT NULL, last_sync_at`,
      )
      .all() as SourceRow[];
    for (const s of due) {
      const actor = getActor(s.owner_id);
      if (!actor) continue;
      await syncSource(ctx, actor, s.id).catch((e) => console.error(`[racky] sync ${s.repo} failed:`, (e as Error).message));
    }
  };
  const t = setInterval(() => void tick(), 10 * 60_000);
  t.unref();
  setTimeout(() => void tick(), 30_000).unref();
  return t;
}
