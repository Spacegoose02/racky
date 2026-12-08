import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

const web = fs.mkdtempSync(path.join(os.tmpdir(), "racky-web-"));
fs.mkdirSync(path.join(web, "assets"));
fs.writeFileSync(path.join(web, "index.html"), "<!doctype html><html><head><title>Racky</title></head><body><div id=root></div></body></html>");
const js = "console.log('racky');\n".repeat(200);
fs.writeFileSync(path.join(web, "assets", "app.js"), js);
fs.writeFileSync(path.join(web, "assets", "app.js.br"), zlib.brotliCompressSync(js));
fs.writeFileSync(path.join(web, "assets", "plain.css"), "body{color:red}\n".repeat(200));
const t = setup({ RACKY_WEB_DIR: web });
afterAll(() => { t.cleanup(); fs.rmSync(web, { recursive: true, force: true }); });

describe("compression", () => {
  it("serves the precompressed brotli copy of a built asset", async () => {
    const res = await t.app.request("/assets/app.js", { headers: { "accept-encoding": "gzip, br" } });
    expect(res.headers.get("content-encoding")).toBe("br");
    expect(res.headers.get("vary")).toContain("Accept-Encoding");
    const body = Buffer.from(await res.arrayBuffer());
    expect(zlib.brotliDecompressSync(body).toString()).toBe(js);
  });

  it("gzips assets without a precompressed copy and API JSON, but only when asked", async () => {
    const css = await t.app.request("/assets/plain.css", { headers: { "accept-encoding": "gzip" } });
    expect(css.headers.get("content-encoding")).toBe("gzip");
    const plain = await t.app.request("/assets/app.js");
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toBe(js);

    const token = t.tokenFor("ann");
    const nb = (await t.call("POST", "/api/notebooks", { token, body: { title: "Zip" } })).body;
    for (let i = 0; i < 5; i++) await t.call("POST", "/api/notes", { token, body: { notebookId: nb.id, content: `# Note ${i}\n\n${"words ".repeat(100)}` } });
    const res = await t.app.request("/api/notes", { headers: { authorization: `Bearer ${token}`, "accept-encoding": "gzip" } });
    expect(res.headers.get("content-encoding")).toBe("gzip");
    const data = JSON.parse(zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString());
    expect(data.notes.length).toBe(5);
  });

  it("leaves attachment downloads alone", async () => {
    const token = t.tokenFor("ann");
    const up = await t.call("POST", "/api/attachments", { token, raw: "x".repeat(5000), headers: { "content-type": "text/plain", "x-filename": "a.txt" } });
    expect(up.status).toBeLessThan(300);
    const id = up.body.attachment?.id ?? up.body.id;
    const res = await t.app.request(`/api/attachments/${id}`, { headers: { authorization: `Bearer ${token}`, "accept-encoding": "gzip" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBeNull();
  });
});
