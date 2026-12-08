// End-to-end encrypted notebooks, the parts the server takes part in without being able to read anything:
// handing a notebook's scrambled text to its owner's browser, and swapping in the same text re-encrypted
// under a new passphrase in one transaction (see docs/encryption.md).
import { z } from "zod";
import type { Actor, Ctx } from "./context.js";
import { nextSeq } from "../db.js";
import { HttpError, badRequest, isCipher, now } from "../util.js";
import { requireNotebook, type NotebookRow } from "./notebooks.js";
import { Encryption } from "./notebooks.js";

function encryptedNotebook(ctx: Ctx, actor: Actor, nbRef: string): NotebookRow {
  const { nb } = requireNotebook(ctx, actor, nbRef, "owner");
  if (!nb.encryption) throw badRequest("this notebook isn't end-to-end encrypted");
  return nb;
}

/** Everything encrypted in the notebook (notes, trashed ones too, and all their history), still encrypted. */
export function encryptedText(ctx: Ctx, actor: Actor, nbRef: string) {
  const nb = encryptedNotebook(ctx, actor, nbRef);
  const notes = ctx.db.prepare("SELECT id, version, title, content FROM notes WHERE notebook_id = ? ORDER BY id").all(nb.id) as
    { id: string; version: number; title: string; content: string }[];
  const revisions = ctx.db
    .prepare("SELECT r.note_id AS noteId, r.version, r.title, r.content FROM note_revisions r JOIN notes n ON n.id = r.note_id WHERE n.notebook_id = ? ORDER BY r.note_id, r.version")
    .all(nb.id) as { noteId: string; version: number; title: string; content: string }[];
  return { encryption: JSON.parse(nb.encryption!) as z.infer<typeof Encryption>, notes, revisions };
}

const Text = z.object({ title: z.string().max(2_000), content: z.string().max(14_000_000) });
export const Rekey = z.object({
  /** The check of the encryption being replaced: proves the browser re-encrypted the current text. */
  previousCheck: z.string(),
  encryption: Encryption,
  notes: z.array(Text.extend({ id: z.string(), version: z.number().int() })).max(100_000),
  revisions: z.array(Text.extend({ noteId: z.string(), version: z.number().int() })).max(1_000_000),
});

/**
 * Replace every note and revision of an encrypted notebook with the same text encrypted under a new key, and
 * the notebook's encryption settings (salt, check) with the new ones. All or nothing: if anything was edited
 * in the meantime (a version moved, a note or revision appeared), nothing changes and the browser tries again.
 */
export function rekeyNotebook(ctx: Ctx, actor: Actor, nbRef: string, input: z.infer<typeof Rekey>) {
  const nb = encryptedNotebook(ctx, actor, nbRef);
  const current = JSON.parse(nb.encryption!) as { check: string };
  if (input.previousCheck !== current.check) throw new HttpError(409, "changed", "the passphrase was changed elsewhere; reload and try again");
  const bound = `racky-e2e:v1:${nb.id}:`;
  // Titles may also be the server's placeholder for notes made without one.
  const ok = (t: { title: string; content: string }) =>
    (t.title.startsWith(bound) || t.title === "Encrypted note") && (t.content === "" || t.content.startsWith(bound));
  if (!isCipher(input.encryption.check)) throw badRequest("the new check must be encrypted");
  if (![...input.notes, ...input.revisions].every(ok)) throw badRequest("all text must be encrypted for this notebook");

  ctx.db.transaction(() => {
    const notes = ctx.db.prepare("SELECT id, version FROM notes WHERE notebook_id = ?").all(nb.id) as { id: string; version: number }[];
    const sent = new Map(input.notes.map((n) => [n.id, n]));
    if (sent.size !== notes.length || notes.some((n) => sent.get(n.id)?.version !== n.version))
      throw new HttpError(409, "changed", "notes changed while re-encrypting; try again");
    const revs = ctx.db
      .prepare("SELECT r.note_id AS noteId, r.version FROM note_revisions r JOIN notes n ON n.id = r.note_id WHERE n.notebook_id = ?")
      .all(nb.id) as { noteId: string; version: number }[];
    const sentRevs = new Set(input.revisions.map((r) => `${r.noteId}:${r.version}`));
    if (sentRevs.size !== revs.length || revs.some((r) => !sentRevs.has(`${r.noteId}:${r.version}`)))
      throw new HttpError(409, "changed", "history changed while re-encrypting; try again");

    const updNote = ctx.db.prepare("UPDATE notes SET title = ?, content = ?, seq = ? WHERE id = ?");
    for (const n of input.notes) updNote.run(n.title, n.content, nextSeq(ctx.db), n.id);
    const updRev = ctx.db.prepare("UPDATE note_revisions SET title = ?, content = ? WHERE note_id = ? AND version = ?");
    for (const r of input.revisions) updRev.run(r.title, r.content, r.noteId, r.version);
    ctx.db.prepare("UPDATE notebooks SET encryption = ?, updated_at = ?, seq = ? WHERE id = ?").run(JSON.stringify(input.encryption), now(), nextSeq(ctx.db), nb.id);
  })();
  return { notes: input.notes.length, revisions: input.revisions.length };
}
