/**
 * Note properties live in front matter at the top of the note:
 *   ---
 *   status: Doing
 *   due: 2026-12-03
 *   ---
 * Mirrors server/src/services/database.ts (parse) so offline views and the reader agree.
 */
export type PropValue = string | string[];
export type PropType = "text" | "number" | "select" | "multi" | "date" | "checkbox" | "url" | "person";
export interface PropDef { key: string; type: PropType; options: string[]; guessed?: boolean }

const FM = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const SYSTEM_KEYS = new Set(["id", "title", "tags", "created", "updated", "pinned", "kind", "visibility", "aliases", "slug"]);
const unquote = (s: string) => {
  const m = s.match(/^"(.*)"$/);
  if (m) { try { return JSON.parse(s) as string; } catch { return m[1]!; } }
  return s.replace(/^'(.*)'$/, "$1");
};

/** Front matter and the markdown after it. */
export function splitFrontMatter(md: string): { props: Record<string, PropValue>; body: string; raw: string | null } {
  const m = md.match(FM);
  if (!m) return { props: {}, body: md, raw: null };
  const props: Record<string, PropValue> = {};
  let listKey: string | null = null;
  for (const line of m[1]!.split(/\r?\n/)) {
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item && listKey) { (props[listKey] as string[]).push(unquote(item[1]!)); continue; }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const k = kv[1]!.toLowerCase();
    const v = kv[2]!;
    if (v === "") { props[k] = []; listKey = k; }
    else if (/^\[.*\]$/.test(v)) { props[k] = v.slice(1, -1).split(",").map((x) => unquote(x.trim())).filter(Boolean); listKey = null; }
    else { props[k] = unquote(v); listKey = null; }
  }
  for (const k of Object.keys(props)) if (SYSTEM_KEYS.has(k)) delete props[k];
  return { props, body: md.slice(m[0].length), raw: m[0] };
}

const needsQuote = (s: string) => s === "" || /^[\s"'[\]{}>|*&!%@`#,-]|:\s|\s#|^\s|\s$|^(true|false|null|yes|no|~)$/i.test(s) || /\n/.test(s);
const scalar = (s: string) => (needsQuote(s) ? JSON.stringify(s) : s);

/** Front matter text for a new note with these properties. */
export function frontMatterFor(props: Record<string, PropValue | null | undefined>) {
  const lines = Object.entries(props)
    .filter(([, v]) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => (Array.isArray(v) ? `${k}: [${v.map(scalar).join(", ")}]` : `${k}: ${scalar(String(v))}`));
  return lines.length ? `---\n${lines.join("\n")}\n---\n\n` : "";
}

export const asList = (v: PropValue | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : v ? [v] : []);
export const asText = (v: PropValue | undefined): string => (v === undefined ? "" : Array.isArray(v) ? v.join(", ") : v);

/** Filter text for a view: words match the title or any value; key=value, -key=value, key!=value and key= work too. */
export function matchesFilter(row: { title: string; props: Record<string, PropValue> }, filter: string) {
  for (const tok of filter.match(/-?[^\s"]+(?:"[^"]*")?|"[^"]*"/g) ?? []) {
    const neg = tok.startsWith("-");
    const t = (neg ? tok.slice(1) : tok).replace(/"/g, "");
    const pm = t.match(/^([a-z][a-z0-9_-]*)(!?=)(.*)$/i);
    let ok: boolean;
    if (pm) {
      const vals = asList(row.props[pm[1]!.toLowerCase()]).map((x) => x.toLowerCase());
      ok = pm[3] ? vals.includes(pm[3].toLowerCase()) : vals.length > 0;
      if (pm[2] === "!=") ok = !ok;
    } else {
      const w = t.toLowerCase();
      ok = row.title.toLowerCase().includes(w) || Object.values(row.props).some((v) => asText(v).toLowerCase().includes(w));
    }
    if (ok === neg) return false;
  }
  return true;
}

/**
 * Public doc pages show the note title as the page heading. Add it when the note doesn't start with one, but after
 * any front matter: put in front, the front matter would no longer be at the top and would render as plain text.
 */
export function withTitleHeading(md: string, title: string): string {
  const fm = splitFrontMatter(md);
  if (/^\s*#\s+.+/.test(fm.body)) return md;
  return `${fm.raw ?? ""}# ${title}\n\n${fm.body}`;
}
