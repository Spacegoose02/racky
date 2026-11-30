import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { cardUrl } from "../src/services/raccboard.js";

let t: ReturnType<typeof setup>;
let tok: string;
beforeEach(() => { t = setup(); tok = t.tokenFor("alice"); });
afterEach(() => t.cleanup());

const B = "11111111-aaaa-4bbb-8ccc-000000000001";
const L = "22222222-aaaa-4bbb-8ccc-000000000002";

/** A tiny in-memory Raccboard. */
function fakeRaccboard(opts: { token?: string; down?: boolean } = {}) {
  const cards = new Map<string, any>();
  const calls: string[] = [];
  let n = 0;
  cards.set("card-1", { id: "card-1", list_id: L, board_id: B, list_name: "Doing", title: "Existing card", description: "Some text", completed: 0, archived: 0, due_date: "2026-12-24" });
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}${url.search}`);
    if (opts.down) throw new Error("connect ECONNREFUSED");
    if ((init?.headers as Record<string, string>)?.Authorization !== `Bearer ${opts.token ?? "rb_good_token"}`) return new Response("{}", { status: 401 });
    const p = url.pathname.replace(/^\/api/, "");
    if (method === "GET" && p === "/boards") return Response.json([{ id: B, name: "Racky", color: "#f80" }, { id: "old", name: "Old", archived: 1 }]);
    if (method === "GET" && p === `/boards/${B}`) return Response.json({ board: { id: B, name: "Racky" }, lists: [{ id: L, name: "Doing" }, { id: "x", name: "Gone", archived: 1 }] });
    if (method === "GET" && p === "/search")
      return Response.json({ boards: [], cards: [...cards.values()].filter((c) => c.title.toLowerCase().includes(url.searchParams.get("q")!.toLowerCase())).map((c) => ({ id: c.id, title: c.title, list_name: c.list_name, board_id: c.board_id, board_name: "Racky" })) });
    if (method === "POST" && p === `/lists/${L}/cards`) {
      const body = JSON.parse(String(init!.body));
      const c = { id: `new-${++n}`, list_id: L, board_id: B, list_name: "Doing", title: body.title, description: "", completed: 0, archived: 0 };
      cards.set(c.id, c);
      return Response.json(c, { status: 201 });
    }
    const m = p.match(/^\/cards\/([^/]+)$/);
    if (m) {
      const c = cards.get(decodeURIComponent(m[1]!));
      if (!c) return new Response("{}", { status: 404 });
      if (method === "GET") return Response.json({ card: c, checklists: [{ items: [{ done: 1 }, { done: 0 }] }] });
      if (method === "PATCH") { Object.assign(c, JSON.parse(String(init!.body))); return Response.json(c); }
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fetch: fetchImpl, cards, calls };
}

async function note(content = "# Plan the release\nsteps") {
  const nb = (await t.call("POST", "/api/notebooks", { token: tok, body: { title: "Work" } })).body;
  return (await t.call("POST", "/api/notes", { token: tok, body: { notebookId: nb.id, content } })).body;
}

describe("raccboard", () => {
  it("builds card urls from hash routes", () => {
    expect(cardUrl("https://rb.example", B, "c1")).toBe(`https://rb.example/#/b/${B}/c/c1`);
  });

  it("connects only with a working token and hides it", async () => {
    const rb = fakeRaccboard();
    t.ctx.fetch = rb.fetch;
    expect((await t.call("GET", "/api/raccboard", { token: tok })).body).toEqual({ connected: false });
    expect((await t.call("PUT", "/api/raccboard", { token: tok, body: { url: "https://rb.example", token: "rb_wrong_token" } })).status).toBe(502);
    const ok = await t.call("PUT", "/api/raccboard", { token: tok, body: { url: "https://rb.example/api/", token: "rb_good_token" } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ connected: true, url: "https://rb.example", boards: 2 });
    expect(JSON.stringify((await t.call("GET", "/api/raccboard", { token: tok })).body)).not.toContain("rb_good_token");
    const boards = (await t.call("GET", "/api/raccboard/boards", { token: tok })).body.boards;
    expect(boards).toEqual([{ id: B, name: "Racky", color: "#f80" }]);
    const lists = (await t.call("GET", `/api/raccboard/boards/${B}`, { token: tok })).body;
    expect(lists.lists).toEqual([{ id: L, name: "Doing" }]);
    // another user isn't connected
    const bob = t.tokenFor("bob");
    expect((await t.call("GET", "/api/raccboard/boards", { token: bob })).status).toBe(400);
  });

  it("links an existing card both ways, shows live status, and unlinks", async () => {
    const rb = fakeRaccboard();
    t.ctx.fetch = rb.fetch;
    await t.call("PUT", "/api/raccboard", { token: tok, body: { url: "https://rb.example", token: "rb_good_token" } });
    const n = await note();
    const found = (await t.call("GET", "/api/raccboard/search?q=existing", { token: tok })).body.cards;
    expect(found[0]).toMatchObject({ id: "card-1", url: `https://rb.example/#/b/${B}/c/card-1` });

    const r = await t.call("POST", `/api/notes/${n.id}/cards`, { token: tok, body: { cardId: "card-1" } });
    expect(r.status).toBe(201);
    expect(r.body.cards[0]).toMatchObject({ cardId: "card-1", title: "Existing card", live: true, list: "Doing", dueDate: "2026-12-24", checklist: { done: 1, total: 2 } });
    const desc = rb.cards.get("card-1").description;
    expect(desc).toMatch(/^Some text\n\n📝 Racky: \[Plan the release\]\(http:\/\/localhost\/n\/[0-9a-f]{24}\)$/);

    // linking again doesn't add a second line
    await t.call("POST", `/api/notes/${n.id}/cards`, { token: tok, body: { cardId: "card-1" } });
    expect(rb.cards.get("card-1").description.match(/Racky:/g)).toHaveLength(1);

    // card renamed in Raccboard shows up on the note
    rb.cards.get("card-1").title = "Renamed";
    expect((await t.call("GET", `/api/notes/${n.id}/cards`, { token: tok })).body.cards[0].title).toBe("Renamed");

    expect((await t.call("DELETE", `/api/notes/${n.id}/cards/card-1`, { token: tok })).status).toBe(204);
    expect(rb.cards.get("card-1").description).toBe("Some text");
    expect((await t.call("GET", `/api/notes/${n.id}/cards`, { token: tok })).body.cards).toEqual([]);
  });

  it("creates a card from a note and falls back when Raccboard is down", async () => {
    const rb = fakeRaccboard();
    t.ctx.fetch = rb.fetch;
    await t.call("PUT", "/api/raccboard", { token: tok, body: { url: "https://rb.example", token: "rb_good_token" } });
    const n = await note();
    const r = await t.call("POST", `/api/notes/${n.id}/cards`, { token: tok, body: { listId: L } });
    expect(r.status).toBe(201);
    expect(r.body.cards[0]).toMatchObject({ cardId: "new-1", title: "Plan the release", url: `https://rb.example/#/b/${B}/c/new-1` });
    expect(rb.cards.get("new-1").description).toContain("📝 Racky: [Plan the release]");

    t.ctx.fetch = fakeRaccboard({ down: true }).fetch;
    const cards = (await t.call("GET", `/api/notes/${n.id}/cards`, { token: tok })).body.cards;
    expect(cards[0]).toMatchObject({ cardId: "new-1", title: "Plan the release", live: false });

    rb.cards.delete("new-1");
    t.ctx.fetch = rb.fetch;
    expect((await t.call("GET", `/api/notes/${n.id}/cards`, { token: tok })).body.cards[0]).toMatchObject({ live: false, gone: true });
  });

  it("keeps links private to people who can read the note", async () => {
    const rb = fakeRaccboard();
    t.ctx.fetch = rb.fetch;
    await t.call("PUT", "/api/raccboard", { token: tok, body: { url: "https://rb.example", token: "rb_good_token" } });
    const n = await note();
    await t.call("POST", `/api/notes/${n.id}/cards`, { token: tok, body: { cardId: "card-1" } });
    const bob = t.tokenFor("bob");
    expect((await t.call("GET", `/api/notes/${n.id}/cards`, { token: bob })).status).toBe(404);
    expect((await t.call("POST", `/api/notes/${n.id}/cards`, { token: t.tokenFor("alice", "read"), body: { cardId: "card-1" } })).status).toBe(403);
  });
});
