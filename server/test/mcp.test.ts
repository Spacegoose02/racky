import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setup } from "./helpers.js";

let t: ReturnType<typeof setup>;
beforeEach(() => { t = setup(); });
afterEach(() => t.cleanup());

async function connect(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL("http://racky.test/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: (url, init) => t.app.request(String(url), init as RequestInit) as Promise<Response>,
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  return client;
}
const textOf = (r: any) => r.content[0].text as string;

describe("mcp", () => {
  it("rejects calls without a token", async () => {
    const r = await t.app.request("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);
  });

  it("lists tools and shares agent files through a project notebook", async () => {
    const c = await connect(t.tokenFor("alice"));
    const tools = (await c.listTools()).tools.map((x) => x.name);
    expect(tools).toEqual(expect.arrayContaining(["get_project_context", "write_note", "read_note", "search_notes", "append_note"]));

    await c.callTool({ name: "create_notebook", arguments: { title: "Racky" } });
    const w = JSON.parse(textOf(await c.callTool({ name: "write_note", arguments: { notebook: "racky", slug: "agents-md", title: "AGENTS.md", content: "# AGENTS.md\nRun npm test.", pinned: true } })));
    expect(w).toMatchObject({ path: "racky/agents-md", created: true, version: 1 });
    // writing again replaces it and bumps the version
    const w2 = JSON.parse(textOf(await c.callTool({ name: "write_note", arguments: { notebook: "racky", slug: "agents-md", content: "# AGENTS.md\nRun npm test and lint.", base_version: 1 } })));
    expect(w2).toMatchObject({ created: false, version: 2, conflict: false });

    await c.callTool({ name: "create_note", arguments: { notebook: "racky", content: "# Decisions\nUse SQLite #arch" } });
    const ctxText = textOf(await c.callTool({ name: "get_project_context", arguments: { project: "racky" } }));
    expect(ctxText).toContain("Run npm test and lint.");
    expect(ctxText).toContain("racky/decisions");

    await c.callTool({ name: "append_note", arguments: { note: "racky/decisions", text: "- 2026-11-30: MCP added" } });
    const read = textOf(await c.callTool({ name: "read_note", arguments: { note: "racky/decisions" } }));
    expect(read).toContain("MCP added");
    expect(read).toContain("tags: #arch");

    const found = JSON.parse(textOf(await c.callTool({ name: "search_notes", arguments: { query: "sqlite" } })));
    expect(found[0].path).toBe("racky/decisions");

    const hist = JSON.parse(textOf(await c.callTool({ name: "note_history", arguments: { note: "racky/agents-md" } })));
    expect(hist.map((h: any) => h.source)).toEqual(["mcp", "mcp"]);

    await c.callTool({ name: "append_note", arguments: { note: "racky/decisions", text: "See [[AGENTS.md]] and [[Roadmap]]" } });
    const links = JSON.parse(textOf(await c.callTool({ name: "note_links", arguments: { note: "racky/decisions" } })));
    expect(links.linksTo).toEqual([{ title: "AGENTS.md", path: "racky/agents-md", id: expect.any(String) }, { title: "Roadmap", missing: true }]);
    const back = JSON.parse(textOf(await c.callTool({ name: "note_links", arguments: { note: "racky/agents-md" } })));
    expect(back.linkedFrom.map((b: any) => b.path)).toEqual(["racky/decisions"]);
    await c.close();
  });

  it("read-only tokens can read but not write", async () => {
    const alice = await connect(t.tokenFor("alice"));
    await alice.callTool({ name: "create_notebook", arguments: { title: "Docs" } });
    const ro = await connect(t.tokenFor("alice", "read"));
    expect((await ro.callTool({ name: "list_notebooks", arguments: {} })).isError).toBeFalsy();
    const r = await ro.callTool({ name: "create_note", arguments: { notebook: "docs", content: "x" } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/read-only/);
  });

  it("can't see other users' notebooks", async () => {
    const alice = await connect(t.tokenFor("alice"));
    await alice.callTool({ name: "create_notebook", arguments: { title: "Secret" } });
    const bob = await connect(t.tokenFor("bob"));
    const r = await bob.callTool({ name: "read_note", arguments: { note: "secret/anything" } });
    expect(r.isError).toBe(true);
    expect(JSON.parse(textOf(await bob.callTool({ name: "list_notebooks", arguments: {} })))).toEqual([]);
  });
});
