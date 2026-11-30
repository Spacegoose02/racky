import { useEffect, useRef, useState } from "react";
import { api, timeAgo, type Comment } from "../api";
import { useStore } from "../store";
import { Markdown } from "./Markdown";
import { Icon } from "./Icon";
import { useSuggest } from "./useSuggest";

/**
 * The comments side panel: threads (one level of replies), resolve, @mentions with suggestions.
 * `quote` is the text that was selected when the panel was opened, offered as the new comment's quote.
 */
export function CommentsPanel({ noteId, notebookId, quote: initialQuote, focus, onCount, canPost = true }: {
  noteId: string; notebookId: string; quote?: string; focus?: string | null; onCount?: (open: number) => void;
  /** False for people who can only view: they read the discussion but can't add to it. */
  canPost?: boolean;
}) {
  const { toast } = useStore();
  const [list, setList] = useState<Comment[] | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [quote, setQuote] = useState(initialQuote ?? "");
  useEffect(() => setQuote(initialQuote ?? ""), [initialQuote]);

  const load = () => api.comments(noteId).then(setList).catch((e) => { toast((e as Error).message); setList([]); });
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [noteId]);

  const threads = (list ?? []).filter((c) => !c.parentId);
  const replies = (id: string) => (list ?? []).filter((c) => c.parentId === id);
  const open = threads.filter((c) => !c.resolvedAt);
  const resolved = threads.filter((c) => c.resolvedAt);
  useEffect(() => { if (list) onCount?.(open.length); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [list]);

  // Arriving from the inbox: show and highlight that comment.
  useEffect(() => {
    if (!focus || !list) return;
    const c = list.find((x) => x.id === focus);
    const top = c?.parentId ? list.find((x) => x.id === c.parentId) : c;
    if (top?.resolvedAt) setShowResolved(true);
    setTimeout(() => document.getElementById(`comment-${focus}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 100);
  }, [focus, list]);

  const add = async (body: string, parentId?: string) => {
    try {
      const c = await api.addComment(noteId, { body, parentId, quote: parentId ? null : quote || null });
      setList((l) => [...(l ?? []).map((x) => (parentId && x.id === parentId ? { ...x, resolvedAt: null, resolvedBy: null } : x)), c]);
      if (!parentId) setQuote("");
      return true;
    } catch (e) { toast((e as Error).message); return false; }
  };
  const resolve = async (c: Comment, resolved: boolean) => {
    try { await api.updateComment(c.id, { resolved }); await load(); } catch (e) { toast((e as Error).message); }
  };
  const remove = async (c: Comment) => {
    if (!confirm(c.parentId ? "Delete this reply?" : "Delete this comment and its replies?")) return;
    try { await api.deleteComment(c.id); setList((l) => (l ?? []).filter((x) => x.id !== c.id && x.parentId !== c.id)); } catch (e) { toast((e as Error).message); }
  };
  const edit = async (c: Comment, body: string) => {
    try { const u = await api.updateComment(c.id, { body }); setList((l) => (l ?? []).map((x) => (x.id === c.id ? u : x))); return true; } catch (e) { toast((e as Error).message); return false; }
  };

  const thread = (c: Comment) => (
    <div key={c.id} className={`comment-thread ${c.resolvedAt ? "resolved" : ""}`}>
      <CommentItem c={c} notebookId={notebookId} focus={focus} onEdit={edit} onDelete={remove}
        onResolve={c.resolvedAt ? () => resolve(c, false) : () => resolve(c, true)} />
      {replies(c.id).map((r) => <CommentItem key={r.id} c={r} notebookId={notebookId} focus={focus} onEdit={edit} onDelete={remove} reply />)}
      {canPost && <CommentBox placeholder="Reply…" small onSubmit={(b) => add(b, c.id)} />}
    </div>
  );

  return (
    <aside className="side-panel comments-panel">
      <h3>Comments</h3>
      {quote && (
        <div className="comment-quote">
          <span>“{quote.length > 200 ? quote.slice(0, 200) + "…" : quote}”</span>
          <button className="icon-btn" title="Don't quote" onClick={() => setQuote("")}><Icon name="x" size={14} /></button>
        </div>
      )}
      {canPost ? (
        <CommentBox placeholder={quote ? "Comment on this part…" : "Add a comment… @name to notify someone"} onSubmit={(b) => add(b)} />
      ) : (
        <p className="muted small">You can view this note but not comment on it.</p>
      )}
      {list === null && <p className="muted small">Loading…</p>}
      {list && !threads.length && <p className="muted small">No comments yet. Select text in the note first to comment on that part.</p>}
      {open.map(thread)}
      {resolved.length > 0 && (
        <button className="linkish small" onClick={() => setShowResolved(!showResolved)}>
          {showResolved ? "Hide" : "Show"} {resolved.length} resolved
        </button>
      )}
      {showResolved && resolved.map(thread)}
    </aside>
  );
}

function CommentItem({ c, notebookId, focus, reply, onEdit, onDelete, onResolve }: {
  c: Comment; notebookId: string; focus?: string | null; reply?: boolean;
  onEdit: (c: Comment, body: string) => Promise<boolean>; onDelete: (c: Comment) => void; onResolve?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const who = c.author?.displayName || c.author?.username || "Someone";
  return (
    <div id={`comment-${c.id}`} className={`comment ${reply ? "reply" : ""} ${focus === c.id ? "focus" : ""}`}>
      <div className="comment-head">
        <span className="avatar" aria-hidden>{who[0]!.toUpperCase()}</span>
        <b>{who}</b>
        <span className="muted small" title={new Date(c.createdAt).toLocaleString()}>{timeAgo(c.createdAt)}{c.updatedAt !== c.createdAt ? " · edited" : ""}</span>
        <span className="grow" />
        {onResolve && (
          <button className="icon-btn" title={c.resolvedAt ? "Reopen" : "Resolve"} onClick={onResolve}>
            <Icon name={c.resolvedAt ? "restore" : "check"} size={15} />
          </button>
        )}
        {c.canEdit && !editing && <button className="icon-btn" title="Edit" onClick={() => setEditing(true)}><Icon name="edit" size={14} /></button>}
        {c.canDelete && <button className="icon-btn" title="Delete" onClick={() => onDelete(c)}><Icon name="trash" size={14} /></button>}
      </div>
      {c.quote && <blockquote className="comment-quote-inline">{c.quote}</blockquote>}
      {editing ? (
        <CommentBox initial={c.body} small onCancel={() => setEditing(false)} onSubmit={async (b) => { const ok = await onEdit(c, b); if (ok) setEditing(false); return ok; }} />
      ) : (
        <div className="comment-body"><Markdown notebookId={notebookId}>{highlightMentions(c.body)}</Markdown></div>
      )}
      {c.resolvedAt && !reply && <p className="muted small">Resolved by {c.resolvedBy?.displayName || c.resolvedBy?.username} {timeAgo(c.resolvedAt)}</p>}
    </div>
  );
}

/** @name → bold, so mentions stand out in rendered comments. */
const highlightMentions = (s: string) => s.replace(/(^|[^\w.@/`])@([a-zA-Z0-9][a-zA-Z0-9._-]*[a-zA-Z0-9]|[a-zA-Z0-9])/g, "$1**@$2**");

function CommentBox({ placeholder, initial = "", small, onSubmit, onCancel }: {
  placeholder?: string; initial?: string; small?: boolean; onSubmit: (body: string) => Promise<boolean>; onCancel?: () => void;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(!!initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  const suggest = useSuggest(ref, text, setText, { wiki: false });
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await onSubmit(text.trim());
    setBusy(false);
    if (ok) { setText(""); if (!initial) setActive(false); }
  };
  return (
    <div className={`comment-box ${small ? "small" : ""}`}>
      <textarea
        ref={ref} rows={active ? 3 : 1} value={text} placeholder={placeholder}
        onFocus={() => setActive(true)}
        onChange={(e) => { setText(e.target.value); suggest.update(e.target); }}
        onSelect={(e) => suggest.update(e.currentTarget)}
        onBlur={() => setTimeout(suggest.close, 150)}
        onKeyDown={(e) => {
          if (suggest.onKey(e)) return;
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); }
          if (e.key === "Escape" && onCancel) onCancel();
        }}
      />
      {suggest.box}
      {(active || text) && (
        <div className="row">
          <span className="muted small grow">Ctrl+Enter</span>
          {onCancel && <button className="btn small" onClick={onCancel}>Cancel</button>}
          {!onCancel && !text && <button className="btn small" onClick={() => setActive(false)}>Cancel</button>}
          <button className="btn small primary" disabled={!text.trim() || busy} onClick={send}>{initial ? "Save" : "Comment"}</button>
        </div>
      )}
    </div>
  );
}
