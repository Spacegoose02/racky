// Offline copy of the user's notes for the desktop and Android apps.
//
// - A local IndexedDB holds every readable notebook and note (full text), filled by the
//   server's sync feed (GET /api/sync?since=cursor, see Handoff.md "Sync protocol").
// - Reads go to the server first and fall back to this copy when the server can't be reached.
// - Writes made while offline are applied here and queued in an outbox. When the server is back,
//   the outbox is replayed in order: creates keep their client-made id, edits send the version
//   they started from (baseVersion). The server keeps the latest edit and saves the other in history.

import type { Note, Notebook, User } from "./api";

type Patch = Partial<Pick<Note, "content" | "title" | "slug" | "pinned" | "kind" | "visibility" | "notebookId" | "parentId" | "position">>;
import { extractLinks, slugify } from "./wikilinks";
import { isEmptyQuery, matchNote, parseQuery } from "./query";

export type Op =
  | { kind: "create"; id: string; body: { notebookId: string; content: string; title?: string; kind?: Note["kind"]; pinned?: boolean; visibility?: Note["visibility"]; parentId?: string | null } }
  | { kind: "update"; id: string; patch: Patch; baseVersion: number }
  | { kind: "delete"; id: string }
  | { kind: "untrash"; id: string };
type QueuedOp = Op & { seq?: number };

/** What the sync engine needs from the network layer (api.ts passes its raw calls). */
export interface Net {
  sync(since: number): Promise<{ notebooks: Notebook[]; notes: Note[]; cursor: number; more: boolean; gone?: string[]; access?: { notebooks: string[]; sharedNotes: string[] } }>;
  createNote(b: Extract<Op, { kind: "create" }>["body"] & { id: string }): Promise<Note>;
  updateNote(id: string, b: Patch & { baseVersion?: number }): Promise<{ note: Note; conflict: boolean }>;
  deleteNote(id: string): Promise<void>;
  untrash(id: string): Promise<Note>;
  /** Download an attachment (with the token). */
  file(id: string): Promise<Blob>;
}

export interface OfflineStatus { online: boolean; pending: number; syncing: boolean; lastSync: string | null; error: string | null }

const DB_NAME = "racky";
let dbp: Promise<IDBDatabase> | null = null;

function db() {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 2);
    r.onupgradeneeded = (ev) => {
      const d = r.result;
      if (ev.oldVersion < 1) {
        d.createObjectStore("notes", { keyPath: "id" });
        d.createObjectStore("notebooks", { keyPath: "id" });
        d.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true });
        d.createObjectStore("meta");
      }
      // 2: attachment files kept for offline viewing (attachments never change, so cache-first is safe)
      if (ev.oldVersion < 2) d.createObjectStore("files", { keyPath: "id" });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

const wrap = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (t: IDBTransaction) => new Promise<void>((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });

async function all<T>(store: string): Promise<T[]> {
  return wrap((await db()).transaction(store).objectStore(store).getAll()) as Promise<T[]>;
}
async function get<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  return wrap((await db()).transaction(store).objectStore(store).get(key)) as Promise<T | undefined>;
}
async function put(store: string, values: unknown[], keys?: IDBValidKey[]) {
  const t = (await db()).transaction(store, "readwrite");
  values.forEach((v, i) => t.objectStore(store).put(v, keys?.[i]));
  await done(t);
}
async function del(store: string, key: IDBValidKey) {
  const t = (await db()).transaction(store, "readwrite");
  t.objectStore(store).delete(key);
  await done(t);
}
async function drop(store: string, keys: IDBValidKey[]) {
  const t = (await db()).transaction(store, "readwrite");
  for (const k of keys) t.objectStore(store).delete(k);
  await done(t);
}
// Stream paging, same as the server (services/notes.ts listNotes): pinned first, newest first, then id.
const streamOrder = (a: Note, b: Note) =>
  Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
const noteCursor = (n: Note) => `${n.pinned ? 1 : 0}|${n.updatedAt}|${n.id}`;
function afterCursor(n: Note, cursor?: string) {
  if (!cursor) return true;
  const [p, updatedAt, id] = cursor.split("|");
  if (id === undefined) return n.updatedAt < cursor; // a plain timestamp (older cursor)
  return streamOrder({ pinned: p === "1", updatedAt, id } as Note, n) < 0;
}

const meta = {
  get: <T>(k: string) => get<T>("meta", k),
  set: (k: string, v: unknown) => put("meta", [v], [k]),
};

