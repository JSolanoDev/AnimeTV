// Pure utility functions — no DOM or state dependencies.
// readUiPreferences and readAniPubFallbackCache are here because state.js calls them during init.

function readUiPreferences() {
  const defaults = {
    motion: true,
    focusGlow: true,
    autoplayHero: true,
    autoplayNext: true,
    videoPreviews: true,
    defaultVolume: 0.1,
    playerFit: "contain",
    playerEngine: "apk",
    playerQuality: 0,
    worksOrder: "type", // seasons, films and OVAs: "type" | "release"
    metadataDetail: true,
    subtitleTranslation: true,
    titleLanguage: "romaji",  // "english" | "romaji"
    playerInterface: "native" // Artplayer provides the single visible control layer.
  };
  try {
    let parsed = JSON.parse(localStorage.getItem(APP_UI_PREFS_KEY) || "{}");
    const migrationKey = "zenkaitv:migrated-player-interface:v12";
    if (localStorage.getItem(migrationKey) !== "1") {
      parsed.playerInterface = "native";
      parsed.playerEngine = "apk";
      parsed.playerFit = "contain";
      localStorage.setItem(APP_UI_PREFS_KEY, JSON.stringify({ ...defaults, ...parsed }));
      localStorage.setItem(migrationKey, "1");
    }
    return { ...defaults, ...parsed };
  } catch (error) {
    return defaults;
  }
}

function readAniPubFallbackCache() {
  try {
    const cache = JSON.parse(localStorage.getItem(ANIPUB_FALLBACK_CACHE_KEY) || "{}");
    if (!cache.timestamp || Date.now() - cache.timestamp > ANIPUB_FALLBACK_CACHE_TTL) {
      localStorage.removeItem(ANIPUB_FALLBACK_CACHE_KEY);
      return {};
    }
    return cache.items || {};
  } catch (error) {
    return {};
  }
}

/**
 * Return the display title for a show, respecting the user's titleLanguage setting.
 * Falls back gracefully: romaji -> english -> title field -> "Untitled Anime".
 */
function getShowTitle(show) {
  if (!show) return "Untitled Anime";
  // Defensive: a title may be a plain string OR an AniList object
  // ({english, romaji, native}). Always resolve to a string so callers like the
  // weekly schedule (escapeHtml/normalizeTitle) never get an object.
  const asString = (value) => {
    if (typeof value === "string") return value;
    if (value && typeof value === "object") {
      return value.english || value.userPreferred || value.romaji || value.native || "";
    }
    return "";
  };
  // Chinese/Korean/Taiwanese productions first: for those the row's OWN title is
  // already the transliteration ("Shiguang Dailiren III"), so the English name has
  // to come from englishTitle - shipped with the catalogue - or the rule below has
  // nothing better to pick and falls straight back to the transliteration, which is
  // exactly what it was doing.
  const country = String(show.countryOfOrigin || "").toUpperCase();
  const transliterated = country === "CN" || country === "KR" || country === "TW";
  const english = (transliterated ? asString(show.englishTitle) : "")
    || asString(show.title)
    || (show.title && typeof show.title === "object" ? asString(show.title.english) : "");
  const romaji = asString(show.romajiTitle)
    || (show.title && typeof show.title === "object" ? asString(show.title.romaji) : "");
  const pref = (state?.uiPreferences?.titleLanguage) || "english";
  // The romaji preference means "the Japanese title, in latin script". For a
  // Chinese or Korean production AniList's romaji field is a transliteration of
  // the original instead - "Shiguang Dailiren III" rather than "Link Click Season
  // 3" - which is unreadable for most viewers and is not what the preference is
  // asking for. Those use the English title whenever there is one; Japanese
  // titles are untouched.
  const display = pref === "romaji" && !transliterated
    ? romaji || english || "Untitled Anime"
    : english || romaji || "Untitled Anime";
  // Keep the verified series spelling stable when AniList hydration changes casing.
  return /^Dotto[!\s]*Koni-chan$/i.test(display.trim()) ? "Dotto! Koni-chan" : display;
}

function saveAniPubFallbackCache() {
  localStorage.setItem(ANIPUB_FALLBACK_CACHE_KEY, JSON.stringify({
    timestamp: Date.now(),
    items: state.anipubFallbackCache
  }));
}

// The build this page is running, read off the script tag every deploy bumps.
// There is no version constant on the client, but index.html carries ?v=NNN.
let _assetVersionCache;
function currentAssetVersion() {
  if (_assetVersionCache !== undefined) return _assetVersionCache;
  try {
    const src = document.querySelector('script[src*="client.js"]')?.src || "";
    _assetVersionCache = (src.match(/[?&]v=(\d+)/) || [])[1] || "";
  } catch (error) {
    _assetVersionCache = "";
  }
  return _assetVersionCache;
}

function readResponseCache(key, ttl = RESPONSE_CACHE_TTL) {
  try {
    const cached = JSON.parse(localStorage.getItem(`${RESPONSE_CACHE_PREFIX}${key}`) || "null");
    if (!cached?.timestamp || Date.now() - cached.timestamp > ttl) {
      localStorage.removeItem(`${RESPONSE_CACHE_PREFIX}${key}`);
      return null;
    }
    // A payload cached by a DIFFERENT build is stale by definition. main-catalog
    // is held for CATALOG_CACHE_TTL (6 hours), so without this a returning viewer
    // kept the old catalogue for hours after a fix shipped: corrected rows still
    // rendered with their old title, description, artwork and episode data, and a
    // row that had since been re-identified could sit alongside its fixed self and
    // read as a duplicate. Entries written before this existed have no `v` and are
    // dropped once, which is the intended one-time flush on upgrade.
    if (cached.v !== currentAssetVersion()) {
      localStorage.removeItem(`${RESPONSE_CACHE_PREFIX}${key}`);
      return null;
    }
    return cached.data;
  } catch (error) {
    return null;
  }
}

