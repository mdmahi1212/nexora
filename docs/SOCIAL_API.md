# NEXORA Social API (Cloudflare Worker, Hono)

All routes need `Authorization: Bearer <access JWT>` except `GET /api/media/:id` with a signed URL (`?v=&e=&s=`) and the WebSocket upgrades (60 s ticket). Bodies are validated with Zod. Lists take `?cursor=&limit=` (≤ 50) and return `{ items, nextCursor }`. Every read goes through the visibility predicates in `cloud/src/social/visibility.ts`.

| Area | Endpoints |
|---|---|
| Profiles | `GET /api/users/:username` · `PATCH /api/users/me` · `GET/PATCH /api/users/me/privacy` · `GET /api/users/me/blocked` · `GET /api/users/suggested` · `GET /api/users/:id/{followers,following,friends,posts,photos}` |
| Graph | `POST/DELETE /api/users/:id/follow` · `GET /api/follow-requests` · `POST /api/follow-requests/:userId/{accept,reject}` · `GET/POST /api/friend-requests` · `POST /api/friend-requests/:id/{accept,reject,cancel}` · `DELETE /api/friends/:id` · `POST/DELETE /api/users/:id/block` |
| Media | `POST /api/media` (multipart: file, thumb, kind, width, height) · `GET /api/media/:id` · `DELETE /api/media/:id` |
| Posts | `POST /api/posts` (body, audience, media_ids ≤10, link_url, location_text, community_id, post_type, poll) · `GET/PATCH/DELETE /api/posts/:id` · `POST /api/posts/:id/share` · `POST/DELETE /api/posts/:id/hide` |
| Feed | `GET /api/feed?tab=for_you\|following\|latest` |
| Comments | `GET/POST /api/posts/:id/comments` · `PATCH/DELETE /api/comments/:id` |
| Reactions | `PUT/DELETE /api/{posts,comments}/:id/reaction` `{kind: like\|love\|haha\|wow\|sad\|angry}` |
| Saved | `PUT/DELETE /api/saved/:type/:id` `{collection_id?}` · `GET /api/saved?collection=` · `GET/POST /api/collections` · `GET/PATCH/DELETE /api/collections/:id` |
| Discovery | `GET /api/search?q=&type=all\|people\|posts\|hashtags\|communities` · `GET /api/hashtags/:tag/posts` · `GET /api/discover` · `GET /api/discover/rail` |
| Notifications | `GET /api/notifications` (grouped) · `GET /api/notifications/unread-count` · `POST /api/notifications/read` `{ids}\|{all:true}` · `POST /api/inbox/ticket` → `GET /api/ws/inbox?ticket=` |
| Moderation | `POST /api/reports` · `GET /api/reports/mine` |
| Communities | `POST/GET /api/communities` · `GET/PATCH/DELETE /api/communities/:id` · `POST …/:id/{join,leave,transfer}` · `GET …/:id/join-requests` · `POST …/:id/join-requests/:rid/{approve,deny}` · `POST …/:id/invites` · `GET /api/invites/:token` · `POST /api/invites/:token/accept` · `GET …/:id/posts` · `POST …/:id/posts/:pid/{pin,unpin,lock,unlock,remove}` · `GET …/:id/members` · `PATCH …/:id/members/:uid` · `POST …/:id/members/:uid/{suspend,unsuspend,ban,unban}` · `GET …/:id/reports` · `POST …/:id/reports/:rid/{reviewing,actioned,dismissed}` · `GET/POST …/:id/channels` · `DELETE …/:id/channels/:chid` · `POST …/:id/channels/:chid/open` · `GET …/:id/files` |
| Stories | `POST /api/stories` · `GET /api/stories/tray` · `GET /api/stories/user/:id` · `POST /api/stories/:id/view` · `GET /api/stories/:id/viewers` (owner only) · `POST /api/stories/:id/reply` · `DELETE /api/stories/:id` |
| Videos | `POST /api/videos` (503 without R2) · `GET /api/videos/feed` · `POST /api/videos/:id/view` · `DELETE /api/videos/:id` |
| Events | `POST/GET /api/events?list=upcoming\|popular\|mine\|communities` · `GET/PATCH/DELETE /api/events/:id` · `PUT /api/events/:id/rsvp` · `POST /api/events/:id/invite` · `GET /api/events/:id/attendees?status=` · `GET /api/events/:id/ics` |
| Marketplace | `POST/GET /api/marketplace/listings` (q, category, condition, availability, min, max, sort) · `GET/PATCH/DELETE /api/marketplace/listings/:id` · `POST /api/marketplace/listings/:id/message` |
| Polls | `PUT /api/polls/:id/vote` `{option_ids}` · `GET /api/polls/:id/results` |

Rate limits (per user, 429 + `Retry-After`): posts/stories/events/listings 30/h · comments 120/h · reactions 600/h · follows 200/day · friend requests 50/day · reports 30/day · uploads 100/day. Auth: 50 sign-ups/h per IP; failed logins 10 per account+IP and 100 per IP per 15 min.

Cron (hourly, `0 * * * *`): deletes stories 7 days after they expire, purges media of posts deleted more than 30 days ago and orphan uploads, and sends event reminders 24 h and 1 h before the start (at most once each).
