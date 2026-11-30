import { useState, type KeyboardEvent, type RefObject } from "react";
import { api } from "../api";
import { filterSlash, slashItems } from "../blocks";
import { loadEmoji, rememberEmoji, searchEmoji, withTone, type Emoji, type EmojiGroup } from "../emoji";

type Item = { key: string; label: string; hint: string; insert: string; action?: "upload" };

/**
 * Suggestions while typing in a markdown textarea:
 *  - [[ suggests page titles (inserts "Title]]"),
 *  - :name suggests emoji (inserts the emoji),
 *  - @name suggests people (inserts "@username "),
 *  - / at the start of a line opens the block menu (headings, callouts, toggles, columns, tables…).
 * Arrow keys move, Enter or Tab inserts, Escape closes.
 */
export function useSuggest(
  ref: RefObject<HTMLTextAreaElement | null>, content: string, edit: (v: string) => void,
  opts: { selfId?: string; wiki?: boolean; slash?: boolean; onAction?: (action: "upload") => void } = {},
) {
  const [query, setQuery] = useState<{ kind: "wiki" | "emoji" | "people" | "slash"; q: string; start: number } | null>(null);
  const [people, setPeople] = useState<{ id: string; username: string; displayName: string | null }[] | null>(null);
  const [titles, setTitles] = useState<{ id: string; title: string; nb: string }[] | null>(null);
  const [emoji, setEmoji] = useState<EmojiGroup[] | null>(null);
  const [sel, setSel] = useState(0);
  const wikiOn = opts.wiki !== false;

  const update = (el: HTMLTextAreaElement) => {
    if (el.selectionStart !== el.selectionEnd) { setQuery(null); return; }
    const before = el.value.slice(0, el.selectionStart);
    const w = wikiOn ? before.match(/\[\[([^[\]\n|#]{0,60})$/) : null;
    if (w) {
      setQuery({ kind: "wiki", q: w[1]!, start: el.selectionStart - w[1]!.length });
      setSel(0);
      if (!titles) {
        setTitles([]);
        api.kb().then((kb) => setTitles(kb.notebooks.flatMap((b) => b.notes.map((n) => ({ id: n.id, title: n.title, nb: b.title }))))).catch(() => {});
      }
      return;
    }
    const sl = opts.slash ? before.match(/(?:^|\n)[ \t]*\/([\w-]{0,20})$/) : null;
    if (sl) {
      setQuery({ kind: "slash", q: sl[1]!, start: el.selectionStart - sl[1]!.length - 1 });
      setSel(0);
      return;
    }
    const at = before.match(/(?:^|[\s(])@([a-zA-Z0-9._-]{0,40})$/);
    if (at) {
      setQuery({ kind: "people", q: at[1]!, start: el.selectionStart - at[1]!.length - 1 });
      setSel(0);
      if (!people) { setPeople([]); api.people().then(setPeople).catch(() => {}); }
      return;
    }
    const e = before.match(/(?:^|[\s(])(:[a-z0-9_+-]{2,30})$/i);
    if (e) {
      setQuery({ kind: "emoji", q: e[1]!.slice(1), start: el.selectionStart - e[1]!.length });
      setSel(0);
      if (!emoji) loadEmoji().then(setEmoji);
      return;
    }
    setQuery(null);
  };
  const close = () => setQuery(null);

  let items: Item[] = [];
  if (query?.kind === "wiki") {
    const q = query.q.trim().toLowerCase();
    items = (titles ?? [])
      .filter((t) => t.id !== opts.selfId && t.title.toLowerCase().includes(q))
      .sort((a, b) => Number(b.title.toLowerCase().startsWith(q)) - Number(a.title.toLowerCase().startsWith(q)) || a.title.localeCompare(b.title))
      .slice(0, 8)
      .map((t) => ({ key: t.id, label: t.title, hint: t.nb, insert: t.title + "]]" }));
  } else if (query?.kind === "slash") {
    items = filterSlash(slashItems(), query.q).slice(0, 12).map((it) => ({ key: it.id, label: it.label, hint: it.hint, insert: it.insert ?? "", action: it.action }));
  } else if (query?.kind === "people") {
    const q = query.q.toLowerCase();
    items = (people ?? [])
      .filter((p) => p.username.toLowerCase().includes(q) || (p.displayName ?? "").toLowerCase().includes(q))
      .sort((a, b) => Number(b.username.toLowerCase().startsWith(q)) - Number(a.username.toLowerCase().startsWith(q)) || a.username.localeCompare(b.username))
      .slice(0, 8)
      .map((p) => ({ key: p.id, label: p.displayName || p.username, hint: `@${p.username}`, insert: `@${p.username} ` }));
  } else if (query?.kind === "emoji" && emoji) {
    items = searchEmoji(emoji, query.q, 8).map((em: Emoji) => {
      const e = withTone(em);
      return { key: em.s, label: `${e}  ${em.n}`, hint: `:${em.s}:`, insert: e };
    });
  }

  const pick = (item: Item) => {
    const el = ref.current;
    if (!el || !query) return;
    const end = el.selectionStart;
    const after = content.slice(end);
    const rest = query.kind === "wiki" && after.startsWith("]]") ? after.slice(2) : query.kind === "emoji" && after.startsWith(":") ? after.slice(1) : after;
    if (item.action) {
      edit(content.slice(0, query.start) + rest);
      setQuery(null);
      requestAnimationFrame(() => { el.focus(); el.setSelectionRange(query.start, query.start); });
      opts.onAction?.(item.action);
      return;
    }
    const caret = item.insert.indexOf("‸");
    const insert = item.insert.replace("‸", "");
    edit(content.slice(0, query.start) + insert + rest);
    if (query.kind === "emoji") rememberEmoji(insert);
    setQuery(null);
    const pos = query.start + (caret >= 0 ? caret : insert.length);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(pos, pos); });
  };

  /** Returns true when the key was used by the suggestion list. */
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!query) return false;
    if (e.key === "Escape") { e.preventDefault(); setQuery(null); return true; }
    if (!items.length) return false;
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((i) => (i + 1) % items.length); return true; }
    if (e.key === "ArrowUp") { e.preventDefault(); setSel((i) => (i - 1 + items.length) % items.length); return true; }
    if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "Tab") { e.preventDefault(); pick(items[Math.min(sel, items.length - 1)]!); return true; }
    return false;
  };

  const box = query && items.length > 0 ? (
    <ul className="wiki-suggest" role="listbox">
      {items.map((m, i) => (
        <li key={m.key} role="option" aria-selected={i === sel} className={i === sel ? "on" : ""} onMouseDown={(e) => { e.preventDefault(); pick(m); }}>
          {m.label} <span className="muted small">{m.hint}</span>
        </li>
      ))}
    </ul>
  ) : null;
  return { update, close, onKey, box };
}
