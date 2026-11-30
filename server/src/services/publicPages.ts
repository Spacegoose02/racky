import type { Ctx } from "./context.js";
import { notFound } from "../util.js";
import { notebookView, type NotebookRow } from "./notebooks.js";
import { noteView, type NoteRow } from "./notes.js";
import { publicSiteInfo } from "./sites.js";

/**
 * Anonymous read access for public pages such as notes.sgiu.net/<notebook>/<note>.
 * A public notebook shows every note not marked private.
 * A note marked public is reachable even inside a private notebook.
 */
function nbBySlug(ctx: Ctx, slug: string) {
  return ctx.db.prepare("SELECT * FROM notebooks WHERE slug = ? AND deleted_at IS NULL").get(slug) as NotebookRow | undefined;
}

export function publicNotebook(ctx: Ctx, slug: string) {
  const nb = nbBySlug(ctx, slug);
  if (!nb || nb.visibility !== "public") throw notFound("page");
  const notes = ctx.db
    .prepare(
      `SELECT * FROM notes WHERE notebook_id = ? AND deleted_at IS NULL AND visibility != 'private'
       ORDER BY pinned DESC, COALESCE(position, 1e15), title COLLATE NOCASE`,
    )
    .all(nb.id) as NoteRow[];
  const { ownerId: _o, seq: _s, deletedAt: _d, ...pub } = notebookView(nb);
  return { notebook: pub, notes: notes.map((n) => publicNote(ctx, n, false)), ...publicSiteInfo(ctx, nb.id) };
}

export function publicNoteBySlug(ctx: Ctx, nbSlug: string, noteSlug: string) {
  const nb = nbBySlug(ctx, nbSlug);
  if (!nb) throw notFound("page");
  const n = ctx.db
    .prepare("SELECT * FROM notes WHERE notebook_id = ? AND (slug = ? OR id = ?) AND deleted_at IS NULL")
    .get(nb.id, noteSlug, noteSlug) as NoteRow | undefined;
  if (!n || !isPublic(nb, n)) throw notFound("page");
  // A page marked public inside a private notebook gets the site's look but no version list.
  const { site } = publicSiteInfo(ctx, nb.id);
  return { notebook: { slug: nb.slug, title: nb.title }, note: publicNote(ctx, n, true), site };
}

export function isPublic(nb: Pick<NotebookRow, "visibility">, n: Pick<NoteRow, "visibility" | "deleted_at">) {
  if (n.deleted_at) return false;
  if (n.visibility === "public") return true;
  return nb.visibility === "public" && n.visibility === "inherit";
}

function publicNote(ctx: Ctx, n: NoteRow, withContent: boolean) {
  const v = noteView(ctx, n, { content: withContent });
  const { authorId: _a, updatedBy: _u, seq: _s, deletedAt: _d, notebookId: _nb, ...rest } = v;
  return rest;
}
