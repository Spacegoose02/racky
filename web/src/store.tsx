import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type Notebook, type User } from "./api";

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

  const refresh = useCallback(async () => {
    try {
      const m = await api.me();
      setMe(m.user);
      setVia(m.via);
      let nbs = await api.notebooks();
      if (nbs.length === 0 && m.scope === "write") {
        // A fresh account gets a first notebook so quick capture works right away.
        await (firstNotebook ??= api.createNotebook({ title: "Notebook" }));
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

  useEffect(() => { refresh(); }, [refresh]);

  const toast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 3500);
  }, []);

  return <Ctx.Provider value={{ me, via, status, error, notebooks, tags, refresh, toast, toastMsg }}>{children}</Ctx.Provider>;
}

export function useStore() {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside provider");
  return s;
}
