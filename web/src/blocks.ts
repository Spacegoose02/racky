/**
 * Blocks on top of markdown. Everything stays plain markdown in the file, so agents, exports
 * and other editors keep working:
 *
 *   > [!tip] Title          callout (note, info, tip, success, question, warning, danger, bug, example, quote)
 *   > [!warning]- Title     folded callout (+ starts open)
 *   > [!toggle]- Summary    toggle (plain fold-out)
 *   > [!columns]            columns, split by --- lines inside
 *   https://youtu.be/…      a link alone on a line becomes an embed (YouTube, Vimeo, Loom, Spotify, Figma)
 *
 * The / menu in the editor inserts these and the usual markdown blocks.
 */
import { localDate, localTime } from "./query";

type HNode = { type: string; tagName?: string; value?: string; children?: HNode[]; properties?: Record<string, unknown> };

export const CALLOUTS: Record<string, { icon: string; label: string }> = {
  note: { icon: "📝", label: "Note" },
  info: { icon: "ℹ️", label: "Info" },
  tip: { icon: "💡", label: "Tip" },
  success: { icon: "✅", label: "Done" },
  question: { icon: "❓", label: "Question" },
  warning: { icon: "⚠️", label: "Warning" },
  danger: { icon: "🔥", label: "Danger" },
  bug: { icon: "🐛", label: "Bug" },
  example: { icon: "🧪", label: "Example" },
  quote: { icon: "💬", label: "Quote" },
  toggle: { icon: "", label: "Details" },
};
const ALIASES: Record<string, string> = {
  important: "info", abstract: "note", summary: "note", tldr: "note", todo: "info", hint: "tip", check: "success", done: "success",
  help: "question", faq: "question", caution: "warning", attention: "warning", error: "danger", failure: "danger", fail: "danger",
  missing: "danger", cite: "quote", details: "toggle", fold: "toggle",
};

const el = (tagName: string, className: string[] | null, children: HNode[], props: Record<string, unknown> = {}): HNode => ({
  type: "element", tagName, properties: { ...(className ? { className } : {}), ...props }, children,
});
const text = (value: string): HNode => ({ type: "text", value });
const isWhitespace = (n: HNode) => n.type === "text" && !n.value?.trim();

function calloutOf(bq: HNode): HNode | null {
  const kids = bq.children ?? [];
  const pIndex = kids.findIndex((k) => !isWhitespace(k));
  const p = kids[pIndex];
  if (!p || p.tagName !== "p" || !p.children?.length) return null;
  const first = p.children[0]!;
  if (first.type !== "text") return null;
  const m = first.value!.match(/^\[!([a-zA-Z-]+)\]([+-]?)[ \t]*([^\n]*)(\n|$)/);
  if (!m) return null;
  const raw = m[1]!.toLowerCase();
  const type = raw === "columns" ? "columns" : CALLOUTS[raw] ? raw : ALIASES[raw] ?? "note";
  const fold = m[2] as "" | "+" | "-";
  const rest = first.value!.slice(m[0].length);
  // The title is the rest of the first line; inline formatting on that line stays in the title too.
  let titleNodes: HNode[] = m[3] ? [text(m[3])] : [];
  let bodyInline: HNode[];
  if (m[4] === "\n" || rest) {
    bodyInline = [...(rest ? [text(rest)] : []), ...p.children.slice(1)];
  } else {
    // No line break in the first text node: following inline nodes up to a newline are part of the title.
    const after = p.children.slice(1);
    const brAt = after.findIndex((n) => n.type === "text" && n.value?.includes("\n"));
    if (brAt === -1) { titleNodes = [...titleNodes, ...after]; bodyInline = []; }
    else {
      const t = after[brAt]!.value!;
      const nl = t.indexOf("\n");
      titleNodes = [...titleNodes, ...after.slice(0, brAt), ...(nl > 0 ? [text(t.slice(0, nl))] : [])];
      bodyInline = [text(t.slice(nl + 1)), ...after.slice(brAt + 1)];
    }
  }
  const body: HNode[] = [
    ...(bodyInline.some((n) => !isWhitespace(n)) ? [el("p", null, bodyInline)] : []),
    ...kids.slice(pIndex + 1),
  ];

  if (type === "columns") {
    const cols: HNode[][] = [[]];
    for (const n of body) {
      if (n.tagName === "hr") cols.push([]);
      else cols[cols.length - 1]!.push(n);
    }
    return el("div", ["md-columns"], cols.filter((c) => c.some((n) => !isWhitespace(n))).map((c) => el("div", ["md-column"], c)));
  }

  const info = CALLOUTS[type]!;
  const title = titleNodes.some((n) => !isWhitespace(n)) ? titleNodes : [text(info.label)];
  const classes = type === "toggle" ? ["md-toggle"] : ["callout", `callout-${type}`];
  const icon = info.icon ? [el("span", ["callout-icon"], [text(info.icon)], { ariaHidden: "true" })] : [];
  if (fold || type === "toggle") {
    return el("details", classes, [el("summary", ["callout-title"], [...icon, el("span", null, title)]), el("div", ["callout-body"], body)], fold === "+" ? { open: true } : {});
  }
  return el("div", classes, [el("div", ["callout-title"], [...icon, el("span", null, title)]), el("div", ["callout-body"], body)]);
}

