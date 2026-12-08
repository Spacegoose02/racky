import { useEffect, useState } from "react";
import { api, signOutDevice, timeAgo, type Account } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** Settings: your password and Tinyauth link. */
export function YourAccount() {
  const { via, toast, refresh } = useStore();
  const [acct, setAcct] = useState<Account | null>(null);
  const [current, setCurrent] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [linkUser, setLinkUser] = useState("");
  const [linkPw, setLinkPw] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { api.account().then(setAcct).catch(() => {}); }, []);
  if (!acct) return null;

  const savePw = async () => {
    if (pw !== pw2) return toast("The new passwords don't match");
    setBusy(true);
    try {
      await api.changePassword(pw, acct.hasPassword ? current : undefined);
      setCurrent(""); setPw(""); setPw2("");
      setAcct({ ...acct, hasPassword: true });
      toast("Password saved");
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

  const signOutAll = async () => {
    if (!confirm("Sign out every browser and revoke all your API tokens, including this device's?")) return;
    setBusy(true);
    try {
      await api.signOutEverywhere();
      await signOutDevice().catch(() => {});
      location.reload();
    } catch (e) { toast((e as Error).message); setBusy(false); }
  };

  const link = async () => {
    setBusy(true);
    try {
      const a = await api.linkTinyauth(linkUser.trim(), linkPw);
      setAcct(a); setLinkUser(""); setLinkPw("");
      toast(`This Tinyauth sign-in now opens ${a.username}`);
      await refresh();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <section className="card pad">
      <h2><Icon name="lock" /> Password and sign-in</h2>
      <p className="muted small">
        Racky username <b>{acct.username}</b>
        {acct.proxyUsername && <> · linked to Tinyauth as <b>{acct.proxyUsername}</b></>}
      </p>
      <div className="form-grid">
        {acct.hasPassword && <label className="full">Current password<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>}
        <label>{acct.hasPassword ? "New password" : "Set a password"}<input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        <label>Again<input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
      </div>
      {!acct.hasPassword && <p className="muted small">With a password you can also sign in without Tinyauth, for example in the apps.</p>}
      <div className="row"><span className="grow" /><button className="btn primary" disabled={busy || pw.length < 8 || (acct.hasPassword && !current)} onClick={savePw}>Save password</button></div>
      <p className="muted small">Changing your password signs out your other browsers.</p>

      <h3 className="small" style={{ marginTop: 16 }}>Sign out everywhere</h3>
      <p className="muted small">Lost a phone, or signed in somewhere you shouldn't have? This ends every browser session and revokes all
        your API tokens (apps, agents, scripts), including this device's. You'll need to sign in again and make new tokens.</p>
      <div className="row"><span className="grow" /><button className="btn danger" disabled={busy} onClick={signOutAll}>Sign out everywhere</button></div>

      {via === "proxy" && (
        <>
          <h3 className="small" style={{ marginTop: 16 }}>Link this Tinyauth sign-in to another Racky account</h3>
          <p className="muted small">If you already have a Racky account under a different name, sign in to it here. Anything you made in this
            account moves over, and Tinyauth will open that account from now on.</p>
          <div className="form-grid">
            <label>Racky username<input autoComplete="username" value={linkUser} onChange={(e) => setLinkUser(e.target.value)} /></label>
            <label>Its password<input type="password" autoComplete="current-password" value={linkPw} onChange={(e) => setLinkPw(e.target.value)} /></label>
          </div>
          <div className="row"><span className="grow" /><button className="btn" disabled={busy || !linkUser.trim() || !linkPw} onClick={link}>Link accounts</button></div>
        </>
      )}
    </section>
  );
}

/** Settings > Users (admins): add people, reset passwords, disable, link Tinyauth names, merge. */
export function UserAdmin() {
  const { me, toast } = useStore();
  const [users, setUsers] = useState<Account[]>([]);
  const [form, setForm] = useState({ username: "", displayName: "", email: "", password: "", proxyUsername: "", isAdmin: false });
  const [edit, setEdit] = useState<Account | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => api.adminUsers().then(setUsers).catch((e) => toast((e as Error).message));
  useEffect(() => { void load(); }, []);

  const run = async (f: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try { await f(); await load(); if (ok) toast(ok); return true; } catch (e) { toast((e as Error).message); return false; } finally { setBusy(false); }
  };

  const add = () => run(async () => {
    await api.adminCreateUser({
      username: form.username.trim(), isAdmin: form.isAdmin,
      ...(form.password ? { password: form.password } : {}),
      ...(form.displayName.trim() ? { displayName: form.displayName.trim() } : {}),
      ...(form.email.trim() ? { email: form.email.trim() } : {}),
      ...(form.proxyUsername.trim() ? { proxyUsername: form.proxyUsername.trim() } : {}),
    });
    setForm({ username: "", displayName: "", email: "", password: "", proxyUsername: "", isAdmin: false });
  }, "Account created");

  return (
    <section className="card pad" id="users">
      <h2><Icon name="users" /> Users</h2>
      <p className="muted">Everyone has a Racky account. Signing in through Tinyauth opens the account linked to that Tinyauth name,
        or the one with the same username or email. New Tinyauth users get an account automatically.</p>
      <table className="table">
        <thead><tr><th>User</th><th>Tinyauth</th><th>Sign-in</th><th>Last seen</th><th /></tr></thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id} className={u.disabled ? "muted" : ""}>
              <td>
                <b>{u.username}</b> {u.isAdmin && <span className="chip small">admin</span>} {u.disabled && <span className="chip small warn">disabled</span>}
                <div className="muted small">{[u.displayName, u.email].filter(Boolean).join(" · ")}</div>
              </td>
              <td>{u.proxyUsername ?? <span className="muted small">same as username</span>}</td>
              <td className="small">{u.hasPassword ? "Password" : "Tinyauth only"}</td>
              <td className="small">{u.lastSeenAt ? timeAgo(u.lastSeenAt) : "Never"}</td>
              <td><button className="link-btn" onClick={() => setEdit(u)}>Edit</button></td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 className="small" style={{ marginTop: 16 }}>Add a person</h3>
      <div className="form-grid">
        <label>Username<input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
        <label>Password (8+ characters)<input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
        <label>Name<input value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} /></label>
        <label>Email<input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        <label>Tinyauth name (if different)<input value={form.proxyUsername} onChange={(e) => setForm({ ...form, proxyUsername: e.target.value })} /></label>
        <label className="check"><input type="checkbox" checked={form.isAdmin} onChange={(e) => setForm({ ...form, isAdmin: e.target.checked })} /> Admin</label>
      </div>
      <p className="muted small">Leave the password empty for someone who only signs in through Tinyauth; they can set one later.</p>
      <div className="row"><span className="grow" /><button className="btn primary" disabled={busy || !form.username.trim() || (!!form.password && form.password.length < 8)} onClick={add}>Add user</button></div>

      {edit && <EditUser u={edit} others={users.filter((x) => x.id !== edit.id)} self={edit.id === me?.id} busy={busy} onClose={() => setEdit(null)} run={run} />}
    </section>
  );
}

