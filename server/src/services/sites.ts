import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { isIP } from "node:net";
import { HttpError, badRequest, forbidden, newId, notFound, now } from "../util.js";
import { requireNotebook, roleFor, type NotebookRow } from "./notebooks.js";
import type { NoteRow } from "./notes.js";
import { describe, isPublic } from "./publicPages.js";

/**
 * Doc sites: a public notebook can look like a documentation site with its own title, logo, theme,
 * custom domain and footer, and can publish frozen versions ("v1.2") that stay readable while the
 * live pages keep changing.
 */

export const SITE_THEMES = ["visitor", "forest", "paper", "dark", "nuclear", "storms", "tropical", "laser"] as const;

interface SiteRow {
  notebook_id: string;
  title: string | null;
  logo: string | null;
  theme: string | null;
  domain: string | null;
  home_note_id: string | null;
  footer: string | null;
  updated_at: string;
}
interface VersionRow {
  id: string;
  notebook_id: string;
  label: string;
  notes: string;
  created_by: string | null;
  created_at: string;
}
interface PageRow {
  version_id: string;
  note_id: string;
  slug: string;
  title: string;
  content: string;
  parent_id: string | null;
  position: number | null;
  pinned: number;
  updated_at: string;
}

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

export const SiteUpdate = z.object({
  title: z.string().trim().max(120).nullable().optional(),
  logo: z.string().trim().max(16).nullable().optional(),
  theme: z.enum(SITE_THEMES).nullable().optional(),
  domain: z.string().trim().toLowerCase().max(253).nullable().optional(),
  homeNoteId: z.string().nullable().optional(),
  footer: z.string().max(2000).nullable().optional(),
});
export const VersionCreate = z.object({
  label: z.string().trim().regex(LABEL, "use letters, numbers, dots, dashes or underscores (max 40)"),
  notes: z.string().max(5000).optional(),
});

const siteRow = (ctx: Ctx, nbId: string) =>
  ctx.db.prepare("SELECT * FROM notebook_sites WHERE notebook_id = ?").get(nbId) as SiteRow | undefined;

export function siteView(r: SiteRow | undefined) {
  return {
    title: r?.title ?? null,
    logo: r?.logo ?? null,
    theme: (r?.theme ?? "visitor") as (typeof SITE_THEMES)[number],
    domain: r?.domain ?? null,
    homeNoteId: r?.home_note_id ?? null,
    footer: r?.footer ?? null,
  };
}

const versionView = (v: VersionRow & { pages?: number }) => ({
  id: v.id,
  label: v.label,
  notes: v.notes,
  createdAt: v.created_at,
  ...(v.pages !== undefined ? { pages: v.pages } : {}),
});

function listVersionRows(ctx: Ctx, nbId: string) {
  return ctx.db
    .prepare(
      `SELECT v.*, (SELECT COUNT(*) FROM site_version_pages p WHERE p.version_id = v.id) AS pages
       FROM site_versions v WHERE v.notebook_id = ? ORDER BY v.created_at DESC, v.rowid DESC`,
    )
    .all(nbId) as (VersionRow & { pages: number })[];
}

// ---- Signed-in management ----

export function getSite(ctx: Ctx, actor: Actor, nbRef: string) {
  const { nb } = requireNotebook(ctx, actor, nbRef, "read");
  return { site: siteView(siteRow(ctx, nb.id)), versions: listVersionRows(ctx, nb.id).map(versionView) };
}

