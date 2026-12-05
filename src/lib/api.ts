import { auth } from "./firebase";
import { signOut } from "firebase/auth";

const API_ORIGIN =
  (import.meta.env.VITE_API_BASE as string | undefined) ||
  (typeof window !== "undefined" && window.location.origin === "https://localhost"
    ? "https://hgchat.darylgroups.workers.dev"
    : "");

const NEED_CLAIM_KEY = "hg_need_claim";
let activeClaimPromise: Promise<void> | null = null;
let kickHandled = false;

export function getDeviceId(): string {
  let id = localStorage.getItem("hg_session_id") || localStorage.getItem("rg_device_id");
  if (!id) {
    id = crypto.randomUUID();
  }
  localStorage.setItem("hg_session_id", id);
  localStorage.setItem("rg_device_id", id);
  return id;
}

export function prepareNewSession(): string {
  kickHandled = false;
  activeClaimPromise = null;
  const id = crypto.randomUUID();
  localStorage.setItem("hg_session_id", id);
  localStorage.setItem("rg_device_id", id);
  localStorage.setItem(NEED_CLAIM_KEY, "1");
  return id;
}

export const rotateSessionId = prepareNewSession;

export function clearPendingClaim(): void {
  localStorage.removeItem(NEED_CLAIM_KEY);
  activeClaimPromise = null;
}

function getDeviceName(): string {
  const ua = navigator.userAgent;
  if (ua.includes("HGChatAndroid")) return "Android App (APK)";
  if (ua.includes("Mac")) return "MacBook / macOS";
  if (ua.includes("Android")) return "Android Browser";
  if (ua.includes("iPhone")) return "iPhone iOS";
  return "Web Browser";
}

export function handleSessionKicked() {
  if (kickHandled) return;
  kickHandled = true;
  clearPendingClaim();
  localStorage.removeItem("hg_session_id");
  localStorage.removeItem("rg_device_id");
  signOut(auth).catch(() => {});
  window.dispatchEvent(new CustomEvent("hg-session-kicked"));
}

export async function ensureSessionClaimed(): Promise<void> {
  if (localStorage.getItem(NEED_CLAIM_KEY) !== "1") return;
  if (!auth.currentUser && !(await resolveActiveAuthToken())) return;
  if (!activeClaimPromise) {
    activeClaimPromise = (async () => {
      try {
        await rawApiFetch("/api/session/claim", { method: "POST" });
        localStorage.removeItem(NEED_CLAIM_KEY);
      } finally {
        activeClaimPromise = null;
      }
    })();
  }
  await activeClaimPromise;
}

export async function claimSingleSession(): Promise<void> {
  kickHandled = false;
  localStorage.setItem(NEED_CLAIM_KEY, "1");
  await ensureSessionClaimed().catch(() => {});
}

export async function logoutSession(): Promise<void> {
  clearPendingClaim();
  try {
    const fcmTok = String((window as unknown as Record<string, unknown>).__HG_FCM_TOKEN__ || "");
    if (auth.currentUser) {
      await Promise.race([
        rawApiFetch("/api/session/logout", {
          method: "POST",
          headers: fcmTok ? { "X-Fcm-Token": fcmTok } : undefined,
        }),
        new Promise((r) => window.setTimeout(r, 1500)),
      ]);
    }
  } catch {}
  try {
    (window as unknown as { HgAndroid?: { onLogout?: () => void } }).HgAndroid?.onLogout?.();
  } catch {}
  localStorage.removeItem("hg_session_id");
  localStorage.removeItem("rg_device_id");
  await signOut(auth);
}

export async function resolveActiveAuthToken(): Promise<string> {
  if (auth.currentUser) {
    return await auth.currentUser.getIdToken();
  }
  if (typeof window !== "undefined") {
    const w = window as unknown as {
      __HG_NATIVE_TOKEN__?: string;
      HgAndroid?: { getAuthToken?: () => string };
    };
    const nativeTok =
      (typeof w.__HG_NATIVE_TOKEN__ === "string" && w.__HG_NATIVE_TOKEN__.trim()) ||
      (typeof w.HgAndroid?.getAuthToken === "function" && String(w.HgAndroid.getAuthToken() || "").trim()) ||
      localStorage.getItem("hg_token") ||
      "";
    if (nativeTok) return nativeTok;
  }
  return "";
}

async function rawApiFetch<T = Record<string, unknown>>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = await resolveActiveAuthToken();
  if (!token) throw new Error("Chưa đăng nhập");

  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-Device-Id", getDeviceId());
  headers.set("X-Device-Name", getDeviceName());
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const url = path.startsWith("http") ? path : `${API_ORIGIN}${path}`;
  const res = await fetch(url, { ...options, headers });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    const errStr = String(data.error || `Lỗi máy chủ (${res.status})`);
    if (res.status === 401 && errStr.includes("SESSION_KICKED")) {
      if (path !== "/api/session/claim" && localStorage.getItem(NEED_CLAIM_KEY) === "1") {
        await ensureSessionClaimed().catch(() => {});
        return rawApiFetch<T>(path, options);
      }
      handleSessionKicked();
    }
    throw new Error(errStr);
  }
  return data as T;
}

export async function apiFetch<T = Record<string, unknown>>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  if (path !== "/api/session/claim" && path !== "/api/session/logout") {
    await ensureSessionClaimed();
  }
  return rawApiFetch<T>(path, options);
}

export async function openChatSocket(chatId: string): Promise<WebSocket> {
  await ensureSessionClaimed();
  const token = await resolveActiveAuthToken();
  if (!token) throw new Error("Chưa đăng nhập");
  const wsUrl = `${(API_ORIGIN || location.origin).replace(/^http/, "ws")}/ws/chat/${encodeURIComponent(chatId)}?token=${encodeURIComponent(token)}&device_id=${encodeURIComponent(getDeviceId())}`;
  return new WebSocket(wsUrl);
}

export async function openInboxSocket(): Promise<WebSocket> {
  await ensureSessionClaimed();
  const token = await resolveActiveAuthToken();
  if (!token) throw new Error("Chưa đăng nhập");
  const wsUrl = `${(API_ORIGIN || location.origin).replace(/^http/, "ws")}/ws/inbox?token=${encodeURIComponent(token)}&device_id=${encodeURIComponent(getDeviceId())}`;
  return new WebSocket(wsUrl);
}

export async function notifyChatPeers(
  chatId: string,
  event: "new_message" | "incoming_call",
  extra: { message?: unknown; video?: boolean } = {}
): Promise<void> {
  await apiFetch("/api/realtime/notify", {
    method: "POST",
    body: JSON.stringify({
      chat_id: chatId,
      event,
      message: extra.message ?? null,
      video: Boolean(extra.video),
    }),
  }).catch(() => {});
}
