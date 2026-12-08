import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError, setShareToken, timeAgo, type Note, type SharedView } from "../api";
import { Markdown } from "../components/Markdown";
import { headings } from "../util";
import { slugify } from "../wikilinks";

/** A note or notebook opened through a share link: /s/<token> and /s/<token>/<page>. Read-only, no account. */
export function SharePage() {
  const { token = "", note } = useParams();
  const [view, setView] = useState<SharedView | null>(null);
  const [page, setPage] = useState<Note | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    setShareToken(token);
    api.openShare(token).then(setView).catch((e) => setError(e instanceof ApiError && e.status === 410 ? "expired" : "missing"));
    return () => setShareToken(null);
  }, [token]);

  const first = view?.kind === "notebook" ? view.notes[0] : undefined;
  useEffect(() => {
    setMenu(false);
    if (!view) return;
    if (view.kind === "note") { setPage(view.note); return; }
    const ref = note ?? first?.slug;
    setPage(null);
    if (ref) api.openShareNote(token, ref).then((r) => setPage(r.note)).catch(() => setError("missing"));
  }, [view, note, token, first?.slug]);

  useEffect(() => {
    document.title = page?.title ?? view?.notebook.title ?? "Shared with you";
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, [page, view]);

  if (error) {
    return (
      <div className="signin">
        <div className="card pad">
          <img src="/racky.png" alt="" className="signin-logo" />
          <h1>{error === "expired" ? "This link has expired" : "Link not found"}</h1>
          <p className="muted">{error === "expired" ? "Ask the person who shared it for a new one." : "It may have been revoked, or the address is incomplete."}</p>
        </div>
      </div>
    );
  }
  const base = `/s/${token}`;
  const toc = page ? headings(page.content ?? "") : [];
  const exp = view?.link.expiresAt;
  return (
    <div className={`docs ${menu ? "menu-open" : ""} ${view?.kind === "note" ? "docs-single" : ""}`}>
      <header className="docs-top">
        {view?.kind === "notebook" && <button className="icon-btn docs-menu" onClick={() => setMenu(!menu)} aria-label="Pages">☰</button>}
        <span className="brand"><img src="/racky.png" alt="" /> {view?.notebook.title ?? "Racky"}</span>
        <span className="grow" />
        <span className="chip small">Shared with you{exp ? ` · until ${new Date(exp).toLocaleDateString()}` : ""}</span>
      </header>
      {view?.kind === "notebook" && (
        <aside className="docs-nav">
          {view.notebook.description && <p className="muted small">{view.notebook.description}</p>}
          <nav>
            {view.notes.map((n) => (
              <Link key={n.id} to={`${base}/${n.slug}`} className={`side-link ${page?.id === n.id ? "active" : ""}`}>{n.title}</Link>
            ))}
          </nav>
        </aside>
      )}
      <main className="docs-main">
        {page ? (
          <article>
            <Markdown wikiHref={(t) => {
              const low = t.toLowerCase();
              const hit = view?.kind === "notebook" ? view.notes.find((n) => n.title.toLowerCase() === low || n.slug === slugify(low)) : undefined;
              return hit ? `${base}/${hit.slug}` : "#";
            }} tagHref={() => null}>{page.content ?? ""}</Markdown>
            <p className="muted small docs-updated">Updated {timeAgo(page.updatedAt)}</p>
          </article>
        ) : view?.kind === "notebook" && !view.notes.length ? (
          <p className="muted">Nothing here yet.</p>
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
