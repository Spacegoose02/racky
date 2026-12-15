/** Pure helpers for dragging pages around the page tree (shared with tests). */
import type { TreePage } from "./api";

export type Where = "before" | "after" | "inside";
/**
 * Where a dragged page lands: the new parent and the full order of that parent's pages.
 * Null when the drop makes no sense (onto itself or one of its own sub-pages).
 */
export function placeDrop(pages: TreePage[], dragId: string, targetId: string, where: Where): { parentId: string | null; ids: string[] } | null {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const target = byId.get(targetId);
  if (!byId.has(dragId) || !target) return null;
  for (let p: TreePage | undefined = target; p; p = p.parentId ? byId.get(p.parentId) : undefined) if (p.id === dragId) return null;
  const parentId = where === "inside" ? target.id : target.parentId;
  // A page whose parent is hidden shows at the top level, so treat it as top level here too.
  const parentOf = (p: TreePage) => (p.parentId && byId.has(p.parentId) ? p.parentId : null);
  const ids = pages.filter((p) => parentOf(p) === parentId && p.id !== dragId).map((p) => p.id);
  const at = where === "inside" ? ids.length : ids.indexOf(target.id) + (where === "after" ? 1 : 0);
  ids.splice(at, 0, dragId);
  return { parentId, ids };
}

/** The pages with one parent's pages put in the given order (for showing a drop before the server answers). */
export function applyOrder(pages: TreePage[], parentId: string | null, ids: string[]): TreePage[] {
  const pos = new Map(ids.map((id, i) => [id, i]));
  const moved = pages.map((p) => (pos.has(p.id) ? { ...p, parentId, position: pos.get(p.id)! } : p));
  return [...moved].sort((a, b) => (a.position ?? 1e15) - (b.position ?? 1e15) || a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
}

