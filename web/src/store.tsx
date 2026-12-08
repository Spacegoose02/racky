import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, offlineEnabled, startOfflineSync, type Notebook, type User } from "./api";
import { offlineStatus, type OfflineStatus } from "./offline";
import { siteDomainSlug } from "./util";

interface Store {
  me: User | null;
  via: string | null;
  /** "loading" until /api/me answers, "signed-out" on 401. */
  status: "loading" | "ready" | "signed-out" | "error";
  error: string | null;
  notebooks: Notebook[];
  tags: { tag: string; count: number }[];
  refresh: () => Promise<void>;
  toast: (msg: string) => void;
  toastMsg: string | null;
  /** Offline copy state (apps only): online, unsent changes, last sync. */
  sync: OfflineStatus | null;
}

const Ctx = createContext<Store | null>(null);

// Shared across StrictMode's double effects so a new account gets exactly one first notebook.
let firstNotebook: Promise<unknown> | null = null;

export function StoreProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<User | null>(null);
  const [via, setVia] = useState<string | null>(null);
  const [status, setStatus] = useState<Store["status"]>("loading");
  const [error, setError] = useState<string | null>(null);
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [tags, setTags] = useState<Store["tags"]>([]);
  const [toastMsg, setToast] = useState<string | null>(null);
  const [sync, setSync] = useState<OfflineStatus | null>(offlineEnabled ? offlineStatus.get() : null);

  const refresh = useCallback(async () => {
    try {
      const m = await api.me();
      setMe(m.user);
      setVia(m.via);
      let nbs = await api.notebooks();
      if (!nbs.some((n) => n.role === "owner") && m.scope === "write" && navigator.onLine) {
        // Every account gets its own first notebook (even when others already shared theirs).
        const name = m.user.displayName || m.user.username;
        await (firstNotebook ??= api.createNotebook({ title: nbs.length ? `${name}'s notebook` : "Notebook" }));
        nbs = await api.notebooks();
      }
      setNotebooks(nbs);
      setTags(await api.tags());
      setStatus("ready");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setStatus("signed-out");
      else { setStatus("error"); setError((e as Error).message); }
    }
  }, []);

  // A doc-site domain (docs.example.com) is anonymous and only serves public pages.
  useEffect(() => { if (!siteDomainSlug()) refresh(); else setStatus("signed-out"); }, [refresh]);

  // Apps: keep the offline copy in sync once signed in, and refresh lists after each sync.
  useEffect(() => {
    if (!offlineEnabled || status !== "ready") return;
    let last = offlineStatus.get().lastSync;
    const offS = offlineStatus.subscribe((s) => {
      setSync(s);
      if (s.lastSync !== last) { last = s.lastSync; window.dispatchEvent(new Event("racky:synced")); void refresh(); }
    });
    const offN = offlineStatus.onNotice((m) => toast(m));
    const stop = startOfflineSync();
    return () => { offS(); offN(); stop(); };
  }, [status]);

  const toast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 3500);
  }, []);

  return <Ctx.Provider value={{ me, via, status, error, notebooks, tags, refresh, toast, toastMsg, sync }}>{children}</Ctx.Provider>;
}

export function useStore() {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside provider");
  return s;
}
