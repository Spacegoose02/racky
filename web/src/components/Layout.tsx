import { Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useStore } from "../store";
import { Icon } from "./Icon";
import { NotebookDialog } from "./NotebookDialog";
import { CommandPalette } from "./CommandPalette";
import { PageTree } from "./PageTree";
import { useSavedSearches } from "./SavedSearches";
import { useUnread } from "../pages/InboxPage";
import { api, syncOfflineNow, canWrite, type Notebook } from "../api";
import type { OfflineStatus } from "../offline";

/** Builds a nested tag tree from flat tags like "work/racky". */
function tagTree(tags: { tag: string; count: number }[]) {
  type T = { name: string; path: string; count: number; children: T[] };
  const root: T[] = [];
  for (const { tag, count } of tags) {
    let level = root;
    const parts = tag.split("/");
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let node = level.find((n) => n.name === name);
      if (!node) { node = { name, path, count: 0, children: [] }; level.push(node); }
      node.count += count;
      level = node.children;
    });
  }
  return root;
}

export function Layout() {
  const { me, notebooks, tags, toastMsg, sync } = useStore();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [params] = useSearchParams();
  const loc = useLocation();
  const nav = useNavigate();
  const searchRef = useRef<HTMLInputElement>(null);
  const activeTag = params.get("tag");
  const saved = useSavedSearches();
  const unread = useUnread();

  useEffect(() => setOpen(false), [loc.pathname, loc.search]);

  // Which notebook is open (a notebook page, or the notebook of the open note), for its page tree.
  const [current, setCurrent] = useState<{ noteId?: string; notebookId?: string }>({});
  useEffect(() => {
    const onNote = (e: Event) => setCurrent((e as CustomEvent<{ noteId?: string; notebookId?: string }>).detail);
    addEventListener("racky:current", onNote);
    return () => removeEventListener("racky:current", onNote);
  }, []);
  const nbMatch = loc.pathname.match(/^\/nb\/([^/]+)/);
  const openNbId = nbMatch ? notebooks.find((n) => n.slug === decodeURIComponent(nbMatch[1]!))?.id : loc.pathname.startsWith("/n/") ? current.notebookId : undefined;
  const activeNoteId = loc.pathname.startsWith("/n/") ? current.noteId : undefined;

  // Sidebar sections: your everyday notebooks, guides (repo docs and reference), and what others shared.
  // Pinned ones first, then by title. Each person sorts their own sidebar (see services/sidebar.ts).
  const ordered = [...notebooks].sort((a, b) => Number(!!b.sidebarPinned) - Number(!!a.sidebarPinned) || a.title.localeCompare(b.title));
  const isGuide = (n: Notebook) => n.section === "guides";
  const mineList = ordered.filter((n) => !isGuide(n) && n.role === "owner");
  const sharedList = ordered.filter((n) => !isGuide(n) && n.role !== "owner");
  const guideList = ordered.filter(isGuide);
  const [guidesOpen, setGuidesOpenState] = useState(() => localStorage.getItem("racky.guidesOpen") !== "0");
  const setGuidesOpen = (v: boolean) => { setGuidesOpenState(v); localStorage.setItem("racky.guidesOpen", v ? "1" : "0"); };
  const openGuide = guideList.find((n) => n.id === openNbId);

  // Shortcuts: "/" focuses search, "c" or "n" new memo (focus composer).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]") || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "/") { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === "c" || e.key === "n") {
        const box = document.querySelector<HTMLTextAreaElement>(".composer textarea");
        if (box) { e.preventDefault(); box.focus(); } else if (e.key === "n") nav("/");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav]);

  const renderTags = (nodes: ReturnType<typeof tagTree>, depth = 0) =>
    nodes.map((t) => (
      <div key={t.path}>
        <Link to={`/?tag=${encodeURIComponent(t.path)}`} className={`side-link ${activeTag === t.path ? "active" : ""}`} style={{ paddingLeft: 12 + depth * 14 }}>
          <span className="muted">#</span>{t.name}<span className="grow" /><span className="muted small">{t.count}</span>
        </Link>
        {renderTags(t.children, depth + 1)}
      </div>
    ));

  return (
    <div className={`shell ${open ? "drawer-open" : ""}`}>
      <header className="topbar">
        <button className="icon-btn" onClick={() => setOpen(!open)} aria-label="Menu"><Icon name="menu" /></button>
        <Link to="/" className="brand"><img src="/racky.png" alt="" /> Racky</Link>
      </header>
      <div className="scrim" onClick={() => setOpen(false)} />
      <aside className="sidebar">
        <Link to="/" className="brand hide-mobile"><img src="/racky.png" alt="" /> Racky</Link>
        <form className="search" onSubmit={(e) => { e.preventDefault(); const q = searchRef.current?.value.trim(); if (q) nav(`/search?q=${encodeURIComponent(q)}`); }}>
          <Icon name="search" size={16} />
          <input ref={searchRef} placeholder="Search  ( / )" defaultValue={loc.pathname === "/search" ? params.get("q") ?? "" : ""} key={loc.pathname} />
        </form>
        <nav>
          <NavLink to="/" end className={({ isActive }) => `side-link ${isActive && !activeTag && !params.get("pinned") && !params.get("shared") ? "active" : ""}`}><Icon name="home" size={16} /> All notes</NavLink>
          <NavLink to="/inbox" className="side-link"><Icon name="bell" size={16} /> Inbox<span className="grow" />{unread > 0 && <span className="badge">{unread}</span>}</NavLink>
          <NavLink to="/today" className="side-link"><Icon name="calendar" size={16} /> Today</NavLink>
          <NavLink to="/?pinned=true" className={() => `side-link ${params.get("pinned") ? "active" : ""}`}><Icon name="pin" size={16} /> Pinned</NavLink>
          <NavLink to="/ask" className="side-link"><Icon name="spark" size={16} /> Ask</NavLink>
          <NavLink to="/sites" className="side-link"><Icon name="globe" size={16} /> Docs sites</NavLink>
          <NavLink to="/kb" className="side-link"><Icon name="graph" size={16} /> Knowledge base</NavLink>
          <NavLink to="/trash" className="side-link"><Icon name="trash" size={16} /> Trash</NavLink>
          <NavLink to="/settings" className="side-link"><Icon name="gear" size={16} /> Settings</NavLink>
        </nav>
        {saved.length > 0 && <div className="side-head">Saved searches</div>}
        <nav>
          {saved.map((s) => (
            <Link key={s.id} to={`/search?q=${encodeURIComponent(s.query)}`} title={s.query}
              className={`side-link ${loc.pathname === "/search" && params.get("q") === s.query ? "active" : ""}`}>
              <Icon name="filter" size={15} /> <span className="ellipsis">{s.name}</span>
            </Link>
          ))}
        </nav>
        <div className="side-head">Notebooks <button className="icon-btn" title="New notebook" onClick={() => setDialog(true)}><Icon name="plus" size={16} /></button></div>
        <nav>
          {mineList.map((n) => <NotebookRow key={n.id} n={n} open={openNbId === n.id} activeNoteId={activeNoteId} />)}
        </nav>
        {guideList.length > 0 && (
          <button className="side-head side-toggle" onClick={() => setGuidesOpen(!guidesOpen)} aria-expanded={guidesOpen}>
            <span>Guides <span className="side-count">{guideList.length}</span></span>
            <span className="side-caret" aria-hidden>{guidesOpen ? "▾" : "▸"}</span>
          </button>
        )}
        {guidesOpen && (
          <nav>
            {guideList.map((n) => <NotebookRow key={n.id} n={n} open={openNbId === n.id} activeNoteId={activeNoteId} />)}
          </nav>
        )}
        {/* Keep an open guide visible even while the section is folded. */}
        {!guidesOpen && openGuide && <nav><NotebookRow n={openGuide} open activeNoteId={activeNoteId} /></nav>}
        <div className="side-head">Shared with me</div>
        <nav>
          {sharedList.map((n) => <NotebookRow key={n.id} n={n} open={openNbId === n.id} activeNoteId={activeNoteId} />)}
          <NavLink to="/?shared=1" className={() => `side-link ${params.get("shared") ? "active" : ""}`}><Icon name="link" size={16} /> Shared notes</NavLink>
        </nav>
        {tags.length > 0 && <div className="side-head">Tags</div>}
        <nav className="tags">{renderTags(tagTree(tags))}</nav>
        <div className="grow" />
        {sync && <SyncState s={sync} />}
        {me && <div className="side-foot muted small">Signed in as {me.displayName || me.username}</div>}
      </aside>
      <main className="main"><Suspense fallback={<div className="page-loading" />}><Outlet /></Suspense></main>
      {dialog && <NotebookDialog onClose={() => setDialog(false)} />}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
      <CommandPalette />
    </div>
  );
}

