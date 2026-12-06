import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, timeAgo, type DocsSite } from "../api";
import { useStore } from "../store";
import { Icon } from "../components/Icon";
import { Markdown } from "../components/Markdown";
import { AddRepoSite } from "../components/Integrations";

/**
 * Docs sites: every notebook that works as a documentation site (usually one per repo),
 * beside the rest of Racky's notebooks. Each card opens the site; the notebook itself is a click away.
 */
export function SitesPage() {
  const { toast, refresh } = useStore();
  const [sites, setSites] = useState<DocsSite[] | null>(null);
  const load = () => api.docsSites().then(setSites).catch((e) => { toast((e as Error).message); setSites([]); });
  useEffect(() => { void load(); }, []);
  // A new repo syncs in the background; look again shortly so its card fills in.
  useEffect(() => {
    if (!sites?.some((s) => !s.sync?.at)) return;
    const t = setTimeout(() => void load(), 4000);
    return () => clearTimeout(t);
  }, [sites]);

  return (
    <div className="page sites-page">
      <div className="page-head"><h1>Docs sites</h1></div>
      <p className="muted">
        Notebooks that work as documentation sites, one per repo. They sync from the repo every day.
        A site stays private until you make its notebook public.
      </p>
      <AddRepoSite compact onAdded={() => { void load(); refresh(); }} />
      {sites === null ? <p className="muted">Loading…</p> : sites.length === 0 ? (
        <div className="empty">
          <img src="/racky.png" alt="" />
          <p>No docs sites yet. Paste a repo link above, or watch your GitHub or Forgejo account in Settings.</p>
        </div>
      ) : (
        <div className="site-cards">
          {sites.map((s) => (
            <article key={s.notebook.id} className="card site-card">
              <a href={`/${s.notebook.slug}`} className="site-card-art" target="_blank" rel="noreferrer" aria-label={`Open ${s.title}`}>
                {s.image ? <Markdown>{`![](${s.image})`}</Markdown> : <span className="site-card-logo">{s.logo ?? "📘"}</span>}
              </a>
              <div className="site-card-body">
                <h3><a href={`/${s.notebook.slug}`} target="_blank" rel="noreferrer">{s.title}</a></h3>
                {s.tagline && <p className="muted small">{s.tagline}</p>}
                <div className="site-card-meta">
                  {s.version && <span className="chip small">{s.version}</span>}
                  <span className="chip small" title={s.notebook.visibility === "public" ? "Anyone with the link can read it" : "Only people who can open the notebook"}>
                    <Icon name={s.notebook.visibility === "public" ? "globe" : "lock"} size={12} /> {s.notebook.visibility === "public" ? "Public" : "Private"}
                  </span>
                  <Link to={`/nb/${s.notebook.slug}`} className="small">Notebook</Link>
                  {s.repo && <a href={s.repo} className="small" target="_blank" rel="noreferrer">Repo</a>}
                  <span className="grow" />
                  <span className={`small ${s.sync?.error ? "danger" : "muted"}`} title={s.sync?.error ?? undefined}>
                    {!s.sync ? "" : s.sync.error ? "Sync failed" : s.sync.at ? `Synced ${timeAgo(s.sync.at)}` : "Syncing…"}
                  </span>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
