import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { badRequest, newId, notFound, now } from "../util.js";
import { requireNotebook } from "./notebooks.js";
import { requireNote, updateNote, type NoteRow } from "./notes.js";
import { parseFrontMatter } from "./markdown.js";

/**
 * Database views. A note's properties live in its own front matter, so they stay plain markdown:
 *
 *   ---
 *   status: Doing
 *   due: 2026-12-03
 *   ---
 *
 * The notebook keeps the type of each property (and the choices for select ones) and any saved
 * views: table, board (grouped by a property) or calendar (by a date property).
 */

export const PROP_TYPES = ["text", "number", "select", "multi", "date", "checkbox", "url", "person"] as const;
export type PropType = (typeof PROP_TYPES)[number];
export const LAYOUTS = ["table", "board", "calendar"] as const;

const KEY = /^[a-z][a-z0-9_-]{0,39}$/;
/** Front matter keys Racky itself writes on export; not shown as properties. */
const SYSTEM_KEYS = new Set(["id", "title", "tags", "created", "updated", "pinned", "kind", "visibility", "aliases", "slug"]);

export const PropDef = z.object({
  key: z.string().trim().toLowerCase().regex(KEY, "property names: lowercase letters, digits, - and _ (start with a letter)"),
  type: z.enum(PROP_TYPES),
  options: z.array(z.string().trim().min(1).max(60)).max(100).optional(),
});
export const PropsPut = z.object({ props: z.array(PropDef).max(50) });

const ViewConfig = z
  .object({
    groupBy: z.string().max(40).optional(),
    dateKey: z.string().max(40).optional(),
    columns: z.array(z.string().max(40)).max(50).optional(),
    sort: z.object({ key: z.string().max(40), dir: z.enum(["asc", "desc"]) }).optional(),
    filter: z.string().max(500).optional(),
  })
  .strict();
export const ViewCreate = z.object({
  name: z.string().trim().min(1).max(80),
  layout: z.enum(LAYOUTS),
  config: ViewConfig.optional(),
  position: z.number().optional(),
});
export const ViewUpdate = ViewCreate.partial();
export const PropsPatch = z.object({
  set: z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(200)).max(50), z.null()])),
  baseVersion: z.number().int().optional(),
});

type Value = string | string[];

// ---- Front matter read/write ----

/** Properties of a note: its front matter without the keys Racky uses for export. */
export function noteProps(content: string): Record<string, Value> {
  const { data } = parseFrontMatter(content);
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(data)) if (!SYSTEM_KEYS.has(k.toLowerCase())) out[k.toLowerCase()] = v;
  return out;
}

const needsQuote = (s: string) => s === "" || /^[\s"'[\]{}>|*&!%@`#,-]|:\s|\s#|^\s|\s$|^(true|false|null|yes|no|~)$/i.test(s) || /\n/.test(s);
const scalar = (s: string) => (needsQuote(s) ? JSON.stringify(s) : s);

/** Change some front matter keys (null removes one), keeping the others and their order. */
export function setFrontMatter(content: string, patch: Record<string, Value | number | boolean | null>): string {
  const m = content.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const body = m ? content.slice(m[0].length) : content;
  // Keep existing lines as written, grouped per key, so comments and odd formatting survive edits to other keys.
  const blocks: { key: string | null; lines: string[] }[] = [];
  if (m) {
    for (const line of m[1]!.split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z0-9_-]+):/);
      if (kv) blocks.push({ key: kv[1]!.toLowerCase(), lines: [line] });
      else if (blocks.length) blocks[blocks.length - 1]!.lines.push(line);
      else blocks.push({ key: null, lines: [line] });
    }
  }
  for (const [rawKey, v] of Object.entries(patch)) {
    const key = rawKey.toLowerCase();
    const at = blocks.findIndex((b) => b.key === key);
    const empty = v === null || v === "" || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (at >= 0) blocks.splice(at, 1);
      continue;
    }
    const line = Array.isArray(v) ? `${key}: [${v.map((x) => scalar(String(x))).join(", ")}]` : `${key}: ${scalar(String(v))}`;
    if (at >= 0) blocks[at] = { key, lines: [line] };
    else blocks.push({ key, lines: [line] });
  }
  const lines = blocks.flatMap((b) => b.lines);
  if (!lines.some((l) => l.trim())) return body.replace(/^\r?\n/, "");
  // Keep the gap under an existing block as it was; a new block gets a blank line after it.
  return `---\n${lines.join("\n")}\n---\n${m || !body || body.startsWith("\n") ? "" : "\n"}${body}`;
}

