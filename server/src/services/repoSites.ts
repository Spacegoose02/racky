import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { HttpError, badRequest, forbidden, newId, notFound, now } from "../util.js";
import { createNotebook, listNotebooks, type NotebookRow } from "./notebooks.js";
import { createNote, updateNote, type NoteRow } from "./notes.js";
import { client, createSource, parseRepoUrl, slugForPath, syncSource, type RepoInfo } from "./sources.js";
import { checkUrlShape, safeFetch } from "../net.js";
import { reveal, seal } from "../secrets.js";
import { prettyName } from "./markdown.js";

/**
 * Repos as doc sites. A source with `site` on gets, besides its synced docs:
 *  - a landing page ("Welcome", the site's home): headline, tagline, picture, Get started, version,
 *    number tiles and an About text, worked out from the repo and its README on every sync.
 *    Fields someone changed by hand are kept; the rest follow the repo.
 *  - one page per docs/ folder, so folders become sections in the site's sidebar.
 * Watching an account adds a doc site for every new repo there.
 */

type Row = { path: string; sha: string; note_id: string | null; attachment_id: string | null };
type Upsert = { run: (...args: unknown[]) => unknown };
type SourceLike = { id: string; repo: string; base_url: string; kind: string };

const LANDING = ":landing";
const START = /(^|\/)(getting[-_ ]?started|quick[-_ ]?start|install(ation)?|setup)(\.(md|markdown|mdx))?$/i;
export const BADGE = /shields\.io|badgen\.net|badge|\/actions\/workflows\/|codecov\.io|travis-ci|circleci|goreportcard|deepsource|sonarcloud/i;

/** "wavelength" -> "Wavelength", "den-duty" -> "Den Duty". */
export const prettyRepo = (repo: string) =>
  repo.split("/").pop()!.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const hash = (s: string) => createHash("sha1").update(s).digest("hex");
const note = (ctx: Ctx, id: string | null | undefined) =>
  id ? (ctx.db.prepare("SELECT * FROM notes WHERE id = ? AND deleted_at IS NULL").get(id) as NoteRow | undefined) : undefined;

// ---------- reading a README ----------

/** The first picture in a README that isn't a status badge. */
export function firstImage(md: string): string | null {
  const re = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|<img[^>]*\ssrc=["']([^"']+)["']/gi;
  for (const m of md.matchAll(re)) {
    const url = (m[1] ?? m[2])!;
    if (!BADGE.test(url)) return url;
  }
  return null;
}

/** Plain paragraphs of prose from the top of a README (no headings, badges, pictures, lists or code). */
export function introParagraphs(md: string, max = 3): string[] {
  const body = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "\n\n");
  const out: string[] = [];
  for (const para of body.split(/\n\s*\n/)) {
    const p = para.trim();
    if (!p || /^(#|\||>|<|---|\*\*\*|[-*+]\s|\d+[.)]\s)/.test(p)) continue;
    // Lines that are only links/pictures (badge rows, logos) aren't prose.
    const text = p
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text.replace(/\[[^\]]*\]\([^)]*\)/g, "").replace(/[\s|·•,-]/g, "").length < 20) continue;
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

const plain = (md: string) => md.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
const monthYear = (iso: string) => {
  const d = new Date(iso);
  return isNaN(+d) ? "" : d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
};

// ---------- front matter ----------

type Props = Record<string, string>;

export function parseLanding(content: string): { props: Props; body: string } {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { props: {}, body: content.trim() };
  const props: Props = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) props[kv[1]!.toLowerCase()] = kv[2]!.trim().replace(/^"(.*)"$/, "$1");
  }
  return { props, body: content.slice(m[0].length).trim() };
}

