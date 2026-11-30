import { audit } from "./services/audit.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import type { Actor, Ctx } from "./services/context.js";
import * as NB from "./services/notebooks.js";
import * as LK from "./services/links.js";
import * as N from "./services/notes.js";
import * as RB from "./services/raccboard.js";
import * as T from "./services/templates.js";
import * as CM from "./services/comments.js";
import { VERSION } from "./version.js";

const INSTRUCTIONS = `Racky is the user's self-hosted notebook and knowledge base.
- Notes are markdown, live in notebooks, and carry #tags (nested like #work/racky).
- Refer to a note by its id or by "<notebook-slug>/<note-slug>", e.g. "racky/agents-md".
- Shared agent files (AGENTS.md, CLAUDE.md, handoff notes) live in a notebook named after the project.
- Notebooks with "encryption" set are end-to-end encrypted: their notes are unreadable text starting "racky-e2e:" and
  can't be searched or written here. Tell the user to open them in Racky instead of guessing their contents.
  Use get_project_context first, and write_note to save them back. Every write is kept in history.
- Edits are last-write-wins: pass base_version from read_note; if someone else changed the note meanwhile
  your write still wins but the response says conflict=true and the other text stays in history.
- Prefer append_note for logs and running notes, so you don't overwrite other people's changes.
- Link related notes with [[Note title]] (or [[notebook/slug]]); note_links shows a note's links and backlinks.`;

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

function noteText(n: N.NoteView, nbSlug?: string) {
  const head = [
    `# ${n.title}`,
    `id: ${n.id}${nbSlug ? `  path: ${nbSlug}/${n.slug}` : ""}  version: ${n.version}  updated: ${n.updatedAt}`,
    n.tags.length ? `tags: ${n.tags.map((t) => "#" + t).join(" ")}` : "",
  ].filter(Boolean);
  return `${head.join("\n")}\n\n---\n\n${n.content ?? ""}`;
}

function nbSlugOf(ctx: Ctx, actor: Actor, notebookId: string) {
  try {
    return NB.getNotebook(ctx, actor, notebookId).slug;
  } catch {
    return undefined;
  }
}

