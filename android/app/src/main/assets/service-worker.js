const CACHE_NAME = "zenkaitv-v1081";
const ADULT_CATALOG_CACHE = "zenkaitv-adult-catalog-v1";
// Remote artwork lives in its OWN cache that survives version bumps. It used
// to share CACHE_NAME, so every deploy wiped every poster and the app
// re-downloaded all artwork from scratch.
const IMAGE_CACHE = "zenkaitv-images-v1";
const IMAGE_CACHE_MAX = 500;
// The page requests these WITH the cache-busting query (logo-mark-128.webp?v=NNN),
// so precaching the bare path never matched a single request - the whole precache
// was dead weight. Derive the version from CACHE_NAME so the two can never drift.
const ASSET_VERSION = CACHE_NAME.split("-v").pop() || "";
const versioned = (path) => (ASSET_VERSION ? path + "?v=" + ASSET_VERSION : path);
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./offline.html",
  "./manifest.webmanifest",
  versioned("./logo-mark-128.webp"),
  versioned("./logo-round-192.webp"),
  versioned("./logo-wordmark-480.webp"),
  versioned("./hero-backdrop-placeholder.webp"),
  // These are needed only after an episode is opened, but caching the existing
  // files during shell installation removes the player document plus two asset
  // round trips from first-play startup.
  versioned("./player/player.html"),
  versioned("./player/player.css"),
  versioned("./player/mp4-remux.js"),
  versioned("./player/mse-session.js"),
  versioned("./player/preview-worker.js"),
  versioned("./player/player.js")
];

// Caches only the shell assets that are not already stored, one at a time, and
// swallows individual failures.
//
// Per-asset (never cache.addAll): addAll is all-or-nothing, so a single 404
// rejects the install, the new worker never activates, and the client stays on
// the OLD worker forever - a genuine way to pin users on a stale shell.
//
// The cost of that tolerance is that a network blip during install leaves the
// offline shell incomplete, and install does not run again until the next
// version bump - so a user could sit for a whole release cycle with no cached
// offline.html. Activation therefore runs this a second time. The match() check
// makes the common case free: assets already cached by install are not
// re-requested, so the retry costs nothing when nothing is missing.
function cacheMissingShellAssets() {
  return caches.open(CACHE_NAME).then((cache) =>
    // One keys() call, compared on absolute URLs. Per-asset cache.match() with
    // these relative paths did not resolve reliably inside the worker and left
    // the whole precache empty, so presence is decided against the cache's own
    // request URLs instead - which is also one IDB round trip rather than eight.
    cache.keys().then((existing) => {
      const have = new Set(existing.map((request) => request.url));
      return Promise.all(SHELL_ASSETS.map((asset) => {
        const href = new URL(asset, self.location.href).href;
        if (have.has(href)) return null;          // already stored: no re-download
        return cache.add(asset).catch(() => {});  // one failure must not reject the batch
      }));
    })
  ).catch(() => {});
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheMissingShellAssets());
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      // Generation cleanup first, so the retry below refills the CURRENT cache
      // and never resurrects an old one. IMAGE_CACHE is unversioned and kept.
      Promise.all(keys.filter((key) => ![CACHE_NAME, IMAGE_CACHE, ADULT_CATALOG_CACHE].includes(key)).map((key) => caches.delete(key)))
    ).then(cacheMissingShellAssets)
  );
  // Claimed synchronously: clients are taken over immediately whether or not the
  // refill succeeds, so a failing asset can never hold up activation.
  self.clients.claim();
});

// Keep the artwork cache bounded (FIFO): drop the oldest entries past the cap.
let trimPending = null;
function trimImageCache(cache) {
  if (trimPending) return trimPending;
  trimPending = cache.keys().then((keys) => {
    const excess = keys.length - IMAGE_CACHE_MAX;
    if (excess > 0) return Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
  }).catch(() => {}).then(() => { trimPending = null; });
  return trimPending;
}

async function readCacheEntry(name, request) {
  try {
    const cache = await caches.open(name);
    return { cache, cached: await cache.match(request) };
  } catch {
    return { cache: null, cached: null };
  }
}

function isCacheableResponse(response) {
  return response.status === 200
    && !(response.headers.get("Vary") || "").split(",").some((value) => value.trim() === "*");
}

