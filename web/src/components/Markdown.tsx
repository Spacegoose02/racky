import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import "katex/dist/katex.min.css";
import { Link } from "react-router-dom";
import { attachmentBlob, auth, fileUrl, offlineEnabled } from "../api";
import { slugify } from "../util";
import { WIKI_RE, wikiHref } from "../wikilinks";
import { rehypeBlocks } from "../blocks";
import { asList, splitFrontMatter } from "../props";
import { replaceSheet } from "../sheet";
import { Sheet, SheetEdit } from "./Sheet";

/** Loads /api/attachments/* with the API token when there is no proxy cookie (apps, token sign-in). */
function useAuthedSrc(src?: string) {
  // Files go through a Blob when the device keeps an offline copy or signs in with a token
  // (an <img src> can't send the token). Otherwise the browser loads them directly.
  const viaBlob = (u?: string) => !!u && u.startsWith("/api/attachments/") && (!!auth.token || offlineEnabled);
  const [url, setUrl] = useState<string | undefined>(() => (viaBlob(src) ? undefined : src && fileUrl(src)));
  useEffect(() => {
    if (!src) return;
    if (!viaBlob(src)) { setUrl(fileUrl(src)); return; }
    let revoke: string | undefined;
    let alive = true;
    attachmentBlob(src)
      .then((b) => { if (alive) setUrl((revoke = URL.createObjectURL(b))); })
      .catch(() => alive && setUrl(undefined));
    return () => { alive = false; if (revoke) URL.revokeObjectURL(revoke); };
  }, [src]);
  return url;
}

function Media({ src, alt, eager }: { src?: string; alt?: string; eager?: boolean }) {
  const url = useAuthedSrc(src);
  const isAudio = /\.(mp3|m4a|wav|ogg|oga|opus|weba|flac|aac)$/i.test(alt ?? "") || /\.(mp3|m4a|wav|ogg|oga|opus|weba|flac|aac)(\?|$)/i.test(src ?? "");
  if (isAudio) return <audio src={url} controls preload="metadata" className="md-audio" />;
  const isVideo = /\.(mp4|webm|mov|m4v)$/i.test(alt ?? "") || /\.(mp4|webm|mov)(\?|$)/i.test(src ?? "");
  if (isVideo) return <video src={url} controls preload="metadata" className="md-media" />;
  return <img src={url} alt={alt} loading={eager ? "eager" : "lazy"} className="md-media" />;
}

function FileLink({ href, children, ...rest }: ComponentProps<"a">) {
  if (href?.startsWith("/api/attachments/")) {
    return <a {...rest} href={fileUrl(href + "?download")} className="md-file">{children}</a>;
  }
  if (href?.startsWith("/") && !href.startsWith("//")) return <Link to={href} className={rest.className} title={rest.title}>{children}</Link>;
  const external = href && /^https?:/.test(href);
  return <a {...rest} href={href} {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}>{children}</a>;
}

/** rehype plugin: turn #tags in text into links to the tag filter (skips code and links). */
type HNode = { type: string; tagName?: string; value?: string; children?: HNode[]; properties?: Record<string, unknown> };
const TAG_RE = /(^|[\s(])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu;
function rehypeTags() {
  const walk = (node: HNode) => {
    if (!node.children || ["code", "pre", "a"].includes(node.tagName ?? "")) return;
    const out: HNode[] = [];
    for (const child of node.children) {
      if (child.type !== "text" || !child.value?.includes("#")) { walk(child); out.push(child); continue; }
      let last = 0;
      const text = child.value;
      for (const m of text.matchAll(TAG_RE)) {
        if (/^\d+$/.test(m[2]!)) continue;
        const start = m.index! + m[1]!.length;
        if (start > last) out.push({ type: "text", value: text.slice(last, start) });
        const tag = m[2]!.toLowerCase();
        out.push({ type: "element", tagName: "a", properties: { href: `/?tag=${encodeURIComponent(tag)}`, className: ["tag"] }, children: [{ type: "text", value: "#" + m[2] }] });
        last = start + 1 + m[2]!.length;
      }
      if (last < text.length) out.push({ type: "text", value: text.slice(last) });
    }
    node.children = out;
  };
  return (tree: HNode) => walk(tree);
}

/** rehype plugin: [[Title]], [[Title|label]] and [[Title#heading]] become links that open the note by title. */
function rehypeWiki(opts: { from?: string; href?: (title: string) => string } = {}) {
  const walk = (node: HNode) => {
    if (!node.children || ["code", "pre", "a"].includes(node.tagName ?? "")) return;
    const out: HNode[] = [];
    for (const child of node.children) {
      if (child.type !== "text" || !child.value?.includes("[[")) { walk(child); out.push(child); continue; }
      let last = 0;
      const text = child.value;
      for (const m of text.matchAll(WIKI_RE)) {
        if (m.index! > last) out.push({ type: "text", value: text.slice(last, m.index) });
        const label = m[3]?.trim() || (m[2]?.trim() ? `${m[1]!.trim()} › ${m[2].trim()}` : m[1]!.trim());
        out.push({ type: "element", tagName: "a", properties: { href: opts.href ? opts.href(m[1]!.trim()) : wikiHref(m[1]!, opts.from, m[2]), className: ["wiki"] }, children: [{ type: "text", value: label }] });
        last = m.index! + m[0].length;
      }
      if (last < text.length) out.push({ type: "text", value: text.slice(last) });
    }
    node.children = out;
  };
  return (tree: HNode) => walk(tree);
}

let mermaidId = 0;
function Mermaid({ code }: { code: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const id = useId().replace(/:/g, "");
  useEffect(() => {
    let alive = true;
    import("mermaid").then(async ({ default: mermaid }) => {
      mermaid.initialize({ startOnLoad: false, theme: matchMedia("(prefers-color-scheme: light)").matches ? "default" : "dark", securityLevel: "strict" });
      try {
        const { svg } = await mermaid.render(`m${id}${mermaidId++}`, code);
        if (alive && ref.current) ref.current.innerHTML = svg;
      } catch (e) {
        if (alive) setErr(String((e as Error).message ?? e));
      }
    });
    return () => { alive = false; };
  }, [code, id]);
  if (err) return <pre className="md-error">Diagram error: {err}</pre>;
  return <div ref={ref} className="md-mermaid" />;
}

function textOf(node: unknown): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "object" && "props" in node) return textOf((node as { props: { children?: unknown } }).props.children);
  return "";
}

