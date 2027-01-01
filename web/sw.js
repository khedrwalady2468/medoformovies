const CACHE = "movies-v3";
const SHELL = [
  "/", "/index.html", "/search.html", "/item.html", "/room.html", "/login.html", "/offline.html",
  "/styles.css", "/app.js", "/search.js", "/item.js", "/room.js", "/login.js", "/config.js",
  "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/favicon-32.png",
];
const SHELL_PATHS = new Set(SHELL);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

function fetchWithTimeout(request, ms) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; reject(new Error("timeout")); }
    }, ms);
    fetch(request).then((res) => {
      if (!done) { done = true; clearTimeout(timer); resolve(res); }
    }).catch((err) => {
      if (!done) { done = true; clearTimeout(timer); reject(err); }
    });
  });
}

async function cachePut(request, response) {
  try {
    const c = await caches.open(CACHE);
    await c.put(request, response);
  } catch { /* quota / opaque */ }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Never touch: non-GET, cross-origin (includes archive.org / media), Range requests.
  if (request.method !== "GET") return;
  if (request.headers.has("range")) return;
  if (url.origin !== self.location.origin) return;
  // Auth and WebSocket endpoints: direct to network, never cached.
  if (url.pathname.startsWith("/api/auth") || url.pathname.startsWith("/api/ws")) return;
  // APK download area: never cache large files in the SW.
  if (url.pathname.startsWith("/dl/")) return;

  // Navigations: network-first, 3s timeout, cached page, then /offline.html
  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const fresh = await fetchWithTimeout(request, 3000);
        if (fresh && fresh.ok) await cachePut(request, fresh.clone());
        return fresh;
      } catch {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        const off = await caches.match("/offline.html");
        return off || new Response("مفيش نت", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
    })());
    return;
  }

  // Static shell: stale-while-revalidate
  if (SHELL_PATHS.has(url.pathname) || url.pathname.startsWith("/icons/")) {
    event.respondWith((async () => {
      const cached = await caches.match(request, { ignoreSearch: true });
      const network = fetch(request).then(async (res) => {
        if (res && res.ok) await cachePut(request, res.clone());
        return res;
      }).catch(() => null);
      if (cached) { event.waitUntil(network); return cached; }
      const fresh = await network;
      return fresh || new Response("", { status: 504 });
    })());
    return;
  }

  // Catalog GET APIs: network-first, successful responses cached for 1 day (stale served on failure)
  if (
    url.pathname === "/api/catalog/rows" ||
    url.pathname.startsWith("/api/catalog/search") ||
    url.pathname.startsWith("/api/catalog/item/")
  ) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        if (fresh && fresh.ok) {
          const headers = new Headers(fresh.headers);
          headers.set("x-cached-at", String(Date.now()));
          try {
            const body = await fresh.clone().blob();
            const toCache = new Response(body, { status: fresh.status, statusText: fresh.statusText, headers });
            await cachePut(request, toCache);
          } catch { /* ignore cache write errors */ }
        }
        return fresh;
      } catch {
        const cached = await caches.match(request);
        if (cached) return cached;
        return new Response(JSON.stringify({ error: "offline" }), {
          status: 503, headers: { "Content-Type": "application/json" },
        });
      }
    })());
    return;
  }

  // Everything else same-origin GET: network with cache fallback
  event.respondWith((async () => {
    try {
      const fresh = await fetch(request);
      if (fresh && fresh.ok && fresh.type === "basic") await cachePut(request, fresh.clone());
      return fresh;
    } catch {
      const cached = await caches.match(request, { ignoreSearch: true });
      return cached || new Response("", { status: 503 });
    }
  })());
});
