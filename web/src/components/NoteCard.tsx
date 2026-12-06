import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, timeAgo, canWrite, type Note } from "../api";
import { useStore } from "../store";
import { Markdown } from "./Markdown";
import { isCipher } from "../crypto";
import { Icon } from "./Icon";
import { cutMarkdown, plainSummary, snippetParts } from "../util";

const COLLAPSE_AT = 900;
/** Pages (not memos) longer than this show as a title and a short summary until opened up. */
const COMPACT_AT = 400;

export function VisibilityIcon({ note, nbVisibility }: { note: Pick<Note, "visibility">; nbVisibility?: string }) {
  const v = note.visibility === "inherit" ? nbVisibility : note.visibility;
  if (v === "public") return <span title="Public"><Icon name="globe" size={14} /></span>;
  if (v === "shared") return <span title="Shared"><Icon name="users" size={14} /></span>;
  return <span title="Private"><Icon name="lock" size={14} /></span>;
}

/**
 * One memo/note in the stream. Lists return excerpts only, so the full text is
 * fetched when the card is expanded or edited inline (task toggles).
 */
export function NoteCard({ note: initial, onChange, trash }: { note: Note; onChange?: (n: Note | null) => void; trash?: boolean }) {
  const { notebooks, toast, refresh } = useStore();
  const nav = useNavigate();
  const [note, setNote] = useState(initial);
  const [full, setFull] = useState<string | null>(initial.content ?? null);
  const [expanded, setExpanded] = useState(false);
  const nb = notebooks.find((n) => n.id === note.notebookId);
  const writable = !!nb && canWrite(nb.role);

  const excerpt = full ?? note.excerpt ?? "";
  const truncated = full === null && (note.excerpt?.length ?? 0) >= 280;
  const long = excerpt.length > COLLAPSE_AT;
  // Long pages (docs, imports, AI write-ups) show compact so they don't fill the stream; memos stay whole.
  const pageLike = note.kind !== "memo" && !note.snippet && excerpt.length > COMPACT_AT && !isCipher(excerpt);
  const compact = pageLike && !expanded;
  const body = expanded || !long ? (truncated ? cutMarkdown(excerpt, excerpt.length, true) : excerpt) : cutMarkdown(excerpt, COLLAPSE_AT);

  const loadFull = async () => {
    if (full !== null) return full;
    const n = await api.note(note.id);
    setFull(n.content ?? "");
    return n.content ?? "";
  };

  const update = async (patch: Parameters<typeof api.updateNote>[1]) => {
    try {
      const r = await api.updateNote(note.id, { ...patch, baseVersion: note.version });
      setNote(r.note);
      if (r.note.content !== undefined) setFull(r.note.content);
      onChange?.(r.note);
      if (r.conflict) toast("This note was also edited elsewhere. Your change was kept; the other version is in history.");
      if (patch.content !== undefined) refresh();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const remove = async () => {
    await api.deleteNote(note.id);
    onChange?.(null);
    toast("Moved to trash");
    refresh();
  };

  if (trash) {
    return (
      <article className="note-card card">
        <header><span className="muted small">Deleted {timeAgo(note.deletedAt!)}</span><span className="grow" /><span className="small">{nb?.title}</span></header>
        <h3 className="note-title">{note.title}</h3>
        <p className="muted">{note.excerpt}</p>
        <footer><button className="btn" onClick={async () => { await api.untrash(note.id); onChange?.(null); toast("Restored"); refresh(); }}><Icon name="restore" size={16} /> Restore</button></footer>
      </article>
    );
  }

  return (
    <article className={`note-card card ${note.pinned ? "pinned" : ""}`}>
      <header>
        <Link to={`/n/${note.id}`} className="muted small" title={new Date(note.updatedAt).toLocaleString()}>{timeAgo(note.updatedAt)}</Link>
        {nb && <Link to={`/nb/${nb.slug}`} className="chip small">{nb.title}</Link>}
        <span className="muted"><VisibilityIcon note={note} nbVisibility={nb?.visibility} /></span>
        {note.pinned && <span className="pin-badge" title="Pinned"><Icon name="pin" size={14} /></span>}
        <span className="grow" />
        {writable && (
          <div className="card-actions">
            <button className="icon-btn" title={note.pinned ? "Unpin" : "Pin"} onClick={() => update({ pinned: !note.pinned })}><Icon name="pin" size={16} /></button>
            <button className="icon-btn" title="Edit" onClick={() => nav(`/n/${note.id}`)}><Icon name="edit" size={16} /></button>
            <button className="icon-btn" title="Delete" onClick={remove}><Icon name="trash" size={16} /></button>
          </div>
        )}
      </header>
      {compact ? (
        <div className="note-compact">
          <h3 className="note-title"><Link to={`/n/${note.id}`}>{note.title}</Link></h3>
          <p className="muted">{plainSummary(excerpt, note.title)}</p>
        </div>
      ) : note.snippet ? (
        <div className="md">
          <h3 className="note-title"><Link to={`/n/${note.id}`}>{note.title}</Link></h3>
          <p>{snippetParts(note.snippet).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</p>
        </div>
      ) : (
        isCipher(body) ? (
          <p className="muted"><Icon name="lock" size={14} /> Encrypted. Unlock the notebook to read it.</p>
        ) :
        <div onDoubleClick={() => writable && nav(`/n/${note.id}`)}>
          <Markdown
            notebookId={note.notebookId}
            onToggleTask={writable ? async (next) => {
              // Tasks are toggled against the full text, never the excerpt.
              if (full === null) { const c = await loadFull(); if (c !== excerpt) { toast("Open the note to tick tasks"); return; } }
              update({ content: next });
            } : undefined}
          >{body}</Markdown>
        </div>
      )}
      {(long || truncated || pageLike) && !note.snippet && (
        <button className="link-btn small" onClick={async () => { if (truncated) await loadFull(); setExpanded(!expanded || truncated); }}>
          {expanded && !truncated ? "Show less" : "Show more"}
        </button>
      )}
    </article>
  );
}
