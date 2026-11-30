import { useEffect, useState } from "react";
import { api, auth } from "../api";

/** Shown when the server doesn't know who we are (no session, no Tinyauth, no token). */
export function SignIn({ error }: { error?: string | null }) {
  const [info, setInfo] = useState<{ passwordLogin: boolean; proxyLogin: boolean } | null>(null);
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(error ?? null);

  useEffect(() => { api.authInfo().then(setInfo).catch(() => setInfo({ passwordLogin: false, proxyLogin: false })); }, []);

  const login = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await api.login(username, password);
      location.reload();
    } catch (e) {
      setMsg((e as Error).message);
      setBusy(false);
    }
  };

  const useToken = async () => {
    auth.token = token.trim();
    try {
      await api.me();
      location.reload();
    } catch (e) {
      auth.token = null;
      setMsg((e as Error).message);
    }
  };

  return (
    <div className="signin">
      <div className="card pad">
        <img src="/racky.png" alt="" className="signin-logo" />
        <h1>Racky</h1>
        {info?.passwordLogin ? (
          <form className="signin-form" onSubmit={(e) => { e.preventDefault(); login(); }}>
            <input autoComplete="username" placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} />
            <input autoFocus type="password" autoComplete="current-password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <button className="btn primary wide" disabled={busy || !password}>Sign in</button>
          </form>
        ) : info?.proxyLogin ? (
          <>
            <p>Sign in through your Racky address (Tinyauth), then reload.</p>
            <button className="btn primary wide" onClick={() => location.reload()}>Reload</button>
          </>
        ) : info ? (
          <p className="muted small">Browser sign-in isn't set up on this server. Set <code>RACKY_ADMIN_PASSWORD</code> in the container settings, or use an API token.</p>
        ) : null}
        {msg && <p className="error small">{msg}</p>}
        {showToken || (info && !info.passwordLogin && !info.proxyLogin) ? (
          <>
            <div className="divider">API token</div>
            <input type="password" placeholder="rk_…" value={token} onChange={(e) => setToken(e.target.value)} onKeyDown={(e) => e.key === "Enter" && useToken()} />
            <button className="btn wide" disabled={!token.trim()} onClick={useToken}>Sign in with token</button>
          </>
        ) : (
          <button className="link-btn small" onClick={() => setShowToken(true)}>Use an API token instead</button>
        )}
      </div>
    </div>
  );
}
