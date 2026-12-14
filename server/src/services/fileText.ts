import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import os from "node:os";
import { unzipSync, strFromU8 } from "fflate";
import type { Ctx } from "./context.js";
import { HttpError, badRequest, now } from "../util.js";
import type { AttachmentRow } from "./attachments.js";
import { isAudio, transcribeBytes, transcriptionEnabled } from "./capture.js";

/**
 * Text inside attachments, so search finds words in PDFs, Office files, text files and
 * (with OCR) pictures and scanned PDFs.
 *
 * Uses tools when the server has them: `pdftotext` and `pdftoppm` (poppler-utils) for PDFs,
 * `tesseract` for OCR. The Docker image includes them. Without them those files are skipped
 * and everything else still works. Work happens in the background, one file at a time.
 */

const MAX_TEXT = 1_000_000;
const MAX_FILE = 200 * 1024 * 1024;
const OCR_PAGES = 20;

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|log|xml|ya?ml|ini|conf|cfg|toml|sh|ps1|bat|py|js|ts|tsx|jsx|css|html?|sql|rs|go|java|c|h|cpp|cs|rb|php|env\.example)$/i;
const OFFICE_EXT = /\.(docx|pptx|xlsx|odt|odp|ods)$/i;
const IMAGE_MIME = /^image\/(png|jpe?g|webp|gif|tiff|bmp)$/i;

type Tools = { pdftotext: boolean; pdftoppm: boolean; tesseract: boolean };
let tools: Promise<Tools> | null = null;
const has = (cmd: string, arg = "-v") =>
  new Promise<boolean>((resolve) => execFile(cmd, [arg], { timeout: 5000 }, (err) => resolve(!err || (err as NodeJS.ErrnoException).code !== "ENOENT")));
export function detectTools(): Promise<Tools> {
  tools ??= Promise.all([has("pdftotext"), has("pdftoppm"), has("tesseract", "--version")]).then(([a, b, c]) => ({ pdftotext: a, pdftoppm: b, tesseract: c }));
  return tools;
}
/** Tests: pretend some tools are missing. */
export function setToolsForTest(t: Tools | null) { tools = t ? Promise.resolve(t) : null; }

export const run = (cmd: string, args: string[], timeout = 120_000) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
  );

const xmlText = (xml: string) =>
  xml
    .replace(/<(w:p|a:p|text:p|text:h|row)[ >][\s\S]*?<\/\1>/g, (m) => m + "\n")
    .replace(/<w:tab\/>|<text:tab\/>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

function officeText(file: string, name: string): string {
  const zip = unzipSync(fs.readFileSync(file), {
    filter: (f) =>
      f.name === "word/document.xml" || /^ppt\/slides\/slide\d+\.xml$/.test(f.name) || f.name === "xl/sharedStrings.xml" || f.name === "content.xml" ||
      /^word\/(header|footer|footnotes)\d*\.xml$/.test(f.name),
  });
  const names = Object.keys(zip).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!names.length) throw new Error(`no text parts in ${path.extname(name)}`);
  return names.map((n) => xmlText(strFromU8(zip[n]!))).join("\n");
}

export async function ocr(file: string): Promise<string> {
  const lang = process.env.RACKY_OCR_LANG || "eng";
  return run("tesseract", [file, "-", "-l", lang], 180_000);
}

