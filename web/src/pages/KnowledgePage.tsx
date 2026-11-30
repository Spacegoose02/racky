import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, timeAgo, type KnowledgeBase, type LinkTarget, canWrite } from "../api";
import { useStore } from "../store";
import { Icon } from "../components/Icon";

/** Knowledge base: every notebook's pages in one place, hubs, recent pages and pages still to write. */
export function KnowledgePage() {
  const { toast } = useStore();
  const [kb, setKb] = useState<KnowledgeBase | null>(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const load = () => api.kb().then(setKb).catch((e) => toast((e as Error).message));
    load();
    addEventListener("racky:synced", load);
    return () => removeEventListener("racky:synced", load);
  }, [toast]);

  const q = filter.trim().toLowerCase();
  const books = useMemo(
    () => (kb?.notebooks ?? []).map((b) => ({ ...b, notes: q ? b.notes.filter((n) => n.title.toLowerCase().includes(q)) : b.notes })).filter((b) => !q || b.notes.length),
    [kb, q],
  );

  if (!kb) return <div className="page"><p className="muted">Loading…</p></div>;
  return (
    <div className="page kb">
      <div className="page-head">
        <h1>Knowledge base</h1>
        <span className="muted small">{kb.total} pages in {kb.notebooks.length} notebooks</span>
        <span className="grow" />
        <Link className="btn small" to="/graph"><Icon name="graph" size={14} /> Graph view</Link>
      </div>
      <p className="muted small kb-hint">Link pages with <code>[[Page title]]</code>. A link to a page that doesn't exist yet shows up under "To write" until someone writes it.</p>

      <div className="kb-grid">
        <section className="kb-books">
          <input className="kb-filter" placeholder="Filter pages by title" value={filter} onChange={(e) => setFilter(e.target.value)} />
          {books.length === 0 && <p className="muted">No pages {q ? "match" : "yet. Notes show up here; memos stay in the stream"}.</p>}
          {books.map((b) => {
            const shown = q || open[b.id] ? b.notes : b.notes.slice(0, 12);
            return (
              <div key={b.id} className="kb-book">
                <h2><Link to={`/nb/${b.slug}`}><Icon name="book" size={16} /> {b.title}</Link>{!b.mine && <span className="badge">shared</span>}</h2>
                {b.description && <p className="muted small">{b.description}</p>}
                <ul>
                  {shown.map((n) => <PageItem key={n.id} n={n} />)}
                </ul>
                {!q && b.notes.length > 12 && (
                  <button className="link-btn small" onClick={() => setOpen((o) => ({ ...o, [b.id]: !o[b.id] }))}>
                    {open[b.id] ? "Show fewer" : `Show all ${b.notes.length}`}
                  </button>
                )}
              </div>
            );
          })}
        </section>

        <aside className="kb-side">
          {kb.mostLinked.length > 0 && (
            <div className="kb-box">
              <h3>Most linked</h3>
              <ul>{kb.mostLinked.map((n) => <PageItem key={n.id} n={n} extra={`${n.links} link${n.links === 1 ? "" : "s"}`} />)}</ul>
            </div>
          )}
          <div className="kb-box">
            <h3>Recently edited</h3>
            <ul>{kb.recent.map((n) => <PageItem key={n.id} n={n} extra={timeAgo(n.updatedAt)} />)}</ul>
          </div>
          {kb.wanted.length > 0 && (
            <div className="kb-box">
              <h3>To write</h3>
              <ul>
                {kb.wanted.map((w) => (
                  <li key={w.title}><Link to={`/go?t=${encodeURIComponent(w.title)}`} className="wiki missing">{w.title}</Link> <span className="muted small">{w.count}×</span></li>
                ))}
              </ul>
            </div>
          )}
          {kb.tags.length > 0 && (
            <div className="kb-box">
              <h3>Tags</h3>
              <div className="tag-list">{kb.tags.map((t) => <Link key={t.tag} to={`/?tag=${encodeURIComponent(t.tag)}`} className="tag">#{t.tag} <span className="muted">{t.count}</span></Link>)}</div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function PageItem({ n, extra }: { n: LinkTarget; extra?: string }) {
  return (
    <li>
      <Link to={`/n/${n.id}`}>{n.kind === "guide" ? "📘 " : ""}{n.title}</Link>
      {n.pinned && <Icon name="pin" size={12} />}
      {extra && <span className="muted small"> {extra}</span>}
    </li>
  );
}

/** Opens a [[wiki link]]: goes to the note with that title, or offers to write it. */
export function GoPage() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { notebooks, toast, refresh } = useStore();
  const title = (params.get("t") ?? "").trim();
  const from = params.get("from") ?? undefined;
  const heading = params.get("h");
  const [missing, setMissing] = useState(false);
  const writable = notebooks.filter((n) => canWrite(n.role));
  const [nb, setNb] = useState("");

  useEffect(() => {
    setMissing(false);
    api.resolve(title, from)
      .then((n) => {
        if (n) nav(`/n/${n.id}${heading ? `?h=${encodeURIComponent(heading)}` : ""}`, { replace: true });
        else setMissing(true);
      })
      .catch((e) => toast((e as Error).message));
  }, [title, from, heading, nav, toast]);

  useEffect(() => {
    const scoped = title.match(/^([^/]+)\//)?.[1];
    const pick = writable.find((n) => n.slug === scoped) ?? writable.find((n) => n.id === from) ?? writable.find((n) => n.role === "owner") ?? writable[0];
    if (pick && !nb) setNb(pick.id);
  }, [writable, from, title, nb]);

  if (!missing) return <div className="page"><p className="muted">Opening {title}…</p></div>;
  const pageTitle = title.replace(/^[^/]+\//, "");
  const create = async () => {
    try {
      const n = await api.createNote({ notebookId: nb, content: `# ${pageTitle}\n\n`, kind: "note" });
      refresh();
      nav(`/n/${n.id}`, { replace: true });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <div className="page">
      <div className="empty-page">
        <h1>{pageTitle}</h1>
        <p className="muted">There's no page called "{pageTitle}" that you can see yet.</p>
        {writable.length > 0 ? (
          <div className="row">
            <select value={nb} onChange={(e) => setNb(e.target.value)}>
              {writable.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
            </select>
            <button className="primary" onClick={create}><Icon name="plus" size={14} /> Write it</button>
          </div>
        ) : (
          <p className="muted">You can't write in any notebook here.</p>
        )}
        <p><Link to="/kb">Back to the knowledge base</Link></p>
      </div>
    </div>
  );
}
