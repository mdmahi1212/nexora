/**
 * Wires transports + NetworkManager + outbox to the stores. React components call these functions;
 * they never touch sockets.
 *
 * Hybrid model: a conversation can exist in the cloud (D1), on the LAN gateway (SQLite), or both
 * (cloud conversations are mirrored to the gateway when every member has a gateway profile).
 * Each message is routed by NetworkManager: LOCAL (TCP via gateway) / CLOUD / QUEUE (Dexie outbox).
 * The same client-generated id is used on every route, so retries and dual delivery never duplicate.
 */
import { create } from "zustand";
import { cloudApi, cloudEnabled } from "@/lib/cloudApi";
import { gatewayApi, type SyncReport } from "@/lib/gatewayApi";
import { db, type OutboxItem } from "@/lib/db";
import { HttpError, errorText } from "@/lib/http";
import { uuidv4 } from "@/lib/uuid";
import { useChat } from "@/stores/chat";
import { myId, useSession } from "@/stores/session";
import type { Conversation, Message, User } from "@/types";
import { CloudTransport } from "./CloudTransport";
import { resumeTransfers } from "./fileTransfer";
import { LocalTransport, type LocalState } from "./LocalTransport";
import { type NetMode, NetworkManager, type NetState, type RouteChoice, type RouteContext, type RouteDecision } from "./NetworkManager";

interface NetUI {
  state: NetState;
  local: LocalState;
  tcpInfo: { tcpLocal?: string; broker?: string } | null;
  cloudRooms: Record<string, boolean>;
  browserOnline: boolean;
  localHealthy: boolean | null;
  cloudHealthy: boolean | null;
  localLatency: number | null;
  cloudLatency: number | null;
  lastCheck: number | null;
  decisions: RouteDecision[];
  outbox: Record<string, number>;
  outboxTotal: number;
  gatewayPending: number;
  lastSync: (SyncReport & { at: number }) | null;
  version: number;
  mode: NetMode;
}

const MODE_KEY = "nexora.netMode";
function savedMode(): NetMode {
  const m = localStorage.getItem(MODE_KEY);
  return m === "online" || m === "offline" ? m : "auto";
}

/** Switch between Auto / Online (cloud only) / Offline (nearby devices only). Queued messages wait for an allowed route. */
export function setNetMode(mode: NetMode) {
  localStorage.setItem(MODE_KEY, mode);
  useNet.setState({ mode });
  if (!nm) return;
  nm.inputs.mode = mode;
  publish();
  void flushOutbox();
  void refreshConversations();
  void maybeSync();
}

export const useNet = create<NetUI>(() => ({
  state: "INITIALIZING",
  local: "DISCONNECTED",
  tcpInfo: null,
  cloudRooms: {},
  browserOnline: navigator.onLine,
  localHealthy: null,
  cloudHealthy: null,
  localLatency: null,
  cloudLatency: null,
  lastCheck: null,
  decisions: [],
  outbox: {},
  outboxTotal: 0,
  gatewayPending: 0,
  lastSync: null,
  version: 0,
  mode: savedMode(),
}));

let local: LocalTransport | null = null;
let cloud: CloudTransport | null = null;
let nm: NetworkManager | null = null;
let healthTimer: ReturnType<typeof setTimeout> | null = null;
let syncTimer: ReturnType<typeof setInterval> | null = null;
let listTimer: ReturnType<typeof setInterval> | null = null;
let activeConversation: string | null = null;
let running = false;
let cloudList: Conversation[] = [];
let localList: Conversation[] = [];
const localPeople = new Map<string, User>();
const localOnline = new Set<string>(); // presence on the gateway (TCP), used for routing

const chat = () => useChat.getState();

function publish() {
  if (!nm) return;
  useNet.setState((s) => ({
    state: nm!.state(),
    localHealthy: nm!.local.value,
    cloudHealthy: nm!.cloud.value,
    localLatency: nm!.local.lastLatencyMs,
    cloudLatency: nm!.cloud.lastLatencyMs,
    decisions: nm!.decisions,
    version: s.version + 1,
  }));
}

window.addEventListener("online", () => {
  useNet.setState({ browserOnline: true });
  void checkHealth();
});
window.addEventListener("offline", () => {
  useNet.setState({ browserOnline: false });
  void checkHealth();
});

