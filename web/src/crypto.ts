/**
 * End-to-end encrypted notebooks. Everything happens in the browser (Web Crypto):
 *  - a passphrase and the notebook's salt give an AES-GCM-256 key (PBKDF2-SHA256, 600,000 rounds)
 *  - note text and titles go to the server as "racky-e2e:v1:<notebook id>:<base64(iv + ciphertext)>"
 *  - the server keeps a known text encrypted with the key ("check"), so a wrong passphrase is caught
 * Keys stay in memory (or this device's storage, if asked). Nobody can recover a forgotten passphrase.
 */
export const E2E_PREFIX = "racky-e2e:v1:";
export const isCipher = (s: unknown): s is string => typeof s === "string" && s.startsWith(E2E_PREFIX);
const CHECK = "racky-check";
const ITER = 600_000;
const STORE = "racky.e2e.";

export interface Encryption { v: 1; kdf: "PBKDF2-SHA256"; iter: number; salt: string; check: string }

const b64 = (u: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const enc = new TextEncoder();
const dec = new TextDecoder();

const keys = new Map<string, CryptoKey>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());
export const onKeysChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** Which notebooks are end-to-end encrypted (learned from the server's notebook list). */
const encrypted = new Map<string, Encryption>();
export const noteEncryption = (nbId: string, e: Encryption | null | undefined) => {
  if (e) { encrypted.set(nbId, e); void dropStaleKey(nbId, e); } else encrypted.delete(nbId);
};
export const isEncryptedNotebook = (nbId: string | undefined | null) => !!nbId && encrypted.has(nbId);
export const hasKey = (nbId: string | undefined | null) => !!nbId && keys.has(nbId);

async function derive(pass: string, salt: Uint8Array<ArrayBuffer>, iter: number, extractable = false) {
  const base = await crypto.subtle.importKey("raw", enc.encode(pass.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, base, { name: "AES-GCM", length: 256 }, extractable, ["encrypt", "decrypt"]);
}

export async function encryptWith(key: CryptoKey, nbId: string, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(nbId) }, key, enc.encode(text)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return `${E2E_PREFIX}${nbId}:${b64(out)}`;
}

async function decryptWith(key: CryptoKey, s: string) {
  const rest = s.slice(E2E_PREFIX.length);
  const i = rest.indexOf(":");
  const nbId = rest.slice(0, i);
  const raw = unb64(rest.slice(i + 1));
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: enc.encode(nbId) }, key, raw.slice(12));
  return dec.decode(pt);
}

const nbOf = (s: string) => s.slice(E2E_PREFIX.length, s.indexOf(":", E2E_PREFIX.length));

/** Settings for a new encrypted notebook. The id isn't known yet, so the check is bound to "check". */
export async function newEncryption(pass: string): Promise<{ encryption: Encryption; key: CryptoKey }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await derive(pass, salt, ITER, true);
  return { encryption: { v: 1, kdf: "PBKDF2-SHA256", iter: ITER, salt: b64(salt), check: await encryptWith(key, "check", CHECK) }, key };
}

/** Try a passphrase. On success the notebook stays unlocked in this tab (and on this device, if `remember`). */
export async function unlock(nbId: string, e: Encryption, pass: string, remember = false) {
  const key = await derive(pass, unb64(e.salt), e.iter, true);
  try {
    if ((await decryptWith(key, e.check)) !== CHECK) return false;
  } catch {
    return false;
  }
  await setKey(nbId, key, remember);
  return true;
}

export async function setKey(nbId: string, key: CryptoKey, remember = false) {
  keys.set(nbId, key);
  if (remember) localStorage.setItem(STORE + nbId, b64(new Uint8Array(await crypto.subtle.exportKey("raw", key))));
  changed();
}

export function lock(nbId: string) {
  keys.delete(nbId);
  localStorage.removeItem(STORE + nbId);
  changed();
}

