import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { LivePerson } from "../live";

// Copied from the textarea so the mirror wraps text exactly the same way.
const MIRRORED = [
  "boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth",
  "borderBottomWidth", "borderLeftWidth", "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariantLigatures",
  "letterSpacing", "lineHeight", "tabSize", "textIndent", "textTransform", "wordSpacing", "whiteSpace", "overflowWrap", "wordBreak",
] as const;

const alpha = (hex: string, a: number) => {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return hex;
  const n = parseInt(m[1]!, 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

/**
 * Other people's carets and selections over the plain textarea editor (live editing). A transparent
 * mirror div with the same text, font, padding and wrapping sits on top of the textarea; only the marks
 * in it are visible. It scrolls with the textarea and never takes clicks.
 */
export function LiveCursors({ textarea, text, people }: { textarea: RefObject<HTMLTextAreaElement | null>; text: string; people: LivePerson[] }) {
  const mirror = useRef<HTMLDivElement>(null);
  const [, setTick] = useState(0);
  const withCursor = people.filter((p) => p.cursor);

  // Match the textarea's look and scroll position, and follow it when it scrolls or resizes.
  useLayoutEffect(() => {
    const ta = textarea.current, m = mirror.current;
    if (!ta || !m) return;
    const sync = () => {
      const cs = getComputedStyle(ta);
      for (const k of MIRRORED) (m.style as unknown as Record<string, string>)[k] = cs[k as keyof CSSStyleDeclaration] as string;
      m.style.whiteSpace = "pre-wrap";
      m.style.overflowWrap = "break-word";
      m.style.width = `${ta.clientWidth + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth)}px`;
      m.style.height = `${ta.offsetHeight}px`;
      m.style.top = `${ta.offsetTop}px`;
      m.style.left = `${ta.offsetLeft}px`;
      m.scrollTop = ta.scrollTop;
    };
    sync();
    const onScroll = () => { m.scrollTop = ta.scrollTop; };
    ta.addEventListener("scroll", onScroll);
    const ro = new ResizeObserver(() => { sync(); setTick((n) => n + 1); });
    ro.observe(ta);
    return () => { ta.removeEventListener("scroll", onScroll); ro.disconnect(); };
  }, [textarea, withCursor.length > 0]);
  useLayoutEffect(() => {
    const ta = textarea.current, m = mirror.current;
    if (ta && m) m.scrollTop = ta.scrollTop;
  });

  if (!withCursor.length) return null;

  // Cut the text at every caret and selection edge; each piece is highlighted by the first selection over it.
  const len = text.length;
  const marks = withCursor.map((p) => {
    const a = Math.min(len, p.cursor!.anchor), h = Math.min(len, p.cursor!.head);
    return { p, from: Math.min(a, h), to: Math.max(a, h), head: h };
  });
  const cuts = [...new Set([0, len, ...marks.flatMap((m) => [m.from, m.to, m.head])])].sort((x, y) => x - y);
  const out: ReactNode[] = [];
  for (let i = 0; i < cuts.length; i++) {
    const at = cuts[i]!;
    for (const m of marks) {
      if (m.head !== at) continue;
      out.push(
        <span key={`c${m.p.id}`} className="live-caret" style={{ borderColor: m.p.color }}>
          <span className="live-caret-name" style={{ background: m.p.color }}>{m.p.name}</span>
        </span>,
      );
    }
    const next = cuts[i + 1];
    if (next === undefined || next === at) continue;
    const piece = text.slice(at, next);
    const sel = marks.find((m) => m.from <= at && m.to >= next && m.to > m.from);
    out.push(sel ? <span key={`s${at}`} style={{ background: alpha(sel.p.color, 0.25) }}>{piece}</span> : piece);
  }
  // A trailing newline needs something after it to take up its line, like in the textarea.
  out.push("​");

  return <div ref={mirror} className="live-cursors" aria-hidden="true">{out}</div>;
}
