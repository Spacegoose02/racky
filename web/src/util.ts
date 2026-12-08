export function slugify(s: string) {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

/** Headings (## and ###) for a table of contents, skipping fenced code. */
export function headings(md: string) {
  const out: { level: number; text: string; id: string }[] = [];
  let fence = false;
  for (const line of md.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = line.match(/^(#{2,3})\s+(.+?)\s*#*$/);
    if (m) {
      const text = m[2]!.replace(/[*_`]/g, "");
      out.push({ level: m[1]!.length, text, id: slugify(text) });
    }
  }
  return out;
}

/** Render a search snippet that marks hits with <mark>, without trusting it as HTML. */
export function snippetParts(snippet: string) {
  return snippet.split(/(<mark>.*?<\/mark>)/g).map((part) => {
    const m = part.match(/^<mark>(.*)<\/mark>$/);
    return m ? { text: m[1]!, hit: true } : { text: part, hit: false };
  });
}

export function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/**
 * Cut markdown to about `max` characters without leaving half a link, [[wiki link]],
 * `code` or fenced block hanging open at the end.
 */
export function cutMarkdown(md: string, max: number, alreadyCut = false): string {
  if (md.length <= max && !alreadyCut) return md;
  let s = md.slice(0, max);
  // Back off to the last whole line if a line break is close.
  const nl = s.lastIndexOf("\n");
  if (nl > max * 0.6) s = s.slice(0, nl);
  // An unclosed [[ or [text]( at the end: drop from where it opens.
  const wiki = s.lastIndexOf("[[");
  if (wiki !== -1 && s.indexOf("]]", wiki) === -1) s = s.slice(0, wiki);
  const link = s.match(/!?\[[^\]\n]*(\]\([^)\n]*)?$/);
  if (link && link.index !== undefined) s = s.slice(0, link.index);
  // Odd number of ``` fences: close it so the rest of the card doesn't turn into code.
  const fenceOpen = (s.match(/^\s*(```|~~~)/gm)?.length ?? 0) % 2 === 1;
  // Unclosed inline `code` on the last line.
  const last = s.slice(s.lastIndexOf("\n") + 1);
  if (!fenceOpen && !/^\s*(```|~~~)/.test(last) && (last.match(/`/g)?.length ?? 0) % 2 === 1) s = s.slice(0, s.lastIndexOf("`"));
  return s.trimEnd() + "…" + (fenceOpen ? "\n```" : "");
}

/** A note as one line of plain text for a preview: no markdown marks, no heading that repeats the title. */
export function plainSummary(md: string, title = "", max = 240): string {
  let s = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  s = s.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, " ");
  const lines = s.split("\n");
  const first = lines.findIndex((l) => l.trim());
  if (first !== -1 && /^#\s/.test(lines[first]!) && lines[first]!.replace(/^#\s+/, "").trim() === title.trim()) lines.splice(first, 1);
  s = lines
    .map((l) => l.replace(/^\s{0,3}(#{1,6}\s+|>\s?(\[![^\]]*\][+-]?\s*)?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, ""))
    .filter((l) => !/^\s*(\|?\s*:?-{3,}|---+|\*\*\*+)\s*/.test(l))
    .join(" ");
  s = s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, a: string, b?: string) => (b ?? a.split("/").pop()!).trim())
    .replace(/<[^>]+>/g, "")
    .replace(/[*_~`|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.7)).trimEnd() + "…";
}

/**
 * On a doc-site domain (docs.example.com) the server says which notebook this is, in
 * <meta name="racky-site">; paths then drop the notebook.
 */
export const siteDomainSlug = (): string | undefined =>
  document.querySelector('meta[name="racky-site"]')?.getAttribute("content") || undefined;
