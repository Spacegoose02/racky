import fs from "node:fs";
import path from "node:path";
import posix from "node:path/posix";
import { Zip, ZipPassThrough, ZipDeflate, unzipSync, strToU8, strFromU8 } from "fflate";
import type { Actor, Ctx } from "./context.js";
import { HttpError, badRequest, forbidden, slugify } from "../util.js";
import { requireNotebook, type NotebookRow } from "./notebooks.js";
import { createNote, updateNote, type NoteRow } from "./notes.js";
import { saveAttachment, type AttachmentRow } from "./attachments.js";
import { canSplitPdfs, importPdfAsPages, isPdf } from "./pdfNotebook.js";
import { attachmentMarkdown, firstHeading, frontMatter, isMarkdownFile, mimeFor, parseFrontMatter, prettyName, resolveRelative, rewriteLinks } from "./markdown.js";

/**
 * Export: a zip with notebook.json, notes/<slug>.md (front matter + markdown) and
 * attachments/<id>/<filename>. Links to attachments become relative paths, so the
 * zip reads well in any markdown editor and can be imported back into Racky.
 * Streams, so large attachments never sit in memory.
 */
export function exportNotebook(ctx: Ctx, actor: Actor, idOrSlug: string): { filename: string; stream: ReadableStream<Uint8Array> } {
  const { nb } = requireNotebook(ctx, actor, idOrSlug, "read");
  const notes = ctx.db.prepare("SELECT * FROM notes WHERE notebook_id = ? AND deleted_at IS NULL ORDER BY created_at").all(nb.id) as NoteRow[];
  const atts = ctx.db
    .prepare(`SELECT a.* FROM attachments a JOIN notes n ON n.id = a.note_id WHERE n.notebook_id = ? AND n.deleted_at IS NULL`)
    .all(nb.id) as AttachmentRow[];
  const attPath = new Map(atts.map((a) => [a.id, `attachments/${a.id}/${a.filename}`]));

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const zip = new Zip((err, chunk, final) => {
        if (err) return controller.error(err);
        controller.enqueue(chunk);
        if (final) controller.close();
      });
      const addText = (name: string, text: string) => {
        const f = new ZipDeflate(name, { level: 6 });
        zip.add(f);
        f.push(strToU8(text), true);
      };
      const meta = { format: "racky-export", version: 1, exportedAt: new Date().toISOString(), notebook: pickNb(nb) };
      addText("notebook.json", JSON.stringify(meta, null, 2));
      const tags = ctx.db.prepare("SELECT tag FROM note_tags WHERE note_id = ? ORDER BY tag");
      for (const n of notes) {
        const body = n.content.replace(/\/api\/attachments\/([0-9a-f]{24})(\?download)?/g, (m, id: string) => {
          const p = attPath.get(id);
          return p ? "../" + p.split("/").map(encodeURIComponent).join("/") : m;
        });
        const fm = frontMatter({
          title: n.title, slug: n.slug, kind: n.kind, pinned: !!n.pinned, visibility: n.visibility,
          created: n.created_at, updated: n.updated_at, tags: (tags.all(n.id) as { tag: string }[]).map((t) => t.tag),
        });
        addText(`notes/${n.slug}.md`, fm + body);
      }
      for (const a of atts) {
        const file = path.join(ctx.config.attachmentsDir, a.storage_path);
        if (!fs.existsSync(file)) continue;
        const f = new ZipPassThrough(attPath.get(a.id)!);
        zip.add(f);
        for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) f.push(chunk as Uint8Array, false);
        f.push(new Uint8Array(0), true);
      }
      zip.end();
    },
  });
  return { filename: `${nb.slug}-${new Date().toISOString().slice(0, 10)}.zip`, stream };
}

const pickNb = (nb: NotebookRow) => ({ title: nb.title, slug: nb.slug, description: nb.description, visibility: nb.visibility });

/**
 * Import a zip (Racky export, Obsidian vault, OneNote-to-markdown export, any folder of .md files)
 * or a single .md file into a notebook. Notes are matched by address (front matter slug, else the
 * file path), so importing the same zip again updates instead of duplicating. Images and files the
 * notes link to are uploaded as attachments.
 */
