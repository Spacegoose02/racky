// Link previews and search-engine tags for public pages. When the server hands out the web app's
// index.html for a public notebook or page, the <head> gets a real title, description, Open Graph and
// Twitter tags and a canonical link, so links shared in chats and search results show what the page is.
//
// Only content anyone can already read anonymously is used (the same checks as /api/public, never with a
// signed-in reader), so private notes never leak into a preview. Share links (/s/...) get nothing.
import type { Ctx } from "./context.js";
import { describe, publicNotebook, publicNoteBySlug } from "./publicPages.js";
import { publicVersion, publicVersionNote } from "./sites.js";

export interface PagePreview {
  title: string;
  description: string;
  url: string;
  image: string;
  type: "website" | "article";
  siteName: string;
}

const APP_PATHS = new Set(["", "n", "nb", "search", "settings", "trash", "kb", "go", "today", "daily", "inbox", "graph", "clip", "ask", "sites", "s", "api", "mcp", "assets"]);

const frontProp = (content: string | undefined, key: string) => {
  const fm = content?.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return fm?.[1]?.match(new RegExp(`^${key}:\\s*(.+)$`, "m"))?.[1]?.trim().replace(/^["']|["']$/g, "") || "";
};

/**
 * Preview for a path of the web app. `site` is the notebook slug when the request came in on a doc-site domain
 * (paths there drop the notebook). `origin` is e.g. https://notes.sgiu.net. Null when it's not a public page.
 */
export function previewFor(ctx: Ctx, pathname: string, origin: string, site: string | null): PagePreview | null {
  let parts: string[];
  try {
    parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (!site) {
    if (!parts.length || APP_PATHS.has(parts[0]!)) return null;
  } else if (parts[0] === "s" || parts[0] === "api") return null;
  const nbSlug = site ?? parts.shift()!;
  let label: string | undefined;
  if (parts[0] === "v" && parts[1]) {
    label = parts[1];
    parts = parts.slice(2);
  }
  const noteSlug = parts[0];
  if (parts.length > 1) return null;
  const abs = (u: string) => (/^https?:\/\//.test(u) ? u : origin + (u.startsWith("/") ? u : "/" + u));
  const url = abs(pathname || "/");

  try {
    if (!noteSlug) {
      const book = label ? publicVersion(ctx, nbSlug, label) : publicNotebook(ctx, nbSlug, null);
      const siteName = book.site.title || book.notebook.title;
      const homeId = book.site.homeNoteId;
      const home = homeId && !label ? (() => { try { return publicNoteBySlug(ctx, nbSlug, homeId, null).note; } catch { return null; } })() : null;
      const image = frontProp(home?.content, "image");
      return {
        title: label ? `${siteName} ${label}` : siteName,
        description: frontProp(home?.content, "tagline") || home?.description || book.notebook.description || describe(home?.content ?? "") || `${siteName} on Racky`,
        url,
        image: abs(image || "/racky.png"),
        type: "website",
        siteName,
      };
    }
    const page = label ? publicVersionNote(ctx, nbSlug, label, noteSlug) : publicNoteBySlug(ctx, nbSlug, noteSlug, null);
    const siteName = ("site" in page && page.site?.title) || page.notebook.title;
    const content = "content" in page.note ? page.note.content : undefined;
    const image = frontProp(content, "image");
    return {
      title: page.note.title === siteName ? siteName : `${page.note.title} · ${siteName}`,
      description: page.note.description || `${page.note.title}, in ${siteName}`,
      url,
      image: abs(image || "/racky.png"),
      type: "article",
      siteName,
    };
  } catch {
    return null; // not public, or no such page
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The tags for <head>, everything escaped. */
export function previewTags(p: PagePreview) {
  const title = esc(p.title.slice(0, 200));
  const desc = esc(p.description.replace(/\s+/g, " ").trim().slice(0, 300));
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${desc}" />`,
    `<link rel="canonical" href="${esc(p.url)}" />`,
    `<meta property="og:type" content="${p.type}" />`,
    `<meta property="og:site_name" content="${esc(p.siteName.slice(0, 200))}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${desc}" />`,
    `<meta property="og:url" content="${esc(p.url)}" />`,
    `<meta property="og:image" content="${esc(p.image)}" />`,
    `<meta name="twitter:card" content="${p.image.endsWith("/racky.png") ? "summary" : "summary_large_image"}" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${desc}" />`,
    `<meta name="twitter:image" content="${esc(p.image)}" />`,
  ].join("\n    ");
}

/** index.html with the preview tags in place of its plain <title>. */
export function withPreview(html: string, p: PagePreview | null) {
  if (!p) return html;
  const tags = previewTags(p);
  return /<title>[^<]*<\/title>/.test(html) ? html.replace(/<title>[^<]*<\/title>/, () => tags) : html.replace("</head>", () => `${tags}\n</head>`);
}
