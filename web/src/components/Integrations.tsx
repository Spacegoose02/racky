import { useEffect, useState } from "react";
import { api, timeAgo, type Source, type Watch, canWrite } from "../api";
import { Link } from "react-router-dom";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** Settings: repo doc sources (GitHub / Forgejo) and the Raccboard connection. */
export function Integrations() {
  return (
    <>
      <DocsSites />
      <RepoSources />
      <RaccboardConnect />
    </>
  );
}

/** Paste a repo link: Racky makes a notebook for it that works as a doc site. */
export function AddRepoSite({ compact, onAdded }: { compact?: boolean; onAdded?: () => void }) {
  const { toast, refresh } = useStore();
  const [url, setUrl] = useState("");
  const [pub, setPub] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!url.trim()) return;
    setBusy(true);
    try {
      const r = await api.addDocsSite({ url: url.trim(), visibility: pub ? "public" : "private", ...(token.trim() ? { token: token.trim() } : {}) });
      toast(`Added ${r.notebook.title}. Its pages are syncing now.`);
      setUrl(""); setToken("");
      refresh();
      onAdded?.();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className={`add-site ${compact ? "compact" : ""}`}>
      <input placeholder="https://github.com/owner/repo" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} aria-label="Repo address" />
      {!compact && <input type="password" placeholder="Token (only for a private repo)" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" aria-label="Token" />}
      <label className="check"><input type="checkbox" checked={pub} onChange={(e) => setPub(e.target.checked)} /> Public</label>
      <button className="btn primary" disabled={busy || !url.trim()} onClick={() => void add()}>{busy ? "Adding…" : "Add repo"}</button>
    </div>
  );
}

