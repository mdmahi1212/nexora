"""Live offline-mesh check against two REAL running gateways (no internet, no cloud).

  python scripts/mesh-demo.py http://127.0.0.1:8765 http://127.0.0.1:9765 [--restart-cmd-b "..."]

Alice signs in on gateway A, Bob on gateway B (browser-style WebSocket sessions → TCP broker).
Checks: users replicate over the mesh, a chat started on A reaches Bob on B, receipts come back,
and messages sent while Bob is offline are delivered (store-and-forward) when he reconnects.
"""
import asyncio
import json
import sys
import time
import uuid

import httpx
import websockets

A = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765").rstrip("/")
B = (sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:9765").rstrip("/")
ok = []


def check(name, cond, detail=""):
    ok.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail else ""))


async def until(fn, t=10):
    end = time.time() + t
    while time.time() < end:
        r = await fn()
        if r:
            return r
        await asyncio.sleep(0.3)
    return None


async def recv(ws, typ, t=8):
    end = time.time() + t
    while time.time() < end:
        ev = json.loads(await asyncio.wait_for(ws.recv(), end - time.time()))
        if ev["type"] == typ:
            return ev
    raise TimeoutError(typ)


async def main():
    async with httpx.AsyncClient(timeout=10) as h:
        ma = (await h.get(A + "/diagnostics/status")).json()["mesh"]
        mb = (await h.get(B + "/diagnostics/status")).json()["mesh"]
        check("both gateways run the mesh with the same key fingerprint", ma["enabled"] and ma["fingerprint"] == mb["fingerprint"], ma["fingerprint"])
        check("gateways are linked over TCP", await until(lambda: _linked(h)), "links: " + str(len(ma["links"])))

        sfx = uuid.uuid4().hex[:4]
        alice = (await h.post(A + "/api/local/session", json={"display_name": f"Alice {sfx}"})).json()
        bob = (await h.post(B + "/api/local/session", json={"display_name": f"Bob {sfx}"})).json()
        HA = {"Authorization": f"Bearer {alice['token']}"}
        seen = await until(lambda: _has_user(h, A, HA, bob["user"]["id"]))
        check("Bob (registered on B) is visible on A via the mesh", seen)
        conv = (await h.post(A + "/api/local/conversations", headers=HA, json={"member_ids": [bob["user"]["id"]]})).json()["conversation"]
        HB = {"Authorization": f"Bearer {bob['token']}"}
        check("conversation replicated to B", await until(lambda: _has_conv(h, B, HB, conv["id"])))

        wa = await websockets.connect(A.replace("http", "ws") + f"/ws/local?token={alice['token']}")
        wb = await websockets.connect(B.replace("http", "ws") + f"/ws/local?token={bob['token']}")
        await recv(wa, "ready")
        await recv(wb, "ready")
        pres = await recv(wa, "presence")
        check("Bob's presence on B reaches Alice on A", pres["user_id"] == bob["user"]["id"] and pres["online"])

        mid = str(uuid.uuid4())
        t0 = time.perf_counter()
        await wa.send(json.dumps({"type": "send", "message": {"id": mid, "conversation_id": conv["id"], "content": "offline hello across gateways", "content_type": "TEXT", "client_timestamp": int(time.time() * 1000)}}))
        await recv(wa, "ack")
        got = await recv(wb, "message")
        check("message A → TCP mesh → B delivered live", got["message"]["id"] == mid, f"{(time.perf_counter() - t0) * 1000:.0f} ms")
        await wb.send(json.dumps({"type": "read", "message_id": mid}))
        r = await recv(wa, "ack")
        while r.get("status") != "READ":
            r = await recv(wa, "ack")
        check("read receipt travels back B → A", r["id"] == mid and r["by"] == bob["user"]["id"])

        # Bob goes offline (closes the app). Alice keeps talking.
        await wb.close()
        await asyncio.sleep(0.5)
        later = []
        for i in range(3):
            m = str(uuid.uuid4())
            later.append(m)
            await wa.send(json.dumps({"type": "send", "message": {"id": m, "conversation_id": conv["id"], "content": f"while you were offline {i}", "content_type": "TEXT", "client_timestamp": int(time.time() * 1000)}}))
            await recv(wa, "ack")
        wb = await websockets.connect(B.replace("http", "ws") + f"/ws/local?token={bob['token']}")
        await recv(wb, "ready")
        got = [(await recv(wb, "message"))["message"]["id"] for _ in later]
        check("store-and-forward: Bob gets the 3 queued messages on reconnect, in order", got == later)
        hist = (await h.get(B + f"/api/local/conversations/{conv['id']}/messages", headers=HB)).json()["messages"]
        check("B's SQLite holds each message exactly once", [x["id"] for x in hist] == [mid, *later], f"{len(hist)} rows")
        await wa.close()
        await wb.close()
    print(f"\n{sum(ok)}/{len(ok)} passed")
    return 0 if all(ok) else 1


async def _linked(h):
    a = (await h.get(A + "/diagnostics/status")).json()["mesh"]["links"]
    return len(a) >= 1


async def _has_user(h, base, hd, uid):
    return any(u["id"] == uid for u in (await h.get(base + "/api/local/users", headers=hd)).json()["users"])


async def _has_conv(h, base, hd, cid):
    return any(c["id"] == cid for c in (await h.get(base + "/api/local/conversations", headers=hd)).json()["conversations"])


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