function writeResponseCache(key, data) {
  try {
    localStorage.setItem(`${RESPONSE_CACHE_PREFIX}${key}`, JSON.stringify({
      timestamp: Date.now(),
      v: currentAssetVersion(),
      data
    }));
  } catch (error) {
    // Cache writes are best-effort on Android TV WebView storage.
  }
}

async function timedRequest(label, task) {
  const timeline = globalThis.performance;
  const start = timeline?.now?.();
  try {
    return await task();
  } finally {
    if (start !== undefined && timeline.measure) {
      try {
        timeline.clearMeasures(label);
        timeline.measure(label, { start, end: timeline.now() });
      } catch { /* User Timing options are unavailable on older WebViews. */ }
    }
  }
}

let backendReadyAt = 0;
let backendReadiness = null;
let backendUnavailableUntil = 0;

// Our own server is away, which is what a 503 says.
function backendUnavailableError() {
  return Object.assign(new Error("Backend temporarily unavailable"), { status: 503 });
}

function waitForBackendReadiness(promise, signal) {
  if (signal?.aborted) return Promise.reject(new DOMException("Request cancelled", "AbortError"));
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(new DOMException("Request cancelled", "AbortError")); };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function ensureBackendReady(signal) {
  if (signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
  if (!/^https?:$/.test(new URL(location.href || location.origin).protocol)) return;
  if (backendReadyAt && Date.now() - backendReadyAt < 4 * 60 * 1000) return;
  if (Date.now() < backendUnavailableUntil) throw backendUnavailableError();
  if (!backendReadiness) {
    const controller = new AbortController();
    const probeTimeoutMs = 24000; // Container startup allows 20 seconds plus transport time.
    let timer = window.setTimeout(() => controller.abort(), probeTimeoutMs);
    let retryTimer;
    const startedAt = Date.now();
    const maxStartupWindowMs = 50000;
    const trace = { id: globalThis.crypto?.randomUUID?.(), attempts: [], state: "checking" };
    window.zenkaiLastReadiness = trace;
    // One local check covers a sleeping container; provider timeouts start afterward.
    backendReadiness = (async () => {
      const check = async () => {
        const response = await waitForBackendReadiness(fetch("/api/health", {
          cache: "no-store", signal: controller.signal,
          headers: trace.id ? { "X-Zenkai-Readiness-Id": trace.id } : {}
        }), controller.signal);
        trace.attempts.push({
          check: trace.attempts.length + 1, status: response.status,
          remainingMs: Math.max(0, startedAt + maxStartupWindowMs - Date.now()),
          retryAfter: response.headers?.get("retry-after") ?? null,
          ray: response.headers?.get("cf-ray") ?? null
        });
        return response;
      };
      let response = await check();
      for (let retry = 0; retry < 8 && Date.now() - startedAt < maxStartupWindowMs
        && response.status === 503 && response.headers.get("x-zenkai-backend-state") === "starting"; retry++) {
        const retryAfter = response.headers.get("retry-after") ?? "1";
        if (!/^\d+$/.test(retryAfter) || Number(retryAfter) > 10) { trace.state = "retry-after-outside-policy"; break; }
        const requestedDelay = Number(retryAfter) * 1000;
        const remaining = maxStartupWindowMs - (Date.now() - startedAt);
        if (requestedDelay >= remaining) { trace.state = "insufficient-budget"; break; }
        // Honour the server floor and spread short retry hints over the existing window.
        const backoff = Math.min(10000, 1000 * 2 ** retry);
        const delay = Math.max(requestedDelay, Math.min(backoff, Math.max(0, remaining - 1000)));
        await response.body?.cancel();
        window.clearTimeout(timer);
        timer = window.setTimeout(() => controller.abort(), Math.min(remaining, delay + probeTimeoutMs));
        await waitForBackendReadiness(new Promise(resolve => {
          retryTimer = window.setTimeout(resolve, delay);
        }), controller.signal);
        window.clearTimeout(retryTimer);
        response = await check();
      }
      if (!response.ok) {
        if (trace.state === "checking") trace.state = trace.attempts.length === 9 ? "attempt-limit" : "health-unavailable";
        await response.body?.cancel();
        throw backendUnavailableError();
      }
      const health = await waitForBackendReadiness(response.json(), controller.signal);
      if (health.ok !== true || health.app !== "ZenkaiTV" || health.api !== "ready") {
        throw backendUnavailableError();
      }
      trace.state = "ready";
      backendReadyAt = Date.now();
      backendUnavailableUntil = 0;
    })().catch(() => {
      if (controller.signal.aborted) trace.state = "health-timeout";
      else if (trace.state === "checking") trace.state = "invalid-health-or-transport";
      backendReadyAt = 0;
      backendUnavailableUntil = Date.now() + 10000;
      throw backendUnavailableError();
    }).finally(() => {
      window.clearTimeout(timer);
      window.clearTimeout(retryTimer);
      backendReadiness = null;
    });
  }
  return waitForBackendReadiness(backendReadiness, signal);
}

// A direct episode/detail visit will need this same readiness promise. Start it
// while the deferred player and catalog scripts are still loading.
if (typeof document !== "undefined" && document.visibilityState === "visible"
  && /^\/(?:watch|anime)\/[^/]/.test(location.pathname)
  && navigator.onLine !== false && !navigator.connection?.saveData) {
  ensureBackendReady().catch(() => {});
}

function isBackendRead(url, options) {
  if (String(options.method || "GET").toUpperCase() !== "GET") return false;
  // A public read the gateway caches can be served without the container. It
  // goes out at once; a marked startup 503 still joins the readiness check
  // in fetchWithTimeout and is retried, so a sleeping container behaves as before.
  if (options.optimisticRead === true) return false;
  const parsed = new URL(url, location.href || location.origin);
  return parsed.origin === location.origin && /^https?:$/.test(parsed.protocol)
    && parsed.pathname.startsWith("/api/")
    && !["/api/health", "/api/source", "/api/image"].includes(parsed.pathname);
}

async function waitForBackendStartup(signal) {
  if (signal.aborted) throw new DOMException("Request cancelled", "AbortError");
  // A marked startup response invalidates the last ready result. Join the
  // same bounded health check as new callers, including its Retry-After.
  backendReadyAt = 0;
  try {
    await ensureBackendReady(signal);
    return true;
  } catch (error) {
    if (signal.aborted) throw error;
    return false;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = API_TIMEOUT_MS) {
  const backendRead = isBackendRead(url, options);
  if (backendRead) await ensureBackendReady(options.signal);
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener("abort", abort, { once: true });
  const armDeadline = () => window.setTimeout(() => {
    controller.abort(new DOMException("Request deadline exceeded", "TimeoutError"));
  }, timeoutMs);
  let timeout = armDeadline();
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (response.status !== 503 || response.headers.get("x-zenkai-backend-state") !== "starting"
      || String(options.method || "GET").toUpperCase() !== "GET") return response;
    const parsed = new URL(url, location.href || location.origin);
    if (parsed.origin !== location.origin || !parsed.pathname.startsWith("/api/")
      || ["/api/health", "/api/source"].includes(parsed.pathname)) return response;
    // The Worker rejected this read before it reached a provider. Charge
    // readiness to its own bounded check, preserving navigation cancellation.
    const episodeLookup = /^\/api\/(?:animeav1|animeneon|animeyt|jkanime|tioanime)\/sources$/.test(parsed.pathname);
    if (episodeLookup) window.clearTimeout(timeout);
    if (!await waitForBackendStartup(controller.signal)) return response;
    await response.body?.cancel();
    if (controller.signal.aborted) throw new DOMException("Request cancelled", "AbortError");
    if (episodeLookup) timeout = armDeadline();
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (controller.signal.reason?.name === "TimeoutError") throw controller.signal.reason;
    if (controller.signal.aborted) throw new DOMException("Request cancelled", "AbortError");
    throw error;
  } finally {
    window.clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
}

const metadataJsonCache = new Map();
const metadataJsonInflight = new Map();
let jikanMetadataRetryAt = 0;
const METADATA_JSON_CACHE_MAX = 128;

// Only anonymous metadata participates. Never retain source URLs or user data.
async function fetchMetadataJson(url, timeoutMs = API_TIMEOUT_MS, { refresh = false } = {}) {
  const parsed = new URL(url, location.href || location.origin);
  if (parsed.origin !== location.origin || !/^\/api\/(?:anilist\/(?:media|search)|jikan\/(?:full|search|episodes)|tmdb\/(?:search|tv|season))$/.test(parsed.pathname)) {
    throw new Error("Not a shared metadata endpoint");
  }
  parsed.searchParams.sort();
  const key = `${parsed.pathname}${parsed.search}`;
  const cached = metadataJsonCache.get(key);
  if (cached && cached.expiresAt > Date.now() && (!refresh || cached.error)) {
    metadataJsonCache.delete(key);
    metadataJsonCache.set(key, cached);
    if (cached.error) throw cached.error;
    return JSON.parse(cached.json);
  }
  metadataJsonCache.delete(key);

  const isJikan = parsed.pathname.startsWith("/api/jikan/");
  if (isJikan && jikanMetadataRetryAt > Date.now()) {
    return {
      ok: false, unavailable: true, reason: "cooldown",
      retryAfterMs: jikanMetadataRetryAt - Date.now(),
      data: parsed.pathname.endsWith("/full") ? null : []
    };
  }

  const retain = (entry) => {
    metadataJsonCache.set(key, entry);
    while (metadataJsonCache.size > METADATA_JSON_CACHE_MAX) {
      metadataJsonCache.delete(metadataJsonCache.keys().next().value);
    }
  };
  let pending = metadataJsonInflight.get(key);
  if (!pending) {
    pending = (async () => {
      // Filling in cards gives way to what is on screen. An open title or a
      // search is what is on screen.
      const background = typeof state !== "undefined" && !state.activeShow && !parsed.pathname.endsWith("/search");
      const response = await fetchWithTimeout(key, background ? { priority: "low" } : {}, timeoutMs);
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        const retryAfter = response.headers?.get?.("retry-after")?.trim();
        if (response.status === 429 || (retryAfter && [502, 503, 504].includes(response.status))) {
          const seconds = Number(retryAfter);
          const retryMs = retryAfter && Number.isFinite(seconds)
            ? seconds * 1000
            : Date.parse(retryAfter) - Date.now();
          // Respect a gateway pause for just this lookup. Unmarked 5xx
          // responses stay immediately retryable and never become misses.
          if (response.status === 429 || retryMs > 0) {
            error.retryAfterMs = response.status === 429
              ? Math.max(1000, Number.isFinite(retryMs) ? retryMs : 30000)
              : Math.min(30000, retryMs);
            retain({ error, expiresAt: Date.now() + error.retryAfterMs });
          }
        }
        try { await response.body?.cancel?.(); } catch { /* already closed */ }
        throw error;
      }
      const payload = await response.json();
      if (isJikan && payload?.unavailable) {
        jikanMetadataRetryAt = Math.max(jikanMetadataRetryAt,
          Date.now() + Math.max(1000, Number(payload.retryAfterMs) || 60000));
      }
      const json = JSON.stringify(payload);
      const control = response.headers?.get?.("cache-control") || "";
      const maxAge = /(?:^|,)\s*max-age=(\d+)\b/i.exec(control);
      if (maxAge && !/\b(?:no-store|no-cache|private)\b/i.test(control)) {
        const age = Number(response.headers?.get?.("age") || 0);
        const ttl = Math.max(0, Math.min((Number(maxAge[1]) - age) * 1000, 86400000));
        if (ttl > 0) retain({ json, expiresAt: Date.now() + ttl });
      }
      return json;
    })().catch(error => {
      if (isJikan && (!error.status || error.status === 429 || error.status >= 500)) {
        // Our server answers 200 even while Jikan is down, so a 5xx is only our
        // own server restarting.
        jikanMetadataRetryAt = Math.max(jikanMetadataRetryAt,
          Date.now() + Math.max(error.status >= 500 ? 10000 : 60000, Number(error.retryAfterMs) || 0));
      }
      throw error;
    }).finally(() => metadataJsonInflight.delete(key));
    metadataJsonInflight.set(key, pending);
  }
  // Consumers enrich metadata in place; each receives its own copy.
  return JSON.parse(await pending);
}

async function fetchWithRetry(url, options = {}, attempts = 1) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, options);
      if (response.ok || ![408, 429, 500, 502, 503, 504].includes(response.status)) return response;
      lastError = new Error(`HTTP ${response.status}`);
      lastError.status = response.status;
      try { await response.body?.cancel?.(); } catch { /* already closed */ }
      if (response.status === 429) throw lastError;
    } catch (error) {
      lastError = error;
      if (error.status === 429) throw error;
    }
    if (attempt + 1 < attempts) await wait(650 * (attempt + 1));
  }
  throw lastError || new Error("Request failed");
}

