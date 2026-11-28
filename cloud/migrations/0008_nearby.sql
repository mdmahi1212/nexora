-- People Near Me (cloud): opt-in, coarse (~1 km), short-lived presence. Nothing precise or long-lived is stored.
CREATE TABLE nearby_presence (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lat REAL NOT NULL,            -- rounded to 0.01° (~1.1 km)
  lng REAL NOT NULL,
  cell TEXT NOT NULL,           -- 0.1° grid cell "lat10:lng10" for neighbour lookups
  visibility TEXT NOT NULL DEFAULT 'everyone',   -- everyone | friends
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX nearby_presence_geo ON nearby_presence(lat, lng);
