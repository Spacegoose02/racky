import { useCallback, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from "react";
import { api, attachmentMarkdown, uploadEncrypted } from "../api";
import { isEncryptedNotebook } from "../crypto";

/**
 * Paste (Ctrl+V), drag-and-drop and file-picker uploads for a markdown textarea.
 * Each file is uploaded and a markdown link/image is inserted at the cursor.
 */
export function useUploads(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  setValue: (v: string) => void,
  /** notebookId: in an end-to-end encrypted notebook files are encrypted before upload (into the note). */
  opts: { noteId?: string; notebookId?: string; onError?: (msg: string) => void } = {},
) {
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);

  // Uploads finish after more typing or other uploads, so always insert into the latest text.
  // (Inserting into the text from when the upload began dropped links from files added meanwhile.)
  const latest = useRef(value);
  latest.current = value;

  const insert = useCallback(
    (text: string) => {
      const el = ref.current;
      const value = latest.current;
      const start = Math.min(el?.selectionStart ?? value.length, value.length);
      const end = Math.min(el?.selectionEnd ?? value.length, value.length);
      const before = value.slice(0, start);
      const pad = before && !before.endsWith("\n") ? "\n" : "";
      const next = before + pad + text + "\n" + value.slice(end);
      latest.current = next;
      setValue(next);
      requestAnimationFrame(() => {
        if (!el) return;
        const pos = start + pad.length + text.length + 1;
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
      if (encrypted && !opts.noteId) {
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
      const worker = async () => {
        while (next < files.length) {
          const i = next++, f = files[i]!;
          try {
            results[i] = encrypted ? await uploadEncrypted(f, opts.noteId!) : attachmentMarkdown(await api.upload(f, opts.noteId));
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
