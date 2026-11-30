import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { askNotes, api, type AskEvent, type AskSource } from "../api";
import { Markdown } from "../components/Markdown";
import { Icon } from "../components/Icon";
import { useStore } from "../store";

/** One question and its answer. The answer is kept as text and citation markers, in order. */
interface Turn {
  question: string;
  parts: ({ text: string } | { cite: number; quote: string })[];
  sources: AskSource[];
  status: "asking" | "done" | "error" | "stopped";
  error?: string;
  model?: string;
}

const STORE_KEY = "racky.ask";
const EXAMPLES = ["What did I decide about the backup setup?", "Summarize my notes on the garden", "When is Sam's birthday?", "Which tasks are still open in my homelab notes?"];

/** Plain text of an answer, with [n] markers, for the conversation history sent back to the model. */
const plain = (t: Turn) => t.parts.map((p) => ("text" in p ? p.text : `[${p.cite}]`)).join("");

/** The answer as Markdown, citations as small links to the notes they came from. */
function answerMarkdown(t: Turn) {
  const byN = new Map(t.sources.map((s) => [s.n, s]));
  let md = "";
  for (const p of t.parts) {
    if ("text" in p) { md += p.text; continue; }
    const s = byN.get(p.cite);
    if (!s) continue;
    const title = (p.quote || s.title).replace(/["\n\r]+/g, " ").slice(0, 200);
    md += `[${p.cite}](/n/${s.noteId}?cite=${p.cite} "${title}")`;
  }
  return md;
}

export function AskPage() {
  const { notebooks, me } = useStore();
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const [status, setStatus] = useState<{ enabled: boolean; model: string } | null>(null);
  const [turns, setTurns] = useState<Turn[]>(() => {
    try { return JSON.parse(sessionStorage.getItem(STORE_KEY) ?? "[]"); } catch { return []; }
  });
  const [draft, setDraft] = useState("");
  const [scope, setScope] = useState(params.get("nb") ?? "");
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const busy = turns.some((t) => t.status === "asking");
  const searchable = useMemo(() => notebooks.filter((n) => !n.encryption), [notebooks]);

  useEffect(() => { api.askStatus().then(setStatus).catch(() => setStatus({ enabled: false, model: "" })); }, []);
  useEffect(() => {
    if (!busy) sessionStorage.setItem(STORE_KEY, JSON.stringify(turns.slice(-20)));
  }, [turns, busy]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [turns.length]);

  const update = (i: number, f: (t: Turn) => Turn) => setTurns((ts) => ts.map((t, j) => (j === i ? f(t) : t)));

  const ask = async (question: string) => {
    question = question.trim();
    if (!question || busy) return;
    setDraft("");
    const history = turns.filter((t) => t.status === "done").slice(-5).flatMap((t) => [
      { role: "user" as const, content: t.question },
      { role: "assistant" as const, content: plain(t) },
    ]);
    const i = turns.length;
    setTurns((ts) => [...ts, { question, parts: [], sources: [], status: "asking" }]);
    const ac = new AbortController();
    abort.current = ac;
    const onEvent = (e: AskEvent) => {
      if (e.type === "sources") update(i, (t) => ({ ...t, sources: e.sources }));
      else if (e.type === "text") update(i, (t) => {
        const last = t.parts[t.parts.length - 1];
        return last && "text" in last
          ? { ...t, parts: [...t.parts.slice(0, -1), { text: last.text + e.text }] }
          : { ...t, parts: [...t.parts, { text: e.text }] };
      });
      else if (e.type === "cite") update(i, (t) => ({ ...t, parts: [...t.parts, { cite: e.n, quote: e.quote }] }));
      else if (e.type === "done") update(i, (t) => ({ ...t, status: "done", model: e.model }));
      else if (e.type === "error") update(i, (t) => ({ ...t, status: e.code === "aborted" ? "stopped" : "error", error: e.message }));
    };
    try {
      await askNotes({ question, history, ...(scope ? { notebookId: scope } : {}) }, onEvent, ac.signal);
      update(i, (t) => (t.status === "asking" ? { ...t, status: "done" } : t));
    } catch (e) {
      if (ac.signal.aborted) update(i, (t) => ({ ...t, status: "stopped" }));
      else update(i, (t) => ({ ...t, status: "error", error: (e as Error).message }));
    } finally {
      abort.current = null;
    }
  };

  // Arriving from the command palette or the search box with a question: ask it right away.
  useEffect(() => {
    const q = params.get("q");
    if (q && status?.enabled) {
      setParams((p) => { p.delete("q"); return p; }, { replace: true });
      void ask(q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.enabled]);

  const clear = () => { abort.current?.abort(); setTurns([]); sessionStorage.removeItem(STORE_KEY); };

  if (status && !status.enabled) {
    return (
      <div className="page stream">
        <div className="page-head"><h1>Ask your notes</h1></div>
        <div className="card pad">
          <p>Ask a question in plain words and get an answer built from your own notes, with links to the notes it came from.</p>
          {me?.isAdmin
            ? <p>It needs a language model first. Pick one in <Link to="/settings#ai">Settings › AI</Link>: Claude, or a model running on your own machine.</p>
            : <p className="muted">An admin needs to turn this on in Settings first.</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="page stream ask-page">
      <div className="page-head">
        <h1>Ask your notes</h1>
        <span className="grow" />
        {turns.length > 0 && <button className="btn" onClick={clear} disabled={busy}><Icon name="plus" size={14} /> New conversation</button>}
      </div>

      {turns.length === 0 && (
        <div className="card search-help">
          <p className="muted small">Ask in plain words. Racky finds the notes that match, and the answer links back to them. Encrypted notebooks are never included.</p>
          <ul>
            {EXAMPLES.map((ex) => <li key={ex}><button className="linkish" onClick={() => setDraft(ex)}>{ex}</button></li>)}
          </ul>
        </div>
      )}

      {turns.map((t, i) => (
        <div key={i} className="ask-turn">
          <div className="ask-q"><Icon name="chat" size={16} /> {t.question}</div>
          <div className="card pad ask-a">
            {t.parts.length > 0 && <Markdown>{answerMarkdown(t)}</Markdown>}
            {t.status === "asking" && <p className="muted small ask-thinking">{t.sources.length ? `Reading ${t.sources.length} note${t.sources.length === 1 ? "" : "s"}…` : "Looking through your notes…"}</p>}
            {t.status === "error" && <p className="ask-error">{t.error}</p>}
            {t.status === "stopped" && <p className="muted small">Stopped.</p>}
            {t.sources.length > 0 && (
              <details className="ask-sources" open={t.status !== "asking"}>
                <summary className="small muted">{t.sources.length} source{t.sources.length === 1 ? "" : "s"}</summary>
                <ol>
                  {t.sources.map((s) => {
                    const cited = t.parts.some((p) => "cite" in p && p.cite === s.n);
                    return (
                      <li key={s.n} value={s.n} className={cited ? "cited" : ""}>
                        <Link to={`/n/${s.noteId}`}>{s.title}</Link>
                        {s.file && <span className="muted small"> (file)</span>}
                        {cited && <span className="muted small"> · cited</span>}
                      </li>
                    );
                  })}
                </ol>
              </details>
            )}
            {t.status === "done" && t.model && <p className="muted tiny">Answered by {t.model}. Check the cited notes for anything important.</p>}
          </div>
        </div>
      ))}
      <div ref={bottom} />

      <form className="ask-box card" onSubmit={(e) => { e.preventDefault(); void ask(draft); }}>
        <textarea
          autoFocus
          rows={2}
          value={draft}
          placeholder={turns.length ? "Ask a follow-up…" : "Ask anything about your notes…"}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask(draft); } }}
        />
        <div className="row">
          <select value={scope} onChange={(e) => setScope(e.target.value)} title="Which notes to ask">
            <option value="">All notebooks</option>
            {searchable.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
          </select>
          <span className="grow" />
          {busy
            ? <button type="button" className="btn" onClick={() => abort.current?.abort()}><Icon name="stop" size={14} /> Stop</button>
            : <button className="btn primary" disabled={!draft.trim()}>Ask</button>}
        </div>
      </form>
      {status?.model && <p className="muted tiny center">Questions and the matching notes are sent to {status.model}. <button className="linkish" onClick={() => nav("/search")}>Plain search</button> stays on this server.</p>}
    </div>
  );
}