function legacyIframeFullscreenAttribute() {
  // The modern allow policy already grants fullscreen; retain the old fallback only when needed.
  return typeof HTMLIFrameElement !== "undefined" && "allow" in HTMLIFrameElement.prototype
    ? "" : "allowfullscreen";
}

function wait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

// Lets clicks, scrolling and drawing in between two steps of long work. Browsers
// without scheduler.yield carry on: a timer would crawl in a background tab.
function yieldToPage() {
  return typeof scheduler !== "undefined" && typeof scheduler.yield === "function"
    ? scheduler.yield()
    : Promise.resolve();
}

// The same for work nobody is waiting for. A TV has little to spare: while the remote is in
// use, it all goes to the remote.
function yieldToViewer() {
  return typeof onTv === "function" && onTv() ? tvQuiet() : yieldToPage();
}

function normalizeTitle(value) {
  return String(value)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(season|part|tv|ova|ona|the|a|an)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function getFranchiseKey(value) {
  // Strip season markers from the RAW title first — normalizeTitle removes the
  // word "season" itself, so patterns that rely on it must run beforehand.
  const stripped = String(value || "")
    // "4th Season: subtitle" / "4th Season Part 2" etc.
    .replace(/\s+\d+(st|nd|rd|th)\s*season\b.*/gi, "")
    // "Season 2" / "Season II" / "Season IV" and everything after
    .replace(/\s+season\s*\d+\b.*/gi, "")
    .replace(/\s+season\s+(iv|iii|ii|v|vi|vii|viii|ix|x)\b.*/gi, "")
    // ": The Final Season" / ": Final Season" etc.
    .replace(/:\s*(the\s+)?(final|new)\s+season\b.*/gi, "")
    // " Final Season" / " New Season" at end
    .replace(/\s+(final|new)\s+season\b.*/gi, "")
    // "Part N" / "Cour N" and everything after
    .replace(/\s+(cour|part)\s*\d+\b.*/gi, "");

  return normalizeTitle(stripped)
    // Catch any leftover season tokens that survived normalizeTitle
    .replace(/\b(s\d+)\b/g, "")
    .replace(/\b(2nd|3rd|4th|5th)\b/g, "")
    .replace(/\b\d+\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSeasonNumber(title, fallback = 1) {
  const text = String(title || "").toLowerCase();
  const explicit = text.match(/(?:season|part|cour|s)\s*[\[(]*(\d+)|(\d+)(st|nd|rd|th)\s*season|第\s*(\d+)\s*期|(\d+)\s*期/);
  const roman = text.match(/season\s*[\[(]*(iv|iii|ii|v|vi|vii|viii|ix|x)\b/);
  const words = text.match(/\b(second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+season\b/);
  if (explicit) return Number(explicit[1] || explicit[2] || explicit[4] || explicit[5]);
  if (roman) return romanToNumber(roman[1]);
  if (words) return wordSeasonToNumber(words[1]);
  return fallback;
}

function romanToNumber(value) {
  const table = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
  return table[String(value).toLowerCase()] || 1;
}

function wordSeasonToNumber(value) {
  const table = { second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
  return table[String(value).toLowerCase()] || 1;
}

function pickGenre(genres = []) {
  const normalized = genres.map((genre) => genre.toLowerCase());
  if (normalized.includes("action")) return "action";
  if (normalized.includes("comedy")) return "comedy";
  if (normalized.includes("fantasy")) return "fantasy";
  if (normalized.includes("romance")) return "romance";
  if (normalized.includes("drama")) return "drama";
  return normalized[0] || "anime";
}

// The marks a synopsis brings written as HTML: "she&rsquo;s".
const DESCRIPTION_ENTITIES = {
  nbsp: " ", quot: '"', apos: "'", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", hellip: "\u2026",
  ndash: "\u2013", mdash: "\u2014", lt: "<", gt: ">", eacute: "\u00e9", times: "\u00d7", deg: "\u00b0", hearts: "\u2665"
};

function cleanDescription(value, maxLength = 320) {
  if (!value) return "";
  // Strip HTML safely (incl. entities), collapse whitespace.
  const text = String(value)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?[^>]+(>|$)/g, "")
    .replace(/&amp;/gi, "&")
    .replace(/&([a-z]+);/gi, (entity, name) => DESCRIPTION_ENTITIES[name.toLowerCase()] ?? entity)
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (entity, code) => {
      const point = /^x/i.test(code) ? parseInt(code.slice(1), 16) : Number(code);
      return point > 31 && point < 0x110000 ? String.fromCodePoint(point) : "";
    })
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLength) return text;
  // Truncate at the last COMPLETE word (never mid-word like "...No") and add "…".
  const clipped = text.slice(0, maxLength);
  const lastSpace = clipped.lastIndexOf(" ");
  const safe = (lastSpace > maxLength * 0.5 ? clipped.slice(0, lastSpace) : clipped)
    .replace(/[\s,.;:!?-]+$/, "");
  return `${safe}…`;
}

function stripDescriptionCredit(value) {
  return String(value || "")
    .replace(/(?:\s*(?:\((?:source|fuente)\s*:[^()]{1,160}\)|\[(?:source|fuente)\s*:[^\[\]]{1,160}\]|\[written by [^\[\]]{1,160}\]))+\s*$/i, "")
    .trim();
}

// One numeric asset id is published by the CDN in three shapes:
//   /thumbnails/<id>.jpg   300x200   small landscape (what the "latest" feed sends)
//   /covers/<id>.jpg       260x368   portrait poster - exists for every id (977/977 checked)
//   /backdrops/<id>.jpg   1900x400   wide strip - MISSING for ~39% of ids (403 on 377/977)
// Converting between them is pure string substitution. Thumbnails are accepted as
// a source too: without that the latest-episodes rail kept a 300x200 landscape
// thumbnail as its portrait poster.
function animeAv1ArtworkVariant(value, role = "poster") {
  const url = String(value || "").trim();
  if (!/^https?:\/\/cdn\.animeav1\.com\/(?:covers|backdrops|thumbnails)\//i.test(url)) return "";
  const folder = role === "backdrop" ? "backdrops" : "covers";
  return url.replace(/\/(?:covers|backdrops|thumbnails)\//i, `/${folder}/`);
}

function formatCount(value, label) {
  const count = Number(value) || 0;
  return `${count.toLocaleString()} ${label}${count === 1 ? "" : "s"}`;
}

function getShowKey(show) {
  // Stable identifiers first (AniList, then MAL) so different adaptations with
  // the same title (Doraemon 1973 / 1979 / 2005) never collapse together.
  if (show.anilistId) return `anilist-${show.anilistId}`;
  if (show.malId) return `mal-${show.malId}`;
  // Last resort: title + start year + format — never title alone.
  const titles = [show.title, ...(show.aliases || [])].filter(Boolean);
  const base = normalizeTitle(titles[0] || "");
  const year = show.year || show.seasonYear || show.startDate?.year || "unknown";
  const fmt = String(show.format || show.type || "unknown").toLowerCase();
  return `title-${base}:${year}:${fmt}`;
}

function cssSafeId(value) {
  return String(value || "addon").replace(/[^a-z0-9_-]+/gi, "-");
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#039;"
  }[char]));
}

function fullDayName(day) {
  return {
    Mon: "Monday",
    Tue: "Tuesday",
    Wed: "Wednesday",
    Thu: "Thursday",
    Fri: "Friday",
    Sat: "Saturday",
    Sun: "Sunday"
  }[day] || day;
}

function isSpanishLanguage(value) {
  return /\b(es|spa|spanish|español|castellano)\b/i.test(String(value || ""));
}

function languageName(value) {
  const code = String(value || "").toLowerCase();
  return {
    es: "Spanish",
    spa: "Spanish",
    en: "English",
    eng: "English",
    ja: "Japanese",
    jpn: "Japanese",
    fr: "French",
    pt: "Portuguese",
    de: "German",
    it: "Italian"
  }[code] || value;
}

function simpleHash(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash) + value.charCodeAt(index);
    hash |= 0;
  }
  return String(hash).replace("-", "n");
}

// AniList seasons run WINTER (Dec-Feb), SPRING, SUMMER, FALL. December belongs
// to the FOLLOWING year's winter season, which is why the year is nudged.
function currentAnimeSeason(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const month = d.getMonth();
  const year = d.getFullYear();
  if (month === 11) return { season: "WINTER", seasonYear: year + 1 };
  if (month <= 1) return { season: "WINTER", seasonYear: year };
  if (month <= 4) return { season: "SPRING", seasonYear: year };
  if (month <= 7) return { season: "SUMMER", seasonYear: year };
  return { season: "FALL", seasonYear: year };
}

function isCurrentSeasonShow(show, nowMs = Date.now()) {
  if (!show) return false;
  const { season, seasonYear } = currentAnimeSeason(nowMs);
  return String(show.season || "").toUpperCase() === season &&
         Number(show.seasonYear || 0) === seasonYear;
}

// How "current" a title is, best tier first. Popularity is a TIE-BREAKER inside
// a tier and never lifts a title out of one - ranking on score alone is exactly
// what put three-year-old completed hits in the hero, because the carousel's
// pad and its empty-pool fallback both sorted on quality with no status or
// recency test at all.
//
//   0  airing, with a real episode instant just past or coming up
//   1  a current-season title with no usable instant yet
//   2  anything else still airing / not yet finished
//   3  everything else - completed, cancelled, undated
//
// lastAiredMs is passed in rather than recomputed: the caller already has it
// from lastEpisodeAiredMs(), and it is the timezone-correct value.
const CAROUSEL_CURRENCY_WINDOW_MS = 21 * 24 * 60 * 60 * 1000;

// How far this title is from "right now", in either direction: the gap since its
// last episode aired, or the wait until its next one, whichever is nearer.
//
// One metric for both directions is what makes the ordering read correctly. A
// show whose episode dropped 30 minutes ago and a show whose next episode is two
// hours away are both current, and the first is more so; ranking on last-aired
// alone would instead have sorted a show airing tomorrow above one airing in two
// hours, because neither had aired recently.
//
// nextAiringAt is milliseconds (normalize.js multiplies AniList's seconds by
// 1000), so it compares directly against nowMs.
function carouselCurrencyDistanceMs(show, nowMs = Date.now(), lastAiredMs = null) {
  const distances = [];
  if (lastAiredMs != null && Number.isFinite(Number(lastAiredMs)) && Number(lastAiredMs) <= nowMs) {
    distances.push(nowMs - Number(lastAiredMs));
  }
  const nextAt = Number(show && show.nextAiringAt || 0);
  if (nextAt > 0 && nextAt >= nowMs) distances.push(nextAt - nowMs);
  return distances.length ? Math.min(...distances) : Number.POSITIVE_INFINITY;
}

function carouselCurrencyTier(show, nowMs = Date.now(), lastAiredMs = null) {
  if (!show) return 3;
  const status = String(show.status || "").toUpperCase();
  if (status === "FINISHED" || status === "CANCELLED") return 3;
  if (carouselCurrencyDistanceMs(show, nowMs, lastAiredMs) <= CAROUSEL_CURRENCY_WINDOW_MS) return 0;
  if (isCurrentSeasonShow(show, nowMs)) return 1;
  return 2;
}

// Orders a pool by how current it is, then - only within a tier - by how
// recently it aired, then by quality. Used wherever the carousel previously
// fell back to sortCarouselQuality alone.
function sortCarouselCurrency(items, nowMs = Date.now(), lastAiredFor = () => null) {
  return [...items]
    .map((show) => {
      const lastAiredMs = lastAiredFor(show);
      return {
        show,
        distance: carouselCurrencyDistanceMs(show, nowMs, lastAiredMs),
        tier: carouselCurrencyTier(show, nowMs, lastAiredMs)
      };
    })
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.distance !== b.distance) return a.distance - b.distance;
      return Number(b.show.score || 0) - Number(a.show.score || 0);
    })
    .map((x) => x.show);
}

