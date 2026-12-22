import type { PropDef, PropValue } from "./props";
import { decryptDeep, encryptFile, encryptNoteWrite, noteNotebook, rekey, remembersKey, setKey, type Encryption, type NotebookCipher } from "./crypto";
// Thin client for the Racky server API. Same origin in the browser; the Tauri apps
// will set a server URL and an API token (stored in localStorage here).

import { isApp } from "./platform";
import {
  createLocal, deleteLocal, isNetworkError, markOffline, markOnline, offlineRead, remember, rememberNotebooks, saveMe,
  startSync, syncNow, updateLocal, clearOffline, attachmentId, offlineFile, type Net,
} from "./offline";

export interface User { id: string; username: string; email: string | null; displayName: string | null; isAdmin: boolean }
export type Visibility = "private" | "shared" | "public";
/** A notebook in the trash, and how many notes come back with it. */
export interface DeletedNotebook extends Notebook { deletedAt: string; noteCount: number }
export interface Notebook {
  id: string; slug: string; title: string; description: string; visibility: Visibility;
  ownerId: string; createdAt: string; updatedAt: string; role?: Role; encryption?: Encryption | null;
  /** Your own sidebar: Notebooks (everyday) or Guides (repo docs and reference), and pinned to the top. */
  section?: "notebooks" | "guides"; sidebarPinned?: boolean;
}
export type NoteKind = "note" | "memo" | "guide";
export interface Note {
  id: string; notebookId: string; slug: string; title: string; content?: string; excerpt?: string;
  tags: string[]; pinned: boolean; kind: NoteKind; visibility: "inherit" | "private" | "public";
  version: number; authorId: string; updatedBy: string | null; createdAt: string; updatedAt: string; deletedAt: string | null;
  snippet?: string;
  /** From GET /notes/:id: your access to this note. */
  access?: Role;
  /** The page this one sits under, and its order among siblings. */
  parentId?: string | null; position?: number | null;
  /** From GET /notes/:id: the pages above it, top first. */
  ancestors?: { id: string; title: string; slug: string }[];
  /** From GET /notes/:id: comment threads not yet resolved. */
  openComments?: number;
}
export interface PersonRef { id: string; username: string; displayName: string | null }
export interface Comment {
  id: string; noteId: string; parentId: string | null; body: string; quote: string | null; author: PersonRef | null;
  createdAt: string; updatedAt: string; resolvedAt: string | null; resolvedBy: PersonRef | null; canEdit: boolean; canDelete: boolean;
}
export interface Notice {
  id: string; kind: "mention" | "comment" | "reply"; noteId: string | null; noteTitle: string | null; commentId: string | null;
  actor: PersonRef | null; excerpt: string; createdAt: string; readAt: string | null;
}
export interface GraphData {
  nodes: { id: string; title: string; notebookId?: string; slug?: string; kind?: string; tags?: string[]; wanted?: boolean }[];
  edges: { from: string; to: string }[];
}
export interface SavedSearch { id: string; name: string; query: string; position: number | null; createdAt: string }
export interface Template extends Note { templateName: string | null }
export interface Prefs { dailyNotebook: string | null; dailyTemplate: string | null }
export interface TreePage { id: string; title: string; slug: string; kind: string; pinned: boolean; parentId: string | null; position: number | null; updatedAt: string }
/** A layout proposed by Organize with AI. A group with a title becomes a section page; without one, its pages stay where they are, in that spot. */
export interface OrganizePlan {
  parentId: string | null;
  overview: { title: string; intro: string } | null;
  overviewId: string | null;
  groups: { title: string | null; summary: string; pages: { id: string; blurb: string }[] }[];
}
export interface LinkTarget { id: string; notebookId: string; slug: string; title: string; kind: string; updatedAt: string; pinned?: boolean }
export interface NoteLinks { outgoing: { title: string; note: LinkTarget | null }[]; backlinks: LinkTarget[] }
export interface KnowledgeBase {
  notebooks: { id: string; title: string; slug: string; description: string; mine: boolean; notes: LinkTarget[] }[];
  recent: LinkTarget[];
  mostLinked: (LinkTarget & { links: number })[];
  wanted: { title: string; count: number }[];
  tags: { tag: string; count: number }[];
  total: number;
}
export interface OneNoteBook { id: string; name: string; imported: boolean; sections: { id: string; name: string; group: string | null; modified: string | null }[] }
export interface OneNoteJob {
  state: "running" | "done" | "error"; sections: number; sectionsDone: number; pages: number; created: number; updated: number;
  skipped: number; failed: number; attachments: number; current: string | null; errors: string[]; startedAt: string; finishedAt: string | null;
}
export interface OneNoteStatus { configured: boolean; connected: boolean; account: string | null; signingIn: boolean; job: OneNoteJob | null }
export interface Person { id: string; username: string; displayName: string | null }
export type ShareRole = "viewer" | "commenter" | "editor";
export type Role = "owner" | "editor" | "commenter" | "viewer";
/** Owners and editors change things; commenters and viewers only read (commenters can also comment). */
export const canWrite = (r: Role | null | undefined) => r === "owner" || r === "editor";
export const canComment = (r: Role | null | undefined) => r === "owner" || r === "editor" || r === "commenter";
export interface Member extends Person { role: ShareRole }
export interface Account {
  id: string; username: string; displayName: string | null; email: string | null; isAdmin: boolean; disabled: boolean;
  hasPassword: boolean; proxyUsername: string | null; createdAt: string; lastSeenAt: string | null;
}
export interface Revision { version: number; title: string; content?: string; size?: number; editedBy: string | null; source: string; conflict: boolean; createdAt: string }
export interface Attachment {
  id: string; noteId: string | null; filename: string; mime: string; size: number; url: string; createdAt: string;
  /** Whether search can find words inside it: pending | done | none | error. */
  textStatus?: string; textMethod?: string | null;
}
export interface Token { id: string; name: string; prefix: string; scope: "read" | "write"; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; token?: string }

