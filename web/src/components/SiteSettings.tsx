import { useEffect, useState } from "react";
import { api, serverOrigin, timeAgo, type Note, type Notebook, type Site, type SiteTheme, type SiteVersion } from "../api";
import { THEMES } from "../theme";
import { Icon } from "./Icon";
import { useStore } from "../store";

const SITE_THEMES: { id: SiteTheme; name: string }[] = [
  { id: "visitor", name: "Visitor's own theme" },
  ...THEMES.filter((t) => t.id !== "system").map((t) => ({ id: t.id as SiteTheme, name: t.name })),
];

/** How a public notebook looks as a doc site, its own domain, and frozen versions. */
export function SiteSettings({ notebook }: { notebook: Notebook }) {
  const { toast } = useStore();
  const [site, setSite] = useState<Site | null>(null);
  const [versions, setVersions] = useState<SiteVersion[]>([]);
  const [pages, setPages] = useState<Pick<Note, "id" | "title">[]>([]);
  const [label, setLabel] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const isOwner = notebook.role === "owner";

  useEffect(() => {
    api.site(notebook.id).then((r) => { setSite(r.site); setVersions(r.versions); }).catch(() => {});
    api.tree(notebook.id).then(setPages).catch(() => {});
  }, [notebook.id]);

  if (!site) return null;
  const save = async (patch: Partial<Site>) => {
    setSite({ ...site, ...patch });
    try {
      const r = await api.updateSite(notebook.id, patch);
      setSite(r.site);
    } catch (e) { toast((e as Error).message); }
  };
  const publish = async () => {
    if (!label.trim()) return;
    setBusy(true);
    try {
      const v = await api.publishVersion(notebook.id, label.trim(), notes.trim() || undefined);
      setVersions((vs) => [v, ...vs]);
      setLabel(""); setNotes("");
      toast(`Published ${v.label} (${v.pages} pages)`);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const remove = async (v: SiteVersion) => {
    if (!confirm(`Delete version ${v.label}? Links to it will stop working.`)) return;
    try {
      await api.deleteVersion(notebook.id, v.label);
      setVersions((vs) => vs.filter((x) => x.label !== v.label));
    } catch (e) { toast((e as Error).message); }
  };
  const live = `${serverOrigin()}/${notebook.slug}`;

  return (
    <details className="transfer site-settings">
      <summary><b className="small">Doc site</b> <span className="muted small">title, logo, theme, domain, versions</span></summary>
      <div className="grid2">
        <label>Logo<input disabled={!isOwner} value={site.logo ?? ""} placeholder="🦝" maxLength={16} onChange={(e) => setSite({ ...site, logo: e.target.value })} onBlur={(e) => save({ logo: e.target.value })} /></label>
        <label>Site title<input disabled={!isOwner} value={site.title ?? ""} placeholder={notebook.title} onChange={(e) => setSite({ ...site, title: e.target.value })} onBlur={(e) => save({ title: e.target.value })} /></label>
      </div>
      <label>Theme
        <select disabled={!isOwner} value={site.theme} onChange={(e) => save({ theme: e.target.value as SiteTheme })}>
          {SITE_THEMES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <label>Home page
        <select disabled={!isOwner} value={site.homeNoteId ?? ""} onChange={(e) => save({ homeNoteId: e.target.value || null })}>
          <option value="">First page</option>
          {pages.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select>
      </label>
      <label>Footer <span className="muted small">(Markdown)</span>
        <textarea disabled={!isOwner} rows={2} value={site.footer ?? ""} placeholder="© 2026 · [Contact](mailto:…)" onChange={(e) => setSite({ ...site, footer: e.target.value })} onBlur={(e) => save({ footer: e.target.value })} />
      </label>
      <label>Custom domain
        <input disabled={!isOwner} value={site.domain ?? ""} placeholder="docs.example.com" onChange={(e) => setSite({ ...site, domain: e.target.value })} onBlur={(e) => save({ domain: e.target.value || null })} />
        <span className="muted small">Point the domain at this Racky server (same reverse proxy, no sign-in in front). That address then shows only this site.</span>
      </label>
      <div className="site-versions">
        <b className="small">Versions</b>
        <span className="muted small">A version freezes the public pages as they are now, at {live}/v/<i>label</i>. The live pages keep changing.</span>
        <div className="row">
          <input value={label} placeholder="v1.0" maxLength={40} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && publish()} />
          <input value={notes} placeholder="What changed (optional)" onChange={(e) => setNotes(e.target.value)} />
          <button className="btn small" disabled={busy || !label.trim()} onClick={publish}>Publish</button>
        </div>
        {versions.map((v) => (
          <div key={v.label} className="row small">
            <a href={`${live}/v/${encodeURIComponent(v.label)}`} target="_blank" rel="noreferrer"><b>{v.label}</b></a>
            <span className="muted">{timeAgo(v.createdAt)}{v.pages !== undefined ? ` · ${v.pages} pages` : ""}{v.notes ? ` · ${v.notes}` : ""}</span>
            <span className="grow" />
            {isOwner && <button className="icon-btn" title={`Delete ${v.label}`} onClick={() => remove(v)}><Icon name="trash" size={14} /></button>}
          </div>
        ))}
      </div>
    </details>
  );
}
