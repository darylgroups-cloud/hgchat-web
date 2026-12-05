import { onAuthStateChanged } from "firebase/auth";
import { apiFetch } from "./api";
import { auth } from "./firebase";

function urlBase64ToUint8Array(base64String: string): ArrayBuffer {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray.buffer;
}

function bufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return "";
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function isNativeAndroidApk(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as {
    HgAndroid?: unknown;
    __IS_HG_ANDROID__?: boolean;
  };
  return Boolean(w.HgAndroid || w.__IS_HG_ANDROID__ || /HgChatAndroid/i.test(navigator.userAgent));
}

function getNativeFcmToken(): string {
  if (typeof window === "undefined") return "";
  try {
    const w = window as unknown as {
      __HG_FCM_TOKEN__?: string;
      HgAndroid?: { getFcmToken?: () => string };
    };
    const tok =
      (typeof w.__HG_FCM_TOKEN__ === "string" && w.__HG_FCM_TOKEN__.trim()) ||
      (typeof w.HgAndroid?.getFcmToken === "function" && String(w.HgAndroid.getFcmToken() || "").trim()) ||
      localStorage.getItem("hg_fcm_token") ||
      "";
    if (tok) {
      localStorage.setItem("hg_fcm_token", tok);
    }
    return tok;
  } catch {
    return "";
  }
}

export function isWebPushSupported(): boolean {
  if (isNativeAndroidApk() || getNativeFcmToken()) return true;
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function isAppInstalledStandalone(): boolean {
  if (typeof window === "undefined") return false;
  if (isNativeAndroidApk()) return true;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function isIosSafari(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export function updateHomeScreenBadge(count: number): void {
  try {
    const nav = navigator as unknown as {
      setAppBadge?: (n?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (count > 0 && typeof nav.setAppBadge === "function") {
      nav.setAppBadge(count).catch(() => {});
    } else if (typeof nav.clearAppBadge === "function") {
      nav.clearAppBadge().catch(() => {});
    }
  } catch {}
}

export function isPushUserDisabled(): boolean {
  try {
    return localStorage.getItem("rg_push_disabled") === "1";
  } catch {
    return false;
  }
}

async function getOrRegisterServiceWorker(timeoutMs = 8000): Promise<ServiceWorkerRegistration> {
  if (!("serviceWorker" in navigator)) {
    throw new Error("Trình duyệt không hỗ trợ Service Worker");
  }
  let reg = await navigator.serviceWorker.getRegistration("/");
  if (!reg) {
    reg = await navigator.serviceWorker.getRegistration();
  }
  if (!reg) {
    reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  }
  if (reg.active) return reg;
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<ServiceWorkerRegistration>((_, reject) =>
      setTimeout(() => reject(new Error("Service Worker chưa sẵn sàng, hãy vuốt đóng app và mở lại")), timeoutMs)
    ),
  ]);
}

export async function unsubscribeWebPush(): Promise<void> {
  try {
    localStorage.setItem("rg_push_disabled", "1");
  } catch {}
  if (isNativeAndroidApk() || !isWebPushSupported()) return;
  try {
    const reg = await getOrRegisterServiceWorker(4000);
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch {}
}

export async function checkWebPushActive(): Promise<boolean> {
  if (isNativeAndroidApk() || isPushUserDisabled() || getNativeFcmToken()) return true;
  if (!isWebPushSupported()) return false;
  if (Notification.permission !== "granted") return false;
  try {
    const reg = await getOrRegisterServiceWorker(5000);
    const sub = await reg.pushManager.getSubscription();
    return Boolean(sub);
  } catch {
    return false;
  }
}

export async function syncExistingPushSubscription(): Promise<boolean> {
  if (isNativeAndroidApk() && "serviceWorker" in navigator) {
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => sub?.unsubscribe())
      .catch(() => {});
  }
  if (isPushUserDisabled()) return false;
  const fcmTok = getNativeFcmToken();
  if (fcmTok) {
    try {
      await apiFetch("/api/push/subscribe", {
        method: "POST",
        body: JSON.stringify({
          endpoint: `fcm://${fcmTok}`,
          p256dh: "fcm",
          auth: "fcm",
          device_name: "Android App (FCM)",
        }),
      });
      return true;
    } catch {
      return false;
    }
  }
  if (isNativeAndroidApk()) return true;
  if (!isWebPushSupported() || Notification.permission !== "granted") return false;
  try {
    const reg = await getOrRegisterServiceWorker(5000);
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return false;
    const p256dh = bufferToBase64Url(sub.getKey("p256dh"));
    const auth = bufferToBase64Url(sub.getKey("auth"));
    await apiFetch("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify({
        endpoint: sub.endpoint,
        p256dh,
        auth,
        device_name: navigator.userAgent.slice(0, 64),
      }),
    });
    return true;
  } catch {
    return false;
  }
}

