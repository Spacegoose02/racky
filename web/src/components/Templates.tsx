import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, type Note, type Template } from "../api";
import { useStore } from "../store";
import { localDate, localTime } from "../query";
import { Icon } from "./Icon";

export const isTemplate = (n: Pick<Note, "tags">) => n.tags.some((t) => t === "template" || t.startsWith("template/"));
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
export const isDailyNote = (n: Pick<Note, "slug" | "title">) => isDate(n.slug) && n.title === n.slug;

/** Make a note from a template, into a notebook (and optionally under a page). */
export function useFromTemplate() {
  const nav = useNavigate();
  const { toast, refresh } = useStore();
  return async (templateId: string, notebookId: string, parentId?: string | null) => {
    try {
      const n = await api.fromTemplate({ templateId, notebookId, parentId, date: localDate(), time: localTime() });
      refresh();
      nav(`/n/${n.id}`);
    } catch (e) { toast((e as Error).message); }
  };
}

/** "New from template" button with a list of templates, for a notebook page. */
export function TemplateButton({ notebookId }: { notebookId: string }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Template[] | null>(null);
  const use = useFromTemplate();
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (open && !list) api.templates().then(setList).catch(() => setList([])); }, [open, list]);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", off);
    return () => document.removeEventListener("mousedown", off);
  }, [open]);
  return (
    <span className="export-menu" ref={box}>
      <button className="btn small" onClick={() => setOpen(!open)} aria-expanded={open}><Icon name="template" size={14} /> From template</button>
      {open && (
        <div className="menu-pop template-pick" role="menu">
          {list === null && <span className="muted small">Loading…</span>}
          {list?.length === 0 && (
            <p className="muted small" style={{ maxWidth: 260, margin: 8 }}>
              No templates yet. Tag any note <code>#template</code> (or <code>#template/meeting</code>) to make it one.
              Use <code>{"{{date}}"}</code>, <code>{"{{time}}"}</code>, <code>{"{{weekday}}"}</code> or <code>{"{{title}}"}</code> inside it.
            </p>
          )}
          {list?.map((t) => (
            <button key={t.id} role="menuitem" onClick={() => { setOpen(false); void use(t.id, notebookId); }}>
              {t.title}{t.templateName && <span className="muted small"> · {t.templateName}</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
