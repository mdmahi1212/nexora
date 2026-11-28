// Device-key auth for LinkBridge signaling/relay (Ed25519 via WebCrypto). No accounts, no JWT: the device key IS the identity.
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function b64d(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function base32(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** device_id = lowercase base32(SHA-256(pub)[:20]) — same as gateway/app/linkbridge/identity/keys.py */
export async function deviceIdFor(pub: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", pub));
  return base32(h.slice(0, 20)).toLowerCase();
}

export async function verifyEd25519(pub: Uint8Array, sig: Uint8Array, msg: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", pub, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(msg));
  } catch {
    return false;
  }
}

export async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomNonce(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b));
}

export const PAIR_RE = /^[a-z2-7]{32}\.[a-z2-7]{32}$/;

/**
 * Shared auth step for both DOs. Expected first message:
 * {t:"auth", device_id, pub, sig: Ed25519("NEXORA-SIGNAL-v1|<room>|<nonce>"), trust:{peer, sig: Ed25519("NEXORA-TRUST-v1|<me>|<peer>")}}
 */
export async function checkAuth(m: any, room: string, nonce: string): Promise<{ device: string; peer: string } | string> {
  if (!m || m.t !== "auth" || typeof m.pub !== "string" || typeof m.sig !== "string" || !m.trust) return "bad auth message";
  let pub: Uint8Array;
  try {
    pub = b64d(m.pub);
  } catch {
    return "bad key";
  }
  if (pub.length !== 32) return "bad key";
  const device = await deviceIdFor(pub);
  if (device !== m.device_id) return "device id does not match key";
  const [a, b] = room.split(".");
  if (device !== a && device !== b) return "not a member of this pair";
  const peer = device === a ? b : a;
  if (!(await verifyEd25519(pub, b64d(m.sig), `NEXORA-SIGNAL-v1|${room}|${nonce}`))) return "bad signature";
  if (m.trust.peer !== peer || !(await verifyEd25519(pub, b64d(m.trust.sig), `NEXORA-TRUST-v1|${device}|${peer}`))) return "missing trust statement";
  return { device, peer };
}
