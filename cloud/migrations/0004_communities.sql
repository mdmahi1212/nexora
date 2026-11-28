-- Communities upgrade (expansion Milestone 3). Extends base-build tables; rollback notes in docs/DATABASE.md.
ALTER TABLE communities ADD COLUMN cover_media_id TEXT;
ALTER TABLE communities ADD COLUMN rules TEXT NOT NULL DEFAULT '[]';
ALTER TABLE communities ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private'));
ALTER TABLE communities ADD COLUMN join_policy TEXT NOT NULL DEFAULT 'open' CHECK (join_policy IN ('open','request','invite'));
ALTER TABLE communities ADD COLUMN members_can_invite INTEGER NOT NULL DEFAULT 1;

ALTER TABLE community_members ADD COLUMN suspended_until INTEGER;

ALTER TABLE channels ADD COLUMN kind TEXT NOT NULL DEFAULT 'general';
ALTER TABLE channels ADD COLUMN mods_only_post INTEGER NOT NULL DEFAULT 0;

ALTER TABLE posts ADD COLUMN post_type TEXT;
ALTER TABLE posts ADD COLUMN pinned_at INTEGER;
ALTER TABLE posts ADD COLUMN locked_at INTEGER;

CREATE TABLE community_join_requests (
  id TEXT PRIMARY KEY,
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied')),
  created_at INTEGER NOT NULL,
  UNIQUE (community_id, user_id)
);

CREATE TABLE community_invites (
  token_hash TEXT PRIMARY KEY,
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  max_uses INTEGER NOT NULL,
  uses INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE community_bans (
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  banned_by TEXT NOT NULL REFERENCES users(id),
  reason TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (community_id, user_id)
);

CREATE VIRTUAL TABLE communities_fts USING fts5(name, description, content='communities', content_rowid='rowid');
CREATE TRIGGER communities_fts_ai AFTER INSERT ON communities BEGIN
  INSERT INTO communities_fts(rowid, name, description) VALUES (new.rowid, new.name, new.description);
END;
CREATE TRIGGER communities_fts_ad AFTER DELETE ON communities BEGIN
  INSERT INTO communities_fts(communities_fts, rowid, name, description) VALUES ('delete', old.rowid, old.name, old.description);
END;
CREATE TRIGGER communities_fts_au AFTER UPDATE OF name, description ON communities BEGIN
  INSERT INTO communities_fts(communities_fts, rowid, name, description) VALUES ('delete', old.rowid, old.name, old.description);
  INSERT INTO communities_fts(rowid, name, description) VALUES (new.rowid, new.name, new.description);
END;
