import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, type Database, type DbRow, type DbView, canWrite } from "../api";
import { asList, asText, frontMatterFor, matchesFilter, type PropDef, type PropType, type PropValue } from "../props";
import { useStore } from "../store";
import { Icon } from "./Icon";

const TYPE_NAMES: Record<PropType, string> = {
  text: "Text", number: "Number", select: "Select", multi: "Multi-select", date: "Date", checkbox: "Checkbox", url: "Link", person: "Person",
};
const LAYOUT_ICON = { table: "table", board: "board", calendar: "calendar" } as const;

/**
 * A notebook seen as a database: each page is a row, its front matter the columns.
 * Table, board (grouped by a select property) and calendar (by a date property).
 */
export function DatabaseView({ notebookId, view, onViewChange, onViewDeleted }: {
  notebookId: string;
  view: DbView;
  onViewChange: (v: DbView) => void;
  onViewDeleted: () => void;
}) {
  const { toast } = useStore();
  const [db, setDb] = useState<Database | null>(null);
  const [editProps, setEditProps] = useState(false);
  const canEdit = db ? canWrite(db.role) : false;

  const load = () => api.database(notebookId).then(setDb).catch((e) => toast((e as Error).message));
  useEffect(() => { load(); }, [notebookId]);
  useEffect(() => {
    const on = () => load();
    window.addEventListener("racky:synced", on);
    return () => window.removeEventListener("racky:synced", on);
  }, [notebookId]);

  const saveView = async (patch: Partial<DbView>) => {
    const next = { ...view, ...patch, config: { ...view.config, ...(patch.config ?? {}) } };
    onViewChange(next);
    if (!canEdit) return;
    try { onViewChange(await api.updateView(view.id, { name: next.name, layout: next.layout, config: next.config })); }
    catch (e) { toast((e as Error).message); }
  };

  const setProp = async (row: DbRow, key: string, value: PropValue | null) => {
    if (!db) return;
    const before = row.props;
    const props = { ...row.props };
    if (value === null || value === "" || (Array.isArray(value) && !value.length)) delete props[key];
    else props[key] = value;
    setDb({ ...db, rows: db.rows.map((r) => (r.id === row.id ? { ...r, props } : r)) });
    try {
      const r = await api.setNoteProps(row.id, { [key]: value });
      setDb((d) => d && { ...d, rows: d.rows.map((x) => (x.id === row.id ? { ...x, props: r.props, updatedAt: r.note.updatedAt } : x)) });
    } catch (e) {
      toast((e as Error).message);
      setDb((d) => d && { ...d, rows: d.rows.map((x) => (x.id === row.id ? { ...x, props: before } : x)) });
    }
  };

  const addRow = async (title: string, props: Record<string, PropValue> = {}) => {
    if (!title.trim()) return;
    try {
      const n = await api.createNote({ notebookId, content: `${frontMatterFor(props)}# ${title.trim()}\n` });
      setDb((d) => d && { ...d, rows: [...d.rows, { id: n.id, slug: n.slug, title: n.title, kind: n.kind, pinned: n.pinned, parentId: null, createdAt: n.createdAt, updatedAt: n.updatedAt, props }] });
    } catch (e) { toast((e as Error).message); }
  };

  const rows = useMemo(() => {
    if (!db) return [];
    let out = db.rows.filter((r) => !view.config.filter || matchesFilter(r, view.config.filter));
    const s = view.config.sort;
    if (s) {
      const type = db.props.find((p) => p.key === s.key)?.type;
      const val = (r: DbRow) => (s.key === "title" ? r.title : s.key === "updated" ? r.updatedAt : asText(r.props[s.key]));
      out = [...out].sort((a, b) => {
        const x = val(a), y = val(b);
        if (!x && y) return 1;
        if (x && !y) return -1;
        const c = type === "number" ? Number(x) - Number(y) : x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" });
        return s.dir === "asc" ? c : -c;
      });
    }
    return out;
  }, [db, view.config.filter, view.config.sort]);

  if (!db) return <p className="muted">Loading…</p>;
  const selects = db.props.filter((p) => p.type === "select" || p.type === "person" || p.type === "checkbox");
  const dates = db.props.filter((p) => p.type === "date");

  return (
    <div className="db">
      <div className="db-bar">
        <input
          className="db-filter"
          placeholder="Filter: words, status=Done, -owner=@bob"
          defaultValue={view.config.filter ?? ""}
          key={view.id}
          onChange={(e) => onViewChange({ ...view, config: { ...view.config, filter: e.target.value } })}
          onBlur={(e) => saveView({ config: { filter: e.target.value } })}
        />
        {view.layout === "board" && (
          <label className="db-opt">Group by
            <select value={view.config.groupBy ?? ""} onChange={(e) => saveView({ config: { groupBy: e.target.value } })}>
              <option value="">Pick a property</option>
              {selects.map((p) => <option key={p.key} value={p.key}>{p.key}</option>)}
            </select>
          </label>
        )}
        {view.layout === "calendar" && (
          <label className="db-opt">Date
            <select value={view.config.dateKey ?? ""} onChange={(e) => saveView({ config: { dateKey: e.target.value } })}>
              <option value="">Pick a property</option>
              {dates.map((p) => <option key={p.key} value={p.key}>{p.key}</option>)}
            </select>
          </label>
        )}
        <span className="grow" />
        {canEdit && <button className="btn small" onClick={() => setEditProps(true)}><Icon name="gear" size={14} /> Properties</button>}
        {canEdit && (
          <button className="icon-btn" title="Delete this view" onClick={async () => {
            if (!confirm(`Delete the view "${view.name}"? The notes stay.`)) return;
            await api.deleteView(view.id).catch(() => {});
            onViewDeleted();
          }}><Icon name="trash" size={15} /></button>
        )}
      </div>

      {view.layout === "table" && <TableLayout db={db} rows={rows} view={view} canEdit={canEdit} setProp={setProp} addRow={addRow} saveView={saveView} />}
      {view.layout === "board" && <BoardLayout db={db} rows={rows} groupBy={view.config.groupBy} canEdit={canEdit} setProp={setProp} addRow={addRow} />}
      {view.layout === "calendar" && <CalendarLayout rows={rows} dateKey={view.config.dateKey} canEdit={canEdit} setProp={setProp} addRow={addRow} />}

      {editProps && <PropsDialog db={db} onClose={() => setEditProps(false)} onSaved={(props) => { setDb({ ...db, props: [...props, ...db.props.filter((p) => p.guessed && !props.some((x) => x.key === p.key))] }); setEditProps(false); }} />}
    </div>
  );
}

