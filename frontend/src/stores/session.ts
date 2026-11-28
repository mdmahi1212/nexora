import { create } from "zustand";
import type { User } from "@/types";
import { cloudApi, cloudEnabled, setTokenProvider, type AuthResult } from "@/lib/cloudApi";
import { detectGateway, gatewayApi, setLocalToken, type GatewayHealth } from "@/lib/gatewayApi";
import { kvDel, kvGet, kvSet } from "@/lib/db";
import { HttpError, errorText } from "@/lib/http";

const REFRESH_KEY = "cloud_refresh_token";
const LOCAL_KEY = "local_session_token";

interface SessionState {
  status: "loading" | "signed_out" | "ready";
  cloudUser: User | null;
  access: string | null;
  localUser: User | null;
  localToken: string | null;
  gateway: GatewayHealth | null;
  localLinkError: string | null;
  needsRelogin: boolean;
  pairingSecret: string | null; // from a scanned QR (#pair=…) or a typed code; memory only, single use
  pairedGatewayName: string | null;
  bootstrap: () => Promise<void>;
  loginCloud: (username: string, password: string) => Promise<void>;
  registerCloud: (username: string, password: string, displayName: string) => Promise<void>;
  startLocalOnly: (displayName: string, code?: string) => Promise<void>;
  pairThisDevice: (code: string) => Promise<void>;
  logout: () => Promise<void>;
}

/** The current user's id: cloud id when signed in to cloud (local profile is linked to it), else local id. */
export const myId = () => {
  const s = useSession.getState();
  return s.cloudUser?.id ?? s.localUser?.id ?? null;
};

let refreshing: Promise<string | null> | null = null;

async function doRefresh(): Promise<string | null> {
  const rt = await kvGet<string>(REFRESH_KEY);
  if (!rt) return null;
  try {
    const r = await cloudApi.refresh(rt);
    await kvSet(REFRESH_KEY, r.refresh_token);
    useSession.setState({ access: r.access_token, needsRelogin: false });
    return r.access_token;
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) {
      await kvDel(REFRESH_KEY);
      useSession.setState({ needsRelogin: true });
    }
    return null;
  }
}

/** Single-flight: every caller (bootstrap, API 401 retries, sockets) shares one refresh request. */
const refreshOnce = () => (refreshing ??= doRefresh().finally(() => (refreshing = null)));

setTokenProvider({
  getAccess: () => useSession.getState().access,
  refresh: refreshOnce,
});

/** Create (or restore) the gateway session. Linked to the cloud account when we have a cloud token. */
async function linkLocal(displayName: string, access: string | null) {
  const { gateway, pairingSecret } = useSession.getState();
  if (!gateway) return;
  if (gateway.pairing_required && !pairingSecret) {
    useSession.setState({ localLinkError: "pairing_required" });
    return;
  }
  try {
    const r = await gatewayApi.createSession(displayName, access, pairingSecret);
    await kvSet(LOCAL_KEY, r.token);
    setLocalToken(r.token);
    useSession.setState({ localUser: r.user, localToken: r.token, localLinkError: null, pairingSecret: null });
  } catch (e) {
    useSession.setState({
      localLinkError: e instanceof HttpError && e.code === "pairing_required" ? "Pairing code is invalid, expired or already used." : errorText(e),
      pairingSecret: null,
    });
  }
}

async function applyCloudAuth(r: AuthResult) {
  await kvSet(REFRESH_KEY, r.refresh_token);
  useSession.setState({ cloudUser: r.user, access: r.access_token, needsRelogin: false });
  await linkLocal(r.user.display_name, r.access_token);
  useSession.setState({ status: "ready" });
}

export const useSession = create<SessionState>((set, get) => ({
  status: "loading",
  cloudUser: null,
  access: null,
  localUser: null,
  localToken: null,
  gateway: null,
  localLinkError: null,
  needsRelogin: false,
  pairingSecret: null,
  pairedGatewayName: null,

  bootstrap: async () => {
    try {
    // A scanned pairing QR opens  http://<gateway>/#pair=<base64url JSON {gateway_id,url,v,token,exp}>
    const m = window.location.hash.match(/#pair=([A-Za-z0-9_-]+)/);
    if (m) {
      try {
        const json = JSON.parse(atob(m[1].replace(/-/g, "+").replace(/_/g, "/")));
        if (json.v === 1 && typeof json.token === "string" && json.exp > Date.now()) set({ pairingSecret: json.token });
      } catch {
        /* malformed QR payload: ignore */
      }
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    const gateway = await detectGateway();
    set({ gateway, pairedGatewayName: get().pairingSecret ? gateway?.gateway_name ?? null : null });

    // Restore local session first: it works without internet.
    const lt = await kvGet<string>(LOCAL_KEY);
    if (gateway && lt) {
      setLocalToken(lt);
      try {
        const { user } = await gatewayApi.me();
        set({ localUser: user, localToken: lt });
      } catch {
        setLocalToken(null);
        await kvDel(LOCAL_KEY);
      }
    }

    if (cloudEnabled()) {
      const access = await refreshOnce();
      if (access) {
        try {
          const { user } = await cloudApi.me();
          set({ cloudUser: user });
          const lu = get().localUser;
          if (gateway && (!lu || lu.id !== user.id)) await linkLocal(user.display_name, access);
        } catch {
          /* offline: keep refresh token, cloud features wait */
        }
      } else if (get().needsRelogin === false && (await kvGet<string>(REFRESH_KEY))) {
        // refresh failed for network reasons → we are offline but still "signed in"
      }
    }
    } finally {
      // never leave the app stuck on "Starting NEXORA…": whatever failed, show sign-in or the app
      set({ status: get().cloudUser || get().localUser ? "ready" : "signed_out" });
    }
  },

  loginCloud: async (username, password) => {
    await applyCloudAuth(await cloudApi.login(username, password));
  },
  registerCloud: async (username, password, displayName) => {
    await applyCloudAuth(await cloudApi.register(username, password, displayName || undefined));
  },
  startLocalOnly: async (displayName, code) => {
    if (!get().gateway) throw new Error("No local gateway reachable from this page.");
    if (code) set({ pairingSecret: code.trim() });
    await linkLocal(displayName, null);
    if (!get().localUser) throw new Error(get().localLinkError ?? "Could not create a local profile.");
    set({ status: "ready" });
  },
  pairThisDevice: async (code) => {
    set({ pairingSecret: code.trim() });
    const s = get();
    await linkLocal(s.cloudUser?.display_name ?? s.localUser?.display_name ?? "Me", s.access);
    if (!get().localUser) throw new Error(get().localLinkError ?? "Pairing failed.");
  },
  logout: async () => {
    const rt = await kvGet<string>(REFRESH_KEY);
    if (rt) await cloudApi.logout(rt);
    await kvDel(REFRESH_KEY);
    await kvDel(LOCAL_KEY);
    setLocalToken(null);
    set({ cloudUser: null, access: null, localUser: null, localToken: null, status: "signed_out" });
  },
}));
