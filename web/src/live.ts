import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { api, serverOrigin } from "./api";

/**
 * Live editing for the note editor. Everyone with the note open shares one Yjs document through the server
 * (/api/live/<noteId>), so people typing at the same time all keep their words. The textarea stays a plain
 * textarea: local changes go in as a diff, remote changes come back as text plus a way to move the cursor.
 * If the connection drops for a while, the editor falls back to normal saving and tries again later.
 */

export type LiveStatus = "off" | "connecting" | "live" | "reconnecting";
/** Someone else in the note. `cursor` is where their caret (head) and selection (anchor..head) are in the text. */
export interface LivePerson { id: number; name: string; color: string; typing: boolean; cursor?: { anchor: number; head: number } }

const COLORS = ["#e0a030", "#4fa3e0", "#d0609a", "#5cc08a", "#a07ae0", "#e07a5f", "#3cb8b0", "#c0c040"];
const colorFor = (s: string) => COLORS[[...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length]!;

/** Change `text` into `target` with one delete and one insert between the common start and end. */
export function applyDiff(text: Y.Text, target: string, origin: unknown) {
  const cur = text.toString();
  if (cur === target) return;
  let start = 0;
  const max = Math.min(cur.length, target.length);
  while (start < max && cur.charCodeAt(start) === target.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && cur.charCodeAt(cur.length - 1 - end) === target.charCodeAt(target.length - 1 - end)) end++;
  if (start > 0 && /[\uD800-\uDBFF]/.test(cur[start - 1]!)) start--;
  text.doc!.transact(() => {
    if (cur.length - end > start) text.delete(start, cur.length - end - start);
    const ins = target.slice(start, target.length - end);
    if (ins) text.insert(start, ins);
  }, origin);
}

/** Where a position in the old text ends up after a remote change. */
export function mapThrough(delta: { retain?: number; insert?: unknown; delete?: number }[], pos: number) {
  let old = 0, shift = 0;
  for (const op of delta) {
    if (op.retain) old += op.retain;
    else if (op.insert !== undefined) { if (old < pos) shift += typeof op.insert === "string" ? op.insert.length : 1; }
    else if (op.delete) { if (old < pos) shift -= Math.min(op.delete, pos - old); old += op.delete; }
    if (old >= pos && op.retain) break;
  }
  return Math.max(0, pos + shift);
}

const LOCAL = "local";

export function useLive(opts: {
  noteId: string | null;
  enabled: boolean;
  me: string;
  /** The editor's text right now, and the text the note had when it was loaded. */
  current: () => string;
  loaded: () => string;
  /** Text changed by someone else; `map` moves an old cursor position to the new text. */
  onRemote: (text: string, map: (pos: number) => number) => void;
  /** Gave up on live editing for now: the editor should save the normal way. */
  onFallback: () => void;
  /** Whether it's a good moment to try going live again (nothing unsaved). */
  idle: () => boolean;
}) {
  const [status, setStatus] = useState<LiveStatus>("off");
  const [people, setPeople] = useState<LivePerson[]>([]);
  const [canWrite, setCanWrite] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const text = useRef<Y.Text | null>(null);
  const resolveRef = useRef<() => void>(() => {});
  const provider = useRef<WebsocketProvider | null>(null);
  const o = useRef(opts);
  o.current = opts;

  useEffect(() => {
    const { noteId, enabled } = opts;
    if (!noteId || !enabled) return;
    let stopped = false;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const doc = new Y.Doc();
    const t = doc.getText("content");
    let p: WebsocketProvider | null = null;
    let wasLive = false;
    // Cursors travel as Yjs relative positions, so they stay on the same character as text moves around them.
    const absolute = (rel: unknown) => {
      try {
        const pos = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(rel), doc);
        return pos && pos.type === t ? pos.index : null;
      } catch { return null; }
    };
    const resolvePeople = () => {
      if (!p) return;
      const list: LivePerson[] = [];
      p.awareness.getStates().forEach((st, id) => {
        if (id === doc.clientID || !st.user) return;
        const c = st.cursor as { anchor?: unknown; head?: unknown } | undefined;
        const anchor = c?.anchor ? absolute(c.anchor) : null;
        const head = c?.head ? absolute(c.head) : null;
        list.push({
          id, name: String(st.user.name ?? "Someone"), color: String(st.user.color ?? "#888"), typing: !!st.user.typing,
          ...(anchor !== null && head !== null ? { cursor: { anchor, head } } : {}),
        });
      });
      setPeople(list);
    };
    resolveRef.current = resolvePeople;

    const fallback = () => {
      if (stopped) return;
      provider.current = null; // first, so the close below doesn't ask for a new ticket
      p?.destroy();
      text.current = null;
      setStatus("off");
      setPeople([]);
      o.current.onFallback();
      // Try again in a while, once nothing is waiting to be saved.
      const again = () => { retry = setTimeout(() => (o.current.idle() ? setAttempt((a) => a + 1) : again()), 20_000); };
      again();
    };

    setStatus("connecting");
    api.liveTicket(noteId).then((r) => {
      if (stopped) return;
      setCanWrite(r.canWrite);
      const base = serverOrigin().replace(/^http/, "ws") + "/api/live";
      p = new WebsocketProvider(base, noteId, doc, { params: { ticket: r.ticket }, disableBc: true, maxBackoffTime: 5000 });
      provider.current = p;
      p.awareness.setLocalStateField("user", { name: o.current.me, color: colorFor(o.current.me), typing: false });

      p.on("sync", (synced: boolean) => {
        if (!synced || stopped) return;
        clearTimeout(giveUp);
        if (!wasLive) {
          wasLive = true;
          // Anything typed before the connection was up goes in now.
          const local = o.current.current();
          if (local !== o.current.loaded()) applyDiff(t, local, LOCAL);
          else o.current.onRemote(t.toString(), (x) => Math.min(x, t.length));
          text.current = t;
        }
        setStatus("live");
      });
      p.on("status", ({ status: s }: { status: "connected" | "disconnected" | "connecting" }) => {
        if (stopped || s === "connected") return;
        if (wasLive) setStatus("reconnecting");
        // Not back within 15 seconds: save the normal way instead.
        if (!giveUp) giveUp = setTimeout(() => { giveUp = undefined; if (p && !p.wsconnected) fallback(); }, 15_000);
      });
      // Every reconnect uses a fresh ticket (they last a minute, and access may have changed): hold the
      // provider's own retry, get a ticket, then connect again after the usual backoff.
      p.on("connection-close", () => {
        if (stopped || !p || provider.current !== p) return;
        const me = p;
        me.shouldConnect = false;
        const wait = Math.min(2 ** me.wsUnsuccessfulReconnects * 100, 5000);
        api.liveTicket(noteId).then((n) => {
          if (stopped || provider.current !== me) return;
          me.params = { ticket: n.ticket };
          setCanWrite(n.canWrite);
          setTimeout(() => { if (!stopped && provider.current === me) me.connect(); }, wait);
        }).catch(() => fallback());
      });
      p.awareness.on("change", () => resolvePeople());
      giveUp = setTimeout(() => { giveUp = undefined; if (!wasLive) fallback(); }, 8000);
    }).catch(() => {
      // Older server, encrypted note, or offline: plain saving.
      if (!stopped) { setStatus("off"); }
    });

    t.observe((ev, tr) => {
      if (tr.origin === LOCAL || !text.current) return;
      const delta = ev.delta as { retain?: number; insert?: unknown; delete?: number }[];
      o.current.onRemote(t.toString(), (pos) => mapThrough(delta, pos));
      resolvePeople();
    });

    return () => {
      stopped = true;
      clearTimeout(giveUp);
      clearTimeout(retry);
      p?.destroy();
      doc.destroy();
      provider.current = null;
      text.current = null;
      resolveRef.current = () => {};
      setStatus("off");
      setPeople([]);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.noteId, opts.enabled, attempt]);

  // Show others that you're typing, for a moment.
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Send the editor's new text. Returns false when not live (save the normal way). */
  const push = (value: string) => {
    const t = text.current, p = provider.current;
    if (!t || !p || status === "off") return false;
    applyDiff(t, value, LOCAL);
    p.awareness.setLocalStateField("user", { name: o.current.me, color: colorFor(o.current.me), typing: true });
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => provider.current?.awareness.setLocalStateField("user", { name: o.current.me, color: colorFor(o.current.me), typing: false }), 1500);
    resolveRef.current(); // others' cursors move with the text
    return true;
  };

  /** Tell the others where this person's caret and selection are (null = not in the editor). */
  const lastCursor = useRef("");
  const setCursor = (sel: { anchor: number; head: number } | null) => {
    const t = text.current, p = provider.current;
    if (!t || !p) return;
    const key = sel ? `${sel.anchor}:${sel.head}:${t.length}` : "";
    if (key === lastCursor.current) return;
    lastCursor.current = key;
    const rel = (i: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(t, Math.max(0, Math.min(i, t.length))));
    p.awareness.setLocalStateField("cursor", sel ? { anchor: rel(sel.anchor), head: rel(sel.head) } : null);
  };

  return { status, people, canWrite, push, setCursor, live: status === "live" || status === "reconnecting" };
}
