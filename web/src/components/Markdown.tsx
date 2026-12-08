import { lazy, Suspense } from "react";
import { splitFrontMatter } from "../props";

export interface MarkdownProps {
  children: string;
  /** Called with the new markdown when a task-list checkbox is clicked or a sheet cell changes. */
  onToggleTask?: (next: string) => void;
  /** Notebook of the note being shown: [[links]] prefer notes in it. */
  notebookId?: string;
  /** Where a [[link]] goes, for pages outside the app (public pages). */
  wikiHref?: (title: string) => string;
  /** Where a #tag goes; null = show it as a plain chip. Default: the signed-in tag view. */
  tagHref?: (tag: string) => string | null;
  /** Load pictures right away (for printing, where lazy loading never starts). */
  eagerImages?: boolean;
}

// The renderer (react-markdown, KaTeX, highlight.js, sheets) is its own chunk, so the first
// screen paints without it. preloadMarkdown() starts fetching it early.
const load = () => import("./MarkdownView");
const MarkdownView = lazy(load);
let started: Promise<unknown> | null = null;
export const preloadMarkdown = () => (started ??= load().catch(() => (started = null)));

/** Flip the n-th "- [ ]" / "- [x]" in the markdown (ignores fenced code). */
export function toggleTask(md: string, index: number): string {
  let i = 0;
  let inFence = false;
  return md
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
      if (inFence) return line;
      const m = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\].*)$/);
      if (!m) return line;
      return i++ === index ? m[1] + (m[2] === " " ? "x" : " ") + m[3] : line;
    })
    .join("\n");
}

/** Plain text while the renderer loads (usually only on the very first paint). */
function Plain({ text }: { text: string }) {
  const fm = splitFrontMatter(text);
  return <div className="md md-plain">{fm.raw ? fm.body : text}</div>;
}

export function Markdown(props: MarkdownProps) {
  return (
    <Suspense fallback={<Plain text={props.children} />}>
      <MarkdownView {...props} />
    </Suspense>
  );
}
