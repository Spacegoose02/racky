import { useEffect, useRef, useState, type ReactNode } from "react";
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

      <ChatApps hooks={o.hooks} writable={writable} onChange={load} />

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
          <span className="muted">A From address is easy to fake, so this only filters mistakes and spam. Keeping the secret address private is what keeps others out.</span>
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

/** Telegram, Discord and a plain chat webhook (Dendrop, Mattermost, scripts). */
function ChatApps({ hooks, writable, onChange }: { hooks: CaptureHook[]; writable: { id: string; title: string }[]; onChange: () => void }) {
  const { toast } = useStore();
  const origin = serverOrigin();
  const [fresh, setFresh] = useState<{ id: string; url: string } | null>(null);
  const [tgToken, setTgToken] = useState("");
  const [dc, setDc] = useState({ applicationId: "", publicKey: "", botToken: "" });
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await f(); if (done) toast(done); onChange(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const chats = hooks.filter((h) => h.kind === "chat");
  const tgs = hooks.filter((h) => h.kind === "telegram");
  const dcs = hooks.filter((h) => h.kind === "discord");
  return (
    <>
      <h3>Chat apps</h3>
      <p className="muted small">Messages, photos, files and voice messages become memos (voice messages get their words written out when speech-to-text
        is on). Start a message with <code>[notebook-address]</code> to file it somewhere else.</p>

      <h4>Dendrop and other chat apps</h4>
      <p className="muted small">A secret address that saves whatever is posted to it. Dendrop's "Save to Racky" button uses it (paste the address
        in Dendrop's settings), and so can Mattermost or Slack outgoing webhooks and scripts.</p>
      {chats.map((h) => (
        <HookCard key={h.id} hook={h} writable={writable} onChange={onChange}
          onRotate={() => { if (confirm("Make a new secret address? The old one stops working.")) void run(async () => { const r = await api.rotateHook(h.id); setFresh({ id: h.id, url: origin + r.path }); }); }}>
          {fresh?.id === h.id ? (
            <div className="small">Address (shown once, copy it now): <code className="token">{fresh.url}</code>{" "}
              <button className="btn small" onClick={() => navigator.clipboard.writeText(fresh.url).then(() => toast("Copied"))}>Copy</button></div>
          ) : <div className="muted small">The address was shown when it was made. Use <Icon name="refresh" size={12} /> for a new one.</div>}
        </HookCard>
      ))}
      <button className="btn" disabled={busy} onClick={() => void run(async () => { const r = await api.createChatHook({ name: "Dendrop" }); setFresh({ id: r.id, url: origin + r.path }); })}>
        <Icon name="plus" /> New chat address
      </button>
      {fresh && chats.some((h) => h.id === fresh.id) && (
        <details className="small">
          <summary>Post to it yourself</summary>
          <pre className="code-snippet">{`curl -X POST ${fresh.url} \\
  -H "content-type: application/json" \\
  -d '{"text": "Hello from a script", "author": "me"}'`}</pre>
          <p className="muted">JSON fields: <code>text</code>, <code>author</code>, <code>channel</code>, <code>url</code>, and <code>attachments</code> as
            <code>{`[{ "filename", "contentType", "content": base64 }]`}</code> or <code>{`[{ "url" }]`}</code>. The answer's <code>text</code> says what was saved.</p>
        </details>
      )}

      <h4>Telegram</h4>
      {tgs.map((h) => (
        <HookCard key={h.id} hook={h} writable={writable} onChange={onChange}
          onRotate={() => { if (confirm("Unlink the chat and make a new code?")) void run(() => api.relinkHook(h.id)); }} rotateTitle="Unlink and make a new code">
          {h.config.chatId ? <div className="small">Linked to <b>{String(h.config.chatName ?? h.config.chatId)}</b>. Send the bot anything.</div> : (
            <div className="small">Open <a href={`https://t.me/${String(h.config.botName)}?start=${String(h.config.linkCode)}`} target="_blank" rel="noreferrer">t.me/{String(h.config.botName)}</a> and
              press Start, or send it <code>/start {String(h.config.linkCode)}</code>. The first chat to do that is the only one it listens to.</div>
          )}
        </HookCard>
      ))}
      {!tgs.length && (
        <>
          <p className="muted small">Make a bot: message <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>, send <code>/newbot</code>, and paste the
            token it gives you. Racky asks Telegram for new messages, so this works even when Racky isn't reachable from the internet.</p>
          <div className="row">
            <input className="grow" type="password" autoComplete="off" placeholder="123456789:AAE…" value={tgToken} onChange={(e) => setTgToken(e.target.value)} />
            <button className="btn primary" disabled={busy || !tgToken.trim()} onClick={() => void run(async () => { await api.createTelegram({ botToken: tgToken.trim() }); setTgToken(""); }, "Telegram bot connected")}>Connect</button>
          </div>
        </>
      )}

      <h4>Discord</h4>
      {dcs.map((h) => (
        <HookCard key={h.id} hook={h} writable={writable} onChange={onChange}
          onRotate={() => { if (confirm("Unlink everyone and make a new code?")) void run(() => api.relinkHook(h.id)); }} rotateTitle="Unlink and make a new code">
          <div className="small">Interactions Endpoint URL (paste it in the Developer Portal, General Information): <code className="token">{`${origin}/api/capture/discord/${h.id}`}</code></div>
          <div className="small">Then in Discord run <code>/racky-link code:{String(h.config.linkCode)}</code>. {Array.isArray(h.config.userIds) && h.config.userIds.length ? `${h.config.userIds.length} account linked.` : "No one is linked yet."}</div>
          <div className="muted small">Save with <code>/note</code>, or right-click a message, Apps, Save to Racky.</div>
        </HookCard>
      ))}
      {!dcs.length && (
        <details className="small">
          <summary>Connect a Discord app</summary>
          <ol>
            <li>In the <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Developer Portal</a>, create an application. Copy its Application ID and Public Key.</li>
            <li>Under Bot, reset and copy the token. Under Installation, add it to your account or a server (scope <code>applications.commands</code>).</li>
            <li>Paste them here. Racky registers <code>/note</code>, <code>/racky-link</code> and "Save to Racky", and shows the address to paste back as the Interactions Endpoint URL.
              Discord must be able to reach Racky for this one, so let <code>/api/capture/</code> through Tinyauth.</li>
          </ol>
          <div className="row">
            <input placeholder="Application ID" value={dc.applicationId} onChange={(e) => setDc({ ...dc, applicationId: e.target.value })} />
            <input className="grow" placeholder="Public Key" value={dc.publicKey} onChange={(e) => setDc({ ...dc, publicKey: e.target.value })} />
          </div>
          <div className="row">
            <input className="grow" type="password" autoComplete="off" placeholder="Bot token" value={dc.botToken} onChange={(e) => setDc({ ...dc, botToken: e.target.value })} />
            <button className="btn primary" disabled={busy || !dc.applicationId || !dc.publicKey || !dc.botToken}
              onClick={() => void run(async () => { await api.createDiscord({ applicationId: dc.applicationId.trim(), publicKey: dc.publicKey.trim(), botToken: dc.botToken.trim() }); setDc({ applicationId: "", publicKey: "", botToken: "" }); }, "Discord connected")}>Connect</button>
          </div>
        </details>
      )}
    </>
  );
}

function HookCard({ hook, writable, onChange, onRotate, rotateTitle = "New secret address", children }: {
  hook: CaptureHook; writable: { id: string; title: string }[]; onChange: () => void; onRotate: () => void; rotateTitle?: string; children: ReactNode;
}) {
  const { toast } = useStore();
  return (
    <div className="hook card-inset">
      <div className="row center">
        <b className="grow">{hook.name}</b>
        <span className="muted small">{hook.uses ? `${hook.uses} saved, last ${timeAgo(hook.lastUsedAt!)}` : "Nothing saved yet"}</span>
        <button className="icon-btn" title={rotateTitle} onClick={onRotate}><Icon name="refresh" /></button>
        <button className="icon-btn" title="Delete" onClick={async () => {
          if (!confirm(`Disconnect ${hook.name}?`)) return;
          await api.deleteHook(hook.id); onChange();
        }}><Icon name="trash" /></button>
      </div>
      {children}
      {hook.lastError && <div className="small warn">Last problem: {hook.lastError}</div>}
      <label className="small">Notebook<br />
        <select value={hook.notebookId ?? ""} onChange={async (e) => {
          try { await api.updateHook(hook.id, { notebookId: e.target.value || null }); toast("Saved"); onChange(); } catch (err) { toast((err as Error).message); }
        }}>
          <option value="">Captured notes notebook</option>
          {writable.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
        </select>
      </label>
    </div>
  );
}
