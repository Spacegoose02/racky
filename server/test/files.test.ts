import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { strToU8, zipSync } from "fflate";
import { setup } from "./helpers.js";
import { indexFiles } from "../src/services/fileText.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

const hasPdftotext = (() => { try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ENOENT"; } })();

/** A one-page PDF with a line of text (enough for pdftotext). */
function tinyPdf(text: string) {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 18 Tf 20 70 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

async function noteWithFile(nb: string, title: string, filename: string, body: BodyInit, mime: string) {
  const n = (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb, content: `# ${title}` } })).body;
  const up = await t.call("POST", `/api/notes/${n.id}/attachments?filename=${filename}`, { token: tok, raw: body, headers: { "content-type": mime } });
  expect(up.status).toBe(201);
  return { note: n, file: up.body };
}

describe("text inside attachments", () => {
  it("finds words in text and Office files, and shows which file matched", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Docs" } })).body;
    const txt = await noteWithFile(nb.id, "Router", "config.txt", "wireguard peer endpoint 10.0.0.1", "text/plain");
    const docx = zipSync({
      "[Content_Types].xml": strToU8("<Types/>"),
      "word/document.xml": strToU8('<w:document><w:body><w:p><w:r><w:t>Quarterly flamingo budget</w:t></w:r></w:p><w:p><w:r><w:t>second &amp; line</w:t></w:r></w:p></w:body></w:document>'),
    });
    const word = await noteWithFile(nb.id, "Budget", "plan.docx", new Blob([docx]), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    await indexFiles(t.ctx);

    const r = (await t.call("GET", "/api/search?q=flamingo", { token: tok })).body.results;
    expect(r.map((x: any) => x.id)).toEqual([word.note.id]);
    expect(r[0].snippet).toContain("📎 plan.docx");
    expect(r[0].snippet).toContain("<mark>flamingo</mark>");
    expect((await t.call("GET", "/api/search?q=wireguard notebook:docs", { token: tok })).body.results[0].id).toBe(txt.note.id);

    const text = (await t.call("GET", `/api/attachments/${word.file.id}/text`, { token: tok })).body;
    expect(text).toMatchObject({ status: "done", method: "office" });
    expect(text.text).toContain("second & line");
    const list = (await t.call("GET", `/api/notes/${word.note.id}/attachments`, { token: tok })).body.attachments;
    expect(list[0].textStatus).toBe("done");

    // other people can't find it, or read the text
    const bob = t.tokenFor("bob");
    expect((await t.call("GET", "/api/search?q=flamingo", { token: bob })).body.results).toEqual([]);
    expect((await t.call("GET", `/api/attachments/${word.file.id}/text`, { token: bob })).status).toBe(404);

    // deleting the file takes its words out of search
    await t.call("DELETE", `/api/attachments/${word.file.id}`, { token: tok });
    expect((await t.call("GET", "/api/search?q=flamingo", { token: tok })).body.results).toEqual([]);
  });

  it.skipIf(!hasPdftotext)("reads PDFs with pdftotext", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Manuals" } })).body;
    const { note } = await noteWithFile(nb.id, "UPS", "manual.pdf", tinyPdf("Battery replacement procedure"), "application/pdf");
    await indexFiles(t.ctx);
    expect((await t.call("GET", "/api/search?q=battery replacement", { token: tok })).body.results.map((x: any) => x.id)).toEqual([note.id]);
  });

  it("lets admins see the file index and queue a re-read", async () => {
    const s = (await t.call("GET", "/api/admin/files", { token: tok })).body;
    expect(s).toHaveProperty("tools.pdftotext");
    expect((await t.call("POST", "/api/admin/files/reindex", { token: tok, body: { all: true } })).body.ok).toBe(true);
    expect((await t.call("GET", "/api/admin/files", { token: t.tokenFor("bob") })).status).toBe(403);
  });
});

describe("graph", () => {
  it("returns pages, links and unwritten pages, only what you can read", async () => {
    const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Wiki" } })).body;
    const post = async (content: string) => (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content } })).body;
    const a = await post("# Alpha\n\nSee [[Beta]] and [[Gamma]].");
    const b = await post("# Beta\n\nBack to [[Alpha]].");
    await post("# Lonely");
    const g = (await t.call("GET", "/api/graph", { token: tok })).body;
    expect(g.nodes.map((n: any) => n.title).sort()).toEqual(["Alpha", "Beta", "Gamma", "Lonely"]);
    expect(g.nodes.find((n: any) => n.title === "Gamma").wanted).toBe(true);
    expect(g.edges).toEqual(expect.arrayContaining([{ from: a.id, to: b.id }, { from: b.id, to: a.id }, { from: a.id, to: "wanted:gamma" }]));
    expect((await t.call("GET", "/api/graph", { token: t.tokenFor("bob") })).body.nodes).toEqual([]);
  });
});