/** Keep the note_props index in step with a note's front matter. Called whenever content changes. */
export function indexProps(ctx: Ctx, noteId: string, content: string) {
  ctx.db.prepare("DELETE FROM note_props WHERE note_id = ?").run(noteId);
  if (!content.startsWith("---") && !content.startsWith("﻿---")) return;
  const ins = ctx.db.prepare("INSERT INTO note_props (note_id, key, value) VALUES (?, ?, ?)");
  for (const [k, v] of Object.entries(noteProps(content))) for (const x of Array.isArray(v) ? v : [v]) if (x !== "") ins.run(noteId, k, x);
}

// ---- Schema and views ----

interface PropRow { key: string; type: PropType; options: string; position: number }
interface ViewRow { id: string; notebook_id: string; name: string; layout: string; config: string; position: number; created_at: string; updated_at: string }

const propView = (p: PropRow) => ({ key: p.key, type: p.type, options: JSON.parse(p.options) as string[] });
const viewView = (v: ViewRow) => ({ id: v.id, name: v.name, layout: v.layout as (typeof LAYOUTS)[number], config: JSON.parse(v.config), position: v.position, updatedAt: v.updated_at });

function schema(ctx: Ctx, nbId: string) {
  return (ctx.db.prepare("SELECT * FROM notebook_props WHERE notebook_id = ? ORDER BY position, key").all(nbId) as PropRow[]).map(propView);
}

/**
 * Everything a database view needs in one go: property types (declared ones first, then any other
 * keys found in notes, guessed from their values), saved views and the rows (pages, not memos).
 */
export function database(ctx: Ctx, actor: Actor, nbRef: string) {
  const { nb, role } = requireNotebook(ctx, actor, nbRef, "read");
  const declared = schema(ctx, nb.id);
  const notes = ctx.db
    .prepare(
      `SELECT id, slug, title, content, pinned, kind, updated_at, created_at, parent_id, position FROM notes
       WHERE notebook_id = ? AND deleted_at IS NULL AND kind != 'memo'
       ORDER BY pinned DESC, COALESCE(position, 1e15), title COLLATE NOCASE`,
    )
    .all(nb.id) as (Pick<NoteRow, "id" | "slug" | "title" | "content" | "pinned" | "kind" | "updated_at" | "created_at" | "parent_id" | "position">)[];
  const rows = notes.map((n) => ({
    id: n.id,
    slug: n.slug,
    title: n.title,
    kind: n.kind,
    pinned: !!n.pinned,
    parentId: n.parent_id,
    createdAt: n.created_at,
    updatedAt: n.updated_at,
    props: noteProps(n.content),
  }));
  const known = new Set(declared.map((p) => p.key));
  const found: Record<string, Value[]> = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.props)) if (!known.has(k)) (found[k] ??= []).push(v);
  const guessed = Object.entries(found).map(([key, vals]) => ({ key, ...guessType(vals), guessed: true as const }));
  const views = (ctx.db.prepare("SELECT * FROM notebook_views WHERE notebook_id = ? ORDER BY position, created_at").all(nb.id) as ViewRow[]).map(viewView);
  return { notebookId: nb.id, role, props: [...declared, ...guessed], views, rows };
}

