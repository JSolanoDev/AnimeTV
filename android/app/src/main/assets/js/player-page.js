// The page around the player: its address, its controls, casting and skipping intros.
// Part of client.js: same global scope, loaded before it, and only declarations.

let hlsScriptPromise = null;

function loadHlsScript() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (!hlsScriptPromise) {
    hlsScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/hls.js@1.6.16/dist/hls.min.js";
      script.integrity = "sha384-5E8B0pTlZZJMabWpC0fyYf6OUpe15jJij34BqBAh4NXoHAlLNOjCPRrwtOXOQFAn";
      script.crossOrigin = "anonymous";
      script.async = true;
      script.onload = () => resolve(window.Hls);
      script.onerror = () => reject(new Error("hls.js failed to load"));
      document.head.appendChild(script);
    });
  }
  return hlsScriptPromise;
}

function originalStreamUrlFromProxy(url = "") {
  const value = String(url || "");
  try {
    const parsed = new URL(value, location.origin);
    if (parsed.pathname === LOCAL_SOURCE_PROXY_ENDPOINT && parsed.searchParams.get("url")) {
      return parsed.searchParams.get("url") || value;
    }
  } catch (error) {
    // Keep the original value when URL parsing is unavailable.
  }
  return value;
}

function streamTypeFromUrl(url = "") {
  const value = originalStreamUrlFromProxy(url).split("?")[0].split("#")[0].toLowerCase();
  if (/player\.zilla-networks\.com\/m3u8\/[a-f0-9]{32}$/i.test(value)) return "hls";
  if (value.endsWith(".m3u8")) return "hls";
  if (value.endsWith(".mpd")) return "dash";
  if (/krakencloud\.net\/play\/video\//i.test(value)) return "file";
  if (value.endsWith(".mp4") || value.endsWith(".m4v") || value.endsWith(".webm") || value.endsWith(".mov")) return "file";
  return "";
}

function streamProxyHost(url = "") {
  try {
    const host = new URL(url).host.toLowerCase();
    if (/owocdn\.top|uwucdn\.top|kwik\.cx/i.test(host)) return "kwik.cx";
    if (/mewstream\.buzz|prxy\.miruro\.to|ultracloud\.cc/i.test(host)) return "www.miruro.tv";
    if (/cinewave|streamzone/i.test(host)) return "megaplay.buzz";
    if (/anime-dunya/i.test(host)) return "anime-dunya.com";
    if (/watching\.onl|vidwish\.live|anivideo\.sbs|cloudbuzz\.lol|trycloud\.pro/i.test(host)) return "vidwish.live";
    if (/mp4upload\.com/i.test(host)) return "mp4upload.com";
    if (/krakencloud\.net/i.test(host)) return "krakenfiles.com";
    return host;
  } catch (error) {
    return "";
  }
}

function isProxyableStreamUrl(url = "") {
  return /^https?:\/\//i.test(String(url || ""));
}

function proxiedStreamUrl(url = "", refererUrl = "") {
  const resolved = resolveSourceEndpoint(url);
  if (isLocalSourceProxyUrl(resolved)) return localSourceProxyPath(resolved);
  if (!isProxyableStreamUrl(resolved) || location.protocol === "file:") return resolved;
  const proxyHost = streamProxyHost(refererUrl || resolved);
  const proxy = new URL(LOCAL_SOURCE_PROXY_ENDPOINT, location.origin);
  proxy.searchParams.set("url", resolved);
  if (proxyHost) proxy.searchParams.set("refererHost", proxyHost);
  return proxy.toString();
}

function streamTypeQueryValue(type = "") {
  if (type === "hls") return "hls";
  if (type === "dash") return "dash";
  if (type === "file") return "file";
  return "";
}

function sourceDirectUrl(source = {}) {
  return source?.videoUrl || source?.url || source?.href || source?.streamUrl || source?.file || "";
}

function preconnectStreamOrigin(url = "") {
  if (!url || location.protocol === "file:") return;
  let origin = "";
  try {
    origin = new URL(url, location.origin).origin;
  } catch (error) {
    return;
  }
  if (!origin || playableStreamPreconnects.has(origin)) return;
  playableStreamPreconnects.add(origin);
  ["preconnect", "dns-prefetch"].forEach((rel) => {
    const link = document.createElement("link");
    link.rel = rel;
    link.href = origin;
    if (rel === "preconnect") link.crossOrigin = "";
    document.head.appendChild(link);
  });
}

function warmPlayableStream(url = "", options = {}) {
  const resolved = resolveSourceEndpoint(url);
  if (!resolved || /^javascript:/i.test(resolved)) return Promise.resolve(null);
  const original = originalStreamUrlFromProxy(resolved);
  preconnectStreamOrigin(original);
  preconnectStreamOrigin(location.origin);
  // Live/signed manifests are deliberately no-store. Fetching one here cannot
  // be reused by the iframe and only duplicates the real /api/source request.
  if (options.preconnectOnly || streamTypeFromUrl(resolved) === "hls") return Promise.resolve(null);

  const probeUrl = proxiedStreamUrl(resolved);
  if (!probeUrl) return Promise.resolve(null);
  let cacheKey = "";
  try {
    cacheKey = new URL(probeUrl, location.origin).href;
  } catch {
    return Promise.resolve(null);
  }
  if (!/^https?:\/\//i.test(cacheKey)) return Promise.resolve(null);
  const cached = playableStreamWarmups.get(cacheKey);
  const now = Date.now();
  if (cached && now - cached.time < PLAYABLE_STREAM_WARMUP_TTL) return cached.promise;

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), options.timeoutMs || 2200);
  const headers = {};
  if (streamTypeFromUrl(resolved) === "file") headers.Range = "bytes=0-0";
  const promise = fetch(cacheKey, {
    method: "GET",
    cache: "no-store",
    mode: cacheKey.startsWith(location.origin) ? "same-origin" : "cors",
    credentials: "omit",
    headers,
    signal: controller.signal
  }).then(async (response) => {
    // Warm the connection only; an origin ignoring Range must not stream the
    // episode in the background beside the real player or verification probe.
    await response.body?.cancel().catch(() => {});
    return response;
  }).catch(() => null).finally(() => window.clearTimeout(timeout));

  playableStreamWarmups.set(cacheKey, { time: now, promise });
  promise.finally(() => {
    const current = playableStreamWarmups.get(cacheKey);
    if (current?.promise === promise) current.time = Date.now();
  });
  return promise;
}

function warmEpisodeSourceById(episode, sourceId, options = {}) {
  const source = getEpisodePlaybackSources(episode).find((item) => item.id === sourceId);
  const url = sourceDirectUrl(source);
  if (!url || source?.streamResolver || source?.type === "resolver") return Promise.resolve(null);
  return warmPlayableStream(url, options);
}

function warmTopEpisodeSources(episode, limit = 2) {
  getEpisodePlaybackSources(episode)
    .filter((source) => {
      const url = sourceDirectUrl(source);
      return url && source.type !== "resolver" && !source.streamResolver;
    })
    .slice(0, limit)
    .forEach((source) => warmPlayableStream(sourceDirectUrl(source), { timeoutMs: 1800 }));
}

function wireSourceButtonWarmups(root, episode) {
  if (!root || !episode) return;
  const sourceButtons = [...root.querySelectorAll("[data-player-source]")];
  sourceButtons.forEach((button) => {
    const warm = () => warmEpisodeSourceById(episode, button.dataset.playerSource, { timeoutMs: 1800 });
    button.addEventListener("pointerenter", warm, { once: true, passive: true });
    button.addEventListener("focus", warm, { once: true });
    button.addEventListener("pointerdown", warm, { once: true, passive: true });
  });
  if (sourceButtons.length) warmTopEpisodeSources(episode, 2);
}

function isLocalSourceProxyUrl(url = "") {
  try {
    const parsed = new URL(String(url || ""), location.origin);
    return parsed.origin === location.origin && parsed.pathname === LOCAL_SOURCE_PROXY_ENDPOINT;
  } catch (error) {
    return String(url || "").startsWith(LOCAL_SOURCE_PROXY_ENDPOINT);
  }
}

