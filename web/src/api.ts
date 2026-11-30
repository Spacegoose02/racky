// Thin client for the Racky server API. Same origin in the browser; the Tauri apps
// will set a server URL and an API token (stored in localStorage here).

export interface User { id: string; username: string; email: string | null; displayName: string | null; isAdmin: boolean }
export type Visibility = "private" | "shared" | "public";
export interface Notebook {
  id: string; slug: string; title: string; description: string; visibility: Visibility;
  ownerId: string; createdAt: string; updatedAt: string; role?: "owner" | "editor" | "viewer";
}
export type NoteKind = "note" | "memo" | "guide";
export interface Note {
  id: string; notebookId: string; slug: string; title: string; content?: string; excerpt?: string;
  tags: string[]; pinned: boolean; kind: NoteKind; visibility: "inherit" | "private" | "public";
  version: number; authorId: string; updatedBy: string | null; createdAt: string; updatedAt: string; deletedAt: string | null;
  snippet?: string;
}
export interface Revision { version: number; title: string; content?: string; size?: number; editedBy: string | null; source: string; conflict: boolean; createdAt: string }
export interface Attachment { id: string; noteId: string | null; filename: string; mime: string; size: number; url: string; createdAt: string }
export interface Token { id: string; name: string; prefix: string; scope: "read" | "write"; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; token?: string }

export interface Source {
  id: string; notebookId: string; kind: "github" | "forgejo"; url: string; repo: string; ref: string | null; paths: string[];
  hasToken: boolean; intervalHours: number; lastSyncAt: string | null; lastStatus: string | null; lastError: string | null; createdAt: string;
}
export interface SyncResult { ref: string; docs: number; created: number; updated: number; unchanged: number; removed: number; files: number }
export interface ImportResult { created: number; updated: number; attachments: number; notes: number }
export interface RbCard {
  cardId: string; title: string; url: string | null; live: boolean; gone?: boolean; list?: string | null;
  completed?: boolean; archived?: boolean; dueDate?: string | null; checklist?: { done: number; total: number } | null;
}
export interface RbSearchCard { id: string; title: string; list_name?: string; board_name?: string; url: string }

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

const TOKEN_KEY = "racky.token";
const SERVER_KEY = "racky.server";
export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  set token(v: string | null) { v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY); },
  get server() { return (localStorage.getItem(SERVER_KEY) ?? "").replace(/\/$/, ""); },
};

export const apiUrl = (path: string) => auth.server + path;

/** Attachment URLs in notes are server-relative; add the token for <img> when not using cookies. */
export function fileUrl(url: string) {
  if (!url.startsWith("/api/")) return url;
  return apiUrl(url);
}

async function request<T>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { "X-Racky-Source": "web", ...(init.headers as Record<string, string>) };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  let payload: BodyInit | undefined = init.body ?? undefined;
  if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(apiUrl("/api" + path), { ...init, method, headers, body: payload, credentials: "include" });
  if (res.status === 204) return undefined as T;
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "error", data?.message ?? res.statusText);
  return data as T;
}

const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? "?" + s : "";
};

