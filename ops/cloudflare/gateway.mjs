import { animePage } from "./anime-page.mjs";

// Keep parity with vercel.json; the migration tests reject header drift.
export const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'sha256-hA9h0mFxF7rclMFMsE1SZCP1n4mm1nSOs9gKz/CtRI8=' 'sha256-QCjso4GWVMC69BkElJvjQiahLPp4vxeXIyhPUKDnxu8=' 'sha256-VlnB/S6GGrNvJKQ7freBUmun+YC+MskMWeV+0Sb8Fs8=' 'sha256-D29ysPpLPLXNqSlWduBO0jBww5BP9IDK4PubMT544BQ=' 'sha256-C1/H2Z26aBqWIlPNsAQrLJdkTR6jFhNDJXBrhJ/tTXM=' 'sha256-I+FpYb1eT96tI7739cJ7Lyd7SsWUIEZvzy8rCxvDR70=' 'sha256-vZD/MNhr+ITLFwFTtEa1xJGpLkGGmgpA9WsGjOLMelE=' https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.108.1/dist/umd/supabase.js https://cdn.jsdelivr.net/npm/artplayer@5.4.0/dist/artplayer.js https://cdn.jsdelivr.net/npm/hls.js@1.6.16/dist/hls.min.js https://cdn.jsdelivr.net/npm/megajs@1.3.10/dist/main.browser-umd.js https://www.gstatic.com https://cdn.vercel-insights.com; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob: http: https:; media-src 'self' blob: http: https:; connect-src 'self' http: https: ws: wss:; frame-src 'self' http: https: blob:; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "autoplay=*, fullscreen=*, picture-in-picture=*, camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), xr-spatial-tracking=()"
};
const PUBLIC_CACHE_TTLS = new Map([
  ["/api/image", 86400],
  ["/api/catalog", 300],
  ["/api/skip-times", 300],
  ["/api/tmdb/search", 300],
  ["/api/tmdb/tv", 300],
  ["/api/tmdb/season", 300],
  ["/api/anilist/airing", 120],
  ["/api/animeav1/latest", 60]
]);
// The image proxy returns the same public, immutable bytes whatever cookies the
// browser holds, and never reads them. Cloudflare's own cf_clearance cookie rides
// on every service-worker image fetch, so treating it as "private" made every
// hero a container request - and, with the container cold, a blank background.
const COOKIE_INDEPENDENT_PATHS = new Set(["/api/image"]);
// The catalog is megabytes and rarely changes between visits. A browser that
// already holds the current one is answered 304 from the shared copy. Only tags
// in the form catalogEtag() issues qualify; any other validator is still private.
const REVALIDATED_PATHS = new Set(["/api/catalog"]);
const CATALOG_ETAG = /^W\/"[\w-]{27}"$/;
const METADATA_CACHE_PATHS = new Set(["/api/tmdb/search", "/api/tmdb/tv", "/api/tmdb/season",
  "/api/anilist/airing", "/api/animeav1/latest"]);
const CACHE_POLICY_HEADER = "X-Zenkai-Cache-Policy";
const CACHE_STORED_HEADER = "X-Zenkai-Cache-Stored-At";
const CACHE_EXPIRY_HEADER = "X-Zenkai-Cache-Expires-At";
const METADATA_CACHE_MAX_BYTES = 256 * 1024;
const HOP_HEADERS = ["host", "connection", "keep-alive", "transfer-encoding", "upgrade",
  "proxy-authorization", "proxy-authenticate", "trailer", "te"];