// ---------------------------------------------------------------- lifecycle
export async function startChat() {
  stopChat();
  running = true;
  const s = useSession.getState();
  const hasLocal = !!(s.localToken && s.gateway);
  const hasCloud = !!(s.cloudUser && cloudEnabled());
  nm = new NetworkManager({ hasLocal, hasCloud, localSocketReady: false, syncing: false, lastRoute: null, mode: savedMode() });

  if (hasLocal) {
    local = new LocalTransport(s.localToken!, {
      onState: (st, info) => {
        useNet.setState({ local: st, ...(info ? { tcpInfo: info } : {}) });
        if (nm) nm.inputs.localSocketReady = st === "READY";
        if (st === "DISCONNECTED") {
          // presence learned over the gateway is meaningless once our socket is gone
          for (const uid of localOnline) chat().setOnline(uid, false);
          localOnline.clear();
        }
        publish();
        if (st === "READY") {
          resumeTransfers();
          void refreshConversations();
          void flushOutbox();
          void maybeSync();
        }
      },
      onMessage: (m) => onIncoming(m.conversation_id, m, "LOCAL"),
      onAck: (id, status, message) => chat().setDelivery(id, status, message ? { created_at: message.created_at, transport: "LOCAL", sync_status: message.sync_status } : undefined),
      onPresence: (uid, online) => {
        if (online) localOnline.add(uid);
        else localOnline.delete(uid);
        chat().setOnline(uid, online);
        publish();
      },
      onError: (err) => {
        if (err === "invalid session") void useSession.getState().logout();
      },
    });
    local.start();
  }

  if (hasCloud) {
    cloud = new CloudTransport({
      onRoomState: (cid, open) => useNet.setState((n) => ({ cloudRooms: { ...n.cloudRooms, [cid]: open } })),
      onMessage: (cid, m) => onIncoming(cid, m, "CLOUD"),
      onAck: (id, m) => chat().setDelivery(id, "PERSISTED", { created_at: m.created_at }),
      onReceipt: (_cid, mid, uid, status) => {
        if (uid !== myId()) chat().setDelivery(mid, status);
      },
      onTyping: (cid, uid, typing) => chat().setTyping(cid, uid, typing),
      onPresence: (_cid, uid, online) => {
        if (online) chat().setOnline(uid, true);
      },
      onReaction: (cid, mid, uid, emoji, removed) => {
        if (uid !== myId()) applyReaction(cid, mid, uid, emoji, removed);
      },
    });
  }

  await loadOutbox();
  await checkHealth();
  await refreshConversations(true);
  syncTimer = setInterval(() => void maybeSync(), 30_000);
  listTimer = setInterval(() => void refreshConversations(), 20_000);
}

export function stopChat() {
  running = false;
  local?.stop();
  cloud?.stopAll();
  local = cloud = null;
  nm = null;
  for (const t of [healthTimer]) if (t) clearTimeout(t);
  for (const t of [syncTimer, listTimer]) if (t) clearInterval(t);
  healthTimer = syncTimer = listTimer = null;
  cloudList = [];
  localList = [];
  localOnline.clear();
  useNet.setState({ local: "DISCONNECTED", tcpInfo: null, cloudRooms: {}, state: "INITIALIZING", localHealthy: null, cloudHealthy: null, decisions: [] });
}

// ---------------------------------------------------------------- health (NetworkManager input)
async function timed<T>(fn: () => Promise<T>): Promise<[boolean, number | null]> {
  const t0 = performance.now();
  try {
    await fn();
    return [true, Math.round(performance.now() - t0)];
  } catch {
    return [false, null];
  }
}

export async function checkHealth() {
  if (!nm || !running) return;
  if (healthTimer) clearTimeout(healthTimer);
  const wasLocal = nm.localUsable;
  const wasCloud = nm.cloudUsable;
  const [lr, cr] = await Promise.all([
    nm.inputs.hasLocal ? timed(() => gatewayApi.health()) : Promise.resolve(null),
    nm.inputs.hasCloud ? timed(() => cloudApi.health()) : Promise.resolve(null),
  ]);
  if (!nm) return;
  if (lr) nm.recordLocal(lr[0], lr[1]);
  if (cr) nm.recordCloud(cr[0] && navigator.onLine, cr[1]);
  useNet.setState({ lastCheck: Date.now() });
  publish();
  if (nm.localUsable !== wasLocal || nm.cloudUsable !== wasCloud) {
    void flushOutbox();
    void maybeSync();
    if (nm.cloudUsable && !wasCloud) void refreshConversations();
  }
  healthTimer = setTimeout(() => void checkHealth(), nm.nextDelay());
}