export interface Source {
  id: string; notebookId: string; kind: "github" | "forgejo"; url: string; repo: string; ref: string | null; paths: string[];
  hasToken: boolean; intervalHours: number; lastSyncAt: string | null; lastStatus: string | null; lastError: string | null; createdAt: string;
  /** Builds a doc site: landing page and sections. */
  site?: boolean;
}
/** A notebook whose site has a landing page (usually one per repo), for the Docs sites page. */
export interface DocsSite {
  notebook: { id: string; slug: string; title: string; visibility: string };
  title: string; logo: string | null; tagline: string; image: string | null; version: string | null; repo: string | null;
  updatedAt: string; sync: { at: string | null; status: string | null; error: string | null } | null;
}
/** A GitHub or Forgejo account Racky checks for new repos. */
export interface Watch {
  id: string; kind: "github" | "forgejo"; url: string; account: string; visibility: "private" | "public"; hasToken: boolean;
  repos: number; intervalHours: number; lastCheckAt: string | null; lastStatus: string | null; lastError: string | null; createdAt: string;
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
  set server(v: string) { v ? localStorage.setItem(SERVER_KEY, v.trim().replace(/\/+$/, "")) : localStorage.removeItem(SERVER_KEY); },
};

/** The Racky server's web address (the page's own origin in a browser, the configured server in the apps). */
export const serverOrigin = () => auth.server || location.origin;

export const apiUrl = (path: string) => auth.server + path;