const ORDER = ["layout", "headline", "tagline", "image", "start", "version", "repo", "website", "stats"];
export function formatLanding(props: Props, body: string): string {
  const keys = [...ORDER.filter((k) => k in props), ...Object.keys(props).filter((k) => !ORDER.includes(k))];
  const lines = keys.filter((k) => props[k] !== "").map((k) => `${k}: ${props[k]!.replace(/[\r\n]+/g, " ")}`);
  return `---\n${lines.join("\n")}\n---\n${body ? `\n${body.trim()}\n` : ""}`;
}

/** What the repo says now. */
export function landingFor(info: RepoInfo, repo: string, readme: string, startSlug: string | null) {
  const intro = introParagraphs(readme);
  const tagline = info.description || (intro[0] ? plain(intro[0]) : "");
  const about = intro.filter((p) => plain(p) !== tagline).slice(0, 2);
  const stats = [
    `${info.stars} ${info.stars === 1 ? "star" : "stars"}`,
    ...(info.releases ? [`${info.releases} ${info.releases === 1 ? "release" : "releases"}`] : []),
    ...(monthYear(info.updatedAt) ? [`${monthYear(info.updatedAt)} = last update`] : []),
  ];
  const props: Props = {
    layout: "landing",
    headline: prettyRepo(repo),
    tagline,
    image: firstImage(readme) ?? "",
    start: startSlug ?? "",
    version: info.latestTag ?? "",
    repo: info.webUrl,
    website: info.homepage && !info.homepage.includes(info.webUrl) ? info.homepage : "",
    stats: stats.join(" | "),
  };
  return { props, body: about.join("\n\n") };
}

/** Keep what someone changed by hand; take the repo's new value for everything else. */
export function mergeLanding(current: { props: Props; body: string } | null, last: { props: Props; body: string } | null, next: { props: Props; body: string }) {
  if (!current) return next;
  const props: Props = { ...current.props };
  for (const [k, v] of Object.entries(next.props)) {
    const edited = k in current.props && current.props[k] !== (last?.props[k] ?? undefined);
    if (!edited) props[k] = v;
  }
  for (const k of Object.keys(last?.props ?? {})) if (!(k in next.props) && props[k] === last!.props[k]) delete props[k];
  const body = current.body === (last?.body ?? current.body) ? next.body : current.body;
  return { props, body };
}

// ---------- building the site on each sync ----------

