import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import type { Actor, Ctx } from "./context.js";
import { HttpError, newToken, now } from "../util.js";
import { canWrite } from "./notebooks.js";
import { noteHooks, rawNote, requireNote, updateNote } from "./notes.js";
import { getUser } from "./users.js";
import { liveHooks } from "./liveHooks.js";

/**
 * Live editing: everyone with a note open edits the same Yjs document over a websocket, so two people typing at
 * once both keep their words (no more "edited somewhere else" conflicts). The browser speaks the standard
 * y-websocket protocol. The server keeps one document per open note, saves its text into the note a moment after
 * typing stops (a normal revision, source "live"), and stores the Yjs state in note_live so editors that reconnect
 * after a restart merge instead of duplicating text. Edits that arrive another way (API, MCP, the apps offline) are
 * merged into the open document as a diff. Encrypted notes never go live: the server can't read them.
 */

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
/** How long after typing stops the text is saved into the note (and the longest it waits while typing goes on). */
export const liveTiming = { idleMs: 1500, maxMs: 8000 };
/** A ticket only has to last until the websocket opens; the editor asks for a new one on every reconnect. */
const TICKET_TTL_MS = 60 * 1000;

// ---- Tickets: a websocket can't send an Authorization header, so the editor asks for a ticket first ----

interface Ticket { userId: string; scope: Actor["scope"]; via: Actor["via"]; noteId: string; expires: number }
const tickets = new Map<string, Ticket>();

export function createTicket(ctx: Ctx, actor: Actor, noteId: string) {
  const { note, nb, role } = requireNote(ctx, actor, noteId, "read");
  if (nb.encryption) throw new HttpError(409, "encrypted", "encrypted notes can't be edited live (the server can't read them)");
  const t = Date.now();
  for (const [k, v] of tickets) if (v.expires < t) tickets.delete(k);
  const ticket = newToken();
  tickets.set(ticket, { userId: actor.user.id, scope: actor.scope, via: actor.via, noteId: note.id, expires: t + TICKET_TTL_MS });
  const room = rooms.get(note.id);
  return { ticket, path: `/api/live/${note.id}`, canWrite: canWrite(role) && actor.scope !== "read", editors: room ? peopleIn(room) : [] };
}

// ---- Rooms: one shared document per open note ----

interface Conn { ws: WebSocket; actor: Actor; canWrite: boolean; clients: Set<number>; alive: boolean }
interface Room {
  noteId: string;
  doc: Y.Doc;
  text: Y.Text;
  awareness: awarenessProtocol.Awareness;
  conns: Set<Conn>;
  lastEditor: Actor | null;
  dirty: boolean;
  idle?: NodeJS.Timeout;
  maxWait?: NodeJS.Timeout;
}
const rooms = new Map<string, Room>();
let liveCtx: Ctx | null = null;

const peopleIn = (room: Room) => [...new Set([...room.conns].map((c) => c.actor.user.display_name || c.actor.user.username))];
export const liveRoomCount = () => rooms.size;

/** Change `text` into `target` with one delete and one insert between the common start and end. */
export function applyDiff(text: Y.Text, target: string, origin: unknown) {
  const cur = text.toString();
  if (cur === target) return;
  let start = 0;
  const max = Math.min(cur.length, target.length);
  while (start < max && cur.charCodeAt(start) === target.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && cur.charCodeAt(cur.length - 1 - end) === target.charCodeAt(target.length - 1 - end)) end++;
  // Don't split a surrogate pair.
  if (start > 0 && /[\uD800-\uDBFF]/.test(cur[start - 1]!)) start--;
  text.doc!.transact(() => {
    if (cur.length - end > start) text.delete(start, cur.length - end - start);
    const ins = target.slice(start, target.length - end);
    if (ins) text.insert(start, ins);
  }, origin);
}

function storeState(ctx: Ctx, room: Room) {
  ctx.db
    .prepare("INSERT INTO note_live (note_id, state, updated_at) VALUES (?, ?, ?) ON CONFLICT(note_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at")
    .run(room.noteId, Buffer.from(Y.encodeStateAsUpdate(room.doc)), now());
}

