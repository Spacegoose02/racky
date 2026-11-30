import { useEffect, useState } from "react";
import type { Notebook } from "../api";
import { hasKey, lock, onKeysChange, unlock } from "../crypto";
import { Icon } from "./Icon";

/** Re-render when an encrypted notebook is unlocked or locked; returns a counter to use as an effect dependency. */
export function useKeysVersion() {
  const [v, setV] = useState(0);
  useEffect(() => onKeysChange(() => setV((x) => x + 1)), []);
  return v;
}

/** Ask for an encrypted notebook's passphrase. */
export function UnlockCard({ notebook, compact }: { notebook: Pick<Notebook, "id" | "title" | "encryption">; compact?: boolean }) {
  const [pass, setPass] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(false);
  if (!notebook.encryption) return null;
  const go = async () => {
    if (!pass) return;
    setBusy(true);
    setWrong(false);
    const ok = await unlock(notebook.id, notebook.encryption!, pass, remember).catch(() => false);
    setBusy(false);
    if (!ok) setWrong(true);
    else setPass("");
  };
  return (
    <div className={`card pad unlock ${compact ? "compact" : ""}`}>
      <div className="unlock-head"><Icon name="lock" /> <b>{notebook.title} is end-to-end encrypted</b></div>
      {!compact && <p className="muted small">Its notes are encrypted in your browser. The server only stores scrambled text, so enter the passphrase to read and write here.</p>}
      <div className="row">
        <input type="password" autoFocus={!compact} autoComplete="current-password" placeholder="Passphrase" value={pass}
          onChange={(e) => { setPass(e.target.value); setWrong(false); }} onKeyDown={(e) => e.key === "Enter" && go()} />
        <button className="btn primary" disabled={busy || !pass} onClick={go}>{busy ? "Unlocking…" : "Unlock"}</button>
      </div>
      <label className="check small"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember on this device</label>
      {wrong && <p className="error small">That passphrase doesn't open this notebook.</p>}
    </div>
  );
}

export function LockButton({ notebookId }: { notebookId: string }) {
  useKeysVersion();
  if (!hasKey(notebookId)) return null;
  return (
    <button className="icon-btn" title="Lock this notebook on this device" onClick={() => lock(notebookId)}><Icon name="lock" /></button>
  );
}
