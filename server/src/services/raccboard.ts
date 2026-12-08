import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { HttpError, badRequest, forbidden, notFound, now } from "../util.js";
import { getNote, requireNote } from "./notes.js";
import { checkUrlShape, safeFetch } from "../net.js";
import { reveal, seal } from "../secrets.js";

/**
 * Raccboard (the kanban app) integration. Each user connects their Raccboard with a personal
 * API token (rb_...). Notes and cards link both ways:
 *  - Racky stores the link and shows the card's live status on the note.
 *  - The card's markdown description gets a "Racky: [note](url)" line, so the note is one click away.
 */

interface Account { user_id: string; base_url: string; token: string; created_at: string }
interface LinkRow { note_id: string; card_id: string; board_id: string | null; card_title: string; created_at: string }

export const ConnectInput = z.object({ url: z.string().url(), token: z.string().min(8).max(500) });
export const LinkInput = z.union([
  z.object({ cardId: z.string().min(1).max(100) }),
  z.object({ listId: z.string().min(1).max(100), title: z.string().max(500).optional() }),
]);

/** Browser address of a card in Raccboard (hash routes: #/b/<board>/c/<card>). */
export function cardUrl(base: string, boardId: string | null, cardId: string) {
  return boardId ? `${base}/#/b/${encodeURIComponent(boardId)}/c/${encodeURIComponent(cardId)}` : `${base}/`;
}

const MARK = "📝 Racky:";

function account(ctx: Ctx, actor: Actor, required = true) {
  const a = ctx.db.prepare("SELECT * FROM raccboard_accounts WHERE user_id = ?").get(actor.user.id) as Account | undefined;
  if (!a && required) throw new HttpError(400, "not_connected", "connect Raccboard in Settings first");
  return a;
}

