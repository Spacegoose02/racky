import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { nextSeq } from "../db.js";
import { forbidden } from "../util.js";
import { requireNotebook } from "./notebooks.js";

/**
 * Where each person keeps a notebook in their sidebar: "notebooks" (everyday ones) or "guides" (reference
 * material, such as docs pulled in from GitHub or Forgejo), and whether it is pinned to the top of its section.
 * Per person, so sharing a notebook doesn't move it in anyone else's sidebar.
 * Without a choice, notebooks fed by a repo source are guides and everything else is a notebook.
 */

export type Section = "notebooks" | "guides";
export interface SidebarPlace { section: Section; sidebarPinned: boolean }

export const SidebarInput = z.object({
  section: z.enum(["notebooks", "guides"]).nullable().optional(),
  pinned: z.boolean().optional(),
});

/** Sidebar place of each notebook for one person, in one pass. */
export function sidebarPlaces(ctx: Ctx, userId: string, notebookIds: string[]): Map<string, SidebarPlace> {
  const out = new Map<string, SidebarPlace>();
  if (!notebookIds.length) return out;
  const chosen = new Map(
    (ctx.db.prepare("SELECT notebook_id, section, pinned FROM notebook_sidebar WHERE user_id = ?").all(userId) as
      { notebook_id: string; section: Section | null; pinned: number }[]).map((r) => [r.notebook_id, r]),
  );
  const fromRepo = new Set(
    (ctx.db.prepare("SELECT DISTINCT notebook_id FROM sources").all() as { notebook_id: string }[]).map((r) => r.notebook_id),
  );
  for (const id of notebookIds) {
    const c = chosen.get(id);
    out.set(id, { section: c?.section ?? (fromRepo.has(id) ? "guides" : "notebooks"), sidebarPinned: !!c?.pinned });
  }
  return out;
}

export function withSidebar<T extends { id: string }>(ctx: Ctx, actor: Actor, views: T[]): (T & SidebarPlace)[] {
  const places = sidebarPlaces(ctx, actor.user.id, views.map((v) => v.id));
  return views.map((v) => ({ ...v, ...places.get(v.id)! }));
}

/** Move a notebook between Notebooks and Guides (null = automatic) or pin it, for the signed-in person only. */
export function setSidebar(ctx: Ctx, actor: Actor, idOrSlug: string, input: z.infer<typeof SidebarInput>) {
  if (actor.scope === "read") throw forbidden("token is read-only");
  const { nb } = requireNotebook(ctx, actor, idOrSlug, "read");
  const cur = ctx.db.prepare("SELECT section, pinned FROM notebook_sidebar WHERE user_id = ? AND notebook_id = ?")
    .get(actor.user.id, nb.id) as { section: Section | null; pinned: number } | undefined;
  const section = input.section !== undefined ? input.section : cur?.section ?? null;
  const pinned = input.pinned !== undefined ? input.pinned : !!cur?.pinned;
  ctx.db.transaction(() => {
    if (section === null && !pinned) {
      ctx.db.prepare("DELETE FROM notebook_sidebar WHERE user_id = ? AND notebook_id = ?").run(actor.user.id, nb.id);
    } else {
      ctx.db.prepare(
        `INSERT INTO notebook_sidebar (user_id, notebook_id, section, pinned) VALUES (?,?,?,?)
         ON CONFLICT(user_id, notebook_id) DO UPDATE SET section = excluded.section, pinned = excluded.pinned`,
      ).run(actor.user.id, nb.id, section, pinned ? 1 : 0);
    }
    // Apps pick the change up on their next sync.
    ctx.db.prepare("UPDATE notebooks SET seq = ? WHERE id = ?").run(nextSeq(ctx.db), nb.id);
  })();
  return sidebarPlaces(ctx, actor.user.id, [nb.id]).get(nb.id)!;
}
