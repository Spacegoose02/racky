import { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api, type DbView, type Note, canWrite } from "../api";
import { DatabaseView, ViewTabs } from "../components/DatabaseView";
import { LockButton, UnlockCard, useKeysVersion } from "../components/Unlock";
import { hasKey, isCipher } from "../crypto";
import { useStore } from "../store";
import { Composer } from "../components/Composer";
import { NoteCard } from "../components/NoteCard";
import { BurstCard, groupBursts } from "../components/BurstCard";
import { DeletedNotebooks } from "../components/DeletedNotebooks";
import { NotebookDialog } from "../components/NotebookDialog";
import { Icon } from "../components/Icon";
import { PageTree } from "../components/PageTree";
import { OrganizeButton } from "../components/OrganizeDialog";
import { TemplateButton } from "../components/Templates";
import { dayLabel } from "../util";

/** The memo timeline: all notes, one notebook, a tag, pinned, or the trash. */
export function StreamPage({ trash }: { trash?: boolean }) {
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const { notebooks, toast } = useStore();
  const tag = params.get("tag") ?? undefined;
  const pinned = params.get("pinned") ? true : undefined;
  const shared = params.get("shared") ? true : undefined;
  const nb = slug ? notebooks.find((n) => n.slug === slug) : undefined;
  const [notes, setNotes] = useState<Note[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [editNb, setEditNb] = useState(false);
  const [deletedNbs, setDeletedNbs] = useState(0);
  // An encrypted notebook shows its notes once unlocked; unlocking reloads the list, decrypted.
  const keys = useKeysVersion();
  const locked = !!nb?.encryption && !hasKey(nb.id);
  // Saved database views of this notebook (table, board, calendar); ?view=<id> opens one.
  const [views, setViews] = useState<DbView[]>([]);
  const viewId = params.get("view");
  const activeView = views.find((v) => v.id === viewId) ?? null;
  useEffect(() => {
    setViews([]);
    if (nb && navigator.onLine) api.database(nb.id).then((d) => setViews(d.views)).catch(() => {});
  }, [nb?.id]);
  const pickView = (id: string | null) => setParams(id ? { view: id } : {}, { replace: true });

  const load = useCallback(
    async (before?: string) => {
      if (slug && !nb) return;
      setLoading(true);
      try {
        const r = await api.notes({ notebook: nb?.id, tag, pinned, trash, shared, before, full: true, limit: 40 });
        setNotes((prev) => (before ? [...prev, ...r.notes] : r.notes));
        setCursor(r.nextCursor);
      } catch (e) {
        toast((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [nb, slug, tag, pinned, shared, trash, toast, keys],
  );

  useEffect(() => { load(); }, [load]);
  // Apps: show what the background sync brought in.
  useEffect(() => {
    const on = () => { if (!cursor) load(); };
    window.addEventListener("racky:synced", on);
    return () => window.removeEventListener("racky:synced", on);
  }, [load, cursor]);

  if (slug && !nb && notebooks.length) return <div className="page"><p className="muted">Notebook not found.</p></div>;

  const title = trash ? "Trash" : nb ? nb.title : tag ? `#${tag}` : pinned ? "Pinned" : shared ? "Shared with me" : "All notes";
  // Pinned notes stay on top; the rest are grouped by day, like a timeline.
  const pinnedNotes = trash ? [] : notes.filter((n) => n.pinned);
  const rest = trash ? notes : notes.filter((n) => !n.pinned);
  const groups: { label: string; items: Note[] }[] = [];
  for (const n of rest) {
    const label = dayLabel(trash ? n.deletedAt! : n.updatedAt);
    const g = groups[groups.length - 1];
    if (g?.label === label) g.items.push(n);
    else groups.push({ label, items: [n] });
  }

  const onChange = (id: string) => (n: Note | null) =>
    setNotes((prev) => (n ? prev.map((x) => (x.id === id ? { ...x, ...n } : x)) : prev.filter((x) => x.id !== id)));

  return (
    <div className={`page stream ${activeView ? "page-wide" : ""}`}>
      <div className="page-head">
        <h1>{title}</h1>
        {nb && nb.role === "owner" && (
          <button className="icon-btn" title="Notebook settings" onClick={() => setEditNb(true)}><Icon name="gear" /></button>
        )}
        {nb && canWrite(nb.role) && !nb.encryption && <TemplateButton notebookId={nb.id} />}
        {nb?.encryption && <span className="chip small" title="End-to-end encrypted"><Icon name="lock" size={13} /> Encrypted</span>}
        {nb?.encryption && <LockButton notebookId={nb.id} />}
        {nb?.visibility === "public" && (
          <a className="chip small" href={`/${nb.slug}`} target="_blank" rel="noreferrer"><Icon name="globe" size={13} /> Public page</a>
        )}
        {nb && nb.visibility !== "public" && !nb.encryption && (
          <a className="chip small" href={`/${nb.slug}`} target="_blank" rel="noreferrer" title="See this notebook as a doc site. Only people who can open the notebook can see it until you make it public.">
            <Icon name="book" size={13} /> View as site
          </a>
        )}
      </div>
      {nb?.description && <p className="muted">{nb.description}</p>}
      {locked && nb && <UnlockCard notebook={nb} />}
      {nb && !tag && !nb.encryption && (views.length > 0 || canWrite(nb.role)) && (
        <ViewTabs notebookId={nb.id} views={views} active={activeView?.id ?? null} canEdit={canWrite(nb.role)} onPick={pickView}
          onCreated={(v) => { setViews((vs) => (vs.some((x) => x.id === v.id) ? vs.map((x) => (x.id === v.id ? v : x)) : [...vs, v])); pickView(v.id); }} />
      )}
      {nb && activeView ? (
        <DatabaseView key={activeView.id} notebookId={nb.id} view={activeView}
          onViewChange={(v) => setViews((vs) => vs.map((x) => (x.id === v.id ? v : x)))}
          onViewDeleted={() => { setViews((vs) => vs.filter((x) => x.id !== activeView.id)); pickView(null); }} />
      ) : (<>
      {nb && !tag && <PageTree notebookId={nb.id} title="Pages" canEdit={canWrite(nb.role)}
        action={canWrite(nb.role) && !nb.encryption ? <OrganizeButton notebookId={nb.id} parentId={null} label="Organize" className="link-btn small" /> : undefined} />}
      {!trash && !pinned && !shared && !locked && (!nb || canWrite(nb.role)) && (
        <Composer notebookId={nb?.id} defaultTag={tag} onCreated={(n) => setNotes((p) => [n, ...p])} />
      )}
      {trash && <DeletedNotebooks onCount={setDeletedNbs} />}
      {pinnedNotes.map((n) => <NoteCard key={`${n.id}:${isCipher(n.content) ? "locked" : "open"}`} note={n} onChange={onChange(n.id)} />)}
      {groups.map((g) => (
        <section key={g.label}>
          <h2 className="day">{g.label}</h2>
          {/* Outside a single notebook, a batch of pages from one notebook folds into one card. */}
          {(trash || nb ? g.items.map((n) => ({ note: n })) : groupBursts(g.items)).map((it) =>
            "burst" in it
              ? <BurstCard key={`burst:${it.burst[0]!.id}`} notes={it.burst} onChange={onChange} />
              : <NoteCard key={`${it.note.id}:${isCipher(it.note.content) ? "locked" : "open"}`} note={it.note} trash={trash} onChange={onChange(it.note.id)} />)}
        </section>
      ))}
      {!loading && notes.length === 0 && !(trash && deletedNbs > 0) && (
        <div className="empty">
          <img src="/racky.png" alt="" />
          <p>{trash ? "The trash is empty." : "Nothing here yet. Write your first memo above."}</p>
        </div>
      )}
      {cursor && <button className="btn wide" disabled={loading} onClick={() => load(cursor)}>{loading ? "Loading…" : "Load more"}</button>}
      </>)}
      {editNb && nb && <NotebookDialog notebook={nb} onClose={() => setEditNb(false)} />}
    </div>
  );
}
