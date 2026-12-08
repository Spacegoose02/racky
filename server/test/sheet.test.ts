import { describe, expect, it } from "vitest";
// The sheet engine lives in the web app; it is plain TypeScript, so it is tested here with the rest.
import { compute, formatSheet, hasHeader, parseClipboard, parseSheet, replaceSheet, splitRow } from "../../web/src/sheet";

const show = (src: string) => {
  const g = parseSheet(src);
  const c = compute(g);
  return g.map((row, r) => row.map((_, i) => c.display(r, i)));
};

describe("sheets", () => {
  it("splits rows on commas, but not inside brackets or quotes", () => {
    expect(splitRow("a, b ,c")).toEqual(["a", "b", "c"]);
    expect(splitRow('=SUM(A1, B1), =IF(A1>1, "x, y", "z"), "Smith, Jo"')).toEqual(['=SUM(A1, B1)', '=IF(A1>1, "x, y", "z")', "Smith, Jo"]);
    expect(splitRow('"say ""hi"""')).toEqual(['say "hi"']);
  });

  it("works out formulas, references and ranges", () => {
    const out = show([
      "Item, Qty, Price, Total",
      "Apples, 3, 0.5, =B2*C2",
      "Pears, 2, 0.75, =B3*C3",
      "Total, =SUM(B2:B3), =AVERAGE(C2:C3), =SUM(D2:D3)",
    ].join("\n"));
    expect(out[1]![3]).toBe("1.5");
    expect(out[3]).toEqual(["Total", "5", "0.625", "3"]);
    expect(show("1, =SUM(A:A)\n2,")[0]![1]).toBe("3");
  });

  it("handles operators, precedence and the common functions", () => {
    const out = show([
      "=1+2*3, =(1+2)*3, =2^3^2, =-2^2, =10%, =0.1+0.2",
      '="a"&"b"&1, =3>2, ="b"<"a", =ROUND(2.345, 2), =MAX(1, 5, 3), =MIN(4, $A$1)',
      '=IF(A1>5, "big", "small"), =COUNT(A1:F1), =COUNTA(A2:F2), =SUMIF(A1:F1, ">5"), =COUNTIF(A2:F2, "TRUE"), =IFERROR(1/0, "none")',
      '=UPPER("racky"), =LEN("four"), =MOD(-7, 3), =ABS(-4), =MEDIAN(1, 9, 2), =CONCAT("x", 1, 2)',
      '"$1,200"' + ", 40%, -3, =A5+B5+C5, =PRODUCT(A5, 2), =AVG(1, 2)",
    ].join("\n"));
    expect(out[0]).toEqual(["7", "9", "512", "4", "0.1", "0.3"]);
    expect(out[1]).toEqual(["ab1", "TRUE", "FALSE", "2.35", "5", "4"]);
    expect(out[2]).toEqual(["big", "6", "6", "528", "1", "none"]);
    expect(out[3]).toEqual(["RACKY", "4", "2", "4", "2", "x12"]);
    expect(out[4]).toEqual(["$1,200", "40%", "-3", "1197.4", "2400", "1.5"]);
  });

  it("shows errors instead of breaking", () => {
    const out = show("=1/0, =A1, =C1, =NOPE(1), =1+, =Z99+1, =\"x\"*2");
    expect(out[0]).toEqual(["#DIV/0!", "#DIV/0!", "#CYCLE!", "#NAME?", "#ERROR!", "1", "#VALUE!"]);
  });

  it("writes back to text and replaces the right block in a note", () => {
    const g = parseSheet('Name, Note\nSmith, "a, b"\n=SUM(1, 2),');
    expect(g).toEqual([["Name", "Note"], ["Smith", "a, b"], ["=SUM(1, 2)", ""]]);
    expect(formatSheet(g)).toBe('Name, Note\nSmith, "a, b"\n=SUM(1, 2)');
    expect(parseSheet(formatSheet(g))).toEqual(g);

    const md = "# Budget\n\n```sheet\na, 1\n```\n\ntext\n\n```sheet\nb, 2\n```\n";
    expect(replaceSheet(md, 9, "b, 3\nc, =B1")).toBe("# Budget\n\n```sheet\na, 1\n```\n\ntext\n\n```sheet\nb, 3\nc, =B1\n```\n");
    expect(replaceSheet(md, 3, "z")).toBe("# Budget\n\n```sheet\nz\n```\n\ntext\n\n```sheet\nb, 2\n```\n");
    expect(replaceSheet(md, 1, "z")).toBeNull();
  });

  it("spots a header row and reads pasted cells", () => {
    expect(hasHeader(parseSheet("Item, Qty\nA, 1"))).toBe(true);
    expect(hasHeader(parseSheet("1, 2\n3, 4"))).toBe(false);
    expect(parseClipboard("a\tb\n1\t2\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseClipboard("plain")).toBeNull();
    // A tab-separated line (pasted into the note as text) splits on tabs, so commas and pipes stay in their cell.
    const row = "Amber Young\t3\tPC244, PC463\tPC244: 07/13/2026 21:38:59 | PC463: 12/01/2026 07:26:32";
    const g = parseSheet("Name, Count, PCs, Seen\n" + row);
    expect(g[1]).toEqual(["Amber Young", "3", "PC244, PC463", "PC244: 07/13/2026 21:38:59 | PC463: 12/01/2026 07:26:32"]);
    expect(parseSheet(formatSheet(g))).toEqual(g);
  });
});

import { applyFormat, cellStyle, formatNumber, formatSheetDoc, moveFormula, parseSheetDoc, sortRows } from "../../web/src/sheet";

describe("sheet formatting", () => {
  it("keeps @format lines out of the cells and writes them back", () => {
    const src = "Item, Price\nTea, 3.5\n@format B currency:€ right\n@format A1:B1 bold";
    const doc = parseSheetDoc(src);
    expect(doc.grid).toEqual([["Item", "Price"], ["Tea", "3.5"]]);
    expect(doc.formats).toEqual([
      { range: "B", style: { num: "currency", symbol: "€", align: "right" } },
      { range: "A1:B1", style: { bold: true } },
    ]);
    expect(parseSheetDoc(formatSheetDoc(doc))).toEqual(doc);
  });

  it("works out a cell's style from columns and ranges, later rules winning", () => {
    const f = parseSheetDoc("a\n@format B percent\n@format B2 bold\n@format A1:C1 italic left\n@format B1 center").formats;
    expect(cellStyle(f, 1, 1)).toEqual({ num: "percent", bold: true });
    expect(cellStyle(f, 0, 1)).toEqual({ num: "percent", italic: true, align: "center" });
    expect(cellStyle(f, 4, 0)).toEqual({});
    const g = applyFormat(applyFormat(f, "b2", { italic: true }), "B2", { bold: undefined });
    expect(g.find((x) => x.range === "B2")!.style).toEqual({ italic: true });
    expect(applyFormat(g, "B2", null).some((x) => x.range === "B2")).toBe(false);
  });

  it("formats numbers", () => {
    expect(formatNumber(1234.5, { num: "currency" })).toBe("$1,234.50");
    expect(formatNumber(-2, { num: "currency", symbol: "€" })).toBe("-€2.00");
    expect(formatNumber(0.125, { num: "percent" })).toBe("12.5%");
    expect(formatNumber(0.125, { num: "percent", decimals: 0 })).toBe("13%");
    expect(formatNumber(1234567.891, { num: "number", decimals: 2 })).toBe("1,234,567.89");
    expect(formatNumber(3.14159, { decimals: 2 })).toBe("3.14");
    expect(formatNumber(5, { bold: true })).toBeNull();
  });
});

describe("sheet sorting", () => {
  const grid = [
    ["Item", "Qty", "Price", "Total"],
    ["Pears", "2", "3", "=B2*C2"],
    ["apples", "10", "1", "=B3*C3"],
    ["Figs", "", "4", "=B4*C4"],
    ["Total", "", "", "=SUM(D2:D4)"],
  ];

  it("keeps the header and total, and rewrites row formulas", () => {
    expect(sortRows(grid, 0)).toEqual([
      ["Item", "Qty", "Price", "Total"],
      ["apples", "10", "1", "=B2*C2"],
      ["Figs", "", "4", "=B3*C3"],
      ["Pears", "2", "3", "=B4*C4"],
      ["Total", "", "", "=SUM(D2:D4)"],
    ]);
  });

  it("sorts numbers before text and blanks last, either way", () => {
    expect(sortRows(grid, 1).map((r) => r[0])).toEqual(["Item", "Pears", "apples", "Figs", "Total"]);
    expect(sortRows(grid, 1, "desc").map((r) => r[0])).toEqual(["Item", "apples", "Pears", "Figs", "Total"]);
    expect(sortRows([["10"], ["b"], ["a"], ["9"]], 0).map((r) => r[0])).toEqual(["9", "10", "a", "b"]);
  });

  it("only moves own-row references that aren't absolute", () => {
    expect(moveFormula('=A2*$B$1+A$2+C1&"A2"', 1, 4)).toBe('=A5*$B$1+A$2+C1&"A2"');
  });
});
