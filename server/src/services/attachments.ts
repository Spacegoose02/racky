import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Actor, Ctx } from "./context.js";
import { HttpError, forbidden, newId, notFound, now, badRequest } from "../util.js";
import { requireNote, type NoteRow } from "./notes.js";
import { isPublic } from "./publicPages.js";
import type { NotebookRow } from "./notebooks.js";
import { indexFiles } from "./fileText.js";
import { mimeFor } from "./markdown.js";

function isPublicNoteId(ctx: Ctx, noteId: string) {
  const n = ctx.db.prepare("SELECT * FROM notes WHERE id = ?").get(noteId) as NoteRow | undefined;
  if (!n) return false;
  const nb = ctx.db.prepare("SELECT * FROM notebooks WHERE id = ? AND deleted_at IS NULL").get(n.notebook_id) as NotebookRow | undefined;
  return !!nb && isPublic(nb, n);
}

export interface AttachmentRow {
  id: string;
  note_id: string | null;
  owner_id: string;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
  storage_path: string;
  created_at: string;
}

export const attachmentView = (a: AttachmentRow) => ({
  id: a.id,
  noteId: a.note_id,
  filename: a.filename,
  mime: a.mime,
  size: a.size,
  sha256: a.sha256,
  url: `/api/attachments/${a.id}`,
  createdAt: a.created_at,
});

export function sanitizeFilename(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/")).replace(/[\x00-\x1f<>:"|?*]/g, "_").trim();
  return base.slice(0, 200) || "file";
}

/**
 * Streams an upload to disk without buffering it in memory, enforcing the size limit
 * while it streams. Files are stored as <attachmentsDir>/<yyyy>/<mm>/<id>.
 */
export async function saveAttachment(
  ctx: Ctx,
  actor: Actor,
  opts: { noteId?: string | null; filename: string; mime?: string | null; body: ReadableStream<Uint8Array> | null; declaredSize?: number },
) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  // In an end-to-end encrypted notebook only files the browser already encrypted are taken (they start with
  // E2E_FILE_MAGIC); their name and type are hidden too. The key lives in the (encrypted) note text.
  let encrypted = false;
  if (opts.noteId) {
    const { nb } = requireNote(ctx, actor, opts.noteId, "write");
    encrypted = !!nb.encryption;
  }
  const limit = ctx.config.maxUploadBytes;
  if (opts.declaredSize !== undefined && opts.declaredSize > limit) throw new HttpError(413, "too_large", `max upload is ${limit} bytes`);
  if (!opts.body) throw new HttpError(400, "bad_request", "empty body");

  const id = newId();
  const d = new Date();
  const rel = path.join(String(d.getUTCFullYear()), String(d.getUTCMonth() + 1).padStart(2, "0"), id);
  const dest = path.join(ctx.config.attachmentsDir, rel);
  const tmp = path.join(ctx.config.attachmentsDir, "tmp", id);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  const hash = createHash("sha256");
  let size = 0;
  let head = Buffer.alloc(0);
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      if (encrypted && head.length < E2E_FILE_MAGIC.length) {
        head = Buffer.concat([head, chunk]).subarray(0, E2E_FILE_MAGIC.length);
        if (head.length === E2E_FILE_MAGIC.length && !head.equals(E2E_FILE_MAGIC))
          return cb(badRequest("this notebook is end-to-end encrypted: files must be encrypted in the Racky web app or app first"));
      }
      size += chunk.length;
      if (size > limit) return cb(new HttpError(413, "too_large", `max upload is ${limit} bytes`));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(opts.body as import("node:stream/web").ReadableStream), meter, fs.createWriteStream(tmp));
    if (encrypted && !head.equals(E2E_FILE_MAGIC)) throw badRequest("this notebook is end-to-end encrypted: files must be encrypted first");
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  const row: AttachmentRow = {
    id,
    note_id: opts.noteId ?? null,
    owner_id: actor.user.id,
    filename: encrypted ? "encrypted" : sanitizeFilename(opts.filename),
    mime: encrypted ? "application/octet-stream" : guessMime(opts.mime, opts.filename),
    size,
    sha256: hash.digest("hex"),
    storage_path: rel,
    created_at: now(),
  };
  ctx.db
    .prepare(
      `INSERT INTO attachments (id, note_id, owner_id, filename, mime, size, sha256, storage_path, created_at)
       VALUES (@id, @note_id, @owner_id, @filename, @mime, @size, @sha256, @storage_path, @created_at)`,
    )
    .run(row);
  void indexFiles(ctx); // find the text inside it in the background, for search
  return attachmentView(row);
}

