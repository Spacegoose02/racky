import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type RbCard, type RbSearchCard } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** Raccboard cards linked to a note: live status, link an existing card, or make a new card from the note. */
export function RaccboardCards({ noteId, readOnly }: { noteId: string; readOnly: boolean }) {
  const { toast } = useStore();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [cards, setCards] = useState<RbCard[]>([]);
  const [adding, setAdding] = useState<null | "link" | "create">(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<RbSearchCard[]>([]);
  const [boards, setBoards] = useState<{ id: string; name: string }[]>([]);
  const [lists, setLists] = useState<{ id: string; name: string }[]>([]);
  const [board, setBoard] = useState("");
  const [list, setList] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.raccboard().then((s) => setConnected(s.connected)).catch(() => setConnected(false));
    api.noteCards(noteId).then(setCards).catch(() => {});
  }, [noteId]);

  useEffect(() => {
    if (adding !== "link") return;
    const h = setTimeout(() => { api.rbSearch(q).then(setFound).catch((e) => toast((e as Error).message)); }, 250);
    return () => clearTimeout(h);
  }, [q, adding]);

  useEffect(() => {
    if (adding === "create" && !boards.length) api.rbBoards().then((b) => { setBoards(b); if (b[0]) setBoard(b[0].id); }).catch((e) => toast((e as Error).message));
  }, [adding]);

  useEffect(() => {
    if (!board) return;
    api.rbLists(board).then((l) => { setLists(l); setList(l[0]?.id ?? ""); }).catch(() => setLists([]));
  }, [board]);

  const link = async (b: { cardId: string } | { listId: string }) => {
    setBusy(true);
    try {
      setCards(await api.linkCard(noteId, b));
      setAdding(null); setQ("");
      toast("Linked. The card now links back to this note.");
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

  if (connected === null) return null;
  if (!connected && !cards.length)
    return <><h3>Raccboard</h3><p className="muted small"><Link to="/settings#integrations">Connect Raccboard</Link> to link this note to cards.</p></>;

  return (
    <>
      <h3>Raccboard cards</h3>
      {cards.length === 0 && <p className="muted small">No cards linked.</p>}
      <ul className="rb-cards">
        {cards.map((c) => (
          <li key={c.cardId} className={c.completed || c.archived || c.gone ? "done" : ""}>
            <div className="rb-title">
              {c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.title}</a> : <span>{c.title}</span>}
              {!readOnly && (
                <button className="icon-btn" title="Unlink" onClick={async () => { await api.unlinkCard(noteId, c.cardId); setCards(cards.filter((x) => x.cardId !== c.cardId)); }}>
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
            <div className="muted small">
              {c.gone ? "Deleted in Raccboard" : !c.live ? "Raccboard not reachable" : [
                c.list, c.completed ? "✓ done" : null, c.archived ? "archived" : null,
                c.dueDate ? `due ${new Date(c.dueDate).toLocaleDateString()}` : null,
                c.checklist ? `${c.checklist.done}/${c.checklist.total} checked` : null,
              ].filter(Boolean).join(" · ")}
            </div>
          </li>
        ))}
      </ul>
      {!readOnly && connected && !adding && (
        <div className="row">
          <button className="btn small" onClick={() => setAdding("link")}><Icon name="link" size={14} /> Link card</button>
          <button className="btn small" onClick={() => setAdding("create")}><Icon name="plus" size={14} /> New card</button>
        </div>
      )}
      {adding === "link" && (
        <div className="rb-add">
          <input autoFocus placeholder="Search cards" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul className="rb-found">
            {found.filter((f) => !cards.some((c) => c.cardId === f.id)).map((f) => (
              <li key={f.id}><button className="rev" disabled={busy} onClick={() => link({ cardId: f.id })}>
                {f.title} <span className="muted small">{[f.board_name, f.list_name].filter(Boolean).join(" / ")}</span>
              </button></li>
            ))}
          </ul>
          <button className="link-btn small" onClick={() => setAdding(null)}>Cancel</button>
        </div>
      )}
      {adding === "create" && (
        <div className="rb-add">
          <select value={board} onChange={(e) => setBoard(e.target.value)}>{boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          <select value={list} onChange={(e) => setList(e.target.value)}>{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
          <div className="row">
            <button className="btn small primary" disabled={busy || !list} onClick={() => link({ listId: list })}>Create card</button>
            <button className="link-btn small" onClick={() => setAdding(null)}>Cancel</button>
          </div>
        </div>
      )}
    </>
  );
}
