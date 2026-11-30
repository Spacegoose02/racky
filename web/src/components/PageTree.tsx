import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, type TreePage } from "../api";
import { Icon } from "./Icon";

export type TreeNode = TreePage & { children: TreeNode[] };

export function buildTree(pages: TreePage[]): TreeNode[] {
  const byId = new Map(pages.map((p) => [p.id, { ...p, children: [] as TreeNode[] }]));
  const roots: TreeNode[] = [];
  for (const p of byId.values()) (p.parentId && byId.get(p.parentId) ? byId.get(p.parentId)!.children : roots).push(p);
  return roots;
}

/** Fetches a notebook's pages and keeps them fresh (after syncs and saves). */
export function useTree(notebookId: string | undefined) {
  const [pages, setPages] = useState<TreePage[] | null>(null);
  const load = useCallback(() => { if (notebookId) api.tree(notebookId).then(setPages).catch(() => setPages(null)); }, [notebookId]);
  useEffect(() => {
    setPages(null);
    load();
    addEventListener("racky:synced", load);
    addEventListener("racky:pages-changed", load);
    return () => { removeEventListener("racky:synced", load); removeEventListener("racky:pages-changed", load); };
  }, [load]);
  return pages;
}

/** The notebook's pages as a folding tree; the open page and its parents are expanded. */
export function PageTree({ notebookId, activeId, compact, title }: { notebookId: string; activeId?: string; compact?: boolean; title?: string }) {
  const pages = useTree(notebookId);
  const tree = useMemo(() => buildTree(pages ?? []), [pages]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  // Expand the path to the open page.
  useEffect(() => {
    if (!pages || !activeId) return;
    const byId = new Map(pages.map((p) => [p.id, p]));
    const next: Record<string, boolean> = {};
    for (let p = byId.get(activeId); p?.parentId; p = byId.get(p.parentId)) next[p.parentId] = true;
    setOpen((o) => ({ ...o, ...next }));
  }, [pages, activeId]);

  if (!pages) return null;
  if (!pages.length) return null;
  const render = (nodes: TreeNode[], depth: number) =>
    nodes.map((n) => (
      <div key={n.id}>
        <div className={`tree-row ${n.id === activeId ? "active" : ""}`} style={{ paddingLeft: 6 + depth * 14 }}>
          {n.children.length ? (
            <button className="tree-toggle" aria-label={open[n.id] ? "Collapse" : "Expand"} onClick={() => setOpen((o) => ({ ...o, [n.id]: !o[n.id] }))}>
              <span className={`chev ${open[n.id] ? "down" : ""}`}>›</span>
            </button>
          ) : <span className="tree-toggle" />}
          <Link to={`/n/${n.id}`} className="tree-link" title={n.title}>{n.kind === "guide" ? "📘 " : ""}{n.title}</Link>
          {n.pinned && <Icon name="pin" size={11} className="muted" />}
        </div>
        {open[n.id] && render(n.children, depth + 1)}
      </div>
    ));
  const body = <div className={`page-tree ${compact ? "compact" : ""}`}>{render(tree, 0)}</div>;
  return title ? <div className="card notebook-pages"><h3>{title}</h3>{body}</div> : body;
}
