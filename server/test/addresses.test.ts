import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

/** Agents find their files by address (notebook/slug), so an address may not move under them. */
describe("addresses of agent files", () => {
  let t: ReturnType<typeof setup>;
  let token: string;
  let nb: string;
  beforeEach(async () => {
    t = setup();
    token = t.tokenFor("alice");
    nb = (await t.call("POST", "/api/notebooks", { token, body: { title: "Racky" } })).body.id;
  });
  afterEach(() => t.cleanup());

  const FILE = "/api/notebooks/racky/files/agents-md";
  const put = async (raw: string, source = "mcp") => (await t.call("PUT", FILE, { token, raw, headers: { "x-racky-source": source } })).body;
  const web = (id: string, content: string) => t.call("PATCH", `/api/notes/${id}`, { token, body: { content }, headers: { "x-racky-source": "web" } });
  const slugOf = async (id: string) => (await t.call("GET", `/api/notes/${id}`, { token })).body.slug;

  it("stay the same when the title is changed in the web editor", async () => {
    const { id } = await put("# Agents md\nv1", "api");
    await web(id, "# Rules for agents\nv2");
    expect(await slugOf(id)).toBe("agents-md");
    expect(await put("# Rules for agents\nv3")).toMatchObject({ id, created: false });
  });

  it("stay the same from the first write by address on, for a note made in the web editor", async () => {
    const n = (await t.call("POST", "/api/notes", { token, body: { notebookId: nb, content: "# Agents\nx" }, headers: { "x-racky-source": "web" } })).body;
    await web(n.id, "# Agents md\nx");
    expect(await slugOf(n.id)).toBe("agents-md"); // nobody has asked for it yet, so it follows the title
    expect(await put("# Agents md\ny", "api")).toMatchObject({ id: n.id, created: false });
    await web(n.id, "# Something else\ny");
    expect(await slugOf(n.id)).toBe("agents-md");
  });

  it("are reused when the old note is in the trash, which can still be restored", async () => {
    const old = await put("# Old");
    await t.call("DELETE", `/api/notes/${old.id}`, { token });
    const fresh = await put("# New");
    expect(fresh).toMatchObject({ created: true });
    expect(await put("# New\nmore")).toMatchObject({ id: fresh.id, created: false });
    expect((await t.call("GET", FILE, { token })).body).toBe("# New\nmore");

    expect((await t.call("POST", `/api/notes/${old.id}/untrash`, { token })).status).toBe(200);
    expect(await slugOf(old.id)).toBe("agents-md-trashed");
    expect(await slugOf(fresh.id)).toBe("agents-md");
  });

  it("work for a daily note made again after the first was trashed", async () => {
    const daily = async () => (await t.call("POST", "/api/daily", { token, body: { date: "2026-12-01" } })).body;
    const first = await daily();
    await t.call("DELETE", `/api/notes/${first.note.id}`, { token });
    const second = await daily();
    expect(second).toMatchObject({ created: true, note: { slug: "2026-12-01" } });
    expect(await daily()).toMatchObject({ created: false, note: { id: second.note.id } });
  });
});