// ---------------------------------------------------------------- conversations
function mergeConversations() {
  const map = new Map<string, Conversation>();
  for (const c of localList) map.set(c.id, { ...c, onLocal: true });
  for (const c of cloudList) {
    const l = map.get(c.id);
    const newest = [c.last_message, l?.last_message].filter(Boolean).sort((a, b) => (b!.created_at || 0) - (a!.created_at || 0))[0] ?? null;
    map.set(c.id, { ...c, onCloud: true, onLocal: !!l, last_message: newest });
  }
  chat().setAllConversations([...map.values()]);
}

export async function refreshConversations(showSpinner = false) {
  const s = useSession.getState();
  if (showSpinner) chat().setList({ listLoading: true, listError: null });
  const errors: string[] = [];
  const mode = useNet.getState().mode;
  const gatewayUp = mode !== "online" && !!(s.localToken && s.gateway) && nm?.local.value !== false;
  await Promise.all([
    (async () => {
      if (!gatewayUp) return;
      try {
        await refreshLocalPeople();
        localList = await gatewayApi.conversations(localPeople);
      } catch (e) {
        errors.push("Gateway: " + errorText(e));
      }
    })(),
    (async () => {
      if (mode === "offline" || !s.cloudUser || !cloudEnabled()) return;
      try {
        cloudList = await cloudApi.conversations();
        for (const c of cloudList.slice(0, 25)) cloud?.ensure(c.id);
      } catch (e) {
        // offline is a normal state, not an error to shout about: keep the last known list
        if (!(e instanceof HttpError && e.status === 0)) errors.push("Cloud: " + errorText(e));
      }
    })(),
  ]);
  if (gatewayUp && s.cloudUser) await mirrorToGateway();
  mergeConversations();
  chat().setList({ listLoading: false, listError: errors.length ? errors.join(" · ") : null });
}

/** Mirror cloud conversations onto the gateway when every member has a (cloud-linked) gateway profile. */
async function mirrorToGateway() {
  const onGateway = new Set(localList.map((c) => c.id));
  const known = new Set([...localPeople.values()].filter((u) => u.cloud_linked).map((u) => u.id));
  const me = myId();
  for (const c of cloudList) {
    if (onGateway.has(c.id)) continue;
    const others = c.members.filter((m) => m.id !== me).map((m) => m.id);
    if (!others.length || !others.every((id) => known.has(id))) continue;
    try {
      const mirrored = await gatewayApi.createConversation(others, localPeople, { id: c.id, title: c.title ?? undefined, cloud_linked: true });
      localList.push(mirrored);
    } catch {
      /* try again next refresh */
    }
  }
}

async function refreshLocalPeople() {
  const me = useSession.getState().localUser;
  const { users } = await gatewayApi.users();
  if (me) localPeople.set(me.id, me);
  for (const u of users) {
    localPeople.set(u.id, u);
    if (u.online) localOnline.add(u.id);
    else localOnline.delete(u.id);
    chat().setOnline(u.id, !!u.online);
  }
  return users;
}

export async function listLocalPeople(): Promise<User[]> {
  return refreshLocalPeople();
}

// ---------------------------------------------------------------- receive
function isIncoming(m: Message) {
  return m.sender_id !== myId();
}

function onIncoming(cid: string, m: Message, route: "LOCAL" | "CLOUD") {
  chat().upsertMessages(cid, [m]);
  chat().setTyping(cid, m.sender_id, false);
  if (!isIncoming(m)) return;
  const status = activeConversation === cid && document.visibilityState === "visible" ? "READ" : "DELIVERED";
  if (route === "LOCAL") local?.ack(m.id, status);
  else cloud?.receipt(cid, m.id, status);
  if (!chat().conversations[cid]) void refreshConversations();
  if (status !== "READ") {
    // background / other chat: system notification (Android app: shown outside the app via the background service)
    const conv = chat().conversations[cid];
    const who = conv?.members.find((x) => x.id === m.sender_id)?.display_name ?? "New message";
    const body = m.content.startsWith("🔒e2e1:") ? "🔒 Encrypted message" : m.content_type === "STICKER" ? `${m.content} Sticker` : m.content_type === "FILE" ? "📎 File" : m.content.slice(0, 140);
    void import("@/lib/native").then((n) => n.notifyUser("message", conv?.kind === "GROUP" ? `${who} · ${conv.title ?? "Group"}` : who, body, `msg:${cid}`));
  }
}

