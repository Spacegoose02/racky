import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, timeAgo, type Notice } from "../api";
import { useStore } from "../store";
import { Icon } from "../components/Icon";

const EVENT = "racky:inbox";
let unreadCache = 0;

/** Unread notifications, refreshed every minute and when the window comes back into focus. */
export function useUnread() {
  const [n, setN] = useState(unreadCache);
  useEffect(() => {
    const load = () => api.unreadCount().then((u) => { unreadCache = u; setN(u); }).catch(() => {});
    const on = () => setN(unreadCache);
    void load();
    const t = setInterval(load, 60_000);
    addEventListener("focus", load);
    addEventListener(EVENT, on);
    return () => { clearInterval(t); removeEventListener("focus", load); removeEventListener(EVENT, on); };
  }, []);
  return n;
}
const setUnread = (u: number) => { unreadCache = u; dispatchEvent(new Event(EVENT)); };

const WHAT: Record<Notice["kind"], string> = { mention: "mentioned", comment: "commented on", reply: "replied in" };

/** Mentions of you, and comments on your notes. */
export function InboxPage() {
  const { toast } = useStore();
  const [list, setList] = useState<Notice[] | null>(null);
  const [onlyUnread, setOnlyUnread] = useState(false);

  useEffect(() => {
    api.notifications(onlyUnread).then((r) => { setList(r.notifications); setUnread(r.unread); }).catch((e) => toast((e as Error).message));
  }, [onlyUnread, toast]);

  const read = async (ids: string[] | "all") => {
    try {
      const u = await api.markRead(ids === "all" ? { all: true } : { ids });
      setUnread(u);
      const ts = new Date().toISOString();
      setList((l) => (l ?? []).map((x) => (ids === "all" || ids.includes(x.id) ? { ...x, readAt: x.readAt ?? ts } : x)));
    } catch (e) { toast((e as Error).message); }
  };

  return (
    <div className="page narrow">
      <div className="page-head">
        <h1>Inbox</h1>
        <span className="grow" />
        <div className="seg">
          <button className={!onlyUnread ? "on" : ""} onClick={() => setOnlyUnread(false)}>All</button>
          <button className={onlyUnread ? "on" : ""} onClick={() => setOnlyUnread(true)}>Unread</button>
        </div>
        <button className="btn small" onClick={() => read("all")}>Mark all read</button>
      </div>
      {list === null && <p className="muted">Loading…</p>}
      {list?.length === 0 && (
        <div className="empty">
          <img src="/racky.png" alt="" />
          <p>Nothing here. When someone @mentions you or comments on your notes, it shows up here.</p>
        </div>
      )}
      <ul className="inbox">
        {list?.map((n) => {
          const who = n.actor?.displayName || n.actor?.username || "Someone";
          const to = n.noteId ? `/n/${n.noteId}${n.commentId ? `?c=${n.commentId}` : ""}` : "/";
          return (
            <li key={n.id} className={n.readAt ? "" : "unread"}>
              <Link to={to} onClick={() => !n.readAt && read([n.id])}>
                <Icon name={n.kind === "mention" ? "bell" : "chat"} size={16} />
                <span className="inbox-main">
                  <span><b>{who}</b> {WHAT[n.kind]} {n.kind === "mention" && n.noteTitle ? "you in " : ""}<b>{n.noteTitle ?? "a note"}</b></span>
                  {n.excerpt && <span className="muted small ellipsis">{n.excerpt}</span>}
                </span>
                <span className="muted small">{timeAgo(n.createdAt)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