/** Apps: online/offline and unsent changes, at the bottom of the sidebar. */
function SyncState({ s }: { s: OfflineStatus }) {
  const label = !s.online
    ? `Offline${s.pending ? ` · ${s.pending} change${s.pending === 1 ? "" : "s"} to send` : " · notes saved on this device"}`
    : s.syncing ? "Syncing…" : s.pending ? `${s.pending} change${s.pending === 1 ? "" : "s"} to send` : s.lastSync ? "Synced" : "";
  if (!label) return null;
  return (
    <button className={`sync-state ${s.online ? "" : "off"}`} title={s.error ?? (s.lastSync ? `Last sync ${new Date(s.lastSync).toLocaleTimeString()}` : "")} onClick={() => void syncOfflineNow()}>
      <span className="dot" /> {label}
    </button>
  );
}

/** A notebook in the sidebar, with a menu to pin it or move it between Notebooks and Guides. */
function NotebookRow({ n, open, activeNoteId }: { n: Notebook; open: boolean; activeNoteId?: string }) {
  const { refresh, toast } = useStore();
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(false); };
    addEventListener("mousedown", close);
    return () => removeEventListener("mousedown", close);
  }, [menu]);
  const change = async (b: { section?: "notebooks" | "guides"; pinned?: boolean }) => {
    setMenu(false);
    try { await api.setSidebar(n.id, b); await refresh(); } catch (e) { toast((e as Error).message); }
  };
  const mine = n.role === "owner";
  return (
    <div className="side-nb" ref={ref}>
      <NavLink to={`/nb/${n.slug}`} className="side-link">
        <Icon name={mine || n.section === "guides" ? "book" : "users"} size={16} /> <span className="ellipsis">{n.title}</span><span className="grow" />
        {n.sidebarPinned && <Icon name="pin" size={12} className="muted side-pin" />}
        {mine && n.visibility === "public" && <Icon name="globe" size={13} className="muted" />}
        {mine && n.visibility === "shared" && <Icon name="users" size={13} className="muted" />}
        {!mine && !canWrite(n.role) && <span className="muted small">{n.role === "commenter" ? "comment" : "view"}</span>}
      </NavLink>
      <button className="icon-btn side-more" title="Pin or move" aria-label={`Pin or move ${n.title}`} onClick={() => setMenu(!menu)}>
        <Icon name="more" size={14} />
      </button>
      {menu && (
        <div className="menu-pop side-menu" role="menu">
          <button role="menuitem" onClick={() => change({ pinned: !n.sidebarPinned })}>{n.sidebarPinned ? "Unpin" : "Pin to the top"}</button>
          {n.section === "guides"
            ? <button role="menuitem" onClick={() => change({ section: "notebooks" })}>Move to {mine ? "Notebooks" : "Shared with me"}</button>
            : <button role="menuitem" onClick={() => change({ section: "guides" })}>Move to Guides</button>}
        </div>
      )}
      {open && <PageTree notebookId={n.id} activeId={activeNoteId} compact canEdit={canWrite(n.role)} />}
    </div>
  );
}
