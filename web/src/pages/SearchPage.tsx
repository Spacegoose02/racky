import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, type Note } from "../api";
import { NoteCard } from "../components/NoteCard";
import { Icon } from "../components/Icon";
import { reloadSavedSearches, useSavedSearches } from "../components/SavedSearches";
import { describeQuery, isEmptyQuery, parseQuery } from "../query";
import { useStore } from "../store";

const EXAMPLES: [string, string][] = [
  ["has:open-task", "Notes with unchecked tasks"],
  ["#work -#done", "Tagged #work but not #done"],
  ["updated:7d", "Changed in the last week"],
  ["notebook:homelab docker", "“docker” in one notebook"],
  ['"compose file"', "An exact phrase"],
  ["kind:memo is:pinned", "Pinned memos"],
  ["has:image created:30d", "New notes with pictures"],
  ["is:shared sort:updated", "Shared notes, newest first"],
];

/** Search with the smart syntax. A search can be saved; saved ones sit in the sidebar. */
export function SearchPage() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { toast } = useStore();
  const q = params.get("q") ?? "";
  const [draft, setDraft] = useState(q);
  const [results, setResults] = useState<Note[] | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const saved = useSavedSearches();
  const current = saved.find((s) => s.query.trim() === q.trim());
  const parsed = useMemo(() => parseQuery(q), [q]);
  const chips = useMemo(() => describeQuery(parsed), [parsed]);

  useEffect(() => setDraft(q), [q]);
  useEffect(() => {
    setResults(null);
    if (q.trim() && !isEmptyQuery(parsed)) api.search(q).then(setResults).catch((e) => { toast((e as Error).message); setResults([]); });
    else setResults([]);
  }, [q, parsed, toast]);

  const run = (text: string) => nav(`/search?q=${encodeURIComponent(text.trim())}`);
  const save = async () => {
    if (!naming?.trim()) return;
    try {
      if (current) await api.updateSavedSearch(current.id, { name: naming.trim() });
      else await api.saveSearch({ name: naming.trim(), query: q.trim() });
      setNaming(null);
      await reloadSavedSearches();
      if (!current) toast("Saved. It's in the sidebar.");
    } catch (e) { toast((e as Error).message); }
  };
  const remove = async () => {
    if (!current) return;
    try { await api.deleteSavedSearch(current.id); await reloadSavedSearches(); toast("Saved search removed"); } catch (e) { toast((e as Error).message); }
  };

  return (
    <div className="page stream">
      <div className="page-head"><h1>{current ? current.name : "Search"}</h1></div>
      <form className="search-big" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) run(draft); }}>
        <Icon name="search" size={16} />
        <input autoFocus={!q} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder='Words, "phrases", #tags, notebook:…, has:open-task, updated:7d…' />
        <button type="button" className={`icon-btn ${help ? "on" : ""}`} title="Search tips" onClick={() => setHelp(!help)}><Icon name="filter" size={16} /></button>
      </form>

      {(help || !q) && (
        <div className="card search-help">
          <p className="muted small">Mix words with filters. Click one to try it.</p>
          <ul>
            {EXAMPLES.map(([ex, label]) => (
              <li key={ex}><button className="linkish" onClick={() => run(ex)}><code>{ex}</code></button> <span className="muted small">{label}</span></li>
            ))}
          </ul>
          <p className="muted small">
            Filters: <code>#tag</code> <code>-#tag</code> <code>notebook:</code> <code>kind:note|memo|guide</code> <code>title:</code>{" "}
            <code>is:pinned|shared|mine|public</code> <code>has:attachment|image|link|backlinks|task|open-task|children</code>{" "}
            <code>after:</code> <code>before:</code> <code>updated:7d</code> <code>created:30d</code> <code>in:trash</code> <code>sort:title</code>.
            Dates can be 2026-01-31, today, yesterday, 7d, 2w, 3m or 1y.
          </p>
        </div>
      )}

      {q && (
        <div className="search-summary">
          {chips.map((c, i) => <span key={i} className="chip small">{c}</span>)}
          {parsed.unknown.map((u) => <span key={u} className="chip small warn" title="Not a filter Racky knows">{u}?</span>)}
          <span className="grow" />
          {naming === null && current ? (
            <>
              <button className="btn small" onClick={() => setNaming(current.name)}>Rename</button>
              <button className="btn small" onClick={remove}>Unsave</button>
            </>
          ) : naming === null ? (
            <button className="btn small" onClick={() => setNaming(chips.slice(0, 3).join(", ") || q)}><Icon name="pin" size={14} /> Save search</button>
          ) : (
            <form className="row" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <input className="input small" autoFocus value={naming} onChange={(e) => setNaming(e.target.value)} placeholder="Name" maxLength={100} />
              <button className="btn small primary">{current ? "Rename" : "Save"}</button>
              <button type="button" className="btn small" onClick={() => setNaming(null)}>Cancel</button>
            </form>
          )}
        </div>
      )}

      {q && <p className="muted">{results === null ? "Searching…" : `${results.length} result${results.length === 1 ? "" : "s"}`}</p>}
      {results?.map((n) => <NoteCard key={n.id} note={n} trash={parsed.trash} />)}
    </div>
  );
}