/** `ownHosts`: the Host (and X-Forwarded-Host) the request came in on, which a site can't take over. */
export function updateSite(ctx: Ctx, actor: Actor, nbRef: string, patch: z.infer<typeof SiteUpdate>, ownHosts: (string | undefined)[] = []) {
  const { nb } = requireNotebook(ctx, actor, nbRef, "owner");
  const cur = siteView(siteRow(ctx, nb.id));
  const next = { ...cur };
  if (patch.title !== undefined) next.title = patch.title || null;
  if (patch.logo !== undefined) next.logo = patch.logo || null;
  if (patch.theme !== undefined) next.theme = patch.theme ?? "visitor";
  if (patch.footer !== undefined) next.footer = patch.footer || null;
  if (patch.domain !== undefined) {
    const d = patch.domain ? patch.domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "") : null;
    // A domain takes over every request for that host, so only admins can set or change one (owners may remove it).
    if (d && d !== cur.domain && (!actor.user.is_admin || actor.scope === "read")) throw forbidden("only an admin can set a site's domain");
    if (d && (isIP(d.replace(/^\[|\]$/g, "")) || /^localhost$|\.localhost$/.test(d)))
      throw badRequest("use a domain name, not an IP address or localhost");
    if (d && !DOMAIN.test(d)) throw badRequest("domain should look like docs.example.com");
    const own = [ctx.config.publicUrl && new URL(ctx.config.publicUrl).hostname, ...ownHosts.map((h) => h?.trim().replace(/:\d+$/, ""))];
    if (d && own.some((h) => h && h.toLowerCase().replace(/\.$/, "") === d))
      throw badRequest("that is Racky's own address; pick a separate one for the site");
    if (d) {
      const taken = ctx.db.prepare("SELECT notebook_id FROM notebook_sites WHERE domain = ? AND notebook_id != ?").get(d, nb.id);
      if (taken) throw new HttpError(409, "conflict", "another notebook already uses that domain");
    }
    next.domain = d;
  }
  if (patch.homeNoteId !== undefined) {
    if (patch.homeNoteId) {
      const n = ctx.db.prepare("SELECT id FROM notes WHERE id = ? AND notebook_id = ? AND deleted_at IS NULL").get(patch.homeNoteId, nb.id);
      if (!n) throw badRequest("home page must be a note in this notebook");
    }
    next.homeNoteId = patch.homeNoteId || null;
  }
  ctx.db
    .prepare(
      `INSERT INTO notebook_sites (notebook_id, title, logo, theme, domain, home_note_id, footer, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(notebook_id) DO UPDATE SET title = excluded.title, logo = excluded.logo, theme = excluded.theme,
         domain = excluded.domain, home_note_id = excluded.home_note_id, footer = excluded.footer, updated_at = excluded.updated_at`,
    )
    .run(nb.id, next.title, next.logo, next.theme === "visitor" ? null : next.theme, next.domain, next.homeNoteId, next.footer, now());
  return getSite(ctx, actor, nb.id);
}

