/**
 * Word export: markdown -> .docx in the browser (loaded only when used).
 * Headings, paragraphs, bold/italic/strike/code, links, lists and tasks, quotes, code blocks,
 * tables, horizontal rules and pictures (attachments are fetched with the device's sign-in).
 */
import { compute, hasHeader, parseSheet } from "./sheet";
import {
  AlignmentType, BorderStyle, Document, ExternalHyperlink, HeadingLevel, ImageRun, LevelFormat, Packer, Paragraph,
  ShadingType, Table, TableCell, TableRow, TextRun, WidthType, type ParagraphChild,
} from "docx";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Nodes, Parents, PhrasingContent, RootContent } from "mdast";
import { attachmentBlob, serverOrigin } from "./api";
import { CALLOUTS } from "./blocks";

type Marks = { bold?: boolean; italics?: boolean; strike?: boolean; code?: boolean };
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
const MAX_W = 600;

async function picture(url: string, alt: string): Promise<ParagraphChild> {
  try {
    const blob = url.startsWith("/api/") ? await attachmentBlob(url) : await (await fetch(url)).blob();
    const type = ({ "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/bmp": "bmp" } as const)[blob.type as "image/png"];
    if (!type) throw new Error("unsupported");
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_W / bmp.width);
    return new ImageRun({ type, data: new Uint8Array(await blob.arrayBuffer()), transformation: { width: Math.round(bmp.width * scale), height: Math.round(bmp.height * scale) }, altText: { name: alt || "image", description: alt, title: alt } });
  } catch {
    return new TextRun({ text: `[picture: ${alt || url}]`, italics: true });
  }
}

const absolute = (href: string) => (href.startsWith("/") ? serverOrigin() + href : href);

async function inline(nodes: PhrasingContent[], m: Marks = {}): Promise<ParagraphChild[]> {
  const out: ParagraphChild[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case "text": {
        // [[Wiki links]] read as their label in Word.
        const text = n.value.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_x, t: string, l?: string) => l ?? t);
        out.push(new TextRun({ text, bold: m.bold, italics: m.italics, strike: m.strike, ...(m.code ? { font: "Consolas" } : {}) }));
        break;
      }
      case "strong": out.push(...(await inline(n.children, { ...m, bold: true }))); break;
      case "emphasis": out.push(...(await inline(n.children, { ...m, italics: true }))); break;
      case "delete": out.push(...(await inline(n.children, { ...m, strike: true }))); break;
      case "inlineCode": out.push(new TextRun({ text: n.value, font: "Consolas", shading: { type: ShadingType.CLEAR, fill: "EEEEEE", color: "auto" } })); break;
      case "break": out.push(new TextRun({ text: "", break: 1 })); break;
      case "link": {
        const kids = await inline(n.children, m);
        out.push(new ExternalHyperlink({ link: absolute(n.url), children: kids.length ? kids : [new TextRun({ text: n.url, style: "Hyperlink" })] }));
        break;
      }
      case "image": out.push(await picture(n.url, n.alt ?? "")); break;
      default:
        if ("children" in n) out.push(...(await inline((n as Parents).children as PhrasingContent[], m)));
        else if ("value" in n) out.push(new TextRun({ text: String((n as { value: unknown }).value), ...m }));
    }
  }
  return out;
}

interface Ctx { listInstance: number }

/** A ```sheet block exports as a table of its worked-out values. */
function sheetTable(src: string): (Paragraph | Table)[] {
  const grid = parseSheet(src);
  const calc = compute(grid);
  const head = hasHeader(grid);
  const rows = grid.map((row, r) => new TableRow({
    tableHeader: head && r === 0,
    children: row.map((_, c) => {
      const v = calc.value(r, c);
      return new TableCell({
        children: [new Paragraph({
          children: [new TextRun({ text: calc.display(r, c), bold: head && r === 0 })],
          alignment: typeof v === "number" ? AlignmentType.RIGHT : AlignmentType.LEFT,
        })],
      });
    }),
  }));
  return [new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }), new Paragraph({ children: [] })];
}

