import type { KeyboardEvent } from "react";
import { flushSync } from "react-dom";

/**
 * Block-style keys for the markdown editor:
 *  Ctrl+B / Ctrl+I / Ctrl+E   bold, italic, inline code around the selection
 *  Alt+↑ / Alt+↓              move the current line (or selected lines) up or down
 *  Ctrl+Shift+D               duplicate the current line
 *  Enter in a list            continues the list (an empty item ends it)
 * Returns true when the key was handled.
 */
export function editorShortcut(e: KeyboardEvent<HTMLTextAreaElement>, edit: (v: string) => void): boolean {
  const el = e.currentTarget;
  const v = el.value;
  const s = el.selectionStart, en = el.selectionEnd;
  const set = (next: string, a: number, b = a) => {
    e.preventDefault();
    // Render the new text right away so fast typing can't land before the caret moves.
    flushSync(() => edit(next));
    el.setSelectionRange(a, b);
    return true;
  };
  const mod = e.ctrlKey || e.metaKey;

  if (mod && !e.shiftKey && !e.altKey && ["b", "i", "e"].includes(e.key.toLowerCase())) {
    const mark = { b: "**", i: "_", e: "`" }[e.key.toLowerCase() as "b" | "i" | "e"];
    const sel = v.slice(s, en);
    if (sel.startsWith(mark) && sel.endsWith(mark) && sel.length >= mark.length * 2) {
      const inner = sel.slice(mark.length, sel.length - mark.length);
      return set(v.slice(0, s) + inner + v.slice(en), s, s + inner.length);
    }
    return set(v.slice(0, s) + mark + sel + mark + v.slice(en), s + mark.length, en + mark.length);
  }

  const lineStart = v.lastIndexOf("\n", s - 1) + 1;
  const lineEndRaw = v.indexOf("\n", Math.max(en - (en > s && v[en - 1] === "\n" ? 1 : 0), s));
  const lineEnd = lineEndRaw === -1 ? v.length : lineEndRaw;

  if (e.altKey && !mod && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    const block = v.slice(lineStart, lineEnd);
    if (e.key === "ArrowUp") {
      if (lineStart === 0) return (e.preventDefault(), true);
      const prevStart = v.lastIndexOf("\n", lineStart - 2) + 1;
      const prev = v.slice(prevStart, lineStart - 1);
      const next = v.slice(0, prevStart) + block + "\n" + prev + v.slice(lineEnd);
      const shift = lineStart - prevStart;
      return set(next, s - shift, en - shift);
    }
    if (lineEnd >= v.length) return (e.preventDefault(), true);
    const nextEndRaw = v.indexOf("\n", lineEnd + 1);
    const nextEnd = nextEndRaw === -1 ? v.length : nextEndRaw;
    const below = v.slice(lineEnd + 1, nextEnd);
    const next = v.slice(0, lineStart) + below + "\n" + block + v.slice(nextEnd);
    const shift = below.length + 1;
    return set(next, s + shift, en + shift);
  }

  if (mod && e.shiftKey && e.key.toLowerCase() === "d") {
    const block = v.slice(lineStart, lineEnd);
    const shift = block.length + 1;
    return set(v.slice(0, lineEnd) + "\n" + block + v.slice(lineEnd), s + shift, en + shift);
  }

  if (e.key === "Enter" && !mod && !e.shiftKey && !e.altKey && s === en) {
    const line = v.slice(lineStart, s);
    // Not inside a fenced code block
    const fences = (v.slice(0, lineStart).match(/^\s*(```|~~~)/gm) ?? []).length;
    if (fences % 2 === 1) return false;
    const m = line.match(/^(\s*(?:>\s?)*)((?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?(.*)$/);
    if (!m) return false;
    const [, quote = "", marker = "", rest = ""] = m;
    if (!marker && !quote.trim()) return false;
    if (!rest.trim() && v.slice(s, lineEnd).trim() === "") {
      // Empty item: end the list (or the quote)
      if (marker) return set(v.slice(0, lineStart) + quote + v.slice(s), lineStart + quote.length);
      return false;
    }
    let nextMarker = marker.replace(/\[[xX]\]/, "[ ]");
    const num = marker.match(/^(\d+)([.)])/);
    if (num) nextMarker = marker.replace(/^\d+/, String(Number(num[1]) + 1));
    const ins = "\n" + quote + nextMarker;
    return set(v.slice(0, s) + ins + v.slice(en), s + ins.length);
  }
  return false;
}