/** What text a file holds, and how it was found. null = nothing to do for this kind of file. */
export async function extractText(file: string, a: Pick<AttachmentRow, "filename" | "mime" | "size">): Promise<{ text: string; method: string } | null> {
  if (a.size > MAX_FILE) return null;
  const t = await detectTools();
  const name = a.filename.toLowerCase();
  if (a.mime === "application/pdf" || name.endsWith(".pdf")) {
    if (!t.pdftotext) return null;
    const text = await run("pdftotext", ["-q", "-enc", "UTF-8", file, "-"]);
    if (text.trim().length > 20 || !t.pdftoppm || !t.tesseract) return { text, method: "pdf" };
    // A scan: render the first pages and OCR them.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "racky-ocr-"));
    try {
      await run("pdftoppm", ["-r", "200", "-gray", "-png", "-l", String(OCR_PAGES), file, path.join(dir, "p")], 300_000);
      const pages = fs.readdirSync(dir).filter((f) => f.endsWith(".png")).sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
      let out = "";
      for (const p of pages) out += (await ocr(path.join(dir, p))) + "\n";
      return { text: out, method: "ocr" };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  if (OFFICE_EXT.test(name)) return { text: officeText(file, name), method: "office" };
  if (a.mime.startsWith("text/") || TEXT_EXT.test(name) || a.mime === "application/json") {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(Math.min(a.size, MAX_TEXT * 2));
      fs.readSync(fd, buf, 0, buf.length, 0);
      return { text: buf.toString("utf8"), method: "text" };
    } finally {
      fs.closeSync(fd);
    }
  }
  if (IMAGE_MIME.test(a.mime) && t.tesseract) return { text: await ocr(file), method: "ocr" };
  return null;
}

// ---- Background queue ----

let busy: Promise<void> | null = null;
let again = false;

/** Process every attachment without text yet. Safe to call often; runs one pass at a time. */
export function indexFiles(ctx: Ctx): Promise<void> {
  if (!ctx.db.open) return Promise.resolve();
  if (busy) { again = true; return busy; }
  busy = (async () => {
    do {
      again = false;
      if (!ctx.db.open) return;
      const rows = ctx.db
        .prepare("SELECT a.* FROM attachments a LEFT JOIN attachment_text t ON t.attachment_id = a.id WHERE t.attachment_id IS NULL OR t.status = 'pending' ORDER BY a.created_at LIMIT 200")
        .all() as AttachmentRow[];
      for (const a of rows) await indexOne(ctx, a);
      if (rows.length === 200) again = true;
    } while (again);
  })().finally(() => { busy = null; });
  return busy;
}

/** Save the words found in a file, for search (and for the transcript of a voice note). */
export function storeText(ctx: Ctx, a: AttachmentRow, status: string, method: string | null, text: string, error: string | null = null) {
  if (!ctx.db.open) return "";
  const body = text.replace(/\u0000/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_TEXT);
  ctx.db.transaction(() => {
    if (!ctx.db.prepare("SELECT 1 FROM attachments WHERE id = ?").get(a.id)) return; // deleted meanwhile
    ctx.db.prepare("DELETE FROM attachment_fts WHERE attachment_id = ?").run(a.id);
    if (body) ctx.db.prepare("INSERT INTO attachment_fts (attachment_id, filename, body) VALUES (?,?,?)").run(a.id, a.filename, body);
    ctx.db
      .prepare(
        `INSERT INTO attachment_text (attachment_id, status, method, chars, error, updated_at) VALUES (?,?,?,?,?,?)
         ON CONFLICT(attachment_id) DO UPDATE SET status = excluded.status, method = excluded.method, chars = excluded.chars, error = excluded.error, updated_at = excluded.updated_at`,
      )
      .run(a.id, body ? status : status === "error" ? "error" : "none", method, body.length, error, now());
  })();
  return body;
}

async function indexOne(ctx: Ctx, a: AttachmentRow) {
  const file = path.join(ctx.config.attachmentsDir, a.storage_path);
  try {
    if (!fs.existsSync(file)) return storeText(ctx, a, "error", null, "", "file missing");
    // Voice notes and other audio: speech to text, when a transcription service is set up.
    if (isAudio(a)) {
      if (!transcriptionEnabled(ctx) || a.size > MAX_AUDIO) return storeText(ctx, a, "none", null, "");
      return storeText(ctx, a, "done", "transcript", await transcribeFile(ctx, a));
    }
    const r = await extractText(file, a);
    if (!r) return storeText(ctx, a, "none", null, "");
    storeText(ctx, a, "done", r.method, r.text);
  } catch (e) {
    storeText(ctx, a, "error", null, "", String((e as Error).message ?? e).slice(0, 300));
  }
}

const MAX_AUDIO = 25 * 1024 * 1024;
const inflight = new Map<string, Promise<string>>();
/** One transcription per file at a time, shared by the background pass and the voice-note button. */
function transcribeFile(ctx: Ctx, a: AttachmentRow): Promise<string> {
  let p = inflight.get(a.id);
  if (!p) {
    const file = path.join(ctx.config.attachmentsDir, a.storage_path);
    p = transcribeBytes(ctx, new Uint8Array(fs.readFileSync(file)), a.filename, a.mime).finally(() => inflight.delete(a.id));
    inflight.set(a.id, p);
  }
  return p;
}

/** The transcript of an audio attachment, made now if it doesn't exist yet. */
export async function transcribeAttachment(ctx: Ctx, a: AttachmentRow) {
  if (!isAudio(a)) throw badRequest("not an audio file");
  if (a.size > MAX_AUDIO) throw new HttpError(413, "too_large", "audio over 25 MB can't be transcribed");
  const t = ctx.db.prepare("SELECT status, method FROM attachment_text WHERE attachment_id = ?").get(a.id) as { status: string; method: string | null } | undefined;
  if (t?.status === "done" && t.method === "transcript") return { text: attachmentText(ctx, a.id).text };
  try {
    return { text: storeText(ctx, a, "done", "transcript", await transcribeFile(ctx, a)) };
  } catch (e) {
    storeText(ctx, a, "error", null, "", String((e as Error).message ?? e).slice(0, 300));
    throw e;
  }
}

/** Forget what was found (e.g. after installing OCR) so the next pass reads the files again. */
export function reindexFiles(ctx: Ctx, which: "all" | "none-or-error" = "none-or-error") {
  const where = which === "all" ? "" : "WHERE status IN ('none', 'error')";
  ctx.db.prepare(`UPDATE attachment_text SET status = 'pending' ${where}`).run();
}

export function attachmentText(ctx: Ctx, id: string) {
  const t = ctx.db.prepare("SELECT status, method, chars, error FROM attachment_text WHERE attachment_id = ?").get(id) as
    { status: string; method: string | null; chars: number; error: string | null } | undefined;
  const body = (ctx.db.prepare("SELECT body FROM attachment_fts WHERE attachment_id = ?").get(id) as { body: string } | undefined)?.body ?? "";
  return { status: t?.status ?? "pending", method: t?.method ?? null, chars: t?.chars ?? 0, error: t?.error ?? null, text: body };
}

export function fileTextStatus(ctx: Ctx) {
  const rows = ctx.db.prepare("SELECT status, method, COUNT(*) AS n FROM attachment_text GROUP BY status, method").all() as { status: string; method: string | null; n: number }[];
  const total = (ctx.db.prepare("SELECT COUNT(*) AS n FROM attachments").get() as { n: number }).n;
  return { total, rows };
}