function localSourceProxyPath(url = "") {
  try {
    const parsed = new URL(String(url || ""), location.origin);
    if (parsed.origin === location.origin && parsed.pathname === LOCAL_SOURCE_PROXY_ENDPOINT) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch (error) {}
  return url;
}

function playerFitScaleValue(fit = state.uiPreferences.playerFit || "contain") {
  if (fit === "cover") return 1;
  if (fit === "fill") return 2;
  return 0;
}

// The version index.html actually loaded this file at. Using it for the player
// iframe keeps ONE source of truth: bump index.html and the player URL follows.
// It used to be a hand-maintained "9" that sat still for ~500 releases while the
// shell moved on, and because the service worker treats any ?v= URL as immutable
// cache-first, that frozen URL was cached cache-first as though it were a
// versioned asset.
const PLAYER_SHELL_VERSION = (() => {
  try {
    const tags = document.querySelectorAll('script[src*="client.js"]');
    const src = tags.length ? tags[tags.length - 1].src : "";
    return src ? (new URL(src, location.origin).searchParams.get("v") || "") : "";
  } catch (err) {
    return "";
  }
})();

// The ordered list of sources the PLAYER may retry on if the TV refuses the first
// one. Built from getEpisodePlaybackSources - the very list the source picker
// renders - so casting can never reach a source the viewer could not have picked
// by hand. That is what keeps the adult-source rule intact: this adds no source
// to the list and applies no new admission logic, it only reorders what is
// already there, and it reorders it for Cast alone. Browser source priority and
// the picker are untouched.
//
// The selected source stays FIRST. Casting must never quietly play a different
// server than the one on screen; the rest exist only to rescue an attempt the
// receiver could not start.
function buildCastCandidateList() {
  const episode = state.activeEpisode?.episode;
  if (!episode || typeof getEpisodePlaybackSources !== "function") return [];
  const sources = getEpisodePlaybackSources(episode) || [];
  const selected = typeof getSelectedEpisodeSource === "function"
    ? getSelectedEpisodeSource(episode)
    : null;
  const active = typeof isActivePlaybackSource === "function"
    ? sources.find((source) => isActivePlaybackSource(source, episode))
    : null;
  const ordered = [
    selected,
    active,
    ...sources.filter((source) => source !== selected && source !== active)
  ].filter((source, index, list) => source && list.indexOf(source) === index);
  return ordered.map((source) => {
    const url = String(source.videoUrl || source.url || "");
    if (!url) return null;
    return {
      label: String(source.label || source.id || "source"),
      url: isLocalSourceProxyUrl(url) ? localSourceProxyPath(url) : resolveSourceEndpoint(url),
      type: streamTypeFromUrl(url)
    };
  }).filter(Boolean).slice(0, 4);
}

const CAST_BACKUP_PREPARE_TIMEOUT_MS = 6000;
const CAST_ANIMEAV1_PREPARE_TIMEOUT_MS = 7500;
const CAST_EMBED_RESOLVE_TIMEOUT_MS = 5000;
const EPISODE_SOURCE_PAYLOAD_TTL_MS = 5 * 60 * 1000;
const episodeSourceMissUntil = new Map();
const EPISODE_SOURCE_MISS_TTL_MS = 60 * 1000;

function episodeSourceRecentlyMissing(provider, key, forceRefresh = false) {
  const missKey = `${provider}:${key}`;
  const until = episodeSourceMissUntil.get(missKey) || 0;
  if (forceRefresh || until <= Date.now()) {
    episodeSourceMissUntil.delete(missKey);
    return false;
  }
  return true;
}

function rememberEpisodeSourceMiss(provider, key, response) {
  if (response.status !== 404 && response.status !== 410) return;
  const missKey = `${provider}:${key}`;
  episodeSourceMissUntil.delete(missKey);
  episodeSourceMissUntil.set(missKey, Date.now() + EPISODE_SOURCE_MISS_TTL_MS);
  if (episodeSourceMissUntil.size > 1000) {
    episodeSourceMissUntil.delete(episodeSourceMissUntil.keys().next().value);
  }
}

function readEpisodeSourcePayloadCache(cache, key) {
  const entry = cache.get(key);
  if (!entry) return null;
  const payload = entry.payload || entry.data || null;
  const cachedAt = Number(entry.cachedAt || entry.ts || 0);
  if (!payload || !cachedAt || Date.now() - cachedAt >= EPISODE_SOURCE_PAYLOAD_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return payload;
}

function streamNeedsSlowManifestGrace(url = "") {
  const original = originalStreamUrlFromProxy(url);
  return /(?:animeav1\.uns\.bio|premilkyway\.com|aurorapathcreative\.(?:space|shop))/i.test(original);
}

function writeEpisodeSourcePayloadCache(cache, key, payload) {
  if (payload) {
    cache.delete(key);
    cache.set(key, { payload, cachedAt: Date.now() });
    if (cache.size > 256) cache.delete(cache.keys().next().value);
  }
  return payload;
}

function castBackupEpisodeNumber(show, episode, verifiedFallback, usingJkAnimeSlug) {
  const raw = verifiedFallback?.providerEpisodeId
    ?? (usingJkAnimeSlug
      ? getCanonicalEpisodeNumber(episode, 1)
      : getInventoryProviderEpisodeId(show, episode))
    ?? episode?.providerEpisodeId
    ?? getCanonicalEpisodeNumber(episode, 1);
  const number = Number(raw);
  if (!Number.isFinite(number) || number < 0) return 1;
  // AnimeAV1 uses episode 0 for one-part movies; JKAnime exposes those as 1.
  return number === 0 ? 1 : number;
}

function castEmbedPreference(source = {}) {
  const identity = `${source.provider || ""} ${source.url || source.externalUrl || ""}`.toLowerCase();
  // Prefer segmented H.264 HLS. A Cast receiver can fetch each short segment
  // directly, while relaying one long Streamtape MP4 range through Vercel is
  // killed by the serverless execution limit and produces play-then-freeze.
  if (identity.includes("upnshare") || identity.includes("animeav1.uns.bio")) return 0;
  if (identity.includes("streamwish") || identity.includes("sfastwish")) return 1;
  if (identity.includes("vidhide")) return 2;
  if (identity.includes("filemoon")) return 3;
  if (identity.includes("voe")) return 4;
  if (identity.includes("streamtape")) return 8;
  if (identity.includes("mp4upload")) return 9;
  return 10 + (Number(source.sourceRank) || 0);
}

async function fetchAnimeAv1EpisodeSourcePayload(slug, episodeNumber, options = {}) {
  const cacheKey = `${slug}:${episodeNumber}:SUB`;
  const forceRefresh = Boolean(options.forceRefresh);
  const pendingRefresh = _animeAv1EpisodeSourceInflight.get(cacheKey + ":refresh");
  if (pendingRefresh) return pendingRefresh;
  const cached = forceRefresh ? null : readEpisodeSourcePayloadCache(_animeAv1EpisodeSourceCache, cacheKey);
  if (cached) return cached;
  if (episodeSourceRecentlyMissing("animeav1", cacheKey, forceRefresh)) return null;
  if (forceRefresh) _animeAv1EpisodeSourceCache.delete(cacheKey);

  const inflightKey = forceRefresh ? `${cacheKey}:refresh` : cacheKey;
  let lookup = _animeAv1EpisodeSourceInflight.get(inflightKey);
  if (!lookup) {
    const refreshParam = forceRefresh ? "&refresh=1" : "";
    const endpoint = `/api/animeav1/sources?slug=${encodeURIComponent(slug)}&episode=${encodeURIComponent(episodeNumber)}&variant=SUB${refreshParam}`;
    lookup = fetchWithTimeout(endpoint, { cache: forceRefresh ? "no-store" : "default", priority: options.priority || "auto" }, options.recoverTimeout ? 16000 : ANIMEAV1_SOURCE_TIMEOUT_MS)
      .then(async (response) => {
        const data = await response.json();
        const refreshed = !forceRefresh && readEpisodeSourcePayloadCache(_animeAv1EpisodeSourceCache, cacheKey);
        if (refreshed) return refreshed;
        const hasSources = Boolean(
          (Array.isArray(data?.sources) && data.sources.length)
          || (Array.isArray(data?.castSources) && data.castSources.length)
        );
        if (!hasSources) {
          rememberEpisodeSourceMiss("animeav1", cacheKey, response);
          return null;
        }
        return writeEpisodeSourcePayloadCache(_animeAv1EpisodeSourceCache, cacheKey, data);
      })
      .catch(error => {
        const refreshed = !forceRefresh && readEpisodeSourcePayloadCache(_animeAv1EpisodeSourceCache, cacheKey);
        if (refreshed) return refreshed;
        throw error;
      })
      .finally(() => _animeAv1EpisodeSourceInflight.delete(inflightKey));
    _animeAv1EpisodeSourceInflight.set(inflightKey, lookup);
  }
  return lookup;
}

async function buildAnimeAv1CastCandidate() {
  const show = state.activeShow;
  const episode = state.activeEpisode?.episode;
  if (!show || !episode) return null;
  if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) return null;
  if (!isScraperEnabled("animeav1")) return null;

  const slug = episode.providerAnimeSlug
    || show.animeAv1Slug
    || animeAv1CatalogSlugForShow(show);
  if (!slug) return null;
  const rawEpisodeNumber = getInventoryProviderEpisodeId(show, episode)
    ?? episode.providerEpisodeId
    ?? getCanonicalEpisodeNumber(episode, 1);
  const episodeNumber = Number(rawEpisodeNumber);
  if (!Number.isFinite(episodeNumber) || episodeNumber < 0) return null;

  try {
    const payload = await fetchAnimeAv1EpisodeSourcePayload(slug, episodeNumber);
    if (!payload?.ok || !Array.isArray(payload.castSources)) return null;

    const embeds = payload.castSources
      .filter((source) => source?.type !== "direct" && (source?.externalUrl || source?.url))
      .sort((a, b) => castEmbedPreference(a) - castEmbedPreference(b))
      .slice(0, 6);
    const siteReferer = payload.episodeUrl
      || `https://animeav1.com/media/${encodeURIComponent(slug)}/${encodeURIComponent(episodeNumber)}`;

    for (const source of embeds) {
      const embedUrl = source.externalUrl || source.url;
      const resolved = await attemptResolveEmbed(embedUrl, siteReferer, CAST_EMBED_RESOLVE_TIMEOUT_MS);
      if (!resolved?.url) continue;
      try {
        const mediaUrl = new URL(resolved.url, location.origin);
        if (mediaUrl.port && mediaUrl.port !== "80" && mediaUrl.port !== "443") continue;
      } catch (error) { continue; }
      const playbackUrl = proxiedStreamUrl(resolved.url, resolved.mediaReferer || embedUrl);
      const resolvedType = String(resolved.type || "").toLowerCase();
      const type = streamTypeFromUrl(playbackUrl)
        || (resolvedType === "hls" ? "hls" : (resolvedType === "mp4" ? "file" : ""));
      if (!playbackUrl || !type) continue;
      return {
        label: `AnimeAV1 - ${source.provider || "Cast mirror"}`,
        url: playbackUrl,
        type
      };
    }
    return null;
  } catch (error) {
    console.warn("AnimeAV1 Cast mirror lookup failed:", error);
    return null;
  }
}

async function buildCastBackupCandidate() {
  const show = state.activeShow;
  const episode = state.activeEpisode?.episode;
  if (!show || !episode) return null;
  if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) return null;
  if (!isScraperEnabled("jkanime")) return null;

  const verifiedFallback = getVerifiedFallbackSourceEpisode(show, episode, "jkanime");
  const usingJkAnimeSlug = Boolean(verifiedFallback?.providerAnimeSlug || show.jkAnimeSlug);
  const slug = verifiedFallback?.providerAnimeSlug
    || show.jkAnimeSlug
    || animeAv1CatalogSlugForShow(show)
    || episode.providerAnimeSlug
    || "";
  if (!slug) return null;

  const episodeNumber = castBackupEpisodeNumber(show, episode, verifiedFallback, usingJkAnimeSlug);
  let payload;
  try {
    const endpoint = `/api/jkanime/sources?slug=${encodeURIComponent(slug)}&episode=${encodeURIComponent(episodeNumber)}`;
    const response = await fetchWithTimeout(endpoint, { cache: "no-store" }, 4500);
    if (!response.ok) return null;
    payload = await response.json();
  } catch (error) {
    console.warn("Cast backup lookup failed:", error);
    return null;
  }
  if (!payload?.ok || !Array.isArray(payload.sources)) return null;

  const embeds = payload.sources
    .filter((source) => source?.url || source?.externalUrl)
    .sort((a, b) => castEmbedPreference(a) - castEmbedPreference(b))
    .slice(0, 6);
  const siteReferer = (() => {
    try { return new URL(payload.episodeUrl || `https://jkanime.net/${slug}/${episodeNumber}`).origin + "/"; }
    catch (error) { return "https://jkanime.net/"; }
  })();

  for (const source of embeds) {
    const embedUrl = source.url || source.externalUrl;
    const resolved = await attemptResolveEmbed(embedUrl, siteReferer, CAST_EMBED_RESOLVE_TIMEOUT_MS);
    if (!resolved?.url) continue;
    try {
      const mediaUrl = new URL(resolved.url, location.origin);
      if (mediaUrl.port && mediaUrl.port !== "80" && mediaUrl.port !== "443") continue;
    } catch (error) { continue; }
    const resolvedType = String(resolved.type || "").toLowerCase();
    // These HLS tokens are resolved from Vercel's network and may be tied to its
    // IP/ASN. They also do not consistently expose CORS to the Cast receiver.
    // The existing source relay rewrites each playlist URI back through one
    // short-lived request, avoiding both the token mismatch and the 30-second
    // timeout that made a single progressive MP4 relay stall mid-playback.
    const playbackUrl = proxiedStreamUrl(resolved.url, resolved.mediaReferer || embedUrl);
    const type = streamTypeFromUrl(playbackUrl)
      || (resolvedType === "hls" ? "hls" : (resolvedType === "mp4" ? "file" : ""));
    if (!playbackUrl || !type) continue;
    return {
      label: `JKAnime - ${source.provider || "TV fallback"}`,
      url: playbackUrl,
      type
    };
  }
  return null;
}

