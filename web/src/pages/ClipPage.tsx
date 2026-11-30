import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, canWrite, type Note } from "../api";
import { useStore } from "../store";

type Mode = "page" | "selection" | "bookmark";
interface FromPage { html?: string; selection?: string; selectionText?: string }

/**
 * The bookmarklet's window: /clip?url=&title=. The page that opened it sends its HTML (and any
 * selection) with postMessage once this window says it is ready, so nothing big goes in the URL.
 * Also works on its own (e.g. a phone share or a typed link): then it saves a bookmark.
 */
export function ClipPage() {
  const { notebooks, toast } = useStore();
  const [params] = useSearchParams();
  const url = params.get("url") ?? "";
  const [title, setTitle] = useState(params.get("title") ?? "");
  const [page, setPage] = useState<FromPage | null>(null);
  const [mode, setMode] = useState<Mode>((params.get("mode") as Mode) || "bookmark");
  const [comment, setComment] = useState(params.get("text") ?? "");
  const [tags, setTags] = useState("");
  const [nb, setNb] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Note | null>(null);
  const writable = useMemo(() => notebooks.filter((n) => canWrite(n.role) && !n.encryption), [notebooks]);

  useEffect(() => {
    api.capture().then((c) => setNb((cur) => cur || c.notebookId || "")).catch(() => {});
  }, []);

  useEffect(() => {
    const opener = window.opener as Window | null;
    if (!opener) return;
    const on = (e: MessageEvent) => {
      if (e.source !== opener || !e.data || typeof e.data !== "object") return;
      const d = e.data as FromPage;
      setPage(d);
      setMode(d.selection ? "selection" : "page");
    };
    addEventListener("message", on);
    opener.postMessage("racky-clip-ready", "*");
    return () => removeEventListener("message", on);
  }, []);

  const save = async () => {
    if (!url) return;
    setSaving(true);
    try {
      const n = await api.clip({
        url, title: title.trim() || undefined, mode,
        html: mode === "page" ? page?.html : mode === "selection" ? page?.selection : undefined,
        text: mode === "selection" && !page?.selection ? page?.selectionText : undefined,
        comment: comment.trim() || undefined,
        notebookId: nb || undefined,
        tags: tags.split(/[\s,]+/).map((t) => t.replace(/^#/, "")).filter(Boolean),
      });
      setSaved(n);
      if (window.opener) setTimeout(() => window.close(), 1200);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!url)
    return (
      <div className="page narrow"><div className="card pad">
        <h1>Clip to Racky</h1>
        <p className="muted">Use the bookmarklet or the browser extension from <Link to="/settings#capture">Settings &gt; Capture</Link> on any page.</p>
      </div></div>
    );

  if (saved)
    return (
      <div className="page narrow clip-page"><div className="card pad">
        <h2>Saved ✓</h2>
        <p><Link to={`/n/${saved.id}`}>{saved.title}</Link></p>
      </div></div>
    );

  return (
    <div className="page narrow clip-page">
      <div className="card pad">
        <h2>Clip to Racky</h2>
        <p className="muted small clip-url">{url}</p>
        <label>Title<br /><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Page title" /></label>
        <div className="seg clip-modes">
          {(["page", "selection", "bookmark"] as Mode[]).map((m) => (
            <button key={m} className={mode === m ? "on" : ""} disabled={(m === "page" && !page?.html) || (m === "selection" && !page?.selection && !page?.selectionText)} onClick={() => setMode(m)}>
              {{ page: "Whole page", selection: "Selection", bookmark: "Link only" }[m]}
            </button>
          ))}
        </div>
        <label>Note<br /><textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Why you saved it (optional)" /></label>
        <div className="row">
          <label className="grow">Notebook<br />
            <select value={nb} onChange={(e) => setNb(e.target.value)}>
              <option value="">Inbox</option>
              {writable.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
            </select>
          </label>
          <label className="grow">Tags<br /><input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="read-later, recipes" /></label>
        </div>
        <div className="row end">
          {window.opener && <button className="btn" onClick={() => window.close()}>Cancel</button>}
          <button className="btn primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}
