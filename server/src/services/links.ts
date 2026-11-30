import { indexProps } from "./database.js";
import type { Actor, Ctx } from "./context.js";
import { slugify } from "../util.js";
import { READABLE_NOTE_SQL, readableNoteBinds } from "./notebooks.js";
import { listTags } from "./notes.js";

/**
 * Knowledge base links. Two kinds:
 *  - [[Title]], [[Title|label]], [[Title#heading]]: stored by title and resolved when read,
 *    so a link can point at a note that doesn't exist yet and connects once it does.
 *  - Markdown links to /n/<id> (or a full Racky URL): stored by note id.
 */
const WIKI_RE = /\[\[([^[\]\n|#]+)(?:#[^[\]\n|]*)?(?:\|[^[\]\n]*)?\]\]/g;
const ID_RE = /\]\((?:[a-z]+:\/\/[^)\s]*?)?\/(?:#\/)?n\/([0-9a-f]{24})\b/g;

/** Strip fenced and inline code so examples in code blocks don't count as links. */
function prose(md: string): string {
  return md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "").replace(/`[^`\n]*`/g, "");
}

export function extractLinks(md: string) {
  const text = prose(md);
  const titles = new Map<string, string>();
  for (const m of text.matchAll(WIKI_RE)) {
    const t = m[1]!.trim().slice(0, 200);
    if (t) titles.set(t.toLowerCase(), t);
  }
  const ids = new Set<string>();
  for (const m of text.matchAll(ID_RE)) ids.add(m[1]!);
  return { titles: [...titles.values()], ids: [...ids] };
}

/** Recompute a note's outgoing links. Called with every content save. */
export function setLinks(ctx: Ctx, noteId: string, content: string) {
  const { titles, ids } = extractLinks(content);
  ctx.db.prepare("DELETE FROM note_links WHERE from_id = ?").run(noteId);
  ctx.db.prepare("DELETE FROM note_link_titles WHERE from_id = ?").run(noteId);
  const addId = ctx.db.prepare("INSERT OR IGNORE INTO note_links (from_id, to_id) SELECT ?, id FROM notes WHERE id = ? AND id != ?");
  for (const id of ids) addId.run(noteId, id, noteId);
  const addTitle = ctx.db.prepare("INSERT OR IGNORE INTO note_link_titles (from_id, title) VALUES (?, ?)");
  for (const t of titles) addTitle.run(noteId, t);
}

/** Index links for notes saved before links existed (runs once). */
/** Index front matter properties of notes written before database views existed (once). */
export function backfillProps(ctx: Ctx) {
  if (ctx.db.prepare("SELECT value FROM counters WHERE name = 'props_indexed'").get()) return;
  ctx.db.transaction(() => {
    const rows = ctx.db.prepare("SELECT id, content FROM notes WHERE content LIKE '---%'").all() as { id: string; content: string }[];
    for (const r of rows) indexProps(ctx, r.id, r.content);
    ctx.db.prepare("INSERT INTO counters (name, value) VALUES ('props_indexed', 1)").run();
  })();
}

export function backfillLinks(ctx: Ctx) {
  const done = ctx.db.prepare("SELECT value FROM counters WHERE name = 'links_indexed'").get();
  if (done) return;
  ctx.db.transaction(() => {
    const rows = ctx.db.prepare("SELECT id, content FROM notes WHERE deleted_at IS NULL").all() as { id: string; content: string }[];
    for (const r of rows) setLinks(ctx, r.id, r.content);
    ctx.db.prepare("INSERT INTO counters (name, value) VALUES ('links_indexed', 1)").run();
  })();
}

interface LinkRow { id: string; notebook_id: string; slug: string; title: string; kind: string; updated_at: string; excerpt?: string }
const linkView = (r: LinkRow) => ({ id: r.id, notebookId: r.notebook_id, slug: r.slug, title: r.title, kind: r.kind, updatedAt: r.updated_at });
const COLS = "n.id, n.notebook_id, n.slug, n.title, n.kind, n.updated_at";

/**
 * Find the note a [[wiki link]] means, among notes this person can read. Matches the title,
 * then the address (slug); "notebook/slug" picks a notebook. Same notebook as the linking note wins.
 */
export function resolveTitle(ctx: Ctx, actor: Actor, title: string, fromNotebookId?: string) {
  const t = title.trim();
  if (!t) return null;
  const nbScoped = t.match(/^([^/]+)\/(.+)$/);
  if (nbScoped) {
    const r = ctx.db
      .prepare(
        `SELECT ${COLS} FROM notes n JOIN notebooks b ON b.id = n.notebook_id
         WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()} AND (b.slug = ? OR b.id = ?) AND (n.slug = ? OR n.title = ? COLLATE NOCASE)
         ORDER BY n.updated_at DESC LIMIT 1`,
      )
      .get(...readableNoteBinds(actor), slugify(nbScoped[1]!), nbScoped[1]!, slugify(nbScoped[2]!), nbScoped[2]!.trim()) as LinkRow | undefined;
    if (r) return linkView(r);
  }
  const r = ctx.db
    .prepare(
      `SELECT ${COLS} FROM notes n
       WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()} AND (n.title = ? COLLATE NOCASE OR n.slug = ?)
       ORDER BY (n.title = ? COLLATE NOCASE) DESC, (n.notebook_id = ?) DESC, n.updated_at DESC LIMIT 1`,
    )
    .get(...readableNoteBinds(actor), t, slugify(t), t, fromNotebookId ?? "") as LinkRow | undefined;
  return r ? linkView(r) : null;
}

/** Outgoing links and backlinks of a note, limited to notes this person can read. */
export function noteLinks(ctx: Ctx, actor: Actor, note: { id: string; notebookId: string; title: string; slug: string }) {
  const titles = (ctx.db.prepare("SELECT title FROM note_link_titles WHERE from_id = ? ORDER BY title").all(note.id) as { title: string }[]).map((r) => r.title);
  const outgoing: { title: string; note: ReturnType<typeof linkView> | null }[] = [];
  const seen = new Set<string>();
  for (const t of titles) {
    const target = resolveTitle(ctx, actor, t, note.notebookId);
    if (target?.id === note.id) continue;
    if (target) {
      if (seen.has(target.id)) continue;
      seen.add(target.id);
    }
    outgoing.push({ title: t, note: target });
  }
  const direct = ctx.db
    .prepare(
      `SELECT ${COLS} FROM note_links l JOIN notes n ON n.id = l.to_id
       WHERE l.from_id = ? AND n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()} ORDER BY n.title`,
    )
    .all(note.id, ...readableNoteBinds(actor)) as LinkRow[];
  for (const r of direct) if (!seen.has(r.id)) { seen.add(r.id); outgoing.push({ title: r.title, note: linkView(r) }); }

  // Backlinks: notes linking here by id, or by a [[title]] that resolves to this note.
  const candidates = ctx.db
    .prepare(
      `SELECT ${COLS}, t.title AS via FROM notes n
       LEFT JOIN note_link_titles t ON t.from_id = n.id AND (t.title = ? COLLATE NOCASE OR t.title = ? OR t.title LIKE ?)
       WHERE n.deleted_at IS NULL AND n.id != ? AND ${READABLE_NOTE_SQL()}
         AND (n.id IN (SELECT from_id FROM note_links WHERE to_id = ?) OR t.title IS NOT NULL)
       ORDER BY n.updated_at DESC LIMIT 200`,
    )
    .all(note.title, note.slug, `%/${note.slug}`, note.id, ...readableNoteBinds(actor), note.id) as (LinkRow & { via: string | null })[];
  const backlinks = [];
  const back = new Set<string>();
  for (const r of candidates) {
    if (back.has(r.id)) continue;
    // A [[title]] shared by two notes points at the one it resolves to for that reader.
    if (r.via) {
      const byId = ctx.db.prepare("SELECT 1 FROM note_links WHERE from_id = ? AND to_id = ?").get(r.id, note.id);
      if (!byId && resolveTitle(ctx, actor, r.via, r.notebook_id)?.id !== note.id) continue;
    }
    back.add(r.id);
    backlinks.push(linkView(r));
  }
  return { outgoing, backlinks };
}

/** Knowledge base overview: every readable notebook with its notes, plus hubs and wanted pages. */
export function overview(ctx: Ctx, actor: Actor) {
  const binds = readableNoteBinds(actor);
  const notes = ctx.db
    .prepare(
      `SELECT ${COLS}, n.pinned FROM notes n
       WHERE n.deleted_at IS NULL AND n.kind != 'memo' AND ${READABLE_NOTE_SQL()}
       ORDER BY n.pinned DESC, n.title COLLATE NOCASE LIMIT 5000`,
    )
    .all(...binds) as (LinkRow & { pinned: number })[];
  const notebooks = ctx.db
    .prepare(
      `SELECT b.id, b.title, b.slug, b.description, b.owner_id FROM notebooks b
       WHERE b.deleted_at IS NULL AND b.id IN (SELECT DISTINCT n.notebook_id FROM notes n WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()})
       ORDER BY b.title COLLATE NOCASE`,
    )
    .all(...binds) as { id: string; title: string; slug: string; description: string; owner_id: string }[];
  const byNb = new Map<string, ReturnType<typeof linkView>[]>();
  for (const n of notes) {
    const list = byNb.get(n.notebook_id) ?? [];
    list.push({ ...linkView(n), ...(n.pinned ? { pinned: true } : {}) });
    byNb.set(n.notebook_id, list);
  }

  // Most linked-to notes, counting id links and [[titles]] that match a title or address.
  const counts = new Map<string, number>();
  const byTitle = new Map<string, LinkRow>();
  for (const n of notes) {
    byTitle.set(n.title.toLowerCase(), byTitle.get(n.title.toLowerCase()) ?? n);
    byTitle.set(n.slug, byTitle.get(n.slug) ?? n);
  }
  const readable = new Set(notes.map((n) => n.id));
  const titleRows = ctx.db
    .prepare(`SELECT t.from_id, t.title FROM note_link_titles t JOIN notes n ON n.id = t.from_id WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()}`)
    .all(...binds) as { from_id: string; title: string }[];
  const wanted = new Map<string, { title: string; count: number }>();
  for (const r of titleRows) {
    const key = r.title.toLowerCase();
    const target = byTitle.get(key) ?? byTitle.get(slugify(r.title.replace(/^[^/]+\//, "")));
    if (target) counts.set(target.id, (counts.get(target.id) ?? 0) + 1);
    else wanted.set(key, { title: r.title, count: (wanted.get(key)?.count ?? 0) + 1 });
  }
  const idRows = ctx.db
    .prepare(`SELECT l.to_id FROM note_links l JOIN notes n ON n.id = l.from_id WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()}`)
    .all(...binds) as { to_id: string }[];
  for (const r of idRows) if (readable.has(r.to_id)) counts.set(r.to_id, (counts.get(r.to_id) ?? 0) + 1);
  const noteById = new Map(notes.map((n) => [n.id, n]));
  const mostLinked = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([id, count]) => ({ ...linkView(noteById.get(id)!), links: count }));

  const recent = [...notes].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 12).map(linkView);
  return {
    notebooks: notebooks.map((b) => ({ id: b.id, title: b.title, slug: b.slug, description: b.description, mine: b.owner_id === actor.user.id, notes: byNb.get(b.id) ?? [] })),
    recent,
    mostLinked,
    wanted: [...wanted.values()].sort((a, b) => b.count - a.count).slice(0, 20),
    tags: listTags(ctx, actor),
    total: notes.length,
  };
}

/**
 * The link graph for the graph view: every page this person can read (memos only when they link
 * or are linked), and the links between them. [[Titles]] resolve like everywhere else, preferring
 * a page in the linking note's notebook. Unwritten [[titles]] come back as "wanted" ghost nodes.
 */
export function graph(ctx: Ctx, actor: Actor, opts: { notebookId?: string } = {}) {
  const binds = readableNoteBinds(actor);
  const rows = ctx.db
    .prepare(
      `SELECT ${COLS}, (SELECT GROUP_CONCAT(tag, ' ') FROM note_tags t WHERE t.note_id = n.id) AS tags FROM notes n
       WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()} LIMIT 5000`,
    )
    .all(...binds) as (LinkRow & { tags: string | null })[];
  const byId = new Map(rows.map((n) => [n.id, n]));
  // Title and address lookups, per notebook first.
  const key = (nb: string, t: string) => `${nb}\u0000${t}`;
  const local = new Map<string, LinkRow>();
  const global = new Map<string, LinkRow>();
  for (const n of rows) {
    for (const k of [n.title.toLowerCase(), n.slug]) {
      if (!local.has(key(n.notebook_id, k))) local.set(key(n.notebook_id, k), n);
      if (!global.has(k)) global.set(k, n);
    }
  }
  const nbSlug = new Map(
    (ctx.db.prepare("SELECT id, slug FROM notebooks WHERE deleted_at IS NULL").all() as { id: string; slug: string }[]).map((b) => [b.slug, b.id]),
  );
  const resolve = (from: LinkRow, title: string): LinkRow | undefined => {
    const t = title.trim();
    const slash = t.match(/^([^/]+)\/(.+)$/);
    if (slash && nbSlug.has(slash[1]!)) {
      const nb = nbSlug.get(slash[1]!)!;
      return local.get(key(nb, slash[2]!.toLowerCase())) ?? local.get(key(nb, slugify(slash[2]!)));
    }
    const lower = t.toLowerCase();
    return local.get(key(from.notebook_id, lower)) ?? global.get(lower) ?? local.get(key(from.notebook_id, slugify(t))) ?? global.get(slugify(t));
  };

  const edges = new Map<string, { from: string; to: string }>();
  const wanted = new Map<string, { id: string; title: string }>();
  const add = (from: string, to: string) => { if (from !== to) edges.set(`${from}>${to}`, { from, to }); };
  const titleRows = ctx.db.prepare(`SELECT t.from_id, t.title FROM note_link_titles t JOIN notes n ON n.id = t.from_id WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()}`).all(...binds) as { from_id: string; title: string }[];
  for (const r of titleRows) {
    const from = byId.get(r.from_id);
    if (!from) continue;
    const target = resolve(from, r.title);
    if (target) add(from.id, target.id);
    else {
      const id = `wanted:${r.title.toLowerCase()}`;
      wanted.set(id, { id, title: r.title });
      add(from.id, id);
    }
  }
  const idRows = ctx.db.prepare(`SELECT l.from_id, l.to_id FROM note_links l JOIN notes n ON n.id = l.from_id WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()}`).all(...binds) as { from_id: string; to_id: string }[];
  for (const r of idRows) if (byId.has(r.to_id)) add(r.from_id, r.to_id);

  let list = [...edges.values()];
  const linked = new Set(list.flatMap((e) => [e.from, e.to]));
  let nodes = rows.filter((n) => n.kind !== "memo" || linked.has(n.id));
  if (opts.notebookId) {
    const inNb = new Set(nodes.filter((n) => n.notebook_id === opts.notebookId).map((n) => n.id));
    // Keep the notebook's pages and whatever they link to or from.
    list = list.filter((e) => inNb.has(e.from) || inNb.has(e.to));
    const keep = new Set([...inNb, ...list.flatMap((e) => [e.from, e.to])]);
    nodes = nodes.filter((n) => keep.has(n.id));
    for (const id of [...wanted.keys()]) if (!keep.has(id)) wanted.delete(id);
  }
  return {
    nodes: [
      ...nodes.map((n) => ({ ...linkView(n), tags: n.tags ? n.tags.split(" ") : [] })),
      ...[...wanted.values()].map((w) => ({ id: w.id, title: w.title, wanted: true as const })),
    ],
    edges: list,
  };
}
