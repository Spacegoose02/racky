import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { READABLE_NOTE_SQL, READABLE_NOTEBOOKS_SQL, readableBinds, readableNoteBinds, requireNotebook } from "./notebooks.js";
import { noteView, type NoteRow, type NoteView } from "./notes.js";
import { badRequest, forbidden, newId, notFound, now, slugify } from "../util.js";

/**
 * Smart search. Free words are matched with full-text search (prefix match, every word must
 * appear); "quoted phrases" must appear as written; -word leaves out notes with that word.
 * Filters narrow it down:
 *
 *   #tag  tag:x  -#tag      notebook:slug (nb:)   kind:note|memo|guide   title:word
 *   is:pinned is:shared is:mine is:public           in:trash
 *   status=done -status=done priority!=low due=  (properties from front matter)
 *   has:attachment has:image has:link has:backlinks has:task has:open-task has:children
 *   after:2026-01-01  before:2026-02-01  updated:7d (also 2w, 3m, 1y, today, yesterday)
 *   created:30d   sort:updated|created|title|relevance
 */
export interface ParsedQuery {
  words: string[];
  phrases: string[];
  exclude: string[];
  tags: string[];
  notTags: string[];
  notebooks: string[];
  kinds: string[];
  titles: string[];
  is: string[];
  has: string[];
  props: { key: string; value: string; neg: boolean }[];
  notHas: string[];
  after?: string;
  before?: string;
  createdAfter?: string;
  trash: boolean;
  sort?: "updated" | "created" | "title" | "relevance";
  /** Things in the query that were not understood, so the UI can say so. */
  unknown: string[];
}

const IS = new Set(["pinned", "shared", "mine", "public"]);
const HAS = new Set(["attachment", "file", "image", "link", "links", "backlinks", "task", "tasks", "open-task", "todo", "children"]);
const HAS_ALIAS: Record<string, string> = { file: "attachment", links: "link", tasks: "task", todo: "open-task" };

