import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import posix from "node:path/posix";
import type { Actor, Ctx } from "./context.js";
import { slugify } from "../util.js";
import type { NotebookRow } from "./notebooks.js";
import { createNote, updateNote } from "./notes.js";
import { saveAttachment } from "./attachments.js";
import { detectTools, ocr, run } from "./fileText.js";

/**
 * A PDF imported into a notebook becomes pages you can read, search and edit: one overview note that shows
 * the original PDF and lists its pages, and a page under it for every page of the PDF with that page's text
 * as markdown. Pages without text (scans) get a picture of the page, plus the words OCR found in it when
 * tesseract is installed. Importing the same file again updates the same notes (matched by address).
 *
 * Needs pdftotext/pdftoppm (poppler-utils, in the Docker image). Without them `canSplitPdfs` is false and
 * the import falls back to one note showing the file.
 */

/** More pages than this and several PDF pages share a note, so a 1,000-page book doesn't make 1,000 notes. */
const MAX_PAGE_NOTES = 300;
/** Scanned pages read with OCR during one import (OCR takes seconds a page). The rest show only the picture. */
const MAX_OCR_PAGES = 50;
/** Pictures made of scanned pages during one import. */
const MAX_PAGE_IMAGES = 500;
/** A page with fewer letters than this counts as a scan. */
const MIN_PAGE_TEXT = 20;

export async function canSplitPdfs() {
  const t = await detectTools();
  return t.pdftotext;
}

export const isPdf = (name: string) => /\.pdf$/i.test(name);

/** Title and page count from pdfinfo, when it's there. */
async function pdfInfo(file: string): Promise<{ title: string | null; pages: number | null }> {
  try {
    const out = await run("pdfinfo", ["-enc", "UTF-8", file], 30_000);
    const title = out.match(/^Title:\s*(.+)$/m)?.[1]?.trim() || null;
    const pages = Number(out.match(/^Pages:\s*(\d+)$/m)?.[1]) || null;
    return { title, pages };
  } catch {
    return { title: null, pages: null };
  }
}

/** The text of each page (pdftotext separates pages with a form feed). */
export async function pdfPageTexts(file: string): Promise<string[]> {
  const out = await run("pdftotext", ["-q", "-enc", "UTF-8", file, "-"], 300_000);
  const pages = out.split("\f");
  if (pages.length > 1 && !pages[pages.length - 1]!.trim()) pages.pop(); // after the last page's form feed
  return pages;
}