// The airing time a surface should SHOW, derived rather than trusted.
//
// show.time is a string, and strings persist: rows cached before the clock was
// centralised carry 24-hour text like "23:00", and restoring them put 24-hour
// times back on the Schedule no matter how the formatter behaves today. The
// numeric instant is authoritative, so prefer it; a legacy HH:MM string is
// re-rendered through the same formatter instead of being printed as-is.
function showAiringTimeText(show) {
  const ms = animeYTConfirmedAiringInstant(show) || Number(show && show.nextAiringAt || 0);
  if (ms > 0) return formatAiringClock(new Date(ms));
  const stored = String(show && show.time || "").trim();
  if (!stored || stored === "TBA" || stored === "Local") return "";
  const legacy = stored.match(/^(\d{1,2}):(\d{2})$/);
  if (legacy) {
    const when = new Date();
    when.setHours(Number(legacy[1]), Number(legacy[2]), 0, 0);
    return formatAiringClock(when);
  }
  return stored;
}

function sortCarouselQuality(items) {
  return [...items].sort((a, b) => {
    const hasBannerB = Boolean(b.banner || b.tmdbBackdrop || b.highQualityBackground || b.bannerImage || b.backdrop || b.heroImage || b.wideImage || b.landscapeImage);
    const hasBannerA = Boolean(a.banner || a.tmdbBackdrop || a.highQualityBackground || a.bannerImage || a.backdrop || a.heroImage || a.wideImage || a.landscapeImage);
    const bannerScore = Number(hasBannerB) - Number(hasBannerA);
    if (bannerScore) return bannerScore;
    const sourceScore = Number(String(b.source).includes("AniList")) - Number(String(a.source).includes("AniList"));
    if (sourceScore) return sourceScore;
    return Number(b.score || 0) - Number(a.score || 0);
  });
}