/** Attachment URLs in notes are server-relative; add the token for <img> when not using cookies. */
export function fileUrl(url: string) {
  if (!url.startsWith("/api/")) return url;
  if (shareToken && url.startsWith("/api/attachments/")) url += (url.includes("?") ? "&" : "?") + "s=" + encodeURIComponent(shareToken);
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

const net = {
  me: () => request<{ user: User; via: string; scope: string }>("GET", "/me"),
  authInfo: () => request<{ passwordLogin: boolean; proxyLogin: boolean }>("GET", "/auth"),
  login: (username: string, password: string) => request<{ user: User }>("POST", "/login", { username, password }),
  loginApp: (username: string, password: string, device: string) =>
    request<{ user: User; token: string }>("POST", "/login/app", { username, password, device }),
  logout: () => request<void>("POST", "/logout"),

  notebooks: () => request<{ notebooks: Notebook[] }>("GET", "/notebooks").then((r) => r.notebooks),
  notebook: (id: string) => request<Notebook>("GET", `/notebooks/${encodeURIComponent(id)}`),
  setSidebar: (id: string, b: { section?: "notebooks" | "guides" | null; pinned?: boolean }) =>
    request<{ section: "notebooks" | "guides"; sidebarPinned: boolean }>("PUT", `/notebooks/${id}/sidebar`, b),
  createNotebook: (b: Partial<Notebook>) => request<Notebook>("POST", "/notebooks", b),
  updateNotebook: (id: string, b: Partial<Notebook>) => request<Notebook>("PATCH", `/notebooks/${id}`, b),
  deleteNotebook: (id: string) => request<void>("DELETE", `/notebooks/${id}`),
  deletedNotebooks: () => request<{ notebooks: DeletedNotebook[] }>("GET", "/notebooks?trash=true").then((r) => r.notebooks),
  restoreNotebook: (id: string) => request<Notebook>("POST", `/notebooks/${id}/restore`),

  notes: (f: { notebook?: string; tag?: string; pinned?: boolean; kind?: string; trash?: boolean; limit?: number; before?: string; full?: boolean; shared?: boolean }) =>
    request<{ notes: Note[]; nextCursor: string | null }>("GET", "/notes" + qs(f)),
  note: (id: string) => request<Note>("GET", `/notes/${id}`),
  createNote: (b: { notebookId: string; content: string; title?: string; kind?: NoteKind; pinned?: boolean; visibility?: Note["visibility"]; parentId?: string | null }) =>
    request<Note>("POST", "/notes", b),
  updateNote: (id: string, b: Partial<Pick<Note, "content" | "title" | "slug" | "pinned" | "kind" | "visibility" | "notebookId" | "parentId" | "position">> & { baseVersion?: number }) =>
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
  comments: (noteId: string) => request<{ comments: Comment[] }>("GET", `/notes/${noteId}/comments`).then((r) => r.comments),
  addComment: (noteId: string, b: { body: string; parentId?: string | null; quote?: string | null }) => request<Comment>("POST", `/notes/${noteId}/comments`, b),
  updateComment: (id: string, b: { body?: string; resolved?: boolean }) => request<Comment>("PATCH", `/comments/${id}`, b),
  deleteComment: (id: string) => request<void>("DELETE", `/comments/${id}`),
  notifications: (unread?: boolean) => request<{ notifications: Notice[]; unread: number }>("GET", "/notifications" + qs({ unread: unread ? 1 : undefined })),
  unreadCount: () => request<{ unread: number }>("GET", "/notifications/count").then((r) => r.unread),
  markRead: (b: { ids?: string[]; all?: boolean }) => request<{ unread: number }>("POST", "/notifications/read", b).then((r) => r.unread),
  savedSearches: () => request<{ searches: SavedSearch[] }>("GET", "/searches").then((r) => r.searches),
  saveSearch: (b: { name: string; query: string; position?: number | null }) => request<SavedSearch>("POST", "/searches", b),
  updateSavedSearch: (id: string, b: Partial<{ name: string; query: string; position: number | null }>) => request<SavedSearch>("PATCH", `/searches/${id}`, b),
  deleteSavedSearch: (id: string) => request<void>("DELETE", `/searches/${id}`),
  templates: () => request<{ templates: Template[] }>("GET", "/templates").then((r) => r.templates),
  fromTemplate: (b: { templateId: string; notebookId: string; title?: string; parentId?: string | null; date?: string; time?: string }) =>
    request<Note>("POST", "/notes/from-template", b),
  daily: (date: string, time?: string) => request<{ note: Note; created: boolean; date: string }>("POST", "/daily", { date, time }),
  findDaily: (date: string) => request<{ note: Note | null; date: string }>("GET", "/daily" + qs({ date })),
  dailyDays: (month?: string) => request<{ notebookId: string | null; days: { date: string; id: string }[] }>("GET", "/daily" + qs({ month })),
  prefs: () => request<Prefs>("GET", "/me/prefs"),
  savePrefs: (b: Partial<Prefs>) => request<Prefs>("PUT", "/me/prefs", b),

  resolve: (title: string, from?: string) => request<{ note: LinkTarget | null }>("GET", "/resolve" + qs({ title, from })).then((r) => r.note),
  links: (id: string) => request<NoteLinks>("GET", `/notes/${id}/links`),
  kb: () => request<KnowledgeBase>("GET", "/kb"),
  graph: (notebook?: string) => request<GraphData>("GET", "/graph" + qs({ notebook })),
  attachmentText: (id: string) => request<{ status: string; method: string | null; chars: number; error: string | null; text: string }>("GET", `/attachments/${id}/text`),
  adminFiles: () => request<{ tools: { pdftotext: boolean; pdftoppm: boolean; tesseract: boolean }; total: number; rows: { status: string; method: string | null; n: number }[] }>("GET", "/admin/files"),
  reindexFiles: (all: boolean) => request<{ ok: boolean }>("POST", "/admin/files/reindex", { all }),
  tree: (notebookId: string) => request<{ pages: TreePage[] }>("GET", `/notebooks/${notebookId}/tree`).then((r) => r.pages),
  /** Put pages in this order under one parent (null = top level); pages from elsewhere in the notebook move there. */
  reorderPages: (notebookId: string, parentId: string | null, ids: string[]) =>
    request<{ pages: TreePage[] }>("PUT", `/notebooks/${notebookId}/order`, { parentId, ids }).then((r) => r.pages),
  /** Organize with AI: a proposed layout for the pages under parentId (null = the notebook's top level). Changes nothing. */
  proposeOrganize: (notebookId: string, parentId: string | null) =>
    request<{ plan: OrganizePlan; pages: { id: string; title: string; subPages: number }[] }>("POST", `/notebooks/${notebookId}/organize`, { parentId }),
  applyOrganize: (notebookId: string, plan: OrganizePlan) =>
    request<{ overviewId: string | null; sections: string[]; pages: TreePage[] }>("POST", `/notebooks/${notebookId}/organize/apply`, { plan }),

  capture: () => request<CaptureOverview>("GET", "/capture"),
  setCaptureNotebook: (notebookId: string | null) => request<CaptureOverview>("PUT", "/capture/prefs", { notebookId }),
  createEmailHook: (b: { name?: string; notebookId?: string | null; allowedSenders?: string[] }) => request<CaptureHook & { token: string; path: string }>("POST", "/capture/email", b),
  rotateHook: (id: string) => request<CaptureHook & { token: string; path: string }>("POST", `/capture/hooks/${id}/rotate`),
  updateHook: (id: string, b: { name?: string; notebookId?: string | null; allowedSenders?: string[] }) => request<CaptureHook>("PATCH", `/capture/hooks/${id}`, b),
  createChatHook: (b: { name?: string; notebookId?: string | null }) => request<CaptureHook & { token: string; path: string }>("POST", "/capture/chat", b),
  createTelegram: (b: { botToken: string; notebookId?: string | null }) => request<CaptureHook>("POST", "/capture/telegram", b),
  createDiscord: (b: { applicationId: string; publicKey: string; botToken: string; notebookId?: string | null }) => request<CaptureHook & { path: string }>("POST", "/capture/discord", b),
  relinkHook: (id: string) => request<CaptureHook>("POST", `/capture/hooks/${id}/relink`),
  deleteHook: (id: string) => request<void>("DELETE", `/capture/hooks/${id}`),
  clip: (b: { url: string; title?: string; mode?: "page" | "selection" | "bookmark"; html?: string; text?: string; comment?: string; notebookId?: string; tags?: string[] }) =>
    request<Note>("POST", "/clip", b),
  transcribe: (attachmentId: string) => request<{ text: string }>("POST", `/attachments/${attachmentId}/transcribe`).then((r) => r.text),
  transcription: () => request<TranscriptionSettings>("GET", "/admin/transcription"),
  saveTranscription: (b: { url?: string; key?: string | null; model?: string; language?: string }) => request<TranscriptionSettings>("PUT", "/admin/transcription", b),
  liveTicket: (noteId: string) => request<{ ticket: string; path: string; canWrite: boolean; editors: string[] }>("POST", `/notes/${noteId}/live`),
  askStatus: () => request<{ enabled: boolean; provider: string; model: string }>("GET", "/ask"),
  addDemo: (b: { publicSite?: boolean; repoDocs?: boolean }) => request<{ made: { title: string; slug: string; id: string }[]; skipped: string[] }>("POST", "/admin/demo", b),
  aiSettings: () => request<AiSettings>("GET", "/admin/ai"),
  saveAi: (b: Partial<Omit<AiSettings, "hasKey" | "enabled">> & { key?: string | null }) => request<AiSettings>("PUT", "/admin/ai", b),

  adminSettings: () => request<{ onenoteClientId: string; onenoteClientIdFromEnv: boolean }>("GET", "/admin/settings"),
  saveAdminSettings: (b: { onenoteClientId?: string }) => request<{ onenoteClientId: string; onenoteClientIdFromEnv: boolean }>("PUT", "/admin/settings", b),
  onenote: () => request<OneNoteStatus>("GET", "/onenote"),
  onenoteSignIn: () => request<{ userCode: string; verificationUri: string; expiresIn: number; interval: number }>("POST", "/onenote/signin"),
  onenotePoll: () => request<{ status: "pending" | "connected" | "expired" | "declined" | "idle"; account?: string | null }>("POST", "/onenote/signin/poll"),
  onenoteDisconnect: () => request<void>("DELETE", "/onenote"),
  onenoteNotebooks: () => request<{ notebooks: OneNoteBook[] }>("GET", "/onenote/notebooks").then((r) => r.notebooks),
  onenoteImport: (b: { sections: { id: string; name: string; group: string | null; notebookId: string; notebookName: string }[]; targetNotebookId?: string; tagSections?: boolean }) =>
    request<{ job: OneNoteJob }>("POST", "/onenote/import", b).then((r) => r.job),

  account: () => request<Account>("GET", "/me/account"),
  changePassword: (password: string, current?: string) => request<void>("PUT", "/me/password", { password, current }),
  signOutEverywhere: () => request<{ sessions: number; tokens: number }>("POST", "/me/signout-everywhere"),
  linkTinyauth: (username: string, password: string) => request<Account>("POST", "/me/link", { username, password }),
  people: () => request<{ users: Person[] }>("GET", "/users").then((r) => r.users),
  adminUsers: () => request<{ users: Account[] }>("GET", "/admin/users").then((r) => r.users),
  adminCreateUser: (b: { username: string; password?: string; displayName?: string; email?: string; isAdmin?: boolean; proxyUsername?: string }) =>
    request<Account>("POST", "/admin/users", b),
  adminUpdateUser: (id: string, b: Partial<{ username: string; password: string; displayName: string | null; email: string | null; isAdmin: boolean; disabled: boolean; proxyUsername: string | null }>) =>
    request<Account>("PATCH", `/admin/users/${id}`, b),
  adminMerge: (id: string, intoId: string) => request<Account>("POST", `/admin/users/${id}/merge`, { intoId }),

  members: (notebookId: string) => request<{ owner: Person; members: Member[] }>("GET", `/notebooks/${notebookId}/members`),
  setMember: (notebookId: string, userId: string, role: ShareRole) =>
    request<{ owner: Person; members: Member[] }>("PUT", `/notebooks/${notebookId}/members/${userId}`, { role }),
  removeMember: (notebookId: string, userId: string) => request<void>("DELETE", `/notebooks/${notebookId}/members/${userId}`),
  noteShares: (noteId: string) => request<{ shares: Member[] }>("GET", `/notes/${noteId}/shares`).then((r) => r.shares),
  setNoteShare: (noteId: string, userId: string, role: ShareRole) =>
    request<{ shares: Member[] }>("PUT", `/notes/${noteId}/shares/${userId}`, { role }).then((r) => r.shares),
  removeNoteShare: (noteId: string, userId: string) => request<void>("DELETE", `/notes/${noteId}/shares/${userId}`),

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
  /**
   * Import several files at once (picked, dropped or a whole folder). One .zip or .md goes up as is;
   * anything else is zipped together here so markdown finds the pictures it links to, and files no
   * note links to (pictures, PDFs, ...) each become a note of their own.
   */
  importFiles: async (notebookId: string, files: File[], opts: { pdf?: "pages" | "file" } = {}): Promise<ImportResult> => {
    if (files.length === 1 && /\.(zip|md|markdown|txt)$/i.test(files[0]!.name)) return net.importInto(notebookId, files[0]!);
    const { zipSync } = await import("fflate");
    const entries: Record<string, [Uint8Array, { level: 0 }]> = {};
    for (const f of files) {
      let name = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name || "file";
      for (let i = 2; name in entries; i++) name = name.replace(/(\.[^./]+)?$/, (ext) => ` (${i})${ext}`);
      entries[name] = [new Uint8Array(await f.arrayBuffer()), { level: 0 }]; // already-compressed pictures: store, don't deflate
    }
    const zip = zipSync(entries);
    return request<ImportResult>("POST", `/notebooks/${notebookId}/import` + qs({ filename: "files.zip", loose: "1", ...(opts.pdf === "file" ? { pdf: "file" } : {}) }), undefined, {
      body: new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }),
      headers: { "Content-Type": "application/zip" },
    });
  },

  /** Import from a link: a GitHub/Forgejo file, folder or repo, or a public page, notebook or share link on another Racky. */
  importLink: (notebookId: string, b: { url: string; token?: string; pdf?: "pages" | "file" }) =>
    request<ImportResult & { source: "github" | "forgejo" | "racky"; title: string }>("POST", `/notebooks/${notebookId}/import-link`, b),

  sources: () => request<{ sources: Source[] }>("GET", "/sources").then((r) => r.sources),
  createSource: (b: { url: string; notebookId: string; ref?: string; paths?: string[]; token?: string; intervalHours?: number }) =>
    request<Source>("POST", "/sources", b),
  deleteSource: (id: string) => request<void>("DELETE", `/sources/${id}`),
  docsSites: () => request<{ sites: DocsSite[] }>("GET", "/sites").then((r) => r.sites),
  addDocsSite: (b: { url: string; visibility?: "private" | "public"; token?: string }) =>
    request<{ notebook: Notebook; source: Source }>("POST", "/sites", b),
  watches: () => request<{ watches: Watch[] }>("GET", "/watches").then((r) => r.watches),
  addWatch: (b: { url: string; visibility?: "private" | "public"; token?: string; includeExisting?: boolean }) =>
    request<{ watch: Watch; added: { repo: string; notebook: string }[] }>("POST", "/watches", b),
  checkWatch: (id: string) => request<{ watch: Watch; added: { repo: string; notebook: string }[] }>("POST", `/watches/${id}/check`),
  deleteWatch: (id: string) => request<void>("DELETE", `/watches/${id}`),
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

  publicNotebook: (slug: string, version?: string) =>
    request<PublicSite>("GET", `/public/${encodeURIComponent(slug)}${version ? `/v/${encodeURIComponent(version)}` : ""}`),
  publicNote: (nb: string, note: string, version?: string) =>
    request<{ notebook: { slug: string; title: string }; note: Note; site?: Site; version?: SiteVersion }>(
      "GET",
      `/public/${encodeURIComponent(nb)}${version ? `/v/${encodeURIComponent(version)}` : ""}/${encodeURIComponent(note)}`,
    ),
  publicSearch: (nb: string, q: string, version?: string) =>
    request<{ results: { slug: string; title: string; snippet: string }[] }>("GET", `/public/${encodeURIComponent(nb)}/search${qs({ q, v: version })}`),
  shareLinks: (t: { noteId?: string; notebookId?: string }) =>
    request<{ links: ShareLink[] }>("GET", t.noteId ? `/notes/${t.noteId}/share-links` : `/notebooks/${t.notebookId}/share-links`).then((r) => r.links),
  createShareLink: (b: { noteId?: string; notebookId?: string; label?: string; expiresInDays?: number | null }) =>
    request<ShareLink & { token: string }>("POST", "/share-links", b),
  revokeShareLink: (id: string) => request<ShareLink>("DELETE", `/share-links/${id}`),
  openShare: (token: string) => request<SharedView>("GET", `/s/${encodeURIComponent(token)}`),
  openShareNote: (token: string, ref: string) => request<{ note: Note }>("GET", `/s/${encodeURIComponent(token)}/${encodeURIComponent(ref)}`),
  activity: (nb: string, before?: number) => request<{ entries: AuditEntry[]; nextBefore: number | null }>("GET", `/notebooks/${encodeURIComponent(nb)}/activity${qs({ before })}`),
  auditLog: (f: { before?: number; actor?: string; action?: string } = {}) =>
    request<{ entries: AuditEntry[]; nextBefore: number | null }>("GET", `/admin/audit${qs(f)}`),
  backups: () => request<{ backups: Backup[] }>("GET", "/admin/backups").then((r) => r.backups),
  backupNow: () => request<{ file: string }>("POST", "/admin/backup"),
  restoreBackup: (name: string) => request<{ restored: string; safetyCopy: string }>("POST", `/admin/backups/${encodeURIComponent(name)}/restore`),
  database: (nb: string) => request<Database>("GET", `/notebooks/${encodeURIComponent(nb)}/database`),
  setProps: (nb: string, props: Omit<PropDef, "guessed">[]) => request<{ props: PropDef[] }>("PUT", `/notebooks/${encodeURIComponent(nb)}/props`, { props }),
  createView: (nb: string, v: { name: string; layout: DbView["layout"]; config?: DbView["config"] }) =>
    request<DbView>("POST", `/notebooks/${encodeURIComponent(nb)}/views`, v),
  updateView: (id: string, v: Partial<Pick<DbView, "name" | "layout" | "config" | "position">>) => request<DbView>("PATCH", `/views/${id}`, v),
  deleteView: (id: string) => request<void>("DELETE", `/views/${id}`),
  setNoteProps: (id: string, set: Record<string, PropValue | number | boolean | null>) =>
    request<{ note: Note; props: Record<string, PropValue> }>("PATCH", `/notes/${id}/props`, { set }),
  site: (nb: string) => request<{ site: Site; versions: SiteVersion[] }>("GET", `/notebooks/${encodeURIComponent(nb)}/site`),
  updateSite: (nb: string, patch: Partial<Site>) =>
    request<{ site: Site; versions: SiteVersion[] }>("PATCH", `/notebooks/${encodeURIComponent(nb)}/site`, patch),
  publishVersion: (nb: string, label: string, notes?: string) =>
    request<SiteVersion>("POST", `/notebooks/${encodeURIComponent(nb)}/versions`, { label, notes }),
  deleteVersion: (nb: string, label: string) =>
    request<void>("DELETE", `/notebooks/${encodeURIComponent(nb)}/versions/${encodeURIComponent(label)}`),
};

