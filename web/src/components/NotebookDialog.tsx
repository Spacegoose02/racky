import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, serverOrigin, type Member, type Person, type Notebook, type Visibility } from "../api";
import { Icon } from "./Icon";
import { People } from "./People";
import { SiteSettings } from "./SiteSettings";
import { ActivityList, ShareLinks } from "./ShareLinks";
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
  const origin = serverOrigin();
  const fileRef = useRef<HTMLInputElement>(null);
  const isOwner = !notebook || notebook.role === "owner";
  const [owner, setOwner] = useState<Person | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  useEffect(() => {
    if (notebook) api.members(notebook.id).then((r) => { setOwner(r.owner); setMembers(r.members); }).catch(() => {});
  }, [notebook?.id]);

  const doImport = async (file: File | undefined) => {
    if (!notebook || !file) return;
    setBusy(true);
    try {
      const r = await api.importInto(notebook.id, file);
      toast(`Imported ${r.notes} notes (${r.created} new, ${r.updated} updated, ${r.attachments} files)`);
      await refresh();
      onClose();
      nav(`/nb/${notebook.slug}`);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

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
        <label>Title<input autoFocus disabled={!isOwner} value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} /></label>
        <label>Web address
          <div className="input-prefix"><span>{origin}/</span><input value={slug} placeholder="made from the title" onChange={(e) => setSlug(e.target.value)} /></div>
        </label>
        <label>Description<textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <label>Who can see it
          <select disabled={!isOwner} value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>
            <option value="private">Private: only you</option>
            <option value="shared">Shared: you and the people below</option>
            <option value="public">Public: anyone with the link (good for setup guides)</option>
          </select>
        </label>
        {notebook && (
          <div className="transfer">
            <b className="small">People</b>
            {owner && <span className="muted small">Owner: {owner.displayName || owner.username}</span>}
            <People
              members={members}
              canManage={isOwner}
              exclude={owner ? [owner.id] : []}
              onSet={async (id, role) => {
                const r = await api.setMember(notebook.id, id, role);
                setMembers(r.members);
                if (visibility === "private") setVisibility("shared");
                await refresh();
              }}
              onRemove={async (id) => {
                await api.removeMember(notebook.id, id);
                setMembers((m) => m.filter((x) => x.id !== id));
                if (members.length <= 1 && visibility === "shared") setVisibility("private");
                await refresh();
                if (!isOwner) { onClose(); nav("/"); }
              }}
            />
          </div>
        )}
        {notebook && isOwner && (
          <details className="transfer">
            <summary><b className="small">Share links</b> <span className="muted small">read-only links for people without an account</span></summary>
            <ShareLinks notebookId={notebook.id} />
          </details>
        )}
        {notebook && isOwner && <NotebookActivity id={notebook.id} />}
        {notebook && notebook.visibility === "public" && visibility === "public" && <SiteSettings notebook={notebook} />}
        {notebook && (
          <div className="transfer">
            <span className="muted small">Markdown files, a zip of them, or an Obsidian vault. For OneNote, use Settings, Import from OneNote.</span>
            <div className="row">
              <button className="btn small" disabled={busy} onClick={() => fileRef.current?.click()}><Icon name="upload" size={14} /> Import</button>
              <button className="btn small" onClick={() => api.downloadExport(notebook.id).catch((e) => toast((e as Error).message))}><Icon name="download" size={14} /> Export zip</button>
            </div>
            <input ref={fileRef} type="file" hidden accept=".zip,.md,.markdown,.txt" onChange={(e) => doImport(e.target.files?.[0])} />
          </div>
        )}
        <div className="modal-actions">
          {notebook && isOwner && <button className="btn danger" onClick={remove}>Delete</button>}
          <span className="grow" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !title.trim() || !isOwner} onClick={save}>{notebook ? "Save" : "Create"}</button>
        </div>
      </div>
    </div>
  );
}

/** Who changed what in this notebook (owner only). Loads when opened. */
function NotebookActivity({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const load = useCallback((before?: number) => api.activity(id, before), [id]);
  return (
    <details className="transfer" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary><b className="small">Activity</b> <span className="muted small">who changed what, and when</span></summary>
      {open && <ActivityList load={load} />}
    </details>
  );
}
