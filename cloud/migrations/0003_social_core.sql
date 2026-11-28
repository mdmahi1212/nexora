-- NEXORA social core (expansion Milestones 1–2). Rollback notes: docs/DATABASE.md

ALTER TABLE users ADD COLUMN avatar_media_id TEXT;
ALTER TABLE users ADD COLUMN cover_media_id TEXT;
ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN website TEXT;
ALTER TABLE users ADD COLUMN interests TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';

CREATE TABLE privacy_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  profile_visibility TEXT NOT NULL DEFAULT 'everyone' CHECK (profile_visibility IN ('everyone','followers','friends','nobody')),
  who_can_follow TEXT NOT NULL DEFAULT 'everyone' CHECK (who_can_follow IN ('everyone','followers','friends','nobody')),
  who_can_message TEXT NOT NULL DEFAULT 'everyone' CHECK (who_can_message IN ('everyone','followers','friends','nobody')),
  who_can_comment TEXT NOT NULL DEFAULT 'everyone' CHECK (who_can_comment IN ('everyone','followers','friends','nobody')),
  default_post_audience TEXT NOT NULL DEFAULT 'public',
  who_can_friend_request TEXT NOT NULL DEFAULT 'everyone' CHECK (who_can_friend_request IN ('everyone','followers','friends','nobody')),
  notification_prefs TEXT NOT NULL DEFAULT '{}'
);

-- One media table for every content type. storage = 'r2' (r2_key) or 'd1' (bytes in media_blobs).
CREATE TABLE media (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage TEXT NOT NULL DEFAULT 'd1' CHECK (storage IN ('r2','d1')),
  r2_key TEXT UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('image','video')),
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  duration_ms INTEGER,
  thumb_key TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX idx_media_owner ON media(owner_id, created_at DESC);

-- D1 fallback storage while R2 is not enabled. Values are capped below D1's 2 MB limit by the Worker.
CREATE TABLE media_blobs (
  media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  variant TEXT NOT NULL CHECK (variant IN ('full','thumb')),
  data BLOB NOT NULL,
  PRIMARY KEY (media_id, variant)
);

CREATE TABLE follows (
  follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
CREATE INDEX idx_follows_followee ON follows(followee_id, status);

CREATE TABLE friend_requests (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','cancelled')),
  created_at INTEGER NOT NULL,
  UNIQUE (from_id, to_id)
);
CREATE INDEX idx_friend_requests_to ON friend_requests(to_id, status);

CREATE TABLE friendships (
  user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_a, user_b),
  CHECK (user_a < user_b)
);
CREATE INDEX idx_friendships_b ON friendships(user_b);

CREATE TABLE close_friends (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (owner_id, friend_id)
);

CREATE TABLE audience_lists (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL
);
CREATE TABLE audience_list_members (
  list_id TEXT NOT NULL REFERENCES audience_lists(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (list_id, user_id)
);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  community_id TEXT REFERENCES communities(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'text',
  body TEXT NOT NULL DEFAULT '',
  link_url TEXT,
  location_text TEXT,
  audience TEXT NOT NULL DEFAULT 'public' CHECK (audience IN ('public','followers','friends','close_friends','custom','only_me')),
  audience_list_id TEXT REFERENCES audience_lists(id) ON DELETE SET NULL,
  shared_post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
  poll_id TEXT,
  event_id TEXT,
  reaction_count INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  share_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX idx_posts_author ON posts(author_id, created_at DESC);
CREATE INDEX idx_posts_community ON posts(community_id, created_at DESC);
CREATE INDEX idx_posts_created ON posts(created_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE post_media (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL REFERENCES media(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (post_id, position)
);
CREATE INDEX idx_post_media_media ON post_media(media_id);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX idx_comments_target ON comments(target_type, target_id, created_at);

CREATE TABLE reactions (
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('like','love','haha','wow','sad','angry')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (target_type, target_id, user_id)
);
CREATE INDEX idx_reactions_user ON reactions(user_id);

CREATE TABLE hashtags (id TEXT PRIMARY KEY, tag TEXT NOT NULL UNIQUE COLLATE NOCASE);
CREATE TABLE post_hashtags (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  hashtag_id TEXT NOT NULL REFERENCES hashtags(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, hashtag_id)
);
CREATE INDEX idx_post_hashtags_tag ON post_hashtags(hashtag_id);

CREATE TABLE mentions (
  source_type TEXT NOT NULL CHECK (source_type IN ('post','comment')),
  source_id TEXT NOT NULL,
  mentioned_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (source_type, source_id, mentioned_user_id)
);

CREATE TABLE hidden_posts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, post_id)
);

CREATE TABLE collections (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 1,
  cover_media_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE saved_items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  collection_id TEXT REFERENCES collections(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, target_type, target_id)
);
CREATE INDEX idx_saved_user ON saved_items(user_id, collection_id, created_at DESC);

ALTER TABLE notifications ADD COLUMN actor_id TEXT;
ALTER TABLE notifications ADD COLUMN target_type TEXT;
ALTER TABLE notifications ADD COLUMN target_id TEXT;
ALTER TABLE notifications ADD COLUMN group_key TEXT;
ALTER TABLE notifications ADD COLUMN read_at INTEGER;
CREATE INDEX idx_notifications_user ON notifications(user_id, read_at, created_at DESC);
CREATE INDEX idx_notifications_group ON notifications(user_id, group_key);

CREATE TABLE content_reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','actioned','dismissed')),
  community_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_reports_open_unique ON content_reports(reporter_id, target_type, target_id) WHERE status IN ('open','reviewing');
CREATE INDEX idx_reports_status ON content_reports(status, target_type);

CREATE TABLE moderation_actions (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES users(id),
  scope TEXT NOT NULL CHECK (scope IN ('community','platform')),
  community_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);

-- Full-text search (FTS5, external content, kept in sync by triggers)
CREATE VIRTUAL TABLE posts_fts USING fts5(body, content='posts', content_rowid='rowid');
CREATE TRIGGER posts_fts_ai AFTER INSERT ON posts BEGIN
  INSERT INTO posts_fts(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER posts_fts_ad AFTER DELETE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
END;
CREATE TRIGGER posts_fts_au AFTER UPDATE OF body ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
  INSERT INTO posts_fts(rowid, body) VALUES (new.rowid, new.body);
END;

CREATE VIRTUAL TABLE users_fts USING fts5(username, display_name, bio, content='users', content_rowid='rowid');
INSERT INTO users_fts(rowid, username, display_name, bio) SELECT rowid, username, display_name, bio FROM users;
CREATE TRIGGER users_fts_ai AFTER INSERT ON users BEGIN
  INSERT INTO users_fts(rowid, username, display_name, bio) VALUES (new.rowid, new.username, new.display_name, new.bio);
END;
CREATE TRIGGER users_fts_ad AFTER DELETE ON users BEGIN
  INSERT INTO users_fts(users_fts, rowid, username, display_name, bio) VALUES ('delete', old.rowid, old.username, old.display_name, old.bio);
END;
CREATE TRIGGER users_fts_au AFTER UPDATE OF username, display_name, bio ON users BEGIN
  INSERT INTO users_fts(users_fts, rowid, username, display_name, bio) VALUES ('delete', old.rowid, old.username, old.display_name, old.bio);
  INSERT INTO users_fts(rowid, username, display_name, bio) VALUES (new.rowid, new.username, new.display_name, new.bio);
END;
