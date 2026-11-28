import { describe, expect, it } from "vitest";
import { HealthTracker, NetworkManager, backoffDelay, type RouteContext } from "./NetworkManager";

const ctx = (o: Partial<RouteContext> = {}): RouteContext => ({
  conversationId: "c1",
  onLocal: true,
  onCloud: true,
  recipientsOnLocal: true,
  ...o,
});

function nm(o: Partial<ConstructorParameters<typeof NetworkManager>[0]> = {}) {
  return new NetworkManager({ hasLocal: true, hasCloud: true, localSocketReady: true, syncing: false, lastRoute: null, ...o });
}

describe("HealthTracker hysteresis", () => {
  it("takes the first result immediately", () => {
    const h = new HealthTracker();
    expect(h.record(true)).toBe(true);
    expect(h.healthy).toBe(true);
  });
  it("needs 2 consecutive failures to flip, and 2 OKs to flip back", () => {
    const h = new HealthTracker();
    h.record(true);
    expect(h.record(false)).toBe(false);
    expect(h.healthy).toBe(true);
    expect(h.record(false)).toBe(true);
    expect(h.healthy).toBe(false);
    expect(h.record(true)).toBe(false);
    expect(h.healthy).toBe(false);
    expect(h.record(true)).toBe(true);
    expect(h.healthy).toBe(true);
  });
  it("a single blip does not flip (fail, ok, fail)", () => {
    const h = new HealthTracker();
    h.record(true);
    h.record(false);
    h.record(true);
    h.record(false);
    expect(h.healthy).toBe(true);
  });
});

describe("backoff", () => {
  it("1s → 30s while failing, 15s when healthy", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((f) => backoffDelay(f))).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(backoffDelay(0)).toBe(15000);
  });
});

describe("route selection", () => {
  it("prefers LOCAL when gateway healthy and recipients on LAN", () => {
    const m = nm();
    m.recordLocal(true);
    m.recordCloud(true);
    expect(m.choose(ctx()).route).toBe("LOCAL");
  });
  it("uses CLOUD when the recipient is not on this gateway", () => {
    const m = nm();
    m.recordLocal(true);
    m.recordCloud(true);
    expect(m.choose(ctx({ recipientsOnLocal: false })).route).toBe("CLOUD");
  });
  it("falls back to LOCAL store-and-sync when cloud is down", () => {
    const m = nm();
    m.recordLocal(true);
    m.recordCloud(false);
    const d = m.choose(ctx({ recipientsOnLocal: false }));
    expect(d.route).toBe("LOCAL");
    expect(d.reason).toMatch(/syncs later/);
  });
  it("queues when nothing is reachable", () => {
    const m = nm();
    m.recordLocal(false);
    m.recordCloud(false);
    expect(m.choose(ctx()).route).toBe("QUEUE");
    expect(m.state()).toBe("OFFLINE");
  });
  it("local socket down → not LOCAL even if health is OK", () => {
    const m = nm({ localSocketReady: false });
    m.recordLocal(true);
    m.recordCloud(true);
    expect(m.choose(ctx()).route).toBe("CLOUD");
    expect(m.state()).toBe("CHECKING_LOCAL");
  });
  it("route switches only after 2 consecutive failed checks", () => {
    const m = nm();
    m.recordLocal(true);
    m.recordCloud(true);
    m.recordLocal(false);
    expect(m.choose(ctx()).route).toBe("LOCAL"); // one failure: still local
    m.recordLocal(false);
    expect(m.choose(ctx()).route).toBe("CLOUD"); // two: switched
  });
  it("keeps only the last 50 decisions", () => {
    const m = nm();
    m.recordLocal(true);
    m.recordCloud(true);
    for (let i = 0; i < 60; i++) m.choose(ctx({ conversationId: String(i) }));
    expect(m.decisions).toHaveLength(50);
    expect(m.decisions[0].conversationId).toBe("59");
  });
  it("reports states", () => {
    const m = nm();
    expect(m.state()).toBe("INITIALIZING");
    m.recordLocal(true);
    m.recordCloud(true);
    expect(m.state()).toBe("LOCAL_READY");
    m.choose(ctx());
    expect(m.state()).toBe("LOCAL_ACTIVE");
    m.inputs.syncing = true;
    expect(m.state()).toBe("SYNCING");
  });
  it("local-only profile never picks CLOUD", () => {
    const m = nm({ hasCloud: false });
    m.recordLocal(true);
    expect(m.choose(ctx({ onCloud: false, recipientsOnLocal: false })).route).toBe("LOCAL");
  });
});

describe("user-chosen mode", () => {
  const ctx = { conversationId: "c", onLocal: true, onCloud: true, recipientsOnLocal: true };
  function both(mode: "auto" | "online" | "offline") {
    const nm = new NetworkManager({ hasLocal: true, hasCloud: true, localSocketReady: true, syncing: false, lastRoute: null, mode });
    nm.recordLocal(true);
    nm.recordCloud(true);
    return nm;
  }
  it("auto prefers nearby when everyone is on the LAN", () => expect(both("auto").evaluate(ctx).route).toBe("LOCAL"));
  it("online never uses the LAN", () => {
    const nm = both("online");
    expect(nm.evaluate(ctx).route).toBe("CLOUD");
    expect(nm.state()).toBe("CLOUD_ACTIVE");
  });
  it("offline never uses the cloud; cloud-only chats wait in the outbox", () => {
    const nm = both("offline");
    expect(nm.evaluate({ ...ctx, recipientsOnLocal: false }).route).toBe("LOCAL");
    expect(nm.evaluate({ ...ctx, onLocal: false }).route).toBe("QUEUE");
    expect(nm.cloudUsable).toBe(false);
  });
});
