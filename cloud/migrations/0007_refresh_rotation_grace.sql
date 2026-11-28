-- Refresh-token rotation grace: remember WHEN a token was rotated (vs. revoked by logout), so a second
-- concurrent refresh with the same token (two tabs, StrictMode, reload mid-refresh) within 60 s isn't treated as theft.
ALTER TABLE refresh_tokens ADD COLUMN rotated_at INTEGER;
