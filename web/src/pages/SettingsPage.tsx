import { useEffect, useState } from "react";
import { api, auth, timeAgo, type Token } from "../api";
import { useStore } from "../store";
import { Icon } from "../components/Icon";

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

  const origin = location.origin;
  return (
    <div className="page narrow">
      <div className="page-head"><h1>Settings</h1></div>

      <section className="card pad">
        <h2>Account</h2>
        <p>{me?.displayName || me?.username} {me?.email && <span className="muted">· {me.email}</span>} {me?.isAdmin && <span className="chip small">admin</span>}</p>
        {via === "session" && (
          <p className="muted small">Signed in with the Racky password. <button className="link-btn" onClick={async () => { await api.logout(); location.reload(); }}>Sign out</button></p>
        )}
        {auth.token && (
          <p className="muted small">Signed in with an API token on this device. <button className="link-btn" onClick={() => { auth.token = null; location.reload(); }}>Sign out</button></p>
        )}
      </section>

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