// Code and Pre are module-level (not made per render) so a sheet keeps its selected cell
// while the note re-renders around it.
function Code({ className, children: c, node: _node, ...rest }: ComponentProps<"code"> & { node?: unknown }) {
  if (/language-mermaid/.test(className ?? "")) return <Mermaid code={String(c).trim()} />;
  return <code className={className} {...rest}>{c}</code>;
}

function Pre({ children: c, node, ...rest }: ComponentProps<"pre"> & { node?: { position?: { start: { line: number } } } }) {
  const child = (Array.isArray(c) ? c[0] : c) as { props?: { className?: string; children?: unknown } } | undefined;
  const lang = child?.props?.className ?? "";
  // Mermaid renders its own block, don't wrap it in <pre>
  if (/language-mermaid/.test(lang)) return <>{c}</>;
  if (/language-sheet\b/.test(lang)) return <Sheet src={textOf(child?.props?.children)} line={node?.position?.start.line} />;
  return <pre {...rest}>{c}</pre>;
}

interface Props {
  children: string;
  /** Called with the new markdown when a task-list checkbox is clicked or a sheet cell changes. */
  onToggleTask?: (next: string) => void;
  /** Notebook of the note being shown: [[links]] prefer notes in it. */
  notebookId?: string;
  /** Where a [[link]] goes, for pages outside the app (public pages). */
  wikiHref?: (title: string) => string;
  /** Load pictures right away (for printing, where lazy loading never starts). */
  eagerImages?: boolean;
}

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

export function Markdown({ children, onToggleTask, notebookId, wikiHref: hrefFor, eagerImages }: Props) {
  let taskIndex = 0;
  const components: Components = {
    h1: ({ children: c }) => <h1 id={slugify(textOf(c))}>{c}</h1>,
    h2: ({ children: c }) => <h2 id={slugify(textOf(c))}>{c}</h2>,
    h3: ({ children: c }) => <h3 id={slugify(textOf(c))}>{c}</h3>,
    img: ({ src, alt }) => <Media src={typeof src === "string" ? src : undefined} alt={alt} eager={eagerImages} />,
    a: FileLink,
    code: Code,
    pre: Pre,
    input(props) {
      if (props.type !== "checkbox") return <input {...props} />;
      const idx = taskIndex++;
      return (
        <input
          type="checkbox"
          checked={!!props.checked}
          disabled={!onToggleTask}
          onChange={() => onToggleTask?.(toggleTask(children, idx))}
          onClick={(e) => e.stopPropagation()}
        />
      );
    },
  };
  // Front matter holds the note's properties: show them as a small table, not as raw text.
  const fm = splitFrontMatter(children);
  const entries = Object.entries(fm.props);
  // Sheets write back through here. Their line numbers count from the body, after the front matter.
  const offset = fm.raw && children.endsWith(fm.body) ? children.slice(0, children.length - fm.body.length).split("\n").length - 1 : 0;
  const save = onToggleTask
    ? (line: number, body: string) => {
        const next = replaceSheet(children, line + offset, body);
        if (next === null) return false;
        onToggleTask(next);
        return true;
      }
    : undefined;
  return (
    <SheetEdit.Provider value={{ save }}>
    <div className="md">
      {entries.length > 0 && (
        <dl className="md-props">
          {entries.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{asList(v).map((x, i) => <span key={i} className="prop-val">{x}</span>)}</dd>
            </div>
          ))}
        </dl>
      )}
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeBlocks, [rehypeWiki, { from: notebookId, href: hrefFor }], rehypeTags, rehypeKatex, [rehypeHighlight, { detect: false }]]}
        components={components}
      >
        {fm.raw ? fm.body : children}
      </ReactMarkdown>
    </div>
    </SheetEdit.Provider>
  );
}
