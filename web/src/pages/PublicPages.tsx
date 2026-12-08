import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, timeAgo, type Note, type PublicSite, type Site } from "../api";
import { applyTheme } from "../theme";
import { Markdown } from "../components/Markdown";
import { headings, siteDomainSlug } from "../util";
import { withTitleHeading } from "../props";
import { slugify } from "../wikilinks";
import { useStore } from "../store";
import { Landing, isLanding } from "../components/Landing";

export { siteDomainSlug } from "../util";

/**
 * Public documentation layout, e.g. notes.sgiu.net/bingebandit/install, or /bingebandit/v/1.0/install
 * for a frozen version. Left: the notebook's pages. Middle: the guide. Right: "On this page" contents.
 */
export function PublicPage() {
  const params = useParams();
  const nb = siteDomainSlug() ?? params.nb ?? "";
  const { note, label } = params;
  const base = siteDomainSlug() ? "" : `/${nb}`;
  const root = `${base}${label ? `/v/${label}` : ""}`;
  const { status } = useStore();
  const nav = useNavigate();
  const loc = useLocation();
  // undefined = loading, null = not public
  const [book, setBook] = useState<PublicSite | null | undefined>(undefined);
  const [page, setPage] = useState<Note | null>(null);
  const [missing, setMissing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [lone, setLone] = useState<Site | null>(null);

  useEffect(() => {
    setMissing(false);
    setBook(undefined);
    api.publicNotebook(nb, label).then(setBook).catch(() => setBook(null));
  }, [nb, label]);

  useEffect(() => {
    setPage(null);
    setMenu(false);
    if (note) {
      api.publicNote(nb, note, label).then((r) => { setPage(r.note); setLone(r.site ?? null); }).catch(() => setMissing(true));
    }
  }, [nb, note, label]);

  // A notebook page with no note picked shows the site's home page, else its first pinned guide.
  const landing = !note && book ? (book.notes.find((n) => n.id === book.site.homeNoteId) ?? book.notes[0]) : null;
  useEffect(() => {
    if (landing && !note) api.publicNote(nb, landing.slug, label).then((r) => setPage(r.note)).catch(() => {});
  }, [landing, nb, note, label]);

  const site = book?.site ?? lone;
  const siteTitle = site?.title || book?.notebook.title || "Racky";

  // The site can pick its own look; it is the visitor's own theme again when they leave.
  useEffect(() => {
    if (!site || site.theme === "visitor") return;
    document.documentElement.setAttribute("data-theme", site.theme);
    return () => applyTheme();
  }, [site?.theme]);

  useEffect(() => {
    const t = page?.title;
    document.title = t && t !== siteTitle ? `${t} · ${siteTitle}` : siteTitle;
  }, [page, siteTitle]);

  useEffect(() => {
    if (page && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [page]);

  if (missing || (!note && book === null)) return <NotFound />;
  const showLanding = !!page && !!book && page.id === landing?.id && isLanding(page.content);
  const toc = page && !showLanding ? headings(page.content ?? "") : [];
  const wikiHref = (t: string) => {
    const low = t.toLowerCase().replace(/^[^/]+\//, "");
    const hit = book?.notes.find((n) => n.title.toLowerCase() === low || n.slug === slugify(low));
    return `${root}/${hit ? hit.slug : slugify(low)}`;
  };
  // #tags search this site (the signed-in tag view means nothing to visitors).
  const tagHref = (tag: string) => `${loc.pathname}?q=${encodeURIComponent("#" + tag)}`;
  const versions = book?.versions ?? [];
  const pickVersion = (v: string) => {
    const here = page?.slug && page.id !== landing?.id ? `/${page.slug}` : "";
    nav(`${base}${v ? `/v/${v}` : ""}${here}`);
  };

  return (
    <div className={`docs ${menu ? "menu-open" : ""} ${showLanding ? "docs-landing" : ""}`}>
      <header className="docs-top">
        <button className="icon-btn docs-menu" onClick={() => setMenu(!menu)} aria-label="Pages">☰</button>
        <Link to={root || "/"} className="brand">
          {site?.logo ? <span className="docs-logo">{site.logo}</span> : <img src="/racky.png" alt="" />} {siteTitle}
        </Link>
        {versions.length > 0 && (
          <select className="docs-version" aria-label="Version" value={label ?? ""} onChange={(e) => pickVersion(e.target.value)}>
            <option value="">Latest</option>
            {versions.map((v) => <option key={v.label} value={v.label}>{v.label}</option>)}
          </select>
        )}
        <span className="grow" />
        {book && <SiteSearch nb={nb} version={label} root={root} />}
        {status === "ready" && !siteDomainSlug() && <Link to="/" className="btn small">Open Racky</Link>}
      </header>
      <aside className="docs-nav">
        {book?.notebook.description && <p className="muted small">{book.notebook.description}</p>}
        <nav>
          {/* A top-level page with pages under it is a section: a small heading with its pages below. */}
          {book && nested(book.notes).map(({ n, depth, section }) => (
            <Link key={n.id} to={`${root}/${n.slug}`} style={{ paddingLeft: 12 + Math.max(0, depth - 1) * 14 }}
              className={`side-link ${section ? "docs-section" : ""} ${(page?.slug ?? "") === n.slug || (!note && n.id === landing?.id) ? "active" : ""}`}>{n.title}</Link>
          ))}
        </nav>
      </aside>
      <main className="docs-main">
        {label && book?.version && (
          <div className="docs-old">
            You're reading <b>{label}</b>, published {timeAgo(book.version.createdAt)}.{" "}
            <Link to={`${base}${page && page.id !== landing?.id ? `/${page.slug}` : ""}` || "/"}>Go to the latest</Link>
            {book.version.notes && <div className="muted small">{book.version.notes}</div>}
          </div>
        )}
        {book?.preview && (
          <div className="docs-old">
            <b>Preview.</b> This notebook is private, so only people who can open it see this site.
            Make it public in the notebook's settings to share it.
          </div>
        )}
        {page && showLanding ? (
          <Landing page={page} notes={book!.notes} root={root} siteTitle={siteTitle} wikiHref={wikiHref} tagHref={tagHref} />
        ) : page ? (
          <article>
            <Markdown wikiHref={wikiHref} tagHref={tagHref}>{withTitleHeading(page.content ?? "", page.title)}</Markdown>
            <p className="muted small docs-updated">Updated {timeAgo(page.updatedAt)}</p>
          </article>
        ) : book && book.notes.length === 0 ? (
          <p className="muted">No public pages here yet.</p>
        ) : (
          <p className="muted">Loading…</p>
        )}
        {site?.footer && <footer className="docs-footer"><Markdown tagHref={tagHref}>{site.footer}</Markdown></footer>}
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

/** Search box for a public site. "/" focuses it, like most doc sites. */
function SiteSearch({ nb, version, root }: { nb: string; version?: string; root: string }) {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(() => params.get("q") ?? "");
  const [hits, setHits] = useState<{ slug: string; title: string; snippet: string }[] | null>(null);
  const [sel, setSel] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !t.isContentEditable) { e.preventDefault(); ref.current?.focus(); }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  // A #tag on a page links here with ?q=#tag: search for it.
  const asked = params.get("q");
  useEffect(() => {
    if (asked === null) return;
    setQ(asked);
    ref.current?.focus();
    setParams((p) => { p.delete("q"); return p; }, { replace: true });
  }, [asked, setParams]);
  useEffect(() => {
    if (!q.trim()) { setHits(null); return; }
    const t = setTimeout(() => api.publicSearch(nb, q, version).then((r) => { setHits(r.results); setSel(0); }).catch(() => setHits([])), 150);
    return () => clearTimeout(t);
  }, [q, nb, version]);
  const go = (slug: string) => { setQ(""); setHits(null); ref.current?.blur(); nav(`${root}/${slug}`); };
  return (
    <div className="docs-search">
      <input
        ref={ref}
        type="search"
        placeholder="Search  /"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (!hits?.length) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(hits.length - 1, s + 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
          if (e.key === "Enter") go(hits[sel]!.slug);
          if (e.key === "Escape") { setQ(""); setHits(null); }
        }}
        onBlur={() => setTimeout(() => setHits(null), 150)}
      />
      {hits && (
        <div className="docs-hits card">
          {hits.length === 0 && <div className="muted small pad">Nothing found</div>}
          {hits.map((h, i) => (
            <button key={h.slug} className={i === sel ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => go(h.slug)}>
              <b>{h.title}</b>
              <span className="muted small">{h.snippet}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Guides usually start with "# Title"; show it once, as the page heading. */

function NotFound() {
  return (
    <div className="signin">
      <div className="card pad">
        <img src="/racky.png" alt="" className="signin-logo" />
        <h1>Page not found</h1>
        <p className="muted">This page doesn't exist or isn't public.</p>
        <Link to="/" className="btn wide">{siteDomainSlug() ? "Go to the home page" : "Go to Racky"}</Link>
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
  const out: { n: Note; depth: number; section: boolean }[] = [];
  const walk = (p: string | null, depth: number) => {
    for (const n of kids.get(p) ?? []) {
      out.push({ n, depth, section: depth === 0 && (kids.get(n.id)?.length ?? 0) > 0 });
      if (depth < 20) walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