/**
 * True when this device keeps an offline copy: always in the apps; in a browser when Racky is installed as an
 * app (unless turned off) or turned on in Settings > This device. Takes effect on the next load.
 */
export const offlineChoice = () => localStorage.getItem("racky.offline") as "1" | "0" | null;
export const installedPwa = () =>
  typeof matchMedia !== "undefined" && (matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);
export const offlineEnabled = isApp || offlineChoice() === "1" || (offlineChoice() !== "0" && installedPwa());

const syncNet: Net = {
  sync: (since) => request("GET", "/sync" + qs({ since, limit: 500 }), undefined, { headers: { "X-Racky-Source": "sync" } }),
  createNote: (b) => request<Note>("POST", "/notes", b, { headers: { "X-Racky-Source": "sync" } }),
  updateNote: (id, b) => request<{ note: Note; conflict: boolean }>("PATCH", `/notes/${id}`, b, { headers: { "X-Racky-Source": "sync" } }),
  deleteNote: (id) => request<void>("DELETE", `/notes/${id}`),
  untrash: (id) => request<Note>("POST", `/notes/${id}/untrash`),
  file: (id) => downloadFile(`/api/attachments/${id}`),
};

/** Fetch a Racky file with this device's sign-in (token or cookie). */
async function downloadFile(path: string): Promise<Blob> {
  const res = await fetch(apiUrl(path), { headers: auth.token ? { Authorization: `Bearer ${auth.token}` } : {}, credentials: "include" });
  if (!res.ok) throw Object.assign(new Error(`download failed (${res.status})`), { status: res.status });
  return res.blob();
}

