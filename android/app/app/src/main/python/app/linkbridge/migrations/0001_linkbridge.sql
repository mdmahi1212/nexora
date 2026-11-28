-- LinkBridge's own tables (separate SQLite file data/linkbridge/linkbridge.db; NEXORA's tables are untouched)
CREATE TABLE IF NOT EXISTS lb_trusted_peers (
  device_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  pub_b64 TEXT NOT NULL,
  cert_sha256 TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'trusted',      -- trusted | blocked
  auto_accept INTEGER NOT NULL DEFAULT 0,
  last_host TEXT, last_port INTEGER,
  added_at INTEGER NOT NULL,
  last_seen INTEGER
);
CREATE TABLE IF NOT EXISTS lb_conversations (
  id TEXT PRIMARY KEY,
  title TEXT,
  members TEXT NOT NULL,                       -- JSON list of device ids (excluding nobody: includes self)
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lb_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  body TEXT NOT NULL,
  attachment TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lb_messages_conv ON lb_messages(conversation_id, created_at);
CREATE VIRTUAL TABLE IF NOT EXISTS lb_messages_fts USING fts5(body, content='lb_messages', content_rowid='rowid');
CREATE TRIGGER IF NOT EXISTS lb_messages_ai AFTER INSERT ON lb_messages BEGIN
  INSERT INTO lb_messages_fts(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TABLE IF NOT EXISTS lb_deliveries (
  message_id TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  status TEXT NOT NULL,                        -- queued | sent | delivered | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, peer_id)
);
CREATE TABLE IF NOT EXISTS lb_transfers (
  id TEXT PRIMARY KEY,
  direction TEXT NOT NULL,                     -- out | in
  peer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  rel_path TEXT,
  batch_id TEXT,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  chunk_size INTEGER NOT NULL,
  chunks INTEGER NOT NULL,
  src_path TEXT,
  dest_path TEXT,
  state TEXT NOT NULL,                         -- offered|queued|active|paused|completed|failed|cancelled|rejected
  error TEXT,
  retries INTEGER NOT NULL DEFAULT 0,
  bytes_done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lb_transfer_chunks (
  transfer_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  PRIMARY KEY (transfer_id, idx)
);
CREATE TABLE IF NOT EXISTS lb_sync_folders (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  remote_folder_id TEXT,
  mode TEXT NOT NULL,                          -- two-way | send-only
  paused INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'idle',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lb_sync_index (
  folder_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime REAL NOT NULL,
  sha256 TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  vv TEXT NOT NULL,                            -- JSON version vector {device_id: counter}
  PRIMARY KEY (folder_id, rel_path)
);
CREATE TABLE IF NOT EXISTS lb_sync_conflicts (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  conflict_path TEXT NOT NULL,
  from_device TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS lb_audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  peer_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}'
);