export const api = {
  me: () => request<{ user: User; via: string; scope: string }>("GET", "/me"),
  authInfo: () => request<{ passwordLogin: boolean; proxyLogin: boolean }>("GET", "/auth"),
  login: (username: string, password: string) => request<{ user: User }>("POST", "/login", { username, password }),
  logout: () => request<void>("POST", "/logout"),

  notebooks: () => request<{ notebooks: Notebook[] }>("GET", "/notebooks").then((r) => r.notebooks),
  notebook: (id: string) => request<Notebook>("GET", `/notebooks/${encodeURIComponent(id)}`),
  createNotebook: (b: Partial<Notebook>) => request<Notebook>("POST", "/notebooks", b),
  updateNotebook: (id: string, b: Partial<Notebook>) => request<Notebook>("PATCH", `/notebooks/${id}`, b),
  deleteNotebook: (id: string) => request<void>("DELETE", `/notebooks/${id}`),

  notes: (f: { notebook?: string; tag?: string; pinned?: boolean; kind?: string; trash?: boolean; limit?: number; before?: string; full?: boolean }) =>
    request<{ notes: Note[]; nextCursor: string | null }>("GET", "/notes" + qs(f)),
  note: (id: string) => request<Note>("GET", `/notes/${id}`),
  createNote: (b: { notebookId: string; content: string; title?: string; kind?: NoteKind; pinned?: boolean; visibility?: Note["visibility"] }) =>
    request<Note>("POST", "/notes", b),
  updateNote: (id: string, b: Partial<Pick<Note, "content" | "title" | "slug" | "pinned" | "kind" | "visibility" | "notebookId">> & { baseVersion?: number }) =>
    request<{ note: Note; conflict: boolean }>("PATCH", `/notes/${id}`, b),
  deleteNote: (id: string) => request<void>("DELETE", `/notes/${id}`),
  untrash: (id: string) => request<Note>("POST", `/notes/${id}/untrash`),
  history: (id: string) => request<{ revisions: Revision[] }>("GET", `/notes/${id}/history`).then((r) => r.revisions),
  revision: (id: string, v: number) => request<Revision>("GET", `/notes/${id}/history/${v}`),
  restore: (id: string, v: number) => request<Note>("POST", `/notes/${id}/history/${v}/restore`),

  attachments: (noteId: string) => request<{ attachments: Attachment[] }>("GET", `/notes/${noteId}/attachments`).then((r) => r.attachments),
  upload: (file: File, noteId?: string) =>
    request<Attachment>("POST", (noteId ? `/notes/${noteId}/attachments` : "/attachments") + qs({ filename: file.name || "pasted" }), undefined, {
      body: file,
      headers: { "Content-Type": file.type || "application/octet-stream" },
    }),
  deleteAttachment: (id: string) => request<void>("DELETE", `/attachments/${id}`),

  search: (q: string, notebook?: string) => request<{ results: Note[] }>("GET", "/search" + qs({ q, notebook })).then((r) => r.results),
  tags: () => request<{ tags: { tag: string; count: number }[] }>("GET", "/tags").then((r) => r.tags),

  tokens: () => request<{ tokens: Token[] }>("GET", "/tokens").then((r) => r.tokens),
  createToken: (name: string, scope: "read" | "write") => request<Token>("POST", "/tokens", { name, scope }),
  revokeToken: (id: string) => request<void>("DELETE", `/tokens/${id}`),

  /** Download a notebook as a zip. With cookies the browser streams it; with a token we fetch it first. */
  downloadExport: async (notebookId: string) => {
    const url = apiUrl(`/api/notebooks/${notebookId}/export`);
    if (!auth.token) { location.href = url; return; }
    const res = await fetch(url, { headers: { Authorization: `Bearer ${auth.token}` } });
    if (!res.ok) throw new ApiError(res.status, "error", `export failed (${res.status})`);
    const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "notebook.zip";
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await res.blob()), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  },
  importInto: (notebookId: string, file: File) =>
    request<ImportResult>("POST", `/notebooks/${notebookId}/import` + qs({ filename: file.name }), undefined, {
      body: file,
      headers: { "Content-Type": file.type || "application/octet-stream" },
    }),

  sources: () => request<{ sources: Source[] }>("GET", "/sources").then((r) => r.sources),
  createSource: (b: { url: string; notebookId: string; ref?: string; paths?: string[]; token?: string; intervalHours?: number }) =>
    request<Source>("POST", "/sources", b),
  deleteSource: (id: string) => request<void>("DELETE", `/sources/${id}`),
  syncSource: (id: string) => request<SyncResult & { source: Source }>("POST", `/sources/${id}/sync`),

  raccboard: () => request<{ connected: boolean; url?: string; since?: string }>("GET", "/raccboard"),
  connectRaccboard: (url: string, token: string) => request<{ connected: boolean; url: string; boards: number }>("PUT", "/raccboard", { url, token }),
  disconnectRaccboard: () => request<void>("DELETE", "/raccboard"),
  rbBoards: () => request<{ boards: { id: string; name: string }[] }>("GET", "/raccboard/boards").then((r) => r.boards),
  rbLists: (boardId: string) => request<{ lists: { id: string; name: string }[] }>("GET", `/raccboard/boards/${encodeURIComponent(boardId)}`).then((r) => r.lists),
  rbSearch: (q: string) => request<{ cards: RbSearchCard[] }>("GET", "/raccboard/search" + qs({ q })).then((r) => r.cards),
  noteCards: (noteId: string) => request<{ cards: RbCard[] }>("GET", `/notes/${noteId}/cards`).then((r) => r.cards),
  linkCard: (noteId: string, b: { cardId: string } | { listId: string; title?: string }) =>
    request<{ cards: RbCard[] }>("POST", `/notes/${noteId}/cards`, b).then((r) => r.cards),
  unlinkCard: (noteId: string, cardId: string) => request<void>("DELETE", `/notes/${noteId}/cards/${encodeURIComponent(cardId)}`),

  publicNotebook: (slug: string) => request<{ notebook: Notebook; notes: Note[] }>("GET", `/public/${encodeURIComponent(slug)}`),
  publicNote: (nb: string, note: string) =>
    request<{ notebook: { slug: string; title: string }; note: Note }>("GET", `/public/${encodeURIComponent(nb)}/${encodeURIComponent(note)}`),
};

/** Markdown to insert for an uploaded file. */
export function attachmentMarkdown(a: Attachment) {
  const name = a.filename.replace(/[[\]]/g, "");
  if (a.mime.startsWith("image/")) return `![${name}](${a.url})`;
  if (a.mime.startsWith("video/")) return `![${name}](${a.url})`; // rendered as <video> by Markdown
  return `[📎 ${name}](${a.url})`;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

export function timeAgo(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}