export async function buildSite(
  ctx: Ctx, actor: Actor, s: SourceLike, nb: NotebookRow, docPaths: string[], info: RepoInfo,
  _known: Map<string, Row>, upsert: Upsert,
): Promise<Set<string>> {
  const rows = new Map((ctx.db.prepare("SELECT * FROM source_files WHERE source_id = ?").all(s.id) as Row[]).map((r) => [r.path, r]));
  const noteOf = (p: string) => note(ctx, rows.get(p)?.note_id);
  const own = new Set<string>([LANDING]);
  const slugTaken = (slug: string, except?: string) =>
    !!ctx.db.prepare("SELECT 1 FROM notes WHERE notebook_id = ? AND slug = ? AND deleted_at IS NULL AND id != ?").get(nb.id, slug, except ?? "");

  // 1. docs/ folders become sections: a folder's README/index is its page, else Racky makes one.
  const inDocs = docPaths.filter((p) => /^docs\//i.test(p));
  const folders = new Set<string>();
  for (const p of inDocs) for (let d = path.posix.dirname(p); /^docs\/./i.test(d); d = path.posix.dirname(d)) folders.add(d);
  const indexOf = (dir: string) => docPaths.find((p) => path.posix.dirname(p) === dir && /^(readme|index)\.(md|markdown|mdx)$/i.test(path.posix.basename(p)));
  const folderNote = new Map<string, string>();
  for (const dir of [...folders].sort()) {
    const idx = indexOf(dir);
    if (idx && rows.get(idx)?.note_id) { folderNote.set(dir, rows.get(idx)!.note_id!); continue; }
    const key = `${dir}/`;
    own.add(key);
    const title = prettyName(path.posix.basename(dir));
    const kids = docPaths.filter((p) => path.posix.dirname(p) === dir).map((p) => noteOf(p)?.title).filter(Boolean);
    const content = `# ${title}\n\n${kids.map((t) => `- [[${t}]]`).join("\n")}\n`;
    const existing = noteOf(key);
    if (existing) {
      if (existing.content !== content) updateNote(ctx, actor, existing.id, { content, title }, "import");
      folderNote.set(dir, existing.id);
    } else {
      let slug = slugForPath(dir);
      if (slugTaken(slug)) slug = `${slug}-section`;
      const n = createNote(ctx, actor, { notebookId: nb.id, title, content, slug, kind: "guide" }, "import");
      folderNote.set(dir, n.id);
    }
    upsert.run(s.id, key, hash(content), folderNote.get(dir)!, null);
  }

  // 2. The landing page.
  const readmePath = docPaths.find((p) => /^readme\.(md|markdown|mdx)$/i.test(p));
  const readme = readmePath ? noteOf(readmePath) : undefined;
  const startPath = docPaths.find((p) => START.test(p.replace(/\.(md|markdown|mdx)$/i, ""))) ?? readmePath ?? docPaths[0];
  const startNote = startPath ? noteOf(startPath) : undefined;
  const next = landingFor(info, s.repo, readme?.content ?? "", startNote?.slug ?? null);
  const lastRow = rows.get(LANDING);
  let last: { props: Props; body: string } | null = null;
  try { last = lastRow ? JSON.parse(lastRow.sha) : null; } catch { last = null; }
  const existing = noteOf(LANDING);
  const merged = mergeLanding(existing ? parseLanding(existing.content) : null, last, next);
  const content = formatLanding(merged.props, merged.body);
  let landingId: string;
  if (existing) {
    if (existing.content !== content) updateNote(ctx, actor, existing.id, { content }, "import");
    landingId = existing.id;
  } else {
    const slug = slugTaken("welcome") ? "welcome-page" : "welcome";
    landingId = createNote(ctx, actor, { notebookId: nb.id, title: "Welcome", content, slug, kind: "guide", position: -1 }, "import").id;
  }
  upsert.run(s.id, LANDING, JSON.stringify(next), landingId, null);

  // 3. Order and nesting: Welcome, the README, Get started, other top pages, then sections.
  const parentOf = (p: string): string | null => {
    let dir = path.posix.dirname(p);
    if (indexOf(dir) === p) dir = path.posix.dirname(dir); // a folder's own page sits in the folder above
    return folderNote.get(dir) ?? null;
  };
  const isFolderPage = (p: string) => p !== readmePath && folders.has(path.posix.dirname(p)) && indexOf(path.posix.dirname(p)) === p;
  const top = docPaths.filter((p) => !parentOf(p) && !isFolderPage(p)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  function rank(p: string) { return p === readmePath ? 0 : p === startPath ? 1 : 2; }
  const place = (id: string | undefined, parentId: string | null, position: number) => {
    const n = note(ctx, id);
    if (n && ((n.parent_id ?? null) !== parentId || n.position !== position)) updateNote(ctx, actor, n.id, { parentId, position }, "import");
  };
  top.forEach((p, i) => place(rows.get(p)?.note_id ?? undefined, null, i));
  const dirs = [...folders].sort();
  dirs.forEach((dir, i) => {
    const id = folderNote.get(dir)!;
    const parent = folderNote.get(path.posix.dirname(dir)) ?? null;
    place(id, parent, 1000 + i); // sections after the top pages, A to Z
    docPaths.filter((p) => parentOf(p) === id).sort().forEach((p, j) => place(rows.get(p)?.note_id ?? undefined, id, j));
  });

  // 4. The site itself: its title and home, unless the owner already set them.
  const site = ctx.db.prepare("SELECT title, home_note_id FROM notebook_sites WHERE notebook_id = ?").get(nb.id) as { title: string | null; home_note_id: string | null } | undefined;
  if (!site) {
    ctx.db.prepare("INSERT INTO notebook_sites (notebook_id, title, home_note_id, updated_at) VALUES (?, ?, ?, ?)").run(nb.id, merged.props.headline || prettyRepo(s.repo), landingId, now());
  } else if (!site.home_note_id || !note(ctx, site.home_note_id)) {
    ctx.db.prepare("UPDATE notebook_sites SET home_note_id = ?, updated_at = ? WHERE notebook_id = ?").run(landingId, now(), nb.id);
  }
  if (!nb.description && info.description) {
    ctx.db.prepare("UPDATE notebooks SET description = ?, updated_at = ? WHERE id = ?").run(info.description.slice(0, 500), now(), nb.id);
  }
  return own;
}

// ---------- adding repos ----------

export const DocsSiteInput = z.object({
  url: z.string().url(),
  visibility: z.enum(["private", "public"]).optional(),
  token: z.string().max(500).optional().nullable(),
});

function findSource(ctx: Ctx, ownerId: string, baseUrl: string, repo: string) {
  return ctx.db.prepare("SELECT id, notebook_id FROM sources WHERE owner_id = ? AND base_url = ? AND lower(repo) = lower(?)").get(ownerId, baseUrl, repo) as { id: string; notebook_id: string } | undefined;
}

/**
 * A new notebook for a repo, set up as a doc site and synced daily. The first sync runs in the background,
 * or (later = true, for a batch from a watched account) one at a time from the sync schedule, which keeps
 * well inside GitHub's limits for requests without a token.
 */
export function createDocsSite(ctx: Ctx, actor: Actor, input: z.infer<typeof DocsSiteInput>, later = false) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const { baseUrl, repo } = parseRepoUrl(input.url);
  if (findSource(ctx, actor.user.id, baseUrl, repo)) throw new HttpError(409, "conflict", `${repo} already has a notebook`);
  const nb = createNotebook(ctx, actor, { title: prettyRepo(repo), visibility: input.visibility ?? "private" });
  const source = createSource(ctx, actor, { url: `${baseUrl}/${repo}`, notebookId: nb.id, intervalHours: 24, site: true, token: input.token ?? null });
  const syncing = later ? Promise.resolve() : syncSource(ctx, actor, source.id).catch((e) => console.warn(`[racky] first sync of ${repo} failed:`, (e as Error).message));
  return { notebook: nb, source, syncing };
}

// ---------- watching accounts ----------

interface WatchRow {
  id: string; owner_id: string; kind: "github" | "forgejo"; base_url: string; account: string; token: string | null;
  visibility: "private" | "public"; seen: string; interval_hours: number; last_check_at: string | null;
  last_status: string | null; last_error: string | null; created_at: string;
}

export const WatchInput = z.object({
  /** Account page, e.g. https://github.com/Spacegoose02 or https://git.sgiu.net/underwood02 */
  url: z.string().url(),
  visibility: z.enum(["private", "public"]).optional(),
  token: z.string().max(500).optional().nullable(),
  /** Also make sites for the repos already there (default), or only for repos added from now on. */
  includeExisting: z.boolean().optional(),
});

export function parseAccountUrl(url: string) {
  const u = new URL(url);
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts.length < 1) throw badRequest("use the account's address, like https://github.com/name");
  const kind = u.hostname === "github.com" || u.hostname === "www.github.com" ? "github" : "forgejo";
  return { kind, baseUrl: `${u.protocol}//${u.host}`, account: parts[0]! } as const;
}