async function buildPreparedCastCandidateList() {
  const base = buildCastCandidateList();
  const [animeAv1Backup, jkAnimeBackup] = await Promise.all([
    Promise.race([
      buildAnimeAv1CastCandidate(),
      wait(CAST_ANIMEAV1_PREPARE_TIMEOUT_MS).then(() => null)
    ]),
    Promise.race([
      buildCastBackupCandidate(),
      wait(CAST_BACKUP_PREPARE_TIMEOUT_MS).then(() => null)
    ])
  ]);
  const backups = [animeAv1Backup, jkAnimeBackup].filter(Boolean);
  if (!backups.length) return base;
  return [...base.slice(0, Math.max(0, 4 - backups.length)), ...backups].slice(0, 4);
}

// The poster travels in the player iframe's QUERY STRING, so its length is
// charged against the request line, not the body. A data: URI poster is base64
// artwork - tens of kilobytes at least - and Chrome answered the resulting URL
// with 431 Request Header Fields Too Large and refused to load the player at
// all. Playback only recovered because a later retry happened to carry an
// ordinary https URL instead.
//
// Only real http(s) artwork is worth passing. A data: or blob: URI is dropped,
// and so is any URL long enough to threaten the limit on its own. The poster is
// an optional hint: when it is omitted the player uses its own fallback, which
// is a far better outcome than a player that will not load.
const PLAYER_POSTER_MAX_LENGTH = 1024;
function playerPosterParam(poster) {
  const value = String(poster == null ? "" : poster).trim();
  if (!value) return "";
  if (!/^https?:\/\//i.test(value)) return "";
  if (value.length > PLAYER_POSTER_MAX_LENGTH) return "";
  return value;
}

function legacyIframeFullscreenAttribute() {
  // The modern allow policy already grants fullscreen; retain the old fallback only when needed.
  return typeof HTMLIFrameElement !== "undefined" && "allow" in HTMLIFrameElement.prototype
    ? "" : "allowfullscreen";
}

function buildPlayerUrl(videoUrl = "", title = "", options = {}) {
  const playerUrl = new URL("/player/player.html", location.origin);
  if (PLAYER_SHELL_VERSION) playerUrl.searchParams.set("v", PLAYER_SHELL_VERSION);
  const source = isLocalSourceProxyUrl(videoUrl)
    ? localSourceProxyPath(videoUrl)
    : resolveSourceEndpoint(videoUrl);
  playerUrl.searchParams.set("src", source);
  if (options.castSrc) playerUrl.searchParams.set("castSrc", options.castSrc);
  if (title) playerUrl.searchParams.set("title", title);
  if (options.episode) playerUrl.searchParams.set("episode", options.episode);
  if (options.series) playerUrl.searchParams.set("series", options.series);
  const posterParam = playerPosterParam(options.poster);
  if (posterParam) playerUrl.searchParams.set("poster", posterParam);
  if (options.subtitle) playerUrl.searchParams.set("subtitle", options.subtitle);
  if (options.type) playerUrl.searchParams.set("type", options.type);
  if (options.start) playerUrl.searchParams.set("start", String(options.start));
  if (options.fit) playerUrl.searchParams.set("fit", options.fit);
  if (options.controls) playerUrl.searchParams.set("controls", "1");
  if (options.audio) playerUrl.searchParams.set("audio", options.audio);
  if (options.subtitles) playerUrl.searchParams.set("subtitles", options.subtitles);
  if (options.forceSubtitles) playerUrl.searchParams.set("forceSubtitles", "1");
  if (options.hasNext) playerUrl.searchParams.set("hasNext", "1");
  if (typeof state !== "undefined" && state?.appLanguage === "es") playerUrl.searchParams.set("ui", "es");
  // Skip segments travel as "start,end" seconds (decimals kept). The player
  // validates and ignores anything malformed, so a bad scrape can never stop an
  // episode from opening. episodeKey stamps who they belong to, so a segment
  // update that arrives after the viewer has moved on is discarded there.
  if (options.intro) playerUrl.searchParams.set("intro", options.intro);
  if (options.outro) playerUrl.searchParams.set("outro", options.outro);
  if (options.episodeKey) playerUrl.searchParams.set("episodeKey", options.episodeKey);
  // How many valid sources this episode really has, so the player can tell
  // "try another server" from "there is no other server".
  if (Number(options.sourceCount) > 0) playerUrl.searchParams.set("sources", String(options.sourceCount));
  if (Array.isArray(options.tracks) && options.tracks.length) {
    playerUrl.searchParams.set("tracks", encodeURIComponent(JSON.stringify(options.tracks.slice(0, 8))));
  }
  if (options.quality != null) playerUrl.searchParams.set("quality", String(options.quality));
  return playerUrl.toString();
}

function openPlayer(videoUrl, title = "", options = {}) {
  if (!videoUrl) {
    showToast(playerWords("No playable video source found.", "No se encontró ningún vídeo."));
    return "";
  }
  const playerUrl = buildPlayerUrl(videoUrl, title, options);
  window.location.assign(playerUrl);
  return playerUrl;
}

// Skip-segment plumbing. The player owns the behaviour; this side only decides
// what to hand it. Kept as a list so a third segment ("recap") needs one entry
// here and one in the player's SEGMENT_DEFS, and nothing else.
const PLAYER_SKIP_SEGMENTS = ["intro", "outro"];

// Informational codec label on the source picker. REUSES the detector that already
// lives in the player frame rather than duplicating it - the player is what has to
// make the cast decision, so there is one implementation and one answer. It can
// only speak for the source actually loaded, so only that entry is labelled and the
// rest are left alone rather than guessed at. Purely a label: the source stays
// selectable, because AV1 plays perfectly well locally.
const CAST_CODEC_LABELS = {
  "AV1": "AV1 \u00b7 Cast when supported",
  "H.264": "H.264 \u00b7 Chromecast compatible",
  "HEVC": "HEVC \u00b7 Chromecast support varies",
  "VP9": "VP9 \u00b7 Chromecast compatible"
};

async function annotateSourcePickerCodecs(root = document) {
  const buttons = [...root.querySelectorAll("[data-player-source]")];
  if (!buttons.length) return;
  const episode = state.activeEpisode?.episode;
  // episode.selectedSourceId is the PROVIDER id ("animeav1-hls-..."), while the
  // picker button carries the NORMALIZED option id ("direct"). Comparing the two
  // never matched, so the badge was skipped on the only row. Identify the row with
  // the same predicate the filter uses - the option whose URL is the stream actually
  // loaded - and fall back to the sole row when there is only one.
  const sources = episode ? (getEpisodePlaybackSources(episode) || []) : [];
  const active = (typeof isActivePlaybackSource === "function"
    ? sources.find((s) => isActivePlaybackSource(s, episode))
    : null) || (sources.length === 1 ? sources[0] : null);
  const activeId = active?.id;
  const frame = document.getElementById("animePlayerFrame");
  let detector = null;
  try { detector = frame?.contentWindow?.__ZENKAI_CAST_DEBUG__ || null; } catch (error) { detector = null; }
  if (!detector || typeof detector.detectCodec !== "function") return;
  let info = null;
  try { info = await detector.detectCodec(); } catch (error) { return; }
  const codec = info?.detectedVideoCodec || "UNKNOWN";
  const text = CAST_CODEC_LABELS[codec] || "Codec unknown";
  for (const button of buttons) {
    // Only the entry that IS the loaded source - never a guess about the others.
    if (activeId && button.dataset.playerSource !== activeId) continue;
    if (button.querySelector(".source-codec-note")) continue;
    const note = document.createElement("span");
    note.className = "source-codec-note";
    note.dataset.codec = codec;
    note.textContent = text;
    button.appendChild(note);
  }
}

// One tiny fetch per anime, cached for the session, rather than an AniSkip call
// per playback. Keyed by MAL id, so it is independent of which streaming source
// is selected - switching source keeps the same timestamps.
const _skipTimesByMal = new Map();
const _skipTimesPromisesByMal = new Map();
const _skipTimesCheckedEpisodes = new Set();

function skipTimesCacheKey(show) {
  const mal = Number(show?.malId || 0);
  return Number.isFinite(mal) && mal > 0 ? mal : 0;
}

async function warmSkipTimes(show, episode = null) {
  const mal = skipTimesCacheKey(show);
  // No MAL id means no lookup at all - we never guess one from the title.
  if (!mal) return {};
  const number = Number(episode?.canonicalEpisode ?? episode?.episode ?? episode?.number ?? 0);
  const exactEpisode = Number.isInteger(number) && number > 0 ? number : 0;
  const requestKey = `${mal}:${exactEpisode || "all"}`;
  const checkedKey = exactEpisode ? `${mal}:${exactEpisode}` : "";
  if (checkedKey && _skipTimesCheckedEpisodes.has(checkedKey)) return _skipTimesByMal.get(mal) || {};
  if (!exactEpisode && _skipTimesByMal.has(mal)) return _skipTimesByMal.get(mal);
  if (_skipTimesPromisesByMal.has(requestKey)) return _skipTimesPromisesByMal.get(requestKey);

  // Let the whole-map preload finish first. If it contains this episode there is
  // no reason to ask the server for the exact live fallback too.
  const allRequest = _skipTimesPromisesByMal.get(`${mal}:all`);
  if (exactEpisode && allRequest) {
    await allRequest;
    if (_skipTimesByMal.get(mal)?.[String(exactEpisode)]) return _skipTimesByMal.get(mal);
    if (_skipTimesPromisesByMal.has(requestKey)) return _skipTimesPromisesByMal.get(requestKey);
  }

  const request = (async () => {
    try {
      const query = new URLSearchParams({ malId: String(mal) });
      if (exactEpisode) query.set("episode", String(exactEpisode));
      const response = await fetchWithTimeout(`/api/skip-times?${query.toString()}`, {}, exactEpisode ? 7500 : 4000);
      const payload = await response.json();
      const episodes = payload && typeof payload.episodes === "object" ? payload.episodes : {};
      const merged = { ...(_skipTimesByMal.get(mal) || {}), ...episodes };
      _skipTimesByMal.set(mal, merged);
      return merged;
    } catch (error) {
      // Absent timestamps are a normal outcome; the buttons just stay hidden.
      if (!_skipTimesByMal.has(mal)) _skipTimesByMal.set(mal, {});
      return _skipTimesByMal.get(mal);
    } finally {
      if (checkedKey) _skipTimesCheckedEpisodes.add(checkedKey);
      _skipTimesPromisesByMal.delete(requestKey);
    }
  })();
  _skipTimesPromisesByMal.set(requestKey, request);
  return request;
}

// episode.intro / episode.outro win when a provider ever supplies them; the
// AniSkip map is the fallback. Either way the player receives generic metadata.
function resolveEpisodeSkipSegment(show, episode, name) {
  const direct = episode?.[name];
  if (direct) return direct;
  const mal = skipTimesCacheKey(show);
  if (!mal) return null;
  const number = Number(episode?.episode ?? episode?.number);
  if (!Number.isFinite(number)) return null;
  return _skipTimesByMal.get(mal)?.[String(number)]?.[name] || null;
}

// { start, end } in seconds, decimals allowed -> "start,end". Returns "" for
// anything that is not a usable pair; the same rules are re-checked in the
// player, because metadata can also arrive by postMessage.
function skipSegmentParam(segment) {
  if (!segment || typeof segment !== "object") return "";
  const start = Number(segment.start);
  const end = Number(segment.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  if (start < 0 || end <= start) return "";
  return `${start},${end}`;
}

// Identifies the episode the segments were read from, so the player can drop a
// late update meant for an episode the viewer has already left.
function episodeSkipKey(episode) {
  if (!episode) return "";
  return String(episode.episodeKey || episode.id || episode.url || (episode.episode ?? episode.number ?? ""));
}

function episodeSkipSegmentsPayload(show, episode) {
  const payload = { episodeKey: episodeSkipKey(episode) };
  for (const segmentName of PLAYER_SKIP_SEGMENTS) {
    const segment = resolveEpisodeSkipSegment(show, episode, segmentName);
    if (skipSegmentParam(segment)) {
      payload[segmentName] = { start: Number(segment.start), end: Number(segment.end) };
    }
  }
  return payload;
}

function animeYTDirectPlaybackUrl(source, url = "") {
  if (!source || typeof isAnimeYTSource !== "function" || !isAnimeYTSource(source)) return "";
  try {
    const target = new URL(originalStreamUrlFromProxy(url));
    return target.protocol === "https:" && !target.username && !target.password && !target.port
      && !target.search && !target.hash && /(^|\.)archive\.org$/i.test(target.hostname)
      && /\.mp4$/i.test(target.pathname) ? target.href : "";
  } catch { return ""; }
}

function buildApkPlayerUrl(url = "", useNativeControls = false, episode = null,
  selectedSource = episode ? getSelectedEpisodeSource(episode) : null) {
  const options = {};
  const typeHint = streamTypeQueryValue(streamTypeFromUrl(url));
  if (typeHint) options.type = typeHint;
  const preferences = getLanguagePreferences();
  const directAnimeYT = animeYTDirectPlaybackUrl(selectedSource, url);
  if (directAnimeYT) {
    // Public Omega MP4s play without CORS in the iframe. Keep the existing
    // CORS relay for Cast/codec probes, not for ordinary video delivery.
    options.castSrc = proxiedStreamUrl(url, selectedSource.referer || selectedSource.siteUrl || "");
    url = directAnimeYT;
  }
  const isAdultSource = Boolean(
    selectedSource && isPreferredAdultSource(selectedSource)
      || (state.activeShow && typeof AdultMode !== "undefined" && AdultMode.isAdultContent(state.activeShow))
  );
  const sourceLanguage = String(selectedSource?.languageVersion || selectedSource?.audioLanguage || "").toLowerCase();
  const effectiveLanguage = state.activeShow && episode
    ? preferredWatchLanguageForEpisode(state.activeShow, episode)
    : preferredWatchLanguage();
  const isSpanishSource = /^(?:spanish|es|lat|latino)$/.test(sourceLanguage)
    || (!sourceLanguage && effectiveLanguage === "spanish");
  options.audio = isAdultSource
    ? (preferences.audio || "")
    : (isSpanishSource ? "spanish" : "japanese");
  options.subtitles = isAdultSource
    ? "spanish"
    : (isSpanishSource ? "none" : "spanish");
  options.forceSubtitles = isAdultSource;
  const externalTracks = [
    ...normalizeSubtitleTracks(episode || {}),
    ...normalizeSubtitleTracks(selectedSource || {})
  ].filter((track, index, tracks) => track.url && tracks.findIndex((candidate) => candidate.url === track.url) === index);
  if (externalTracks.length) options.tracks = externalTracks;
  options.quality = Number(state.uiPreferences.playerQuality || 0);
  if (useNativeControls || state.uiPreferences.playerInterface === "native") {
    options.controls = true;
  }
  if (episode) {
    const resumeAt = getResumePosition(episode);
    if (resumeAt > 0) {
      options.start = resumeAt;
    }
  }
  options.fit = state.uiPreferences.playerFit || "contain";
  options.episode = currentEpisodeKicker();
  // A TV shows this on its own screen, where "Episode 1" alone says nothing.
  options.series = state.activeShow ? getShowTitle(state.activeShow) : "";
  options.hasNext = Boolean(getEpisodeNavigationTargets().next);
  for (const segmentName of PLAYER_SKIP_SEGMENTS) {
    const value = skipSegmentParam(resolveEpisodeSkipSegment(state.activeShow, episode, segmentName));
    if (value) options[segmentName] = value;
  }
  options.episodeKey = episodeSkipKey(episode);
  // Counted from the same list the picker renders, so the two can never disagree.
  options.sourceCount = episode ? (getEpisodePlaybackSources(episode) || []).length : 0;
  options.poster = episodeThumb(
    episode || state.activeEpisode?.episode || {},
    state.activeEpisode?.season || {},
    state.activeShow || {}
  );
  const playerTitle = currentEpisodeTitle() || state.activeShow?.title || state.activeShow?.romajiTitle || episode?.showTitle || "ZenkaiTV";
  const hash = streamTypeFromUrl(url) === "dash"
    ? "#dash"
    : streamTypeFromUrl(url) === "file"
      ? "#file"
      : "";
  return `${buildPlayerUrl(url, playerTitle, options)}${hash}`;
}

function createApkPlayerController(iframe, options = {}) {
  const events = document.createDocumentFragment();
  const controller = {
    duration: 0,
    currentTime: 0,
    bufferedEnd: 0,
    paused: true,
    playbackFailed: false,
    muted: false,
    volume: Number(state.uiPreferences.defaultVolume ?? 0.1),
    playbackRate: 1,
    resolution: "",
    qualities: [],
    audioLanguages: [],
    isApkPlayer: true,
    addEventListener: (...args) => events.addEventListener(...args),
    removeEventListener: (...args) => events.removeEventListener(...args),
    dispatchEvent: (...args) => events.dispatchEvent(...args),
    play() {
      this.paused = false;
      postApkPlayerCommand(iframe, "play", 1);
      events.dispatchEvent(new Event("play"));
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
      postApkPlayerCommand(iframe, "pause", 0);
      events.dispatchEvent(new Event("pause"));
    }
  };

  Object.defineProperty(controller, "currentTime", {
    get() { return this._currentTime || 0; },
    set(value) {
      this._currentTime = Number(value) || 0;
      postApkPlayerCommand(iframe, "seek", this._currentTime);
    }
  });
  Object.defineProperty(controller, "playbackRate", {
    get() { return this._playbackRate || 1; },
    set(value) {
      this._playbackRate = Number(value) || 1;
      postApkPlayerCommand(iframe, "speed", this._playbackRate);
    }
  });
  Object.defineProperty(controller, "volume", {
    get() { return Number.isFinite(this._volume) ? this._volume : Number(state.uiPreferences.defaultVolume ?? 0.1); },
    set(value) {
      this._volume = Math.max(0, Math.min(1, Number(value) || 0));
      postApkPlayerCommand(iframe, "volume", this._volume);
      emit("volumechange");
    }
  });
  Object.defineProperty(controller, "muted", {
    get() { return Boolean(this._muted); },
    set(value) {
      this._muted = Boolean(value);
      postApkPlayerCommand(iframe, "muted", this._muted);
      emit("volumechange");
    }
  });

  function emit(type) {
    events.dispatchEvent(new Event(type));
  }

  function syncNextEpisodeState() {
    const available = typeof options.hasNext === "function"
      ? Boolean(options.hasNext())
      : Boolean(options.hasNext);
    postApkPlayerCommand(iframe, "hasNext", available);
  }

  // Only a player that may change servers is told about them (canPickServer).
  controller.syncServers = (notice = "") => {
    const menu = disposed ? null : options.servers?.();
    if (menu) postApkPlayerCommand(iframe, "servers", { ...menu, notice });
  };

  let disposed = false;
  // A relay switch emits loadedmetadata again on the same video. Only the
  // initial handshake owns defaults, never a later seek or recovery.
  let settingsApplied = false;
  // What the viewer had before counts from the start: this player can break, or be
  // replaced, before it is ready to take it over.
  if (options.recovery) {
    controller._volume = options.recovery.volume;
    controller._playbackRate = options.recovery.rate;
    controller._muted = options.recovery.muted;
    controller.subtitleVisibility = options.recovery.subtitles;
  }
  function restorePlayerSettings() {
    if (disposed || settingsApplied) return;
    settingsApplied = true;
    const settings = options.recovery;
    controller.volume = settings?.volume ?? state.sessionVolume ?? Number(state.uiPreferences.defaultVolume ?? 0.1);
    if (!settings) {
      if (state.sessionSpeed) controller.playbackRate = state.sessionSpeed;
      return;
    }
    controller.playbackRate = settings.rate;
    controller.muted = settings.muted;
    if (typeof settings.subtitles === "boolean") postApkPlayerCommand(iframe, "subtitleVisibility", settings.subtitles);
    if (settings.paused) controller.pause();
  }

  function onMessage(event) {
    if (disposed || event.source !== iframe.contentWindow) return;
    let data = event.data;
    try {
      if (typeof data === "string") data = JSON.parse(data);
    } catch (error) {
      return;
    }
    if (!data?.vcmd) return;
    const command = data.vcmd;
    const value = data.val;
    if (command === "activity") {
      iframe.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
      return;
    }
    if (command === "next") {
      options.onNext?.();
      return;
    }
    if (command === "previous") {
      options.onPrevious?.();
      return;
    }
    if (command === "servers") {
      controller.syncServers();
      return;
    }
    if (command === "server") {
      options.onServer?.(String(value || ""));
      return;
    }
    if (command === "episodes") {
      options.onEpisodes?.(value || {});
      return;
    }
    if (command === "episode") {
      options.onEpisode?.(value || {});
      return;
    }
    if (command === "report") {
      options.onReport?.();
      return;
    }
    // Cast-only. The player frame is opened with ONE src, so without this there
    // is nothing for a failed cast to fall back to.
    if (command === "castCandidates") {
      Promise.resolve(buildPreparedCastCandidateList())
        .then((candidates) => postApkPlayerCommand(iframe, "castCandidates", candidates))
        .catch(() => postApkPlayerCommand(iframe, "castCandidates", buildCastCandidateList()));
      return;
    }
    if (command === "back") {
      options.onBack?.();
      return;
    }
    if (command === "toggleFullscreen") {
      toggleNativeFullscreen();
      return;
    }
    if (value && typeof value === "object") {
      if (Number.isFinite(value.position)) controller._currentTime = value.position;
      if (Number.isFinite(value.duration)) controller.duration = value.duration;
      if (Number.isFinite(value.buffer)) controller.bufferedEnd = value.buffer;
      if (settingsApplied || !options.recovery) {
        if (Number.isFinite(value.volume)) controller._volume = value.volume;
        if (Number.isFinite(value.rate)) controller._playbackRate = value.rate;
        if (typeof value.muted === "boolean") controller._muted = value.muted;
        if (typeof value.subtitles === "boolean") controller.subtitleVisibility = value.subtitles;
        // The volume and speed the viewer leaves go on into the next episode.
        if (settingsApplied && command === "volume" && value.volume > 0) state.sessionVolume = value.volume;
        if (settingsApplied && command === "time" && value.rate > 0) state.sessionSpeed = value.rate;
      }
    }
    if (command === "ready" || command === "loadedmetadata") {
      emit("loadedmetadata");
      syncNextEpisodeState();
      if (typeof syncPlayerView === "function") syncPlayerView();
      postApkPlayerCommand(iframe, "segments", options.skipSegments?.() || {});
      postApkPlayerCommand(iframe, "autoNext", state.uiPreferences.autoplayNext !== false);
      postApkPlayerCommand(iframe, "scale", playerFitScaleValue());
      postApkPlayerCommand(iframe, "quality", Number(state.uiPreferences.playerQuality || 0));
      postApkPlayerCommand(iframe, "audiolang", getLanguagePreferences().audio || "");
      restorePlayerSettings();
    } else if (command === "play") {
      controller.paused = false;
      emit("play");
    } else if (command === "pause") {
      controller.paused = true;
      emit("pause");
    } else if (command === "time") {
      emit("timeupdate");
    } else if (command === "durationchange") {
      emit("durationchange");
    } else if (command === "progress") {
      emit("progress");
    } else if (command === "waiting" || command === "initializing") {
      emit("waiting");
    } else if (command === "canplay" || command === "playing") {
      controller.playbackFailed = false;
      controller.paused = false;
      emit("canplay");
      emit("playing");
    } else if (command === "complete") {
      controller.stayAfterEnd = Boolean(value?.stay);
      emit("ended");
    } else if (command === "error") {
      controller.playbackFailed = true;
      if (options.onReport && typeof Feedback !== "undefined") Feedback.note("video", value);
      emit("error");
    } else if (command === "resolution") {
      controller.resolution = String(value || "");
      options.onResolution?.(controller.resolution);
    } else if (command === "qualities") {
      controller.qualities = Array.isArray(value) ? value : [];
      options.onQualities?.(controller.qualities);
    } else if (command === "artworkFrame") {
      controller.artworkFrame = value;
      options.onArtworkFrame?.(value);
      emit("artworkframe");
    } else if (command === "langavail") {
      controller.audioLanguages = String(value || "").split(",").filter(Boolean);
    }
  }

  window.addEventListener("message", onMessage);
  controller.destroy = () => {
    disposed = true;
    window.removeEventListener("message", onMessage);
  };
  iframe.addEventListener("load", () => {
    if (disposed) return;
    syncNextEpisodeState();
    if (typeof syncPlayerView === "function") syncPlayerView();
    controller.syncServers();
    postApkPlayerCommand(iframe, "segments", options.skipSegments?.() || {});
    postApkPlayerCommand(iframe, "scale", playerFitScaleValue());
    postApkPlayerCommand(iframe, "quality", Number(state.uiPreferences.playerQuality || 0));
    postApkPlayerCommand(iframe, "audiolang", getLanguagePreferences().audio || "");
  });
  return controller;
}

function postApkPlayerCommand(iframe, command, value) {
  iframe?.contentWindow?.postMessage(JSON.stringify({ vcmd: command, val: value }), "*");
}

// True if the native Android ExoPlayer bridge exists and accepted the stream.
// In the browser there is no bridge, so this is a no-op and the WebView player
// runs as before.
function playInNativeAndroidPlayer(streamUrl, streamType) {
  try {
    const bridge = window.ZenkaiNative;
    if (!streamUrl || !bridge || typeof bridge.play !== "function") return false;
    const abs = new URL(streamUrl, location.origin).href;   // ExoPlayer needs an absolute URL
    const show = state.activeShow ? getShowTitle(state.activeShow) : "";
    const epObj = state.activeEpisode?.episode;
    const epNum = (epObj && (epObj.episode || epObj.number)) || "";
    const title = [show, epNum ? `Episode ${epNum}` : ""].filter(Boolean).join(" — ");
    bridge.play(abs, title, streamType || "auto", "{}");
    if (typeof onTv !== "function" || !onTv()) showToast("Opening native player…"); // on a TV it covers the screen at once
    return true;
  } catch (_) {
    return false;
  }
}

// Reusable Video Player component supporting HLS, adaptive quality fallback, loading states, error states and custom controls.
class VideoPlayer {
  constructor(videoElement, props) {
    this.video = videoElement;
    this.props = {
      src: props.src || "",
      poster: props.poster || "",
      title: props.title || "",
      subtitles: props.subtitles || [],
      sources: props.sources || []
    };
    this.hlsInstance = null;
  }

  async init() {
    const video = this.video;
    const url = this.props.src;
    if (!video || !url) return;

    if (this.props.poster) {
      video.poster = this.props.poster;
    }

    const sourceUrl = proxiedStreamUrl(url);
    const streamType = streamTypeFromUrl(sourceUrl) || streamTypeFromUrl(url);

    // Clean up any old HLS instance first
    this.destroy();

    // 1. Use hls.js for browsers that do not support HLS natively
    if (streamType === "hls" && !video.canPlayType("application/vnd.apple.mpegurl")) {
      console.info("[VideoPlayer] Initializing HLS stream via hls.js:", sourceUrl);
      const Hls = await loadHlsScript();
      if (Hls?.isSupported?.()) {
        return new Promise((resolve) => {
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 60,
            manifestLoadingTimeOut: streamNeedsSlowManifestGrace(sourceUrl) ? 9000 : 4500,
            manifestLoadingMaxRetry: 0,
            xhrSetup: (xhr) => {
              const proxyHost = streamProxyHost(url);
              if (proxyHost) xhr.setRequestHeader("X-Stream-Prox", proxyHost);
            }
          });

          this.hlsInstance = hls;
          video._animeTvHls = hls;

          hls.on(Hls.Events?.MEDIA_ATTACHED || "hlsMediaAttached", () => {
            console.log("[VideoPlayer] HLS Media attached successfully.");
          });

          // Wait for MANIFEST_PARSED to resolve playback readiness
          hls.on(Hls.Events?.MANIFEST_PARSED || "hlsManifestParsed", (event, data) => {
            console.log("[VideoPlayer] HLS Manifest parsed successfully.");
            resolve();
          });

          // Update subtitle/resolution status dynamically when levels switch (ABR Quality Fallback)
          hls.on(Hls.Events?.LEVEL_SWITCHED || "hlsLevelSwitched", (event, data) => {
            const level = hls.levels[data.level];
            if (level && level.height) {
              const status = document.querySelector("#subtitleStatus");
              if (status) {
                const streamName = streamType ? streamType.toUpperCase() : "Direct";
                status.textContent = `${streamName} stream · ${level.height}p`;
              }
            }
          });

          let networkRecoveries = 0;
          let mediaRecoveries = 0;
          const failPlayback = () => {
            hls.destroy();
            video._animeTvHls = null;
            const errEvent = new Event("error");
            video.dispatchEvent(errEvent);
          };

          hls.on(Hls.Events?.ERROR || "hlsError", (event, data) => {
            const responseCode = Number(data?.response?.code || data?.response?.status || 0);
            const manifestDetails = String(data?.details || "");
            const manifestUnavailable = /manifest/i.test(manifestDetails)
              && (
                responseCode >= 400
                || /(?:error|timeout)/i.test(manifestDetails)
              );
            if (manifestUnavailable) {
              console.error(`[VideoPlayer] HLS manifest unavailable (${responseCode || manifestDetails}). Triggering fallback.`);
              try { hls.stopLoad?.(); } catch (error) {}
              failPlayback();
              return;
            }
            if (data.fatal) {
              console.error(`[VideoPlayer] Fatal HLS error: ${data.type} - ${data.details}`, data);
              switch (data.type) {
                case Hls.ErrorTypes.NETWORK_ERROR:
                  networkRecoveries += 1;
                  if (networkRecoveries > 3) {
                    console.error("[VideoPlayer] Network recovery exhausted. Triggering fallback.");
                    failPlayback();
                    break;
                  }
                  console.log("[VideoPlayer] Network error, attempting to recover...");
                  setTimeout(() => {
                    if (video._animeTvHls !== hls) return;
                    try {
                      hls.stopLoad();
                      hls.startLoad(video.currentTime || -1);
                      video.play()?.catch(() => {});
                    } catch (error) {
                      failPlayback();
                    }
                  }, networkRecoveries * 300);
                  break;
                case Hls.ErrorTypes.MEDIA_ERROR:
                  mediaRecoveries += 1;
                  if (mediaRecoveries > 2) {
                    console.error("[VideoPlayer] Media recovery exhausted. Triggering fallback.");
                    failPlayback();
                    break;
                  }
                  console.log("[VideoPlayer] Media error, attempting to recover...");
                  try {
                    hls.recoverMediaError();
                    video.play()?.catch(() => {});
                  } catch (error) {
                    failPlayback();
                  }
                  break;
                default:
                  console.error("[VideoPlayer] Unrecoverable HLS error. Triggering fallback.");
                  failPlayback();
                  break;
              }
            }
          });

          hls.loadSource(sourceUrl);
          hls.attachMedia(video);

          // Force resolve if parsing manifest takes too long
          setTimeout(() => {
            resolve();
          }, 1000);
        });
      } else {
        console.error("[VideoPlayer] HLS is not supported by this browser.");
        showToast(playerWords("HLS is not supported.", "Este navegador no admite este vídeo."));
        const errEvent = new Event("error");
        video.dispatchEvent(errEvent);
        return;
      }
    } else if (streamType === "hls") {
      // 2. Use native HLS playback for Safari/iOS when possible
      console.info("[VideoPlayer] Initializing HLS stream natively:", sourceUrl);
      video.src = sourceUrl;
    } else {
      // 3. For MP4/direct file links, assign directly
      console.info("[VideoPlayer] Initializing MP4/direct file stream:", sourceUrl);
      video.src = sourceUrl;
    }
  }

  destroy() {
    if (this.hlsInstance) {
      console.log("[VideoPlayer] Destroying hls.js instance.");
      try {
        this.hlsInstance.destroy();
      } catch (err) {
        console.warn("[VideoPlayer] Error destroying HLS instance:", err);
      }
      this.hlsInstance = null;
    }
    if (this.video && this.video._animeTvHls) {
      this.video._animeTvHls = null;
    }
  }
}

