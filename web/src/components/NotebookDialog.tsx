import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, changePassphrase, serverOrigin, type Member, type Person, type Notebook, type Visibility } from "../api";
import { Icon } from "./Icon";
import { People } from "./People";
import { SiteSettings } from "./SiteSettings";
import { ActivityList, ShareLinks } from "./ShareLinks";
import { checkPassphrase, hasKey, newEncryption, setKey, unlock } from "../crypto";
import { useStore } from "../store";

const isPdfFile = (f: File) => /\.pdf$/i.test(f.name);

/** Create a notebook, or edit one when `notebook` is passed. */
export function NotebookDialog({ notebook, onClose }: { notebook?: Notebook; onClose: () => void }) {
  const { refresh, toast } = useStore();
  const nav = useNavigate();
  const [title, setTitle] = useState(notebook?.title ?? "");
  const [slug, setSlug] = useState(notebook?.slug ?? "");
  const [description, setDescription] = useState(notebook?.description ?? "");
  const [visibility, setVisibility] = useState<Visibility>(notebook?.visibility ?? "private");
  const [busy, setBusy] = useState(false);
  // End-to-end encryption can only be chosen when the notebook is made.
  const [encrypt, setEncrypt] = useState(false);
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [understood, setUnderstood] = useState(false);
  const encReady = !encrypt || (pass.length >= 10 && pass === pass2 && understood);
  const origin = serverOrigin();
  const fileRef = useRef<HTMLInputElement>(null);
  const isOwner = !notebook || notebook.role === "owner";
  const [owner, setOwner] = useState<Person | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  useEffect(() => {
    if (notebook) api.members(notebook.id).then((r) => { setOwner(r.owner); setMembers(r.members); }).catch(() => {});
  }, [notebook?.id]);

  // Files to bring in: picked (several at once), a whole folder, or dropped. A new notebook imports them right after it's made.
  const [picked, setPicked] = useState<File[]>([]);
  // PDFs become an overview note with a note per page of their text (default), or stay one note showing the file.
  const [pdfPages, setPdfPages] = useState(true);
  const [dropping, setDropping] = useState(false);
  const folderRef = useRef<HTMLInputElement>(null);
  const importInto = async (nb: Notebook, files: File[]) => {
    const r = await api.importFiles(nb.id, files, { pdf: pdfPages ? "pages" : "file" });
    toast(`Imported ${r.notes} notes (${r.created} new, ${r.updated} updated, ${r.attachments} files)`);
  };
  // Or a link: GitHub file/folder/repo, or a page or notebook on another Racky. The token is for private repos and isn't kept.
  const [link, setLink] = useState("");
  const [linkToken, setLinkToken] = useState("");
  const importLink = async (nb: Notebook) => {
    const r = await api.importLink(nb.id, { url: link.trim(), ...(linkToken.trim() ? { token: linkToken.trim() } : {}), pdf: pdfPages ? "pages" : "file" });
    toast(`Imported ${r.notes} notes from ${r.title} (${r.created} new, ${r.updated} updated, ${r.attachments} files)`);
    setLink("");
  };
  const doLinkImport = async () => {
    if (!notebook || !link.trim()) return;
    setBusy(true);
    try {
      await importLink(notebook);
      await refresh();
      onClose();
      nav(`/nb/${notebook.slug}`);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const linkInputs = (onEnter?: () => void) => (
    <>
      <input
        type="url" inputMode="url" placeholder="https://github.com/owner/repo/tree/main/docs, or a Racky page"
        value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } }}
      />
      {/github\.com|\/src\/branch\//i.test(link) && (
        <input type="password" autoComplete="off" placeholder="Token for a private repo (optional, not saved)" value={linkToken} onChange={(e) => setLinkToken(e.target.value)} />
      )}
    </>
  );
  const addFiles = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? []).filter((f) => !/(^|\/)\./.test((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name));
    if (!files.length) return;
    if (notebook) void doImport(files);
    else {
      setPicked((p) => [...p, ...files]);
      // Making a notebook from one PDF: name it after the PDF.
      const pdfs = files.filter(isPdfFile);
      if (pdfs.length === 1 && files.length === 1) setTitle((t) => t || pdfs[0]!.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").trim());
    }
  };
  const doImport = async (files: File[]) => {
    if (!notebook || !files.length) return;
    setBusy(true);
    try {
      await importInto(notebook, files);
      await refresh();
      onClose();
      nav(`/nb/${notebook.slug}`);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const dropZone = {
    onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(true); } },
    onDragLeave: () => setDropping(false),
    onDrop: (e: DragEvent) => { setDropping(false); if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } },
  };
  const fileInputs = (
    <>
      <input ref={fileRef} type="file" hidden multiple onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
      <input ref={folderRef} type="file" hidden multiple {...{ webkitdirectory: "" }} onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
    </>
  );

  const save = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const body = { title: title.trim(), description, visibility, ...(slug.trim() ? { slug: slug.trim() } : {}) };
      let nb: Notebook;
      if (notebook) nb = await api.updateNotebook(notebook.id, body);
      else if (encrypt) {
        const { encryption, key } = await newEncryption(pass);
        nb = await api.createNotebook({ ...body, visibility: visibility === "public" ? "private" : visibility, encryption });
        await setKey(nb.id, key);
      } else nb = await api.createNotebook(body);
      if (!notebook && !encrypt && picked.length) {
        try { await importInto(nb, picked); } catch (e) { toast(`Notebook made, but the import failed: ${(e as Error).message}`); }
      }
      if (!notebook && !encrypt && link.trim()) {
        try { await importLink(nb); } catch (e) { toast(`Notebook made, but the link import failed: ${(e as Error).message}`); }
      }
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
            {!encrypt && !notebook?.encryption && <option value="public">Public: anyone with the link (good for setup guides)</option>}
          </select>
        </label>
        {!notebook && !encrypt && (
          <div className={`transfer ${dropping ? "dragging" : ""}`} {...dropZone}>
            <b className="small">Start with files</b>
            <span className="muted small">Optional. Pick or drop as many as you like: markdown, pictures, PDFs, a zip or a whole folder. Each picture or file not linked from a markdown note gets a note of its own.</span>
            <div className="row">
              <button className="btn small" type="button" disabled={busy} onClick={() => fileRef.current?.click()}><Icon name="upload" size={14} /> Add files</button>
              <button className="btn small" type="button" disabled={busy} onClick={() => folderRef.current?.click()}><Icon name="upload" size={14} /> Add folder</button>
              {picked.length > 0 && <button className="btn small" type="button" onClick={() => setPicked([])}>Clear</button>}
            </div>
            {picked.some(isPdfFile) && <label className="check small"><input type="checkbox" checked={pdfPages} onChange={(e) => setPdfPages(e.target.checked)} /> Turn PDFs into pages of text you can search and edit (the PDF stays attached)</label>}
            <span className="muted small">Or bring in a link: a GitHub file, folder or repo, or a page or notebook on another Racky.</span>
            {linkInputs()}
            {picked.length > 0 && <span className="small">{picked.length} file{picked.length === 1 ? "" : "s"} ready: {picked.slice(0, 5).map((f) => f.name).join(", ")}{picked.length > 5 ? `, and ${picked.length - 5} more` : ""}</span>}
            {fileInputs}
          </div>
        )}
        {!notebook && (
          <div className="transfer">
            <label className="check"><input type="checkbox" checked={encrypt} onChange={(e) => { setEncrypt(e.target.checked); if (e.target.checked && visibility === "public") setVisibility("private"); }} /> <b className="small"><Icon name="lock" size={13} /> End-to-end encrypted</b></label>
            {encrypt && (
              <>
                <span className="muted small">Notes are encrypted in your browser with this passphrase before they reach the server. The server, backups and AI agents only ever see scrambled text. People you share the notebook with need the passphrase too. Search, comments, files, public pages and share links don't work in encrypted notebooks.</span>
                <input type="password" autoComplete="new-password" placeholder="Passphrase (10+ characters)" value={pass} onChange={(e) => setPass(e.target.value)} />
                <input type="password" autoComplete="new-password" placeholder="Passphrase again" value={pass2} onChange={(e) => setPass2(e.target.value)} />
                {pass2 && pass !== pass2 && <span className="error small">The passphrases don't match.</span>}
                <label className="check small"><input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} /> I understand that if I forget it, nobody can recover these notes.</label>
              </>
            )}
          </div>
        )}
        {notebook?.encryption && <p className="muted small"><Icon name="lock" size={13} /> End-to-end encrypted. Everyone you share it with needs the passphrase.</p>}
        {notebook?.encryption && isOwner && <ChangePassphrase notebook={notebook} />}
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
        {notebook && isOwner && !notebook.encryption && (
          <details className="transfer">
            <summary><b className="small">Share links</b> <span className="muted small">read-only links for people without an account</span></summary>
            <ShareLinks notebookId={notebook.id} />
          </details>
        )}
        {notebook && isOwner && <NotebookActivity id={notebook.id} />}
        {notebook && notebook.visibility === "public" && visibility === "public" && <SiteSettings notebook={notebook} />}
        {notebook && (
          <div className={`transfer ${dropping ? "dragging" : ""}`} {...(notebook.encryption ? {} : dropZone)}>
            <span className="muted small">{notebook.encryption
              ? "Markdown files, a zip of them, or an Obsidian vault. For OneNote, use Settings, Import from OneNote."
              : "Pick or drop several files at once: markdown, pictures, PDFs (each becomes pages of text), a zip, an Obsidian vault or a whole folder. For OneNote, use Settings, Import from OneNote."}</span>
            <div className="row">
              <button className="btn small" disabled={busy} onClick={() => fileRef.current?.click()}><Icon name="upload" size={14} /> {busy ? "Importing…" : "Import files"}</button>
              {!notebook.encryption && <button className="btn small" disabled={busy} onClick={() => folderRef.current?.click()}><Icon name="upload" size={14} /> Import folder</button>}
              <button className="btn small" onClick={() => api.downloadExport(notebook.id).catch((e) => toast((e as Error).message))}><Icon name="download" size={14} /> Export zip</button>
            </div>
            {!notebook.encryption && (
              <div className="link-import">
                <b className="small">Import from a link</b>
                <span className="muted small">A GitHub (or Forgejo) file, folder or whole repo, or a public page, notebook or share link on another Racky. Pictures come along; importing the same link again updates the notes.</span>
                {linkInputs(() => void doLinkImport())}
                <div className="row"><button className="btn small" disabled={busy || !link.trim()} onClick={() => void doLinkImport()}><Icon name="download" size={14} /> {busy ? "Importing…" : "Import link"}</button></div>
              </div>
            )}
            {!notebook.encryption && <label className="check small"><input type="checkbox" checked={pdfPages} onChange={(e) => setPdfPages(e.target.checked)} /> Turn PDFs into pages of text you can search and edit (the PDF stays attached)</label>}
            {fileInputs}
          </div>
        )}
        <div className="modal-actions">
          {notebook && isOwner && <button className="btn danger" onClick={remove}>Delete</button>}
          <span className="grow" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !title.trim() || !isOwner || !encReady} onClick={save}>{notebook ? "Save" : "Create"}</button>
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

