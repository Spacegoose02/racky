import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setup } from "./helpers.js";
import { cleanPlan, parseJson } from "../src/services/organize.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); /* first user, so admin */ });
afterEach(() => t.cleanup());

/** A fake model server: answers every POST with reply(body), as JSON or as server-sent events. */
async function fakeModel(reply: (body: any) => { json?: unknown; sse?: string[] }) {
  const calls: { url: string; body: any; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "null");
      calls.push({ url: req.url!, body, headers: req.headers });
      const r = reply(body);
      if (r.sse) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const e of r.sse) res.write(e);
        res.end();
      } else {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(r.json));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, calls, close: () => new Promise<void>((r) => server.close(() => r())) };
}
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
/** Claude streaming one text block that holds the given JSON. */
const claudeJson = (obj: unknown) => [
  sse("message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } }),
  sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
  sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: JSON.stringify(obj) } }),
  sse("content_block_stop", { type: "content_block_stop", index: 0 }),
  sse("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 50 } }),
  sse("message_stop", { type: "message_stop" }),
];

const post = async (body: Record<string, unknown>) => (await t.call("POST", "/api/notes", { token: tok, body })).body;

/** The motivating case: a toolbox guide with six markdown guides dropped into it. */
async function toolbox() {
  const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "IT" } })).body;
  const guide = await post({ notebookId: nb.id, content: "# IT Admin Toolbox", kind: "guide" });
  const names = ["ADDING-A-TOOL", "ADMIN-GUIDE", "MIGRATION-MAP", "SECRETS", "TOOL-REFERENCE", "USER-GUIDE"];
  const pages: Record<string, any> = {};
  for (const n of names) pages[n] = await post({ notebookId: nb.id, parentId: guide.id, content: `# ${n}\n\nAll about ${n.toLowerCase()}.` });
  return { nb, guide, pages };
}

const under = (tree: any[], parentId: string | null) => tree.filter((p) => p.parentId === parentId).map((p) => p.title);

