import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLive } from "../live";
import { LiveCursors } from "../components/LiveCursors";
import { RaccboardCards } from "../components/RaccboardCards";
import { ShareLinks } from "../components/ShareLinks";
import { LockButton, UnlockCard, useKeysVersion } from "../components/Unlock";
import { isCipher } from "../crypto";
import { People } from "../components/People";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { slugify } from "../util";
import { api, fileUrl, serverOrigin, formatBytes, timeAgo, type Attachment, type GraphData, type Member, type Note, type NoteLinks, type Revision, canWrite, canComment } from "../api";
import { useStore } from "../store";
import { Markdown } from "../components/Markdown";
import { useUploads } from "../components/useUploads";
import { useSuggest } from "../components/useSuggest";
import { EmojiButton } from "../components/EmojiButton";
import { VoiceButton, appendBlock } from "../components/VoiceButton";
import { buildTree, useTree, type TreeNode } from "../components/PageTree";
import { Icon } from "../components/Icon";
import { OrganizeButton } from "../components/OrganizeDialog";
import { VisibilityIcon } from "../components/NoteCard";
import { isDailyNote, isTemplate, useFromTemplate } from "../components/Templates";
import { DayNav } from "./DailyPage";
import { CommentsPanel } from "../components/Comments";
import { GraphView } from "../components/GraphView";
import { editorShortcut } from "../editorKeys";

type Mode = "write" | "split" | "preview";
type SaveState = "saved" | "dirty" | "saving" | "error";