const watchView = (w: WatchRow) => ({
  id: w.id, kind: w.kind, url: `${w.base_url}/${w.account}`, account: w.account, visibility: w.visibility,
  hasToken: !!w.token, repos: (JSON.parse(w.seen) as string[]).length, intervalHours: w.interval_hours,
  lastCheckAt: w.last_check_at, lastStatus: w.last_status, lastError: w.last_error, createdAt: w.created_at,
});

const rawWatch = (ctx: Ctx, id: string) => ctx.db.prepare("SELECT * FROM source_watches WHERE id = ?").get(id) as WatchRow | undefined;
function requireWatch(ctx: Ctx, actor: Actor, id: string) {
  const w = rawWatch(ctx, id);
  if (!w || w.owner_id !== actor.user.id) throw notFound("watch");
  return w;
}

export function listWatches(ctx: Ctx, actor: Actor) {
  return (ctx.db.prepare("SELECT * FROM source_watches WHERE owner_id = ? ORDER BY created_at").all(actor.user.id) as WatchRow[]).map(watchView);
}

type ListedRepo = { fullName: string; url: string; fork: boolean; archived: boolean; mirror: boolean };

/** Every repo the account shows (forks and archived ones flagged). */
export async function accountRepos(ctx: Ctx, w: Pick<WatchRow, "kind" | "base_url" | "account" | "token">): Promise<ListedRepo[]> {
  const f = (url: string, init: RequestInit) => safeFetch(ctx, url, init);
  const headers: Record<string, string> = { "User-Agent": "Racky", Accept: w.kind === "github" ? "application/vnd.github+json" : "application/json" };
  const token = reveal(ctx, w.token);
  if (token) headers.Authorization = w.kind === "github" ? `Bearer ${token}` : `token ${token}`;
  const acct = encodeURIComponent(w.account);
  const pages = w.kind === "github"
    ? [(p: number) => `https://api.github.com/users/${acct}/repos?per_page=100&type=owner&page=${p}`]
    : [(p: number) => `${w.base_url}/api/v1/users/${acct}/repos?limit=50&page=${p}`, (p: number) => `${w.base_url}/api/v1/orgs/${acct}/repos?limit=50&page=${p}`];
  for (const page of pages) {
    const out: ListedRepo[] = [];
    let ok = true;
    for (let p = 1; p <= 20; p++) {
      const r = await f(page(p), { headers });
      if (r.status === 404) { ok = false; break; }
      if (!r.ok) throw new HttpError(502, "upstream", `${r.status} from ${new URL(page(p)).host}${r.status === 401 || r.status === 403 ? " (access denied: check the token)" : ""}`);
      const list = (await r.json()) as { full_name: string; html_url: string; fork?: boolean; archived?: boolean; mirror?: boolean }[];
      out.push(...list.map((x) => ({ fullName: x.full_name, url: x.html_url, fork: !!x.fork, archived: !!x.archived, mirror: !!x.mirror })));
      if (list.length === 0 || list.length < (w.kind === "github" ? 100 : 50)) break;
    }
    if (ok) return out;
  }
  throw notFound("account");
}