export async function subscribeWebPush(): Promise<boolean> {
  if (isNativeAndroidApk() && "serviceWorker" in navigator) {
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => sub?.unsubscribe())
      .catch(() => {});
  }
  try {
    localStorage.removeItem("rg_push_disabled");
  } catch {}
  const fcmTok = getNativeFcmToken();
  if (fcmTok) {
    await apiFetch("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify({
        endpoint: `fcm://${fcmTok}`,
        p256dh: "fcm",
        auth: "fcm",
        device_name: "Android App (FCM)",
      }),
    });
    return true;
  }
  if (isNativeAndroidApk()) {
    try {
      (window as unknown as { HgAndroid?: { requestCallPermissions?: () => void } }).HgAndroid?.requestCallPermissions?.();
    } catch {}
    return true;
  }
  if (!isWebPushSupported()) {
    throw new Error(
      "Trên iPhone/iPad, hãy bấm nút Chia sẻ → Thêm vào Màn hình chính trước để nhận chuông thông báo!"
    );
  }
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    throw new Error("Chưa có quyền thông báo. Hãy vào Cài đặt iPhone → HG CHAT → Thông báo và bật Cho phép thông báo.");
  }

  const keyRes = await apiFetch<{ public_key: string }>("/api/push/vapid-key");
  const reg = await getOrRegisterServiceWorker(8000);
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyRes.public_key),
    });
  }

  const p256dh = bufferToBase64Url(sub.getKey("p256dh"));
  const auth = bufferToBase64Url(sub.getKey("auth"));

  await apiFetch("/api/push/subscribe", {
    method: "POST",
    body: JSON.stringify({
      endpoint: sub.endpoint,
      p256dh,
      auth,
      device_name: navigator.userAgent.slice(0, 64),
    }),
  });
  return true;
}

export async function sendTestPushNotification(): Promise<number> {
  const res = await Promise.race([
    apiFetch<{ sent?: number }>("/api/push/test", { method: "POST" }),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Quá thời gian phản hồi từ máy chủ thông báo (12s)")), 12000)
    ),
  ]);
  return res.sent ?? 0;
}

export async function requestAllDevicePermissions(): Promise<{
  push: boolean;
  media: boolean;
  location: boolean;
}> {
  let push = false;
  let media = false;
  let location = false;

  try {
    push = await subscribeWebPush();
  } catch {}

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    stream.getTracks().forEach((t) => t.stop());
    media = true;
  } catch {
    try {
      const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioOnly.getTracks().forEach((t) => t.stop());
      media = true;
    } catch {}
  }

  if ("geolocation" in navigator) {
    location = await new Promise<boolean>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        () => resolve(true),
        () => resolve(false),
        { timeout: 6000 }
      );
    });
  }

  return { push, media, location };
}

if (typeof window !== "undefined") {
  window.addEventListener("hg-fcm-token", (ev: Event) => {
    const detailTok = (ev as CustomEvent<string>).detail;
    if (typeof detailTok === "string" && detailTok.trim()) {
      try {
        localStorage.setItem("hg_fcm_token", detailTok.trim());
      } catch {}
    }
    syncExistingPushSubscription().catch(() => {});
  });

  onAuthStateChanged(auth, (u) => {
    if (u && (getNativeFcmToken() || isNativeAndroidApk())) {
      syncExistingPushSubscription().catch(() => {});
    }
  });
}
