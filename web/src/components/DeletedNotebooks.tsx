import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, timeAgo, type DeletedNotebook } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** The trash page's deleted notebooks: restoring one brings back the notes that were deleted with it. */
export function DeletedNotebooks({ onCount }: { onCount: (n: number) => void }) {
  const { toast, refresh } = useStore();
  const nav = useNavigate();
  const [list, setList] = useState<DeletedNotebook[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    // Offline (or an older server): the trash just shows its notes.
    const l = await api.deletedNotebooks().catch(() => []);
    setList(l);
    onCount(l.length);
  }, [onCount]);
  useEffect(() => { void load(); }, [load]);

  const restore = async (n: DeletedNotebook) => {
    setBusy(true);
    try {
      const nb = await api.restoreNotebook(n.id);
      await refresh();
      toast(`Restored "${nb.title}"`);
      nav(`/nb/${nb.slug}`);
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };

  if (!list.length) return null;
  return (
    <section>
      <h2 className="day">Notebooks</h2>
      {list.map((n) => (
        <article key={n.id} className="note-card card">
          <header><span className="muted small">Deleted {timeAgo(n.deletedAt)}</span></header>
          <h3 className="note-title">{n.title}</h3>
          <p className="muted">{n.noteCount === 1 ? "1 note comes back with it." : `${n.noteCount} notes come back with it.`}</p>
          <footer><button className="btn" disabled={busy} onClick={() => void restore(n)}><Icon name="restore" size={16} /> Restore notebook</button></footer>
        </article>
      ))}
    </section>
  );
}
