import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export type DB = Database.Database;

/**
 * Ordered schema migrations. Never edit a released migration; append a new one.
 */
const MIGRATIONS: string[] = [
  /* 1: initial schema */ `
  CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
  INSERT INTO counters VALUES ('change_seq', 0);

  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT,
    display_name TEXT,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_seen_at TEXT
  );

  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'write',   -- 'read' | 'write'
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  );

  CREATE TABLE notebooks (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'private', -- private | shared | public
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    seq INTEGER NOT NULL
  );
  CREATE INDEX notebooks_seq ON notebooks(seq);

  CREATE TABLE notebook_members (
    notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'viewer', -- viewer | editor
    PRIMARY KEY (notebook_id, user_id)
  );

  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    notebook_id TEXT NOT NULL REFERENCES notebooks(id),
    author_id TEXT NOT NULL REFERENCES users(id),
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'note',      -- note | memo | guide
    visibility TEXT NOT NULL DEFAULT 'inherit', -- inherit | private | public
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT REFERENCES users(id),
    deleted_at TEXT,
    seq INTEGER NOT NULL,
    UNIQUE (notebook_id, slug)
  );
  CREATE INDEX notes_notebook ON notes(notebook_id, deleted_at, pinned DESC, updated_at DESC);
  CREATE INDEX notes_seq ON notes(seq);

  CREATE TABLE note_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    edited_by TEXT REFERENCES users(id),
    source TEXT NOT NULL DEFAULT 'api', -- api | web | sync | mcp | restore | import
    conflict INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE (note_id, version)
  );

  CREATE TABLE note_tags (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    PRIMARY KEY (note_id, tag)
  );
  CREATE INDEX note_tags_tag ON note_tags(tag);

  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
    owner_id TEXT NOT NULL REFERENCES users(id),
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX attachments_note ON attachments(note_id);

  CREATE VIRTUAL TABLE notes_fts USING fts5(
    title, content, content='notes', content_rowid='rowid', tokenize='porter unicode61'
  );
  CREATE TRIGGER notes_ai AFTER INSERT ON notes BEGIN
    INSERT INTO notes_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
  END;
  CREATE TRIGGER notes_ad AFTER DELETE ON notes BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
  END;
  CREATE TRIGGER notes_au AFTER UPDATE OF title, content ON notes BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
    INSERT INTO notes_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
  END;
  `,
  /* 2: browser sessions for the built-in password sign-in */ `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  `,
  /* 3: repo doc sources (GitHub / Forgejo) */ `
  CREATE TABLE sources (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,              -- github | forgejo
    base_url TEXT NOT NULL,          -- https://github.com or https://git.sgiu.net
    repo TEXT NOT NULL,              -- owner/name
    ref TEXT,                        -- branch/tag; null = default branch
    paths TEXT NOT NULL,             -- JSON array of globs
    token TEXT,
    interval_hours REAL NOT NULL DEFAULT 6,
    last_sync_at TEXT,
    last_status TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE source_files (
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    sha TEXT NOT NULL,
    note_id TEXT,
    attachment_id TEXT,
    PRIMARY KEY (source_id, path)
  );
  `,
  /* 4: Raccboard connection + note <-> card links */ `
  CREATE TABLE raccboard_accounts (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    base_url TEXT NOT NULL,
    token TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE raccboard_links (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    card_id TEXT NOT NULL,
    board_id TEXT,
    card_title TEXT NOT NULL DEFAULT '',
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (note_id, card_id)
  );
  `,
  /* 5: Racky accounts (passwords, disabled, linked Tinyauth name) + sharing single notes */ `
  ALTER TABLE users ADD COLUMN password_hash TEXT;
  ALTER TABLE users ADD COLUMN disabled_at TEXT;
  ALTER TABLE users ADD COLUMN proxy_username TEXT;
  CREATE UNIQUE INDEX users_proxy_username ON users(proxy_username COLLATE NOCASE) WHERE proxy_username IS NOT NULL;
  ALTER TABLE notebook_members ADD COLUMN created_at TEXT;
  CREATE INDEX notebook_members_user ON notebook_members(user_id);
  CREATE TABLE note_shares (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'viewer', -- viewer | editor
    created_at TEXT NOT NULL,
    PRIMARY KEY (note_id, user_id)
  );
  CREATE INDEX note_shares_user ON note_shares(user_id);
  `,
  // 6: knowledge base links between notes ([[wiki links]] and internal note links)
  `
  CREATE TABLE note_links (
    from_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    to_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    PRIMARY KEY (from_id, to_id)
  );
  CREATE INDEX note_links_to ON note_links(to_id);
  CREATE TABLE note_link_titles (
    from_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    title TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (from_id, title)
  );
  `,
  // 7: settings an admin can change in the app, and OneNote import
  `
  CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE onenote_accounts (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    account TEXT,
    access_token TEXT,
    refresh_token TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  -- what was imported from where, so importing again updates instead of duplicating
  CREATE TABLE onenote_items (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,      -- notebook | page | resource
    remote_id TEXT NOT NULL,
    local_id TEXT NOT NULL,
    modified TEXT,
    PRIMARY KEY (user_id, kind, remote_id)
  );
  `,
  // 8: nested pages (a note can sit under another note in the same notebook)
  `
  ALTER TABLE notes ADD COLUMN parent_id TEXT REFERENCES notes(id) ON DELETE SET NULL;
  ALTER TABLE notes ADD COLUMN position REAL;
  CREATE INDEX notes_parent ON notes(parent_id);
  `,
  // 9: saved searches, and per-person preferences (e.g. which notebook holds daily notes)
  `
  CREATE TABLE saved_searches (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    query TEXT NOT NULL,
    position REAL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX saved_searches_user ON saved_searches(user_id);
  CREATE TABLE user_prefs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  `,
  // 10: comments on notes (threaded one level), @mentions and an inbox of notifications
  `
  CREATE TABLE note_comments (
    id TEXT PRIMARY KEY,
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES note_comments(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    quote TEXT,                -- the bit of the note it is about, if any
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT,
    resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE INDEX note_comments_note ON note_comments(note_id, created_at);
  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,        -- mention | comment | reply
    note_id TEXT REFERENCES notes(id) ON DELETE CASCADE,
    comment_id TEXT REFERENCES note_comments(id) ON DELETE CASCADE,
    actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    excerpt TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX notifications_user ON notifications(user_id, created_at);
  `,
  // 11: text found in attachments (PDF, Office, text files; OCR for pictures), searchable
  `
  CREATE TABLE attachment_text (
    attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
    status TEXT NOT NULL,       -- pending | done | none | error
    method TEXT,                -- text | pdf | office | ocr
    chars INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE attachment_fts USING fts5(attachment_id UNINDEXED, filename, body, tokenize = 'unicode61 remove_diacritics 2');
  `,
  // 12: doc sites: how a public notebook looks as a site, its own domain, and frozen versions
  `
  CREATE TABLE notebook_sites (
    notebook_id TEXT PRIMARY KEY REFERENCES notebooks(id) ON DELETE CASCADE,
    title TEXT,
    logo TEXT,
    theme TEXT,
    domain TEXT UNIQUE COLLATE NOCASE,
    home_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
    footer TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE site_versions (
    id TEXT PRIMARY KEY,
    notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    label TEXT NOT NULL COLLATE NOCASE,
    notes TEXT NOT NULL DEFAULT '',
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE (notebook_id, label)
  );
  CREATE TABLE site_version_pages (
    version_id TEXT NOT NULL REFERENCES site_versions(id) ON DELETE CASCADE,
    note_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    parent_id TEXT,
    position REAL,
    pinned INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (version_id, note_id)
  );
  `,
  // 13: database views: property types per notebook, values parsed from each note's front matter, saved views
  `
  CREATE TABLE notebook_props (
    notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    type TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    position REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (notebook_id, key)
  );
  CREATE TABLE note_props (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL
  );
  CREATE INDEX note_props_note ON note_props(note_id);
  CREATE INDEX note_props_kv ON note_props(key, value);
  CREATE TABLE notebook_views (
    id TEXT PRIMARY KEY,
    notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    layout TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    position REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX notebook_views_nb ON notebook_views(notebook_id);
  `,
  // 14: trust: an audit log, view-only links that can expire, and a "commenter" role.
  // People who were viewers could comment until now, so they become commenters; "viewer" is now read-only.
  `
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor_id TEXT,
    actor_name TEXT,
    via TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    notebook_id TEXT,
    summary TEXT,
    ip TEXT,
    count INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX audit_at ON audit_log(at);
  CREATE INDEX audit_nb ON audit_log(notebook_id, at);
  CREATE INDEX audit_actor ON audit_log(actor_id, at);
  CREATE TABLE share_links (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    notebook_id TEXT REFERENCES notebooks(id) ON DELETE CASCADE,
    note_id TEXT REFERENCES notes(id) ON DELETE CASCADE,
    label TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT,
    last_used_at TEXT,
    uses INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX share_links_nb ON share_links(notebook_id);
  CREATE INDEX share_links_note ON share_links(note_id);
  UPDATE notebook_members SET role = 'commenter' WHERE role = 'viewer';
  UPDATE note_shares SET role = 'commenter' WHERE role = 'viewer';
  `,
  // 15: end-to-end encrypted notebooks. The server keeps only what a browser needs to check a passphrase
  // (salt, iterations, and a known text encrypted with the key); notes arrive and stay encrypted.
  `
  ALTER TABLE notebooks ADD COLUMN encryption TEXT;
  `,
  // 16: capture hooks: inbound email addresses (secret URLs) and Telegram / Discord bots.
  `
  CREATE TABLE capture_hooks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    token_hash TEXT UNIQUE,
    notebook_id TEXT REFERENCES notebooks(id) ON DELETE SET NULL,
    config TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    uses INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
  );
  CREATE INDEX capture_hooks_user ON capture_hooks(user_id);
  `,
  // 17: /ask is now the Ask page, so a notebook that used "ask" as its address moves to "ask-notebook".
  `
  UPDATE notebooks SET slug = 'ask-notebook' WHERE slug = 'ask' AND NOT EXISTS (SELECT 1 FROM notebooks WHERE slug = 'ask-notebook');
  `,
  // 18: live editing keeps each note's shared editing state (a Yjs document), so editors that reconnect merge cleanly.
  `
  CREATE TABLE note_live (
    note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
    state BLOB NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // 19: repo sources can build a doc site (landing page, sections), and accounts can be watched for new repos.
  `
  ALTER TABLE sources ADD COLUMN site INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE source_watches (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,              -- github | forgejo
    base_url TEXT NOT NULL,
    account TEXT NOT NULL,           -- user or organization name
    token TEXT,
    visibility TEXT NOT NULL DEFAULT 'private',
    seen TEXT NOT NULL DEFAULT '[]', -- JSON: repos already handled (owner/name), so deleted ones stay gone
    interval_hours REAL NOT NULL DEFAULT 6,
    last_check_at TEXT,
    last_status TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX source_watches_owner ON source_watches(owner_id);
  UPDATE notebooks SET slug = 'sites-notebook' WHERE slug = 'sites' AND NOT EXISTS (SELECT 1 FROM notebooks WHERE slug = 'sites-notebook');
  `,
  // 20: where each person keeps a notebook in their sidebar (Notebooks or Guides) and which ones they pinned to the top.
  `
  CREATE TABLE notebook_sidebar (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    section TEXT,                    -- notebooks | guides; null = automatic (repo docs go to guides)
    pinned INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, notebook_id)
  );
  `,
  // 21: history and trash housekeeping. A revision can absorb quick follow-up edits (started_at = its first edit).
  // note_tombstones tell devices that a note left a notebook they can read: it was purged from the trash, or
  // moved into a notebook they can't read. Sync sends these ids as "gone".
  `
  ALTER TABLE note_revisions ADD COLUMN started_at TEXT;
  CREATE TABLE note_tombstones (
    note_id TEXT NOT NULL,
    notebook_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (note_id, notebook_id)
  );
  CREATE INDEX note_tombstones_seq ON note_tombstones(seq);
  CREATE INDEX notes_trash ON notes(deleted_at) WHERE deleted_at IS NOT NULL;
  `,
  // 22: notes whose address was chosen (by an agent, an import or by hand) keep it when their title changes.
  `
  ALTER TABLE notes ADD COLUMN slug_fixed INTEGER NOT NULL DEFAULT 0;
  UPDATE notes SET slug_fixed = 1 WHERE id IN (SELECT note_id FROM note_revisions WHERE source IN ('mcp', 'import'));
  `,
];

export function openDb(dbPath: string): DB {
  if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.pragma("synchronous = NORMAL");
  migrate(db);
  return db;
}

export function migrate(db: DB) {
  const current = db.pragma("user_version", { simple: true }) as number;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]!);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}

export function nextSeq(db: DB): number {
  const row = db
    .prepare("UPDATE counters SET value = value + 1 WHERE name = 'change_seq' RETURNING value")
    .get() as { value: number };
  return row.value;
}

/** Consistent online backup (safe while the server is running). */
export async function backupDb(db: DB, dest: string) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await db.backup(dest);
}