/** Keys this device was asked to remember. */
export async function loadRememberedKeys() {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k?.startsWith(STORE)) continue;
    try {
      const key = await crypto.subtle.importKey("raw", unb64(localStorage.getItem(k)!), "AES-GCM", false, ["encrypt", "decrypt"]);
      keys.set(k.slice(STORE.length), key);
    } catch { /* ignore */ }
  }
  changed();
}

export async function encryptFor(nbId: string, text: string) {
  const key = keys.get(nbId);
  if (!key) throw new Error("Unlock this encrypted notebook first.");
  return encryptWith(key, nbId, text);
}

/** Decrypt a string if we hold its notebook's key; otherwise return it as is (still locked). */
export async function maybeDecrypt(s: string): Promise<string> {
  const key = keys.get(nbOf(s));
  if (!key) return s;
  try { return await decryptWith(key, s); } catch { return s; }
}

/** Walk an API response and decrypt every encrypted string we have a key for. */
export async function decryptDeep<T>(v: T): Promise<T> {
  if (isCipher(v)) return (await maybeDecrypt(v)) as T;
  if (Array.isArray(v)) return (await Promise.all(v.map(decryptDeep))) as T;
  if (v && typeof v === "object" && !(v instanceof Blob)) {
    const o = v as Record<string, unknown>;
    // Remember which notebooks are encrypted, as notebook objects pass by.
    if (typeof o.id === "string" && "encryption" in o && "visibility" in o) noteEncryption(o.id, o.encryption as Encryption | null);
    if (typeof o.id === "string" && typeof o.notebookId === "string") noteNotebook.set(o.id, o.notebookId);
    const out: Record<string, unknown> = {};
    await Promise.all(Object.entries(o).map(async ([k, x]) => {
      const d = await decryptDeep(x);
      // A title we can't read yet is shown as a lock; writing is refused until the notebook is unlocked.
      out[k] = k === "title" && isCipher(d) ? LOCKED_TITLE : d;
    }));
    return out as T;
  }
  return v;
}

export const LOCKED_TITLE = "🔒 Encrypted note";
/** Which notebook each note we've seen is in (to encrypt edits with the right key). */
export const noteNotebook = new Map<string, string>();

/** The title a note gets from its first line (front matter skipped), as the server does for normal notes. */
export function titleOf(content: string) {
  const body = content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const first = body.split("\n").find((l) => l.trim()) ?? "";
  return first.replace(/^#+\s*/, "").trim().slice(0, 120) || "Untitled";
}

type NoteWrite = { notebookId?: string; content?: string; title?: string };
/** Encrypt a note's text and title on the way out, when it belongs to an encrypted notebook. */
export async function encryptNoteWrite<T extends NoteWrite>(nbId: string | undefined, b: T): Promise<T> {
  if (!nbId || !isEncryptedNotebook(nbId)) return b;
  if (b.content === undefined && b.title === undefined) return b;
  const out = { ...b };
  if (b.content !== undefined) out.content = b.content === "" ? "" : await encryptFor(nbId, b.content);
  const title = b.title !== undefined && b.title !== LOCKED_TITLE ? b.title : b.content !== undefined ? titleOf(b.content) : undefined;
  if (title !== undefined) out.title = await encryptFor(nbId, title);
  return out;
}

// ---------- Files in encrypted notebooks ----------
// Each file gets its own random key. The browser encrypts it before upload; the server only stores
// "RKYE2EF1" + IV + ciphertext, named "encrypted". The key (and the file's type) travel in the note's link,
// after the # (`/api/attachments/<id>#e2e=<key>&t=<type>`): the note text is encrypted with the notebook key,
// and a URL fragment never reaches the server. Changing the passphrase re-encrypts the links with the notes,
// so the files themselves never need to change.
const FILE_MAGIC = enc.encode("RKYE2EF1");
const b64url = (u: Uint8Array) => b64(u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => unb64(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));

export async function encryptFile(file: Blob): Promise<{ blob: Blob; fragment: string }> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: FILE_MAGIC }, key, await file.arrayBuffer());
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const fragment = `e2e=${b64url(raw)}${file.type ? `&t=${encodeURIComponent(file.type)}` : ""}`;
  return { blob: new Blob([FILE_MAGIC, iv, ct], { type: "application/octet-stream" }), fragment };
}