/**
 * An attachment as a Blob. With an offline copy on this device it is kept there after the first
 * download and shown from there, so pictures and files still open without the server.
 */
export function attachmentBlob(url: string): Promise<Blob> {
  const id = attachmentId(url);
  const path = url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "");
  if (!id || !offlineEnabled) return downloadFile(path);
  return offlineFile(id, () => downloadFile(`/api/attachments/${id}`));
}
export const startOfflineSync = () => (offlineEnabled ? startSync(syncNet) : () => {});
export const syncOfflineNow = () => syncNow(syncNet);

/** Try the server; if it can't be reached, answer from the offline copy. */
async function orLocal<T>(online: () => Promise<T>, offline: () => Promise<T | undefined>, keep?: (v: T) => Promise<void>): Promise<T> {
  try {
    const v = await online();
    markOnline();
    if (keep) await keep(v).catch(() => {});
    return v;
  } catch (e) {
    if (!offlineEnabled || !isNetworkError(e)) throw e;
    markOffline();
    const v = await offline();
    if (v === undefined) throw new ApiError(0, "offline", "You're offline and this isn't saved on this device yet.");
    return v;
  }
}

/** Sign this device out: forget the token, the server address (apps keep it) and the offline copy. */
export async function signOutDevice() {
  if (auth.token) {
    // Apps made their own token at sign-in; revoke it so it doesn't linger in Settings.
    try {
      const me = await net.tokens();
      const mine = me.find((t) => !t.revokedAt && auth.token!.startsWith(t.prefix) && t.name.startsWith("App: "));
      if (mine) await net.revokeToken(mine.id);
    } catch { /* offline: the token can be revoked in Settings later */ }
  }
  auth.token = null;
  if (offlineEnabled) await clearOffline().catch(() => {});
  try { await net.logout(); } catch { /* no session */ }
}