async function blocks(nodes: RootContent[], c: Ctx, opts: { level?: number; ordered?: { instance: number }; quote?: boolean } = {}): Promise<(Paragraph | Table)[]> {
  const out: (Paragraph | Table)[] = [];
  const indent = opts.quote ? { left: 480 } : undefined;
  for (const n of nodes) {
    switch (n.type) {
      case "heading": out.push(new Paragraph({ heading: HEADINGS[n.depth - 1], children: await inline(n.children) })); break;
      case "paragraph": out.push(new Paragraph({ children: await inline(n.children), indent, ...(opts.quote ? { border: { left: { style: BorderStyle.SINGLE, size: 12, color: "AAAAAA", space: 8 } } } : {}) })); break;
      case "thematicBreak": out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "BBBBBB", space: 1 } }, children: [] })); break;
      case "code":
        if (n.lang?.toLowerCase() === "sheet") { out.push(...sheetTable(n.value)); break; }
        out.push(new Paragraph({
          shading: { type: ShadingType.CLEAR, fill: "F3F3F3", color: "auto" },
          children: n.value.split("\n").flatMap((line, i) => [new TextRun({ text: line, font: "Consolas", size: 19, ...(i ? { break: 1 } : {}) })]),
        }));
        break;
      case "blockquote": out.push(...(await blocks(n.children, c, { ...opts, quote: true }))); break;
      case "list": {
        const level = opts.level ?? 0;
        const ordered = n.ordered ? { instance: ++c.listInstance } : undefined;
        for (const item of n.children) {
          const [first, ...rest] = item.children;
          const box = item.checked === true ? "☑ " : item.checked === false ? "☐ " : "";
          const head = first?.type === "paragraph" ? await inline(first.children) : [];
          out.push(new Paragraph({
            children: [...(box ? [new TextRun(box)] : []), ...head],
            ...(ordered ? { numbering: { reference: "racky-num", level, instance: ordered.instance } } : { bullet: { level } }),
          }));
          const tail = first?.type === "paragraph" ? rest : item.children;
          out.push(...(await blocks(tail, c, { ...opts, level: level + 1 })));
        }
        break;
      }
      case "table": {
        const rows = await Promise.all(n.children.map(async (row, ri) => new TableRow({
          tableHeader: ri === 0,
          children: await Promise.all(row.children.map(async (cell) => new TableCell({
            children: [new Paragraph({ children: await inline(cell.children, ri === 0 ? { bold: true } : {}), alignment: AlignmentType.LEFT })],
          }))),
        })));
        out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
        out.push(new Paragraph({ children: [] }));
        break;
      }
      case "html": out.push(new Paragraph({ children: [new TextRun({ text: n.value.replace(/<[^>]+>/g, "") })] })); break;
      default:
        if ("children" in n) out.push(...(await blocks((n as Parents).children as RootContent[], c, opts)));
    }
  }
  return out;
}

export async function markdownToDocx(markdown: string, title: string): Promise<Blob> {
  // Callouts and toggles ("> [!tip] Title") become a bold first line; columns just stack.
  markdown = markdown.replace(/^((?:>[ \t]?)+)\[!([a-zA-Z-]+)\][+-]?[ \t]*(.*)$/gm, (_all, q: string, type: string, title: string) => {
    if (type.toLowerCase() === "columns") return q.trimEnd();
    const c = CALLOUTS[type.toLowerCase()];
    const label = title || c?.label || type;
    return `${q}**${c?.icon ? c.icon + " " : ""}${label}**`;
  });
  const tree = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as Nodes & { children: RootContent[] };
  const children = await blocks(tree.children, { listInstance: 0 });
  const doc = new Document({
    title,
    creator: "Racky",
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    numbering: {
      config: [{
        reference: "racky-num",
        levels: [0, 1, 2, 3, 4, 5].map((level) => ({
          level, format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level % 3]!,
          text: `%${level + 1}.`, alignment: AlignmentType.START, style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
        })),
      }],
    },
    sections: [{ children }],
  });
  return Packer.toBlob(doc);
}
