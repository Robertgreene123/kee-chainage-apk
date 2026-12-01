/* KEE Chainage Earth v8.0 — 100% Offline iPhone/Web PWA Service Worker */
const SHELL_CACHE = "kee-chainage-v8-shell";
const TILE_CACHE = "kee-chainage-v8-tiles";

const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./earth-app.js",
  "./geo-engine.js",
  "./alignment-data.js",
  "./structures-data.js",
  "./manifest.json",
  "./tile-manifest.json",
  "./vendor/leaflet.css",
  "./vendor/leaflet.js",
  "./vendor/leaflet-rotate.js",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== TILE_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isTile = url.pathname.includes("/tiles/");
  const targetCacheName = isTile ? TILE_CACHE : SHELL_CACHE;

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;

      return fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(targetCacheName).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => {
          if (req.mode === "navigate") {
            return caches.match("./index.html");
          }
          return new Response("", { status: 404, statusText: "Offline" });
        });
    })
  );
});

async function broadcast(msg) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true });
  for (const c of clients) {
    c.postMessage(msg);
  }
}

async function getTileManifest() {
  try {
    const cached = await caches.match("./tile-manifest.json");
    const res = cached || (await fetch("./tile-manifest.json"));
    return await res.json();
  } catch (e) {
    return [];
  }
}

async function countCachedTiles(tileList) {
  const cache = await caches.open(TILE_CACHE);
  const keys = await cache.keys();
  const cachedSet = new Set(keys.map((r) => new URL(r.url).pathname));
  const basePath = new URL("./", self.location.href).pathname;
  let cachedCount = 0;
  const missing = [];
  for (const rel of tileList) {
    const absPath = new URL(rel, self.location.href).pathname;
    if (cachedSet.has(absPath) || cachedSet.has(basePath + rel.replace(/^\.\//, ""))) {
      cachedCount++;
    } else {
      missing.push(rel);
    }
  }
  return { cachedCount, missing };
}

let cachingInProgress = false;

async function cacheAllTiles() {
  if (cachingInProgress) return;
  cachingInProgress = true;
  try {
    const tileList = await getTileManifest();
    const total = tileList.length;
    if (!total) {
      await broadcast({ type: "TILE_CACHE_STATUS", cached: 0, total: 0, ready: false });
      return;
    }

    const { cachedCount, missing } = await countCachedTiles(tileList);
    if (missing.length === 0) {
      await broadcast({ type: "TILE_CACHE_STATUS", cached: total, total, ready: true });
      return;
    }

    const cache = await caches.open(TILE_CACHE);
    let done = cachedCount;
    await broadcast({ type: "TILE_CACHE_PROGRESS", cached: done, total });

    const BATCH = 12;
    for (let i = 0; i < missing.length; i += BATCH) {
      const slice = missing.slice(i, i + BATCH);
      await Promise.all(
        slice.map(async (rel) => {
          try {
            const res = await fetch(rel, { cache: "default" });
            if (res && res.status === 200) {
              await cache.put(rel, res);
              done++;
            }
          } catch (_) {
            // Skip failed tile if signal dropped mid-download; user can resume later
          }
        })
      );
      await broadcast({ type: "TILE_CACHE_PROGRESS", cached: done, total });
    }

    await broadcast({ type: "TILE_CACHE_STATUS", cached: done, total, ready: done >= total });
  } finally {
    cachingInProgress = false;
  }
}

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "CHECK_TILE_CACHE") {
    event.waitUntil(
      (async () => {
        const list = await getTileManifest();
        const { cachedCount } = await countCachedTiles(list);
        await broadcast({
          type: "TILE_CACHE_STATUS",
          cached: cachedCount,
          total: list.length,
          ready: list.length > 0 && cachedCount >= list.length
        });
      })()
    );
  } else if (data.type === "CACHE_ALL_TILES") {
    event.waitUntil(cacheAllTiles());
  }
});