let myId = "";
const baseApi = {
  ...net,
  me: () => orLocal(net.me, offlineRead.me, async (m) => { myId = m.user.id; if (offlineEnabled) await saveMe(m); }),
  notebooks: () => orLocal(net.notebooks, offlineRead.notebooks, offlineEnabled ? rememberNotebooks : undefined),
  notes: (f: Parameters<typeof net.notes>[0]) => orLocal(() => net.notes(f), () => offlineRead.notes(f)),
  note: (id: string) => orLocal(() => net.note(id), () => offlineRead.note(id), offlineEnabled ? (n) => remember([n]) : undefined),
  tags: () => orLocal(net.tags, offlineRead.tags),
  resolve: (title: string, from?: string) => orLocal(() => net.resolve(title, from), () => offlineRead.resolve(title, from)),
  links: (id: string) => orLocal(() => net.links(id), () => offlineRead.links(id)),
  tree: (notebookId: string) => orLocal(() => net.tree(notebookId), () => offlineRead.tree(notebookId)),
  search: (q: string, notebook?: string) => orLocal(() => net.search(q, notebook), () => offlineRead.search(q, notebook, myId)),
  createNote: (b: Parameters<typeof net.createNote>[0]) =>
    orLocal(() => net.createNote(b), async () => { const n = await createLocal(b, myId); void syncOfflineNow(); return n; }, offlineEnabled ? (n) => remember([n]) : undefined),
  updateNote: (id: string, b: Parameters<typeof net.updateNote>[1]) =>
    orLocal(() => net.updateNote(id, b), async () => ({ note: await updateLocal(id, b), conflict: false }), offlineEnabled ? (r) => remember([r.note]) : undefined),
  deleteNote: (id: string) => orLocal(() => net.deleteNote(id), async () => { await deleteLocal(id); }),
  untrash: (id: string) =>
    orLocal(() => net.untrash(id), async () => { await deleteLocal(id, true); return offlineRead.note(id); }),
};

