import { z } from "zod";
import Anthropic from "@anthropic-ai/sdk";
import type { Actor, Ctx } from "./context.js";
import { HttpError, badRequest } from "../util.js";
import { requireNotebook } from "./notebooks.js";
import { aiConfig, aiEnabled, describeAnthropicError, DEFAULT_ANTHROPIC_MODEL } from "./ask.js";
import { createNote, reorderPages, requireNote, updateNote, type NoteRow } from "./notes.js";

/**
 * Organize with AI: the pages under one guide (or a notebook's top level) are read by the AI model
 * set up in Settings > AI, which proposes a layout: an order, sections to group them under, and an
 * overview page with a table of contents. Nothing changes until the person applies the proposal
 * (which they can edit first). Applying creates the section pages and the overview and moves the pages
 * with the same code as dragging them in the page tree, so their text, history and dates stay put.
 *
 * Only the direct sub-pages are arranged; each one moves with its own sub-pages.
 */

const MAX_PAGES = 150;
const PER_PAGE = 1500; // characters of each page's text the model sees
const TOTAL = 120_000;

// ---- The plan (what the model proposes, what the person applies) ----

const PlanPage = z.object({ id: z.string().min(1), blurb: z.string().trim().max(300).default("") });
const PlanGroup = z.object({
  /** null = the pages stay directly under the parent, in this spot. Otherwise a section page is made. */
  title: z.string().trim().max(200).nullable(),
  summary: z.string().trim().max(2000).default(""),
  pages: z.array(PlanPage).max(MAX_PAGES),
});
export const OrganizePlan = z.object({
  parentId: z.string().nullable(),
  /** The overview page with the table of contents; null = no overview. */
  overview: z.object({ title: z.string().trim().min(1).max(200), intro: z.string().trim().max(5000).default("") }).nullable(),
  /** An earlier overview page (from a previous run) to rewrite instead of adding another. */
  overviewId: z.string().nullable().default(null),
  groups: z.array(PlanGroup).max(MAX_PAGES),
});
export type OrganizePlanT = z.infer<typeof OrganizePlan>;

export const OrganizeRequest = z.object({ parentId: z.string().nullable().default(null) });
export const OrganizeApply = z.object({ plan: OrganizePlan });

/** What the model is asked to return (JSON schema for structured outputs; also spelled out for other providers). */
const MODEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["overviewTitle", "intro", "groups"],
  properties: {
    overviewTitle: { type: "string", description: "Title of the overview page, e.g. 'Overview' or 'Start here'" },
    intro: { type: "string", description: "Markdown for the top of the overview page: 2-4 sentences on what this guide covers and who it is for" },
    groups: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "summary", "pages"],
        properties: {
          title: { type: "string", description: "Section title, or an empty string to keep these pages ungrouped at this spot" },
          summary: { type: "string", description: "One sentence on what the section covers" },
          pages: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["id", "blurb"],
              properties: { id: { type: "string" }, blurb: { type: "string", description: "One short line on what the page is for" } },
            },
          },
        },
      },
    },
  },
} as const;

const SYSTEM = `You organize the pages of a notebook into a clear, presentable guide.
You get a list of pages (id, title, an excerpt, and any sub-pages). Decide:
1. A sensible reading order: start with what a newcomer needs first (overviews, getting started, user guides), then day-to-day tasks, then reference material, then advanced or rarely needed topics (migrations, internals, secrets).
2. Optional sections that group related pages. Only make a section when it holds 2 or more pages and the guide has at least 5 pages; otherwise use groups with an empty title, which keeps those pages ungrouped. Never make one section that holds every page.
3. A one-line blurb per page and a short intro for an overview page that will list everything.
Use every page id exactly once, and only ids from the list. Don't invent pages. Write titles in the language of the pages, in sentence case, short.
Reply with JSON only, shaped like: {"overviewTitle": "...", "intro": "...", "groups": [{"title": "...", "summary": "...", "pages": [{"id": "...", "blurb": "..."}]}]}`;