function isArtworkResponse(response) {
  return response && isCacheableResponse(response)
    && /^image\//i.test(response.headers.get("Content-Type") || "");
}

// A 200 image/* response can still be cut off mid-transfer (a container
// restart while a transcode streams). Cache Storage would then pin a file that
// never decodes, across deploys and "clear cached images". Only whole files are
// stored or served: the declared length, the RIFF size or the format's end
// marker must match the bytes actually received.
function artworkBytesAreComplete(bytes, declaredLength) {
  const length = bytes.length;
  if (!length) return false;
  if (declaredLength && Number(declaredLength) !== length) return false;
  const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
  if (length >= 12 && ascii(0, 4) === "RIFF") {
    const riffSize = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
    return riffSize + 8 === length;
  }
  if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
    for (let i = length - 2; i >= Math.max(2, length - 64); i -= 1) {
      if (bytes[i] === 0xFF && bytes[i + 1] === 0xD9) return true;
    }
    return false;
  }
  if (length >= 8 && bytes[0] === 0x89 && ascii(1, 4) === "PNG") return ascii(Math.max(0, length - 8), length - 4) === "IEND";
  if (ascii(0, 3) === "GIF") return bytes[length - 1] === 0x3B;
  return true;
}

async function artworkResponseIsComplete(response) {
  try {
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    return artworkBytesAreComplete(bytes, response.headers.get("Content-Length"));
  } catch {
    return false;
  }
}

// The HTTP cache can hold the same cut-off file: /api/image is immutable for a
// year, so a plain refetch would be answered from it. One incomplete artwork
// download is therefore retried with cache: "reload", which skips the browser's
// HTTP cache and replaces its entry with the whole file.
function fetchCompleteArtwork(request) {
  return fetch(request).then(async (response) => {
    if (!isArtworkResponse(response) || await artworkResponseIsComplete(response)) return response;
    return fetch(request.url, { cache: "reload", credentials: "same-origin" }).catch(() => response);
  });
}