function openRoom(ctx: Ctx, noteId: string): Room {
  const existing = rooms.get(noteId);
  if (existing) return existing;
  const note = rawNote(ctx, noteId)!;
  const doc = new Y.Doc();
  doc.gc = true;
  const text = doc.getText("content");
  const stored = ctx.db.prepare("SELECT state FROM note_live WHERE note_id = ?").get(noteId) as { state: Buffer } | undefined;
  if (stored) {
    try { Y.applyUpdate(doc, new Uint8Array(stored.state)); } catch { /* damaged state: start again from the note */ }
  }
  // The note is the truth: anything saved another way since then is merged in as a diff.
  applyDiff(text, note.content, "db");
  const room: Room = { noteId, doc, text, awareness: new awarenessProtocol.Awareness(doc), conns: new Set(), lastEditor: null, dirty: false };
  room.awareness.setLocalState(null);
  storeState(ctx, room);

  doc.on("update", (update: Uint8Array, origin: unknown) => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    const msg = encoding.toUint8Array(enc);
    for (const c of room.conns) if (c !== origin) send(c, msg);
    if (origin && typeof origin === "object" && "actor" in origin) {
      room.lastEditor = (origin as Conn).actor;
      room.dirty = true;
      scheduleSave(ctx, room);
    }
  });
  room.awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    const changed = [...added, ...updated, ...removed];
    if (origin && typeof origin === "object" && "clients" in origin) {
      const c = origin as Conn;
      for (const id of added) c.clients.add(id);
      for (const id of removed) c.clients.delete(id);
    }
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(room.awareness, changed));
    const msg = encoding.toUint8Array(enc);
    for (const c of room.conns) send(c, msg);
  });
  rooms.set(noteId, room);
  return room;
}

function scheduleSave(ctx: Ctx, room: Room) {
  clearTimeout(room.idle);
  room.idle = setTimeout(() => save(ctx, room), liveTiming.idleMs);
  room.maxWait ??= setTimeout(() => save(ctx, room), liveTiming.maxMs);
}

/** Write the document's text into the note (a normal revision) and keep its Yjs state. */
export function save(ctx: Ctx, room: Room) {
  clearTimeout(room.idle);
  clearTimeout(room.maxWait);
  room.idle = room.maxWait = undefined;
  if (!room.dirty || !room.lastEditor) return;
  room.dirty = false;
  const content = room.text.toString();
  try {
    const note = rawNote(ctx, room.noteId);
    if (!note || note.deleted_at) return;
    if (note.content !== content) updateNote(ctx, room.lastEditor, room.noteId, { content }, "live");
    storeState(ctx, room);
  } catch (e) {
    console.warn(`[racky] live save of ${room.noteId} failed:`, e instanceof Error ? e.message : e);
  }
}

function closeRoom(ctx: Ctx, room: Room) {
  save(ctx, room);
  room.awareness.destroy();
  room.doc.destroy();
  rooms.delete(room.noteId);
}

function send(c: Conn, msg: Uint8Array) {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(msg, (err) => { if (err) c.ws.terminate(); });
}

function onMessage(room: Room, c: Conn, data: Uint8Array) {
  const dec = decoding.createDecoder(data);
  const type = decoding.readVarUint(dec);
  if (type === MSG_SYNC) {
    // Viewers get the document and its changes, but what they send (other than asking for it) is ignored.
    if (!c.canWrite) {
      const peek = decoding.createDecoder(data);
      decoding.readVarUint(peek);
      if (decoding.readVarUint(peek) !== syncProtocol.messageYjsSyncStep1) return;
    }
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.readSyncMessage(dec, enc, room.doc, c);
    if (encoding.length(enc) > 1) send(c, encoding.toUint8Array(enc));
  } else if (type === MSG_AWARENESS) {
    // Viewers see who is here, but don't announce themselves (or anyone else) to the room.
    if (!c.canWrite) return;
    awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(dec), c);
  }
}

