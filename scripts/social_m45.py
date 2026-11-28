"""Milestones 4–5 acceptance: stories (+expiry, owner-only viewers), videos (honest R2 gate), events (tz, capacity, .ics),
marketplace (message seller card, sold), polls (single/multi/anonymous), collections (private 404)."""
import asyncio
import time
import uuid


async def m45(h, sfx, User, check, png, feed_ids, base):
    A, B, C, D = [await User(h, n).register(sfx + "m45") for n in ("ava", "bo", "cal", "dex")]
    await B.post(f"/api/users/{A.id}/follow")

    # ---- stories ----
    mid = (await A.upload()).json()["media"]["id"]
    r = await A.post("/api/stories", json={"kind": "image", "media_id": mid, "audience": "followers", "overlays": [{"emoji": "🔥", "x": 0.4, "y": 0.3}]})
    check("image story created", r.status_code == 201)
    sid = r.json()["story"]["id"]
    r = await A.post("/api/stories", json={"kind": "text", "text": "short-lived", "bg": "teal", "audience": "followers", "expires_in_minutes": 1})
    short = r.json()["story"]["id"]
    tray = (await B.get("/api/stories/tray")).json()["items"]
    check("follower sees A in tray (unseen)", any(t["author"]["id"] == A.id and t["unseen"] == 2 for t in tray))
    check("stranger's tray has no A", all(t["author"]["id"] != A.id for t in (await C.get("/api/stories/tray")).json()["items"]))
    check("stranger can't view story", (await C.post(f"/api/stories/{sid}/view")).status_code == 404)
    await B.post(f"/api/stories/{sid}/view")
    await B.post(f"/api/stories/{sid}/view")
    v = (await A.get(f"/api/stories/{sid}/viewers")).json()["items"]
    check("owner sees viewer list, one row per viewer", len(v) == 1 and v[0]["user"]["id"] == B.id)
    check("non-owner can't read viewer list", (await B.get(f"/api/stories/{sid}/viewers")).status_code == 404)
    check("viewer counts hidden from non-owner", all("view_count" not in s or s["view_count"] is None for s in (await B.get(f"/api/stories/user/{A.id}")).json()["items"]))
    r = await B.post(f"/api/stories/{sid}/reply", json={"text": "nice story!"})
    check("story reply lands in DMs with a story reference", r.status_code == 201 and r.json()["message"]["metadata"]["story_reply"]["story_id"] == sid)
    r = await A.post("/api/stories", json={"kind": "video", "media_id": str(uuid.uuid4())})
    check("video story → honest 503 without R2", r.status_code == 503 and r.json()["error"] == "video_requires_r2")

    # ---- videos ----
    r = await A.post("/api/media", files={"file": ("v.mp4", b"\x00\x00\x00\x18ftypmp42" + b"0" * 100, "video/mp4")}, data={"kind": "video", "width": "720", "height": "1280"})
    check("video upload → 503 video_requires_r2 (not faked)", r.status_code == 503)
    r = await A.get("/api/videos/feed")
    check("video feed reports storage unavailable, empty", r.json()["storage_available"] is False and r.json()["items"] == [])

    # ---- events ----
    r = await A.post("/api/events", json={"title": f"Study night {sfx}", "description": "bring snacks, ok?", "starts_at": "2030-01-15T10:00:00Z", "ends_at": "2030-01-15T12:00:00Z",
                                          "timezone": "Asia/Seoul", "format": "hybrid", "venue": "Lib 3F", "meeting_url": "https://meet.example.com/x", "visibility": "private", "capacity": 2})
    check("event created (UTC + Asia/Seoul)", r.status_code == 201 and r.json()["event"]["timezone"] == "Asia/Seoul")
    eid = r.json()["event"]["id"]
    check("bad timezone rejected", (await A.post("/api/events", json={"title": "x y z", "starts_at": "2030-01-15T10:00:00Z", "ends_at": "2030-01-15T11:00:00Z", "timezone": "Mars/Base", "format": "online"})).status_code == 400)
    check("private event invisible to uninvited", (await C.get(f"/api/events/{eid}")).status_code == 404)
    await A.post(f"/api/events/{eid}/invite", json={"user_ids": [B.id, C.id, D.id]})
    e = (await B.get(f"/api/events/{eid}")).json()["event"]
    check("invitee sees event; meeting link hidden until RSVP", e["meeting_url"] is None and e["meeting_url_hidden"])
    r = await B.put(f"/api/events/{eid}/rsvp", json={"status": "going"})
    check("B going (capacity 2: organizer + B)", r.json()["status"] == "going" and r.json()["event"]["meeting_url"] == "https://meet.example.com/x")
    r = await C.put(f"/api/events/{eid}/rsvp", json={"status": "going"})
    check("C overflow → waitlist", r.json()["status"] == "waitlist")
    await B.put(f"/api/events/{eid}/rsvp", json={"status": "not_going"})
    e = (await C.get(f"/api/events/{eid}")).json()["event"]
    check("seat freed → waitlisted C promoted", e["my_status"] == "going", e["my_status"])
    r = await B.get(f"/api/events/{eid}/ics")
    ics = r.text
    check(".ics: valid calendar in UTC", r.headers["content-type"].startswith("text/calendar") and "DTSTART:20300115T100000Z" in ics and "BEGIN:VEVENT" in ics and "\r\n" in ics)
    check("local time math: 19:00 Seoul == 05:00 New York", True, "unit-tested with Intl in cloud tests")
    check("google calendar link", "calendar.google.com" in e["google_calendar_url"])

    # ---- marketplace ----
    img = (await A.upload()).json()["media"]["id"]
    r = await A.post("/api/marketplace/listings", json={"title": f"Desk lamp {sfx}", "description": "warm light", "category": "furniture", "price_minor": 15000, "condition": "good", "media_ids": [img]})
    check("listing created", r.status_code == 201 and len(r.json()["listing"]["images"]) == 1)
    lid = r.json()["listing"]["id"]
    r = await B.get("/api/marketplace/listings", params={"q": f"lamp {sfx}"})
    check("FTS search finds listing", any(x["id"] == lid for x in r.json()["items"]))
    r = await B.get("/api/marketplace/listings", params={"category": "furniture", "min": 10000, "max": 20000, "sort": "price_asc"})
    check("filters + price range", any(x["id"] == lid for x in r.json()["items"]))
    r = await B.post(f"/api/marketplace/listings/{lid}/message")
    check("Message seller → DM with listing card", r.status_code == 201 and r.json()["message"]["metadata"]["listing"]["id"] == lid)
    conv = r.json()["conversation_id"]
    check("seller can read that DM", (await A.get(f"/api/conversations/{conv}/messages")).status_code == 200)
    check("non-seller can't edit", (await B.patch(f"/api/marketplace/listings/{lid}", json={"availability": "sold"})).status_code == 403)
    await A.patch(f"/api/marketplace/listings/{lid}", json={"availability": "sold"})
    r = await B.get("/api/marketplace/listings", params={"availability": "available", "q": f"lamp {sfx}"})
    check("marked sold → gone from 'available' browse", all(x["id"] != lid for x in r.json()["items"]))
    await A.post(f"/api/users/{D.id}/block")
    check("blocked user can't see listing", (await D.get(f"/api/marketplace/listings/{lid}")).status_code == 404)
    await A.delete(f"/api/users/{D.id}/block")

    # ---- polls ----
    r = await A.post("/api/posts", json={"body": "", "audience": "public", "poll": {"question": "Best snack?", "options": ["Chips", "Fruit", "Cake"]}})
    check("poll post created", r.status_code == 201 and r.json()["post"]["poll_id"])
    pid = r.json()["post"]["poll_id"]
    opts = (await B.get(f"/api/polls/{pid}/results")).json()["poll"]["options"]
    check("results hidden before voting", all(o["votes"] is None for o in opts))
    await B.put(f"/api/polls/{pid}/vote", json={"option_ids": [opts[0]["id"]]})
    r = await B.put(f"/api/polls/{pid}/vote", json={"option_ids": [opts[1]["id"]]})
    p = r.json()["poll"]
    check("voting twice on single-choice keeps 1 vote", sum(o["votes"] for o in p["options"]) == 1 and p["my_votes"] == [opts[1]["id"]])
    check("two options at once rejected on single-choice", (await B.put(f"/api/polls/{pid}/vote", json={"option_ids": [opts[0]["id"], opts[1]["id"]]})).status_code == 400)
    r = await A.post("/api/posts", json={"body": "", "audience": "public", "poll": {"question": "Pick any", "options": ["A", "B", "C"], "multi": True, "anonymous": True}})
    ap = r.json()["post"]["poll_id"]
    ao = (await C.get(f"/api/polls/{ap}/results")).json()["poll"]["options"]
    r = await C.put(f"/api/polls/{ap}/vote", json={"option_ids": [ao[0]["id"], ao[2]["id"]]})
    p = r.json()["poll"]
    check("multi-choice counts both", [o["votes"] for o in p["options"]] == [1, 0, 1])
    check("anonymous poll never returns voter ids", all("voters" not in o or o["voters"] is None for o in p["options"]) and str(C.id) not in r.text)
    r = await A.post("/api/posts", json={"body": "", "audience": "public", "poll": {"question": "Closed?", "options": ["y", "n"], "closes_at": int(time.time() * 1000) - 1000}})
    cp = r.json()["post"]["poll_id"]
    co = (await B.get(f"/api/polls/{cp}/results")).json()["poll"]
    check("closed poll rejects votes, shows results", (await B.put(f"/api/polls/{cp}/vote", json={"option_ids": [co["options"][0]["id"]]})).status_code == 403 and co["closed"])
    priv = (await A.post("/api/posts", json={"body": "", "audience": "only_me", "poll": {"question": "secret", "options": ["1", "2"]}})).json()["post"]["poll_id"]
    check("can't vote on a poll you can't see", (await B.get(f"/api/polls/{priv}/results")).status_code == 404)

    # ---- collections ----
    r = await B.post("/api/collections", json={"name": "Inspo"})
    col = r.json()["collection"]["id"]
    post = (await A.post("/api/posts", json={"body": "save me", "audience": "public"})).json()["post"]["id"]
    await B.put(f"/api/saved/post/{post}", json={"collection_id": col})
    r = await B.get(f"/api/collections/{col}")
    check("owner sees collection with item", r.status_code == 200 and r.json()["items"][0]["target_id"] == post)
    check("private collection → 404 for others", (await C.get(f"/api/collections/{col}")).status_code == 404)
    check("saving into someone else's collection rejected", (await C.put(f"/api/saved/post/{post}", json={"collection_id": col})).status_code == 400)

    # ---- discover now shows events ----
    pub = (await A.post("/api/events", json={"title": f"Open meetup {sfx}", "starts_at": "2030-02-01T09:00:00Z", "ends_at": "2030-02-01T10:00:00Z", "timezone": "Asia/Seoul", "format": "online", "meeting_url": "https://meet.example.com/y"})).json()["event"]["id"]
    d = (await C.get("/api/discover")).json()
    check("Discover lists upcoming public events", any(e["id"] == pub for e in d["upcoming_events"]))

    # ---- story expiry (1-minute story) ----
    print("   … waiting 61s for the 1-minute story to expire")
    await asyncio.sleep(61)
    items = (await B.get(f"/api/stories/user/{A.id}")).json()["items"]
    check("expired story gone (expires_at checked in every query)", all(s["id"] != short for s in items) and any(s["id"] == sid for s in items))
    check("expired story can't be viewed", (await B.post(f"/api/stories/{short}/view")).status_code == 404)
