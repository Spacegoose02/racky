import type { Actor, Ctx } from "./context.js";
import { roleFor } from "./notebooks.js";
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

/** Signed-in readers can look at a private notebook as its site would look ("View as site"). */
const canPreview = (ctx: Ctx, actor: Actor | null | undefined, nb: NotebookRow) => !!actor && !!roleFor(ctx, actor, nb);

export function publicNotebook(ctx: Ctx, slug: string, actor?: Actor | null) {
  const nb = nbBySlug(ctx, slug);
  if (!nb) throw notFound("page");
  const preview = nb.visibility !== "public";
  if (preview && !canPreview(ctx, actor, nb)) throw notFound("page");
  const notes = ctx.db
    .prepare(
      `SELECT * FROM notes WHERE notebook_id = ? AND deleted_at IS NULL AND (? OR visibility != 'private')
       ORDER BY pinned DESC, COALESCE(position, 1e15), title COLLATE NOCASE`,
    )
    .all(nb.id, preview ? 1 : 0) as NoteRow[];
  const { ownerId: _o, seq: _s, deletedAt: _d, ...pub } = notebookView(nb);
  return { notebook: pub, notes: notes.map((n) => publicNote(ctx, n, false)), ...publicSiteInfo(ctx, nb.id), ...(preview ? { preview: true } : {}) };
}

export function publicNoteBySlug(ctx: Ctx, nbSlug: string, noteSlug: string, actor?: Actor | null) {
  const nb = nbBySlug(ctx, nbSlug);
  if (!nb) throw notFound("page");
  const n = ctx.db
    .prepare("SELECT * FROM notes WHERE notebook_id = ? AND (slug = ? OR id = ?) AND deleted_at IS NULL")
    .get(nb.id, noteSlug, noteSlug) as NoteRow | undefined;
  if (!n || n.deleted_at || (!isPublic(nb, n) && !canPreview(ctx, actor, nb))) throw notFound("page");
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
  return { ...rest, description: describe(n.content, n.title) };
}

/**
 * One line about a page, for cards on a doc site's landing page: its `description:` property,
 * else the first sentence of its text.
 */
export function describe(content: string, title = ""): string {
  if (content.startsWith("racky-e2e:")) return "";
  const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const prop = fm?.[1]?.match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "");
  if (prop) return prop.slice(0, 160);
  let body = fm ? content.slice(fm[0].length) : content;
  body = body.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, " ");
  for (const para of body.split(/\n\s*\n/)) {
    const p = para.trim();
    if (!p || /^(#|!\[|<|\||>\s*\[!|---|\[!\[)/.test(p)) continue;
    if (/^[-*+]\s|^\d+[.)]\s/.test(p)) continue;
    const text = p
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, a: string, b?: string) => (b ?? a.split("/").pop()!).trim())
      .replace(/<[^>]+>/g, "")
      .replace(/[*_`~]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text || text.toLowerCase() === title.toLowerCase()) continue;
    const sentence = text.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? text;
    return sentence.length > 160 ? sentence.slice(0, 157).replace(/\s+\S*$/, "") + "…" : sentence;
  }
  return "";
}