const usable = (r: ListedRepo) => !r.fork && !r.archived && !r.mirror;

export async function createWatch(ctx: Ctx, actor: Actor, input: z.infer<typeof WatchInput>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  checkUrlShape(ctx, input.url);
  const { kind, baseUrl, account } = parseAccountUrl(input.url);
  const dup = ctx.db.prepare("SELECT 1 FROM source_watches WHERE owner_id = ? AND base_url = ? AND lower(account) = lower(?)").get(actor.user.id, baseUrl, account);
  if (dup) throw new HttpError(409, "conflict", `already watching ${account}`);
  const row = { kind, base_url: baseUrl, account, token: input.token || null };
  // Check the account exists now, so a typo shows up right away.
  const repos = await accountRepos(ctx, row);
  const seen = input.includeExisting === false ? repos.map((r) => r.fullName.toLowerCase()) : [];
  const id = newId();
  ctx.db
    .prepare(`INSERT INTO source_watches (id, owner_id, kind, base_url, account, token, visibility, seen, interval_hours, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, actor.user.id, kind, baseUrl, account, seal(ctx, input.token || null), input.visibility ?? "private", JSON.stringify(seen), 6, now());
  const result = await checkWatch(ctx, actor, id, repos);
  return { watch: watchView(rawWatch(ctx, id)!), added: result.added };
}

export function deleteWatch(ctx: Ctx, actor: Actor, id: string) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  requireWatch(ctx, actor, id);
  ctx.db.prepare("DELETE FROM source_watches WHERE id = ?").run(id);
}

/**
 * Make a doc site for each repo on the account that hasn't been handled yet. A repo is only ever
 * added once: delete its notebook and it stays gone. Forks, mirrors and archived repos are skipped.
 */
export async function checkWatch(ctx: Ctx, actor: Actor, id: string, listed?: ListedRepo[]) {
  const w = requireWatch(ctx, actor, id);
  try {
    const repos = listed ?? (await accountRepos(ctx, w));
    const seen = new Set(JSON.parse(w.seen) as string[]);
    const added: { repo: string; notebook: string }[] = [];
    for (const r of repos) {
      const key = r.fullName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (!usable(r)) continue;
      if (findSource(ctx, w.owner_id, w.base_url, r.fullName)) continue;
      const made = createDocsSite(ctx, actor, { url: `${w.base_url}/${r.fullName}`, visibility: w.visibility, token: w.token }, true);
      added.push({ repo: r.fullName, notebook: made.notebook.slug });
    }
    ctx.db.prepare("UPDATE source_watches SET seen = ?, last_check_at = ?, last_status = ?, last_error = NULL WHERE id = ?")
      .run(JSON.stringify([...seen]), now(), added.length ? `${added.length} new` : "no new repos", w.id);
    return { added, watch: watchView(rawWatch(ctx, w.id)!) };
  } catch (e) {
    ctx.db.prepare("UPDATE source_watches SET last_check_at = ?, last_status = 'error', last_error = ? WHERE id = ?").run(now(), (e as Error).message, w.id);
    throw e;
  }
}

export function scheduleWatches(ctx: Ctx, getActor: (userId: string) => Actor | null) {
  const tick = async () => {
    const due = ctx.db
      .prepare(`SELECT * FROM source_watches WHERE interval_hours > 0 AND (last_check_at IS NULL OR julianday('now') - julianday(last_check_at) >= interval_hours / 24.0)`)
      .all() as WatchRow[];
    for (const w of due) {
      const actor = getActor(w.owner_id);
      if (!actor) continue;
      await checkWatch(ctx, actor, w.id).catch((e) => console.error(`[racky] watching ${w.account} failed:`, (e as Error).message));
    }
  };
  const t = setInterval(() => void tick(), 15 * 60_000);
  t.unref();
  setTimeout(() => void tick(), 60_000).unref();
  return t;
}

// ---------- the hub ----------

/** Every notebook the person can read whose site has a landing page, for the /sites page. */
export function listDocsSites(ctx: Ctx, actor: Actor) {
  const out = [];
  for (const nb of listNotebooks(ctx, actor)) {
    if (nb.encryption) continue;
    const site = ctx.db.prepare("SELECT * FROM notebook_sites WHERE notebook_id = ?").get(nb.id) as { title: string | null; logo: string | null; home_note_id: string | null } | undefined;
    const home = note(ctx, site?.home_note_id);
    if (!home) continue;
    const { props } = parseLanding(home.content);
    if (props.layout !== "landing") continue;
    const source = ctx.db.prepare("SELECT last_sync_at, last_status, last_error FROM sources WHERE notebook_id = ? AND site = 1").get(nb.id) as { last_sync_at: string | null; last_status: string | null; last_error: string | null } | undefined;
    out.push({
      notebook: { id: nb.id, slug: nb.slug, title: nb.title, visibility: nb.visibility },
      title: site?.title || props.headline || nb.title,
      logo: site?.logo ?? null,
      tagline: props.tagline ?? "",
      image: props.image || null,
      version: props.version || null,
      repo: props.repo || null,
      updatedAt: home.updated_at,
      sync: source ? { at: source.last_sync_at, status: source.last_status, error: source.last_error } : null,
    });
  }
  return out;
}

