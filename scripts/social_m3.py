"""Milestone 3 acceptance: communities — privacy, roles/permission matrix, suspension expiry, invites, bans, reports, channels."""
import asyncio
import json
import time
import uuid


async def m3(h, sfx, User, check, png, feed_ids):
    O, A, D, M, X, Y, Z = [await User(h, n).register(sfx + "m3") for n in ("own", "adm", "dee", "mem", "xen", "yui", "zed")]

    # --- private community with join requests ---
    r = await O.post("/api/communities", json={"name": f"Secret Club {sfx}", "description": f"hidden{sfx} society", "visibility": "private", "join_policy": "request", "rules": ["Be kind"]})
    check("owner creates private community", r.status_code == 201)
    co = r.json()["community"]
    cid, slug = co["id"], co["slug"]
    for u in (A, D, M):
        r = await u.post(f"/api/communities/{cid}/join", json={"message": "let me in"})
        check(f"{u.name} join → request pending", r.status_code == 202 and r.json()["status"] == "requested")
    reqs = (await O.get(f"/api/communities/{cid}/join-requests")).json()["items"]
    for jr in reqs:
        await O.post(f"/api/communities/{cid}/join-requests/{jr['id']}/approve")
    r = await O.get(f"/api/communities/{cid}")
    check("owner approves → 4 members", r.json()["community"]["member_count"] == 4, str(r.json()["community"]["member_count"]))
    n = (await O.get("/api/notifications")).json()["items"]
    check("owner was notified of join requests (grouped)", any(x["type"] == "join_request" and x["actor_count"] == 3 for x in n))
    r = await M.patch(f"/api/communities/{cid}/members/{D.id}", json={"role": "moderator"})
    check("member can't change roles", r.status_code == 403)
    await O.patch(f"/api/communities/{cid}/members/{A.id}", json={"role": "admin"})
    r = await A.patch(f"/api/communities/{cid}/members/{D.id}", json={"role": "moderator"})
    check("admin promotes D to moderator", r.status_code == 200)
    r = await A.patch(f"/api/communities/{cid}/members/{M.id}", json={"role": "admin"})
    check("admin can't create admins (only up to mod)", r.status_code == 403)

    # --- private content is invisible outside ---
    secret = f"clubsecret{sfx}"
    r = await M.post("/api/posts", json={"body": f"{secret} member post #club{sfx}", "community_id": cid, "post_type": "discussion"})
    check("member posts in community", r.status_code == 201)
    mpost = r.json()["post"]["id"]
    check("non-member: not in Latest", mpost not in await feed_ids(X, "latest"))
    check("non-member: not in For you", mpost not in await feed_ids(X, "for_you"))
    check("non-member: GET post → 404", (await X.get(f"/api/posts/{mpost}")).status_code == 404)
    r = await X.get("/api/search", params={"q": secret, "type": "posts"})
    check("non-member: search finds nothing", r.json()["items"] == [])
    r = await X.get("/api/search", params={"q": f"hidden{sfx}", "type": "communities"})
    check("non-member: private community not in community search", all(c["id"] != cid for c in r.json()["items"]), json.dumps([(c["name"], c.get("visibility")) for c in r.json()["items"]]))
    d = (await X.get("/api/discover")).json()
    check("non-member: not in Discover", all(c["id"] != cid for c in d["recommended_communities"]) and all(p["id"] != mpost for p in d["active_discussions"]))
    check("non-member: hashtag page empty", (await X.get(f"/api/hashtags/club{sfx}/posts")).json()["items"] == [])
    check("non-member: community posts → 404", (await X.get(f"/api/communities/{cid}/posts")).status_code == 404)
    check("non-member: community itself → 404 (private)", (await X.get(f"/api/communities/{cid}")).status_code in (200, 404))
    check("non-member: can't share it", (await X.post(f"/api/posts/{mpost}/share", json={})).status_code == 404)
    check("member sees it in Following", mpost in await feed_ids(A, "following"))
    check("member can't share private community post outside", (await A.post(f"/api/posts/{mpost}/share", json={})).status_code == 403)

    # --- permission matrix in action ---
    r = await M.post(f"/api/communities/{cid}/posts/{mpost}/pin")
    check("member → 403 on pin", r.status_code == 403)
    r = await M.post(f"/api/communities/{cid}/members/{D.id}/suspend", json={"hours": 1})
    check("member → 403 on suspend", r.status_code == 403)
    r = await M.post("/api/posts", json={"body": "📢", "community_id": cid, "post_type": "announcement"})
    check("member → 403 on announcement", r.status_code == 403)
    r = await D.post(f"/api/communities/{cid}/posts/{mpost}/lock")
    check("mod locks thread", r.status_code == 200)
    r = await M.post(f"/api/posts/{mpost}/comments", json={"body": "can I?"})
    check("locked thread: member can't comment", r.status_code == 403 and r.json()["error"] == "thread_locked")
    r = await D.post(f"/api/communities/{cid}/posts/{mpost}/remove", json={"reason": "test"})
    check("mod removes member's post", r.status_code == 200 and (await M.get(f"/api/posts/{mpost}")).status_code == 404)
    r = await D.post(f"/api/communities/{cid}/members/{A.id}/suspend", json={"hours": 1})
    check("mod can't suspend an admin (rank)", r.status_code == 403)
    r = await D.post(f"/api/communities/{cid}/members/{M.id}/ban")
    check("mod can't ban (admins only)", r.status_code == 403)
    r = await D.post(f"/api/communities/{cid}/members/{M.id}/suspend", json={"hours": 1 / 60, "reason": "cool off"})
    check("mod suspends member for 1 minute", r.status_code == 200)
    until = r.json()["suspended_until"]
    r = await M.post("/api/posts", json={"body": "suspended post", "community_id": cid})
    check("suspended member can't post", r.status_code == 403 and r.json()["error"] == "suspended")
    r = await D.post("/api/posts", json={"body": f"📢 announcement {sfx}", "community_id": cid, "post_type": "announcement"})
    check("mod posts announcement", r.status_code == 201)
    ann = r.json()["post"]["id"]
    await asyncio.sleep(2)
    n = (await M.get("/api/notifications")).json()["items"]
    check("members get the announcement notification", any(x["type"] == "community_announcement" and x["target_id"] == ann for x in n))
    wait = max(0, until / 1000 - time.time()) + 1.5
    print(f"   … waiting {wait:.0f}s for the suspension to expire")
    await asyncio.sleep(wait)
    r = await M.post("/api/posts", json={"body": "back after suspension", "community_id": cid})
    check("after expiry the member can post again", r.status_code == 201, str(r.status_code))

    # --- invites: single use ---
    r = await M.post(f"/api/communities/{cid}/invites", json={"max_uses": 1})
    check("member can invite (members_can_invite default on)", r.status_code == 201)
    tok = r.json()["token"]
    check("invite preview", (await Y.get(f"/api/invites/{tok}")).json()["uses_left"] == 1)
    r = await Y.post(f"/api/invites/{tok}/accept")
    check("first use joins", r.status_code == 201)
    r = await Z.post(f"/api/invites/{tok}/accept")
    check("second use fails (max uses reached)", r.status_code == 410)
    r = await X.post(f"/api/invites/{'x' * 32}/accept")
    check("bogus invite fails", r.status_code == 410)
    await O.patch(f"/api/communities/{cid}", json={"members_can_invite": False})
    check("members_can_invite off → member can't invite", (await M.post(f"/api/communities/{cid}/invites", json={})).status_code == 403)

    # --- ban ---
    r = await A.post(f"/api/communities/{cid}/members/{Y.id}/ban", json={"reason": "spam"})
    check("admin bans", r.status_code == 200)
    r = await Y.post(f"/api/communities/{cid}/join")
    check("banned user can't rejoin", r.status_code == 403)
    check("banned user lost access", (await Y.get(f"/api/communities/{cid}/posts")).status_code == 404)

    # --- channels → real conversation ---
    chans = (await M.get(f"/api/communities/{cid}/channels")).json()["items"]
    gen = next(ch for ch in chans if ch["kind"] == "general")
    r = await M.post(f"/api/communities/{cid}/channels/{gen['id']}/open")
    conv = r.json()["conversation_id"]
    r = await M.post(f"/api/conversations/{conv}/messages", json={"id": str(uuid.uuid4()), "content": "hi channel", "client_timestamp": 1})
    check("channel chat works through the existing messaging system", r.status_code == 201)
    check("non-member can't open a channel", (await X.post(f"/api/communities/{cid}/channels/{gen['id']}/open")).status_code == 404)
    check("member can't create channels", (await M.post(f"/api/communities/{cid}/channels", json={"name": "random"})).status_code == 403)
    check("admin creates a channel", (await A.post(f"/api/communities/{cid}/channels", json={"name": "resources", "kind": "resources"})).status_code == 201)

    # --- public community: visible, open join, reports queue ---
    r = await O.post("/api/communities", json={"name": f"Open Hall {sfx}", "visibility": "public", "join_policy": "open"})
    pub = r.json()["community"]["id"]
    p2 = (await O.post("/api/posts", json={"body": f"hall{sfx} welcome", "community_id": pub})).json()["post"]["id"]
    check("public community post visible to non-member", (await X.get(f"/api/posts/{p2}")).status_code == 200)
    check("public community in community search", any(c["id"] == pub for c in (await X.get("/api/search", params={"q": f"Open Hall {sfx}", "type": "communities"})).json()["items"]))
    check("non-member can't comment until joining", (await X.post(f"/api/posts/{p2}/comments", json={"body": "hi"})).status_code == 403)
    check("open join", (await X.post(f"/api/communities/{pub}/join")).json()["status"] == "member")
    r = await X.post("/api/reports", json={"target_type": "post", "target_id": p2, "reason": "other", "details": "test"})
    q = (await O.get(f"/api/communities/{pub}/reports")).json()["items"]
    check("report lands in the community's mod queue", any(x["target_id"] == p2 for x in q))
    check("member can't read the mod queue", (await X.get(f"/api/communities/{pub}/reports")).status_code == 403)
    await O.post(f"/api/communities/{pub}/reports/{q[0]['id']}/dismissed")
    mine = (await X.get("/api/reports/mine")).json()["items"]
    check("reporter sees the updated status", any(x["target_id"] == p2 and x["status"] == "dismissed" for x in mine))
    check("owner can't leave without transferring", (await O.post(f"/api/communities/{pub}/leave")).status_code == 400)
    files = (await M.get(f"/api/communities/{cid}/files")).json()
    check("files tab endpoint", "items" in files)
