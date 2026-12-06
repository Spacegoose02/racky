import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, type Note, type Template, canWrite } from "../api";
import { localDate, localTime, shiftDate } from "../query";
import { useSavedSearches } from "./SavedSearches";
import { useStore } from "../store";
import { THEMES, setTheme } from "../theme";
import { Icon } from "./Icon";

interface Item { id: string; label: string; hint?: string; icon: string; run: () => void; keywords?: string }

/** Ctrl+K (Cmd+K on a Mac): jump to any page, notebook or note, run a command or switch theme. */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((o) => !o); }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("racky:palette", onOpen);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("racky:palette", onOpen); };
  }, []);
  return open ? <Palette onClose={() => setOpen(false)} /> : null;
}

function Palette({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const { notebooks, tags, toast, refresh } = useStore();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [titles, setTitles] = useState<{ id: string; title: string; nb: string }[]>([]);
  const [found, setFound] = useState<Note[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const saved = useSavedSearches();
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    api.templates().then(setTemplates).catch(() => {});
    api.kb().then((kb) => setTitles(kb.notebooks.flatMap((b) => b.notes.map((n) => ({ id: n.id, title: n.title, nb: b.title }))))).catch(() => {});
  }, []);
  // Full-text search once the title matches run out.
  useEffect(() => {
    if (q.trim().length < 3) { setFound([]); return; }
    const t = setTimeout(() => api.search(q.trim()).then(setFound).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [q]);

  const go = (to: string) => () => { nav(to); onClose(); };
  const commands: Item[] = useMemo(() => {
    const writable = notebooks.find((n) => n.role === "owner") ?? notebooks.find((n) => n.role === "editor");
    return [
      { id: "new", label: "New note", icon: "plus", keywords: "create write add", run: async () => {
        if (!writable) return;
        try { const n = await api.createNote({ notebookId: writable.id, content: "# ", kind: "note" }); refresh(); nav(`/n/${n.id}`); } catch (e) { toast((e as Error).message); }
        onClose();
      } },
      { id: "memo", label: "New memo", icon: "edit", keywords: "quick capture compose", run: () => { nav("/"); onClose(); setTimeout(() => document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(), 100); } },
      { id: "today", label: "Today's note", icon: "calendar", keywords: "daily journal day", run: go("/today") },
      { id: "yesterday", label: "Yesterday's note", icon: "calendar", keywords: "daily journal day", run: go(`/daily/${shiftDate(localDate(), -1)}`) },
      { id: "inbox", label: "Inbox", icon: "bell", keywords: "mentions comments notifications", run: go("/inbox") },
      { id: "home", label: "All notes", icon: "home", run: go("/") },
      { id: "graph", label: "Graph view", icon: "graph", keywords: "links map network wiki", run: go("/graph") },
      { id: "kb", label: "Knowledge base", icon: "graph", keywords: "wiki links pages", run: go("/kb") },
      { id: "pinned", label: "Pinned notes", icon: "pin", run: go("/?pinned=true") },
      { id: "shared", label: "Shared with me", icon: "users", run: go("/?shared=1") },
      { id: "search", label: "Search", icon: "search", keywords: "find", run: go("/search") },
      { id: "sites", label: "Docs sites", icon: "globe", keywords: "repos documentation github forgejo site landing", run: go("/sites") },
      { id: "ask", label: "Ask your notes", icon: "spark", keywords: "ai question answer claude chat", run: go("/ask") },
      { id: "trash", label: "Trash", icon: "trash", keywords: "deleted", run: go("/trash") },
      { id: "settings", label: "Settings", icon: "gear", keywords: "account tokens users preferences", run: go("/settings") },
      ...saved.map((x) => ({ id: `saved-${x.id}`, label: x.name, hint: "Saved search", icon: "filter", keywords: `search filter ${x.query}`, run: go(`/search?q=${encodeURIComponent(x.query)}`) })),
      ...templates.map((tp) => ({ id: `tpl-${tp.id}`, label: `New from template: ${tp.title}`, icon: "template", keywords: "template create new", run: async () => {
        // Into the template's own notebook if you can write there, otherwise your first notebook.
        const own = notebooks.find((n) => n.id === tp.notebookId && canWrite(n.role));
        const target = own ?? writable;
        if (!target) return;
        try {
          const n = await api.fromTemplate({ templateId: tp.id, notebookId: target.id, date: localDate(), time: localTime() });
          refresh(); nav(`/n/${n.id}`);
        } catch (e) { toast((e as Error).message); }
        onClose();
      } })),
      ...THEMES.map((t) => ({ id: `theme-${t.id}`, label: `Theme: ${t.name}`, hint: t.hint, icon: "smile", keywords: "appearance colour color look", run: () => { setTheme(t.id); onClose(); } })),
    ];
  }, [notebooks, nav, onClose, refresh, toast, saved, templates]);

  const items: Item[] = useMemo(() => {
    const s = q.trim().toLowerCase();
    const match = (text: string) => !s || s.split(/\s+/).every((w) => text.toLowerCase().includes(w));
    const cmds = commands.filter((c) => match(`${c.label} ${c.keywords ?? ""}`));
    const books = notebooks.filter((n) => match(n.title)).map((n) => ({ id: `nb-${n.id}`, label: n.title, hint: "Notebook", icon: "book", run: go(`/nb/${n.slug}`) }));
    const tagItems = s ? tags.filter((t) => match("#" + t.tag)).slice(0, 5).map((t) => ({ id: `tag-${t.tag}`, label: `#${t.tag}`, hint: `${t.count} notes`, icon: "hash", run: go(`/?tag=${encodeURIComponent(t.tag)}`) })) : [];
    const pages = (s ? titles.filter((t) => match(t.title)) : []).slice(0, 12).map((t) => ({ id: `n-${t.id}`, label: t.title, hint: t.nb, icon: "edit", run: go(`/n/${t.id}`) }));
    const seen = new Set(pages.map((p) => p.id));
    const text = found.filter((n) => !seen.has(`n-${n.id}`)).slice(0, 8).map((n) => ({ id: `f-${n.id}`, label: n.title, hint: "Contains your words", icon: "search", run: go(`/n/${n.id}`) }));
    // Something that reads like a question can go straight to Ask.
    const question = /\?$/.test(s) || s.split(/\s+/).length >= 4
      ? [{ id: "ask-q", label: `Ask: ${q.trim()}`, hint: "Answer from your notes", icon: "spark", run: go(`/ask?q=${encodeURIComponent(q.trim())}`) }]
      : [];
    return s ? [...question, ...pages, ...cmds, ...books, ...tagItems, ...text] : [...cmds.slice(0, 10), ...books];
  }, [q, commands, notebooks, tags, titles, found]);

  useEffect(() => setSel(0), [q]);
  useEffect(() => { list.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" }); }, [sel]);

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette card" role="dialog" aria-label="Command palette">
        <div className="palette-input">
          <Icon name="search" size={16} />
          <input
            autoFocus placeholder="Go to a note, notebook or command…" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") { e.preventDefault(); onClose(); }
              else if (e.key === "ArrowDown") { e.preventDefault(); setSel((i) => Math.min(i + 1, items.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel((i) => Math.max(i - 1, 0)); }
              else if (e.key === "Enter") { e.preventDefault(); items[sel]?.run(); }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <ul ref={list} className="palette-list" role="listbox">
          {items.map((it, i) => (
            <li key={it.id} role="option" aria-selected={i === sel} className={i === sel ? "on" : ""} onMouseMove={() => setSel(i)} onClick={() => it.run()}>
              <Icon name={it.icon} size={15} />
              <span className="palette-label">{it.label}</span>
              {it.hint && <span className="muted small">{it.hint}</span>}
            </li>
          ))}
          {!items.length && <li className="muted">Nothing matches "{q}"</li>}
        </ul>
        <div className="palette-foot muted small">↑↓ to move · Enter to open · Ctrl+K anywhere</div>
      </div>
    </div>
  );
}