/** Where a link can be shown as an embedded player, its embed address. */
export function embedUrl(href: string): { src: string; kind: string; tall?: boolean } | null {
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\./, "");
  let id: string | null = null;
  if (host === "youtube.com") id = u.pathname === "/watch" ? u.searchParams.get("v") : u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{6,})/)?.[1] ?? null;
  if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0] || null;
  if (id && /^[\w-]{6,20}$/.test(id)) {
    const t = u.searchParams.get("t");
    const start = t ? Number.parseInt(t, 10) : 0;
    return { src: `https://www.youtube-nocookie.com/embed/${id}${start ? `?start=${start}` : ""}`, kind: "youtube" };
  }
  const vimeo = host === "vimeo.com" && u.pathname.match(/^\/(\d+)/);
  if (vimeo) return { src: `https://player.vimeo.com/video/${vimeo[1]}`, kind: "vimeo" };
  const loom = host === "loom.com" && u.pathname.match(/^\/share\/([\w-]+)/);
  if (loom) return { src: `https://www.loom.com/embed/${loom[1]}`, kind: "loom" };
  const spotify = host === "open.spotify.com" && u.pathname.match(/^\/(track|album|playlist|episode|show)\/(\w+)/);
  if (spotify) return { src: `https://open.spotify.com/embed/${spotify[1]}/${spotify[2]}`, kind: "spotify", tall: spotify[1] !== "track" };
  if (host === "figma.com" && /^\/(file|design|proto|board)\//.test(u.pathname)) {
    return { src: `https://www.figma.com/embed?embed_host=racky&url=${encodeURIComponent(href)}`, kind: "figma" };
  }
  return null;
}

