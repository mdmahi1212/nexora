"""Social expansion acceptance tests — real HTTP against a running Worker (wrangler dev or prod).

Usage: python scripts/social-test.py [base_url] [--only m1|m2|m3]
Every check is a real API call; no mocks. Exits non-zero on failure.
"""
import asyncio
import json
import struct
import sys
import time
import uuid
import zlib

import httpx
import websockets

args = [a for a in sys.argv[1:] if not a.startswith("--")]
BASE = (args[0] if args else "http://127.0.0.1:8787").rstrip("/")
ONLY = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--only=")), None)
results: list[bool] = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))


def png(w=4, h=3, rgb=(108, 99, 255)) -> bytes:
    """A real, valid PNG (so the Worker's magic-byte check is exercised honestly)."""
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


class User:
    def __init__(self, h: httpx.AsyncClient, name: str):
        self.h, self.name = h, name

    async def register(self, sfx):
        self.username = f"{self.name}_{sfx}"
        r = await self.h.post("/api/auth/register", json={"username": self.username, "password": "correct-horse-1", "display_name": self.name.title()})
        assert r.status_code == 201, r.text
        d = r.json()
        self.id, self.token = d["user"]["id"], d["access_token"]
        return self

    @property
    def hd(self):
        return {"Authorization": f"Bearer {self.token}"}

    async def get(self, path, **kw):
        return await self.h.get(path, headers=self.hd, **kw)

    async def post(self, path, **kw):
        return await self.h.post(path, headers=self.hd, **kw)

    async def put(self, path, **kw):
        return await self.h.put(path, headers=self.hd, **kw)

    async def patch(self, path, **kw):
        return await self.h.patch(path, headers=self.hd, **kw)

    async def delete(self, path, **kw):
        return await self.h.delete(path, headers=self.hd, **kw)

    async def upload(self, data=None, mime="image/png", name="p.png", w=4, h=3):
        data = data if data is not None else png(w, h)
        return await self.post("/api/media", files={"file": (name, data, mime), "thumb": ("t.png", data, mime)}, data={"kind": "image", "width": str(w), "height": str(h)})


async def feed_ids(u: User, tab: str, limit=15, max_pages=20):
    ids, cursor = [], None
    for _ in range(max_pages):
        r = await u.get("/api/feed", params={"tab": tab, "limit": limit, **({"cursor": cursor} if cursor else {})})
        d = r.json()
        ids += [p["id"] for p in d["items"]]
        cursor = d["nextCursor"]
        if not cursor:
            break
    return ids


