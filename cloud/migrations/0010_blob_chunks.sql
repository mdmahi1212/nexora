-- Free media storage without R2: files and videos are stored in D1 in 1 MB chunks (D1 rows max ~2 MB).
CREATE TABLE blob_chunks (
  blob_id TEXT NOT NULL,       -- "att:<attachment id>" | "media:<media id>"
  idx INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (blob_id, idx)
);
