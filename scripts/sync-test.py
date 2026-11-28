"""M4 acceptance: LAN messages queue on the gateway, sync to the cloud exactly once, dedup across routes.

Needs: wrangler dev (cloud) on :8787 and the gateway on :8765 with NEXORA_CLOUD_API_URL pointing at it.
Usage: python scripts/sync-test.py [cloud_url] [gateway_url]
Only real HTTP / WebSocket / TCP traffic — no mocks.
"""
import asyncio
import json
import sqlite3
import sys
import time
import uuid
from pathlib import Path

import httpx
import websockets

CLOUD = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8787").rstrip("/")
GW = (sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:8765").rstrip("/")
import os
GW_DB = Path(os.environ.get("NEXORA_GW_DB") or Path(__file__).resolve().parent.parent / "gateway" / "data" / "nexora.db")
results = []


def check(name, ok, detail=""):
    results.append(ok)
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))


def gw_row(mid):
    with sqlite3.connect(GW_DB) as c:
        return c.execute("SELECT transport, sync_status FROM messages WHERE id = ?", (mid,)).fetchone()


async def main():
    sfx = uuid.uuid4().hex[:6]
    async with httpx.AsyncClient(timeout=20) as h:
        acc = {}
        for n in ("alice", "bob"):
            r = await h.post(CLOUD + "/api/auth/register", json={"username": f"{n}_{sfx}", "password": "correct-horse-1", "display_name": n.title()})
            acc[n] = r.json()
        A = {"Authorization": f"Bearer {acc['alice']['access_token']}"}
        cid = (await h.post(CLOUD + "/api/conversations", headers=A, json={"kind": "DIRECT", "user_id": acc["bob"]["user"]["id"]})).json()["conversation"]["id"]

        # linked local sessions (gateway verifies the cloud token → local id == cloud id)
        loc = {}
        for n in ("alice", "bob"):
            r = await h.post(GW + "/api/local/session", json={"display_name": n, "cloud_access_token": acc[n]["access_token"]})
            loc[n] = r.json()
            check(f"{n}: gateway profile linked to cloud id", r.status_code == 200 and loc[n]["user"]["id"] == acc[n]["user"]["id"], str(r.status_code))
        LA = {"Authorization": f"Bearer {loc['alice']['token']}"}
        r = await h.post(GW + "/api/local/conversations", headers=LA, json={"id": cid, "member_ids": [acc["bob"]["user"]["id"]], "cloud_linked": True})
        check("cloud conversation mirrored on gateway", r.status_code == 200 and r.json()["conversation"]["id"] == cid)

        ws_base = GW.replace("http", "ws", 1)
        wa = await websockets.connect(f"{ws_base}/ws/local?token={loc['alice']['token']}")
        wb = await websockets.connect(f"{ws_base}/ws/local?token={loc['bob']['token']}")
        assert json.loads(await wa.recv())["type"] == "ready"
        assert json.loads(await wb.recv())["type"] == "ready"

        async def until(ws, pred, t=5):
            end = time.time() + t
            while time.time() < end:
                ev = json.loads(await asyncio.wait_for(ws.recv(), end - time.time()))
                if pred(ev):
                    return ev

        # 1) message over the LAN only (cloud is not involved) → queued for sync
        m1 = str(uuid.uuid4())
        await wa.send(json.dumps({"type": "send", "message": {"id": m1, "conversation_id": cid, "content": "sent over LAN while cloud path unused", "content_type": "TEXT", "client_timestamp": int(time.time() * 1000)}}))
        ack = await until(wa, lambda e: e["type"] == "ack" and e["id"] == m1)
        got = await until(wb, lambda e: e["type"] == "message")
        check("LAN message delivered over TCP", ack["status"] == "PERSISTED" and got["message"]["id"] == m1)
        check("gateway row is LOCAL + PENDING_SYNC", gw_row(m1) == ("LOCAL", "PENDING_SYNC"), str(gw_row(m1)))
        cloud_ids = lambda: [m["id"] for m in httpx.get(CLOUD + f"/api/conversations/{cid}/messages", headers=A).json()["messages"]]
        check("not in cloud yet", m1 not in cloud_ids())
        st = (await h.get(GW + "/api/local/sync/status", headers=LA)).json()
        check("pending sync count = 1", st["pending"] == 1, str(st))

        # 2) expired / bad token → queue kept, re-login flagged
        r = (await h.post(GW + "/api/local/sync", headers=LA, json={"cloud_access_token": "eyJhbGciOiJIUzI1NiJ9.bad.token"})).json()
        check("bad token → relogin_needed, queue kept", r["relogin_needed"] and r["pending"] == 1 and gw_row(m1)[1] == "PENDING_SYNC", str(r))

        # 3) same id also sent via the cloud path (dual-route race) → must stay one row
        m2 = str(uuid.uuid4())
        await wa.send(json.dumps({"type": "send", "message": {"id": m2, "conversation_id": cid, "content": "sent on both routes", "content_type": "TEXT", "client_timestamp": int(time.time() * 1000)}}))
        await until(wa, lambda e: e["type"] == "ack" and e["id"] == m2)
        r = await h.post(CLOUD + f"/api/conversations/{cid}/messages", headers=A, json={"id": m2, "content": "sent on both routes", "client_timestamp": 1})
        check("same id via cloud accepted once", r.status_code == 201, str(r.status_code))

        # 4) restore → sync
        r = (await h.post(GW + "/api/local/sync", headers=LA, json={"cloud_access_token": acc["alice"]["access_token"]})).json()
        check("sync pushed 2 (1 inserted, 1 duplicate)", r["pushed"] == 2 and r["inserted"] == 1 and r["duplicate"] == 1 and r["pending"] == 0, str(r))
        check("gateway rows now SYNCED", gw_row(m1)[1] == "SYNCED" and gw_row(m2)[1] == "SYNCED")
        ids = cloud_ids()
        check("cloud has each id exactly once", ids.count(m1) == 1 and ids.count(m2) == 1 and len(ids) == 2, str(len(ids)))
        r = (await h.post(GW + "/api/local/sync", headers=LA, json={"cloud_access_token": acc["alice"]["access_token"]})).json()
        check("second sync is a no-op", r["pushed"] == 0, str(r))
        check("cloud still 2 rows", len(cloud_ids()) == 2)

        # 5) pull: bob writes via cloud, alice's gateway pulls it into SQLite
        B = {"Authorization": f"Bearer {acc['bob']['access_token']}"}
        m3 = str(uuid.uuid4())
        await h.post(CLOUD + f"/api/conversations/{cid}/messages", headers=B, json={"id": m3, "content": "from the cloud", "client_timestamp": 1})
        r = (await h.post(GW + "/api/local/sync", headers=LA, json={"cloud_access_token": acc["alice"]["access_token"]})).json()
        check("pull brought cloud message into gateway SQLite", r["pulled"] >= 1 and gw_row(m3) == ("CLOUD", "SYNCED"), str(gw_row(m3)))

        # 6) a gateway cannot push someone else's message: bob's token, alice-only conversation id → forbidden
        r = await h.post(CLOUD + "/api/sync/push", headers=B, json={"messages": [{"id": str(uuid.uuid4()), "conversation_id": str(uuid.uuid4()), "content": "x", "created_at": 1}]})
        check("push to non-member conversation rejected", r.json()["results"][0]["status"] == "forbidden")
        await wa.close()
        await wb.close()

    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
