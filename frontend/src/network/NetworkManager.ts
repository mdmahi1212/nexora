/**
 * NetworkManager: decides, per message, whether to use the LAN gateway (TCP), the cloud, or the outbox.
 *
 * Rules (build prompt §5.4):
 *  - LOCAL if the gateway is healthy, our gateway socket is up and every recipient is on that gateway
 *  - else CLOUD if the cloud is healthy
 *  - else LOCAL if the gateway is healthy (stored there, synced to the cloud later)
 *  - else QUEUE in the Dexie outbox
 * Health checks every 15 s; failures back off 1 s → 30 s; a route only flips after
 * 2 consecutive opposite results (hysteresis). The last 50 decisions are kept for diagnostics.
 * This file is pure logic (no fetch, no React) so it is unit-tested with Vitest.
 */

export type NetState =
  | "INITIALIZING"
  | "ONLINE"
  | "CHECKING_LOCAL"
  | "LOCAL_READY"
  | "LOCAL_ACTIVE"
  | "CLOUD_ACTIVE"
  | "OFFLINE"
  | "SYNCING"
  | "ERROR";

export type RouteChoice = "LOCAL" | "CLOUD" | "QUEUE";

export interface RouteContext {
  conversationId: string;
  onLocal: boolean; // conversation exists on the gateway
  onCloud: boolean; // conversation exists in the cloud
  recipientsOnLocal: boolean; // every other member currently connected to the gateway
}

export interface RouteDecision {
  at: number;
  conversationId: string;
  route: RouteChoice;
  reason: string;
}

/** Health with hysteresis: first result sets the value, later flips need `threshold` consecutive results. */
export class HealthTracker {
  value: boolean | null = null;
  private streak = 0;
  private streakValue: boolean | null = null;
  lastLatencyMs: number | null = null;
  lastCheckedAt: number | null = null;
  constructor(private threshold = 2) {}

  /** Returns true when the stable value changed. */
  record(ok: boolean, latencyMs: number | null = null, at = Date.now()): boolean {
    this.lastCheckedAt = at;
    if (ok) this.lastLatencyMs = latencyMs;
    if (this.value === null) {
      this.value = ok;
      this.streak = 0;
      return true;
    }
    if (ok === this.value) {
      this.streak = 0;
      this.streakValue = null;
      return false;
    }
    this.streak = this.streakValue === ok ? this.streak + 1 : 1;
    this.streakValue = ok;
    if (this.streak >= this.threshold) {
      this.value = ok;
      this.streak = 0;
      this.streakValue = null;
      return true;
    }
    return false;
  }

  get healthy() {
    return this.value === true;
  }
}

/** 1 s → 30 s exponential backoff (deterministic, no jitter — jitter lives in socket reconnects). */
export function backoffDelay(failures: number, min = 1000, max = 30_000): number {
  if (failures <= 0) return 15_000;
  return Math.min(max, min * 2 ** (failures - 1));
}

/** The user's choice: auto = pick the best route; online = internet/cloud only; offline = nearby devices only. */
export type NetMode = "auto" | "online" | "offline";

export interface NMInputs {
  mode?: NetMode;
  hasLocal: boolean; // a gateway session exists in this browser
  hasCloud: boolean; // signed in to the cloud
  localSocketReady: boolean;
  syncing: boolean;
  lastRoute: RouteChoice | null;
}

export class NetworkManager {
  local = new HealthTracker();
  cloud = new HealthTracker();
  decisions: RouteDecision[] = [];
  localFailures = 0;
  cloudFailures = 0;

  constructor(public inputs: NMInputs) {}

  get localUsable() {
    return this.inputs.mode !== "online" && this.inputs.hasLocal && this.local.healthy && this.inputs.localSocketReady;
  }
  get cloudUsable() {
    return this.inputs.mode !== "offline" && this.inputs.hasCloud && this.cloud.healthy;
  }

  recordLocal(ok: boolean, latency: number | null = null, at?: number) {
    this.localFailures = ok ? 0 : this.localFailures + 1;
    return this.local.record(ok, latency, at);
  }
  recordCloud(ok: boolean, latency: number | null = null, at?: number) {
    this.cloudFailures = ok ? 0 : this.cloudFailures + 1;
    return this.cloud.record(ok, latency, at);
  }

  /** Next check delay: fast backoff while something we rely on is failing, else 15 s. */
  nextDelay(): number {
    const failing = Math.max(this.inputs.hasLocal ? this.localFailures : 0, this.inputs.hasCloud ? this.cloudFailures : 0);
    return backoffDelay(failing);
  }

  state(): NetState {
    const { hasLocal, hasCloud, syncing, lastRoute } = this.inputs;
    if ((hasLocal && this.local.value === null) || (hasCloud && this.cloud.value === null)) return "INITIALIZING";
    if (syncing) return "SYNCING";
    if (this.localUsable) return lastRoute === "LOCAL" ? "LOCAL_ACTIVE" : this.cloudUsable && lastRoute === "CLOUD" ? "CLOUD_ACTIVE" : "LOCAL_READY";
    if (this.inputs.mode !== "online" && hasLocal && this.local.healthy && !this.inputs.localSocketReady) return "CHECKING_LOCAL";
    if (this.cloudUsable) return "CLOUD_ACTIVE";
    return "OFFLINE";
  }

  /** Pure decision (no logging). */
  evaluate(ctx: RouteContext): { route: RouteChoice; reason: string } {
    if (ctx.onLocal && this.localUsable && ctx.recipientsOnLocal) return { route: "LOCAL", reason: "gateway healthy and all recipients on LAN" };
    if (ctx.onCloud && this.cloudUsable)
      return { route: "CLOUD", reason: ctx.onLocal ? (this.localUsable ? "recipient not on this gateway" : "gateway unavailable") : "cloud-only conversation" };
    if (ctx.onLocal && this.localUsable) return { route: "LOCAL", reason: ctx.onCloud ? "cloud unreachable — gateway stores and syncs later" : "LAN-only conversation" };
    return { route: "QUEUE", reason: "no route available — queued in outbox" };
  }

  /** Decision for an actual send: logged (last 50) for the diagnostics page. */
  choose(ctx: RouteContext, at = Date.now()): RouteDecision {
    const d = { at, conversationId: ctx.conversationId, ...this.evaluate(ctx) };
    this.decisions = [d, ...this.decisions].slice(0, 50);
    if (d.route !== "QUEUE") this.inputs.lastRoute = d.route;
    return d;
  }
}
