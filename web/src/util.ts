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
