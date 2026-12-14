// HG CHAT Service Worker v3.11
const STATIC_CACHE = "hgchat-static-v3-11";
const STATIC_ICONS = new Set([
  "/logo.png",
  "/favicon.png",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/carbon1.jpg",
  "/carbon2.jpg",
  "/carbon3.jpg",
  "/carbon4.jpg",
]);
const PRECACHE_URLS = [
  "/",
  "/index.html",
  "/hg_proto.wasm",
  "/manifest.json",
  "/logo.png",
  "/favicon.png",
  "/apple-touch-icon.png",
  "/carbon1.jpg",
  "/carbon2.jpg",
  "/carbon3.jpg",
  "/carbon4.jpg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("hgchat-") && k !== STATIC_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws/")) return;

  const isImmutableAsset =
    url.pathname === "/hg_proto.wasm" ||
    url.pathname.startsWith("/assets/") ||
    STATIC_ICONS.has(url.pathname) ||
    url.pathname === "/manifest.json";

  if (isImmutableAsset) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const netFetch = fetch(req).then((res) => {
          if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
          return res;
        }).catch(() => cached);
        return cached || netFetch;
      })
    );
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(STATIC_CACHE).then((c) => c.put("/", copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => (await caches.match("/")) || (await caches.match("/index.html")))
    );
  }
});

function updateAppBadge(count) {
  try {
    if (self.registration && typeof self.registration.setAppBadge === "function") {
      if (count > 0) {
        self.registration.setAppBadge(count).catch(() => {});
      } else {
        self.registration.setAppBadge().catch(() => {});
      }
    }
  } catch {}
}

self.addEventListener("push", (event) => {
  let data = {
    title: "HG CHAT",
    body: "Bạn có thông báo mới",
    chatId: "",
    tag: "",
    kind: "message",
    video: false,
    badgeCount: 1,
  };
  if (event.data) {
    try {
      data = { ...data, ...event.data.json() };
    } catch {
      data.body = event.data.text();
    }
  }

  const isMissedOrEnded = data.kind === "missed_call" || data.kind === "call_ended";
  const isCall = !isMissedOrEnded && (data.kind === "call" || /đang gọi/i.test(`${data.title} ${data.body}`));
  const isFriend = data.kind === "friend_request" || data.kind === "friend_accepted";
  const isVideo = Boolean(data.video) || /video/i.test(`${data.title} ${data.body}`);

  const cidQuery = data.callId ? `&cid=${encodeURIComponent(data.callId)}` : "";
  const targetUrl = isFriend
    ? "/contacts"
    : data.chatId
    ? isCall
      ? `/call/${encodeURIComponent(data.chatId)}?v=${isVideo ? "1" : "0"}${cidQuery}`
      : `/c/${encodeURIComponent(data.chatId)}`
    : "/";

  updateAppBadge(Number(data.badgeCount) || 1);

  event.waitUntil(
    (isMissedOrEnded && data.chatId
      ? self.registration.getNotifications({ tag: `hgchat-call-${data.chatId}` }).then((list) => list.forEach((n) => n.close()))
      : Promise.resolve()
    ).then(() => self.clients.matchAll({ type: "window", includeUncontrolled: true })).then((clients) => {
      for (const client of clients) {
        client.postMessage({
          type: isCall ? "INCOMING_CALL_PUSH" : isFriend ? "FRIEND_EVENT_PUSH" : "NEW_MSG_PUSH",
          chatId: data.chatId || "",
          callId: data.callId || "",
          video: isVideo,
          autoAnswer: false,
        });
      }
      const appVisible = clients.some((c) => c.visibilityState === "visible" || c.focused);
      if (isCall && (appVisible || /HgChatAndroid/i.test(self.navigator?.userAgent || ""))) {
        return;
      }
      const notifTitle = isMissedOrEnded ? "HG CHAT - Cuộc gọi nhỡ" : (data.title || "HG CHAT");
      const notifBody = isMissedOrEnded ? (data.body || "Bạn có cuộc gọi nhỡ") : data.body;
      return self.registration.showNotification(notifTitle, {
        body: notifBody,
        icon: "/logo.png",
        badge: "/icon-192.png",
        tag: isCall
          ? `hgchat-call-${data.chatId || "ring"}`
          : data.tag || (data.chatId ? `hgchat-msg-${data.chatId}` : "hgchat-general"),
        renotify: !isCall,
        requireInteraction: isCall || isFriend,
        silent: false,
        vibrate: isCall ? [600, 200, 600, 200, 600, 200, 800] : [220, 90, 220],
        actions: isCall
          ? [
              { action: "answer", title: "Nghe máy" },
              { action: "decline", title: "Bỏ qua" },
            ]
          : isFriend
          ? [{ action: "open", title: "Xem ngay" }]
          : [],
        data: {
          chatId: data.chatId || "",
          callId: data.callId || "",
          isCall,
          isVideo,
          isFriend,
          url: targetUrl,
        },
      }).catch(() =>
        self.registration.showNotification(notifTitle, {
          body: notifBody,
          data: { chatId: data.chatId || "", callId: data.callId || "", isCall, isVideo, isFriend, url: targetUrl },
        })
      );
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const info = event.notification.data || {};
  const chatId = info.chatId || "";
  const callId = info.callId || "";
  const isCall = Boolean(info.isCall);
  const isVideo = Boolean(info.isVideo);
  const isFriend = Boolean(info.isFriend);

  const cleanupNotifs = self.registration.getNotifications().then((list) => {
    for (const n of list) {
      if (isCall && n.tag && (n.tag.startsWith("hgchat-call") || n.tag.startsWith("hgcall-"))) n.close();
    }
  });

  if (event.action === "decline") {
    event.waitUntil(cleanupNotifs);
    return;
  }

  const autoAns = event.action === "answer" ? "&ans=1" : "";
  const cidQuery = callId ? `&cid=${encodeURIComponent(callId)}` : "";
  const targetUrl = isFriend
    ? "/contacts"
    : chatId
    ? isCall
      ? `/call/${encodeURIComponent(chatId)}?v=${isVideo ? "1" : "0"}${autoAns}${cidQuery}`
      : `/c/${encodeURIComponent(chatId)}`
    : "/";

  event.waitUntil(
    Promise.all([
      cleanupNotifs,
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          if ("focus" in client) {
            client.focus();
            client.postMessage({
              type: isCall ? "INCOMING_CALL_PUSH" : isFriend ? "OPEN_CONTACTS" : "OPEN_CHAT",
              chatId,
              callId,
              video: isVideo,
              autoAnswer: event.action === "answer",
            });
            return;
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      }),
    ])
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SET_BADGE" && self.registration && self.registration.setAppBadge) {
    const count = Number(event.data.count || 0);
    if (count > 0) self.registration.setAppBadge(count).catch(() => {});
    else if (self.registration.clearAppBadge) self.registration.clearAppBadge().catch(() => {});
  }
});