type SetProp = (row: DbRow, key: string, value: PropValue | null) => void;
type AddRow = (title: string, props?: Record<string, PropValue>) => void;

// ---- Table ----

function TableLayout({ db, rows, view, canEdit, setProp, addRow, saveView }: {
  db: Database; rows: DbRow[]; view: DbView; canEdit: boolean; setProp: SetProp; addRow: AddRow; saveView: (p: Partial<DbView>) => void;
}) {
  const [title, setTitle] = useState("");
  const cols = (view.config.columns?.length ? view.config.columns : db.props.map((p) => p.key))
    .map((k) => db.props.find((p) => p.key === k))
    .filter((p): p is PropDef => !!p);
  const sort = view.config.sort;
  const sortBy = (key: string) =>
    saveView({ config: { sort: sort?.key === key ? (sort.dir === "asc" ? { key, dir: "desc" } : undefined) : { key, dir: "asc" } } as DbView["config"] });
  const arrow = (key: string) => (sort?.key === key ? (sort.dir === "asc" ? " ▲" : " ▼") : "");
  return (
    <div className="db-table-wrap">
      <table className="db-table">
        <thead>
          <tr>
            <th onClick={() => sortBy("title")}>Title{arrow("title")}</th>
            {cols.map((p) => <th key={p.key} onClick={() => sortBy(p.key)} title={TYPE_NAMES[p.type]}>{p.key}{arrow(p.key)}</th>)}
            <th onClick={() => sortBy("updated")} className="db-narrow">Updated{arrow("updated")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="db-title"><Link to={`/n/${r.id}`}>{r.title}</Link></td>
              {cols.map((p) => <td key={p.key}><Cell def={p} value={r.props[p.key]} disabled={!canEdit} onChange={(v) => setProp(r, p.key, v)} /></td>)}
              <td className="muted small db-narrow">{new Date(r.updatedAt).toLocaleDateString()}</td>
            </tr>
          ))}
          {canEdit && (
            <tr className="db-new">
              <td colSpan={cols.length + 2}>
                <input placeholder="+ New page" value={title} onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { addRow(title); setTitle(""); } }} />
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {rows.length === 0 && <p className="muted small">No pages match.</p>}
    </div>
  );
}

