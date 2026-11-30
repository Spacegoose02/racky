import { useEffect, useState } from "react";
import { api, auth } from "../api";
import { deviceName, isApp } from "../platform";

/** Shown when the server doesn't know who we are (no session, no Tinyauth, no token). */
export function SignIn({ error }: { error?: string | null }) {
  if (isApp && !auth.server) return <ServerPicker />;
  return <SignInForm error={error} />;
}

/** Apps: ask for the Racky server's address once. */
function ServerPicker() {
  const [url, setUrl] = useState("https://");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setMsg(null);
    const u = url.trim().replace(/\/+$/, "");
    try {
      const r = await fetch(u + "/api/health");
      const j = await r.json();
      if (!j?.ok) throw new Error();
      auth.server = u;
      location.reload();
    } catch {
      setMsg(`Couldn't reach Racky at ${u}. Check the address and that this device can reach it.`);
      setBusy(false);
    }
  };
  return (
    <div className="signin">
      <div className="card pad">
        <img src="/racky.png" alt="" className="signin-logo" />
        <h1>Racky</h1>
        <p className="muted small">Your Racky server's address</p>
        <form className="signin-form" onSubmit={(e) => { e.preventDefault(); go(); }}>
          <input autoFocus inputMode="url" placeholder="https://notes.example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn primary wide" disabled={busy || url.length < 10}>Continue</button>
        </form>
        {msg && <p className="error small">{msg}</p>}
      </div>
    </div>
  );
}

function SignInForm({ error }: { error?: string | null }) {
  const [info, setInfo] = useState<{ passwordLogin: boolean; proxyLogin: boolean } | null>(null);
  const [username, setUsername] = useState("");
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
      if (isApp) {
        // Apps keep an API token instead of a cookie; it shows in Settings as "App: …".
        const r = await api.loginApp(username, password, deviceName());
        auth.token = r.token;
      } else {
        await api.login(username, password);
      }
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
        {isApp && <p className="muted small">{auth.server} · <button className="link-btn small" onClick={() => { auth.server = ""; location.reload(); }}>change</button></p>}
        {info?.passwordLogin ? (
          <form className="signin-form" onSubmit={(e) => { e.preventDefault(); login(); }}>
            <input autoFocus autoComplete="username" placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} />
            <input type="password" autoComplete="current-password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <button className="btn primary wide" disabled={busy || !password}>Sign in</button>
          </form>
        ) : info?.proxyLogin && !isApp ? (
          <>
            <p>Sign in through your Racky address (Tinyauth), then reload.</p>
            <button className="btn primary wide" onClick={() => location.reload()}>Reload</button>
          </>
        ) : info && isApp ? (
          <p className="muted small">Open Racky in your browser, go to Settings, create an API token, and paste it here.</p>
        ) : info ? (
          <p className="muted small">Browser sign-in isn't set up on this server. Set <code>RACKY_ADMIN_PASSWORD</code> in the container settings, or use an API token.</p>
        ) : null}
        {msg && <p className="error small">{msg}</p>}
        {showToken || (info && !info.passwordLogin && (isApp || !info.proxyLogin)) ? (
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
