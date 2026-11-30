import { useEffect, useState } from "react";
import { api, type Member, type Person, type ShareRole } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

const name = (p: Person) => p.displayName ? `${p.displayName} (${p.username})` : p.username;

/**
 * Who has access, with viewer/commenter/editor roles. `canManage` shows the controls to add, change and remove;
 * anyone can remove themselves (leave).
 */
export function People({
  members, canManage, exclude, onSet, onRemove,
}: {
  members: Member[];
  canManage: boolean;
  /** People who can't be added (e.g. the owner, yourself). */
  exclude: string[];
  onSet: (userId: string, role: ShareRole) => Promise<void>;
  onRemove: (userId: string) => Promise<void>;
}) {
  const { me, toast } = useStore();
  const [people, setPeople] = useState<Person[]>([]);
  const [pick, setPick] = useState("");
  const [role, setRole] = useState<ShareRole>("editor");
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (canManage) api.people().then(setPeople).catch(() => {}); }, [canManage]);
  const addable = people.filter((p) => !exclude.includes(p.id) && !members.some((m) => m.id === p.id));

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try { await f(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="people">
      {members.length === 0 && <p className="muted small">Not shared with anyone.</p>}
      <ul>
        {members.map((m) => (
          <li key={m.id}>
            <Icon name="users" size={14} /> <span className="ellipsis grow">{name(m)}</span>
            {canManage ? (
              <select value={m.role} disabled={busy} onChange={(e) => run(() => onSet(m.id, e.target.value as ShareRole))}>
                <option value="viewer">Can view</option>
                <option value="commenter">Can comment</option>
                <option value="editor">Can edit</option>
              </select>
            ) : (
              <span className="muted small">{m.role === "editor" ? "Can edit" : m.role === "commenter" ? "Can comment" : "Can view"}</span>
            )}
            {(canManage || m.id === me?.id) && (
              <button className="icon-btn" disabled={busy} title={m.id === me?.id ? "Leave" : "Remove"} onClick={() => run(() => onRemove(m.id))}>
                <Icon name="x" size={14} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {canManage && (
        addable.length ? (
          <div className="row">
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Add a person…</option>
              {addable.map((p) => <option key={p.id} value={p.id}>{name(p)}</option>)}
            </select>
            <select value={role} onChange={(e) => setRole(e.target.value as ShareRole)}>
              <option value="editor">Can edit</option>
              <option value="commenter">Can comment</option>
              <option value="viewer">Can view</option>
            </select>
            <button className="btn small primary" disabled={!pick || busy} onClick={() => run(async () => { await onSet(pick, role); setPick(""); })}>Share</button>
          </div>
        ) : (
          <p className="muted small">{people.length ? "Everyone already has access." : "No other accounts yet. An admin can add people in Settings, Users."}</p>
        )
      )}
    </div>
  );
}
