import { useCallback, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from "react";
import { api, attachmentMarkdown, uploadEncrypted, type Note } from "../api";
import { isEncryptedNotebook } from "../crypto";

/**
 * Paste (Ctrl+V), drag-and-drop and file-picker uploads for a markdown textarea.
 * Each file is uploaded and a markdown link/image is inserted at the cursor.
 * Markdown files become notes of their own (under the open note, if any), linked from here,
 * so they read as notes instead of a 📎 file to download.
 */
export function useUploads(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  setValue: (v: string) => void,
  /** notebookId: in an end-to-end encrypted notebook files are encrypted before upload (into the note). */
  opts: { noteId?: string; notebookId?: string; onError?: (msg: string) => void; onNote?: (n: Note) => void } = {},
) {
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);

  // Uploads finish after more typing or other uploads, so always insert into the latest text.
  // (Inserting into the text from when the upload began dropped links from files added meanwhile.)
  const latest = useRef(value);
  latest.current = value;
  const pendingCaret = useRef<number | null>(null);

  const insert = useCallback(
    (text: string) => {
      const el = ref.current;
      const value = latest.current;
      // Two uploads can finish before the caret from the first insert is placed: go after that one, not before it.
      const queued = pendingCaret.current;
      const start = Math.min(queued ?? el?.selectionStart ?? value.length, value.length);
      const end = queued !== null ? start : Math.min(el?.selectionEnd ?? value.length, value.length);
      const before = value.slice(0, start);
      const pad = before && !before.endsWith("\n") ? "\n" : "";
      const next = before + pad + text + "\n" + value.slice(end);
      latest.current = next;
      setValue(next);
      const pos = start + pad.length + text.length + 1;
      pendingCaret.current = pos;
      requestAnimationFrame(() => {
        if (pendingCaret.current === pos) pendingCaret.current = null;
        if (!el) return;
        el.focus();
        el.setSelectionRange(pos, pos);
      });
      return next;
    },
    [ref, setValue],
  );

  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const encrypted = isEncryptedNotebook(opts.notebookId);
      const asNote = (f: File) => !!opts.notebookId && isMarkdownFile(f);
      if (encrypted && !opts.noteId && !files.every(asNote)) {
        opts.onError?.("In an encrypted notebook, save the note first, then add files in the editor.");
        return;
      }
      setUploading((n) => n + files.length);
      // A few at a time; each link goes in, in the order picked, as soon as it and those before it are done.
      const results: (string | null | undefined)[] = files.map(() => undefined);
      let next = 0, shown = 0;
      const flush = () => {
        const ready: string[] = [];
        while (shown < files.length && results[shown] !== undefined) { const r = results[shown++]; if (r) ready.push(r); }
        if (ready.length) insert(ready.join("\n"));
      };
      const noteFromFile = async (f: File) => {
        const content = (await f.text()).replace(/^\uFEFF/, "");
        const title = markdownTitle(content) || f.name.replace(/\.(md|markdown|mdx)$/i, "") || "Untitled";
        const n = await api.createNote({ notebookId: opts.notebookId!, content, title, kind: "note", parentId: opts.noteId ?? null });
        opts.onNote?.(n);
        return `[📄 ${title.replace(/[[\]]/g, "")}](/n/${n.id})`;
      };
      const worker = async () => {
        while (next < files.length) {
          const i = next++, f = files[i]!;
          try {
            results[i] = asNote(f) ? await noteFromFile(f)
              : encrypted ? await uploadEncrypted(f, opts.noteId!) : attachmentMarkdown(await api.upload(f, opts.noteId));
          } catch (e) {
            results[i] = null;
            opts.onError?.(`Upload of ${f.name || "file"} failed: ${(e as Error).message}`);
          } finally {
            setUploading((n) => n - 1);
          }
          flush();
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, files.length) }, worker));
    },
    [insert, opts],
  );

  const handlers = {
    onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = Array.from(e.clipboardData.files);
      if (files.length) {
        e.preventDefault();
        uploadFiles(files);
      }
    },
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        setDragging(true);
      }
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: DragEvent) => {
      setDragging(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length) {
        e.preventDefault();
        uploadFiles(files);
      }
    },
  };

  const pick = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => uploadFiles(Array.from(input.files ?? []));
    input.click();
  };

  return { handlers, uploading, dragging, pick, insert };
}

const isMarkdownFile = (f: File) => /\.(md|markdown|mdx)$/i.test(f.name) || f.type === "text/markdown";

/** The note title a markdown file names: front-matter title, else a heading on its first line ("" if neither). */
export function markdownTitle(md: string) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md);
  const t = fm && /^title:\s*["']?(.+?)["']?\s*$/m.exec(fm[1]!)?.[1];
  if (t) return t.trim().slice(0, 120);
  const first = md.slice(fm?.[0].length ?? 0).split("\n").find((l) => l.trim()) ?? "";
  return /^#{1,6}\s+(.+?)[\s#]*$/.exec(first.trim())?.[1]?.slice(0, 120) ?? "";
}