/** One editable property value. Saves on change (lists and text on blur). */
function Cell({ def, value, disabled, onChange }: { def: PropDef; value: PropValue | undefined; disabled: boolean; onChange: (v: PropValue | null) => void }) {
  const text = asText(value);
  switch (def.type) {
    case "checkbox":
      return <input type="checkbox" disabled={disabled} checked={text === "true"} onChange={(e) => onChange(e.target.checked ? "true" : null)} />;
    case "select": {
      const opts = def.options.includes(text) || !text ? def.options : [...def.options, text];
      return (
        <select className={`db-cell sel ${text ? "" : "empty"}`} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value || null)} style={text ? chipStyle(text) : undefined}>
          <option value="">—</option>
          {opts.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    }
    case "date":
      return <input className="db-cell" type="date" disabled={disabled} value={text.slice(0, 10)} onChange={(e) => onChange(e.target.value || null)} />;
    case "multi":
      return (
        <TextCell disabled={disabled} value={asList(value).join(", ")} list={def.options} placeholder="a, b"
          onSave={(s) => onChange(s.split(",").map((x) => x.trim()).filter(Boolean))}
          render={(s) => s ? <span className="db-chips">{s.split(", ").map((x) => <span key={x} className="prop-val" style={chipStyle(x)}>{x}</span>)}</span> : null} />
      );
    case "url":
      return <TextCell disabled={disabled} value={text} placeholder="https://" onSave={(s) => onChange(s || null)}
        render={(s) => s ? <a href={s} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>{s.replace(/^https?:\/\/(www\.)?/, "")}</a> : null} />;
    case "number":
      return <TextCell disabled={disabled} value={text} inputMode="decimal" onSave={(s) => {
        if (s && !/^-?\d+(\.\d+)?$/.test(s.trim())) return;
        onChange(s.trim() || null);
      }} />;
    default:
      return <TextCell disabled={disabled} value={text} placeholder={def.type === "person" ? "@name" : ""} onSave={(s) => onChange(s || null)} />;
  }
}

function TextCell({ value, disabled, onSave, render, placeholder, list, inputMode }: {
  value: string; disabled: boolean; onSave: (s: string) => void; render?: (s: string) => React.ReactNode;
  placeholder?: string; list?: string[]; inputMode?: "decimal";
}) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  if (!edit || disabled) {
    return (
      <div className={`db-cell text ${disabled ? "" : "editable"}`} tabIndex={disabled ? -1 : 0} onClick={() => !disabled && setEdit(true)} onFocus={() => !disabled && setEdit(true)}>
        {(render ? render(value) : value) || <span className="muted">{disabled ? "" : " "}</span>}
      </div>
    );
  }
  const done = (save: boolean) => { setEdit(false); if (save && v !== value) onSave(v.trim()); else setV(value); };
  const id = list?.length ? `dl-${Math.random().toString(36).slice(2)}` : undefined;
  return (
    <>
      <input className="db-cell" autoFocus value={v} placeholder={placeholder} inputMode={inputMode} list={id}
        onChange={(e) => setV(e.target.value)} onBlur={() => done(true)}
        onKeyDown={(e) => { if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); }} />
      {id && <datalist id={id}>{list!.map((o) => <option key={o} value={o} />)}</datalist>}
    </>
  );
}