// ---------- status ----------
const status: OfflineStatus = { online: navigator.onLine, pending: 0, syncing: false, lastSync: null, error: null };
const listeners = new Set<(s: OfflineStatus) => void>();
const noticeListeners = new Set<(msg: string) => void>();
function emit(p: Partial<OfflineStatus>) {
  Object.assign(status, p);
  listeners.forEach((l) => l({ ...status }));
}
export const offlineStatus = {
  get: () => ({ ...status }),
  subscribe(l: (s: OfflineStatus) => void) { listeners.add(l); return () => void listeners.delete(l); },
  /** Messages worth a toast, e.g. "edited on another device". */
  onNotice(l: (msg: string) => void) { noticeListeners.add(l); return () => void noticeListeners.delete(l); },
};
const notice = (m: string) => noticeListeners.forEach((l) => l(m));

/** fetch() failed or a proxy says the server is down: treat as offline. */
export function isNetworkError(e: unknown) {
  if (e instanceof TypeError) return true;
  const s = (e as { status?: number })?.status;
  return s === 502 || s === 503 || s === 504;
}
/** Signed out, or asked to slow down: nothing sent now will get through, but the same change can later. */
const mustWait = (e: unknown) => [401, 408, 425, 429].includes((e as { status?: number })?.status ?? 0);
/** The server itself failed. It says nothing about the change, so it's worth sending again. */
const serverFailed = (e: unknown) => ((e as { status?: number })?.status ?? 0) >= 500;
export function markOffline() { if (status.online) emit({ online: false }); }
export function markOnline() { if (!status.online) emit({ online: true }); }

