/** [[Wiki link]] parsing, shared by the markdown view and the offline copy. Mirrors server/src/services/links.ts. */
export const WIKI_RE = /\[\[([^[\]\n|#]+)(?:#([^[\]\n|]*))?(?:\|([^[\]\n]*))?\]\]/g;
const ID_RE = /\]\((?:[a-z]+:\/\/[^)\s]*?)?\/(?:#\/)?n\/([0-9a-f]{24})\b/g;

export function slugify(s: string) {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "untitled";
}

function prose(md: string) {
  return md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "").replace(/`[^`\n]*`/g, "");
}

export function extractLinks(md: string) {
  const text = prose(md);
  const titles = new Map<string, string>();
  for (const m of text.matchAll(WIKI_RE)) {
    const t = m[1]!.trim();
    if (t) titles.set(t.toLowerCase(), t);
  }
  const ids = new Set<string>();
  for (const m of text.matchAll(ID_RE)) ids.add(m[1]!);
  return { titles: [...titles.values()], ids: [...ids] };
}

/** Where a [[wiki link]] goes in the app: resolved by title when clicked. */
export const wikiHref = (title: string, from?: string, heading?: string) =>
  `/go?t=${encodeURIComponent(title.trim())}${from ? `&from=${from}` : ""}${heading?.trim() ? `&h=${encodeURIComponent(heading.trim())}` : ""}`;
