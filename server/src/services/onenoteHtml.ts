import { parse, NodeType, type HTMLElement, type Node } from "node-html-parser";

/**
 * OneNote page HTML (from Microsoft Graph) to Racky markdown.
 * Handles headings, paragraphs, bold/italic/strike/code spans, links, lists, to-do tags,
 * tables, images and attached files. Images and files point at Graph resource URLs, which the
 * importer downloads first and passes in as `resources` (Graph URL -> Racky attachment URL).
 */

export interface PageResource { url: string; kind: "image" | "file"; filename: string; mime: string }

const resourceId = (url: string) => url.match(/\/resources\/([^/?]+)\/(?:\$value|content)/)?.[1] ?? null;

/** Images and files a page links to, so they can be downloaded before converting. */
export function pageResources(html: string): PageResource[] {
  const root = parse(html);
  const out = new Map<string, PageResource>();
  for (const img of root.querySelectorAll("img")) {
    const url = img.getAttribute("data-fullres-src") || img.getAttribute("src") || "";
    if (!resourceId(url)) continue;
    const mime = img.getAttribute("data-fullres-src-type") || img.getAttribute("data-src-type") || "image/png";
    const id = resourceId(url)!;
    out.set(url, { url, kind: "image", mime, filename: `${(img.getAttribute("alt") || "image").slice(0, 60).replace(/[^\w.-]+/g, "-") || "image"}-${id.slice(-6)}.${mime.split("/")[1]?.replace("jpeg", "jpg") || "png"}` });
  }
  for (const obj of root.querySelectorAll("object")) {
    const url = obj.getAttribute("data") || "";
    if (!resourceId(url)) continue;
    out.set(url, { url, kind: "file", mime: obj.getAttribute("type") || "application/octet-stream", filename: obj.getAttribute("data-attachment") || "attachment" });
  }
  return [...out.values()];
}
export { resourceId };

const isEl = (n: Node): n is HTMLElement => n.nodeType === NodeType.ELEMENT_NODE;
const style = (el: HTMLElement) => (el.getAttribute("style") ?? "").toLowerCase();
const BLOCKS = new Set([
  "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "pre", "blockquote", "cite", "img", "object", "iframe", "br", "hr",
  // web pages (clipper, email)
  "section", "article", "main", "header", "footer", "figure", "figcaption", "aside", "dl", "dt", "dd", "details", "summary", "center",
]);