/** Same colour for the same value everywhere. */
export function chipStyle(v: string): React.CSSProperties {
  let h = 2166136261;
  for (let i = 0; i < v.length; i++) h = Math.imul(h ^ v.charCodeAt(i), 16777619);
  const hue = (h >>> 0) % 360;
  return { background: `hsl(${hue} 70% 50% / 0.18)`, borderColor: `hsl(${hue} 70% 55% / 0.5)` };
}

// ---- Board ----

function BoardLayout({ db, rows, groupBy, canEdit, setProp, addRow }: {
  db: Database; rows: DbRow[]; groupBy?: string; canEdit: boolean; setProp: SetProp; addRow: AddRow;
}) {
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const def = db.props.find((p) => p.key === groupBy);
  if (!def) return <p className="muted">Pick a property to group by. Select, person and checkbox properties work best.</p>;
  const isBool = def.type === "checkbox";
  const valueOf = (r: DbRow) => {
    const t = asText(r.props[def.key]);
    return isBool ? (t === "true" ? "true" : "") : t;
  };
  const seen = [...new Set(rows.map(valueOf).filter(Boolean))];
  const lanes = isBool ? ["", "true"] : ["", ...def.options, ...seen.filter((v) => !def.options.includes(v))];
  const laneName = (v: string) => (isBool ? (v ? "Yes" : "No") : v || `No ${def.key}`);
  const drop = (lane: string) => {
    const r = rows.find((x) => x.id === drag);
    setDrag(null); setOver(null);
    if (r && valueOf(r) !== lane) setProp(r, def.key, lane || null);
  };
  return (
    <div className="db-board">
      {lanes.map((lane) => {
        const items = rows.filter((r) => valueOf(r) === lane);
        if (!lane && !items.length && !isBool) return null;
        return (
          <section key={lane || "_none"} className={`db-lane ${over === lane && drag ? "over" : ""}`}
            onDragOver={(e) => { if (canEdit && drag) { e.preventDefault(); setOver(lane); } }}
            onDragLeave={() => setOver((o) => (o === lane ? null : o))}
            onDrop={(e) => { e.preventDefault(); drop(lane); }}>
            <header><span className="prop-val" style={lane ? chipStyle(lane) : undefined}>{laneName(lane)}</span> <span className="muted small">{items.length}</span></header>
            {items.map((r) => <Card key={r.id} row={r} db={db} skip={def.key} draggable={canEdit} onDrag={setDrag} />)}
            {canEdit && <QuickAdd onAdd={(t) => addRow(t, lane ? { [def.key]: lane } : {})} />}
          </section>
        );
      })}
    </div>
  );
}

function Card({ row, db, skip, draggable, onDrag }: { row: DbRow; db: Database; skip?: string; draggable: boolean; onDrag: (id: string | null) => void }) {
  const shown = db.props.filter((p) => p.key !== skip && row.props[p.key] !== undefined).slice(0, 4);
  return (
    <div className="db-card card" draggable={draggable} onDragStart={(e) => { e.dataTransfer.setData("text/plain", row.id); onDrag(row.id); }} onDragEnd={() => onDrag(null)}>
      <Link to={`/n/${row.id}`} className="db-card-title">{row.title}</Link>
      {shown.length > 0 && (
        <div className="db-chips">
          {shown.map((p) => (
            p.type === "checkbox"
              ? <span key={p.key} className="prop-val">{p.key} ✓</span>
              : asList(row.props[p.key]).map((v) => <span key={p.key + v} className="prop-val" style={p.type === "select" || p.type === "multi" ? chipStyle(v) : undefined}>{p.type === "date" ? shortDate(v) : v}</span>)
          ))}
        </div>
      )}
    </div>
  );
}

