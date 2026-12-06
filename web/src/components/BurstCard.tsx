import { useState } from "react";
import { Link } from "react-router-dom";
import { timeAgo, type Note } from "../api";
import { useStore } from "../store";
import { NoteCard } from "./NoteCard";
export { groupBursts } from "../stream";

const SHOW = 6;

export function BurstCard({ notes, onChange }: { notes: Note[]; onChange: (id: string) => (n: Note | null) => void }) {
  const { notebooks } = useStore();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const nb = notebooks.find((n) => n.id === notes[0]!.notebookId);
  const span = notes.map((n) => Date.parse(n.updatedAt));
  const newest = new Date(Math.max(...span)).toISOString();
  const added = notes.every((n) => Math.abs(Date.parse(n.createdAt) - Date.parse(n.updatedAt)) < 5 * 60 * 1000);
  if (open) {
    return (
      <div className="burst-open">
        <button className="link-btn small" onClick={() => setOpen(false)}>Fold {notes.length} pages from {nb?.title ?? "this notebook"} back into one card</button>
        {notes.map((n) => <NoteCard key={n.id} note={n} onChange={onChange(n.id)} />)}
      </div>
    );
  }
  const shown = all ? notes : notes.slice(0, SHOW);
  return (
    <article className="note-card card burst-card">
      <header>
        <span className="muted small" title={new Date(newest).toLocaleString()}>{timeAgo(newest)}</span>
        {nb && <Link to={`/nb/${nb.slug}`} className="chip small">{nb.title}</Link>}
      </header>
      <h3 className="note-title">{notes.length} pages {added ? "added" : "updated"} in {nb?.title ?? "a notebook"}</h3>
      <ul className="burst-list">
        {shown.map((n) => <li key={n.id}><Link to={`/n/${n.id}`}>{n.title || "Untitled"}</Link></li>)}
      </ul>
      <footer className="burst-foot">
        {notes.length > SHOW && <button className="link-btn small" onClick={() => setAll(!all)}>{all ? "Fewer" : `and ${notes.length - SHOW} more`}</button>}
        <button className="link-btn small" onClick={() => setOpen(true)}>Show as cards</button>
      </footer>
    </article>
  );
}
