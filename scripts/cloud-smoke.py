"""End-to-end smoke test against a running Worker (wrangler dev or prod).

Usage:  python scripts/cloud-smoke.py [base_url]
Checks M1 (auth) + M3 (conversations, messages, realtime WS, membership 403s).
Uses only real HTTP/WebSocket calls. Exits non-zero on any failure.
"""
import asyncio
import json
import sys
import time
import uuid

import httpx
import websockets

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8787").rstrip("/")
WS_BASE = BASE.replace("http", "ws", 1)
results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))


async def main() -> int:
    suffix = uuid.uuid4().hex[:6]
    async with httpx.AsyncClient(base_url=BASE, timeout=20) as h:
        r = await h.get("/api/health")
        check("health", r.status_code == 200 and r.json().get("ok"), r.text[:80])

        accounts = {}
        for name in ("alice", "bob", "eve"):
            u = f"{name}_{suffix}"
            r = await h.post("/api/auth/register", json={"username": u, "password": "correct-horse-1", "display_name": name.title()})
            check(f"register {name}", r.status_code == 201, str(r.status_code))
            accounts[name] = r.json()

        r = await h.post("/api/auth/register", json={"username": f"alice_{suffix}", "password": "correct-horse-1"})
        check("duplicate username rejected", r.status_code == 409, str(r.status_code))

        r = await h.post("/api/auth/login", json={"username": f"alice_{suffix}", "password": "wrong-password"})
        check("bad password rejected", r.status_code == 401, str(r.status_code))
        r = await h.post("/api/auth/login", json={"username": f"alice_{suffix}", "password": "correct-horse-1"})
        check("login", r.status_code == 200 and "access_token" in r.json(), str(r.status_code))
        accounts["alice"] = r.json()

        def auth(n: str) -> dict:
            return {"Authorization": f"Bearer {accounts[n]['access_token']}"}

        r = await h.get("/api/auth/me", headers=auth("alice"))
        check("/auth/me", r.status_code == 200 and r.json()["user"]["username"] == f"alice_{suffix}", str(r.status_code))
        r = await h.get("/api/auth/me")
        check("protected route rejects without token", r.status_code == 401, str(r.status_code))
        r = await h.get("/api/conversations", headers={"Authorization": "Bearer not.a.jwt"})
        check("protected route rejects bad token", r.status_code == 401, str(r.status_code))

        old_refresh = accounts["bob"]["refresh_token"]
        r = await h.post("/api/auth/refresh", json={"refresh_token": old_refresh})
        check("refresh rotates", r.status_code == 200 and r.json()["refresh_token"] != old_refresh, str(r.status_code))
        accounts["bob"].update(r.json())
        r = await h.post("/api/auth/refresh", json={"refresh_token": old_refresh})
        check("old refresh token rejected after rotation", r.status_code == 401, str(r.status_code))

        # --- M3: conversations + messages ---
        r = await h.post("/api/conversations", headers=auth("alice"), json={"kind": "DIRECT", "user_id": accounts["bob"]["user"]["id"]})
        check("create direct conversation", r.status_code in (200, 201), str(r.status_code))
        cid = r.json()["conversation"]["id"]
        r2 = await h.post("/api/conversations", headers=auth("bob"), json={"kind": "DIRECT", "user_id": accounts["alice"]["user"]["id"]})
        check("direct conversation is reused", r2.json()["conversation"]["id"] == cid)

        r = await h.get(f"/api/conversations/{cid}/messages", headers=auth("eve"))
        check("non-member REST 403", r.status_code == 403, str(r.status_code))
        r = await h.post(f"/api/conversations/{cid}/ws-ticket", headers=auth("eve"))
        check("non-member WS ticket 403", r.status_code == 403, str(r.status_code))

        # Forge: eve uses her own (valid) ticket for her own room but tries alice/bob's room id.
        r = await h.post("/api/conversations", headers=auth("eve"), json={"kind": "DIRECT", "user_id": accounts["alice"]["user"]["id"]})
        eve_cid = r.json()["conversation"]["id"]
        t = (await h.post(f"/api/conversations/{eve_cid}/ws-ticket", headers=auth("eve"))).json()["ticket"]
        try:
            async with websockets.connect(f"{WS_BASE}/api/ws/{cid}?ticket={t}"):
                check("non-member WS upgrade rejected", False, "upgrade succeeded")
        except Exception as e:  # noqa: BLE001
            check("non-member WS upgrade rejected", True, type(e).__name__)

        async def ticket(n: str) -> str:
            return (await h.post(f"/api/conversations/{cid}/ws-ticket", headers=auth(n))).json()["ticket"]

        ws_a = await websockets.connect(f"{WS_BASE}/api/ws/{cid}?ticket={await ticket('alice')}")
        ws_b = await websockets.connect(f"{WS_BASE}/api/ws/{cid}?ticket={await ticket('bob')}")
        hello_a = json.loads(await ws_a.recv())
        hello_b = json.loads(await ws_b.recv())
        check("ws hello", hello_a["type"] == "hello" and hello_b["type"] == "hello")

        async def recv_type(ws, typ: str, timeout: float = 5):
            end = time.time() + timeout
            while time.time() < end:
                ev = json.loads(await asyncio.wait_for(ws.recv(), timeout=end - time.time()))
                if ev["type"] == typ:
                    return ev
            raise TimeoutError(typ)

        mid = str(uuid.uuid4())
        t0 = time.perf_counter()
        await ws_a.send(json.dumps({"type": "send", "message": {"id": mid, "content": "hi bob (ws)", "content_type": "TEXT", "client_timestamp": int(time.time() * 1000)}}))
        ack = await recv_type(ws_a, "ack")
        got = await recv_type(ws_b, "message")
        ms = (time.perf_counter() - t0) * 1000
        check("realtime WS message A->B", ack["id"] == mid and got["message"]["id"] == mid, f"{ms:.0f} ms")
        check("sender bound server-side", got["message"]["sender_id"] == accounts["alice"]["user"]["id"])

        # duplicate send over WS = no second row, no second broadcast
        await ws_a.send(json.dumps({"type": "send", "message": {"id": mid, "content": "hi bob (ws)", "content_type": "TEXT", "client_timestamp": 1}}))
        ack2 = await recv_type(ws_a, "ack")
        check("duplicate id is idempotent (WS)", ack2["duplicate"] is True)

        # REST send fans out over WS too
        mid2 = str(uuid.uuid4())
        r = await h.post(f"/api/conversations/{cid}/messages", headers=auth("bob"), json={"id": mid2, "content": "hi alice (rest)", "client_timestamp": int(time.time() * 1000)})
        check("REST send", r.status_code == 201, str(r.status_code))
        got = await recv_type(ws_a, "message")
        check("REST send fans out over WS", got["message"]["id"] == mid2)
        r = await h.post(f"/api/conversations/{cid}/messages", headers=auth("bob"), json={"id": mid2, "content": "x", "client_timestamp": 1})
        check("duplicate id is idempotent (REST)", r.status_code == 200 and r.json()["duplicate"] is True, str(r.status_code))

        # typing + read receipt
        await ws_b.send(json.dumps({"type": "typing", "typing": True}))
        ty = await recv_type(ws_a, "typing")
        check("typing indicator", ty["user_id"] == accounts["bob"]["user"]["id"])
        await ws_b.send(json.dumps({"type": "read", "message_id": mid, "status": "READ"}))
        rc = await recv_type(ws_a, "receipt")
        check("read receipt", rc["message_id"] == mid and rc["status"] == "READ")
        last_seq = rc["seq"]
        await ws_a.close()

        # missed events on reconnect
        mid3 = str(uuid.uuid4())
        await ws_b.send(json.dumps({"type": "send", "message": {"id": mid3, "content": "while you were away", "content_type": "TEXT", "client_timestamp": int(time.time() * 1000)}}))
        await recv_type(ws_b, "ack")
        await ws_b.close()
        ws_a = await websockets.connect(f"{WS_BASE}/api/ws/{cid}?ticket={await ticket('alice')}&since={last_seq}")
        hello = json.loads(await ws_a.recv())
        check("missed events replayed on reconnect", any(e.get("message", {}).get("id") == mid3 for e in hello["missed"]), f"{len(hello['missed'])} missed")
        await ws_a.close()

        # history persists
        r = await h.get(f"/api/conversations/{cid}/messages?limit=50", headers=auth("alice"))
        ids = [m["id"] for m in r.json()["messages"]]
        check("history persisted, no duplicates", ids == [mid, mid2, mid3], str(ids))
        status = {m["id"]: m["delivery_status"] for m in r.json()["messages"]}
        check("delivery status from receipts", status[mid] == "READ", status[mid])

        r = await h.get("/api/conversations", headers=auth("alice"))
        check("conversation list", any(c["id"] == cid for c in r.json()["conversations"]))
        r = await h.get(f"/api/users/search?q=bob_{suffix}", headers=auth("alice"))
        check("user search", len(r.json()["users"]) == 1)

        # group with role checks
        r = await h.post("/api/conversations", headers=auth("alice"), json={"kind": "GROUP", "title": "Trio", "member_ids": [accounts["bob"]["user"]["id"]]})
        gid = r.json()["conversation"]["id"]
        r = await h.post(f"/api/conversations/{gid}/members", headers=auth("bob"), json={"user_ids": [accounts["eve"]["user"]["id"]]})
        check("group: MEMBER cannot add", r.status_code == 403, str(r.status_code))
        r = await h.post(f"/api/conversations/{gid}/members", headers=auth("alice"), json={"user_ids": [accounts["eve"]["user"]["id"]]})
        check("group: OWNER adds 3rd member", r.status_code == 200 and len(r.json()["conversation"]["members"]) == 3, str(r.status_code))

    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
