# D1 migrations & rollback notes

Apply: `npx wrangler d1 migrations apply nexora --local|--remote`. Applied migrations are never edited. A fix is always a new file.

| File | Adds | Rollback (manual SQL, run in reverse order) |
|---|---|---|
| 0001_init.sql | users, refresh_tokens, conversations, members, messages (+received_at), receipts, reactions, attachments, devices, sync_cursors, rate_limits | `DROP TABLE` each (destroys all data) |
| 0002_base_p2.sql | stickers, communities, community_members, channels, blocked_users, notifications | `DROP TABLE` those 6 |
| 0003_social_core.sql | users + avatar/cover/bio/website/interests/verified/role; privacy_settings, media, media_blobs (D1 fallback storage), follows, friend_requests, friendships, close_friends, audience_lists(+members), posts, post_media, comments, reactions, hashtags, post_hashtags, mentions, hidden_posts, collections, saved_items, notifications + actor/target/group_key/read_at, content_reports, moderation_actions, posts_fts, users_fts (+triggers) | drop the triggers, FTS tables, then the new tables. `ALTER TABLE … DROP COLUMN` for the added columns (SQLite ≥ 3.35) |
| 0004_communities.sql | communities + cover/rules/visibility/join_policy/members_can_invite; community_members.suspended_until; channels.kind/mods_only_post; posts.post_type/pinned_at/locked_at; community_join_requests, community_invites, community_bans, communities_fts | drop the FTS table and triggers, the 3 new tables, then the added columns |
| 0005_social_rich.sql | stories, story_views, videos, video_views, events, event_attendees, event_invites, event_reminders_sent, marketplace_listings, listing_media, listings_fts, polls, poll_options, poll_votes | drop the triggers, then the tables (children first) |
| 0006_video_audience_list.sql | videos.audience_list_id | `ALTER TABLE videos DROP COLUMN audience_list_id` |

Design notes
* **Polymorphic shared tables:** `reactions`, `comments` and `saved_items` are keyed by `(target_type, target_id)`, and `media` is a single table referenced by posts, stories, videos, listings and covers.
* **Counters** (`reaction_count`, `comment_count`, `share_count`, `vote_count`, `member_count`) are recomputed with `COUNT(*)` inside the same D1 batch as the write, so they can't drift.
* **Uniqueness** prevents duplicates: reactions PK `(target_type, target_id, user_id)`, follows PK, saved PK, story_views PK, video_views PK `(video, viewer, day)`, poll_votes PK `(poll, option, user)`, one open report per reporter+target (partial unique index).
* **Indexes** follow the real queries: posts by author/community/created, follows by followee, comments by target, notifications by user/read/created, stories by author/expiry, events by start, listings by category/availability/created, saved by user/collection.
* **Media storage:** `media.storage = 'd1'` (bytes in `media_blobs`, ≤ 1.5 MB) or `'r2'`. The free D1 plan allows 500 MB per database.
