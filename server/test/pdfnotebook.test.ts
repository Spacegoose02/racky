import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { strToU8, zipSync } from "fflate";
import { setup } from "./helpers.js";
import { pageMarkdown } from "../src/services/pdfNotebook.js";
import { setToolsForTest } from "../src/services/fileText.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => { setToolsForTest(null); t.cleanup(); });

const hasPoppler = (() => { try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ENOENT"; } })();

/** A PDF with a page per entry: each entry's lines of text, or [] for a page with no text (like a scan). */
function pdf(pages: string[][], title?: string) {
  const objs: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids: number[] = [];
  for (const lines of pages) {
    const stream = lines.length
      ? `BT /F1 12 Tf 14 TL 40 760 Td ${lines.map((l) => `(${l.replace(/[()\\]/g, "\\$&")}) Tj T*`).join(" ")} ET`
      : "0 0 1 rg 100 100 200 200 re f";
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const contents = objs.length;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(objs.length);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  if (title) objs.push(`<< /Title (${title}) >>`);
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${title ? ` /Info ${objs.length} 0 R` : ""} >>\nstartxref\n${xref}\n%%EOF\n`;
  return strToU8(out, true);
}

const importFiles = (nbId: string, files: Record<string, Uint8Array>, q = "") =>
  t.call("POST", `/api/notebooks/${nbId}/import?filename=files.zip&loose=1${q}`, { token: tok, raw: new Blob([zipSync(files)]), headers: { "content-type": "application/zip" } });

describe("PDF text as markdown", () => {
  it("joins wrapped lines, keeps lists, finds headings and escapes markdown", () => {
    const md = pageMarkdown([
      "INTRODUCTION",
      "",
      "This is a docu-",
      "ment that wraps over",
      "three lines.",
      "",
      "• first point",
      "  goes on here",
      "2) second point",
      "",
      "# not a heading, and #notatag here > fine [[nolink]]",
    ].join("\n"));
    expect(md).toBe([
      "### INTRODUCTION",
      "",
      "This is a document that wraps over three lines.",
      "",
      "- first point goes on here\n2. second point",
      "",
      "\\# not a heading, and \\#notatag here > fine \\[\\[nolink]]",
    ].join("\n"));
    expect(pageMarkdown("Intro\n\n•\n•\n\nSunny spot\nTest the soil")).toBe("Intro\n\n- Sunny spot\n- Test the soil");
    expect(pageMarkdown("1. Milk\n2. Eggs")).toBe("1. Milk\n2. Eggs");
    expect(pageMarkdown("3 Results\nThe numbers went up.")).toBe("### 3 Results\n\nThe numbers went up.");
  });
});

describe.skipIf(!hasPoppler)("PDFs as notebooks", () => {
  it("turns a PDF into an overview note with a page note per page, searchable, with the PDF attached", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Manuals" } })).body;
    const file = pdf([
      ["GETTING STARTED", "", "Unpack the flamingo router and plug", "it into the wall socket."],
      ["2.1 Wiring", "", "Connect the blue cable to port four."],
      [],
    ], "Router Manual");
    const r = await importFiles(nb.id, { "router.pdf": file });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ created: 4, updated: 0, notes: 4 });

    const tree = (await t.call("GET", `/api/notebooks/${nb.id}/tree`, { token: tok })).body.pages;
    const flat = JSON.stringify(tree);
    expect(flat).toContain("Router Manual");
    const overview = (await t.call("GET", `/api/notebooks/manuals/files/router`, { token: tok })).body as string;
    expect(overview).toContain("# Router Manual");
    expect(overview).toContain("3 pages");
    expect(overview).toMatch(/!\[router\.pdf\]\(\/api\/attachments\/[\w-]+\)/);
    expect(overview).toContain("- [Page 1 · Getting Started](/manuals/router-p1)");
    expect(overview).toContain("- [Page 2 · 2.1 Wiring](/manuals/router-p2)");
    expect(overview).toContain("1 scanned page");

    const p1 = (await t.call("GET", `/api/notebooks/manuals/files/router-p1`, { token: tok })).body as string;
    expect(p1).toContain("Unpack the flamingo router and plug it into the wall socket.");
    expect(p1).toMatch(/> \[!toggle\]- Original page in the PDF\n> !\[router\.pdf \(page 1\)\]\(\/api\/attachments\//);

    // The scanned page shows a picture of itself.
    const p3 = (await t.call("GET", `/api/notebooks/manuals/files/router-p3`, { token: tok })).body as string;
    expect(p3).toMatch(/!\[router, page 3\]\(\/api\/attachments\/[\w-]+\)/);
    const img = p3.match(/!\[router, page 3\]\((\/api\/attachments\/[\w-]+)\)/)![1]!;
    const got = await t.call("GET", img, { token: tok });
    expect(got.headers.get("content-type")).toBe("image/png");

    // Page text is searchable as notes, and pages sit under the overview.
    const hits = (await t.call("GET", "/api/search?q=flamingo", { token: tok })).body.results;
    expect(hits.map((h: any) => h.title)).toContain("Page 1 · Getting Started");
    const pageNote = hits.find((h: any) => h.title === "Page 1 · Getting Started");
    const full = (await t.call("GET", `/api/notes/${pageNote.id}`, { token: tok })).body;
    expect(full.parentId).toBeTruthy();

    // Importing it again updates the same notes.
    const again = await importFiles(nb.id, { "router.pdf": file });
    expect(again.body).toMatchObject({ created: 0, updated: 4 });
  });

  it("imports a PDF sent on its own, and keeps it as one note with pdf=file", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Docs" } })).body;
    const one = await t.call("POST", `/api/notebooks/${nb.id}/import?filename=guide.pdf`, { token: tok, raw: new Blob([pdf([["Hello pelican"]])]), headers: { "content-type": "application/pdf" } });
    expect(one.body).toMatchObject({ created: 2 });

    const asFile = await importFiles(nb.id, { "other.pdf": pdf([["Hello heron"]]) }, "&pdf=file");
    expect(asFile.body).toMatchObject({ created: 1 });
    const n = (await t.call("GET", `/api/notebooks/docs/files/other-pdf`, { token: tok })).body as string;
    expect(n).toContain("📎 other.pdf");
  });

  it("falls back to one note per PDF when the server can't read PDFs", async () => {
    setToolsForTest({ pdftotext: false, pdftoppm: false, tesseract: false });
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Plain" } })).body;
    const r = await importFiles(nb.id, { "a.pdf": pdf([["Some text here"]]), "b.md": strToU8("# B") });
    expect(r.body).toMatchObject({ created: 2 });
  });

  it("groups pages for long PDFs", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Book" } })).body;
    const pages = Array.from({ length: 301 }, (_, i) => [`Paragraph on page ${i + 1} with some words`]);
    const r = await importFiles(nb.id, { "book.pdf": pdf(pages) });
    expect(r.body).toMatchObject({ created: 152 }); // overview + 151 notes of two pages
    const n = (await t.call("GET", `/api/notebooks/book/files/book-p3`, { token: tok })).body as string;
    expect(n).toContain("# Pages 3–4");
    expect(n).toContain("## Page 4");
  }, 60_000);
});
