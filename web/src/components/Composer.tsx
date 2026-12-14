import { useEffect, useRef, useState } from "react";
import { api, type Note } from "../api";
import { useStore } from "../store";
import { useUploads } from "./useUploads";
import { useSuggest } from "./useSuggest";
import { EmojiButton } from "./EmojiButton";
import { Icon } from "./Icon";
import { VoiceButton, appendBlock } from "./VoiceButton";

const DRAFT_KEY = "racky.draft";

/** Quick capture box at the top of the stream, Memos-style. Ctrl/Cmd+Enter saves. */
export function Composer({ notebookId, defaultTag, onCreated }: { notebookId?: string; defaultTag?: string; onCreated: (n: Note) => void }) {
  const { notebooks, toast, refresh } = useStore();
  // Your own notebooks first, then shared ones you can write to.
  const writable = [...notebooks.filter((n) => n.role === "owner"), ...notebooks.filter((n) => n.role === "editor")];
  const [text, setText] = useState(() => localStorage.getItem(DRAFT_KEY) ?? (defaultTag ? `#${defaultTag} ` : ""));
  const remembered = localStorage.getItem("racky.lastNotebook");
  const [nb, setNb] = useState(notebookId ?? writable.find((n) => n.id === remembered)?.id ?? writable[0]?.id ?? "");
  const [pinned, setPinned] = useState(false);
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const { handlers, uploading, dragging, pick } = useUploads(ref, text, setText, { notebookId: nb, onError: toast, onNote: (n) => { onCreated(n); refresh(); dispatchEvent(new Event("racky:pages-changed")); } });
  const suggest = useSuggest(ref, text, setText, { slash: true, onAction: pick });

  useEffect(() => { if (notebookId) setNb(notebookId); }, [notebookId]);
  // Text shared into the app (Android share menu) lands here.
  useEffect(() => {
    const onCompose = (e: Event) => {
      const add = (e as CustomEvent<string>).detail;
      setText((t) => (t.trim() ? t.replace(/\s*$/, "\n\n") : "") + add);
      requestAnimationFrame(() => ref.current?.focus());
    };
    addEventListener("racky:compose", onCompose);
    return () => removeEventListener("racky:compose", onCompose);
  }, []);
  useEffect(() => { if (!nb && writable[0]) setNb(writable[0].id); }, [nb, writable]);
  // Drafts survive a reload or closing the tab.
  useEffect(() => { text ? localStorage.setItem(DRAFT_KEY, text) : localStorage.removeItem(DRAFT_KEY); }, [text]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 480) + "px";
  }, [text]);

  const save = async () => {
    if (!text.trim() || !nb || saving || uploading) return;
    setSaving(true);
    try {
      const n = await api.createNote({ notebookId: nb, content: text.trim(), kind: "memo", pinned });
      setText(defaultTag ? `#${defaultTag} ` : "");
      setPinned(false);
      onCreated(n);
      refresh();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!writable.length) return null;
  return (
    <div className={`composer card ${dragging ? "dragging" : ""}`} onDragOver={handlers.onDragOver} onDragLeave={handlers.onDragLeave} onDrop={handlers.onDrop}>
      <textarea
        ref={ref}
        value={text}
        placeholder="Any thoughts…  #tags, markdown, paste or drop files"
        onChange={(e) => { setText(e.target.value); suggest.update(e.target); }}
        onBlur={() => setTimeout(suggest.close, 150)}
        onPaste={handlers.onPaste}
        onKeyDown={(e) => {
          if (suggest.onKey(e)) return;
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
        }}
        rows={3}
      />
      {suggest.box}
      <div className="composer-bar">
        <button className="icon-btn" title="Attach files" onClick={pick}><Icon name="clip" /></button>
        <VoiceButton onInsert={(md) => setText((t) => appendBlock(t, md))} onError={toast} />
        <EmojiButton target={ref} value={text} onChange={setText} />
        <button className={`icon-btn ${pinned ? "on" : ""}`} title="Pin" onClick={() => setPinned(!pinned)}><Icon name="pin" /></button>
        {!notebookId && (
          <select value={nb} onChange={(e) => { setNb(e.target.value); localStorage.setItem("racky.lastNotebook", e.target.value); }} title="Notebook">
            {writable.map((n) => <option key={n.id} value={n.id}>{n.title}{n.role === "editor" ? " (shared)" : ""}</option>)}
          </select>
        )}
        <span className="muted small grow">{uploading ? `Uploading ${uploading}…` : dragging ? "Drop to attach" : ""}</span>
        <span className="muted small hide-mobile">Ctrl+Enter</span>
        <button className="btn primary" disabled={!text.trim() || saving || !!uploading} onClick={save}>Save</button>
      </div>
    </div>
  );
}