/** Full editor for one note: markdown + preview, autosave, details, attachments and history. */
export function NotePage() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const { notebooks, toast, refresh, me } = useStore();
  const [note, setNote] = useState<Note | null>(null);
  const [content, setContent] = useState("");
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem("racky.editorMode") as Mode) || (innerWidth > 1100 ? "split" : "write"));
  const [state, setState] = useState<SaveState>("saved");
  const [params] = useSearchParams();
  const focusComment = params.get("c");
  const [panel, setPanel] = useState<"details" | "history" | "comments" | null>(focusComment ? "comments" : innerWidth > 1300 ? "details" : null);
  const [quote, setQuote] = useState("");
  const [openComments, setOpenComments] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const noteRef = useRef<Note | null>(null);
  noteRef.current = note;
  const contentRef = useRef(content);
  contentRef.current = content;
  const stateRef = useRef(state);
  stateRef.current = state;
  const loadedRef = useRef("");
  const pendingSel = useRef<[number, number] | null>(null);

  const nb = note ? notebooks.find((n) => n.id === note.notebookId) : undefined;
  const fromTemplate = useFromTemplate();
  const useNb = nb && canWrite(nb.role) ? nb : notebooks.find((n) => n.role === "owner");
  // Notes shared directly with you come with their own access; otherwise the notebook decides.
  const readOnly = note?.access ? !canWrite(note.access) : !nb || !canWrite(nb.role);

  // Live editing: others' typing shows up as it happens, and nobody's words get lost (see live.ts).
  const live = useLive({
    noteId: note?.id ?? null,
    enabled: !!note && !nb?.encryption && !isCipher(note.content ?? ""),
    me: me?.displayName || me?.username || "Someone",
    current: () => contentRef.current,
    loaded: () => loadedRef.current,
    onRemote: (text, map) => {
      const el = ref.current;
      if (el && document.activeElement === el) pendingSel.current = [map(el.selectionStart), map(el.selectionEnd)];
      setContent(text);
    },
    onFallback: () => setState((s) => (s === "saved" && contentRef.current !== noteRef.current?.content ? "dirty" : s)),
    idle: () => stateRef.current === "saved",
  });
  // Keep the cursor where it was when someone else's change lands.
  useLayoutEffect(() => {
    const sel = pendingSel.current, el = ref.current;
    if (!sel || !el) return;
    pendingSel.current = null;
    el.setSelectionRange(sel[0], sel[1]);
  }, [content]);

  // Unlocking an encrypted notebook reloads the note, now readable.
  const keys = useKeysVersion();
  useEffect(() => {
    setNote(null);
    api.note(id).then((n) => { setNote(n); setContent(n.content ?? ""); loadedRef.current = n.content ?? ""; setTitle(n.title); setState("saved"); setOpenComments(n.openComments ?? 0); }).catch((e) => setError(e.message));
  }, [id, keys]);
  useEffect(() => { if (focusComment) setPanel("comments"); }, [focusComment]);
  /** Open comments, quoting whatever is selected in the editor or the preview. */
  const openCommentsPanel = () => {
    if (panel === "comments") { setPanel(null); return; }
    const el = ref.current;
    const fromEditor = el && document.activeElement === el && el.selectionStart !== el.selectionEnd ? el.value.slice(el.selectionStart, el.selectionEnd) : "";
    setQuote((fromEditor || window.getSelection()?.toString() || "").trim().slice(0, 1000));
    setPanel("comments");
  };
  useEffect(() => localStorage.setItem("racky.editorMode", mode), [mode]);
  // The sidebar shows this notebook's page tree with this page highlighted.
  useEffect(() => {
    if (note) dispatchEvent(new CustomEvent("racky:current", { detail: { noteId: note.id, notebookId: note.notebookId } }));
  }, [note?.id, note?.notebookId]);

  // [[Page#Heading]] links land on the heading.
  const jump = params.get("h");
  useEffect(() => {
    if (!note || !jump) return;
    const t = setTimeout(() => document.getElementById(slugify(jump))?.scrollIntoView({ behavior: "smooth", block: "start" }), 100);
    return () => clearTimeout(t);
  }, [note?.id, jump]);

  const save = useCallback(async () => {
    const n = noteRef.current;
    if (!n) return;
    setState("saving");
    try {
      const titleChanged = title !== n.title;
      // While live, the text is saved by the server; only a new title goes this way.
      if (live.live && !titleChanged) { setState((s) => (s === "saving" ? "saved" : s)); return; }
      const r = await api.updateNote(n.id, live.live
        ? { title: title.trim() }
        : { content, title: titleChanged ? title.trim() : undefined, baseVersion: n.version });
      // PATCH answers with the plain note; keep what only GET adds (access, breadcrumbs).
      setNote({ ...r.note, access: n.access, ancestors: n.ancestors });
      // Untouched titles follow the first line, like the server does.
      if (!titleChanged || title.trim() === "") setTitle(r.note.title);
      setState((s) => (s === "saving" ? "saved" : s));
      if (r.conflict) toast("This note was edited somewhere else too. Your version was kept; the other one is in History.");
      refresh();
    } catch (e) {
      setState("error");
      toast((e as Error).message);
    }
  }, [content, title, toast, refresh, live.live]);

  // Autosave 1.2 s after typing stops.
  useEffect(() => {
    if (state !== "dirty") return;
    const t = setTimeout(save, 1200);
    return () => clearTimeout(t);
  }, [state, content, title, save]);

  // Ctrl/Cmd+S saves now. Warn before leaving with unsaved changes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
    };
    const onLeave = (e: BeforeUnloadEvent) => { if (state === "dirty" || state === "saving" || live.status === "reconnecting") e.preventDefault(); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onLeave);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("beforeunload", onLeave); };
  }, [save, state, live.status]);

  const edit = (v: string) => { setContent(v); if (!live.push(v)) setState("dirty"); };
  // Others in the note see where this person's caret and selection are (live editing).
  const shareCursor = (el: HTMLTextAreaElement) => {
    const back = el.selectionDirection === "backward";
    live.setCursor({ anchor: back ? el.selectionEnd : el.selectionStart, head: back ? el.selectionStart : el.selectionEnd });
  };
  const { handlers, uploading, dragging, pick } = useUploads(ref, content, edit, { noteId: note?.id, notebookId: note?.notebookId, onError: toast, onNote: () => { refresh(); dispatchEvent(new Event("racky:pages-changed")); } });
  const wiki = useSuggest(ref, content, edit, { selfId: note?.id, slash: true, onAction: pick });

  const patch = async (p: Parameters<typeof api.updateNote>[1]) => {
    if (!note) return;
    try {
      const r = await api.updateNote(note.id, p);
      setNote({ ...r.note, access: note.access, ancestors: note.ancestors });
      if (p.parentId !== undefined || p.notebookId !== undefined) api.note(note.id).then(setNote).catch(() => {});
      refresh();
    } catch (e) { toast((e as Error).message); }
  };

  if (error) return <div className="page"><p className="muted">{error}</p><Link to="/">Back</Link></div>;
  if (!note) return <div className="page"><p className="muted">Loading…</p></div>;
  if (isCipher(note.content)) {
    return (
      <div className="page">
        {nb ? <UnlockCard notebook={nb} /> : <p className="muted">This note is end-to-end encrypted.</p>}
      </div>
    );
  }
  const encrypted = !!nb?.encryption;

  return (
    <div className={`editor-page ${panel ? "with-panel" : ""}`}>
      <div className="editor-main">
        <div className="editor-bar">
          <button className="icon-btn" title="Back" onClick={() => (history.length > 1 ? nav(-1) : nav("/"))}><Icon name="back" /></button>
          {nb && <Link to={`/nb/${nb.slug}`} className="chip small">{nb.title}</Link>}
          <span className={`save-state ${state}`}>{readOnly ? "Read only" : live.status === "live" && state !== "error" ? "Live" : live.status === "reconnecting" ? "Reconnecting…" : { saved: "Saved", dirty: "Editing…", saving: "Saving…", error: "Not saved" }[state]}</span>
          {live.people.length > 0 && (
            <span className="live-people" title={live.people.map((p) => p.name + (p.typing ? " (typing)" : "")).join(", ") + " also here"}>
              {live.people.slice(0, 4).map((p) => (
                <span key={p.id} className={`live-dot ${p.typing ? "typing" : ""}`} style={{ background: p.color }}>{p.name.slice(0, 1).toUpperCase()}</span>
              ))}
              {live.people.length > 4 && <span className="muted small">+{live.people.length - 4}</span>}
            </span>
          )}
          <span className="grow" />
          {uploading > 0 && <span className="muted small">Uploading {uploading}…</span>}
          <div className="seg">
            {(["write", "split", "preview"] as Mode[]).map((m) => (
              <button key={m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m[0]!.toUpperCase() + m.slice(1)}</button>
            ))}
          </div>
          {!readOnly && mode !== "preview" && <EmojiButton target={ref} value={content} onChange={edit} align="right" />}
          {!readOnly && !encrypted && <button className="icon-btn" title="Attach files" onClick={pick}><Icon name="clip" /></button>}
          {!readOnly && !encrypted && note && (
            <VoiceButton noteId={note.id} onInsert={(md) => edit(appendBlock(contentRef.current, md))} onError={toast} />
          )}
          {encrypted && <LockButton notebookId={nb!.id} />}
          {!readOnly && !encrypted && note && note.kind !== "memo" && <OrganizeButton notebookId={note.notebookId} parentId={note.id} />}
          <ExportMenu note={note} title={title} content={content} />
          {!encrypted && (
            <button className={`icon-btn badge-btn ${panel === "comments" ? "on" : ""}`} title="Comments (select text first to comment on it)" onMouseDown={(e) => e.preventDefault()} onClick={openCommentsPanel}>
              <Icon name="chat" />{openComments > 0 && <span className="badge">{openComments}</span>}
            </button>
          )}
          <button className={`icon-btn ${panel === "history" ? "on" : ""}`} title="History" onClick={() => setPanel(panel === "history" ? null : "history")}><Icon name="history" /></button>
          <button className={`icon-btn ${panel === "details" ? "on" : ""}`} title="Details" onClick={() => setPanel(panel === "details" ? null : "details")}><Icon name="more" /></button>
        </div>
 {(note.ancestors?.length ?? 0) > 0 && (
          <nav className="breadcrumbs" aria-label="Breadcrumbs">
            {nb && <Link to={`/nb/${nb.slug}`}>{nb.title}</Link>}
            {note.ancestors!.map((a) => <span key={a.id}><span className="sep">›</span><Link to={`/n/${a.id}`}>{a.title}</Link></span>)}
          </nav>
        )}
        {isDailyNote(note) && <DayNav date={note.slug} />}
        {isTemplate(note) && (
          <div className="template-bar">
            <Icon name="template" size={16} />
            <span className="grow small">This note is a template. <span className="muted">{"{{date}}"}, {"{{time}}"}, {"{{weekday}}"} and {"{{title}}"} are filled in when you use it.</span></span>
            {useNb && <button className="btn small primary" onClick={() => void fromTemplate(note.id, useNb.id, note.parentId)}>Use template</button>}
          </div>
        )}
        <input className="title-input" value={title} readOnly={readOnly} placeholder="Title" onChange={(e) => { setTitle(e.target.value); setState("dirty"); }} />
        <div className={`editor-panes mode-${readOnly ? "preview" : mode}`}>
          {!readOnly && mode !== "preview" && (
            <div className="editor-wrap">
            <textarea
              ref={ref}
              className={`editor-text ${dragging ? "dragging" : ""}`}
              value={content}
              onChange={(e) => { edit(e.target.value); wiki.update(e.target); }}
              onSelect={(e) => { wiki.update(e.currentTarget); shareCursor(e.currentTarget); }}
              onBlur={() => { setTimeout(wiki.close, 150); live.setCursor(null); }}
              spellCheck
              placeholder="Write in markdown. Type / for blocks (callouts, toggles, columns, tables…). Paste or drop images and files."
              {...handlers}
              onKeyDown={(e) => {
                if (wiki.onKey(e)) return;
                if (editorShortcut(e, edit)) return;
                if (e.key === "Tab") {
                  // Tab indents instead of leaving the editor.
                  e.preventDefault();
                  const el = e.currentTarget, s = el.selectionStart, en = el.selectionEnd;
                  edit(content.slice(0, s) + "  " + content.slice(en));
                  requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
                }
              }}
            />
            {live.live && <LiveCursors textarea={ref} text={content} people={live.people} />}
            </div>
          )}
          {(readOnly || mode !== "write") && (
            <div className="editor-preview">
              <Markdown notebookId={note.notebookId} onToggleTask={readOnly ? undefined : edit}>{content}</Markdown>
            </div>
          )}
        </div>
        {wiki.box}
        {/* What printing (and Save as PDF) shows: just the note. */}
        <article className="print-only md-print">
          <Markdown notebookId={note.notebookId} eagerImages>{content}</Markdown>
        </article>
      </div>
      {panel === "details" && <DetailsPanel note={note} readOnly={readOnly} onPatch={patch} onDeleted={() => nav(nb ? `/nb/${nb.slug}` : "/")} />}
      {panel === "comments" && <CommentsPanel noteId={note.id} notebookId={note.notebookId} quote={quote} focus={focusComment} onCount={setOpenComments} canPost={canComment(note.access ?? nb?.role)} />}
      {panel === "history" && (
        <HistoryPanel
          note={note}
          readOnly={readOnly}
          onRestored={(n) => { setNote(n); setContent(n.content ?? ""); setTitle(n.title); setState("saved"); }}
        />
      )}
    </div>
  );
}

