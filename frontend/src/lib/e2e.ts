/**
 * End-to-end encryption for direct messages (cloud and LAN).
 * Each device has an ECDH P-256 key pair; the private key is generated non-extractable and stays in IndexedDB.
 * Public keys are published (cloud: /api/e2e/key; LAN: exchanged over the live channel). For a DM, both sides
 * derive the same AES-256-GCM key from ECDH(my private, their public); every message gets a fresh 96-bit IV.
 * Servers and gateways only ever store "🔒e2e1:<iv>:<ciphertext>".
 * Limits: one key per device — a message is readable on the devices whose keys were used (sender & recipient).
 */
import { authed, cloudEnabled } from "./cloudApi";
import { kvGet, kvSet } from "./db";
import { liveSend, onLive } from "./live";
import { useSession } from "@/stores/session";

export const E2E_PREFIX = "🔒e2e1:";
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
let mine: Promise<{ pair: CryptoKeyPair; jwk: JsonWebKey; fp: string }> | null = null;
const peerKeys = new Map<string, CryptoKey>();
const shared = new Map<string, CryptoKey>();

async function fingerprint(jwk: JsonWebKey) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${jwk.x}.${jwk.y}`));
  return b64(h).slice(0, 16);
}

export function myKey() {
  mine ??= (async () => {
    let pair = await kvGet<CryptoKeyPair>("e2e_keypair");
    if (!pair) {
      pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveKey"]);
      await kvSet("e2e_keypair", pair);
    }
    const full = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const jwk = { kty: full.kty, crv: full.crv, x: full.x, y: full.y };
    return { pair, jwk, fp: await fingerprint(jwk) };
  })();
  return mine;
}

/** Publish my public key (cloud) and answer LAN key requests. Call once after sign-in. */
export async function initE2E() {
  const k = await myKey();
  if (cloudEnabled() && useSession.getState().cloudUser) void authed("/api/e2e/key", { method: "PUT", body: JSON.stringify({ jwk: k.jwk, fingerprint: k.fp }) }).catch(() => undefined);
  onLive(async (ev) => {
    if (ev.kind === "e2e.key.req") void liveSend(ev.from.id, "e2e.key", { jwk: k.jwk }, ev.via).catch(() => undefined);
    if (ev.kind === "e2e.key" && ev.data?.jwk) await rememberPeer(ev.from.id, ev.data.jwk);
  });
  void liveSend("*", "e2e.key", { jwk: k.jwk }, "lan").catch(() => undefined); // let nearby devices cache my key
}

async function rememberPeer(uid: string, jwk: JsonWebKey) {
  await kvSet(`e2e_pub:${uid}`, jwk);
  peerKeys.delete(uid);
  shared.delete(uid);
}

async function peerKey(uid: string): Promise<CryptoKey | null> {
  if (peerKeys.has(uid)) return peerKeys.get(uid)!;
  let jwk = await kvGet<JsonWebKey>(`e2e_pub:${uid}`);
  if (!jwk && cloudEnabled() && useSession.getState().cloudUser) {
    try {
      jwk = (await authed<{ jwk: JsonWebKey }>(`/api/e2e/key/${uid}`)).jwk;
      await kvSet(`e2e_pub:${uid}`, jwk);
    } catch {
      /* peer has no key yet */
    }
  }
  if (!jwk) {
    void liveSend(uid, "e2e.key.req", {}, "auto").catch(() => undefined);
    return null;
  }
  const k = await crypto.subtle.importKey("jwk", { ...jwk, ext: true }, { name: "ECDH", namedCurve: "P-256" }, false, []);
  peerKeys.set(uid, k);
  return k;
}

async function sharedKey(uid: string): Promise<CryptoKey | null> {
  if (shared.has(uid)) return shared.get(uid)!;
  const pk = await peerKey(uid);
  if (!pk) return null;
  const { pair } = await myKey();
  const k = await crypto.subtle.deriveKey({ name: "ECDH", public: pk }, pair.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  shared.set(uid, k);
  return k;
}

/** Encrypt for a DM partner; returns null when they have no key yet (message then goes unencrypted, marked so). */
export async function encryptFor(uid: string, text: string): Promise<string | null> {
  const k = await sharedKey(uid).catch(() => null);
  if (!k) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(text));
  return `${E2E_PREFIX}${b64(iv)}:${b64(ct)}`;
}

const plainCache = new Map<string, string>();
export async function decryptFrom(uid: string, content: string): Promise<string> {
  if (!content.startsWith(E2E_PREFIX)) return content;
  if (plainCache.has(content)) return plainCache.get(content)!;
  try {
    const [iv, ct] = content.slice(E2E_PREFIX.length).split(":");
    const k = await sharedKey(uid);
    if (!k) return "🔒 Encrypted message (waiting for the key)";
    const pt = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, k, unb64(ct)));
    plainCache.set(content, pt);
    return pt;
  } catch {
    return "🔒 Encrypted on another device";
  }
}