async function setupVideoSource(video, url) {
  if (!video || !url) return;
  const sourceUrl = proxiedStreamUrl(url);
  const streamType = streamTypeFromUrl(sourceUrl) || streamTypeFromUrl(url);
  
  if (playInNativeAndroidPlayer(sourceUrl, streamType)) return;

  const episode = state.activeEpisode?.episode || {};
  const tracks = normalizeSubtitleTracks(episode).map(t => ({
    label: t.label || t.language || "Subtitle",
    src: t.url,
    lang: t.language || "es"
  }));
  const sources = getEpisodePlaybackSources(episode).map(s => ({
    label: s.label || s.id,
    url: s.videoUrl || s.externalUrl,
    type: s.type === "iframe" ? "iframe" : (streamTypeFromUrl(s.videoUrl) === "hls" ? "hls" : "mp4")
  }));

  const playerComponent = new VideoPlayer(video, {
    src: url,
    poster: getWatchPosterArtwork(state.activeShow, state.activeEpisode?.season) || "",
    title: currentEpisodeLabel(),
    subtitles: tracks,
    sources: sources
  });

  video._playerComponentInstance = playerComponent;
  return playerComponent.init();
}

function renderPlayerPanelContent(type, episode, url, tracks = []) {
  const buffered = document.querySelector("#animePlayer")?.buffered;
  const duration = document.querySelector("#animePlayer")?.duration || 0;
  const bufferedEnd = buffered?.length ? buffered.end(buffered.length - 1) : 0;
  if (type === "network") {
    const percent = duration ? Math.round((bufferedEnd / duration) * 100) : 0;
    return `
      <strong>Network status</strong>
      <p>Buffered: ${Number.isFinite(percent) ? percent : 0}%</p>
      <p>Playback uses the selected server directly when possible.</p>
    `;
  }
  if (type === "speed") {
    return `
      <strong>Playback speed</strong>
      <div class="vid-panel-grid">
        ${[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => `
          <button class="focusable vid-panel-choice" type="button" data-rate="${rate}">x${rate}</button>
        `).join("")}
      </div>
    `;
  }
  if (type === "subtitles") {
    const subtitleTracks = getAvailableSubtitles(episode);
    return `
      <strong>Subtitles</strong>
      <div class="vid-panel-grid">
        ${subtitleTracks.map((track) => `
          <button class="focusable vid-panel-choice" type="button" data-sub-choice="${track}">${languageOptionLabel(track, "subtitles")}</button>
        `).join("")}
      </div>
      ${tracks.length ? `<p>${tracks.length} subtitle file${tracks.length === 1 ? "" : "s"} connected.</p>` : `<p>No subtitle file is connected for this server.</p>`}
    `;
  }
  if (type === "sources") {
    const allSources = getEpisodePlaybackSources(episode);
    const current = getSelectedEpisodeSource(episode);
    const q = Number(state.uiPreferences.playerQuality || 0);
    const qualities = [["0", "Auto"], ["1", "Highest"], ["2", "Second"], ["3", "Third"]];
    return `
      <strong>Servers</strong>
      <div class="vid-panel-grid">
        ${allSources.length ? allSources.map((source) => `
          <button class="focusable vid-panel-choice ${current && source.id === current.id ? "is-active" : ""}" type="button" data-player-source="${escapeHtml(source.id)}">
            <span class="choice-icon">${current && source.id === current.id ? "►" : "▷"}</span>
            <span class="choice-text">${escapeHtml(source.label || source.id || "Server")}</span>
          </button>
        `).join("") : `<p>No other servers found for this episode.</p>`}
      </div>
      <strong>Quality</strong>
      <div class="vid-panel-grid">
        ${qualities.map(([val, label]) => `
          <button class="focusable vid-panel-choice ${q === Number(val) ? "is-active" : ""}" type="button" data-quality="${val}">${label}</button>
        `).join("")}
      </div>
    `;
  }
  return `
    <strong>More options</strong>
    <div class="vid-panel-grid">
      <button class="focusable vid-panel-choice" type="button" data-copy-url>
        <span class="choice-icon">🔗</span>
        <span class="choice-text">Copy stream link</span>
      </button>
      <button class="focusable vid-panel-choice" type="button" data-download-url>
        <span class="choice-icon">⤓</span>
        <span class="choice-text">Download video</span>
      </button>
      <button class="focusable vid-panel-choice" type="button" data-reload-player>
        <span class="choice-icon">↻</span>
        <span class="choice-text">Reload player</span>
      </button>
    </div>
  `;
}