function DetailsPanel({ note, readOnly, onPatch, onDeleted }: { note: Note; readOnly: boolean; onPatch: (p: Parameters<typeof api.updateNote>[1]) => void; onDeleted: () => void }) {
  const { notebooks, toast, refresh } = useStore();
  const [files, setFiles] = useState<Attachment[]>([]);
  const nb = notebooks.find((n) => n.id === note.notebookId);
  const isPublic = note.visibility === "public" || (note.visibility === "inherit" && nb?.visibility === "public");
  const publicUrl = nb ? `${serverOrigin()}/${nb.slug}/${note.slug}` : "";

  useEffect(() => { api.attachments(note.id).then(setFiles).catch(() => {}); }, [note.id, note.version]);

  return (
    <aside className="side-panel">
      <h3>Details</h3>
      <label>Notebook
        <select disabled={readOnly || !nb} value={note.notebookId} onChange={(e) => onPatch({ notebookId: e.target.value })}>
          {notebooks.filter((n) => canWrite(n.role) || n.id === note.notebookId).map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
        </select>
      </label>
      <label>Type
        <select disabled={readOnly} value={note.kind} onChange={(e) => onPatch({ kind: e.target.value as Note["kind"] })}>
          <option value="memo">Memo</option><option value="note">Note</option><option value="guide">Guide</option>
        </select>
      </label>
      <label>Visibility <VisibilityIcon note={note} nbVisibility={nb?.visibility} />
        <select disabled={readOnly} value={note.visibility} onChange={(e) => onPatch({ visibility: e.target.value as Note["visibility"] })}>
          <option value="inherit">Same as notebook ({nb?.visibility})</option>
          <option value="private">Private</option>
          <option value="public">Public</option>
        </select>
      </label>
      <ParentPicker note={note} readOnly={readOnly} onPatch={onPatch} />
      <label>Address
        <input disabled={readOnly} defaultValue={note.slug} key={note.slug} onBlur={(e) => e.target.value !== note.slug && onPatch({ slug: e.target.value })} />
      </label>
      {isPublic && (
        <div className="public-link">
          <a href={publicUrl} target="_blank" rel="noreferrer"><Icon name="globe" size={14} /> Public page</a>
          <button className="link-btn small" onClick={() => { navigator.clipboard.writeText(publicUrl); toast("Link copied"); }}>Copy link</button>
        </div>
      )}
      {!readOnly && (
        <label className="check"><input type="checkbox" checked={note.pinned} onChange={(e) => onPatch({ pinned: e.target.checked })} /> Pinned</label>
      )}
      <p className="muted small">Version {note.version} · edited {timeAgo(note.updatedAt)}<br />Created {new Date(note.createdAt).toLocaleString()}</p>
      {note.tags.length > 0 && <div className="tag-list">{note.tags.map((t) => <Link key={t} to={`/?tag=${encodeURIComponent(t)}`} className="tag">#{t}</Link>)}</div>}

      <NoteLinksPanel note={note} />

      <NoteSharing note={note} />

      <RaccboardCards noteId={note.id} readOnly={readOnly} />

      <h3>Attachments</h3>
      {files.length === 0 && <p className="muted small">None. Paste or drop files into the editor.</p>}
      <ul className="files">
        {files.map((f) => (
          <li key={f.id}>
            <a href={fileUrl(f.url) + "?download"} title={f.filename}><Icon name="download" size={14} /> <span className="ellipsis">{f.filename}</span></a>
            <span className="muted small">{formatBytes(f.size)}</span>
            {f.textStatus === "done" && <span className="chip small" title={f.textMethod === "ocr" ? "Text read with OCR: search finds words in it" : "Search finds words in this file"}>{f.textMethod === "ocr" ? "OCR" : "searchable"}</span>}
            {!readOnly && <button className="icon-btn" title="Delete file" onClick={async () => { if (confirm(`Delete ${f.filename}?`)) { await api.deleteAttachment(f.id); setFiles(files.filter((x) => x.id !== f.id)); } }}><Icon name="x" size={14} /></button>}
          </li>
        ))}
      </ul>
      {!readOnly && <button className="btn danger wide" onClick={async () => { await api.deleteNote(note.id); toast("Moved to trash"); refresh(); onDeleted(); }}><Icon name="trash" size={16} /> Move to trash</button>}
    </aside>
  );
}

function HistoryPanel({ note, readOnly, onRestored }: { note: Note; readOnly: boolean; onRestored: (n: Note) => void }) {
  const { toast } = useStore();
  const [revs, setRevs] = useState<Revision[]>([]);
  const [open, setOpen] = useState<Revision | null>(null);

  useEffect(() => { api.history(note.id).then(setRevs); }, [note.id, note.version]);

  return (
    <aside className="side-panel">
      <h3>History</h3>
      <ul className="revs">
        {revs.map((r) => (
          <li key={r.version} className={open?.version === r.version ? "on" : ""}>
            <button className="rev" onClick={async () => setOpen(await api.revision(note.id, r.version))}>
              <b>v{r.version}</b> <span className="muted small">{timeAgo(r.createdAt)} · {r.source}</span>
              {r.conflict && <span className="chip small warn" title="Saved over a newer version from another device">conflict</span>}
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <div className="rev-view">
          <div className="rev-head">
            <b>Version {open.version}</b><span className="grow" />
            {!readOnly && open.version !== note.version && (
              <button className="btn small" onClick={async () => { const n = await api.restore(note.id, open.version); onRestored(n); setOpen(null); toast(`Restored version ${open.version}`); }}>
                <Icon name="restore" size={14} /> Restore
              </button>
            )}
          </div>
          <div className="rev-body"><Markdown notebookId={note.notebookId}>{open.content ?? ""}</Markdown></div>
        </div>
      )}
    </aside>
  );
}

/** Where this page sits: under another page of the notebook, or at the top. Plus its sub-pages. */
function ParentPicker({ note, readOnly, onPatch }: { note: Note; readOnly: boolean; onPatch: (p: Parameters<typeof api.updateNote>[1]) => void }) {
  const nav = useNavigate();
  const { toast } = useStore();
  const pages = useTree(note.notebookId);
  if (!pages || note.kind === "memo") return null;
  // A page can't go under itself or anything below it.
  const below = new Set<string>([note.id]);
  for (let grew = true; grew; ) { grew = false; for (const p of pages) if (p.parentId && below.has(p.parentId) && !below.has(p.id)) { below.add(p.id); grew = true; } }
  const tree = buildTree(pages.filter((p) => !below.has(p.id)));
  const options: { id: string; label: string }[] = [];
  const walk = (nodes: TreeNode[], depth: number) => nodes.forEach((n) => { options.push({ id: n.id, label: `${"\u00a0\u00a0".repeat(depth)}${n.title}` }); walk(n.children, depth + 1); });
  walk(tree, 0);
  const kids = pages.filter((p) => p.parentId === note.id);
  const addChild = async () => {
    try {
      const n = await api.createNote({ notebookId: note.notebookId, content: "# ", kind: "note", parentId: note.id });
      dispatchEvent(new Event("racky:pages-changed"));
      nav(`/n/${n.id}`);
    } catch (e) { toast((e as Error).message); }
  };
  return (
    <>
      <label>Inside page
        <select disabled={readOnly} value={note.parentId ?? ""} onChange={(e) => { onPatch({ parentId: e.target.value || null }); setTimeout(() => dispatchEvent(new Event("racky:pages-changed")), 300); }}>
          <option value="">Top of the notebook</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </label>
      <div className="subpages">
        <span className="muted small">Sub-pages</span>
        {kids.map((k) => <Link key={k.id} to={`/n/${k.id}`}>{k.title}</Link>)}
        {!readOnly && <button className="link-btn small" onClick={addChild}><Icon name="plus" size={12} /> Add a sub-page</button>}
        {!readOnly && <OrganizeButton notebookId={note.notebookId} parentId={note.id} label="Organize with AI" className="link-btn small" />}
      </div>
    </>
  );
}

/** Download or print this note: PDF (through the print dialog), Word or Markdown. */
function ExportMenu({ note, title, content }: { note: Note; title: string; content: string }) {
  const { toast } = useStore();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".export-menu")) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const name = (title || note.title || "note").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 80);
  const save = (blob: Blob, file: string) => {
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: file });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  };
  const word = async () => {
    setBusy(true);
    try {
      const { markdownToDocx } = await import("../exportDocx");
      save(await markdownToDocx(content, title || note.title), `${name}.docx`);
    } catch (e) { toast(`Word export failed: ${(e as Error).message}`); } finally { setBusy(false); setOpen(false); }
  };
  return (
    <span className="export-menu">
      <button className={`icon-btn ${open ? "on" : ""}`} title="Export or print" onClick={() => setOpen(!open)} disabled={busy}><Icon name="download" /></button>
      {open && (
        <div className="menu-pop" role="menu">
          <button role="menuitem" onClick={() => { setOpen(false); setTimeout(() => window.print(), 50); }}>Print or save as PDF</button>
          <button role="menuitem" onClick={word}>{busy ? "Making Word file…" : "Word document (.docx)"}</button>
          <button role="menuitem" onClick={() => { save(new Blob([content], { type: "text/markdown" }), `${name}.md`); setOpen(false); }}>Markdown (.md)</button>
        </div>
      )}
    </span>
  );
}