function api(ctx: Ctx, base: string, token: string) {
  // The Raccboard address is user input: private addresses are refused (unless allowed) on every call and redirect.
  const f = (url: string, init: RequestInit) => safeFetch(ctx, url, init);
  return async <T = unknown>(method: string, p: string, body?: unknown): Promise<T> => {
    let r: Response;
    try {
      r = await f(`${base}/api${p}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, "upstream", `can't reach Raccboard at ${base}: ${(e as Error).message}`);
    }
    if (r.status === 401) throw new HttpError(502, "upstream", "Raccboard rejected the token; reconnect it in Settings");
    if (r.status === 404) throw new HttpError(404, "not_found", "not found in Raccboard");
    if (!r.ok) throw new HttpError(502, "upstream", `Raccboard answered ${r.status}`);
    return (r.status === 204 ? undefined : await r.json()) as T;
  };
}

function client(ctx: Ctx, actor: Actor) {
  const a = account(ctx, actor)!;
  return { base: a.base_url, call: api(ctx, a.base_url, reveal(ctx, a.token)) };
}

export function status(ctx: Ctx, actor: Actor) {
  const a = account(ctx, actor, false);
  return a ? { connected: true, url: a.base_url, since: a.created_at } : { connected: false };
}

export async function connect(ctx: Ctx, actor: Actor, input: z.infer<typeof ConnectInput>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  checkUrlShape(ctx, input.url);
  const base = input.url.replace(/\/+$/, "").replace(/\/api$/, "");
  const boards = await api(ctx, base, input.token)<unknown[]>("GET", "/boards"); // proves the token works
  ctx.db
    .prepare("INSERT INTO raccboard_accounts (user_id, base_url, token, created_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET base_url=excluded.base_url, token=excluded.token")
    .run(actor.user.id, base, seal(ctx, input.token.trim()), now());
  return { ...status(ctx, actor), boards: Array.isArray(boards) ? boards.length : 0 };
}

export function disconnect(ctx: Ctx, actor: Actor) {
  ctx.db.prepare("DELETE FROM raccboard_accounts WHERE user_id = ?").run(actor.user.id);
}

type Board = { id: string; name: string; color?: string; archived?: number };
type Card = { id: string; list_id: string; board_id?: string; list_name?: string; title: string; description?: string; due_date?: string | null; completed?: number | boolean; archived?: number | boolean };

export async function boards(ctx: Ctx, actor: Actor) {
  const { call } = client(ctx, actor);
  const list = await call<Board[] | { boards: Board[] }>("GET", "/boards");
  const arr = Array.isArray(list) ? list : list.boards ?? [];
  return arr.filter((b) => !b.archived).map((b) => ({ id: b.id, name: b.name, color: b.color ?? null }));
}

export async function boardLists(ctx: Ctx, actor: Actor, boardId: string) {
  const { call } = client(ctx, actor);
  const b = await call<{ board: Board; lists: { id: string; name: string; archived?: number }[] }>("GET", `/boards/${encodeURIComponent(boardId)}`);
  return { board: { id: b.board.id, name: b.board.name }, lists: b.lists.filter((l) => !l.archived).map((l) => ({ id: l.id, name: l.name })) };
}

export async function searchCards(ctx: Ctx, actor: Actor, q: string) {
  const { base, call } = client(ctx, actor);
  const r = await call<{ cards: { id: string; title: string; list_name?: string; board_id?: string; board_name?: string; snippet?: string }[] }>("GET", `/search?q=${encodeURIComponent(q)}`);
  return (r.cards ?? []).slice(0, 30).map((c) => ({ ...c, url: cardUrl(base, c.board_id ?? null, c.id) }));
}

function noteLink(ctx: Ctx, origin: string, noteId: string) {
  return `${ctx.config.publicUrl ?? origin}/n/${noteId}`;
}

/** Add (or keep) the "📝 Racky: [title](url)" line at the end of the card description. */
async function addBacklink(call: ReturnType<typeof api>, cardId: string, title: string, url: string) {
  const { card } = await call<{ card: Card }>("GET", `/cards/${encodeURIComponent(cardId)}`);
  const desc = card.description ?? "";
  if (desc.includes(url)) return card;
  const line = `${MARK} [${title.replace(/[[\]]/g, "")}](${url})`;
  await call("PATCH", `/cards/${encodeURIComponent(cardId)}`, { description: desc.replace(/\s*$/, "") + (desc.trim() ? "\n\n" : "") + line });
  return card;
}

export async function linkCard(ctx: Ctx, actor: Actor, noteId: string, input: z.infer<typeof LinkInput>, origin: string) {
  requireNote(ctx, actor, noteId, "write");
  const note = getNote(ctx, actor, noteId);
  const { call } = client(ctx, actor);
  let cardId: string;
  if ("cardId" in input) {
    cardId = input.cardId;
  } else {
    const made = await call<Card | { card: Card }>("POST", `/lists/${encodeURIComponent(input.listId)}/cards`, { title: input.title || note.title });
    cardId = ("card" in made ? made.card : made).id;
  }
  const card = await addBacklink(call, cardId, note.title, noteLink(ctx, origin, noteId));
  const boardId = card.board_id ?? null;
  ctx.db
    .prepare("INSERT INTO raccboard_links (note_id, card_id, board_id, card_title, created_by, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(note_id, card_id) DO UPDATE SET card_title=excluded.card_title, board_id=COALESCE(excluded.board_id, board_id)")
    .run(noteId, cardId, boardId, card.title, actor.user.id, now());
  return linkedCards(ctx, actor, noteId);
}

export async function unlinkCard(ctx: Ctx, actor: Actor, noteId: string, cardId: string, origin: string) {
  requireNote(ctx, actor, noteId, "write");
  const r = ctx.db.prepare("DELETE FROM raccboard_links WHERE note_id = ? AND card_id = ?").run(noteId, cardId);
  if (!r.changes) throw notFound("link");
  // Best effort: take the Racky line back out of the card.
  try {
    const { call } = client(ctx, actor);
    const { card } = await call<{ card: Card }>("GET", `/cards/${encodeURIComponent(cardId)}`);
    const url = noteLink(ctx, origin, noteId);
    const desc = (card.description ?? "").split("\n").filter((l) => !(l.startsWith(MARK) && l.includes(url))).join("\n").replace(/\s*$/, "");
    if (desc !== (card.description ?? "")) await call("PATCH", `/cards/${encodeURIComponent(cardId)}`, { description: desc });
  } catch { /* card may be gone */ }
}

/** Linked cards with their live state from Raccboard (falls back to the saved title if it can't be reached). */
export async function linkedCards(ctx: Ctx, actor: Actor, noteId: string) {
  requireNote(ctx, actor, noteId, "read");
  const rows = ctx.db.prepare("SELECT * FROM raccboard_links WHERE note_id = ? ORDER BY created_at").all(noteId) as LinkRow[];
  if (!rows.length) return [];
  const a = account(ctx, actor, false);
  if (!a) return rows.map((r) => ({ cardId: r.card_id, title: r.card_title, url: null, live: false }));
  const call = api(ctx, a.base_url, reveal(ctx, a.token));
  return Promise.all(
    rows.map(async (r) => {
      try {
        const { card, checklists } = await call<{ card: Card; checklists?: { items?: { done: number | boolean }[] }[] }>("GET", `/cards/${encodeURIComponent(r.card_id)}`);
        const items = (checklists ?? []).flatMap((c) => c.items ?? []);
        const boardId = card.board_id ?? r.board_id;
        if (card.title !== r.card_title || boardId !== r.board_id)
          ctx.db.prepare("UPDATE raccboard_links SET card_title = ?, board_id = ? WHERE note_id = ? AND card_id = ?").run(card.title, boardId, noteId, r.card_id);
        return {
          cardId: r.card_id, title: card.title, url: cardUrl(a.base_url, boardId, r.card_id), live: true, list: card.list_name ?? null,
          completed: !!card.completed, archived: !!card.archived, dueDate: card.due_date ?? null,
          checklist: items.length ? { done: items.filter((i) => !!i.done).length, total: items.length } : null,
        };
      } catch (e) {
        const gone = e instanceof HttpError && e.status === 404;
        return { cardId: r.card_id, title: r.card_title, url: cardUrl(a.base_url, r.board_id, r.card_id), live: false, gone };
      }
    }),
  );
}

export function parseId(v: string) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(v)) throw badRequest("bad id");
  return v;
}