/** Freeze the notebook's public pages as they are now under a label such as "v1.0". */
export function publishVersion(ctx: Ctx, actor: Actor, nbRef: string, input: z.infer<typeof VersionCreate>) {
  const { nb } = requireNotebook(ctx, actor, nbRef, "write");
  if (ctx.db.prepare("SELECT 1 FROM site_versions WHERE notebook_id = ? AND label = ?").get(nb.id, input.label))
    throw new HttpError(409, "conflict", `version ${input.label} already exists`);
  if (/^(latest|current)$/i.test(input.label)) throw badRequest(`"${input.label}" is reserved for the live pages`);
  const notes = (
    ctx.db.prepare("SELECT * FROM notes WHERE notebook_id = ? AND deleted_at IS NULL").all(nb.id) as NoteRow[]
  ).filter((n) => isPublic(nb, n));
  if (!notes.length) throw badRequest("this notebook has no public pages to publish");
  const id = newId();
  const ids = new Set(notes.map((n) => n.id));
  ctx.db.transaction(() => {
    ctx.db
      .prepare("INSERT INTO site_versions (id, notebook_id, label, notes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, nb.id, input.label, input.notes ?? "", actor.user.id, now());
    const ins = ctx.db.prepare(
      `INSERT INTO site_version_pages (version_id, note_id, slug, title, content, parent_id, position, pinned, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const n of notes)
      ins.run(id, n.id, n.slug, n.title, n.content, n.parent_id && ids.has(n.parent_id) ? n.parent_id : null, n.position, n.pinned, n.updated_at);
  })();
  return versionView({ ...(ctx.db.prepare("SELECT * FROM site_versions WHERE id = ?").get(id) as VersionRow), pages: notes.length });
}

export function deleteVersion(ctx: Ctx, actor: Actor, nbRef: string, label: string) {
  const { nb } = requireNotebook(ctx, actor, nbRef, "owner");
  const r = ctx.db.prepare("DELETE FROM site_versions WHERE notebook_id = ? AND label = ?").run(nb.id, label);
  if (!r.changes) throw notFound("version");
}

// ---- Anonymous reads ----

function publicNb(ctx: Ctx, slug: string, actor?: Actor | null) {
  const nb = ctx.db.prepare("SELECT * FROM notebooks WHERE slug = ? AND deleted_at IS NULL").get(slug) as NotebookRow | undefined;
  // Signed-in readers can preview a private notebook's site.
  if (!nb || (nb.visibility !== "public" && !(actor && roleFor(ctx, actor, nb)))) throw notFound("page");
  return nb;
}

/** Site look and version list, added to the public notebook response. */
export function publicSiteInfo(ctx: Ctx, nbId: string) {
  const s = siteView(siteRow(ctx, nbId));
  const { domain: _d, ...site } = s;
  const versions = listVersionRows(ctx, nbId).map((v) => ({ label: v.label, createdAt: v.created_at, notes: v.notes }));
  return { site, versions };
}

function versionFor(ctx: Ctx, nbId: string, label: string) {
  const v = ctx.db.prepare("SELECT * FROM site_versions WHERE notebook_id = ? AND label = ?").get(nbId, label) as VersionRow | undefined;
  if (!v) throw notFound("version");
  return v;
}

const pageView = (p: PageRow, withContent: boolean) => ({
  id: p.note_id,
  slug: p.slug,
  title: p.title,
  ...(withContent ? { content: p.content } : { excerpt: p.content.slice(0, 280) }),
  description: describe(p.content, p.title),
  tags: [] as string[],
  pinned: !!p.pinned,
  kind: "note",
  visibility: "public",
  parentId: p.parent_id,
  position: p.position,
  updatedAt: p.updated_at,
});

export function publicVersion(ctx: Ctx, nbSlug: string, label: string) {
  const nb = publicNb(ctx, nbSlug);
  const v = versionFor(ctx, nb.id, label);
  const pages = ctx.db
    .prepare(
      `SELECT * FROM site_version_pages WHERE version_id = ?
       ORDER BY pinned DESC, COALESCE(position, 1e15), title COLLATE NOCASE`,
    )
    .all(v.id) as PageRow[];
  return {
    notebook: { id: nb.id, slug: nb.slug, title: nb.title, description: nb.description, visibility: nb.visibility, createdAt: nb.created_at, updatedAt: nb.updated_at },
    notes: pages.map((p) => pageView(p, false)),
    version: versionView(v),
    ...publicSiteInfo(ctx, nb.id),
  };
}

export function publicVersionNote(ctx: Ctx, nbSlug: string, label: string, noteSlug: string) {
  const nb = publicNb(ctx, nbSlug);
  const v = versionFor(ctx, nb.id, label);
  const p = ctx.db
    .prepare("SELECT * FROM site_version_pages WHERE version_id = ? AND (slug = ? OR note_id = ?)")
    .get(v.id, noteSlug, noteSlug) as PageRow | undefined;
  if (!p) throw notFound("page");
  return { notebook: { slug: nb.slug, title: nb.title }, note: pageView(p, true), version: versionView(v) };
}

/** Search a public site (live pages, or one version). Plain word match, so it works without the FTS index. */
export function siteSearch(ctx: Ctx, nbSlug: string, q: string, label?: string, actor?: Actor | null) {
  const nb = publicNb(ctx, nbSlug, actor);
  const preview = nb.visibility !== "public";
  const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return { results: [] };
  let rows: { slug: string; title: string; content: string }[];
  if (label) {
    const v = versionFor(ctx, nb.id, label);
    rows = ctx.db.prepare("SELECT slug, title, content FROM site_version_pages WHERE version_id = ?").all(v.id) as typeof rows;
  } else {
    rows = (ctx.db.prepare("SELECT * FROM notes WHERE notebook_id = ? AND deleted_at IS NULL").all(nb.id) as NoteRow[]).filter((n) =>
      preview || isPublic(nb, n),
    );
  }
  const scored = rows
    .map((r) => {
      const t = r.title.toLowerCase();
      const b = r.content.toLowerCase();
      if (!words.every((w) => t.includes(w) || b.includes(w))) return null;
      const score = words.reduce((s, w) => s + (t.includes(w) ? 10 : 0) + Math.min(5, b.split(w).length - 1), 0);
      const at = Math.max(0, b.indexOf(words[0]!) - 60);
      const snippet = (at ? "…" : "") + r.content.slice(at, at + 180).replace(/[#>*_`[\]]/g, "").replace(/\s+/g, " ").trim();
      return { slug: r.slug, title: r.title, snippet, score };
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, 20);
  return { results: scored.map(({ score: _s, ...r }) => r) };
}

/** Which public notebook a custom domain serves, if any. */
export function siteForHost(ctx: Ctx, host: string | undefined): string | null {
  if (!host) return null;
  const h = host.toLowerCase().replace(/:\d+$/, "");
  const r = ctx.db
    .prepare(
      `SELECT n.slug FROM notebook_sites s JOIN notebooks n ON n.id = s.notebook_id
       WHERE s.domain = ? AND n.deleted_at IS NULL AND n.visibility = 'public'`,
    )
    .get(h) as { slug: string } | undefined;
  return r?.slug ?? null;
}

