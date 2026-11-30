import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { READABLE_NOTE_SQL, readableNoteBinds, requireNotebook, createNotebook } from "./notebooks.js";
import { createNote, noteView, requireNote, type NoteRow } from "./notes.js";
import { badRequest, forbidden } from "../util.js";

/**
 * Templates are ordinary notes tagged #template (or #template/<name>). Making a note from one
 * copies its content with the #template tags taken out and {{placeholders}} filled in.
 * The daily note uses the template tagged #template/daily if there is one.
 */

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const TimeStr = z.string().regex(/^\d{2}:\d{2}$/);

/** The values a template can use. date and time are the person's local ones when the app sends them. */
export function templateVars(opts: { date?: string; time?: string; title?: string; user?: string; notebook?: string }) {
  const nowIso = new Date().toISOString();
  const date = opts.date ?? nowIso.slice(0, 10);
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) throw badRequest("bad date");
  const shift = (days: number) => new Date(d.getTime() + days * 86_400_000).toISOString().slice(0, 10);
  // ISO week number
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const week = Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  const time = opts.time ?? nowIso.slice(11, 16);
  return {
    date,
    time,
    datetime: `${date} ${time}`,
    weekday: DAY_NAMES[d.getUTCDay()]!,
    day: String(d.getUTCDate()),
    month: MONTHS[d.getUTCMonth()]!,
    year: String(d.getUTCFullYear()),
    week: String(week),
    longdate: `${DAY_NAMES[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
    yesterday: shift(-1),
    tomorrow: shift(1),
    title: opts.title ?? "",
    user: opts.user ?? "",
    notebook: opts.notebook ?? "",
  } as Record<string, string>;
}

/** Fill {{placeholders}} and take the #template tags out. Unknown placeholders stay as written. */
export function renderTemplate(content: string, vars: Record<string, string>) {
  return content
    .replace(/\{\{\s*([a-z]+)\s*\}\}/gi, (all, k: string) => vars[k.toLowerCase()] ?? all)
    .replace(/[ \t]*(?<=^|[\s(])#template(?:\/[\p{L}\p{N}_-]+)*(?=$|[\s),.;:!?])/gimu, "")
    .replace(/^[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+/, "");
}

export function listTemplates(ctx: Ctx, actor: Actor) {
  const rows = ctx.db
    .prepare(
      `SELECT n.* FROM notes n WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()}
       AND n.id IN (SELECT note_id FROM note_tags WHERE tag = 'template' OR tag LIKE 'template/%')
       ORDER BY n.title COLLATE NOCASE`,
    )
    .all(...readableNoteBinds(actor)) as NoteRow[];
  return rows.map((r) => {
    const v = noteView(ctx, r, { content: false });
    const sub = v.tags.find((t) => t.startsWith("template/"));
    return { ...v, templateName: sub ? sub.slice("template/".length) : null };
  });
}

export const FromTemplate = z.object({
  templateId: z.string().min(1),
  notebookId: z.string().min(1),
  title: z.string().trim().max(300).optional(),
  parentId: z.string().nullable().optional(),
  date: DateStr.optional(),
  time: TimeStr.optional(),
});

export function noteFromTemplate(ctx: Ctx, actor: Actor, input: z.infer<typeof FromTemplate>) {
  const { note: tpl } = requireNote(ctx, actor, input.templateId, "read");
  const { nb } = requireNotebook(ctx, actor, input.notebookId, "write");
  const vars = templateVars({ ...input, user: actor.user.display_name || actor.user.username, notebook: nb.title });
  let content = renderTemplate(tpl.content, vars);
  if (input.title) {
    // A new title replaces the template's first heading, or goes on top.
    const lines = content.split("\n");
    const i = lines.findIndex((l) => l.trim());
    if (i >= 0 && /^#\s/.test(lines[i]!)) lines[i] = `# ${input.title}`;
    else lines.unshift(`# ${input.title}`, "");
    content = lines.join("\n");
  }
  return createNote(ctx, actor, { notebookId: nb.id, content, kind: tpl.kind, parentId: input.parentId ?? null }, "web");
}

// ---- Preferences ----

const PREF_KEYS = ["daily_notebook", "daily_template"] as const;
export const PrefsInput = z.object({
  dailyNotebook: z.string().nullable().optional(),
  dailyTemplate: z.string().nullable().optional(),
});

function getPref(ctx: Ctx, userId: string, key: (typeof PREF_KEYS)[number]) {
  return (ctx.db.prepare("SELECT value FROM user_prefs WHERE user_id = ? AND key = ?").get(userId, key) as { value: string } | undefined)?.value ?? null;
}
function setPref(ctx: Ctx, userId: string, key: (typeof PREF_KEYS)[number], value: string | null) {
  if (value === null) ctx.db.prepare("DELETE FROM user_prefs WHERE user_id = ? AND key = ?").run(userId, key);
  else ctx.db.prepare("INSERT INTO user_prefs (user_id, key, value) VALUES (?,?,?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value").run(userId, key, value);
}