function openPlayerPanel(frame, type, video, episode, url, tracks = []) {
  const panel = frame.querySelector("#playerPanel");
  if (!panel) return;
  if (!panel.hidden && panel.dataset.panelType === type) {
    panel.hidden = true;
    panel.innerHTML = "";
    panel.dataset.panelType = "";
    return;
  }
  panel.dataset.panelType = type;
  panel.innerHTML = renderPlayerPanelContent(type, episode, url, tracks);
  panel.hidden = false;
  // Sources panel — switch server (re-mounts the player, staying in cinema).
  wireSourceButtonWarmups(panel, episode);
  panel.querySelectorAll("[data-player-source]").forEach((button) => {
    button.addEventListener("click", () => {
      const ep = state.activeEpisode?.episode;
      if (!ep) return;
      if (playViewerServer(button.dataset.playerSource)) {
        panel.hidden = true;
        panel.innerHTML = "";
        panel.dataset.panelType = "";
        return;
      }
      warmEpisodeSourceById(ep, button.dataset.playerSource, { timeoutMs: 1600 });
      selectEpisodePlaybackSource(ep, button.dataset.playerSource);
      state.preferredSource = ep.selectedSourceId;
      try {
        localStorage.setItem(PREFERRED_SOURCE_KEY, state.preferredSource);
      } catch (error) {
        console.warn("Preferred source could not be saved:", error);
      }
      panel.hidden = true;
      panel.innerHTML = "";
      panel.dataset.panelType = "";
      playActiveShow();
    });
  });
  // Sources panel — quality (applies live to the iframe player; saved for next load).
  panel.querySelectorAll("[data-quality]").forEach((button) => {
    button.addEventListener("click", () => {
      const q = Number(button.dataset.quality) || 0;
      saveUiPreferences({ playerQuality: q });
      const apkFrame = frame.querySelector("#animePlayerFrame");
      if (apkFrame) postApkPlayerCommand(apkFrame, "quality", q);
      panel.querySelectorAll("[data-quality]").forEach((other) =>
        other.classList.toggle("is-active", Number(other.dataset.quality) === q));
      showToast(`Quality: ${["Auto", "Highest", "Second", "Third"][q] || "Auto"}`);
    });
  });
  panel.querySelectorAll("[data-rate]").forEach((button) => {
    button.addEventListener("click", () => {
      video.playbackRate = Number(button.dataset.rate) || 1;
      showToast(`Speed x${video.playbackRate}`);
    });
  });
  panel.querySelectorAll("[data-sub-choice]").forEach((button) => {
    button.addEventListener("click", () => {
      setDefaultLanguage(getLanguagePreferences().audio, button.dataset.subChoice);
      setupSpanishSubtitles(episode, tracks, video);
      showToast(`Subtitles: ${button.dataset.subChoice === "none" ? "off" : button.dataset.subChoice}`);
    });
  });
  panel.querySelector("[data-copy-url]")?.addEventListener("click", () => {
    try {
      const selectedSource = getSelectedEpisodeSource(episode);
      const copyTarget = selectedSource?.externalUrl 
        || episode?.externalUrl 
        || selectedSource?.siteUrl 
        || state.activeEpisodeUrl 
        || selectedSource?.videoUrl 
        || url 
        || "";
      if (copyTarget) {
        copyExternalUrl(copyTarget);
      } else {
        showToast(playerWords("No copyable link found.", "No hay enlace que copiar."));
      }
    } catch (err) {
      console.error("[VideoPlayer] Copy link failed:", err);
      showToast(playerWords("Copy failed.", "No se pudo copiar."));
    }
  });
  panel.querySelector("[data-download-url]")?.addEventListener("click", () => {
    try {
      const selectedSource = getSelectedEpisodeSource(episode);
      let dlTarget = selectedSource?.downloadUrl || getActiveDownloadUrl(url) || url || "";
      dlTarget = String(dlTarget);
      
      const isHls = dlTarget.includes(".m3u8") || dlTarget.includes("m3u8");
      const isBlobOrCdn = dlTarget.includes("-cdn") || dlTarget.includes("delivery-") || dlTarget.includes("/api/proxy") || dlTarget.includes("m3u8");
      
      if (isHls || isBlobOrCdn || isEmbedUrl(dlTarget)) {
        if (selectedSource?.externalUrl) {
          dlTarget = selectedSource.externalUrl;
        } else if (episode?.externalUrl) {
          dlTarget = episode.externalUrl;
        } else if (state.activeEpisodeUrl) {
          dlTarget = state.activeEpisodeUrl;
        }
      }
      
      if (!dlTarget || dlTarget.includes(".m3u8") || dlTarget.includes("/api/proxy")) {
        if (state.activeEpisodeUrl) {
          dlTarget = state.activeEpisodeUrl;
        } else if (episode?.externalUrl) {
          dlTarget = episode.externalUrl;
        }
      }
      
      if (dlTarget) {
        try {
          window.open(dlTarget, "_blank");
          showToast("Opening download/host website...");
        } catch (e) {
          console.error("[VideoPlayer] window.open failed", e);
          showToast("Blocked by browser. Click to open: " + dlTarget);
        }
      } else {
        showToast("Download URL not found.");
      }
    } catch (err) {
      console.error("[VideoPlayer] Download action failed:", err);
      showToast("Download action failed.");
    }
  });
  panel.querySelector("[data-reload-player]")?.addEventListener("click", () => playActiveShow({ allowSourceLookup: false, restart: true }));
  refreshFocusables();
}

