/**
 * Spreadsheets inside notes. A sheet is a fenced block, so the note stays plain markdown:
 *
 *   ```sheet
 *   Item, Qty, Price, Total
 *   Apples, 3, 0.5, =B2*C2
 *   Pears, 2, 0.75, =B3*C3
 *   Total, =SUM(B2:B3), , =SUM(D2:D3)
 *   ```
 *
 * Each line is a row and commas split the cells (commas inside brackets or "quotes" don't).
 * A cell that starts with = is a formula: cell references (A1, $B$2), ranges (A1:C3, B:B),
 * + - * / ^ %, & to join text, comparisons, and the functions in FUNCTIONS.
 */

export type Grid = string[][];
export type Value = number | string | boolean | SheetError | Value[];
export class SheetError {
  constructor(readonly code: string) {}
  toString() { return this.code; }
}
const err = (code: string) => new SheetError(code);

// ---------- text <-> grid ----------

/**
 * Split one line into cells. Commas inside (brackets) or "quotes" stay in the cell.
 * A line with tabs in it (pasted from a spreadsheet) splits on the tabs only.
 */
export function splitRow(line: string): string[] {
  if (line.includes("\t")) return line.split("\t").map((c) => c.trim());
  const cells: string[] = [];
  let cur = "", depth = 0, quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '""'; i++; continue; }
      if (ch === '"') quoted = false;
      cur += ch;
      continue;
    }
    if (ch === '"') { quoted = true; cur += ch; continue; }
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) { cells.push(cur); cur = ""; continue; }
    cur += ch;
  }
  cells.push(cur);
  return cells.map((c) => {
    const t = c.trim();
    if (!t.startsWith("=") && t.length >= 2 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replace(/""/g, '"');
    return t;
  });
}

export function parseSheet(src: string): Grid {
  const lines = src.replace(/\r/g, "").split("\n");
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  const rows = lines.map(splitRow);
  const width = Math.max(1, ...rows.map((r) => r.length));
  if (!rows.length) rows.push([""]);
  return rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
}

function cellText(v: string): string {
  v = v.replace(/[\r\n]+/g, " ");
  const plain = v === v.trim() && !v.startsWith('"') && splitRow(v).length === 1 && splitRow(v)[0] === v;
  return plain ? v : `"${v.replace(/"/g, '""')}"`;
}

/** Back to text. Empty cells at the end of a row are left off. */
export function formatSheet(grid: Grid): string {
  return grid
    .map((row) => {
      const r = [...row];
      while (r.length > 1 && r[r.length - 1] === "") r.pop();
      return r.map(cellText).join(", ").replace(/, $/, ",").trimEnd();
    })
    .join("\n");
}

/**
 * Replace the source of the ```sheet block that opens on `line` (1-based) of a note.
 * Returns null when that line isn't the start of a sheet (a sheet inside a quote, say).
 */
