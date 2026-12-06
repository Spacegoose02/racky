import { describe, expect, it } from "vitest";
import { groupBursts } from "../../web/src/stream";
import { cutMarkdown, plainSummary } from "../../web/src/util";
import type { Note } from "../../web/src/api";

const at = (min: number) => new Date(Date.UTC(2026, 11, 6, 12, 0) - min * 60000).toISOString();
const note = (id: string, nb: string, min: number, kind: Note["kind"] = "note"): Note => ({
  id, notebookId: nb, slug: id, title: id, tags: [], pinned: false, kind, visibility: "inherit", version: 1,
  authorId: "u", updatedBy: null, createdAt: at(min), updatedAt: at(min), deletedAt: null,
});

describe("stream", () => {
  it("folds a run of pages from one notebook into one item", () => {
    const items = groupBursts([
      note("m1", "a", 0, "memo"),
      note("w1", "wave", 1), note("w2", "wave", 2), note("w3", "wave", 3), note("w4", "wave", 4), note("w5", "wave", 5),
      note("x1", "b", 6), note("x2", "b", 7),
      note("w6", "wave", 200),
    ]);
    expect(items.map((i) => ("burst" in i ? `burst:${i.burst.length}` : i.note.id))).toEqual(["m1", "burst:5", "x1", "x2", "w6"]);
  });

  it("doesn't fold memos, short runs or pages far apart in time", () => {
    const spread = [0, 70, 140, 210, 280].map((m, i) => note(`p${i}`, "a", m));
    expect(groupBursts(spread).every((i) => "note" in i)).toBe(true);
    const memos = [0, 1, 2, 3, 4].map((m, i) => note(`m${i}`, "a", m, "memo"));
    expect(groupBursts(memos).every((i) => "note" in i)).toBe(true);
  });

  it("makes a plain summary and cuts markdown without half links", () => {
    expect(plainSummary("# Wavelength\n\n**One player** for [every](https://x) source.\n\n- [[wavelength/docs-ai-dj]]\n- [[a|Label]]", "Wavelength"))
      .toBe("One player for every source. docs-ai-dj Label");
    expect(cutMarkdown("- [[wavelength/docs-ai-dj]]\n- [[wavelength/docs-contribut", 999, true)).toBe("- [[wavelength/docs-ai-dj]]\n-…");
    expect(cutMarkdown("see [the docs](https://exa", 999, true)).toBe("see…");
    expect(cutMarkdown("a\n```js\nconst x", 999, true)).toBe("a\n```js\nconst x…\n```");
    expect(cutMarkdown("short", 100)).toBe("short");
  });
});