function wireVidstreamControls(frame, video, episode, url, tracks = []) {
  const shell = frame.querySelector(".vidstream-player");
  const seek = frame.querySelector("#playerSeek");
  const time = frame.querySelector("#playerTime");
  const toggle = frame.querySelector("[data-player-toggle]");
  const rewind = frame.querySelector("[data-player-rewind]");
  const forward = frame.querySelector("[data-player-forward]");
  const volume = frame.querySelector("[data-player-volume]");
  const volumeSlider = frame.querySelector("#playerVolume");
  const loader = frame.querySelector(".vid-loader");

  // Skip-intro: placeholder button, shown only while playback is inside an
  // episode's intro window. No intro timestamps exist in the data yet, so it
  // stays hidden — wired and ready for when introStart/introEnd are provided.
  const skipIntroBtn = frame.querySelector("[data-player-skip-intro]");
  const introStart = Number(episode?.introStart);
  const introEnd = Number(episode?.introEnd);
  const hasIntro = Number.isFinite(introStart) && Number.isFinite(introEnd) && introEnd > introStart;
  const updateSkipIntro = () => {
    if (!skipIntroBtn) return;
    if (!hasIntro) { skipIntroBtn.hidden = true; return; }
    const t = video.currentTime || 0;
    skipIntroBtn.hidden = !(t >= introStart && t < introEnd);
  };
  skipIntroBtn?.addEventListener("click", () => {
    if (hasIntro) { video.currentTime = introEnd; skipIntroBtn.hidden = true; }
  });

  const updateTime = () => {
    const duration = getPlayableDuration(video);
    const current = video.currentTime || 0;
    if (time) time.textContent = `${formatPlayerTime(current)} / ${duration ? formatPlayerTime(duration) : "--:--"}`;
    if (seek && duration && !seek.matches(":active")) {
      seek.value = String(Math.round((current / duration) * 1000));
    }
  };

  const seekBy = (delta) => {
    const duration = getPlayableDuration(video) || Infinity;
    video.currentTime = Math.max(0, Math.min(duration, (video.currentTime || 0) + delta));
    updateTime();
    showToast(delta < 0 ? "Rewind 10s" : "Forward 10s");
  };

  const updateToggle = () => {
    if (toggle) toggle.textContent = video.paused ? "▶" : "Ⅱ";
  };

  const updateVolume = () => {
    const isMuted = video.muted || video.volume === 0;
    if (volume) volume.textContent = isMuted ? "○" : "▸";
    if (volumeSlider) {
      volumeSlider.value = isMuted ? 0 : Math.round(video.volume * 100);
    }
  };

  toggle?.addEventListener("click", () => {
    if (video.paused) video.play().catch(() => showToast(playerWords("Tap play again if the browser blocked autoplay.", "Pulsa reproducir otra vez.")));
    else video.pause();
  });
  rewind?.addEventListener("click", () => seekBy(-10));
  forward?.addEventListener("click", () => seekBy(10));
  volume?.addEventListener("click", () => {
    video.muted = !video.muted;
    updateVolume();
  });
  volumeSlider?.addEventListener("input", () => {
    const val = Number(volumeSlider.value) / 100;
    video.volume = val;
    video.muted = val === 0;
    updateVolume();
  });
  seek?.addEventListener("input", () => {
    const duration = getPlayableDuration(video);
    if (!duration) return;
    video.currentTime = (Number(seek.value) / 1000) * duration;
  });
  frame.querySelector("[data-player-exit]")?.addEventListener("click", exitPlayerToSources);
  frame.querySelector("[data-player-back]")?.addEventListener("click", () => showEpisodeListTab());
  frame.querySelector("[data-player-cast]")?.addEventListener("click", () => castActiveEpisode());
  frame.querySelector("[data-player-fullscreen]")?.addEventListener("click", () => toggleNativeFullscreen(shell?.closest("#videoFrame") || shell));
  frame.querySelector("[data-player-fit]")?.addEventListener("click", () => {
    const modes = ["contain", "cover", "fill"];
    const current = state.uiPreferences.playerFit || "contain";
    const next = modes[(modes.indexOf(current) + 1) % modes.length] || "contain";
    saveUiPreferences({ playerFit: next });
    shell?.classList.remove("fit-contain", "fit-cover", "fit-fill");
    shell?.classList.add(`fit-${next}`);
    if (video?.isApkPlayer) {
      postApkPlayerCommand(frame.querySelector("#animePlayerFrame"), "scale", playerFitScaleValue(next));
    }
    const fitButton = frame.querySelector("[data-player-fit]");
    if (fitButton) fitButton.textContent = next === "cover" ? "□" : next === "fill" ? "▣" : "▭";
    showToast(`Video fit: ${next}`);
  });
  frame.querySelectorAll("[data-player-panel]").forEach((button) => {
    button.addEventListener("click", () => openPlayerPanel(frame, button.dataset.playerPanel, video, episode, url, tracks));
  });
  
  // Double-tap stage zones: left third = rewind 10s, right third = forward 10s,
  // center = toggle fullscreen. (For the iframe player the equivalent lives in
  // player.html, since the iframe captures its own touches.) Works for mouse
  // dblclick and touch double-tap.
  const stage = frame.querySelector(".vid-player-stage");
  const onStageDoubleTap = (clientX) => {
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const rel = (clientX - rect.left) / (rect.width || 1);
    if (rel < 0.35) {
      seekBy(-10);
    } else if (rel > 0.65) {
      seekBy(10);
    } else {
      toggleNativeFullscreen(shell?.closest("#videoFrame") || shell);
    }
  };
  const inChrome = (target) =>
    target.closest(".vid-controls") || target.closest(".vid-topbar") || target.closest(".vid-panel");
  stage?.addEventListener("dblclick", (e) => {
    if (inChrome(e.target)) return;
    onStageDoubleTap(e.clientX);
  });
  let _stageLastTap = 0, _stageLastX = 0;
  stage?.addEventListener("touchend", (e) => {
    if (inChrome(e.target)) return;
    const now = Date.now();
    const x = e.changedTouches?.[0]?.clientX || 0;
    if (now - _stageLastTap < 320 && Math.abs(x - _stageLastX) < 60) {
      if (e.cancelable) e.preventDefault();
      onStageDoubleTap(x);
      _stageLastTap = 0;
    } else {
      _stageLastTap = now;
      _stageLastX = x;
    }
  }, { passive: false });

  video.addEventListener("loadedmetadata", updateTime);
  video.addEventListener("durationchange", updateTime);
  video.addEventListener("progress", updateTime);
  video.addEventListener("canplay", updateTime);
  video.addEventListener("timeupdate", updateTime);
  video.addEventListener("timeupdate", updateSkipIntro);
  video.addEventListener("play", updateToggle);
  video.addEventListener("pause", updateToggle);
  video.addEventListener("volumechange", updateVolume);
  video.addEventListener("waiting", () => loader && (loader.hidden = false));
  video.addEventListener("canplay", () => loader && (loader.hidden = true));
  video.addEventListener("playing", () => loader && (loader.hidden = true));
  updateToggle();
  updateVolume();
  updateTime();
  updateSkipIntro();
  setupPlayerAutoHide(frame);
}

