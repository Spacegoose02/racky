import { useEffect, useState } from "react";
import { api, timeAgo, type Source, canWrite } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** Settings: repo doc sources (GitHub / Forgejo) and the Raccboard connection. */
export function Integrations() {
  return (
    <>
      <RepoSources />
      <RaccboardConnect />
    </>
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
      <h2><Icon name="book" /> Docs from GitHub and Forgejo</h2>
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
