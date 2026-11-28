"""Gateway → cloud sync.

Messages sent over the LAN are stored with sync_status=PENDING_SYNC. When the browser has
internet and a valid cloud token it asks the gateway to sync; the gateway pushes that user's
pending messages to POST /api/sync/push in batches of ≤100 and pulls new cloud messages for
mirrored conversations via GET /api/sync/pull?since=. The cloud upserts by message id, so a
message that already travelled via the cloud is not duplicated. Unsynced rows are never deleted.
"""
from __future__ import annotations

import logging
from typing import Any

import httpx

from .db import Database
from .diagnostics import EventLog

log = logging.getLogger("nexora.sync")
BATCH = 100


class SyncError(Exception):
    pass


async def run_sync(db: Database, events: EventLog, cloud_url: str, token: str, user: dict, timeout: float = 10.0) -> dict[str, Any]:
    report: dict[str, Any] = {
        "pushed": 0,
        "inserted": 0,
        "duplicate": 0,
        "rejected": 0,
        "pulled": 0,
        "relogin_needed": False,
        "error": None,
    }
    if not cloud_url:
        report["error"] = "gateway has no NEXORA_CLOUD_API_URL"
        return report
    base = cloud_url.rstrip("/")
    headers = {"Authorization": f"Bearer {token}"}

    async with httpx.AsyncClient(timeout=timeout) as h:
        # The token must belong to the same user whose messages we push (sender is bound server-side anyway).
        try:
            me = await h.get(base + "/api/auth/me", headers=headers)
        except httpx.HTTPError as e:
            report["error"] = f"cloud unreachable: {type(e).__name__}"
            events.add("sync", "offline", "sync skipped: cloud unreachable")
            return report
        if me.status_code == 401:
            report["relogin_needed"] = True
            report["error"] = "cloud token expired — re-login needed; queue kept"
            events.add("sync", "auth", "sync paused: re-login needed (queue kept)")
            return report
        if me.status_code != 200 or me.json()["user"]["id"] != user["id"]:
            report["error"] = "cloud token does not match this local profile"
            return report

        # ---- push ----
        while True:
            batch = await db.pending_sync(user["id"], BATCH)
            if not batch:
                break
            ids = [m["id"] for m in batch]
            await db.set_sync_status(ids, "SYNCING")
            body = {
                "messages": [
                    {
                        "id": m["id"],
                        "conversation_id": m["conversation_id"],
                        "content": m["content"],
                        "content_type": m["content_type"] if m["content_type"] != "SYSTEM" else "TEXT",
                        "created_at": m["created_at"],
                        "client_timestamp": m["client_timestamp"],
                        "reply_to_id": m["reply_to_id"],
                        "metadata": m["metadata"],
                    }
                    for m in batch
                ]
            }
            try:
                r = await h.post(base + "/api/sync/push", headers=headers, json=body)
            except httpx.HTTPError as e:
                await db.set_sync_status(ids, "PENDING_SYNC")  # keep queued, retry later
                report["error"] = f"push failed: {type(e).__name__}"
                break
            if r.status_code == 401:
                await db.set_sync_status(ids, "PENDING_SYNC")
                report["relogin_needed"] = True
                report["error"] = "cloud token expired — re-login needed; queue kept"
                break
            if r.status_code != 200:
                await db.set_sync_status(ids, "PENDING_SYNC")
                report["error"] = f"push HTTP {r.status_code}"
                break
            ok, bad = [], []
            for res in r.json()["results"]:
                st = res["status"]
                if st in ("inserted", "duplicate"):
                    ok.append(res["id"])
                    report[st] += 1
                else:
                    bad.append(res["id"])
                    report["rejected"] += 1
            await db.set_sync_status(ok, "SYNCED")
            await db.set_sync_status(bad, "SYNC_FAILED")
            report["pushed"] += len(batch)
            events.add("sync", "push", f"pushed {len(batch)} → cloud ({len(ok)} ok, {len(bad)} rejected)")

        # ---- pull (only for conversations mirrored on this gateway) ----
        cursor_key = f"pull_cursor:{user['id']}"
        since = int(await db.kv_get(cursor_key) or 0)
        for _ in range(20):
            try:
                r = await h.get(base + "/api/sync/pull", headers=headers, params={"since": since, "limit": 200})
            except httpx.HTTPError as e:
                report["error"] = report["error"] or f"pull failed: {type(e).__name__}"
                break
            if r.status_code != 200:
                report["error"] = report["error"] or f"pull HTTP {r.status_code}"
                break
            data = r.json()
            for m in data["messages"]:
                if not await db.get_conversation(m["conversation_id"]):
                    continue
                _, inserted = await db.insert_message(
                    {
                        **m,
                        "delivery_status": "PERSISTED",
                        "sync_status": "SYNCED",
                    }
                )
                report["pulled"] += int(inserted)
            new_cursor = int(data["cursor"])
            await db.kv_set(cursor_key, str(new_cursor))
            if not data["has_more"] or new_cursor == since:
                break
            since = new_cursor
        if report["pulled"]:
            events.add("sync", "pull", f"pulled {report['pulled']} new message(s) from cloud")
    log.info("sync %s: %s", user["display_name"], report)
    return report