/** rehype plugin: callouts, toggles, columns and embeds. */
export function rehypeBlocks() {
  const walk = (node: HNode) => {
    if (!node.children) return;
    node.children = node.children.map((child) => {
      if (child.tagName === "blockquote") {
        const c = calloutOf(child);
        if (c) { walk(c); return c; }
      }
      if (child.tagName === "p") {
        const real = (child.children ?? []).filter((n) => !isWhitespace(n));
        const a = real[0];
        if (real.length === 1 && a?.tagName === "a") {
          const href = String(a.properties?.href ?? "");
          const label = (a.children ?? []).map((n) => n.value ?? "").join("");
          const e = label === href || label === href.replace(/^https?:\/\//, "") ? embedUrl(href) : null;
          if (e) {
            return el("div", ["md-embed", `md-embed-${e.kind}`, ...(e.tall ? ["tall"] : [])], [
              el("iframe", null, [], {
                src: e.src, title: `${e.kind} embed`, loading: "lazy", allowFullScreen: true, referrerPolicy: "strict-origin-when-cross-origin",
                allow: "autoplay; clipboard-write; encrypted-media; picture-in-picture; fullscreen",
              }),
              el("a", ["md-embed-link", "print-only-inline"], [text(href)], { href }),
            ]);
          }
        }
      }
      walk(child);
      return child;
    });
  };
  return (tree: HNode) => walk(tree);
}

// ---- The / menu ----

export interface SlashItem {
  id: string;
  label: string;
  hint: string;
  keywords?: string;
  /** Text to put in place of "/query". "‸" marks where the cursor goes. */
  insert?: string;
  /** Instead of text, ask the editor to do something (pick a file). */
  action?: "upload";
}

const date = () => localDate();
export function slashItems(): SlashItem[] {
  return [
    { id: "h1", label: "Heading 1", hint: "#", keywords: "title big", insert: "# ‸" },
    { id: "h2", label: "Heading 2", hint: "##", keywords: "subtitle", insert: "## ‸" },
    { id: "h3", label: "Heading 3", hint: "###", insert: "### ‸" },
    { id: "todo", label: "To-do list", hint: "- [ ]", keywords: "task check checkbox", insert: "- [ ] ‸" },
    { id: "bullet", label: "Bulleted list", hint: "-", keywords: "ul unordered", insert: "- ‸" },
    { id: "number", label: "Numbered list", hint: "1.", keywords: "ol ordered", insert: "1. ‸" },
    { id: "quote", label: "Quote", hint: ">", keywords: "blockquote", insert: "> ‸" },
    ...Object.entries(CALLOUTS)
      .filter(([k]) => k !== "toggle" && k !== "quote")
      .map(([k, v]) => ({ id: `callout-${k}`, label: `${v.label} callout`, hint: v.icon, keywords: "callout box admonition alert", insert: `> [!${k}] ‸` })),
    { id: "toggle", label: "Toggle", hint: "▸", keywords: "fold collapse details spoiler accordion", insert: "> [!toggle]- ‸\n> Hidden until opened" },
    { id: "columns", label: "Two columns", hint: "▥", keywords: "layout side by side grid", insert: "> [!columns]\n> ‸Left\n>\n> ---\n>\n> Right" },
    { id: "columns3", label: "Three columns", hint: "▥", keywords: "layout grid", insert: "> [!columns]\n> ‸One\n>\n> ---\n>\n> Two\n>\n> ---\n>\n> Three" },
    { id: "table", label: "Table", hint: "|", keywords: "grid rows", insert: "| ‸Column | Column |\n| --- | --- |\n|  |  |\n" },
    { id: "sheet", label: "Spreadsheet", hint: "=SUM", keywords: "excel cells formula calculate numbers budget grid table sheet", insert: "```sheet\n‸Item, Qty, Price, Total\nApples, 3, 0.50, =B2*C2\nPears, 2, 0.75, =B3*C3\nTotal, =SUM(B2:B3), , =SUM(D2:D3)\n```" },
    { id: "code", label: "Code block", hint: "```", keywords: "snippet pre", insert: "```‸\n\n```" },
    { id: "mermaid", label: "Diagram", hint: "mermaid", keywords: "chart flowchart graph sequence", insert: "```mermaid\nflowchart LR\n  A[‸Start] --> B[Finish]\n```" },
    { id: "math", label: "Math", hint: "$$", keywords: "equation latex katex formula", insert: "$$\n‸\n$$" },
    { id: "divider", label: "Divider", hint: "---", keywords: "hr line rule separator", insert: "\n---\n‸" },
    { id: "image", label: "Image or file", hint: "upload", keywords: "picture photo attach upload pdf", action: "upload" },
    { id: "embed", label: "Embed", hint: "YouTube, Vimeo…", keywords: "video youtube vimeo loom spotify figma iframe", insert: "https://‸" },
    { id: "link", label: "Link to page", hint: "[[", keywords: "wiki page reference", insert: "[[‸" },
    { id: "date", label: "Today's date", hint: date(), keywords: "now day", insert: `${date()}‸` },
    { id: "time", label: "Time", hint: localTime(), keywords: "now clock", insert: `${localTime()}‸` },
    { id: "mention", label: "Mention someone", hint: "@", keywords: "person user notify", insert: "@‸" },
    { id: "tag", label: "Tag", hint: "#", keywords: "label", insert: "#‸" },
  ];
}

export function filterSlash(items: SlashItem[], q: string) {
  const s = q.trim().toLowerCase();
  if (!s) return items;
  return items
    .map((it) => {
      const label = it.label.toLowerCase();
      const score = label.startsWith(s) ? 3 : label.split(/\s+/).some((w) => w.startsWith(s)) ? 2 : `${label} ${it.keywords ?? ""} ${it.id}`.includes(s) ? 1 : 0;
      return { it, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.it);
}