/** Pages this note links to, and pages that link here. */
function NoteLinksPanel({ note }: { note: Note }) {
  const [links, setLinks] = useState<NoteLinks | null>(null);
  useEffect(() => { api.links(note.id).then(setLinks).catch(() => setLinks(null)); }, [note.id, note.version]);
  if (!links || (!links.outgoing.length && !links.backlinks.length)) {
    return <><h3>Links</h3><p className="muted small">Link other pages with [[Page title]]. Pages that link here show up too.</p></>;
  }
  return (
    <>
      <LocalGraph note={note} />
      {links.outgoing.length > 0 && (
        <>
          <h3>Links to</h3>
          <ul className="link-list">
            {links.outgoing.map((l) => (
              <li key={l.title + (l.note?.id ?? "")}>
                {l.note
                  ? <Link to={`/n/${l.note.id}`} className="wiki">{l.note.title}</Link>
                  : <Link to={`/go?t=${encodeURIComponent(l.title)}&from=${note.notebookId}`} className="wiki missing" title="Not written yet">{l.title}</Link>}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>Linked from</h3>
      {links.backlinks.length ? (
        <ul className="link-list">{links.backlinks.map((b) => <li key={b.id}><Link to={`/n/${b.id}`}>{b.title}</Link> <span className="muted small">{timeAgo(b.updatedAt)}</span></li>)}</ul>
      ) : <p className="muted small">No pages link here yet.</p>}
    </>
  );
}

/** The pages around this one, two links out. */
function LocalGraph({ note }: { note: Note }) {
  const [data, setData] = useState<GraphData | null>(null);
  const [depth, setDepth] = useState(1);
  useEffect(() => { api.graph().then(setData).catch(() => setData(null)); }, [note.id, note.version]);
  if (!data) return null;
  return (
    <>
      <h3>Local graph</h3>
      <GraphView data={data} center={note.id} depth={depth} height={220} />
      <div className="row small">
        <button className="linkish" onClick={() => setDepth(depth === 1 ? 2 : 1)}>{depth === 1 ? "Show 2 links out" : "Show 1 link out"}</button>
        <span className="grow" />
        <Link to="/graph">Full graph</Link>
      </div>
    </>
  );
}

/** Share this one note with people (the notebook's owner or the note's author can). */
function NoteSharing({ note }: { note: Note }) {
  const { me, notebooks } = useStore();
  const [shares, setShares] = useState<Member[]>([]);
  const nb = notebooks.find((n) => n.id === note.notebookId);
  const canManage = nb?.role === "owner" || (note.authorId === me?.id && !!nb && canWrite(nb.role));
  useEffect(() => { api.noteShares(note.id).then(setShares).catch(() => {}); }, [note.id]);
  if (!canManage && !shares.length) return null;
  return (
    <>
      <h3>Shared with</h3>
      <People
        members={shares}
        canManage={canManage}
        exclude={me ? [me.id] : []}
        onSet={async (id, role) => setShares(await api.setNoteShare(note.id, id, role))}
        onRemove={async (id) => { await api.removeNoteShare(note.id, id); setShares((s) => s.filter((x) => x.id !== id)); }}
      />
      {canManage && !nb?.encryption && (
        <>
          <h3>Share links</h3>
          <ShareLinks noteId={note.id} />
        </>
      )}
    </>
  );
}
