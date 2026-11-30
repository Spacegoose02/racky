import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, timeAgo, type Note, type Notebook } from "../api";
import { Markdown } from "../components/Markdown";
import { headings } from "../util";
import { slugify } from "../wikilinks";
import { useStore } from "../store";

/**
 * Public documentation layout, e.g. notes.sgiu.net/bingebandit/install.
 * Left: the notebook's pages. Middle: the guide. Right: "On this page" contents.
 */
export function PublicPage() {
  const { nb = "", note } = useParams();
  const { status } = useStore();
  // undefined = loading, null = not public
  const [book, setBook] = useState<{ notebook: Notebook; notes: Note[] } | null | undefined>(undefined);
  const [page, setPage] = useState<Note | null>(null);
  const [missing, setMissing] = useState(false);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    setMissing(false);
    setBook(undefined);
    api.publicNotebook(nb).then(setBook).catch(() => setBook(null));
  }, [nb]);

  useEffect(() => {
    setPage(null);
    setMenu(false);
    if (note) {
      api.publicNote(nb, note).then((r) => setPage(r.note)).catch(() => setMissing(true));
    }
  }, [nb, note]);

  // A notebook page with no note picked shows its first pinned guide, or the list.
  const landing = !note && book ? book.notes[0] : null;
  useEffect(() => {
    if (landing && !note) api.publicNote(nb, landing.slug).then((r) => setPage(r.note)).catch(() => {});
  }, [landing, nb, note]);

  useEffect(() => {
    const t = page?.title ?? book?.notebook.title;
    document.title = t ? `${t} · Racky` : "Racky";
  }, [page, book]);

  useEffect(() => {
    if (page && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [page]);

  if (missing || (!note && book === null)) return <NotFound />;
  const toc = page ? headings(page.content ?? "") : [];

  return (
    <div className={`docs ${menu ? "menu-open" : ""}`}>
      <header className="docs-top">
        <button className="icon-btn docs-menu" onClick={() => setMenu(!menu)} aria-label="Pages">☰</button>
        <Link to={`/${nb}`} className="brand"><img src="/racky.png" alt="" /> {book?.notebook.title ?? "Racky"}</Link>
        <span className="grow" />
        {status === "ready" && <Link to="/" className="btn small">Open Racky</Link>}
      </header>
      <aside className="docs-nav">
        {book?.notebook.description && <p className="muted small">{book.notebook.description}</p>}
        <nav>
          {book && nested(book.notes).map(({ n, depth }) => (
            <Link key={n.id} to={`/${nb}/${n.slug}`} style={{ paddingLeft: 12 + depth * 14 }} className={`side-link ${(page?.slug ?? "") === n.slug ? "active" : ""}`}>{n.title}</Link>
          ))}
        </nav>
      </aside>
      <main className="docs-main">
        {page ? (
          <article>
            <Markdown wikiHref={(t) => {
              const low = t.toLowerCase().replace(/^[^/]+\//, "");
              const hit = book?.notes.find((n) => n.title.toLowerCase() === low || n.slug === slugify(low));
              return `/${nb}/${hit ? hit.slug : slugify(low)}`;
            }}>{stripTitle(page.content ?? "", page.title)}</Markdown>
            <p className="muted small docs-updated">Updated {timeAgo(page.updatedAt)}</p>
          </article>
        ) : book && book.notes.length === 0 ? (
          <p className="muted">No public pages here yet.</p>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </main>
      <aside className="docs-toc">
        {toc.length > 1 && (
          <>
            <div className="side-head">On this page</div>
            {toc.map((h) => <a key={h.id} href={`#${h.id}`} className={`toc-l${h.level}`}>{h.text}</a>)}
          </>
        )}
      </aside>
    </div>
  );
}

/** Guides usually start with "# Title"; show it once, as the page heading. */
function stripTitle(md: string, title: string) {
  const first = md.match(/^\s*#\s+(.+)\n?/);
  return first ? md : `# ${title}\n\n${md}`;
}

function NotFound() {
  return (
    <div className="signin">
      <div className="card pad">
        <img src="/racky.png" alt="" className="signin-logo" />
        <h1>Page not found</h1>
        <p className="muted">This page doesn't exist or isn't public.</p>
        <Link to="/" className="btn wide">Go to Racky</Link>
      </div>
    </div>
  );
}

/** Public guide pages in tree order (parents before their sub-pages), with their depth. */
function nested(notes: Note[]) {
  const ids = new Set(notes.map((n) => n.id));
  const kids = new Map<string | null, Note[]>();
  for (const n of notes) {
    const p = n.parentId && ids.has(n.parentId) ? n.parentId : null;
    kids.set(p, [...(kids.get(p) ?? []), n]);
  }
  const out: { n: Note; depth: number }[] = [];
  const walk = (p: string | null, depth: number) => { for (const n of kids.get(p) ?? []) { out.push({ n, depth }); if (depth < 20) walk(n.id, depth + 1); } };
  walk(null, 0);
  return out;
}