/** Builds an MCP server bound to one signed-in user (or API token). */
export function buildMcpServer(ctx: Ctx, actor: Actor, origin = "http://localhost") {
  const server = new McpServer({ name: "racky", version: VERSION }, { instructions: INSTRUCTIONS });
  const readOnly = { readOnlyHint: true, openWorldHint: false };
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  const src = "mcp" as const;
  // Every tool that changes something is written to the audit log as mcp.<tool>.
  const register = server.registerTool.bind(server) as (...a: any[]) => any;
  (server as any).registerTool = (name: string, cfg: { annotations?: { readOnlyHint?: boolean } }, handler: (...a: any[]) => any) =>
    register(name, cfg, async (...args: any[]) => {
      const r = await handler(...args);
      if (!cfg.annotations?.readOnlyHint && !r?.isError) {
        const input = (args[0] ?? {}) as Record<string, unknown>;
        const id = [input.id, input.noteId, input.note].find((x) => typeof x === "string") as string | undefined;
        audit(ctx, actor, { action: `mcp.${name}`, targetType: id ? "note" : null, targetId: id ?? null, notebookRef: typeof input.notebook === "string" ? input.notebook : null, summary: typeof input.title === "string" ? input.title : null });
      }
      return r;
    });

  server.registerTool(
    "list_notebooks",
    { title: "List notebooks", description: "All notebooks the user can read, with slug, visibility and your role.", inputSchema: {}, annotations: readOnly },
    async () => text(NB.listNotebooks(ctx, actor).map(({ id, slug, title, description, visibility, role }) => ({ id, slug, title, description, visibility, role }))),
  );

  server.registerTool(
    "create_notebook",
    {
      title: "Create notebook",
      description: "Create a notebook, e.g. one per project for its agent files.",
      inputSchema: { title: z.string().min(1), slug: z.string().optional(), description: z.string().optional() },
      annotations: write,
    },
    async (a) => text(NB.createNotebook(ctx, actor, { title: a.title, slug: a.slug, description: a.description })),
  );

  server.registerTool(
    "get_project_context",
    {
      title: "Get project context",
      description:
        "Start here for a project: returns the notebook's pinned notes in full (rules, AGENTS.md, CLAUDE.md, handoff) and a list of its other notes.",
      inputSchema: { project: z.string().describe("Notebook slug or id, usually the project/repo name") },
      annotations: readOnly,
    },
    async ({ project }) => {
      const nb = NB.getNotebook(ctx, actor, project);
      const pinned = N.listNotes(ctx, actor, { notebookId: nb.id, pinned: true, full: true, limit: 50 }).notes;
      const others = N.listNotes(ctx, actor, { notebookId: nb.id, pinned: false, limit: 200 }).notes;
      const parts = [
        `# Project: ${nb.title} (${nb.slug})`,
        nb.description,
        ...pinned.map((n) => noteText(n, nb.slug)),
        others.length ? `## Other notes\n${others.map((n) => `- ${nb.slug}/${n.slug}: ${n.title} (v${n.version}, ${n.updatedAt})`).join("\n")}` : "",
      ];
      return text(parts.filter(Boolean).join("\n\n"));
    },
  );

  server.registerTool(
    "search_notes",
    {
      title: "Search notes",
      description: "Search notes. Every word must match (prefix match); \"quoted phrase\", -word. Filters: #tag, -#tag, notebook:slug, kind:note|memo|guide, title:word, is:pinned|shared|mine|public, has:attachment|image|link|backlinks|task|open-task|children, after:/before:/updated: (2026-01-31, today, 7d, 2w, 3m), created:30d, in:trash, sort:updated|created|title. Returns ids, paths, titles and snippets.",
      inputSchema: { query: z.string().min(1), notebook: z.string().optional(), limit: z.number().int().min(1).max(50).optional() },
      annotations: readOnly,
    },
    async ({ query, notebook, limit }) => {
      const { results } = N.searchNotes(ctx, actor, query, { notebookId: notebook, limit: limit ?? 15 });
      return text(results.map((r) => ({ id: r.id, path: `${nbSlugOf(ctx, actor, r.notebookId)}/${r.slug}`, title: r.title, tags: r.tags, snippet: r.snippet?.replace(/<\/?mark>/g, "**"), updatedAt: r.updatedAt })));
    },
  );

  server.registerTool(
    "note_links",
    {
      title: "Note links and backlinks",
      description:
        "Knowledge base links for one note: the pages it links to ([[Title]] or note links) and the pages that link to it. Use it to follow related notes. Accepts an id or notebook/slug.",
      inputSchema: { note: z.string().describe("Note id or notebook/slug") },
      annotations: readOnly,
    },
    async ({ note }) => {
      const n = N.getNote(ctx, actor, N.resolveNoteRef(ctx, actor, note));
      const r = LK.noteLinks(ctx, actor, n);
      const path = (t: { notebookId: string; slug: string }) => `${nbSlugOf(ctx, actor, t.notebookId)}/${t.slug}`;
      return text({
        linksTo: r.outgoing.map((l) => (l.note ? { title: l.note.title, path: path(l.note), id: l.note.id } : { title: l.title, missing: true })),
        linkedFrom: r.backlinks.map((b) => ({ title: b.title, path: path(b), id: b.id })),
      });
    },
  );

  server.registerTool(
    "list_comments",
    {
      title: "Comments on a note",
      description: "The comments on a note, oldest first, with replies (parentId) and whether each thread is resolved. Accepts an id or notebook/slug.",
      inputSchema: { note: z.string().describe("Note id or notebook/slug") },
      annotations: readOnly,
    },
    async ({ note }) => {
      const list = CM.listComments(ctx, actor, N.resolveNoteRef(ctx, actor, note));
      return text(list.map((c) => ({ id: c.id, parentId: c.parentId, author: c.author?.username, body: c.body, quote: c.quote, createdAt: c.createdAt, resolved: !!c.resolvedAt })));
    },
  );

  server.registerTool(
    "add_comment",
    {
      title: "Comment on a note",
      description: "Add a comment to a note, or reply to one (parentId). Use @username to notify someone. Comments are for discussion; change the note itself with update_note.",
      inputSchema: {
        note: z.string().describe("Note id or notebook/slug"),
        body: z.string().min(1),
        parentId: z.string().optional(),
        quote: z.string().max(1000).optional().describe("The part of the note the comment is about"),
      },
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    async ({ note, body, parentId, quote }) => {
      const c = CM.addComment(ctx, actor, N.resolveNoteRef(ctx, actor, note), { body, parentId, quote });
      return text({ id: c.id, parentId: c.parentId, createdAt: c.createdAt });
    },
  );

  server.registerTool(
    "daily_note",
    {
      title: "Daily note",
      description:
        "The person's daily note for a date (default today, YYYY-MM-DD), with its content. Set create=true to make it if it doesn't exist yet. Add to it with update_note.",
      inputSchema: { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), create: z.boolean().optional() },
      annotations: { readOnlyHint: false, openWorldHint: false, idempotentHint: true },
    },
    async ({ date, create }) => {
      const r = T.dailyNote(ctx, actor, { date }, !!create);
      if (!r.note) return text({ date: r.date, exists: false });
      return text({ date: r.date, created: r.created, id: r.note.id, path: `${nbSlugOf(ctx, actor, r.note.notebookId)}/${r.note.slug}`, version: r.note.version, content: r.note.content });
    },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description: "Recent notes, newest first. Filter by notebook and/or tag (a tag includes its nested tags).",
      inputSchema: { notebook: z.string().optional(), tag: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
      annotations: readOnly,
    },
    async ({ notebook, tag, limit }) => {
      const { notes } = N.listNotes(ctx, actor, { notebookId: notebook, tag, limit: limit ?? 30 });
      return text(notes.map((n) => ({ id: n.id, path: `${nbSlugOf(ctx, actor, n.notebookId)}/${n.slug}`, title: n.title, tags: n.tags, pinned: n.pinned, version: n.version, updatedAt: n.updatedAt, excerpt: n.excerpt })));
    },
  );

  server.registerTool(
    "read_note",
    {
      title: "Read note",
      description: 'Read a note in full. "note" is an id or "<notebook>/<note-slug>".',
      inputSchema: { note: z.string().min(1) },
      annotations: readOnly,
    },
    async ({ note }) => {
      const n = N.getNote(ctx, actor, N.resolveNoteRef(ctx, actor, note));
      return text(noteText(n, nbSlugOf(ctx, actor, n.notebookId)));
    },
  );

  server.registerTool(
    "write_note",
    {
      title: "Write note",
      description:
        "Create or replace the note at <notebook>/<slug>. Use for shared files like AGENTS.md (slug agents-md) or CLAUDE.md (slug claude-md). Old text stays in history.",
      inputSchema: {
        notebook: z.string().describe("Notebook slug or id"),
        slug: z.string().min(1).describe("Stable address within the notebook, e.g. agents-md"),
        content: z.string().describe("Full markdown content"),
        title: z.string().optional(),
        pinned: z.boolean().optional().describe("Pinned notes are returned by get_project_context"),
        base_version: z.number().int().optional().describe("version you read, to detect concurrent edits"),
      },
      annotations: { ...write, idempotentHint: true },
    },
    async (a) => {
      const r = N.upsertNote(ctx, actor, { notebookId: a.notebook, slug: a.slug, content: a.content, title: a.title, baseVersion: a.base_version }, src);
      let note = r.note;
      if (a.pinned !== undefined && a.pinned !== note.pinned) note = N.updateNote(ctx, actor, note.id, { pinned: a.pinned }, src).note;
      return text({ id: note.id, path: `${nbSlugOf(ctx, actor, note.notebookId)}/${note.slug}`, version: note.version, created: r.created, conflict: r.conflict });
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description: "Add a new note or memo. The title defaults to the first line; #tags in the text become tags.",
      inputSchema: {
        notebook: z.string(),
        content: z.string(),
        title: z.string().optional(),
        kind: z.enum(["note", "memo", "guide"]).optional(),
        pinned: z.boolean().optional(),
      },
      annotations: write,
    },
    async (a) => {
      const n = N.createNote(ctx, actor, { notebookId: a.notebook, content: a.content, title: a.title, kind: a.kind, pinned: a.pinned }, src);
      return text({ id: n.id, path: `${nbSlugOf(ctx, actor, n.notebookId)}/${n.slug}`, version: n.version });
    },
  );

  server.registerTool(
    "update_note",
    {
      title: "Update note",
      description: "Change a note's content and/or title. Pass base_version from read_note.",
      inputSchema: {
        note: z.string().describe('id or "<notebook>/<note-slug>"'),
        content: z.string().optional(),
        title: z.string().optional(),
        pinned: z.boolean().optional(),
        base_version: z.number().int().optional(),
      },
      annotations: write,
    },
    async (a) => {
      const id = N.resolveNoteRef(ctx, actor, a.note);
      const r = N.updateNote(ctx, actor, id, { content: a.content, title: a.title, pinned: a.pinned, baseVersion: a.base_version }, src);
      return text({ id, version: r.note.version, conflict: r.conflict });
    },
  );

  server.registerTool(
    "append_note",
    {
      title: "Append to note",
      description: "Add text to the end of a note (logs, decisions, running notes). Safe with other writers.",
      inputSchema: { note: z.string().describe('id or "<notebook>/<note-slug>"'), text: z.string().min(1) },
      annotations: write,
    },
    async (a) => {
      const id = N.resolveNoteRef(ctx, actor, a.note);
      const cur = N.getNote(ctx, actor, id);
      const body = (cur.content ?? "").replace(/\s*$/, "");
      const r = N.updateNote(ctx, actor, id, { content: body ? `${body}\n\n${a.text}` : a.text }, src);
      return text({ id, version: r.note.version });
    },
  );

  server.registerTool(
    "list_tags",
    { title: "List tags", description: "All tags with note counts.", inputSchema: {}, annotations: readOnly },
    async () => text(N.listTags(ctx, actor)),
  );

  server.registerTool(
    "note_history",
    {
      title: "Note history",
      description: "Versions of a note, newest first. Pass version to get that version's full text.",
      inputSchema: { note: z.string(), version: z.number().int().optional() },
      annotations: readOnly,
    },
    async ({ note, version }) => {
      const id = N.resolveNoteRef(ctx, actor, note);
      return text(version ? N.getRevision(ctx, actor, id, version) : N.listHistory(ctx, actor, id));
    },
  );

  server.registerTool(
    "raccboard_cards",
    {
      title: "Raccboard: find cards or a note's cards",
      description:
        "With query: search the user's Raccboard (kanban) cards. With note: the Raccboard cards linked to that note, with live list, due date and checklist progress. Needs Raccboard connected in Racky Settings.",
      inputSchema: { query: z.string().optional(), note: z.string().optional().describe("Note id or notebook/slug") },
      annotations: readOnly,
    },
    async ({ query, note }) => {
      if (note) return text(await RB.linkedCards(ctx, actor, N.resolveNoteRef(ctx, actor, note)));
      return text(await RB.searchCards(ctx, actor, query ?? ""));
    },
  );
  server.registerTool(
    "raccboard_link",
    {
      title: "Raccboard: link a note to a card",
      description:
        "Link a note to an existing Raccboard card (cardId), or create a new card in a list (listId, optional title) linked to the note. The card's description gets a link back to the note.",
      inputSchema: { note: z.string(), cardId: z.string().optional(), listId: z.string().optional(), title: z.string().optional() },
      annotations: write,
    },
    async ({ note, cardId, listId, title }) => {
      const id = N.resolveNoteRef(ctx, actor, note);
      const input = cardId ? { cardId } : listId ? { listId, title } : null;
      if (!input) return { content: [{ type: "text" as const, text: "pass cardId or listId" }], isError: true };
      return text(await RB.linkCard(ctx, actor, id, input, origin));
    },
  );

  return server;
}

/** Stateless Streamable HTTP endpoint: one MCP server per request, bound to the caller. */
export async function handleMcp(ctx: Ctx, actor: Actor, req: Request): Promise<Response> {
  const server = buildMcpServer(ctx, actor, new URL(req.url).origin);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // In stateless JSON mode the response is complete once handleRequest resolves.
    void server.close();
  }
}