/**
 * Every call goes through here: answers are decrypted where this device holds the notebook's key
 * (end-to-end encrypted notebooks), and note text for those notebooks is encrypted before it leaves.
 */
type BaseApi = typeof baseApi;
function withE2E(a: BaseApi): BaseApi {
  const out: Record<string, unknown> = {};
  for (const [k, f] of Object.entries(a)) {
    out[k] = typeof f !== "function" ? f : async (...args: unknown[]) => {
      if (k === "createNote") args[0] = await encryptNoteWrite((args[0] as { notebookId: string }).notebookId, args[0] as object);
      if (k === "updateNote") {
        const b = args[1] as { notebookId?: string };
        args[1] = await encryptNoteWrite(b.notebookId ?? noteNotebook.get(args[0] as string), b);
      }
      return decryptDeep(await (f as (...x: unknown[]) => Promise<unknown>)(...args));
    };
  }
  return out as BaseApi;
}
export const api = withE2E(baseApi);

/**
 * Give an encrypted notebook a new passphrase: fetch its scrambled text, re-encrypt it all here, and have the
 * server swap it in at once. Tries again if someone edited a note in the meantime.
 */
export async function changePassphrase(nbId: string, newPass: string) {
  for (let attempt = 0; ; attempt++) {
    // Raw calls: this text must stay encrypted on its way in (no withE2E).
    const current = await request<NotebookCipher>("GET", `/notebooks/${nbId}/encrypted`);
    const { key, body } = await rekey(nbId, current, newPass);
    try {
      await request("POST", `/notebooks/${nbId}/rekey`, body);
      await setKey(nbId, key, remembersKey(nbId));
      return;
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409 || attempt >= 2) throw e;
    }
  }
}