// ---------- local reads ----------
const local = {
  async notebooks() {
    return (await all<Notebook & { deletedAt?: string | null }>("notebooks")).filter((n) => !n.deletedAt).sort((a, b) => a.title.localeCompare(b.title));
  },
  async note(id: string) {
    return get<Note>("notes", id);
  },
  async notes(f: { notebook?: string; tag?: string; pinned?: boolean; kind?: string; trash?: boolean; limit?: number; before?: string; full?: boolean; shared?: boolean }) {
    const nbs = await all<Notebook>("notebooks");
    const mine = new Set(nbs.map((n) => n.id));
    const nbId = f.notebook ? nbs.find((n) => n.id === f.notebook || n.slug === f.notebook)?.id ?? f.notebook : undefined;
    const tag = f.tag?.toLowerCase().replace(/^#/, "");
    let list = (await all<Note>("notes")).filter((n) =>
      (f.trash ? !!n.deletedAt : !n.deletedAt) &&
      (!nbId || n.notebookId === nbId) &&
      (!tag || n.tags.some((t) => t === tag || t.startsWith(tag + "/"))) &&
      (f.pinned === undefined || n.pinned === f.pinned) &&
      (!f.kind || n.kind === f.kind) &&
      afterCursor(n, f.before) &&
      (!f.shared || !mine.has(n.notebookId)),
    );
    list.sort(streamOrder);
    const limit = f.limit ?? 50;
    const more = list.length > limit;
    list = list.slice(0, limit);
    return { notes: list, nextCursor: more ? noteCursor(list[list.length - 1]!) : null };
  },
  async tags() {
    const counts = new Map<string, number>();
    for (const n of await all<Note>("notes")) if (!n.deletedAt) for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag));
  },
  /** The smart query syntax, as close to the server's as the local copy allows. */
  async search(q: string, notebook?: string, myId = "") {
    const p = parseQuery(q);
    if (isEmptyQuery(p)) return [];
    const nbs = await all<Notebook>("notebooks");
    const words = [...p.words, ...p.phrases].map((w) => w.toLowerCase());
    const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
    const list = (await all<Note>("notes"))
      .filter((n) => (!notebook || n.notebookId === notebook) && matchNote(n, p, nbs, myId));
    if (p.sort === "title") list.sort((a, b) => a.title.localeCompare(b.title));
    else if (p.sort === "created") list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    else list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return list.slice(0, 50).map((n) => {
      if (!words.length) return n;
      const text = n.content ?? "";
      const at = Math.max(0, text.toLowerCase().indexOf(words[0]!) - 60);
      const snip = esc(text.slice(at, at + 200));
      const marked = words.reduce((s, w) => s.replace(new RegExp(`(${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"), "<mark>$1</mark>"), snip);
      return { ...n, snippet: (at > 0 ? "…" : "") + marked };
    });
  },
  async me() { return meta.get<{ user: User; via: string; scope: string }>("me"); },
  /** Same rules as the server: title, then address; the linking note's notebook wins. */
  async resolve(title: string, from?: string): Promise<LinkTarget | null> {
    const notes = (await all<Note>("notes")).filter((n) => !n.deletedAt);
    return findTitle(notes, await all<Notebook>("notebooks"), title, from);
  },
  async tree(notebookId: string) {
    const notes = (await all<Note>("notes")).filter((n) => !n.deletedAt && n.notebookId === notebookId && n.kind !== "memo");
    const ids = new Set(notes.map((n) => n.id));
    return notes
      .sort((a, b) => (a.position ?? 1e15) - (b.position ?? 1e15) || a.title.localeCompare(b.title))
      .map((n) => ({ id: n.id, title: n.title, slug: n.slug, kind: n.kind, pinned: n.pinned, parentId: n.parentId && ids.has(n.parentId) ? n.parentId : null, position: n.position ?? null, updatedAt: n.updatedAt }));
  },
  async links(id: string) {
    const notes = (await all<Note>("notes")).filter((n) => !n.deletedAt);
    const nbs = await all<Notebook>("notebooks");
    const note = notes.find((n) => n.id === id);
    if (!note) return undefined;
    const { titles, ids } = extractLinks(note.content ?? "");
    const seen = new Set<string>();
    const outgoing: { title: string; note: LinkTarget | null }[] = [];
    for (const t of titles.sort((a, b) => a.localeCompare(b))) {
      const target = findTitle(notes, nbs, t, note.notebookId);
      if (target?.id === id || (target && seen.has(target.id))) continue;
      if (target) seen.add(target.id);
      outgoing.push({ title: t, note: target });
    }
    for (const i of ids) {
      const n = notes.find((x) => x.id === i);
      if (n && !seen.has(n.id) && n.id !== id) { seen.add(n.id); outgoing.push({ title: n.title, note: target(n) }); }
    }
    const backlinks = notes
      .filter((n) => n.id !== id)
      .filter((n) => {
        const l = extractLinks(n.content ?? "");
        return l.ids.includes(id) || l.titles.some((t) => findTitle(notes, nbs, t, n.notebookId)?.id === id);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(target);
    return { outgoing, backlinks };
  },
};

export interface LinkTarget { id: string; notebookId: string; slug: string; title: string; kind: string; updatedAt: string }
const target = (n: Note): LinkTarget => ({ id: n.id, notebookId: n.notebookId, slug: n.slug, title: n.title, kind: n.kind, updatedAt: n.updatedAt });
function findTitle(notes: Note[], nbs: Notebook[], title: string, from?: string): LinkTarget | null {
  const t = title.trim();
  if (!t) return null;
  const scoped = t.match(/^([^/]+)\/(.+)$/);
  if (scoped) {
    const nb = nbs.find((b) => b.slug === slugify(scoped[1]!) || b.id === scoped[1]);
    const hit = nb && notes.find((n) => n.notebookId === nb.id && (n.slug === slugify(scoped[2]!) || n.title.toLowerCase() === scoped[2]!.trim().toLowerCase()));
    if (hit) return target(hit);
  }
  const low = t.toLowerCase(), slug = slugify(t);
  const rank = (n: Note) => (n.title.toLowerCase() === low ? 2 : 0) + (n.notebookId === from ? 1 : 0);
  const hits = notes.filter((n) => n.title.toLowerCase() === low || n.slug === slug).sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt));
  return hits[0] ? target(hits[0]) : null;
}
export { local as offlineRead };
/** Remember who this copy belongs to. Someone else signed in on this device: forget the last person's copy first. */
export async function saveMe(m: { user: User; via: string; scope: string }) {
  const prev = await meta.get<{ user: User }>("me");
  if (prev && prev.user.id !== m.user.id) await clearOffline();
  await meta.set("me", m);
}
/** Keep a note the server just returned (e.g. after opening it). */
export async function remember(notes: Note[]) {
  const full = notes.filter((n) => n.content !== undefined);
  if (full.length) await put("notes", full);
}
export async function rememberNotebooks(nbs: Notebook[]) { if (nbs.length) await put("notebooks", nbs); }

// ---------- offline writes ----------
function extractTags(md: string) {
  const s = md.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ").replace(/\[[^\]]*\]\([^)]*\)/g, " ").replace(/https?:\/\/\S+/g, " ");
  const tags = new Set<string>();
  for (const m of s.matchAll(/(^|[\s(])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu)) if (!/^\d+$/.test(m[2]!)) tags.add(m[2]!.toLowerCase());
  return [...tags].sort();
}
const deriveTitle = (c: string) => (c.split("\n").find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").trim().slice(0, 120) || "Untitled";

/** Same shape as server ids: 24 hex chars, time first so they sort by creation. */
export function newId() {
  const t = Date.now().toString(16).padStart(12, "0");
  const r = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return t + r;
}

async function enqueue(op: Op) {
  const box = await all<QueuedOp>("outbox");
  // Fold edits into a queued create or edit of the same note, so replay sends one request.
  if (op.kind === "update") {
    const create = box.find((o) => o.kind === "create" && o.id === op.id) as Extract<QueuedOp, { kind: "create" }> | undefined;
    if (create) {
      Object.assign(create.body, op.patch);
      await put("outbox", [create]);
      return;
    }
    const prev = box.find((o) => o.kind === "update" && o.id === op.id) as Extract<QueuedOp, { kind: "update" }> | undefined;
    if (prev) {
      prev.patch = { ...prev.patch, ...op.patch };
      await put("outbox", [prev]);
      return;
    }
  }
  await put("outbox", [op]);
  emit({ pending: (await all("outbox")).length });
}

export async function createLocal(body: Extract<Op, { kind: "create" }>["body"], userId: string): Promise<Note> {
  const now = new Date().toISOString();
  const id = newId();
  const note: Note = {
    id, notebookId: body.notebookId, slug: id, title: body.title || deriveTitle(body.content), content: body.content,
    tags: extractTags(body.content), pinned: !!body.pinned, kind: body.kind ?? "note", visibility: body.visibility ?? "inherit",
    version: 1, authorId: userId, updatedBy: userId, createdAt: now, updatedAt: now, deletedAt: null, parentId: body.parentId ?? null, position: null,
  };
  await put("notes", [note]);
  await enqueue({ kind: "create", id, body: { ...body } });
  return note;
}

export async function updateLocal(id: string, patch: Patch & { baseVersion?: number }): Promise<Note> {
  const n = await local.note(id);
  if (!n) throw new Error("This note isn't saved on this device yet, so it can't be changed offline.");
  const { baseVersion, ...p } = patch;
  const next: Note = { ...n, ...p, updatedAt: new Date().toISOString() };
  if (p.content !== undefined) {
    next.tags = extractTags(p.content);
    if (!p.title) next.title = deriveTitle(p.content);
  }
  await put("notes", [next]);
  await enqueue({ kind: "update", id, patch: p, baseVersion: baseVersion ?? n.version });
  return next;
}

export async function deleteLocal(id: string, restore = false) {
  const n = await local.note(id);
  if (n) await put("notes", [{ ...n, deletedAt: restore ? null : new Date().toISOString() }]);
  await enqueue({ kind: restore ? "untrash" : "delete", id });
  return n;
}

// ---------- sync ----------
let running: Promise<void> | null = null;

/** Send queued offline changes, then pull everything that changed on the server. */
export function syncNow(net: Net): Promise<void> {
  return (running ??= (async () => {
    emit({ syncing: true });
    try {
      const waiting = await flush(net);
      let cursor = (await meta.get<number>("cursor")) ?? 0;
      for (;;) {
        const r = await net.sync(cursor);
        await rememberNotebooks(r.notebooks);
        // Don't overwrite a note that still has unsent local edits.
        const pendingIds = new Set((await all<QueuedOp>("outbox")).map((o) => o.id));
        await put("notes", r.notes.filter((n) => !pendingIds.has(n.id)));
        // Purged from the trash, or moved into a notebook this person can't read.
        if (r.gone?.length) await drop("notes", r.gone.filter((id) => !pendingIds.has(id)));
        cursor = r.cursor;
        await meta.set("cursor", cursor);
        if (!r.more) {
          if (r.access) await prune(r.access, pendingIds);
          break;
        }
      }
      emit({ online: true, lastSync: new Date().toISOString(), error: waiting ? "The server had a problem saving some changes. They are kept on this device and sent again." : null });
      void prefetchImages(net);
    } catch (e) {
      if (isNetworkError(e)) emit({ online: false });
      else emit({ error: (e as Error).message });
    } finally {
      emit({ syncing: false, pending: (await all("outbox")).length });
      running = null;
    }
  })());
}

/** Drop notebooks and notes this person can no longer read (unshared, removed from a notebook). */
async function prune(access: { notebooks: string[]; sharedNotes: string[] }, keep: Set<string>) {
  const nbs = new Set(access.notebooks);
  const shared = new Set(access.sharedNotes);
  const t = (await db()).transaction(["notes", "notebooks"], "readwrite");
  for (const n of await wrap(t.objectStore("notebooks").getAll()) as Notebook[]) if (!nbs.has(n.id)) t.objectStore("notebooks").delete(n.id);
  for (const n of await wrap(t.objectStore("notes").getAll()) as Note[])
    if (!nbs.has(n.notebookId) && !shared.has(n.id) && !keep.has(n.id)) t.objectStore("notes").delete(n.id);
  await done(t);
}

/**
 * Replay the outbox in order. A change leaves it only once the server took it or refused it for good (note gone, no
 * access, not valid). Answers how many are still waiting because the server failed on them.
 */
async function flush(net: Net) {
  const box = (await all<QueuedOp>("outbox")).sort((a, b) => a.seq! - b.seq!);
  // Notes with a change that has to wait: later changes to them, and pages put under them, wait too.
  const held = new Set<string>();
  let waiting = 0;
  for (const op of box) {
    const parent = op.kind === "create" ? op.body.parentId : op.kind === "update" ? op.patch.parentId : null;
    if (held.has(op.id) || (parent && held.has(parent))) {
      held.add(op.id);
      waiting++;
      continue;
    }
    try {
      if (op.kind === "create") await remember([await net.createNote({ ...op.body, id: op.id })]);
      else if (op.kind === "update") {
        const r = await net.updateNote(op.id, { ...op.patch, baseVersion: op.baseVersion });
        await remember([r.note]);
        if (r.conflict) notice(`"${r.note.title}" was also edited on another device. Your version was kept; the other one is in its history.`);
      } else if (op.kind === "delete") await net.deleteNote(op.id);
      else await remember([await net.untrash(op.id)]);
    } catch (e) {
      if (isNetworkError(e) || mustWait(e)) throw e; // offline, signed out or slowed down: keep everything for later
      if (serverFailed(e)) {
        // One change the server chokes on must not hold up the others.
        held.add(op.id);
        waiting++;
        continue;
      }
      // The server refused it (e.g. note deleted elsewhere, no access). Drop it so the queue moves on.
      notice(`A change made offline couldn't be saved: ${(e as Error).message}`);
    }
    await del("outbox", op.seq!);
    emit({ pending: status.pending > 0 ? status.pending - 1 : 0 });
  }
  return waiting;
}

/** Start background sync: now, every minute, when the network returns and when the app comes back to the front. */
export function startSync(net: Net) {
  const run = () => void syncNow(net);
  run();
  const timer = setInterval(run, 60_000);
  const onOnline = () => { emit({ online: true }); run(); };
  const onVisible = () => { if (document.visibilityState === "visible") run(); };
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", markOffline);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    clearInterval(timer);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", markOffline);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/** Forget everything on this device (sign out). */
export async function clearOffline() {
  const d = await db();
  const stores = ["notes", "notebooks", "outbox", "meta", "files"];
  const t = d.transaction(stores, "readwrite");
  for (const s of stores) t.objectStore(s).clear();
  await done(t);
}

// ---------- attachment files ----------
interface FileRow { id: string; blob: Blob; size: number; at: string }
const MAX_FILE = 25 * 1024 * 1024;
const PREFETCH_BUDGET = 300 * 1024 * 1024;
export const attachmentId = (url: string) => url.match(/\/api\/attachments\/([0-9a-f]{24})(?:[/?#]|$)/)?.[1] ?? null;

/** An attachment from the device copy, or downloaded (and kept) when it isn't there yet. */
export async function offlineFile(id: string, download: () => Promise<Blob>): Promise<Blob> {
  const hit = await get<FileRow>("files", id).catch(() => undefined);
  if (hit) return hit.blob;
  const blob = await download();
  if (blob.size <= MAX_FILE) await put("files", [{ id, blob, size: blob.size, at: new Date().toISOString() } satisfies FileRow]).catch(() => {});
  return blob;
}

let prefetching = false;
/** After a sync, keep pictures that notes show on the device too (up to a budget), so they show offline. */
async function prefetchImages(net: Net) {
  if (prefetching) return;
  prefetching = true;
  try {
    const have = new Map((await all<FileRow>("files")).map((f) => [f.id, f.size]));
    let used = [...have.values()].reduce((a, b) => a + b, 0);
    const notes = (await all<Note>("notes")).filter((n) => !n.deletedAt).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const n of notes) {
      for (const m of (n.content ?? "").matchAll(/!\[[^\]]*\]\((\/api\/attachments\/[0-9a-f]{24})[^)]*\)/g)) {
        const id = attachmentId(m[1]!)!;
        if (have.has(id)) continue;
        if (used > PREFETCH_BUDGET || !status.online) return;
        try {
          const blob = await offlineFile(id, () => net.file(id));
          have.set(id, blob.size);
          used += blob.size;
        } catch (e) {
          if (isNetworkError(e)) return;
          have.set(id, 0); // gone or not allowed: skip it this round
        }
      }
    }
  } finally {
    prefetching = false;
  }
}