function normalizeSourceUrl(value) {
  try {
    const url = new URL(String(value).trim());
    if (!/^https?:$/i.test(url.protocol)) return "";
    return url.toString();
  } catch (error) {
    return "";
  }
}

function isOnlineSource(endpoint) {
  try {
    const { hostname } = new URL(endpoint);
    return !["127.0.0.1", "localhost", "::1"].includes(hostname) && !/^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname);
  } catch (error) {
    return true;
  }
}

function setDefaultLanguage(audio = "japanese", subtitles = "spanish") {
  const preferences = { audio, subtitles };
  localStorage.setItem(LANGUAGE_PREFERENCES_KEY, JSON.stringify(preferences));
  fetch("/api/language/preferences", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(preferences)
    // Read the reply: a body nobody reads leaves the request open for good.
  }).then((response) => response.text()).catch(() => {});
  return preferences;
}

// ── Season grouping validation ───────────────────────────────────────────────
// Different adaptations/remakes must NOT be grouped as seasons of one anime,
// even when AniList chains them via SEQUEL/PREQUEL (e.g. Doraemon 1973 TV ->
// 1979 TV_SHORT -> 2005 TV) or they share a normalized title.

function mediaStartYear(m) {
  if (!m) return null;
  const y = Number(m.seasonYear || m.startDate?.year || m.year || m.startYear);
  return Number.isFinite(y) && y > 0 ? y : null;
}