/** First bytes of a file encrypted in the browser (web/src/crypto.ts encryptFile). */
export const E2E_FILE_MAGIC = Buffer.from("RKYE2EF1");

function raw(ctx: Ctx, id: string) {
  return ctx.db.prepare("SELECT * FROM attachments WHERE id = ?").get(id) as AttachmentRow | undefined;
}

/** actor null = anonymous (public notes only). */
/** `linkChecked`: the caller already confirmed a share link covers the attachment's note. */
export function requireAttachment(ctx: Ctx, actor: Actor | null, id: string, need: "read" | "write", linkChecked = false) {
  const a = raw(ctx, id);
  if (!a) throw notFound("attachment");
  if (linkChecked && need === "read" && a.note_id) return { a, file: path.join(ctx.config.attachmentsDir, a.storage_path) };
  if (a.note_id) {
    try {
      requireNote(ctx, actor, a.note_id, need);
    } catch (e) {
      // Images and files on a public note are public too.
      if (need !== "read" || !isPublicNoteId(ctx, a.note_id)) throw e;
    }
  } else if (!actor || a.owner_id !== actor.user.id) {
    throw notFound("attachment");
  }
  if (need === "write" && actor?.scope === "read") throw forbidden("token is read-only");
  return { a, file: path.join(ctx.config.attachmentsDir, a.storage_path) };
}

export function listAttachments(ctx: Ctx, actor: Actor, noteId: string) {
  requireNote(ctx, actor, noteId, "read");
  const rows = ctx.db
    .prepare("SELECT a.*, t.status AS text_status, t.method AS text_method FROM attachments a LEFT JOIN attachment_text t ON t.attachment_id = a.id WHERE a.note_id = ? ORDER BY a.created_at")
    .all(noteId) as (AttachmentRow & { text_status: string | null; text_method: string | null })[];
  return rows.map((r) => ({ ...attachmentView(r), textStatus: r.text_status ?? "pending", textMethod: r.text_method }));
}

/**
 * Uploads that never made it into a note (pasted, then the note was abandoned) are deleted after a day.
 * A note claims a file when it's saved with a link to it (notes.ts claimAttachments), but only for the person
 * who uploaded it, so a file is kept while anything still mentions it: a note, an old revision, a comment, a
 * published site version, a site logo, or a repo / OneNote import that tracks it.
 */
export function cleanupUnattached(ctx: Ctx, olderThanMs = 86400_000) {
  const cutoff = new Date(Date.now() - olderThanMs).toISOString();
  const rows = ctx.db
    .prepare(
      `SELECT * FROM attachments a WHERE a.note_id IS NULL AND a.created_at < ?
         AND NOT EXISTS (SELECT 1 FROM source_files f WHERE f.attachment_id = a.id)
         AND NOT EXISTS (SELECT 1 FROM onenote_items o WHERE o.local_id = a.id)`,
    )
    .all(cutoff) as AttachmentRow[];
  const mentioned = (id: string) => {
    const like = `%/api/attachments/${id}%`;
    return !!ctx.db
      .prepare(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM notes WHERE content LIKE @like)
           OR EXISTS (SELECT 1 FROM note_revisions WHERE content LIKE @like)
           OR EXISTS (SELECT 1 FROM note_comments WHERE body LIKE @like)
           OR EXISTS (SELECT 1 FROM site_version_pages WHERE content LIKE @like)
           OR EXISTS (SELECT 1 FROM notebook_sites WHERE logo LIKE @like)`,
      )
      .get({ like });
  };
  let n = 0;
  for (const a of rows) {
    if (mentioned(a.id)) continue;
    ctx.db.prepare("DELETE FROM attachments WHERE id = ?").run(a.id);
    ctx.db.prepare("DELETE FROM attachment_fts WHERE attachment_id = ?").run(a.id);
    fs.rmSync(path.join(ctx.config.attachmentsDir, a.storage_path), { force: true });
    n++;
  }
  return n;
}

export function deleteAttachment(ctx: Ctx, actor: Actor, id: string) {
  const { a, file } = requireAttachment(ctx, actor, id, "write");
  ctx.db.prepare("DELETE FROM attachments WHERE id = ?").run(a.id);
  ctx.db.prepare("DELETE FROM attachment_fts WHERE attachment_id = ?").run(a.id);
  fs.rmSync(file, { force: true });
}

/** The sent Content-Type, or one from the file extension when the browser sent none (some browsers send none, or application/octet-stream, for some file types). */
function guessMime(sent: string | null | undefined, filename: string) {
  const m = sent?.split(";")[0]?.trim().toLowerCase();
  return m && m !== "application/octet-stream" ? m : mimeFor(filename);
}