/**
 * New passphrase for an encrypted notebook (owner only). Every note and old version is decrypted and encrypted
 * again here with the new key, then swapped in on the server in one go. Files keep working: their keys are in
 * the notes' links, which are re-encrypted with the notes.
 */
function ChangePassphrase({ notebook }: { notebook: Notebook }) {
  const { refresh, toast } = useStore();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [next2, setNext2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ready = (hasKey(notebook.id) || current) && next.length >= 10 && next === next2 && next !== current;
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      const e = notebook.encryption!;
      if (current && !(await checkPassphrase(e, current))) throw new Error("The current passphrase isn't right.");
      if (!hasKey(notebook.id) && !(await unlock(notebook.id, e, current))) throw new Error("The current passphrase isn't right.");
      await changePassphrase(notebook.id, next);
      setCurrent(""); setNext(""); setNext2("");
      toast("Passphrase changed. Everyone else needs the new one; devices that remembered the old one ask for it.");
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="transfer">
      <summary><b className="small">Change passphrase</b></summary>
      <span className="muted small">Re-encrypts every note and old version in your browser with the new passphrase. Tell the people you share it with.</span>
      <input type="password" autoComplete="current-password" placeholder={hasKey(notebook.id) ? "Current passphrase (optional, unlocked here)" : "Current passphrase"} value={current} onChange={(e) => setCurrent(e.target.value)} />
      <input type="password" autoComplete="new-password" placeholder="New passphrase (10 characters or more)" value={next} onChange={(e) => setNext(e.target.value)} />
      <input type="password" autoComplete="new-password" placeholder="New passphrase again" value={next2} onChange={(e) => setNext2(e.target.value)} />
      {next2 && next !== next2 && <span className="error small">The new passphrases don't match.</span>}
      {err && <span className="error small">{err}</span>}
      <div className="row"><button className="btn small primary" disabled={!ready || busy} onClick={() => void go()}>{busy ? "Re-encrypting…" : "Change passphrase"}</button></div>
    </details>
  );
}