function mediaFormat(m) {
  return String(m?.format || m?.type || "").toUpperCase();
}

// Should a SEQUEL/PREQUEL link be followed as the SAME continuous anime (a real
// next/previous season) rather than a separate adaptation? A format change
// almost always means a different adaptation (Doraemon TV <-> TV_SHORT), UNLESS
// it aired within ~3 years — e.g. a "Final Chapters" SPECIAL right after a TV
// finale, which is a genuine continuation.
function canFollowSeasonLink(fromMedia, candidate) {
  const f1 = mediaFormat(fromMedia);
  const f2 = mediaFormat(candidate);
  if (f1 && f2 && f1 !== f2) {
    // A format change between two FULL broadcast series (TV / TV_SHORT / ONA) is
    // ambiguous: it can be a separate remake decades later (Doraemon TV(1973) <->
    // TV_SHORT(1979)), OR a continuing franchise that simply switched production
    // format between seasons (Rent-a-Girlfriend TV S1–S3 -> ONA S4–S5, ~2y apart).
    // AniList's SEQUEL/PREQUEL link is authoritative for continuity, so trust it
    // when the entries aired close together and only sever on a large year gap
    // (the tell-tale sign of a reboot/remake). A change to/from a short bonus
    // (OVA / SPECIAL / MOVIE) is always just a bridge between real seasons —
    // e.g. AoT's "Final Chapters", Demon Slayer's Mugen Train movie — so allow it.
    const FULL = new Set(["TV", "TV_SHORT", "ONA"]);
    if (FULL.has(f1) && FULL.has(f2)) {
      const y1 = mediaStartYear(fromMedia);
      const y2 = mediaStartYear(candidate);
      if (y1 && y2 && Math.abs(y1 - y2) > 4) return false; // remake/reboot, not a season
      // Unknown years or a small gap → trust the SEQUEL/PREQUEL relation.
    }
  }
  return true;
}