// ---- Reading the pages ----

type Child = { row: NoteRow; kids: string[] };

function children(ctx: Ctx, notebookId: string, parentId: string | null): Child[] {
  const rows = ctx.db
    .prepare(
      `SELECT * FROM notes WHERE notebook_id = ? AND deleted_at IS NULL AND kind != 'memo' AND parent_id IS ?
       ORDER BY COALESCE(position, 1e15), title COLLATE NOCASE`,
    )
    .all(notebookId, parentId) as NoteRow[];
  const kids = ctx.db.prepare("SELECT title FROM notes WHERE parent_id = ? AND deleted_at IS NULL ORDER BY COALESCE(position, 1e15), title COLLATE NOCASE LIMIT 30");
  return rows.map((row) => ({ row, kids: (kids.all(row.id) as { title: string }[]).map((k) => k.title) }));
}

/** Text the model sees for a page: front matter dropped, headings kept, cut to a size. */
function excerptOf(content: string, max: number) {
  const body = content.replace(/^---\n[\s\S]*?\n---\n?/, "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (body.length <= max) return body;
  const headings = (body.match(/^#{1,4} .+$/gm) ?? []).slice(0, 25).join("\n");
  return `${body.slice(0, Math.max(200, max - headings.length - 40))}\n…\nHeadings: \n${headings}`.slice(0, max + 200);
}

/** A page from an earlier run: links to most of its siblings and has a Contents heading. */
function findOverview(kids: Child[]): string | null {
  for (const k of kids) {
    if (!/^## Contents\s*$/m.test(k.row.content)) continue;
    const others = kids.filter((o) => o !== k);
    const linked = others.filter((o) => k.row.content.includes(`/n/${o.row.id}`)).length;
    if (others.length && linked >= Math.ceil(others.length / 2)) return k.row.id;
  }
  return null;
}

function scope(ctx: Ctx, actor: Actor, notebookId: string, parentId: string | null) {
  const { nb } = requireNotebook(ctx, actor, notebookId, "write");
  if (nb.encryption) throw badRequest("pages in an encrypted notebook can't be sent to an AI model");
  let parent: NoteRow | null = null;
  if (parentId) {
    parent = requireNote(ctx, actor, parentId, "write").note;
    if (parent.notebook_id !== nb.id) throw badRequest("that page isn't in this notebook");
  }
  return { nb, parent };
}

// ---- Asking the model ----

type Raw = { overviewTitle?: unknown; intro?: unknown; groups?: unknown };

async function askModel(ctx: Ctx, prompt: string): Promise<Raw> {
  const c = aiConfig(ctx);
  if (c.provider === "anthropic") {
    const client = new Anthropic({ apiKey: c.key, ...(c.url ? { baseURL: c.url } : {}), maxRetries: 2 });
    try {
      const stream = client.beta.messages.stream({
        model: c.model || DEFAULT_ANTHROPIC_MODEL,
        max_tokens: 32_000,
        system: SYSTEM,
        messages: [{ role: "user", content: prompt }],
        output_config: { ...(c.effort ? { effort: c.effort } : {}), format: { type: "json_schema", schema: MODEL_SCHEMA as unknown as Record<string, unknown> } },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      const msg = await stream.finalMessage();
      if (msg.stop_reason === "refusal") throw new HttpError(502, "refused", "The model declined to organize these pages.");
      if (msg.stop_reason === "max_tokens") throw new HttpError(502, "too_long", "The model's answer was cut off. Try a guide with fewer pages.");
      return parseJson(msg.content.map((b) => (b.type === "text" ? b.text : "")).join(""));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      const d = describeAnthropicError(e);
      throw new HttpError(502, d.code, d.message);
    }
  }
  let res: Response;
  try {
    res = await fetch(`${c.url}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) },
      body: JSON.stringify({ model: c.model, stream: false, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }] }),
    });
  } catch (e) {
    throw new HttpError(502, "unreachable", `Couldn't reach ${c.url}: ${e instanceof Error ? e.message : e}`);
  }
  const text = await res.text();
  if (!res.ok) throw new HttpError(502, "api_error", `The model service said ${res.status}: ${text.slice(0, 300)}`);
  let content = "";
  try { content = JSON.parse(text).choices?.[0]?.message?.content ?? ""; } catch { /* handled below */ }
  return parseJson(content);
}

/** The JSON object in a reply (some local models wrap it in prose or a code fence). */
export function parseJson(text: string): Raw {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)) as Raw; } catch { /* fall through */ }
  }
  throw new HttpError(502, "bad_reply", "The model's answer wasn't a layout Racky could read. Try again.");
}

/**
 * Turn whatever the model said into a valid plan: unknown or repeated ids dropped, pages it forgot
 * added at the end, one-page sections and a section holding everything flattened, empty groups removed.
 */
export function cleanPlan(raw: Raw, parentId: string | null, kids: { id: string }[], overviewId: string | null): OrganizePlanT {
  const valid = new Set(kids.map((k) => k.id).filter((id) => id !== overviewId));
  const used = new Set<string>();
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const groups: OrganizePlanT["groups"] = [];
  for (const g of Array.isArray(raw.groups) ? raw.groups : []) {
    const pages: OrganizePlanT["groups"][number]["pages"] = [];
    for (const p of Array.isArray(g?.pages) ? g.pages : []) {
      const id = str(p?.id, 100);
      if (!valid.has(id) || used.has(id)) continue;
      used.add(id);
      pages.push({ id, blurb: str(p?.blurb, 300) });
    }
    if (pages.length) groups.push({ title: str(g?.title, 200) || null, summary: str(g?.summary, 2000), pages });
  }
  const missed = [...valid].filter((id) => !used.has(id)).map((id) => ({ id, blurb: "" }));
  if (missed.length) groups.push({ title: null, summary: "", pages: missed });
  const total = valid.size;
  for (const g of groups) if (g.title && (g.pages.length < 2 || g.pages.length === total)) g.title = null;
  // Neighbouring ungrouped runs become one.
  const merged: typeof groups = [];
  for (const g of groups) {
    const prev = merged[merged.length - 1];
    if (prev && !prev.title && !g.title) prev.pages.push(...g.pages);
    else merged.push(g);
  }
  return {
    parentId,
    overview: { title: str(raw.overviewTitle, 200) || "Overview", intro: str(raw.intro, 5000) },
    overviewId,
    groups: merged,
  };
}

/** Ask the model for a layout. Changes nothing. */
export async function proposeOrganize(ctx: Ctx, actor: Actor, notebookId: string, input: z.infer<typeof OrganizeRequest>) {
  const { nb, parent } = scope(ctx, actor, notebookId, input.parentId);
  if (!aiEnabled(ctx)) throw new HttpError(409, "not_configured", "AI isn't set up yet. An admin can turn it on in Settings > AI.");
  const kids = children(ctx, nb.id, parent?.id ?? null);
  if (kids.length > MAX_PAGES) throw badRequest(`there are ${kids.length} pages here; Organize with AI handles up to ${MAX_PAGES}`);
  const overviewId = findOverview(kids);
  const pages = kids.filter((k) => k.row.id !== overviewId);
  if (pages.length < 2) throw badRequest("add at least two sub-pages first");
  const per = Math.min(PER_PAGE, Math.floor(TOTAL / pages.length));
  const list = pages
    .map((k) => {
      const sub = k.kids.length ? `\nSub-pages: ${k.kids.join("; ")}` : "";
      return `<page id="${k.row.id}" title="${k.row.title.replace(/"/g, "'")}">\n${excerptOf(k.row.content, per)}${sub}\n</page>`;
    })
    .join("\n\n");
  const where = parent ? `the guide "${parent.title}" in the notebook "${nb.title}"` : `the notebook "${nb.title}"`;
  const raw = await askModel(ctx, `These are the ${pages.length} pages of ${where}.\n\n${list}`);
  const plan = cleanPlan(raw, parent?.id ?? null, pages.map((k) => ({ id: k.row.id })), overviewId);
  return { plan, pages: pages.map((k) => ({ id: k.row.id, title: k.row.title, subPages: k.kids.length })) };
}

// ---- Applying a plan ----

const link = (title: string, id: string) => `[${title.replace(/[[\]]/g, "")}](/n/${id})`;
const item = (title: string, id: string, blurb: string) => `- ${link(title, id)}${blurb ? ` — ${blurb}` : ""}`;

/** Make the section pages and the overview, then move every page into place. */
export function applyOrganize(ctx: Ctx, actor: Actor, notebookId: string, input: z.infer<typeof OrganizeApply>) {
  const plan = input.plan;
  const { nb, parent } = scope(ctx, actor, notebookId, plan.parentId);
  const parentId = parent?.id ?? null;
  const kids = children(ctx, nb.id, parentId);
  const here = new Map(kids.map((k) => [k.row.id, k.row]));
  const overviewId = plan.overviewId && here.has(plan.overviewId) ? plan.overviewId : null;
  const seen = new Set<string>();
  for (const g of plan.groups)
    for (const p of g.pages) {
      if (!here.has(p.id) || p.id === overviewId) throw badRequest("the pages changed since the layout was proposed; ask again");
      if (seen.has(p.id)) throw badRequest("a page is listed twice");
      seen.add(p.id);
    }
  // Pages added since the proposal (or left out of an edited plan) keep their place at the end.
  const groups = plan.groups.map((g) => ({ ...g, pages: [...g.pages] }));
  const rest = kids.filter((k) => !seen.has(k.row.id) && k.row.id !== overviewId).map((k) => ({ id: k.row.id, blurb: "" }));
  if (rest.length) groups.push({ title: null, summary: "", pages: rest });

  const title = (id: string) => here.get(id)!.title;
  return ctx.db.transaction(() => {
    const top: string[] = [];
    const toc: string[] = [];
    for (const g of groups) {
      if (!g.title) {
        top.push(...g.pages.map((p) => p.id));
        toc.push(g.pages.map((p) => item(title(p.id), p.id, p.blurb)).join("\n"));
        continue;
      }
      const list = g.pages.map((p) => item(title(p.id), p.id, p.blurb)).join("\n");
      const section = createNote(ctx, actor, { notebookId: nb.id, parentId, title: g.title, content: `# ${g.title}\n\n${g.summary ? `${g.summary}\n\n` : ""}${list}\n`, kind: "note" }, "api");
      reorderPages(ctx, actor, nb.id, { parentId: section.id, ids: g.pages.map((p) => p.id) });
      top.push(section.id);
      toc.push(`### ${link(g.title, section.id)}\n\n${g.summary ? `${g.summary}\n\n` : ""}${list}`);
    }
    let overview: string | null = null;
    if (plan.overview) {
      const content = `# ${plan.overview.title}\n\n${plan.overview.intro ? `${plan.overview.intro}\n\n` : ""}## Contents\n\n${toc.join("\n\n")}\n`;
      if (overviewId) {
        updateNote(ctx, actor, overviewId, { content, title: plan.overview.title }, "api");
        overview = overviewId;
      } else {
        overview = createNote(ctx, actor, { notebookId: nb.id, parentId, title: plan.overview.title, content, kind: "note" }, "api").id;
      }
    }
    const ids = [...(overview ? [overview] : overviewId ? [overviewId] : []), ...top];
    reorderPages(ctx, actor, nb.id, { parentId, ids });
    return { overviewId: overview, sections: top.filter((id) => !here.has(id)) };
  })();
}
