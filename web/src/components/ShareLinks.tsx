import { useEffect, useState } from "react";
import { api, serverOrigin, timeAgo, type AuditEntry, type ShareLink } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

const EXPIRY = [
  { v: 1, label: "1 day" },
  { v: 7, label: "7 days" },
  { v: 30, label: "30 days" },
  { v: 0, label: "Never" },
];

/** Secret read-only links to a note or a whole notebook, for people without an account. */
export function ShareLinks({ noteId, notebookId }: { noteId?: string; notebookId?: string }) {
  const { toast } = useStore();
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [days, setDays] = useState(7);
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<{ id: string; url: string } | null>(null);
  const [showOld, setShowOld] = useState(false);
  useEffect(() => { api.shareLinks({ noteId, notebookId }).then(setLinks).catch(() => {}); }, [noteId, notebookId]);

  const make = async () => {
    try {
      const l = await api.createShareLink({ noteId, notebookId, label: label.trim() || undefined, expiresInDays: days || null });
      const url = `${serverOrigin()}/s/${l.token}`;
      setFresh({ id: l.id, url });
      setLinks((ls) => [l, ...ls]);
      setLabel("");
      navigator.clipboard?.writeText(url).then(() => toast("Link copied"), () => {});
    } catch (e) { toast((e as Error).message); }
  };
  const revoke = async (l: ShareLink) => {
    try {
      const r = await api.revokeShareLink(l.id);
      setLinks((ls) => ls.map((x) => (x.id === l.id ? r : x)));
      if (fresh?.id === l.id) setFresh(null);
    } catch (e) { toast((e as Error).message); }
  };
  const active = links.filter((l) => l.active);
  const old = links.filter((l) => !l.active);

  return (
    <div className="share-links">
      <span className="muted small">Anyone with a link can read {noteId ? "this note" : "this notebook's pages (not private ones)"} without an account. They can't edit or comment.</span>
      <div className="row">
        <input value={label} placeholder="Who it's for (optional)" maxLength={100} onChange={(e) => setLabel(e.target.value)} />
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Expires after">
          {EXPIRY.map((x) => <option key={x.v} value={x.v}>{x.v ? `Expires in ${x.label}` : "Never expires"}</option>)}
        </select>
        <button className="btn small" onClick={make}><Icon name="link" size={14} /> Create link</button>
      </div>
      {fresh && (
        <div className="share-fresh">
          <input readOnly value={fresh.url} onFocus={(e) => e.target.select()} />
          <button className="btn small" onClick={() => navigator.clipboard?.writeText(fresh.url).then(() => toast("Link copied"))}>Copy</button>
          <span className="muted small">Shown once. Copy it now.</span>
        </div>
      )}
      {active.map((l) => <LinkRow key={l.id} l={l} onRevoke={() => revoke(l)} />)}
      {old.length > 0 && (
        <button className="linkish small" onClick={() => setShowOld(!showOld)}>{showOld ? "Hide" : "Show"} {old.length} expired or revoked</button>
      )}
      {showOld && old.map((l) => <LinkRow key={l.id} l={l} />)}
    </div>
  );
}

function LinkRow({ l, onRevoke }: { l: ShareLink; onRevoke?: () => void }) {
  const state = l.revokedAt ? "revoked" : !l.active ? "expired" : l.expiresAt ? `expires ${until(l.expiresAt)}` : "never expires";
  return (
    <div className={`row small share-link ${l.active ? "" : "off"}`}>
      <Icon name="link" size={13} />
      <b className="ellipsis">{l.label || "Link"}</b>
      <span className="muted">{state} · opened {l.uses}×{l.lastUsedAt ? `, last ${timeAgo(l.lastUsedAt)}` : ""}</span>
      <span className="grow" />
      {onRevoke && <button className="btn small" onClick={onRevoke}>Revoke</button>}
    </div>
  );
}

function until(iso: string) {
  const ms = new Date(iso).getTime() - Date.now();
  const h = Math.round(ms / 3600_000);
  if (h < 1) return "within the hour";
  if (h < 48) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}

// ---- Activity (audit log) ----

const LABELS: Record<string, string> = {
  "note.create": "created", "note.update": "edited", "note.delete": "moved to trash", "note.untrash": "restored",
  "note.history.restore": "restored an old version of", "note.attachment": "attached a file to", "note.prop.update": "changed properties of",
  "note.comment": "commented on", "comment.update": "edited a comment", "comment.delete": "deleted a comment",
  "note.share.set": "shared", "note.share.delete": "stopped sharing",
  "notebook.create": "created the notebook", "notebook.update": "changed the notebook settings", "notebook.delete": "deleted the notebook", "notebook.restore": "restored the notebook",
  "notebook.member.set": "changed who has access", "notebook.member.delete": "removed someone from the notebook",
  "notebook.import": "imported into the notebook", "notebook.version": "published a site version", "notebook.site.update": "changed the doc site",
  "notebook.view": "added a view", "view.update": "changed a view", "view.delete": "deleted a view", "notebook.prop.set": "changed the properties",
  "share-link.create": "created a share link", "share-link.delete": "revoked a share link",
  "signin": "signed in", "signin.app": "signed in from an app", "signin.failed": "failed to sign in as",
  "admin.backup": "made a backup", "admin.backup.restore": "restored a backup",
  "token.create": "created an API token", "token.delete": "revoked an API token",
};
export function describeAction(e: AuditEntry) {
  if (LABELS[e.action]) return LABELS[e.action];
  if (e.action.startsWith("mcp.")) return `via AI agent: ${e.action.slice(4).replace(/_/g, " ")}`;
  return e.action.replace(/[._-]/g, " ");
}

export function ActivityList({ load }: { load: (before?: number) => Promise<{ entries: AuditEntry[]; nextBefore: number | null }> }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  useEffect(() => { load().then((r) => { setEntries(r.entries); setNext(r.nextBefore); }).catch(() => setEntries([])); }, [load]);
  if (!entries) return <p className="muted small">Loading…</p>;
  if (!entries.length) return <p className="muted small">Nothing yet.</p>;
  return (
    <div className="activity">
      {entries.map((e) => (
        <div key={e.id} className="activity-row small">
          <span className="muted activity-when" title={new Date(e.at).toLocaleString()}>{timeAgo(e.at)}</span>
          <span>
            <b>{e.actorName ?? "Someone"}</b> {describeAction(e)}
            {e.summary && <> <i>{e.summary}</i></>}
            {e.count > 1 && <span className="muted"> ({e.count} saves)</span>}
            {e.via && e.via !== "session" && e.via !== "proxy" && <span className="muted"> · {e.via === "token" ? "API token" : e.via}</span>}
            {e.ip && <span className="muted"> · {e.ip}</span>}
          </span>
        </div>
      ))}
      {next && entries.length >= 100 && (
        <button className="btn small" onClick={() => load(next).then((r) => { setEntries([...entries, ...r.entries]); setNext(r.nextBefore); })}>Older</button>
      )}
    </div>
  );
}