describe("organize with AI", () => {
  it("proposes a layout with Claude, then applies it: overview, sections, order", async () => {
    const { nb, guide, pages: p } = await toolbox();
    const answer = {
      overviewTitle: "Start here",
      intro: "Everything for running the IT admin toolbox.",
      groups: [
        { title: "", summary: "", pages: [{ id: p["USER-GUIDE"].id, blurb: "For everyone" }] },
        { title: "Running it", summary: "Day-to-day admin.", pages: [{ id: p["ADMIN-GUIDE"].id, blurb: "Admin tasks" }, { id: p["ADDING-A-TOOL"].id, blurb: "Add a tool" }, { id: "made-up", blurb: "x" }] },
        { title: "Reference", summary: "Look things up.", pages: [{ id: p["TOOL-REFERENCE"].id, blurb: "" }, { id: p["SECRETS"].id, blurb: "Where secrets live" }, { id: p["ADMIN-GUIDE"].id, blurb: "dupe" }] },
        // MIGRATION-MAP forgotten: it is added at the end
      ],
    };
    const fake = await fakeModel(() => ({ sse: claudeJson(answer) }));
    try {
      await t.call("PUT", "/api/admin/ai", { token: tok, body: { provider: "anthropic", key: "sk-ant-test", url: fake.url } });
      const before = (await t.call("GET", `/api/notes/${p["SECRETS"].id}`, { token: tok })).body;
      const r = await t.call("POST", `/api/notebooks/${nb.id}/organize`, { token: tok, body: { parentId: guide.id } });
      expect(r.status).toBe(200);
      const req = fake.calls[0]!.body;
      expect(req.output_config.format.type).toBe("json_schema");
      expect(JSON.stringify(req.messages)).toContain("All about secrets");
      expect(r.body.pages).toHaveLength(6);
      const plan = r.body.plan;
      expect(plan.overview.title).toBe("Start here");
      expect(plan.groups.map((g: any) => g.title)).toEqual([null, "Running it", "Reference", null]);
      expect(plan.groups[3].pages.map((x: any) => x.id)).toEqual([p["MIGRATION-MAP"].id]);

      // proposing changed nothing
      const tree0 = (await t.call("GET", `/api/notebooks/${nb.id}/tree`, { token: tok })).body.pages;
      expect(under(tree0, guide.id)).toHaveLength(6);

      // the person renames a section before applying
      plan.groups[2].title = "Look-ups";
      const a = await t.call("POST", `/api/notebooks/${nb.id}/organize/apply`, { token: tok, body: { plan } });
      expect(a.status).toBe(200);
      expect(under(a.body.pages, guide.id)).toEqual(["Start here", "USER-GUIDE", "Running it", "Look-ups", "MIGRATION-MAP"]);
      const running = a.body.pages.find((x: any) => x.title === "Running it");
      expect(under(a.body.pages, running.id)).toEqual(["ADMIN-GUIDE", "ADDING-A-TOOL"]);
      const overview = (await t.call("GET", `/api/notes/${a.body.overviewId}`, { token: tok })).body;
      expect(overview.content).toContain("## Contents");
      expect(overview.content).toContain(`[Running it](/n/${running.id})`);
      expect(overview.content).toContain(`[SECRETS](/n/${p["SECRETS"].id}) — Where secrets live`);
      // moved pages keep their text, version and date
      const after = (await t.call("GET", `/api/notes/${p["SECRETS"].id}`, { token: tok })).body;
      expect([after.version, after.updatedAt, after.content]).toEqual([before.version, before.updatedAt, before.content]);
      // the overview's links count as backlinks
      const back = (await t.call("GET", `/api/notes/${p["USER-GUIDE"].id}/backlinks`, { token: tok }));
      if (back.status === 200) expect(JSON.stringify(back.body)).toContain(a.body.overviewId);
    } finally { await fake.close(); }
  });

  it("works with OpenAI-compatible servers and rewrites its own overview when run again", async () => {
    const { nb, guide, pages: p } = await toolbox();
    const ids = Object.values(p).map((x: any) => x.id);
    let call = 0;
    const fake = await fakeModel((body) => {
      call++;
      // the second time, the previous overview isn't offered as a page
      if (call === 2) expect(JSON.stringify(body.messages)).not.toContain("## Contents");
      const reply = { overviewTitle: "Overview", intro: "Hi.", groups: [{ title: "", summary: "", pages: [...ids].reverse().map((id) => ({ id, blurb: "" })) }] };
      return { json: { model: "llama", choices: [{ message: { role: "assistant", content: "Here you go:\n```json\n" + JSON.stringify(reply) + "\n```" } }] } };
    });
    try {
      await t.call("PUT", "/api/admin/ai", { token: tok, body: { provider: "openai", url: fake.url, model: "llama" } });
      const r1 = await t.call("POST", `/api/notebooks/${nb.id}/organize`, { token: tok, body: { parentId: guide.id } });
      expect(r1.status).toBe(200);
      expect(fake.calls[0]!.url).toBe("/chat/completions");
      const a1 = await t.call("POST", `/api/notebooks/${nb.id}/organize/apply`, { token: tok, body: { plan: r1.body.plan } });
      expect(under(a1.body.pages, guide.id)).toEqual(["Overview", "USER-GUIDE", "TOOL-REFERENCE", "SECRETS", "MIGRATION-MAP", "ADMIN-GUIDE", "ADDING-A-TOOL"]);

      const r2 = await t.call("POST", `/api/notebooks/${nb.id}/organize`, { token: tok, body: { parentId: guide.id } });
      expect(r2.body.plan.overviewId).toBe(a1.body.overviewId);
      const a2 = await t.call("POST", `/api/notebooks/${nb.id}/organize/apply`, { token: tok, body: { plan: r2.body.plan } });
      expect(a2.body.overviewId).toBe(a1.body.overviewId);
      expect(under(a2.body.pages, guide.id).filter((x: string) => x === "Overview")).toHaveLength(1);
    } finally { await fake.close(); }
  });

  it("refuses when AI is off, for read-only people, and plans that don't match the pages", async () => {
    const { nb, guide, pages: p } = await toolbox();
    const off = await t.call("POST", `/api/notebooks/${nb.id}/organize`, { token: tok, body: { parentId: guide.id } });
    expect(off.status).toBe(409);

    const bob = t.tokenFor("bob");
    const users = (await t.call("GET", "/api/users", { token: tok })).body.users;
    await t.call("PUT", `/api/notebooks/${nb.id}/members/${users.find((u: any) => u.username === "bob").id}`, { token: tok, body: { role: "viewer" } });
    expect((await t.call("POST", `/api/notebooks/${nb.id}/organize`, { token: bob, body: { parentId: guide.id } })).status).toBe(403);

    const other = await post({ notebookId: nb.id, content: "# Elsewhere" });
    const bad = { parentId: guide.id, overview: null, overviewId: null, groups: [{ title: null, summary: "", pages: [{ id: other.id, blurb: "" }] }] };
    expect((await t.call("POST", `/api/notebooks/${nb.id}/organize/apply`, { token: tok, body: { plan: bad } })).status).toBe(400);

    // a plan without an overview or sections just reorders; pages it leaves out stay, at the end
    const plain = { parentId: guide.id, overview: null, overviewId: null, groups: [{ title: null, summary: "", pages: [{ id: p["SECRETS"].id, blurb: "" }] }] };
    const a = await t.call("POST", `/api/notebooks/${nb.id}/organize/apply`, { token: tok, body: { plan: plain } });
    expect(a.status).toBe(200);
    expect(under(a.body.pages, guide.id)[0]).toBe("SECRETS");
    expect(under(a.body.pages, guide.id)).toHaveLength(6);
  });
});

describe("cleaning up the model's answer", () => {
  it("finds JSON wrapped in prose", () => {
    expect(parseJson('Sure! {"intro": "x", "groups": []} Hope that helps')).toEqual({ intro: "x", groups: [] });
    expect(() => parseJson("no idea")).toThrow();
  });
  it("flattens one-page sections and a section holding everything", () => {
    const kids = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const one = cleanPlan({ groups: [{ title: "Solo", pages: [{ id: "a" }] }, { title: "Pair", pages: [{ id: "b" }, { id: "c" }] }] }, null, kids, null);
    expect(one.groups.map((g) => g.title)).toEqual([null, "Pair"]);
    const all = cleanPlan({ groups: [{ title: "Everything", pages: kids }] }, null, kids, null);
    expect(all.groups).toEqual([{ title: null, summary: "", pages: kids.map((k) => ({ id: k.id, blurb: "" })) }]);
    expect(all.overview?.title).toBe("Overview");
  });
});