export async function importIntoNotebook(
  ctx: Ctx, actor: Actor, idOrSlug: string, filename: string, data: Uint8Array,
  /**
   * loose: files no markdown links to (pictures, PDFs, ...) each become a note of their own, with the file shown in it.
   * pdf: what a loose PDF becomes. "pages" (default): an overview note showing the PDF with a note per page of its
   * text under it (services/pdfNotebook.ts). "file": one note showing the file.
   */
  opts: { loose?: boolean; pdf?: "pages" | "file" } = {},
) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const { nb } = requireNotebook(ctx, actor, idOrSlug, "write");
  let files: Record<string, Uint8Array>;
  if (/\.zip$/i.test(filename)) {
    // Unpacked in memory, so the unpacked size is capped too (a small zip can hold gigabytes of zeros).
    const maxUnpacked = ctx.config.maxImportBytes * 5;
    let unpacked = 0;
    try {
      files = unzipSync(data, {
        filter: (f) => {
          const keep = !f.name.endsWith("/") && !/(^|\/)(__MACOSX|\.git|\.obsidian|node_modules)\//.test(f.name);
          if (keep) unpacked += f.originalSize;
          if (unpacked > maxUnpacked) throw new HttpError(413, "too_large", `the zip unpacks to more than ${maxUnpacked} bytes`);
          return keep;
        },
      });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw badRequest("that zip file couldn't be read");
    }
  } else if (isMarkdownFile(filename) || /\.txt$/i.test(filename)) {
    files = { [posix.basename(filename)]: data };
  } else if (isPdf(filename)) {
    // A PDF on its own (API, scripts): the same as picking just that file in the app.
    files = { [posix.basename(filename)]: data };
    opts = { ...opts, loose: true };
  } else {
    throw badRequest("import a .zip, .md, .txt or .pdf file");
  }
  return importFileMap(ctx, actor, nb, files, opts);
}

/**
 * The import itself, from a map of path -> bytes (an unpacked zip, or files fetched from a link by
 * services/linkImport.ts). The caller has checked the actor may write to `nb`.
 */