// Storage is optional: neither quota errors nor unsupported cache responses
// may replace a successful download or cause a second network request.
function storeResponse(event, cachePromise, request, response, trim = false) {
  if (!cachePromise || !isCacheableResponse(response)) return;
  const copy = response.clone();
  event.waitUntil(Promise.resolve(cachePromise).then(async (cache) => {
    if (!cache) return;
    if (trim && !(await artworkResponseIsComplete(copy))) return;
    await cache.put(request, copy);
    if (trim) await trimImageCache(cache);
  }).catch(() => {}));
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  // The player document is immutable for one asset generation, but iframe loads
  // are navigation requests and therefore used to miss the versioned cache-first
  // branch below. Serve the canonical cached HTML for every source/title query;
  // location.search remains the requested URL, so player.js still receives the
  // correct episode while the document itself opens without a network wait.
  if (
    event.request.mode === "navigate"
    && url.origin === self.location.origin
    && url.pathname === "/player/player.html"
    && url.searchParams.get("v") === ASSET_VERSION
  ) {
    event.respondWith(
      readCacheEntry(CACHE_NAME, versioned("./player/player.html")).then(({ cache, cached }) => {
        if (cached) return cached;
        const shellKey = versioned("./player/player.html");
        return fetch(shellKey).then((response) => {
          storeResponse(event, cache, shellKey, response);
          return response;
        });
      }).catch(() => fetch(event.request))
    );
    return;
  }

  // Navigation requests: network-first, offline fallback
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(() => caches.match("./offline.html"))
    );
    return;
  }

  // The optimized same-origin artwork endpoint is immutable by its full URL.
  // Keep it in the persistent image cache so returning to a season does not
  // resize and download the same backdrop and episode stills again.
  //
  // CACHE-FIRST, with no background revalidation. The response carries
  // Cache-Control: public, max-age=31536000, immutable, and the URL is content
  // addressed - src, w and q are all in the query string - so the bytes behind a
  // given URL can never change. Revalidating it could only ever re-fetch the
  // identical image.
  //
  // This is NOT a request saving on a warm load, and it is worth being exact
  // about that: the stale-while-revalidate branch it replaces called fetch(),
  // which the browser's own HTTP cache satisfied locally because the response is
  // immutable. A controlled A/B on the dev server - same page, same warm image
  // cache, old worker vs new - moved the origin's request counter by the same 11
  // API requests either way, and Chrome reports every entry as deliveryType
  // "cache-storage" with transferSize 0.
  //
  // What it removes is a failure mode. Cache Storage is durable; the HTTP cache
  // is small and volatile. A browser that has evicted the HTTP entry but kept the
  // Cache Storage one would issue a real network request per cached image per
  // load - ~200 on the home page - each able to miss the edge and wake the
  // function that re-runs the sharp transcode. It also drops a fetch(), a
  // cache.put() and a trimImageCache() per image per load on the client.
  //
  // A URL that is not cached still goes to the network exactly as before.
  if (url.origin === self.location.origin && url.pathname === "/api/image") {
    event.respondWith(
      readCacheEntry(IMAGE_CACHE, event.request).then(({ cache, cached }) => {
        // Old workers cached empty 204 responses; do not pin those across deploys.
        // Earlier workers could also store a truncated transcode: evict it.
        const usable = isArtworkResponse(cached)
          ? artworkResponseIsComplete(cached).then((complete) => {
            if (!complete) cache?.delete(event.request).catch(() => {});
            return complete;
          })
          : Promise.resolve(false);
        return usable.then((complete) => complete ? cached : fetchCompleteArtwork(event.request).then((response) => {
          if (isArtworkResponse(response)) storeResponse(event, cache, event.request, response, true);
          return response;
        }).catch(() => new Response("", { status: 503 })));
      })
    );
    return;
  }

  // Other API calls: network-only (always fresh)
  if (url.pathname.startsWith("/api/")) {
    // Preserve network/cancellation failures instead of inventing a provider HTTP 503.
    event.respondWith(fetch(event.request));
    return;
  }

  // Versioned static assets (?v=NNN): cache-first (they are immutable by URL).
  // Checks for a real `v` parameter: the old url.search.includes("v=") also
  // matched things like ?rev=2 and pinned them as permanently immutable.
  if (url.origin === self.location.origin && url.searchParams.has("v")) {
    event.respondWith(
      caches.match(event.request).catch(() => null).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          if (isCacheableResponse(response)) storeResponse(event, caches.open(CACHE_NAME), event.request, response);
          return response;
        }).catch(() =>
          // NEVER fall back to offline.html here. This branch serves .js and .css;
          // returning an HTML page makes the browser parse "<!doctype html>" as
          // JavaScript ("Unexpected token '<'"), so one failed asset took the whole
          // app down with a syntax error instead of degrading to a missing file.
          new Response("/* ZenkaiTV: asset unavailable offline */", {
            status: 503,
            statusText: "Offline",
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          })
        );
      })
    );
    return;
  }

  // External images and CDN resources: stale-while-revalidate
  if (url.origin !== self.location.origin) {
    event.respondWith(
      readCacheEntry(IMAGE_CACHE, event.request).then(({ cache, cached }) => {
        const networkFetch = fetch(event.request).then((response) => {
          storeResponse(event, cache, event.request, response, true);
          return response;
        }).catch(() => cached);
        // Serve the cached copy immediately when we have one; only revalidate
        // in the background so repeat visits do not re-request every poster.
        if (cached) event.waitUntil(networkFetch.then(() => {}));
        return cached || networkFetch;
      })
    );
    return;
  }

  // Everything else: network-first with cache fallback
  event.respondWith(
    fetch(event.request).catch((error) => {
      if (error?.name === "AbortError" || event.request.signal?.aborted) throw error;
      return caches.match(event.request).then((cached) => {
        if (cached) return cached;
        // Only a document may fall back to the offline page - see above.
        if (event.request.destination === "document") return caches.match("./offline.html");
        return new Response("", { status: 503, statusText: "Offline" });
      });
    })
  );
});

self.addEventListener("message", (event) => {
  // Lets the page compare the worker's generation against the one its HTML was
  // built for, so a mismatch is observable instead of silent. Reported only - the
  // page must not force a reload on it (that is how update loops start).
  if (event.data?.type === "GET_VERSION") {
    event.ports?.[0]?.postMessage({ cacheName: CACHE_NAME, assetVersion: ASSET_VERSION });
    return;
  }
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
  if (event.data?.type === "CLEAR_CACHE") {
    event.waitUntil(caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))));
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag === "animetv-update-check") {
    event.waitUntil(fetch("/api/check-update").catch(() => null));
  }
});