/** The key part of an encrypted file's link, if it is one. */
export function fileKeyOf(url: string | undefined) {
  const hash = url?.split("#")[1];
  if (!hash) return null;
  const p = new URLSearchParams(hash);
  const key = p.get("e2e");
  return key ? { key, type: p.get("t") ?? "" } : null;
}

export async function decryptFile(data: Blob, k: { key: string; type: string }): Promise<Blob> {
  const buf = new Uint8Array(await data.arrayBuffer());
  if (buf.length < FILE_MAGIC.length + 12 || FILE_MAGIC.some((b, i) => buf[i] !== b)) throw new Error("not an encrypted Racky file");
  const key = await crypto.subtle.importKey("raw", unb64url(k.key), "AES-GCM", false, ["decrypt"]);
  const iv = buf.slice(FILE_MAGIC.length, FILE_MAGIC.length + 12);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: FILE_MAGIC }, key, buf.slice(FILE_MAGIC.length + 12));
  return new Blob([pt], { type: k.type || "application/octet-stream" });
}

// ---------- Changing the passphrase ----------
interface CipherText { title: string; content: string }
export interface NotebookCipher {
  encryption: Encryption;
  notes: (CipherText & { id: string; version: number })[];
  revisions: (CipherText & { noteId: string; version: number })[];
}

/** Is this the passphrase of the notebook as it is now? (Doesn't unlock anything.) */
export async function checkPassphrase(e: Encryption, pass: string) {
  try {
    return (await decryptWith(await derive(pass, unb64(e.salt), e.iter), e.check)) === CHECK;
  } catch {
    return false;
  }
}

/**
 * Everything in the notebook re-encrypted with a key from the new passphrase (new salt and check too).
 * Needs the current key (the notebook unlocked here). The server swaps it all in at once (POST .../rekey).
 */
export async function rekey(nbId: string, current: NotebookCipher, newPass: string) {
  const oldKey = keys.get(nbId);
  if (!oldKey) throw new Error("Unlock this notebook first.");
  if ((await decryptWith(oldKey, current.encryption.check).catch(() => "")) !== CHECK) throw new Error("The key on this device doesn't match this notebook any more. Lock it and unlock it again.");
  const { encryption, key } = await newEncryption(newPass);
  const again = async (s: string) => (isCipher(s) ? encryptWith(key, nbId, await decryptWith(oldKey, s)) : s);
  const redo = async <T extends CipherText>(t: T): Promise<T> => ({ ...t, title: await again(t.title), content: t.content === "" ? "" : await again(t.content) });
  return {
    key,
    body: {
      previousCheck: current.encryption.check,
      encryption,
      notes: await Promise.all(current.notes.map(redo)),
      revisions: await Promise.all(current.revisions.map(redo)),
    },
  };
}

/** True if this device remembers the notebook's key (so a new key should be remembered too). */
export const remembersKey = (nbId: string) => localStorage.getItem(STORE + nbId) !== null;

/**
 * After the passphrase changed elsewhere, a key this device still holds no longer opens the notebook: forget it,
 * so the notebook asks for the new passphrase instead of showing scrambled text.
 */
const checked = new Map<string, string>();
async function dropStaleKey(nbId: string, e: Encryption) {
  const key = keys.get(nbId);
  if (!key || checked.get(nbId) === e.check) return;
  checked.set(nbId, e.check);
  const ok = await decryptWith(key, e.check).then((t) => t === CHECK, () => false);
  if (!ok) lock(nbId);
}
