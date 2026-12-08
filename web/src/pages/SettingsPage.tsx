import { useCallback, useEffect, useState } from "react";
import { api, auth, formatBytes, installedPwa, offlineChoice, offlineEnabled, serverOrigin, signOutDevice, timeAgo, type Backup, type Prefs, type Template, type Token, canWrite } from "../api";
import { ActivityList } from "../components/ShareLinks";
import { useStore } from "../store";
import { Icon } from "../components/Icon";
import { Integrations } from "../components/Integrations";
import { CaptureSettings } from "../components/Capture";
import { AiSettings, DemoContent } from "../components/AiSettings";
import { UserAdmin, YourAccount } from "../components/Accounts";
import { OneNoteImport, ServerSettings } from "../components/OneNoteImport";
import { THEMES, getTheme, setTheme, type ThemeId } from "../theme";
import { isApp } from "../platform";
import { clearOffline } from "../offline";

export function SettingsPage() {
  const { me, via, toast } = useStore();
  const [tokens, setTokens] = useState<Token[]>([]);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "write">("write");
  const [created, setCreated] = useState<Token | null>(null);

  useEffect(() => { api.tokens().then(setTokens); }, []);

  const create = async () => {
    if (!name.trim()) return;
    try {
      const t = await api.createToken(name.trim(), scope);
      setCreated(t);
      setName("");
      setTokens(await api.tokens());
    } catch (e) { toast((e as Error).message); }
  };

  const origin = serverOrigin();
  return (
    <div className="page narrow">
      <div className="page-head"><h1>Settings</h1></div>

      <section className="card pad">
        <h2>Account</h2>
        <p>{me?.displayName || me?.username} {me?.email && <span className="muted">· {me.email}</span>} {me?.isAdmin && <span className="chip small">admin</span>}</p>
        {via === "session" && (
          <p className="muted small">Signed in with your Racky password. <button className="link-btn" onClick={async () => { await signOutDevice(); location.reload(); }}>Sign out</button></p>
        )}
        {auth.token && (
          <p className="muted small">Signed in with an API token on this device. <button className="link-btn" onClick={async () => { await signOutDevice(); location.reload(); }}>Sign out</button></p>
        )}
      </section>

      <Appearance />
      {!isApp && <ThisDevice />}
      <DailySettings />

      <YourAccount />
      {me?.isAdmin && <UserAdmin />}
      <OneNoteImport />
      {me?.isAdmin && <ServerSettings />}
      {me?.isAdmin && <FileIndex />}
      {me?.isAdmin && <Backups />}
      {me?.isAdmin && <AuditLog />}

      <section className="card pad">
        <h2><Icon name="key" /> API tokens</h2>
        <p className="muted">For the desktop and Android apps, AI agents (Claude, MCP) and scripts. Read tokens can't change anything.</p>
        <div className="row">
          <input placeholder="Name, e.g. Claude on laptop" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} />
          <select value={scope} onChange={(e) => setScope(e.target.value as "read" | "write")}>
            <option value="write">Read and write</option>
            <option value="read">Read only</option>
          </select>
          <button className="btn primary" onClick={create} disabled={!name.trim()}>Create</button>
        </div>
        {created?.token && (
          <div className="token-once">
            <p><b>Copy this token now.</b> It won't be shown again.</p>
            <code>{created.token}</code>
            <button className="btn small" onClick={() => { navigator.clipboard.writeText(created.token!); toast("Copied"); }}>Copy</button>
            <pre className="small">{`curl -H "Authorization: Bearer ${created.token}" ${origin}/api/notes`}</pre>
          </div>
        )}
        <table className="table">
          <thead><tr><th>Name</th><th>Access</th><th>Token</th><th>Last used</th><th /></tr></thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.id} className={t.revokedAt ? "muted" : ""}>
                <td>{t.name}</td>
                <td>{t.scope === "write" ? "Read/write" : "Read"}</td>
                <td><code>{t.prefix}…</code></td>
                <td>{t.revokedAt ? "Revoked" : t.lastUsedAt ? timeAgo(t.lastUsedAt) : "Never"}</td>
                <td>{!t.revokedAt && <button className="link-btn danger" onClick={async () => { if (confirm(`Revoke "${t.name}"?`)) { await api.revokeToken(t.id); setTokens(await api.tokens()); } }}>Revoke</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card pad">
        <h2>Connect AI agents (MCP)</h2>
        <p className="muted">Claude and other agents can search, read and write your notes through Racky's MCP server.
          Create an API token above, then add Racky to the agent. Agents keep shared files like AGENTS.md and CLAUDE.md
          in a notebook named after the project.</p>
        <p className="small"><b>Claude Code</b></p>
        <pre className="code-snippet">{`claude mcp add --transport http racky ${origin}/mcp --header "Authorization: Bearer ${created?.token ?? "YOUR_TOKEN"}"`}</pre>
        <p className="small"><b>Other MCP clients</b> (Streamable HTTP)</p>
        <pre className="code-snippet">{JSON.stringify({ mcpServers: { racky: { type: "http", url: `${origin}/mcp`, headers: { Authorization: `Bearer ${created?.token ?? "YOUR_TOKEN"}` } } } }, null, 2)}</pre>
        <p className="small"><b>Scripts</b>: plain markdown files</p>
        <pre className="code-snippet">{`curl -H "Authorization: Bearer $TOKEN" ${origin}/api/notebooks/<project>/files/agents-md > AGENTS.md
curl -X PUT -H "Authorization: Bearer $TOKEN" --data-binary @AGENTS.md ${origin}/api/notebooks/<project>/files/agents-md`}</pre>
      </section>

      <CaptureSettings />

      <AiSettings />

      <DemoContent />

      <Integrations />

      <section className="card pad">
        <h2>Keyboard shortcuts</h2>
        <table className="table compact">
          <tbody>
            <tr><td><kbd>/</kbd></td><td>Search</td></tr>
            <tr><td><kbd>c</kbd> or <kbd>n</kbd></td><td>New memo</td></tr>
            <tr><td><kbd>Ctrl</kbd>+<kbd>Enter</kbd></td><td>Save memo</td></tr>
            <tr><td><kbd>Ctrl</kbd>+<kbd>S</kbd></td><td>Save note now (notes also autosave)</td></tr>
            <tr><td><kbd>Ctrl</kbd>+<kbd>V</kbd></td><td>Paste images and files into a note</td></tr>
          </tbody>
        </table>
      </section>
    </div>
  );
}

