import { useEffect, useState } from "react";
import { api, type SavedSearch } from "../api";

const EVENT = "racky:searches-changed";
let cache: SavedSearch[] | null = null;

/** Saved searches, shared by the sidebar, the search page and the command palette. */
export function useSavedSearches() {
  const [list, setList] = useState<SavedSearch[]>(cache ?? []);
  useEffect(() => {
    const load = () => api.savedSearches().then((s) => { cache = s; setList(s); }).catch(() => {});
    if (!cache) load();
    const on = () => setList(cache ?? []);
    addEventListener(EVENT, on);
    return () => removeEventListener(EVENT, on);
  }, []);
  return list;
}

export async function reloadSavedSearches() {
  try { cache = await api.savedSearches(); } catch { /* offline */ }
  dispatchEvent(new Event(EVENT));
}
