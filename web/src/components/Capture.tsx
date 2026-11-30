import { useEffect, useRef, useState } from "react";
import { api, canWrite, serverOrigin, timeAgo, type CaptureHook, type CaptureOverview, type TranscriptionSettings } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** The bookmarklet: opens /clip in a small window and hands it the page's HTML with postMessage. */
function bookmarklet(origin: string) {
  const code = `(()=>{const R=${JSON.stringify(origin)};const w=open(R+"/clip?url="+encodeURIComponent(location.href)+"&title="+encodeURIComponent(document.title),"racky-clip","width=540,height=680");if(!w)return;const s=getSelection();let h="";if(s&&s.rangeCount&&!s.isCollapsed){const d=document.createElement("div");for(let i=0;i<s.rangeCount;i++)d.appendChild(s.getRangeAt(i).cloneContents());h=d.innerHTML}const m={html:document.documentElement.outerHTML,selection:h,selectionText:String(s||"")};const on=e=>{if(e.origin===R&&e.data==="racky-clip-ready"){w.postMessage(m,R);removeEventListener("message",on)}};addEventListener("message",on)})()`;
  return "javascript:" + encodeURIComponent(code);
}

function workerSnippet(url: string) {
  return `export default {
  async email(message) {
    const res = await fetch("${url}", {
      method: "POST",
      headers: { "content-type": "message/rfc822" },
      body: message.raw,
    });
    if (!res.ok) message.setReject("Racky refused it: " + res.status);
  },
};`;
}