function guessType(vals: Value[]): { type: PropType; options: string[] } {
  const flat = vals.flatMap((v) => (Array.isArray(v) ? v : [v]));
  if (vals.some(Array.isArray)) return { type: "multi", options: [...new Set(flat)].sort() };
  if (flat.every((v) => /^\d{4}-\d{2}-\d{2}([T ][\d:.]+Z?)?$/.test(v))) return { type: "date", options: [] };
  if (flat.every((v) => /^(true|false)$/i.test(v))) return { type: "checkbox", options: [] };
  if (flat.every((v) => /^-?\d+(\.\d+)?$/.test(v))) return { type: "number", options: [] };
  if (flat.every((v) => /^https?:\/\//.test(v))) return { type: "url", options: [] };
  if (flat.every((v) => /^@\w/.test(v))) return { type: "person", options: [] };
  const distinct = [...new Set(flat)];
  if (distinct.length <= 12 && flat.every((v) => v.length <= 40)) return { type: "select", options: distinct.sort() };
  return { type: "text", options: [] };
}

export function setProps(ctx: Ctx, actor: Actor, nbRef: string, input: z.infer<typeof PropsPut>) {
  const { nb } = requireNotebook(ctx, actor, nbRef, "write");
  const seen = new Set<string>();
  for (const p of input.props) {
    if (seen.has(p.key)) throw badRequest(`property "${p.key}" listed twice`);
    if (SYSTEM_KEYS.has(p.key)) throw badRequest(`"${p.key}" is used by Racky itself; pick another name`);
    seen.add(p.key);
  }
  ctx.db.transaction(() => {
    ctx.db.prepare("DELETE FROM notebook_props WHERE notebook_id = ?").run(nb.id);
    const ins = ctx.db.prepare("INSERT INTO notebook_props (notebook_id, key, type, options, position) VALUES (?, ?, ?, ?, ?)");
    input.props.forEach((p, i) => ins.run(nb.id, p.key, p.type, JSON.stringify(p.options ?? []), i));
  })();
  return { props: schema(ctx, nb.id) };
}

export function createView(ctx: Ctx, actor: Actor, nbRef: string, input: z.infer<typeof ViewCreate>) {
  const { nb } = requireNotebook(ctx, actor, nbRef, "write");
  const id = newId();
  const ts = now();
  const pos = input.position ?? ((ctx.db.prepare("SELECT MAX(position) AS m FROM notebook_views WHERE notebook_id = ?").get(nb.id) as { m: number | null }).m ?? 0) + 1;
  ctx.db
    .prepare("INSERT INTO notebook_views (id, notebook_id, name, layout, config, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, nb.id, input.name, input.layout, JSON.stringify(input.config ?? {}), pos, ts, ts);
  return viewView(ctx.db.prepare("SELECT * FROM notebook_views WHERE id = ?").get(id) as ViewRow);
}

function requireView(ctx: Ctx, actor: Actor, id: string) {
  const v = ctx.db.prepare("SELECT * FROM notebook_views WHERE id = ?").get(id) as ViewRow | undefined;
  if (!v) throw notFound("view");
  requireNotebook(ctx, actor, v.notebook_id, "write");
  return v;
}

export function updateView(ctx: Ctx, actor: Actor, id: string, patch: z.infer<typeof ViewUpdate>) {
  const v = requireView(ctx, actor, id);
  ctx.db
    .prepare("UPDATE notebook_views SET name = ?, layout = ?, config = ?, position = ?, updated_at = ? WHERE id = ?")
    .run(patch.name ?? v.name, patch.layout ?? v.layout, patch.config ? JSON.stringify(patch.config) : v.config, patch.position ?? v.position, now(), id);
  return viewView(ctx.db.prepare("SELECT * FROM notebook_views WHERE id = ?").get(id) as ViewRow);
}

export function deleteView(ctx: Ctx, actor: Actor, id: string) {
  requireView(ctx, actor, id);
  ctx.db.prepare("DELETE FROM notebook_views WHERE id = ?").run(id);
}

/** Set some properties of one note by rewriting its front matter (a normal edit: new version, history kept). */
export function patchNoteProps(ctx: Ctx, actor: Actor, noteId: string, input: z.infer<typeof PropsPatch>) {
  const { note } = requireNote(ctx, actor, noteId, "write");
  for (const k of Object.keys(input.set)) {
    if (!KEY.test(k.toLowerCase())) throw badRequest(`bad property name "${k}"`);
    if (SYSTEM_KEYS.has(k.toLowerCase())) throw badRequest(`"${k}" is used by Racky itself`);
  }
  const content = setFrontMatter(note.content, input.set);
  const r = updateNote(ctx, actor, note.id, { content, baseVersion: input.baseVersion }, "web");
  return { note: r.note, props: noteProps(content), conflict: r.conflict };
}
