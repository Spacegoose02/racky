import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, type OrganizePlan } from "../api";
import { Icon } from "./Icon";
import { useTree } from "./PageTree";
import { useStore } from "../store";

let aiStatus: Promise<boolean> | null = null;
/** Whether an admin has set up AI (asked once per page load). */
const aiOn = () => (aiStatus ??= api.askStatus().then((s) => s.enabled).catch(() => false));

/**
 * "Organize with AI" for the pages under one page (a guide) or a notebook's top level.
 * Shows only to people who can edit, when AI is set up and there are at least two pages to arrange.
 */
export function OrganizeButton({ notebookId, parentId, label, className = "icon-btn" }: { notebookId: string; parentId: string | null; label?: string; className?: string }) {
  const pages = useTree(notebookId);
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => { void aiOn().then(setEnabled); }, []);
  const kids = pages?.filter((p) => p.parentId === parentId).length ?? 0;
  if (!enabled || kids < 2) return null;
  return (
    <>
      <button className={className} title="Organize with AI: order these pages, group them into sections and add an overview" onClick={() => setOpen(true)}>
        <Icon name="spark" size={label ? 13 : undefined} />{label && <> {label}</>}
      </button>
      {open && <OrganizeDialog notebookId={notebookId} parentId={parentId} onClose={() => setOpen(false)} />}
    </>
  );
}

const move = <T,>(list: T[], i: number, by: number) => {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
};

export function OrganizeDialog({ notebookId, parentId, onClose }: { notebookId: string; parentId: string | null; onClose: () => void }) {
  const { toast } = useStore();
  const nav = useNavigate();
  const [plan, setPlan] = useState<OrganizePlan | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [withOverview, setWithOverview] = useState(true);
  const [withSections, setWithSections] = useState(true);

  const propose = useCallback(async () => {
    setPlan(null);
    setError("");
    try {
      const r = await api.proposeOrganize(notebookId, parentId);
      setTitles(Object.fromEntries(r.pages.map((p) => [p.id, p.title])));
      setPlan(r.plan);
    } catch (e) {
      setError((e as Error).message || "Couldn't organize these pages");
    }
  }, [notebookId, parentId]);
  useEffect(() => { void propose(); }, [propose]);

  const setGroup = (i: number, g: Partial<OrganizePlan["groups"][number]>) =>
    setPlan((p) => p && { ...p, groups: p.groups.map((x, k) => (k === i ? { ...x, ...g } : x)) });

  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const final: OrganizePlan = {
        ...plan,
        overview: withOverview && plan.overview?.title.trim() ? plan.overview : null,
        groups: plan.groups.map((g) => ({ ...g, title: withSections && g.title?.trim() ? g.title.trim() : null })),
      };
      const r = await api.applyOrganize(notebookId, final);
      dispatchEvent(new Event("racky:pages-changed"));
      toast(`Organized ${Object.keys(titles).length} pages${r.sections.length ? ` into ${r.sections.length} sections` : ""}`);
      onClose();
      if (r.overviewId) nav(`/n/${r.overviewId}`);
    } catch (e) {
      setError((e as Error).message || "Couldn't apply the layout");
    } finally {
      setBusy(false);
    }
  };

  let n = 0;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal card organize" role="dialog" aria-label="Organize with AI">
        <h2><Icon name="spark" /> Organize with AI</h2>
        {!plan && !error && <p className="muted">Reading the pages and working out a layout… this can take a minute.</p>}
        {error && <p className="error small">{error}</p>}
        {plan && (
          <>
            <p className="muted small">Nothing has moved yet. Check the layout, rename sections or move things, then apply. Page text isn't changed.</p>
            <label className="row-check"><input type="checkbox" checked={withOverview} onChange={(e) => setWithOverview(e.target.checked)} />
              {plan.overviewId ? "Update the overview page" : "Add an overview page with a table of contents"}</label>
            {withOverview && plan.overview && (
              <div className="organize-overview">
                <input value={plan.overview.title} onChange={(e) => setPlan({ ...plan, overview: { ...plan.overview!, title: e.target.value } })} aria-label="Overview title" />
                <textarea rows={3} value={plan.overview.intro} onChange={(e) => setPlan({ ...plan, overview: { ...plan.overview!, intro: e.target.value } })} aria-label="Overview intro" />
              </div>
            )}
            {plan.groups.some((g) => g.title) && (
              <label className="row-check"><input type="checkbox" checked={withSections} onChange={(e) => setWithSections(e.target.checked)} /> Group pages into sections</label>
            )}
            <ol className="organize-list">
              {withOverview && plan.overview && <li className="organize-new"><Icon name="book" size={13} /> {plan.overview.title || "Overview"} <span className="muted small">{plan.overviewId ? "updated" : "new"}</span></li>}
              {plan.groups.map((g, gi) => {
                const pages = g.pages.map((p, pi) => (
                  <li key={p.id} className="organize-page">
                    <span className="organize-n">{++n}.</span>
                    <span className="grow"><b>{titles[p.id] ?? p.id}</b>{p.blurb && <span className="muted small"> — {p.blurb}</span>}</span>
                    <button className="link-btn small" title="Move up" disabled={pi === 0} onClick={() => setGroup(gi, { pages: move(g.pages, pi, -1) })}>↑</button>
                    <button className="link-btn small" title="Move down" disabled={pi === g.pages.length - 1} onClick={() => setGroup(gi, { pages: move(g.pages, pi, 1) })}>↓</button>
                  </li>
                ));
                if (!g.title || !withSections) return pages;
                return (
                  <li key={`g${gi}`} className="organize-section">
                    <div className="organize-section-head">
                      <input value={g.title} onChange={(e) => setGroup(gi, { title: e.target.value })} aria-label="Section title" />
                      <button className="link-btn small" title="Move section up" disabled={gi === 0} onClick={() => setPlan({ ...plan, groups: move(plan.groups, gi, -1) })}>↑</button>
                      <button className="link-btn small" title="Move section down" disabled={gi === plan.groups.length - 1} onClick={() => setPlan({ ...plan, groups: move(plan.groups, gi, 1) })}>↓</button>
                    </div>
                    {g.summary && <div className="muted small">{g.summary}</div>}
                    <ol>{pages}</ol>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        <div className="modal-actions">
          <button className="btn primary" disabled={!plan || busy} onClick={apply}>{busy ? "Applying…" : "Apply layout"}</button>
          <button className="btn" disabled={busy || (!plan && !error)} onClick={propose}><Icon name="refresh" size={14} /> Try again</button>
          <span className="grow" />
          <button className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