// ---------------------------------------------------------------- history
export async function loadHistory(cid: string, older = false) {
  const conv = chat().conversations[cid];
  if (!conv) return;
  const h = chat().history[cid];
  if (h?.loading || (older && !h?.hasMore)) return;
  chat().setHistory(cid, { loading: true, error: null });
  const before = older ? chat().messages[cid]?.find((m) => m.created_at)?.created_at : undefined;
  const sources: Promise<{ messages: Message[]; has_more: boolean }>[] = [];
  if (conv.onCloud && useSession.getState().cloudUser) sources.push(cloudApi.messages(cid, before));
  if (conv.onLocal && useSession.getState().localToken && nm?.local.value !== false) sources.push(gatewayApi.messages(cid, before));
  const results = await Promise.allSettled(sources);
  const ok = results.filter((r): r is PromiseFulfilledResult<{ messages: Message[]; has_more: boolean }> => r.status === "fulfilled");
  for (const r of ok) chat().upsertMessages(cid, r.value.messages);
  if (ok.length === 0) {
    const err = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    chat().setHistory(cid, { loading: false, error: err ? errorText(err.reason) : "No route to load history." });
  } else {
    chat().setHistory(cid, { loading: false, hasMore: ok.some((r) => r.value.has_more), loaded: true });
  }
}

export function setActiveConversation(cid: string | null) {
  activeConversation = cid;
  if (cid) markRead(cid);
}

export function markRead(cid: string) {
  const conv = chat().conversations[cid];
  if (!conv) return;
  const unread = (chat().messages[cid] ?? []).filter((m) => isIncoming(m) && m.delivery_status !== "READ").slice(-20);
  for (const m of unread) {
    if (conv.onLocal && local?.state === "READY") local.ack(m.id, "READ");
    if (conv.onCloud) cloud?.receipt(cid, m.id, "READ");
    chat().setDelivery(m.id, "READ");
  }
}

// ---------------------------------------------------------------- send
function routeContext(conv: Conversation): RouteContext {
  const me = myId();
  const others = conv.members.filter((m) => m.id !== me);
  return {
    conversationId: conv.id,
    onLocal: conv.onLocal,
    onCloud: conv.onCloud,
    recipientsOnLocal: others.length > 0 && others.every((m) => localOnline.has(m.id)),
  };
}

/** What the route badge shows right now (no logging). */
export function previewRoute(cid: string): RouteChoice | null {
  const conv = chat().conversations[cid];
  if (!conv || !nm) return null;
  return nm.evaluate(routeContext(conv)).route;
}

type Out = { id: string; conversation_id: string; content: string; content_type: OutboxItem["content_type"]; client_timestamp: number; metadata?: Record<string, unknown> | null };

function isHardFailure(e: unknown): boolean {
  if (e instanceof HttpError) return e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status);
  const msg = e instanceof Error ? e.message : "";
  return ["forbidden", "invalid_message", "id_conflict"].includes(msg);
}

async function sendOn(route: "LOCAL" | "CLOUD", conv: Conversation, out: Out): Promise<Message> {
  if (route === "LOCAL") {
    if (!local) throw new Error("no local transport");
    return local.send(out);
  }
  if (!cloud) throw new Error("no cloud transport");
  return cloud.send(conv.id, out);
}

async function routeAndSend(conv: Conversation, out: Out, fromOutbox = false): Promise<"sent" | "queued" | "failed"> {
  if (!nm) return "queued";
  const decision = nm.choose(routeContext(conv));
  publish();
  const order: ("LOCAL" | "CLOUD")[] = [];
  if (decision.route !== "QUEUE") order.push(decision.route);
  const other = decision.route === "LOCAL" ? "CLOUD" : "LOCAL";
  if (decision.route !== "QUEUE" && (other === "CLOUD" ? conv.onCloud && nm.cloudUsable : conv.onLocal && nm.localUsable)) order.push(other);

  for (const route of order) {
    try {
      chat().setDelivery(out.id, "SENDING", undefined, true);
      const stored = await sendOn(route, conv, out);
      chat().setDelivery(out.id, "PERSISTED", { created_at: stored.created_at, transport: route, sync_status: stored.sync_status }, true);
      if (fromOutbox) await db.outbox.delete(out.id);
      await refreshOutboxCounts();
      if (route === "LOCAL" && conv.onCloud) void refreshGatewayPending();
      return "sent";
    } catch (e) {
      if (isHardFailure(e)) {
        chat().setDelivery(out.id, "FAILED", undefined, true);
        if (fromOutbox) await db.outbox.delete(out.id);
        await refreshOutboxCounts();
        return "failed";
      }
      // transient: try the next route, then fall through to the outbox
    }
  }
  if (!fromOutbox) {
    await db.outbox.put({ ...out, metadata: out.metadata ?? null, queued_at: Date.now(), attempts: 0 });
  } else {
    await db.outbox.update(out.id, { attempts: ((await db.outbox.get(out.id))?.attempts ?? 0) + 1 });
  }
  chat().setDelivery(out.id, "PENDING", undefined, true);
  await refreshOutboxCounts();
  return "queued";
}

