import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { addr, applyFormat, cellStyle, colName, compute, formatNumber, formatSheetDoc, hasHeader, parseClipboard, parseSheetDoc, SheetError, sortRows, type CellStyle, type FormatRule, type Grid } from "../sheet";

/** Lets a sheet write back into the note it sits in. Set by <Markdown>. */
export const SheetEdit = createContext<{ save?: (line: number, body: string) => boolean } | null>(null);

type Pos = { r: number; c: number };

/** A ```sheet block: a small spreadsheet with formulas. Editable when the note is. */
export function Sheet({ src, line }: { src: string; line?: number }) {
  const ctx = useContext(SheetEdit);
  const [doc0] = useState(() => parseSheetDoc(src));
  const [grid, setGrid] = useState<Grid>(doc0.grid);
  const [formats, setFormats] = useState<FormatRule[]>(doc0.formats);
  // Follow the note when it changes elsewhere (typing in the editor, someone else live).
  const last = useRef(src);
  useEffect(() => {
    if (src !== last.current) { last.current = src; const d = parseSheetDoc(src); setGrid(d.grid); setFormats(d.formats); }
  }, [src]);
  // Formatting buttons act on the selected cell, or its whole column.
  const [wholeCol, setWholeCol] = useState(false);

  const canEdit = !!ctx?.save && line !== undefined;
  const [sel, setSel] = useState<Pos | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Set when editing starts; the cell's input takes focus as soon as it is on screen,
  // so fast typing doesn't lose keys.
  const focusNext = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = focusNext.current;
    if (draft === null || at === null || !input.current) return;
    focusNext.current = null;
    input.current.focus();
    input.current.setSelectionRange(Math.min(at, draft.length), Math.min(at, draft.length));
  }, [draft]);
  const calc = useMemo(() => compute(grid), [grid]);
  const header = hasHeader(grid);
  const rows = grid.length, cols = grid[0]?.length ?? 1;

  const commit = (next: Grid, fm: FormatRule[] = formats) => {
    setGrid(next);
    setFormats(fm);
    const body = formatSheetDoc({ grid: next, formats: fm });
    last.current = body;
    if (line !== undefined && !ctx?.save?.(line, body)) { setGrid(grid); setFormats(formats); }
  };
  const target = () => (sel ? (wholeCol ? colName(sel.c) : addr(sel.r, sel.c)) : null);
  const format = (style: CellStyle | null) => { const t = target(); if (t) commit(grid, applyFormat(formats, t, style)); };
  const selStyle = sel ? cellStyle(formats, sel.r, sel.c) : {};
  const sort = (dir: "asc" | "desc") => { if (sel) commit(sortRows(grid, sel.c, dir)); };
  const setCell = (g: Grid, p: Pos, v: string): Grid => {
    const out = g.map((r) => [...r]);
    while (out.length <= p.r) out.push(Array(cols).fill(""));
    const w = Math.max(cols, p.c + 1);
    for (const r of out) while (r.length < w) r.push("");
    out[p.r]![p.c] = v;
    return out;
  };
  const move = (dr: number, dc: number, grow = false, base = grid) => {
    if (!sel) return;
    const rows = base.length;
    let r = sel.r + dr, c = sel.c + dc;
    if (c >= cols) { c = 0; r++; }
    if (c < 0) { c = cols - 1; r--; }
    if (grow && r >= rows) {
      commit([...base.map((x) => [...x]), Array(cols).fill("")]);
    } else r = Math.min(Math.max(0, r), rows - 1);
    setSel({ r: Math.max(0, r), c });
  };
  const startEdit = (initial?: string) => {
    if (!canEdit || !sel) return;
    const v = initial ?? grid[sel.r]?.[sel.c] ?? "";
    focusNext.current = v.length;
    setDraft(v);
  };
  const finish = (save: boolean): Grid => {
    let g = grid;
    if (sel && draft !== null && save && draft.trim() !== (grid[sel.r]?.[sel.c] ?? "")) commit((g = setCell(grid, sel, draft.trim())));
    setDraft(null);
    box.current?.focus();
    return g;
  };

  const onGridKey = (e: KeyboardEvent) => {
    if (!sel || draft !== null) return;
    const k = e.key;
    if (k === "ArrowDown") move(1, 0);
    else if (k === "ArrowUp") move(-1, 0);
    else if (k === "ArrowRight") move(0, 1);
    else if (k === "ArrowLeft") move(0, -1);
    else if (k === "Tab") move(0, e.shiftKey ? -1 : 1);
    else if (k === "Enter" || k === "F2") startEdit();
    else if ((k === "Delete" || k === "Backspace") && canEdit) commit(setCell(grid, sel, ""));
    else if (k === "Escape") { setSel(null); return; }
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && canEdit) startEdit(k);
    else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "c") { void navigator.clipboard?.writeText(grid[sel.r]?.[sel.c] ?? ""); }
    else return;
    e.preventDefault();
  };
  const onEditKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); const g = finish(true); move(e.shiftKey ? -1 : 1, 0, !e.shiftKey, g); }
    else if (e.key === "Tab") { e.preventDefault(); const g = finish(true); move(0, e.shiftKey ? -1 : 1, false, g); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  };

  /** While typing a formula, clicking another cell puts its address in. */
  const pickInto = (p: Pos) => {
    const el = input.current;
    if (draft === null || !draft.startsWith("=") || !el || (sel && p.r === sel.r && p.c === sel.c)) return false;
    const s = el.selectionStart ?? draft.length, en = el.selectionEnd ?? s;
    const a = addr(p.r, p.c);
    focusNext.current = s + a.length;
    setDraft(draft.slice(0, s) + a + draft.slice(en));
    return true;
  };

  /** Cells copied from Excel or Google Sheets (tabs and lines) fill the grid from the selected cell. */
  const pasteBlock = (block: Grid) => {
    if (!sel) return;
    let g = grid;
    block.forEach((row, i) => row.forEach((v, j) => { g = setCell(g, { r: sel.r + i, c: sel.c + j }, v.trim()); }));
    commit(g);
    setDraft(null);
    box.current?.focus();
  };
  const onPaste = (e: ClipboardEvent) => {
    if (!canEdit || !sel || draft !== null) return;
    const text = e.clipboardData.getData("text/plain");
    const block = parseClipboard(text);
    e.preventDefault();
    if (!block) { commit(setCell(grid, sel, text.trim())); return; }
    pasteBlock(block);
  };
  /** Pasting into a cell you're typing in: several cells still spread out; plain text goes in as usual. */
  const onInputPaste = (e: ClipboardEvent) => {
    const block = parseClipboard(e.clipboardData.getData("text/plain"));
    if (!block || !canEdit) return;
    e.preventDefault();
    e.stopPropagation();
    pasteBlock(block);
  };

  const addRow = () => { const at = sel ? sel.r + 1 : rows; commit([...grid.slice(0, at), Array(cols).fill(""), ...grid.slice(at)]); };
  const addCol = () => { const at = sel ? sel.c + 1 : cols; commit(grid.map((r) => [...r.slice(0, at), "", ...r.slice(at)])); };
  const delRow = () => { if (!sel || rows <= 1) return; commit(grid.filter((_, i) => i !== sel.r)); setSel({ r: Math.min(sel.r, rows - 2), c: sel.c }); };
  const delCol = () => { if (!sel || cols <= 1) return; commit(grid.map((r) => r.filter((_, j) => j !== sel.c))); setSel({ r: sel.r, c: Math.min(sel.c, cols - 2) }); };

  const raw = sel ? grid[sel.r]?.[sel.c] ?? "" : "";
  return (
    <div className={`sheet ${canEdit ? "editable" : ""}`} onClick={(e) => e.stopPropagation()}>
      {canEdit && (
        <div className="sheet-bar">
          <span className="sheet-addr">{sel ? addr(sel.r, sel.c) : ""}</span>
          <input
            className="sheet-formula"
            aria-label="Cell contents"
            placeholder={sel ? "Type a value or =SUM(A1:A3)" : "Pick a cell"}
            disabled={!sel}
            value={draft ?? raw}
            onFocus={() => { if (draft === null && sel) setDraft(raw); }}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onEditKey}
            onPaste={onInputPaste}
            onBlur={() => draft !== null && finish(true)}
          />
          <span className="sheet-tools">
            <button type="button" title="Add a row below" onClick={addRow}>+ Row</button>
            <button type="button" title="Add a column to the right" onClick={addCol}>+ Col</button>
            <button type="button" title="Delete this row" disabled={!sel || rows <= 1} onClick={delRow}>− Row</button>
            <button type="button" title="Delete this column" disabled={!sel || cols <= 1} onClick={delCol}>− Col</button>
          </span>
          <span className="sheet-tools">
            <button type="button" title="Sort rows by this column, A to Z / smallest first" disabled={!sel} onClick={() => sort("asc")}>Sort ↑</button>
            <button type="button" title="Sort rows by this column, Z to A / largest first" disabled={!sel} onClick={() => sort("desc")}>Sort ↓</button>
          </span>
          <span className="sheet-tools" aria-label="Format">
            <button type="button" title="Bold" className={selStyle.bold ? "on" : ""} disabled={!sel} onClick={() => format({ bold: !selStyle.bold || undefined })}><b>B</b></button>
            <button type="button" title="Italic" className={selStyle.italic ? "on" : ""} disabled={!sel} onClick={() => format({ italic: !selStyle.italic || undefined })}><i>I</i></button>
            <select aria-label="Alignment" title="Alignment" disabled={!sel} value={selStyle.align ?? ""} onChange={(e) => format({ align: (e.target.value || undefined) as CellStyle["align"] })}>
              <option value="">Align</option><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
            </select>
            <select aria-label="Number format" title="Number format" disabled={!sel} value={numKey(selStyle)} onChange={(e) => format(NUM_FORMATS[e.target.value] ?? { num: undefined, decimals: undefined, symbol: undefined })}>
              <option value="">Number format</option>
              {Object.keys(NUM_FORMATS).map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
            <button type="button" title="Clear formatting" disabled={!sel} onClick={() => format(null)}>Clear</button>
            <label className="sheet-col" title="Format the whole column instead of one cell"><input type="checkbox" checked={wholeCol} onChange={(e) => setWholeCol(e.target.checked)} /> Column</label>
          </span>
        </div>
      )}
      <div className="sheet-scroll" ref={box} tabIndex={canEdit ? 0 : -1} onKeyDown={onGridKey} onPaste={onPaste}>
        <table>
          <thead>
            <tr>
              <th className="sheet-corner" />
              {Array.from({ length: cols }, (_, c) => <th key={c} className={sel?.c === c ? "on" : ""}>{colName(c)}</th>)}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, r) => (
              <tr key={r} className={header && r === 0 ? "sheet-head" : ""}>
                <th className={sel?.r === r ? "on" : ""}>{r + 1}</th>
                {row.map((cell, c) => {
                  const v = calc.value(r, c);
                  const st = cellStyle(formats, r, c);
                  const shown = typeof v === "number" ? formatNumber(v, st) ?? calc.display(r, c) : calc.display(r, c);
                  const isSel = sel?.r === r && sel.c === c;
                  const editing = isSel && draft !== null;
                  const cls = [
                    typeof v === "number" ? "num" : "",
                    v instanceof SheetError ? "err" : "",
                    cell.startsWith("=") ? "fx" : "",
                    isSel ? "sel" : "",
                  ].filter(Boolean).join(" ");
                  return (
                    <td
                      key={c}
                      className={cls}
                      style={st.bold || st.italic || st.align ? { fontWeight: st.bold ? 700 : undefined, fontStyle: st.italic ? "italic" : undefined, textAlign: st.align } : undefined}
                      title={cell.startsWith("=") ? cell : undefined}
                      onMouseDown={(e) => { if (pickInto({ r, c })) e.preventDefault(); }}
                      onClick={() => { if (editing || draft?.startsWith("=")) return; setSel({ r, c }); box.current?.focus(); }}
                      onDoubleClick={() => { setSel({ r, c }); if (canEdit) { focusNext.current = cell.length; setDraft(cell); } }}
                    >
                      {editing ? (
                        <input
                          ref={input}
                          className="sheet-input"
                          value={draft}
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={onEditKey}
                          onPaste={onInputPaste}
                          onBlur={(e) => { if (!e.relatedTarget?.classList.contains("sheet-formula")) finish(true); }}
                        />
                      ) : (
                        shown
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The number formats offered in the toolbar, as styles. */
const NUM_FORMATS: Record<string, CellStyle> = {
  "1,234.56": { num: "number", decimals: 2, symbol: undefined },
  "1,235": { num: "number", decimals: 0, symbol: undefined },
  "$1,234.56": { num: "currency", symbol: undefined, decimals: undefined },
  "€1,234.56": { num: "currency", symbol: "€", decimals: undefined },
  "£1,234.56": { num: "currency", symbol: "£", decimals: undefined },
  "12%": { num: "percent", decimals: undefined, symbol: undefined },
  "12.5%": { num: "percent", decimals: 1, symbol: undefined },
  "1234.56 (as typed)": { num: "plain", decimals: undefined, symbol: undefined },
};
const numKey = (s: CellStyle) =>
  Object.entries(NUM_FORMATS).find(([, f]) => f.num === s.num && (f.decimals ?? null) === (s.decimals ?? null) && (f.symbol ?? null) === (s.symbol ?? null))?.[0] ?? "";