/** "2026-01-31", "today", "yesterday", "7d", "2w", "3m", "1y" → ISO time. */
export function parseWhen(v: string, ref = new Date()): string | null {
  const s = v.toLowerCase();
  const day = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (s === "today") return day(ref).toISOString();
  if (s === "yesterday") return new Date(day(ref).getTime() - 86_400_000).toISOString();
  const rel = s.match(/^(\d{1,4})([dwmy])$/);
  if (rel) {
    const n = Number(rel[1]);
    const d = new Date(ref);
    if (rel[2] === "d") d.setUTCDate(d.getUTCDate() - n);
    if (rel[2] === "w") d.setUTCDate(d.getUTCDate() - n * 7);
    if (rel[2] === "m") d.setUTCMonth(d.getUTCMonth() - n);
    if (rel[2] === "y") d.setUTCFullYear(d.getUTCFullYear() - n);
    return d.toISOString();
  }
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(s)) {
    const d = new Date(s.length === 7 ? `${s}-01T00:00:00Z` : `${s}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

export function parseQuery(q: string): ParsedQuery {
  const p: ParsedQuery = {
    words: [], phrases: [], exclude: [], tags: [], notTags: [], notebooks: [], kinds: [], titles: [],
    is: [], has: [], notHas: [], trash: false, unknown: [], props: [],
  };
  const re = /(-?)(?:([a-z]+):)?(?:"([^"]*)"|(\S+))/gi;
  for (const m of q.matchAll(re)) {
    const neg = m[1] === "-";
    const key = m[2]?.toLowerCase();
    const raw = m[3] ?? m[4] ?? "";
    const quoted = m[3] !== undefined;
    if (!raw) continue;
    const pm = !key && !quoted ? raw.match(/^([a-z][a-z0-9_-]{0,39})(!?=)(.*)$/i) : null;
    if (pm) {
      // Database properties from front matter: status=done, -status=done, priority!=low, due= (has any value)
      const v = pm[3]!.replace(/^"(.*)"$/, "$1");
      p.props.push({ key: pm[1]!.toLowerCase(), value: v, neg: neg !== (pm[2] === "!=") });
      continue;
    }
    if (!key) {
      if (!quoted && raw.startsWith("#") && raw.length > 1) {
        (neg ? p.notTags : p.tags).push(raw.slice(1).toLowerCase());
      } else if (neg) {
        p.exclude.push(...words(raw));
      } else if (quoted) {
        const w = words(raw);
        if (w.length > 1) p.phrases.push(w.join(" "));
        else p.words.push(...w);
      } else {
        p.words.push(...words(raw));
      }
      continue;
    }
    const v = raw.toLowerCase();
    switch (key) {
      case "tag": (neg ? p.notTags : p.tags).push(v.replace(/^#/, "")); break;
      case "notebook": case "nb": p.notebooks.push(raw); break;
      case "kind": case "type": p.kinds.push(v); break;
      case "title": p.titles.push(raw); break;
      case "is": if (IS.has(v)) p.is.push(v); else p.unknown.push(m[0]); break;
      case "has": if (HAS.has(v)) (neg ? p.notHas : p.has).push(HAS_ALIAS[v] ?? v); else p.unknown.push(m[0]); break;
      case "in": if (v === "trash") p.trash = true; else p.unknown.push(m[0]); break;
      case "after": case "since": case "updated": { const t = parseWhen(v); if (t) p.after = t; else p.unknown.push(m[0]); break; }
      case "before": case "until": { const t = parseWhen(v); if (t) p.before = t; else p.unknown.push(m[0]); break; }
      case "created": { const t = parseWhen(v); if (t) p.createdAfter = t; else p.unknown.push(m[0]); break; }
      case "sort": if (["updated", "created", "title", "relevance"].includes(v)) p.sort = v as ParsedQuery["sort"]; else p.unknown.push(m[0]); break;
      default: p.words.push(...words(m[0])); // "http:" and the like are just words
    }
  }
  return p;
}

const words = (s: string) => s.match(/[\p{L}\p{N}_]+/gu) ?? [];

/** True when the query does more than plain words (so the UI can show it as a smart filter). */
export const hasFilters = (p: ParsedQuery) =>
  !!(p.tags.length || p.notTags.length || p.notebooks.length || p.kinds.length || p.titles.length || p.is.length ||
    p.has.length || p.notHas.length || p.props.length || p.after || p.before || p.createdAfter || p.trash || p.sort || p.exclude.length || p.phrases.length);

const likeEsc = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

const HAS_SQL: Record<string, string> = {
  attachment: "EXISTS (SELECT 1 FROM attachments a WHERE a.note_id = n.id)",
  image: "EXISTS (SELECT 1 FROM attachments a WHERE a.note_id = n.id AND a.mime LIKE 'image/%')",
  link: "EXISTS (SELECT 1 FROM note_links l WHERE l.from_id = n.id)",
  backlinks: "EXISTS (SELECT 1 FROM note_links l WHERE l.to_id = n.id)",
  task: "(n.content LIKE '%- [ ]%' OR n.content LIKE '%- [x]%' OR n.content LIKE '%- [X]%' OR n.content LIKE '%* [ ]%')",
  "open-task": "(n.content LIKE '%- [ ]%' OR n.content LIKE '%* [ ]%')",
  children: "EXISTS (SELECT 1 FROM notes c WHERE c.parent_id = n.id AND c.deleted_at IS NULL)",
};

export function smartSearch(ctx: Ctx, actor: Actor, q: string, opts: { notebookId?: string; limit?: number } = {}) {
  const p = parseQuery(q);
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 200);
  const where: string[] = [READABLE_NOTE_SQL()];
  const binds: unknown[] = [...readableNoteBinds(actor)];
  where.push(p.trash ? "n.deleted_at IS NOT NULL" : "n.deleted_at IS NULL");
  // The server can't read encrypted notebooks, so it can't search them (the browser can, see web/src/crypto.ts).
  where.push("n.notebook_id NOT IN (SELECT id FROM notebooks WHERE encryption IS NOT NULL)");

  const nbIds = [...(opts.notebookId ? [opts.notebookId] : []), ...p.notebooks].map((ref) => findNotebook(ctx, actor, ref));
  for (const id of nbIds) { where.push("n.notebook_id = ?"); binds.push(id); }
  for (const t of p.tags) {
    where.push("n.id IN (SELECT note_id FROM note_tags WHERE tag = ? OR tag LIKE ? ESCAPE '\\')");
    binds.push(t, likeEsc(t) + "/%");
  }
  for (const t of p.notTags) {
    where.push("n.id NOT IN (SELECT note_id FROM note_tags WHERE tag = ? OR tag LIKE ? ESCAPE '\\')");
    binds.push(t, likeEsc(t) + "/%");
  }
  if (p.kinds.length) { where.push(`n.kind IN (${p.kinds.map(() => "?").join(",")})`); binds.push(...p.kinds); }
  for (const t of p.titles) { where.push("n.title LIKE ? ESCAPE '\\'"); binds.push(`%${likeEsc(t)}%`); }
  for (const i of p.is) {
    if (i === "pinned") where.push("n.pinned = 1");
    if (i === "mine") { where.push("n.author_id = ?"); binds.push(actor.user.id); }
    if (i === "public") where.push("(n.visibility = 'public' OR (n.visibility = 'inherit' AND n.notebook_id IN (SELECT id FROM notebooks WHERE visibility = 'public')))");
    if (i === "shared") {
      where.push("(n.notebook_id NOT IN (SELECT id FROM notebooks WHERE owner_id = ?) OR n.id IN (SELECT note_id FROM note_shares) OR n.notebook_id IN (SELECT notebook_id FROM notebook_members))");
      binds.push(actor.user.id);
    }
  }
  for (const pr of p.props) {
    const sub = pr.value
      ? "n.id IN (SELECT note_id FROM note_props WHERE key = ? AND value = ? COLLATE NOCASE)"
      : "n.id IN (SELECT note_id FROM note_props WHERE key = ?)";
    where.push(pr.neg ? `NOT ${sub}` : sub);
    binds.push(pr.key, ...(pr.value ? [pr.value] : []));
  }
  for (const h of p.has) where.push(HAS_SQL[h]!);
  for (const h of p.notHas) where.push(`NOT ${HAS_SQL[h]!}`);
  if (p.after) { where.push("n.updated_at >= ?"); binds.push(p.after); }
  if (p.before) { where.push("n.updated_at < ?"); binds.push(p.before); }
  if (p.createdAfter) { where.push("n.created_at >= ?"); binds.push(p.createdAfter); }

  const match = [...p.words.slice(0, 20).map((w) => `"${w}"*`), ...p.phrases.slice(0, 5).map((ph) => `"${ph}"`)].join(" ");
  if (p.exclude.length) {
    where.push("n.rowid NOT IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?)");
    binds.push(p.exclude.slice(0, 10).map((w) => `"${w}"*`).join(" OR "));
  }
  if (!match && !hasFilters(p)) return { results: [], query: p };

  const order =
    p.sort === "created" ? "n.created_at DESC" :
    p.sort === "title" ? "n.title COLLATE NOCASE" :
    p.sort === "updated" || !match ? "n.pinned DESC, n.updated_at DESC" : "rank";
  const rows = match
    ? (ctx.db
        .prepare(
          `SELECT n.*, snippet(notes_fts, 1, '<mark>', '</mark>', '…', 16) AS snippet, bm25(notes_fts, 5.0, 1.0) AS rank
           FROM notes_fts JOIN notes n ON n.rowid = notes_fts.rowid
           WHERE notes_fts MATCH ? AND ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`,
        )
        .all(match, ...binds, limit) as (NoteRow & { snippet: string })[])
    : (ctx.db.prepare(`SELECT n.* FROM notes n WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`).all(...binds, limit) as NoteRow[]);
  const results = rows.map((r): NoteView & { snippet?: string; file?: { id: string; filename: string } } => {
    const snippet = (r as { snippet?: string }).snippet;
    return snippet === undefined ? noteView(ctx, r, { content: false }) : { ...noteView(ctx, r, { content: false }), snippet };
  });
  // Words found inside attached files (PDFs, Office files, OCR'd pictures) count too.
  if (match && results.length < limit && !p.trash) {
    const seen = new Set(results.map((r) => r.id));
    const fileRows = ctx.db
      .prepare(
        `SELECT n.*, a.id AS file_id, a.filename AS file_name,
           snippet(attachment_fts, 2, '<mark>', '</mark>', '…', 16) AS snippet, bm25(attachment_fts, 3.0, 1.0) AS rank
         FROM attachment_fts JOIN attachments a ON a.id = attachment_fts.attachment_id JOIN notes n ON n.id = a.note_id
         WHERE attachment_fts MATCH ? AND ${where.join(" AND ")} ORDER BY rank LIMIT ?`,
      )
      .all(match, ...binds, limit * 2) as (NoteRow & { file_id: string; file_name: string; snippet: string })[];
    for (const r of fileRows) {
      if (seen.has(r.id) || results.length >= limit) continue;
      seen.add(r.id);
      const esc = r.file_name.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
      results.push({ ...noteView(ctx, r, { content: false }), snippet: `📎 ${esc}: ${r.snippet}`, file: { id: r.file_id, filename: r.file_name } });
    }
  }
  return { results, query: p };
}

/** A notebook by id, slug or (case-insensitive) title, among the ones this person can read. */
function findNotebook(ctx: Ctx, actor: Actor, ref: string): string {
  try {
    return requireNotebook(ctx, actor, ref, "read").nb.id;
  } catch {
    const row = ctx.db
      .prepare(`SELECT id FROM notebooks WHERE id IN (${READABLE_NOTEBOOKS_SQL}) AND (slug = ? OR title = ? COLLATE NOCASE)`)
      .get(...readableBinds(actor), slugify(ref), ref) as { id: string } | undefined;
    if (!row) throw badRequest(`no notebook called "${ref}"`);
    return row.id;
  }
}

// ---- Saved searches ----

interface SavedRow { id: string; user_id: string; name: string; query: string; position: number | null; created_at: string }
const savedView = (r: SavedRow) => ({ id: r.id, name: r.name, query: r.query, position: r.position, createdAt: r.created_at });

export const SavedSearchInput = z.object({
  name: z.string().trim().min(1).max(100),
  query: z.string().trim().min(1).max(1000),
  position: z.number().finite().nullable().optional(),
});
export const SavedSearchUpdate = SavedSearchInput.partial();

export function listSaved(ctx: Ctx, actor: Actor) {
  const rows = ctx.db
    .prepare("SELECT * FROM saved_searches WHERE user_id = ? ORDER BY COALESCE(position, 1e15), name COLLATE NOCASE")
    .all(actor.user.id) as SavedRow[];
  return rows.map(savedView);
}

export function createSaved(ctx: Ctx, actor: Actor, input: z.infer<typeof SavedSearchInput>) {
  readOnlyCheck(actor);
  const id = newId();
  ctx.db
    .prepare("INSERT INTO saved_searches (id, user_id, name, query, position, created_at) VALUES (?,?,?,?,?,?)")
    .run(id, actor.user.id, input.name, input.query, input.position ?? null, now());
  return savedView(getSaved(ctx, actor, id));
}

function getSaved(ctx: Ctx, actor: Actor, id: string) {
  const row = ctx.db.prepare("SELECT * FROM saved_searches WHERE id = ? AND user_id = ?").get(id, actor.user.id) as SavedRow | undefined;
  if (!row) throw notFound("saved search");
  return row;
}

export function updateSaved(ctx: Ctx, actor: Actor, id: string, patch: z.infer<typeof SavedSearchUpdate>) {
  readOnlyCheck(actor);
  const row = getSaved(ctx, actor, id);
  ctx.db
    .prepare("UPDATE saved_searches SET name = ?, query = ?, position = ? WHERE id = ?")
    .run(patch.name ?? row.name, patch.query ?? row.query, patch.position === undefined ? row.position : patch.position, id);
  return savedView(getSaved(ctx, actor, id));
}

export function deleteSaved(ctx: Ctx, actor: Actor, id: string) {
  readOnlyCheck(actor);
  getSaved(ctx, actor, id);
  ctx.db.prepare("DELETE FROM saved_searches WHERE id = ?").run(id);
}

function readOnlyCheck(actor: Actor) {
  if (actor.scope === "read") throw forbidden("token is read-only");
}