/** Settings > Capture: where captured notes go, web clipper, email addresses, voice notes. */
export function CaptureSettings() {
  const { notebooks, toast, me } = useStore();
  const [o, setO] = useState<CaptureOverview | null>(null);
  const [fresh, setFresh] = useState<{ id: string; url: string } | null>(null);
  const [clipToken, setClipToken] = useState<string | null>(null);
  const bm = useRef<HTMLAnchorElement>(null);
  const origin = serverOrigin();
  const load = () => api.capture().then(setO).catch((e) => toast((e as Error).message));
  useEffect(() => { void load(); }, []);
  // React refuses javascript: links in JSX, so the bookmarklet's address is set directly.
  useEffect(() => { bm.current?.setAttribute("href", bookmarklet(origin)); }, [origin, o]);

  if (!o) return null;
  const writable = notebooks.filter((n) => canWrite(n.role) && !n.encryption);
  const emails = o.hooks.filter((h) => h.kind === "email");
  const run = async (f: () => Promise<unknown>, done?: string) => {
    try { await f(); if (done) toast(done); await load(); } catch (e) { toast((e as Error).message); }
  };
  const newAddress = () => run(async () => {
    const h = await api.createEmailHook({});
    setFresh({ id: h.id, url: origin + h.path });
  });
  const rotate = (h: CaptureHook) => {
    if (!confirm("Make a new secret address? The old one stops working, so update your mail service.")) return;
    void run(async () => { const r = await api.rotateHook(h.id); setFresh({ id: r.id, url: origin + r.path }); });
  };

  return (
    <section className="card pad capture" id="capture">
      <h2><Icon name="inbox" /> Capture</h2>
      <p className="muted">Send things to Racky from your browser, your email and your voice. They land in one notebook unless you pick another.</p>
      <label>Captured notes go to<br />
        <select value={o.notebookId ?? ""} onChange={(e) => void run(() => api.setCaptureNotebook(e.target.value || null), "Saved")}>
          <option value="">Inbox (made the first time something arrives)</option>
          {writable.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
        </select>
      </label>

      <h3>Web clipper</h3>
      <p className="muted small">Save the readable part of a page, your selection, or just the link. The source address and date go in the note's properties.</p>
      <div className="row center">
        <a ref={bm} className="btn bookmarklet" onClick={(e) => { e.preventDefault(); toast("Drag this button to your bookmarks bar"); }}>📎 Clip to Racky</a>
        <span className="muted small grow">Bookmarklet: drag it to your bookmarks bar. Works in any browser where you're signed in to Racky.</span>
      </div>
      <div className="row center">
        <a className="btn" href="/racky-clipper.zip" download><Icon name="download" /> Browser extension</a>
        <span className="muted small grow">For Chrome, Edge, Brave and Firefox. Adds a toolbar button and right-click "Clip to Racky". It signs in with an API token.</span>
      </div>
      <details className="small">
        <summary>Install the extension</summary>
        <ol>
          <li>Unzip <code>racky-clipper.zip</code> into a folder you keep.</li>
          <li>Chrome / Edge / Brave: open <code>chrome://extensions</code>, turn on Developer mode, click "Load unpacked" and pick the folder.
            Firefox: open <code>about:debugging</code>, "This Firefox", "Load Temporary Add-on", and pick <code>manifest.json</code>.</li>
          <li>In the extension's options, enter <code>{origin}</code> and a token:
            {" "}{clipToken ? <code className="token">{clipToken}</code> : <button className="btn small" onClick={() => void run(async () => setClipToken((await api.createToken("Web clipper", "write")).token!))}>Make a token for it</button>}
          </li>
        </ol>
      </details>

      <h3>Email to Racky</h3>
      <p className="muted small">Racky gets mail through a secret web address. Point a mail service at it: Cloudflare Email Routing (free, with the
        worker below), Mailgun, Postmark or SendGrid inbound. The subject becomes the title, files are attached, and a subject that starts with
        <code>[notebook-address]</code> files the note there.</p>
      {emails.map((h) => (
        <EmailHook key={h.id} hook={h} url={fresh?.id === h.id ? fresh.url : null} writable={writable} onChange={load} onRotate={() => rotate(h)} />
      ))}
      <button className="btn" onClick={newAddress}><Icon name="plus" /> New email address</button>
      {fresh && (
        <details className="small" open>
          <summary>Cloudflare Email Worker</summary>
          <p className="muted">Create a worker with this code, then in Email Routing send an address (e.g. notes@yourdomain) to the worker.</p>
          <pre className="code-snippet">{workerSnippet(fresh.url)}</pre>
        </details>
      )}
      <p className="muted small">If Racky is behind Tinyauth, let <code>/api/capture/</code> through without sign-in (the secret in the address protects it).</p>

      <h3>Voice notes</h3>
      <p className="muted small">
        The <Icon name="mic" size={14} /> button in the memo box and the note editor records a voice note.
        {o.transcription ? " This server turns speech into text, so the words appear under the recording and search finds them." : " Recordings are saved as audio. An admin can set up speech-to-text below."}
      </p>
      {me?.isAdmin && <Transcription onChange={load} />}
    </section>
  );
}

function EmailHook({ hook, url, writable, onChange, onRotate }: {
  hook: CaptureHook; url: string | null; writable: { id: string; title: string }[]; onChange: () => void; onRotate: () => void;
}) {
  const { toast } = useStore();
  const [senders, setSenders] = useState((hook.config.allowedSenders ?? []).join(", "));
  useEffect(() => setSenders((hook.config.allowedSenders ?? []).join(", ")), [hook.config.allowedSenders]);
  const update = async (b: Parameters<typeof api.updateHook>[1]) => {
    try { await api.updateHook(hook.id, b); toast("Saved"); onChange(); } catch (e) { toast((e as Error).message); }
  };
  return (
    <div className="hook card-inset">
      <div className="row center">
        <b className="grow">{hook.name}</b>
        <span className="muted small">{hook.uses ? `${hook.uses} received, last ${timeAgo(hook.lastUsedAt!)}` : "Nothing received yet"}</span>
        <button className="icon-btn" title="New secret address" onClick={onRotate}><Icon name="refresh" /></button>
        <button className="icon-btn" title="Delete" onClick={async () => {
          if (!confirm("Delete this email address? Mail sent to it will be refused.")) return;
          await api.deleteHook(hook.id); onChange();
        }}><Icon name="trash" /></button>
      </div>
      {url ? (
        <div className="small">Address (shown once, copy it now): <code className="token">{url}</code>{" "}
          <button className="btn small" onClick={() => navigator.clipboard.writeText(url).then(() => toast("Copied"))}>Copy</button></div>
      ) : (
        <div className="muted small">The secret address was shown when it was made. Use <Icon name="refresh" size={12} /> to make a new one.</div>
      )}
      {hook.lastError && <div className="small warn">Last refused: {hook.lastError}</div>}
      <div className="row">
        <label className="grow small">Only accept mail from<br />
          <input value={senders} placeholder="Anyone who has the address" onChange={(e) => setSenders(e.target.value)}
            onBlur={() => { const list = senders.split(/[\s,;]+/).filter(Boolean); if (list.join(", ") !== (hook.config.allowedSenders ?? []).join(", ")) void update({ allowedSenders: list }); }} />
        </label>
        <label className="grow small">Notebook<br />
          <select value={hook.notebookId ?? ""} onChange={(e) => void update({ notebookId: e.target.value || null })}>
            <option value="">Captured notes notebook</option>
            {writable.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}

/** Admin: an OpenAI-compatible speech-to-text service (OpenAI, Groq, or a local Whisper server). */
function Transcription({ onChange }: { onChange: () => void }) {
  const { toast } = useStore();
  const [s, setS] = useState<TranscriptionSettings | null>(null);
  const [form, setForm] = useState({ url: "", model: "", language: "", key: "" });
  useEffect(() => {
    api.transcription().then((r) => { setS(r); setForm({ url: r.url, model: r.model, language: r.language, key: "" }); }).catch(() => {});
  }, []);
  if (!s) return null;
  const save = async () => {
    try {
      const r = await api.saveTranscription({ url: form.url.trim(), model: form.model.trim(), language: form.language.trim(), ...(form.key ? { key: form.key } : {}) });
      setS(r); setForm((f) => ({ ...f, key: "" })); toast(r.enabled ? "Speech-to-text is on" : "Speech-to-text is off"); onChange();
    } catch (e) { toast((e as Error).message); }
  };
  return (
    <details className="small" open={!s.enabled}>
      <summary>Speech-to-text (admins)</summary>
      <p className="muted">Any OpenAI-compatible <code>/audio/transcriptions</code> service: OpenAI (<code>https://api.openai.com/v1</code>, model
        <code>whisper-1</code>), Groq (<code>https://api.groq.com/openai/v1</code>, <code>whisper-large-v3-turbo</code>), or a Whisper server on your
        own machine such as Speaches (<code>http://192.168.1.10:8000/v1</code>), which keeps recordings at home. Leave the address empty to turn it off.</p>
      <div className="row">
        <label className="grow">Address<br /><input value={form.url} placeholder="https://api.openai.com/v1" onChange={(e) => setForm({ ...form, url: e.target.value })} /></label>
        <label>Model<br /><input value={form.model} placeholder="whisper-1" onChange={(e) => setForm({ ...form, model: e.target.value })} /></label>
        <label>Language<br /><input value={form.language} placeholder="auto" size={5} onChange={(e) => setForm({ ...form, language: e.target.value })} /></label>
      </div>
      <div className="row">
        <label className="grow">API key {s.hasKey && <span className="muted">(saved; type a new one to replace it)</span>}<br />
          <input type="password" autoComplete="off" value={form.key} placeholder={s.hasKey ? "••••••••" : "Not needed for most local servers"} onChange={(e) => setForm({ ...form, key: e.target.value })} />
        </label>
        {s.hasKey && <button className="btn" onClick={async () => { setS(await api.saveTranscription({ key: null })); toast("Key removed"); }}>Remove key</button>}
        <button className="btn primary" onClick={save}>Save</button>
      </div>
    </details>
  );
}