function connect(ctx: Ctx, ws: WebSocket, actor: Actor, noteId: string, writable: boolean) {
  const room = openRoom(ctx, noteId);
  const c: Conn = { ws, actor, canWrite: writable, clients: new Set(), alive: true };
  room.conns.add(c);
  ws.binaryType = "arraybuffer";
  ws.on("message", (raw: ArrayBuffer | Buffer) => {
    try {
      onMessage(room, c, raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
    } catch (e) {
      console.warn("[racky] bad live message:", e instanceof Error ? e.message : e);
    }
  });
  ws.on("pong", () => { c.alive = true; });
  ws.on("close", () => {
    room.conns.delete(c);
    awarenessProtocol.removeAwarenessStates(room.awareness, [...c.clients], null);
    if (room.conns.size === 0) closeRoom(ctx, room);
  });
  // Start the handshake: our state vector, then who else is here.
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_SYNC);
  syncProtocol.writeSyncStep1(enc, room.doc);
  send(c, encoding.toUint8Array(enc));
  const states = room.awareness.getStates();
  if (states.size) {
    const a = encoding.createEncoder();
    encoding.writeVarUint(a, MSG_AWARENESS);
    encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]));
    send(c, encoding.toUint8Array(a));
  }
}

/** Serve /api/live/<noteId>?ticket=… websockets on the HTTP server. */
export function attachLive(ctx: Ctx, server: Pick<Server, "on">) {
  liveCtx = ctx;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://racky");
    const m = url.pathname.match(/^\/api\/live\/([A-Za-z0-9_-]{1,64})$/);
    const refuse = (status: number, text: string) => {
      socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    if (!m) return refuse(404, "Not Found");
    const t = tickets.get(url.searchParams.get("ticket") ?? "");
    if (!t || t.expires < Date.now() || t.noteId !== m[1]) return refuse(401, "Unauthorized");
    const user = getUser(ctx, t.userId);
    if (!user || user.disabled_at) return refuse(401, "Unauthorized");
    const actor: Actor = { user, scope: t.scope, via: t.via };
    let writable: boolean;
    try {
      // Access is checked again on every connect, so taking someone off a notebook takes effect on reconnect.
      const { nb, role } = requireNote(ctx, actor, t.noteId, "read");
      if (nb.encryption) return refuse(409, "Conflict");
      writable = canWrite(role) && actor.scope !== "read";
    } catch {
      return refuse(403, "Forbidden");
    }
    wss.handleUpgrade(req, socket, head, (ws) => connect(ctx, ws, actor, t.noteId, writable));
  });
  // Drop connections that stopped answering.
  const ping = setInterval(() => {
    for (const room of rooms.values())
      for (const c of room.conns) {
        if (!c.alive) { c.ws.terminate(); continue; }
        c.alive = false;
        c.ws.ping();
      }
  }, 30_000);
  ping.unref();
  return {
    close: () => {
      clearInterval(ping);
      for (const room of [...rooms.values()]) {
        for (const c of room.conns) c.ws.terminate();
        closeRoom(ctx, room);
      }
      wss.close();
    },
  };
}

/**
 * Drop a user's live connections (to one note, or all of them), e.g. after a share is removed or their role
 * changes, or their account is disabled. The editor reconnects with a fresh ticket, which checks access again.
 */
export function closeUserConnections(userId: string, noteId?: string) {
  for (const room of rooms.values()) {
    if (noteId && room.noteId !== noteId) continue;
    for (const c of room.conns) if (c.actor.user.id === userId) c.ws.close(4003, "access changed");
  }
  for (const [k, t] of tickets) if (t.userId === userId && (!noteId || t.noteId === noteId)) tickets.delete(k);
}
liveHooks.closeUser = closeUserConnections;

/** Save every open document now (shutdown). */
export function flushLive() {
  if (!liveCtx) return;
  for (const room of rooms.values()) save(liveCtx, room);
}

// Before a note is written another way, save what is being typed in it. save() clears `dirty` before it writes, so
// its own update doesn't come back here for a second round.
noteHooks.flush = (ctx, noteId) => {
  const room = rooms.get(noteId);
  if (room?.dirty) save(ctx, room);
};

// Edits made another way (API, MCP, apps) show up in open editors.
noteHooks.changed = (ctx, noteId, content, source) => {
  if (source === "live") return;
  const room = rooms.get(noteId);
  if (!room || room.text.toString() === content) return;
  applyDiff(room.text, content, "db");
  storeState(ctx, room);
};