export async function importFileMap(
  ctx: Ctx, actor: Actor, nb: NotebookRow, files: Record<string, Uint8Array>, opts: { loose?: boolean; pdf?: "pages" | "file" } = {},
) {
  // Strip a single top folder ("my-vault/notes/a.md" -> "notes/a.md").
  const names = Object.keys(files);
  const top = names[0]?.split("/")[0];
  if (names.length > 1 && top && names.every((n) => n.startsWith(top + "/"))) {
    files = Object.fromEntries(names.map((n) => [n.slice(top.length + 1), files[n]!]));
  }
  const isExport = "notebook.json" in files;
  const docs = Object.keys(files).filter((n) => isMarkdownFile(n) || /\.txt$/i.test(n));
  if (!docs.length && !opts.loose) throw badRequest("no markdown files found");
  if (docs.length > 5000) throw badRequest("too many files (max 5000)");

  const uploaded = new Map<string, string>(); // zip path -> attachment url
  const ownedNoteIds: string[] = [];
  let created = 0, updated = 0, attachments = 0;

  for (const name of docs) {
    const { data: fm, body } = parseFrontMatter(strFromU8(files[name]!));
    const slug = slugify(typeof fm.slug === "string" ? fm.slug : name.replace(/\.(md|markdown|mdx|txt)$/i, "").replace(/^notes\//, ""));
    let content = await rewriteLinks(body, async (target) => {
      const { file, hash } = resolveRelative(name, target);
      if (files[file] && !isMarkdownFile(file)) {
        if (!uploaded.has(file)) {
          const att = await saveAttachment(ctx, actor, { filename: posix.basename(file), mime: mimeFor(file), body: new Blob([files[file]! as Uint8Array<ArrayBuffer>]).stream() });
          uploaded.set(file, att.url);
          attachments++;
        }
        return uploaded.get(file)!;
      }
      if (isMarkdownFile(file) && files[file]) return `/${nb.slug}/${slugify(file.replace(/\.(md|markdown|mdx)$/i, "").replace(/^notes\//, ""))}${hash}`;
      return null;
    });
    // Obsidian-style [[wiki links]] become links to the other notes.
    content = content.replace(/\[\[([^\]|#]+)(#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_m, target: string, h: string | undefined, label: string | undefined) =>
      `[${label ?? target}](/${nb.slug}/${slugify(target)}${h ? "#" + slugify(h.slice(1)) : ""})`,
    );
    // Front-matter tags become #tags in the text, since Racky reads tags from content.
    const fmTags = (Array.isArray(fm.tags) ? fm.tags : typeof fm.tags === "string" ? fm.tags.split(/[,\s]+/) : []).map((t) => t.replace(/^#/, "")).filter(Boolean);
    const missing = fmTags.filter((t) => !new RegExp(`(^|\\s)#${t.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(\\s|$)`, "i").test(content));
    if (missing.length) content = content.replace(/\s*$/, "") + `\n\n${missing.map((t) => "#" + t.replace(/\s+/g, "-")).join(" ")}\n`;

    const title = (typeof fm.title === "string" && fm.title) || firstHeading(content) || prettyName(name);
    const kind = (["note", "memo", "guide"] as const).find((k) => k === fm.kind);
    const visibility = (["inherit", "private", "public"] as const).find((v) => v === fm.visibility);
    const pinned = fm.pinned === "true";

    const existing = ctx.db.prepare("SELECT id FROM notes WHERE notebook_id = ? AND slug = ? AND deleted_at IS NULL").get(nb.id, slug) as { id: string } | undefined;
    if (existing) {
      updateNote(ctx, actor, existing.id, { content, title, ...(kind ? { kind } : {}), ...(visibility ? { visibility } : {}), ...(isExport ? { pinned } : {}) }, "import");
      ownedNoteIds.push(existing.id);
      updated++;
    } else {
      const n = createNote(ctx, actor, { notebookId: nb.id, content, title, slug, kind: kind ?? "note", visibility, pinned }, "import");
      ownedNoteIds.push(n.id);
      created++;
    }
  }
  // Several files picked at once: the ones no note links to get a note each, so nothing is left behind.
  let looseNotes = 0;
  if (opts.loose) {
    const extra = Object.keys(files).filter((n) => !docs.includes(n) && !uploaded.has(n) && n !== "notebook.json").sort();
    if (extra.length > 5000) throw badRequest("too many files (max 5000)");
    // PDFs become pages of text when the server can read them (not in encrypted notebooks: the server can't write there).
    const splitPdfs = opts.pdf !== "file" && !nb.encryption && (await canSplitPdfs());
    for (const name of extra) {
      if (splitPdfs && isPdf(name)) {
        const r = await importPdfAsPages(ctx, actor, nb, name, files[name]!);
        if (r) {
          created += r.created; updated += r.updated; attachments += r.attachments; looseNotes += r.notes;
          ownedNoteIds.push(...r.noteIds);
          continue;
        }
      }
      const base = posix.basename(name);
      const att = await saveAttachment(ctx, actor, { filename: base, mime: mimeFor(name), body: new Blob([files[name]! as Uint8Array<ArrayBuffer>]).stream() });
      attachments++;
      looseNotes++;
      const title = base.replace(/\.[^.]+$/, "") || base;
      const content = `# ${title}\n\n${attachmentMarkdown(att)}\n`;
      const slug = slugify(name);
      const existing = ctx.db.prepare("SELECT id FROM notes WHERE notebook_id = ? AND slug = ? AND deleted_at IS NULL").get(nb.id, slug) as { id: string } | undefined;
      if (existing) {
        updateNote(ctx, actor, existing.id, { content, title }, "import");
        ownedNoteIds.push(existing.id);
        updated++;
      } else {
        const n = createNote(ctx, actor, { notebookId: nb.id, content, title, slug, kind: "note" }, "import");
        ownedNoteIds.push(n.id);
        created++;
      }
    }
  }
  if (!ownedNoteIds.length && uploaded.size) throw new HttpError(400, "bad_request", "nothing imported");
  if (!ownedNoteIds.length) throw badRequest("nothing to import");
  return { created, updated, attachments, notes: docs.length + looseNotes };
}