// Validate whether `candidate` is a true season of `parent`. Works on AniList
// media objects (with `.relations.edges`) and on catalog show objects.
//   1. same stable id (AniList) or idMal  -> same work
//   2. otherwise require an explicit SEQUEL/PREQUEL relation
//   3. and a compatible format / air-year (reject remakes)
function canGroupAsSeason(parent, candidate) {
  if (!parent || !candidate) return false;

  const pid = parent.id ?? parent.anilistId;
  const cid = candidate.id ?? candidate.anilistId;
  if (pid != null && cid != null && pid === cid) return true;

  const pmal = parent.idMal ?? parent.malId;
  const cmal = candidate.idMal ?? candidate.malId;
  if (pmal != null && cmal != null && pmal === cmal) return true;

  const edges = parent.relations?.edges || [];
  if (!edges.length) return false; // no relation data -> cannot assert a season

  const validRelation = edges.some((edge) =>
    edge.node && (edge.node.id === cid) &&
    (edge.relationType === "SEQUEL" || edge.relationType === "PREQUEL")
  );
  if (!validRelation) return false;

  return canFollowSeasonLink(parent, candidate);
}

// One clock format for every user-facing airing time - the Weekly Schedule and
// the homepage carousel both read from here, so the two can never disagree.
//
// hour12 is stated explicitly rather than left to the locale. Without it a
// 24-hour locale rendered "23:00", which is not the format this app shows.
// Passing undefined as the locale keeps the viewer's own locale for everything
// else (separators, AM/PM wording) while pinning the 12-hour clock.
function formatAiringClock(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return airingFormatter("clock", { hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

// Built once per clock offset: constructing a formatter costs far more than
// using it, and the catalog formats thousands of times when it arrives. It also
// keeps the time zone it was built in, so a device that changes zone while the
// app is open needs a new one.
function airingFormatter(kind, options) {
  const key = `${kind}${new Date().getTimezoneOffset()}`;
  const built = airingFormatter.built ||= {};
  return built[key] ||= new Intl.DateTimeFormat(undefined, options);
}

// The weekday comes from the SAME Date instance as the clock time, so both are
// read off one converted instant. That is what stops a single timestamp being
// shown as "Friday 11:00 PM" on one surface and "Saturday" on another.
// AniList's nextAiringEpisode is gone with AniList, so the only airing data
// left is Jikan's broadcast slot: a weekday, a wall-clock time and Asia/Tokyo.
// A slot never goes stale the way a baked instant does, so turn it into the
// NEXT occurrence here, at read time, in the viewer's own clock.
//
// JST is a fixed +09:00 with no daylight saving, which is what makes this safe
// to do by shifting the epoch rather than by parsing zones.
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const BROADCAST_WEEKDAYS = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6
};

function broadcastInstant(day, time, timezone, now = Date.now()) {
  // Jikan writes "Mondays"; tolerate either spelling.
  const key = String(day || "").trim().toLowerCase().replace(/s$/, "");
  const weekday = BROADCAST_WEEKDAYS[key];
  if (weekday === undefined) return 0;
  const parts = /^(\d{1,2}):(\d{2})$/.exec(String(time || "").trim());
  if (!parts) return 0;
  const hours = Number(parts[1]);
  const minutes = Number(parts[2]);
  if (!(hours >= 0 && hours <= 23) || !(minutes >= 0 && minutes <= 59)) return 0;
  // Only Asia/Tokyo is modelled. Guessing at any other zone would put a show on
  // the wrong day, which is worse than leaving it off the schedule.
  if (timezone && !/tokyo|jst/i.test(String(timezone))) return 0;

  // Shift the epoch so the UTC fields of this Date read as JST wall clock.
  const shiftedNow = now + JST_OFFSET_MS;
  const shifted = new Date(shiftedNow);
  let candidate = Date.UTC(
    shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), hours, minutes
  );
  candidate += ((weekday - shifted.getUTCDay() + 7) % 7) * DAY_MS;
  if (candidate <= shiftedNow) candidate += 7 * DAY_MS;
  return candidate - JST_OFFSET_MS;
}

// When the SOURCE published a show's latest episode. Anime airs weekly, so
// that instant IS the slot: step it forward a week at a time until it lands in
// the future. Better than a broadcast slot in two ways - it is a real UTC
// instant with no timezone to model, and it comes from the provider that
// actually serves the episodes, so it cannot disagree with itself.
function nextWeeklyAiringFrom(lastAiredMs, now = Date.now()) {
  const last = Number(lastAiredMs);
  if (!Number.isFinite(last) || last <= 0) return 0;
  // Nothing older than ~8 weeks is a weekly slot any more; that is a show that
  // stopped airing, and rolling it forward would put a finished series back on
  // the schedule every week for ever.
  if (now - last > 8 * 7 * DAY_MS) return 0;
  let next = last;
  while (next <= now) next += 7 * DAY_MS;
  return next;
}

function formatAiringWeekday(date, weekday = "short") {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return airingFormatter(weekday, { weekday }).format(date);
}

// Admission proof is baked by the updater from the original image, not inferred
// from a CDN size label (which may just upscale a smaller file).
function verifiedCarouselArtwork(art, currentUrl) {
  if (!art || art.version !== 1 || art.url !== currentUrl) return "";
  const width = Number(art.width), height = Number(art.height);
  const ratio = width / height;
  if (!Number.isInteger(width) || !Number.isInteger(height)
    || width < 1920 || height < 1080 || ratio < 1.35 || ratio > 2.6) return "";
  try {
    const url = new URL(art.url);
    return url.protocol === "https:" && url.hostname === "image.tmdb.org"
      && !url.username && !url.password && (!url.port || url.port === "443")
      && /^\/t\/p\/original\/[^/]+$/.test(url.pathname) ? art.url : "";
  } catch { return ""; }
}

function animeYTConfirmedAiringInstant(show = {}, now = Date.now()) {
  const at = Number(show?.animeytAiringAt || 0);
  const episode = Number(show?.nextAiringEpisodeNumber || show?.animeytAiringEpisode || 0);
  return show?.airingTimeSource === "AnimeYT" && at > now && at < now + 7 * 86400000
    && episode === Number(show.animeytAiringEpisode) ? at : 0;
}

function confirmedCarouselAiringInstant(show = {}, now = Date.now()) {
  const scheduleAt = Number(show.animeytScheduleAt || 0);
  // Recent releases and the weekly calendar share this provider-confirmed slot.
  // It remains valid after airing without inventing next week's episode.
  if (Number.isSafeInteger(scheduleAt) && scheduleAt > now - 7 * DAY_MS
    && scheduleAt < now + 7 * DAY_MS) return scheduleAt;
  const providerAt = animeYTConfirmedAiringInstant(show, now);
  if (providerAt) return providerAt;
  const instant = Number(show.confirmedNextAiringAt || 0);
  // Never roll an old instant forward or infer the slot from provider uploads.
  if (Number.isFinite(instant) && instant > now - 7 * DAY_MS && instant < now + 21 * DAY_MS) return instant;
  if (!/^(?:Asia\/Tokyo|JST)$/i.test(String(show.broadcastTimezone || ""))) return 0;
  return broadcastInstant(show.broadcastDay, show.broadcastTime, show.broadcastTimezone, now);
}

// Node export so the logic can be unit-tested without a browser/DOM.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    formatAiringClock,
    formatAiringWeekday,
    verifiedCarouselArtwork,
    confirmedCarouselAiringInstant,
    animeYTConfirmedAiringInstant,
  broadcastInstant,
  nextWeeklyAiringFrom,
    currentAnimeSeason,
    isCurrentSeasonShow,
    carouselCurrencyTier,
    carouselCurrencyDistanceMs,
    showAiringTimeText,
    sortCarouselCurrency,
    sortCarouselQuality,
    normalizeTitle,
    getFranchiseKey,
    extractSeasonNumber,
    getShowKey,
    cleanDescription,
    stripDescriptionCredit,
    animeAv1ArtworkVariant,
    mediaStartYear,
    mediaFormat,
    canFollowSeasonLink,
    canGroupAsSeason
  };
}

// A card shows the name and, apart, which season it is, so that two lines are
// enough for the part that tells one anime from another:
// "Yozakura-san Chi no Daisakusen 2nd Season Part 2" -> that name, "S2 Part 2".
function splitCardTitle(title, language = "en") {
  const spanish = language === "es";
  let name = String(title || "").replace(/\s*\((?:TV|ONA|OVA)\)/gi, "").trim();
  let season = "";
  let part = "";
  for (let pass = 0; pass < 2; pass += 1) {
    const found = name.match(/^(.*\S)[\s:,\-\u2013(]+(?:(\d{1,2})(?:st|nd|rd|th) season|(?:season|temporada) (\d{1,2})|(?:part|cour|parte) (\d{1,2}))\)?$/i);
    if (!found) break;
    name = found[1].replace(/[\s:,\-\u2013]+$/, "");
    if (found[4]) part = part || found[4];
    else season = season || found[2] || found[3];
  }
  const partLabel = part && `${spanish ? "Parte" : "Part"} ${part}`;
  if (season && part) return { name, season: `${spanish ? "T" : "S"}${season} ${partLabel}` };
  return { name, season: season ? `${spanish ? "Temporada" : "Season"} ${season}` : partLabel };
}
