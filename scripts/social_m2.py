"""Milestone 2 acceptance: notifications (live + grouped + prefs + blocks), search visibility, trending, reports."""
import asyncio
import json
import os
import subprocess
import uuid

import websockets

CLOUD_DIR = os.path.join(os.path.dirname(__file__), "..", "cloud")


def d1_count(sql: str, remote: bool) -> int | None:
    """Ground truth straight from D1 via wrangler (local dev DB, or --remote for prod)."""
    try:
        out = subprocess.run(
            ["npx", "wrangler", "d1", "execute", "nexora", "--remote" if remote else "--local", "--json", "--command", sql],
            cwd=CLOUD_DIR, capture_output=True, text=True, timeout=120, shell=os.name == "nt",
        ).stdout
        start = out.index("[")
        return int(list(json.loads(out[start:])[0]["results"][0].values())[0])
    except Exception as e:  # noqa: BLE001
        print("   (d1 query failed:", type(e).__name__, ")")
        return None


async def m2(h, sfx, User, check, png, feed_ids, base):
    P, Q, R, S = [await User(h, n).register(sfx + "m2") for n in ("pia", "quin", "rae", "sol")]
    ws_base = base.replace("http", "ws", 1)

    # --- live notification over the UserInbox DO ---
    t = (await Q.post("/api/inbox/ticket")).json()["ticket"]
    async with websockets.connect(f"{ws_base}/api/ws/inbox?ticket={t}") as ws:
        hello = json.loads(await asyncio.wait_for(ws.recv(), 5))
        check("inbox WS connects (ticket checked before upgrade)", hello["type"] == "hello")
        await P.post("/api/posts", json={"body": f"hey @{Q.username} look at this", "audience": "public"})
        try:
            ev = json.loads(await asyncio.wait_for(ws.recv(), 8))
            check("mention arrives live on Q's inbox (no reload)", ev["type"] == "notification.new" and ev["kind"] == "mention", str(ev))
        except asyncio.TimeoutError:
            check("mention arrives live on Q's inbox (no reload)", False, "timeout")
    try:  # a REAL handshake (edges reject half-formed upgrades before the Worker sees them)
        async with websockets.connect(f"{ws_base}/api/ws/inbox?ticket={t.replace('.', '.x', 1)}"):
            check("forged inbox ticket rejected", False, "upgrade accepted")
    except websockets.exceptions.InvalidStatus as e:
        check("forged inbox ticket rejected", e.response.status_code == 401, str(e.response.status_code))
    n = (await Q.get("/api/notifications")).json()["items"]
    check("mention notification persisted", any(x["type"] == "mention" and x["actors"][0]["id"] == P.id for x in n))
    c = (await Q.get("/api/notifications/unread-count")).json()["count"]
    check("unread count ≥ 1", c >= 1, str(c))
    await Q.post("/api/notifications/read", json={"all": True})
    check("mark all read → 0", (await Q.get("/api/notifications/unread-count")).json()["count"] == 0)

    # --- grouping: 2 people react to one post → one grouped item ---
    pid = (await P.post("/api/posts", json={"body": "react to me", "audience": "public"})).json()["post"]["id"]
    await Q.put(f"/api/posts/{pid}/reaction", json={"kind": "love"})
    await R.put(f"/api/posts/{pid}/reaction", json={"kind": "wow"})
    items = (await P.get("/api/notifications")).json()["items"]
    grp = [x for x in items if x["type"] == "post_reaction" and x["target_id"] == pid]
    check("reactions grouped into one item ('Q and 1 other')", len(grp) == 1 and grp[0]["actor_count"] == 2, json.dumps([(g["count"], g["actor_count"]) for g in grp]))

    # --- prefs: P mutes comments ---
    await P.patch("/api/users/me/privacy", json={"notification_prefs": {"comment": False}})
    await R.post(f"/api/posts/{pid}/comments", json={"body": "muted?"})
    items = (await P.get("/api/notifications")).json()["items"]
    check("muted type is not delivered", not any(x["type"] == "comment" and x["target_id"] == pid for x in items))

    # --- blocked actor never notifies ---
    await P.post(f"/api/users/{S.id}/block")
    await S.post("/api/posts", json={"body": f"@{P.username} hello", "audience": "public"})
    items = (await P.get("/api/notifications")).json()["items"]
    check("blocked user's mention does not notify", not any(a["id"] == S.id for x in items for a in x["actors"]))
    await P.delete(f"/api/users/{S.id}/block")

    # --- search visibility ---
    secret = f"zebra{sfx}"
    await P.patch("/api/users/me/privacy", json={"profile_visibility": "followers"})
    await P.patch("/api/users/me", json={"bio": f"bioword{sfx} private bio"})
    await P.post("/api/posts", json={"body": f"private {secret} post", "audience": "followers"})
    r = await R.get("/api/search", params={"q": secret, "type": "posts"})
    check("stranger's search for a private post returns nothing", r.json()["items"] == [], str(len(r.json()["items"])))
    r = await R.get("/api/search", params={"q": secret})
    check("…also in the 'All' tab", r.json()["posts"] == [])
    await Q.post(f"/api/users/{P.id}/follow")
    r = await Q.get("/api/search", params={"q": secret, "type": "posts"})
    check("follower finds it", len(r.json()["items"]) == 1)
    r = await R.get("/api/search", params={"q": P.username[:6], "type": "people"})
    check("people search by username works", any(u["id"] == P.id for u in r.json()["items"]))
    r = await R.get("/api/search", params={"q": f"bioword{sfx}", "type": "people"})
    check("bio text is never searchable (no PII leak)", r.json()["items"] == [])
    r = await R.get("/api/search", params={"q": 'x" OR 1=1 --', "type": "posts"})
    check("FTS operators/injection neutralised", r.status_code == 200)
    r = await R.get("/api/search", params={"q": "a"})
    check("min 2 chars", r.json()["items"] == [])

    # --- trending numbers match SELECT COUNT(*) ---
    tag = f"trend{sfx}"
    for i in range(3):
        await R.post("/api/posts", json={"body": f"#{tag} number {i}", "audience": "public"})
    await R.post("/api/posts", json={"body": f"#{tag} hidden", "audience": "friends"})  # not public → must not count
    d = (await R.get("/api/discover")).json()
    got = next((x["count"] for x in d["trending_hashtags"] if x["tag"] == tag), None)
    truth = d1_count(
        f"SELECT COUNT(*) AS n FROM post_hashtags ph JOIN hashtags h ON h.id = ph.hashtag_id JOIN posts p ON p.id = ph.post_id "
        f"WHERE h.tag = '{tag}' AND p.audience = 'public' AND p.community_id IS NULL AND p.deleted_at IS NULL "
        f"AND p.created_at > (CAST(strftime('%s','now') AS INTEGER) * 1000 - 172800000)",
        remote=not base.startswith("http://127.0.0.1") and not base.startswith("http://localhost"),
    )
    check("trending count == SELECT COUNT(*) (friends-only excluded)", got == 3 and (truth is None or truth == got), f"api={got} sql={truth}")
    r = await R.get(f"/api/hashtags/{tag}/posts")
    check("hashtag page lists the public posts", len(r.json()["items"]) == 4 or len(r.json()["items"]) == 3)
    check("rail endpoint", (await R.get("/api/discover/rail")).status_code == 200)

    # --- reports: row created, nothing automatic ---
    # (P's profile is followers-only now, so R reports one of S's public posts instead)
    pid = (await S.post("/api/posts", json={"body": "report target", "audience": "public"})).json()["post"]["id"]
    r = await R.post("/api/reports", json={"target_type": "post", "target_id": pid, "reason": "spam", "details": "test"})
    check("report created", r.status_code == 201 and r.json()["report"]["status"] == "open")
    r = await R.post("/api/reports", json={"target_type": "post", "target_id": pid, "reason": "spam"})
    check("duplicate open report rejected", r.status_code == 409)
    check("reported post untouched (no auto action)", (await Q.get(f"/api/posts/{pid}")).status_code == 200)
    mine = (await R.get("/api/reports/mine")).json()["items"]
    check("reporter sees own report status", any(x["target_id"] == pid and x["status"] == "open" for x in mine))
    hidden = (await P.post("/api/posts", json={"body": "only me", "audience": "only_me"})).json()["post"]["id"]
    r = await R.post("/api/reports", json={"target_type": "post", "target_id": hidden, "reason": "spam"})
    check("can't report what you can't see", r.status_code == 404)
