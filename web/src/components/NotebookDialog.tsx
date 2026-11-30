import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, type Notebook, type Visibility } from "../api";
import { useStore } from "../store";

/** Create a notebook, or edit one when `notebook` is passed. */
export function NotebookDialog({ notebook, onClose }: { notebook?: Notebook; onClose: () => void }) {
  const { refresh, toast } = useStore();
  const nav = useNavigate();
  const [title, setTitle] = useState(notebook?.title ?? "");
  const [slug, setSlug] = useState(notebook?.slug ?? "");
  const [description, setDescription] = useState(notebook?.description ?? "");
  const [visibility, setVisibility] = useState<Visibility>(notebook?.visibility ?? "private");
  const [busy, setBusy] = useState(false);
  const origin = location.origin;

  const save = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const body = { title: title.trim(), description, visibility, ...(slug.trim() ? { slug: slug.trim() } : {}) };
      const nb = notebook ? await api.updateNotebook(notebook.id, body) : await api.createNotebook(body);
      await refresh();
      onClose();
      nav(`/nb/${nb.slug}`);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!notebook || !confirm(`Move "${notebook.title}" and all its notes to the trash?`)) return;
    await api.deleteNotebook(notebook.id);
    await refresh();
    onClose();
    nav("/");
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal card" role="dialog" aria-label="Notebook">
        <h2>{notebook ? "Notebook settings" : "New notebook"}</h2>
        <label>Title<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} /></label>
        <label>Web address
          <div className="input-prefix"><span>{origin}/</span><input value={slug} placeholder="made from the title" onChange={(e) => setSlug(e.target.value)} /></div>
        </label>
        <label>Description<textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <label>Who can see it
          <select value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>
            <option value="private">Private: only you</option>
            <option value="shared">Shared: you and people you add</option>
            <option value="public">Public: anyone with the link (good for setup guides)</option>
          </select>
        </label>
        <div className="modal-actions">
          {notebook && <button className="btn danger" onClick={remove}>Delete</button>}
          <span className="grow" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !title.trim()} onClick={save}>{notebook ? "Save" : "Create"}</button>
        </div>
      </div>
    </div>
  );
}