const escapeLine = (s: string) =>
  s
    // Text that would read as markdown structure or Racky syntax: headings, quotes, tables, #tags, [[links]].
    .replace(/^(\s*)([#>|+=])/, "$1\\$2")
    .replace(/(^|[\s(])#(?=[\p{L}\p{N}_])/gu, "$1\\#")
    .replace(/\[\[/g, "\\[\\[")
    .replace(/</g, "&lt;");

const BULLET = /^\s*([•●▪◦‣∙·*–—-]|\(?\d{1,3}[.)])\s+/u;
const looksLikeHeading = (line: string) => {
  const s = line.trim();
  if (s.length < 3 || s.length > 70 || /[.,;:!?]$/.test(s) || !/\p{L}/u.test(s)) return false;
  const letters = s.replace(/[^\p{L}]/gu, "");
  const caps = letters.length >= 3 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
  return caps || /^(\d+(\.\d+)*\.?|chapter\s+\d+|section\s+\d+|part\s+[ivx\d]+)\s+\p{Lu}/iu.test(s);
};

/**
 * Plain text from one PDF page as readable markdown: wrapped lines joined into paragraphs, words broken
 * with a hyphen at a line end put back together, bullets and numbered lists kept as lists, short
 * standalone ALL CAPS or numbered lines ("2.1 Results") as headings. Anything markdown would read as
 * syntax is escaped, so the text shows as it was.
 */
export function pageMarkdown(text: string): string {
  const blocks = text.replace(/\r/g, "").split(/\n\s*\n/);
  // pdftotext often prints a list's bullets as a block of their own, with the items in the next block.
  for (let i = 0; i + 1 < blocks.length; i++) {
    const marks = blocks[i]!.split("\n").filter((l) => l.trim());
    const items = blocks[i + 1]!.split("\n").filter((l) => l.trim());
    if (marks.length && marks.every((l) => /^\s*[•●▪◦‣∙·–-]\s*$/u.test(l)) && items.length === marks.length) {
      blocks.splice(i, 2, items.map((l) => `• ${l.trim()}`).join("\n"));
    }
  }
  const out: string[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());
    // A heading on its own line, often straight above its paragraph (pdftotext doesn't always leave a gap).
    // ("1. Milk" above "2. Eggs" is a list, though.)
    if (lines.length && looksLikeHeading(lines[0]!) && !(BULLET.test(lines[0]!) && lines[1] && BULLET.test(lines[1]))) out.push(`### ${escapeLine(lines.shift()!.trim())}`);
    if (!lines.length) continue;
    const items: string[] = [];
    let cur = "";
    const flush = () => { if (cur) items.push(cur); cur = ""; };
    let anyItem = false;
    for (const raw of lines) {
      const line = raw.trim();
      const bullet = line.match(BULLET);
      if (bullet) {
        flush();
        anyItem = true;
        const num = bullet[1]!.match(/\d+/)?.[0];
        const marker = num ? `${num}.` : "-";
        cur = `${marker} ${escapeLine(line.slice(bullet[0].length).trim())}`;
        continue;
      }
      if (!cur) { cur = escapeLine(line); continue; }
      // A word split over two lines with a hyphen ("docu-\nment") joins up again.
      if (/\p{Ll}-$/u.test(cur) && /^\p{Ll}/u.test(line)) cur = cur.slice(0, -1) + escapeLine(line);
      else cur += " " + escapeLine(line);
    }
    flush();
    out.push(anyItem ? items.join("\n") : items.join("\n\n"));
  }
  return out.join("\n\n");
}

/** A short name for a page: its first heading-like line, if any. */
function pageHeading(text: string): string | null {
  for (const block of text.split(/\n\s*\n/).slice(0, 4)) {
    const lines = block.split("\n").filter((l) => l.trim());
    if (lines.length && looksLikeHeading(lines[0]!)) {
      const s = lines[0]!.trim().replace(/\s+/g, " ");
      // ALL CAPS reads better in a list in title case.
      return s === s.toUpperCase() ? s.toLowerCase().replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase()) : s;
    }
  }
  return null;
}

const altName = (s: string) => s.replace(/[[\]()]/g, "");

export interface PdfImportResult { created: number; updated: number; attachments: number; notes: number; noteIds: string[] }

/**
 * Turn one PDF into an overview note plus a note per page (or per few pages for long PDFs).
 * `name` is the file's path in the import (it makes the addresses), `bytes` the file. null: the PDF couldn't be read.
 */
export async function importPdfAsPages(ctx: Ctx, actor: Actor, nb: NotebookRow, name: string, bytes: Uint8Array): Promise<PdfImportResult | null> {
  const t = await detectTools();
  const base = posix.basename(name);
  const res: PdfImportResult = { created: 0, updated: 0, attachments: 0, notes: 0, noteIds: [] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "racky-pdf-"));
  try {
    const file = path.join(dir, "in.pdf");
    fs.writeFileSync(file, bytes);
    const info = await pdfInfo(file);
    // A PDF that can't be read (damaged, password-protected) is imported as a plain file instead.
    const texts = await pdfPageTexts(file).catch(() => null);
    if (!texts) return null;
    const pageCount = Math.max(texts.length, info.pages ?? 0);
    while (texts.length < pageCount) texts.push("");

    const pdf = await saveAttachment(ctx, actor, { filename: base, mime: "application/pdf", body: new Blob([bytes as Uint8Array<ArrayBuffer>]).stream() });
    res.attachments++;

    const fileTitle = base.replace(/\.pdf$/i, "") || base;
    const title = (info.title && !/^(untitled|microsoft word - .*|.*\.(docx?|pdf))$/i.test(info.title) ? info.title : fileTitle).slice(0, 200);
    const slug = slugify(name.replace(/\.pdf$/i, "")).slice(0, 72);

    const upsert = (wantSlug: string, input: { title: string; content: string; parentId?: string | null; position?: number | null }) => {
      const existing = ctx.db.prepare("SELECT id FROM notes WHERE notebook_id = ? AND slug = ? AND deleted_at IS NULL").get(nb.id, wantSlug) as { id: string } | undefined;
      res.notes++;
      if (existing) {
        updateNote(ctx, actor, existing.id, input, "import");
        res.updated++;
        res.noteIds.push(existing.id);
        return existing.id;
      }
      const n = createNote(ctx, actor, { notebookId: nb.id, slug: wantSlug, kind: "note", ...input }, "import");
      res.created++;
      res.noteIds.push(n.id);
      return n.id;
    };

    // The overview goes first so the pages can sit under it; its list of pages is filled in at the end.
    const overviewId = upsert(slug, { title, content: `# ${title}\n` });

    const per = Math.ceil(pageCount / MAX_PAGE_NOTES) || 1;
    const contents: string[] = [];
    let ocrLeft = MAX_OCR_PAGES;
    let imagesLeft = MAX_PAGE_IMAGES;
    let scanned = 0;
    for (let first = 1, pos = 0; first <= pageCount; first += per, pos++) {
      const last = Math.min(pageCount, first + per - 1);
      const label = first === last ? `Page ${first}` : `Pages ${first}–${last}`;
      const parts: string[] = [];
      let heading: string | null = null;
      for (let p = first; p <= last; p++) {
        const text = texts[p - 1] ?? "";
        if (first !== last) parts.push(`## Page ${p}`);
        if (text.replace(/\s/g, "").length >= MIN_PAGE_TEXT) {
          heading ??= pageHeading(text);
          parts.push(pageMarkdown(text));
          continue;
        }
        // A scan (or an empty page): a picture of it, and what OCR can read.
        scanned++;
        if (t.pdftoppm && imagesLeft > 0) {
          imagesLeft--;
          const stem = path.join(dir, `p${p}`);
          try {
            await run("pdftoppm", ["-r", "150", "-png", "-singlefile", "-f", String(p), "-l", String(p), file, stem], 120_000);
            const png = fs.readFileSync(stem + ".png");
            const img = await saveAttachment(ctx, actor, { filename: `${fileTitle} p${p}.png`, mime: "image/png", body: new Blob([png]).stream() });
            res.attachments++;
            parts.push(`![${altName(fileTitle)}, page ${p}](${img.url})`);
            if (t.tesseract && ocrLeft > 0) {
              ocrLeft--;
              const read = (await ocr(stem + ".png").catch(() => "")).trim();
              if (read) parts.push(`> [!note]- Text read from the picture (OCR)\n${pageMarkdown(read).split("\n").map((l) => "> " + l).join("\n")}`);
            }
            fs.rmSync(stem + ".png", { force: true });
          } catch {
            parts.push(`*This page has no text Racky could read.*`);
          }
        } else {
          parts.push(`*This page has no text Racky could read.*`);
        }
      }
      // The original page(s), folded away under the text.
      parts.push(`> [!toggle]- Original ${first === last ? "page" : "pages"} in the PDF\n> ![${altName(base)} (page ${first})](${pdf.url})`);
      const pageTitle = `${label}${heading ? ` · ${heading}` : ""}`.slice(0, 200);
      const pageSlug = `${slug}-p${first}`;
      upsert(pageSlug, { title: pageTitle, content: `# ${pageTitle}\n\n${parts.join("\n\n")}\n`, parentId: overviewId, position: pos });
      contents.push(`- [${pageTitle.replace(/[[\]]/g, "")}](/${nb.slug}/${pageSlug})`);
    }

    const facts = [`${pageCount} ${pageCount === 1 ? "page" : "pages"}`, `imported from [📎 ${base.replace(/[[\]]/g, "")}](${pdf.url})`];
    if (scanned) facts.push(`${scanned} scanned ${scanned === 1 ? "page" : "pages"}${t.tesseract ? "" : " (install tesseract to read their text)"}`);
    const overview = [
      `# ${title}`,
      facts.join(" · "),
      `![${altName(base)}](${pdf.url})`,
      contents.length ? `## Pages\n\n${contents.join("\n")}` : "",
    ].filter(Boolean).join("\n\n") + "\n";
    updateNote(ctx, actor, overviewId, { content: overview, title }, "import");
    return res;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
