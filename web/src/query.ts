import type { Note, Notebook } from "./api";

/**
 * The smart search syntax, the same as the server's (server/src/services/search.ts).
 * Used offline, and to show what a query means as chips on the search page.
 */
export interface ParsedQuery {
  words: string[]; phrases: string[]; exclude: string[]; tags: string[]; notTags: string[]; notebooks: string[];
  kinds: string[]; titles: string[]; is: string[]; has: string[]; notHas: string[];
  after?: string; before?: string; createdAfter?: string; trash: boolean; sort?: string; unknown: string[];
}

const IS = new Set(["pinned", "shared", "mine", "public"]);
const HAS = new Set(["attachment", "file", "image", "link", "links", "backlinks", "task", "tasks", "open-task", "todo", "children"]);
const HAS_ALIAS: Record<string, string> = { file: "attachment", links: "link", tasks: "task", todo: "open-task" };
const words = (s: string) => s.match(/[\p{L}\p{N}_]+/gu) ?? [];

export function parseWhen(v: string, ref = new Date()): string | null {
  const s = v.toLowerCase();
  const day = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (s === "today") return day(ref).toISOString();
  if (s === "yesterday") return new Date(day(ref).getTime() - 86_400_000).toISOString();
  const rel = s.match(/^(\d{1,4})([dwmy])$/);
  if (rel) {
    const n = Number(rel[1]);
    const d = new Date(ref);
    if (rel[2] === "d") d.setUTCDate(d.getUTCDate() - n);
    if (rel[2] === "w") d.setUTCDate(d.getUTCDate() - n * 7);
    if (rel[2] === "m") d.setUTCMonth(d.getUTCMonth() - n);
    if (rel[2] === "y") d.setUTCFullYear(d.getUTCFullYear() - n);
    return d.toISOString();
  }
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(s)) {
    const d = new Date(s.length === 7 ? `${s}-01T00:00:00Z` : `${s}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

export function parseQuery(q: string): ParsedQuery {
  const p: ParsedQuery = { words: [], phrases: [], exclude: [], tags: [], notTags: [], notebooks: [], kinds: [], titles: [], is: [], has: [], notHas: [], trash: false, unknown: [] };
  for (const m of q.matchAll(/(-?)(?:([a-z]+):)?(?:"([^"]*)"|(\S+))/gi)) {
    const neg = m[1] === "-";
    const key = m[2]?.toLowerCase();
    const raw = m[3] ?? m[4] ?? "";
    const quoted = m[3] !== undefined;
    if (!raw) continue;
    if (!key) {
      if (!quoted && raw.startsWith("#") && raw.length > 1) (neg ? p.notTags : p.tags).push(raw.slice(1).toLowerCase());
      else if (neg) p.exclude.push(...words(raw));
      else if (quoted) { const w = words(raw); if (w.length > 1) p.phrases.push(w.join(" ")); else p.words.push(...w); }
      else p.words.push(...words(raw));
      continue;
    }
    const v = raw.toLowerCase();
    switch (key) {
      case "tag": (neg ? p.notTags : p.tags).push(v.replace(/^#/, "")); break;
      case "notebook": case "nb": p.notebooks.push(raw); break;
      case "kind": case "type": p.kinds.push(v); break;
      case "title": p.titles.push(raw); break;
      case "is": if (IS.has(v)) p.is.push(v); else p.unknown.push(m[0]); break;
      case "has": if (HAS.has(v)) (neg ? p.notHas : p.has).push(HAS_ALIAS[v] ?? v); else p.unknown.push(m[0]); break;
      case "in": if (v === "trash") p.trash = true; else p.unknown.push(m[0]); break;
      case "after": case "since": case "updated": { const t = parseWhen(v); if (t) p.after = t; else p.unknown.push(m[0]); break; }
      case "before": case "until": { const t = parseWhen(v); if (t) p.before = t; else p.unknown.push(m[0]); break; }
      case "created": { const t = parseWhen(v); if (t) p.createdAfter = t; else p.unknown.push(m[0]); break; }
      case "sort": if (["updated", "created", "title", "relevance"].includes(v)) p.sort = v; else p.unknown.push(m[0]); break;
      default: p.words.push(...words(m[0]));
    }
  }
  return p;
}

export const isEmptyQuery = (p: ParsedQuery) =>
  !p.words.length && !p.phrases.length && !p.exclude.length && !p.tags.length && !p.notTags.length && !p.notebooks.length &&
  !p.kinds.length && !p.titles.length && !p.is.length && !p.has.length && !p.notHas.length && !p.after && !p.before && !p.createdAfter && !p.trash;

/** Plain-language pieces of a query, for chips. */
export function describeQuery(p: ParsedQuery): string[] {
  const day = (iso: string) => new Date(iso).toLocaleDateString();
  const hasLabel: Record<string, string> = {
    attachment: "has files", image: "has images", link: "links to pages", backlinks: "has backlinks",
    task: "has tasks", "open-task": "has open tasks", children: "has sub-pages",
  };
  return [
    ...p.words.map((w) => `“${w}…”`),
    ...p.phrases.map((ph) => `“${ph}”`),
    ...p.exclude.map((w) => `without “${w}”`),
    ...p.tags.map((t) => `#${t}`),
    ...p.notTags.map((t) => `not #${t}`),
    ...p.notebooks.map((n) => `in ${n}`),
    ...p.kinds.map((k) => `${k}s`),
    ...p.titles.map((t) => `title has “${t}”`),
    ...p.is.map((i) => ({ pinned: "pinned", shared: "shared", mine: "written by me", public: "public" })[i] ?? i),
    ...p.has.map((h) => hasLabel[h] ?? h),
    ...p.notHas.map((h) => `not ${hasLabel[h] ?? h}`),
    ...(p.after ? [`changed since ${day(p.after)}`] : []),
    ...(p.before ? [`changed before ${day(p.before)}`] : []),
    ...(p.createdAfter ? [`created since ${day(p.createdAfter)}`] : []),
    ...(p.trash ? ["in the trash"] : []),
    ...(p.sort ? [`sorted by ${p.sort}`] : []),
  ];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (w: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(w)}`, "iu");

/** Offline: does a note match? (Links and attachments are approximated from the markdown.) */
export function matchNote(n: Note, p: ParsedQuery, notebooks: Notebook[], myId: string): boolean {
  if (p.trash ? !n.deletedAt : !!n.deletedAt) return false;
  const text = `${n.title}\n${n.content ?? ""}`;
  const low = text.toLowerCase();
  if (!p.words.every((w) => wordRe(w).test(text))) return false;
  if (!p.phrases.every((ph) => low.includes(ph.toLowerCase()))) return false;
  if (p.exclude.some((w) => wordRe(w).test(text))) return false;
  const tagHit = (t: string) => n.tags.some((x) => x === t || x.startsWith(t + "/"));
  if (!p.tags.every(tagHit) || p.notTags.some(tagHit)) return false;
  for (const ref of p.notebooks) {
    const nb = notebooks.find((b) => b.id === ref || b.slug === ref.toLowerCase() || b.title.toLowerCase() === ref.toLowerCase());
    if (!nb || nb.id !== n.notebookId) return false;
  }
  if (p.kinds.length && !p.kinds.includes(n.kind)) return false;
  if (!p.titles.every((t) => n.title.toLowerCase().includes(t.toLowerCase()))) return false;
  const nb = notebooks.find((b) => b.id === n.notebookId);
  for (const i of p.is) {
    if (i === "pinned" && !n.pinned) return false;
    if (i === "mine" && n.authorId !== myId) return false;
    if (i === "public" && !(n.visibility === "public" || (n.visibility === "inherit" && nb?.visibility === "public"))) return false;
    if (i === "shared" && nb?.role === "owner" && nb.visibility !== "shared") return false;
  }
  const c = n.content ?? "";
  const has: Record<string, () => boolean> = {
    attachment: () => /\/api\/attachments\//.test(c),
    image: () => /!\[[^\]]*\]\(\/api\/attachments\//.test(c),
    link: () => /\[\[[^\]]+\]\]|\]\(\/n\/[0-9a-f]{24}/.test(c),
    backlinks: () => false,
    task: () => /^\s*[-*] \[[ xX]\]/m.test(c),
    "open-task": () => /^\s*[-*] \[ \]/m.test(c),
    children: () => false,
  };
  if (!p.has.every((h) => has[h]?.() ?? true)) return false;
  if (p.notHas.some((h) => has[h]?.() ?? false)) return false;
  if (p.after && n.updatedAt < p.after) return false;
  if (p.before && n.updatedAt >= p.before) return false;
  if (p.createdAfter && n.createdAt < p.createdAfter) return false;
  return true;
}

/** A local YYYY-MM-DD for a Date (the person's own day, not UTC). */
export function localDate(d = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export const localTime = (d = new Date()) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
export function shiftDate(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
