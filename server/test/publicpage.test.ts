import { describe, expect, it } from "vitest";
import { splitFrontMatter, withTitleHeading } from "../../web/src/props";

describe("public page title heading", () => {
  it("adds the title when the note has no heading", () => {
    expect(withTitleHeading("Some text", "Guide")).toBe("# Guide\n\nSome text");
  });

  it("leaves a note that starts with a heading alone", () => {
    expect(withTitleHeading("# Own heading\n\ntext", "Guide")).toBe("# Own heading\n\ntext");
  });

  it("keeps front matter at the top so it still renders as properties", () => {
    const md = "---\nsource: trailmark\nsteps: 7\n---\n1. Click **Save**\n";
    const out = withTitleHeading(md, "Request time off");
    expect(out.startsWith("---\nsource: trailmark")).toBe(true);
    const fm = splitFrontMatter(out);
    expect(fm.props).toEqual({ source: "trailmark", steps: "7" });
    expect(fm.body).toBe("# Request time off\n\n1. Click **Save**\n");
  });

  it("does not add a second heading after front matter", () => {
    const md = "---\nstatus: Done\n---\n# Already titled\n\nbody";
    expect(withTitleHeading(md, "Other")).toBe(md);
  });
});