/** Settings: repos as doc sites, and accounts watched for new repos. */
function DocsSites() {
  const { toast, refresh } = useStore();
  const [watches, setWatches] = useState<Watch[]>([]);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [pub, setPub] = useState(false);
  const [existing, setExisting] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { api.watches().then(setWatches).catch(() => {}); }, []);

  const report = (added: { repo: string }[]) =>
    toast(added.length ? `Added ${added.length} repo${added.length === 1 ? "" : "s"}: ${added.slice(0, 4).map((a) => a.repo.split("/")[1]).join(", ")}${added.length > 4 ? "…" : ""}. They sync one by one over the next while.` : "No new repos.");
  const watch = async () => {
    if (!url.trim()) return;
    setBusy("new");
    try {
      const r = await api.addWatch({ url: url.trim(), visibility: pub ? "public" : "private", includeExisting: existing, ...(token.trim() ? { token: token.trim() } : {}) });
      setWatches((w) => [...w, r.watch]);
      setUrl(""); setToken("");
      report(r.added);
      refresh();
    } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };
  const check = async (id: string) => {
    setBusy(id);
    try {
      const r = await api.checkWatch(id);
      setWatches((w) => w.map((x) => (x.id === id ? r.watch : x)));
      report(r.added);
      refresh();
    } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };

  return (
    <section className="card pad" id="docs-sites">
      <h2><Icon name="globe" /> Docs sites from repos</h2>
      <p className="muted">
        Each repo gets its own notebook that works as a doc site: a landing page made from the README, the docs folder
        as pages and sections, and a daily sync. Sites start private. See them all on <Link to="/sites">Docs sites</Link>.
      </p>
      <h3>Add one repo</h3>
      <AddRepoSite />
      <h3>Watch an account</h3>
      <p className="muted small">
        Racky checks the account every few hours and adds a site for each new repo. Forks, mirrors and archived repos are
        skipped, and a repo whose notebook you delete isn't added again. GitHub allows 60 requests an hour without a token,
        which is about 15 repos an hour; add a token (no scopes needed) to go faster.
      </p>
      <ul className="source-list">
        {watches.map((w) => (
          <li key={w.id}>
            <div className="grow">
              <div><a href={w.url} target="_blank" rel="noreferrer">{w.url.replace(/^https?:\/\//, "")}</a> <span className="muted small">· new sites start {w.visibility}{w.hasToken ? " · token" : ""}</span></div>
              <div className="muted small">{w.repos} repos seen · {w.lastCheckAt ? `checked ${timeAgo(w.lastCheckAt)}` : "not checked yet"}{w.lastStatus && w.lastStatus !== "error" ? ` · ${w.lastStatus}` : ""}</div>
              {w.lastStatus === "error" && w.lastError && <div className="small error">{w.lastError}</div>}
            </div>
            <button className="btn small" disabled={!!busy} onClick={() => void check(w.id)}><Icon name="refresh" size={14} /> {busy === w.id ? "Checking…" : "Check now"}</button>
            <button className="icon-btn" title="Stop watching (keeps the notebooks)" onClick={async () => { if (confirm(`Stop watching ${w.account}? The notebooks stay.`)) { await api.deleteWatch(w.id); setWatches(watches.filter((x) => x.id !== w.id)); } }}><Icon name="x" size={14} /></button>
          </li>
        ))}
      </ul>
      <div className="add-site">
        <input placeholder="https://github.com/Spacegoose02" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Account address" />
        <input type="password" placeholder="Token (optional)" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" aria-label="Token" />
        <label className="check"><input type="checkbox" checked={existing} onChange={(e) => setExisting(e.target.checked)} /> Include repos already there</label>
        <label className="check"><input type="checkbox" checked={pub} onChange={(e) => setPub(e.target.checked)} /> Public</label>
        <button className="btn primary" disabled={!!busy || !url.trim()} onClick={() => void watch()}>{busy === "new" ? "Adding…" : "Watch"}</button>
      </div>
    </section>
  );
}

function RepoSources() {
  const { notebooks, toast, refresh } = useStore();
  const [sources, setSources] = useState<Source[]>([]);
  const [url, setUrl] = useState("");
  const [notebookId, setNotebookId] = useState("");
  const [paths, setPaths] = useState("README.md, docs/**");
  const [ref, setRef] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const writable = notebooks.filter((n) => canWrite(n.role));

  useEffect(() => { api.sources().then(setSources).catch(() => {}); }, []);
  useEffect(() => { if (!notebookId && writable[0]) setNotebookId(writable[0].id); }, [writable.length]);

  const sync = async (id: string) => {
    setBusy(id);
    try {
      const r = await api.syncSource(id);
      setSources((s) => s.map((x) => (x.id === id ? r.source : x)));
      toast(`Synced ${r.docs} docs: ${r.created} new, ${r.updated} updated, ${r.removed} removed`);
      refresh();
    } catch (e) {
      toast((e as Error).message);
      setSources(await api.sources());
    } finally { setBusy(null); }
  };

  const add = async () => {
    if (!url.trim() || !notebookId) return;
    setBusy("new");
    try {
      const s = await api.createSource({
        url: url.trim(), notebookId,
        paths: paths.split(",").map((p) => p.trim()).filter(Boolean),
        ...(ref.trim() ? { ref: ref.trim() } : {}),
        ...(token.trim() ? { token: token.trim() } : {}),
      });
      setSources((x) => [...x, s]);
      setUrl(""); setToken(""); setRef("");
      setBusy(null);
      await sync(s.id);
    } catch (e) { toast((e as Error).message); setBusy(null); }
  };

  const nbName = (id: string) => notebooks.find((n) => n.id === id)?.title ?? "?";
  return (
    <section className="card pad" id="integrations">
      <h2><Icon name="book" /> Repo docs into a notebook</h2>
      <p className="muted">Racky copies a repo's README and docs into a notebook and keeps them up to date (every 6 hours, or press Sync).
        Links between docs keep working, images come along, and the notebook can be public as a setup guide.</p>
      <ul className="source-list">
        {sources.map((s) => (
          <li key={s.id}>
            <div className="grow">
              <div><a href={s.url} target="_blank" rel="noreferrer">{s.repo}</a> <span className="muted small">→ {nbName(s.notebookId)}{s.ref ? ` · ${s.ref}` : ""}{s.hasToken ? " · private" : ""}</span></div>
              <div className="muted small">{s.paths.join(", ")} · {s.lastSyncAt ? `synced ${timeAgo(s.lastSyncAt)}` : "not synced yet"}</div>
              {s.lastStatus === "error" && s.lastError && <div className="small error">{s.lastError}</div>}
            </div>
            <button className="btn small" disabled={!!busy} onClick={() => sync(s.id)}><Icon name="refresh" size={14} /> {busy === s.id ? "Syncing…" : "Sync"}</button>
            <button className="icon-btn" title="Remove (keeps the notes)" onClick={async () => { if (confirm(`Stop syncing ${s.repo}? The notes stay.`)) { await api.deleteSource(s.id); setSources(sources.filter((x) => x.id !== s.id)); } }}><Icon name="x" size={14} /></button>
          </li>
        ))}
      </ul>
      <div className="form-grid">
        <label className="full">Repository address<input placeholder="https://git.sgiu.net/underwood02/bingebandit" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
        <label>Into notebook
          <select value={notebookId} onChange={(e) => setNotebookId(e.target.value)}>{writable.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}</select>
        </label>
        <label>Branch<input placeholder="default branch" value={ref} onChange={(e) => setRef(e.target.value)} /></label>
        <label>Files<input value={paths} onChange={(e) => setPaths(e.target.value)} /></label>
        <label>Access token (private repos)<input type="password" autoComplete="off" placeholder="optional" value={token} onChange={(e) => setToken(e.target.value)} /></label>
      </div>
      <div className="row" style={{ marginTop: 8 }}><span className="grow" /><button className="btn primary" disabled={!url.trim() || !notebookId || !!busy} onClick={add}>{busy === "new" ? "Adding…" : "Add and sync"}</button></div>
    </section>
  );
}

function RaccboardConnect() {
  const { toast } = useStore();
  const [state, setState] = useState<{ connected: boolean; url?: string } | null>(null);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { api.raccboard().then(setState).catch(() => setState({ connected: false })); }, []);

  const connect = async () => {
    setBusy(true);
    try {
      const r = await api.connectRaccboard(url.trim(), token.trim());
      setState(r); setToken("");
      toast(`Connected to Raccboard (${r.boards} boards)`);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <section className="card pad">
      <h2><Icon name="board" /> Raccboard</h2>
      <p className="muted">Link notes to Raccboard cards. A linked card gets a link back to the note, and the note shows the card's list, due date and checklist.
        You can also make a new card from a note.</p>
      {state?.connected ? (
        <div className="row">
          <span>Connected to <a href={state.url} target="_blank" rel="noreferrer">{state.url}</a></span>
          <span className="grow" />
          <button className="btn small danger" onClick={async () => { await api.disconnectRaccboard(); setState({ connected: false }); }}>Disconnect</button>
        </div>
      ) : (
        <>
          <div className="form-grid">
            <label>Raccboard address<input placeholder="https://board.sgiu.net" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
            <label>API token<input type="password" autoComplete="off" placeholder="rb_…" value={token} onChange={(e) => setToken(e.target.value)} /></label>
          </div>
          <p className="muted small">Make a token in Raccboard under Settings, API tokens.</p>
          <div className="row"><span className="grow" /><button className="btn primary" disabled={busy || !url.trim() || !token.trim()} onClick={connect}>Connect</button></div>
        </>
      )}
    </section>
  );
}