export function replaceSheet(md: string, line: number, body: string): string | null {
  const lines = md.split("\n");
  const open = lines[line - 1]?.match(/^\s*(`{3,}|~{3,})\s*sheet\b/i);
  if (!open) return null;
  const fence = open[1]!;
  const close = new RegExp(`^\\s*\\${fence[0]}{${fence.length},}\\s*$`);
  let end = line;
  while (end < lines.length && !close.test(lines[end]!)) end++;
  return [...lines.slice(0, line), ...(body ? body.split("\n") : []), ...lines.slice(end)].join("\n");
}

// ---------- addresses ----------

export function colName(i: number): string {
  let s = "";
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}
export function colIndex(name: string): number {
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
export const addr = (r: number, c: number) => `${colName(c)}${r + 1}`;

// ---------- formulas ----------

type Tok = { t: "num"; v: number } | { t: "str"; v: string } | { t: "ref"; v: string } | { t: "name"; v: string } | { t: "op"; v: string };

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    const rest = s.slice(i);
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^\d+(\.\d+)?([eE][+-]?\d+)?|^\.\d+/))) { out.push({ t: "num", v: parseFloat(m[0]) }); i += m[0].length; continue; }
    if (ch === '"') {
      let j = i + 1, v = "";
      for (; j < s.length; j++) {
        if (s[j] === '"' && s[j + 1] === '"') { v += '"'; j++; continue; }
        if (s[j] === '"') break;
        v += s[j];
      }
      if (j >= s.length) throw err("#ERROR!");
      out.push({ t: "str", v });
      i = j + 1;
      continue;
    }
    if ((m = rest.match(/^\$?[A-Za-z]{1,3}\$?\d+(:\$?[A-Za-z]{1,3}\$?\d+)?(?![\w(])/))) { out.push({ t: "ref", v: m[0].replace(/\$/g, "").toUpperCase() }); i += m[0].length; continue; }
    if ((m = rest.match(/^\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}(?![\w(])/))) { out.push({ t: "ref", v: m[0].replace(/\$/g, "").toUpperCase() }); i += m[0].length; continue; }
    if ((m = rest.match(/^[A-Za-z_][\w.]*/))) { out.push({ t: "name", v: m[0].toUpperCase() }); i += m[0].length; continue; }
    if ((m = rest.match(/^(<=|>=|<>|!=|[-+*/^&%=<>(),;:])/))) { out.push({ t: "op", v: m[0] === "!=" ? "<>" : m[0] === ";" ? "," : m[0] }); i += m[0].length; continue; }
    throw err("#ERROR!");
  }
  return out;
}

type Node =
  | { k: "lit"; v: Value }
  | { k: "ref"; v: string }
  | { k: "un"; op: string; a: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "pct"; a: Node }
  | { k: "call"; name: string; args: Node[] };

const PREC: Record<string, number> = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 6 };

function parse(toks: Tok[]): Node {
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => { const t = peek(); return t?.t === "op" && t.v === v; };
  const expect = (v: string) => { if (!isOp(v)) throw err("#ERROR!"); p++; };
  function primary(): Node {
    const t = toks[p++];
    if (!t) throw err("#ERROR!");
    if (t.t === "num") return { k: "lit", v: t.v };
    if (t.t === "str") return { k: "lit", v: t.v };
    if (t.t === "ref") return { k: "ref", v: t.v };
    if (t.t === "name") {
      if (isOp("(")) {
        p++;
        const args: Node[] = [];
        if (!isOp(")")) {
          for (;;) {
            args.push(isOp(",") || isOp(")") ? { k: "lit", v: "" } : expr(0));
            if (isOp(",")) { p++; continue; }
            break;
          }
        }
        expect(")");
        return { k: "call", name: t.v, args };
      }
      if (t.v === "TRUE" || t.v === "FALSE") return { k: "lit", v: t.v === "TRUE" };
      throw err("#NAME?");
    }
    if (t.v === "(") { const e = expr(0); expect(")"); return e; }
    if (t.v === "-" || t.v === "+") return { k: "un", op: t.v, a: expr(7) }; // -2^2 is 4, as in Excel
    throw err("#ERROR!");
  }
  function expr(min: number): Node {
    let left = primary();
    for (;;) {
      if (isOp("%")) { p++; left = { k: "pct", a: left }; continue; }
      const t = peek();
      if (t?.t !== "op" || !(t.v in PREC)) break;
      const prec = PREC[t.v]!;
      if (prec < min) break;
      p++;
      // ^ binds to the right, the rest to the left
      left = { k: "bin", op: t.v, a: left, b: expr(t.v === "^" ? prec : prec + 1) };
    }
    return left;
  }
  const n = expr(0);
  if (p < toks.length) throw err("#ERROR!");
  return n;
}

/** "12", "-3.5", "$1,200", "40%" are numbers; anything else is text. */
export function asNumber(raw: string): number | null {
  const s = raw.trim();
  const m = s.match(/^([-+]?)[$€£¥]?([-+]?)(\d{1,3}(?:,\d{3})+|\d*)(\.\d+)?(%?)$/);
  if (!m || (!m[3] && !m[4])) return null;
  const n = parseFloat((m[3] ?? "").replace(/,/g, "") + (m[4] ?? "")) * (m[1] === "-" || m[2] === "-" ? -1 : 1);
  return m[5] ? n / 100 : n;
}

const flat = (vs: Value[]): Value[] => vs.flatMap((v) => (Array.isArray(v) ? flat(v) : [v]));
function num(v: Value): number {
  if (v instanceof SheetError) throw v;
  if (Array.isArray(v)) return num(v[0] ?? 0);
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === "") return 0;
  const n = asNumber(v);
  if (n === null) throw err("#VALUE!");
  return n;
}
function str(v: Value): string {
  if (v instanceof SheetError) throw v;
  if (Array.isArray(v)) return str(v[0] ?? "");
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return showNumber(v);
  return v;
}
const bool = (v: Value): boolean => (typeof v === "string" && v !== "" && asNumber(v) === null ? v.toUpperCase() === "TRUE" : num(v) !== 0);
/** Numbers in a list of values: text and empty cells in ranges are skipped, like Excel. */
const nums = (vs: Value[]): number[] => flat(vs).flatMap((v) => {
  if (v instanceof SheetError) throw v;
  if (typeof v === "number") return [v];
  if (typeof v === "boolean") return [];
  const n = asNumber(String(v));
  return n === null ? [] : [n];
});

function matches(v: Value, crit: Value): boolean {
  const c = str(crit);
  const m = c.match(/^(<=|>=|<>|=|<|>)?(.*)$/)!;
  const op = m[1] ?? "=", target = m[2]!;
  const tn = asNumber(target), vn = typeof v === "number" ? v : typeof v === "string" ? asNumber(v) : null;
  if (tn !== null && vn !== null) {
    return { "=": vn === tn, "<>": vn !== tn, "<": vn < tn, ">": vn > tn, "<=": vn <= tn, ">=": vn >= tn }[op]!;
  }
  const a = str(v).toLowerCase(), b = target.toLowerCase();
  const like = new RegExp("^" + b.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
  return op === "<>" ? !like.test(a) : op === "=" ? like.test(a) : { "<": a < b, ">": a > b, "<=": a <= b, ">=": a >= b }[op]!;
}

const round = (n: number, d: number) => { const f = 10 ** d; return Math.round(n * f + Math.sign(n) * 1e-9) / f; };
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };

type Fn = (args: Value[], raw: Node[], ev: (n: Node) => Value) => Value;
const FUNCTIONS: Record<string, Fn> = {
  SUM: (a) => nums(a).reduce((s, x) => s + x, 0),
  AVERAGE: (a) => { const xs = nums(a); if (!xs.length) throw err("#DIV/0!"); return xs.reduce((s, x) => s + x, 0) / xs.length; },
  MIN: (a) => { const xs = nums(a); return xs.length ? Math.min(...xs) : 0; },
  MAX: (a) => { const xs = nums(a); return xs.length ? Math.max(...xs) : 0; },
  MEDIAN: (a) => { const xs = nums(a); if (!xs.length) throw err("#NUM!"); return median(xs); },
  COUNT: (a) => nums(a).length,
  COUNTA: (a) => flat(a).filter((v) => v !== "").length,
  COUNTBLANK: (a) => flat(a).filter((v) => v === "").length,
  PRODUCT: (a) => nums(a).reduce((s, x) => s * x, 1),
  ROUND: (a) => round(num(a[0] ?? 0), num(a[1] ?? 0)),
  ROUNDUP: (a) => { const f = 10 ** num(a[1] ?? 0), n = num(a[0] ?? 0); return (Math.sign(n) * Math.ceil(Math.abs(n) * f - 1e-9)) / f; },
  ROUNDDOWN: (a) => { const f = 10 ** num(a[1] ?? 0), n = num(a[0] ?? 0); return (Math.sign(n) * Math.floor(Math.abs(n) * f + 1e-9)) / f; },
  INT: (a) => Math.floor(num(a[0] ?? 0)),
  ABS: (a) => Math.abs(num(a[0] ?? 0)),
  SQRT: (a) => { const n = num(a[0] ?? 0); if (n < 0) throw err("#NUM!"); return Math.sqrt(n); },
  POWER: (a) => num(a[0] ?? 0) ** num(a[1] ?? 1),
  MOD: (a) => { const d = num(a[1] ?? 0); if (!d) throw err("#DIV/0!"); const n = num(a[0] ?? 0); return n - d * Math.floor(n / d); },
  IF: (_a, raw, ev) => (bool(ev(raw[0] ?? { k: "lit", v: false })) ? (raw[1] ? ev(raw[1]) : true) : raw[2] ? ev(raw[2]) : false),
  IFERROR: (_a, raw, ev) => { try { const v = ev(raw[0]!); if (v instanceof SheetError) throw v; return v; } catch (e) { if (e instanceof SheetError) return raw[1] ? ev(raw[1]) : ""; throw e; } },
  AND: (a) => flat(a).every(bool),
  OR: (a) => flat(a).some(bool),
  NOT: (a) => !bool(a[0] ?? false),
  SUMIF: (a) => { const rng = flat([a[0] ?? []]), sum = a[2] !== undefined ? flat([a[2]]) : rng; return rng.reduce<number>((s, v, i) => (matches(v, a[1] ?? "") ? s + (nums([sum[i] ?? 0])[0] ?? 0) : s), 0); },
  COUNTIF: (a) => flat([a[0] ?? []]).filter((v) => matches(v, a[1] ?? "")).length,
  AVERAGEIF: (a) => { const rng = flat([a[0] ?? []]), src = a[2] !== undefined ? flat([a[2]]) : rng; const xs = rng.flatMap((v, i) => (matches(v, a[1] ?? "") ? nums([src[i] ?? ""]) : [])); if (!xs.length) throw err("#DIV/0!"); return xs.reduce((s, x) => s + x, 0) / xs.length; },
  CONCAT: (a) => flat(a).map(str).join(""),
  LEN: (a) => str(a[0] ?? "").length,
  UPPER: (a) => str(a[0] ?? "").toUpperCase(),
  LOWER: (a) => str(a[0] ?? "").toLowerCase(),
  TRIM: (a) => str(a[0] ?? "").trim().replace(/\s+/g, " "),
  LEFT: (a) => str(a[0] ?? "").slice(0, a[1] === undefined ? 1 : num(a[1])),
  RIGHT: (a) => { const s = str(a[0] ?? ""), n = a[1] === undefined ? 1 : num(a[1]); return n ? s.slice(-n) : ""; },
  TODAY: () => new Date().toISOString().slice(0, 10),
  PI: () => Math.PI,
};
FUNCTIONS.AVG = FUNCTIONS.AVERAGE!;
FUNCTIONS.CONCATENATE = FUNCTIONS.CONCAT!;
export const FUNCTION_NAMES = Object.keys(FUNCTIONS).sort();

/** Shows a number without float noise: 0.1+0.2 is 0.3. */
export function showNumber(n: number): string {
  if (!isFinite(n)) return "#NUM!";
  return String(Number(n.toPrecision(12)));
}

export interface Computed {
  /** What each cell shows. */
  value: (r: number, c: number) => Value;
  display: (r: number, c: number) => string;
}

/** Works out every cell of the grid. Cells are computed when asked for, and only once. */
export function compute(grid: Grid): Computed {
  const rows = grid.length, cols = Math.max(0, ...grid.map((r) => r.length));
  const memo = new Map<string, Value>();
  const busy = new Set<string>();

  const cellValue = (r: number, c: number): Value => {
    if (r < 0 || c < 0) return err("#REF!");
    const raw = grid[r]?.[c] ?? "";
    if (!raw.startsWith("=") || raw.length === 1) {
      const n = asNumber(raw);
      return n === null ? raw : n;
    }
    const key = `${r},${c}`;
    if (memo.has(key)) return memo.get(key)!;
    if (busy.has(key)) return err("#CYCLE!");
    busy.add(key);
    let v: Value;
    try {
      v = ev(parse(tokenize(raw.slice(1))));
      if (Array.isArray(v)) v = flat(v)[0] ?? "";
      if (typeof v === "number" && !isFinite(v)) v = err("#NUM!");
    } catch (e) {
      if (!(e instanceof SheetError)) throw e;
      v = e;
    }
    busy.delete(key);
    memo.set(key, v);
    return v;
  };

  const point = (ref: string): [number, number] | null => {
    const m = ref.match(/^([A-Z]+)(\d+)?$/);
    if (!m) return null;
    return [m[2] ? parseInt(m[2]) - 1 : -1, colIndex(m[1]!)];
  };

  const range = (ref: string): Value => {
    const [a, b] = ref.split(":");
    const p = point(a!), q = point(b ?? a!);
    if (!p || !q) return err("#REF!");
    if (!b) return cellValue(p[0], p[1]);
    // A:A (whole columns) runs over every row of the sheet.
    const r0 = p[0] < 0 ? 0 : Math.min(p[0], q[0]), r1 = q[0] < 0 ? rows - 1 : Math.max(p[0], q[0]);
    const c0 = Math.min(p[1], q[1]), c1 = Math.max(p[1], q[1]);
    if (r1 - r0 > 10000 || c1 - c0 > 1000) return err("#REF!");
    const out: Value[] = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(cellValue(r, c));
    return out;
  };

  function ev(n: Node): Value {
    switch (n.k) {
      case "lit": return n.v;
      case "ref": return range(n.v);
      case "pct": return num(ev(n.a)) / 100;
      case "un": { const v = num(ev(n.a)); return n.op === "-" ? -v : v; }
      case "call": {
        const fn = FUNCTIONS[n.name];
        if (!fn) throw err("#NAME?");
        const lazy = n.name === "IF" || n.name === "IFERROR";
        const args = lazy ? [] : n.args.map(ev);
        if (!lazy) for (const a of flat(args)) if (a instanceof SheetError && !["COUNTA", "COUNTBLANK"].includes(n.name)) throw a;
        return fn(args, n.args, ev);
      }
      case "bin": {
        const a = ev(n.a), b = ev(n.b);
        switch (n.op) {
          case "+": return num(a) + num(b);
          case "-": return num(a) - num(b);
          case "*": return num(a) * num(b);
          case "/": { const d = num(b); if (d === 0) throw err("#DIV/0!"); return num(a) / d; }
          case "^": return num(a) ** num(b);
          case "&": return str(a) + str(b);
          default: {
            const x = Array.isArray(a) ? a[0] ?? "" : a, y = Array.isArray(b) ? b[0] ?? "" : b;
            if (x instanceof SheetError) throw x;
            if (y instanceof SheetError) throw y;
            const numLike = (v: Value) => typeof v !== "string" || (v !== "" && asNumber(v) !== null);
            const [l, r] = numLike(x) && numLike(y) ? [num(x), num(y)] : [str(x).toLowerCase(), str(y).toLowerCase()];
            return { "=": l === r, "<>": l !== r, "<": l < r, ">": l > r, "<=": l <= r, ">=": l >= r }[n.op]!;
          }
        }
      }
    }
  }

  const value = (r: number, c: number) => (r < rows && c < cols ? cellValue(r, c) : "");
  return {
    value,
    display: (r, c) => {
      const raw = grid[r]?.[c] ?? "";
      if (!raw.startsWith("=")) return raw;
      const v = value(r, c);
      if (v instanceof SheetError) return v.code;
      if (typeof v === "number") return showNumber(v);
      if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
      return String(v);
    },
  };
}

/** Is the first row a header (all text, and more rows below)? */
export function hasHeader(grid: Grid): boolean {
  return grid.length > 1 && grid[0]!.some((c) => c !== "") && grid[0]!.every((c) => c === "" || (!c.startsWith("=") && asNumber(c) === null));
}

/** Tab-separated text (copied from Excel or Google Sheets) as rows of cells. */
export function parseClipboard(text: string): Grid | null {
  const t = text.replace(/\r/g, "").replace(/\n$/, "");
  if (!t.includes("\t") && !t.includes("\n")) return null;
  return t.split("\n").map((l) => l.split("\t"));
}