// ── Player chrome auto-hide ──────────────────────────────────────────────────
// In the cinematic player, fade out ALL chrome (topbar with the back/✕ button,
// the control bar, the cursor) after 2s of inactivity, and bring it back on any
// tap / mouse-move / key press. The back button is only hidden, never disabled —
// a single tap always reveals it again. The source picker and loading/message
// states are never auto-hidden so the user can always act on them.
let _playerIdleTimer = null;
let _playerIdleKeyHandler = null;
const PLAYER_IDLE_MS = 2000;

function setupPlayerAutoHide(frame) {
  const shell = frame?.querySelector(".vidstream-player");
  teardownPlayerAutoHide();
  if (!shell) return;

  const canHide = () =>
    shell.isConnected &&
    shell.classList.contains("is-cinema") &&
    !shell.classList.contains("is-popup-message") &&
    !shell.querySelector(".source-picker");

  const hide = () => { if (canHide()) shell.classList.add("is-ui-idle"); };
  const reveal = () => {
    shell.classList.remove("is-ui-idle"); // back button + controls reappear
    clearTimeout(_playerIdleTimer);
    _playerIdleTimer = window.setTimeout(hide, PLAYER_IDLE_MS);
  };

  // Pointer/touch listeners live on the shell, so they die with the DOM when the
  // player re-renders or closes. Key activity is global while the player is open.
  ["pointermove", "pointerdown", "touchstart", "wheel"].forEach((evt) =>
    shell.addEventListener(evt, reveal, { passive: true })
  );
  _playerIdleKeyHandler = reveal;
  document.addEventListener("keydown", _playerIdleKeyHandler);

  reveal(); // start visible, then begin the 2s countdown
}

function teardownPlayerAutoHide() {
  if (_playerIdleTimer) { clearTimeout(_playerIdleTimer); _playerIdleTimer = null; }
  if (_playerIdleKeyHandler) {
    document.removeEventListener("keydown", _playerIdleKeyHandler);
    _playerIdleKeyHandler = null;
  }
}

function getActiveDownloadUrl(currentUrl = "") {
  const episode = state.activeEpisode?.episode || {};
  const selectedSource = getSelectedEpisodeSource(episode);
  const sources = getEpisodePlaybackSources(episode);
  const sourceDownload = selectedSource?.downloadUrl || selectedSource?.videoUrl || "";
  const bestDirectSource = sources.find((source) => source.downloadUrl || source.videoUrl);
  return selectedSource?.downloadUrl
    || sourceDownload
    || episode.downloadUrl
    || episode.download
    || episode.download_url
    || bestDirectSource?.downloadUrl
    || bestDirectSource?.videoUrl
    || currentUrl
    || "";
}