export async function sendText(cid: string, text: string, extra: Partial<Out> = {}) {
  const conv = chat().conversations[cid];
  const me = myId();
  if (!conv || !me) return;
  // end-to-end encryption for direct chats (text only); falls back to plaintext if the partner has no key yet
  if (conv.kind === "DIRECT" && (extra.content_type ?? "TEXT") === "TEXT") {
    const other = conv.members.find((m) => (typeof m === "string" ? m : m.id) !== me);
    const oid = typeof other === "string" ? other : other?.id;
    const enc = oid ? await import("@/lib/e2e").then((m) => m.encryptFor(oid, text)).catch(() => null) : null;
    if (enc) text = enc;
  }
  const out: Out = { id: uuidv4(), conversation_id: cid, content: text, content_type: "TEXT", client_timestamp: Date.now(), ...extra };
  const optimistic: Message = {
    ...out,
    metadata: out.metadata ?? null,
    sender_id: me,
    created_at: 0,
    transport: "CLOUD",
    delivery_status: "SENDING",
    sync_status: "NOT_REQUIRED",
    reply_to_id: null,
  };
  chat().upsertMessages(cid, [optimistic]);
  await routeAndSend(conv, out);
}

export async function retry(cid: string, messageId: string) {
  const conv = chat().conversations[cid];
  const m = chat().messages[cid]?.find((x) => x.id === messageId);
  if (!conv || !m) return;
  // Same id → server-side dedup guarantees at most one stored copy.
  await routeAndSend(conv, { id: m.id, conversation_id: cid, content: m.content, content_type: m.content_type as Out["content_type"], client_timestamp: m.client_timestamp, metadata: m.metadata });
}

// ---------------------------------------------------------------- outbox
async function refreshOutboxCounts() {
  const items = await db.outbox.toArray();
  const counts: Record<string, number> = {};
  for (const i of items) counts[i.conversation_id] = (counts[i.conversation_id] ?? 0) + 1;
  useNet.setState({ outbox: counts, outboxTotal: items.length });
}

async function loadOutbox() {
  const me = myId();
  const items = await db.outbox.orderBy("queued_at").toArray();
  for (const i of items) {
    chat().upsertMessages(i.conversation_id, [
      { ...i, metadata: i.metadata ?? null, sender_id: me ?? "", created_at: 0, transport: "CLOUD", delivery_status: "PENDING", sync_status: "NOT_REQUIRED", reply_to_id: null },
    ]);
  }
  await refreshOutboxCounts();
}

let flushing = false;
export async function flushOutbox() {
  if (flushing || !nm) return;
  flushing = true;
  try {
    const items = await db.outbox.orderBy("queued_at").toArray();
    for (const item of items) {
      const conv = chat().conversations[item.conversation_id];
      if (!conv) continue;
      if (nm.evaluate(routeContext(conv)).route === "QUEUE") continue;
      await routeAndSend(conv, item, true);
    }
  } finally {
    flushing = false;
  }
}

// ---------------------------------------------------------------- gateway → cloud sync
async function refreshGatewayPending() {
  if (!local) return;
  try {
    const { pending } = await gatewayApi.syncStatus();
    useNet.setState({ gatewayPending: pending });
  } catch {
    /* gateway down */
  }
}

