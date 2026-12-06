import type { Note } from "./api";

/** Stream items: a note, or a run of pages from one notebook that changed together. */
export type StreamItem = { note: Note } | { burst: Note[] };

/** Runs this long or longer, all within BURST_WINDOW of each other, fold into one card. */
const BURST_MIN = 4;
const BURST_WINDOW = 60 * 60 * 1000;

/**
 * Fold runs of pages (not memos) from the same notebook that changed within an hour of
 * each other, like an import or an AI writing a set of docs, into one item.
 */
export function groupBursts(notes: Note[]): StreamItem[] {
  const out: StreamItem[] = [];
  let run: Note[] = [];
  const flush = () => {
    if (run.length >= BURST_MIN) out.push({ burst: run });
    else for (const n of run) out.push({ note: n });
    run = [];
  };
  for (const n of notes) {
    const head = run[0];
    const fits = n.kind !== "memo" && !n.pinned && (!head || (head.notebookId === n.notebookId
      && Math.abs(Date.parse(head.updatedAt) - Date.parse(n.updatedAt)) <= BURST_WINDOW));
    if (!fits) { flush(); if (n.kind === "memo" || n.pinned) { out.push({ note: n }); continue; } }
    run.push(n);
  }
  flush();
  return out;
}