// For the script Cloudflare adds to pages on their way out. Ours go by hash (scripts/update-csp.mjs).
function policyWithNonce() {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  return SECURITY_HEADERS["Content-Security-Policy"].replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`);
}

function secureResponse(response, extraHeaders = {}, encodeBody = "automatic") {
  const headers = new Headers(response.headers);
  for (const name of [CACHE_POLICY_HEADER, CACHE_STORED_HEADER, CACHE_EXPIRY_HEADER]) headers.delete(name);
  for (const [name, value] of Object.entries({ ...SECURITY_HEADERS,
    "X-Robots-Tag": "noindex, nofollow", ...extraHeaders })) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers, encodeBody });
}

function errorResponse(status, error, extraHeaders = {}) {
  return secureResponse(Response.json({ ok: false, error }, { status }), {
    "Cache-Control": "no-store", ...extraHeaders
  });
}

function answerRevalidation(request, url, response) {
  if (!REVALIDATED_PATHS.has(url.pathname) || response.status !== 200) return response;
  const held = request.headers.get("if-none-match");
  if (!held || held !== response.headers.get("etag")) return response;
  // Never awaited: a cloned stream's cancel waits for the copy being cached.
  void response.body?.cancel().catch(() => {});
  const headers = new Headers(response.headers);
  for (const name of ["content-length", "content-encoding", "content-type"]) headers.delete(name);
  return new Response(null, { status: 304, headers });
}

export function isScannerPath(pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return true; }
  return /(?:^|\/)(?:\.env[^/]*|\.git|wp-admin|wp-includes|vendor|cgi-bin)(?:\/|$)/i.test(decoded)
    || /\/(?:wp-login\.php|xmlrpc\.php)$/i.test(decoded);
}

// Maintenance routes of the local server. They never leave the edge, whatever
// the backend behind it would answer.
const OWNER_ONLY_PATHS = new Set(["/api/apply-update", "/api/refresh-daily", "/api/adult/debug", "/api/anipub/debug-page"]);

export function isOwnerOnlyPath(pathname) {
  try { return OWNER_ONLY_PATHS.has(decodeURIComponent(pathname).toLowerCase().replace(/\/+$/, "")); } catch { return true; }
}

function backendOrigin(env, incoming) {
  const backend = new URL(env.BACKEND_ORIGIN);
  if (backend.protocol !== "https:" || backend.username || backend.password
    || backend.pathname !== "/" || backend.search || backend.hash
    || backend.hostname === incoming.hostname) throw new Error("Invalid backend origin");
  return backend;
}

function publicCacheRequest(request, url) {
  return request.method === "GET" && PUBLIC_CACHE_TTLS.has(url.pathname)
    && !["authorization", "cookie", "range", "if-none-match", "if-modified-since"]
      .some((key) => request.headers.has(key) && !(key === "cookie" && COOKIE_INDEPENDENT_PATHS.has(url.pathname))
        && !(key === "if-none-match" && REVALIDATED_PATHS.has(url.pathname)
          && CATALOG_ETAG.test(request.headers.get(key))))
    && !/\b(?:no-cache|no-store|max-age\s*=\s*0)\b/i.test(request.headers.get("cache-control") || "")
    && !/\bno-cache\b/i.test(request.headers.get("pragma") || "")
    && ![...url.searchParams.keys()].some((key) => /^(?:refresh|force|nocache|no-cache|bypass)$/i.test(key));
}

export function publicCacheTtl(response, pathname) {
  if (response.status !== 200 || response.headers.has("set-cookie")) return 0;
  const policy = response.headers.get("cache-control") || "";
  if (!/(?:^|,)\s*public\b/i.test(policy) || /\b(?:private|no-store|no-cache)\b/i.test(policy)) return 0;
  const vary = (response.headers.get("vary") || "").split(",").map((value) => value.trim().toLowerCase());
  if (vary.some((value) => value && value !== "accept-encoding")) return 0;
  const type = response.headers.get("content-type") || "";
  if (pathname === "/api/image" ? !/^image\//i.test(type) : !/application\/json/i.test(type)) return 0;
  const length = Number(response.headers.get("content-length"));
  if (response.headers.has("content-length")) {
    if (!Number.isSafeInteger(length) || length <= 0 || length > 16 * 1024 * 1024) return 0;
  } else if (!METADATA_CACHE_PATHS.has(pathname)) return 0;
  const maxAge = Number(policy.match(/(?:^|,)\s*(?:s-maxage)=(\d+)/i)?.[1]
    ?? policy.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1] ?? 0);
  const age = Math.max(0, Number(response.headers.get("age")) || 0);
  return Math.max(0, Math.min(maxAge, PUBLIC_CACHE_TTLS.get(pathname) || 0) - age);
}

async function successfulPublicMetadata(response, pathname) {
  if (!METADATA_CACHE_PATHS.has(pathname)) return true;
  if (Number(response.headers.get("content-length")) > METADATA_CACHE_MAX_BYTES) return false;
  // Chunked JSON has no declared length; bound decoded public metadata off the response path. Never buffer media/catalogs.
  const reader = response.clone().body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > METADATA_CACHE_MAX_BYTES) { void reader.cancel().catch(() => {}); return false; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    if (payload?.ok !== true || payload.configured === false || payload.unavailable || payload.stale || payload.notFound) return false;
    if (pathname === "/api/tmdb/tv") return Boolean(payload.show && typeof payload.show === "object" && !Array.isArray(payload.show));
    const items = pathname === "/api/tmdb/season" ? payload.season?.episodes
      : pathname === "/api/tmdb/search" ? payload.results : payload.items;
    return Array.isArray(items) && items.length > 0;
  } catch { return false; }
  finally { reader.releaseLock(); }
}

function forwardHeaders(request, production) {
  const headers = new Headers(request.headers);
  const connectionHeaders = (headers.get("connection") || "").split(",").map((value) => value.trim()).filter(Boolean);
  const clientIp = request.cf ? headers.get("cf-connecting-ip") : null;
  for (const name of [...HOP_HEADERS, ...connectionHeaders,
    "forwarded", "x-forwarded-for", "x-real-ip", "x-forwarded-host", "x-forwarded-proto", "cf-connecting-ip"]) headers.delete(name);
  if (clientIp) headers.set("x-forwarded-for", clientIp);
  headers.set("x-zenkai-gateway", production ? "cloudflare-production" : "cloudflare-staging");
  return headers;
}

export async function handleGateway(request, env, ctx, { fetchImpl = fetch, cache = globalThis.caches?.default, containerMedia = false, production = false } = {}) {
  const url = new URL(request.url);
  if (isScannerPath(url.pathname) || isOwnerOnlyPath(url.pathname)) return errorResponse(404, "Not found");
  if (!production && (url.hostname === "zenkaitv.com" || url.hostname === "www.zenkaitv.com")) {
    return errorResponse(503, "This configuration is staging-only");
  }
  if (url.pathname !== "/api" && !url.pathname.startsWith("/api/")) {
    const asset = await animePage(request, env.ASSETS) || await env.ASSETS.fetch(request);
    // Machine-readable discovery files: the single-page fallback would answer a
    // missing one with the home page, which clients then report as malformed.
    if (url.pathname.startsWith("/.well-known/") && (asset.headers.get("content-type") || "").includes("text/html")) {
      void asset.body?.cancel().catch(() => {});
      return errorResponse(404, "Not found");
    }
    return secureResponse(asset, asset.ok && (asset.headers.get("content-type") || "").includes("text/html") ? { "Content-Security-Policy": policyWithNonce() } : {});
  }
  let backend;
  try { backend = backendOrigin(env, url); } catch { return errorResponse(503, "Staging backend is not configured safely"); }
  backend.pathname = url.pathname;
  backend.search = url.search;

  // Keep video bytes on the established media backend during the free staging phase.
  if (url.pathname === "/api/source") {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,HEAD,OPTIONS",
      "Access-Control-Allow-Headers": "Range, Content-Type",
      "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
      "Cache-Control": "no-store"
    };
    if (request.method === "OPTIONS") return secureResponse(new Response(null, { status: 204 }), cors);
    if (request.method !== "GET" && request.method !== "HEAD") return errorResponse(405, "Method not allowed", { Allow: "GET, HEAD, OPTIONS" });
    if (!containerMedia) return secureResponse(new Response(null, { status: 307, headers: { Location: backend.href } }), cors);
  }
  const cacheable = publicCacheRequest(request, url);
  const keyUrl = new URL(url);
  // Cache API bodies lose fetch's compressed-stream passthrough metadata.
  // Isolate encodings and return cached bytes without compressing them twice.
  keyUrl.searchParams.sort();
  keyUrl.searchParams.append("__zenkai_gateway_encoding_v2", request.headers.get("accept-encoding") || "identity");
  const key = cacheable ? new Request(keyUrl.href, { method: "GET" }) : null;
  if (key && cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const policy = hit.headers.get(CACHE_POLICY_HEADER);
        const storedAt = Number(hit.headers.get(CACHE_STORED_HEADER));
        const expiresAt = Number(hit.headers.get(CACHE_EXPIRY_HEADER));
        if (policy && storedAt > 0 && expiresAt > Date.now()) {
          // Zone Browser TTL can rewrite cached Cache-Control. Keep origin policy and hard expiry separate.
          return answerRevalidation(request, url, secureResponse(hit, { "X-Zenkai-Gateway-Cache": "HIT", "Cache-Control": policy,
            Age: String(Math.max(Number(hit.headers.get("age")) || 0,
              Math.floor((Date.now() - storedAt) / 1000))) }, "manual"));
        }
        // A cloned stream's cancel promise can wait for other consumers. Do not delay the fresh fetch.
        void hit.body?.cancel().catch(() => {});
      }
    } catch { /* Cache availability must not block the existing API. */ }
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal.addEventListener("abort", abort, { once: true });
  if (request.signal.aborted) abort();
  const timer = setTimeout(abort, containerMedia ? 60000 : 30000);
  const cleanup = () => {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
  };
  const started = performance.now();
  const mediaId = containerMedia && url.pathname === "/api/source" ? crypto.randomUUID() : "";
  const outbound = forwardHeaders(request, production);
  outbound.delete("x-zenkai-media-id");
  // The shared copy needs the whole body even when this visitor does not.
  if (cacheable) outbound.delete("if-none-match");
  // A shared cache entry must not be built from one visitor's cookies.
  if (COOKIE_INDEPENDENT_PATHS.has(url.pathname)) outbound.delete("cookie");
  if (mediaId) outbound.set("x-zenkai-media-id", mediaId);
  let upstream;
  try {
    const init = {
      method: request.method, headers: outbound,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual", signal: controller.signal
    };
    try {
      upstream = await fetchImpl(backend.href, init);
    } catch (error) {
      // An interrupted container call needs a fresh stub. Only replay a fast
      // disconnect on these read-only lookups, within the original deadline.
      // HTTP errors (including rate limits) and playback never take this path.
      if (!containerMedia || request.method !== "GET" || controller.signal.aborted
        || error?.overloaded || error?.retryable === false || error?.name === "AbortError"
        || performance.now() - started > 1000 || request.headers.has("authorization")
        || !["/api/anilist/media", "/api/tmdb/tv", "/api/tmdb/season"].includes(url.pathname)) throw error;
      upstream = await fetchImpl(backend.href, init);
    }
  } catch {
    cleanup();
    // Only a failed controller call for the shared health check can enter
    // startup recovery. Preserve actual upstream responses and cancellations.
    if (containerMedia && request.method === "GET" && url.pathname === "/api/health" && !controller.signal.aborted) {
      return errorResponse(503, "Backend temporarily unavailable", {
        "Retry-After": "10", "X-Zenkai-Backend-State": "starting",
        "X-Zenkai-Startup": JSON.stringify({ phase: "controller-unreachable" })
      });
    }
    return errorResponse(controller.signal.aborted ? 504 : 502, "Backend temporarily unavailable", { "Retry-After": "10" });
  } finally {
    clearTimeout(timer);
    if (!containerMedia) request.signal.removeEventListener("abort", abort);
  }
  if ((!containerMedia || url.pathname !== "/api/source") && /^(?:video\/|audio\/)|mpegurl/i.test(upstream.headers.get("content-type") || "")) {
    cleanup();
    await upstream.body?.cancel();
    return errorResponse(502, "Media delivery must use the existing media backend");
  }
  const headers = new Headers(upstream.headers);
  if (mediaId) {
    const correlated = headers.get("x-zenkai-media-id") === mediaId;
    headers.set("X-Zenkai-Media-Id", mediaId);
    headers.set("X-Zenkai-Media-Relay", correlated ? "correlated" : "untraced");
    if (!correlated) headers.delete("x-zenkai-media");
    if (request.headers.has("range")) {
      headers.set("Cache-Control", "private, no-store");
      if (upstream.ok && /^text\/html\b/i.test(headers.get("content-type") || "")) {
        cleanup();
        void upstream.body?.cancel().catch(() => {});
        return errorResponse(502, "Invalid media response", {
          "X-Zenkai-Media-Id": mediaId, "X-Zenkai-Media-Relay": "gateway-html", "X-Zenkai-Gateway-Cache": "BYPASS"
        });
      }
    }
  }
  for (const name of HOP_HEADERS) headers.delete(name);
  for (const name of [CACHE_POLICY_HEADER, CACHE_STORED_HEADER, CACHE_EXPIRY_HEADER]) headers.delete(name);
  const location = headers.get("location");
  if (location) {
    const redirect = new URL(location, backend);
    if (redirect.origin === backend.origin) headers.set("location", redirect.pathname + redirect.search + redirect.hash);
  }
  // Reading a Fetcher stream yields decoded bytes. Automatic encoding preserves
  // Content-Encoding when the cancellable wrapper no longer carries passthrough metadata.
  let body = upstream.body;
  if (containerMedia && body) {
    const reader = body.getReader();
    body = new ReadableStream({
      async pull(stream) {
        try {
          const result = await reader.read();
          if (result.done) { cleanup(); stream.close(); }
          else stream.enqueue(result.value);
        } catch (error) { cleanup(); stream.error(error); }
      },
      async cancel(reason) {
        abort();
        cleanup();
        await reader.cancel(reason);
      }
    });
  } else cleanup();
  const response = secureResponse(new Response(body, { status: upstream.status, headers }), {
    "X-Zenkai-Gateway-Cache": cacheable ? "MISS" : "BYPASS",
    "Server-Timing": `gateway;dur=${Math.round(performance.now() - started)}`
  });
  const ttl = cacheable ? publicCacheTtl(response, url.pathname) : 0;
  if (ttl && cache && ctx?.waitUntil) {
    const cached = response.clone();
    const storedAt = Date.now();
    cached.headers.set(CACHE_POLICY_HEADER, response.headers.get("cache-control"));
    // Carry upstream Age forward rather than granting a second full browser freshness window.
    cached.headers.set(CACHE_STORED_HEADER, String(storedAt - (Math.max(0, Number(response.headers.get("age")) || 0) * 1000)));
    cached.headers.set(CACHE_EXPIRY_HEADER, String(storedAt + ttl * 1000));
    cached.headers.set("cache-control", `public, max-age=${ttl}, s-maxage=${ttl}`);
    cached.headers.delete("server-timing");
    ctx.waitUntil((async () => {
      if (await successfulPublicMetadata(cached, url.pathname)) await cache.put(key, cached);
      else await cached.body?.cancel();
    })().catch(() => {}));
  }
  return cacheable ? answerRevalidation(request, url, response) : response;
}

export default { fetch: handleGateway };