function QuickAdd({ onAdd, compact }: { onAdd: (title: string) => void; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [t, setT] = useState("");
  if (!open) return <button className={`db-add ${compact ? "compact" : ""}`} onClick={() => setOpen(true)}>+{compact ? "" : " Add"}</button>;
  return (
    <input className="db-add-input" autoFocus placeholder="Title" value={t} onChange={(e) => setT(e.target.value)}
      onBlur={() => { if (t.trim()) onAdd(t); setT(""); setOpen(false); }}
      onKeyDown={(e) => { if (e.key === "Enter") { if (t.trim()) onAdd(t); setT(""); } if (e.key === "Escape") { setT(""); setOpen(false); } }} />
  );
}

const shortDate = (v: string) => {
  const d = new Date(v.length === 10 ? v + "T00:00:00" : v);
  return isNaN(+d) ? v : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

// ---- Calendar ----

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function CalendarLayout({ rows, dateKey, canEdit, setProp, addRow }: { rows: DbRow[]; dateKey?: string; canEdit: boolean; setProp: SetProp; addRow: AddRow }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  if (!dateKey) return <p className="muted">Pick a date property for the calendar.</p>;
  const start = new Date(month);
  start.setDate(1 - ((month.getDay() + 6) % 7)); // weeks start on Monday
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const byDay = new Map<string, DbRow[]>();
  for (const r of rows) {
    const v = asText(r.props[dateKey]).slice(0, 10);
    if (v) byDay.set(v, [...(byDay.get(v) ?? []), r]);
  }
  const undated = rows.filter((r) => !asText(r.props[dateKey]));
  const today = iso(new Date());
  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const drop = (day: string | null) => {
    const r = rows.find((x) => x.id === drag);
    setDrag(null); setOver(null);
    if (r && asText(r.props[dateKey]).slice(0, 10) !== (day ?? "")) setProp(r, dateKey, day);
  };
  const dnd = (key: string | null) => ({
    onDragOver: (e: React.DragEvent) => { if (canEdit && drag) { e.preventDefault(); setOver(key ?? "_none"); } },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); drop(key); },
  });
  const chip = (r: DbRow) => (
    <Link key={r.id} to={`/n/${r.id}`} className="db-cal-item" draggable={canEdit}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", r.id); setDrag(r.id); }} onDragEnd={() => setDrag(null)}>{r.title}</Link>
  );
  return (
    <div className="db-cal">
      <div className="db-cal-head">
        <button className="icon-btn" onClick={() => shift(-1)} aria-label="Previous month">‹</button>
        <b>{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</b>
        <button className="icon-btn" onClick={() => shift(1)} aria-label="Next month">›</button>
        <button className="btn small" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</button>
      </div>
      <div className="db-cal-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="db-cal-dow muted small">{d}</div>)}
        {days.map((d) => {
          const k = iso(d);
          return (
            <div key={k} className={`db-cal-day ${d.getMonth() !== month.getMonth() ? "out" : ""} ${k === today ? "today" : ""} ${over === k ? "over" : ""}`} {...dnd(k)}>
              <div className="db-cal-num">
                <span>{d.getDate()}</span>
                {canEdit && <QuickAdd compact onAdd={(t) => addRow(t, { [dateKey]: k })} />}
              </div>
              {(byDay.get(k) ?? []).map(chip)}
            </div>
          );
        })}
      </div>
      {undated.length > 0 && (
        <div className={`db-undated ${over === "_none" ? "over" : ""}`} {...dnd(null)}>
          <span className="muted small">No {dateKey} (drag onto a day):</span> {undated.map(chip)}
        </div>
      )}
    </div>
  );
}

// ---- Property types ----

function PropsDialog({ db, onClose, onSaved }: { db: Database; onClose: () => void; onSaved: (p: PropDef[]) => void }) {
  const { toast } = useStore();
  const [list, setList] = useState(() => db.props.map((p) => ({ key: p.key, type: p.type, options: p.options.join(", ") })));
  const [busy, setBusy] = useState(false);
  const up = (i: number, patch: Partial<(typeof list)[number]>) => setList((l) => l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.setProps(db.notebookId, list.filter((p) => p.key.trim()).map((p) => ({
        key: p.key.trim().toLowerCase(), type: p.type,
        options: p.type === "select" || p.type === "multi" ? p.options.split(",").map((x) => x.trim()).filter(Boolean) : [],
      })));
      onSaved(r.props);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal card" role="dialog" aria-label="Properties">
        <h2>Properties</h2>
        <p className="muted small">Properties are stored in each page's front matter (the <code>---</code> block at the top), so they stay plain markdown. Renaming one here doesn't rename it in pages.</p>
        <div className="db-props">
          {list.map((p, i) => (
            <div key={i} className="row">
              <input value={p.key} placeholder="name" onChange={(e) => up(i, { key: e.target.value })} />
              <select value={p.type} onChange={(e) => up(i, { type: e.target.value as PropType })}>
                {(Object.keys(TYPE_NAMES) as PropType[]).map((t) => <option key={t} value={t}>{TYPE_NAMES[t]}</option>)}
              </select>
              {(p.type === "select" || p.type === "multi") && <input value={p.options} placeholder="Todo, Doing, Done" onChange={(e) => up(i, { options: e.target.value })} />}
              <button className="icon-btn" title="Remove" onClick={() => setList((l) => l.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>
            </div>
          ))}
          <button className="btn small" onClick={() => setList((l) => [...l, { key: "", type: "text", options: "" }])}><Icon name="plus" size={14} /> Add property</button>
        </div>
        <div className="modal-actions">
          <span className="grow" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={save}>Save</button>
        </div>
      </div>
    </div>
  );
}

/** Tabs above a notebook: the timeline, then saved views, then "+ View". */
export function ViewTabs({ notebookId, views, active, canEdit, onPick, onCreated }: {
  notebookId: string; views: DbView[]; active: string | null; canEdit: boolean; onPick: (id: string | null) => void; onCreated: (v: DbView) => void;
}) {
  const { toast } = useStore();
  const [menu, setMenu] = useState(false);
  const create = async (layout: DbView["layout"]) => {
    setMenu(false);
    try {
      const db = await api.database(notebookId);
      const sel = db.props.find((p) => p.type === "select");
      const date = db.props.find((p) => p.type === "date");
      const name = layout === "table" ? "Table" : layout === "board" ? "Board" : "Calendar";
      onCreated(await api.createView(notebookId, { name, layout, config: { ...(sel ? { groupBy: sel.key } : {}), ...(date ? { dateKey: date.key } : {}) } }));
    } catch (e) { toast((e as Error).message); }
  };
  const rename = async (v: DbView) => {
    const name = prompt("View name", v.name)?.trim();
    if (!name || name === v.name) return;
    try { onCreated(await api.updateView(v.id, { name })); } catch (e) { toast((e as Error).message); }
  };
  return (
    <div className="view-tabs">
      <button className={`view-tab ${active ? "" : "on"}`} onClick={() => onPick(null)}><Icon name="book" size={14} /> Notes</button>
      {views.map((v) => (
        <button key={v.id} className={`view-tab ${active === v.id ? "on" : ""}`} onClick={() => onPick(v.id)} onDoubleClick={() => canEdit && rename(v)} title={canEdit ? "Double-click to rename" : undefined}>
          <Icon name={LAYOUT_ICON[v.layout]} size={14} /> {v.name}
        </button>
      ))}
      {canEdit && (
        <span className="view-add">
          <button className="view-tab" onClick={() => setMenu(!menu)}><Icon name="plus" size={14} /> View</button>
          {menu && (
            <div className="view-menu card">
              <button onClick={() => create("table")}><Icon name="table" size={14} /> Table</button>
              <button onClick={() => create("board")}><Icon name="board" size={14} /> Board</button>
              <button onClick={() => create("calendar")}><Icon name="calendar" size={14} /> Calendar</button>
            </div>
          )}
        </span>
      )}
    </div>
  );
}