/** Admin: how much of the attachments search can read, and which tools the server has. */
function FileIndex() {
  const { toast } = useStore();
  const [s, setS] = useState<Awaited<ReturnType<typeof api.adminFiles>> | null>(null);
  const load = () => api.adminFiles().then(setS).catch(() => {});
  useEffect(() => { void load(); }, []);
  if (!s) return null;
  const count = (st: string, m?: string) => s.rows.filter((r) => r.status === st && (!m || r.method === m)).reduce((a, r) => a + r.n, 0);
  const done = count("done");
  const missing = [!s.tools.pdftotext && "pdftotext (poppler-utils) for PDFs", !s.tools.tesseract && "tesseract for OCR of pictures and scans"].filter(Boolean);
  return (
    <section className="card pad">
      <h2>Search inside files</h2>
      <p className="muted">
        {done} of {s.total} files can be searched ({count("done", "ocr")} with OCR). {count("none")} have no text, {count("error")} couldn't be read
        {s.total - s.rows.reduce((a, r) => a + r.n, 0) + count("pending") > 0 ? `, ${s.total - s.rows.reduce((a, r) => a + r.n, 0) + count("pending")} are waiting` : ""}.
      </p>
      {missing.length > 0 && <p className="muted small">This server doesn't have {missing.join(" or ")}. The Docker image includes them.</p>}
      <div className="row">
        <button className="btn" onClick={async () => { await api.reindexFiles(false); toast("Reading files again in the background"); setTimeout(load, 3000); }}>Retry files with no text</button>
        <button className="btn" onClick={async () => { await api.reindexFiles(true); toast("Reading all files again in the background"); setTimeout(load, 3000); }}>Read all files again</button>
      </div>
    </section>
  );
}

/** Database snapshots: make one now, or put one back (the current state is saved first). */
function Backups() {
  const { toast, refresh } = useStore();
  const [list, setList] = useState<Backup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.backups().then(setList).catch(() => setList([]));
  useEffect(() => { void load(); }, []);
  const now = async () => {
    setBusy(true);
    try { await api.backupNow(); toast("Backup made"); await load(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const restore = async (b: Backup) => {
    if (!confirm(`Put back the backup from ${new Date(b.createdAt).toLocaleString()}?\n\nEvery note, notebook and setting returns to how it was then. ` +
      `Changes made since are kept in a safety copy you can restore to undo this. Files added since stay on disk. People may need to sign in again.`)) return;
    setBusy(true);
    try {
      const r = await api.restoreBackup(b.name);
      toast(`Restored. Safety copy: ${r.safetyCopy}`);
      await load();
      await refresh();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  if (!list) return null;
  return (
    <section className="card pad">
      <h2><Icon name="restore" /> Backups</h2>
      <p className="muted small">Racky snapshots its database every day (RACKY_BACKUP_INTERVAL_HOURS) and keeps the last {""}
        RACKY_BACKUP_KEEP (14). Attachments are files in the data folder; back that folder up too.</p>
      <div className="row"><button className="btn" disabled={busy} onClick={now}>Back up now</button></div>
      <div className="backup-list">
        {list.slice(0, 20).map((b) => (
          <div key={b.name} className="row small">
            <span>{new Date(b.createdAt).toLocaleString()}</span>
            <span className="muted">{formatBytes(b.size)}{b.beforeRestore ? " · safety copy from a restore" : ""}</span>
            <span className="grow" />
            <button className="btn small" disabled={busy} onClick={() => restore(b)}>Restore</button>
          </div>
        ))}
        {!list.length && <p className="muted small">No backups yet.</p>}
      </div>
    </section>
  );
}

/** The server's audit log: changes, sign-ins and failed sign-ins. */
function AuditLog() {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const load = useCallback((before?: number) => api.auditLog({ before, action: filter || undefined }), [filter]);
  return (
    <section className="card pad">
      <h2><Icon name="history" /> Audit log</h2>
      <p className="muted small">Every change through the app, the API, the apps' sync and AI agents, plus sign-ins. Kept for RACKY_AUDIT_DAYS (365).</p>
      {!open ? <button className="btn" onClick={() => setOpen(true)}>Show</button> : (
        <>
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">Everything</option>
            <option value="signin">Sign-ins</option>
            <option value="signin.failed">Failed sign-ins</option>
            <option value="note">Notes</option>
            <option value="notebook">Notebooks and sharing</option>
            <option value="share-link">Share links</option>
            <option value="mcp">AI agents</option>
            <option value="admin">Admin</option>
          </select>
          <ActivityList load={load} />
        </>
      )}
    </section>
  );
}

/** Which notebook holds daily notes, and which template they start from. */
function DailySettings() {
  const { notebooks, toast } = useStore();
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  useEffect(() => {
    api.prefs().then(setPrefs).catch(() => {});
    api.templates().then(setTemplates).catch(() => {});
  }, []);
  const save = async (p: Partial<Prefs>) => {
    try { setPrefs(await api.savePrefs(p)); toast("Saved"); } catch (e) { toast((e as Error).message); }
  };
  if (!prefs) return null;
  const writable = notebooks.filter((n) => canWrite(n.role));
  return (
    <section className="card pad">
      <h2><Icon name="calendar" /> Daily notes</h2>
      <p className="muted">Today in the sidebar (or Ctrl+K, "today") opens one page per day, named by its date, so <code>[[2026-11-30]]</code> links to that day.</p>
      <div className="row">
        <label className="grow">Notebook<br />
          <select value={prefs.dailyNotebook ?? ""} onChange={(e) => void save({ dailyNotebook: e.target.value || null })}>
            <option value="">Make one called "Daily notes"</option>
            {writable.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
          </select>
        </label>
        <label className="grow">Template<br />
          <select value={prefs.dailyTemplate ?? ""} onChange={(e) => void save({ dailyTemplate: e.target.value || null })}>
            <option value="">A note tagged #template/daily, or the built-in one</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </label>
      </div>
    </section>
  );
}

/** Theme picker. The choice is kept on this device. */
/** Browser only (the apps always keep a copy): an offline copy of your notes in this browser. */
function ThisDevice() {
  const [on, setOn] = useState(offlineEnabled);
  const change = async (next: boolean) => {
    localStorage.setItem("racky.offline", next ? "1" : "0");
    if (!next) await clearOffline().catch(() => {});
    setOn(next);
    location.reload();
  };
  return (
    <section className="card pad">
      <h2>This device</h2>
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => void change(e.target.checked)} />
        Keep an offline copy of my notes in this browser
      </label>
      <p className="muted small">
        Racky then opens and shows your notes without a connection, and changes made offline are sent when you're back.
        {installedPwa() ? " It's on by default because Racky is installed as an app here." : " Installing Racky as an app (browser menu > Install) turns it on too."}
        {" "}Only use it on your own device. Signing out removes the copy.
        {offlineChoice() === "0" && installedPwa() && " (Turned off for this installed app.)"}
      </p>
    </section>
  );
}

function Appearance() {
  const [theme, set] = useState<ThemeId>(getTheme);
  return (
    <section className="card pad">
      <h2>Theme</h2>
      <div className="theme-grid">
        {THEMES.map((t) => (
          <button key={t.id} type="button" className={`theme-card ${theme === t.id ? "on" : ""}`} onClick={() => { setTheme(t.id); set(t.id); }} aria-pressed={theme === t.id}>
            <span className="theme-swatch" style={{ background: `linear-gradient(135deg, ${t.swatch[0]} 0 55%, ${t.swatch[1]} 55% 78%, ${t.swatch[2]} 78%)` }} />
            <b>{t.name}</b>
            <span className="muted small">{t.hint}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