async def m1(h: httpx.AsyncClient, sfx: str):
    A, B, C = [await User(h, n).register(sfx) for n in ("ana", "ben", "cy")]

    # --- media upload: validation + storage ---
    r = await A.upload(b"<html><script>alert(1)</script>", mime="image/png")
    check("upload: HTML posing as PNG rejected", r.status_code == 415, str(r.status_code))
    r = await A.upload(b"\x89PNG" + b"0" * 1_600_000)
    check("upload: oversize rejected", r.status_code == 413, str(r.status_code))
    r = await A.post("/api/media", files={"file": ("../../evil.png", png(), "image/png")}, data={"kind": "image", "width": "4", "height": "3"})
    check("upload: path-style filename rejected", r.status_code == 400, str(r.status_code))
    media = []
    for i in range(3):
        r = await A.upload(png(4 + i, 3))
        media.append(r.json()["media"]["id"])
    check("upload: 3 real images stored", len(media) == 3 and r.status_code == 201, r.json()["media"]["storage"])

    # --- graph: B follows A, C does not ---
    r = await B.post(f"/api/users/{A.id}/follow")
    check("B follows A (instant, who_can_follow=everyone)", r.json().get("status") == "active", r.text)

    # --- Followers-only post with 3 images ---
    r = await A.post("/api/posts", json={"body": "Followers only #nexora @" + B.username, "audience": "followers", "media_ids": media})
    check("A creates followers-only post with 3 images", r.status_code == 201 and len(r.json()["post"]["media"]) == 3, str(r.status_code))
    pid = r.json()["post"]["id"]
    img_url = r.json()["post"]["media"][0]["url"]

    check("B (follower) sees post in Following feed", pid in await feed_ids(B, "following"))
    check("B sees it in For you", pid in await feed_ids(B, "for_you"))
    r = await C.get(f"/api/posts/{pid}")
    check("C (non-follower) gets 404 on the post", r.status_code == 404, str(r.status_code))
    check("C does not see it in Latest", pid not in await feed_ids(C, "latest"))
    check("C does not see it in For you", pid not in await feed_ids(C, "for_you"))

    # --- media delivery ---
    r = await h.get(img_url)
    check("signed media URL streams without auth header", r.status_code == 200 and r.content[:4] == b"\x89PNG", r.headers.get("content-type"))
    r = await h.get(img_url.replace("&s=", "&s=x"))
    check("tampered signature rejected", r.status_code == 403, str(r.status_code))
    r = await C.get(f"/api/media/{media[0]}")
    check("C fetching the media with a token gets 404 (visibility)", r.status_code == 404, str(r.status_code))
    r = await B.get(f"/api/media/{media[0]}")
    check("B fetching the media with a token gets 200", r.status_code == 200)
    check("no raw storage keys in post JSON", "r2_key" not in json.dumps((await B.get(f"/api/posts/{pid}")).json()))

    # --- reactions + comments persist ---
    r = await B.put(f"/api/posts/{pid}/reaction", json={"kind": "love"})
    check("B reacts love", r.json().get("reaction") == "love" and r.json()["total"] == 1)
    r = await B.put(f"/api/posts/{pid}/reaction", json={"kind": "haha"})
    check("changing reaction keeps a single reaction", r.json()["total"] == 1 and r.json()["reaction"] == "haha")
    r = await C.put(f"/api/posts/{pid}/reaction", json={"kind": "like"})
    check("C cannot react to a post it can't see", r.status_code == 404)
    r = await B.post(f"/api/posts/{pid}/comments", json={"body": "nice @" + A.username})
    cid = r.json()["comment"]["id"]
    check("B comments", r.status_code == 201)
    r = await A.post(f"/api/posts/{pid}/comments", json={"body": "thanks", "parent_id": cid})
    rid = r.json()["comment"]["id"]
    check("A replies (1 level)", r.status_code == 201)
    r = await B.post(f"/api/posts/{pid}/comments", json={"body": "nested", "parent_id": rid})
    check("reply to a reply rejected (max depth 1)", r.status_code == 400 and r.json()["error"] == "max_reply_depth")
    p = (await B.get(f"/api/posts/{pid}")).json()["post"]
    check("counts persist (1 reaction, 2 comments)", p["counts"]["reactions"] == 1 and p["counts"]["comments"] == 2, str(p["counts"]))
    check("viewer state returned", p["viewer"]["reaction"] == "haha")
    r = await B.get(f"/api/posts/{pid}/comments")
    items = r.json()["items"]
    check("comment thread with reply", len(items) == 1 and len(items[0]["replies"]) == 1)
    await B.delete(f"/api/posts/{pid}/reaction")
    p = (await A.get(f"/api/posts/{pid}")).json()["post"]
    check("unreact → counter back to 0", p["counts"]["reactions"] == 0)

    # --- author-only edit/delete ---
    r = await A.post("/api/posts", json={"body": "public one", "audience": "public"})
    pub = r.json()["post"]["id"]
    r = await B.patch(f"/api/posts/{pub}", json={"body": "hacked"})
    check("non-author edit → 403", r.status_code == 403, str(r.status_code))
    r = await B.delete(f"/api/posts/{pub}")
    check("non-author delete → 403", r.status_code == 403, str(r.status_code))
    r = await A.patch(f"/api/posts/{pub}", json={"body": "edited"})
    check("author edit sets edited_at", r.status_code == 200 and r.json()["post"]["edited_at"])
    r = await C.delete(f"/api/comments/{cid}")
    check("stranger cannot delete a comment", r.status_code in (403, 404))
    r = await A.delete(f"/api/comments/{cid}")
    check("post author can delete any comment on their post", r.status_code == 200)

    # --- share + save + hide ---
    r = await B.post(f"/api/posts/{pub}/share", json={"body": "look"})
    check("share creates a post", r.status_code == 201 and r.json()["post"]["shared"]["id"] == pub)
    r = await C.post(f"/api/posts/{pid}/share", json={})
    check("sharing an invisible post rejected", r.status_code == 404)
    r = await B.put(f"/api/saved/post/{pid}")
    check("B saves a post", r.status_code == 200)
    r = await B.post(f"/api/posts/{pub}/hide")
    check("B hides a post", r.status_code == 200 and pub not in await feed_ids(B, "latest"))

    # --- privacy: private profile ---
    await A.patch("/api/users/me/privacy", json={"profile_visibility": "followers", "who_can_comment": "friends"})
    r = await C.get(f"/api/users/{A.username}")
    check("private profile: stranger sees header only", r.status_code == 200 and r.json()["private"] and r.json()["counts"] is None)
    r = await C.get(f"/api/users/{A.id}/posts")
    check("private profile: stranger sees no posts", r.json()["items"] == [], str(len(r.json()["items"])))
    r = await B.get(f"/api/users/{A.username}")
    check("follower sees full profile", not r.json()["private"] and r.json()["counts"]["followers"] == 1)
    r = await B.post(f"/api/posts/{pub}/comments", json={"body": "hi"})
    check("who_can_comment=friends blocks a follower", r.status_code == 403, r.text[:60])

    # --- friends ---
    r = await B.post("/api/friend-requests", json={"user_id": A.id})
    frid = r.json()["id"]
    r = await A.post(f"/api/friend-requests/{frid}/accept")
    r = await B.get(f"/api/users/{A.username}")
    check("friend request accepted → friends", r.json()["relationship"]["friends"])
    r = await B.post(f"/api/posts/{pub}/comments", json={"body": "now we're friends"})
    check("friend can comment now", r.status_code == 201)

    # --- DM before the block ---
    r = await B.post("/api/conversations", json={"kind": "DIRECT", "user_id": A.id})
    conv = r.json()["conversation"]["id"]
    r = await B.post(f"/api/conversations/{conv}/messages", json={"id": str(uuid.uuid4()), "content": "hi", "client_timestamp": 1})
    check("DM works before block", r.status_code == 201)

    # --- block ---
    await A.post(f"/api/users/{B.id}/block")
    r = await B.get(f"/api/users/{A.username}")
    check("blocked: B gets 404 on A's profile", r.status_code == 404)
    r = await B.get(f"/api/posts/{pid}")
    check("blocked: B gets 404 on A's post", r.status_code == 404)
    check("blocked: A's posts gone from B's feed", pid not in await feed_ids(B, "latest"))
    r = await B.post(f"/api/conversations/{conv}/messages", json={"id": str(uuid.uuid4()), "content": "still there?", "client_timestamp": 1})
    check("blocked: B can't send in the existing DM", r.status_code == 403)
    r = await B.get(f"/api/conversations/{conv}/messages")
    check("blocked: B can't read the DM", r.status_code == 403)
    r = await B.post("/api/conversations", json={"kind": "DIRECT", "user_id": A.id})
    check("blocked: B can't open a new DM", r.status_code == 404)
    r = await B.post(f"/api/users/{A.id}/follow")
    check("blocked: B can't follow", r.status_code == 404)
    r = await B.get(f"/api/users/{A.username}/followers".replace(A.username, A.id))
    check("blocked: B can't list A's followers", r.status_code == 404)
    r = await A.get(f"/api/users/{B.username}")
    check("block removed follows + friendship both ways", not r.json()["relationship"]["following"] and not r.json()["relationship"]["friends"])
    r = await B.get("/api/saved")
    it = next(x for x in r.json()["items"] if x["target_id"] == pid)
    check("saved item now 'unavailable' without content", it["unavailable"] and it["item"] is None)
    r = await B.get("/api/users/search", params={"q": A.username})
    check("blocked user hidden from people search", r.json()["users"] == [])
    await A.delete(f"/api/users/{B.id}/block")

    # --- pagination: no duplicates, no gaps ---
    made = []
    for i in range(17):
        r = await C.post("/api/posts", json={"body": f"page test {i}", "audience": "public"})
        made.append(r.json()["post"]["id"])
    for tab in ("latest", "for_you"):
        ids = await feed_ids(C, tab, limit=4)
        dup = len(ids) - len(set(ids))
        missing = [m for m in made if m not in ids]
        check(f"{tab}: paged in 4s → no duplicates, no gaps", dup == 0 and not missing, f"{len(ids)} ids, {dup} dup, {len(missing)} missing")
    r = await C.get("/api/feed", params={"tab": "for_you", "limit": 3})
    check("For you items carry 'why' explanations", all("why" in p for p in r.json()["items"]))

    # --- suggestions ---
    r = await C.get("/api/users/suggested")
    check("suggested users endpoint", r.status_code == 200 and isinstance(r.json()["items"], list))
    return A, B, C, pid


async def main():
    sfx = uuid.uuid4().hex[:6]
    async with httpx.AsyncClient(base_url=BASE, timeout=30) as h:
        if ONLY in (None, "m1"):
            await m1(h, sfx)
        if ONLY in (None, "m2"):
            from social_m2 import m2  # noqa: E402  (added in Milestone 2)

            await m2(h, sfx, User, check, png, feed_ids, BASE)
        if ONLY in (None, "m3"):
            from social_m3 import m3  # noqa: E402

            await m3(h, sfx, User, check, png, feed_ids)
        if ONLY in (None, "m45"):
            from social_m45 import m45  # noqa: E402

            await m45(h, sfx, User, check, png, feed_ids, BASE)
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.path.insert(0, __import__("os").path.dirname(__file__))
    sys.exit(asyncio.run(main()))
