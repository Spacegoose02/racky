import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, type Note } from "../api";
import { NoteCard } from "../components/NoteCard";

export function SearchPage() {
  const [params] = useSearchParams();
  const q = params.get("q") ?? "";
  const [results, setResults] = useState<Note[] | null>(null);

  useEffect(() => {
    setResults(null);
    if (q) api.search(q).then(setResults).catch(() => setResults([]));
  }, [q]);

  return (
    <div className="page stream">
      <div className="page-head"><h1>Search</h1></div>
      <p className="muted">{results === null ? "Searching…" : `${results.length} result${results.length === 1 ? "" : "s"} for “${q}”`}</p>
      {results?.map((n) => <NoteCard key={n.id} note={n} />)}
    </div>
  );
}
