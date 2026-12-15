import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, type TreePage } from "../api";
import { Icon } from "./Icon";
import { applyOrder, placeDrop, type Where } from "../pageOrder";

const DRAG_TYPE = "application/x-racky-page";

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

/**
 * The notebook's pages as a folding tree; the open page and its parents are expanded.
 * With canEdit, pages can be dragged: drop on the top or bottom edge of a page to go before or after it,
 * or on its middle to become one of its sub-pages.
 */
export function PageTree({ notebookId, activeId, compact, title, canEdit, action }: { notebookId: string; activeId?: string; compact?: boolean; title?: string; canEdit?: boolean; action?: ReactNode }) {
  const loaded = useTree(notebookId);
  const [local, setLocal] = useState<TreePage[] | null>(null);
  useEffect(() => setLocal(null), [loaded]);
  const pages = local ?? loaded;
  const tree = useMemo(() => buildTree(pages ?? []), [pages]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; where: Where } | null>(null);
  const [error, setError] = useState("");
  // Expand the path to the open page.
  useEffect(() => {
    if (!loaded || !activeId) return;
    const byId = new Map(loaded.map((p) => [p.id, p]));
    const next: Record<string, boolean> = {};
    for (let p = byId.get(activeId); p?.parentId; p = byId.get(p.parentId)) next[p.parentId] = true;
    setOpen((o) => ({ ...o, ...next }));
  }, [loaded, activeId]);

  if (!pages) return null;
  if (!pages.length) return null;

  const endDrag = () => { setDrag(null); setOver(null); };
  const whereIn = (e: React.DragEvent, hasRoomInside: boolean): Where => {
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    if (!hasRoomInside) return y < 0.5 ? "before" : "after";
    return y < 0.3 ? "before" : y > 0.7 ? "after" : "inside";
  };
  const drop = async (targetId: string, where: Where) => {
    const id = drag;
    endDrag();
    if (!id || !pages) return;
    const plan = placeDrop(pages, id, targetId, where);
    if (!plan) return;
    setError("");
    setLocal(applyOrder(pages, plan.parentId, plan.ids));
    if (where === "inside") setOpen((o) => ({ ...o, [targetId]: true }));
    try {
      await api.reorderPages(notebookId, plan.parentId, plan.ids);
    } catch (err) {
      setError((err as Error).message || "Couldn't move the page");
      setLocal(null);
    }
    // Every tree on screen (sidebar, Pages card, sub-page lists) reloads.
    dispatchEvent(new Event("racky:pages-changed"));
  };

  const render = (nodes: TreeNode[], depth: number) =>
    nodes.map((n) => {
      const mark = over?.id === n.id ? ` drop-${over.where}` : "";
      return (
        <div key={n.id}>
          <div
            className={`tree-row ${n.id === activeId ? "active" : ""}${drag === n.id ? " dragging" : ""}${mark}`}
            style={{ paddingLeft: 6 + depth * 14 }}
            draggable={canEdit || undefined}
            onDragStart={canEdit ? (e) => {
              e.stopPropagation();
              e.dataTransfer.setData(DRAG_TYPE, n.id);
              e.dataTransfer.effectAllowed = "move";
              setDrag(n.id);
            } : undefined}
            onDragEnd={canEdit ? endDrag : undefined}
            onDragOver={canEdit ? (e) => {
              if (!drag || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
              const where = whereIn(e, true);
              if (!placeDrop(pages, drag, n.id, where)) { setOver(null); return; }
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = "move";
              if (over?.id !== n.id || over.where !== where) setOver({ id: n.id, where });
            } : undefined}
            onDragLeave={canEdit ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o?.id === n.id ? null : o)); } : undefined}
            onDrop={canEdit ? (e) => {
              if (!drag) return;
              e.preventDefault();
              e.stopPropagation();
              void drop(n.id, whereIn(e, true));
            } : undefined}
          >
            {n.children.length ? (
              <button className="tree-toggle" aria-label={open[n.id] ? "Collapse" : "Expand"} onClick={() => setOpen((o) => ({ ...o, [n.id]: !o[n.id] }))}>
                <span className={`chev ${open[n.id] ? "down" : ""}`}>›</span>
              </button>
            ) : <span className="tree-toggle" />}
            <Link to={`/n/${n.id}`} className="tree-link" title={canEdit ? `${n.title}\nDrag to reorder` : n.title} draggable={false}>{n.kind === "guide" ? "📘 " : ""}{n.title}</Link>
            {n.pinned && <Icon name="pin" size={11} className="muted" />}
          </div>
          {open[n.id] && render(n.children, depth + 1)}
        </div>
      );
    });
  const body = (
    <div className={`page-tree ${compact ? "compact" : ""}`}>
      {render(tree, 0)}
      {error && <div className="small error">{error}</div>}
    </div>
  );
  return title ? <div className="card notebook-pages"><h3>{title}{action && <span className="notebook-pages-action">{action}</span>}</h3>{body}</div> : body;
}