let syncing = false;
export async function maybeSync(force = false): Promise<SyncReport | null> {
  const s = useSession.getState();
  if (!nm || syncing || !s.localUser?.cloud_linked || !s.cloudUser) return null;
  if (!nm.localUsable || !nm.cloudUsable) return null;
  await refreshGatewayPending();
  if (!force && useNet.getState().gatewayPending === 0 && useNet.getState().lastSync) return null;
  syncing = true;
  nm.inputs.syncing = true;
  publish();
  try {
    await cloudApi.me(); // refreshes the access token if it expired
    const token = useSession.getState().access;
    if (!token) throw new Error("no cloud token");
    const report = await gatewayApi.sync(token);
    useNet.setState({ lastSync: { ...report, at: Date.now() }, gatewayPending: report.pending });
    if (report.relogin_needed) useSession.setState({ needsRelogin: true });
    if (report.pulled && activeConversation) void loadHistory(activeConversation);
    return report;
  } catch (e) {
    const report: SyncReport = { pushed: 0, inserted: 0, duplicate: 0, rejected: 0, pulled: 0, relogin_needed: false, error: errorText(e), pending: useNet.getState().gatewayPending };
    useNet.setState({ lastSync: { ...report, at: Date.now() } });
    return report;
  } finally {
    syncing = false;
    if (nm) nm.inputs.syncing = false;
    publish();
  }
}

// ---------------------------------------------------------------- misc actions
let typingSentAt = 0;
export function notifyTyping(cid: string, typing: boolean) {
  const conv = chat().conversations[cid];
  if (!conv?.onCloud) return;
  if (typing && Date.now() - typingSentAt < 2500) return;
  typingSentAt = typing ? Date.now() : 0;
  cloud?.typing(cid, typing);
}

export async function startDirect(user: User, where: "CLOUD" | "LOCAL"): Promise<string> {
  if (where === "CLOUD") {
    const conv = await cloudApi.createDirect(user.id);
    cloudList = [conv, ...cloudList.filter((c) => c.id !== conv.id)];
    cloud?.ensure(conv.id);
    if (nm?.localUsable) await mirrorToGateway();
  } else {
    const conv = await gatewayApi.createConversation([user.id], new Map([...localPeople, [user.id, user]]));
    localList = [conv, ...localList.filter((c) => c.id !== conv.id)];
  }
  mergeConversations();
  return where === "CLOUD" ? cloudList[0].id : localList[0].id;
}

export async function startGroup(title: string, users: User[], where: "CLOUD" | "LOCAL"): Promise<string> {
  let id: string;
  if (where === "CLOUD") {
    const conv = await cloudApi.createGroup(title, users.map((u) => u.id));
    cloudList = [conv, ...cloudList];
    cloud?.ensure(conv.id);
    id = conv.id;
    if (nm?.localUsable) await mirrorToGateway();
  } else {
    const conv = await gatewayApi.createConversation(users.map((u) => u.id), localPeople, { title });
    localList = [conv, ...localList];
    id = conv.id;
  }
  mergeConversations();
  return id;
}

export async function toggleReaction(cid: string, messageId: string, emoji: string) {
  const me = myId();
  const m = chat().messages[cid]?.find((x) => x.id === messageId) as (Message & { reactions?: { emoji: string; user_id: string }[] }) | undefined;
  if (!m || !me) return;
  const has = (m.reactions ?? []).some((r) => r.emoji === emoji && r.user_id === me);
  applyReaction(cid, messageId, me, emoji, has);
  try {
    await cloudApi.react(messageId, emoji, has);
  } catch {
    applyReaction(cid, messageId, me, emoji, !has); // revert
  }
}

export function applyReaction(cid: string, messageId: string, userId: string, emoji: string, removed: boolean) {
  const m = chat().messages[cid]?.find((x) => x.id === messageId) as (Message & { reactions?: { emoji: string; user_id: string }[] }) | undefined;
  if (!m) return;
  const rest = (m.reactions ?? []).filter((r) => !(r.emoji === emoji && r.user_id === userId));
  chat().upsertMessages(cid, [{ ...m, reactions: removed ? rest : [...rest, { emoji, user_id: userId }] } as Message]);
}

export const getLocalTransport = () => local;

// ---------------------------------------------------------------- diagnostics hooks
export const diag = {
  localRtt: () => local?.lastRttMs ?? null,
  cloudPing: async (): Promise<{ cid: string; ms: number }> => {
    if (!cloud) throw new Error("not signed in to the cloud");
    const cid = cloud.openRooms()[0] ?? cloudList[0]?.id;
    if (!cid) throw new Error("needs at least one cloud conversation to open a realtime socket");
    return { cid, ms: await cloud.ping(cid) };
  },
  openRooms: () => cloud?.openRooms().length ?? 0,
};