function escapeText(s: string) {
  return s.replace(/([\\`*[\]])/g, "\\$1").replace(/(^|\s)([#>])/g, "$1\\$2").replace(/(^|\s)_|_($|\s)/g, (m) => m.replace("_", "\\_"));
}

/** Wrap text in a marker, keeping spaces outside ("** a **" is not bold in markdown). */
function wrap(text: string, mark: string) {
  const m = text.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
  return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : text;
}

interface Opts { resources: Map<string, string> }

function inline(node: Node, o: Opts): string {
  if (node.nodeType === NodeType.TEXT_NODE) return escapeText(node.text.replace(/\s+/g, " "));
  if (!isEl(node)) return "";
  const tag = node.tagName?.toLowerCase() ?? "";
  if (tag === "br") return "  \n";
  if (tag === "img" || tag === "object" || tag === "iframe") return media(node, o);
  let inner = node.childNodes.map((c) => inline(c, o)).join("");
  const st = style(node);
  if (tag === "code" || /font-family:\s*['"]?(consolas|courier|monaco|menlo|lucida console)/.test(st)) {
    const raw = node.text.replace(/\s+/g, " ");
    return raw.trim() ? "`" + raw.replace(/`/g, "'") + "`" : raw;
  }
  if (tag === "a") {
    const href = node.getAttribute("href");
    return href && /^(https?:|mailto:|onenote:)/i.test(href) ? `[${inner.trim() || href}](${href.replace(/[()\s]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"))})` : inner;
  }
  if (tag === "b" || tag === "strong" || /font-weight:\s*(bold|[6-9]00)/.test(st)) inner = wrap(inner, "**");
  if (tag === "i" || tag === "em" || /font-style:\s*italic/.test(st)) inner = wrap(inner, "*");
  if (tag === "s" || tag === "del" || tag === "strike" || /line-through/.test(st)) inner = wrap(inner, "~~");
  return inner;
}

function media(el: HTMLElement, o: Opts): string {
  const tag = el.tagName.toLowerCase();
  if (tag === "img") {
    const src = el.getAttribute("data-fullres-src") || el.getAttribute("src") || "";
    const url = o.resources.get(src) ?? (/^https?:/.test(src) && !resourceId(src) ? src : null);
    const alt = (el.getAttribute("alt") ?? "").replace(/[[\]\n]/g, " ").trim();
    return url ? `![${alt}](${url})` : alt ? `*[image: ${alt}]*` : "";
  }
  if (tag === "object") {
    const name = el.getAttribute("data-attachment") || "attachment";
    const url = o.resources.get(el.getAttribute("data") ?? "");
    return url ? `[${name.replace(/[[\]]/g, "")}](${url})` : `*[file: ${name}]*`;
  }
  const src = el.getAttribute("data-original-src") || el.getAttribute("src");
  return src ? `[Embedded video](${src})` : "";
}

function hasBlockChild(el: HTMLElement) {
  return el.childNodes.some((c) => isEl(c) && BLOCKS.has(c.tagName.toLowerCase()) && c.tagName.toLowerCase() !== "br");
}

function todoPrefix(el: HTMLElement) {
  const t = el.getAttribute("data-tag") ?? "";
  if (/to-do:completed/.test(t)) return "[x] ";
  if (/to-do/.test(t)) return "[ ] ";
  return "";
}

function blocks(el: HTMLElement, o: Opts, out: string[]) {
  let para = "";
  const flush = () => {
    const t = para.replace(/[ \t]+\n/g, "  \n").trim();
    if (t) out.push(t);
    para = "";
  };
  for (const c of el.childNodes) {
    if (!isEl(c)) { para += inline(c, o); continue; }
    const tag = c.tagName.toLowerCase();
    if (!BLOCKS.has(tag)) { para += inline(c, o); continue; }
    if (tag === "br") { para += "  \n"; continue; }
    flush();
    out.push(...block(c, o));
  }
  flush();
}

function block(el: HTMLElement, o: Opts): string[] {
  const tag = el.tagName.toLowerCase();
  const h = tag.match(/^h([1-6])$/);
  if (h) {
    const t = inline(el, o).replace(/\s*\n\s*/g, " ").trim();
    return t ? [`${"#".repeat(Number(h[1]))} ${t}`] : [];
  }
  if (tag === "hr") return ["---"];
  if (tag === "img" || tag === "object" || tag === "iframe") { const m = media(el, o); return m ? [m] : []; }
  if (tag === "pre") {
    // <pre> is kept as raw text, so tags inside it (<code>, highlighting spans) are still there.
    const raw = /</.test(el.rawText) ? parse(`<div>${el.rawText.replace(/<br\s*\/?>/gi, "\n")}</div>`).text : el.text;
    return ["```" + (el.getAttribute("data-lang") ?? "") + "\n" + raw.replace(/\n+$/, "") + "\n```"];
  }
  if (tag === "ul" || tag === "ol") return [list(el, o, 0)];
  if (tag === "table") return [table(el, o)];
  if (tag === "blockquote" || tag === "cite") {
    const inner: string[] = [];
    blocks(el, o, inner);
    return inner.length ? [inner.join("\n\n").split("\n").map((l) => "> " + l).join("\n")] : [];
  }
  if (tag === "p" && !hasBlockChild(el)) {
    const t = inline(el, o).trim();
    const todo = todoPrefix(el);
    if (todo) return [`- ${todo}${t}`];
    return t ? [t] : [];
  }
  // div, li outside a list, p with blocks inside: recurse
  const inner: string[] = [];
  blocks(el, o, inner);
  return inner;
}

function list(el: HTMLElement, o: Opts, depth: number): string {
  const ordered = el.tagName.toLowerCase() === "ol";
  let n = Number(el.getAttribute("start") ?? 1) || 1;
  const lines: string[] = [];
  const pad = "   ".repeat(depth);
  for (const li of el.childNodes) {
    if (!isEl(li)) continue;
    const tag = li.tagName.toLowerCase();
    if (tag === "ul" || tag === "ol") { lines.push(list(li, o, depth + 1)); continue; }
    if (tag !== "li") continue;
    let text = "";
    const nested: string[] = [];
    for (const c of li.childNodes) {
      if (isEl(c) && (c.tagName.toLowerCase() === "ul" || c.tagName.toLowerCase() === "ol")) nested.push(list(c, o, depth + 1));
      else if (isEl(c) && c.tagName.toLowerCase() === "p") text += (text ? " " : "") + inline(c, o).trim();
      else text += inline(c, o);
    }
    const todo = todoPrefix(li) || (li.querySelector("p[data-tag]") ? todoPrefix(li.querySelector("p[data-tag]")!) : "");
    lines.push(`${pad}${ordered ? `${n++}.` : "-"} ${todo}${text.replace(/\s*\n\s*/g, " ").trim()}`);
    lines.push(...nested);
  }
  return lines.join("\n");
}

function table(el: HTMLElement, o: Opts): string {
  const rows = el.querySelectorAll("tr").map((tr) =>
    tr.childNodes.filter((c): c is HTMLElement => isEl(c) && /^t[dh]$/i.test(c.tagName)).map((td) => {
      const parts: string[] = [];
      blocks(td, o, parts);
      return parts.join("<br>").replace(/\n/g, "<br>").replace(/\|/g, "\\|").trim();
    }),
  );
  if (!rows.length) return "";
  const cols = Math.max(...rows.map((r) => r.length));
  const line = (r: string[]) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? "").join(" | ")} |`;
  return [line(rows[0]!), `|${" --- |".repeat(cols)}`, ...rows.slice(1).map(line)].join("\n");
}

export function onenoteToMarkdown(html: string, resources: Map<string, string> = new Map()) {
  const root = parse(html, { blockTextElements: { pre: true, script: false, style: false } });
  const title = root.querySelector("title")?.text.trim() ?? "";
  const body = root.querySelector("body") ?? root;
  const out: string[] = [];
  blocks(body, { resources }, out);
  // OneNote lists are often split into one <ul> per item; markdown joins them back.
  const markdown = out.join("\n\n").replace(/^(\s*(?:-|\d+\.) .*)\n\n(?=\s*(?:-|\d+\.) )/gm, "$1\n").replace(/\n{3,}/g, "\n\n").trim();
  return { title, markdown };
}

// ---- Any web page or email (web clipper, email-to-note) ----

const JUNK = "script, style, noscript, template, svg, canvas, form, button, input, select, textarea, nav, iframe:not([src*='youtube']):not([src*='vimeo']), [aria-hidden='true'], [hidden], .sr-only, .visually-hidden";
const PAGE_JUNK = "header, footer, aside, [role='navigation'], [role='banner'], [role='contentinfo'], [role='complementary'], .advert, .ads, .ad, .cookie, .newsletter, .share, .social, .comments, #comments, .related";

function absolute(url: string, base?: string) {
  if (!url || /^(data:|javascript:)/i.test(url)) return "";
  try { return base ? new URL(url, base).href : url; } catch { return url; }
}

/**
 * HTML to markdown for clipped pages and emails. `page` picks the main part of a full web page
 * (article / main / the body) and drops menus, headers and footers. Relative links and pictures
 * are made absolute with `baseUrl`.
 */
export function htmlToMarkdown(html: string, opts: { baseUrl?: string; page?: boolean; resources?: Map<string, string> } = {}) {
  const resources = opts.resources ?? new Map<string, string>();
  const root = parse(html, { blockTextElements: { pre: true, script: false, style: false, noscript: false } });
  const title = (root.querySelector("meta[property='og:title']")?.getAttribute("content") || root.querySelector("title")?.text || "").trim();
  for (const el of root.querySelectorAll(JUNK)) el.remove();
  let body: HTMLElement = root.querySelector("body") ?? root;
  if (opts.page) {
    const main = root.querySelector("article") ?? root.querySelector("main") ?? root.querySelector("[role='main']") ?? root.querySelector("#content, .content, .post, .entry-content");
    if (main && main.text.trim().length > 200) body = main;
    for (const el of body.querySelectorAll(PAGE_JUNK)) el.remove();
  }
  for (const img of body.querySelectorAll("img")) {
    const raw = img.getAttribute("src") || img.getAttribute("data-src") || img.getAttribute("data-lazy-src") || "";
    if (resources.has(raw)) continue; // e.g. an email's cid: picture, already saved as an attachment
    const src = absolute(raw, opts.baseUrl);
    if (src && /^https?:/i.test(src)) img.setAttribute("src", src);
    else img.remove();
  }
  for (const a of body.querySelectorAll("a")) {
    const href = a.getAttribute("href") ?? "";
    if (href.startsWith("#")) a.removeAttribute("href");
    else if (href) a.setAttribute("href", absolute(href, opts.baseUrl));
  }
  // <pre><code class="language-js"> keeps its language
  for (const pre of body.querySelectorAll("pre")) {
    const lang = `${pre.getAttribute("class") ?? ""} ${pre.rawText.match(/^\s*<code[^>]*class="([^"]*)"/)?.[1] ?? ""}`.match(/(?:language|lang)-([\w+#-]+)/)?.[1];
    if (lang) pre.setAttribute("data-lang", lang);
  }
  const out: string[] = [];
  blocks(body, { resources }, out);
  const markdown = out
    .join("\n\n")
    .replace(/^(\s*(?:-|\d+\.) .*)\n\n(?=\s*(?:-|\d+\.) )/gm, "$1\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, markdown };
}
