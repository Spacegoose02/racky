import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type AiSettings as Ai } from "../api";
import { useStore } from "../store";

const MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

/** Admin: which language model answers questions on the Ask page. */
export function AiSettings() {
  const { me, toast } = useStore();
  const [s, setS] = useState<Ai | null>(null);
  const [form, setForm] = useState({ provider: "" as Ai["provider"], url: "", model: "", effort: "" as Ai["effort"], key: "" });
  useEffect(() => {
    if (!me?.isAdmin) return;
    api.aiSettings().then((r) => { setS(r); setForm({ provider: r.provider, url: r.url, model: r.model, effort: r.effort, key: "" }); }).catch(() => {});
  }, [me?.isAdmin]);
  if (!me?.isAdmin || !s) return null;

  const pick = (provider: Ai["provider"]) =>
    setForm((f) => ({
      ...f,
      provider,
      model: provider === "anthropic" ? (MODELS.includes(f.model) ? f.model : MODELS[0]!) : provider === "openai" ? (MODELS.includes(f.model) ? "" : f.model) : f.model,
      url: provider === "anthropic" ? "" : f.url,
    }));
  const save = async () => {
    try {
      const r = await api.saveAi({ provider: form.provider, url: form.url.trim(), model: form.model.trim(), effort: form.effort, ...(form.key ? { key: form.key } : {}) });
      setS(r); setForm((f) => ({ ...f, key: "" }));
      toast(r.enabled ? "Ask is on" : form.provider ? "Saved, but it needs a key (or address and model) before it works" : "Ask is off");
    } catch (e) { toast((e as Error).message); }
  };

  return (
    <section className="card pad" id="ai">
      <h2>AI answers (admins)</h2>
      <p className="muted small">
        Powers <Link to="/ask">Ask</Link>: a question goes in, Racky finds the notes that match, and the model answers from them with links back to each note.
        Only the matching notes of the person asking are sent, never encrypted notebooks. Nothing leaves this server until you pick a model here.
      </p>
      <div className="row">
        <label>Model service<br />
          <select value={form.provider} onChange={(e) => pick(e.target.value as Ai["provider"])}>
            <option value="">Off</option>
            <option value="anthropic">Claude (Anthropic API)</option>
            <option value="openai">A local or OpenAI-compatible model</option>
          </select>
        </label>
      </div>

      {form.provider === "anthropic" && (
        <>
          <p className="muted small">Get a key at <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer noopener">platform.claude.com</a>.
            Claude cites the exact sentences it used. If Claude declines a question, the API tries its default fallback model automatically.</p>
          <div className="row">
            <label>Model<br />
              <input list="ai-models" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
              <datalist id="ai-models">{MODELS.map((m) => <option key={m} value={m} />)}</datalist>
            </label>
            <label>Effort<br />
              <select value={form.effort} onChange={(e) => setForm({ ...form, effort: e.target.value as Ai["effort"] })}>
                <option value="">Default</option>
                <option value="low">Low (fastest)</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="xhigh">Extra high</option>
                <option value="max">Max (slowest)</option>
              </select>
            </label>
          </div>
        </>
      )}

      {form.provider === "openai" && (
        <>
          <p className="muted small">Any server with an OpenAI-style <code>/chat/completions</code>: Ollama (<code>http://192.168.1.10:11434/v1</code>),
            LM Studio (<code>http://localhost:1234/v1</code>), llama.cpp, vLLM, or OpenRouter. A model on your own machine keeps your notes at home.
            Smaller models cite less reliably.</p>
          <div className="row">
            <label className="grow">Address<br /><input value={form.url} placeholder="http://localhost:11434/v1" onChange={(e) => setForm({ ...form, url: e.target.value })} /></label>
            <label>Model<br /><input value={form.model} placeholder="llama3.1:8b" onChange={(e) => setForm({ ...form, model: e.target.value })} /></label>
          </div>
        </>
      )}

      {form.provider !== "" && (
        <div className="row">
          <label className="grow">API key {s.hasKey && <span className="muted">(saved; type a new one to replace it)</span>}<br />
            <input type="password" autoComplete="off" value={form.key}
              placeholder={s.hasKey ? "••••••••" : form.provider === "anthropic" ? "sk-ant-…" : "Not needed for most local servers"}
              onChange={(e) => setForm({ ...form, key: e.target.value })} />
          </label>
          {s.hasKey && <button className="btn" onClick={async () => { setS(await api.saveAi({ key: null })); toast("Key removed"); }}>Remove key</button>}
        </div>
      )}
      <div className="row">
        <span className="grow muted small">{s.enabled ? `On: ${s.provider === "anthropic" ? "Claude" : s.url}, ${s.model}` : "Off"}</span>
        <button className="btn primary" onClick={save}>Save</button>
      </div>
    </section>
  );
}

/** Admin: add the demo notebooks (doc site, project board, AI playground, repo docs). */
export function DemoContent() {
  const { me, toast, refresh } = useStore();
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ title: string; slug: string }[] | null>(null);
  const [publicSite, setPublicSite] = useState(true);
  if (!me?.isAdmin) return null;
  const add = async () => {
    setBusy(true);
    try {
      const r = await api.addDemo({ publicSite });
      setMade(r.made);
      refresh();
      toast(r.made.length ? `Added ${r.made.length} demo notebook${r.made.length === 1 ? "" : "s"}` : "The demo notebooks are already here");
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="card pad" id="demo">
      <h2>Demo content (admins)</h2>
      <p className="muted small">
        Adds notebooks that show what Racky can do, written about your own projects: <b>Homelab Apps</b> (a doc site with
        nested pages, callouts and a diagram), <b>Project Tracker</b> (board, table and calendar views), <b>AI Playground</b>
        (a sandbox with practice tasks for AI agents over MCP) and <b>Wavelength docs</b> / <b>Raccboard docs</b> (kept in sync
        from GitHub). Notebooks that already exist are left alone; delete any of them like a normal notebook.
      </p>
      <div className="row">
        <label><input type="checkbox" checked={publicSite} onChange={(e) => setPublicSite(e.target.checked)} /> Make Homelab Apps a public site</label>
        <span className="grow" />
        <button className="btn primary" disabled={busy} onClick={add}>{busy ? "Adding…" : "Add demo notebooks"}</button>
      </div>
      {made && made.length > 0 && (
        <p className="small">Added: {made.map((n, i) => <span key={n.slug}>{i > 0 && ", "}<Link to={`/nb/${n.slug}`}>{n.title}</Link></span>)}</p>
      )}
    </section>
  );
}