export function getPrefs(ctx: Ctx, actor: Actor) {
  return { dailyNotebook: getPref(ctx, actor.user.id, "daily_notebook"), dailyTemplate: getPref(ctx, actor.user.id, "daily_template") };
}

export function updatePrefs(ctx: Ctx, actor: Actor, input: z.infer<typeof PrefsInput>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  if (input.dailyNotebook !== undefined) {
    setPref(ctx, actor.user.id, "daily_notebook", input.dailyNotebook ? requireNotebook(ctx, actor, input.dailyNotebook, "write").nb.id : null);
  }
  if (input.dailyTemplate !== undefined) {
    setPref(ctx, actor.user.id, "daily_template", input.dailyTemplate ? requireNote(ctx, actor, input.dailyTemplate, "read").note.id : null);
  }
  return getPrefs(ctx, actor);
}

// ---- Daily note ----

const DEFAULT_DAILY = `# {{date}}

{{longdate}}

## Tasks

## Notes

`;

export const DailyInput = z.object({ date: DateStr.optional(), time: TimeStr.optional() });

/** The daily note for a date (default today), made the first time it is asked for. */
export function dailyNote(ctx: Ctx, actor: Actor, input: z.infer<typeof DailyInput>, create = true) {
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const nbId = dailyNotebook(ctx, actor, create);
  if (!nbId) return { note: null, created: false, date };
  const slug = date;
  const existing = ctx.db
    .prepare("SELECT * FROM notes WHERE notebook_id = ? AND slug = ? AND deleted_at IS NULL")
    .get(nbId, slug) as NoteRow | undefined;
  if (existing) return { note: noteView(ctx, existing, { content: true }), created: false, date };
  if (!create) return { note: null, created: false, date };
  if (actor.scope === "read") throw forbidden("token is read-only");

  const vars = templateVars({ date, time: input.time, user: actor.user.display_name || actor.user.username, title: date });
  const tpl = dailyTemplate(ctx, actor);
  let content = renderTemplate(tpl ?? DEFAULT_DAILY, vars);
  // The title is the date, so [[2026-11-30]] links to that day.
  const lines = content.split("\n");
  const i = lines.findIndex((l) => l.trim());
  if (i >= 0 && /^#\s/.test(lines[i]!)) lines[i] = `# ${date}`;
  else lines.unshift(`# ${date}`, "");
  content = lines.join("\n");
  const note = createNote(ctx, actor, { notebookId: nbId, content, slug, title: date, kind: "note" }, "web");
  return { note: { ...note, content }, created: true, date };
}

/** Days that have a daily note, newest first, so the app can show a calendar. */
export function dailyDays(ctx: Ctx, actor: Actor, month?: string) {
  const nbId = dailyNotebook(ctx, actor, false);
  if (!nbId) return { notebookId: null, days: [] };
  const like = month && /^\d{4}-\d{2}$/.test(month) ? `${month}-%` : "____-__-__";
  const rows = ctx.db
    .prepare("SELECT id, slug FROM notes WHERE notebook_id = ? AND deleted_at IS NULL AND slug LIKE ? AND slug GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' ORDER BY slug DESC LIMIT 400")
    .all(nbId, like) as { id: string; slug: string }[];
  return { notebookId: nbId, days: rows.map((r) => ({ date: r.slug, id: r.id })) };
}

function dailyNotebook(ctx: Ctx, actor: Actor, create: boolean): string | null {
  const saved = getPref(ctx, actor.user.id, "daily_notebook");
  if (saved) {
    try { return requireNotebook(ctx, actor, saved, create ? "write" : "read").nb.id; } catch { /* gone: make a new one */ }
  }
  if (!create) return null;
  if (actor.scope === "read") throw forbidden("token is read-only");
  const nb = createNotebook(ctx, actor, { title: "Daily notes", slug: `daily-${actor.user.username}`, description: "One page a day.", visibility: "private" });
  setPref(ctx, actor.user.id, "daily_notebook", nb.id);
  return nb.id;
}

function dailyTemplate(ctx: Ctx, actor: Actor): string | null {
  const chosen = getPref(ctx, actor.user.id, "daily_template");
  if (chosen) {
    try { return requireNote(ctx, actor, chosen, "read").note.content; } catch { /* gone */ }
  }
  const row = ctx.db
    .prepare(
      `SELECT n.content FROM notes n WHERE n.deleted_at IS NULL AND ${READABLE_NOTE_SQL()}
       AND n.id IN (SELECT note_id FROM note_tags WHERE tag = 'template/daily')
       ORDER BY (n.author_id = ?) DESC, n.updated_at DESC LIMIT 1`,
    )
    .get(...readableNoteBinds(actor), actor.user.id) as { content: string } | undefined;
  return row?.content ?? null;
}