/** Upload a file into a note of an encrypted notebook: encrypted here first, its key goes in the link. */
export async function uploadEncrypted(file: File, noteId: string) {
  const { blob, fragment } = await encryptFile(file);
  const a = await request<Attachment>("POST", `/notes/${noteId}/attachments` + qs({ filename: "encrypted" }), undefined, {
    body: blob,
    headers: { "Content-Type": "application/octet-stream" },
  });
  return attachmentMarkdown({ ...a, filename: file.name || "file", mime: file.type || "application/octet-stream", url: `${a.url}#${fragment}` });
}

/** Markdown to insert for an uploaded file. */
export interface CaptureHook {
  id: string; kind: "email" | "telegram" | "discord" | "chat"; name: string; notebookId: string | null;
  config: { allowedSenders?: string[]; [k: string]: unknown };
  createdAt: string; lastUsedAt: string | null; uses: number; lastError: string | null;
}
export interface CaptureOverview { notebookId: string | null; hooks: CaptureHook[]; transcription: boolean }
export interface AiSettings { provider: "" | "anthropic" | "openai"; url: string; model: string; effort: "" | "low" | "medium" | "high" | "xhigh" | "max"; hasKey: boolean; enabled: boolean }
export interface AskSource { n: number; noteId: string; notebookId: string; title: string; kind: string; updatedAt: string; file?: { id: string; filename: string } }
export type AskEvent =
  | { type: "sources"; sources: AskSource[] }
  | { type: "text"; text: string }
  | { type: "cite"; n: number; quote: string }
  | { type: "done"; stopReason: string | null; model: string }
  | { type: "error"; code: string; message: string };

/** Ask a question about your notes. Calls onEvent as the answer streams in (server-sent events). */
export async function askNotes(
  body: { question: string; notebookId?: string; noteIds?: string[]; history?: { role: "user" | "assistant"; content: string }[] },
  onEvent: (e: AskEvent) => void,
  signal?: AbortSignal,
) {
  const headers: Record<string, string> = { "X-Racky-Source": "web", "Content-Type": "application/json", Accept: "text/event-stream" };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  const res = await fetch(apiUrl("/api/ask"), { method: "POST", headers, body: JSON.stringify(body), credentials: "include", signal });
  if (!res.ok || !res.body) {
    const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
    throw new ApiError(res.status, data?.error ?? "error", data?.message ?? res.statusText);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
      if (data) { try { onEvent(JSON.parse(data) as AskEvent); } catch { /* ignore a malformed event */ } }
    }
  }
}
export interface TranscriptionSettings { url: string; model: string; language: string; hasKey: boolean; enabled: boolean }

export function attachmentMarkdown(a: Attachment) {
  const name = a.filename.replace(/[[\]]/g, "");
  if (a.mime.startsWith("image/")) return `![${name}](${a.url})`;
  if (a.mime.startsWith("audio/")) return `![${name}](${a.url})`; // rendered as <audio> by Markdown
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

export type SiteTheme = "visitor" | "forest" | "paper" | "dark" | "nuclear" | "storms" | "tropical" | "laser";
export interface Site {
  title: string | null;
  logo: string | null;
  theme: SiteTheme;
  domain?: string | null;
  homeNoteId: string | null;
  footer: string | null;
}
export interface SiteVersion { id?: string; label: string; notes?: string; createdAt: string; pages?: number }
export interface PublicSite {
  notebook: Notebook; notes: (Note & { description?: string })[]; site: Site; versions: SiteVersion[]; version?: SiteVersion;
  /** A private notebook seen by someone signed in ("View as site"). */
  preview?: boolean;
}

export interface DbView {
  id: string; name: string; layout: "table" | "board" | "calendar"; position: number; updatedAt: string;
  config: { groupBy?: string; dateKey?: string; columns?: string[]; sort?: { key: string; dir: "asc" | "desc" }; filter?: string };
}
export interface DbRow { id: string; slug: string; title: string; kind: NoteKind; pinned: boolean; parentId: string | null; createdAt: string; updatedAt: string; props: Record<string, PropValue> }
export interface Database { notebookId: string; role: Role; props: PropDef[]; views: DbView[]; rows: DbRow[] }

export interface ShareLink { id: string; noteId: string | null; notebookId: string | null; label: string | null; createdAt: string; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; uses: number; active: boolean }
export type SharedView =
  | { kind: "note"; link: { label: string | null; expiresAt: string | null }; notebook: { title: string }; note: Note }
  | { kind: "notebook"; link: { label: string | null; expiresAt: string | null }; notebook: { title: string; description: string };
      notes: { id: string; slug: string; title: string; kind: NoteKind; parentId: string | null; position: number | null; pinned: boolean; updatedAt: string }[] };
export interface AuditEntry { id: number; at: string; actorId: string | null; actorName: string | null; via: string | null; action: string; targetType: string | null; targetId: string | null; notebookId: string | null; summary: string | null; count: number; ip?: string | null }
export interface Backup { name: string; size: number; createdAt: string; beforeRestore: boolean }

/** While a share link page is open, its token lets pictures and files load. */
let shareToken: string | null = null;
export const setShareToken = (t: string | null) => { shareToken = t; };
