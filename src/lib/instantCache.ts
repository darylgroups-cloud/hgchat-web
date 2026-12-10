// Bộ đệm Stale-While-Revalidate chỉ lưu metadata phòng/danh bạ (không lưu nội dung tin nhắn vào localStorage)
const CACHE_PREFIX = "hg_swr_v2:";
const CACHEABLE_PATHS = ["/api/chats", "/api/contacts", "/api/users", "/api/friends", "/api/conversations", "/api/me"];

function isCacheableGet(url: string, method: string): boolean {
  if (method.toUpperCase() !== "GET") return false;
  if (url.includes("/messages") || url.includes("/e2ee")) return false;
  return CACHEABLE_PATHS.some((p) => url.includes(p));
}

function isMutation(url: string, method: string): boolean {
  if (method.toUpperCase() === "GET") return false;
  return CACHEABLE_PATHS.some((p) => url.includes(p));
}

export function installInstantApiCache(): void {
  if (typeof window === "undefined" || (window as unknown as { __hgInstantCacheInstalled?: boolean }).__hgInstantCacheInstalled) return;
  (window as unknown as { __hgInstantCacheInstalled?: boolean }).__hgInstantCacheInstalled = true;

  try {
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith("hg_swr_v1:")) localStorage.removeItem(k);
    });
  } catch {}

  const origFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method || (typeof input !== "string" && !(input instanceof URL) ? input.method : "GET") || "GET";

    if (isMutation(url, method)) {
      try {
        Object.keys(localStorage).forEach((k) => {
          if (k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
        });
      } catch {}
      return origFetch(input, init);
    }

    if (!isCacheableGet(url, method)) {
      return origFetch(input, init);
    }

    const cacheKey = CACHE_PREFIX + url;
    let cachedText: string | null = null;
    try {
      cachedText = localStorage.getItem(cacheKey);
    } catch {}

    const networkPromise = origFetch(input, init).then(async (res) => {
      if (res.ok) {
        try {
          const clone = res.clone();
          const text = await clone.text();
          if (text && text.length < 300_000) {
            localStorage.setItem(cacheKey, text);
          }
        } catch {}
      }
      return res;
    });

    if (cachedText) {
      networkPromise.catch(() => {});
      return new Response(cachedText, {
        status: 200,
        headers: { "Content-Type": "application/json", "X-HG-Cache": "HIT" },
      });
    }

    return networkPromise;
  };
}
