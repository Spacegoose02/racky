import { useCallback, useEffect, useState } from "react";
import { api, type OneNoteBook, type OneNoteStatus, canWrite } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** Settings card: sign in with Microsoft and import OneNote notebooks, sections and pages. */
export function OneNoteImport() {
  const { me, notebooks, toast, refresh } = useStore();
  const [st, setSt] = useState<OneNoteStatus | null>(null);
  const [code, setCode] = useState<{ userCode: string; verificationUri: string; interval: number } | null>(null);
  const [books, setBooks] = useState<OneNoteBook[] | null>(null);
  const [loadingBooks, setLoadingBooks] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState("");
  const [tagSections, setTagSections] = useState(true);
  const writable = notebooks.filter((n) => canWrite(n.role));

  const load = useCallback(() => api.onenote().then(setSt).catch((e) => toast((e as Error).message)), [toast]);
  useEffect(() => { load(); }, [load]);

  // Waiting for the person to enter the code at Microsoft.
  useEffect(() => {
    if (!code) return;
    const t = setInterval(async () => {
      try {
        const r = await api.onenotePoll();
        if (r.status === "pending") return;
        setCode(null);
        if (r.status === "connected") { toast(`Signed in to Microsoft${r.account ? ` as ${r.account}` : ""}`); load(); }
        else toast(r.status === "declined" ? "Microsoft sign-in was declined" : "The code expired. Try again.");
      } catch (e) { setCode(null); toast((e as Error).message); }
    }, Math.max(code.interval, 3) * 1000);
    return () => clearInterval(t);
  }, [code, load, toast]);

  // Progress while an import runs.
  const running = st?.job?.state === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(async () => {
      const s = await api.onenote().catch(() => null);
      if (!s) return;
      setSt(s);
      if (s.job?.state !== "running") { refresh(); dispatchEvent(new Event("racky:synced")); }
    }, 2000);
    return () => clearInterval(t);
  }, [running, refresh]);

  const loadBooks = useCallback(async () => {
    setLoadingBooks(true);
    try { setBooks(await api.onenoteNotebooks()); } catch (e) { toast((e as Error).message); } finally { setLoadingBooks(false); }
  }, [toast]);
  useEffect(() => { if (st?.connected && !books && !loadingBooks) loadBooks(); }, [st?.connected, books, loadingBooks, loadBooks]);

  if (!st) return null;

  const signIn = async () => {
    try { setCode(await api.onenoteSignIn()); } catch (e) { toast((e as Error).message); }
  };
  const toggle = (ids: string[], on: boolean) => setPicked((p) => { const n = new Set(p); ids.forEach((i) => (on ? n.add(i) : n.delete(i))); return n; });
  const start = async () => {
    const sections = (books ?? []).flatMap((b) => b.sections.filter((s) => picked.has(s.id)).map((s) => ({ id: s.id, name: s.name, group: s.group, notebookId: b.id, notebookName: b.name })));
    try {
      const job = await api.onenoteImport({ sections, targetNotebookId: target || undefined, tagSections });
      setSt({ ...st, job });
    } catch (e) { toast((e as Error).message); }
  };
  const job = st.job;

  return (
    <section className="card pad" id="onenote">
      <h2><Icon name="download" /> Import from OneNote</h2>
      {!st.configured ? (
        <p className="muted">
          {me?.isAdmin ? "Add a Microsoft app id under Server settings below to turn this on." : "An admin needs to turn this on in Settings first."}
        </p>
      ) : !st.connected ? (
        <>
          <p className="muted">Sign in with the Microsoft account that has your notebooks. Racky only gets read access to OneNote.</p>
          {code ? (
            <div className="device-code">
              <p>Go to <a href={code.verificationUri} target="_blank" rel="noreferrer">{code.verificationUri.replace(/^https:\/\//, "")}</a> and enter this code:</p>
              <div className="row">
                <code className="big-code">{code.userCode}</code>
                <button className="btn" onClick={() => { navigator.clipboard.writeText(code.userCode); toast("Code copied"); }}>Copy</button>
              </div>
              <p className="muted small">Waiting for you to approve… This page updates by itself.</p>
            </div>
          ) : (
            <button className="btn primary" onClick={signIn}>Sign in with Microsoft</button>
          )}
        </>
      ) : (
        <>
          <p className="muted small">
            Signed in{st.account ? ` as ${st.account}` : ""}.{" "}
            <button className="link-btn" onClick={async () => { await api.onenoteDisconnect(); setBooks(null); setPicked(new Set()); load(); }}>Disconnect</button>
          </p>

          {job && (
            <div className={`import-job ${job.state}`}>
              <b>{job.state === "running" ? "Importing…" : job.state === "done" ? "Import finished" : "Import stopped"}</b>
              <span className="muted small">
                {" "}{job.sectionsDone}/{job.sections} sections · {job.created} new · {job.updated} updated · {job.skipped} unchanged · {job.attachments} files{job.failed ? ` · ${job.failed} failed` : ""}
              </span>
              {job.current && <div className="muted small">{job.current}</div>}
              {job.state === "running" && <progress max={Math.max(job.pages, 1)} value={job.created + job.updated + job.skipped + job.failed} />}
              {job.errors.length > 0 && <ul className="small">{job.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
            </div>
          )}

          {!books ? (
            <p className="muted">{loadingBooks ? "Loading your notebooks…" : <button className="btn" onClick={loadBooks}>Load notebooks</button>}</p>
          ) : books.length === 0 ? (
            <p className="muted">No OneNote notebooks found on this account.</p>
          ) : (
            <>
              <div className="onenote-tree">
                {books.map((b) => {
                  const ids = b.sections.map((s) => s.id);
                  const all = ids.every((i) => picked.has(i));
                  return (
                    <div key={b.id} className="onenote-book">
                      <label className="check">
                        <input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = !all && ids.some((i) => picked.has(i)); }} onChange={(e) => toggle(ids, e.target.checked)} />
                        <b>{b.name}</b> <span className="muted small">{b.sections.length} section{b.sections.length === 1 ? "" : "s"}{b.imported ? " · imported before" : ""}</span>
                      </label>
                      <div className="onenote-sections">
                        {b.sections.map((s) => (
                          <label key={s.id} className="check">
                            <input type="checkbox" checked={picked.has(s.id)} onChange={(e) => toggle([s.id], e.target.checked)} />
                            {s.group && <span className="muted">{s.group} › </span>}{s.name}
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="row">
                <label className="grow">Put pages in
                  <select value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="">A Racky notebook for each OneNote notebook</option>
                    {writable.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
                  </select>
                </label>
              </div>
              <label className="check"><input type="checkbox" checked={tagSections} onChange={(e) => setTagSections(e.target.checked)} /> Tag each page with its section name</label>
              <div className="row">
                <button className="btn primary" disabled={!picked.size || running} onClick={start}>Import {picked.size || ""} section{picked.size === 1 ? "" : "s"}</button>
                <button className="link-btn small" onClick={loadBooks}>Refresh list</button>
              </div>
              <p className="muted small">Importing again updates pages that changed in OneNote (the previous text stays in history) and skips the rest. Large notebooks take a while because Microsoft limits how fast pages can be read.</p>
            </>
          )}
        </>
      )}
    </section>
  );
}

/** Admin card: server-wide settings that can be changed without restarting. */
export function ServerSettings() {
  const { toast } = useStore();
  const [s, setS] = useState<{ onenoteClientId: string; onenoteClientIdFromEnv: boolean } | null>(null);
  const [id, setId] = useState("");
  useEffect(() => { api.adminSettings().then((r) => { setS(r); setId(r.onenoteClientId); }).catch(() => {}); }, []);
  if (!s) return null;
  const save = async () => {
    try { const r = await api.saveAdminSettings({ onenoteClientId: id.trim() }); setS(r); toast("Saved"); } catch (e) { toast((e as Error).message); }
  };
  return (
    <section className="card pad">
      <h2><Icon name="gear" /> Server settings</h2>
      <label className="stack">Microsoft app id for OneNote import
        <div className="row">
          <input placeholder={s.onenoteClientIdFromEnv ? "Set with RACKY_ONENOTE_CLIENT_ID" : "00000000-0000-0000-0000-000000000000"} value={id} onChange={(e) => setId(e.target.value)} />
          <button className="btn primary" onClick={save} disabled={id.trim() === s.onenoteClientId}>Save</button>
        </div>
      </label>
      <p className="muted small">
        A free app registration in the Microsoft Entra admin center: any account type including personal accounts, "Allow public client flows" on, and the
        delegated Notes.Read permission. Steps are in <a href="https://git.sgiu.net/underwood02/racky/src/branch/main/docs/onenote.md" target="_blank" rel="noreferrer">docs/onenote.md</a>.
      </p>
    </section>
  );
}