function EditUser({ u, others, self, busy, onClose, run }: {
  u: Account; others: Account[]; self: boolean; busy: boolean; onClose: () => void;
  run: (f: () => Promise<unknown>, ok?: string) => Promise<boolean>;
}) {
  const [f, setF] = useState({ username: u.username, displayName: u.displayName ?? "", email: u.email ?? "", proxyUsername: u.proxyUsername ?? "", isAdmin: u.isAdmin });
  const [pw, setPw] = useState("");
  const [into, setInto] = useState("");

  const save = async () => {
    const ok = await run(() => api.adminUpdateUser(u.id, {
      username: f.username.trim(), displayName: f.displayName.trim() || null, email: f.email.trim() || null,
      proxyUsername: f.proxyUsername.trim() || null, isAdmin: f.isAdmin, ...(pw ? { password: pw } : {}),
    }), "Saved");
    if (ok) onClose();
  };
  const target = others.find((o) => o.id === into);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal card" role="dialog" aria-label="Edit user">
        <h2>{u.username}</h2>
        <div className="form-grid">
          <label>Username<input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></label>
          <label>Name<input value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} /></label>
          <label>Email<input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
          <label>Linked Tinyauth name<input placeholder="same as username" value={f.proxyUsername} onChange={(e) => setF({ ...f, proxyUsername: e.target.value })} /></label>
          <label>{u.hasPassword ? "Reset password" : "Set password"}<input type="password" autoComplete="new-password" placeholder="leave empty to keep" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
          <label className="check"><input type="checkbox" checked={f.isAdmin} disabled={self} onChange={(e) => setF({ ...f, isAdmin: e.target.checked })} /> Admin</label>
        </div>
        <div className="modal-actions">
          {!self && (
            <button className={`btn ${u.disabled ? "" : "danger"}`} disabled={busy} onClick={async () => { if (await run(() => api.adminUpdateUser(u.id, { disabled: !u.disabled }), u.disabled ? "Enabled" : "Disabled")) onClose(); }}>
              {u.disabled ? "Enable" : "Disable"}
            </button>
          )}
          <span className="grow" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !f.username.trim() || (!!pw && pw.length < 8)} onClick={save}>Save</button>
        </div>
        {!self && (
          <div className="transfer">
            <b className="small">Merge into another account</b>
            <span className="muted small">Moves all of {u.username}'s notebooks, notes, files, shares and tokens to the other account, then removes {u.username}.
              Use it when one person ended up with two accounts.</span>
            <div className="row">
              <select value={into} onChange={(e) => setInto(e.target.value)}>
                <option value="">Choose an account…</option>
                {others.map((o) => <option key={o.id} value={o.id}>{o.username}</option>)}
              </select>
              <button className="btn small danger" disabled={busy || !target}
                onClick={async () => { if (target && confirm(`Merge ${u.username} into ${target.username}? This can't be undone.`) && await run(() => api.adminMerge(u.id, target.id), "Merged")) onClose(); }}>
                Merge
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
