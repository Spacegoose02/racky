import path from "node:path/posix";

/** Splits YAML-ish front matter (--- ... ---) from markdown. Only simple key: value pairs and lists. */
export function parseFrontMatter(md: string): { data: Record<string, string | string[]>; body: string } {
  const m = md.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { data: {}, body: md };
  const data: Record<string, string | string[]> = {};
  let listKey: string | null = null;
  for (const line of m[1]!.split(/\r?\n/)) {
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item && listKey) {
      (data[listKey] as string[]).push(unquote(item[1]!));
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, k, v] = kv as unknown as [string, string, string];
    if (v === "") {
      data[k] = [];
      listKey = k;
    } else if (/^\[.*\]$/.test(v)) {
      data[k] = v.slice(1, -1).split(",").map((x) => unquote(x.trim())).filter(Boolean);
      listKey = null;
    } else {
      data[k] = unquote(v);
      listKey = null;
    }
  }
  return { data, body: md.slice(m[0].length) };
}

const unquote = (s: string) => s.replace(/^["'](.*)["']$/, "$1");

export function frontMatter(data: Record<string, string | number | boolean | string[] | null | undefined>) {
  const lines = Object.entries(data)
    .filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => (Array.isArray(v) ? `${k}: [${v.map((x) => JSON.stringify(x)).join(", ")}]` : `${k}: ${typeof v === "string" ? JSON.stringify(v) : v}`));
  return `---\n${lines.join("\n")}\n---\n\n`;
}

export function firstHeading(md: string): string | null {
  let fence = false;
  for (const line of md.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = line.match(/^#\s+(.+?)\s*#*\s*$/);
    if (m) return m[1]!.replace(/[*_`]/g, "").trim();
  }
  return null;
}

export function prettyName(file: string) {
  const base = path.basename(file).replace(/\.(md|markdown|mdx|txt)$/i, "");
  if (/^readme$/i.test(base)) return "Overview";
  return base.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * Rewrites every relative link/image target in markdown (and <img src>) with `fn`.
 * Absolute URLs, anchors, mailto: and root-relative links are left alone.
 */
export async function rewriteLinks(
  md: string, fn: (target: string, isImage: boolean) => Promise<string | null>,
  /** absolute: also hand over https://, /root and #anchor targets, not only relative ones. */
  opts: { absolute?: boolean } = {},
): Promise<string> {
  const wanted = (t: string) => opts.absolute || isRelative(t);
  const parts = md.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/);
  for (let i = 0; i < parts.length; i += 2) {
    let text = parts[i]!;
    const jobs: { from: string; to: Promise<string | null> }[] = [];
    const re = /(!?)\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(\s+"[^"]*")?\s*\)|<img\s[^>]*?src=["']([^"']+)["']/g;
    for (const m of text.matchAll(re)) {
      const target = m[3] ?? m[5]!;
      if (!wanted(target)) continue;
      jobs.push({ from: target, to: fn(target, m[1] === "!" || m[5] !== undefined) });
    }
    const done = await Promise.all(jobs.map((j) => j.to));
    // Replace in order, inside the matched link syntax only.
    let k = 0;
    text = text.replace(re, (whole, _bang, _alt, t3, _title, t5) => {
      const target = t3 ?? t5;
      if (!wanted(target)) return whole;
      const to = done[k++];
      return to ? whole.replace(target, to) : whole;
    });
    parts[i] = text;
  }
  return parts.join("");
}

export function isRelative(target: string) {
  return !/^([a-z][a-z0-9+.-]*:|#|\/|\/\/)/i.test(target);
}

/** Resolve a relative link target against the directory of `fromFile` (posix paths, no leading slash). */
export function resolveRelative(fromFile: string, target: string): { file: string; hash: string } {
  const [p, hash = ""] = target.split("#") as [string, string?];
  const decoded = safeDecode(p);
  const file = path.normalize(path.join(path.dirname(fromFile), decoded)).replace(/^(\.\.\/)+/, "").replace(/^\.\//, "");
  return { file, hash: hash ? "#" + hash : "" };
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Simple globs: ** = any dirs, * = within a dir, ? = one char. "docs" or "docs/" means everything under docs. */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim().replace(/^\.?\//, "");
  if (!/[*?]/.test(g) && !/\.[a-z0-9]+$/i.test(g)) g = g.replace(/\/?$/, "/**");
  const re = g
    .split("**")
    .map((s) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"))
    .join(".*");
  return new RegExp(`^${re}$`, "i");
}

export const isMarkdownFile = (p: string) => /\.(md|markdown|mdx)$/i.test(p);
export const MIME_BY_EXT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  avif: "image/avif", ico: "image/x-icon", mp4: "video/mp4", webm: "video/webm", pdf: "application/pdf", zip: "application/zip",
  txt: "text/plain", json: "application/json", yml: "text/yaml", yaml: "text/yaml",
  bmp: "image/bmp", m4v: "video/mp4",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", flac: "audio/flac", opus: "audio/ogg",
};
export const mimeFor = (p: string) => MIME_BY_EXT[p.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";

/** Markdown that shows an uploaded file: pictures, video and audio inline, anything else as a 📎 link. */
export function attachmentMarkdown(a: { filename: string; mime: string; url: string }) {
  const name = a.filename.replace(/[[\]]/g, "");
  return /^(image|audio|video)\//.test(a.mime) ? `![${name}](${a.url})` : `[📎 ${name}](${a.url})`;
}
