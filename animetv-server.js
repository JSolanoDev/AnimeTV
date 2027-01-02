const http = require("http");
const dns = require("dns");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { spawn } = require("child_process");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const { gzip } = require("zlib");
const { episodeGallery, cleanSnapshotEpisode } = require("./lib/underhentai-gallery.cjs");
const { streamOriginMedia, isStreamOriginEmbed, isUnderHentaiMegaEmbed, LULU_HOSTS, luluAliasHost, isLuluStreamHost, isLuluStreamEmbed, isSupportedUnderHentaiEmbed, parseUnderHentaiEmbeds } = require("./lib/underhentai-embeds.cjs");
const { createProvider: createAnimeYTProvider } = require("./lib/animeyt-provider.cjs");
let imageProcessor;
function getImageProcessor() {
  if (imageProcessor === undefined) {
    try { imageProcessor = require("sharp"); }
    catch { imageProcessor = null; }
  }
  return imageProcessor;
}

const root = path.resolve(__dirname);
const serverStartedAt = Date.now();

loadLocalEnv();

const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "0.0.0.0";
const HOSTED_RUNTIME = Boolean(process.env.ZENKAI_HOSTED_RUNTIME === "1" || process.env.VERCEL || process.env.RENDER || process.env.FLY_APP_NAME || process.env.RAILWAY_ENVIRONMENT);
const ANILIST_ENDPOINT = "https://graphql.anilist.co";
// Overridable so the outage/recovery path can be exercised against a stub. Same
// pattern as TIOANIME_API; defaults to the real service.
const JIKAN_API = (process.env.JIKAN_API || "https://api.jikan.moe/v4").replace(/\/+$/, "");
const JIKAN_TOP_ENDPOINT = `${JIKAN_API}/top/anime?filter=airing&limit=25`;
const JIKAN_SEASON_ENDPOINT = `${JIKAN_API}/seasons/now?limit=25`;
const JIKAN_POPULAR_ENDPOINT = `${JIKAN_API}/top/anime?filter=bypopularity&limit=25`;
const ANIPUB_ENDPOINT = "https://www.anipub.xyz";
const ANIPUB_DETAILS_ENDPOINT = "https://anipub.xyz";
const ANIPUB_API_ENDPOINT = "https://api.anipub.xyz";
const JIMOV_API = process.env.JIMOV_API || "https://jimov-api.vercel.app";
const ANIME1V_API = process.env.ANIME1V_API || "http://localhost:3001";
const ANIME1V_PATH = process.env.ANIME1V_PATH || "";
const ANIME1V_AUTO_START = process.env.ANIME1V_AUTO_START !== "false";
const ANIME1V_API_KEY = process.env.ANIME1V_API_KEY || "dev-anime1v-key";
const ANIME1V_PROVIDERS = ["animeav1.com", "tioanime.com", "monoschinos.com", "animeflv.net", "jkanime.net"];
const ANIME1V_RESTART_INTERVAL_MS = Math.max(10000, Number(process.env.ANIME1V_RESTART_INTERVAL_MS || 30000));
const ANIME1V_DEFAULT_CATALOG_LIMIT = Math.max(100, Number(process.env.ANIME1V_DEFAULT_CATALOG_LIMIT || 1200));
const ANIME1V_MAX_CATALOG_LIMIT = Math.max(ANIME1V_DEFAULT_CATALOG_LIMIT, Number(process.env.ANIME1V_MAX_CATALOG_LIMIT || 5000));
const ANIME1V_DEFAULT_SEARCH_PAGES = Math.max(1, Number(process.env.ANIME1V_DEFAULT_SEARCH_PAGES || 12));
const ANIME1V_DEFAULT_CATALOG_PAGES = Math.max(1, Number(process.env.ANIME1V_DEFAULT_CATALOG_PAGES || 30));
const ANIME1V_MAX_SEARCH_PAGES = Math.max(ANIME1V_DEFAULT_CATALOG_PAGES, Number(process.env.ANIME1V_MAX_SEARCH_PAGES || 100));
const ANIME1V_MAX_EPISODES = Math.max(100, Number(process.env.ANIME1V_MAX_EPISODES || 5000));
const ANIME1V_QUOTA_BACKOFF_MS = Math.max(1000 * 60 * 60, Number(process.env.ANIME1V_QUOTA_BACKOFF_MS || 1000 * 60 * 60 * 24));
const APK_ONEANIME_BASE = "https://1anime.app";
const APK_ONEANIME_PROVIDERS = ["ZenV2", "Zen", "Pahe", "Zone", "Nexus", "Kiwi", "Gogo", "Kai"];
const RAPIDAPI_ANIME_KEY = process.env.RAPIDAPI_ANIME_KEY || process.env.X_RAPIDAPI_KEY || "";
const RAPIDAPI_ANIME_HOST = process.env.RAPIDAPI_ANIME_HOST || process.env.X_RAPIDAPI_HOST || "";
const RAPIDAPI_ANIME_BASE = process.env.RAPIDAPI_ANIME_BASE || (RAPIDAPI_ANIME_HOST ? `https://${RAPIDAPI_ANIME_HOST}` : "");
const RAPIDAPI_ANIME_TIMEOUT_MS = Math.max(5000, Number(process.env.RAPIDAPI_ANIME_TIMEOUT_MS || 18000));
const RAPIDAPI_ANIME_CATALOG_LIMIT = Math.max(25, Number(process.env.RAPIDAPI_ANIME_CATALOG_LIMIT || 300));
// ΓöÇΓöÇ TMDB (episode stills, season posters, backdrops) ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
// Supports either a v3 API key (TMDB_API_KEY) or a v4 read access token
// (TMDB_READ_ACCESS_TOKEN). When neither is set the /api/tmdb/* routes return
// { ok:true, configured:false } and the client falls back to AniList artwork.
const TMDB_API_KEY = process.env.TMDB_API_KEY || process.env.TMDB_V3_API_KEY || "";
const TMDB_READ_TOKEN = process.env.TMDB_READ_ACCESS_TOKEN || process.env.TMDB_API_READ_ACCESS_TOKEN || process.env.TMDB_V4_TOKEN || "";
const TMDB_CONFIGURED = Boolean(TMDB_API_KEY || TMDB_READ_TOKEN);
const TMDB_API_BASE = "https://api.themoviedb.org/3";
const TMDB_PROXY_BASE = String(process.env.TMDB_PROXY_BASE || (!HOSTED_RUNTIME ? "https://zenkaitv.com/api/tmdb" : "")).replace(/\/+$/, "");
const TMDB_AVAILABLE = TMDB_CONFIGURED || Boolean(TMDB_PROXY_BASE);
const TMDB_TIMEOUT_MS = Math.max(4000, Number(process.env.TMDB_TIMEOUT_MS || 12000));
const TMDB_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days ΓÇö episode stills are stable
const tmdbSearchCache = new Map();  // `${normalizedTitle}|${year}` -> { data, ts }
const tmdbTvCache = new Map();      // tmdbId -> { data, ts }
const tmdbSeasonCache = new Map();  // `${tmdbId}:${season}` -> { data, ts }
const tmdbInflight = new Map();
let tmdbRetryAt = 0;
const TMDB_SEARCH_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=604800",
  "Vary": "Accept-Encoding"
});
const TMDB_TV_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=1800, s-maxage=43200, stale-while-revalidate=86400, stale-if-error=604800",
  "Vary": "Accept-Encoding"
});
const TMDB_SEASON_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=900, s-maxage=21600, stale-while-revalidate=86400, stale-if-error=604800",
  "Vary": "Accept-Encoding"
});
const METADATA_STALE_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=30, s-maxage=60, stale-while-revalidate=300",
  "Vary": "Accept-Encoding"
});

const CONSUMET_API = String(process.env.CONSUMET_API || "http://localhost:3000").replace(/\/+$/, "");
const CONSUMET_PROVIDER = "kickassanime";
const CONSUMET_TIMEOUT_MS = Math.max(3000, Number(process.env.CONSUMET_TIMEOUT_MS || 7000));
const CONSUMET_CATALOG_LIMIT = Math.max(25, Number(process.env.CONSUMET_CATALOG_LIMIT || 360));
const CONSUMET_SEARCH_PAGES = Math.max(1, Math.min(25, Number(process.env.CONSUMET_SEARCH_PAGES || 6)));
const CONSUMET_CATALOG_SEEDS = (process.env.CONSUMET_CATALOG_SEEDS || "one,naruto,dragon,bleach,attack,solo,jujutsu,demon,hero,spy,slime,black,blue,kingdom,school,love,magic")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const JIMOV_DEFAULT_CATALOG_LIMIT = Math.max(80, Number(process.env.JIMOV_DEFAULT_CATALOG_LIMIT || 400));
const JIMOV_MAX_CATALOG_LIMIT = Math.max(JIMOV_DEFAULT_CATALOG_LIMIT, Number(process.env.JIMOV_MAX_CATALOG_LIMIT || 2000));
const TIOANIME_CATALOG_LIMIT = Math.max(60, Number(process.env.TIOANIME_CATALOG_LIMIT || 300));
const TIOANIME_BASE = "https://tioanime.com";
const TIOANIME_SLUG_CACHE_TTL_MS = 1000 * 60 * 60 * 24;
const TIOANIME_SLUG_MAX_PAGES = Math.max(10, Number(process.env.TIOANIME_SLUG_MAX_PAGES || 120));
const TIOANIME_HOSTED_SLUG_MAX_PAGES = Math.max(0, Math.min(TIOANIME_SLUG_MAX_PAGES, Number(process.env.TIOANIME_HOSTED_SLUG_MAX_PAGES || 8)));
const TIOANIME_SLUG_SNAPSHOT_FILE = path.join(root, "scraper", "tioanime_slugs.json");
const TIOANIME_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: TIOANIME_BASE
};
const UNDERHENTAI_BASE = "https://www.underhentai.net";
const HENTAIOCEAN_BASE = "https://hentaiocean.com";
const HANIME_BASE = "https://hanime.tv";
function resolveScraperFile(filename) {
  const candidates = [
    path.join(root, "scraper", filename),
    path.join(__dirname, "scraper", filename),
    path.join(__dirname, "..", "scraper", filename),
    path.join(process.cwd(), "scraper", filename)
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(root, "scraper", filename);
}
const UNDERHENTAI_CATALOG_FILE = resolveScraperFile("underhentai_catalog.json");
const UNDERHENTAI_DETAILS_FILE = resolveScraperFile("underhentai_details.json");
const VEOHENTAI_CATALOG_FILE = resolveScraperFile("veohentai_catalog.json");
const VEOHENTAI_DETAILS_FILE = resolveScraperFile("veohentai_details.json");
const HENTAILA_CATALOG_FILE = resolveScraperFile("hentaila_catalog.json");
const HENTAILA_DETAILS_FILE = resolveScraperFile("hentaila_details.json");
const ADULT_PORTRAIT_MAP_FILE = resolveScraperFile("adult_portrait_map.json");
const REGULAR_SOURCE_FALLBACKS_FILE = resolveScraperFile("regular-source-fallbacks.json");
const animeYTProvider = createAnimeYTProvider({
  indexPath: resolveScraperFile("animeyt-index.json"),
  debug: process.env.API_DEBUG === "1"
});
const UNDERHENTAI_CACHE_TTL_MS = 1000 * 60 * 30;
const UNDERHENTAI_LIVE_CATALOG_ENABLED = String(process.env.UNDERHENTAI_LIVE_CATALOG || "").trim() === "1";
const HENTAIOCEAN_CACHE_TTL_MS = 1000 * 60 * 60 * 6;
const HANIME_ARTWORK_CACHE_TTL_MS = 1000 * 60 * 60 * 24;
const UNDERHENTAI_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: UNDERHENTAI_BASE
};
const BLOCKED_PLAYBACK_HOSTS = new Set([
  "candy.ai",
  "www.candy.ai",
  "player.zilla-networks.com"
]);
const UNDERHENTAI_MINOR_MARKERS = [
  ""
];
const UNDERHENTAI_MINOR_PATTERNS = [/\bjk\b/i];
const underHentaiDetailCache = new Map();
const underHentaiDetailInflight = new Map();
const underHentaiLiveCatalogCache = new Map();
const hentaiOceanDetailCache = new Map();
const hentaiOceanStreamCache = new Map();
const hanimeArtworkCache = new Map();
let hentaiOceanCatalogCache = null;
let hentaiOceanCatalogCacheAt = 0;
const hentaiPlayerDirectCache = new Map();
const luluStreamDirectCache = new Map();
const resolveEmbedCache = new Map();
const resolveEmbedInflight = new Map();
const RESOLVE_EMBED_CACHE_TTL_MS = 45 * 1000;
const RESOLVE_EMBED_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=15, s-maxage=45",
  "Vary": "Accept-Encoding"
});
const ANIMEAV1_LATEST_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=60, s-maxage=120, stale-while-revalidate=600, stale-if-error=86400",
  "Vary": "Accept-Encoding"
});
let underHentaiDetailsSnapshot = null;
let veoHentaiDetailsSnapshot = null;
let adultPortraitArtworkMap = null;
const ANIMEAV1_BASE = "https://animeav1.com";
// The durable catalogue is rebuilt daily, while this lightweight provider-slug
// overlay closes the gap between that build and a newly posted title. Keep it in
// step with the 10-minute /api/catalog cache so a source release does not wait
// half a day to become discoverable.
const ANIMEAV1_SLUG_CACHE_TTL_MS = 1000 * 60 * 10;
const ANIMEAV1_CACHE_TTL_MS = 1000 * 60 * 30;
const ANIMEAV1_MISS_CACHE_TTL_MS = 1000 * 90;
const ANIMEAV1_SOURCE_SUCCESS_CACHE_HEADERS = {
  // Successful source maps already live in memory for 30 minutes. A much
  // shorter shared-cache window lets Vercel and the browser reuse that same
  // immutable episode lookup without making newly rotated links linger.
  "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600"
};
const ANIMEAV1_CATALOG_PAGES = Math.max(1, Math.min(12, Number(process.env.ANIMEAV1_CATALOG_PAGES || 4)));
const ANIMEAV1_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
  Referer: ANIMEAV1_BASE
};
const APP_VERSION = "1.3.0";
const UPDATE_REPO_URL = process.env.UPDATE_REPO_URL || "";
const UPDATE_MANIFEST_URL = process.env.UPDATE_MANIFEST_URL || "";
const settingsFile = path.join(root, "animetv-settings.json");
// TioAnime Python service (python app.py in C:\Users\juank\test)
const TIOANIME_SERVICE = process.env.TIOANIME_API || "http://localhost:5000";
const tioAnimeSourceCache = new Map(); // "slug:ep" -> { data, ts }
const tioAnimeSourceInflight = new Map();
const TIOANIME_CACHE_TTL_MS = 1000 * 60 * 30; // 30 min
const TIOANIME_MISS_CACHE_TTL_MS = 1000 * 60 * 8;
let tioAnimeSlugCatalogMemory = null;
let tioAnimeSlugCatalogMemoryAt = 0;
let tioAnimeSlugCatalogPromise = null;
const animeAv1SourceCache = new Map(); // "slug:ep:variant" -> { data, ts }
const animeAv1SourceInflight = new Map(); // coalesce concurrent cold lookups
// The sender, codec probe, and Cast receiver can request the same AnimeAV1
// manifest almost simultaneously. Vercel's edge cache only helps after the
// first invocation finishes, so keep a very short origin-side copy and share
// the cold fetch. This is deliberately limited to manifests; media fragments
// and direct video responses are never buffered here.
const sourcePlaylistCache = new Map();
const sourcePlaylistInflight = new Map();
const sourceFailureCache = new Map();
const SOURCE_FAILURE_CACHE_MAX = 200;
const SOURCE_FAILURE_TTL_MS = 15000;
const SOURCE_PLAYLIST_MEMORY_TTL_MS = 15 * 1000;
const SOURCE_PLAYLIST_CACHE_MAX = 100;
const streamTapeRelayCache = new Map();
const streamTapeRelayInflight = new Map();
const STREAMTAPE_RELAY_CACHE_TTL_MS = 8 * 1000;
const STREAMTAPE_RELAY_CACHE_MAX = 50;
const animeAv1SlugSearchCache = new Map(); // normalized query -> { data, ts }
const animeAv1CatalogSearchCache = new Map(); // normalized query -> { data, ts }
let animeAv1LatestCache = null;          // [{ slug, episode, title, image }]
let animeAv1LatestCacheAt = 0;
let animeAv1LatestInflight = null;
const ANIMEAV1_LATEST_TTL_MS = 1000 * 60 * 5; // homepage "├Ültimos Episodios" ΓÇö 5 min
let animeAv1SlugCatalogMemory = null;
let animeAv1SlugCatalogMemoryAt = 0;
let animeAv1SlugCatalogPromise = null;
const jkAnimeSourceCache = new Map(); // "slug:ep" -> { data, ts }
const jkAnimeSourceInflight = new Map();
const jkAnimeSlugSearchCache = new Map(); // normalized query -> { data, ts }
let jkAnimeSlugCatalogMemory = null;
const ANIMENEON_BASE = "https://animeneon.net";
const ANIMENEON_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
  Accept: "application/json,text/plain;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-419,es;q=0.9,en;q=0.5",
  Referer: `${ANIMENEON_BASE}/browse`
};
const ANIMENEON_SEARCH_CACHE_TTL_MS = 1000 * 60 * 60 * 6;
const ANIMENEON_SEARCH_MISS_TTL_MS = 1000 * 60 * 10;
const ANIMENEON_SOURCE_CACHE_TTL_MS = 1000 * 60 * 10;
const ANIMENEON_SOURCE_MISS_TTL_MS = 1000 * 60 * 2;
const animeNeonSearchCache = new Map();
const animeNeonSearchInflight = new Map();
const animeNeonSourceCache = new Map();
const animeNeonSourceInflight = new Map();
const ANIMEONLINE_BASE = "https://ww3.animeonline.ninja";
const ANIMEONLINE_SAIDOCHESTO = "https://saidochesto.top";
const ANIMEONLINE_CACHE_TTL_MS = 1000 * 60 * 30;
const ANIMEONLINE_MISS_CACHE_TTL_MS = 1000 * 60 * 8;
const ANIMEONLINE_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-419,es;q=0.9,en;q=0.5",
  Referer: ANIMEONLINE_BASE
};
const animeonlineSourceCache = new Map();
const animeonlineSlugCache = new Map();
let jkAnimeSlugCatalogMemoryAt = 0;
let jkAnimeSlugCatalogPromise = null;
const JKANIME_SLUG_CACHE_TTL_MS = 1000 * 60 * 60 * 12;
const JKANIME_CACHE_TTL_MS = 1000 * 60 * 30;
const JKANIME_MISS_CACHE_TTL_MS = 1000 * 60 * 8;
const REGULAR_SOURCE_SUCCESS_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600, stale-if-error=1800",
  "Vary": "Accept-Encoding"
});
const REGULAR_SOURCE_MISS_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=15, s-maxage=60, stale-while-revalidate=120",
  "Vary": "Accept-Encoding"
});
const SOURCE_REFRESH_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "private, no-store, max-age=0",
  "Vary": "Accept-Encoding"
});

const ANILIST_MEDIA_CACHE_TTL_MS  = 1000 * 60 * 60 * 24;  // 24 h ΓÇö stable metadata
const ANILIST_SEARCH_CACHE_TTL_MS = 1000 * 60 * 60;       // 1 h
const anilistMediaCache  = new Map(); // anilistId ΓåÆ { data, ts }
const anilistSearchCache = new Map();
const ANILIST_MEDIA_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=900, s-maxage=86400, stale-while-revalidate=86400, stale-if-error=604800",
  "Vary": "Accept-Encoding"
});
const ANILIST_SEARCH_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=21600, stale-if-error=86400",
  "Vary": "Accept-Encoding"
});
const ANILIST_AIRING_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=120, s-maxage=600, stale-while-revalidate=900, stale-if-error=86400",
  "Vary": "Accept-Encoding"
});
const ANILIST_UNAVAILABLE_CACHE_HEADERS = Object.freeze({
  // Keep an explicit upstream outage visible, but collapse identical failures
  // at the edge so 100 viewers do not make 100 doomed provider requests.
  "Cache-Control": "public, max-age=10, s-maxage=60",
  "Vary": "Accept-Encoding"
});

// Coalesce concurrent AniList lookups. Without this every caller for the same
// key fired its own upstream request: the dev log showed ONE media id hitting
// AniList 7 times in under 600ms, which tripped AniList's rate limit and came
// back to the browser as 502s with missing metadata. Callers now share a
// single in-flight promise per key; the existing caches handle repeat hits.
const anilistInflight = new Map();

// Coalescing alone was not enough: the 7 duplicate lookups for one id arrived
// ~2ms apart and each failed FAST, so every one completed before the next
// started and there was no overlap to merge. A short failure cooldown closes
// that gap - the first failure is remembered, so the following requests fail
// immediately from memory instead of hammering AniList, which is what tripped
// its rate limit in the first place. Success clears the mark straight away.
const anilistFailureCache = new Map();
const ANILIST_FAILURE_TTL_MS = 30000;
let anilistRetryAt = 0;

function coalesceInflight(map, key, work) {
  const existing = map.get(key);
  if (existing) return existing;
  const pending = Promise.resolve().then(work)
    .finally(() => {
      if (map.get(key) === pending) map.delete(key);
    });
  map.set(key, pending);
  return pending;
}

function parseRetryAfterMs(value, now = Date.now(), fallbackMs = 0) {
  const text = String(value || "").trim();
  if (!text) return Math.max(0, Number(fallbackMs) || 0);
  const seconds = Number(text);
  if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds * 1000));
  const date = Date.parse(text);
  return Number.isFinite(date)
    ? Math.max(0, date - now)
    : Math.max(0, Number(fallbackMs) || 0);
}

function upstreamHttpError(provider, response, fallbackRetryMs = 0) {
  const error = new Error(`${provider} HTTP ${response.status}`);
  error.status = Number(response.status || 0);
  error.retryAfterMs = parseRetryAfterMs(
    response.headers?.get?.("retry-after"),
    Date.now(),
    fallbackRetryMs
  );
  return error;
}

const playbackProviderCooldowns = new Map();

function playbackProviderCooldownError(provider) {
  const cooldown = playbackProviderCooldowns.get(provider);
  if (!cooldown) return null;
  const retryAfterMs = cooldown.retryAt - Date.now();
  if (retryAfterMs <= 0) {
    playbackProviderCooldowns.delete(provider);
    return null;
  }
  const error = new Error(`${provider} upstream cooldown after HTTP ${cooldown.status}`);
  error.status = cooldown.status;
  error.retryAfterMs = retryAfterMs;
  error.providerCooldown = true;
  return error;
}

function recordPlaybackProviderFailure(provider, error) {
  if (error?.providerCooldown) return Math.max(0, Number(error.retryAfterMs) || 0);
  const status = Number(error?.status) || 503;
  if (status !== 403 && status !== 429 && status < 500) return 0;
  const delayMs = Math.max(Number(error?.retryAfterMs) || 0, status === 403 || status === 429 ? 60000 : 15000);
  const retryAt = Math.max(Date.now() + delayMs, playbackProviderCooldowns.get(provider)?.retryAt || 0);
  playbackProviderCooldowns.set(provider, { status, retryAt });
  return retryAt - Date.now();
}

async function fetchAniListJson(query, variables, timeout = 14000) {
  const now = Date.now();
  if (anilistRetryAt > now) {
    const error = new Error("AniList rate-limit cooldown is active");
    error.status = 429;
    error.retryAfterMs = anilistRetryAt - now;
    throw error;
  }
  const upstream = await fetchWithTimeout(ANILIST_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables })
  }, timeout);
  if (!upstream.ok) {
    const error = upstreamHttpError("AniList", upstream, ANILIST_FAILURE_TTL_MS);
    try { await upstream.body?.cancel?.(); } catch { /* response may already be closed */ }
    if (error.status === 429) {
      anilistRetryAt = Math.max(anilistRetryAt, Date.now() + error.retryAfterMs);
    }
    throw error;
  }
  const payload = await upstream.json();
  if (!payload?.data && Array.isArray(payload?.errors) && payload.errors.length) {
    throw new Error(`AniList GraphQL error: ${payload.errors[0]?.message || "unknown error"}`);
  }
  return payload;
}

function anilistCoalesce(key, work) {
  const existing = anilistInflight.get(key);
  if (existing) return existing;
  const failedAt = anilistFailureCache.get(key);
  if (failedAt && Date.now() - failedAt < ANILIST_FAILURE_TTL_MS) {
    return Promise.reject(new Error("AniList lookup cooling down after a recent failure"));
  }
  const pending = Promise.resolve().then(work)
    .then((value) => { anilistFailureCache.delete(key); return value; })
    .catch((error) => { anilistFailureCache.set(key, Date.now()); throw error; })
    .finally(() => anilistInflight.delete(key));
  anilistInflight.set(key, pending);
  return pending;
}

// Keep the cooldown map from growing without bound on long-lived servers.
setInterval(() => {
  const cutoff = Date.now() - ANILIST_FAILURE_TTL_MS;
  for (const [key, ts] of anilistFailureCache) if (ts < cutoff) anilistFailureCache.delete(key);
}, ANILIST_FAILURE_TTL_MS).unref?.(); // normalizedTitle ΓåÆ { data, ts }
const jikanEpisodeCache = new Map(); // malId -> { data, ts }
const jikanFullCache = new Map(); // malId -> { data, ts }
const jikanSearchCache = new Map(); // normalized title -> { data, ts }
const jikanInflight = new Map();
const JIKAN_EPISODE_CACHE_TTL_MS = 1000 * 60 * 60 * 24;
const JIKAN_REQUEST_BUDGET_MS = 8000;
const JIKAN_EPISODE_BUDGET_MS = 20000;
let jikanRequestQueue = Promise.resolve();
let jikanLastRequestAt = 0;
let jikanRetryAt = 0;
const jikanCircuit = { failures: 0, retryAt: 0, status: 0 };

function jikanCircuitError() {
  if (jikanCircuit.retryAt <= Date.now()) return null;
  const error = new Error("Jikan upstream outage cooldown is active");
  error.status = jikanCircuit.status || 503;
  error.retryAfterMs = jikanCircuit.retryAt - Date.now();
  error.providerCooldown = true;
  return error;
}

function recordJikanUpstreamFailure(error) {
  if (error?.providerCooldown || isPermanentJikanError(error)) return;
  jikanCircuit.failures += 1;
  if (jikanCircuit.failures >= 2 || error?.code === "JIKAN_TIMEOUT") {
    jikanCircuit.status = Number(error?.status) || 503;
    jikanCircuit.retryAt = Math.max(jikanCircuit.retryAt,
      Date.now() + Math.max(JIKAN_FAILURE_TTL_MS, Number(error?.retryAfterMs) || 0));
  }
}

function resetJikanCircuit() {
  jikanCircuit.failures = 0;
  jikanCircuit.retryAt = 0;
  jikanCircuit.status = 0;
}

// Jikan is a free, heavily rate-limited upstream and returns 504 regularly. Its
// handlers used to translate that straight into OUR 500, so a single flaky
// upstream showed up as a server error on our own error budget - and because
// nothing remembered the failure, the same query retried on every render. One
// title ("Gintama Movie 3") produced a steady stream of 500s on every page load.
//
// Same treatment AniList already got: remember the failure briefly, and answer
// 200 with unavailable:true instead of 5xx. A missing optional enrichment is a
// normal outcome, not a server fault - the client already renders fine without
// it. Stale cache is preferred over an empty answer when we have one.
const jikanFailureCache = new Map();
const JIKAN_FAILURE_TTL_MS = 60000;

// Outage telemetry. An upstream being down must stay diagnosable without printing
// a line per failed request - these counters answer "is Jikan down, since when,
// and with what error" from /api/health.
const jikanHealth = {
  consecutiveFailures: 0,
  totalFailures: 0,
  lastFailureAt: 0,
  lastFailureReason: "",
  lastSuccessAt: 0
};

function jikanCoolingDown(key) {
  const failedAt = jikanFailureCache.get(key);
  return Boolean(failedAt && Date.now() - failedAt < JIKAN_FAILURE_TTL_MS);
}

// A 404/400 is a real answer - Jikan does not have this title - and may be cached
// like any other result. Everything else (429, 5xx, timeouts, socket errors) is
// the service being temporarily unwell and must never be recorded as fact.
function isPermanentJikanError(error) {
  const status = Number(error?.status || 0);
  return status === 404 || status === 400;
}

function noteJikanFailure(key, error) {
  if (error?.providerCooldown || jikanCoolingDown(key)) return;
  jikanFailureCache.set(key, Date.now());
  jikanHealth.consecutiveFailures += 1;
  jikanHealth.totalFailures += 1;
  jikanHealth.lastFailureAt = Date.now();
  jikanHealth.lastFailureReason = error?.message || String(error);
  // First failure of an outage, then every 20th. A multi-hour outage stays
  // visible in the log without burying everything else.
  if (jikanHealth.consecutiveFailures === 1 || jikanHealth.consecutiveFailures % 20 === 0) {
    console.warn(`[Jikan] upstream unavailable (${jikanHealth.consecutiveFailures} consecutive): ${jikanHealth.lastFailureReason}`);
  }
}

function noteJikanSuccess(key) {
  if (jikanHealth.consecutiveFailures) {
    console.info(`[Jikan] upstream recovered after ${jikanHealth.consecutiveFailures} consecutive failures`);
    jikanHealth.consecutiveFailures = 0;
  }
  jikanHealth.lastSuccessAt = Date.now();
  jikanFailureCache.delete(key);
}

// Successful lookups are cacheable; an "upstream is unwell" answer must NOT be,
// or the CDN would keep serving it after Jikan recovers and delay recovery by up
// to its TTL. This is the one header that really matters for outage recovery.
//
// This is also why vercel.json no longer puts a blanket s-maxage on
// /api/(anilist|jikan)/(.*): a static edge rule cannot tell a real result from an
// outage payload, so caching had to move here where the outcome is known. Note
// that vercel.json is schema-validated and supports NO comments - adding one
// there fails the deployment before it builds, which is exactly how v491 was
// lost - so the rationale lives here instead.
const JIKAN_SEARCH_CACHE = Object.freeze({
  "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=604800",
  "Vary": "Accept-Encoding"
});
const JIKAN_FULL_CACHE = Object.freeze({
  "Cache-Control": "public, max-age=1800, s-maxage=86400, stale-while-revalidate=604800, stale-if-error=604800",
  "Vary": "Accept-Encoding"
});
const JIKAN_EPISODES_CACHE = Object.freeze({
  "Cache-Control": "public, max-age=600, s-maxage=21600, stale-while-revalidate=86400, stale-if-error=604800",
  "Vary": "Accept-Encoding"
});
const JIKAN_UNAVAILABLE_CACHE = {
  "Cache-Control": "public, max-age=10, s-maxage=60",
  "Vary": "Accept-Encoding"
};

function sendJikanUnavailable(response, cachedData, fallback, error = null) {
  const hasStale = cachedData !== undefined && cachedData !== null;
  const data = cachedData === undefined || cachedData === null ? fallback : cachedData;
  return sendJson(response, {
    data,
    ok: false,
    stale: hasStale,
    unavailable: true,
    retryAfterMs: error?.providerCooldown
      ? Math.max(1000, Number(error.retryAfterMs) || 0)
      : Math.max(JIKAN_FAILURE_TTL_MS, Number(error?.retryAfterMs || 0)),
    ...(error ? {
      upstreamStatus: Number(error.status || 0) || null,
      reason: error.providerCooldown ? "cooldown" : error.code === "JIKAN_TIMEOUT"
        ? "timeout"
        : (error.status ? "upstream_http" : "network")
    } : { reason: "cooldown" })
  }, 200, hasStale ? METADATA_STALE_CACHE_HEADERS : JIKAN_UNAVAILABLE_CACHE);
}

setInterval(() => {
  const cutoff = Date.now() - JIKAN_FAILURE_TTL_MS;
  for (const [key, ts] of jikanFailureCache) if (ts < cutoff) jikanFailureCache.delete(key);
}, JIKAN_FAILURE_TTL_MS).unref?.();
const ANIPUB_CATALOG_TTL_MS = 1000 * 60 * 20;
const ANIPUB_RAW_CATALOG_TTL_MS = ANIPUB_CATALOG_TTL_MS;
const ANIPUB_EPISODE_CACHE_TTL_MS = 1000 * 60 * 60;
const ANIPUB_INFO_PAGE_SIZE = 80;
const ANIPUB_CATALOG_PAGE_SIZE = 100;
const DAILY_REFRESH_INTERVAL_MS = Math.max(1000 * 60 * 60, Number(process.env.DAILY_REFRESH_INTERVAL_MS || 1000 * 60 * 60 * 24));
const DAILY_REFRESH_START_DELAY_MS = Math.max(5000, Number(process.env.DAILY_REFRESH_START_DELAY_MS || 15000));
const LOG_LEVEL = String(process.env.LOG_LEVEL || "info").toLowerCase();
const API_PERF_DEBUG = process.env.API_PERF_DEBUG === "1" && !HOSTED_RUNTIME;
const SERVER_CACHE_DIR = HOSTED_RUNTIME
  ? path.join(os.tmpdir(), "zenkaitv-server-cache")
  : path.join(root, ".cache", "server");
const RATE_LIMIT_WINDOW_MS = Math.max(1000, Number(process.env.RATE_LIMIT_WINDOW_MS || 60000));
const RATE_LIMIT_MAX_REQUESTS = Math.max(20, Number(process.env.RATE_LIMIT_MAX_REQUESTS || 240));
const RATE_LIMIT_API_MAX_REQUESTS = Math.max(20, Number(process.env.RATE_LIMIT_API_MAX_REQUESTS || 120));
const RATE_LIMIT_MEDIA_MAX_REQUESTS = Math.max(600, Number(process.env.RATE_LIMIT_MEDIA_MAX_REQUESTS || 1800));
const translationCache = new Map();
const translationInflight = new Map();
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".m3u8": "application/vnd.apple.mpegurl"
};
const IMAGE_PROXY_ALLOWED_HOSTS = new Set([
  "s4.anilist.co",
  "s4.anilistcdn.com",
  "s4.anilist.co",
  "cdn.myanimelist.net",
  "cdn.animeav1.com",
  "image.tmdb.org",
  "media.themoviedb.org",
  "www.themoviedb.org",
  "static.underhentai.net",
  "underhentai.net",
  "veohentai.com",
  "www.veohentai.com",
  "hentaila.tv",
  "www.hentaila.tv",
  "img.hentaihaven.xxx",
  "coverlanyvd.org",
  "hentaiplayer.com",
  "hentaiocean.com",
  "www.hentaiocean.com",
  "hanime-cdn.com",
  "www.hanime-cdn.com",
  "shikimori.one",
  "lain.bgm.tv"
]);
const IMAGE_PROXY_MAX_BYTES = 5 * 1024 * 1024;
// 3840 so a 4K display gets the real thing. The clamp was 2560, which meant a
// 3840x2160 TMDB backdrop was resized DOWN and then stretched back up by the
// browser on a 4K screen. sharp still runs withoutEnlargement, so a smaller
// source is passed through at its own size rather than upscaled.
const IMAGE_PROXY_MAX_WIDTH = 3840;
const IMAGE_PROXY_MAX_HEIGHT = 3840;
const IMAGE_PROXY_DEFAULT_WIDTH = 360;
const IMAGE_PROXY_WEBP_QUALITY = 70;
const imageProxyInflight = new Map();
const imageOriginInflight = new Map();
const imageRetryAfter = new Map();
const STRICT_TRANSPORT_SECURITY = "max-age=31536000; includeSubDomains; preload";
const SECURITY_HEADERS = {
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "autoplay=*, fullscreen=*, picture-in-picture=*, camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), xr-spatial-tracking=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    // www.gstatic.com is the Google Cast sender SDK, loaded on demand by the
    // Chromecast plugin the first time someone presses the cast button. Without it
    // the SDK script is blocked and the button can only ever report a failure.
    "script-src 'self' 'nonce-woReEJjotSzYywCHK590va' 'sha256-hA9h0mFxF7rclMFMsE1SZCP1n4mm1nSOs9gKz/CtRI8=' 'sha256-QCjso4GWVMC69BkElJvjQiahLPp4vxeXIyhPUKDnxu8=' 'sha256-VlnB/S6GGrNvJKQ7freBUmun+YC+MskMWeV+0Sb8Fs8=' 'sha256-D29ysPpLPLXNqSlWduBO0jBww5BP9IDK4PubMT544BQ=' 'sha256-C1/H2Z26aBqWIlPNsAQrLJdkTR6jFhNDJXBrhJ/tTXM=' 'sha256-I+FpYb1eT96tI7739cJ7Lyd7SsWUIEZvzy8rCxvDR70=' 'sha256-vZD/MNhr+ITLFwFTtEa1xJGpLkGGmgpA9WsGjOLMelE=' https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.108.1/dist/umd/supabase.js https://cdn.jsdelivr.net/npm/artplayer@5.4.0/dist/artplayer.js https://cdn.jsdelivr.net/npm/hls.js@1.6.16/dist/hls.min.js https://cdn.jsdelivr.net/npm/megajs@1.3.10/dist/main.browser-umd.js https://www.gstatic.com https://cdn.vercel-insights.com",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "connect-src 'self' https://graphql.anilist.co https://api.jikan.moe https://s4.anilist.co https:",
    "frame-src 'self' https:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "upgrade-insecure-requests"
  ].join("; "),
  ...(HOSTED_RUNTIME ? { "Strict-Transport-Security": STRICT_TRANSPORT_SECURITY } : {})
};
const configuredCorsOrigins = (process.env.CORS_ORIGINS || process.env.CORS_ORIGIN || process.env.PUBLIC_APP_URL || process.env.NEKOTV_PUBLIC_URL || "")
  .split(",")
  .map((value) => value.trim().replace(/\/+$/, ""))
  .filter(Boolean);
if (process.env.VERCEL_URL) configuredCorsOrigins.push(`https://${process.env.VERCEL_URL}`.replace(/\/+$/, ""));

// The source proxy serves public media and takes no credentials, so it can be
// world-readable - and it has to be. A Chromecast receiver fetches the manifest
// and every segment ITSELF, from its own origin, so the origin-pinned header
// corsHeaders() emits (in production that is process.env.VERCEL_URL, i.e. a
// stale preview deployment) blocks the receiver outright. Nothing here is
// user-specific, so * is both correct and safe.
function mediaCorsHeaders() {
  return {
    "Access-Control-Allow-Methods": "GET,HEAD,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Range",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
    "Access-Control-Allow-Origin": "*"
  };
}

function corsHeaders() {
  const base = {
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization"
  };
  if (!HOSTED_RUNTIME) {
    return { ...base, "Access-Control-Allow-Origin": "*" };
  }
  const origin = configuredCorsOrigins[0] || "";
  return origin ? { ...base, "Access-Control-Allow-Origin": origin } : base;
}

function isLoopbackUrl(value = "") {
  try {
    const url = new URL(value);
    return /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|::1)$/i.test(url.hostname);
  } catch (error) {
    return false;
  }
}

function hostedLoopbackBlockedPayload(source, baseUrl, envName) {
  return {
    ok: false,
    status: "not_configured_for_online",
    source,
    baseUrl,
    count: 0,
    totalResults: 0,
    items: [],
    needsPublicUrl: true,
    note: `${source} is configured with a local URL (${baseUrl}). On Vercel or any public website, set ${envName} to a public HTTPS API URL.`
  };
}
let anipubCatalogCache = null;
let anipubCatalogPromise = null;
let anipubCatalogPromiseLimit = 0;
let anipubRawCatalogCache = null;
let anipubRawCatalogCacheAt = 0;
let anipubRawCatalogCacheComplete = false;
const anipubEpisodeCache = new Map();
let anipubHealthState = {
  status: "unknown",
  checkedAt: null,
  error: "",
  total: null
};

// ΓöÇΓöÇ Pre-warm caches for online sources ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
let jimovCatalogCache = null;
let jimovCatalogCacheAt = 0;
let jimovCatalogPromise = null;
const JIMOV_CATALOG_TTL_MS = 1000 * 60 * 30;

let consumetCatalogCache = null;
let consumetCatalogCacheAt = 0;
let consumetCatalogPromise = null;
const CONSUMET_CATALOG_TTL_MS = 1000 * 60 * 20;

let rapidCatalogCache = null;
let rapidCatalogCacheAt = 0;
const RAPID_CATALOG_TTL_MS = 1000 * 60 * 20;
// ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

let anime1vStartPromise = null;
let apkOneAnimeModule = null;
let dailyRefreshPromise = null;
let lastDailyRefreshAt = 0;
let lastDailyRefreshResult = null;
let anime1vQuotaBlockedUntil = 0;
let anime1vQuotaMessage = "";
const rateLimitBuckets = new Map();
const requestMetrics = {
  total: 0,
  api: 0,
  limited: 0,
  errors: 0,
  startedAt: new Date(serverStartedAt).toISOString()
};
const LOG_LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function log(level, message, meta = null) {
  const current = LOG_LEVELS[LOG_LEVEL] ?? LOG_LEVELS.info;
  const target = LOG_LEVELS[level] ?? LOG_LEVELS.info;
  if (target < current) return;
  const line = `[ZenkaiTV] ${new Date().toISOString()} ${level.toUpperCase()} ${message}`;
  const writer = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  if (meta) writer(line, meta);
  else writer(line);
}

function installProcessSafetyNet() {
  if (process.__animeTvSafetyNetInstalled) return;
  process.__animeTvSafetyNetInstalled = true;
  process.on("unhandledRejection", (reason) => {
    requestMetrics.errors += 1;
    log("error", "Unhandled promise rejection", { error: reason?.stack || reason?.message || String(reason) });
  });
  process.on("uncaughtException", (error) => {
    requestMetrics.errors += 1;
    log("error", "Uncaught exception", { error: error?.stack || error?.message || String(error) });
  });
}

installProcessSafetyNet();

function loadLocalEnv() {
  const dirs = [
    root,
    process.cwd(),
    path.join(root, ".."),
    path.join(root, ".vercel")
  ];
  const files = [
    ".env.production.local",
    ".env.local",
    ".env.development.local",
    ".env"
  ];
  dirs.forEach((dir) => {
    files.forEach((file) => {
      const envPath = path.join(dir, file);
      if (!fs.existsSync(envPath)) return;
      try {
        fs.readFileSync(envPath, "utf8")
          .split(/\r?\n/)
          .forEach((line) => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) return;
            const separator = trimmed.indexOf("=");
            if (separator < 1) return;
            const key = trimmed.slice(0, separator).trim();
            if (key === "PORT") return;
            const value = trimmed.slice(separator + 1).trim().replace(/^['"]|['"]$/g, "");
            if (key && process.env[key] === undefined) process.env[key] = value;
          });
      } catch (error) {
        console.warn(`Could not load env from ${envPath}:`, error.message);
      }
    });
  });
}

function handleRequest(request, response) {
  requestMetrics.total += 1;
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  if (API_PERF_DEBUG && url.pathname.startsWith("/api/")) {
    const startedAt = performance.now();
    response.once("finish", () => console.debug(
      `[api-perf] route=${url.pathname} status=${response.statusCode} originCache=${response.getHeader("X-Origin-Cache") || "n/a"} totalMs=${Math.round(performance.now() - startedAt)}`
    ));
  }

  try {
    if (request.method === "OPTIONS") {
      sendCorsPreflight(response);
      return;
    }

    // Maintenance routes belong to the owner's own computer. On the public site
    // they do not exist: one of them replaces the server's files.
    if (OWNER_ONLY_ROUTES.has(url.pathname) && !isOwnerRequest(request)) {
      sendJson(response, { ok: false, error: "Not found" }, 404, { "Cache-Control": "no-store" });
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      requestMetrics.api += 1;
      const rate = checkRateLimit(request, url);
      if (!rate.allowed) {
        requestMetrics.limited += 1;
        sendJson(response, {
          ok: false,
          error: "Too many requests. Please wait a moment and try again.",
          retryAfterSeconds: Math.ceil(rate.retryAfterMs / 1000)
        }, 429, {
          "Retry-After": String(Math.ceil(rate.retryAfterMs / 1000)),
          "X-RateLimit-Limit": String(rate.limit),
          "X-RateLimit-Remaining": "0"
        });
        return;
      }
    }

    if (url.pathname === "/" && !fs.existsSync(path.join(root, "index.html"))) {
      response.writeHead(307, { Location: "/index.html" });
      response.end();
      return;
    }

    if (url.pathname === "/api/health") {
      for (const name of ["x-zenkai-readiness-id", "x-zenkai-startup-id"]) {
        const value = request.headers[name];
        if (typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) response.setHeader(name, value);
      }
      handleHealth(response);
      return;
    }

    if (url.pathname === "/api/server-info") {
      handleServerInfo(request, response);
      return;
    }

    if (url.pathname === "/api/image") {
      handleImageProxy(url, response).catch((error) => {
        log("warn", `Image proxy failed: ${error.message}`);
        if (!response.headersSent) sendJson(response, { ok: false, error: "Image unavailable" }, 502);
      });
      return;
    }

  if (url.pathname === "/api/refresh-daily") {
    handleDailyRefresh(url, response);
    return;
  }

  if (url.pathname === "/api/config") {
    // Accept the Supabase URL + PUBLIC (anon/publishable) key under any of the
    // common env-var names. The Vercel Supabase integration sets SUPABASE_URL +
    // SUPABASE_ANON_KEY, while Next/Vite/SvelteKit use NEXT_PUBLIC_/VITE_/PUBLIC_
    // prefixes ΓÇö so a var that's "set on Vercel" was being missed by the old,
    // narrower list. NOTE: only the anon/publishable key is returned (it's sent
    // to the browser); the service-role key is intentionally never read here.
    const supabaseUrl =
      process.env.SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.PUBLIC_SUPABASE_URL ||
      process.env.VITE_SUPABASE_URL ||
      "";
    const supabaseKey =
      process.env.SUPABASE_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.PUBLIC_SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      "";
    sendJson(response, {
      ok: true,
      configured: Boolean(supabaseUrl && supabaseKey),
      supabaseUrl,
      supabaseKey
    });
    return;
  }

  if (url.pathname === "/api/catalog") {
    handleCatalog(response, request);
    return;
  }

  if (url.pathname === "/api/description") {
    handleDescription(url, response);
    return;
  }

  if (url.pathname === "/api/skip-times") {
    handleSkipTimes(url, response).catch((error) => {
      log("warn", `Skip-time lookup failed: ${error.message}`);
      if (!response.headersSent) sendJson(response, { ok: false, error: "Skip times unavailable" }, 502);
    });
    return;
  }

  if (url.pathname === "/api/source") {
    handleSourceProxy(request, url, response);
    return;
  }

  if (url.pathname === "/api/translate") {
    handleTranslate(request, response);
    return;
  }

  if (url.pathname === "/api/adult/underhentai/catalog") {
    handleUnderHentaiCatalog(url, response);
    return;
  }

  if (url.pathname === "/api/adult/underhentai/releases") {
    handleUnderHentaiReleases(url, response);
    return;
  }

  if (url.pathname === "/api/adult/debug") {
    let veoReqErr1 = null, veoReqErr2 = null;
    try { require("./scraper/veohentai_catalog.json"); } catch (e) { veoReqErr1 = e.message; }
    try { require("../scraper/veohentai_catalog.json"); } catch (e) { veoReqErr2 = e.message; }
    const p1 = path.join(root, "scraper", "veohentai_catalog.json");
    const p2 = path.join(__dirname, "scraper", "veohentai_catalog.json");
    const p3 = path.join(__dirname, "..", "scraper", "veohentai_catalog.json");
    const p4 = path.join(process.cwd(), "scraper", "veohentai_catalog.json");
    sendJson(response, {
      veoReqErr1, veoReqErr2,
      paths: { root, __dirname, cwd: process.cwd() },
      exists: { p1, p1Exists: fs.existsSync(p1), p2Exists: fs.existsSync(p2), p3Exists: fs.existsSync(p3), p4Exists: fs.existsSync(p4) }
    });
    return;
  }

  if (url.pathname === "/api/adult/underhentai/details") {
    handleUnderHentaiDetails(url, response);
    return;
  }

  if (url.pathname === "/api/adult/underhentai/stream") {
    handleUnderHentaiStream(url, response);
    return;
  }

  if (url.pathname === "/api/adult/veohentai/catalog" || url.pathname === "/api/adult/veohentai/stream" || url.pathname === "/api/adult/veohentai/rankings") {
    handleVeoHentai(url, response);
    return;
  }

  if (url.pathname === "/api/adult/hentaiocean/catalog") {
    handleHentaiOceanCatalog(url, response);
    return;
  }

  if (url.pathname === "/api/adult/hentaiocean/details") {
    handleHentaiOceanDetails(url, response);
    return;
  }

  if (url.pathname === "/api/adult/hentaiocean/stream") {
    handleHentaiOceanStream(url, response);
    return;
  }

  if (url.pathname === "/api/adult/hanime/artwork") {
    handleHanimeArtwork(url, response);
    return;
  }

  if (url.pathname === "/api/tioanime/catalog") {
    handleTioAnimeCatalog(response);
    return;
  }

  if (url.pathname === "/api/tioanime/slugs") {
    handleTioAnimeSlugs(url, response);
    return;
  }

  if (url.pathname === "/api/jimov/tioanime/catalog") {
    handleJimovTioAnimeCatalog(url, response);
    return;
  }

  if (url.pathname === "/api/jimov/tioanime/health") {
    handleJimovTioAnimeHealth(response);
    return;
  }

  if (url.pathname === "/api/jimov/tioanime/info" || url.pathname === "/api/jimov/tioanime/episodes") {
    handleJimovTioAnimeInfo(url, response);
    return;
  }

  if (url.pathname === "/api/allanime/search") {
    handleAllAnimeSearch(url, response);
    return;
  }

  if (url.pathname === "/api/allanime/watch" || url.pathname === "/api/allanime/stream") {
    handleAllAnimeWatch(url, response);
    return;
  }

  if (url.pathname === "/api/anime1v/search") {
    handleAnime1vSearch(url, response);
    return;
  }

  if (url.pathname === "/api/anime1v/trending" || url.pathname === "/api/anime1v/catalog") {
    handleAnime1vTrending(url, response);
    return;
  }

  if (url.pathname === "/api/anime1v/health") {
    handleAnime1vHealth(response);
    return;
  }

  if (url.pathname === "/api/anime1v/providers") {
    sendJson(response, {
      ok: true,
      source: "Anime1v",
      baseUrl: ANIME1V_API,
      needsApiKey: !ANIME1V_API_KEY,
      providers: ANIME1V_PROVIDERS,
      defaults: {
        audio: "japanese",
        subtitles: "spanish"
      }
    });
    return;
  }

  if (url.pathname === "/api/anime1v/episodes") {
    handleAnime1vEpisodes(url, response);
    return;
  }

  if (url.pathname === "/api/anime1v/info") {
    handleAnime1vEpisodes(url, response);
    return;
  }

  if (url.pathname === "/api/anime1v/stream") {
    handleAnime1vStream(url, response);
    return;
  }

  if (url.pathname === "/api/anime1v/episode") {
    handleAnime1vStream(url, response);
    return;
  }

  if (url.pathname === "/api/apk-1anime/catalog") {
    handleApkOneAnimeCatalog(url, response);
    return;
  }

  if (url.pathname === "/api/apk-1anime/episodes" || url.pathname === "/api/apk-1anime/info") {
    handleApkOneAnimeEpisodes(url, response);
    return;
  }

  if (url.pathname === "/api/apk-1anime/stream" || url.pathname === "/api/apk-1anime/watch") {
    handleApkOneAnimeStream(url, response);
    return;
  }

  if (url.pathname === "/api/rapid-anime/health") {
    handleRapidAnimeHealth(response);
    return;
  }

  if (url.pathname === "/api/rapid-anime/catalog" || url.pathname === "/api/rapid-anime/recent") {
    handleRapidAnimeCatalog(url, response);
    return;
  }

  if (url.pathname === "/api/rapid-anime/search") {
    handleRapidAnimeSearch(url, response);
    return;
  }

  if (url.pathname === "/api/rapid-anime/info" || url.pathname === "/api/rapid-anime/episodes") {
    handleRapidAnimeInfo(url, response);
    return;
  }

  if (url.pathname === "/api/rapid-anime/watch" || url.pathname === "/api/rapid-anime/stream") {
    handleRapidAnimeWatch(url, response);
    return;
  }

  if (url.pathname === "/api/consumet/kickassanime/health") {
    handleConsumetHealth(response);
    return;
  }

  if (url.pathname === "/api/consumet/kickassanime/catalog") {
    handleConsumetCatalog(url, response);
    return;
  }

  if (url.pathname === "/api/consumet/kickassanime/search") {
    handleConsumetSearch(url, response);
    return;
  }

  if (url.pathname === "/api/consumet/kickassanime/info" || url.pathname === "/api/consumet/kickassanime/episodes") {
    handleConsumetInfo(url, response);
    return;
  }

  if (url.pathname === "/api/consumet/kickassanime/servers") {
    handleConsumetServers(url, response);
    return;
  }

  if (url.pathname === "/api/consumet/kickassanime/watch" || url.pathname === "/api/consumet/kickassanime/stream") {
    handleConsumetWatch(url, response);
    return;
  }

  if (url.pathname === "/api/check-update") {
    handleCheckUpdate(response);
    return;
  }

  if (url.pathname === "/api/apply-update") {
    handleApplyUpdate(request, response);
    return;
  }

  if (url.pathname === "/api/language/preferences") {
    handleLanguagePreferences(request, response);
    return;
  }

  if (url.pathname === "/api/anipub/catalog") {
    handleAniPubCatalog(url, response);
    return;
  }

  if (url.pathname === "/api/anipub/catalog/all") {
    handleAniPubCatalog(url, response, { all: true });
    return;
  }

  if (url.pathname === "/api/anipub/catalog/total") {
    handleAniPubCatalogTotal(response);
    return;
  }

  if (url.pathname === "/api/anipub/debug-page") {
    handleAniPubDebugPage(url, response);
    return;
  }

  if (url.pathname === "/api/anipub/health") {
    handleAniPubHealth(response);
    return;
  }

  if (url.pathname === "/api/anipub/play") {
    handleAniPubPlay(url, response);
    return;
  }

  const episodeMatch = url.pathname.match(/^\/api\/anipub\/episodes\/([^/]+)$/);
  if (episodeMatch) {
    handleAniPubEpisodes(decodeURIComponent(episodeMatch[1]), response);
    return;
  }

  if (url.pathname === "/api/jikan/episodes") {
    handleJikanEpisodes(url, response);
    return;
  }

  if (url.pathname === "/api/jikan/full") {
    handleJikanFull(url, response);
    return;
  }

  if (url.pathname === "/api/jikan/search") {
    handleJikanSearch(url, response);
    return;
  }

  if (url.pathname === "/api/tmdb/search") {
    handleTmdbSearch(url, response);
    return;
  }

  if (url.pathname === "/api/tmdb/tv") {
    handleTmdbTv(url, response);
    return;
  }

  if (url.pathname === "/api/tmdb/season") {
    handleTmdbSeason(url, response);
    return;
  }

  if (url.pathname === "/api/anilist/airing") {
    handleAniListAiring(url, response);
    return;
  }

  if (url.pathname === "/api/anilist/media") {
    handleAniListMedia(url, response);
    return;
  }

  if (url.pathname === "/api/anilist/trailers") {
    handleAniListTrailers(url, response);
    return;
  }

  if (url.pathname === "/api/anilist/releases") {
    handleAniListReleases(url, response);
    return;
  }

  if (url.pathname === "/api/anilist/upcoming") {
    handleAniListUpcoming(response);
    return;
  }

  if (url.pathname === "/api/anilist/search") {
    handleAniListSearch(url, response);
    return;
  }

  // ΓöÇΓöÇ TioAnime proxy (requires python app.py running on port 5000) ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
  if (url.pathname === "/api/tioanime/search") {
    handleTioAnimeSearch(url, response);
    return;
  }

  if (url.pathname === "/api/tioanime/sources") {
    handleTioAnimeSources(url, response);
    return;
  }

  if (url.pathname === "/api/tioanime/health") {
    handleTioAnimeHealth(response);
    return;
  }

  if (url.pathname === "/api/animeneon/sources") {
    handleAnimeNeonSources(url, response);
    return;
  }

  if (url.pathname === "/api/animeyt/sources") {
    handleAnimeYTSources(url, response);
    return;
  }

  if (url.pathname === "/api/animeyt/health") {
    sendJson(response, { ok: animeYTProvider.snapshot.items.length > 0, source: "AnimeYT",
      indexedTitles: animeYTProvider.snapshot.items.length }, 200, {
      "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600"
    });
    return;
  }

  if (url.pathname === "/api/animeneon/health") {
    handleAnimeNeonHealth(response);
    return;
  }

  if (url.pathname === "/api/animeav1/search") {
    handleAnimeAv1Search(url, response);
    return;
  }

  if (url.pathname === "/api/animeav1/catalog-search") {
    handleAnimeAv1CatalogSearch(url, response);
    return;
  }

  if (url.pathname === "/api/animeav1/sources") {
    handleAnimeAv1Sources(url, response);
    return;
  }

  if (url.pathname === "/api/animeav1/slugs") {
    handleAnimeAv1Slugs(url, response);
    return;
  }

  if (url.pathname === "/api/animeav1/health") {
    handleAnimeAv1Health(response);
    return;
  }

  if (url.pathname === "/api/animeav1/latest") {
    handleAnimeAv1Latest(response);
    return;
  }

  if (url.pathname === "/api/jkanime/search") {
    handleJKAnimeSearch(url, response);
    return;
  }

  if (url.pathname === "/api/jkanime/sources") {
    handleJKAnimeSources(url, response);
    return;
  }

  if (url.pathname === "/api/jkanime/slugs") {
    handleJKAnimeSlugs(url, response);
    return;
  }

  if (url.pathname === "/api/jkanime/health") {
    handleJKAnimeHealth(response);
    return;
  }

  if (url.pathname === "/api/animeonlineninja/search") {
    handleAnimeOnlineSearch(url, response);
    return;
  }

  if (url.pathname === "/api/animeonlineninja/sources") {
    handleAnimeOnlineSources(url, response);
    return;
  }

  if (url.pathname === "/api/animeonlineninja/health") {
    handleAnimeOnlineHealth(response);
    return;
  }

  if (url.pathname === "/api/crawl") {
    handleCrawl(request, response);
    return;
  }

  if (url.pathname === "/api/resolve") {
    handleResolveEmbed(url, response);
    return;
  }

  if (url.pathname === "/api/scraped-catalog") {
    handleScrapedCatalog(url, response);
    return;
  }

  // Every /api/ route above returns on a match, so anything still here is a
  // path this server does not implement. It must not reach the static handler:
  // that handler answers an extension-less GET carrying Accept: text/html with
  // index.html and HTTP 200, which is what made /api/generate, /api/demo and
  // /api/blog look like working endpoints - 200 is an invitation to keep
  // scanning. Nothing legitimate lands here: there is no static file under
  // /api/ in the build output, and every /api path the client calls is either
  // handled above or points at another origin.
  if (url.pathname.startsWith("/api/")) {
    // Short public TTL so the CDN answers the repeats rather than waking the
    // function again for a path that will never exist.
    sendJson(response, { ok: false, error: "Not found" }, 404, {
      "Cache-Control": "public, max-age=300",
      "X-Robots-Tag": "noindex"
    });
    return;
  }

  let pathname = "/index.html";
  try {
    if (url.pathname !== "/") pathname = decodeURIComponent(url.pathname);
  } catch {
    response.writeHead(400);
    response.end("Bad request");
    return;
  }
  const filePath = path.resolve(path.join(root, pathname));

  if (!filePath.startsWith(root + path.sep) && filePath !== root) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  const isPublic = isPublicFile(path.relative(root, filePath));
  if (path.extname(pathname) !== "" && !isPublic) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  // Without an extension it may be a page of the app. A private file of that
  // name (.git/config, Dockerfile) is never read: the folder itself is not a
  // file, so the answer is the page or a 404, as if it did not exist.
  fs.readFile(isPublic ? filePath : root, (error, data) => {
    if (error) {
      const acceptsHtml = String(request.headers.accept || "").includes("text/html");
      const looksLikeAsset = path.extname(pathname) !== "";
      if (request.method === "GET" && acceptsHtml && !looksLikeAsset) {
        const indexPath = path.join(root, "index.html");
        fs.readFile(indexPath, (indexError, indexData) => {
          if (indexError) {
            response.writeHead(404);
            response.end("Not found");
            return;
          }
          response.writeHead(200, {
            ...SECURITY_HEADERS,
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-cache"
          });
          response.end(indexData);
        });
        return;
      }
      response.writeHead(404);
      response.end("Not found");
      return;
    }

    // Versioned assets (?v=NNN) are content-addressed - safe to cache for 1 year.
    // index.html must always be fresh (no-cache allows 304 Not Modified).
    // Non-versioned static files (robots.txt, llms.txt) get 1h cache + SWR.
    const isVersioned = url.searchParams.has("v") || /[?&]v=\d+/.test(url.search);
    const isHtml = path.extname(filePath) === ".html" || pathname === "/index.html";
    const cacheControl = isHtml
      ? "no-cache"
      : isVersioned
        ? "public, max-age=31536000, immutable"
        : "public, max-age=3600, stale-while-revalidate=86400";

    response.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": types[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": cacheControl
    });
    response.end(data);
  });
  } catch (error) {
    requestMetrics.errors += 1;
    log("error", "Request failed before route completion", { path: url.pathname, error: error.stack || error.message });
    if (!response.headersSent) {
      sendJson(response, { ok: false, error: "ZenkaiTV server hit a temporary error." }, 500);
    } else {
      response.end();
    }
  }
}

const OWNER_ONLY_ROUTES = new Set(["/api/apply-update", "/api/refresh-daily", "/api/adult/debug", "/api/anipub/debug-page"]);

// Same computer, addressed by a local name, and not sent by another website: a
// page open in the browser can also reach localhost, and DNS can point a public
// name at it.
function isOwnerRequest(request) {
  if (HOSTED_RUNTIME) return false;
  const remote = String(request.socket?.remoteAddress || "").replace(/^::ffff:/i, "");
  if (remote !== "::1" && !/^127\./.test(remote)) return false;
  const hostHeader = String(request.headers.host || "");
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(hostHeader)) return false;
  // A picture or link on another website sends no Origin, but the browser says so here.
  const site = request.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.origin;
  return !origin || origin === `http://${hostHeader}`;
}

// The project folder is also the web root when running locally. Only what the
// built site publishes may leave it: never settings, server code or tooling.
const PRIVATE_FOLDERS = new Set(["node_modules", "ops", "scripts", "lib", "api", "android", "docs", "dist", "public"]);
function isPublicFile(relative) {
  const parts = relative.split(/[\\/]+/).filter(Boolean);
  // Windows reads "x.json::$DATA", "x.json." and "ANIMET~1.JSO" as another name's file.
  if (parts.some((part) => /[:~\u0000-\u001f]|[. ]$/.test(part))) return false;
  if (!parts.length || parts.some((part) => part.startsWith(".") && part !== ".well-known")) return false;
  if (PRIVATE_FOLDERS.has(parts[0].toLowerCase())) return false;
  if (/\.(?:cjs|mjs|md|ps1|bat|cmd|sh|log|toml|ya?ml|jsonc|env|lock|py|exe)$/i.test(relative)) return false;
  return !/^(?:animetv-(?:server|local)\.js|animetv-settings\.json|package(?:-lock)?\.json|vercel\.json|dockerfile.*|procfile)$/i.test(parts.join("/"));
}

function handleHealth(response) {
  const memory = process.memoryUsage();
  sendJson(response, {
    ok: true,
    app: "ZenkaiTV",
    api: "ready",
    version: APP_VERSION,
    uptimeSeconds: Math.round((Date.now() - serverStartedAt) / 1000),
    dailyRefresh: lastDailyRefreshResult || { status: "waiting" },
    providers: {
      // Jikan degrades to 200 + unavailable:true so an outage does not spam the
      // client with errors. That makes the outage invisible in HTTP status codes,
      // so it has to be visible HERE instead.
      jikan: {
        up: jikanHealth.consecutiveFailures === 0,
        consecutiveFailures: jikanHealth.consecutiveFailures,
        totalFailures: jikanHealth.totalFailures,
        lastFailureAt: jikanHealth.lastFailureAt ? new Date(jikanHealth.lastFailureAt).toISOString() : null,
        lastFailureReason: jikanHealth.lastFailureReason || null,
        lastSuccessAt: jikanHealth.lastSuccessAt ? new Date(jikanHealth.lastSuccessAt).toISOString() : null,
        coolingDownKeys: jikanFailureCache.size,
        circuitOpen: Boolean(jikanCircuitError()),
        retryAfterMs: Math.max(0, jikanCircuit.retryAt - Date.now())
      },
      anipub: anipubHealthState,
      anime1v: {
        baseUrl: ANIME1V_API,
        autoStart: ANIME1V_AUTO_START,
        quotaBlockedUntil: anime1vQuotaBlockedUntil ? new Date(anime1vQuotaBlockedUntil).toISOString() : null
      },
      animeav1: {
        baseUrl: ANIMEAV1_BASE,
        slugCatalogItems: animeAv1SlugCatalogMemory?.count || 0,
        slugCatalogFresh: Boolean(animeAv1SlugCatalogMemoryAt && Date.now() - animeAv1SlugCatalogMemoryAt < ANIMEAV1_SLUG_CACHE_TTL_MS),
        cachedEpisodeSources: animeAv1SourceCache.size
      },
      rapidApi: {
        configured: isRapidAnimeConfigured(),
        host: RAPIDAPI_ANIME_HOST ? maskSecret(RAPIDAPI_ANIME_HOST, 8) : ""
      },
      consumet: {
        provider: CONSUMET_PROVIDER,
        baseUrl: CONSUMET_API
      }
    },
    cache: {
      anipubCatalogItems: anipubRawCatalogCache?.length || 0,
      anipubCatalogFresh: Boolean(anipubRawCatalogCacheAt && Date.now() - anipubRawCatalogCacheAt < ANIPUB_RAW_CATALOG_TTL_MS),
      anipubEpisodeEntries: anipubEpisodeCache.size,
      jimovCatalogItems: jimovCatalogCache?.length || 0,
      jimovCatalogFresh: Boolean(jimovCatalogCacheAt && Date.now() - jimovCatalogCacheAt < JIMOV_CATALOG_TTL_MS),
      consumetCatalogItems: consumetCatalogCache?.length || 0,
      consumetCatalogFresh: Boolean(consumetCatalogCacheAt && Date.now() - consumetCatalogCacheAt < CONSUMET_CATALOG_TTL_MS),
      rapidCatalogItems: rapidCatalogCache?.length || 0,
      rapidCatalogFresh: Boolean(rapidCatalogCacheAt && Date.now() - rapidCatalogCacheAt < RAPID_CATALOG_TTL_MS),
      translations: translationCache.size,
      persistentCacheDir: HOSTED_RUNTIME ? "temporary runtime cache" : ".cache/server"
    },
    rateLimit: {
      windowMs: RATE_LIMIT_WINDOW_MS,
      maxApiRequests: RATE_LIMIT_API_MAX_REQUESTS,
      activeBuckets: rateLimitBuckets.size
    },
    metrics: requestMetrics,
    memory: {
      rssMb: Math.round(memory.rss / 1024 / 1024),
      heapUsedMb: Math.round(memory.heapUsed / 1024 / 1024)
    }
  });
}

async function handleImageProxy(url, response) {
  const raw = String(url.searchParams.get("src") || "").trim();
  if (!raw) {
    sendJson(response, { ok: false, error: "Missing image URL" }, 400);
    return;
  }

  let source;
  try {
    source = new URL(raw);
  } catch {
    sendJson(response, { ok: false, error: "Invalid image URL" }, 400);
    return;
  }

  if (!/^https?:$/.test(source.protocol) || !IMAGE_PROXY_ALLOWED_HOSTS.has(source.hostname.toLowerCase())) {
    sendJson(response, { ok: false, error: "Image host is not allowed" }, 403);
    return;
  }

  const cacheKey = JSON.stringify([source.toString(), ...["w", "q", "h", "fit"].map((key) => url.searchParams.get(key))]);
  const image = await coalesceInflight(imageProxyInflight, cacheKey, () => buildImageProxyPayload(url, source));
  if (image.error) {
    sendJson(response, { ok: false, error: image.error }, image.status);
    return;
  }
  response.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": image.type,
    "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable, stale-while-revalidate=604800",
    "Content-Length": String(image.buffer.length),
    "X-Image-Optimized": image.optimized ? "1" : "0"
  });
  response.end(image.buffer);
}

async function fetchOriginalImage(source) {
  // Keep the deadline active through the body, not just until headers arrive.
  const options = {
    headers: {
      Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36"
    },
    signal: AbortSignal.timeout(10000)
  };
  let upstream = await fetch(source.toString(), options);
  if ([502, 503, 504].includes(upstream.status) && !upstream.headers.has("retry-after")
    && (imageRetryAfter.get(source.hostname) || 0) <= Date.now() && !options.signal.aborted) {
    // Limit retries across the whole CDN during an outage, including different image sizes.
    imageRetryAfter.set(source.hostname, Date.now() + 10000);
    await upstream.body?.cancel();
    upstream = await fetch(source.toString(), options);
  }
  if (!upstream.ok) {
    try { await upstream.body?.cancel?.(); } catch { /* already closed */ }
    return { error: `Image upstream returned HTTP ${upstream.status}`, status: upstream.status };
  }

  const contentType = String(upstream.headers.get("content-type") || "image/jpeg").split(";")[0].toLowerCase();
  if (!contentType.startsWith("image/")) {
    try { await upstream.body?.cancel?.(); } catch { /* already closed */ }
    return { error: "Upstream response is not an image", status: 415 };
  }

  const length = Number(upstream.headers.get("content-length") || 0);
  if (length && length > IMAGE_PROXY_MAX_BYTES) {
    try { await upstream.body?.cancel?.(); } catch { /* already closed */ }
    return { error: "Image is too large", status: 413 };
  }

  const originalBuffer = Buffer.from(await upstream.arrayBuffer());
  if (originalBuffer.length > IMAGE_PROXY_MAX_BYTES) {
    return { error: "Image is too large", status: 413 };
  }

  return { buffer: originalBuffer, type: contentType };
}

async function buildImageProxyPayload(url, source) {
  const original = await coalesceInflight(imageOriginInflight, source.href, () => fetchOriginalImage(source));
  if (original.error) return original;
  const { buffer: originalBuffer, type: contentType } = original;
  const requestedWidth = Math.max(
    64,
    Math.min(IMAGE_PROXY_MAX_WIDTH, Number(url.searchParams.get("w") || IMAGE_PROXY_DEFAULT_WIDTH) || IMAGE_PROXY_DEFAULT_WIDTH)
  );
  const requestedQuality = Math.max(
    45,
    Math.min(92, Number(url.searchParams.get("q") || IMAGE_PROXY_WEBP_QUALITY) || IMAGE_PROXY_WEBP_QUALITY)
  );
  const rawHeight = Number(url.searchParams.get("h") || 0);
  // Height cropping is intentionally limited to the verified UnderHentai card
  // fallback. Keeping the general image proxy width-only avoids exposing a
  // public arbitrary-canvas transform that could multiply serverless CPU use.
  const canCropPortrait = source.hostname.toLowerCase() === "static.underhentai.net";
  const requestedHeight = canCropPortrait && rawHeight > 0
    ? Math.max(64, Math.min(IMAGE_PROXY_MAX_HEIGHT, requestedWidth * 2, rawHeight))
    : 0;
  const requestedFit = requestedHeight && url.searchParams.get("fit") === "cover" ? "cover" : "inside";
  let outputBuffer = originalBuffer;
  let outputType = contentType;
  let optimized = false;
  const sharp = /svg|gif/i.test(contentType) ? null : getImageProcessor();
  if (sharp) {
    try {
      outputBuffer = await sharp(originalBuffer, { animated: false, limitInputPixels: 36_000_000 })
        .rotate()
        .resize({
          width: requestedWidth,
          ...(requestedHeight ? { height: requestedHeight, fit: requestedFit, position: "centre" } : {}),
          // Source title frames are commonly 600x400. A portrait card crops a
          // narrow 267x400 region from that frame, so allow only this trusted
          // crop path to scale to its requested 2:3 output dimensions.
          withoutEnlargement: !requestedHeight
        })
        // At these high quality settings effort 2 is visually equivalent while
        // cutting cold hero transcode CPU time roughly in half. Repeat requests
        // remain free through the immutable CDN cache.
        .webp({ quality: requestedQuality, effort: 2 })
        .toBuffer();
      outputType = "image/webp";
      optimized = true;
    } catch (error) {
      console.warn("Image proxy optimization skipped:", error.message);
      outputBuffer = originalBuffer;
      outputType = contentType;
    }
  }

  return { buffer: outputBuffer, type: outputType, optimized };
}

function handleServerInfo(request, response) {
  const protocol = request.headers["x-forwarded-proto"] || "http";
  const hostHeader = request.headers["x-forwarded-host"] || request.headers.host || `localhost:${port}`;
  sendJson(response, {
    ok: true,
    app: "ZenkaiTV",
    version: APP_VERSION,
    baseUrl: `${protocol}://${hostHeader}`,
    cors: "enabled",
    androidTv: {
      note: "Android WebView can use this baseUrl for API calls when file:// assets are loaded.",
      recommendedApiBase: `${protocol}://${hostHeader}/api`
    },
    providers: [
      { id: "anipub", type: "iframe", health: anipubHealthState.status },
      { id: "consumet-kickassanime", type: "direct-hls", baseUrl: CONSUMET_API, provider: CONSUMET_PROVIDER },
      { id: "anime1v", type: "direct-or-iframe", baseUrl: ANIME1V_API },
      { id: "jimov-tioanime", type: "direct-or-iframe", baseUrl: JIMOV_API },
      { id: "rapidapi-anime-streaming", type: "direct-hls", configured: isRapidAnimeConfigured() }
    ]
  });
}

function checkRateLimit(request, url) {
  if (url.pathname === "/api/health") return { allowed: true, limit: RATE_LIMIT_API_MAX_REQUESTS, retryAfterMs: 0 };
  // HLS playback legitimately requests a manifest plus many short fragments.
  // Keeping media in the generic API bucket let metadata traffic consume the
  // remaining allowance and turn a healthy stream into 429s mid-episode.
  if (url.pathname === "/api/source") {
    const key = `${getClientIp(request)}:media`;
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    if (now > bucket.resetAt) { bucket.count = 0; bucket.resetAt = now + RATE_LIMIT_WINDOW_MS; }
    bucket.count += 1;
    rateLimitBuckets.set(key, bucket);
    return {
      allowed: bucket.count <= RATE_LIMIT_MEDIA_MAX_REQUESTS,
      limit: RATE_LIMIT_MEDIA_MAX_REQUESTS,
      retryAfterMs: Math.max(0, bucket.resetAt - now)
    };
  }
  // Catalog reads are cacheable and happen during startup. Keep them separate
  // from metadata/detail traffic so a busy page cannot starve its own catalog.
  if (url.pathname === "/api/catalog" || /^\/api\/adult\/(?:underhentai|hentaiocean|veohentai)\/catalog$/.test(url.pathname)) {
    const catalogLimit = Math.max(600, RATE_LIMIT_API_MAX_REQUESTS * 5);
    const key = `${getClientIp(request)}:adult-catalog`;
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    if (now > bucket.resetAt) { bucket.count = 0; bucket.resetAt = now + RATE_LIMIT_WINDOW_MS; }
    bucket.count += 1;
    rateLimitBuckets.set(key, bucket);
    return { allowed: bucket.count <= catalogLimit, limit: catalogLimit, retryAfterMs: Math.max(0, bucket.resetAt - now) };
  }
  // AniList metadata endpoints are called frequently during franchise traversal ΓÇö
  // use a higher per-minute limit and a separate bucket so they don't starve other API calls.
  const metadataProvider = /^\/api\/(anilist|jikan|tmdb)\//.exec(url.pathname)?.[1];
  if (metadataProvider) {
    const anilistLimit = Math.max(300, RATE_LIMIT_API_MAX_REQUESTS * 3);
    const key = `${getClientIp(request)}:${metadataProvider}`;
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    if (now > bucket.resetAt) { bucket.count = 0; bucket.resetAt = now + RATE_LIMIT_WINDOW_MS; }
    bucket.count += 1;
    rateLimitBuckets.set(key, bucket);
    return { allowed: bucket.count <= anilistLimit, limit: anilistLimit, retryAfterMs: Math.max(0, bucket.resetAt - now) };
  }
  // /api/image is a POSTER PROXY, not an expensive API. One homepage paint
  // legitimately asks for a poster + backdrop per card (84 cards initially),
  // so sharing the 120/min API budget made the app rate-limit ITSELF within
  // seconds: posters came back 429 and simply never rendered. Give images
  // their own generous bucket - the responses are idempotent, cacheable GETs
  // and the service worker keeps them, so volume here is normal, not abuse.
  if (url.pathname === "/api/image") {
    const imageLimit = Math.max(1200, RATE_LIMIT_API_MAX_REQUESTS * 10);
    const key = `${getClientIp(request)}:image`;
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    if (now > bucket.resetAt) { bucket.count = 0; bucket.resetAt = now + RATE_LIMIT_WINDOW_MS; }
    bucket.count += 1;
    rateLimitBuckets.set(key, bucket);
    return { allowed: bucket.count <= imageLimit, limit: imageLimit, retryAfterMs: Math.max(0, bucket.resetAt - now) };
  }
  const limit = url.pathname.startsWith("/api/") ? RATE_LIMIT_API_MAX_REQUESTS : RATE_LIMIT_MAX_REQUESTS;
  const key = `${getClientIp(request)}:${url.pathname.startsWith("/api/") ? "api" : "web"}`;
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + RATE_LIMIT_WINDOW_MS;
  }
  bucket.count += 1;
  rateLimitBuckets.set(key, bucket);
  if (rateLimitBuckets.size > 2000) pruneRateLimitBuckets(now);
  return {
    allowed: bucket.count <= limit,
    limit,
    retryAfterMs: Math.max(0, bucket.resetAt - now)
  };
}

function pruneRateLimitBuckets(now = Date.now()) {
  for (const [key, bucket] of rateLimitBuckets) {
    if (now > bucket.resetAt) rateLimitBuckets.delete(key);
  }
}

function getClientIp(request) {
  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0].trim();
  return request.socket?.remoteAddress || "local";
}

async function prewarmAllSources() {
  log("info", "Pre-warming AnimeAV1...");
  const tasks = [
    fetchAnimeAv1LatestEpisodes()
      .catch((err) => log("warn", `AnimeAV1 latest prewarm: ${err.message}`)),
    getAnimeAv1SlugCatalog({ pages: ANIMEAV1_CATALOG_PAGES })
      .catch((err) => log("warn", `AnimeAV1 catalog prewarm: ${err.message}`))
  ];
  const results = await Promise.allSettled(tasks);
  const ok = results.filter((r) => r.status === "fulfilled").length;
  log("info", `AnimeAV1 pre-warm complete: ${ok}/${results.length} tasks succeeded`);
}

async function refreshUnderHentaiLiveCatalog() {
  underHentaiLiveCatalogCache.clear();
  underHentaiDetailCache.clear();
  luluStreamDirectCache.clear();
  underHentaiDetailsSnapshot = null;
  if (!UNDERHENTAI_LIVE_CATALOG_ENABLED) {
    return { ok: true, skipped: true, count: readUnderHentaiCatalog().items.length };
  }
  // The durable full catalog is refreshed by the daily catalog workflow. This
  // lightweight refresh keeps the newest source page available immediately.
  const items = await loadLiveUnderHentaiCatalog(1, "", { force: true });
  return { ok: items.length > 0, count: items.length };
}

async function refreshHentaiOceanCatalog() {
  hentaiOceanCatalogCache = null;
  hentaiOceanCatalogCacheAt = 0;
  hentaiOceanDetailCache.clear();
  hanimeArtworkCache.clear();
  const items = await getHentaiOceanCatalog({ force: true });
  return {
    ok: items.length > 0,
    count: items.length,
    episodeCount: items.reduce((sum, item) => sum + Number(item.episodeCount || 0), 0)
  };
}

// Video and page addresses arrive from outside, so nothing they point to may be
// this computer or the home network. The hosted container installs the same rule
// (ops/cloudflare/container-entry.cjs); here the local helper APIs stay reachable.
function installLocalNetworkPolicy() {
  try {
    const { installContainerNetworkPolicy } = require("./ops/cloudflare/container-network.cjs");
    const allowed = [ANIME1V_API, CONSUMET_API, TIOANIME_SERVICE, JIMOV_API, JIKAN_API, TMDB_PROXY_BASE, UPDATE_MANIFEST_URL]
      .filter((value) => isLoopbackUrl(value))
      .map((value) => new URL(value).host);
    installContainerNetworkPolicy({ allowed });
  } catch (error) {
    log("warn", "Local network protection is off", { error: error.message });
  }
}

function startLocalServer() {
  installLocalNetworkPolicy();
  const server = http.createServer(handleRequest);
  server.listen(port, host, () => {
    console.log(`ZenkaiTV running at http://localhost:${port}`);
    console.log(`For Android TV, open http://YOUR-COMPUTER-IP:${port}`);
    console.log(`Metadata API ready at http://localhost:${port}/api/catalog`);
    // Pre-warm AnimeAV1 so the first episode lookup avoids a cold catalog fetch.
    prewarmAllSources().catch((err) => log("warn", `Source pre-warm error: ${err.message}`));
    const startupRefresh = setTimeout(() => refreshDailyApis({ reason: "startup" }).catch((error) => {
      console.warn(`Startup daily refresh failed: ${error.message}`);
    }), DAILY_REFRESH_START_DELAY_MS);
    startupRefresh.unref?.();
    const dailyRefresh = setInterval(() => refreshDailyApis({ reason: "scheduled" }).catch((error) => {
      console.warn(`Daily API refresh failed: ${error.message}`);
    }), DAILY_REFRESH_INTERVAL_MS);
    dailyRefresh.unref?.();
  });

  return server;
}

if (require.main === module) {
  startLocalServer();
}

module.exports = handleRequest;
module.exports.handleRequest = handleRequest;
module.exports.startLocalServer = startLocalServer;
module.exports.mergeShows = mergeShows;
module.exports.normalizeAniSkipResults = normalizeAniSkipResults;
module.exports.parseHentaiOceanEmbedData = parseHentaiOceanEmbedData;
module.exports.hentaiOceanDirectCandidates = hentaiOceanDirectCandidates;
module.exports.animeAv1CachedSourceStatus = animeAv1CachedSourceStatus;
module.exports.shouldCacheAnimeAv1SourceStatus = shouldCacheAnimeAv1SourceStatus;
module.exports.animeAv1SourceResponseHeaders = animeAv1SourceResponseHeaders;
module.exports.applyRegularSourceFallback = applyRegularSourceFallback;
module.exports.hasVerifiedRegularSourceFallback = hasVerifiedRegularSourceFallback;
module.exports.resolvedEmbedPlaybackUrl = resolvedEmbedPlaybackUrl;
module.exports.applyAnimeAv1LatestInventory = applyAnimeAv1LatestInventory;
module.exports.parseAnimeAv1Info = parseAnimeAv1Info;
module.exports.parseAnimeAv1Latest = parseAnimeAv1Latest;
module.exports.animeAv1RelativeReleaseAt = animeAv1RelativeReleaseAt;
module.exports.resolveUnderHentaiPortraitArtwork = resolveUnderHentaiPortraitArtwork;
module.exports.verifyLuluStreamAlias = async embedUrl => Boolean(await resolveLuluStream(embedUrl, true));
module.exports.splitDescriptionForTranslation = splitDescriptionForTranslation;
module.exports.animeNeonStaticCandidates = animeNeonStaticCandidates;
module.exports.applyAnimeNeonAvailability = applyAnimeNeonAvailability;
module.exports.cleanServerDescription = cleanDescription;
module.exports.compactCatalogPayload = compactCatalogPayload;
module.exports.findArtworkDescription = findArtworkDescription;
module.exports.selectUpcomingTrailers = selectUpcomingTrailers;
module.exports.selectUpcomingReleases = selectUpcomingReleases;

async function handleDailyRefresh(url, response) {
  const force = url.searchParams.get("force") === "1";
  const background = url.searchParams.get("background") !== "0";
  if (background) {
    refreshDailyApis({ force, reason: force ? "manual-force" : "manual" }).catch((error) => {
      console.warn(`Manual daily refresh failed: ${error.message}`);
    });
    sendJson(response, {
      ok: true,
      status: dailyRefreshPromise ? "already-running" : "started",
      lastRefresh: lastDailyRefreshResult,
      note: "Daily catalog refresh is running in the background."
    });
    return;
  }
  try {
    const result = await refreshDailyApis({ force, reason: force ? "manual-force" : "manual" });
    sendJson(response, { ok: true, ...result });
  } catch (error) {
    sendJson(response, { ok: false, error: error.message }, 502);
  }
}

async function refreshDailyApis({ force = false, reason = "scheduled" } = {}) {
  if (dailyRefreshPromise) return dailyRefreshPromise;
  const age = Date.now() - lastDailyRefreshAt;
  if (!force && lastDailyRefreshAt && age < DAILY_REFRESH_INTERVAL_MS) {
    return lastDailyRefreshResult || { status: "fresh", refreshedAt: new Date(lastDailyRefreshAt).toISOString() };
  }
  dailyRefreshPromise = (async () => {
    const startedAt = Date.now();
    console.log(`[ZenkaiTV] Daily API refresh started (${reason})`);
    // Force-expire AnimeAV1 caches before the daily refresh.
    animeAv1LatestCacheAt = 0;
    animeAv1SlugCatalogMemoryAt = 0;
    animeAv1SourceCache.clear();
    const results = await Promise.allSettled([
      fetchAnimeAv1LatestEpisodes(),
      getAnimeAv1SlugCatalog({ force: true, pages: ANIMEAV1_CATALOG_PAGES }),
      refreshUnderHentaiLiveCatalog(),
      refreshHentaiOceanCatalog()
    ]);
    const payload = {
      status: results.every((result) => result.status === "fulfilled") ? "ok" : "degraded",
      reason,
      refreshedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      animeav1: {
        latest: results[0].status === "fulfilled"
          ? { ok: results[0].value.length > 0, count: results[0].value.length }
          : { ok: false, error: results[0].reason?.message || "AnimeAV1 latest refresh failed" },
        catalog: results[1].status === "fulfilled"
          ? { ok: Boolean(results[1].value.ok), count: results[1].value.count || 0 }
          : { ok: false, error: results[1].reason?.message || "AnimeAV1 catalog refresh failed" }
      },
      underhentai: results[2].status === "fulfilled"
        ? results[2].value
        : { ok: false, error: results[2].reason?.message || "UnderHentai catalog refresh failed" },
      hentaiocean: results[3].status === "fulfilled"
        ? results[3].value
        : { ok: false, error: results[3].reason?.message || "Hentai Ocean catalog refresh failed" }
    };
    lastDailyRefreshAt = Date.now();
    lastDailyRefreshResult = payload;
    console.log(`[ZenkaiTV] Daily API refresh complete: ${JSON.stringify(payload)}`);
    return payload;
  })().finally(() => {
    dailyRefreshPromise = null;
  });
  return dailyRefreshPromise;
}

// /api/catalog was the single slowest thing in the app: measured at 5,333ms
// while nothing else exceeded 630ms. It had no cache, so EVERY request re-ran
// one AniList call plus six Jikan pages, and Jikan rate-limits at ~3 req/sec so
// those pages serialised with backoff. That also generated a good share of the
// upstream 429s seen in the browser log.
//
// The payload is a trending/popular list that changes at most hourly, so it is
// cached in memory. A single in-flight promise is shared, so a cold cache with
// N simultaneous visitors still performs exactly one upstream pass, and a stale
// entry is served if the upstream later fails rather than returning a 502.
const CATALOG_RESPONSE_TTL_MS = Math.max(
  60000,
  Number(process.env.CATALOG_RESPONSE_TTL_MS || 10 * 60 * 1000)
);
const CATALOG_RESPONSE_CACHE_HEADERS = Object.freeze({
  "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=604800",
  "Vercel-CDN-Cache-Control": "public, s-maxage=600, stale-while-revalidate=86400",
  "Vary": "Accept-Encoding"
});
let catalogResponseCache = null;   // { payload, ts }
let catalogResponseInflight = null;

// AnimeAV1 serves titles the nightly HTML scrape does not produce. Measured
// 2026-09-07: the original Bleach (366 episodes) and Boruto were both absent
// from anime_metadata.json while the source served them happily - only the
// Thousand-Year Blood War arcs had been parsed. A show the SOURCE has must
// never be unreachable here because a parser did not see it.
//
// So union the scrape with every slug we know of and synthesise a row for the
// remainder. Before publishing it, read that title's provider page and attach
// its exact episode ids. This closes the few-minute gap between a provider post
// and the next durable catalogue build without inventing planned episodes.
async function animeAv1RowsMissingFromScrape(scraped = []) {
  try {
    const known = new Set(scraped.map((item) => animeAv1SlugOf(item)).filter(Boolean));
    const catalog = await getAnimeAv1SlugCatalog();
    const entries = Array.isArray(catalog?.items) ? catalog.items : [];
    const missing = [];
    for (const entry of entries) {
      const slug = cleanAnimeAv1Slug(entry?.slug || "");
      if (!slug || known.has(slug)) continue;
      known.add(slug);
      missing.push({
        id: `animeav1-${slug}`,
        title: cleanAnimeAv1Title(entry?.title || "") || slugToTitle(slug),
        source: "AnimeAV1",
        siteUrl: `${ANIMEAV1_BASE}/media/${slug}`,
        animeAv1Slug: slug,
        type: "TV",
        genre: "anime",
        genres: [],
        status: "",
        episodes: []
      });
    }
    const shouldEnrich = missing.length <= 48;
    const added = shouldEnrich
      ? await mapLimit(missing, HOSTED_RUNTIME ? 4 : 6, async (row) => {
          try {
            const upstream = await fetchWithTimeout(row.siteUrl, { headers: ANIMEAV1_HEADERS }, HOSTED_RUNTIME ? 5000 : 8000);
            if (!upstream.ok) return row;
            const info = parseAnimeAv1Info(await upstream.text(), row.animeAv1Slug);
            return {
              ...row,
              title: info.title || row.title,
              totalEpisodes: info.sourceEpisodeCount || info.totalEpisodes || null,
              episode: info.sourcePlayableEpisodeCount || null,
              sourceEpisodeIds: info.sourceEpisodeIds,
              sourceEpisodeCount: info.sourceEpisodeCount,
              sourcePlayableEpisodeCount: info.sourcePlayableEpisodeCount,
              sourceDeclaredEpisodeCount: info.totalEpisodes,
              sourceInventoryChecked: info.sourceInventoryChecked,
              sourceInventoryCheckedAt: new Date().toISOString()
            };
          } catch {
            return row;
          }
        })
      : missing;
    if (added.length) log("info", `AnimeAV1: ${added.length} slug(s) the scrape does not carry, added to the catalog`);
    return added;
  } catch (error) {
    // Coverage is a bonus here; the catalogue must still be served without it.
    log("warn", `AnimeAV1 slug union skipped: ${error.message}`);
    return [];
  }
}

// The homepage feed is the provider's quickest release signal. The durable
// inventory is rebuilt daily, so merge each observed route into its exact slug
// without fabricating any IDs between the old tail and the new episode. This
// also admits a brand-new homepage title before the next A-Z crawl reaches it.
function applyAnimeAv1LatestInventory(items = [], latestItems = [], observedAt = new Date().toISOString()) {
  const latestBySlug = new Map();
  for (const latest of Array.isArray(latestItems) ? latestItems : []) {
    const slug = cleanAnimeAv1Slug(latest?.slug || "");
    const providerEpisodeId = Number(latest?.episode);
    if (!slug || !Number.isFinite(providerEpisodeId) || providerEpisodeId < 0) continue;
    const current = latestBySlug.get(slug);
    if (!current || providerEpisodeId > Number(current.episode)) {
      latestBySlug.set(slug, { ...latest, slug, episode: providerEpisodeId });
    }
  }

  const seen = new Set();
  const merged = (Array.isArray(items) ? items : []).map((item) => {
    const slug = cleanAnimeAv1Slug(animeAv1SlugOf(item));
    const latest = latestBySlug.get(slug);
    if (!slug || !latest) return item;
    seen.add(slug);

    const providerEpisodeId = Number(latest.episode);
    const displayEpisode = providerEpisodeId === 0 ? 1 : providerEpisodeId;
    const sourceEpisodeIds = [...new Set([
      ...(Array.isArray(item.sourceEpisodeIds) ? item.sourceEpisodeIds : [])
        .map(Number)
        .filter((number) => Number.isFinite(number) && number >= 0),
      providerEpisodeId
    ])].sort((a, b) => a - b);
    const latestProviderDisplay = sourceEpisodeIds.reduce(
      (maximum, number) => Math.max(maximum, number === 0 ? 1 : number),
      0
    );
    const sourceEpisodeCount = Math.max(
      Number(item.sourceEpisodeCount) || 0,
      latestProviderDisplay,
      displayEpisode
    );
    return {
      ...item,
      episode: Math.max(Number(item.episode) || 0, displayEpisode),
      latestAiredEp: sourceEpisodeCount,
      lastEpisodeAt: latest.releasedAt || item.lastEpisodeAt || "",
      nextAiringEpisodeNumber: Math.max(Number(item.nextAiringEpisodeNumber) || 0, displayEpisode + 1),
      sourceEpisodeIds,
      sourceEpisodeCount,
      sourcePlayableEpisodeCount: Math.max(
        Number(item.sourcePlayableEpisodeCount) || 0,
        sourceEpisodeIds.length
      ),
      sourceInventoryChecked: true,
      sourceInventoryCheckedAt: observedAt,
      sourceInventoryPartial: item.sourceInventoryPartial === true
        || (item.sourceInventoryChecked !== true && Number.isInteger(providerEpisodeId) && providerEpisodeId > 1),
      sourceUnavailableEpisodeIds: Array.isArray(item.sourceUnavailableEpisodeIds)
        ? item.sourceUnavailableEpisodeIds
          .map(Number)
          .filter((number) => Number.isFinite(number) && number >= 0 && number !== providerEpisodeId)
        : item.sourceUnavailableEpisodeIds
    };
  });

  for (const [slug, latest] of latestBySlug) {
    if (seen.has(slug)) continue;
    const providerEpisodeId = Number(latest.episode);
    const displayEpisode = providerEpisodeId === 0 ? 1 : providerEpisodeId;
    merged.push(enrichLatestCatalogItemFromArtwork({
      id: `animeav1-${slug}`,
      title: cleanAnimeAv1Title(latest.title || "") || slugToTitle(slug),
      image: latest.image || "",
      banner: "",
      source: "AnimeAV1",
      siteUrl: `${ANIMEAV1_BASE}/media/${slug}`,
      animeAv1Slug: slug,
      type: providerEpisodeId === 0 ? "MOVIE" : "TV",
      format: providerEpisodeId === 0 ? "MOVIE" : "TV",
      genre: "anime",
      genres: [],
      status: providerEpisodeId === 0 ? "FINISHED" : "RELEASING",
      episode: displayEpisode,
      latestAiredEp: displayEpisode,
      lastEpisodeAt: latest.releasedAt || "",
      nextAiringEpisodeNumber: displayEpisode + 1,
      sourceEpisodeIds: [providerEpisodeId],
      sourceEpisodeCount: displayEpisode,
      sourcePlayableEpisodeCount: 1,
      sourceInventoryChecked: true,
      sourceInventoryCheckedAt: observedAt,
      sourceInventoryPartial: Number.isInteger(providerEpisodeId) && providerEpisodeId > 1,
      episodes: []
    }));
  }

  return merged;
}

// New releases can appear in AnimeAV1's lightweight homepage feed before the
// daily catalog snapshot contains them. They still have build-time artwork and
// metadata keyed by their exact source slug, so attach that static record here
// instead of leaving a 300x200 provider thumbnail stretched across the detail
// page. This is a local JSON lookup and adds no runtime upstream/API request.
function enrichLatestCatalogItemFromArtwork(item = {}) {
  const art = readArtworkMap()?.[item.id];
  if (!art) return item;
  const meta = art.meta || null;
  const savedAiring = readAiringMap()?.[item.id];
  const airing = savedAiring && (!savedAiring.anilistId || !art.anilistId
    || Number(savedAiring.anilistId) === Number(art.anilistId)) ? savedAiring : null;
  return {
    ...item,
    anilistId: item.anilistId || art.anilistId || null,
    malId: item.malId || art.malId || meta?.malId || null,
    tmdbId: item.tmdbId || art.tmdbId || null,
    tmdbBackdrop: item.tmdbBackdrop || art.tmdbBackdrop || "",
    carouselArtwork: art.carouselArtwork || undefined,
    confirmedNextAiringAt: airing?.nextAiringAt || null,
    tmdbPoster: item.tmdbPoster || art.tmdbPoster || "",
    episodeThumbnailFallback: item.episodeThumbnailFallback || art.episodeThumbnailFallback || "",
    coverImageLarge: item.coverImageLarge || art.anilistCover || art.metadataCover || "",
    banner: item.banner || art.anilistBanner || "",
    canonicalSeasonNumber: item.canonicalSeasonNumber || art.canonicalSeasonNumber || undefined,
    providerEpisodeOffset: Number(item.providerEpisodeOffset || art.providerEpisodeOffset || 0),
    ...(meta ? {
      year: item.year || meta.year || "",
      score: item.score || meta.score || null,
      duration: item.duration || meta.duration || "",
      format: String(meta.format || "").toUpperCase() === "MOVIE"
        ? "MOVIE"
        : (item.format || item.type || meta.format || ""),
      anilistEpisodeCount: meta.episodes || null,
      status: item.status || meta.airingStatus || "",
      description: item.description || item.synopsis || meta.description || "",
      studios: meta.studio ? [meta.studio] : (item.studios || []),
      countryOfOrigin: item.countryOfOrigin || meta.country || "",
      englishTitle: item.englishTitle || meta.englishTitle || "",
      romajiTitle: item.romajiTitle || meta.romajiTitle || "",
      genres: meta.genres?.length ? meta.genres : (item.genres || [])
    } : {}),
    ...(Number(airing?.nextAiringAt) > 0 ? {
      nextAiringAt: item.nextAiringAt || airing.nextAiringAt,
      nextAiringEpisodeNumber: item.nextAiringEpisodeNumber || airing.nextAiringEpisodeNumber
    } : {}),
    ...(airing?.broadcastDay ? {
      broadcastDay: airing.broadcastDay, broadcastTime: airing.broadcastTime,
      broadcastTimezone: airing.broadcastTimezone
    } : {})
  };
}

async function buildCatalogPayload() {
  const scrapedAnimeAv1 = readScrapedRegularCatalogItems();
  if (!scrapedAnimeAv1.length) throw new Error("Bundled AnimeAV1 catalog is unavailable");

  // Artwork, identity, season chains, and airing metadata are already built into
  // the checked-in snapshots by the daily workflow. Re-fetching four AniList
  // pages and six rate-limited Jikan pages here made every cold catalog request
  // spend several seconds rebuilding data it already had. Do not await even the
  // small latest-release feed here: an AnimeAV1 timeout could otherwise put the
  // route straight back at seven seconds. The browser loads that feed separately
  // and can create a lightweight card for a title newer than this snapshot.
  const latestItems = Array.isArray(animeAv1LatestCache) ? animeAv1LatestCache : [];
  const items = applyAnimeAv1LatestInventory(scrapedAnimeAv1, latestItems);

  const merged = applyAnimeAv1LatestInventory(mergeShows(items), latestItems).filter((item) => {
    // AniList/Jikan enrich source-backed rows, but cannot create a card by
    // themselves. A row normally needs AnimeAV1's exact playable inventory;
    // the only exception is a versioned, episode-by-episode fallback mapping
    // that was independently verified against another provider. This keeps a
    // dead listing out while allowing a real OVA/movie fallback into the app.
    return Boolean(animeAv1SlugOf(item))
      && item.sourceInventoryChecked === true
      && (
        Number(item.sourcePlayableEpisodeCount || 0) > 0
        || hasVerifiedRegularSourceFallback(item)
      );
  });
  return {
    ok: true,
    source: scrapedAnimeAv1.length ? "AnimeAV1 + ZenkaiTV Metadata API" : "ZenkaiTV Metadata API",
    count: merged.length,
    items: merged
  };
}

const catalogGzipCache = new WeakMap();

// Names the content, not the response: a rebuild that finds nothing new keeps
// its tag, so a returning browser is told "unchanged" instead of re-downloading.
// Release times come from labels like "3 hours ago" and move with every reading,
// so only their day counts. A new episode always changes the numbers beside them.
function catalogEtag(payload) {
  const items = (payload.items || []).map(({ sourceInventoryCheckedAt, lastEpisodeAt, ...item }) =>
    ({ ...item, lastEpisodeDay: String(lastEpisodeAt || "").slice(0, 10) }));
  return `W/"${crypto.createHash("sha1").update(JSON.stringify(items)).digest("base64url")}"`;
}

// One title per line, so the page can parse thousands of them in small steps.
// JSON escapes line breaks, so none can occur inside a title's own line.
function catalogJson({ items = [], ...payload }) {
  const head = JSON.stringify({ ...payload, items: [] }).slice(0, -2);
  return `${head}\n${items.map((item) => JSON.stringify(item)).join(",\n")}\n]}`;
}

function acceptsCatalogGzip(request) {
  const encodings = String(request?.headers?.["accept-encoding"] || "")
    .toLowerCase().split(",").map((value) => value.trim().split(";"));
  const selected = encodings.find(([name]) => name.trim() === "gzip")
    || encodings.find(([name]) => name.trim() === "*");
  if (!selected) return false;
  const quality = selected.slice(1).find((value) => value.trim().startsWith("q="));
  return !quality || Number(quality.trim().slice(2)) > 0;
}

async function sendCatalogJson(response, payload, request) {
  if (!acceptsCatalogGzip(request)) {
    sendJson(response, payload, 200, CATALOG_RESPONSE_CACHE_HEADERS, catalogJson(payload));
    return;
  }
  const snapshot = catalogResponseCache?.payload || payload;
  let variants = catalogGzipCache.get(snapshot);
  if (!variants) {
    variants = new Map();
    catalogGzipCache.set(snapshot, variants);
  }
  let etag = variants.get("etag");
  if (!etag) variants.set("etag", etag = catalogEtag(snapshot));
  if (String(request.headers["if-none-match"] || "").split(",").some((tag) => tag.trim() === etag)) {
    sendJson(response, null, 304, { ...CATALOG_RESPONSE_CACHE_HEADERS, ETag: etag }, "");
    return;
  }
  const key = payload.stale ? "stale" : payload.cached ? "cached" : "fresh";
  let pending = variants.get(key);
  if (!pending) {
    // Compress once per snapshot/variant, not once per user. Besides bandwidth,
    // this keeps the complete catalog below the CDN's cacheable response limit.
    pending = new Promise((resolve, reject) => gzip(catalogJson(payload), { level: 4 }, (error, body) => {
      if (error) reject(error);
      else resolve(body);
    }));
    variants.set(key, pending);
  }
  try {
    const body = await pending;
    sendJson(response, payload, 200, {
      ...CATALOG_RESPONSE_CACHE_HEADERS,
      ETag: etag,
      "Content-Encoding": "gzip",
      "Content-Length": String(body.length)
    }, body);
  } catch {
    variants.delete(key);
    sendJson(response, payload, 200, CATALOG_RESPONSE_CACHE_HEADERS, catalogJson(payload));
  }
}

async function handleCatalog(response, request) {
  const now = Date.now();
  if (catalogResponseCache && now - catalogResponseCache.ts < CATALOG_RESPONSE_TTL_MS) {
    if (typeof API_PERF_DEBUG !== "undefined" && API_PERF_DEBUG) response.setHeader("X-Origin-Cache", "HIT");
    await sendCatalogJson(response, { ...catalogResponseCache.payload, cached: true }, request);
    return;
  }

  try {
    if (!catalogResponseInflight) {
      catalogResponseInflight = buildCatalogPayload()
        .then((payload) => {
          const compact = compactCatalogPayload(payload);
          catalogResponseCache = { payload: compact, ts: Date.now() };
          return compact;
        })
        .finally(() => { catalogResponseInflight = null; });
    }
    const payload = await catalogResponseInflight;
    if (typeof API_PERF_DEBUG !== "undefined" && API_PERF_DEBUG) response.setHeader("X-Origin-Cache", "MISS");
    await sendCatalogJson(response, payload, request);
  } catch (error) {
    log("warn", "Catalog build failed", { error: error.message });
    if (catalogResponseCache) {
      // Stale beats broken: keep the homepage populated through an outage.
      if (typeof API_PERF_DEBUG !== "undefined" && API_PERF_DEBUG) response.setHeader("X-Origin-Cache", "STALE");
      await sendCatalogJson(response, { ...catalogResponseCache.payload, cached: true, stale: true }, request);
      return;
    }
    sendJson(response, { ok: false, error: "Metadata APIs unavailable" }, 502);
  }
}

function sourcePlaylistIsVod(text) {
  return /^#EXT-X-PLAYLIST-TYPE:VOD\s*$/mi.test(String(text || ""))
    || /^#EXT-X-ENDLIST\s*$/mi.test(String(text || ""));
}

function sourceFailureFor(key) {
  const cached = sourceFailureCache.get(key);
  if (!cached) return null;
  const retryAfterMs = cached.retryAt - Date.now();
  if (retryAfterMs <= 0) {
    sourceFailureCache.delete(key);
    return null;
  }
  const error = new Error(cached.message);
  error.status = cached.status;
  error.retryAfterMs = retryAfterMs;
  error.providerCooldown = true;
  return error;
}

function recordSourceFailure(key, error) {
  if (error?.providerCooldown || sourceFailureFor(key)) return;
  const status = Number(error?.status) || 502;
  if (![403, 408, 429].includes(status) && status < 500) return;
  while (sourceFailureCache.size >= SOURCE_FAILURE_CACHE_MAX) {
    sourceFailureCache.delete(sourceFailureCache.keys().next().value);
  }
  sourceFailureCache.set(key, {
    status,
    message: error?.message || "Upstream media unavailable",
    retryAt: Date.now() + Math.max(Number(error?.retryAfterMs) || 0,
      status === 403 || status === 429 ? 60000 : SOURCE_FAILURE_TTL_MS)
  });
}

const mediaRetryAfter = new Map();

async function fetchMediaWithRecovery(target, signal, read, timeoutMs = 12000) {
  const startedAt = Date.now();
  let response;
  let failure;
  try {
    response = await read(timeoutMs);
    if (![502, 503, 504].includes(response.status) || response.headers.has("retry-after")) return response;
  } catch (error) {
    if (!["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"].includes(error?.cause?.code || error?.code)) throw error;
    failure = error;
  }
  // Recover one quick gateway/connection failure before it becomes a URL
  // cooldown. Parallel segment reads share the same host retry allowance.
  const now = Date.now();
  const host = new URL(target).hostname;
  if (signal?.aborted || now - startedAt >= timeoutMs || now - startedAt > 1500 || (mediaRetryAfter.get(host) || 0) > now) {
    if (failure) throw failure;
    return response;
  }
  mediaRetryAfter.delete(host);
  if (mediaRetryAfter.size >= 200) mediaRetryAfter.delete(mediaRetryAfter.keys().next().value);
  mediaRetryAfter.set(host, now + 10000);
  if (response) void response.body?.cancel().catch(() => {});
  return read(timeoutMs - (now - startedAt));
}

function fetchPlaybackLookup(target, headers, timeoutMs) {
  return fetchMediaWithRecovery(target, undefined,
    remainingMs => fetchWithTimeout(target, { headers }, remainingMs), timeoutMs);
}

async function fetchSourcePlaylistSnapshot(target, headers) {
  const controller = new AbortController();
  const error = new Error("Upstream playlist deadline exceeded");
  error.status = 504;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(error); reject(error); }, 12000);
  });
  try {
    // Keep the deadline through body decoding, not only until headers arrive.
    return await Promise.race([deadline, (async () => {
      const upstream = await fetchMediaWithRecovery(target, controller.signal,
        () => fetch(target, { headers, signal: controller.signal }));
      return {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: Object.fromEntries(upstream.headers.entries()),
        body: await upstream.text(),
        ts: Date.now()
      };
    })()]);
  } finally {
    clearTimeout(timer);
  }
}

function sourcePlaylistIsMaster(text) {
  return /^#EXT-X-STREAM-INF:/mi.test(String(text || ""));
}

function sourcePlaylistIsReusable(text) {
  return sourcePlaylistIsVod(text) || sourcePlaylistIsMaster(text);
}

// Reuse a complete, public VOD playlist only within the origin's remaining
// lifetime. Short-lived and signed paths keep the original conservative limit.
function playlistReuseMs(snapshot, target) {
  const { headers, body } = snapshot;
  const policy = headers["cache-control"] || "";
  if (snapshot.status !== 200 || !/^#EXTM3U\s/.test(body.trimStart())
    || !sourcePlaylistIsReusable(body) || headers["set-cookie"] || headers["content-range"]
    || /(?:private|no-cache|no-store)/i.test(policy) || /html/i.test(headers["content-type"] || "")) return 0;
  const lifetime = policy.match(/(?:^|,)\s*max-age=(\d+)\b/i);
  if (!lifetime) return SOURCE_PLAYLIST_MEMORY_TTL_MS;
  const remaining = (Number(lifetime[1]) - Number(headers.age || 0)) * 1000;
  if (!(remaining > 0)) return 0;
  const reusable = /\bpublic\b/i.test(policy) && /^https:\/\//i.test(target)
    && !/[?#]/.test(target) && !/\?|^#EXT-X-(?:KEY|SESSION-KEY|STREAM-INF):/mi.test(body)
    && /#EXT-X-ENDLIST\s*$/i.test(body)
    && /^#EXTINF:/m.test(body);
  return Math.min(remaining, reusable ? 60000 : SOURCE_PLAYLIST_MEMORY_TTL_MS);
}

function sourcePlaylistResponse(snapshot) {
  return new Response(snapshot.body, {
    status: snapshot.status,
    statusText: snapshot.statusText,
    headers: { ...snapshot.headers, age: String((Number(snapshot.headers.age) || 0)
      + Math.max(0, Math.floor((Date.now() - snapshot.ts) / 1000))) }
  });
}

async function fetchCoalescedSourcePlaylist(target, headers, cacheKey) {
  const cached = sourcePlaylistCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < cached.reuseMs) {
    return sourcePlaylistResponse(cached);
  }
  if (cached) sourcePlaylistCache.delete(cacheKey);

  let pending = sourcePlaylistInflight.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      const snapshot = await fetchSourcePlaylistSnapshot(target, headers);
      snapshot.reuseMs = playlistReuseMs(snapshot, target);
      if (snapshot.reuseMs > 0) {
        while (sourcePlaylistCache.size >= SOURCE_PLAYLIST_CACHE_MAX) {
          sourcePlaylistCache.delete(sourcePlaylistCache.keys().next().value);
        }
        sourcePlaylistCache.set(cacheKey, snapshot);
      }
      return snapshot;
    })().finally(() => sourcePlaylistInflight.delete(cacheKey));
    sourcePlaylistInflight.set(cacheKey, pending);
  }
  return sourcePlaylistResponse(await pending);
}

const SOURCE_PROGRESSIVE_INITIAL_CHUNK_BYTES = 1024 * 1024;
const SOURCE_PROGRESSIVE_CHUNK_BYTES = 4 * 1024 * 1024;

function boundedProgressiveRange(value = "", isProgressiveMedia = false) {
  const range = String(value || "").trim();
  if (!isProgressiveMedia) return range;
  const openEnded = range.match(/^bytes=(\d+)-$/i);
  if (!openEnded) return range;
  const start = Number(openEnded[1]);
  if (!Number.isSafeInteger(start) || start < 0) return range;
  // Finish the first response quickly so Chrome can parse the MP4 metadata and
  // start. Once playback is established, larger chunks keep the invocation count
  // low while still rotating away from connections whose throughput decays.
  const chunkBytes = start === 0
    ? SOURCE_PROGRESSIVE_INITIAL_CHUNK_BYTES
    : SOURCE_PROGRESSIVE_CHUNK_BYTES;
  const end = Math.min(Number.MAX_SAFE_INTEGER, start + chunkBytes - 1);
  return `bytes=${start}-${end}`;
}

function streamTapeRelayMediaId(targetUrl) {
  try {
    const parsed = targetUrl instanceof URL ? targetUrl : new URL(targetUrl);
    if (parsed.hostname.toLowerCase() !== "streamtape.com" || parsed.pathname !== "/get_video") return "";
    return /^[A-Za-z0-9_-]+$/.test(parsed.searchParams.get("id") || "")
      ? parsed.searchParams.get("id")
      : "";
  } catch {
    return "";
  }
}

async function resolveStreamTapeMediaForRelay(targetUrl) {
  const original = targetUrl instanceof URL ? targetUrl.toString() : String(targetUrl || "");
  const mediaId = streamTapeRelayMediaId(targetUrl);
  if (!mediaId) return original;
  const cached = streamTapeRelayCache.get(mediaId);
  if (cached && Date.now() - cached.ts < STREAMTAPE_RELAY_CACHE_TTL_MS) return cached.url;
  if (cached) streamTapeRelayCache.delete(mediaId);

  let pending = streamTapeRelayInflight.get(mediaId);
  if (!pending) {
    pending = (async () => {
      const embedUrl = `https://streamtape.com/e/${encodeURIComponent(mediaId)}/`;
      const upstream = await fetchWithTimeout(embedUrl, {
        headers: {
          ...GENERIC_CRAWL_HEADERS,
          Referer: "https://streamtape.com/"
        }
      }, HOSTED_RUNTIME ? 5000 : 8000);
      if (!upstream.ok) throw upstreamHttpError("Streamtape embed", upstream);
      const stream = extractStreamFromEmbed(await upstream.text());
      const fresh = stream?.url ? new URL(stream.url) : null;
      if (
        !fresh
        || fresh.hostname.toLowerCase() !== "streamtape.com"
        || fresh.pathname !== "/get_video"
        || fresh.searchParams.get("id") !== mediaId
      ) {
        throw new Error("Streamtape did not return a matching media token.");
      }
      while (streamTapeRelayCache.size >= STREAMTAPE_RELAY_CACHE_MAX) {
        streamTapeRelayCache.delete(streamTapeRelayCache.keys().next().value);
      }
      const result = { url: fresh.toString(), ts: Date.now() };
      streamTapeRelayCache.set(mediaId, result);
      return result.url;
    })().finally(() => streamTapeRelayInflight.delete(mediaId));
    streamTapeRelayInflight.set(mediaId, pending);
  }
  return pending;
}

// Only inspect top-level boxes whose headers are already in the validation
// prefix. Never walk mdat or guess a tail location from the file size.
function frontMoovEnd(head, total) {
  for (let at = 0; at + 8 <= head.length;) {
    const kind = head.toString("latin1", at + 4, at + 8);
    let length = head.readUInt32BE(at);
    if (length === 1) {
      if (at + 16 > head.length || head.readUInt32BE(at + 8) !== 0) return 0;
      length = head.readUInt32BE(at + 12);
      if (length < 16) return 0;
    }
    if (length < 8 || at + length > total) return 0;
    at += length;
    if (kind === "moov") return at;
    if (!["ftyp", "free", "wide", "skip"].includes(kind)) return 0;
  }
  return 0;
}

// Validate before correcting MIME types or exposing a successful range. Buffer
// small verification reads to EOF. Larger reads stream under exact byte counting.
async function validateProgressiveResponse(upstream, range, signal, timeoutMs, trace, layout) {
  const status = upstream.status;
  const type = upstream.headers.get("content-type") || "";
  const length = upstream.headers.get("content-length");
  const cr = upstream.headers.get("content-range");
  const mark = reason => trace.push(status + ":" + reason + ":" +
    (/^\d{1,12}$/.test(length) ? length : "-") + ":" +
    (/^(HIT|MISS|BYPASS|DYNAMIC|EXPIRED)$/i.test(upstream.headers.get("cf-cache-status")) ?
      upstream.headers.get("cf-cache-status").toLowerCase() : "-"));
  if (!upstream.ok) { mark("http"); return upstream; }
  let reader;
  const reject = reason => {
    mark(reason);
    void (reader || upstream.body)?.cancel().catch(() => {});
    return new Response(null, { status: 502, headers: { "cache-control": "no-store" } });
  };
  if (/html/i.test(type)) return reject("html");
  if (type && !/^(?:(?:video|audio)\/|application\/(?:octet-stream|mp4)\b)/i.test(type)) return reject("mime");
  if (!upstream.body || !/^(identity)?$/i.test(upstream.headers.get("content-encoding") || "")) return reject("encoding");
  if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(+length) || +length < 1)) return reject("length");
  const request = range && /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (range && (!request || (!request[1] && !request[2]) ||
      request.slice(1).some(n => n && !Number.isSafeInteger(+n)))) return reject("request");
  let start = 0, size = length === null ? null : +length, representationSize = size;
  if (status === 206) {
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(cr || "");
    if (!request || !m || m.slice(1).some(n => !Number.isSafeInteger(+n))) return reject("range");
    const end = +m[2], total = +m[3];
    representationSize = total;
    start = +m[1];
    const wanted = request[1] ? +request[1] : Math.max(0, total - Number(request[2]));
    const last = request[1] && request[2] ? Math.min(+request[2], total - 1) : total - 1;
    if (start !== wanted || end !== last || end < start || end >= total) return reject("offset");
    if (size !== null && size !== end - start + 1) return reject("length");
    size = end - start + 1;
  } else if (status !== 200 || cr !== null || (request && request[1] !== "0")) {
    return reject("ignored");
  }
  reader = upstream.body.getReader();
  let bytes = 0, done = false, expired = false;
  const chunks = [];
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const timer = setTimeout(() => { expired = true; cancel(); }, timeoutMs);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const inspectAll = size !== null && size <= 131072;
    while (!signal.aborted && !expired && (inspectAll || bytes < 64)) {
      const part = await reader.read();
      if (part.done) { done = true; break; }
      bytes += part.value.byteLength;
      if (size !== null && bytes > size) return reject("overflow");
      chunks.push(part.value);
    }
    if (signal.aborted) throw signal.reason;
    if (expired || !bytes || (done && size !== null && bytes !== size)) return reject("short");
    const head = Buffer.concat(chunks, Math.min(bytes, 128));
    const prefix = head.toString("latin1");
    if (/^(?:\xef\xbb\xbf)?\s*(?:<(?:!--|!doctype|\?xml|[a-z][\w-]*(?:\s|\/?>))|#EXTM3U|\{\s*"|\[\s*\{)/i.test(prefix)) return reject("markup");
    if (!start && (bytes >= 8 || status === 200) &&
      !/^(ftyp|moov|mdat|free|wide|skip|styp|moof)$/.test(prefix.slice(4, 8))) return reject("signature");
    if (!start && bytes >= 8) {
      const boxSize = head.readUInt32BE(0);
      const limit = representationSize ?? (done ? bytes : null);
      if ((boxSize > 1 && boxSize < 8) || (limit !== null && (boxSize > limit || (boxSize === 1 && limit < 16)))) {
        return reject("box");
      }
    }
    if (status === 200 && done && bytes < 12) return reject("short");
    if (layout && status === 206 && !start) layout.moovEnd = frontMoovEnd(head, representationSize);
    mark("media");
  } catch (error) {
    if (signal.aborted) throw error;
    return reject("broken");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
  if (done) return new Response(Buffer.concat(chunks, bytes), upstream);
  return new Response(new ReadableStream({
    start(controller) { for (const chunk of chunks) controller.enqueue(chunk); chunks.length = 0; },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) {
        if (size !== null && bytes !== size) return controller.error(new Error("Truncated media range"));
        return controller.close();
      }
      bytes += next.value.byteLength;
      if (size !== null && bytes > size) {
        cancel();
        return controller.error(new Error("Oversized media range"));
      }
      controller.enqueue(next.value);
    },
    cancel() { return reader.cancel(); }
  }), upstream);
}

// Recover only an unfinished suffix of the same public representation.
// A 4 MiB range at 42 kB/s takes ~100 s. Limit a second slow read by
// projected delivery time. The gateway timer covers headers only.
// Count time spent awaiting upstream reads, never time blocked on the client.
function watchArchiveRange(response, target, headers, signal, retryAfter = mediaRetryAfter, layout) {
  if (response.status !== 206 || !response.body) return response;
  const url = new URL(target);
  const tag = response.headers.get("etag");
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") || "");
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash
    || !/(^|\.)archive\.org$/i.test(url.hostname) || !/\.mp4$/i.test(url.pathname)
    || !/^"[\x21\x23-\x7e]{1,128}"$/.test(tag || "") || !match) return response;
  const start = Number(match[1]), firstEnd = Number(match[2]);
  const initial = start === 0 && firstEnd + 1 === SOURCE_PROGRESSIVE_INITIAL_CHUNK_BYTES;
  if (!start && !initial) return response;
  // One extra read at most, limited to the missing metadata. A broken
  // initial connection spends the same allowance on the combined suffix.
  const extend = initial && layout?.moovEnd > firstEnd + 1
    && layout.moovEnd <= 2 * SOURCE_PROGRESSIVE_INITIAL_CHUNK_BYTES
    && layout.moovEnd <= Number(match[3]);
  const end = extend ? layout.moovEnd - 1 : firstEnd;
  const size = end - start + 1;
  if (size <= 131072 || size > SOURCE_PROGRESSIVE_CHUNK_BYTES) return response;
  const output = { status: 206, headers: new Headers(response.headers) };
  if (extend) {
    output.headers.set("content-range", "bytes 0-" + end + "/" + match[3]);
    output.headers.set("content-length", String(size));
  }
  const local = new AbortController();
  const started = Date.now();
  let reader = response.body.getReader(), sent = 0, windowBytes = 0, waiting = 0;
  let stopped = false, switched = false, slow = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener("abort", stop);
    local.abort();
    void reader.cancel().catch(() => {});
  }
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  async function resume(planned = false) {
    const now = Date.now();
    if (stopped || switched || !sent || sent >= size || (!planned && (retryAfter.get(url.hostname) || 0) > now)) {
      throw new Error("Archive range stalled");
    }
    switched = true;
    if (!planned) {
      retryAfter.delete(url.hostname);
      if (retryAfter.size >= 200) retryAfter.delete(retryAfter.keys().next().value);
      retryAfter.set(url.hostname, now + 10000);
    }
    void reader.cancel().catch(() => {});
    const range = "bytes=" + (start + sent) + "-" + end;
    const raw = await fetchWithTimeout(target, { signal: local.signal,
      headers: { ...headers, Range: range, "If-Match": tag } }, 4000);
    if (stopped || raw.status !== 206 || raw.headers.get("etag") !== tag ||
        raw.headers.get("content-range") !== "bytes " + (start + sent) + "-" + end + "/" + match[3]) {
      void raw.body?.cancel().catch(() => {});
      throw new Error("Archive continuation mismatch");
    }
    const next = await validateProgressiveResponse(raw, range, local.signal, Math.max(1, 4000 - (Date.now() - now)), []);
    if (stopped || next.status !== 206) {
      void next.body?.cancel().catch(() => {});
      throw new Error("Invalid archive continuation");
    }
    reader = next.body.getReader();
  }
  return new Response(new ReadableStream({
    async pull(controller) {
      try {
        if (slow) { slow = false; await resume(); }
        while (!stopped) {
          const began = Date.now();
          let timer, part;
          try {
            part = await Promise.race([reader.read(), new Promise(resolve => {
              timer = setTimeout(() => resolve(null), 4000);
            })]);
          } catch (error) {
            if (error.message !== "Truncated media range" && error.cause?.code !== "UND_ERR_SOCKET") throw error;
            part = null;
          } finally { clearTimeout(timer); }
          if (stopped) break;
          if (!part) { await resume(); continue; }
          if (part.done) {
            if (extend && !switched && sent === firstEnd + 1) {
              await resume(true);
              continue;
            }
            if (sent !== size) throw new Error("Incomplete archive range");
            signal.removeEventListener("abort", stop);
            controller.close();
            return;
          }
          sent += part.value.byteLength;
          if (sent > size) throw new Error("Excess archive bytes");
          waiting += Math.max(0, Date.now() - began);
          windowBytes += part.value.byteLength;
          if (waiting >= 3000) {
            const remaining = Math.max(0, 60000 - (Date.now() - started));
            if (switched && windowBytes * remaining < (size - sent) * waiting && windowBytes * 1000 < 64 * 1024 * waiting) {
              throw new Error("Archive continuation below delivery budget");
            }
            slow = !switched && windowBytes * 1000 < 96 * 1024 * waiting && size - sent >= 131072 &&
              (retryAfter.get(url.hostname) || 0) <= Date.now();
            waiting = windowBytes = 0;
          }
          controller.enqueue(part.value);
          return;
        }
        throw new Error("Archive delivery stopped");
      } catch (error) { stop(); controller.error(error); }
    },
    cancel: stop
  }), output);
}

async function handleSourceProxy(request, url, response) {
  const target = url.searchParams.get("url");
  if (!target || !/^https?:\/\//i.test(target)) {
    sendJson(response, { ok: false, error: "Missing http(s) url" }, 400);
    return;
  }

  const relayController = new AbortController();
  const abortRelay = () => relayController.abort();
  const abortClosedRelay = () => { if (!response.writableFinished) abortRelay(); };
  const failureKey = `relay:${target}\n${url.searchParams.get("refererHost") || ""}\n${request.headers["user-agent"] || ""}`;
  request.once?.("aborted", abortRelay);
  response.once?.("close", abortClosedRelay);
  try {
    const failure = sourceFailureFor(failureKey);
    if (failure) throw failure;
    const isHeadRequest = String(request.method || "").toUpperCase() === "HEAD";
    const refererHost = String(url.searchParams.get("refererHost") || "").trim();
    const castCodecs = sanitizeCastCodecs(url.searchParams.get("castCodecs") || "");
    const targetUrl = new URL(target);
    const targetHost = targetUrl.hostname.toLowerCase();
    const isZilla = targetHost === "player.zilla-networks.com";
    const isGupload = targetHost === "gupload.xyz" || targetHost === "www.gupload.xyz";
    const isStreamTapeMedia = targetHost === "streamtape.com" && targetUrl.pathname === "/get_video";
    const isLuluMedia = isLuluStreamHost(refererHost);
    const zillaHash = isZilla
      ? targetUrl.pathname.match(/^\/(?:m3u8|segs)\/([a-f0-9]{32})(?:\/|$)/i)?.[1] || ""
      : "";
    const guploadId = isGupload
      ? targetUrl.pathname.match(/^\/data\/e\/hls\/([a-z0-9_-]+)(?:\/|$)/i)?.[1] || ""
      : "";
    const luluMediaId = isLuluMedia
      ? targetUrl.pathname.match(/\/([a-z0-9]+)_h(?:\/|$)/i)?.[1] || ""
      : "";
    // The CDN serves CMAF segments as .html. That one case is known and already
    // proven in production, so it keeps its unconditional correction.
    const isZillaDisguisedSegment = isZilla && /^\/segs\/[a-f0-9]{32}\/.+\.html$/i.test(targetUrl.pathname);
    // Other spellings in the same directory - init.mp4, *.m4s - were left to
    // whatever the CDN felt like sending. hls.js ignores Content-Type entirely and
    // a Cast receiver does not, which is exactly the browser-works/TV-hangs shape.
    // These are corrected ONLY when the origin's own type is missing or plainly
    // not media, so a type the origin got right is never overwritten and nothing
    // here has to look at the body.
    const isZillaOtherSegment = isZilla
      && /^\/segs\/[a-f0-9]{32}\/.+$/i.test(targetUrl.pathname)
      && !/\.(m3u8|html)$/i.test(targetUrl.pathname);
    const isGuploadSegment = isGupload && /^\/data\/e\/hls\/[a-z0-9_-]+\/[^/]+\.jpg$/i.test(targetUrl.pathname);
    const isCloudwindowVodSegment = /(?:^|\.)cloudwindow-route\.com$/i.test(targetHost)
      && /\.(?:ts|m4s|mp4|aac)$/i.test(targetUrl.pathname);
    const isAnimeAv1VodSegment = refererHost.toLowerCase() === "animeav1.uns.bio"
      && /\/seg-[^/]+\.woff2$/i.test(targetUrl.pathname);
    const isReusableResolverVodSegment = /(?:vidhide|streamwish|sfastwish|playerwish|wishfast)/i.test(refererHost)
      && /\/hls2\/.*\/seg-[^/]+\.(?:ts|m4s|mp4|aac)$/i.test(targetUrl.pathname);
    const isDirectMp4 = /\.(?:mp4|m4v)$/i.test(targetUrl.pathname);
    const isProgressiveMedia = isDirectMp4
      || isStreamTapeMedia
      || /(?:mp4upload|yourupload|youupload)/i.test(`${targetHost} ${refererHost}`);
    const headers = {
      "User-Agent": String(request.headers["user-agent"] || UNDERHENTAI_HEADERS["User-Agent"])
    };
    if (isZilla) {
      headers["User-Agent"] = UNDERHENTAI_HEADERS["User-Agent"];
      headers.Accept = "*/*";
      headers.Referer = zillaHash
        ? `https://player.zilla-networks.com/play/${zillaHash}`
        : "https://player.zilla-networks.com/";
      headers.Origin = "https://player.zilla-networks.com";
      headers["Sec-Fetch-Dest"] = "empty";
      headers["Sec-Fetch-Mode"] = "cors";
      headers["Sec-Fetch-Site"] = "same-origin";
    } else if (isGupload) {
      headers["User-Agent"] = UNDERHENTAI_HEADERS["User-Agent"];
      headers.Accept = "*/*";
      headers.Referer = guploadId
        ? `https://gupload.xyz/data/e/${guploadId}`
        : "https://gupload.xyz/";
      headers.Origin = "https://gupload.xyz";
      headers["Sec-Fetch-Dest"] = "empty";
      headers["Sec-Fetch-Mode"] = "cors";
      headers["Sec-Fetch-Site"] = "same-origin";
    } else if (isLuluMedia) {
      headers["User-Agent"] = UNDERHENTAI_HEADERS["User-Agent"];
      headers.Accept = "*/*";
      headers.Referer = luluMediaId
        ? `https://${refererHost}/e/${luluMediaId}`
        : `https://${refererHost}/`;
      headers.Origin = `https://${refererHost}`;
      headers["Sec-Fetch-Dest"] = "empty";
      headers["Sec-Fetch-Mode"] = "cors";
      headers["Sec-Fetch-Site"] = "cross-site";
    } else if (/(?:^|\.)krakencloud\.net$/i.test(targetHost)) {
      headers["User-Agent"] = UNDERHENTAI_HEADERS["User-Agent"];
      headers.Referer = "https://krakenfiles.com/";
      headers.Origin = "https://krakenfiles.com";
    } else if (refererHost) {
      headers.Referer = `https://${refererHost}/`;
      headers.Origin = `https://${refererHost}`;
    }
    if (request.headers.range) {
      // Chrome normally asks for bytes=N-, which turns a progressive movie into
      // one very long serverless response. Some hosts deliver the first few MB
      // quickly and then let that connection decay until playback drains its
      // buffer. End each response on a useful boundary; the media element follows
      // Content-Range with the next request and keeps several short transfers
      // moving instead of depending on one fragile connection for 25 minutes.
      headers.Range = boundedProgressiveRange(request.headers.range, isProgressiveMedia);
    }
    else if (isHeadRequest) headers.Range = "bytes=0-0";
    // AnimeAV1's fragment CDN intermittently leaves an ordinary GET waiting
    // until the relay timeout, while the same complete fragment responds
    // immediately to an open range. Each URL is one finite HLS fragment, so an
    // open range still returns the whole fragment and remains valid for hls.js.
    else if (isAnimeAv1VodSegment) headers.Range = "bytes=0-";
    let relayTarget = target;
    if (isStreamTapeMedia) {
      try {
        // Streamtape signs get_video for the resolver's public IP. Resolve the
        // compact embed again inside this same Function invocation so the media
        // range cannot inherit a token from a different Vercel worker.
        relayTarget = await resolveStreamTapeMediaForRelay(targetUrl);
      } catch (error) {
        // The signed URL supplied by /api/resolve can still be valid on this
        // worker, so preserve it as the bounded fallback instead of failing here.
        log("warn", "Streamtape relay token refresh failed", {
          providerHost: targetHost,
          error: error?.name === "AbortError" ? "upstream timeout" : error.message
        });
      }
    }
    const targetLooksLikePlaylist = (isZilla && /^\/m3u8\/[^/]+/i.test(targetUrl.pathname))
      || /\.m3u8$/i.test(targetUrl.pathname);
    const canCoalescePlaylist = String(request.method || "GET").toUpperCase() === "GET"
      && !request.headers.range
      && targetLooksLikePlaylist;
    const playlistCacheKey = canCoalescePlaylist
      ? `${target}\n${headers.Referer || ""}\n${headers["User-Agent"] || ""}`
      : "";
    const progressive = !isHeadRequest && !targetLooksLikePlaylist && !isZillaOtherSegment
      && !isZillaDisguisedSegment && !isGuploadSegment && !isAnimeAv1VodSegment
      && !isCloudwindowVodSegment && !isReusableResolverVodSegment
      && (isProgressiveMedia || (/^bytes=(?:0-131071|1048576-1179647|\d+-)$/i.test(request.headers.range || "")
        && !/\.(?:ts|m4s|aac|webm|woff2|vtt)$/i.test(targetUrl.pathname)));
    const trace = [];
    const upstream = canCoalescePlaylist
      ? await fetchCoalescedSourcePlaylist(target, headers, playlistCacheKey)
      : await fetchMediaWithRecovery(relayTarget, relayController.signal,
        async remainingMs => {
          const begin = Date.now();
          const result = await fetchWithTimeout(relayTarget, { headers, signal: relayController.signal }, remainingMs);
          if (!progressive) return result;
          const layout = {};
          const validated = await validateProgressiveResponse(result, headers.Range, relayController.signal,
            Math.max(1, remainingMs - (Date.now() - begin)), trace, layout);
          return /^bytes=\d+-$/i.test(request.headers.range || "")
            ? watchArchiveRange(validated, relayTarget, headers, relayController.signal, mediaRetryAfter, layout)
            : validated;
        });
    if (!upstream.ok) {
      recordSourceFailure(failureKey, upstreamHttpError("Media", upstream));
      log("warn", "Source relay upstream rejected request", {
        providerHost: targetHost,
        method: String(request.method || "GET").toUpperCase(),
        upstreamStatus: upstream.status,
        ranged: Boolean(headers.Range)
      });
    } else {
      sourceFailureCache.delete(failureKey);
    }
    const upstreamType = upstream.headers.get("content-type") || "";
    // "Useless" means the origin told us nothing a player can act on. A real
    // video/*, audio/*, text/vtt or HLS type is always passed through untouched.
    const upstreamTypeIsUseless = !upstreamType
      || /^text\/(html|plain)\b/i.test(upstreamType)
      || /^application\/octet-stream\b/i.test(upstreamType);
    const contentType = isZillaDisguisedSegment
      ? "video/mp4"
      : isGuploadSegment
        ? "video/mp2t"
        : (isDirectMp4 && upstreamTypeIsUseless)
          ? "video/mp4"
        : (isZillaOtherSegment && upstreamTypeIsUseless)
          ? "video/mp4"
          : upstreamType || "application/json; charset=utf-8";
    const isPlaylist = /mpegurl|m3u8/i.test(contentType) || /\.m3u8(\?|#|$)/i.test(target);
    const responseHeaders = {
      ...SECURITY_HEADERS,
      ...mediaCorsHeaders(),
      "Content-Type": contentType,
      "Cache-Control": "no-store, max-age=0"
    };
    if (trace.length) {
      responseHeaders["X-Zenkai-Media"] = trace.join(",");
      const id = request.headers["x-zenkai-media-id"];
      if (/^[a-f0-9-]{36}$/i.test(id || "")) responseHeaders["X-Zenkai-Media-Id"] = id;
    }
    ["accept-ranges", "content-length", "content-range", "etag", "last-modified", "retry-after"].forEach((name) => {
      const value = upstream.headers.get(name);
      if (value) responseHeaders[name] = value;
    });
    if (upstream.ok && (isStreamTapeMedia || upstream.status === 206 || upstream.headers.get("content-range"))) {
      responseHeaders["accept-ranges"] = "bytes";
    }
    if (isHeadRequest) {
      // Cast receivers commonly probe a media URL with HEAD before loading it.
      // Some video hosts do not implement HEAD, so use a one-byte GET upstream,
      // recover the full length from Content-Range, and never drain the movie.
      const totalLength = upstream.headers.get("content-range")?.match(/\/(\d+)\s*$/)?.[1] || "";
      delete responseHeaders["content-range"];
      if (totalLength) responseHeaders["content-length"] = totalLength;
      response.writeHead(upstream.ok ? 200 : upstream.status, responseHeaders);
      try { await upstream.body?.cancel?.(); } catch (error) { /* body may already be closed */ }
      response.end();
      return;
    }
    if (isPlaylist) {
      let playlist = rewriteM3u8Playlist(await upstream.text(), target, refererHost);
      const playlistIsVod = sourcePlaylistIsVod(playlist);
      const playlistIsMaster = sourcePlaylistIsMaster(playlist);
      // Google Cast defaults HLS without a master CODECS declaration to H.264.
      // AnimeAV1 exposes an AV1 media playlist directly, so a Cast-only request
      // gets a tiny one-variant master that identifies the real decoder. Normal
      // browser playback keeps receiving the provider's rewritten media list.
      if (castCodecs && !/^#EXT-X-STREAM-INF:/mi.test(playlist) && /^#EXTINF:/mi.test(playlist)) {
        const child = new URLSearchParams(url.searchParams);
        child.delete("castCodecs");
        playlist = [
          "#EXTM3U",
          "#EXT-X-VERSION:7",
          `#EXT-X-STREAM-INF:BANDWIDTH=5000000,CODECS="${castCodecs}"`,
          `${url.pathname}?${child.toString()}`,
          ""
        ].join("\n");
      }
      // Rewriting segment URIs makes the playlist larger than the upstream file.
      // Passing through the old length truncates it before its final segment.
      delete responseHeaders["content-length"];
      delete responseHeaders["content-range"];
      if (upstream.ok && playlistIsVod) {
        // Codec detection in the sender and playback on the TV request the same
        // VOD playlist. A short shared cache lets the first request warm the
        // second without risking stale live manifests.
        responseHeaders["Cache-Control"] = "public, max-age=60, s-maxage=900, stale-while-revalidate=3600, stale-if-error=21600";
      } else if (upstream.ok && playlistIsMaster) {
        // The player immediately repeats the master request already made by its
        // health check. Reuse it briefly, well inside signed-source lifetimes.
        responseHeaders["Cache-Control"] = "public, max-age=30, s-maxage=300, stale-while-revalidate=600, stale-if-error=1800";
      }
      const upstreamPolicy = upstream.headers.get("cache-control") || "";
      if (/private|no-cache|no-store/i.test(upstreamPolicy) || upstream.headers.has("set-cookie")) {
        responseHeaders["Cache-Control"] = "private, no-store";
      } else if (upstream.ok && upstream.headers.has("age")) {
        responseHeaders.Age = upstream.headers.get("age");
      }
      responseHeaders["Content-Length"] = String(Buffer.byteLength(playlist));
      response.writeHead(upstream.status, responseHeaders);
      response.end(playlist);
      return;
    }
    if (upstream.ok && !request.headers.range
      && (isZillaDisguisedSegment || isZillaOtherSegment || isGuploadSegment)) {
      // These URLs identify immutable VOD fragments. The Cast sender probes the
      // init fragment before the receiver asks for it, so caching here removes a
      // duplicate serverless hop and gives every following viewer a CDN hit.
      responseHeaders["Cache-Control"] = "public, max-age=86400, s-maxage=604800, stale-while-revalidate=2592000, immutable";
    }
    if (upstream.ok && !request.headers.range && isCloudwindowVodSegment) {
      // VOE uses signed URLs for immutable VOD fragments. Keep the browser TTL
      // short, but let Vercel share a hot fragment for 30 minutes so popular
      // episodes and immediate retries do not relay identical bytes repeatedly.
      responseHeaders["Cache-Control"] = "public, max-age=300, stale-while-revalidate=60";
      responseHeaders["Vercel-CDN-Cache-Control"] = "public, s-maxage=1800, stale-while-revalidate=3600";
    }
    if (upstream.ok && !request.headers.range && isReusableResolverVodSegment) {
      // Verification consumes the same immutable VOD fragments that hls.js asks
      // for moments later. A short cache lets the player reuse those proven
      // bytes, avoids a duplicate Function relay, and remains well inside the
      // signed playlist lifetime.
      responseHeaders["Cache-Control"] = "public, max-age=60, stale-while-revalidate=60";
      responseHeaders["Vercel-CDN-Cache-Control"] = "public, s-maxage=900, stale-while-revalidate=1800";
    }
    response.writeHead(upstream.status, responseHeaders);
    if (!upstream.body) {
      response.end();
      return;
    }
    const mediaStream = Readable.fromWeb(upstream.body);
    const noteStreamFailure = error => {
      if (!relayController.signal.aborted && !request.aborted) recordSourceFailure(failureKey, error);
    };
    mediaStream.once("error", noteStreamFailure);
    try {
      await pipeline(mediaStream, response, { signal: relayController.signal });
    } finally {
      mediaStream.removeListener("error", noteStreamFailure);
    }
  } catch (error) {
    if (relayController.signal.aborted || request.aborted || response.destroyed) return;
    recordSourceFailure(failureKey, error);
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    let providerHost = "invalid-url";
    try { providerHost = new URL(target).hostname; } catch { /* validated above */ }
    if (!error.providerCooldown) log("warn", "Source relay failed", {
      providerHost,
      method: String(request.method || "GET").toUpperCase(),
      error: error?.name === "AbortError" ? "upstream timeout" : error.message
    });
    const retryAfterMs = sourceFailureFor(failureKey)?.retryAfterMs || 0;
    sendJson(response, { ok: false, unavailable: true, error: "Local source unavailable", retryAfterMs }, 502,
      { ...SOURCE_REFRESH_CACHE_HEADERS, ...(retryAfterMs ? { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) } : {}) });
  } finally {
    request.removeListener?.("aborted", abortRelay);
    response.removeListener?.("close", abortClosedRelay);
  }
}

function catalogDescriptionPreview(value) {
  const description = String(value || "");
  if (description.length <= 320) return description;
  const cutoff = description.slice(0, 320);
  const lastSpace = cutoff.lastIndexOf(" ");
  return `${(lastSpace > 160 ? cutoff.slice(0, lastSpace) : cutoff).trimEnd()}…`;
}

function compactCatalogPayload(payload) {
  const items = payload.items || [];
  const aniListRows = new Set(items.map((item) => String(item.anilistId || "")).filter(Boolean));
  const malRows = new Set(items.map((item) => String(item.malId || "")).filter(Boolean));
  // Every member of a franchise repeats the whole chain, synopses included: a
  // quarter of the response. A season with its own row can fetch its full text
  // from there; one that exists only in a chain cannot, so it keeps it.
  const compactChainEntry = (entry) => {
    const description = String(entry?.description || "");
    if (description.length <= 320) return entry;
    if (!aniListRows.has(String(entry.anilistId || "")) && !malRows.has(String(entry.malId || ""))) return entry;
    return { ...entry, description: catalogDescriptionPreview(description) };
  };
  return {
    ...payload,
    items: items.map((item) => {
      // The client normalizer never reads scrape timestamps; omit 4,000+
      // repeated values from the shared catalog response.
      const { lastScrapedAt, ...publicItem } = item;
      if (Array.isArray(item.franchiseSeasons)) publicItem.franchiseSeasons = item.franchiseSeasons.map(compactChainEntry);
      if (String(item.description || "").length > 320) publicItem.description = catalogDescriptionPreview(item.description);
      return publicItem;
    })
  };
}

function findArtworkDescription(artwork, id, anilistId = "", malId = "") {
  let description = String(artwork?.[id]?.meta?.description || "");
  if (!anilistId && !malId) return cleanDescription(description);
  for (const entry of Object.values(artwork || {})) {
    if (!entry?.meta?.description) continue;
    const sameAnime = anilistId && String(entry.anilistId || "") === anilistId;
    const sameMal = malId && String(entry.malId || entry.meta.malId || "") === malId;
    if ((sameAnime || sameMal) && entry.meta.description.length > description.length) {
      description = entry.meta.description;
    }
  }
  return cleanDescription(description);
}

function handleDescription(url, response) {
  const id = String(url.searchParams.get("id") || "");
  if (!/^animeav1-[a-z0-9-]{1,180}$/.test(id)) {
    sendJson(response, { ok: false, error: "Invalid anime id" }, 400);
    return;
  }
  const anilistId = /^\d+$/.test(url.searchParams.get("anilistId") || "") ? url.searchParams.get("anilistId") : "";
  const malId = /^\d+$/.test(url.searchParams.get("malId") || "") ? url.searchParams.get("malId") : "";
  const description = findArtworkDescription(readArtworkMap(), id, anilistId, malId);
  sendJson(response, { ok: true, description }, 200, {
    "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400"
  });
}

function rewriteM3u8Playlist(text, baseUrl, refererHost = "") {
  const source = String(text || "");
  const lines = source.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      return line.replace(/URI="([^"]+)"/g, (match, uri) => {
        if (/^data:|^blob:/i.test(uri)) return match;
        const absolute = new URL(uri, baseUrl).toString();
        return `URI="${sourceProxyPath(absolute, refererHost)}"`;
      });
    }
    if (/^data:|^blob:/i.test(trimmed)) return line;
    return sourceProxyPath(new URL(trimmed, baseUrl).toString(), refererHost);
  });

  // Some VOD providers omit ENDLIST even though they declare the playlist VOD.
  // hls.js then reports duration as Infinity and disallows normal seeking.
  if (/^#EXT-X-PLAYLIST-TYPE:VOD\s*$/mi.test(source)
    && /^#EXTINF:/mi.test(source)
    && !/^#EXT-X-ENDLIST\s*$/mi.test(source)) {
    lines.push("#EXT-X-ENDLIST");
  }
  return lines.join("\n");
}

function sourceProxyPath(target, refererHost = "") {
  const proxy = new URLSearchParams({ url: target });
  if (refererHost) proxy.set("refererHost", refererHost);
  return `/api/source?${proxy.toString()}`;
}

async function handleTranslate(request, response) {
  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      ...SECURITY_HEADERS,
      ...corsHeaders()
    });
    response.end();
    return;
  }

  if (request.method !== "POST") {
    sendJson(response, { ok: false, error: "Use POST with { text, to, from }." }, 405);
    return;
  }

  try {
    const body = await readJsonBody(request);
    const descriptionMode = body.mode === "description";
    const text = String(body.text || "").trim();
    const to = String(body.to || "es").slice(0, 8);
    const from = String(body.from || "auto").slice(0, 8);
    if (!text) {
      sendJson(response, { ok: true, translatedText: "" });
      return;
    }
    if (descriptionMode && text.length > 6000) {
      sendJson(response, { ok: false, error: "Description is too long." }, 400);
      return;
    }

    if (!descriptionMode) {
      const cacheKey = `${from}:${to}:${text}`;
      if (translationCache.has(cacheKey)) {
        sendJson(response, { ok: true, translatedText: translationCache.get(cacheKey), cached: true });
        return;
      }
      const endpoint = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 480))}&langpair=${encodeURIComponent(`${from}|${to}`)}`;
      const upstream = await fetchWithRetry(endpoint, { headers: { Accept: "application/json" } }, 1);
      if (!upstream.ok) throw new Error(`Translation HTTP ${upstream.status}`);
      const payload = await upstream.json();
      const translatedText = cleanTranslationText(payload?.responseData?.translatedText || text);
      translationCache.set(cacheKey, translatedText);
      if (translationCache.size > 1200) translationCache.delete(translationCache.keys().next().value);
      sendJson(response, { ok: true, translatedText, provider: "MyMemory" });
      return;
    }

    const cacheKey = `description:${from}:${to}:${text}`;
    if (translationCache.has(cacheKey)) {
      sendJson(response, { ok: true, translatedText: translationCache.get(cacheKey), cached: true });
      return;
    }

    const translatedText = await coalesceInflight(translationInflight, cacheKey, async () => {
      const chunks = splitDescriptionForTranslation(text);
      const translated = new Array(chunks.length);
      let next = 0;
      const worker = async () => {
        while (next < chunks.length) {
          const index = next++;
          const endpoint = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunks[index])}&langpair=${encodeURIComponent(`${from}|${to}`)}`;
          const upstream = await fetchWithTimeout(endpoint, { headers: { Accept: "application/json" } }, 5000);
          if (!upstream.ok) throw new Error(`Translation HTTP ${upstream.status}`);
          const payload = await upstream.json();
          if (Number(payload?.responseStatus || 200) >= 400 || !payload?.responseData?.translatedText) {
            throw new Error("Translation provider returned no text");
          }
          translated[index] = cleanTranslationText(payload.responseData.translatedText);
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, () => worker()));
      const result = translated.join(" ").trim();
      translationCache.set(cacheKey, result);
      if (translationCache.size > 1200) translationCache.delete(translationCache.keys().next().value);
      return result;
    });
    sendJson(response, { ok: true, translatedText, provider: "MyMemory" });
  } catch (error) {
    sendJson(response, {
      ok: false,
      error: "Translation is unavailable right now.",
      translatedText: ""
    }, 502);
  }
}

async function handleTioAnimeCatalog(response) {
  let tioanime;
  try {
    tioanime = require("tioanime");
  } catch (error) {
    sendJson(response, {
      ok: false,
      error: "TioAnime addon is not installed on this local server.",
      install: "npm install tioanime",
      note: "ZenkaiTV uses this addon for catalog and episode metadata only. Playback still needs your own local/legal video URLs."
    }, 501);
    return;
  }

  try {
    const latest = await tioanime.latestAnimeDetail();
    const items = await Promise.all((latest || []).slice(0, TIOANIME_CATALOG_LIMIT).map(async (anime, index) => {
      const episodes = Array.isArray(anime.episodes) && anime.episodes.length
        ? anime.episodes
        : await tioanime.getAnimeEpisodes(anime.id).catch(() => []);
      return normalizeTioAnimeShow(anime, episodes, index);
    }));

    sendJson(response, {
      ok: true,
      source: "TioAnime Metadata Addon",
      count: items.length,
      items: items.filter(Boolean)
    });
  } catch (error) {
    sendJson(response, { ok: false, error: "TioAnime addon could not load catalog metadata" }, 502);
  }
}

async function handleTioAnimeSlugs(url, response) {
  const force = url.searchParams.get("force") === "1";
  const requestedPages = url.searchParams.has("pages")
    ? Number(url.searchParams.get("pages"))
    : TIOANIME_SLUG_MAX_PAGES;
  const pages = Math.max(0, Math.min(TIOANIME_SLUG_MAX_PAGES, Number.isFinite(requestedPages) ? requestedPages : TIOANIME_SLUG_MAX_PAGES));
  try {
    const payload = await getTioAnimeSlugCatalog({ force, pages });
    sendJson(response, payload);
  } catch (error) {
    sendJson(response, {
      ok: false,
      error: "TioAnime slug catalog is unavailable right now.",
      detail: error.message
    }, 502);
  }
}

async function getTioAnimeSlugCatalog({ force = false, pages = TIOANIME_SLUG_MAX_PAGES } = {}) {
  if (!force && tioAnimeSlugCatalogMemory?.ok && Date.now() - tioAnimeSlugCatalogMemoryAt < TIOANIME_SLUG_CACHE_TTL_MS) {
    return { ...tioAnimeSlugCatalogMemory, cached: true, memory: true };
  }
  if (!force && tioAnimeSlugCatalogPromise) {
    return tioAnimeSlugCatalogPromise;
  }
  tioAnimeSlugCatalogPromise = buildTioAnimeSlugCatalog({ force, pages })
    .finally(() => {
      tioAnimeSlugCatalogPromise = null;
    });
  return tioAnimeSlugCatalogPromise;
}

async function buildTioAnimeSlugCatalog({ force = false, pages = TIOANIME_SLUG_MAX_PAGES } = {}) {
  const cacheKey = "tioanime-slug-catalog";
  const cached = !force ? readPersistentCache(cacheKey, TIOANIME_SLUG_CACHE_TTL_MS) : null;
  if (cached?.payload?.ok && cached.payload.items?.length) {
    tioAnimeSlugCatalogMemory = { ...cached.payload, cached: true };
    tioAnimeSlugCatalogMemoryAt = Date.now();
    return { ...tioAnimeSlugCatalogMemory };
  }

  const bySlug = new Map();
  const byTitle = {};
  const addItem = (item, source = "directory") => {
    const slug = String(item?.slug || "").trim();
    const title = cleanTioAnimeDirectoryTitle(item?.title || "");
    if (!slug || !title) return false;
    if (!bySlug.has(slug)) {
      bySlug.set(slug, {
        slug,
        title,
        siteUrl: `${TIOANIME_BASE}/anime/${slug}`,
        source
      });
    }
    tioAnimeSlugTitleKeys(title, slug).forEach((key) => {
      if (key && !byTitle[key]) byTitle[key] = slug;
    });
    return true;
  };

  readBundledTioAnimeSlugSnapshot().forEach((item) => addItem(item, "bundled-snapshot"));
  readTioAnimeSlugsFromScrapedMetadata().forEach((item) => addItem(item, "scraped-metadata"));

  if (!force && bySlug.size) {
    const payload = buildTioAnimeSlugPayload(bySlug, byTitle, {
      source: "TioAnime Directory Snapshot",
      pagesChecked: 0,
      cached: false,
      bundled: true
    });
    tioAnimeSlugCatalogMemory = payload;
    tioAnimeSlugCatalogMemoryAt = Date.now();
    return payload;
  }

  const effectivePages = HOSTED_RUNTIME
    ? Math.max(0, Math.min(pages, TIOANIME_HOSTED_SLUG_MAX_PAGES))
    : Math.max(0, Math.min(pages, TIOANIME_SLUG_MAX_PAGES));

  for (let page = 1; page <= effectivePages; page += 1) {
    const pageUrl = page === 1 ? `${TIOANIME_BASE}/directorio` : `${TIOANIME_BASE}/directorio?p=${page}`;
    const upstream = await fetchWithTimeout(pageUrl, {
      headers: TIOANIME_HEADERS
    }, 12000);
    if (!upstream.ok) break;
    const html = await upstream.text();
    const parsed = parseTioAnimeDirectoryHtml(html);
    let added = 0;
    parsed.forEach((item) => {
      if (addItem(item, "directory")) added += 1;
    });
    if (!parsed.length || (page > 1 && added === 0)) break;
    await wait(100);
  }

  try {
    const airingResponse = await fetchWithTimeout(`${TIOANIME_BASE}/emision`, {
      headers: TIOANIME_HEADERS
    }, 12000);
    if (airingResponse.ok) {
      parseTioAnimeDirectoryHtml(await airingResponse.text()).forEach((item) => addItem(item, "airing"));
    }
  } catch (error) {
    log("warn", `TioAnime airing slug pass failed: ${error.message}`);
  }

  const payload = buildTioAnimeSlugPayload(bySlug, byTitle, {
    source: "TioAnime Directory",
    pagesChecked: effectivePages,
    cached: false,
    bundled: bySlug.size > 0
  });
  writePersistentCache(cacheKey, { payload });
  tioAnimeSlugCatalogMemory = payload;
  tioAnimeSlugCatalogMemoryAt = Date.now();
  return payload;
}

function buildTioAnimeSlugPayload(bySlug, byTitle, meta = {}) {
  const items = [...bySlug.values()].sort((a, b) => a.title.localeCompare(b.title));
  return {
    ok: true,
    source: meta.source || "TioAnime Directory",
    count: items.length,
    pagesChecked: meta.pagesChecked || 0,
    cached: Boolean(meta.cached),
    bundled: Boolean(meta.bundled),
    items,
    byTitle
  };
}

function parseTioAnimeDirectoryHtml(html = "") {
  const items = [];
  const seen = new Set();
  const linkRegex = /<a\b([^>]*?)href=["'](?:https?:\/\/(?:www\.)?tioanime\.com)?\/anime\/([^"'#?]+)[^"']*["']([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRegex.exec(html))) {
    const slug = decodeURIComponent(String(match[2] || "").trim());
    if (!slug || seen.has(slug)) continue;
    const tagAttrs = `${match[1] || ""} ${match[3] || ""}`;
    const inner = match[4] || "";
    const title = cleanTioAnimeDirectoryTitle(
      extractClassText(inner, "title")
      || extractHtmlAttribute(tagAttrs, "title")
      || extractHtmlAttribute(inner, "title")
      || extractHtmlAttribute(inner, "alt")
      || stripHtml(inner)
    );
    if (!title) continue;
    seen.add(slug);
    items.push({ slug, title });
  }
  return items;
}

function extractHtmlAttribute(html = "", attr = "title") {
  const match = String(html).match(new RegExp(`\\b${attr}=["']([^"']+)["']`, "i"));
  return match ? decodeHtmlEntities(match[1]) : "";
}

function extractClassText(html = "", className = "title") {
  const match = String(html).match(new RegExp(`<[^>]+class=["'][^"']*\\b${className}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/[^>]+>`, "i"));
  return match ? stripHtml(match[1]) : "";
}

function stripHtml(html = "") {
  return decodeHtmlEntities(String(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
}

function cleanTioAnimeDirectoryTitle(value = "") {
  return decodeHtmlEntities(value)
    .replace(/\s+/g, " ")
    .replace(/\bAnime\b$/i, "")
    .trim();
}

function decodeHtmlEntities(value = "") {
  return String(value)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&ntilde;/gi, "├▒")
    .replace(/&Ntilde;/g, "├æ")
    .replace(/&aacute;/gi, "├í")
    .replace(/&eacute;/gi, "├⌐")
    .replace(/&iacute;/gi, "├¡")
    .replace(/&oacute;/gi, "├│")
    .replace(/&uacute;/gi, "├║")
    .replace(/&nbsp;/g, " ");
}

function tioAnimeSlugTitleKeys(title, slug = "") {
  const keys = new Set();
  [
    title,
    stripSeasonWordsForSlugLookup(title),
    slug.replace(/-/g, " "),
    ...seasonTitleVariants(title),
    ...seasonTitleVariants(slug.replace(/-/g, " "))
  ].filter(Boolean).forEach((value) => {
    const normalized = normalizeTitle(value);
    if (normalized) keys.add(normalized);
  });
  return [...keys];
}

function seasonTitleVariants(title = "") {
  const text = String(title || "").trim();
  if (!text) return [];
  const variants = new Set();
  const add = (value) => {
    const clean = String(value || "").replace(/\s+/g, " ").trim();
    if (clean) variants.add(clean);
  };
  add(text);
  const seasonMatch = text.match(/\bseason\s*(\d+)\b/i) || text.match(/\b(\d+)(?:st|nd|rd|th)\s*season\b/i);
  const partMatch = text.match(/\bpart\s*(\d+)\b/i);
  const base = stripSeasonWordsForSlugLookup(text);
  if (seasonMatch && base) {
    const num = Number(seasonMatch[1]);
    const ordinal = ordinalSeason(num);
    add(`${base} ${num}`);
    add(`${base} season ${num}`);
    add(`${base} ${ordinal} season`);
    add(`${base} ${ordinal}`);
  }
  if (partMatch && base) {
    const num = Number(partMatch[1]);
    add(`${base} part ${num}`);
    add(`${base} ${num}`);
  }
  return [...variants];
}

function ordinalSeason(value) {
  const num = Number(value) || 0;
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  const suffix = num % 10 === 1 ? "st" : num % 10 === 2 ? "nd" : num % 10 === 3 ? "rd" : "th";
  return `${num}${suffix}`;
}

function stripSeasonWordsForSlugLookup(title = "") {
  return String(title)
    .replace(/\bseason\s*\d+\b/ig, " ")
    .replace(/\b\d+(st|nd|rd|th)\s*season\b/ig, " ")
    .replace(/\bpart\s*\d+\b/ig, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function explicitSourceInstallmentIdentity(title = "") {
  const text = String(title || "");
  const seasonMatch = text.match(/\bseason\s*(\d+)\b/i) || text.match(/\b(\d+)(?:st|nd|rd|th)\s*season\b/i);
  if (seasonMatch && Number(seasonMatch[1]) > 1) return `season:${Number(seasonMatch[1])}`;
  const partMatch = text.match(/\bpart\s*(\d+)\b/i);
  if (partMatch && Number(partMatch[1]) > 1) return `part:${Number(partMatch[1])}`;
  return "";
}

function seasonSafeSourceTitleCandidates(titles = []) {
  const raw = titles.filter(Boolean).map((title) => String(title).trim()).filter(Boolean);
  const expectedInstallment = raw.map(explicitSourceInstallmentIdentity).find(Boolean) || "";
  const expanded = [];
  raw.forEach((title) => {
    const installment = explicitSourceInstallmentIdentity(title);
    if (expectedInstallment && installment !== expectedInstallment) return;
    expanded.push(title);
    if (!expectedInstallment) expanded.push(stripSeasonWordsForSlugLookup(title));
    seasonTitleVariants(title).forEach((variant) => expanded.push(variant));
  });
  return [...new Set(expanded.filter(Boolean))];
}

function readBundledTioAnimeSlugSnapshot() {
  try {
    if (!fs.existsSync(TIOANIME_SLUG_SNAPSHOT_FILE)) return [];
    const snapshot = JSON.parse(fs.readFileSync(TIOANIME_SLUG_SNAPSHOT_FILE, "utf8"));
    const items = Array.isArray(snapshot.items)
      ? snapshot.items
      : Array.isArray(snapshot.payload?.items)
        ? snapshot.payload.items
        : [];
    return items
      .map((item) => ({
        slug: item.slug || "",
        title: item.title || item.name || item.romajiTitle || ""
      }))
      .filter((item) => item.slug && item.title);
  } catch (error) {
    log("warn", `Bundled TioAnime slug snapshot could not be read: ${error.message}`);
    return [];
  }
}

function readTioAnimeSlugsFromScrapedMetadata() {
  const filePath = path.join(root, "scraper", "anime_metadata.json");
  try {
    const catalog = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return (Array.isArray(catalog.items) ? catalog.items : [])
      .filter((item) => String(item.siteUrl || "").includes("tioanime.com/anime/") || String(item.id || "").startsWith("tioanime-"))
      .map((item) => {
        const siteSlug = String(item.siteUrl || "").split("/anime/")[1]?.split(/[?#/]/)[0] || "";
        const idSlug = String(item.id || "").replace(/^tioanime-/, "");
        return {
          slug: item._slug || item.slug || item.finder || siteSlug || idSlug,
          title: item.romajiTitle || item.title || item.name || ""
        };
      })
      .filter((item) => item.slug && item.title);
  } catch (error) {
    return [];
  }
}

// ΓöÇΓöÇ Scraped catalog (generated by scraper/anime_scraper.py via GitHub Actions) ΓöÇΓöÇ
//
// Reads anime_metadata.json. If that file is missing, empty, or corrupt,
// falls back to anime_metadata.previous.json so the source never goes blank.
//
// Pre-resolved AniList ids + TMDB backdrops, built offline by
// scripts/build-artwork-map.mjs. Read once per process (the file is static and
// the catalogue payload is itself cached behind CATALOG_RESPONSE_TTL_MS).
// Opening/ending timestamps resolved from AniSkip by scripts/build-aniskip-map.mjs.
// Keyed "<malId>:<episode>" because skip times belong to an anime + MAL entry +
// episode, NOT to a streaming provider - switching source keeps the same values.
// Read once per process, same as the artwork map.
let _skipTimesCache;
let _skipTimesAmbiguousMalIds = new Set();
function readSkipTimesMap() {
  if (_skipTimesCache !== undefined) return _skipTimesCache;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, "scraper", "aniskip-map.json"), "utf8"));
    _skipTimesCache = raw && typeof raw.entries === "object" ? raw.entries : {};
    _skipTimesAmbiguousMalIds = new Set(
      (Array.isArray(raw?.ambiguousMalIds) ? raw.ambiguousMalIds : []).map(Number).filter((id) => id > 0)
    );
  } catch (error) {
    _skipTimesCache = {}; // optional file - absent just means no timestamps yet
    _skipTimesAmbiguousMalIds = new Set();
  }
  return _skipTimesCache;
}

function splitDescriptionForTranslation(text, maxBytes = 430) {
  const chunks = [];
  let current = "";
  for (const word of String(text || "").trim().split(/\s+/)) {
    if (!word) continue;
    const candidate = current ? `${current} ${word}` : word;
    if (Buffer.byteLength(candidate, "utf8") <= maxBytes) {
      current = candidate;
      continue;
    }
    if (current) chunks.push(current);
    current = "";
    for (const character of word) {
      if (Buffer.byteLength(current + character, "utf8") > maxBytes) {
        chunks.push(current);
        current = "";
      }
      current += character;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function sanitizeCastCodecs(value = "") {
  const codecs = String(value || "").trim();
  return /^av01\.\d\.\d{2}[MH]\.\d{2},mp4a\.40\.\d{1,2}$/i.test(codecs) ? codecs : "";
}

// Only the episodes of one anime, so the client fetches a few hundred bytes per
// show instead of the whole map. Missing entries are simply absent.
function skipTimesForMalId(malId) {
  const id = Number(malId);
  if (!Number.isFinite(id) || id <= 0) return {};
  const entries = readSkipTimesMap();
  const prefix = `${id}:`;
  const out = {};
  for (const [key, value] of Object.entries(entries)) {
    if (!key.startsWith(prefix)) continue;
    if (!value || (!value.intro && !value.outro)) continue;   // a miss is not shipped
    const episode = key.slice(prefix.length);
    const record = {};
    if (value.intro) record.intro = value.intro;
    if (value.outro) record.outro = value.outro;
    out[episode] = record;
  }
  return out;
}

const liveSkipTimesCache = new Map();
const LIVE_SKIP_TIMES_TTL_MS = 1000 * 60 * 60 * 6;

function normalizeAniSkipResults(body) {
  if (!body || body.found !== true || !Array.isArray(body.results)) return {};
  const output = {};
  for (const row of body.results) {
    const kind = String(row?.skipType || "").toLowerCase();
    const name = kind === "op" ? "intro" : kind === "ed" ? "outro" : "";
    if (!name || output[name]) continue;
    const start = Number(row?.interval?.startTime);
    const end = Number(row?.interval?.endTime);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue;
    output[name] = { start, end };
  }
  return output;
}

async function liveSkipTimesForEpisode(malId, episode) {
  const key = `${malId}:${episode}`;
  const cached = liveSkipTimesCache.get(key);
  if (cached && Date.now() - cached.checkedAt < LIVE_SKIP_TIMES_TTL_MS) return cached.value;
  let value = {};
  try {
    const endpoint = `https://api.aniskip.com/v2/skip-times/${malId}/${episode}?types=op&types=ed&episodeLength=0`;
    const upstream = await fetchWithTimeout(endpoint, { headers: { Accept: "application/json" } }, 6500);
    if (upstream.ok) value = normalizeAniSkipResults(await upstream.json());
  } catch {
    // Missing/community-unmapped timings are normal. Playback must never wait or
    // fail because a convenience control has no metadata.
  }
  liveSkipTimesCache.set(key, { value, checkedAt: Date.now() });
  return value;
}

async function handleSkipTimes(url, response) {
  const malId = Number(url.searchParams.get("malId"));
  const episode = Number(url.searchParams.get("episode"));
  const validMal = Number.isInteger(malId) && malId > 0;
  const validEpisode = Number.isInteger(episode) && episode > 0;
  const allBaked = validMal ? skipTimesForMalId(malId) : {};
  const identityAmbiguous = validMal && _skipTimesAmbiguousMalIds.has(malId);
  const episodes = identityAmbiguous
    ? {}
    : validEpisode && allBaked[String(episode)]
      ? { [String(episode)]: allBaked[String(episode)] }
      : validEpisode ? {} : allBaked;
  let liveChecked = false;
  if (validMal && validEpisode && !identityAmbiguous && !episodes[String(episode)]) {
    const live = await liveSkipTimesForEpisode(malId, episode);
    if (Object.keys(live).length) episodes[String(episode)] = live;
    liveChecked = true;
  }
  sendJson(response, {
    ok: true,
    episodes,
    liveChecked,
    identityAmbiguous,
    requestedEpisode: validEpisode ? episode : null
  }, 200, {
    "Cache-Control": "public, max-age=3600"
  });
}

let _artworkMapCache;
function readArtworkMap() {
  if (_artworkMapCache !== undefined) return _artworkMapCache;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, "scraper", "artwork-map.json"), "utf8"));
    _artworkMapCache = raw && raw.entries ? raw.entries : null;
    // A later season has its own cover. Behind its page stays the official wide picture of
    // the series: TMDB has none per season, and a scene of an episode is no cover.
    for (const art of Object.values(_artworkMapCache || {})) {
      if (art.seasonPoster) art.tmdbPoster = art.seasonPoster;
      // A year ("Season 2017") or an id read as a season is no season of the series.
      if (Number(art.canonicalSeasonNumber) > 100) delete art.canonicalSeasonNumber;
    }
  } catch {
    _artworkMapCache = null; // not built yet - the client chain still resolves at runtime
  }
  return _artworkMapCache;
}

// Airing schedules and season chains, baked by scripts/build-airing-map.mjs.
// graphql.anilist.co answers 403 to this process, so nothing here can be
// fetched at runtime; the nightly GitHub Actions job is on a different network
// and commits the answer. Absent file = the app behaves exactly as before.
let _airingMapCache;
function readAiringMap() {
  if (_airingMapCache !== undefined) return _airingMapCache;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, "scraper", "airing-map.json"), "utf8"));
    _airingMapCache = raw && raw.entries ? raw.entries : null;
  } catch {
    _airingMapCache = null; // not built yet
  }
  return _airingMapCache;
}

function buildArtworkIdentityIndex(artwork) {
  const byAniList = new Map();
  const byMal = new Map();
  const quality = (entry) => [
    entry?.metadataCover || entry?.anilistCover || entry?.tmdbPoster,
    entry?.anilistBanner || entry?.tmdbBackdrop,
    entry?.meta
  ].filter(Boolean).length;
  const keepBest = (map, key, entry) => {
    if (!key) return;
    const current = map.get(key);
    if (!current || quality(entry) > quality(current)) map.set(key, entry);
  };
  for (const entry of Object.values(artwork || {})) {
    if (!entry || typeof entry !== "object") continue;
    keepBest(byAniList, String(entry.anilistId || ""), entry);
    keepBest(byMal, String(entry.malId || entry.meta?.malId || ""), entry);
  }
  return { byAniList, byMal };
}

function mergeExactArtworkRecords(primary, exactIdentity) {
  if (!primary) return exactIdentity || null;
  if (!exactIdentity || primary === exactIdentity) return primary;

  const hasValue = (value) => value !== undefined && value !== null && value !== "";
  const merged = { ...exactIdentity, ...primary };
  for (const [key, value] of Object.entries(exactIdentity)) {
    if (!hasValue(primary[key]) && hasValue(value)) merged[key] = value;
  }

  if (primary.meta || exactIdentity.meta) {
    merged.meta = { ...(exactIdentity.meta || {}), ...(primary.meta || {}) };
    for (const [key, value] of Object.entries(exactIdentity.meta || {})) {
      if (!hasValue(primary.meta?.[key]) && hasValue(value)) merged.meta[key] = value;
    }
  }
  return merged;
}

function enrichFranchiseSeasonEntries(entries, artwork, artworkIndex, parentArtwork = null) {
  if (!Array.isArray(entries) || !entries.length) return entries;
  const index = artworkIndex || buildArtworkIdentityIndex(artwork);
  const parentTmdbId = Number(parentArtwork?.tmdbId || 0) || null;
  const parentSeasonNumber = Number(parentArtwork?.canonicalSeasonNumber || parentArtwork?.season || 0) || null;
  return entries.map((entry) => {
    if (!entry || typeof entry !== "object") return entry;
    const rawAniListId = String(entry.anilistId || "");
    const surrogateMalId = (rawAniListId.match(/^mal-(\d+)$/i) || [])[1] || "";
    const aniListId = /^\d+$/.test(rawAniListId) ? rawAniListId : "";
    const malId = String(entry.malId || surrogateMalId || "");
    const art = (aniListId && artwork?.[`anilist-${aniListId}`])
      || (malId && artwork?.[`mal-${malId}`])
      || (aniListId && index.byAniList.get(aniListId))
      || (malId && index.byMal.get(malId))
      || null;
    const indexedArt = (aniListId && index.byAniList.get(aniListId))
      || (malId && index.byMal.get(malId))
      || null;
    if (!art && !parentTmdbId) return entry;
    const meta = art?.meta || {};
    const ownTmdbId = Number(entry.tmdbId || art?.tmdbId || indexedArt?.tmdbId || 0) || null;
    const tmdbId = ownTmdbId || parentTmdbId;
    const image = entry.image || art?.metadataCover || art?.anilistCover || art?.tmdbPoster || "";
    const banner = entry.banner || art?.anilistBanner || art?.tmdbBackdrop || "";
    return {
      ...entry,
      canonicalSeasonNumber: entry.canonicalSeasonNumber || art?.canonicalSeasonNumber || indexedArt?.canonicalSeasonNumber || undefined,
      malId: entry.malId || art?.malId || meta.malId || (surrogateMalId ? Number(surrogateMalId) : null),
      tmdbId,
      // Relation-only seasons frequently have an exact AniList/MAL poster but no
      // standalone TMDB match because TMDB stores the entire franchise as one
      // series. Carry the verified parent series as a marked fallback. The
      // client only consumes it when that series contains the requested season
      // (or an explicit aggregate-season mapping), so a separately catalogued
      // sequel cannot borrow the wrong episode titles.
      tmdbFranchiseFallback: Boolean(!ownTmdbId && parentTmdbId),
      tmdbFranchiseCarrierSeason: !ownTmdbId && parentTmdbId ? parentSeasonNumber : null,
      image,
      banner,
      description: entry.description || meta.description || "",
      genres: entry.genres?.length ? entry.genres : (meta.genres || []),
      score: entry.score ?? meta.score ?? null,
      duration: entry.duration ?? meta.duration ?? null,
      episodes: entry.episodes ?? meta.episodes ?? null,
      format: entry.format || meta.format || "",
      status: entry.status || meta.airingStatus || "",
      seasonYear: entry.seasonYear || meta.year || null,
      englishTitle: entry.englishTitle || meta.englishTitle || "",
      romajiTitle: entry.romajiTitle || meta.romajiTitle || ""
    };
  });
}

let regularSourceFallbackSnapshot = null;

function readRegularSourceFallbacks() {
  if (regularSourceFallbackSnapshot) return regularSourceFallbackSnapshot;
  try {
    const payload = JSON.parse(fs.readFileSync(REGULAR_SOURCE_FALLBACKS_FILE, "utf8"));
    regularSourceFallbackSnapshot = payload?.entries && typeof payload.entries === "object"
      ? payload.entries
      : {};
  } catch {
    regularSourceFallbackSnapshot = {};
  }
  return regularSourceFallbackSnapshot;
}

function applyRegularSourceFallback(item = {}, fallbackEntries = readRegularSourceFallbacks()) {
  const slug = animeAv1SlugOf(item);
  const entry = fallbackEntries?.entries?.[item.id]
    || fallbackEntries?.entries?.[slug]
    || fallbackEntries?.[item.id]
    || fallbackEntries?.[slug]
    || null;
  if (!entry || entry.verified !== true) return item;

  const provider = String(entry.provider || "").trim();
  const providerKey = provider.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!providerKey || !["tioanime", "jkanime"].includes(providerKey)) return item;
  const providerAnimeSlug = String(entry.providerAnimeSlug || "").trim().replace(/^\/+|\/+$/g, "");
  const episodeMap = Object.fromEntries(Object.entries(entry.episodeMap || {})
    .map(([canonical, providerEpisode]) => [Number(canonical), Number(providerEpisode)])
    .filter(([canonical, providerEpisode]) => (
      Number.isInteger(canonical) && canonical > 0
      && Number.isFinite(providerEpisode) && providerEpisode >= 0
    ))
    .sort(([left], [right]) => left - right));
  const fallbackEpisodeIds = Object.keys(episodeMap).map(Number);
  if (!providerAnimeSlug || !fallbackEpisodeIds.length) return item;

  return {
    ...item,
    fallbackProvider: provider,
    fallbackProviderKey: providerKey,
    fallbackProviderAnimeSlug: providerAnimeSlug,
    fallbackEpisodeMap: episodeMap,
    fallbackEpisodeIds,
    fallbackPlayableEpisodeCount: fallbackEpisodeIds.length,
    fallbackInventoryChecked: true,
    fallbackInventoryCheckedAt: entry.verifiedAt || "",
    fallbackSiteUrl: entry.siteUrl || "",
    sourceFallbackVerified: true,
    episode: Number(item.episode) > 0 ? item.episode : fallbackEpisodeIds.length
  };
}

function hasVerifiedRegularSourceFallback(item = {}) {
  const episodeMap = item?.fallbackEpisodeMap;
  return item?.sourceFallbackVerified === true
    && item?.fallbackInventoryChecked === true
    && Boolean(item?.fallbackProviderAnimeSlug)
    && episodeMap && typeof episodeMap === "object"
    && Object.keys(episodeMap).length > 0
    && Number(item?.fallbackPlayableEpisodeCount || 0) === Object.keys(episodeMap).length;
}

function readScrapedRegularCatalogItems({ inventoryOnly = false } = {}) {
  const applyAvailability = typeof applyAnimeNeonAvailability === "function"
    ? (item) => animeYTProvider.enrich(applyAnimeNeonAvailability(item))
    : (item) => item;
  const paths = [
    path.join(root, "scraper", "anime_metadata.json"),
    path.join(root, "scraper", "anime_metadata.previous.json")
  ];
  for (const filePath of paths) {
    try {
      const payload = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const items = (Array.isArray(payload.items) ? payload.items : [])
        .map((item) => applyRegularSourceFallback(item))
        .filter((item) => {
        const isAnimeAv1 = String(item.source || "").toLowerCase().includes("animeav1")
          || String(item.siteUrl || "").includes("animeav1.com/media/");
        const confirmedEmpty = item.sourceInventoryChecked === true
          && Number(item.sourcePlayableEpisodeCount || 0) <= 0;
        return isAnimeAv1 && (!confirmedEmpty || hasVerifiedRegularSourceFallback(item));
      });
      if (!items.length) continue;
      if (inventoryOnly) return items;
      // Ship the pre-resolved artwork with the row. Without this the client has to
      // run AniList-search -> anilistId -> TMDB-search -> backdrop per show, on
      // demand, which is why only ~4 of 1177 rows ever had a TMDB backdrop and the
      // rest fell back to a 1900x400 strip.
      const artwork = readArtworkMap();
      const airing = readAiringMap();
      if (!artwork && !airing) return items.map(applyAvailability);
      const artworkIndex = buildArtworkIdentityIndex(artwork);
      return items.map((item) => {
        const hit = artwork ? artwork[item.id] : null;
        const aniListId = String(item.anilistId || hit?.anilistId || "");
        const malId = String(item.malId || hit?.malId || hit?.meta?.malId || "");
        const exactIdentityHit = (aniListId && artworkIndex.byAniList.get(aniListId))
          || (malId && artworkIndex.byMal.get(malId))
          || null;
        // The airing map is keyed by the same row id, and is independent of the
        // artwork one: a row with no artwork entry can still have a schedule.
        const airingHit = airing ? airing[item.id] : null;
        if (!hit && !exactIdentityHit && !airingHit) return item;
        // A direct slug record can be sparse (for example status "offline-db")
        // while the same verified AniList/MAL identity has a richer build record.
        // Fill only missing fields from that exact identity; never fuzzy-match or
        // let a null direct value mask its poster, backdrop, TMDB id or metadata.
        const artHit = mergeExactArtworkRecords(hit, exactIdentityHit) || {};
        // Metadata resolved once by scripts/add-artwork-metadata.mjs. Measured on
        // 2026-09-02, ZERO of 1079 catalogue rows were fully populated - year on 15
        // rows, duration and format on none - because artwork had been moved to
        // build time but metadata was left on the per-title runtime chain, which
        // only runs for a show once it is enriched. Same fix, same place.
        const meta = artHit.meta || null;
        return {
          ...item,
          // Identity and metadata are valid even when TMDB has no match. The old
          // status === "ok" gate discarded these fields for films and specials,
          // which then broke their season and AniSkip lookups too.
          anilistId: item.anilistId || artHit.anilistId || null,
          malId: item.malId || artHit.malId || meta?.malId || null,
          tmdbId: item.tmdbId || artHit.tmdbId || null,
          tmdbBackdrop: item.tmdbBackdrop || artHit.tmdbBackdrop || "",
          carouselArtwork: artHit.carouselArtwork || undefined,
          confirmedNextAiringAt: (!airingHit?.anilistId || !artHit.anilistId
            || Number(airingHit.anilistId) === Number(artHit.anilistId)) ? airingHit?.nextAiringAt || null : null,
          // 2000x3000 key art. Shipped for the same reason as the backdrop: the
          // alternative is an AnimeAV1 cover at 225x350 or an AniList one at 460x690,
          // both of which are visibly soft on a card grid at 2x density.
          tmdbPoster: item.tmdbPoster || artHit.tmdbPoster || "",
          episodeThumbnailFallback: item.episodeThumbnailFallback || artHit.episodeThumbnailFallback || "",
          coverImageLarge: item.coverImageLarge || artHit.anilistCover || artHit.metadataCover || "",
          banner: item.banner || artHit.anilistBanner || "",
          // Build-time identity repair also determines the canonical TMDB season.
          // Forward it even when no airing relation row exists; otherwise a
          // standalone sequel such as Honzuki Season 4 is hydrated as Season 1.
          canonicalSeasonNumber: item.canonicalSeasonNumber || artHit.canonicalSeasonNumber || undefined,
          // Some providers restart episode numbering for each cour while TMDB
          // keeps one continuous season. Preserve the baked offset so episode 1
          // can resolve to the correct absolute TMDB still (for example 25 -> 1).
          providerEpisodeOffset: Number(item.providerEpisodeOffset || artHit.providerEpisodeOffset || 0),
          // The row's own value always wins; this only fills gaps. normalize.js
          // already reads every one of these off the catalogue item, so nothing
          // client-side has to change for them to render.
          //
          // Deliberately NOT mapped: AniList's episode COUNT. `episodes` is the
          // episode ARRAY on all 1000 scraped rows and normalizeSeasons() reads it,
          // so writing a number there would wipe every episode list in the app.
          ...(meta ? {
            year: item.year || meta.year || "",
            score: item.score || meta.score || null,
            duration: item.duration || meta.duration || "",
            // A film is a film. The scraped `type` is AnimeAV1's own loose category
            // and it labelled the 109-minute film The Ribbon Hero "ONA", which is why
            // the page offered it as a series. Only the MOVIE verdict is taken from
            // AniList - the other 93 disagreements are granularity (TV vs ONA vs
            // TV_SHORT) where the site's own label reads better.
            format: String(meta.format || "").toUpperCase() === "MOVIE"
              ? "MOVIE"
              : (item.format || item.type || meta.format || ""),
            // AniList's declared episode count, under a name of its own.
            //
            // Deliberately NOT `totalEpisodes` and NOT `episodes`: getSeasonEpisodeLimit
            // reads totalEpisodes and clampSeasonEpisodes would then DELETE any real
            // episode numbered above it, and the source numbers episodes absolutely
            // where AniList counts per season. That is the v627/v628 failure again -
            // metadata must never remove content the source actually has. This value
            // is consulted on the placeholder path only.
            anilistEpisodeCount: meta.episodes || null,
            status: item.status || meta.airingStatus || "",
            description: item.description || item.synopsis || meta.description || "",
            studios: meta.studio ? [meta.studio] : (item.studios || []),
            // getShowTitle() prefers the English title for CN/KR/TW productions,
            // because AniList's romaji for those is a transliteration of Chinese
            // ("Shiguang Dailiren III"), not a readable name. That check reads
            // countryOfOrigin, which until now only arrived with runtime AniList
            // enrichment - so the rule did not apply on first paint.
            countryOfOrigin: item.countryOfOrigin || meta.country || "",
            // AniList's real English name, used ONLY for the transliterated
            // countries above. The scraped title for a donghua is itself the
            // transliteration, so without this there was no English name anywhere
            // in the row and the CN/KR/TW rule had nothing to prefer.
            englishTitle: item.englishTitle || meta.englishTitle || "",
            romajiTitle: item.romajiTitle || meta.romajiTitle || "",
            // AniList gives 4-7 canonical English genres. The scraper gives at most
            // one, in Spanish ("Aventura"), on 63 of 1000 rows, and the genre
            // filters are built against the English names.
            genres: (meta.genres && meta.genres.length) ? meta.genres : (item.genres || [])
          } : {}),
          // Airing data, from the build-time map. Strictly additive:
          //
          //   nextAiringAt / nextAiringEpisodeNumber - the Weekly Schedule and the
          //     carousel derive their weekday and clock from this instant. Without
          //     it every row fell back to day:"Local", which the Schedule excludes,
          //     and the week rendered seven empty columns.
          //   season / seasonYear - the carousel ranks by how CURRENT a title is,
          //     and with no season it could only fall back to popularity.
          //   franchiseSeasons - the ordered SEQUEL/PREQUEL chain, so a show with
          //     three seasons can offer all three instead of only the parts of the
          //     one you opened.
          //
          // Deliberately NOT mapped here, for the same reason the block above says
          // it: nothing that getSeasonEpisodeLimit reads as an episode ceiling.
          // anilistEpisodeCount already carries AniList's count under a name that
          // cannot be mistaken for the episode array.
          ...(airingHit ? {
            nextAiringAt: item.nextAiringAt ?? airingHit.nextAiringAt ?? null,
            nextAiringEpisodeNumber: item.nextAiringEpisodeNumber ?? airingHit.nextAiringEpisodeNumber ?? null,
            season: item.season || airingHit.season || "",
            seasonYear: item.seasonYear || airingHit.seasonYear || null,
            status: item.status || airingHit.airingStatus || (meta ? meta.airingStatus : "") || "",
            ...(airingHit.sourceEpisodeCount ? { sourceEpisodeCount: Math.max(Number(item.sourceEpisodeCount) || 0,
              Number(airingHit.sourceEpisodeCount) || 0) } : {}),
            ...(airingHit.lastEpisodeAt ? { lastEpisodeAt: (Date.parse(item.lastEpisodeAt || "") || 0)
              > (Date.parse(airingHit.lastEpisodeAt) || 0) ? item.lastEpisodeAt : airingHit.lastEpisodeAt } : {}),
            ...(airingHit.broadcastDay && (!airingHit.anilistId || !artHit.anilistId
              || Number(airingHit.anilistId) === Number(artHit.anilistId)) ? {
              broadcastDay: airingHit.broadcastDay,
              broadcastTime: airingHit.broadcastTime,
              broadcastTimezone: airingHit.broadcastTimezone
            } : {}),
            franchiseSeasons: airingHit.franchiseSeasons && airingHit.franchiseSeasons.length
              ? enrichFranchiseSeasonEntries(airingHit.franchiseSeasons, artwork, artworkIndex, artHit)
              : undefined
          } : {})
        };
      }).map(applyAvailability).map(markBorrowedPosters);
    } catch {
      // Try the previous daily snapshot.
    }
  }
  return [];
}

// TMDB has one poster for a whole series, so every season would show the same picture.
// The first of them keeps it; the others say it is borrowed and lead with their own cover.
function markBorrowedPosters(item, index, items) {
  const owners = markBorrowedPosters.owners?.items === items ? markBorrowedPosters.owners.map : new Map();
  if (markBorrowedPosters.owners?.items !== items) {
    const weight = (row) => (/movie|ova|special/i.test(String(row.format || "")) ? 1e5 : 0) + (Number(row.year) || 9999);
    for (const row of items) {
      const known = row.tmdbPoster && owners.get(row.tmdbPoster);
      if (row.tmdbPoster && (!known || weight(row) < weight(known))) owners.set(row.tmdbPoster, row);
    }
    markBorrowedPosters.owners = { items, map: owners };
  }
  if (!item.tmdbPoster || owners.get(item.tmdbPoster) === item) return item;
  return /anilist|myanimelist/.test(String(item.coverImageLarge || "")) ? { ...item, tmdbPosterBorrowed: true } : item;
}

function handleScrapedCatalog(reqUrl, response) {
  const primaryPath  = path.join(root, "scraper", "anime_metadata.json");
  const fallbackPath = path.join(root, "scraper", "anime_metadata.previous.json");

  // Optional pagination: ?page=N&limit=M
  const page  = Math.max(1, Number(reqUrl.searchParams.get("page")  || 1));
  const limit = Math.max(1, Math.min(5000, Number(reqUrl.searchParams.get("limit") || 5000)));

  function serveFile(filePath, fallbackUsed) {
    fs.readFile(filePath, "utf8", (err, raw) => {
      if (err) {
        if (!fallbackUsed) {
          // Primary missing ΓÇö try previous
          return serveFile(fallbackPath, true);
        }
        sendJson(response, {
          ok:    false,
          error: "Scraped catalog not available yet. GitHub Actions will populate it daily.",
          hint:  "Trigger the 'Scrape anime catalog' workflow manually in GitHub Actions.",
        }, 404);
        return;
      }

      let catalog;
      try {
        catalog = JSON.parse(raw);
      } catch (_) {
        if (!fallbackUsed) return serveFile(fallbackPath, true);
        sendJson(response, { ok: false, error: "Scraped catalog JSON is malformed." }, 500);
        return;
      }

      const allItems = Array.isArray(catalog.items) ? catalog.items : [];

      // If primary file is empty, try fallback
      if (!fallbackUsed && allItems.length === 0) {
        return serveFile(fallbackPath, true);
      }

      // Paginate
      const start   = (page - 1) * limit;
      const slice   = allItems.slice(start, start + limit);
      const hasMore = start + limit < allItems.length;
      const epCount = allItems.reduce((s, i) => s + ((i.episodes || []).length), 0);

      sendJson(response, {
        ok:           true,
        source:       catalog.source       || "AnimeAV1/TioAnime/AnimeFLV",
        sources:      catalog.sources      || [],
        scrapedAt:    catalog.scrapedAt    || null,
        lastUpdated:  catalog.scrapedAt    || null,
        fallbackUsed: fallbackUsed,
        page,
        nextPage:     hasMore ? page + 1 : null,
        hasMore,
        totalResults: allItems.length,
        count:        allItems.length,
        episodeCount: epCount,
        items:        slice,
      });
    });
  }

  serveFile(primaryPath, false);
}

// Shared JIMOV catalog fetch with in-memory cache for fast startup responses
async function fetchCachedJimovCatalog(limit = JIMOV_DEFAULT_CATALOG_LIMIT) {
  if (jimovCatalogCache && jimovCatalogCacheAt && Date.now() - jimovCatalogCacheAt < JIMOV_CATALOG_TTL_MS) {
    return jimovCatalogCache.slice(0, limit);
  }
  if (jimovCatalogPromise) {
    return (await jimovCatalogPromise).slice(0, limit);
  }
  jimovCatalogPromise = (async () => {
    const genres = ["accion", "aventura", "comedia", "fantasia", "romance", "shounen"];
    const settled = await Promise.allSettled(
      genres.map((genre) =>
        fetchWithTimeout(
          buildJimovFilterUrl({ genre, status: "1", type: "0", sort: "recent" }),
          { headers: { Accept: "application/json" } },
          12000
        ).then(async (upstream) => {
          if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
          return upstream.json();
        })
      )
    );
    const seen = new Set();
    const items = settled
      .flatMap((result) => {
        if (result.status !== "fulfilled") return [];
        const payload = result.value;
        return Array.isArray(payload) ? payload : payload.results || payload.items || payload.data || [];
      })
      .filter((item) => {
        const key = normalizeTitle(item.name || item.title || item.url || "");
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((item, index) => normalizeJimovCatalogItem(item, index))
      .filter(Boolean);
    jimovCatalogCache = items;
    jimovCatalogCacheAt = Date.now();
    log("info", `JIMOV catalog cached: ${items.length} items`);
    return items;
  })().finally(() => { jimovCatalogPromise = null; });
  return (await jimovCatalogPromise).slice(0, limit);
}

async function handleJimovTioAnimeCatalog(reqUrl, response) {
  const title = reqUrl.searchParams.get("q") || reqUrl.searchParams.get("title") || "";
  const limit = Math.max(1, Math.min(JIMOV_MAX_CATALOG_LIMIT, Number(reqUrl.searchParams.get("limit") || JIMOV_DEFAULT_CATALOG_LIMIT)));
  const status = reqUrl.searchParams.get("status") || "1";
  const type = reqUrl.searchParams.get("type") || "0";
  const sort = reqUrl.searchParams.get("sort") || "recent";

  try {
    let items;
    if (title) {
      // Title search ΓÇö bypass cache, hit the API directly
      const settled = await Promise.allSettled([
        fetchWithTimeout(buildJimovFilterUrl({ title, status, type, sort }), { headers: { Accept: "application/json" } }, 12000)
          .then(async (upstream) => {
            if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
            return upstream.json();
          })
      ]);
      const seen = new Set();
      items = settled
        .flatMap((result) => {
          if (result.status !== "fulfilled") return [];
          const payload = result.value;
          return Array.isArray(payload) ? payload : payload.results || payload.items || payload.data || [];
        })
        .filter((item) => {
          const key = normalizeTitle(item.name || item.title || item.url || "");
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, limit)
        .map((item, index) => normalizeJimovCatalogItem(item, index))
        .filter(Boolean);
    } else {
      // Catalog mode ΓÇö serve from pre-warmed in-memory cache
      items = await fetchCachedJimovCatalog(limit);
    }

    sendJson(response, {
      ok: true,
      source: "JIMOV TioAnime",
      count: items.length,
      totalResults: items.length,
      hasMore: false,
      items
    });
  } catch (error) {
    sendJson(response, {
      ok: true,
      source: "JIMOV TioAnime (Unavailable)",
      count: 0,
      totalResults: 0,
      items: [],
      error: error.message,
      note: "JIMOV is optional. ZenkaiTV will keep working with the other sources."
    });
  }
}

async function handleJimovTioAnimeHealth(response) {
  const startedAt = Date.now();
  try {
    const upstream = await fetchWithTimeout(buildJimovFilterUrl({
      genre: "accion",
      status: "1",
      type: "0",
      sort: "recent"
    }), { headers: { Accept: "application/json" } }, 8000);
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const payload = await upstream.json();
    const items = Array.isArray(payload) ? payload : payload.results || payload.items || payload.data || [];
    sendJson(response, {
      ok: true,
      status: "ok",
      source: "JIMOV TioAnime",
      latencyMs: Date.now() - startedAt,
      sampleCount: Array.isArray(items) ? items.length : 0,
      playback: "Direct file_url when available, otherwise embedded player"
    });
  } catch (error) {
    sendJson(response, {
      ok: false,
      status: "offline",
      source: "JIMOV TioAnime",
      latencyMs: Date.now() - startedAt,
      error: error.message
    }, 502);
  }
}

async function handleJimovTioAnimeInfo(reqUrl, response) {
  const rawUrl = reqUrl.searchParams.get("url") || reqUrl.searchParams.get("path") || "";
  if (!rawUrl) {
    sendJson(response, { ok: false, error: "Missing JIMOV anime URL" }, 400);
    return;
  }
  try {
    const upstreamUrl = normalizeJimovApiUrl(rawUrl);
    const upstream = await fetchWithTimeout(upstreamUrl, { headers: { Accept: "application/json" } }, 15000);
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const info = await upstream.json();
    const episodes = normalizeJimovEpisodes(info.episodes || [], info);
    sendJson(response, {
      ok: true,
      source: "JIMOV TioAnime",
      title: info.name || info.title || "",
      image: info.image?.url || info.image || "",
      banner: info.image?.banner || "",
      description: cleanDescription(info.synopsis || info.description || ""),
      genres: info.genres || [],
      status: info.status || "",
      totalEpisodes: episodes.length,
      count: episodes.length,
      episodes,
      defaultLanguage: {
        audio: "japanese",
        subtitles: "spanish"
      }
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "JIMOV TioAnime", error: error.message }, 502);
  }
}

function buildJimovFilterUrl({ title = "", genre = "", status = "1", type = "0", sort = "recent" }) {
  const url = new URL("/anime/tioanime/filter", JIMOV_API);
  if (title) url.searchParams.set("title", title);
  if (genre) url.searchParams.append("gen[]", genre);
  if (status) url.searchParams.set("status", status);
  if (type) url.searchParams.set("type", type);
  if (sort) url.searchParams.set("sort", sort);
  return url.toString();
}

function normalizeJimovApiUrl(value = "") {
  const raw = String(value || "").trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  return new URL(raw.replace(/^\//, "/"), JIMOV_API).toString();
}

function normalizeJimovCatalogItem(item, index = 0) {
  const title = item.name || item.title;
  if (!title) return null;
  const image = typeof item.image === "string" ? item.image : item.image?.url || "";
  const url = item.url || item.href || "";
  return {
    id: `jimov-tioanime-${normalizeTitle(title) || index}`,
    title,
    episode: "?",
    genre: "anime",
    genres: [],
    source: "JIMOV TioAnime",
    image,
    banner: typeof item.image === "object" ? item.image.banner || "" : "",
    description: "Japanese audio with Spanish subtitles when available through JIMOV/TioAnime.",
    siteUrl: url,
    jimovUrl: url,
    episodeEndpoint: "/api/jimov/tioanime/info",
    provider: "tioanime",
    type: item.type || "Anime",
    day: "Local",
    time: "",
    colors: ["#22d7ff", "#251d47"],
    seasons: [],
    episodes: []
  };
}

function normalizeJimovEpisodes(episodes = [], info = {}) {
  if (!Array.isArray(episodes)) return [];
  return repairServerEpisodes(episodes.map((episode, index) => {
    const number = Number(episode.number || episode.episode || index + 1) || index + 1;
    const servers = Array.isArray(episode.servers) ? episode.servers : [];
    const directServer = servers.find((server) => server.file_url);
    const embedServer = servers.find((server) => server.url);
    const sourceOptions = servers
      .map((server, serverIndex) => {
        if (server.file_url) {
          return {
            id: `jimov-direct-${server.name || serverIndex + 1}`,
            label: server.name || `Server ${serverIndex + 1}`,
            type: "direct",
            videoUrl: server.file_url,
            downloadUrl: server.file_url
          };
        }
        if (server.url) {
          return {
            id: `jimov-embed-${server.name || serverIndex + 1}`,
            label: server.name || `Server ${serverIndex + 1}`,
            type: "iframe",
            externalUrl: server.url
          };
        }
        return null;
      })
      .filter(Boolean);
    return {
      id: `jimov-${normalizeTitle(info.name || info.title)}-${number}`,
      title: episode.name || episode.title || `Episode ${number}`,
      season: 1,
      episode: number,
      poster: episode.image || info.image?.url || "",
      videoUrl: directServer?.file_url || "",
      externalUrl: directServer?.file_url ? "" : embedServer?.url || "",
      externalType: directServer?.file_url ? "" : embedServer?.url ? "iframe" : "",
      sourceOptions,
      server: directServer?.name || embedServer?.name || "JIMOV TioAnime",
      availableAudio: ["japanese"],
      availableSubs: ["spanish", "none"],
      defaultAudio: "japanese",
      defaultSubs: "spanish",
      locked: !(directServer?.file_url || embedServer?.url)
    };
  }), 1);
}

function repairServerEpisodes(episodes = [], seasonNumber = 1) {
  const byNumber = new Map();
  episodes.forEach((episode) => {
    const number = Number(episode.episode || episode.number);
    if (Number.isFinite(number) && number > 0) byNumber.set(number, episode);
  });
  const maxEpisode = Math.max(0, ...byNumber.keys());
  return Array.from({ length: maxEpisode }, (_, index) => {
    const episode = index + 1;
    return byNumber.get(episode) || {
      id: `jimov-missing-s${seasonNumber}-e${episode}`,
      title: `Episode ${episode}`,
      season: seasonNumber,
      episode,
      locked: true,
      missing: true,
      server: "Missing from JIMOV"
    };
  });
}

// ΓöÇΓöÇ AllAnime (https://api.allanime.day) ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
const ALLANIME_API = "https://api.allanime.day/api";
const ALLANIME_REFERER = "https://allanime.day";
const ALLANIME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const ALLANIME_TIMEOUT_MS = 12000;
const ALLANIME_SEARCH_QUERY = `query($search:SearchInput,$limit:Int,$translationType:VaildTranslationTypeEnumType,$countryOrigin:VaildCountryOriginEnumType){shows(search:$search,limit:$limit,translationType:$translationType,countryOrigin:$countryOrigin){edges{_id name altNames thumbnail availableEpisodesDetail}}}`;
const ALLANIME_EPISODE_QUERY = `query($showId:String!,$translationType:VaildTranslationTypeEnumType!,$episodeString:String!){episode(showId:$showId,translationType:$translationType,episodeString:$episodeString){sourceUrls}}`;

function decodeAllAnimeUrl(raw = "") {
  if (!raw) return "";
  // Common "HIDd" base64 prefix used by AllAnime
  const encoded = raw.replace(/^--HIDd=/i, "");
  if (encoded !== raw) {
    try {
      return Buffer.from(encoded, "base64").toString("utf-8");
    } catch (error) {
      return "";
    }
  }
  return raw.startsWith("http") ? raw : "";
}

async function allAnimeGql(query, variables) {
  const response = await fetchWithTimeout(ALLANIME_API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Referer": ALLANIME_REFERER,
      "User-Agent": ALLANIME_UA
    },
    body: JSON.stringify({ query, variables })
  }, ALLANIME_TIMEOUT_MS);
  if (!response.ok) throw new Error(`AllAnime API HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.errors?.length) throw new Error(payload.errors[0].message);
  return payload.data;
}

async function handleAllAnimeSearch(reqUrl, response) {
  const q = (reqUrl.searchParams.get("q") || reqUrl.searchParams.get("query") || "").trim();
  const limit = Math.max(1, Math.min(20, Number(reqUrl.searchParams.get("limit") || 8)));
  if (!q) {
    sendJson(response, { ok: false, error: "Missing search query" }, 400);
    return;
  }
  try {
    const data = await allAnimeGql(ALLANIME_SEARCH_QUERY, {
      search: { query: q, allowAdult: false, allowUnknown: false },
      limit,
      translationType: "sub",
      countryOrigin: "JP"
    });
    const edges = data?.shows?.edges || [];
    const items = edges.map((show) => ({
      id: `allanime-${show._id}`,
      allAnimeId: show._id,
      title: show.name || "",
      aliases: Array.isArray(show.altNames) ? show.altNames : [],
      image: show.thumbnail || "",
      episode: "?",
      genre: "anime",
      genres: [],
      source: "AllAnime",
      description: "Multi-language anime from AllAnime ΓÇö sub and dub available.",
      availableEpisodes: show.availableEpisodesDetail || {},
      colors: ["#00d2ff", "#251d47"],
      day: "Local",
      seasons: [],
      episodes: []
    })).filter((item) => item.title);
    sendJson(response, { ok: true, source: "AllAnime", count: items.length, items });
  } catch (error) {
    sendJson(response, { ok: true, source: "AllAnime", count: 0, items: [], error: error.message }, 200);
  }
}

async function handleAllAnimeWatch(reqUrl, response) {
  const showId = (reqUrl.searchParams.get("id") || "").trim();
  const ep = (reqUrl.searchParams.get("ep") || reqUrl.searchParams.get("episode") || "1").trim();
  const lang = (reqUrl.searchParams.get("lang") || "sub").trim();
  if (!showId) {
    sendJson(response, { ok: false, error: "Missing show id" }, 400);
    return;
  }
  const translationType = lang === "dub" ? "dub" : "sub";
  try {
    const data = await allAnimeGql(ALLANIME_EPISODE_QUERY, {
      showId,
      translationType,
      episodeString: String(ep)
    });
    const rawSources = data?.episode?.sourceUrls || [];
    const sources = rawSources
      .map((item) => {
        const decodedUrl = decodeAllAnimeUrl(String(item.sourceUrl || ""));
        if (!decodedUrl) return null;
        const isHls = /\.m3u8($|\?)/.test(decodedUrl);
        const isMp4 = /\.mp4($|\?)/.test(decodedUrl);
        const isDirect = isHls || isMp4;
        return {
          sourceName: item.sourceName || "AllAnime",
          url: decodedUrl,
          type: isDirect ? "direct" : "iframe",
          priority: Number(item.priority || 0)
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.priority - a.priority);
    sendJson(response, {
      ok: true,
      source: "AllAnime",
      showId,
      episode: ep,
      lang: translationType,
      count: sources.length,
      sources
    });
  } catch (error) {
    sendJson(response, { ok: true, source: "AllAnime", count: 0, sources: [], error: error.message }, 200);
  }
}
// ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

async function ensureAnime1vServer() {
  if (anime1vStartPromise) return anime1vStartPromise;
  anime1vStartPromise = autoStartAnime1vServer()
    .catch((error) => console.warn(`Anime1v monitor failed: ${error.message}`))
    .finally(() => {
      anime1vStartPromise = null;
    });
  return anime1vStartPromise;
}

async function autoStartAnime1vServer() {
  if (HOSTED_RUNTIME || !isLoopbackUrl(ANIME1V_API)) {
    console.log("Anime1v auto-start skipped for hosted/public API mode.");
    return;
  }
  if (!ANIME1V_AUTO_START) {
    console.log("Anime1v auto-start disabled.");
    return;
  }
  const health = await checkAnime1vHealth(ANIME1V_API_KEY, 1800);
  if (health.ok) {
    console.log("Anime1v API already running at http://localhost:3001");
    return;
  }
  if (Number.isFinite(Number(health.status))) {
    console.log(`Anime1v API is reachable but returned ${health.status}. Not starting a duplicate process.`);
    return;
  }
  const anime1vPath = findAnime1vPath();
  if (!anime1vPath) {
    console.log("Anime1v API not found. Set ANIME1V_PATH or use start-all.bat to launch it.");
    return;
  }
  try {
    const child = spawn(process.execPath, ["src/server.js"], {
      cwd: anime1vPath,
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    child.unref();
    console.log(`Anime1v API starting from ${anime1vPath} with node src/server.js`);
  } catch (error) {
    console.warn(`Anime1v API could not auto-start: ${error.message}`);
  }
}

function findAnime1vPath() {
  const candidates = [
    ANIME1V_PATH,
    path.join(root, "anime1v-api"),
    path.resolve(root, "..", "anime1v-api"),
    "C:\\anime1v-api"
  ].filter(Boolean);
  return candidates.find((candidate) => {
    try {
      return fs.existsSync(path.join(candidate, "package.json"));
    } catch (error) {
      return false;
    }
  }) || "";
}

async function handleAnime1vSearch(reqUrl, response) {
  const query = reqUrl.searchParams.get("q");
  const limit = Math.max(1, Math.min(ANIME1V_MAX_CATALOG_LIMIT, Number(reqUrl.searchParams.get("limit") || ANIME1V_DEFAULT_CATALOG_LIMIT)));
  const perPage = Math.max(10, Math.min(100, Number(reqUrl.searchParams.get("perPage") || 100)));
  const maxPages = Math.max(1, Math.min(ANIME1V_MAX_SEARCH_PAGES, Number(reqUrl.searchParams.get("pages") || ANIME1V_DEFAULT_SEARCH_PAGES)));
  const startPage = Math.max(1, Number(reqUrl.searchParams.get("page") || 1));
  if (!query) {
    sendJson(response, { ok: false, error: "Missing search query" }, 400);
    return;
  }
  if (HOSTED_RUNTIME && isLoopbackUrl(ANIME1V_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Anime1v", ANIME1V_API, "ANIME1V_API"), 503);
    return;
  }

  try {
    const quota = getAnime1vQuotaState();
    if (quota.blocked) throw new Error(quota.message);
    const apiKey = reqUrl.searchParams.get("apiKey") || ANIME1V_API_KEY;
    const providers = anime1vProvidersFromRequest(reqUrl);
    const { allResults, items, hasMore } = await collectAnime1vSearchResults({
      query,
      providers,
      apiKey,
      startPage,
      maxPages,
      perPage,
      limit,
      reqUrl
    });
    const enrichedItems = await enrichAnime1vMetadataItems(items, apiKey, 24);

    sendJson(response, {
      ok: true,
      source: "Anime1v (Multi-Provider)",
      count: enrichedItems.length,
      totalResults: allResults.length,
      limit,
      page: startPage,
      nextPage: hasMore ? startPage + maxPages : null,
      hasMore,
      providers,
      items: enrichedItems
    });
  } catch (error) {
    console.error("Anime1v search error:", error.message);
    sendJson(response, anime1vUnavailablePayload({
      query,
      error: error.message
    }));
  }
}

async function handleAnime1vTrending(reqUrl, response) {
  if (HOSTED_RUNTIME && isLoopbackUrl(ANIME1V_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Anime1v", ANIME1V_API, "ANIME1V_API"), 503);
    return;
  }
  const queries = (reqUrl.searchParams.get("q") || reqUrl.searchParams.get("queries") || "one,naruto,dragon,season,love,magic,school")
    .split(",")
    .map((query) => query.trim())
    .filter(Boolean);
  const limit = Math.max(1, Math.min(ANIME1V_MAX_CATALOG_LIMIT, Number(reqUrl.searchParams.get("limit") || ANIME1V_DEFAULT_CATALOG_LIMIT)));
  const perPage = Math.max(10, Math.min(100, Number(reqUrl.searchParams.get("perPage") || 100)));
  const startPage = Math.max(1, Number(reqUrl.searchParams.get("page") || 1));
  const maxPages = Math.max(1, Math.min(ANIME1V_MAX_SEARCH_PAGES, Number(reqUrl.searchParams.get("pages") || ANIME1V_DEFAULT_CATALOG_PAGES)));
  const apiKey = reqUrl.searchParams.get("apiKey") || ANIME1V_API_KEY;

  try {
    const quota = getAnime1vQuotaState();
    if (quota.blocked) throw new Error(quota.message);
    const providers = anime1vProvidersFromRequest(reqUrl);
    const combined = [];
    let hasMore = false;
    for (const query of queries) {
      const result = await collectAnime1vSearchResults({
        query,
        providers,
        apiKey,
        startPage,
        maxPages,
        perPage,
        limit,
        reqUrl
      });
      combined.push(...result.allResults);
      hasMore = hasMore || result.hasMore;
      if (combined.length >= limit * Math.max(2, providers.length)) break;
    }

    const seenTitles = new Set();
    const items = combined
      .filter((anime) => {
        const key = normalizeTitle(anime.title || anime.name || anime.Name || anime.url || anime.id || "");
        if (!key || seenTitles.has(key)) return false;
        seenTitles.add(key);
        return true;
      })
      .slice(0, limit)
      .map(normalizeAnime1vSearchItem)
      .filter(Boolean);
    const enrichedItems = await enrichAnime1vMetadataItems(items, apiKey, 24);

    sendJson(response, {
      ok: true,
      source: "Anime1v (Unified Catalog)",
      count: enrichedItems.length,
      totalResults: seenTitles.size,
      page: startPage,
      nextPage: hasMore || items.length >= limit ? startPage + maxPages : null,
      hasMore: hasMore || items.length >= limit,
      providers,
      items: enrichedItems
    });
  } catch (error) {
    console.error("Anime1v catalog error:", error.message);
    sendJson(response, anime1vUnavailablePayload({ error: error.message }));
  }
}

function anime1vProvidersFromRequest(reqUrl) {
  const requestedProvider = reqUrl.searchParams.get("provider") || reqUrl.searchParams.get("domain");
  const requestedProviders = (reqUrl.searchParams.get("providers") || "")
    .split(",")
    .map((provider) => provider.trim())
    .filter(Boolean);
  return requestedProvider
    ? [requestedProvider]
    : requestedProviders.length
      ? requestedProviders
      : ANIME1V_PROVIDERS;
}

async function collectAnime1vSearchResults({ query, providers, apiKey, startPage = 1, maxPages = 1, perPage = 100, limit = 100, reqUrl = null }) {
  const quota = getAnime1vQuotaState();
  if (quota.blocked) throw new Error(quota.message);
  let hasMore = false;
  const providerResults = await Promise.allSettled(providers.map(async (provider) => {
    const results = [];
    const providerSeen = new Set();
    const lastPage = startPage + maxPages - 1;

    for (let page = startPage; page <= lastPage && results.length < limit; page++) {
      const searchUrl = buildAnime1vUrl("/api/v1/anime/search", {
        q: query,
        domain: provider,
        apiKey,
        limit: perPage,
        page
      });
      const upstream = await fetchWithTimeout(searchUrl, {
        headers: anime1vHeaders(reqUrl || apiKey)
      }, 10000);
      if (!upstream.ok) {
        const apiError = await anime1vHttpError(upstream);
        throw new Error(apiError.message);
      }
      const data = await upstream.json();
      const pageResults = extractAnime1vResults(data);
      if (!pageResults.length) break;

      let newCount = 0;
      pageResults.forEach((anime) => {
        const key = normalizeTitle(anime.title || anime.name || anime.Name || anime.url || anime.id || "");
        if (!key || providerSeen.has(key)) return;
        providerSeen.add(key);
        newCount++;
        results.push({
          ...anime,
          provider,
          hasSpanishSubs: true
        });
      });

      if (pageResults.length >= perPage && newCount > 0) hasMore = true;
      if (pageResults.length < perPage || newCount === 0) break;
    }

    return results;
  }));

  const allResults = providerResults.flatMap((result, index) => {
    if (result.status === "fulfilled") return result.value;
    console.log(`Anime1v provider ${providers[index]} failed:`, result.reason?.message || result.reason);
    return [];
  });
  const seenTitles = new Set();
  const items = allResults
    .filter((anime) => {
      const titleKey = normalizeTitle(anime.title || anime.name || anime.Name || "");
      if (!titleKey || seenTitles.has(titleKey)) return false;
      seenTitles.add(titleKey);
      return true;
    })
    .slice(0, limit)
    .map(normalizeAnime1vSearchItem)
    .filter(Boolean);

  return { allResults, items, hasMore };
}

async function enrichAnime1vMetadataItems(items = [], apiKey = ANIME1V_API_KEY, maxItems = 24) {
  const targets = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.anime1vUrl && (!item.image || !item.description || item.description.includes("Japanese audio")))
    .slice(0, maxItems);
  if (!targets.length) return items;

  const enriched = [...items];
  const results = await Promise.allSettled(targets.map(async ({ item, index }) => {
    const infoUrl = buildAnime1vUrl("/api/v1/anime/info", {
      url: item.anime1vUrl,
      domain: item.provider || "animeav1.com",
      apiKey
    });
    const upstream = await fetchWithTimeout(infoUrl, { headers: anime1vHeaders(apiKey) }, 6500);
    if (!upstream.ok) {
      const apiError = await anime1vHttpError(upstream);
      throw new Error(apiError.message);
    }
    const info = unwrapAnime1vData(await upstream.json());
    const image = bestAnime1vImage(info) || item.image;
    const banner = info.banner || info.backdrop || info.fondo || image || item.banner;
    const description = cleanDescription(info.synopsis || info.description || info.DescripTion || info.Description || item.description);
    const episodeCount = parseEpisodeCount(info.episodes || info.episodeCount || info.totalEpisodes || info.total_episodes) || item.episode;
    return {
      index,
      patch: {
        image,
        banner,
        description,
        episode: episodeCount
      }
    };
  }));

  results.forEach((result) => {
    if (result.status !== "fulfilled") return;
    const { index, patch } = result.value;
    enriched[index] = {
      ...enriched[index],
      ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined && value !== null && value !== ""))
    };
  });
  return enriched;
}

async function handleAnime1vHealth(response) {
  if (HOSTED_RUNTIME && isLoopbackUrl(ANIME1V_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Anime1v", ANIME1V_API, "ANIME1V_API"), 503);
    return;
  }
  const startedAt = Date.now();
  try {
    const health = await checkAnime1vHealth(ANIME1V_API_KEY, 7000);
    if (!health.ok) throw new Error(health.error || health.status || "Anime1v unavailable");
    const upstream = health.response;
    const text = await upstream.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      parsed = null;
    }
    const results = extractAnime1vResults(parsed);
    const quota = getAnime1vQuotaState();
    let searchProbe = quota.blocked
      ? { ok: false, status: "quota", sampleCount: 0, error: quota.message, retryAfterMs: quota.retryAfterMs }
      : { ok: false, status: "not checked", sampleCount: 0, error: "" };
    try {
      if (quota.blocked) throw new Error(quota.message);
      const probeUrl = buildAnime1vUrl("/api/v1/anime/search", {
        q: "naruto",
        domain: "animeav1.com",
        apiKey: ANIME1V_API_KEY,
        limit: 5,
        page: 1
      });
      const probeResponse = await fetchWithTimeout(probeUrl, {
        headers: anime1vHeaders(ANIME1V_API_KEY)
      }, 7000);
      if (!probeResponse.ok) {
        const apiError = await anime1vHttpError(probeResponse);
        throw new Error(apiError.message);
      }
      const probePayload = await probeResponse.json();
      const probeResults = extractAnime1vResults(probePayload);
      searchProbe = {
        ok: probeResponse.ok && probeResults.length > 0,
        status: probeResponse.status,
        sampleCount: probeResults.length,
        error: probeResponse.ok ? "" : `HTTP ${probeResponse.status}`
      };
    } catch (error) {
      searchProbe = quota.blocked
        ? { ok: false, status: "quota", sampleCount: 0, error: quota.message, retryAfterMs: quota.retryAfterMs }
        : { ok: false, status: "error", sampleCount: 0, error: error.message };
    }
    const currentQuota = getAnime1vQuotaState();
    sendJson(response, {
      ok: upstream.ok,
      status: currentQuota.blocked ? "quota" : upstream.ok && searchProbe.ok ? "ok" : "degraded",
      source: "Anime1v",
      baseUrl: ANIME1V_API,
      latencyMs: Date.now() - startedAt,
      providers: ANIME1V_PROVIDERS,
      sampleCount: searchProbe.sampleCount || results.length,
      searchProbe,
      quota: currentQuota,
      needsApiKey: !ANIME1V_API_KEY && upstream.status === 401,
      note: upstream.ok
        ? currentQuota.blocked
          ? `${currentQuota.message} ZenkaiTV will pause Anime1v requests and use other active sources until the quota window resets.`
          : searchProbe.ok
          ? "Anime1v local API responded and returned catalog search results. Search, info, episode, and stream proxy routes are ready."
          : "Anime1v local API responded, but its provider search did not return catalog items. Check the Anime1v API key/provider logs if Anime1v content is empty."
        : upstream.status === 401
          ? "Anime1v requires an API key. Set ANIME1V_API_KEY before starting ZenkaiTV, or pass apiKey to the ZenkaiTV proxy."
          : `Anime1v responded with HTTP ${upstream.status}.`
    }, upstream.ok ? 200 : 502);
  } catch (error) {
    sendJson(response, {
      ok: false,
      status: "offline",
      source: "Anime1v",
      baseUrl: ANIME1V_API,
      providers: ANIME1V_PROVIDERS,
      needsApiKey: true,
      error: error.message,
      note: "Start Anime1v locally with npm run dev on port 3001, then retry."
    }, 502);
  }
}

async function checkAnime1vHealth(apiKey = ANIME1V_API_KEY, timeoutMs = 2500) {
  try {
    const healthUrl = buildAnime1vUrl("/health", { apiKey });
    const response = await fetchWithTimeout(healthUrl, {
      headers: anime1vHeaders(apiKey)
    }, timeoutMs);
    return {
      ok: response.ok,
      status: response.status,
      response,
      error: response.ok ? "" : `HTTP ${response.status}`
    };
  } catch (error) {
    return {
      ok: false,
      status: "offline",
      error: error.message
    };
  }
}

function anime1vUnavailablePayload(extra = {}) {
  const quota = getAnime1vQuotaState();
  return {
    ok: true,
    source: quota.blocked ? "Anime1v (Daily quota reached)" : "Anime1v (Unavailable)",
    count: 0,
    totalResults: 0,
    items: [],
    providers: [],
    error: extra.error || quota.message || "",
    query: extra.query || "",
    quota,
    note: quota.blocked
      ? `${quota.message} ZenkaiTV is keeping Anime1v paused and will continue using AniPub/JIMOV until it resets.`
      : `Anime1v is optional and is not reachable at ${ANIME1V_API}. Start it with npm run dev in your anime1v-api folder, then refresh ZenkaiTV.`
  };
}

async function handleAnime1vEpisodes(reqUrl, response) {
  const animeUrl = reqUrl.searchParams.get("url");
  const provider = reqUrl.searchParams.get("provider") || "animeav1.com";
  const apiKey = reqUrl.searchParams.get("apiKey") || ANIME1V_API_KEY;

  if (!animeUrl) {
    sendJson(response, { ok: false, error: "Missing anime URL" }, 400);
    return;
  }
  if (HOSTED_RUNTIME && isLoopbackUrl(ANIME1V_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Anime1v", ANIME1V_API, "ANIME1V_API"), 503);
    return;
  }

  try {
    const quota = getAnime1vQuotaState();
    if (quota.blocked) {
      sendJson(response, {
        ok: false,
        source: "Anime1v",
        status: "quota",
        error: quota.message,
        quota,
        episodes: [],
        note: "Anime1v episode fetching is paused so it does not keep spending failed requests."
      }, 429);
      return;
    }
    const infoUrl = buildAnime1vUrl("/api/v1/anime/info", { url: animeUrl, domain: provider, apiKey });
    const infoResponse = await fetchWithTimeout(infoUrl, {
      headers: anime1vHeaders(apiKey)
    }, 15000);
    if (!infoResponse.ok) {
      const apiError = await anime1vHttpError(infoResponse);
      throw new Error(`Failed to get anime info: ${apiError.message}`);
    }
    const infoPayload = await infoResponse.json();
    const info = unwrapAnime1vData(infoPayload);
    const extractedEpisodes = extractAnime1vEpisodes(info);
    const episodeCount = parseEpisodeCount(info.episodes || info.episodeCount || info.totalEpisodes || info.total_episodes) || 50;
    const episodeUrls = (extractedEpisodes.length
      ? extractedEpisodes
      : Array.from({ length: Math.min(episodeCount, ANIME1V_MAX_EPISODES) }, (_, index) => ({
        number: index + 1,
        title: `Episode ${index + 1}`,
        url: buildAnime1vEpisodeUrl(animeUrl, index + 1),
        thumbnail: info.image || info.poster || info.cover || ""
      }))
    ).slice(0, ANIME1V_MAX_EPISODES);
    const episodes = episodeUrls.map((episode, index) => normalizeAnime1vSearchEpisode(
      episode,
      {
        id: info.id || info._id || info.slug || animeUrl,
        title: info.title || info.name || "",
        image: info.image || info.poster || info.cover || ""
      },
      provider,
      index
    )).filter(Boolean);

    sendJson(response, {
      ok: true,
      source: "Anime1v",
      animeId: info.id || info._id || info.slug || animeUrl,
      title: info.title || info.name || "",
      image: bestAnime1vImage(info),
      banner: info.banner || info.backdrop || bestAnime1vImage(info),
      description: cleanDescription(info.synopsis || info.description || info.DescripTion || info.Description || ""),
      totalEpisodes: episodeUrls.length,
      count: episodes.length,
      episodes,
      defaultLanguage: {
        audio: "japanese",
        subtitles: "spanish"
      },
      provider
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "Anime1v", error: error.message }, 502);
  }
}

function buildAnime1vEpisodeUrl(animeUrl, episodeNumber) {
  const clean = String(animeUrl || "").replace(/\/$/, "");
  if (!clean) return "";
  return `${clean}/ver/${episodeNumber}`;
}

async function handleAnime1vStream(reqUrl, response) {
  const episodeUrl = reqUrl.searchParams.get("url");
  const provider = reqUrl.searchParams.get("provider") || "animeav1.com";
  const quality = reqUrl.searchParams.get("quality") || "720p";
  const apiKey = reqUrl.searchParams.get("apiKey") || ANIME1V_API_KEY;

  if (!episodeUrl) {
    sendJson(response, { ok: false, error: "Missing episode URL" }, 400);
    return;
  }
  if (HOSTED_RUNTIME && isLoopbackUrl(ANIME1V_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Anime1v", ANIME1V_API, "ANIME1V_API"), 503);
    return;
  }

  try {
    const quota = getAnime1vQuotaState();
    if (quota.blocked) {
      sendJson(response, {
        ok: false,
        source: "Anime1v",
        status: "quota",
        error: quota.message,
        quota,
        note: "Anime1v stream fetching is paused until the daily quota resets."
      }, 429);
      return;
    }
    const episodeData = await fetchAnime1vEpisodeStream(episodeUrl, provider, apiKey);
    const streams = extractAnime1vStreams(episodeData);
    const stream = pickAnime1vStream(streams, quality);
    const directUrl = pickAnime1vDirectUrl(episodeData, stream);
    const embedUrl = extractAnime1vEmbedUrl(episodeData);
    const sourceOptions = streams
      .map((candidate, index) => {
        const videoUrl = pickAnime1vDirectUrl(candidate);
        if (!videoUrl) return null;
        return {
          id: `anime1v-${provider}-${candidate.quality || index + 1}`,
          label: `${provider}${candidate.quality ? ` ${candidate.quality}` : ""}`,
          type: "direct",
          videoUrl,
          downloadUrl: candidate.downloadUrl || candidate.download || candidate.file || videoUrl
        };
      })
      .filter(Boolean);
    sendJson(response, {
      ok: true,
      source: "Anime1v",
      videoUrl: directUrl,
      streamUrl: stream?.streamUrl || "",
      file: stream?.file || "",
      externalUrl: embedUrl,
      externalType: embedUrl ? "iframe" : "",
      sourceOptions,
      downloadUrl: stream?.downloadUrl || stream?.download || stream?.file || directUrl,
      subtitles: normalizeAnime1vSubtitlePayload(episodeData.subtitles),
      audioTrack: "japanese",
      subtitleTrack: "spanish",
      availableAudio: ["japanese"],
      availableSubs: ["spanish", "none"],
      defaultAudio: "japanese",
      defaultSubs: "spanish",
      quality: stream?.quality || "unknown",
      provider
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "Anime1v", error: error.message }, 502);
  }
}

async function handleConsumetHealth(response) {
  if (HOSTED_RUNTIME && isLoopbackUrl(CONSUMET_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Consumet KickAssAnime", CONSUMET_API, "CONSUMET_API"), 503);
    return;
  }
  try {
    const payload = await consumetRequest(`/anime/${CONSUMET_PROVIDER}/naruto`, { page: 1 }, 6000);
    sendJson(response, {
      ok: true,
      source: "Consumet KickAssAnime",
      baseUrl: CONSUMET_API,
      provider: CONSUMET_PROVIDER,
      results: Array.isArray(payload.results) ? payload.results.length : 0,
      note: "Self-host Consumet with Docker on port 3000 for local playback."
    });
  } catch (error) {
    sendJson(response, consumetUnavailablePayload(error), 503);
  }
}

// Shared Consumet catalog fetch with in-memory cache for fast startup responses
async function fetchCachedConsumetCatalog(limit = CONSUMET_CATALOG_LIMIT) {
  if (consumetCatalogCache && consumetCatalogCacheAt && Date.now() - consumetCatalogCacheAt < CONSUMET_CATALOG_TTL_MS) {
    return consumetCatalogCache.slice(0, limit);
  }
  if (consumetCatalogPromise) {
    return (await consumetCatalogPromise).slice(0, limit);
  }
  consumetCatalogPromise = (async () => {
    const items = await searchConsumetSeeds(CONSUMET_CATALOG_SEEDS, {
      page: 1,
      pages: CONSUMET_SEARCH_PAGES,
      limit: CONSUMET_CATALOG_LIMIT
    });
    consumetCatalogCache = items;
    consumetCatalogCacheAt = Date.now();
    log("info", `Consumet catalog cached: ${items.length} items`);
    return items;
  })().finally(() => { consumetCatalogPromise = null; });
  return (await consumetCatalogPromise).slice(0, limit);
}

async function handleConsumetCatalog(reqUrl, response) {
  if (HOSTED_RUNTIME && isLoopbackUrl(CONSUMET_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Consumet KickAssAnime", CONSUMET_API, "CONSUMET_API"), 503);
    return;
  }
  const limit = Math.max(1, Math.min(CONSUMET_CATALOG_LIMIT, Number(reqUrl.searchParams.get("limit") || CONSUMET_CATALOG_LIMIT)));
  const page = Math.max(1, Number(reqUrl.searchParams.get("page") || 1) || 1);
  const query = reqUrl.searchParams.get("q") || reqUrl.searchParams.get("query");
  try {
    let items;
    if (query) {
      // Search ΓÇö bypass cache, hit Consumet directly
      const pages = Math.max(1, Math.min(CONSUMET_SEARCH_PAGES, Number(reqUrl.searchParams.get("pages") || 2)));
      items = await searchConsumetSeeds([query], { page, pages, limit });
    } else {
      // Catalog ΓÇö serve from pre-warmed cache
      items = await fetchCachedConsumetCatalog(limit);
    }
    sendJson(response, {
      ok: true,
      source: "Consumet KickAssAnime",
      provider: CONSUMET_PROVIDER,
      count: items.length,
      totalResults: items.length,
      page,
      hasMore: false,
      items
    });
  } catch (error) {
    sendJson(response, consumetUnavailablePayload(error), 503);
  }
}

async function handleConsumetSearch(reqUrl, response) {
  if (HOSTED_RUNTIME && isLoopbackUrl(CONSUMET_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Consumet KickAssAnime", CONSUMET_API, "CONSUMET_API"), 503);
    return;
  }
  const query = reqUrl.searchParams.get("q") || reqUrl.searchParams.get("query");
  const page = Math.max(1, Number(reqUrl.searchParams.get("page") || 1) || 1);
  const limit = Math.max(1, Math.min(CONSUMET_CATALOG_LIMIT, Number(reqUrl.searchParams.get("limit") || 120)));
  const pages = Math.max(1, Math.min(CONSUMET_SEARCH_PAGES, Number(reqUrl.searchParams.get("pages") || 2)));
  if (!query) {
    sendJson(response, { ok: false, error: "Missing search query" }, 400);
    return;
  }
  try {
    const items = await searchConsumetSeeds([query], { page, pages, limit });
    sendJson(response, {
      ok: true,
      source: "Consumet KickAssAnime",
      provider: CONSUMET_PROVIDER,
      count: items.length,
      totalResults: items.length,
      page,
      items
    });
  } catch (error) {
    sendJson(response, consumetUnavailablePayload(error), 503);
  }
}

async function searchConsumetSeeds(seeds, { page = 1, pages = 1, limit = 120 } = {}) {
  const byId = new Map();
  for (const seed of seeds) {
    for (let offset = 0; offset < pages && byId.size < limit; offset += 1) {
      const currentPage = page + offset;
      const payload = await consumetRequest(`/anime/${CONSUMET_PROVIDER}/${encodeURIComponent(seed)}`, { page: currentPage });
      const results = Array.isArray(payload?.results) ? payload.results : [];
      results.forEach((item) => {
        const normalized = normalizeConsumetCatalogItem(item);
        if (normalized?.consumetId && !byId.has(normalized.consumetId)) byId.set(normalized.consumetId, normalized);
      });
      if (!payload?.hasNextPage || results.length === 0) break;
      await wait(90);
    }
  }
  return [...byId.values()].slice(0, limit);
}

async function handleConsumetInfo(reqUrl, response) {
  if (HOSTED_RUNTIME && isLoopbackUrl(CONSUMET_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Consumet KickAssAnime", CONSUMET_API, "CONSUMET_API"), 503);
    return;
  }
  const id = reqUrl.searchParams.get("id") || reqUrl.searchParams.get("url");
  if (!id) {
    sendJson(response, { ok: false, error: "Missing KickAssAnime id" }, 400);
    return;
  }
  try {
    const info = await consumetRequest(`/anime/${CONSUMET_PROVIDER}/info`, { id });
    const seasonNumber = extractSeasonNumber(info.title || "", 1);
    const episodes = (Array.isArray(info.episodes) ? info.episodes : [])
      .map((episode, index) => normalizeConsumetEpisode(episode, info, index));
    sendJson(response, {
      ok: true,
      source: "Consumet KickAssAnime",
      provider: CONSUMET_PROVIDER,
      id: info.id || id,
      consumetId: info.id || id,
      title: info.title || "",
      image: info.image || "",
      banner: info.cover || info.image || "",
      description: cleanDescription(info.description || ""),
      genres: info.genres || [],
      totalEpisodes: info.totalEpisodes || episodes.length,
      hasSpanishSubtitles: true,
      defaultAudio: "japanese",
      defaultSubs: "spanish",
      episodes: repairServerEpisodes(episodes, seasonNumber)
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "Consumet KickAssAnime", error: error.message }, 502);
  }
}

async function handleConsumetServers(reqUrl, response) {
  if (HOSTED_RUNTIME && isLoopbackUrl(CONSUMET_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Consumet KickAssAnime", CONSUMET_API, "CONSUMET_API"), 503);
    return;
  }
  const episodeId = reqUrl.searchParams.get("episodeId") || reqUrl.searchParams.get("id");
  if (!episodeId) {
    sendJson(response, { ok: false, error: "Missing episodeId" }, 400);
    return;
  }
  try {
    const servers = await consumetRequest(`/anime/${CONSUMET_PROVIDER}/servers`, { episodeId });
    sendJson(response, {
      ok: true,
      source: "Consumet KickAssAnime",
      episodeId,
      servers: Array.isArray(servers) ? servers : []
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "Consumet KickAssAnime", error: error.message }, 502);
  }
}

async function handleConsumetWatch(reqUrl, response) {
  if (HOSTED_RUNTIME && isLoopbackUrl(CONSUMET_API)) {
    sendJson(response, hostedLoopbackBlockedPayload("Consumet KickAssAnime", CONSUMET_API, "CONSUMET_API"), 503);
    return;
  }
  const episodeId = reqUrl.searchParams.get("episodeId") || reqUrl.searchParams.get("id");
  const server = reqUrl.searchParams.get("server") || "";
  if (!episodeId) {
    sendJson(response, { ok: false, error: "Missing episodeId" }, 400);
    return;
  }
  try {
    const payload = await consumetRequest(`/anime/${CONSUMET_PROVIDER}/watch`, { episodeId, server });
    const sources = Array.isArray(payload.sources) ? payload.sources : [];
    const subtitles = normalizeConsumetSubtitles(payload.subtitles);
    const best = pickBestConsumetSource(sources);
    const sourceOptions = sources.map((source, index) => ({
      id: `consumet-${normalizeTitle(server || source.quality || String(index + 1))}`,
      label: `KickAssAnime ${server || source.quality || index + 1}`,
      type: "direct",
      videoUrl: source.url,
      downloadUrl: source.url
    })).filter((source) => source.videoUrl);
    const hasSpanish = subtitles.some((track) => isSpanishLanguage(track.language || track.label));
    sendJson(response, {
      ok: true,
      source: "Consumet KickAssAnime",
      server: server || "KickAssAnime",
      videoUrl: best?.url || "",
      streamUrl: best?.url || "",
      file: best?.url || "",
      isM3U8: Boolean(best?.isM3U8 || /\.m3u8($|\?)/i.test(best?.url || "")),
      headers: payload.headers || {},
      subtitles,
      availableAudio: ["japanese"],
      availableSubs: hasSpanish ? ["spanish", "english", "spanish-translated", "none"] : ["spanish-translated", "english", "none"],
      defaultAudio: "japanese",
      defaultSubs: hasSpanish ? "spanish" : "spanish-translated",
      hasSpanishSubtitles: hasSpanish,
      subtitleWarning: hasSpanish ? "" : "KickAssAnime did not return a Spanish subtitle file for this server. ZenkaiTV can translate available subtitles to Spanish.",
      sourceOptions
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "Consumet KickAssAnime", error: error.message }, 502);
  }
}

async function consumetRequest(pathname, params = {}, timeout = CONSUMET_TIMEOUT_MS) {
  const url = new URL(pathname.replace(/^\/+/, "/"), CONSUMET_API);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  });
  const response = await fetchWithTimeout(url.toString(), { headers: { Accept: "application/json" } }, timeout);
  if (!response.ok) throw new Error(`Consumet HTTP ${response.status}`);
  return response.json();
}

function normalizeConsumetCatalogItem(item = {}) {
  const id = item.id || item.slug || item.url || "";
  const title = item.title || item.name || "";
  if (!id || !title) return null;
  return {
    id: `consumet-kaa-${normalizeTitle(id) || normalizeTitle(title)}`,
    consumetId: id,
    title,
    episode: item.totalEpisodes || "?",
    genre: "anime",
    genres: [],
    source: "Consumet KickAssAnime",
    image: item.image || "",
    banner: item.image || "",
    description: item.otherName || "KickAssAnime via self-hosted Consumet. Japanese audio with Spanish subtitles when the selected server provides them.",
    siteUrl: id,
    consumetUrl: id,
    episodeEndpoint: "/api/consumet/kickassanime/info",
    streamEndpoint: "/api/consumet/kickassanime/watch",
    provider: CONSUMET_PROVIDER,
    type: item.type || "Anime",
    subOrDub: item.subOrDub || "sub",
    status: item.status || "",
    totalEpisodes: item.totalEpisodes || null,
    hasSpanishSubtitles: true,
    day: "Local",
    time: "",
    colors: ["#56e0c2", "#261d47"],
    seasons: [],
    episodes: []
  };
}

function normalizeConsumetEpisode(episode = {}, info = {}, index = 0) {
  const number = Number(episode.number || episode.episode || index + 1) || index + 1;
  const season = extractSeasonNumber(info.title || "", 1);
  const episodeId = episode.id || episode.url || "";
  return {
    id: `consumet-kaa-${normalizeTitle(info.id || info.title)}-${number}`,
    consumetEpisodeId: episodeId,
    title: episode.title || `Episode ${number}`,
    season,
    episode: number,
    number,
    poster: episode.image || info.image || "",
    server: "Consumet KickAssAnime",
    streamResolver: episodeId ? {
      type: "consumet-kickassanime",
      endpoint: `/api/consumet/kickassanime/watch?episodeId=${encodeURIComponent(episodeId)}`
    } : null,
    sourceOptions: episodeId ? buildConsumetSourceOptions(episodeId) : [],
    availableAudio: ["japanese"],
    availableSubs: ["spanish", "spanish-translated", "english", "none"],
    defaultAudio: "japanese",
    defaultSubs: "spanish",
    hasSpanishSubtitles: true,
    locked: !episodeId
  };
}

function buildConsumetSourceOptions(episodeId) {
  return ["VidStreaming", "BirdStream", "DuckStream", "CatStream"].map((server, index) => ({
    id: `consumet-kaa-${normalizeTitle(server)}`,
    label: `KickAssAnime ${index + 1}`,
    type: "resolver",
    streamResolver: {
      type: "consumet-kickassanime",
      endpoint: `/api/consumet/kickassanime/watch?episodeId=${encodeURIComponent(episodeId)}&server=${encodeURIComponent(server)}`
    }
  }));
}

function normalizeConsumetSubtitles(subtitles = []) {
  if (!Array.isArray(subtitles)) return [];
  return subtitles.map((track) => {
    if (typeof track === "string") return { url: track, language: "", label: "Subtitles" };
    const url = track.url || track.file || track.src || track.href;
    if (!url) return null;
    const label = track.lang || track.language || track.label || track.name || "Subtitles";
    const normalized = normalizeLanguageName(label);
    return {
      url,
      language: normalized === "spanish" ? "es" : normalized === "english" ? "en" : String(label).toLowerCase(),
      label,
      default: normalized === "spanish"
    };
  }).filter(Boolean).sort((a, b) => Number(b.default) - Number(a.default));
}

function pickBestConsumetSource(sources = []) {
  return [...sources]
    .filter((source) => source?.url)
    .sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality))[0] || null;
}

function qualityRank(value = "") {
  const match = String(value).match(/(\d{3,4})/);
  return match ? Number(match[1]) : 0;
}

function consumetUnavailablePayload(error) {
  return {
    ok: false,
    source: "Consumet KickAssAnime",
    baseUrl: CONSUMET_API,
    error: error?.message || "Consumet is unavailable",
    note: "Consumet is self-hosted. Start it with: docker run -p 3000:3000 riimuru/consumet-api"
  };
}

async function handleRapidAnimeHealth(response) {
  if (!isRapidAnimeConfigured()) {
    sendJson(response, {
      ok: false,
      status: "not_configured",
      source: "RapidAPI Anime Streaming",
      needsApiKey: !RAPIDAPI_ANIME_KEY,
      needsHost: !RAPIDAPI_ANIME_HOST,
      note: "Set RAPIDAPI_ANIME_KEY and RAPIDAPI_ANIME_HOST in .env.local, then restart ZenkaiTV."
    }, 503);
    return;
  }

  try {
    const startedAt = Date.now();
    const payload = await fetchRapidAnimeJson("/recent-episodes", { limit: 1 });
    const sample = extractRapidAnimeItems(payload).length;
    sendJson(response, {
      ok: true,
      status: "ok",
      source: "RapidAPI Anime Streaming",
      host: RAPIDAPI_ANIME_HOST,
      sampleCount: sample,
      latencyMs: Date.now() - startedAt,
      defaults: {
        audio: "japanese",
        subtitles: "spanish"
      }
    });
  } catch (error) {
    sendJson(response, {
      ok: false,
      status: "degraded",
      source: "RapidAPI Anime Streaming",
      host: RAPIDAPI_ANIME_HOST,
      error: error.message
    }, 502);
  }
}

// Shared RapidAPI catalog fetch with in-memory cache for fast startup responses
async function fetchCachedRapidCatalog(limit = RAPIDAPI_ANIME_CATALOG_LIMIT) {
  if (rapidCatalogCache && rapidCatalogCacheAt && Date.now() - rapidCatalogCacheAt < RAPID_CATALOG_TTL_MS) {
    return rapidCatalogCache.slice(0, limit);
  }
  const payload = await fetchRapidAnimeJson("/recent-episodes", { page: 1, limit: RAPIDAPI_ANIME_CATALOG_LIMIT });
  const items = extractRapidAnimeItems(payload)
    .map((item, index) => normalizeRapidAnimeShow(item, index))
    .filter(Boolean)
    .slice(0, RAPIDAPI_ANIME_CATALOG_LIMIT);
  rapidCatalogCache = items;
  rapidCatalogCacheAt = Date.now();
  log("info", `RapidAPI catalog cached: ${items.length} items`);
  return items.slice(0, limit);
}

async function handleRapidAnimeCatalog(reqUrl, response) {
  if (!isRapidAnimeConfigured()) {
    sendJson(response, rapidAnimeUnavailablePayload(), 503);
    return;
  }

  const limit = Math.max(1, Math.min(RAPIDAPI_ANIME_CATALOG_LIMIT, Number(reqUrl.searchParams.get("limit") || RAPIDAPI_ANIME_CATALOG_LIMIT)));
  const page = Math.max(1, Number(reqUrl.searchParams.get("page") || 1));
  const mode = reqUrl.searchParams.get("mode") || "recent";

  try {
    let items, totalResults, nextPage;

    // Page 1 of the default "recent" catalog is served from the pre-warmed cache
    if (page === 1 && mode === "recent") {
      items = await fetchCachedRapidCatalog(limit);
      totalResults = items.length;
      nextPage = null;
    } else {
      const endpoint = mode === "top-airing"
        ? "/top-airing"
        : mode === "spotlight"
          ? "/spotlight"
          : "/recent-episodes";
      const payload = await fetchRapidAnimeJson(endpoint, { page, limit });
      const rawItems = extractRapidAnimeItems(payload);
      items = rawItems.map((item, index) => normalizeRapidAnimeShow(item, index)).filter(Boolean).slice(0, limit);
      totalResults = Number(payload.total || payload.totalResults || payload.totalPages || payload.data?.total || 0) || items.length;
      nextPage = inferRapidNextPage(payload, page, items.length);
    }

    sendJson(response, {
      ok: true,
      source: "RapidAPI Anime Streaming",
      host: RAPIDAPI_ANIME_HOST,
      count: items.length,
      totalResults,
      page,
      nextPage,
      hasMore: Boolean(nextPage),
      items
    });
  } catch (error) {
    sendJson(response, {
      ok: false,
      source: "RapidAPI Anime Streaming",
      host: RAPIDAPI_ANIME_HOST,
      count: 0,
      totalResults: 0,
      items: [],
      error: error.message
    }, 502);
  }
}

async function handleRapidAnimeSearch(reqUrl, response) {
  if (!isRapidAnimeConfigured()) {
    sendJson(response, rapidAnimeUnavailablePayload(), 503);
    return;
  }

  const query = reqUrl.searchParams.get("q") || reqUrl.searchParams.get("query") || "";
  if (!query.trim()) {
    sendJson(response, { ok: false, error: "Missing search query" }, 400);
    return;
  }

  try {
    const payload = await fetchRapidAnimeJson(`/search/${encodeURIComponent(query)}`);
    const rawItems = extractRapidAnimeItems(payload);
    const items = rawItems.map((item, index) => normalizeRapidAnimeShow(item, index)).filter(Boolean);
    sendJson(response, {
      ok: true,
      source: "RapidAPI Anime Streaming",
      count: items.length,
      items
    });
  } catch (error) {
    sendJson(response, {
      ok: false,
      source: "RapidAPI Anime Streaming",
      count: 0,
      items: [],
      error: error.message
    }, 502);
  }
}

async function handleRapidAnimeInfo(reqUrl, response) {
  if (!isRapidAnimeConfigured()) {
    sendJson(response, rapidAnimeUnavailablePayload(), 503);
    return;
  }

  const animeId = reqUrl.searchParams.get("id") || reqUrl.searchParams.get("animeId") || reqUrl.searchParams.get("url");
  if (!animeId) {
    sendJson(response, { ok: false, error: "Missing anime id" }, 400);
    return;
  }

  try {
    const payload = await fetchRapidAnimeJson(`/info/${encodeURIComponent(animeId)}`);
    const info = unwrapRapidAnimeData(payload);
    const show = normalizeRapidAnimeShow(info, 0) || {};
    const rawEpisodes = extractRapidAnimeEpisodes(info);
    const episodes = repairEpisodeGaps(rawEpisodes.map((episode, index) => normalizeRapidAnimeEpisode(episode, show, index)).filter(Boolean), { season: 1 });
    sendJson(response, {
      ok: true,
      source: "RapidAPI Anime Streaming",
      animeId,
      title: show.title || info.title || info.name || "",
      image: show.image || "",
      banner: show.banner || "",
      description: show.description || "",
      totalEpisodes: episodes.length,
      count: episodes.length,
      episodes,
      seasons: [{ season: 1, title: "Season 1", episodes }],
      defaultLanguage: {
        audio: "japanese",
        subtitles: "spanish"
      }
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "RapidAPI Anime Streaming", error: error.message }, 502);
  }
}

async function handleRapidAnimeWatch(reqUrl, response) {
  if (!isRapidAnimeConfigured()) {
    sendJson(response, rapidAnimeUnavailablePayload(), 503);
    return;
  }

  const episodeId = reqUrl.searchParams.get("episodeId") || reqUrl.searchParams.get("id") || reqUrl.searchParams.get("url");
  if (!episodeId) {
    sendJson(response, { ok: false, error: "Missing episode id" }, 400);
    return;
  }

  try {
    const payload = await fetchRapidAnimeJson(`/watch/${encodeURIComponent(episodeId)}`);
    const stream = normalizeRapidAnimeStreamPayload(payload);
    sendJson(response, {
      ok: true,
      source: "RapidAPI Anime Streaming",
      episodeId,
      ...stream
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "RapidAPI Anime Streaming", error: error.message }, 502);
  }
}

function isRapidAnimeConfigured() {
  return Boolean(RAPIDAPI_ANIME_KEY && RAPIDAPI_ANIME_HOST && RAPIDAPI_ANIME_BASE);
}

function rapidAnimeUnavailablePayload() {
  return {
    ok: true,
    source: "RapidAPI Anime Streaming (Not configured)",
    count: 0,
    totalResults: 0,
    items: [],
    needsApiKey: !RAPIDAPI_ANIME_KEY,
    needsHost: !RAPIDAPI_ANIME_HOST,
    note: "Add RAPIDAPI_ANIME_KEY and RAPIDAPI_ANIME_HOST to .env.local. The key is intentionally not stored in committed code."
  };
}

async function fetchRapidAnimeJson(pathname, params = {}) {
  const url = new URL(pathname, RAPIDAPI_ANIME_BASE);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  });
  const upstream = await fetchWithTimeout(url.toString(), {
    headers: {
      "Accept": "application/json",
      "X-RapidAPI-Key": RAPIDAPI_ANIME_KEY,
      "X-RapidAPI-Host": RAPIDAPI_ANIME_HOST
    }
  }, RAPIDAPI_ANIME_TIMEOUT_MS);
  if (!upstream.ok) {
    const body = await upstream.text().catch(() => "");
    throw new Error(`RapidAPI HTTP ${upstream.status}${body ? `: ${body.slice(0, 180)}` : ""}`);
  }
  const payload = await upstream.json();
  const upstreamError = payload?.error || payload?.message?.error || payload?.data?.error;
  if (upstreamError && !extractRapidAnimeItems(payload).length) {
    throw new Error(String(upstreamError).slice(0, 240));
  }
  return payload;
}

function unwrapRapidAnimeData(payload) {
  if (Array.isArray(payload)) return payload;
  return payload?.data?.anime
    || payload?.data?.info
    || payload?.data
    || payload?.anime
    || payload?.result
    || payload;
}

function extractRapidAnimeItems(payload) {
  if (Array.isArray(payload)) return payload;
  const candidates = [
    payload?.items,
    payload?.results,
    payload?.anime,
    payload?.animes,
    payload?.episodes,
    payload?.recentEpisodes,
    payload?.topAiring,
    payload?.spotlight,
    payload?.data,
    payload?.data?.items,
    payload?.data?.results,
    payload?.data?.anime,
    payload?.data?.animes,
    payload?.data?.episodes,
    payload?.data?.recentEpisodes,
    payload?.data?.topAiring,
    payload?.data?.spotlight
  ];
  return candidates.find(Array.isArray) || [];
}

function inferRapidNextPage(payload, page, count) {
  if (payload.nextPage) return payload.nextPage;
  if (payload.hasNextPage || payload.hasMore || payload.data?.hasNextPage || payload.data?.hasMore) return page + 1;
  const totalPages = Number(payload.totalPages || payload.pages || payload.data?.totalPages || payload.data?.pages || 0);
  if (totalPages && page < totalPages) return page + 1;
  return count >= 20 ? page + 1 : null;
}

function normalizeRapidAnimeShow(item, index = 0) {
  const title = item.title || item.name || item.animeTitle || item.animeName || item.jname || item.english || item.native;
  if (!title) return null;
  const animeId = item.id || item.animeId || item.anime_id || item.slug || item.url || item.href || normalizeTitle(title);
  const image = normalizeRapidImage(item.image || item.poster || item.cover || item.img || item.thumbnail || item.animeImg);
  const genres = normalizeGenreList(item.genres || item.genre || item.tags || ["anime"]);
  const rawEpisodes = extractRapidAnimeEpisodes(item);
  const episodes = rawEpisodes.map((episode, episodeIndex) => normalizeRapidAnimeEpisode(episode, item, episodeIndex)).filter(Boolean);
  const latestEpisodeId = item.episodeId || item.episode_id || item.id || "";
  const episodeCount = parseEpisodeCount(item.episodes || item.totalEpisodes || item.total_episodes || item.latestEpisode || item.episodeNumber)
    || episodes.length
    || parseEpisodeCount(item.episode)
    || "?";
  const fallbackEpisode = latestEpisodeId && !episodes.length ? [normalizeRapidAnimeEpisode({
    id: latestEpisodeId,
    episodeId: latestEpisodeId,
    number: parseEpisodeCount(item.episodeNumber || item.episode) || 1,
    title: item.episodeTitle || `Episode ${parseEpisodeCount(item.episodeNumber || item.episode) || 1}`
  }, item, 0)] : [];
  const normalizedEpisodes = episodes.length ? episodes : fallbackEpisode.filter(Boolean);

  return {
    id: `rapid-anime-${animeId || index}`,
    rapidAnimeId: animeId,
    aliases: [item.id, item.animeId, item.slug, item.url].filter(Boolean),
    title,
    episode: episodeCount,
    genre: pickGenre(genres),
    genres,
    day: item.day || item.releaseDate || "Online",
    time: item.time || "",
    colors: ["#40dfc2", "#7c5cff"],
    score: normalizeScore(item.score || item.rating || item.malScore),
    source: "RapidAPI Anime Streaming",
    image,
    banner: normalizeRapidImage(item.banner || item.backdrop || item.coverImage || image),
    siteUrl: item.url || item.href || "",
    description: cleanDescription(item.description || item.synopsis || item.overview || "Streaming source with direct HLS/M3U8 support when provided by the API."),
    episodeEndpoint: "/api/rapid-anime/info",
    streamEndpoint: "/api/rapid-anime/watch",
    videoUrl: "",
    seasons: normalizedEpisodes.length ? [{ season: 1, title: "Season 1", episodes: repairEpisodeGaps(normalizedEpisodes, { season: 1 }) }] : [],
    episodes: normalizedEpisodes
  };
}

function normalizeRapidAnimeEpisode(episode, show = {}, index = 0) {
  if (!episode) return null;
  const episodeId = typeof episode === "string"
    ? episode
    : episode.id || episode.episodeId || episode.episode_id || episode.url || episode.href || "";
  const number = Number(typeof episode === "object"
    ? episode.number || episode.episode || episode.episodeNumber || episode.ep || index + 1
    : index + 1) || index + 1;
  const directUrl = typeof episode === "object" ? pickRapidDirectUrl(episode) : "";
  const subtitles = typeof episode === "object" ? normalizeRapidSubtitlePayload(episode.subtitles || episode.tracks || episode.captions) : [];
  const hasSpanish = subtitles.some((track) => normalizeLanguageName(track.language || track.label) === "spanish");
  const hasEnglish = subtitles.some((track) => normalizeLanguageName(track.language || track.label) === "english");
  return {
    id: `rapid-anime-${show.id || show.rapidAnimeId || normalizeTitle(show.title || show.name || "anime")}-${number}`,
    title: typeof episode === "object" ? episode.title || episode.name || `Episode ${number}` : `Episode ${number}`,
    season: typeof episode === "object" ? episode.season || episode.seasonNumber || 1 : 1,
    episode: number,
    poster: show.image || show.poster || show.cover || "",
    videoUrl: directUrl,
    streamResolver: episodeId ? {
      type: "rapid-anime",
      endpoint: `/api/rapid-anime/watch?episodeId=${encodeURIComponent(episodeId)}`
    } : null,
    sourceOptions: typeof episode === "object" ? normalizeRapidSourceOptions(episode) : [],
    subtitles,
    hasSpanishSubtitles: hasSpanish,
    availableAudio: ["japanese"],
    availableSubs: hasSpanish ? ["spanish", "none"] : hasEnglish ? ["spanish-translated", "english", "none"] : ["spanish", "none"],
    defaultAudio: "japanese",
    defaultSubs: hasSpanish ? "spanish" : hasEnglish ? "spanish-translated" : "spanish",
    server: hasSpanish ? "RapidAPI Anime Streaming" : "RapidAPI Anime Streaming (Spanish subs not confirmed)",
    locked: !(directUrl || episodeId)
  };
}

function extractRapidAnimeEpisodes(payload) {
  const info = unwrapRapidAnimeData(payload);
  if (!info || Array.isArray(info)) return [];
  return [
    info.episodes,
    info.episodeList,
    info.ep,
    info.data?.episodes,
    info.data?.episodeList
  ].find(Array.isArray) || [];
}

function normalizeRapidAnimeStreamPayload(payload) {
  const data = unwrapRapidAnimeData(payload);
  const directUrl = pickRapidDirectUrl(data);
  const sourceOptions = normalizeRapidSourceOptions(data);
  const subtitles = normalizeRapidSubtitlePayload(data?.subtitles || data?.tracks || data?.captions || payload?.subtitles || payload?.tracks);
  const spanishTrack = subtitles.find((track) => normalizeLanguageName(track.language || track.label) === "spanish");
  const englishTrack = subtitles.find((track) => normalizeLanguageName(track.language || track.label) === "english");
  return {
    videoUrl: directUrl,
    streamUrl: directUrl,
    file: directUrl,
    sourceOptions,
    downloadUrl: sourceOptions.find((source) => source.downloadUrl)?.downloadUrl || directUrl,
    subtitles,
    hasSpanishSubtitles: Boolean(spanishTrack),
    spanishSubtitleRequired: true,
    subtitleWarning: spanishTrack ? "" : "Spanish subtitles were not returned by this API response.",
    availableAudio: ["japanese"],
    availableSubs: spanishTrack ? ["spanish", "none"] : englishTrack ? ["spanish-translated", "english", "none"] : ["spanish", "none"],
    defaultAudio: "japanese",
    defaultSubs: spanishTrack ? "spanish" : englishTrack ? "spanish-translated" : "spanish"
  };
}

function normalizeRapidSourceOptions(payload = {}) {
  const sources = [
    payload.sources,
    payload.streams,
    payload.videos,
    payload.files,
    payload.data?.sources,
    payload.data?.streams,
    payload.data?.videos,
    payload.data?.files
  ].find(Array.isArray) || [];
  const direct = pickRapidDirectUrl(payload);
  const options = sources.map((source, index) => {
    const videoUrl = pickRapidDirectUrl(source);
    if (!videoUrl) return null;
    const label = source.server || source.name || source.quality || source.type || `Server ${index + 1}`;
    return {
      id: `rapid-${normalizeTitle(label) || index}`,
      label: `RapidAPI ${label}`,
      type: "direct",
      videoUrl,
      downloadUrl: source.downloadUrl || source.download || source.file || videoUrl
    };
  }).filter(Boolean);
  if (direct && !options.some((option) => option.videoUrl === direct)) {
    options.unshift({
      id: "rapid-direct",
      label: "RapidAPI Direct",
      type: "direct",
      videoUrl: direct,
      downloadUrl: payload.downloadUrl || payload.download || direct
    });
  }
  return options;
}

function pickRapidDirectUrl(payload = {}) {
  return payload?.videoUrl
    || payload?.streamUrl
    || payload?.file
    || payload?.url
    || payload?.m3u8
    || payload?.hls
    || payload?.source
    || payload?.data?.videoUrl
    || payload?.data?.streamUrl
    || payload?.data?.file
    || payload?.data?.m3u8
    || "";
}

function normalizeRapidSubtitlePayload(subtitles) {
  if (!subtitles) return [];
  const raw = Array.isArray(subtitles)
    ? subtitles
    : Object.entries(subtitles).map(([language, url]) => ({ language, url }));
  return raw.map((track) => {
    if (typeof track === "string") return { url: track, language: "", label: "Subtitles" };
    const url = track.url || track.file || track.src || track.href;
    if (!url) return null;
    const language = String(track.language || track.lang || track.srclang || track.label || track.name || "").toLowerCase();
    const normalized = normalizeLanguageName(language);
    return {
      url,
      language: normalized === "spanish" ? "es" : normalized === "english" ? "en" : language,
      label: track.label || track.name || languageName(language) || "Subtitles",
      default: normalized === "spanish"
    };
  }).filter(Boolean).sort((a, b) => Number(b.default) - Number(a.default));
}

function normalizeRapidImage(value = "") {
  const image = String(value || "").trim();
  if (!image) return "";
  if (/^https?:\/\//i.test(image)) return image;
  if (image.startsWith("//")) return `https:${image}`;
  if (image.startsWith("/") && RAPIDAPI_ANIME_BASE) {
    try {
      return new URL(image, RAPIDAPI_ANIME_BASE).toString();
    } catch (error) {
      return image;
    }
  }
  return image;
}

async function handleCheckUpdate(response) {
  if (!UPDATE_REPO_URL && !UPDATE_MANIFEST_URL) {
    sendJson(response, {
      ok: true,
      currentVersion: APP_VERSION,
      updateAvailable: false,
      message: "No GitHub update repository configured. Set UPDATE_REPO_URL or UPDATE_MANIFEST_URL."
    });
    return;
  }
  try {
    const manifest = await fetchUpdateManifest();
    const latestVersion = manifest.version || manifest.tag_name || APP_VERSION;
    sendJson(response, {
      ok: true,
      currentVersion: APP_VERSION,
      latestVersion,
      updateAvailable: compareVersions(latestVersion, APP_VERSION) > 0,
      releaseNotes: manifest.releaseNotes || manifest.body || "",
      manifest
    });
  } catch (error) {
    // An update manifest we cannot reach is not a server fault, and this runs on
    // every page load: it was posting a 502 to the console of every visitor for
    // a feature the web build does not even use. Same convention as
    // /api/anilist/media - answer 200 and say plainly that it is unavailable.
    sendJson(response, {
      ok: false,
      currentVersion: APP_VERSION,
      updateAvailable: false,
      unavailable: true,
      error: error.message
    });
  }
}

async function handleApplyUpdate(request, response) {
  if (request.method !== "POST") {
    sendJson(response, { ok: false, error: "Use POST to apply updates." }, 405);
    return;
  }
  try {
    if (!UPDATE_REPO_URL && !UPDATE_MANIFEST_URL) {
      sendJson(response, { ok: false, error: "No update repository is configured." }, 400);
      return;
    }
    // The list of files always comes from the configured repository. A list sent
    // with the request would let the sender choose what gets written here.
    const manifest = await fetchUpdateManifest();
    if (!Array.isArray(manifest.files) || !manifest.files.length) {
      sendJson(response, { ok: false, error: "Update manifest must include a files array." }, 400);
      return;
    }
    const preserved = readServerSettings();
    const backupDir = path.join(root, ".update-backup", String(Date.now()));
    fs.mkdirSync(backupDir, { recursive: true });
    const changed = [];
    try {
      for (const file of manifest.files) {
        const targetName = file.path || file.name;
        const fileUrl = file.url || file.rawUrl;
        if (!targetName || !fileUrl) continue;
        if (!/^https:\/\//i.test(fileUrl)) throw new Error("Updates must be downloaded over https");
        const target = safeWorkspacePath(targetName);
        const backup = path.join(backupDir, targetName);
        fs.mkdirSync(path.dirname(backup), { recursive: true });
        if (fs.existsSync(target)) fs.copyFileSync(target, backup);
        const fileResponse = await fetchWithTimeout(fileUrl, {}, 15000);
        if (!fileResponse.ok) throw new Error(`Failed to download ${targetName}`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(await fileResponse.arrayBuffer()));
        changed.push(targetName);
      }
      writeServerSettings(preserved);
      sendJson(response, { ok: true, applied: changed, version: manifest.version || manifest.tag_name || "unknown" });
    } catch (error) {
      rollbackFiles(backupDir);
      writeServerSettings(preserved);
      sendJson(response, { ok: false, rolledBack: true, error: error.message }, 500);
    }
  } catch (error) {
    sendJson(response, { ok: false, error: error.message }, 500);
  }
}

async function handleLanguagePreferences(request, response) {
  if (request.method === "GET") {
    sendJson(response, {
      ok: true,
      preferences: readServerSettings().languagePrefs || { audio: "japanese", subtitles: "spanish" }
    });
    return;
  }
  if (request.method !== "POST") {
    sendJson(response, { ok: false, error: "Use GET or POST." }, 405);
    return;
  }
  try {
    let body = {};
    try {
      body = await readJsonBody(request);
    } catch (_) {
      body = {};
    }
    const languagePrefs = {
      audio: body.audio || body.languagePrefs?.audio || "japanese",
      subtitles: body.subtitles || body.subs || body.languagePrefs?.subtitles || "spanish"
    };
    if (HOSTED_RUNTIME) {
      sendJson(response, { ok: true, preferences: languagePrefs });
      return;
    }
    const settings = readServerSettings();
    settings.languagePrefs = languagePrefs;
    writeServerSettings(settings);
    sendJson(response, { ok: true, preferences: settings.languagePrefs });
  } catch (error) {
    sendJson(response, {
      ok: true,
      preferences: { audio: "japanese", subtitles: "spanish" },
      warning: error.message
    });
  }
}

async function fetchUpdateManifest() {
  if (UPDATE_MANIFEST_URL) {
    const response = await fetchWithTimeout(UPDATE_MANIFEST_URL, {}, 12000);
    if (!response.ok) throw new Error(`Manifest HTTP ${response.status}`);
    return response.json();
  }
  const repo = UPDATE_REPO_URL.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  const response = await fetchWithTimeout(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "ZenkaiTV-Updater" }
  }, 12000);
  if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
  return response.json();
}

function compareVersions(a, b) {
  const left = String(a || "0.0.0").replace(/^v/i, "").split(".").map(Number);
  const right = String(b || "0.0.0").replace(/^v/i, "").split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] || 0) - (right[index] || 0);
    if (diff) return diff;
  }
  return 0;
}

function safeWorkspacePath(relativePath) {
  const target = path.resolve(root, relativePath);
  if (!target.startsWith(root + path.sep)) throw new Error("Unsafe update path");
  return target;
}

function rollbackFiles(backupDir) {
  if (!fs.existsSync(backupDir)) return;
  const files = walkFiles(backupDir);
  files.forEach((backupFile) => {
    const relative = path.relative(backupDir, backupFile);
    const target = safeWorkspacePath(relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(backupFile, target);
  });
}

function walkFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

function readServerSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  } catch (error) {
    return {
      favorites: [],
      languagePrefs: { audio: "japanese", subtitles: "spanish" },
      customSources: [],
      watchHistory: {},
      resumePositions: {}
    };
  }
}

function writeServerSettings(settings) {
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
}

function readPersistentCache(key, ttlMs) {
  try {
    const cachePath = persistentCachePath(key);
    if (!fs.existsSync(cachePath)) return null;
    const payload = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (!payload?.cachedAt || Date.now() - payload.cachedAt > ttlMs) return null;
    return payload;
  } catch (error) {
    log("warn", `Persistent cache read failed for ${key}: ${error.message}`);
    return null;
  }
}

function writePersistentCache(key, value) {
  try {
    fs.mkdirSync(SERVER_CACHE_DIR, { recursive: true });
    fs.writeFileSync(persistentCachePath(key), JSON.stringify({
      ...value,
      cachedAt: Date.now()
    }));
  } catch (error) {
    log("warn", `Persistent cache write failed for ${key}: ${error.message}`);
  }
}

function persistentCachePath(key) {
  const safeKey = String(key || "cache").replace(/[^a-z0-9._-]+/gi, "-").slice(0, 120);
  return path.join(SERVER_CACHE_DIR, `${safeKey}.json`);
}

async function handleAniPubCatalog(url, response, options = {}) {
  const totalCount = await fetchAniPubTotalCount().catch(() => 8000);
  const isPaged = url.searchParams.has("page") || url.searchParams.has("offset");
  const defaultLimit = isPaged ? 50 : options.all ? totalCount : 8000;
  const requestedLimit = Number(url.searchParams.get("limit") || defaultLimit);
  const limit = Math.max(1, Math.min(Number.isFinite(requestedLimit) ? requestedLimit : defaultLimit, totalCount, 12000));
  const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
  const offset = Math.max(0, Number(url.searchParams.get("offset") || ((page - 1) * limit)) || 0);
  const fetchLimit = isPaged ? Math.min(offset + limit, totalCount, 12000) : limit;

  try {
    const cached = getAniPubCatalogCache(fetchLimit);
    if (cached) {
      sendJson(response, shapeAniPubCatalogResponse(cached.items, totalCount, { limit, offset, page, isPaged, mode: options.all ? "all" : "catalog", cached: true }));
      return;
    }

    const rawItems = options.all
      ? await fetchAllAniPubCatalog(fetchLimit, totalCount)
      : await fetchAniPubCompleteCatalog(fetchLimit, totalCount);
    const items = rawItems
      .map(normalizeAniPubShow)
      .filter(Boolean)
      .slice(0, fetchLimit);

    const payload = shapeAniPubCatalogResponse(items, totalCount, { limit, offset, page, isPaged, mode: options.all ? "all" : "catalog" });
    anipubCatalogCache = { timestamp: Date.now(), payload };
    sendJson(response, payload);
  } catch (error) {
    sendJson(response, {
      ok: false,
      source: "AniPub",
      error: "AniPub catalog is unavailable right now.",
      note: "ZenkaiTV can use AniPub for catalog metadata. Playback still needs legal video URLs from an allowed source."
    }, 502);
  }
}

async function handleAniPubCatalogTotal(response) {
  try {
    const total = await fetchAniPubTotalCount();
    sendJson(response, {
      ok: true,
      source: "AniPub",
      total,
      note: "Estimated from the working /api/findbyrating paginated endpoint."
    });
  } catch (error) {
    sendJson(response, {
      ok: false,
      source: "AniPub",
      total: "unknown",
      error: error.message || "AniPub total count unavailable"
    }, 502);
  }
}

async function handleAniPubDebugPage(url, response) {
  const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
  const limit = Math.max(1, Math.min(Number(url.searchParams.get("limit") || 10) || 10, 100));
  try {
    const probe = await fetchAniPubCatalogPageProbe(page, limit);
    const payload = probe.payload || {};
    sendJson(response, {
      ok: true,
      requestedUrl: probe.requestedUrl,
      attemptedUrls: probe.attemptedUrls,
      itemsReturned: probe.items.length,
      responseKeys: Object.keys(payload),
      hasNextPage: Boolean(getAniPubNextPage(payload, page, probe.items)),
      nextPageValue: getAniPubNextPage(payload, page, probe.items),
      pagination: payload.pagination || payload.pageInfo || payload.page || null,
      totalFromApi: getAniPubTotalFromPayload(payload),
      sampleItem: probe.items[0] || null
    });
  } catch (error) {
    sendJson(response, {
      ok: false,
      page,
      limit,
      error: error.message || "AniPub debug page failed"
    }, 502);
  }
}

function shapeAniPubCatalogResponse(items, totalCount, { limit, offset, page, isPaged, mode, cached = false }) {
  const pageItems = isPaged ? items.slice(offset, offset + limit) : items.slice(0, limit);
  const hasMore = offset + pageItems.length < Math.min(totalCount || items.length, 12000);
  return {
    ok: true,
    source: "AniPub",
    count: pageItems.length,
    totalResults: Number(totalCount || items.length) || pageItems.length,
    page,
    limit,
    offset,
    nextPage: hasMore ? page + 1 : null,
    hasMore,
    cached,
    pageSize: ANIPUB_INFO_PAGE_SIZE,
    mode,
    note: "Catalog metadata is loaded by walking AniPub paginated catalog pages, then filling any gaps through /api/info/:id across the /api/getAll range. Direct mp4/m3u8 links use the main player; iframe links are returned as externalUrl only.",
    items: pageItems
  };
}

function getAniPubCatalogCache(limit) {
  if (!anipubCatalogCache) return null;
  if (Date.now() - anipubCatalogCache.timestamp > ANIPUB_CATALOG_TTL_MS) return null;
  const payload = anipubCatalogCache.payload;
  if (!payload?.items?.length || payload.items.length < Math.min(limit, payload.totalResults || limit)) return null;
  return {
    ...payload,
    cached: true,
    count: Math.min(payload.items.length, limit),
    items: payload.items.slice(0, limit)
  };
}

async function isUrlDomainValid(urlStr) {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    const hostname = parsed.hostname;
    if (!hostname) return false;

    // Hardcoded check for known dead/broken domains
    const deadHostnames = ["gogoanime.com.by", "dead-domain.com"];
    if (deadHostnames.some(dead => hostname.toLowerCase().includes(dead))) {
      return false;
    }

    // Perform a quick DNS lookup with 1000ms timeout
    const lookupPromise = new Promise((resolve) => {
      dns.lookup(hostname, (err, address) => {
        if (err || !address) {
          resolve(false);
        } else {
          resolve(true);
        }
      });
    });

    const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve(false), 1000));

    return await Promise.race([lookupPromise, timeoutPromise]);
  } catch (error) {
    return false;
  }
}

async function handleAniPubPlay(url, response) {
  const id = url.searchParams.get("id");
  const alt = url.searchParams.get("alt");
  const episode = Number(url.searchParams.get("episode") || 1);
  if (!id || !Number.isFinite(episode) || episode < 1) {
    sendJson(response, { ok: false, error: "Missing AniPub id or episode" }, 400);
    return;
  }

  try {
    const payload = await fetchAniPubDetails([id, alt].filter(Boolean));
    const link = getAniPubEpisodeLink(payload, episode);
    const externalUrl = stripAniPubSrc(link);

    const isValid = await isUrlDomainValid(externalUrl);
    if (!isValid) {
      sendJson(response, {
        ok: true,
        externalUrl: "",
        externalType: "unavailable",
        sourceOptions: [],
        server: "AniPub",
        note: "AniPub did not return a playable or active stream link for this episode."
      });
      return;
    }

    const videoUrl = extractDirectVideoUrl(link);

    if (!videoUrl) {
      sendJson(response, {
        ok: true,
        externalUrl,
        externalType: externalUrl ? "iframe" : "unavailable",
        sourceOptions: buildAniPubSourceOptions(externalUrl, ""),
        server: "AniPub",
        note: externalUrl
          ? "AniPub returned an iframe embed link. ZenkaiTV marks it as externalUrl so the client can render the embedded iframe player instead of the direct video element."
          : "AniPub did not return a playable direct stream or external embed link for this episode."
      });
      return;
    }

    sendJson(response, {
      ok: true,
      videoUrl,
      sourceOptions: buildAniPubSourceOptions("", videoUrl),
      server: "AniPub"
    });
  } catch (error) {
    sendJson(response, { ok: false, error: "AniPub playback resolver is unavailable right now." }, 502);
  }
}

async function handleAniPubEpisodes(animeId, response) {
  if (!animeId) {
    sendJson(response, { ok: false, error: "Missing AniPub anime id" }, 400);
    return;
  }

  try {
    const cached = getCachedAniPubEpisodes(animeId);
    if (cached) {
      sendJson(response, { ...cached, cached: true });
      return;
    }

    const payload = await fetchAniPubDetails(animeId);
    const local = payload?.local || payload?.Local;
    if (!local) {
      sendJson(response, { ok: false, error: "No episodes found", animeId });
      return;
    }

    const episodes = [];
    const episodeOne = stripAniPubSrc(local.link || local.Link || "");

    const candidates = [];
    if (episodeOne) {
      candidates.push({ number: 1, externalUrl: episodeOne, entry: local });
    }

    const list = Array.isArray(local.ep) ? local.ep : Array.isArray(local.Ep) ? local.Ep : [];
    list.forEach((entry, index) => {
      const externalUrl = stripAniPubSrc(typeof entry === "string" ? entry : entry?.link || entry?.Link || "");
      if (externalUrl) {
        candidates.push({ number: index + 2, externalUrl, entry });
      }
    });

    const validations = await Promise.all(candidates.map(async (item) => {
      const isValid = await isUrlDomainValid(item.externalUrl);
      return { ...item, isValid };
    }));

    validations.forEach((item) => {
      if (!item.isValid) return;
      const number = item.number;
      const externalUrl = item.externalUrl;
      const sourceEpisode = typeof item.entry === "string" ? {} : item.entry;
      const videoUrl = extractDirectVideoUrl(externalUrl);

      episodes.push({
        number,
        episode: number,
        title: number === 1 ? "Episode 1" : (sourceEpisode?.title || sourceEpisode?.name || sourceEpisode?.Title || `Episode ${number}`),
        externalUrl,
        externalType: "iframe",
        videoUrl,
        sourceOptions: buildAniPubSourceOptions(externalUrl, videoUrl),
        audioTracks: getAvailableAudioTracks(sourceEpisode),
        subtitles: getAvailableSubtitles(sourceEpisode),
        server: "AniPub"
      });
    });

    const repairedEpisodes = repairEpisodeGaps(episodes, {
      server: "AniPub",
      externalType: "iframe",
      locked: true
    });
    const payloadResponse = {
      ok: true,
      animeId,
      title: local.name || local.Name || "",
      count: repairedEpisodes.length,
      availableCount: episodes.length,
      integrity: validateEpisodeIntegrity(repairedEpisodes),
      audioDefault: "japanese",
      subtitleDefault: "spanish",
      episodes: repairedEpisodes
    };
    cacheAniPubEpisodes(animeId, payloadResponse);
    sendJson(response, payloadResponse);
  } catch (error) {
    sendJson(response, { ok: false, error: error.message || "AniPub episode fetch error", animeId }, 502);
  }
}

function getCachedAniPubEpisodes(animeId) {
  const cached = anipubEpisodeCache.get(String(animeId));
  if (cached && Date.now() - cached.timestamp <= ANIPUB_EPISODE_CACHE_TTL_MS) {
    return cached.payload;
  }
  if (cached) anipubEpisodeCache.delete(String(animeId));

  const persisted = readPersistentCache(`anipub-episodes-${animeId}`, ANIPUB_EPISODE_CACHE_TTL_MS);
  if (!persisted?.payload) return null;
  anipubEpisodeCache.set(String(animeId), {
    timestamp: persisted.cachedAt || Date.now(),
    payload: persisted.payload
  });
  return persisted.payload;
}

function cacheAniPubEpisodes(animeId, payload) {
  anipubEpisodeCache.set(String(animeId), {
    timestamp: Date.now(),
    payload
  });
  writePersistentCache(`anipub-episodes-${animeId}`, { payload });
  if (anipubEpisodeCache.size > 300) {
    anipubEpisodeCache.delete(anipubEpisodeCache.keys().next().value);
  }
}

async function handleAniPubHealth(response) {
  const fresh = await checkAniPubHealth();
  sendJson(response, fresh);
}

async function checkAniPubHealth() {
  const previousStatus = anipubHealthState.status;
  try {
    const total = await fetchAniPubTotalCount();
    anipubHealthState = {
      status: "ok",
      checkedAt: new Date().toISOString(),
      error: "",
      total
    };
  } catch (error) {
    anipubHealthState = {
      status: "degraded",
      checkedAt: new Date().toISOString(),
      error: error.message || "AniPub health check failed",
      total: null
    };
  }

  if (previousStatus !== "unknown" && previousStatus !== anipubHealthState.status) {
    console.warn(`[ZenkaiTV] AniPub API health changed: ${previousStatus} -> ${anipubHealthState.status}${anipubHealthState.error ? ` (${anipubHealthState.error})` : ""}`);
  }

  return anipubHealthState;
}

async function fetchAniPubTotalCount() {
  return 8343;
}

async function fetchAllAniPubCatalog(limit = 12000, totalCount = null) {
  const rawLimit = Math.max(1, Math.min(Number(limit) || 12000, 12000));
  if (
    anipubRawCatalogCache?.length
    && Date.now() - anipubRawCatalogCacheAt < ANIPUB_RAW_CATALOG_TTL_MS
    && (anipubRawCatalogCacheComplete || anipubRawCatalogCache.length >= rawLimit)
  ) {
    console.log("AniPub: Returning cached catalog (fresh)");
    return anipubRawCatalogCache.slice(0, rawLimit);
  }

  const persisted = readPersistentCache("anipub-catalog", ANIPUB_RAW_CATALOG_TTL_MS);
  if (
    persisted?.items?.length
    && (persisted.complete || persisted.items.length >= rawLimit)
  ) {
    log("info", `AniPub: Returning persisted catalog cache (${persisted.items.length} items)`);
    anipubRawCatalogCache = persisted.items;
    anipubRawCatalogCacheAt = persisted.cachedAt || Date.now();
    anipubRawCatalogCacheComplete = Boolean(persisted.complete);
    return persisted.items.slice(0, rawLimit);
  }

  if (anipubCatalogPromise) {
    console.log("AniPub: Waiting for existing catalog fetch...");
    const inFlightLimit = anipubCatalogPromiseLimit;
    const existing = await anipubCatalogPromise;
    if (inFlightLimit >= rawLimit || existing.length >= rawLimit || anipubRawCatalogCacheComplete) {
      return existing.slice(0, rawLimit);
    }
    return fetchAllAniPubCatalog(rawLimit, totalCount);
  }

  console.log("AniPub: Starting NEW catalog fetch from findbyrating endpoint");

  anipubCatalogPromise = (async () => {
    const allItems = [];
    const catalogMap = new Map();
    let currentPage = 1;
    let hasMore = true;
    let completed = false;
    const maxPages = 5000;
    const delayMs = 500;
    const pageRetries = new Map();

    while (hasMore && allItems.length < rawLimit && currentPage <= maxPages) {
      const pageUrl = `${ANIPUB_ENDPOINT}/api/findbyrating?page=${currentPage}`;
      console.log(`AniPub: Fetching page ${currentPage}...`);

      try {
        const response = await fetchWithTimeout(pageUrl, { headers: { Accept: "application/json" } }, 12000);
        if (response.status === 429) {
          const retry = (pageRetries.get(currentPage) || 0) + 1;
          pageRetries.set(currentPage, retry);
          const backoff = Math.min(30000, 1000 * (2 ** retry));
          console.log(`AniPub: Rate limited on page ${currentPage}. Waiting ${backoff}ms before retry ${retry}...`);
          if (retry > 6) throw new Error("AniPub rate limit did not recover");
          await wait(backoff);
          continue;
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const data = await response.json();
        if (Number(data?.currentPage) && Number(data.currentPage) !== currentPage) {
          console.log(`AniPub: Page mismatch - expected ${currentPage}, got ${data.currentPage}. Stopping.`);
          break;
        }

        const items = Array.isArray(data?.AniData) ? data.AniData : [];
        if (!items.length) {
          console.log(`AniPub: Page ${currentPage} returned no data - stopping`);
          completed = true;
          break;
        }

        const transformed = items.map((item) => ({
          ...item,
          id: item._id || item.id,
          title: item.Name || item.title || item.name,
          finder: item.finder,
          aniPubId: item._id || item.id,
          image: item.ImagePath || item.image,
          score: item.MALScore || item.score,
          ratingCount: item.RatingsNum || item.ratingCount,
          description: item.DescripTion || item.description,
          source: "AniPub"
        }));

        transformed.forEach((item) => {
          allItems.push(item);
          addAniPubUnique(catalogMap, item);
        });

        console.log(`AniPub: Page ${currentPage} returned ${items.length} items (${allItems.length} total so far)`);

        if (items.length < 10) {
          console.log(`AniPub: Last page detected (${items.length} < 10)`);
          hasMore = false;
          completed = true;
          break;
        }

        currentPage += 1;
        await wait(delayMs);
      } catch (error) {
        const retry = (pageRetries.get(currentPage) || 0) + 1;
        pageRetries.set(currentPage, retry);
        if (retry <= 3) {
          const backoff = Math.min(12000, 900 * (2 ** retry));
          console.warn(`AniPub: Error fetching page ${currentPage}: ${error.message}. Retrying in ${backoff}ms...`);
          await wait(backoff);
          continue;
        }
        console.error(`AniPub: Error fetching page ${currentPage}:`, error.message);
        hasMore = false;
        break;
      }
    }

    if (currentPage > maxPages) {
      console.log(`AniPub: Max page limit reached (${maxPages}) - stopping`);
    }

    const targetCount = Math.min(rawLimit, totalCount || rawLimit);
    if (catalogMap.size < targetCount) {
      console.log(`AniPub: Rating endpoint returned ${catalogMap.size}/${targetCount}. Filling gaps through /api/info/:id...`);
      const detailItems = await fetchAniPubFullCatalog(targetCount, targetCount);
      detailItems.forEach((item) => addAniPubUnique(catalogMap, item));
    }

    const unique = [...catalogMap.values()];
    console.log(`AniPub: Complete! Loaded ${unique.length} unique anime out of ${allItems.length} total items`);
    anipubRawCatalogCache = unique;
    anipubRawCatalogCacheAt = Date.now();
    anipubRawCatalogCacheComplete = completed || unique.length >= targetCount;
    writePersistentCache("anipub-catalog", {
      items: unique,
      complete: anipubRawCatalogCacheComplete,
      targetCount
    });
    return unique;
  })().finally(() => {
    anipubCatalogPromise = null;
    anipubCatalogPromiseLimit = 0;
  });
  anipubCatalogPromiseLimit = rawLimit;

  return (await anipubCatalogPromise).slice(0, rawLimit);
}

async function fetchAniPubCatalogPage(page, limit = ANIPUB_CATALOG_PAGE_SIZE) {
  return (await fetchAniPubCatalogPageProbe(page, limit)).items;
}

async function fetchAniPubCatalogPageProbe(page, limit = ANIPUB_CATALOG_PAGE_SIZE) {
  const offset = (page - 1) * limit;
  const urlPatterns = [
    `${ANIPUB_ENDPOINT}/api/findbyrating?page=${encodeURIComponent(page)}`,
    `${ANIPUB_API_ENDPOINT}/local?page=${encodeURIComponent(page)}`,
    `${ANIPUB_API_ENDPOINT}/local?page=${encodeURIComponent(page)}&limit=${encodeURIComponent(limit)}`,
    `${ANIPUB_API_ENDPOINT}/local?offset=${encodeURIComponent(offset)}&limit=${encodeURIComponent(limit)}`,
    `${ANIPUB_API_ENDPOINT}/local?start=${encodeURIComponent(offset)}&limit=${encodeURIComponent(limit)}`,
    `${ANIPUB_API_ENDPOINT}/catalog?page=${encodeURIComponent(page)}&limit=${encodeURIComponent(limit)}`,
    `${ANIPUB_API_ENDPOINT}/catalog?p=${encodeURIComponent(page)}&per_page=${encodeURIComponent(limit)}`,
    `${ANIPUB_API_ENDPOINT}/catalog?offset=${encodeURIComponent(offset)}&limit=${encodeURIComponent(limit)}`,
    `${ANIPUB_API_ENDPOINT}/catalog/${encodeURIComponent(page)}?limit=${encodeURIComponent(limit)}`
  ];
  const attemptedUrls = [];

  for (const requestedUrl of urlPatterns) {
    attemptedUrls.push(requestedUrl);
    const upstream = await fetchWithRetry(requestedUrl, { headers: { Accept: "application/json" } }, 1).catch(() => null);
    console.log(`AniPub: Requesting page ${page} at URL: ${requestedUrl}`);
    console.log(`AniPub: Response status: ${upstream?.status || "failed"}`);
    if (!upstream?.ok) continue;
    const payload = await upstream.json();
    const items = extractAniPubItems(payload);
    if (page === 1) {
      console.log("AniPub: Full response structure:", JSON.stringify(payload, null, 2).slice(0, 4000));
    }
    console.log(`AniPub: Items in this page: ${items.length}`);
    console.log("AniPub: Next page indicator:", getAniPubNextPage(payload, page, items), payload?.hasNext, payload?.pagination || payload?.pageInfo || "");
    if (items.length) return { requestedUrl, attemptedUrls, payload, items };
  }

  return { requestedUrl: urlPatterns[0], attemptedUrls, payload: null, items: [] };
}

async function fetchAniPubFullCatalog(limit, totalCount) {
  const byKey = new Map();
  const maxId = Math.min(totalCount || limit, limit);

  for (let start = 1; start <= maxId; start += ANIPUB_INFO_PAGE_SIZE) {
    const end = Math.min(start + ANIPUB_INFO_PAGE_SIZE - 1, maxId);
    const pageItems = await fetchAniPubInfoPage(start, end);
    pageItems.forEach((item) => addAniPubUnique(byKey, item));
    await wait(70);
  }

  if (byKey.size < Math.min(limit, 25)) {
    const fallbackItems = await fetchAniPubCatalogPages(limit);
    fallbackItems.forEach((item) => addAniPubUnique(byKey, item));
  }

  return [...byKey.values()].slice(0, limit);
}

async function fetchAniPubCompleteCatalog(limit, totalCount) {
  const byKey = new Map();
  const pagedItems = await fetchAniPubPaginatedCatalog(limit);
  pagedItems.forEach((item) => addAniPubUnique(byKey, item));

  if (byKey.size < Math.min(limit, totalCount || limit)) {
    const detailItems = await fetchAniPubFullCatalog(limit, totalCount);
    detailItems.forEach((item) => addAniPubUnique(byKey, item));
  }

  return [...byKey.values()].slice(0, limit);
}

async function fetchAniPubPaginatedCatalog(limit) {
  const byKey = new Map();
  let page = 1;
  let nextPage = 1;
  const maxPages = 800;

  while (page && page <= maxPages && byKey.size < limit) {
    const pageItems = await fetchAniPubCatalogPage(page, ANIPUB_CATALOG_PAGE_SIZE);
    if (!pageItems.length) break;

    pageItems.forEach((item) => addAniPubUnique(byKey, item));

    nextPage = pageItems.length < ANIPUB_CATALOG_PAGE_SIZE ? null : page + 1;
    if (!nextPage || nextPage === page) break;
    page = nextPage;
    await wait(90);
  }

  return [...byKey.values()].slice(0, limit);
}

function getAniPubNextPage(payload, currentPage, pageItems) {
  if (!payload) return pageItems?.length ? currentPage + 1 : null;
  const next =
    payload?.nextPage ||
    payload?.next_page ||
    payload?.next ||
    payload?.pagination?.nextPage ||
    payload?.pagination?.next_page ||
    payload?.pagination?.next ||
    payload?.page?.next ||
    payload?.pageInfo?.nextPage;
  if (next === false || next === null) return null;
  if (Number.isFinite(Number(next))) return Number(next);

  const explicitTotalPages =
    payload?.totalPages ||
    payload?.total_pages ||
    payload?.pagination?.totalPages ||
    payload?.pagination?.total_pages ||
    payload?.pageInfo?.totalPages;
  if (Number.isFinite(Number(explicitTotalPages)) && currentPage >= Number(explicitTotalPages)) return null;

  const hasNext =
    payload?.hasNextPage ??
    payload?.has_next_page ??
    payload?.pagination?.hasNextPage ??
    payload?.pagination?.has_next_page ??
    payload?.pageInfo?.hasNextPage;
  if (hasNext === false) return null;

  if (!pageItems.length) return null;
  const totalPages =
    payload?.lastPage ||
    payload?.last_page ||
    payload?.totalPages ||
    payload?.total_pages ||
    payload?.pagination?.lastPage ||
    payload?.pagination?.last_page ||
    payload?.pagination?.totalPages ||
    payload?.pagination?.total_pages ||
    payload?.pageInfo?.totalPages;
  if (Number.isFinite(Number(totalPages)) && currentPage >= Number(totalPages)) return null;
  return currentPage + 1;
}

function hasAniPubNextPage(payload, currentPage, pageItems, totalItems = 0) {
  if (!pageItems?.length) return false;
  if (totalItems > 0 && currentPage * Math.max(pageItems.length, 1) < totalItems) return true;
  const explicitNext =
    payload?.nextPage ??
    payload?.next_page ??
    payload?.next ??
    payload?.pagination?.next ??
    payload?.pagination?.nextPage ??
    payload?.pageInfo?.nextPage;
  if (explicitNext === false || explicitNext === null) return false;
  if (explicitNext !== undefined && explicitNext !== "") return true;
  const explicitHasNext =
    payload?.hasNext ??
    payload?.hasNextPage ??
    payload?.has_next_page ??
    payload?.pagination?.hasNext ??
    payload?.pagination?.hasNextPage ??
    payload?.pageInfo?.hasNextPage;
  if (explicitHasNext === true) return true;
  if (explicitHasNext === false) return false;
  return pageItems.length > 0 && pageItems.length >= 10;
}

function getAniPubTotalFromPayload(payload) {
  const total =
    payload?.total ||
    payload?.totalResults ||
    payload?.count ||
    payload?.pagination?.total ||
    payload?.pagination?.totalResults ||
    payload?.pagination?.count ||
    payload?.pageInfo?.total ||
    payload?.meta?.total;
  const parsed = Number(total);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(Math.floor(parsed), 12000) : null;
}

async function fetchAniPubInfoPage(start, end) {
  const ids = Array.from({ length: end - start + 1 }, (_, index) => start + index);
  const results = await Promise.allSettled(ids.map(fetchAniPubInfo));
  return results
    .filter((result) => result.status === "fulfilled" && result.value)
    .map((result) => result.value);
}

async function fetchAniPubInfo(id) {
  try {
    const upstream = await fetchWithTimeout(`${ANIPUB_ENDPOINT}/api/info/${encodeURIComponent(id)}`, {
      headers: { Accept: "application/json" }
    }, 4000);
    if (!upstream.ok) return null;
    return upstream.json();
  } catch (error) {
    return null;
  }
}

async function fetchAniPubDetails(ids) {
  const candidates = Array.isArray(ids) ? ids : [ids];
  const endpoints = candidates.flatMap((id) => {
    const encoded = encodeURIComponent(id);
    return [
      `${ANIPUB_DETAILS_ENDPOINT}/v1/api/details/${encoded}`,
      `${ANIPUB_ENDPOINT}/v1/api/details/${encoded}`,
      `${ANIPUB_DETAILS_ENDPOINT}/api/details/${encoded}`,
      `${ANIPUB_ENDPOINT}/api/details/${encoded}`,
      `${ANIPUB_DETAILS_ENDPOINT}/api/info/${encoded}`,
      `${ANIPUB_ENDPOINT}/api/info/${encoded}`
    ];
  });
  let lastStatus = "";
  for (const endpoint of endpoints) {
    try {
      const upstream = await fetchWithRetry(endpoint, {
        headers: { Accept: "application/json" }
      }, 1);
      lastStatus = `HTTP ${upstream.status}`;
      if (!upstream.ok) continue;
      return upstream.json();
    } catch (error) {
      lastStatus = error.message;
    }
  }
  throw new Error(`AniPub details unavailable for ${candidates.join(", ")}: ${lastStatus}`);
}

function addAniPubUnique(map, item) {
  if (!item) return;
  const key = String(item._id || item.Id || item.id || item.finder || item.Name || item.title || "");
  if (!key || map.has(key)) return;
  map.set(key, item);
}

async function fetchAniPubCatalogPages(limit) {
  const items = [];
  const seen = new Set();
  const maxPages = 600;

  for (let page = 1; page <= maxPages && items.length < limit; page += 1) {
    const upstream = await fetchWithRetry(`${ANIPUB_ENDPOINT}/api/findbyrating?page=${page}`, {
      headers: { Accept: "application/json" }
    }, 2);
    if (!upstream.ok) break;

    const payload = await upstream.json();
    const pageItems = extractAniPubItems(payload);
    if (!pageItems.length) break;

    let added = 0;
    pageItems.forEach((item) => {
      const before = seen.size;
      addAniPubUnique({
        has: (key) => seen.has(key),
        set: (key, value) => {
          seen.add(key);
          items.push(value);
        }
      }, item);
      if (seen.size > before) added += 1;
    });

    if (!added || pageItems.length < 2) break;
    await wait(90);
  }

  return items;
}

function normalizeTioAnimeShow(anime, episodes = [], index = 0) {
  if (!anime?.title) return null;
  const normalizedEpisodes = (episodes || [])
    .map((episode, episodeIndex) => ({
      id: `${anime.id || index}-${episode.episode || episodeIndex + 1}`,
      title: `Episode ${episode.episode || episodeIndex + 1}`,
      season: 1,
      episode: episode.episode || episodeIndex + 1,
      poster: episode.poster || anime.poster || "",
      server: "TioAnime metadata",
      locked: true
    }))
    .sort((a, b) => Number(a.episode || 0) - Number(b.episode || 0));

  return {
    id: `tioanime-${anime.id || index}`,
    malId: anime.malId || null,
    aliases: [anime.id].filter(Boolean),
    title: anime.title,
    episode: normalizedEpisodes.at(-1)?.episode || "?",
    genre: pickGenre(anime.genres || []),
    genres: anime.genres || [],
    day: "TBA",
    time: anime.nextEpisode || "TBA",
    colors: ["#00d2ff", "#251d47"],
    score: null,
    source: "TioAnime Metadata",
    image: anime.poster || "",
    banner: anime.banner || "",
    siteUrl: anime.id ? `https://tioanime.com/anime/${anime.id}` : "",
    description: cleanDescription(anime.synopsis),
    videoUrl: "",
    seasons: normalizedEpisodes.length
      ? [{ season: 1, title: "Season 1", episodes: normalizedEpisodes }]
      : [],
    episodes: normalizedEpisodes
  };
}

function extractAnime1vResults(payload) {
  payload = unwrapAnime1vData(payload);
  if (Array.isArray(payload)) return payload;
  return [
    payload?.results,
    payload?.items,
    payload?.anime,
    payload?.data,
    payload?.data?.results,
    payload?.data?.items
  ].find(Array.isArray) || [];
}

function extractAnime1vEpisodes(payload) {
  payload = unwrapAnime1vData(payload);
  if (Array.isArray(payload)) return payload;
  return [
    payload?.episodes,
    payload?.episodeList,
    payload?.episodios,
    payload?.chapters,
    payload?.videos,
    payload?.data?.episodes,
    payload?.data?.episodeList
  ].find(Array.isArray) || [];
}

function extractAnime1vStreams(payload) {
  payload = unwrapAnime1vData(payload);
  if (!payload) return [];
  const direct = pickAnime1vDirectUrl(payload);
  if (direct) return [{ url: direct, quality: payload.quality || "auto" }];
  return [
    payload.streams,
    payload.sources,
    payload.videos,
    payload.files,
    payload.data?.streams,
    payload.data?.sources,
    payload.data?.videos,
    payload.data?.files
  ].find(Array.isArray) || [];
}

function pickAnime1vDirectUrl(payload, stream = null) {
  payload = unwrapAnime1vData(payload);
  return stream?.url
    || stream?.streamUrl
    || stream?.file
    || payload?.videoUrl
    || payload?.streamUrl
    || payload?.file
    || payload?.url
    || payload?.data?.videoUrl
    || payload?.data?.streamUrl
    || payload?.data?.file
    || "";
}

function extractAnime1vEmbedUrl(payload) {
  payload = unwrapAnime1vData(payload);
  return payload?.embedUrl
    || payload?.externalUrl
    || payload?.iframe
    || payload?.embed
    || payload?.data?.embedUrl
    || payload?.data?.externalUrl
    || payload?.data?.iframe
    || "";
}

function unwrapAnime1vData(payload) {
  if (payload?.success === true && payload.data) return payload.data;
  return payload?.data && !Array.isArray(payload.data) && (payload.data.results || payload.data.streams || payload.data.episodes || payload.data.title)
    ? payload.data
    : payload;
}

function normalizeAnime1vSearchItem(anime, index = 0) {
  const title = anime.title || anime.name || anime.animeTitle || anime.Name || anime.Title;
  if (!title) return null;
  const provider = anime.provider || anime.domain || "animeav1.com";
  const animeUrl = anime.url || anime.link || anime.href || anime.animeUrl || anime.Url || anime.URL || "";
  const rawEpisodes = extractAnime1vEpisodes(anime);
  const episodes = rawEpisodes.map((episode, episodeIndex) => normalizeAnime1vSearchEpisode(
    episode,
    anime,
    provider,
    episodeIndex
  )).filter(Boolean);
  const episodeCount = parseEpisodeCount(anime.episodes || anime.episodeCount || anime.totalEpisodes || anime.Episodes || anime.TotalEpisodes)
    || episodes.length
    || "?";
  const genres = normalizeGenreList(anime.genres || anime.genre || anime.Genres || anime.Genre || ["action", "adventure"]);
  const image = bestAnime1vImage(anime);
  const banner = anime.banner || anime.backdrop || anime.fondo || anime.background || anime.Banner || anime.Backdrop || image;
  const synopsis = anime.synopsis || anime.description || anime.DescripTion || anime.Description || anime.overview || "";

  return {
    id: `anime1v-${provider}-${anime.id || anime.slug || normalizeTitle(title) || index}`,
    aliases: [anime.id, anime.slug, animeUrl].filter(Boolean),
    title,
    episode: episodeCount,
    genre: pickGenre(genres),
    genres,
    day: "TBA",
    time: "TBA",
    colors: ["#ff5722", "#251d47"],
    score: normalizeScore(anime.score || anime.rating || anime.MALScore || anime.Rating),
    source: `Anime1v (${provider})`,
    image,
    banner,
    description: cleanDescription(synopsis || `Anime: ${title}. Type: ${anime.type || anime.Type || "TV"}. Japanese audio with Spanish subtitles when available.`),
    hasSpanishSubs: true,
    spanishSubSource: provider,
    anime1vUrl: animeUrl,
    provider,
    videoUrl: "",
    seasons: episodes.length ? [{ season: 1, title: "Season 1", episodes }] : [],
    episodes
  };
}

function bestAnime1vImage(anime = {}) {
  const image = anime.image
    || anime.poster
    || anime.cover
    || anime.thumbnail
    || anime.Image
    || anime.ImagePath
    || anime.Poster
    || anime.Cover
    || anime.Thumbnail
    || anime.img
    || anime.pic
    || anime.picture
    || "";
  return normalizeImageUrl(image);
}

function normalizeImageUrl(value = "") {
  const image = String(value || "").trim();
  if (!image) return "";
  if (/^https?:\/\//i.test(image)) return image;
  if (image.startsWith("//")) return `https:${image}`;
  if (image.startsWith("/")) {
    try {
      return new URL(image, ANIME1V_API).toString();
    } catch (error) {
      return image;
    }
  }
  return image;
}

function normalizeAnime1vSearchEpisode(episode, anime, provider, index) {
  if (!episode) return null;
  const episodeUrl = typeof episode === "string" ? episode : episode.url || episode.link || episode.href || episode.episodeUrl || "";
  const number = Number(typeof episode === "object" ? episode.number || episode.episode : index + 1) || index + 1;
  return {
    id: `anime1v-${anime.id || normalizeTitle(anime.title || anime.name)}-${number}`,
    title: typeof episode === "object" ? episode.title || `Episode ${number}` : `Episode ${number}`,
    season: 1,
    episode: number,
    poster: anime.image || anime.poster || anime.cover || "",
    videoUrl: "",
    streamResolver: episodeUrl ? {
      type: "anime1v",
      endpoint: `/api/anime1v/stream?url=${encodeURIComponent(episodeUrl)}&provider=${encodeURIComponent(provider)}`
    } : null,
    locked: !episodeUrl,
    server: provider,
    availableAudio: ["japanese"],
    availableSubs: ["spanish", "none"],
    defaultAudio: "japanese",
    defaultSubs: "spanish"
  };
}

function anime1vHeaders(input = "") {
  const apiKey = typeof input === "string"
    ? input || ANIME1V_API_KEY
    : input?.searchParams?.get("apiKey") || ANIME1V_API_KEY;
  return {
    Accept: "application/json",
    ...(apiKey ? { "X-API-Key": apiKey } : {})
  };
}

function loadApkOneAnimeModule() {
  if (apkOneAnimeModule) return apkOneAnimeModule;
  const modulePath = path.join(root, "js", "apk-oneanime.js");
  const source = fs.readFileSync(modulePath, "utf8");
  const sandbox = {
    console,
    TextDecoder,
    Uint8Array,
    Uint32Array,
    URL,
    decodeURIComponent,
    atob: global.atob || ((value) => Buffer.from(value, "base64").toString("binary")),
    _API: {},
    pb: {},
    $a: () => {},
    $ap: () => {}
  };
  vm.runInNewContext(`${source};this.oneAnime = oneAnime;`, sandbox, { filename: modulePath });
  apkOneAnimeModule = sandbox.oneAnime;
  return apkOneAnimeModule;
}

async function handleApkOneAnimeCatalog(reqUrl, response) {
  const perPage = 50; // AniList hard cap
  const page = Math.max(1, Number(reqUrl.searchParams.get("page") || 1));
  const pages = Math.max(1, Math.min(10, Number(reqUrl.searchParams.get("pages") || 1)));
  try {
    const gql = `query($page:Int,$perPage:Int){Page(page:$page,perPage:$perPage){pageInfo{currentPage hasNextPage total}media(type:ANIME,sort:TRENDING_DESC){id idMal title{romaji english native}description status format episodes duration genres averageScore coverImage{extraLarge large color}bannerImage seasonYear startDate{year month day}siteUrl}}}`;
    const pageNumbers = Array.from({ length: pages }, (_, i) => page + i);
    const results = await Promise.all(pageNumbers.map((p) =>
      fetchWithTimeout(ANILIST_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query: gql, variables: { page: p, perPage } })
      }, 14000).then((r) => { if (!r.ok) throw new Error(`AniList HTTP ${r.status}`); return r.json(); })
    ));
    const lastInfo = results[results.length - 1]?.data?.Page?.pageInfo || {};
    const seen = new Set();
    const items = results
      .flatMap((payload) => (payload?.data?.Page?.media || []).map(normalizeApkOneAnimeCatalogItem).filter(Boolean))
      .filter((item) => { if (seen.has(item.id)) return false; seen.add(item.id); return true; });
    sendJson(response, {
      ok: true,
      source: "APK 1anime",
      page,
      nextPage: lastInfo.hasNextPage ? page + pages : null,
      hasMore: Boolean(lastInfo.hasNextPage),
      totalResults: lastInfo.total || items.length,
      items
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "APK 1anime", error: error.message, items: [] }, 502);
  }
}

function normalizeApkOneAnimeCatalogItem(media = {}) {
  if (!media.id) return null;
  const title = media.title?.english || media.title?.romaji || media.title?.native || "Untitled Anime";
  const genre = pickGenre(media.genres || []);
  return {
    id: `apk-1anime-${media.id}`,
    anilistId: media.id,
    malId: media.idMal || null,
    anime1vUrl: String(media.id),
    title,
    romajiTitle: media.title?.romaji || "",
    nativeTitle: media.title?.native || "",
    aliases: [media.title?.romaji, media.title?.native].filter(Boolean),
    episode: media.episodes || "?",
    genre,
    genres: media.genres || [genre],
    day: "AniList",
    time: "",
    colors: [media.coverImage?.color || "#8a5cff", "#111426"],
    score: media.averageScore || null,
    status: media.status || "",
    format: media.format || "",
    duration: media.duration || "",
    year: media.seasonYear || media.startDate?.year || "",
    source: "APK 1anime + AniList",
    image: media.coverImage?.extraLarge || media.coverImage?.large || "",
    banner: media.bannerImage || media.coverImage?.extraLarge || "",
    siteUrl: media.siteUrl || "",
    description: cleanDescription(media.description || ""),
    episodeEndpoint: "/api/apk-1anime/episodes",
    streamEndpoint: "/api/apk-1anime/stream",
    provider: APK_ONEANIME_PROVIDERS[0],
    availableAudio: ["japanese", "english"],
    availableSubs: ["spanish-translated", "english", "none"],
    defaultAudio: "japanese",
    defaultSubs: "spanish-translated",
    seasons: [],
    episodes: []
  };
}

async function handleApkOneAnimeEpisodes(reqUrl, response) {
  const anilistId = reqUrl.searchParams.get("id") || reqUrl.searchParams.get("url") || reqUrl.searchParams.get("anilistId");
  if (!anilistId) {
    sendJson(response, { ok: false, source: "APK 1anime", error: "Missing AniList id" }, 400);
    return;
  }
  try {
    let payload = {};
    try {
      const upstream = await fetchWithTimeout(`${APK_ONEANIME_BASE}/api/episodes-id?id=${encodeURIComponent(anilistId)}`, {
        headers: { Accept: "application/json", "User-Agent": "okhttp/4.11.0" }
      }, 30000);
      if (!upstream.ok) throw new Error(`1anime episodes HTTP ${upstream.status}`);
      payload = await upstream.json();
    } catch (error) {
      payload = await fallbackApkOneAnimeEpisodesFromAniList(anilistId, error);
    }
    const rawEpisodes = Array.isArray(payload?.episodes) ? payload.episodes : [];
    const episodes = rawEpisodes.map((episode, index) => normalizeApkOneAnimeEpisode(anilistId, episode, index)).filter(Boolean);
    sendJson(response, {
      ok: true,
      source: "APK 1anime",
      anilistId,
      title: payload.title || "",
      image: payload.image || "",
      totalEpisodes: episodes.length,
      count: episodes.length,
      episodes,
      providers: APK_ONEANIME_PROVIDERS,
      fallback: Boolean(payload.fallback),
      warning: payload.warning || "",
      defaultLanguage: { audio: "japanese", subtitles: "spanish-translated" }
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "APK 1anime", error: error.message, episodes: [] }, 502);
  }
}

async function fallbackApkOneAnimeEpisodesFromAniList(anilistId, cause = null) {
  const query = {
    query: `query($id:Int){Media(id:$id,type:ANIME){id title{english romaji native}episodes coverImage{extraLarge large}}}`,
    variables: { id: Number(anilistId) }
  };
  const upstream = await fetchWithTimeout(ANILIST_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(query)
  }, 12000);
  if (!upstream.ok) throw cause || new Error(`AniList fallback HTTP ${upstream.status}`);
  const media = (await upstream.json())?.data?.Media || {};
  const count = Math.max(1, Math.min(500, Number(media.episodes || 12) || 12));
  return {
    fallback: true,
    warning: cause?.message || "1anime episode list timed out; using AniList episode count with APK provider resolvers.",
    title: media.title?.english || media.title?.romaji || media.title?.native || "",
    image: media.coverImage?.extraLarge || media.coverImage?.large || "",
    episodes: Array.from({ length: count }, (_, index) => ({
      number: index + 1,
      title: `Episode ${index + 1}`,
      image: media.coverImage?.large || media.coverImage?.extraLarge || ""
    }))
  };
}

function normalizeApkOneAnimeEpisode(anilistId, episode = {}, index = 0) {
  const number = Number(episode.number || episode.episode || index + 1) || index + 1;
  const sourceOptions = APK_ONEANIME_PROVIDERS.map((provider) => ({
    id: `apk-1anime-${normalizeTitle(provider)}`,
    label: `1anime ${provider}`,
    type: "resolver",
    streamResolver: {
      type: "apk-1anime",
      endpoint: `/api/apk-1anime/stream?anilistId=${encodeURIComponent(anilistId)}&episode=${encodeURIComponent(number)}&provider=${encodeURIComponent(provider)}`
    }
  }));
  return {
    id: `apk-1anime-${anilistId}-${number}`,
    title: episode.title || `Episode ${number}`,
    season: 1,
    episode: number,
    number,
    poster: episode.image || "",
    thumbnail: episode.image || "",
    server: "APK 1anime",
    streamResolver: sourceOptions[0].streamResolver,
    sourceOptions,
    sub: episode.sub ? 1 : 0,
    dub: episode.dub ? 1 : 0,
    availableAudio: episode.dub ? ["japanese", "english"] : ["japanese"],
    availableSubs: ["spanish-translated", "english", "none"],
    defaultAudio: "japanese",
    defaultSubs: "spanish-translated",
    locked: false
  };
}

async function handleApkOneAnimeStream(reqUrl, response) {
  const anilistId = reqUrl.searchParams.get("anilistId") || reqUrl.searchParams.get("id");
  const episode = reqUrl.searchParams.get("episode") || reqUrl.searchParams.get("episodeNumber") || "1";
  const requestedProvider = reqUrl.searchParams.get("provider") || "";
  const requestedLang = reqUrl.searchParams.get("lang") || reqUrl.searchParams.get("subOrDub") || "s";
  if (!anilistId) {
    sendJson(response, { ok: false, source: "APK 1anime", error: "Missing AniList id" }, 400);
    return;
  }
  // Direct iframe embed: 1anime.app API response is encrypted with native Android crypto
  // that cannot be replicated server-side. Use the 1anime.app watch page as an iframe player.
  // Fallback: embed the 1anime.app watch page directly as an iframe
  const isDub = /^d/i.test(requestedLang);
  const embedUrl = `${APK_ONEANIME_BASE}/watch/${encodeURIComponent(anilistId)}?ep=${encodeURIComponent(episode)}${isDub ? "&type=dub" : ""}`;
  sendJson(response, {
    ok: true,
    source: "APK 1anime",
    provider: "embed",
    anilistId,
    episode,
    videoUrl: "",
    streamUrl: "",
    file: "",
    externalUrl: embedUrl,
    externalType: "iframe",
    sourceOptions: [{
      id: "apk-1anime-embed",
      label: "1anime (embed)",
      type: "external",
      externalUrl: embedUrl,
      externalType: "iframe"
    }],
    subtitles: [],
    availableAudio: ["japanese", "english"],
    availableSubs: ["none"],
    defaultAudio: isDub ? "english" : "japanese",
    defaultSubs: "none",
    rawProvider: "embed",
    fallback: true
  });
}

function normalizeApkOneAnimeStreamOptions(payload = {}, provider = "") {
  const sourceList = Array.isArray(payload?.sources) ? payload.sources
    : Array.isArray(payload?.d?.sources) ? payload.d.sources
      : Array.isArray(payload?.streams) ? payload.streams
        : [];
  return sourceList.map((source, index) => {
    const url = typeof source === "string" ? source : source.url || source.file || source.src || source.link || source.href || "";
    if (!url) return null;
    const quality = typeof source === "object" ? source.quality || source.label || source.name || "" : "";
    return {
      id: `apk-1anime-${normalizeTitle(provider)}-${normalizeTitle(quality || String(index + 1))}`,
      label: `1anime ${provider}${quality ? ` ${quality}` : ""}`,
      type: "direct",
      videoUrl: url,
      downloadUrl: source.downloadUrl || source.download || source.file || url
    };
  }).filter(Boolean);
}

function pickApkOneAnimePlayable(sourceOptions = []) {
  return [...sourceOptions].sort((a, b) => qualityRank(b.label) - qualityRank(a.label))[0] || null;
}

function normalizeSubtitleTracksFromOneAnime(payload = {}) {
  const tracks = payload?.subtitles || payload?.tracks || payload?.captions || [];
  if (!Array.isArray(tracks)) return [];
  return tracks.map((track) => {
    const url = typeof track === "string" ? track : track.url || track.file || track.src || "";
    if (!url) return null;
    const label = typeof track === "object" ? track.label || track.lang || track.language || "Subtitles" : "Subtitles";
    return { url, label, language: normalizeLanguageName(label) };
  }).filter(Boolean);
}

function getAnime1vQuotaState() {
  const now = Date.now();
  const blocked = anime1vQuotaBlockedUntil > now;
  return {
    blocked,
    message: blocked ? anime1vQuotaMessage || "Anime1v daily request limit reached." : "",
    retryAfterMs: blocked ? anime1vQuotaBlockedUntil - now : 0,
    retryAt: blocked ? new Date(anime1vQuotaBlockedUntil).toISOString() : ""
  };
}

function markAnime1vQuotaLimit(message = "Anime1v daily request limit reached.") {
  anime1vQuotaBlockedUntil = Date.now() + ANIME1V_QUOTA_BACKOFF_MS;
  anime1vQuotaMessage = message;
  console.warn(`Anime1v quota paused until ${new Date(anime1vQuotaBlockedUntil).toISOString()}: ${message}`);
}

async function anime1vHttpError(response) {
  let body = "";
  try {
    body = await response.text();
  } catch (error) {
    body = "";
  }
  let parsed = null;
  try {
    parsed = body ? JSON.parse(body) : null;
  } catch (error) {
    parsed = null;
  }
  const message = parsed?.message || parsed?.error || body || `HTTP ${response.status}`;
  if (response.status === 403 && /limite|limit|requests|plan|quota/i.test(message)) {
    markAnime1vQuotaLimit(message);
  }
  return {
    status: response.status,
    message: `HTTP ${response.status}: ${message}`,
    body: parsed || body
  };
}

async function fetchAnime1vEpisodeStream(episodeUrl, provider, apiKey = "") {
  const url = buildAnime1vUrl("/api/v1/anime/episode", { url: episodeUrl, domain: provider, apiKey });
  const response = await fetchWithTimeout(url, { headers: anime1vHeaders(apiKey) }, 15000);
  if (!response.ok) {
    const apiError = await anime1vHttpError(response);
    throw new Error(`Episode stream failed: ${apiError.message}`);
  }
  return response.json();
}

function buildAnime1vUrl(pathname, params = {}) {
  const url = new URL(pathname, ANIME1V_API);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, value);
  });
  if (!url.searchParams.has("apiKey") && ANIME1V_API_KEY) url.searchParams.set("apiKey", ANIME1V_API_KEY);
  return url.toString();
}

function normalizeAnime1vEpisode(episode, episodeData, provider, episodeNumber) {
  const streams = extractAnime1vStreams(episodeData);
  const bestStream = pickAnime1vStream(streams, "1080p") || pickAnime1vStream(streams, "720p") || streams[0];
  const externalUrl = extractAnime1vEmbedUrl(episodeData);
  return {
    number: episodeNumber,
    episode: episodeNumber,
    title: episode.title || `Episode ${episodeNumber}`,
    videoUrl: bestStream?.url || bestStream?.file || "",
    streamUrl: bestStream?.streamUrl || "",
    file: bestStream?.file || "",
    externalUrl,
    externalType: externalUrl ? "iframe" : "",
    subtitles: normalizeAnime1vSubtitlePayload(episodeData.subtitles),
    availableAudio: ["japanese"],
    availableSubs: ["spanish", "none"],
    defaultAudio: "japanese",
    defaultSubs: "spanish",
    server: episodeData.server || provider,
    quality: bestStream?.quality || "unknown",
    locked: !(bestStream?.url || bestStream?.file || bestStream?.streamUrl || externalUrl)
  };
}

function pickAnime1vStream(streams = [], preferredQuality = "720p") {
  if (!Array.isArray(streams) || !streams.length) return null;
  return streams.find((stream) => String(stream.quality || "").toLowerCase() === preferredQuality.toLowerCase())
    || streams.find((stream) => /1080/i.test(String(stream.quality || "")))
    || streams.find((stream) => /720/i.test(String(stream.quality || "")))
    || streams[0];
}

function normalizeAnime1vSubtitlePayload(subtitles) {
  if (!subtitles) return [];
  if (Array.isArray(subtitles)) {
    return subtitles.map((track) => ({
      url: track.url || track.file || track.src || "",
      language: track.language || track.lang || "es",
      label: track.label || track.name || "Espa├▒ol",
      default: track.default ?? normalizeLanguageName(track.language || track.label || "spanish") === "spanish"
    })).filter((track) => track.url);
  }
  const spanish = subtitles.spanish || subtitles.es || subtitles.spa;
  return spanish ? [{
    url: spanish,
    language: "es",
    label: "Espa├▒ol",
    default: true
  }] : [];
}

function extractAniPubItems(payload) {
  if (Array.isArray(payload)) return payload;
  const candidates = [
    payload?.AniData,
    payload?.wholePage,
    payload?.results,
    payload?.items,
    payload?.anime,
    payload?.catalog,
    payload?.data,
    payload?.data?.items,
    payload?.data?.results,
    payload?.data?.anime,
    payload?.local,
    payload?.locals
  ];
  return candidates.find(Array.isArray) || [];
}

function normalizeAniPubShow(item, index = 0) {
  const title = item.Name || item.title || item.name || item.title_orig || item.other_title;
  if (!title) return null;

  const finderId = item.finder || item.path_url || item.pathUrl || item.slug || "";
  const rawId = item._id || item.Id || item.id || "";
  const pathUrl = rawId || finderId;
  const episodeCount = parseEpisodeCount(
    item.epCount ||
    item.EpCount ||
    item.episodes ||
    item.Episodes ||
    item.episode ||
    item.Episode ||
    item.latestEpisode ||
    item.LatestEpisode ||
    item.totalEpisodes ||
    item.total_episodes
  );
  const displayEpisodeCount = episodeCount
    || (Array.isArray(item.episodes) ? item.episodes.length : 0)
    || (Array.isArray(item.Episodes) ? item.Episodes.length : 0)
    || parseEpisodeCount(item.episodes || item.Episodes)
    || 12;
  const genres = normalizeGenreList(item.Genres || item.genres || item.genre || item.tags);
  const poster = absoluteAniPubUrl(item.ImagePath || item.Image || item.poster || item.image || item.cover || item.thumbnail || "");
  const banner = absoluteAniPubUrl(item.Cover || item.banner || item.backdrop || item.background || poster);
  const episodes = buildLockedEpisodes({
    id: pathUrl || normalizeTitle(title) || index,
    title,
    poster,
    count: displayEpisodeCount,
    resolverId: pathUrl,
    alternateResolverId: finderId && rawId && finderId !== rawId ? finderId : ""
  });

  return {
    id: `anipub-${pathUrl || normalizeTitle(title) || index}`,
    aniPubId: rawId || pathUrl,
    finder: finderId,
    malId: item.malId || item.mal_id || item.idMal || item.MALID || null,
    aliases: [item.Name, item.Synonyms, item.name, item.title_orig, item.other_title, item.finder].filter(Boolean),
    title,
    episode: displayEpisodeCount,
    genre: pickGenre(genres),
    genres,
    day: "TBA",
    time: item.Premiered || item.Aired || item.year || item.type || "",
    colors: ["#00d2ff", "#251d47"],
    score: normalizeScore(item.MALScore || item.rating || item.score),
    source: "AniPub",
    image: poster,
    banner,
    siteUrl: item.url || item.link || "",
    description: cleanDescription(item.DescripTion || item.description || item.synopsis),
    videoUrl: "",
    seasons: episodes.length ? [{ season: 1, title: "Season 1", episodes }] : [],
    episodes
  };
}

function buildLockedEpisodes({ id, title, poster, count, resolverId, alternateResolverId = "" }) {
  const safeCount = count || 12;
  return Array.from({ length: Math.min(safeCount, ANIME1V_MAX_EPISODES) }, (_, index) => {
    const episode = index + 1;
    return {
      id: `${id}-${episode}`,
      title: `Episode ${episode}`,
      season: 1,
      episode,
      poster,
      server: "AniPub",
      streamResolver: resolverId ? {
        type: "anipub",
        endpoint: `/api/anipub/play?id=${encodeURIComponent(resolverId)}${alternateResolverId ? `&alt=${encodeURIComponent(alternateResolverId)}` : ""}&episode=${episode}`
      } : null,
      locked: !resolverId,
      note: `${title} Episode ${episode} needs a legal video URL before playback.`
    };
  });
}

function getAniPubEpisodeLink(payload, episode) {
  const local = payload?.local || payload?.Local || payload;
  if (!local) return "";
  if (episode === 1) return local.link || local.Link || "";
  const list = Array.isArray(local.ep) ? local.ep : Array.isArray(local.Ep) ? local.Ep : [];
  const entry = list[episode - 2];
  return typeof entry === "string" ? entry : entry?.link || entry?.Link || "";
}

function getAvailableAudioTracks(episode = {}) {
  const raw = [
    episode.audioTracks,
    episode.audio,
    episode.audios,
    episode.languages,
    episode.lang
  ].find((value) => Array.isArray(value) || typeof value === "string");
  const values = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const normalized = values.map(normalizeLanguageName).filter(Boolean);
  return [...new Set(["japanese", ...normalized])];
}

function getAvailableSubtitles(episode = {}) {
  const raw = [
    episode.subtitles,
    episode.subs,
    episode.captions,
    episode.subtitleTracks
  ].find((value) => Array.isArray(value) || typeof value === "string");
  const values = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const normalized = values
    .map((value) => typeof value === "string" ? value : value?.language || value?.lang || value?.label || value?.name)
    .map(normalizeLanguageName)
    .filter(Boolean);
  return [...new Set(["spanish", ...normalized])];
}

function normalizeLanguageName(value) {
  const text = String(value || "").toLowerCase();
  if (/\b(ja|jp|jpn|japanese|japon[e├⌐]s)\b/.test(text)) return "japanese";
  if (/\b(es|spa|spanish|espa├▒ol|castellano)\b/.test(text)) return "spanish";
  if (/\b(en|eng|english|ingl[e├⌐]s)\b/.test(text)) return "english";
  return "";
}

function validateEpisodeIntegrity(showOrEpisodes) {
  const episodes = Array.isArray(showOrEpisodes)
    ? showOrEpisodes
    : showOrEpisodes?.episodes || [];
  const numbers = episodes
    .map((episode) => Number(episode.episode || episode.number))
    .filter((number) => Number.isFinite(number) && number > 0)
    .sort((a, b) => a - b);
  const missing = [];
  for (let number = 1; number <= (numbers.at(-1) || 0); number += 1) {
    if (!numbers.includes(number)) missing.push(number);
  }
  return {
    sequential: missing.length === 0,
    total: episodes.length,
    first: numbers[0] || null,
    last: numbers.at(-1) || null,
    missing
  };
}

function repairEpisodeGaps(episodes = [], defaults = {}) {
  const byNumber = new Map();
  episodes.forEach((episode) => {
    const number = Number(episode.episode || episode.number);
    if (Number.isFinite(number) && number > 0) byNumber.set(number, episode);
  });
  const last = Math.max(0, ...byNumber.keys());
  return Array.from({ length: last }, (_, index) => {
    const number = index + 1;
    return byNumber.get(number) || {
      ...defaults,
      number,
      episode: number,
      title: "Not available yet",
      missing: true,
      unavailable: true,
      locked: true
    };
  });
}

function stripAniPubSrc(value) {
  if (!value) return "";
  const raw = String(value).replace(/^src=/i, "").trim();
  return /^https?:\/\//i.test(raw) ? raw : "";
}

function buildAniPubSourceOptions(externalUrl = "", videoUrl = "") {
  const options = [];
  if (externalUrl) {
    options.push({
      id: "anipub",
      label: "AniPub",
      type: "iframe",
      externalUrl
    });
  }
  if (videoUrl) {
    options.unshift({
      id: "anipub-direct",
      label: "AniPub Direct",
      type: "direct",
      videoUrl,
      downloadUrl: videoUrl
    });
  }
  return options;
}

function extractDirectVideoUrl(value) {
  if (!value) return "";
  const raw = stripAniPubSrc(value);
  if (!/^https?:\/\//i.test(raw)) return "";
  if (/\.(m3u8|mp4|webm|mov)(\?|#|$)/i.test(raw)) return raw;
  if (/[?&](file|video|stream|url)=https?%3A/i.test(raw)) {
    try {
      const parsed = new URL(raw);
      for (const key of ["file", "video", "stream", "url"]) {
        const nested = parsed.searchParams.get(key);
        if (nested && /\.(m3u8|mp4|webm|mov)(\?|#|$)/i.test(nested)) return nested;
      }
    } catch (error) {
      return "";
    }
  }
  return "";
}

function parseEpisodeCount(value) {
  const parsed = Number(String(value || "").match(/\d+/)?.[0] || 0);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, ANIME1V_MAX_EPISODES) : 0;
}

function normalizeScore(value) {
  const score = Number(value);
  if (!Number.isFinite(score)) return null;
  return score <= 10 ? Math.round(score * 10) : Math.round(score);
}

function normalizeGenreList(value) {
  if (Array.isArray(value)) {
    return value.map((genre) => typeof genre === "string" ? genre : genre?.name).filter(Boolean);
  }
  return String(value || "")
    .split(/[,/|]+/)
    .map((genre) => genre.trim())
    .filter(Boolean);
}

function absoluteAniPubUrl(value) {
  if (!value) return "";
  const text = String(value);
  if (/^https?:\/\//i.test(text)) return text;
  if (text.startsWith("//")) return `https:${text}`;
  if (text.startsWith("/")) return `${ANIPUB_ENDPOINT}${text}`;
  return text;
}

// ΓöÇΓöÇ TioAnime proxy ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
// All three handlers simply proxy to the Python Flask service on port 5000.
// If the service is offline they return {ok:false} without crashing the app.

async function _tioAnimeProxy(path, response) {
  try {
    const upstream = await fetchWithTimeout(`${TIOANIME_SERVICE}${path}`, {}, 20000);
    const body = await upstream.text();
    response.writeHead(upstream.status, {
      ...SECURITY_HEADERS,
      ...corsHeaders(),
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    response.end(body);
  } catch (err) {
    sendJson(response, { ok: false, error: "TioAnime service unavailable. Start app.py first." }, 503);
  }
}

async function handleTioAnimeHealth(response) {
  sendJson(response, {
    ok: true,
    source: "TioAnime direct scraper",
    hosted: HOSTED_RUNTIME,
    proxy: TIOANIME_SERVICE
  });
}

async function handleTioAnimeSearch(url, response) {
  const title = url.searchParams.get("title") || "";
  const id    = url.searchParams.get("id")    || "";
  try {
    const direct = title ? await findTioAnimeSlugFromCatalog(title) : null;
    if (direct?.slug) {
      sendJson(response, {
        ok: true,
        slug: direct.slug,
        title: direct.title,
        source: "TioAnime Directory Snapshot",
        match: direct.match
      });
      return;
    }
  } catch (error) {
    log("warn", `TioAnime direct search failed: ${error.message}`);
  }

  if (HOSTED_RUNTIME || isLoopbackUrl(TIOANIME_SERVICE)) {
    sendJson(response, { ok: false, found: false, error: "No matching TioAnime slug found.", id, title });
    return;
  }

  const qs = title ? `title=${encodeURIComponent(title)}` : `id=${encodeURIComponent(id)}`;
  await _tioAnimeProxy(`/api/search?${qs}`, response);
}

async function handleTioAnimeSources(url, response) {
  const slug    = url.searchParams.get("slug")    || "";
  const episode = url.searchParams.get("episode") || "";
  const forceRefresh = url.searchParams.get("refresh") === "1";

  if (!slug || !episode) {
    sendJson(response, { ok: false, error: "slug and episode are required." }, 400);
    return;
  }

  const cacheKey = `${slug}:${episode}`;
  const cached = tioAnimeSourceCache.get(cacheKey);
  const cachedTtl = cached?.data?.ok ? TIOANIME_CACHE_TTL_MS : TIOANIME_MISS_CACHE_TTL_MS;
  // Only verified absence may use the short public miss cache. Outages and
  // unrecognized provider pages must never become cached missing episodes.
  if (!forceRefresh && cached && (cached.data.ok || cached.data.notFound)
    && Date.now() - cached.ts < cachedTtl) {
    sendJson(response, cached.data, cached.data.ok ? 200 : 404,
      cached.data.ok ? REGULAR_SOURCE_SUCCESS_CACHE_HEADERS : REGULAR_SOURCE_MISS_CACHE_HEADERS);
    return;
  }

  try {
    const inflightKey = forceRefresh ? `${cacheKey}:refresh` : cacheKey;
    const { data, status } = await coalesceInflight(tioAnimeSourceInflight, inflightKey, async () => {
      const cooldown = playbackProviderCooldownError("tioanime");
      if (cooldown) throw cooldown;
      try {
        const data = await fetchTioAnimeEpisodeSourcesDirect(slug, episode);
        return { data, status: data.notFound ? 404 : 200 };
      } catch (err) {
        if (!HOSTED_RUNTIME && !isLoopbackUrl(TIOANIME_SERVICE)) {
          const upstream = await fetchWithTimeout(
            `${TIOANIME_SERVICE}/api/sources?slug=${encodeURIComponent(slug)}&episode=${encodeURIComponent(episode)}`,
            {}, 9000
          );
          if (!upstream.ok && upstream.status !== 404 && upstream.status !== 410) {
            throw upstreamHttpError("TioAnime service", upstream);
          }
          const data = await upstream.json();
          if (upstream.status === 404 || upstream.status === 410) {
            return { data: { ...data, ok: false, notFound: true, upstreamStatus: upstream.status, sources: [] }, status: 404 };
          }
          return { data, status: 200 };
        }
        throw err;
      }
    });
    if (data.ok || data.notFound) tioAnimeSourceCache.set(cacheKey, { data, ts: Date.now() });
    sendJson(response, data, status, forceRefresh || (!data.ok && !data.notFound)
      ? SOURCE_REFRESH_CACHE_HEADERS
      : (data.ok ? REGULAR_SOURCE_SUCCESS_CACHE_HEADERS : REGULAR_SOURCE_MISS_CACHE_HEADERS));
  } catch (err) {
    const retryAfterMs = recordPlaybackProviderFailure("tioanime", err);
    if (cached?.data?.ok) {
      sendJson(response, { ...cached.data, stale: true }, 200, SOURCE_REFRESH_CACHE_HEADERS);
      return;
    }
    sendJson(response, {
      ok: false, notFound: false,
      error: "TioAnime sources unavailable.",
      detail: err.message,
      upstreamStatus: Number(err.status) || undefined,
      retryAfterMs, slug, episode, sources: []
    }, 503, { ...SOURCE_REFRESH_CACHE_HEADERS,
      ...(retryAfterMs ? { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) } : {}) });
  }
}

async function findTioAnimeSlugFromCatalog(title) {
  const normalized = normalizeTitle(title);
  if (!normalized) return null;

  const lowerTitle = String(title || "").toLowerCase();
  if (lowerTitle.includes("chainsaw") && lowerTitle.includes("reze")) {
    return { slug: "chainsaw-man-movie-rezehen", title: "Chainsaw Man Movie: Reze-hen", match: "hardcoded-override" };
  }
  const payload = await getTioAnimeSlugCatalog({
    force: false,
    pages: HOSTED_RUNTIME ? TIOANIME_HOSTED_SLUG_MAX_PAGES : 6
  });
  const expectedInstallment = explicitSourceInstallmentIdentity(title);
  const candidates = seasonSafeSourceTitleCandidates([title]).map(normalizeTitle).filter(Boolean);
  const itemsBySlug = new Map((payload.items || []).map((entry) => [entry.slug, entry]));
  for (const key of candidates) {
    const slug = payload.byTitle?.[key];
    if (slug) {
      const item = itemsBySlug.get(slug);
      return { slug, title: item?.title || title, match: "exact-title-key" };
    }
  }
  const candidateSet = new Set(candidates);
  const found = (payload.items || []).find((item) => {
    const itemTitle = normalizeTitle(item.title);
    return candidateSet.has(itemTitle);
  });
  if (found) return { slug: found.slug, title: found.title, match: "normalized-title" };

  // Fallback: squashed matching (e.g. "Ichijouma Mankitsu-gurashi!" vs "Ichijouma Mankitsugurashi!")
  const squashedNormalized = normalized.replace(/\s+/g, "");
  if (squashedNormalized) {
    const foundSquashed = (payload.items || []).find((item) => {
      const itemTitle = normalizeTitle(item.title).replace(/\s+/g, "");
      return itemTitle === squashedNormalized;
    });
    if (foundSquashed) return { slug: foundSquashed.slug, title: foundSquashed.title, match: "squashed-normalized-title" };
  }

  const aniListMatch = await fetchAniListBestMatchForTitle(title).catch(() => null);
  const translatedTitles = [
    aniListMatch?.title?.romaji,
    aniListMatch?.title?.userPreferred,
    aniListMatch?.title?.english,
    ...(Array.isArray(aniListMatch?.synonyms) ? aniListMatch.synonyms : [])
  ].filter(Boolean);
  for (const translatedTitle of translatedTitles) {
    if (expectedInstallment && explicitSourceInstallmentIdentity(translatedTitle) !== expectedInstallment) continue;
    for (const translatedCandidate of seasonSafeSourceTitleCandidates([translatedTitle])) {
      const translatedSlug = payload.byTitle?.[normalizeTitle(translatedCandidate)];
      if (translatedSlug) {
        const item = payload.items.find((entry) => entry.slug === translatedSlug);
        return {
          slug: translatedSlug,
          title: item?.title || translatedTitle,
          match: "anilist-title"
        };
      }
    }
  }
  return null;
}

async function fetchTioAnimeEpisodeSourcesDirect(slug, episode) {
  const safeSlug = String(slug || "").trim().replace(/^\/+|\/+$/g, "");
  const epNum = Number(String(episode || "").match(/\d+/)?.[0] || 0);
  if (!safeSlug || !epNum) {
    return { ok: false, error: "slug and numeric episode are required.", sources: [] };
  }
  const episodeUrl = `${TIOANIME_BASE}/ver/${encodeURIComponent(safeSlug)}-${epNum}`;
  const upstream = await fetchWithTimeout(episodeUrl, { headers: TIOANIME_HEADERS }, 9000);
  if (upstream.status === 404 || upstream.status === 410) {
    return { ok: false, notFound: true, upstreamStatus: upstream.status,
      error: `TioAnime episode page returned HTTP ${upstream.status}.`, sources: [] };
  }
  if (!upstream.ok) throw upstreamHttpError("TioAnime episode", upstream);
  const html = await upstream.text();
  const sources = parseTioAnimeVideoSources(html, episodeUrl);
  if (!sources.length) {
    throw Object.assign(new Error("TioAnime episode source data unavailable."), { status: 502 });
  }
  const playableSources = sources.filter((source) => {
    const prov = String(source.provider).toLowerCase();
    const url = String(source.url).toLowerCase();
    return !prov.includes("mega") && !prov.includes("mediafire") && !url.includes("mega.nz") && !url.includes("mediafire.com");
  });
  return {
    ok: playableSources.length > 0,
    source: "TioAnime Direct",
    slug: safeSlug,
    episode: epNum,
    episodeUrl,
    count: playableSources.length,
    sources: playableSources,
    mega: sources.filter((source) => /mega/i.test(source.provider) || /mega\.nz/i.test(source.url)).map((source) => source.url)
  };
}

function parseTioAnimeVideoSources(html = "", episodeUrl = "") {
  const match = String(html).match(/var\s+videos\s*=\s*(\[[\s\S]*?\]);/i);
  if (!match) return [];
  let rows = [];
  try {
    rows = JSON.parse(match[1]);
  } catch (jsonError) {
    try {
      rows = vm.runInNewContext(match[1], Object.create(null), { timeout: 1000 });
    } catch (vmError) {
      log("warn", `TioAnime videos array parse failed: ${vmError.message || jsonError.message}`);
      return [];
    }
  }
  const seen = new Set();
  return (Array.isArray(rows) ? rows : [])
    .map((row, index) => {
      const provider = Array.isArray(row) ? String(row[0] || `Source ${index + 1}`).trim() : "";
      const url = Array.isArray(row) ? decodeTioAnimeEmbedUrl(row[1] || "") : "";
      if (!url || seen.has(url)) return null;
      seen.add(url);
      return {
        provider: provider || `Source ${index + 1}`,
        url,
        type: "iframe",
        externalUrl: url,
        externalType: "iframe",
        siteUrl: episodeUrl,
        language: "es",
        quality: "embed"
      };
    })
    .filter(Boolean);
}

function decodeTioAnimeEmbedUrl(value = "") {
  const url = String(value || "").trim()
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&");
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("//")) return `https:${url}`;
  return url;
}

// ΓöÇΓöÇ AnimeAV1 direct scraper ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

async function handleAnimeAv1Health(response) {
  // Actually test connectivity to AnimeAV1 instead of blindly returning ok:true.
  let reachable = false;
  try {
    const probe = await fetchWithTimeout(ANIMEAV1_BASE, { method: "HEAD", headers: ANIMEAV1_HEADERS }, 5000);
    reachable = probe.ok;
  } catch { /* unreachable */ }
  sendJson(response, {
    ok: reachable,
    source: "AnimeAV1 direct scraper",
    hosted: HOSTED_RUNTIME,
    baseUrl: ANIMEAV1_BASE,
    catalogCached: Boolean(animeAv1SlugCatalogMemory),
    catalogSize: animeAv1SlugCatalogMemory?.count || 0
  });
}

async function handleAnimeAv1Slugs(url, response) {
  const force = url.searchParams.get("force") === "1";
  const pages = Math.max(1, Math.min(ANIMEAV1_CATALOG_PAGES, Number(url.searchParams.get("pages") || ANIMEAV1_CATALOG_PAGES)));
  try {
    const payload = await getAnimeAv1SlugCatalog({ force, pages });
    sendJson(response, payload);
  } catch (error) {
    sendJson(response, {
      ok: false,
      source: "AnimeAV1",
      error: "AnimeAV1 slug catalog is unavailable right now.",
      detail: error.message,
      items: [],
      byTitle: {}
    }, 502);
  }
}

// ΓöÇΓöÇ Smart Source crawler: jkanime.net ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
// Powers the client's "Crawl & Add" (POST /api/crawl {kind,url}). jkanime episode
// pages embed a `servers = [...]` array whose `remote` field is a base64-encoded
// playable embed URL (Streamwish/Mega/Voe/ΓÇª), so we resolve those into episodes
// the app can play like any external source.
const JK_BASE = "https://jkanime.net";
const JK_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
  Referer: `${JK_BASE}/`
};
// Streamable embed hosts ranked first; pure download lockers are dropped.
const JK_GOOD_HOSTS = ["streamwish", "sfastwish", "filemoon", "voe", "vidhide", "mp4upload", "streamtape", "doodstream", "dood", "mixdrop", "okru", "ok.ru", "yourupload", "mega"];

async function mapLimit(items, limit, fn) {
  const out = [];
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

function prettifyJkSlug(slug) {
  return String(slug || "").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
}

function parseJkanimeServers(html) {
  const m = String(html || "").match(/servers\s*=\s*(\[[\s\S]*?\])\s*;/);
  if (!m) return [];
  let arr;
  try { arr = JSON.parse(m[1]); } catch { return []; }
  const out = [];
  for (const s of Array.isArray(arr) ? arr : []) {
    let url = "";
    try { url = Buffer.from(String(s.remote || ""), "base64").toString("utf8").trim(); } catch { /* ignore */ }
    url = url.replace(/\s+/g, "");
    // Normalise protocol-relative (//host/...) and JKAnime-relative (/path) URLs
    if (url.startsWith("//")) url = "https:" + url;
    else if (url.startsWith("/")) url = `${JK_BASE}${url}`;
    if (!/^https?:\/\//i.test(url)) continue;
    out.push({ server: String(s.server || "").trim(), url });
  }
  return out;
}

function jkRankEmbeds(sources) {
  const seen = new Set();
  const ranked = [];
  for (const s of sources) {
    if (seen.has(s.url)) continue;
    seen.add(s.url);
    const host = ((s.url.match(/^https?:\/\/([^/]+)/) || [])[1] || "").toLowerCase();
    if (/mediafire/i.test(host)) continue;             // download page, not inline-playable
    const score = JK_GOOD_HOSTS.findIndex((h) => host.includes(h));
    ranked.push({ provider: s.server || host, url: s.url, host, score: score < 0 ? 99 : score });
  }
  ranked.sort((a, b) => a.score - b.score);
  return ranked;
}

async function fetchJkanimeEpisode(slug, episode, attempt = 0) {
  const epUrl = `${JK_BASE}/${encodeURIComponent(slug)}/${encodeURIComponent(episode)}`;
  let r;
  try {
    // A shorter first deadline plus one retry recovered measured transient
    // aborts faster than the previous single eight-second wait.
    r = await fetchWithTimeout(
      epUrl,
      { headers: JK_HEADERS },
      HOSTED_RUNTIME ? (attempt === 0 ? 5000 : 8000) : 12000
    );
  } catch (error) {
    if (HOSTED_RUNTIME && attempt === 0 && error?.name === "AbortError") {
      await wait(180);
      return fetchJkanimeEpisode(slug, episode, 1);
    }
    throw error;
  }
  if (!r.ok) {
    if (r.status === 404 || r.status === 410) return null;
    if (HOSTED_RUNTIME && attempt === 0 && [408, 500, 502, 503, 504].includes(r.status)) {
      try { await r.body?.cancel?.(); } catch { /* response already closed */ }
      await wait(180);
      return fetchJkanimeEpisode(slug, episode, 1);
    }
    throw upstreamHttpError("JKAnime episode", r);
  }
  const html = await r.text();
  const embeds = jkRankEmbeds(parseJkanimeServers(html));
  // A 200 response without the normal server block is usually a temporary
  // challenge/interstitial, not proof that the episode is missing. Surface it
  // as a transient failure so neither memory nor the CDN caches a false miss.
  if (!embeds.length) {
    if (HOSTED_RUNTIME && attempt === 0) {
      await wait(180);
      return fetchJkanimeEpisode(slug, episode, 1);
    }
    throw new Error("JKAnime episode page returned no source embeds.");
  }
  const ogTitle = (html.match(/property="og:title"\s+content="([^"]+)"/i) || [])[1] || "";
  const ogImage = (html.match(/property="og:image"\s+content="([^"]+)"/i) || [])[1] || "";
  const title = decodeHtmlEntities(ogTitle)
    .replace(/\s+(?:Episodio\s+)?\d+\s+(?:Sub|Latino|Espa├▒ol|Castellano)[\s\S]*$/i, "")
    .replace(/\s+Sub Espa├▒ol.*$/i, "")
    .trim() || prettifyJkSlug(slug);
  return { slug, episode: Number(episode) || 0, title, image: ogImage, embeds, episodeUrl: epUrl };
}

function buildCrawlCatalog(records, opts = {}) {
  const source = opts.source || "crawl";
  const idPrefix = opts.idPrefix || "crawl";
  const byKey = new Map();
  for (const e of records) {
    if (!e || !e.embeds?.length) continue;
    const key = e.key || e.slug;
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        id: `${idPrefix}-${key}`,
        title: e.title || prettifyJkSlug(key),
        romajiTitle: e.title || prettifyJkSlug(key),
        image: e.image || "",
        genre: "anime",
        status: "",
        source,
        description: `Imported from ${source} via Smart Source.`,
        episodes: []
      };
      byKey.set(key, entry);
    }
    if (!entry.image && e.image) entry.image = e.image;
    if ((!entry.title || /^[a-z0-9 ]+$/i.test(entry.title)) && e.title) entry.title = entry.romajiTitle = e.title;
    const isDirect = (u) => /\.(m3u8|mp4|webm|m4v)(\?|#|$)/i.test(String(u));
    const sources = e.embeds.map((x) => {
      const direct = isDirect(x.url);
      return { provider: x.provider, url: x.url, externalUrl: direct ? "" : x.url, videoUrl: direct ? x.url : "", type: direct ? "direct" : "iframe", siteUrl: e.episodeUrl };
    });
    const primary = sources[0];
    entry.episodes.push({
      episode: e.episode,
      season: 1,
      title: `Episodio ${e.episode}`,
      videoUrl: primary.videoUrl,
      externalUrl: primary.externalUrl,
      type: primary.type,
      siteUrl: e.episodeUrl,
      sources
    });
  }
  for (const entry of byKey.values()) {
    const seenEp = new Set();
    entry.episodes = entry.episodes
      .filter((ep) => (seenEp.has(ep.episode) ? false : (seenEp.add(ep.episode), true)))
      .sort((a, b) => a.episode - b.episode);
    entry.totalEpisodes = entry.episodes.length;
    entry.episode = entry.episodes[entry.episodes.length - 1]?.episode || 1;
  }
  return [...byKey.values()];
}

async function crawlJkanimeSite(limit = 18) {
  const r = await fetchWithTimeout(`${JK_BASE}/`, { headers: JK_HEADERS }, HOSTED_RUNTIME ? 9000 : 14000);
  if (!r.ok) throw new Error(`jkanime homepage HTTP ${r.status}`);
  const html = await r.text();
  const pairs = [];
  const seen = new Set();
  for (const m of html.matchAll(/href="https:\/\/jkanime\.net\/([a-z0-9-]+)\/(\d+)"/g)) {
    const key = `${m[1]}/${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ slug: m[1], episode: Number(m[2]) });
    if (pairs.length >= limit) break;
  }
  const records = await mapLimit(pairs, 5, (p) => fetchJkanimeEpisode(p.slug, p.episode).catch(() => null));
  return records.filter(Boolean);
}

async function crawlJkanimeAnime(slug, cap = HOSTED_RUNTIME ? 26 : 60) {
  const r = await fetchWithTimeout(`${JK_BASE}/${encodeURIComponent(slug)}/`, { headers: JK_HEADERS }, HOSTED_RUNTIME ? 8000 : 12000);
  if (!r.ok) throw new Error(`jkanime anime page HTTP ${r.status}`);
  const html = await r.text();
  const nums = new Set();
  // Slugs are [a-z0-9-] only, so they need no regex escaping.
  for (const m of html.matchAll(new RegExp(`href="https://jkanime\\.net/${slug}/(\\d+)/?"`, "g"))) {
    nums.add(Number(m[1]));
  }
  if (!nums.size) throw new Error("No episodes found on the anime page.");

  let episodes;
  if (nums.size <= 2) {
    // jkanime statically links only the latest episode; for a sequential anime
    // that number IS the episode count, so rebuild the full 1..latest range
    // (newest first, capped) instead of importing a single episode.
    const latest = Math.max(...nums);
    const start = Math.max(1, latest - cap + 1);
    episodes = [];
    for (let e = latest; e >= start; e--) episodes.push(e);
  } else {
    episodes = [...nums].sort((a, b) => b - a).slice(0, cap);
  }

  const records = await mapLimit(episodes, 6, (ep) => fetchJkanimeEpisode(slug, ep).catch(() => null));
  return records.filter(Boolean);
}

function parseJkUrl(rawUrl) {
  const m = String(rawUrl || "").match(/jkanime\.net\/([a-z0-9-]+)(?:\/(\d+))?/i);
  if (!m) return { slug: null, episode: null };
  if (["directorio", "buscar", "horario", "perfil", "registro", "jkplayer", "ajax"].includes(m[1])) {
    return { slug: null, episode: null };
  }
  return { slug: m[1], episode: m[2] ? Number(m[2]) : null };
}

async function handleJKAnimeHealth(response) {
  // Actually test connectivity to JKAnime instead of blindly returning ok:true.
  let reachable = false;
  try {
    const probe = await fetchWithTimeout(JK_BASE, { method: "HEAD", headers: JK_HEADERS }, 5000);
    reachable = probe.ok;
  } catch { /* unreachable */ }
  sendJson(response, {
    ok: reachable,
    source: "JKAnime direct scraper",
    baseUrl: JK_BASE,
    hosted: HOSTED_RUNTIME,
    cachedEpisodeSources: jkAnimeSourceCache.size
  });
}

async function handleJKAnimeSlugs(url, response) {
  const force = url.searchParams.get("force") === "1";
  try {
    const payload = await getJKAnimeSlugCatalog({ force });
    sendJson(response, payload, 200, { "Cache-Control": "public, max-age=300" });
  } catch (error) {
    sendJson(response, {
      ok: false,
      source: "JKAnime",
      error: "JKAnime slug catalog is unavailable right now.",
      detail: error.message,
      byTitle: {},
      items: []
    }, 502);
  }
}

async function handleJKAnimeSearch(url, response) {
  const title = url.searchParams.get("title") || "";
  const id = url.searchParams.get("id") || "";
  if (!title && !id) {
    sendJson(response, { ok: false, error: "title or id is required." }, 400);
    return;
  }
  const cacheKey = normalizeTitle(`${id || ""} ${title || ""}`) || String(id || title);
  const cached = jkAnimeSlugSearchCache.get(cacheKey);
  const ttl = cached?.data?.retryable ? 15000 : cached?.data?.found === false ? JKANIME_MISS_CACHE_TTL_MS : JKANIME_SLUG_CACHE_TTL_MS;
  if (cached && Date.now() - cached.ts < ttl) {
    sendJson(response, cached.data);
    return;
  }

  try {
    const media = id ? await fetchAniListMediaById(id).catch(() => null) : null;
    const match = await findJKAnimeSlugForShow({
      title,
      anilistId: id,
      romajiTitle: media?.title?.romaji || "",
      englishTitle: media?.title?.english || "",
      nativeTitle: media?.title?.native || "",
      aliases: media?.synonyms || []
    });
    const payload = match?.slug
      ? {
          ok: true,
          slug: match.slug,
          title: match.title || cleanJKAnimeTitle(title) || prettifyJkSlug(match.slug),
          source: "JKAnime",
          match: match.match || "slug"
        }
      : { ok: false, found: false, source: "JKAnime", error: "No matching JKAnime slug found.", id, title };
    jkAnimeSlugSearchCache.set(cacheKey, { data: payload, ts: Date.now() });
    sendJson(response, payload);
  } catch (error) {
    const payload = {
      ok: false,
      retryable: true,
      source: "JKAnime",
      error: "JKAnime search failed.",
      detail: error.message,
      id,
      title
    };
    jkAnimeSlugSearchCache.set(cacheKey, { data: payload, ts: Date.now() });
    sendJson(response, payload);
  }
}

async function handleJKAnimeSources(url, response) {
  let slug = url.searchParams.get("slug") || "";
  const episode = url.searchParams.get("episode") || "";
  const title = url.searchParams.get("title") || "";
  const id = url.searchParams.get("id") || "";
  const forceRefresh = url.searchParams.get("refresh") === "1";
  if (!slug && (title || id)) {
    const match = await findJKAnimeSlugForShow({ title, anilistId: id }).catch(() => null);
    slug = match?.slug || "";
  }

  const safeSlug = cleanJKAnimeSlug(slug);
  const epNum = Number(String(episode || "").match(/\d+/)?.[0] || 0);
  if (!safeSlug || !epNum) {
    sendJson(response, { ok: false, error: "slug and numeric episode are required.", sources: [] }, 400);
    return;
  }

  const cacheKey = `${safeSlug}:${epNum}`;
  const cached = jkAnimeSourceCache.get(cacheKey);
  const cachedTtl = cached?.data?.ok ? JKANIME_CACHE_TTL_MS : JKANIME_MISS_CACHE_TTL_MS;
  if (!forceRefresh && cached && Date.now() - cached.ts < cachedTtl) {
    sendJson(
      response,
      cached.data,
      cached.data.ok ? 200 : 404,
      cached.data.ok ? REGULAR_SOURCE_SUCCESS_CACHE_HEADERS : REGULAR_SOURCE_MISS_CACHE_HEADERS
    );
    return;
  }

  try {
    const inflightKey = forceRefresh ? `${cacheKey}:refresh` : cacheKey;
    const data = await coalesceInflight(
      jkAnimeSourceInflight,
      inflightKey,
      () => {
        const cooldown = playbackProviderCooldownError("jkanime");
        if (cooldown) throw cooldown;
        return fetchJKAnimeEpisodeSourcesDirect(safeSlug, epNum);
      }
    );
    jkAnimeSourceCache.set(cacheKey, { data, ts: Date.now() });
    sendJson(
      response,
      data,
      data.ok ? 200 : 404,
      forceRefresh
        ? SOURCE_REFRESH_CACHE_HEADERS
        : (data.ok ? REGULAR_SOURCE_SUCCESS_CACHE_HEADERS : REGULAR_SOURCE_MISS_CACHE_HEADERS)
    );
  } catch (error) {
    if (cached?.data?.ok) {
      sendJson(response, { ...cached.data, stale: true }, 200, forceRefresh
        ? SOURCE_REFRESH_CACHE_HEADERS
        : REGULAR_SOURCE_SUCCESS_CACHE_HEADERS);
      return;
    }
    const status = /HTTP 404|not found|No JKAnime/i.test(error.message) ? 404 : 503;
    const retryAfterMs = status === 404 ? 0 : recordPlaybackProviderFailure("jkanime", error);
    const data = {
      ok: false,
      source: "JKAnime",
      error: "JKAnime sources unavailable.",
      detail: error.message,
      retryAfterMs,
      upstreamStatus: Number(error.status) || undefined,
      slug: safeSlug,
      episode: epNum,
      sources: []
    };
    if (status === 404) jkAnimeSourceCache.set(cacheKey, { data, ts: Date.now() });
    sendJson(response, data, status, status === 404 && !forceRefresh
      ? REGULAR_SOURCE_MISS_CACHE_HEADERS
      : { ...SOURCE_REFRESH_CACHE_HEADERS, ...(retryAfterMs ? { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) } : {}) });
  }
}

async function fetchJKAnimeEpisodeSourcesDirect(slug, episode) {
  const safeSlug = cleanJKAnimeSlug(slug);
  const epNum = Number(episode);
  if (!safeSlug || !epNum) throw new Error("slug and numeric episode are required.");
  const record = await fetchJkanimeEpisode(safeSlug, epNum);
  if (!record?.embeds?.length) {
    return {
      ok: false,
      source: "JKAnime",
      slug: safeSlug,
      episode: epNum,
      episodeUrl: `${JK_BASE}/${safeSlug}/${epNum}`,
      title: record?.title || prettifyJkSlug(safeSlug),
      image: record?.image || "",
      sources: []
    };
  }
  const isDirect = (value) => {
    const url = String(value || "");
    if (!/\.(m3u8|mp4|webm|m4v)(?:$|[?#])/i.test(url)) return false;
    try {
      return !/\/(?:e|embed)(?:\/|$)/i.test(new URL(url).pathname);
    } catch {
      return false;
    }
  };
  const seen = new Set();
  const sources = record.embeds
    .map((embed, index) => {
      const sourceUrl = embed.url || "";
      if (!sourceUrl || seen.has(sourceUrl)) return null;
      seen.add(sourceUrl);
      const direct = isDirect(sourceUrl);
      return {
        id: `jkanime-${safeSlug}-${epNum}-${index + 1}`,
        provider: embed.provider || embed.host || `Source ${index + 1}`,
        url: sourceUrl,
        type: direct ? "direct" : "iframe",
        videoUrl: direct ? sourceUrl : "",
        externalUrl: direct ? "" : sourceUrl,
        siteUrl: record.episodeUrl,
        sourceRank: embed.score ?? index
      };
    })
    .filter(Boolean);
  return {
    ok: sources.length > 0,
    source: "JKAnime",
    slug: safeSlug,
    episode: epNum,
    title: record.title,
    image: record.image,
    episodeUrl: record.episodeUrl,
    count: sources.length,
    sources
  };
}

async function getJKAnimeSlugCatalog({ force = false } = {}) {
  if (!force && jkAnimeSlugCatalogMemory?.ok && Date.now() - jkAnimeSlugCatalogMemoryAt < JKANIME_SLUG_CACHE_TTL_MS) {
    return { ...jkAnimeSlugCatalogMemory, cached: true, memory: true };
  }
  if (!force && jkAnimeSlugCatalogPromise) return jkAnimeSlugCatalogPromise;
  jkAnimeSlugCatalogPromise = buildJKAnimeSlugCatalog({ force })
    .finally(() => {
      jkAnimeSlugCatalogPromise = null;
    });
  return jkAnimeSlugCatalogPromise;
}

async function buildJKAnimeSlugCatalog({ force = false } = {}) {
  const cacheKey = "jkanime-slug-catalog";
  const cached = !force ? readPersistentCache(cacheKey, JKANIME_SLUG_CACHE_TTL_MS) : null;
  if (cached?.payload?.ok) {
    jkAnimeSlugCatalogMemory = { ...cached.payload, cached: true };
    jkAnimeSlugCatalogMemoryAt = Date.now();
    return { ...jkAnimeSlugCatalogMemory };
  }

  const bySlug = new Map();
  const byTitle = {};
  const add = (item, source = "homepage") => {
    const slug = cleanJKAnimeSlug(item?.slug);
    const title = cleanJKAnimeTitle(item?.title || item?.name || prettifyJkSlug(slug));
    if (!slug || !title) return;
    if (!bySlug.has(slug)) {
      bySlug.set(slug, { slug, title, siteUrl: `${JK_BASE}/${slug}/`, source });
    }
    jkAnimeTitleKeys(title, slug).forEach((key) => {
      if (key && !byTitle[key]) byTitle[key] = slug;
    });
  };

  // Homepage gives us recent episode links quickly; it is not a full directory,
  // but it warms the active/on-air titles that users are most likely to click.
  const records = await crawlJkanimeSite(HOSTED_RUNTIME ? 18 : 36).catch(() => []);
  records.forEach((record) => add(record, "homepage-latest"));

  const payload = {
    ok: true,
    source: "JKAnime",
    count: bySlug.size,
    items: [...bySlug.values()],
    byTitle
  };
  jkAnimeSlugCatalogMemory = payload;
  jkAnimeSlugCatalogMemoryAt = Date.now();
  writePersistentCache(cacheKey, { payload });
  return payload;
}

async function findJKAnimeSlugForShow(show = {}) {
  let catalog = jkAnimeSlugCatalogMemory;
  if (!catalog) {
    const persisted = readPersistentCache("jkanime-slug-catalog", JKANIME_SLUG_CACHE_TTL_MS);
    catalog = persisted?.payload?.ok ? persisted.payload : null;
  }
  if (!catalog && jkAnimeSlugCatalogPromise) {
    catalog = await Promise.race([
      jkAnimeSlugCatalogPromise.catch(() => null),
      wait(650).then(() => null)
    ]);
  }
  if (!catalog) getJKAnimeSlugCatalog().catch(() => null);
  const byTitle = catalog?.byTitle || {};
  for (const title of jkAnimeTitleCandidates(show)) {
    const direct = byTitle[normalizeTitle(title)];
    if (direct) return { slug: direct, title, match: "catalog" };
  }

  const candidates = jkAnimeSlugCandidates(show);
  for (const candidate of candidates) {
    const verified = await verifyJKAnimeSlug(candidate.slug, candidate.title).catch(() => null);
    if (verified?.slug) return { ...verified, match: candidate.match };
  }
  return null;
}

async function verifyJKAnimeSlug(slug, fallbackTitle = "") {
  const safeSlug = cleanJKAnimeSlug(slug);
  if (!safeSlug) return null;
  const r = await fetchWithTimeout(`${JK_BASE}/${encodeURIComponent(safeSlug)}/`, { headers: JK_HEADERS }, HOSTED_RUNTIME ? 4500 : 7000);
  if (!r.ok) return null;
  const html = await r.text();
  const title = cleanJKAnimeTitle(
    (html.match(/property=["']og:title["']\s+content=["']([^"']+)["']/i) || [])[1]
    || (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1]
    || fallbackTitle
    || prettifyJkSlug(safeSlug)
  );
  return { slug: safeSlug, title, siteUrl: `${JK_BASE}/${safeSlug}/` };
}

function jkAnimeTitleCandidates(show = {}) {
  const media = show?.media || {};
  const titleObj = media.title || {};
  const candidates = [
    show.title,
    show.romajiTitle,
    show.englishTitle,
    show.nativeTitle,
    show.sourceTitle,
    titleObj.romaji,
    titleObj.english,
    titleObj.native,
    ...(show.aliases || []),
    ...(show.alternativeTitles || []),
    ...(show.synonyms || []),
    ...(media.synonyms || [])
  ];
  const expanded = seasonSafeSourceTitleCandidates(candidates);
  const seen = new Set();
  return expanded
    .map((title) => cleanJKAnimeTitle(title))
    .filter((title) => {
      const key = normalizeTitle(title);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 10);
}

function jkAnimeSlugCandidates(show = {}) {
  const out = [];
  const seen = new Set();
  for (const title of jkAnimeTitleCandidates(show)) {
    const slug = jkAnimeSlugify(title);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, title, match: "generated" });
  }
  return out.slice(0, 14);
}

function jkAnimeTitleKeys(title, slug = "") {
  const keys = new Set();
  [
    title,
    stripSeasonWordsForSlugLookup(title),
    slug.replace(/-/g, " "),
    ...seasonTitleVariants(title),
    ...seasonTitleVariants(slug.replace(/-/g, " "))
  ].filter(Boolean).forEach((value) => {
    const key = normalizeTitle(value);
    if (key) keys.add(key);
  });
  return [...keys];
}

function cleanJKAnimeTitle(value = "") {
  return stripHtml(String(value || ""))
    .replace(/\s*[|\-ΓÇô┬╖┬╗:].*$/, " ")
    .replace(/\s+(?:Episodio|Episode)\s*\d+.*$/i, "")
    .replace(/\s+(?:Sub|Latino|Espa[n├▒]ol|Online|JKAnime)\b.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanJKAnimeSlug(value = "") {
  return String(value || "")
    .toLowerCase()
    .replace(/^https?:\/\/(?:www\.)?jkanime\.net\//i, "")
    .split("/")[0]
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function jkAnimeSlugify(value = "") {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['ΓÇÖ`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ΓöÇΓöÇ Anim├⌐OnlineNinja (Latino dub) ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
// Site uses the Dooplay WordPress theme. Flow per episode:
//   1. GET /episodio/{slug}-cap-{N}/ ΓåÆ extract nonce + data-post
//   2. POST /wp-admin/admin-ajax.php (doo_player_ajax) ΓåÆ saidochesto embed URL
//   3. GET saidochesto.top/embed.php?id=N ΓåÆ parse .OD_LAT server list

function decodeAnimeNeonData(values = []) {
  const cache = new Map();
  const decode = (index) => {
    if (index === -1 || index === -2) return undefined;
    if (index === -3) return NaN;
    if (index === -4) return Infinity;
    if (index === -5) return -Infinity;
    if (index === -6) return -0;
    if (typeof index !== "number") return index;
    if (cache.has(index)) return cache.get(index);
    const value = values[index];
    if (Array.isArray(value)) {
      if (value[0] === "Date") return new Date(value[1]);
      if (value[0] === "BigInt") return BigInt(value[1]);
      if (value[0] === "RegExp") return new RegExp(value[1], value[2] || "");
      const output = [];
      cache.set(index, output);
      value.forEach((item) => output.push(decode(item)));
      return output;
    }
    if (value && typeof value === "object") {
      const output = {};
      cache.set(index, output);
      Object.entries(value).forEach(([key, item]) => {
        output[key] = decode(item);
      });
      return output;
    }
    return value;
  };
  return decode(0);
}

function animeNeonDataNode(payload = {}) {
  const nodes = Array.isArray(payload.nodes) ? payload.nodes : [];
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    if (Array.isArray(nodes[index]?.data)) return decodeAnimeNeonData(nodes[index].data);
  }
  return null;
}

function setAnimeNeonCache(map, key, value, maxEntries = 300) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) map.delete(map.keys().next().value);
}

function cleanAnimeNeonTitle(value = "") {
  return String(value || "")
    .replace(/\((?:latino|castellano|sub(?:titulado)?(?:\s+espanol)?)\)/ig, " ")
    .replace(/\b(?:latino|castellano|subtitulado)\b\s*$/ig, " ")
    .replace(/\btemporada\b/ig, "season")
    .replace(/\bparte\b/ig, "part")
    .replace(/\s+/g, " ")
    .trim();
}

function animeNeonInstallmentIdentity(value = "") {
  return explicitSourceInstallmentIdentity(cleanAnimeNeonTitle(value));
}

function animeNeonFormatKey(value = "") {
  const text = String(value || "").toLowerCase();
  if (/movie|film|pel[ií]cula/.test(text)) return "movie";
  if (/\bova\b/.test(text)) return "ova";
  if (/\bona\b/.test(text)) return "ona";
  if (/special|especial/.test(text)) return "special";
  if (/\btv\b/.test(text)) return "tv";
  return "";
}

function animeNeonTitleScore(item = {}, requestedTitles = [], language = "", format = "") {
  if (language && String(item.language || "").toLowerCase() !== language.toLowerCase()) return -Infinity;
  const candidateTitle = cleanAnimeNeonTitle(item.title);
  const candidateKey = normalizeTitle(candidateTitle);
  const candidateInstallment = animeNeonInstallmentIdentity(candidateTitle);
  let best = -Infinity;
  for (const requestedTitle of requestedTitles) {
    const cleanRequested = cleanAnimeNeonTitle(requestedTitle);
    const requestedKey = normalizeTitle(cleanRequested);
    if (!requestedKey || !candidateKey) continue;
    const requestedInstallment = animeNeonInstallmentIdentity(cleanRequested);
    if (requestedInstallment && requestedInstallment !== candidateInstallment) continue;
    if (candidateKey === requestedKey) {
      best = Math.max(best, 120);
      continue;
    }
    const requestedTokens = new Set(requestedKey.split(" ").filter(Boolean));
    const candidateTokens = new Set(candidateKey.split(" ").filter(Boolean));
    const common = [...requestedTokens].filter((token) => candidateTokens.has(token)).length;
    const coverage = common / Math.max(requestedTokens.size, candidateTokens.size, 1);
    if (coverage >= 0.9) best = Math.max(best, 90 + coverage * 10);
  }
  if (!Number.isFinite(best)) return best;
  const requestedFormat = animeNeonFormatKey(format);
  const candidateFormat = animeNeonFormatKey(item.type);
  if (requestedFormat && candidateFormat && requestedFormat !== candidateFormat) best -= 40;
  return best;
}

let _animeNeonCatalogCache;

function animeNeonCatalogTitleKeys(value = "") {
  const cleaned = cleanAnimeNeonTitle(value);
  const values = new Set([cleaned]);
  const withoutParentheses = cleaned.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  if (withoutParentheses) values.add(withoutParentheses);
  for (const match of cleaned.matchAll(/\(([^)]+)\)/g)) {
    const alias = cleanAnimeNeonTitle(match[1]);
    if (alias && alias.length >= 3) values.add(alias);
  }
  return [...values].map(normalizeTitle).filter(Boolean);
}

function readAnimeNeonCatalog() {
  if (_animeNeonCatalogCache !== undefined) return _animeNeonCatalogCache;
  try {
    const payload = JSON.parse(fs.readFileSync(path.join(root, "scraper", "animeneon-catalog.json"), "utf8"));
    const items = (Array.isArray(payload?.items) ? payload.items : []).filter((item) => (
      item?.title && item?.slug && item?.nanoid && item?.language && Number(item?.episodes || 0) > 0
    ));
    const byLanguageTitle = new Map();
    for (const item of items) {
      for (const titleKey of animeNeonCatalogTitleKeys(item.title)) {
        const key = `${String(item.language).toLowerCase()}:${titleKey}`;
        const list = byLanguageTitle.get(key) || [];
        list.push(item);
        byLanguageTitle.set(key, list);
      }
    }
    _animeNeonCatalogCache = { items, byLanguageTitle, generatedAt: payload.generatedAt || "" };
  } catch {
    _animeNeonCatalogCache = { items: [], byLanguageTitle: new Map(), generatedAt: "" };
  }
  return _animeNeonCatalogCache;
}

function animeNeonStaticCandidates(requestedTitles = [], language = "", format = "", year = 0) {
  const catalog = readAnimeNeonCatalog();
  if (!catalog.items.length) return [];
  const lang = String(language || "").toLowerCase();
  const candidates = new Set();
  const requestedKeys = new Set(requestedTitles.flatMap(animeNeonCatalogTitleKeys));
  const requestedInstallments = new Set(
    requestedTitles.map(animeNeonInstallmentIdentity).filter(Boolean)
  );
  for (const key of requestedKeys) {
    for (const item of catalog.byLanguageTitle.get(`${lang}:${key}`) || []) candidates.add(item);
  }
  const requestedYear = Number(year || 0);
  return [...candidates]
    .map((item) => {
      const exactAlias = animeNeonCatalogTitleKeys(item.title).some((key) => requestedKeys.has(key));
      const score = Math.max(
        exactAlias ? 120 : -Infinity,
        animeNeonTitleScore(item, requestedTitles, language, format)
      );
      const itemYear = Number(item.year || 0);
      const yearMismatch = requestedYear > 0 && itemYear > 0 && Math.abs(requestedYear - itemYear) > 1;
      const requestedFormat = animeNeonFormatKey(format);
      const candidateFormat = animeNeonFormatKey(item.type);
      const formatMismatch = requestedFormat && candidateFormat && requestedFormat !== candidateFormat;
      const candidateInstallment = animeNeonInstallmentIdentity(item.title);
      const installmentMismatch = requestedInstallments.size
        ? !requestedInstallments.has(candidateInstallment)
        : Boolean(candidateInstallment);
      return { item, score: score - (formatMismatch ? 40 : 0), yearMismatch, installmentMismatch };
    })
    .filter((entry) => !entry.yearMismatch && !entry.installmentMismatch && entry.score >= 90)
    .sort((left, right) => (
      right.score - left.score || Number(right.item.episodes || 0) - Number(left.item.episodes || 0)
    ))
    .map((entry) => entry.item);
}

function applyAnimeNeonAvailability(item = {}) {
  const titles = [
    item.title,
    item.romajiTitle,
    item.englishTitle,
    ...(Array.isArray(item.aliases) ? item.aliases : [])
  ].filter(Boolean);
  const match = animeNeonStaticCandidates(titles, "Lat", item.format || item.type || "", item.year)[0];
  if (!match || Number(match.episodes || 0) <= 0) return item;
  return {
    ...item,
    hasLatinoDub: true,
    latinoEpisodeCount: Number(match.episodes || 0)
  };
}

function animeNeonAnimeIdentity(item = {}) {
  const directSlug = String(item.slug || "").trim();
  const directNanoid = String(item.nanoid || "").trim();
  if (/^[a-z0-9-]+$/i.test(directSlug) && /^[a-z0-9_-]+$/i.test(directNanoid)) {
    return { slug: directSlug, nanoid: directNanoid };
  }
  try {
    const pathname = new URL(item.href || "", ANIMENEON_BASE).pathname;
    const value = pathname.replace(/^\/anime\//, "").replace(/\/$/, "");
    const separator = value.lastIndexOf(".");
    if (separator <= 0) return null;
    const slug = value.slice(0, separator);
    const nanoid = value.slice(separator + 1);
    if (!/^[a-z0-9-]+$/i.test(slug) || !/^[a-z0-9_-]+$/i.test(nanoid)) return null;
    return { slug, nanoid };
  } catch {
    return null;
  }
}

async function fetchAnimeNeonSearch(title, language, forceRefresh = false) {
  const query = String(title || "").trim();
  const lang = String(language || "Sub").trim();
  const key = `${normalizeTitle(query)}:${lang.toLowerCase()}`;
  const cached = animeNeonSearchCache.get(key);
  const ttl = cached?.items?.length ? ANIMENEON_SEARCH_CACHE_TTL_MS : ANIMENEON_SEARCH_MISS_TTL_MS;
  if (!forceRefresh && cached && Date.now() - cached.ts < ttl) return cached.items;

  try {
    const cooldown = playbackProviderCooldownError("animeneon");
    if (cooldown) throw cooldown;
    const items = await coalesceInflight(animeNeonSearchInflight, key, async () => {
      const endpoint = new URL("/browse/__data.json", ANIMENEON_BASE);
      endpoint.searchParams.set("q", query);
      endpoint.searchParams.set("lang", lang);
      const upstream = await fetchWithTimeout(endpoint, { headers: ANIMENEON_HEADERS }, HOSTED_RUNTIME ? 6500 : 9000);
      if (!upstream.ok) throw upstreamHttpError("AnimeNeon search", upstream);
      let payload;
      try { payload = await upstream.json(); } catch {
        throw Object.assign(new Error("AnimeNeon search returned invalid data."), { status: 502 });
      }
      const data = animeNeonDataNode(payload);
      if (!Array.isArray(data?.animes)) {
        throw Object.assign(new Error("AnimeNeon search data unavailable."), { status: 502 });
      }
      const results = data.animes;
      setAnimeNeonCache(animeNeonSearchCache, key, { items: results, ts: Date.now() });
      return results;
    });
    return items;
  } catch (error) {
    recordPlaybackProviderFailure("animeneon", error);
    if (cached?.items?.length) return cached.items;
    throw error;
  }
}

function animeNeonMultiserverEntries(html = "") {
  const entries = [];
  const pattern = /<li\b[^>]*go_to_player\(['"]([^'"]+)['"]\)[^>]*>[\s\S]*?<span>\s*([^<]+?)\s*<\/span>/gi;
  let match;
  while ((match = pattern.exec(String(html || ""))) !== null) {
    const encrypted = match[1].trim();
    const provider = match[2].trim();
    if (encrypted && !entries.some((entry) => entry.encrypted === encrypted)) {
      entries.push({ encrypted, provider });
    }
  }
  return entries.sort((a, b) => {
    const rank = (entry) => /\bvoe\b/i.test(entry.provider)
      ? 0
      : /streamtape/i.test(entry.provider) ? 1 : 2;
    return rank(a) - rank(b);
  });
}

function isAnimeNeonMultiserverLink(value = "") {
  try {
    return /^(?:www\.)?multiserver\./i.test(new URL(String(value || "")).hostname);
  } catch {
    return false;
  }
}

async function expandAnimeNeonMultiserver(source = {}, siteUrl = "") {
  const wrapperUrl = String(source.link || source.externalUrl || "").trim();
  let wrapper;
  try {
    wrapper = new URL(wrapperUrl);
  } catch {
    return [];
  }
  if (!isAnimeNeonMultiserverLink(wrapperUrl)) return [];

  const page = await fetchWithTimeout(wrapperUrl, {
    headers: { ...ANIMENEON_HEADERS, Referer: siteUrl || `${ANIMENEON_BASE}/` }
  }, HOSTED_RUNTIME ? 5500 : 8000);
  if (!page.ok) throw upstreamHttpError("AnimeNeon multiserver", page);

  const entries = animeNeonMultiserverEntries(await page.text());
  const preferred = entries.filter((entry) => /\bvoe\b|streamtape/i.test(entry.provider));
  const selected = (preferred.length ? preferred : entries).slice(0, 3);
  const decrypted = await Promise.allSettled(selected.map(async (entry) => {
    if (/^https?:\/\//i.test(entry.encrypted)) {
      return { provider: entry.provider, externalUrl: entry.encrypted };
    }
    const endpoint = new URL("/embed/api/decrypt-stream", wrapper.origin);
    const result = await fetchWithTimeout(endpoint, {
      method: "POST",
      headers: {
        ...ANIMENEON_HEADERS,
        Accept: "application/json",
        "Content-Type": "application/json",
        Origin: wrapper.origin,
        Referer: wrapperUrl
      },
      body: JSON.stringify({ encrypted: entry.encrypted })
    }, HOSTED_RUNTIME ? 4500 : 6500);
    if (!result.ok) throw upstreamHttpError("AnimeNeon multiserver decrypt", result);
    const payload = await result.json();
    if (!/^https?:\/\//i.test(String(payload?.url || ""))) return null;
    return { provider: entry.provider, externalUrl: payload.url };
  }));

  return decrypted
    .filter((result) => result.status === "fulfilled" && result.value?.externalUrl)
    .map((result) => ({
      provider: result.value.provider,
      url: result.value.externalUrl,
      externalUrl: result.value.externalUrl,
      videoUrl: "",
      type: "iframe",
      score: Number(source.score || 0),
      siteUrl: wrapperUrl,
      referer: wrapperUrl
    }));
}

async function fetchAnimeNeonEpisode(identity, episodeNumber, forceRefresh = false) {
  const key = `${identity.slug}.${identity.nanoid}:${episodeNumber}`;
  const cached = animeNeonSourceCache.get(key);
  const ttl = cached?.data?.ok ? ANIMENEON_SOURCE_CACHE_TTL_MS : ANIMENEON_SOURCE_MISS_TTL_MS;
  if (!forceRefresh && cached && Date.now() - cached.ts < ttl) return cached.data;

  try {
    const cooldown = playbackProviderCooldownError("animeneon");
    if (cooldown) throw cooldown;
    return await coalesceInflight(animeNeonSourceInflight, key, async () => {
      const route = `/ver/${identity.slug}-${episodeNumber}.${identity.nanoid}`;
      const endpoint = `${ANIMENEON_BASE}${route}/__data.json`;
      const siteUrl = `${ANIMENEON_BASE}${route}`;
      const upstream = await fetchWithTimeout(endpoint, {
        headers: { ...ANIMENEON_HEADERS, Referer: `${ANIMENEON_BASE}/anime/${identity.slug}.${identity.nanoid}` }
      }, HOSTED_RUNTIME ? 6500 : 9000);
      if (!upstream.ok) {
        if (upstream.status !== 404) throw upstreamHttpError("AnimeNeon episode", upstream);
        const miss = { ok: false, notFound: upstream.status === 404, sources: [], status: upstream.status };
        setAnimeNeonCache(animeNeonSourceCache, key, { data: miss, ts: Date.now() });
        return miss;
      }
      let payload;
      try { payload = await upstream.json(); } catch {
        throw Object.assign(new Error("AnimeNeon episode returned invalid data."), { status: 502 });
      }
      const data = animeNeonDataNode(payload);
      const actualEpisode = Number(data?.episode?.number);
      if (!Number.isFinite(actualEpisode) || actualEpisode !== Number(episodeNumber)) {
        throw Object.assign(new Error("AnimeNeon episode identity unavailable or mismatched."), { status: 502 });
      }

      const rawSources = (Array.isArray(data?.groups) ? data.groups : [])
        .flatMap((group) => Array.isArray(group?.servers) ? group.servers : [])
        .filter((server) => /^https?:\/\//i.test(String(server?.link || "")));
      const directServers = rawSources.filter((server) => !isAnimeNeonMultiserverLink(server.link));
      const wrapperServers = rawSources.filter((server) => isAnimeNeonMultiserverLink(server.link));
      // Most episodes already expose several independent direct embeds. Waiting
      // for every optional multiserver page added 2-3 seconds to a cold source
      // lookup even though the player only needs one verified candidate. Keep
      // those mirrors for sparse episodes and forced recovery, but return the
      // normal fast path immediately when three direct families are available.
      const serversToExpand = forceRefresh || directServers.length < 3 ? wrapperServers : [];
      const directGroups = directServers.map((server) => [{
        provider: String(server.label || server.hostKey || "AnimeNeon"),
        url: server.link,
        externalUrl: server.link,
        videoUrl: "",
        type: "iframe",
        score: Number(server.score || 0),
        siteUrl,
        referer: siteUrl
      }]);
      const expandedGroups = await Promise.all(serversToExpand.map(async (server) => {
        try {
          const nested = await expandAnimeNeonMultiserver(server, siteUrl);
          if (nested.length) return nested;
        } catch (error) {
          log("warn", "AnimeNeon multiserver expansion failed", { error: error.message });
        }
        return [];
      }));
      const sourceGroups = [...directGroups, ...expandedGroups];
      const seen = new Set();
      const sources = sourceGroups
        .flat()
        .filter((source) => {
          if (!source.externalUrl || seen.has(source.externalUrl)) return false;
          seen.add(source.externalUrl);
          return true;
        })
        .map((server) => ({
          ...server,
          provider: String(server.provider || "AnimeNeon")
        }));
      if (!sources.length) {
        throw Object.assign(new Error("AnimeNeon episode sources unavailable."), { status: 502 });
      }
      const result = {
        ok: true,
        source: "AnimeNeon",
        title: data?.anime?.title || "",
        language: data?.anime?.language || "",
        subtitleType: data?.groups?.[0]?.subtitleType || "",
        episode: actualEpisode,
        episodeTitle: data?.episode?.title || "",
        episodeImage: data?.episode?.image || "",
        siteUrl,
        sources
      };
      setAnimeNeonCache(animeNeonSourceCache, key, { data: result, ts: Date.now() });
      return result;
    });
  } catch (error) {
    recordPlaybackProviderFailure("animeneon", error);
    if (cached?.data?.ok) return { ...cached.data, stale: true };
    throw error;
  }
}

async function handleAnimeNeonHealth(response) {
  try {
    const endpoint = `${ANIMENEON_BASE}/browse/__data.json?q=One%20Piece&lang=Sub`;
    const upstream = await fetchWithTimeout(endpoint, { headers: ANIMENEON_HEADERS }, 6500);
    sendJson(response, { ok: upstream.ok, status: upstream.status, source: "AnimeNeon" });
  } catch (error) {
    sendJson(response, { ok: false, error: error.message, source: "AnimeNeon" }, 503);
  }
}

async function handleAnimeYTSources(url, response) {
  const start = Date.now();
  const titles = url.searchParams.getAll("title").slice(0, 8).map(value => value.trim().slice(0, 240)).filter(Boolean);
  const episode = Number(url.searchParams.get("episode"));
  const season = Number(url.searchParams.get("season")) || 0;
  const language = url.searchParams.get("language") || "sub";
  if (!titles.length || episode <= 0 || !Number.isFinite(episode) || !Number.isInteger(season) || season < 0 || season > 100) {
    sendJson(response, { ok: false, error: "Valid titles, season and episode required" }, 400, SOURCE_REFRESH_CACHE_HEADERS);
    return;
  }
  try {
    const data = await animeYTProvider.sources({ titles, episode, season, language });
    sendJson(response, data || { ok: false, notFound: true, source: "AnimeYT", episode }, data ? 200 : 404, {
      "Cache-Control": "public, max-age=30, s-maxage=60, stale-while-revalidate=30"
    });
  } catch (error) {
    sendJson(response, { ok: false, source: "AnimeYT", error: "Provider temporarily unavailable" }, 502, {
      ...SOURCE_REFRESH_CACHE_HEADERS, "Retry-After": String(error.retryAfter || 30)
    });
  } finally {
    if (process.env.API_DEBUG === "1") console.info(`[api] /api/animeyt/sources ${Date.now() - start}ms`);
  }
}

async function handleAnimeNeonSources(url, response) {
  const requestedTitles = [...new Set(url.searchParams.getAll("title").map((title) => title.trim()).filter(Boolean))].slice(0, 5);
  const episodeNumber = Number(url.searchParams.get("episode"));
  const preferredLanguage = String(url.searchParams.get("language") || "sub").toLowerCase();
  const format = url.searchParams.get("format") || "";
  const year = Number(url.searchParams.get("year") || 0);
  const forceRefresh = url.searchParams.get("refresh") === "1";
  if (!requestedTitles.length || !Number.isFinite(episodeNumber) || episodeNumber < 0) {
    sendJson(response, { ok: false, error: "title and numeric episode are required.", sources: [] }, 400);
    return;
  }

  const languages = preferredLanguage === "spanish" ? ["Lat", "Cast"] : ["Sub"];
  const tried = new Set();
  try {
    for (const language of languages) {
      const tryCandidates = async (items = []) => {
        for (const item of items.slice(0, 3)) {
          const identity = animeNeonAnimeIdentity(item);
          if (!identity) continue;
          if (Number(item.episodes || 0) > 0 && episodeNumber > Number(item.episodes)) continue;
          const identityKey = `${identity.slug}.${identity.nanoid}:${episodeNumber}`;
          if (tried.has(identityKey)) continue;
          tried.add(identityKey);
          const data = await fetchAnimeNeonEpisode(identity, episodeNumber, forceRefresh);
          if (!data?.ok || !data.sources?.length) continue;
          const audio = language === "Lat" ? "es-419" : language === "Cast" ? "es" : "ja";
          const headers = forceRefresh || data.stale ? SOURCE_REFRESH_CACHE_HEADERS : REGULAR_SOURCE_SUCCESS_CACHE_HEADERS;
          sendJson(response, {
            ...data,
            match: { slug: identity.slug, nanoid: identity.nanoid, title: item.title, language },
            requestedLanguage: preferredLanguage,
            audio,
            subtitles: language === "Sub" ? "es" : "none"
          }, 200, headers);
          return true;
        }
        return false;
      };

      const staticCandidates = animeNeonStaticCandidates(requestedTitles, language, format, year);
      if (await tryCandidates(staticCandidates)) return;
      if (staticCandidates.length && staticCandidates.every((item) => (
        Number(item.episodes || 0) > 0 && episodeNumber > Number(item.episodes)
      ))) continue;

      for (const title of requestedTitles) {
        const results = await fetchAnimeNeonSearch(title, language, forceRefresh);
        const candidates = results
          .map((item) => ({ item, score: animeNeonTitleScore(item, requestedTitles, language, format) }))
          .filter((entry) => entry.score >= 90)
          .sort((a, b) => b.score - a.score || Number(b.item.episodes || 0) - Number(a.item.episodes || 0));
        if (await tryCandidates(candidates.map((entry) => entry.item))) return;
      }
    }
    sendJson(response, {
      ok: false,
      notFound: true,
      source: "AnimeNeon",
      requestedLanguage: preferredLanguage,
      episode: episodeNumber,
      sources: []
    }, 404, forceRefresh ? SOURCE_REFRESH_CACHE_HEADERS : REGULAR_SOURCE_MISS_CACHE_HEADERS);
  } catch (error) {
    log("warn", "AnimeNeon source lookup failed", { error: error.message, episode: episodeNumber });
    const retryAfterMs = Math.max(0, Number(error.retryAfterMs) || playbackProviderCooldownError("animeneon")?.retryAfterMs || 0);
    sendJson(response, {
      ok: false,
      source: "AnimeNeon",
      error: "AnimeNeon sources are temporarily unavailable.",
      detail: error.message,
      retryAfterMs,
      upstreamStatus: Number(error.status) || undefined,
      sources: []
    }, 502, { ...SOURCE_REFRESH_CACHE_HEADERS, ...(retryAfterMs ? { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) } : {}) });
  }
}

async function handleAnimeOnlineHealth(response) {
  try {
    const r = await fetchWithTimeout(`${ANIMEONLINE_BASE}/inicio/`, { headers: ANIMEONLINE_HEADERS }, 7000);
    sendJson(response, { ok: r.ok, status: r.status, source: "AnimeOnlineNinja" });
  } catch (e) {
    sendJson(response, { ok: false, error: e.message, source: "AnimeOnlineNinja" }, 503);
  }
}

async function handleAnimeOnlineSearch(url, response) {
  const title = url.searchParams.get("title") || "";
  const id = url.searchParams.get("id") || "";
  if (!title && !id) { sendJson(response, { ok: false, error: "title or id required." }, 400); return; }
  try {
    const media = id ? await fetchAniListMediaById(id).catch(() => null) : null;
    const slug = await findAnimeonlineSlug({
      title,
      anilistId: id,
      romajiTitle: media?.title?.romaji || "",
      englishTitle: media?.title?.english || "",
      nativeTitle: media?.title?.native || "",
      aliases: media?.synonyms || []
    });
    if (slug) {
      sendJson(response, { ok: true, slug, source: "AnimeOnlineNinja", match: "title" });
    } else {
      sendJson(response, { ok: false, error: "No matching slug found.", title }, 404);
    }
  } catch (error) {
    sendJson(response, { ok: false, error: "Search failed.", detail: error.message }, 502);
  }
}

async function handleAnimeOnlineSources(url, response) {
  const slug = url.searchParams.get("slug") || "";
  const episode = url.searchParams.get("episode") || "";
  const lang = String(url.searchParams.get("lang") || "LAT").toUpperCase();
  if (!slug || !episode) {
    sendJson(response, { ok: false, error: "slug and episode are required.", sources: [] }, 400);
    return;
  }
  const epNum = Number(String(episode).match(/\d+/)?.[0] || 0);
  if (!epNum) {
    sendJson(response, { ok: false, error: "numeric episode required.", sources: [] }, 400);
    return;
  }
  const cacheKey = `${slug}:${epNum}:${lang}`;
  const cached = animeonlineSourceCache.get(cacheKey);
  const ttl = cached?.data?.ok ? ANIMEONLINE_CACHE_TTL_MS : ANIMEONLINE_MISS_CACHE_TTL_MS;
  if (cached && Date.now() - cached.ts < ttl) {
    sendJson(response, cached.data, cached.data.ok ? 200 : 404);
    return;
  }
  try {
    const data = await fetchAnimeonlineSources(slug, epNum, lang);
    animeonlineSourceCache.set(cacheKey, { data, ts: Date.now() });
    sendJson(response, data, data.ok ? 200 : 404);
  } catch (error) {
    const data = { ok: false, source: "AnimeOnlineNinja", error: "Sources unavailable.", detail: error.message, slug, episode: epNum, sources: [] };
    animeonlineSourceCache.set(cacheKey, { data, ts: Date.now() });
    sendJson(response, data, 503);
  }
}

async function fetchAnimeonlineSources(slug, episode, lang = "LAT") {
  const epUrl = `${ANIMEONLINE_BASE}/episodio/${encodeURIComponent(slug)}-cap-${episode}/`;
  const r = await fetchWithTimeout(epUrl, { headers: ANIMEONLINE_HEADERS }, HOSTED_RUNTIME ? 9000 : 13000);
  if (!r.ok) throw new Error(`Episode page HTTP ${r.status} for ${slug} cap ${episode}`);
  const html = await r.text();

  const nonce = html.match(/["']?nonce["']?\s*[:=]\s*["']([a-f0-9]{10})["']/i)?.[1] || "";
  if (!nonce) throw new Error("Dooplay nonce not found");
  const postId = html.match(/data-post="(\d+)"/)?.[1] || "";
  const postType = html.match(/data-type="([^"]+)"/)?.[1] || "tv";
  if (!postId) throw new Error("Dooplay post ID not found");

  // MULTISERVER option (always nume=1) contains all languages via saidochesto
  const ajaxBody = `action=doo_player_ajax&post=${postId}&type=${postType}&nume=1&_wpnonce=${nonce}`;
  const ajaxR = await fetchWithTimeout(`${ANIMEONLINE_BASE}/wp-admin/admin-ajax.php`, {
    method: "POST",
    headers: { ...ANIMEONLINE_HEADERS, "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest" },
    body: ajaxBody
  }, HOSTED_RUNTIME ? 7000 : 10000);
  if (!ajaxR.ok) throw new Error(`Dooplay AJAX HTTP ${ajaxR.status}`);

  let ajaxData;
  try { ajaxData = await ajaxR.json(); } catch { throw new Error("Dooplay AJAX returned non-JSON"); }
  const embedUrl = (ajaxData.embed_url || "").replace(/\\\//g, "/");
  if (!embedUrl) throw new Error("No embed_url in Dooplay AJAX response");

  if (embedUrl.includes("saidochesto.top")) {
    return fetchSaidochoSources(embedUrl, slug, episode, lang, epUrl);
  }

  // Fallback: non-saidochesto direct iframe
  return {
    ok: true, source: "AnimeOnlineNinja", slug, episode, lang, count: 1,
    sources: [{ provider: "Anim├⌐Online", url: embedUrl, type: "iframe", externalUrl: embedUrl, videoUrl: "", language: lang === "LAT" ? "es-419" : "es", siteUrl: epUrl }]
  };
}

async function fetchSaidochoSources(saidochoUrl, slug, episode, lang = "LAT", refererEpUrl = "") {
  const r = await fetchWithTimeout(saidochoUrl, {
    headers: { ...ANIMEONLINE_HEADERS, Referer: refererEpUrl || `${ANIMEONLINE_BASE}/` }
  }, HOSTED_RUNTIME ? 7000 : 10000);
  if (!r.ok) throw new Error(`Saidochesto HTTP ${r.status}`);
  const html = await r.text();
  const servers = parseSaidochoServers(html, lang);
  const sources = servers.map((s) => ({
    provider: s.name,
    url: s.url,
    type: "iframe",
    externalUrl: s.url,
    videoUrl: "",
    language: lang === "LAT" ? "es-419" : lang === "ES" ? "es" : "ja",
    siteUrl: saidochoUrl
  }));
  return { ok: sources.length > 0, source: "AnimeOnlineNinja", slug, episode, lang, count: sources.length, sources };
}

function parseSaidochoServers(html, lang = "LAT") {
  const targetClass = `OD_${lang}`;
  const servers = [];
  const regex = /go_to_player\(['"]([^'"]+)['"]\)/g;
  let m;
  while ((m = regex.exec(html)) !== null) {
    const url = m[1].trim();
    if (!url) continue;
    // Look back in HTML to find which OD div this player URL belongs to
    const beforeUrl = html.slice(0, m.index);
    const lastOdIdx = beforeUrl.lastIndexOf('class="OD ');
    if (lastOdIdx === -1) continue;
    const odClassSnippet = beforeUrl.slice(lastOdIdx, lastOdIdx + 100);
    if (!odClassSnippet.includes(targetClass)) continue;
    // Extract the server name from the nearest <span> after this URL
    const afterUrl = html.slice(m.index, m.index + 300);
    const name = afterUrl.match(/<span>([^<]+)<\/span>/i)?.[1]?.trim() || "Server";
    if (!servers.find((s) => s.url === url)) servers.push({ url, name });
  }
  return servers;
}

async function findAnimeonlineSlug(show = {}) {
  const candidates = animeonlineSlugCandidates(show);
  for (const { slug } of candidates) {
    const cached = animeonlineSlugCache.get(slug);
    if (cached === null) continue;
    if (cached) return cached;
    try {
      const valid = await validateAnimeonlineSlug(slug);
      if (valid) { animeonlineSlugCache.set(slug, slug); return slug; }
      animeonlineSlugCache.set(slug, null);
    } catch { /* continue */ }
  }
  // Search fallback ΓÇö ask the site's own search to find the catalog URL
  const q = show.romajiTitle || show.title || show.englishTitle || "";
  if (q) {
    const found = await animeonlineSearchForSlug(q);
    if (found) return found;
  }
  return null;
}

async function validateAnimeonlineSlug(slug) {
  const url = `${ANIMEONLINE_BASE}/episodio/${encodeURIComponent(slug)}-cap-1/`;
  try {
    const r = await fetchWithTimeout(url, { headers: ANIMEONLINE_HEADERS, method: "HEAD" }, HOSTED_RUNTIME ? 4500 : 6000);
    return r.ok;
  } catch { return false; }
}

async function animeonlineSearchForSlug(title) {
  try {
    const searchUrl = `${ANIMEONLINE_BASE}/?s=${encodeURIComponent(title)}`;
    const r = await fetchWithTimeout(searchUrl, { headers: ANIMEONLINE_HEADERS }, HOSTED_RUNTIME ? 6000 : 9000);
    if (!r.ok) return null;
    const html = await r.text();
    const seen = new Set();
    for (const m of html.matchAll(/href="https?:\/\/[^"]*animeonline\.ninja\/online\/([^/"]+)\//gi)) {
      seen.add(m[1]);
    }
    for (const catalogSlug of [...seen].slice(0, 5)) {
      // Derive episode slug: strip 6-digit date suffix (MMDDYY) then optional trailing season number
      const withoutDate = catalogSlug.replace(/-\d{6}$/, "");
      const withoutNumber = withoutDate.replace(/-\d+$/, "");
      for (const candidate of [withoutNumber, withoutDate].filter((s) => s && s !== catalogSlug)) {
        const valid = await validateAnimeonlineSlug(candidate);
        if (valid) { animeonlineSlugCache.set(candidate, candidate); return candidate; }
      }
    }
  } catch { /* ignore */ }
  return null;
}

function animeonlineSlugCandidates(show = {}) {
  const seen = new Set();
  const out = [];
  const titles = [show.romajiTitle, show.title, show.englishTitle, ...(show.aliases || [])].filter(Boolean);
  for (const title of titles) {
    for (const variant of [title, stripSeasonWordsForSlugLookup(title)]) {
      const slug = animeonlineSlugify(variant);
      if (slug && !seen.has(slug)) { seen.add(slug); out.push({ slug, title }); }
    }
  }
  return out.slice(0, 12);
}

function animeonlineSlugify(value = "") {
  return String(value || "")
    .normalize("NFD").replace(/[╠Ç-═»]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ").replace(/[''`]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// ΓöÇΓöÇ Generic crawler ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
// Most anime sites embed the same handful of streaming hosts (Streamwish, Mega,
// Voe, Filemoon, Streamtape, ΓÇª) inside iframes, JSON "code"/"file" fields, or
// base64 "remote" fields. We sniff those out of any episode page, so the crawler
// can "figure out" sites it has no dedicated adapter for.
const GENERIC_CRAWL_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-ES,es;q=0.9,en;q=0.8"
};
const VIDEO_HOSTS = ["streamwish", "sfastwish", "swiftplayers", "playerwish", "embedwish", "wishfast", "filemoon", "vidhide", "vidhidevip", "filelions", "lulustream", "voe", "mp4upload", "streamtape", "stape", "mega.nz", "mega", "doodstream", "dood", "dsvplay", "mixdrop", "okru", "ok.ru", "yourupload", "uqload", "streamlare", "sendvid", "burstcloud"];
function crawlHostScore(u) {
  const h = ((String(u).match(/^https?:\/\/([^/]+)/) || [])[1] || "").toLowerCase();
  const i = VIDEO_HOSTS.findIndex((v) => h.includes(v));
  return i < 0 ? 999 : i;
}
function rankCrawlEmbeds(urls) {
  const seen = new Set();
  const out = [];
  for (let u of urls) {
    if (!u) continue;
    u = String(u).trim().replace(/\\\//g, "/").replace(/&amp;/g, "&");
    if (u.startsWith("//")) u = "https:" + u;
    if (!/^https?:\/\//i.test(u)) continue;
    if (/mediafire|\.(zip|rar|torrent)(\?|$)/i.test(u)) continue;
    if (seen.has(u)) continue;
    seen.add(u);
    const score = crawlHostScore(u);
    if (score === 999) continue;                       // not a known streamable host
    const host = ((u.match(/^https?:\/\/([^/]+)/) || [])[1] || "").toLowerCase();
    out.push({ provider: host.replace(/^www\./, "").split(".")[0] || host, url: u, score });
  }
  out.sort((a, b) => a.score - b.score);
  return out;
}
function extractEmbedUrls(html) {
  const urls = [];
  for (const m of html.matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)) urls.push(m[1]);
  for (const m of html.matchAll(/["'](?:code|url|file|embed|link|src)["']\s*:\s*["']((?:https?:|\/\/)[^"']+)["']/gi)) urls.push(m[1]);
  for (const m of html.matchAll(/["']remote["']\s*:\s*["']([A-Za-z0-9+/=]{16,})["']/g)) {
    try { urls.push(Buffer.from(m[1], "base64").toString("utf8")); } catch { /* ignore */ }
  }
  const av = html.match(/var\s+videos\s*=\s*(\{[\s\S]*?\});/);            // animeflv style
  if (av) { try { for (const arr of Object.values(JSON.parse(av[1]))) for (const s of (arr || [])) if (s && s.code) urls.push(s.code); } catch { /* ignore */ } }
  for (const m of html.matchAll(/[,{]\s*url:\s*"((?:https?:)?\/\/[^"]+)"/gi)) urls.push(m[1]);   // AnimeAV1 style: server:"X",url:"Y"
  for (const m of html.matchAll(/https?:\/\/[A-Za-z0-9.\-]+\/(?:e|embed|d|v|f|play|video)\/[A-Za-z0-9._\-]+/gi)) urls.push(m[0]);
  return rankCrawlEmbeds(urls);
}
function extractCrawlMeta(html, fallbackTitle) {
  const ogt = (html.match(/property=["']og:title["']\s+content=["']([^"']+)["']/i) || [])[1]
    || (html.match(/<title>([^<]+)<\/title>/i) || [])[1] || "";
  const ogi = (html.match(/property=["']og:image["']\s+content=["']([^"']+)["']/i) || [])[1] || "";
  const title = decodeHtmlEntities(ogt)
    .replace(/^\s*(?:ver\s+(?:anime|online)?|anime|pelicula|online)\s+/i, "")   // "Ver Anime X" ΓåÆ "X"
    .replace(/\s*[|\-ΓÇô┬╖┬╗:].*$/, " ")
    .replace(/\s+(?:Episodio|Capitulo|Cap[├¡i]tulo|Episode|Ep\.?)\s*\d+.*$/i, "")
    .replace(/\s+\d+\s+(?:Sub|Latino|Espa[n├▒]ol|Castellano|Online)[\s\S]*$/i, "")
    .replace(/\s+(?:Sub|Latino|Espa[n├▒]ol|Online|Gratis|HD)\b.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return { title: title || fallbackTitle, image: ogi };
}
function inferSeriesKey(url) {
  let p = url;
  try { p = new URL(url).pathname; } catch { /* keep */ }
  const parts = p.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  while (parts.length > 1 && /^(ver|watch|anime|animes|episodio|episode|capitulo|cap|series|serie|tv|online)$/i.test(parts[0])) parts.shift();
  let slug = parts[parts.length - 1] || "anime";
  slug = slug.replace(/[-_/]?(?:episodio|capitulo|cap|episode|ep)?[-_/]?\d+$/i, "") || slug;
  return slug.replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "anime";
}
async function fetchGenericEpisode(epUrl, hint = {}) {
  const r = await fetchWithTimeout(epUrl, { headers: GENERIC_CRAWL_HEADERS }, HOSTED_RUNTIME ? 8000 : 12000);
  if (!r.ok) return null;
  const html = await r.text();
  const embeds = extractEmbedUrls(html);
  if (!embeds.length) return null;
  const key = hint.key || inferSeriesKey(epUrl);
  const meta = extractCrawlMeta(html, hint.title || prettifyJkSlug(key));
  const epNum = Number(hint.episode || (epUrl.match(/(\d+)\/?$/) || [])[1] || 1);
  return { key, slug: key, episode: epNum, title: hint.title || meta.title, image: hint.image || meta.image, embeds, episodeUrl: epUrl };
}
// Find episode-page links inside an anime/listing page (generic heuristic).
function findEpisodeLinks(html, base) {
  const out = [];
  const seen = new Set();
  const push = (href) => {
    let u = href;
    if (u.startsWith("/")) u = base.replace(/\/+$/, "") + u;
    if (!/^https?:\/\//i.test(u)) return;
    if (seen.has(u)) return;
    seen.add(u);
    out.push(u);
  };
  for (const m of html.matchAll(/href=["'](\/?(?:ver|watch|episodio|episode|capitulo)\/[^"'#?]+?-?\d+)["']/gi)) push(m[1]);
  for (const m of html.matchAll(/href=["']((?:https?:\/\/[^"']+)?\/[a-z0-9-]+\/\d+)["']/gi)) push(m[1]);
  return out;
}

// AnimeFLV adapter: anime pages expose `var episodes = [[num,id],ΓÇª]`.
function animeFlvBase(url) {
  const m = String(url).match(/^(https?:\/\/[a-z0-9.\-]*animeflv\.net)/i);
  return (m ? m[1] : "https://www3.animeflv.net").replace(/^http:/, "https:");
}
async function crawlAnimeFlvAnime(base, slug, cap = HOSTED_RUNTIME ? 26 : 60) {
  const r = await fetchWithTimeout(`${base}/anime/${slug}`, { headers: GENERIC_CRAWL_HEADERS }, HOSTED_RUNTIME ? 8000 : 12000);
  if (!r.ok) throw new Error(`AnimeFLV anime page HTTP ${r.status}`);
  const html = await r.text();
  const m = html.match(/var\s+episodes\s*=\s*(\[[\s\S]*?\]);/);
  let nums = [];
  if (m) { try { nums = JSON.parse(m[1]).map((a) => Number(a[0])).filter(Boolean); } catch { /* ignore */ } }
  if (!nums.length) throw new Error("No episodes found on the AnimeFLV page.");
  const meta = extractCrawlMeta(html, prettifyJkSlug(slug));
  const episodes = [...new Set(nums)].sort((a, b) => b - a).slice(0, cap);
  const records = await mapLimit(episodes, 6, (ep) =>
    fetchGenericEpisode(`${base}/ver/${slug}-${ep}`, { key: slug, episode: ep, title: meta.title, image: meta.image }).catch(() => null));
  return records.filter(Boolean);
}
async function crawlGenericSite(base, limit = 16) {
  const r = await fetchWithTimeout(`${base}/`, { headers: GENERIC_CRAWL_HEADERS }, HOSTED_RUNTIME ? 9000 : 14000);
  if (!r.ok) throw new Error(`Homepage HTTP ${r.status}`);
  const html = await r.text();
  const links = findEpisodeLinks(html, base).slice(0, limit);
  if (!links.length) throw new Error("No episode links found on the homepage.");
  const records = await mapLimit(links, 5, (u) => fetchGenericEpisode(u).catch(() => null));
  return records.filter(Boolean);
}
async function crawlGenericAnime(animeUrl, base, cap = HOSTED_RUNTIME ? 26 : 60) {
  const r = await fetchWithTimeout(animeUrl, { headers: GENERIC_CRAWL_HEADERS }, HOSTED_RUNTIME ? 8000 : 12000);
  if (!r.ok) throw new Error(`Anime page HTTP ${r.status}`);
  const html = await r.text();
  const meta = extractCrawlMeta(html, prettifyJkSlug(inferSeriesKey(animeUrl)));
  const key = inferSeriesKey(animeUrl);
  let links = findEpisodeLinks(html, base);
  // de-dupe to this series + cap (newest first)
  links = [...new Set(links)].slice(0, cap);
  if (!links.length) {
    // Maybe the URL itself is an episode page.
    const one = await fetchGenericEpisode(animeUrl, { key, title: meta.title, image: meta.image });
    return one ? [one] : [];
  }
  const records = await mapLimit(links, 6, (u) => fetchGenericEpisode(u, { key, title: meta.title, image: meta.image }).catch(() => null));
  return records.filter(Boolean);
}

// Read an og:<prop> meta value regardless of attribute order.
function ogMeta(html, prop) {
  const a = html.match(new RegExp(`<meta[^>]+property=["']og:${prop}["'][^>]*content=["']([^"']+)["']`, "i"));
  if (a) return a[1];
  const b = html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:${prop}["']`, "i"));
  return b ? b[1] : "";
}

// AnimeAV1 adapter ΓÇö reuses the tested episode-source resolver so a crawl of
// animeav1.com/media/<slug> imports the same playable servers the AnimeAV1
// scraper provides (Streamwish/Mega/HLS/ΓÇª).
async function fetchAnimeAv1CrawlEpisode(slug, ep, meta = {}) {
  const res = await fetchAnimeAv1EpisodeSourcesDirect(slug, ep, "ALL").catch(() => null);
  if (!res || !res.sources?.length) return null;
  const embeds = [];
  const seen = new Set();
  for (const s of res.sources) {
    const url = s.videoUrl || s.externalUrl || s.url;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    embeds.push({ provider: s.provider || "AnimeAV1", url });
  }
  if (!embeds.length) return null;
  return { key: slug, slug, episode: Number(ep), title: meta.title || prettifyJkSlug(slug), image: meta.image || "", embeds, episodeUrl: `${ANIMEAV1_BASE}/media/${slug}/${ep}` };
}
async function crawlAnimeAv1Anime(slug, cap = HOSTED_RUNTIME ? 24 : 60) {
  const providerSlug = animeAv1ProviderPathSlug(slug);
  const page = await fetchWithTimeout(`${ANIMEAV1_BASE}/media/${encodeURIComponent(providerSlug)}`, { headers: ANIMEAV1_HEADERS }, HOSTED_RUNTIME ? 8000 : 12000);
  if (!page.ok) throw new Error(`AnimeAV1 anime page HTTP ${page.status}`);
  const html = await page.text();
  const nums = [...new Set([...html.matchAll(new RegExp(`/media/${providerSlug}/(\\d+)`, "gi"))].map((m) => Number(m[1])))].filter(Boolean);
  if (!nums.length) throw new Error("No episodes found on the AnimeAV1 page.");
  const meta = {
    title: decodeHtmlEntities(ogMeta(html, "title") || (html.match(/<h1[^>]*>([^<]+)<\/h1>/i) || [])[1] || prettifyJkSlug(slug))
      .replace(/\s*[|\-ΓÇô┬╖┬╗].*$/, "").trim() || prettifyJkSlug(slug),
    image: ogMeta(html, "image")
      || (html.match(/name=["']twitter:image["'][^>]*content=["']([^"']+)["']/i) || [])[1]
      || (html.match(/https?:\/\/cdn\.animeav1\.com\/[^\s"')]+\.(?:jpg|jpeg|png|webp)/i) || [])[0]
      || ""
  };
  const episodes = nums.sort((a, b) => b - a).slice(0, cap);
  const records = await mapLimit(episodes, 4, (ep) => fetchAnimeAv1CrawlEpisode(slug, ep, meta).catch(() => null));
  return records.filter(Boolean);
}
async function crawlAnimeAv1Site(limit = 18) {
  const items = await fetchAnimeAv1LatestEpisodes().catch(() => []);
  const pairs = items.slice(0, limit);
  const records = await mapLimit(pairs, 4, (it) => fetchAnimeAv1CrawlEpisode(it.slug, it.episode, { title: it.title, image: it.image }).catch(() => null));
  return records.filter(Boolean);
}

function looksLikeEpisodeUrl(path) {
  return /\/ver\/|\/watch\/|\/episodio|\/capitulo|\/episode|-\d+$|\/\d+$/i.test(path);
}

async function handleCrawl(request, response) {
  const started = Date.now();
  let payload = {};
  try { payload = await readJsonBody(request); } catch { payload = {}; }
  let rawUrl = String(payload?.url || "").trim();
  if (rawUrl && !/^https?:\/\//i.test(rawUrl)) rawUrl = "https://" + rawUrl.replace(/^\/+/, "");

  let parsed;
  try { parsed = new URL(rawUrl); } catch { sendJson(response, { ok: false, error: "Please paste a valid website URL." }); return; }
  const base = `${parsed.protocol}//${parsed.host}`;
  const domain = parsed.host.replace(/^www\d*\./, "");
  const path = parsed.pathname.replace(/^\/+|\/+$/g, "");

  try {
    let records = [];
    let kind = String(payload?.kind || "").trim();

    if (/jkanime\.net/i.test(parsed.host)) {
      // Dedicated jkanime adapter (its episode URLs are /<slug>/<num>).
      const { slug, episode } = parseJkUrl(rawUrl);
      if (episode && slug) { const e = await fetchJkanimeEpisode(slug, episode); records = e ? [e] : []; kind = "episode"; }
      else if (slug) { records = await crawlJkanimeAnime(slug); kind = "anime"; }
      else { records = await crawlJkanimeSite(); kind = "site"; }
    } else if (/animeflv\.net/i.test(parsed.host)) {
      const afBase = animeFlvBase(rawUrl);
      const ver = path.match(/^ver\/(.+?)-(\d+)$/i);
      const an = path.match(/^anime\/([a-z0-9-]+)/i);
      if (ver) { const e = await fetchGenericEpisode(`${afBase}/ver/${ver[1]}-${ver[2]}`, { key: ver[1], episode: Number(ver[2]) }); records = e ? [e] : []; kind = "episode"; }
      else if (an) { records = await crawlAnimeFlvAnime(afBase, an[1]); kind = "anime"; }
      else { records = await crawlGenericSite(afBase); kind = "site"; }
    } else if (/animeav1\.com/i.test(parsed.host)) {
      const m = path.match(/^media\/([a-z0-9-]+)(?:\/(\d+))?/i);
      if (m && m[2]) { const e = await fetchAnimeAv1CrawlEpisode(m[1], Number(m[2])); records = e ? [e] : []; kind = "episode"; }
      else if (m) { records = await crawlAnimeAv1Anime(m[1]); kind = "anime"; }
      else { records = await crawlAnimeAv1Site(); kind = "site"; }
    } else {
      // Generic: figure out any site.
      if (!kind) kind = !path ? "site" : looksLikeEpisodeUrl(path) ? "episode" : "anime";
      if (kind === "episode") { const e = await fetchGenericEpisode(rawUrl); records = e ? [e] : []; }
      else if (kind === "anime") { records = await crawlGenericAnime(rawUrl, base); }
      else { records = await crawlGenericSite(base); }
    }

    const catalog = buildCrawlCatalog(records, { source: domain, idPrefix: /jkanime/i.test(domain) ? "jk" : "crawl" });
    const totalEpisodes = catalog.reduce((n, a) => n + a.episodes.length, 0);
    if (!catalog.length) {
      sendJson(response, { ok: false, error: `No playable episodes found on ${domain} for that link. Try pasting a specific anime or episode page.` });
      return;
    }
    sendJson(response, {
      ok: true,
      name: kind === "site" ? domain : (catalog[0]?.title || domain),
      kind,
      catalog,
      totalEpisodes,
      playableCount: totalEpisodes,
      duration: `${((Date.now() - started) / 1000).toFixed(1)}s`
    });
  } catch (error) {
    sendJson(response, { ok: false, error: `Crawl failed: ${error.message}` });
  }
}

// ΓöÇΓöÇ Embed resolver ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
// Turn an embed page (Streamwish/Filemoon/Voe/Mp4upload/Streamtape/ΓÇª) into a
// direct stream URL (.m3u8/.mp4) so the native Android player can play it. So the
// app's "every source plays in the native player" works for iframe hosts too.
function unpackPackedJs(packed) {
  // Dean Edwards' p,a,c,k,e,d unpacker (used by Streamwish/Filemoon/jwplayer skins).
  // Greedy payload, anchored by the `,base,count,'keys'.split('|')` tail ΓÇö the
  // payload contains escaped quotes, so a non-greedy match stops too early.
  const m = String(packed).match(/}\s*\(\s*'([\s\S]*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([\s\S]*?)'\.split\('\|'\)/);
  if (!m) return "";
  const payload = m[1];
  const base = parseInt(m[2], 10);
  let count = parseInt(m[3], 10);
  const keys = m[4].split("|");
  const enc = (c) => (c < base ? "" : enc(Math.floor(c / base))) + ((c = c % base) > 35 ? String.fromCharCode(c + 29) : c.toString(36));
  let out = payload.replace(/\\'/g, "'").replace(/\\\\/g, "\\");
  while (count--) {
    if (keys[count]) out = out.replace(new RegExp("\\b" + enc(count) + "\\b", "g"), keys[count]);
  }
  return out;
}
// A URL is a real stream FILE only when the extension sits at a path boundary ΓÇö
// the next character must be ? # / a quote/space or the end, never another
// letter. This is what stops the HOST "mp4upload.com" (which literally contains
// ".mp4") from being mistaken for an ".mp4" video file, which used to make the
// resolver hand the player a stylesheet (ΓÇª/videojs.min.css) and hang it forever
// on "Loading streamΓÇª". Page assets (css/js/img/font/subtitles) are rejected.
function classifyStreamUrl(raw) {
  if (!raw) return null;
  const url = String(raw).replace(/\\\//g, "/").trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const path = url.split(/[?#]/)[0];
  if (/\.(?:css|m?js|json|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|vtt|srt|html?)$/i.test(path)) return null;
  if (/\.m3u8(?=[?#/"'\s]|$)/i.test(url)) return { url, type: "hls" };
  if (/\.mp4(?=[?#/"'\s]|$)/i.test(url)) return { url, type: "mp4" };
  return null;
}

function decodeVoePlayerConfig(html = "") {
  const text = String(html || "");
  const scripts = text.matchAll(/<script\b[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const script of scripts) {
    try {
      const payload = JSON.parse(script[1].trim());
      const encoded = Array.isArray(payload) ? payload[0] : "";
      if (typeof encoded !== "string" || encoded.length < 32) continue;
      const rot13 = encoded.replace(/[A-Za-z]/g, (character) => {
        const start = character <= "Z" ? 65 : 97;
        return String.fromCharCode(start + ((character.charCodeAt(0) - start + 13) % 26));
      });
      const compact = rot13
        .replace(/@\$|\^\^|~@|%\?|\*~|!!|#&/g, "_")
        .split("_")
        .join("");
      const shifted = Buffer.from(compact, "base64").toString("latin1");
      const reversedBase64 = [...shifted]
        .map((character) => String.fromCharCode(character.charCodeAt(0) - 3))
        .join("")
        .split("")
        .reverse()
        .join("");
      const config = JSON.parse(Buffer.from(reversedBase64, "base64").toString("utf8"));
      if (config && typeof config === "object") return config;
    } catch {
      // Other application/json blocks are unrelated player state.
    }
  }
  return null;
}

function extractEmbedPageRedirect(html = "", baseUrl = "") {
  const text = String(html || "");
  const match = text.match(/window\.location(?:\.href)?\s*=\s*["'](https?:\/\/[^"']+)["']/i)
    || text.match(/<meta\b[^>]*http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url\s*=\s*([^"';\s>]+)[^"']*["']/i);
  if (!match?.[1]) return "";
  try {
    const redirect = new URL(decodeHtmlEntities(match[1]), baseUrl || undefined);
    return /^https?:$/i.test(redirect.protocol) ? redirect.toString() : "";
  } catch {
    return "";
  }
}

const UPNSHARE_PLAYER_KEY = Buffer.from("kiemtienmua911ca", "utf8");
const UPNSHARE_PLAYER_IV = Buffer.from("1234567890oiuytr", "utf8");

function upnShareVideoId(embedUrl = "") {
  try {
    const parsed = new URL(embedUrl);
    if (parsed.hostname.toLowerCase() !== "animeav1.uns.bio") return "";
    const id = decodeURIComponent(parsed.hash.slice(1).split("&")[0] || "").trim();
    return /^[a-z0-9_-]{2,64}$/i.test(id) ? id : "";
  } catch {
    return "";
  }
}

function decryptUpnSharePayload(payload = "") {
  const encrypted = String(payload || "").trim();
  if (!encrypted || encrypted.length % 32 !== 0 || !/^[a-f0-9]+$/i.test(encrypted)) {
    throw new Error("UPNShare returned an invalid player payload.");
  }
  const decipher = crypto.createDecipheriv("aes-128-cbc", UPNSHARE_PLAYER_KEY, UPNSHARE_PLAYER_IV);
  const json = Buffer.concat([
    decipher.update(Buffer.from(encrypted, "hex")),
    decipher.final()
  ]).toString("utf8");
  const parsed = JSON.parse(json);
  if (!parsed || typeof parsed !== "object") throw new Error("UPNShare player payload was empty.");
  return parsed;
}

async function resolveUpnShareEmbed(embedUrl = "") {
  const videoId = upnShareVideoId(embedUrl);
  if (!videoId) return null;
  const origin = "https://animeav1.uns.bio";
  const upstream = await fetchPlaybackLookup(`${origin}/api/v1/video?id=${encodeURIComponent(videoId)}`, {
    ...GENERIC_CRAWL_HEADERS,
    Accept: "application/octet-stream,*/*;q=0.8",
    Referer: `${origin}/`,
    Origin: origin
  }, HOSTED_RUNTIME ? 7000 : 10000);
  if (!upstream.ok) throw upstreamHttpError("UPNShare player", upstream);
  const payload = decryptUpnSharePayload(await upstream.text());
  // cfNative is the same H.264/AAC ladder as source, but its master and child
  // manifests are served through UPNShare's edge in under a second. The raw
  // storage-IP rendition can take longer than a serverless media request allows.
  const candidates = [payload.cfNative, payload.source];
  for (const candidate of candidates) {
    let absolute = "";
    try { absolute = new URL(String(candidate || ""), origin).toString(); }
    catch { continue; }
    const stream = classifyStreamUrl(absolute);
    if (stream?.type === "hls" && /^https:\/\//i.test(stream.url)) {
      return { ...stream, mediaReferer: `${origin}/` };
    }
  }
  throw new Error("UPNShare did not return a playable HLS stream.");
}

function extractStreamFromEmbed(html) {
  const text = String(html || "");
  // Streamtape disguises an embed page as /e/<id>/<name>.mp4, then assembles the
  // real standard-port MP4 endpoint in inline JavaScript. The final parameter set
  // in the page is the one assigned by that script; earlier hidden nodes are
  // deliberate decoys with invalid token suffixes.
  if (/streamtape\.com\/get_vi/i.test(text)) {
    const params = [...text.matchAll(/id=([A-Za-z0-9_-]+)&expires=(\d+)&ip=([^&"'<>\\\s]+)&token=([A-Za-z0-9_-]+)/g)];
    const match = params[params.length - 1];
    if (match) {
      const direct = new URL("https://streamtape.com/get_video");
      direct.searchParams.set("id", match[1]);
      direct.searchParams.set("expires", match[2]);
      direct.searchParams.set("ip", match[3]);
      direct.searchParams.set("token", match[4]);
      return { url: direct.toString(), type: "mp4" };
    }
  }
  // VOE keeps its real HLS URL in an encoded application/json block and places
  // a harmless sample MP4 in ordinary JavaScript. Decode the player config
  // before the generic scan so that sample can never win.
  const voeConfig = decodeVoePlayerConfig(text);
  if (voeConfig) {
    const voeCandidates = [
      voeConfig.source,
      ...(Array.isArray(voeConfig.fallback) ? voeConfig.fallback : []),
      voeConfig.direct_access_url
    ];
    for (const candidate of voeCandidates) {
      const value = typeof candidate === "string"
        ? candidate
        : candidate?.file || candidate?.src || candidate?.url;
      const stream = classifyStreamUrl(value);
      if (stream) return stream;
    }
  }
  // Walk EVERY match of a pattern and return the first that survives
  // classifyStreamUrl ΓÇö so a host-name false positive (ΓÇªmp4uploadΓÇª) is skipped
  // and the scan continues to the genuine video URL later in the page.
  const scan = (source, group) => {
    const re = new RegExp(source, "gi");
    let m;
    while ((m = re.exec(text)) !== null) {
      const got = classifyStreamUrl(group ? m[group] : m[0]);
      if (got) return got;
    }
    return null;
  };
  // 1) Explicit player config: file/src/source: "httpΓÇª".
  let got = scan("[\"'](?:file|src|source)[\"']\\s*:\\s*[\"'](https?://[^\"']+)[\"']", 1);
  if (got) return got;
  // 2) Any HLS playlist sitting in the markup / inline scripts.
  got = scan("https?://[^\\s\"'\\\\<>]+\\.m3u8[^\\s\"'\\\\<>]*");
  if (got) return got;
  // 3) Packed eval(p,a,c,k,e,d) payloads (Streamwish/Filemoon/mp4upload family).
  // Unpack the complete document first. These payloads contain ordinary `))`
  // sequences inside their quoted program; the bounded regex below can stop on
  // one of those and hand the unpacker a truncated script.
  const wholePacked = unpackPackedJs(text);
  if (wholePacked) {
    const reUrl = /https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4)[^\s"'\\<>]*/gi;
    let packedMatch;
    while ((packedMatch = reUrl.exec(wholePacked)) !== null) {
      const inner = classifyStreamUrl(packedMatch[0]);
      if (inner) return inner;
    }
    const cfg = wholePacked.match(/(?:file|src|source)\s*:\s*["'](https?:\/\/[^"']+)["']/i);
    const cfgGot = cfg && classifyStreamUrl(cfg[1]);
    if (cfgGot) return cfgGot;
  }
  for (const p of text.matchAll(/eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\([\s\S]*?\)\)\s*\)?/g)) {
    const un = unpackPackedJs(p[0]);
    const reUrl = /https?:\/\/[^\s"'\\<>]+\.(?:m3u8|mp4)[^\s"'\\<>]*/gi;
    let m;
    while ((m = reUrl.exec(un)) !== null) {
      const inner = classifyStreamUrl(m[0]);
      if (inner) return inner;
    }
    const cfg = un.match(/(?:file|src|source)\s*:\s*["'](https?:\/\/[^"']+)["']/i);
    const cfgGot = cfg && classifyStreamUrl(cfg[1]);
    if (cfgGot) return cfgGot;
  }
  // 4) Last resort: any real .mp4 FILE in the page (host false positives filtered).
  got = scan("https?://[^\\s\"'\\\\<>]+\\.mp4[^\\s\"'\\\\<>]*");
  if (got) return got;
  return null;
}

function resolvedEmbedPlaybackUrl(streamUrl = "", embedUrl = "") {
  try {
    const embedHost = new URL(embedUrl).hostname.toLowerCase();
    // YourUpload's vidcache CDN rejects media requests unless the player page
    // is the Referer. Returning the raw signed MP4 makes the custom player fail
    // immediately even though the embed resolver succeeded.
    if (/(?:^|\.)yourupload\.com$/i.test(embedHost)) {
      return sourceProxyPath(streamUrl, embedHost);
    }
    // Streamtape signs get_video for the network that resolved its embed. Keep
    // both requests on the server side so the TV does not invalidate that token
    // by following it from a different public IP.
    if (/(?:^|\.)streamtape\.com$/i.test(embedHost)) {
      return sourceProxyPath(streamUrl, "streamtape.com");
    }
  } catch {
    // Other resolved hosts retain the existing direct-stream behavior.
  }
  return streamUrl;
}

async function handleResolveEmbed(reqUrl, response) {
  const target = reqUrl.searchParams.get("url");
  const customReferer = reqUrl.searchParams.get("referer") || "";
  if (!target || !/^https?:\/\//i.test(target)) {
    sendJson(response, { ok: false, error: "Missing embed url." }, 400);
    return;
  }
  // Streamtape embeds end in .mp4 even though the response is an HTML player.
  // Do not let that naming trick bypass the resolver.
  const isStreamTapeEmbed = /^https?:\/\/(?:www\.)?streamtape\.com\/e\//i.test(target);
  // Already a direct stream? Pass it straight through.
  if (!isStreamTapeEmbed && /\.(m3u8|mp4)(\?|#|$)/i.test(target)) {
    sendJson(response, { ok: true, url: target, type: /\.m3u8/i.test(target) ? "hls" : "mp4" }, 200, {
      "Cache-Control": "public, max-age=120, s-maxage=300, stale-if-error=3600",
      "Vary": "Accept-Encoding"
    });
    return;
  }
  const cacheKey = `${target}\n${customReferer}`;
  const failureKey = `resolve:${cacheKey}`;
  const cached = resolveEmbedCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < RESOLVE_EMBED_CACHE_TTL_MS) {
    sendJson(response, { ...cached.payload, cached: true }, 200, RESOLVE_EMBED_CACHE_HEADERS);
    return;
  }
  try {
    const failure = sourceFailureFor(failureKey);
    if (failure) throw failure;
    const result = await coalesceInflight(resolveEmbedInflight, cacheKey, async () => {
      const upnShareId = upnShareVideoId(target);
      if (upnShareId) {
        const stream = await resolveUpnShareEmbed(target);
        return {
          payload: {
            ok: true,
            url: stream.url,
            type: stream.type,
            referer: "https://animeav1.uns.bio/",
            mediaReferer: stream.mediaReferer
          },
          headers: { "Cache-Control": "private, no-store, max-age=0" },
          shared: false
        };
      }
      const host = new URL(target).hostname;
      // Use the caller-supplied referer (e.g. jkanime.net for JKAnime embeds) so
      // embed hosts that check the Referer against their whitelist allow the fetch.
      // Fall back to the embed host itself only when no origin is specified.
      const referer = customReferer && /^https?:\/\//i.test(customReferer)
        ? customReferer
        : `https://${host}/`;
      let resolvedTarget = target;
      let requestReferer = referer;
      let html = "";
      for (let redirectCount = 0; redirectCount < 3; redirectCount += 1) {
        const upstream = await fetchPlaybackLookup(resolvedTarget,
          { ...GENERIC_CRAWL_HEADERS, Referer: requestReferer }, HOSTED_RUNTIME ? 8000 : 12000);
        if (!upstream.ok) throw upstreamHttpError("Embed", upstream);
        html = await upstream.text();
        const redirect = extractEmbedPageRedirect(html, resolvedTarget);
        if (!redirect || redirect === resolvedTarget) break;
        requestReferer = resolvedTarget;
        resolvedTarget = redirect;
      }
      const stream = extractStreamFromEmbed(html);
      if (!stream) {
        return {
          payload: { ok: false, notFound: true, error: "No playable stream found in this embed." },
          headers: RESOLVE_EMBED_CACHE_HEADERS,
          shared: true
        };
      }
      return {
        payload: {
          ok: true,
          url: resolvedEmbedPlaybackUrl(stream.url, resolvedTarget),
          type: stream.type,
          referer,
          mediaReferer: resolvedTarget
        },
        headers: RESOLVE_EMBED_CACHE_HEADERS,
        shared: true
      };
    });
    sourceFailureCache.delete(failureKey);
    if (result.shared && (result.payload.ok || result.payload.notFound)) {
      resolveEmbedCache.set(cacheKey, { payload: result.payload, ts: Date.now() });
    }
    sendJson(response, result.payload, 200, result.headers);
  } catch (error) {
    let providerHost = "invalid-url";
    try { providerHost = new URL(target).hostname; } catch { /* validated above */ }
    if (!error.providerCooldown) log("warn", "Embed resolve failed", {
      providerHost,
      upstreamStatus: Number(error.status || 0) || null,
      error: error?.name === "AbortError" ? "upstream timeout" : error.message
    });
    if (error.status === 404 || error.status === 410) {
      const payload = {
        ok: false,
        notFound: true,
        error: "The embed is no longer available upstream.",
        providerHost,
        upstreamStatus: error.status
      };
      resolveEmbedCache.set(cacheKey, { payload, ts: Date.now() });
      sendJson(response, payload, 200, RESOLVE_EMBED_CACHE_HEADERS);
      return;
    }
    recordSourceFailure(failureKey, error);
    const retryAfterMs = sourceFailureFor(failureKey)?.retryAfterMs || 0;
    sendJson(response, {
      ok: false,
      error: `Resolve failed: ${error.message}`,
      providerHost,
      upstreamStatus: Number(error.status || 0) || null,
      retryAfterMs: retryAfterMs || undefined
    }, 502, { ...SOURCE_REFRESH_CACHE_HEADERS,
      ...(retryAfterMs ? { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) } : {}) });
  }
}

function animeAv1RelativeReleaseAt(label = "", nowMs = Date.now()) {
  const normalized = String(label || "").trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const match = normalized.match(/^hace\s+(un|una|\d+)\s+(minuto|minutos|hora|horas|dia|dias)$/i);
  if (!match) return "";
  const amount = /^(?:un|una)$/i.test(match[1]) ? 1 : Number(match[1]);
  const unitMs = match[2].startsWith("minuto")
    ? 60 * 1000
    : (match[2].startsWith("hora") ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000);
  if (!Number.isFinite(amount) || amount < 0) return "";
  return new Date(Number(nowMs) - amount * unitMs).toISOString();
}

// Parse AnimeAV1's homepage "├Ültimos Episodios" grid in display order. Each card
// is an <article> with an "Episodio <n>" badge, a title, a thumbnail, and an
// anchor href="/media/<slug>/<ep>" carrying a sr-only "Ver <title> <ep>" label.
function parseAnimeAv1Latest(html = "", limit = 40) {
  const out = [];
  const seen = new Set();
  const re = /<article\b[^>]*>([\s\S]*?)<\/article>/g;
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    const block = m[1];
    const link = block.match(/href="\/media\/([^"\/]+)\/(\d+(?:\.\d+)?)"/);
    if (!link) continue;                                   // not an episode card
    const slug = cleanAnimeAv1Slug(link[1]);
    if (!slug || seen.has(slug)) continue;
    const sr = block.match(/<span class="sr-only">\s*Ver\s+([\s\S]*?)<\/span>/i);
    const epBadge = block.match(/Episodio\s*<span[^>]*>\s*(\d+(?:\.\d+)?)\s*<\/span>/i);
    const img = block.match(/<img[^>]+src="([^"]+)"/i);
    const relativeLabel = block.match(/>\s*(hace\s+(?:un|una|\d+)\s+(?:minuto|minutos|hora|horas|d[ií]a|d[ií]as))\s*<\/span>/i)?.[1] || "";
    const releasedAt = animeAv1RelativeReleaseAt(relativeLabel);
    const episode = Number(epBadge?.[1] || link[2] || 0);
    let title = decodeHtmlEntities((sr?.[1] || "").trim());
    title = title.replace(/\s+\d+\s*$/, "").trim();        // drop trailing episode number
    if (!title) continue;
    seen.add(slug);
    out.push({ slug, episode, title, image: img?.[1] || "", ...(releasedAt ? { releasedAt } : {}) });
  }
  return out;
}

async function fetchAnimeAv1LatestEpisodes() {
  if (animeAv1LatestCache && Date.now() - animeAv1LatestCacheAt < ANIMEAV1_LATEST_TTL_MS) {
    return animeAv1LatestCache;
  }
  if (animeAv1LatestInflight) return animeAv1LatestInflight;
  animeAv1LatestInflight = (async () => {
    const previousSignature = JSON.stringify(
      (animeAv1LatestCache || []).map((item) => [cleanAnimeAv1Slug(item.slug), Number(item.episode)])
    );
    const upstream = await fetchWithTimeout(`${ANIMEAV1_BASE}/`, { headers: ANIMEAV1_HEADERS }, HOSTED_RUNTIME ? 7000 : 10000);
    if (!upstream.ok) throw new Error(`AnimeAV1 homepage returned HTTP ${upstream.status}.`);
    const html = await upstream.text();
    const items = parseAnimeAv1Latest(html);
    if (items.length) {
      const nextSignature = JSON.stringify(
        items.map((item) => [cleanAnimeAv1Slug(item.slug), Number(item.episode)])
      );
      animeAv1LatestCache = items;
      animeAv1LatestCacheAt = Date.now();
      // The next catalog request must include the newly observed route instead
      // of serving an otherwise-valid ten-minute in-memory response.
      if (nextSignature !== previousSignature) catalogResponseCache = null;
    }
    return items;
  })().finally(() => {
    animeAv1LatestInflight = null;
  });
  return animeAv1LatestInflight;
}

async function handleAnimeAv1Latest(response) {
  try {
    const items = await fetchAnimeAv1LatestEpisodes();
    sendJson(response, {
      ok: items.length > 0,
      source: "AnimeAV1",
      count: items.length,
      items: items.map(enrichAnimeAv1LatestArtwork)
    }, 200, ANIMEAV1_LATEST_CACHE_HEADERS);
  } catch (error) {
    // Serve a stale cache if we have one, otherwise report the failure.
    if (animeAv1LatestCache?.length) {
      sendJson(response, {
        ok: true,
        source: "AnimeAV1",
        stale: true,
        count: animeAv1LatestCache.length,
        items: animeAv1LatestCache.map(enrichAnimeAv1LatestArtwork)
      }, 200, METADATA_STALE_CACHE_HEADERS);
      return;
    }
    sendJson(response, { ok: false, source: "AnimeAV1", error: "AnimeAV1 latest failed.", detail: error.message, items: [] }, 502);
  }
}

function enrichAnimeAv1LatestArtwork(item) {
  const enriched = enrichLatestCatalogItemFromArtwork({ id: `animeav1-${item.slug}` });
  const fields = ["anilistId", "malId", "tmdbId", "tmdbBackdrop", "tmdbPoster", "coverImageLarge", "banner",
    "description", "genres", "year", "score", "duration", "studios", "countryOfOrigin",
    "canonicalSeasonNumber", "providerEpisodeOffset", "episodeThumbnailFallback", "nextAiringAt",
    "nextAiringEpisodeNumber", "broadcastDay", "broadcastTime", "broadcastTimezone", "carouselArtwork", "confirmedNextAiringAt"];
  return animeYTProvider.enrich({ ...item, ...Object.fromEntries(fields.filter((key) =>
    enriched[key] != null && enriched[key] !== "" && (!Array.isArray(enriched[key]) || enriched[key].length)
  ).map((key) => [key, enriched[key]])) });
}

module.exports.enrichAnimeAv1LatestArtwork = enrichAnimeAv1LatestArtwork;

async function handleAnimeAv1Search(url, response) {
  const title = url.searchParams.get("title") || "";
  const id = url.searchParams.get("id") || "";
  if (!title && !id) {
    sendJson(response, { ok: false, error: "title or id is required." }, 400);
    return;
  }

  try {
    const media = id ? await fetchAniListMediaById(id).catch(() => null) : null;
    const direct = await findAnimeAv1SlugForShow({
      title,
      anilistId: id,
      romajiTitle: media?.title?.romaji || "",
      englishTitle: media?.title?.english || "",
      nativeTitle: media?.title?.native || "",
      aliases: media?.synonyms || []
    });
    if (direct?.slug) {
      sendJson(response, {
        ok: true,
        slug: direct.slug,
        title: cleanAnimeAv1Title(direct.title || title) || title,
        source: "AnimeAV1",
        match: direct.match || "title"
      });
      return;
    }
    sendJson(response, { ok: false, error: "No matching AnimeAV1 slug found.", id, title }, 404);
  } catch (error) {
    sendJson(response, {
      ok: false,
      source: "AnimeAV1",
      error: "AnimeAV1 search failed.",
      detail: error.message,
      id,
      title
    }, 502);
  }
}

async function handleAnimeAv1Sources(url, response) {
  const slug = url.searchParams.get("slug") || "";
  const episode = url.searchParams.get("episode") || "";
  const variant = String(url.searchParams.get("variant") || "SUB").toUpperCase();
  const forceRefresh = url.searchParams.get("refresh") === "1";
  if (!slug || !episode) {
    sendJson(response, { ok: false, error: "slug and episode are required." }, 400);
    return;
  }

  const safeSlug = cleanAnimeAv1Slug(slug);
  const providerEpisodeId = cleanAnimeAv1EpisodeId(episode);
  if (!safeSlug || providerEpisodeId === "") {
    sendJson(response, { ok: false, error: "slug and a non-negative numeric episode are required.", sources: [] }, 400);
    return;
  }

  const cacheKey = `${safeSlug}:${providerEpisodeId}:${variant}`;
  const cached = animeAv1SourceCache.get(cacheKey);
  const cachedTtl = cached?.data?.ok ? ANIMEAV1_CACHE_TTL_MS : ANIMEAV1_MISS_CACHE_TTL_MS;
  const pendingRefresh = animeAv1SourceInflight.get(cacheKey + ":refresh");
  if (!forceRefresh && !pendingRefresh && cached && Date.now() - cached.ts < cachedTtl) {
    const status = animeAv1CachedSourceStatus(cached);
    sendJson(response, cached.data, status, animeAv1SourceResponseHeaders(status));
    return;
  }

  try {
    const inflightKey = forceRefresh ? `${cacheKey}:refresh` : cacheKey;
    let lookup = pendingRefresh || animeAv1SourceInflight.get(inflightKey);
    if (!lookup) {
      lookup = fetchAnimeAv1EpisodeSourcesDirect(safeSlug, providerEpisodeId, variant)
        .then((data) => {
          const newer = animeAv1SourceCache.get(cacheKey);
          if (!forceRefresh && newer !== cached && newer?.data.ok) return newer;
          const status = data.ok ? 200 : 404;
          animeAv1SourceCache.set(cacheKey, { data, status, ts: Date.now() });
          return { data, status };
        })
        .finally(() => {
          animeAv1SourceInflight.delete(inflightKey);
        });
      animeAv1SourceInflight.set(inflightKey, lookup);
    }
    const { data, status } = await lookup;
    sendJson(response, data, status, forceRefresh || pendingRefresh ? SOURCE_REFRESH_CACHE_HEADERS : animeAv1SourceResponseHeaders(status));
  } catch (error) {
    const newer = animeAv1SourceCache.get(cacheKey);
    if (!forceRefresh && newer !== cached && newer?.data.ok) {
      sendJson(response, newer.data, 200, SOURCE_REFRESH_CACHE_HEADERS);
      return;
    }
    const status = /HTTP 404|not found/i.test(error.message) ? 404 : 503;
    const data = {
      ok: false,
      source: "AnimeAV1",
      error: "AnimeAV1 sources unavailable.",
      detail: error.message,
      slug: safeSlug,
      episode: Number(providerEpisodeId),
      providerEpisodeId,
      sources: [],
      downloads: []
    };
    // A provider timeout or rate-limit is not evidence that an episode is
    // missing. Cache only confirmed misses so a retry can recover immediately.
    if (shouldCacheAnimeAv1SourceStatus(status)) {
      animeAv1SourceCache.set(cacheKey, { data, status, ts: Date.now() });
    }
    sendJson(response, data, status, forceRefresh || pendingRefresh ? SOURCE_REFRESH_CACHE_HEADERS : animeAv1SourceResponseHeaders(status));
  }
}

function animeAv1CachedSourceStatus(entry = {}) {
  const status = Number(entry.status);
  if (Number.isInteger(status) && status >= 100 && status <= 599) return status;
  return entry.data?.ok ? 200 : 404;
}

function shouldCacheAnimeAv1SourceStatus(status) {
  return Number(status) === 200 || Number(status) === 404;
}

function animeAv1SourceResponseHeaders(status) {
  return Number(status) === 200
    ? ANIMEAV1_SOURCE_SUCCESS_CACHE_HEADERS
    : { "Cache-Control": "no-store, max-age=0" };
}

async function getAnimeAv1SlugCatalog({ force = false, pages = ANIMEAV1_CATALOG_PAGES } = {}) {
  const fresh = animeAv1SlugCatalogMemory && Date.now() - animeAv1SlugCatalogMemoryAt < ANIMEAV1_SLUG_CACHE_TTL_MS;
  if (force) animeAv1SlugSearchCache.clear();
  if (!force && fresh) return animeAv1SlugCatalogMemory;
  if (!animeAv1SlugCatalogPromise || force) {
    animeAv1SlugCatalogPromise = buildAnimeAv1SlugCatalog({ pages, force })
      .finally(() => {
        animeAv1SlugCatalogPromise = null;
      });
  }
  return animeAv1SlugCatalogPromise;
}

async function buildAnimeAv1SlugCatalog({ pages = ANIMEAV1_CATALOG_PAGES, force = false } = {}) {
  const cacheKey = "animeav1-slug-catalog-v3";
  if (!force && !HOSTED_RUNTIME && !animeAv1SlugCatalogMemory) {
    const persisted = readPersistentCache(cacheKey, ANIMEAV1_SLUG_CACHE_TTL_MS);
    if (persisted?.ok) {
      animeAv1SlugCatalogMemory = persisted;
      animeAv1SlugCatalogMemoryAt = Date.now();
      return persisted;
    }
  }

  const bySlug = new Map();
  const byTitle = {};
  const ambiguousTitleKeys = new Set();
  const addItem = (item, source = "catalog") => {
    const slug = cleanAnimeAv1Slug(item?.slug || "");
    if (!slug || bySlug.has(slug)) return;
    const title = cleanAnimeAv1Title(item?.title || "") || slugToTitle(slug);
    bySlug.set(slug, {
      slug,
      title,
      siteUrl: `${ANIMEAV1_BASE}/media/${slug}`,
      source
    });
    animeAv1SlugTitleKeys(title, slug).forEach((key) => {
      if (!key || ambiguousTitleKeys.has(key)) return;
      if (byTitle[key] && byTitle[key] !== slug) {
        delete byTitle[key];
        ambiguousTitleKeys.add(key);
        return;
      }
      byTitle[key] = slug;
    });
  };

  readAnimeAv1SlugsFromScrapedMetadata().forEach((item) => addItem(item, "scraped-metadata"));

  const catalogUrls = [
    `${ANIMEAV1_BASE}/catalogo`,
    ANIMEAV1_BASE
  ];
  for (const baseUrl of catalogUrls) {
    for (let page = 1; page <= pages; page += 1) {
      const url = page === 1 ? baseUrl : `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}page=${page}`;
      try {
        const upstream = await fetchWithTimeout(url, { headers: ANIMEAV1_HEADERS }, HOSTED_RUNTIME ? 6500 : 10000);
        if (!upstream.ok) break;
        parseAnimeAv1CatalogHtml(await upstream.text()).forEach((item) => addItem(item, url));
      } catch (error) {
        if (page === 1) log("warn", `AnimeAV1 catalog pass failed for ${baseUrl}: ${error.message}`);
        break;
      }
      if (HOSTED_RUNTIME && bySlug.size >= 120) break;
    }
  }

  const payload = {
    ok: true,
    source: "AnimeAV1 Catalog",
    count: bySlug.size,
    items: [...bySlug.values()],
    byTitle,
    ambiguousTitleCount: ambiguousTitleKeys.size
  };
  animeAv1SlugCatalogMemory = payload;
  animeAv1SlugCatalogMemoryAt = Date.now();
  if (!HOSTED_RUNTIME) writePersistentCache(cacheKey, payload);
  return payload;
}

function parseAnimeAv1CatalogHtml(html = "") {
  const items = [];
  const seen = new Set();
  const source = String(html || "");
  const linkRegex = /href=["'](?:https?:\/\/(?:www\.)?animeav1\.com)?\/media\/([^"'#?\/]+)[^"']*["']/gi;
  let match;
  while ((match = linkRegex.exec(source))) {
    const slug = cleanAnimeAv1Slug(match[1]);
    if (!slug || seen.has(slug)) continue;
    const context = source.slice(Math.max(0, match.index - 900), Math.min(source.length, linkRegex.lastIndex + 1200));
    const title = cleanAnimeAv1Title(
      attrValue(context, "title")
      || attrValue(context, "alt")
      || textFromHtml(context.match(/<h[1-4][^>]*>[\s\S]*?<\/h[1-4]>/i)?.[0] || "")
      || textFromHtml(context.match(/class=["'][^"']*(?:title|titulo|name)[^"']*["'][^>]*>[\s\S]{0,160}?<\/[^>]+>/i)?.[0] || "")
      || slugToTitle(slug)
    );
    seen.add(slug);
    items.push({ slug, title });
  }
  return items;
}

function animeAv1CatalogPageCount(html = "") {
  const pages = [...String(html).matchAll(/(?:[?&]|&amp;)page=(\d+)/gi)]
    .map((match) => Number(match[1]))
    .filter((page) => Number.isFinite(page) && page > 0);
  return Math.min(10, Math.max(1, ...pages));
}

async function fetchAnimeAv1CatalogSearch(query) {
  const key = normalizeTitle(query);
  const cached = animeAv1CatalogSearchCache.get(key);
  if (cached && Date.now() - cached.ts < ANIMEAV1_SLUG_CACHE_TTL_MS) return cached.data;

  const firstUrl = new URL("/catalogo", ANIMEAV1_BASE);
  firstUrl.searchParams.set("search", query);
  const first = await fetchWithTimeout(firstUrl.href, { headers: ANIMEAV1_HEADERS }, HOSTED_RUNTIME ? 6500 : 10000);
  if (!first.ok) throw new Error(`AnimeAV1 catalog search returned HTTP ${first.status}.`);
  const firstHtml = await first.text();
  const pages = animeAv1CatalogPageCount(firstHtml);
  const pageHtml = await mapLimit(
    Array.from({ length: Math.max(0, pages - 1) }, (_, index) => index + 2),
    HOSTED_RUNTIME ? 3 : 5,
    async (page) => {
      const pageUrl = new URL(firstUrl.href);
      pageUrl.searchParams.set("page", String(page));
      const upstream = await fetchWithTimeout(pageUrl.href, { headers: ANIMEAV1_HEADERS }, HOSTED_RUNTIME ? 6500 : 10000);
      return upstream.ok ? upstream.text() : "";
    }
  );

  const bySlug = new Map();
  for (const html of [firstHtml, ...pageHtml]) {
    for (const item of parseAnimeAv1CatalogHtml(html)) {
      const slug = cleanAnimeAv1Slug(item.slug);
      if (slug && !bySlug.has(slug)) bySlug.set(slug, { ...item, slug });
    }
  }
  const data = {
    ok: true,
    source: "AnimeAV1 Catalog Search",
    query,
    count: bySlug.size,
    items: [...bySlug.values()]
  };
  animeAv1CatalogSearchCache.set(key, { data, ts: Date.now() });
  return data;
}

async function handleAnimeAv1CatalogSearch(url, response) {
  const query = String(url.searchParams.get("q") || "").trim().slice(0, 120);
  if (query.length < 2) {
    sendJson(response, { ok: false, error: "q must contain at least two characters.", items: [] }, 400);
    return;
  }
  try {
    const data = await fetchAnimeAv1CatalogSearch(query);
    sendJson(response, data, 200, { "Cache-Control": "public, max-age=300" });
  } catch (error) {
    sendJson(response, {
      ok: false,
      source: "AnimeAV1 Catalog Search",
      query,
      error: "AnimeAV1 catalog search failed.",
      detail: error.message,
      items: []
    }, 502);
  }
}

async function findAnimeAv1SlugForShow(show = {}) {
  const lowerTitle = String(show.title || "").toLowerCase();
  if (lowerTitle.includes("chainsaw") && lowerTitle.includes("reze")) {
    return { slug: "chainsaw-man-movie-reze-hen", title: "Chainsaw Man Movie: Reze-hen", match: "hardcoded-override" };
  }

  const searchKey = animeAv1SearchCandidates(show).map(normalizeTitle).filter(Boolean).join("|");
  const cached = animeAv1SlugSearchCache.get(searchKey);
  if (cached && Date.now() - cached.ts < ANIMEAV1_SLUG_CACHE_TTL_MS) return cached.data;

  const payload = await getAnimeAv1SlugCatalog({ pages: HOSTED_RUNTIME ? 2 : ANIMEAV1_CATALOG_PAGES }).catch(() => null);
  const candidates = animeAv1SearchCandidates(show);
  const itemsBySlug = new Map((payload?.items || []).map((entry) => [entry.slug, entry]));
  for (const title of candidates) {
    const key = normalizeTitle(title);
    const slug = payload?.byTitle?.[key];
    if (slug) {
      const item = itemsBySlug.get(slug);
      const data = { slug, title: cleanAnimeAv1Title(item?.title || title) || title, match: "catalog-title" };
      animeAv1SlugSearchCache.set(searchKey, { data, ts: Date.now() });
      return data;
    }
  }

  // Fallback: squashed matching
  if (payload?.byTitle) {
    for (const title of candidates) {
      const key = normalizeTitle(title);
      const squashedKey = key.replace(/\s+/g, "");
      if (!squashedKey) continue;
      for (const [mapKey, mapSlug] of Object.entries(payload.byTitle)) {
        if (mapKey.replace(/\s+/g, "") === squashedKey) {
          const item = itemsBySlug.get(mapSlug);
          const data = { slug: mapSlug, title: cleanAnimeAv1Title(item?.title || title) || title, match: "catalog-title-squashed" };
          animeAv1SlugSearchCache.set(searchKey, { data, ts: Date.now() });
          return data;
        }
      }
    }
  }

  const slugCandidates = animeAv1SlugCandidates(show);
  for (const slug of slugCandidates) {
    const validated = await validateAnimeAv1Slug(slug).catch(() => null);
    if (validated?.slug) {
      const data = { slug: validated.slug, title: validated.title || slugToTitle(slug), match: "validated-slug" };
      animeAv1SlugSearchCache.set(searchKey, { data, ts: Date.now() });
      return data;
    }
  }

  const data = null;
  animeAv1SlugSearchCache.set(searchKey, { data, ts: Date.now() });
  return data;
}

function animeAv1SearchCandidates(show = {}) {
  const candidates = [
    show.title,
    show.romajiTitle,
    show.englishTitle,
    show.nativeTitle,
    show.sourceTitle,
    show.providerBaseTitle,
    ...(show.aliases || []),
    ...(show.alternativeTitles || []),
    ...(show.synonyms || [])
  ];
  const expanded = [];
  candidates.filter(Boolean).forEach((title) => {
    expanded.push(title);
    seasonTitleVariants(title).forEach((variant) => expanded.push(variant));
  });
  const seen = new Set();
  return expanded
    .map((title) => String(title || "").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim())
    .filter((title) => {
      const key = normalizeTitle(title);
      if (!key || title.length < 2 || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 12);
}

function animeAv1SlugCandidates(show = {}) {
  const seen = new Set();
  const output = [];
  const add = (value) => {
    const slug = cleanAnimeAv1Slug(slugifyAnimeAv1Title(value));
    if (slug && !seen.has(slug)) {
      seen.add(slug);
      output.push(slug);
    }
  };
  animeAv1SearchCandidates(show).forEach((title) => {
    add(title);
    add(title.replace(/:/g, " "));
    add(title.replace(/\bre\s*[:\-]?\s*zero\b/ig, "rezero"));
    add(title.replace(/\bseason\s+(\d+)\b/ig, "$1th season"));
  });
  return output.slice(0, 14);
}

async function validateAnimeAv1Slug(slug) {
  const safeSlug = cleanAnimeAv1Slug(slug);
  if (!safeSlug) return null;
  const providerSlug = animeAv1ProviderPathSlug(safeSlug);
  const upstream = await fetchWithTimeout(`${ANIMEAV1_BASE}/media/${encodeURIComponent(providerSlug)}`, { headers: ANIMEAV1_HEADERS }, HOSTED_RUNTIME ? 4500 : 6500);
  if (!upstream.ok) return null;
  const html = await upstream.text();
  const title = parseAnimeAv1Info(html, safeSlug).title;
  return { slug: safeSlug, title };
}

async function fetchAnimeAv1EpisodeSourcesDirect(slug, episode, variant = "SUB") {
  const safeSlug = cleanAnimeAv1Slug(slug);
  const providerEpisodeId = cleanAnimeAv1EpisodeId(episode);
  if (!safeSlug || providerEpisodeId === "") throw new Error("Invalid AnimeAV1 episode identity.");
  const providerSlug = animeAv1ProviderPathSlug(safeSlug);
  const episodeUrl = `${ANIMEAV1_BASE}/media/${encodeURIComponent(providerSlug)}/${encodeURIComponent(providerEpisodeId)}`;
  const upstream = await fetchWithTimeout(episodeUrl, { headers: ANIMEAV1_HEADERS }, HOSTED_RUNTIME ? 7000 : 10000).catch(() => null);

  if (!upstream || !upstream.ok) {
    throw new Error(`AnimeAV1 episode page returned HTTP ${upstream ? upstream.status : "Failed"}.`);
  }
  const html = await upstream.text();
  const allSources = parseAnimeAv1SourceBlock(html, "embeds");
  const allDownloads = parseAnimeAv1SourceBlock(html, "downloads");
  const selectedVariant = variant === "ALL" ? "ALL" : (allSources[variant] ? variant : (allSources.SUB ? "SUB" : Object.keys(allSources)[0] || variant));
  const sources = selectedVariant === "ALL"
    ? Object.values(allSources).flat()
    : (allSources[selectedVariant] || []);
  const downloads = selectedVariant === "ALL"
    ? Object.values(allDownloads).flat()
    : (allDownloads[selectedVariant] || []);
  const normalizedSources = normalizeAnimeAv1SourceList(sources, episodeUrl);
  const normalizedCastSources = normalizeAnimeAv1SourceList(sources, episodeUrl, { includeEmbeds: true });
  const normalizedDownloads = normalizeAnimeAv1SourceList(downloads, episodeUrl, { downloads: true });
  return {
    // AnimeAV1 often publishes only iframe mirrors. Those are still playable
    // through /api/resolve and must not be mislabeled as a missing episode.
    ok: normalizedCastSources.length > 0,
    source: "AnimeAV1 Direct",
    slug: safeSlug,
    episode: Number(providerEpisodeId),
    providerEpisodeId,
    episodeUrl,
    variant: selectedVariant,
    variants: Object.keys(allSources),
    count: normalizedSources.length,
    sources: normalizedSources,
    castSourceCount: normalizedCastSources.length,
    castSources: normalizedCastSources,
    downloads: normalizedDownloads
  };
}

function parseAnimeAv1SourceBlock(html = "", key = "embeds") {
  const pattern = key === "downloads"
    ? /downloads:\{([\s\S]*?)\}\s*[,}]/i
    : /embeds:\{([\s\S]*?)\},downloads:/i;
  const raw = String(html || "").match(pattern)?.[1] || "";
  const result = {};
  for (const match of raw.matchAll(/([A-Z]+):\[([^\[\]]*)\]/g)) {
    const variant = match[1];
    const rows = [];
    for (const pair of match[2].matchAll(/server:"([^"]+)",url:"([^"]+)"/g)) {
      const provider = decodeHtmlEntities(pair[1]);
      const url = normalizeExternalUrl(decodeHtmlEntities(pair[2]));
      if (provider && url) rows.push({ provider, url });
    }
    if (rows.length) result[variant] = rows;
  }
  return result;
}

function normalizeAnimeAv1SourceList(items = [], siteUrl = "", options = {}) {
  const seen = new Set();
  return (items || [])
    .map((item, index) => {
      const provider = String(item.provider || item.server || `Source ${index + 1}`).trim();
      const rawUrl = normalizeExternalUrl(item.url || item.href || "");
      const zillaMatch = rawUrl.match(/^https?:\/\/player\.zilla-networks\.com\/play\/([a-f0-9]{32})(?:[?#].*)?$/i);
      const zillaHlsUrl = zillaMatch
        ? `https://player.zilla-networks.com/m3u8/${zillaMatch[1]}`
        : "";
      const url = zillaMatch && !options.downloads
        ? sourceProxyPath(zillaHlsUrl, "player.zilla-networks.com")
        : rawUrl;
      if (!url || seen.has(url)) return null;
      seen.add(url);
      const direct = Boolean(zillaMatch) || /\.(m3u8|mp4|webm|m4v)(?:$|[?#])/i.test(url);
      const isHls = Boolean(zillaMatch) || /\.m3u8(?:$|[?#])/i.test(url);
      const extension = url.match(/\.(mp4|webm|m4v)(?:$|[?#])/i)?.[1]?.toLowerCase() || "";
      return {
        ...item,
        id: item.id || `animeav1-${slugifyAnimeAv1Title(provider) || "source"}-${index + 1}`,
        originalSourceId: item.originalSourceId || item.sourceId || item.id || null,
        provider,
        url,
        type: direct && !options.downloads ? "direct" : "iframe",
        externalUrl: direct && !options.downloads ? "" : url,
        videoUrl: direct && !options.downloads ? url : "",
        downloadUrl: options.downloads ? url : "",
        externalType: "iframe",
        siteUrl,
        language: "es",
        quality: item.quality || provider,
        mimeType: item.mimeType || item.contentType || (isHls ? "application/vnd.apple.mpegurl" : extension === "mp4" || extension === "m4v" ? "video/mp4" : extension === "webm" ? "video/webm" : ""),
        container: item.container || (isHls ? "hls" : extension),
        codec: item.codec || item.codecs || "",
        resolution: item.resolution || "",
        bitrate: item.bitrate ?? null,
        headers: item.headers || null,
        referer: item.referer || item.referrer || siteUrl || ""
      };
    })
    .filter((item) => item && (options.downloads || options.includeEmbeds || item.type === "direct"));
}

function parseAnimeAv1Info(html = "", slug = "") {
  const safeSlug = cleanAnimeAv1Slug(slug);
  const escapedSlug = safeSlug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sourceEpisodeIds = [...new Set([
    ...String(html).matchAll(new RegExp(`/media/${escapedSlug}/(\\d+(?:\\.\\d+)?)`, "gi"))
  ].map((match) => Number(match[1])).filter((number) => Number.isFinite(number) && number >= 0))]
    .sort((a, b) => a - b);
  const source = String(html);
  const titleMarker = new RegExp(`slug:"${escapedSlug}"`, "i").exec(source);
  let titleData = "";
  if (titleMarker) {
    const start = titleMarker.index + titleMarker[0].length;
    let depth = 0;
    let quoted = false;
    let end = source.length;
    for (let index = start; index < source.length; index += 1) {
      const char = source[index];
      if (quoted && char === "\\") { index += 1; continue; }
      if (char === '"') { quoted = !quoted; continue; }
      if (quoted) continue;
      if (char === "{") depth += 1;
      if (char === "}") {
        if (depth === 0) { end = index; break; }
        depth -= 1;
      }
    }
    titleData = source.slice(start, end);
  }
  if (titleMarker || !sourceEpisodeIds.length) {
    const block = (titleMarker ? titleData : source).match(/episodes:\[((?:\{[^{}]*\},?\s*)+)\]/i)?.[1] || "";
    for (const match of block.matchAll(/\bnumber\s*:\s*(\d+(?:\.\d+)?)/gi)) {
      const number = Number(match[1]);
      if (Number.isFinite(number) && number >= 0 && !sourceEpisodeIds.includes(number)) sourceEpisodeIds.push(number);
    }
    sourceEpisodeIds.sort((a, b) => a - b);
  }
  const declaredEpisodes = Number(String(html).match(/episodesCount\s*:\s*(\d+)/i)?.[1] || 0) || null;
  const positiveIds = sourceEpisodeIds.filter((number) => number > 0);
  const latestDisplayEpisode = positiveIds.length ? positiveIds.at(-1) : (sourceEpisodeIds.includes(0) ? 1 : 0);
  return {
    slug,
    title: cleanAnimeAv1Title(
      String(html).match(/title:"([^"]+)"/)?.[1]
      || String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
      || slugToTitle(slug)
    ),
    totalEpisodes: declaredEpisodes,
    sourceEpisodeIds,
    sourceEpisodeCount: sourceEpisodeIds.length ? latestDisplayEpisode : null,
    sourcePlayableEpisodeCount: sourceEpisodeIds.length,
    sourceInventoryChecked: sourceEpisodeIds.length > 0
  };
}

function readAnimeAv1SlugsFromScrapedMetadata() {
  const filePath = path.join(root, "scraper", "anime_metadata.json");
  try {
    const payload = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return (payload.items || [])
      .filter((item) => {
        const isAnimeAv1 = String(item.siteUrl || "").includes("animeav1.com/")
          || String(item.source || "").toLowerCase().includes("animeav1");
        const confirmedEmpty = item.sourceInventoryChecked === true
          && Number(item.sourcePlayableEpisodeCount || 0) <= 0;
        return isAnimeAv1 && !confirmedEmpty;
      })
      .map((item) => {
        const siteUrl = String(item.siteUrl || "");
        const slug = cleanAnimeAv1Slug(item._slug || item.slug || siteUrl.split("/media/")[1]?.split(/[/?#]/)[0] || siteUrl.split("/anime/")[1]?.split(/[/?#]/)[0] || "");
        return { slug, title: item.title || item.name || slugToTitle(slug) };
      })
      .filter((item) => item.slug);
  } catch (error) {
    return [];
  }
}

function animeAv1SlugTitleKeys(title = "", slug = "") {
  const rawKeys = [
    title,
    slugToTitle(slug),
    ...seasonTitleVariants(title),
    ...seasonTitleVariants(slugToTitle(slug))
  ];
  const keys = new Set();
  rawKeys.forEach((value) => {
    animeAv1EquivalentTitleKeys(value).forEach((key) => {
      if (key) keys.add(key);
    });
  });
  return [...keys];
}

function animeAv1EquivalentTitleKeys(value = "") {
  const raw = String(value || "").trim();
  if (!raw) return [];
  const variants = new Set([raw]);
  variants.add(raw.replace(/\bre\s*[:\-]?\s*zero\b/ig, "rezero"));
  variants.add(raw.replace(/\brezero\b/ig, "re zero"));
  variants.add(raw.replace(/[:.'ΓÇÖ]/g, " "));
  variants.add(raw.replace(/[:.'ΓÇÖ]/g, ""));
  const compactSpecials = normalizeTitle(raw)
    .replace(/\bre\s+zero\b/g, "rezero")
    .replace(/\s+/g, " ")
    .trim();
  if (compactSpecials) variants.add(compactSpecials);
  return [...variants]
    .map(normalizeTitle)
    .filter(Boolean);
}

function cleanAnimeAv1Slug(value = "") {
  return String(value || "")
    .trim()
    .replace(/^https?:\/\/(?:www\.)?animeav1\.com\/media\//i, "")
    .replace(/^\/?media\//i, "")
    .split(/[/?#]/)[0]
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

let animeAv1ProviderPathSlugMap = null;
function animeAv1ProviderPathSlug(value = "") {
  const safeSlug = cleanAnimeAv1Slug(value);
  if (!safeSlug) return "";
  if (!animeAv1ProviderPathSlugMap) {
    animeAv1ProviderPathSlugMap = new Map();
    for (const item of readScrapedRegularCatalogItems({ inventoryOnly: true })) {
      const siteMatch = String(item.siteUrl || "").match(/animeav1\.com\/media\/([^/?#]+)/i);
      const exact = String(item.animeAv1Slug || siteMatch?.[1] || "").trim();
      if (!/^[a-z0-9-]+$/i.test(exact)) continue;
      animeAv1ProviderPathSlugMap.set(cleanAnimeAv1Slug(exact), exact);
    }
  }
  return animeAv1ProviderPathSlugMap.get(safeSlug) || safeSlug;
}

function cleanAnimeAv1EpisodeId(value = "") {
  const raw = String(value ?? "").trim();
  return /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw) ? raw : "";
}

function slugifyAnimeAv1Title(value = "") {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[ΓÇÖ']/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

function cleanAnimeAv1Title(value = "") {
  return decodeHtmlEntities(stripTags(String(value || "")))
    .replace(/\s*-\s*AnimeAV1\s*$/i, "")
    .replace(/^portada\s+de\s+/i, "")
    .replace(/\s+backdrop$/i, "")
    .replace(/^backdrop$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function slugToTitle(slug = "") {
  return String(slug || "")
    .replace(/-/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim();
}

function textFromHtml(value = "") {
  return decodeHtmlEntities(stripTags(String(value || ""))).replace(/\s+/g, " ").trim();
}

function stripTags(value = "") {
  return String(value || "").replace(/<[^>]+>/g, " ");
}

function attrValue(value = "", attr = "") {
  return String(value || "").match(new RegExp(`${attr}=[\"']([^\"']+)[\"']`, "i"))?.[1] || "";
}

function normalizeExternalUrl(value = "") {
  const url = String(value || "").trim().replace(/\\\//g, "/").replace(/&amp;/g, "&");
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("//")) return `https:${url}`;
  return url;
}

// ΓöÇΓöÇ AniList proxy endpoints ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

const ANILIST_MEDIA_GQL = `
query($id:Int){
  Media(id:$id,type:ANIME){
    id idMal
    title{ romaji english native userPreferred }
    synonyms format status season seasonYear episodes duration countryOfOrigin
    startDate{ year month day }
    endDate{ year month day }
    nextAiringEpisode{ airingAt episode }
    relations{
      edges{
        relationType
        node{
          id idMal type format status season seasonYear episodes
          startDate{ year month day }
          title{ romaji english native userPreferred }
          coverImage{ large extraLarge }
          bannerImage
          nextAiringEpisode{ episode }
        }
      }
    }
    coverImage{ large extraLarge color }
    bannerImage
    description(asHtml:false)
    genres averageScore popularity
    studios{ nodes{ name isAnimationStudio } }
    trailer{ id site }
    streamingEpisodes{ title thumbnail }
  }
}`;

// Trailers are looked up for a whole rail at once. The browser used to POST this
// to graphql.anilist.co itself, which can never work - AniList sends no
// Access-Control-Allow-Origin, so every one of those requests was a guaranteed
// CORS failure and pure console noise.
const ANILIST_TRAILERS_GQL = `
query($ids:[Int]){
  Page(perPage:50){
    media(id_in:$ids, type:ANIME){ id trailer{ id site } }
  }
}`;

const ANILIST_UPCOMING_GQL = `
query($page:Int){
  Page(page:$page,perPage:50){
    pageInfo{ hasNextPage }
    media(type:ANIME,status:NOT_YET_RELEASED,isAdult:false,sort:POPULARITY_DESC){
      id title{ romaji english } format season seasonYear countryOfOrigin genres
      startDate{ year month day } trailer{ id site } coverImage{ extraLarge }
    }
  }
}`;

const ANILIST_SEARCH_GQL = `
query($search:String,$isAdult:Boolean){
  Page(page:1,perPage:5){
    media(search:$search,type:ANIME,sort:SEARCH_MATCH,isAdult:$isAdult){
      id idMal isAdult
      title{ romaji english native userPreferred }
      synonyms format status season seasonYear episodes duration countryOfOrigin
      startDate{ year month day }
      nextAiringEpisode{ airingAt episode }
      relations{
        edges{
          relationType
          node{
            id idMal type format status season seasonYear episodes
            startDate{ year month day }
            title{ romaji english native userPreferred }
            coverImage{ large extraLarge }
            bannerImage
            nextAiringEpisode{ episode }
          }
        }
      }
      coverImage{ large extraLarge color }
      bannerImage
      description(asHtml:false)
      genres averageScore popularity
      studios{ nodes{ name isAnimationStudio } }
    }
  }
}`;

async function fetchAniListBestMatchForTitle(q) {
  const query = String(q || "").trim();
  if (!query) return null;
  const cacheKey = `safe:${query.toLowerCase().replace(/\s+/g, " ")}`;
  const cached = anilistSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < ANILIST_SEARCH_CACHE_TTL_MS) {
    return cached.data;
  }
  const result = await anilistCoalesce(`search:${cacheKey}`, async () => {
    const payload = await fetchAniListJson(
      ANILIST_SEARCH_GQL,
      { search: query, isAdult: false },
      9000
    );
    const results = payload?.data?.Page?.media || [];
    const best = results[0] || null;
    anilistSearchCache.set(cacheKey, { data: best, results, ts: Date.now() });
    return { best, results };
  });
  return result?.best || null;
}

async function fetchAniListMediaById(id) {
  const mediaId = Number(id);
  if (!mediaId || !Number.isFinite(mediaId)) return null;
  const cacheKey = String(mediaId);
  const cached = anilistMediaCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < ANILIST_MEDIA_CACHE_TTL_MS) return cached.data;
  return anilistCoalesce(`media:${cacheKey}`, async () => {
    const payload = await fetchAniListJson(ANILIST_MEDIA_GQL, { id: mediaId }, 9000);
    const media = payload?.data?.Media || null;
    anilistMediaCache.set(cacheKey, { data: media, ts: Date.now() });
    return media;
  });
}

// The Weekly Schedule needs one thing the catalogue does not carry: when the
// next episode of each airing show goes out. /api/catalog ships no nextAiringAt
// at all - measured, 0 of 994 rows - so every row fell back to day:"Local",
// which the Schedule excludes, and the week rendered seven empty columns.
//
// The browser cannot ask AniList itself: a direct graphql.anilist.co request
// from the page fails outright, which is why the existing bulk query never
// populated anything. This is the same proxy the per-show route already uses.
//
// ONE request answers the whole week rather than one per show: ~70 titles are
// releasing at any time, and 70 proxied lookups on entering the route would be
// a request storm. Cached for 30 minutes server-side and 10 minutes at the
// edge, because an airing schedule changes on the order of days.
const ANILIST_AIRING_GQL = `
query ($page: Int!) {
  Page(page: $page, perPage: 50) {
    pageInfo { hasNextPage }
    media(type: ANIME, status: RELEASING, sort: POPULARITY_DESC) {
      id idMal status
      title { romaji english userPreferred }
      nextAiringEpisode { airingAt episode }
    }
  }
}`;
// Every episode dated in the days around now, with the length of its anime: what tells
// a break, a last episode and a premiere apart from an ordinary week.
const ANILIST_WEEK_GQL = `
query ($page: Int!, $from: Int!, $to: Int!) {
  Page(page: $page, perPage: 50) {
    pageInfo { hasNextPage }
    airingSchedules(airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) {
      airingAt episode
      media {
        id idMal status episodes format isAdult genres
        title { romaji english } coverImage { extraLarge } bannerImage trailer { id site }
      }
    }
  }
}`;
const WEEK_PAGES = 10;

// One row per anime: its last dated episode already out and the next one to come.
function groupAiringWeek(schedules, nowMs) {
  const rows = new Map();
  (Array.isArray(schedules) ? schedules : []).forEach((entry) => {
    const media = entry?.media;
    const at = Number(entry?.airingAt) * 1000;
    const episode = Number(entry?.episode);
    if (!media?.id || media.isAdult || media.format === "MUSIC" || !(at > 0) || !(episode > 0)) return;
    if (!rows.has(media.id)) {
      rows.set(media.id, {
        anilistId: media.id, malId: media.idMal || null, status: media.status || "", episodes: media.episodes || null,
        format: media.format || "", genres: (media.genres || []).slice(0, 3),
        romajiTitle: media.title?.romaji || "", englishTitle: media.title?.english || "",
        poster: media.coverImage?.extraLarge || "", banner: media.bannerImage || "", trailerId: youtubeTrailerId(media), last: null, next: null
      });
    }
    const row = rows.get(media.id);
    if (at <= nowMs) { if (!row.last || at >= row.last.at) row.last = { at, episode }; }
    else if (!row.next || at < row.next.at) row.next = { at, episode };
  });
  return [...rows.values()];
}

// Null unless every page answered: an anime missing from half a week has not ended.
async function loadAiringWeek() {
  const now = Date.now();
  const from = Math.floor(now / 1000) - 8 * 86400;
  const to = Math.floor(now / 1000) + 8 * 86400;
  const schedules = [];
  try {
    for (let page = 1; page <= WEEK_PAGES; page += 1) {
      const payload = await fetchAniListJson(ANILIST_WEEK_GQL, { page, from, to }, 14000);
      const found = payload?.data?.Page;
      if (!Array.isArray(found?.airingSchedules)) return null;
      schedules.push(...found.airingSchedules);
      if (!found.pageInfo?.hasNextPage) return schedules.length ? { at: now, media: groupAiringWeek(schedules, now) } : null;
    }
  } catch (error) {
    log("warn", "AniList week fetch failed", { error: error.message });
  }
  return null;
}

const ANILIST_AIRING_TTL_MS = 10 * 60 * 1000;
const anilistAiringCache = { data: null, week: null, ts: 0 };

async function handleAniListAiring(url, response) {
  const now = Date.now();
  if (anilistAiringCache.data && now - anilistAiringCache.ts < ANILIST_AIRING_TTL_MS) {
    sendJson(response, { ok: true, items: anilistAiringCache.data, week: anilistAiringCache.week, cached: true }, 200, ANILIST_AIRING_CACHE_HEADERS);
    return;
  }
  try {
    const items = await anilistCoalesce("airing", async () => {
      const collected = [];
      // Three pages of 50 covers every currently-releasing title with room to
      // spare, and stops early the moment AniList says there is no next page.
      for (let page = 1; page <= 3; page += 1) {
        const payload = await fetchAniListJson(ANILIST_AIRING_GQL, { page }, 14000);
        const media = payload?.data?.Page?.media || [];
        for (const entry of media) {
          const airingAt = Number(entry?.nextAiringEpisode?.airingAt || 0);
          if (!airingAt) continue;   // no instant means nothing to schedule
          // Reuse the same baked release clock as /api/catalog. Otherwise this
          // later refresh replaces a provider event with broadcast metadata.
          collected.push(animeYTProvider.enrich({
            anilistId: entry.id,
            malId: entry.idMal || null,
            title: entry.title?.userPreferred || entry.title?.romaji || entry.title?.english || "",
            status: entry.status || "RELEASING",
            // Milliseconds, matching normalize.js - AniList sends seconds.
            nextAiringAt: airingAt * 1000,
            nextAiringEpisodeNumber: entry.nextAiringEpisode?.episode || null
          }));
        }
        if (!payload?.data?.Page?.pageInfo?.hasNextPage) break;
      }
      anilistAiringCache.week = await loadAiringWeek() || anilistAiringCache.week;
      anilistAiringCache.data = collected;
      anilistAiringCache.ts = Date.now();
      return collected;
    });
    sendJson(response, { ok: true, items, week: anilistAiringCache.week }, 200, ANILIST_AIRING_CACHE_HEADERS);
  } catch (err) {
    log("warn", "AniList airing fetch failed", { error: err.message });
    // Serve the last good answer rather than nothing: a stale schedule beats an
    // empty one, and AniList being rate-limited is not a fault of this server.
    const hasStale = Array.isArray(anilistAiringCache.data);
    sendJson(response, {
      ok: hasStale,
      stale: hasStale,
      unavailable: true,
      items: anilistAiringCache.data || [],
      week: anilistAiringCache.week,
      retryAfterMs: Math.max(ANILIST_FAILURE_TTL_MS, Number(err.retryAfterMs || 0))
    }, 200, hasStale ? METADATA_STALE_CACHE_HEADERS : ANILIST_UNAVAILABLE_CACHE_HEADERS);
  }
}

async function handleAniListMedia(url, response) {
  const id = Number(url.searchParams.get("id"));
  if (!id || !Number.isFinite(id)) {
    sendJson(response, { ok: false, error: "Missing or invalid id" }, 400);
    return;
  }
  const cacheKey = String(id);
  const cached = anilistMediaCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < ANILIST_MEDIA_CACHE_TTL_MS) {
    sendJson(response, {
      ok: true,
      media: cached.data,
      cached: true,
      notFound: cached.data === null
    }, 200, ANILIST_MEDIA_CACHE_HEADERS);
    return;
  }
  try {
    const media = await anilistCoalesce(`media:${cacheKey}`, async () => {
      const payload = await fetchAniListJson(ANILIST_MEDIA_GQL, { id }, 14000);
      const found = payload?.data?.Media || null;
      anilistMediaCache.set(cacheKey, { data: found, ts: Date.now() });
      return found;
    });
    sendJson(response, { ok: true, media, notFound: media === null }, 200, ANILIST_MEDIA_CACHE_HEADERS);
  } catch (err) {
    log("warn", "AniList media fetch failed", { id, error: err.message });
    // AniList being rate-limited or down is NOT a fault of this server, and the
    // client already treats a missing lookup as "no metadata" and falls through
    // to Jikan. Returning 502 for it inflated the error rate for an outcome the
    // app handles normally, so answer 200 with an empty result instead. Genuine
    // server faults elsewhere still return 5xx.
    if (cached) {
      sendJson(response, {
        ok: true,
        media: cached.data,
        stale: true,
        unavailable: true,
        error: err.message,
        retryAfterMs: Math.max(ANILIST_FAILURE_TTL_MS, Number(err.retryAfterMs || 0))
      }, 200, METADATA_STALE_CACHE_HEADERS);
      return;
    }
    sendJson(response, {
      ok: false,
      media: null,
      unavailable: true,
      error: err.message,
      retryAfterMs: Math.max(ANILIST_FAILURE_TTL_MS, Number(err.retryAfterMs || 0))
    }, 200, ANILIST_UNAVAILABLE_CACHE_HEADERS);
  }
}

async function handleAniListTrailers(url, response) {
  const ids = String(url.searchParams.get("ids") || "")
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value > 0)
    .slice(0, 50);
  if (!ids.length) {
    sendJson(response, { ok: false, error: "Missing or invalid ids" }, 400);
    return;
  }
  try {
    const media = await anilistCoalesce(`trailers:${[...ids].sort((a, b) => a - b).join(",")}`, async () => {
      const payload = await fetchAniListJson(ANILIST_TRAILERS_GQL, { ids }, 12000);
      return payload?.data?.Page?.media || [];
    });
    sendJson(response, { ok: true, media }, 200, ANILIST_MEDIA_CACHE_HEADERS);
  } catch (err) {
    log("warn", "AniList trailers fetch failed", { error: err.message });
    // Same reasoning as /api/anilist/media: a missing trailer is an outcome the
    // client handles normally, not a fault of this server.
    sendJson(response, {
      ok: false,
      media: [],
      unavailable: true,
      error: err.message,
      retryAfterMs: Math.max(ANILIST_FAILURE_TTL_MS, Number(err.retryAfterMs || 0))
    }, 200, ANILIST_UNAVAILABLE_CACHE_HEADERS);
  }
}

// Still to come: without at least a year there is nothing to announce, and a date
// that has passed means the entry is waiting for AniList to mark it as released.
function isStillToCome(item, now) {
  const today = [now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate()];
  const { year, month, day } = item?.startDate || {};
  if (!year) return false;
  if (year !== today[0]) return year > today[0];
  if (!month || month !== today[1]) return !month || month > today[1];
  return !day || day >= today[2];
}

function youtubeTrailerId(item) {
  return item?.trailer?.site === "youtube" && /^[\w-]{6,20}$/.test(item.trailer.id || "") ? item.trailer.id : "";
}

// In AniList's order of popularity.
function selectUpcomingTrailers(media, now = new Date()) {
  return (Array.isArray(media) ? media : []).filter((item) => isStillToCome(item, now) && youtubeTrailerId(item)).slice(0, 24);
}

// The calendar: one row per anime, in order of date. A date keeps only the parts
// that are known ("2027-04"), and sorts after the full dates of its month or year.
function selectUpcomingReleases(media, now = new Date()) {
  const seen = new Set();
  const pad = (value) => String(value).padStart(2, "0");
  return (Array.isArray(media) ? media : []).filter((item) => {
    if (!isStillToCome(item, now) || item.format === "MUSIC" || seen.has(item.id)) return false;
    return seen.add(item.id);
  }).map((item) => {
    const { year, month, day } = item.startDate;
    return {
      id: `anilist-${item.id}`, anilistId: item.id,
      title: item.title?.english || item.title?.romaji || "",
      englishTitle: item.title?.english || "", romajiTitle: item.title?.romaji || "",
      countryOfOrigin: item.countryOfOrigin || "", format: item.format || "", genres: (item.genres || []).slice(0, 3),
      date: [year, month && pad(month), month && day && pad(day)].filter(Boolean).join("-"),
      season: !month && item.seasonYear === year ? item.season || "" : "",
      poster: item.coverImage?.extraLarge || "", trailerId: youtubeTrailerId(item)
    };
  }).filter((item) => item.title).sort((a, b) => `${a.date}~`.localeCompare(`${b.date}~`, "en"));
}

// Leave out videos that were removed or that their owner only allows on YouTube,
// and take the 1280px picture where there is one. A check that cannot be made
// keeps the trailer: the app handles a blocked video by itself.
async function checkUpcomingTrailer(item) {
  const id = item.trailer.id;
  const status = (target, method) => fetch(target, { method, signal: AbortSignal.timeout(4000) })
    .then(async (answer) => { await answer.body?.cancel(); return answer.status; }, () => 0);
  const [embed, large] = await Promise.all([
    status(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, "GET"),
    status(`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, "HEAD")
  ]);
  if ([400, 401, 403, 404].includes(embed)) return null;
  return { ...item, trailerImage: `https://i.ytimg.com/vi/${id}/${large === 200 ? "maxresdefault" : "mqdefault"}.jpg`, hd: large === 200 };
}

const UPCOMING_TTL_MS = 6 * 60 * 60 * 1000;
const UPCOMING_PAGES = 5;
let upcomingMedia = { media: [], ts: 0 };
let upcomingTrailers = { media: [], ts: 0 };

// Both the Coming Soon row and the release calendar read this one list.
async function loadUpcomingMedia() {
  if (Date.now() - upcomingMedia.ts < UPCOMING_TTL_MS) return upcomingMedia.media;
  return anilistCoalesce("upcoming-media", async () => {
    const media = [];
    for (let page = 1; page <= UPCOMING_PAGES; page += 1) {
      try {
        const payload = await fetchAniListJson(ANILIST_UPCOMING_GQL, { page }, 12000);
        media.push(...(payload?.data?.Page?.media || []));
        if (!payload?.data?.Page?.pageInfo?.hasNextPage) break;
      } catch (error) {
        // The first page holds the best known anime; the rest is a bonus.
        if (!media.length) throw error;
        log("warn", "AniList upcoming list is incomplete", { page, error: error.message });
        return media;
      }
    }
    upcomingMedia = { media, ts: Date.now() };
    return media;
  });
}

async function handleAniListReleases(url, response) {
  const thisYear = new Date().getUTCFullYear();
  const year = Number(url.searchParams.get("year")) || thisYear;
  const answer = (media) => {
    const all = selectUpcomingReleases(media);
    const years = [...new Set([thisYear, year, ...all.map((item) => Number(item.date.slice(0, 4)))])].sort();
    return { year, years, generatedAt: new Date(upcomingMedia.ts || Date.now()).toISOString(), items: all.filter((item) => item.date.startsWith(String(year))) };
  };
  try {
    sendJson(response, answer(await loadUpcomingMedia()), 200, ANILIST_SEARCH_CACHE_HEADERS);
  } catch (err) {
    log("warn", "AniList releases fetch failed", { error: err.message });
    if (upcomingMedia.media.length) sendJson(response, answer(upcomingMedia.media), 200, ANILIST_UNAVAILABLE_CACHE_HEADERS);
    else sendJson(response, { ok: false, unavailable: true }, 200, ANILIST_UNAVAILABLE_CACHE_HEADERS);
  }
}

async function handleAniListUpcoming(response) {
  if (Date.now() - upcomingTrailers.ts < UPCOMING_TTL_MS) {
    sendJson(response, { ok: true, media: upcomingTrailers.media }, 200, ANILIST_SEARCH_CACHE_HEADERS);
    return;
  }
  try {
    const media = await anilistCoalesce("upcoming-trailers", async () => {
      const found = selectUpcomingTrailers(await loadUpcomingMedia());
      const checked = (await Promise.all(found.map(checkUpcomingTrailer))).filter(Boolean);
      upcomingTrailers = { media: checked, ts: Date.now() };
      return checked;
    });
    sendJson(response, { ok: true, media }, 200, ANILIST_SEARCH_CACHE_HEADERS);
  } catch (err) {
    log("warn", "AniList upcoming fetch failed", { error: err.message });
    // As with the other AniList lookups, an outage there is not a fault here.
    sendJson(response, { ok: false, media: upcomingTrailers.media, unavailable: true }, 200, ANILIST_UNAVAILABLE_CACHE_HEADERS);
  }
}

// AniList's search is unforgiving about punctuation, and scraped catalogues
// romanise inconsistently. The AnimeAV1 catalogue writes "Tenkou-saki no Seiso
// Karen na Bishoujo ga, ..." and AniList has it as "Tenkousaki ..." - the raw
// string returns NOTHING while the same title minus the hyphen matches id
// 169583. Every one of the 1000 entries in that catalogue arrives with no
// AniList id, no banner and no episodes, so this lookup is the only way any of
// them get artwork; a miss on the exact string is retried against a few looser
// spellings before giving up.
function anilistSearchVariants(raw) {
  const variants = [raw];
  const add = (value) => {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    if (text.length < 3) return;
    if (variants.some((existing) => existing.toLowerCase() === text.toLowerCase())) return;
    variants.push(text);
  };
  add(raw.replace(/-/g, ""));                       // Tenkou-saki -> Tenkousaki
  // The catalogue disambiguates with a bracketed format - "Koukaku Kidoutai (TV)",
  // "Boku no Hero Academia (ONA)" - which AniList does not carry in its own titles,
  // so the full string finds nothing. Safe to loosen here: hydrateCanonicalAnimeMetadata
  // scores every candidate against the original title with titleMatchScore and
  // rejects anything under 65, so a looser query cannot on its own attach a wrong show.
  add(raw.replace(/\((?:TV|ONA|OVA|Movie|Special|Especial)\)/gi, " "));
  const plain = raw.replace(/[^\p{L}\p{N}]+/gu, " ");
  add(plain);                                       // drop commas, colons, hyphens

  // The catalogue is Spanish-language, so season markers arrive localised:
  // "Scissor Seven Temporada 5" misses, "Scissor Seven Season 5" is #182445.
  const localised = plain
    .replace(/\btemporada\b/giu, "Season")
    .replace(/\bparte\b/giu, "Part");
  add(localised);

  // Romanisation sources do not agree on whether particles are joined. For
  // example AnimeAV1 uses "dewa" while AniList indexes the same title as
  // "de wa". AniList returns no result for the former full title.
  add(localised.replace(/\b(dewa|niwa|nowa|towa)\b/giu, (word) => `${word.slice(0, -2)} ${word.slice(-2)}`));

  // Format words the catalogue adds and AniList does not carry in the title:
  // "Tsurune Movie: Hajimari no Issha" misses even with the colon gone, while
  // "Tsurune Hajimari no Issha" is #125261.
  add(localised.replace(/\b(movie|film|pelicula|película|ova|ona|special)\b/giu, " "));

  const sections = String(raw).split(/\s*[:|]\s*/).map((part) => part.trim()).filter(Boolean);
  sections.forEach(add);

  const words = plain.trim().split(" ").filter(Boolean);
  // Long catalogue titles frequently carry a subtitle AniList does not search
  // well. Try progressively smaller, still-distinct prefixes. Three words is
  // enough to find the correct entry while the client performs a full-title
  // confidence check before accepting it.
  if (words.length > 6) add(words.slice(0, 6).join(" "));
  if (words.length > 5) add(words.slice(0, 5).join(" "));
  if (words.length > 4) add(words.slice(0, 4).join(" "));
  if (words.length > 3) add(words.slice(0, 3).join(" "));
  return variants.slice(0, 12);
}

async function handleAniListSearch(url, response) {
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) {
    sendJson(response, { ok: false, error: "Missing q parameter" }, 400);
    return;
  }
  const isAdult = url.searchParams.get("adult") === "1";
  const cacheKey = `${isAdult ? "adult" : "safe"}:${q.toLowerCase().replace(/\s+/g, " ")}`;
  const cached = anilistSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < ANILIST_SEARCH_CACHE_TTL_MS) {
    sendJson(response, {
      ok: true,
      media: cached.data,
      results: cached.results || (cached.data ? [cached.data] : []),
      cached: true,
      notFound: cached.data === null
    }, 200, ANILIST_SEARCH_CACHE_HEADERS);
    return;
  }
  try {
    const { best, results } = await anilistCoalesce(`search:${cacheKey}`, async () => {
      let list = [];
      // Only the first spelling costs a request in the common case: the loop
      // stops as soon as something comes back.
      for (const search of anilistSearchVariants(q)) {
        const payload = await fetchAniListJson(ANILIST_SEARCH_GQL, { search, isAdult }, 14000);
        list = payload?.data?.Page?.media || [];
        if (list.length) break;
      }
      const top = list[0] || null;
      anilistSearchCache.set(cacheKey, { data: top, results: list, ts: Date.now() });
      return { best: top, results: list };
    });
    sendJson(response, {
      ok: true,
      media: best,
      results,
      notFound: best === null
    }, 200, ANILIST_SEARCH_CACHE_HEADERS);
  } catch (err) {
    log("warn", "AniList search failed", { q, error: err.message });
    // AniList being rate-limited or down is NOT a fault of this server, and the
    // client already treats a missing lookup as "no metadata" and falls through
    // to Jikan. Returning 502 for it inflated the error rate for an outcome the
    // app handles normally, so answer 200 with an empty result instead. Genuine
    // server faults elsewhere still return 5xx.
    if (cached) {
      sendJson(response, {
        ok: true,
        media: cached.data,
        results: cached.results || (cached.data ? [cached.data] : []),
        stale: true,
        unavailable: true,
        error: err.message,
        retryAfterMs: Math.max(ANILIST_FAILURE_TTL_MS, Number(err.retryAfterMs || 0))
      }, 200, METADATA_STALE_CACHE_HEADERS);
      return;
    }
    sendJson(response, {
      ok: false,
      media: null,
      results: [],
      unavailable: true,
      error: err.message,
      retryAfterMs: Math.max(ANILIST_FAILURE_TTL_MS, Number(err.retryAfterMs || 0))
    }, 200, ANILIST_UNAVAILABLE_CACHE_HEADERS);
  }
}

// ΓöÇΓöÇ End AniList proxy ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

async function fetchAniListTrending() {
  const query = `
    query TrendingAnime($page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        media(type: ANIME, sort: TRENDING_DESC, isAdult: false) {
          id
          idMal
          title { romaji english native }
          coverImage { extraLarge large color }
          bannerImage
          description(asHtml: false)
          episodes
          genres
          averageScore
          status
          siteUrl
          nextAiringEpisode { episode airingAt }
        }
      }
    }
  `;

  const pages = await Promise.allSettled([1, 2, 3, 4].map(async (page) => {
    const response = await fetchWithRetry(ANILIST_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ query, variables: { page, perPage: 50 } })
    });
    if (!response.ok) throw new Error("AniList request failed");
    const payload = await response.json();
    return payload.data.Page.media.map(normalizeAniListShow);
  }));

  return pages
    .filter((page) => page.status === "fulfilled")
    .flatMap((page) => page.value);
}

async function fetchJikanPages(endpoint, source, pages) {
  const all = [];
  for (let page = 1; page <= pages; page += 1) {
    const separator = endpoint.includes("?") ? "&" : "?";
    const response = await fetchWithRetry(`${endpoint}${separator}page=${page}`);
    if (!response.ok) throw new Error(`${source} request failed`);
    const payload = await response.json();
    all.push(...payload.data.map((entry) => normalizeJikanShow(entry, source)));
    if (page < pages) await wait(450);
  }
  return all;
}

async function fetchWithRetry(url, options = {}, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, options, 12000);
      if (response.ok || ![408, 429, 500, 502, 503, 504].includes(response.status)) return response;
      lastError = new Error(`HTTP ${response.status}`);
      if (response.status === 429) {
        lastError = upstreamHttpError("Upstream", response, 30000);
        try { await response.body?.cancel?.(); } catch { /* already closed */ }
        throw lastError;
      }
      try { await response.body?.cancel?.(); } catch { /* already closed */ }
    } catch (error) {
      lastError = error;
      // Let the caller use its stale/fallback data until Retry-After has passed.
      if (error.retryAfterMs != null) throw error;
    }
    if (attempt + 1 < attempts) await wait(Math.min(12000, 650 * (2 ** attempt)));
  }
  throw lastError || new Error("Request failed");
}

async function fetchWithTimeout(url, options = {}, timeout = 12000) {
  const controller = new AbortController();
  const externalSignal = options.signal;
  const abortFromExternal = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) abortFromExternal();
  else externalSignal?.addEventListener?.("abort", abortFromExternal, { once: true });
  const timer = setTimeout(() => controller.abort(), timeout);
  const startedAt = API_PERF_DEBUG ? performance.now() : 0;
  const upstreamHost = API_PERF_DEBUG ? new URL(String(url), "http://local").hostname : "";
  try {
    const result = await fetch(url, { ...options, signal: controller.signal });
    if (API_PERF_DEBUG) console.debug(
      `[api-perf] upstream=${upstreamHost} status=${result.status} headersMs=${Math.round(performance.now() - startedAt)}`
    );
    return result;
  } catch (error) {
    if (API_PERF_DEBUG) console.debug(
      `[api-perf] upstream=${upstreamHost} error=${error.name || "Error"} headersMs=${Math.round(performance.now() - startedAt)}`
    );
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener?.("abort", abortFromExternal);
  }
}

function normalizeAniListShow(entry) {
  // The ~87 AniList-sourced catalogue rows (Bleach, Naruto, Hunter x Hunter,
  // Fullmetal Alchemist: Brotherhood, Re:Zero Break Time ...) shipped with NO
  // backdrop, no year, no duration and no format: the artwork map only ever covered
  // the scraped AnimeAV1 rows, and this function never emitted those fields at all.
  // They are now seeded into the same map under "anilist-<id>", so the merge is the
  // same one readScrapedRegularCatalogItems does.
  const artHit = readArtworkMap()?.[`anilist-${entry.id}`] || null;
  const artMeta = artHit?.meta || null;

  const airingDate = entry.nextAiringEpisode?.airingAt
    ? new Date(entry.nextAiringEpisode.airingAt * 1000)
    : null;
  const day = airingDate ? airingDate.toLocaleDateString([], { weekday: "short" }) : "TBA";
  const time = airingDate ? airingDate.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "TBA";
  const genre = pickGenre(entry.genres || []);
  const color = entry.coverImage?.color || "#8a5cff";
  // nextAiringEpisode.episode is the NEXT ep to air; latest aired = that minus 1
  const nextAiringEp = entry.nextAiringEpisode?.episode;
  const latestAiredEp = nextAiringEp && nextAiringEp > 1 ? nextAiringEp - 1 : null;

  return {
    id: `anilist-${entry.id}`,
    malId: entry.idMal,
    anilistId: entry.id,
    title: entry.title.english || entry.title.romaji || entry.title.native || "Untitled Anime",
    romajiTitle: entry.title.romaji || "",
    nativeTitle: entry.title.native || "",
    aliases: [entry.title.english, entry.title.romaji, entry.title.native].filter(Boolean),
    episode: latestAiredEp ?? (nextAiringEp === 1 ? "?" : nextAiringEp) ?? entry.episodes ?? "?",
    totalEpisodes: entry.episodes || null,
    latestAiredEp,
    status: entry.status || "",
    nextAiringEpisodeNumber: nextAiringEp || null,
    // Absolute instant (ms) the next episode airs ΓÇö timezone-independent.
    nextAiringAt: entry.nextAiringEpisode?.airingAt ? entry.nextAiringEpisode.airingAt * 1000 : null,
    genre,
    genres: entry.genres || [genre],
    day,
    time,
    colors: [color, "#111426"],
    score: entry.averageScore ?? artMeta?.score ?? null,
    source: "AniList",
    image: entry.coverImage?.extraLarge || entry.coverImage?.large || "",
    banner: entry.bannerImage || "",
    siteUrl: entry.siteUrl || "",
    description: cleanDescription(entry.description) || artMeta?.description || "",
    videoUrl: "",
    // The live entry wins wherever it has the field; the map fills the rest. Every
    // one of these was previously absent from this row shape entirely, which is why
    // these shows rendered as a bare title with only "Airing" under it.
    // year/duration/format/score/description all have explicit fallbacks in
    // mergeClientCatalogShow, so an empty here cannot clobber another source.
    year: entry.seasonYear || artMeta?.year || "",
    duration: entry.duration || artMeta?.duration || "",
    format: entry.format || artMeta?.format || "",
    // studios and countryOfOrigin do NOT have such fallbacks - they ride the plain
    // spread - so only emit them when there is something to say.
    ...(artMeta?.studio ? { studios: [artMeta.studio] } : {}),
    ...((entry.countryOfOrigin || artMeta?.country) ? { countryOfOrigin: entry.countryOfOrigin || artMeta.country } : {}),
    // Only ever ADD artwork keys, never empty ones. mergeShows() folds these rows
    // together with the scraped catalogue, and an empty `tmdbBackdrop` here
    // overwrote the backdrop a scraped row had already resolved. (normalize.js now
    // defends against that too, but emitting a meaningless empty is wrong anyway.)
    //
    // Set only when the build-time pass actually matched: a spin-off must NOT
    // inherit its parent series' TMDB id. Re:Zero Break Time is a 3-minute shorts
    // series, and borrowing the main series' entry is what filled its page with the
    // main series' episode titles, thumbnails and key art.
    ...(artHit?.tmdbId ? { tmdbId: artHit.tmdbId } : {}),
    ...(artHit?.tmdbBackdrop ? { tmdbBackdrop: artHit.tmdbBackdrop, _artworkPinned: true } : {}),
    ...(artHit?.tmdbPoster ? { tmdbPoster: artHit.tmdbPoster } : {})
  };
}

function normalizeJikanShow(entry, source) {
  const genres = (entry.genres || []).map((item) => item.name);
  const genre = pickGenre(genres);
  const broadcast = entry.broadcast || {};

  // Map Jikan status strings to the same uppercase values AniList uses
  const rawStatus = (entry.status || "").toLowerCase();
  const status = rawStatus.includes("airing") && !rawStatus.includes("finished") ? "RELEASING"
    : rawStatus.includes("finished") ? "FINISHED"
    : rawStatus.includes("not yet") ? "NOT_YET_RELEASED"
    : "";

  return {
    id: `jikan-${entry.mal_id}`,
    malId: entry.mal_id,
    title: entry.title_english || entry.title || "Untitled Anime",
    episode: entry.episodes || "?",
    totalEpisodes: entry.episodes || null,
    status,
    genre,
    genres,
    day: broadcast.day?.replace("s", "").slice(0, 3) || "TBA",
    time: broadcast.time || "TBA",
    colors: ["#00d2ff", "#111426"],
    score: entry.score ? Math.round(entry.score * 10) : null,
    source,
    image: entry.images?.webp?.large_image_url || entry.images?.jpg?.large_image_url || "",
    banner: "",
    siteUrl: entry.url || "",
    description: cleanDescription(entry.synopsis),
    videoUrl: ""
  };
}

function catalogMetadataRank(show = {}) {
  const source = String(show.source || "").toLowerCase();
  if (source.includes("anilist")) return 3;
  if (source.includes("jikan")) return 2;
  if (source.includes("animeav1")) return 1;
  return 0;
}

function mergeSourceLabels(...values) {
  const labels = [];
  const seen = new Set();
  values.forEach((value) => String(value || "").split("+").forEach((part) => {
    const label = part.trim();
    const key = label.toLowerCase();
    if (!label || seen.has(key)) return;
    seen.add(key);
    labels.push(label);
  }));
  return labels.join(" + ");
}

function mergeCatalogShow(current, show) {
  if (!current) return { ...show, source: mergeSourceLabels(show?.source) };
  if (!show) return current;
  const preferred = catalogMetadataRank(show) > catalogMetadataRank(current) ? show : current;
  const fallbackOwner = [show, current].find(hasVerifiedRegularSourceFallback) || null;
  const epA = Number(current.latestAiredEp || current.episode);
  const epB = Number(show.latestAiredEp || show.episode);
  const mergedEpisode = epA && epB ? Math.min(epA, epB) : (epA || epB || current.episode || show.episode);
  const animeAv1Page = [current, show].find((entry) =>
    String(entry?.source || "").toLowerCase().includes("animeav1") && entry?.siteUrl
  );

  return {
    ...current,
    ...show,
    id: current.id || show.id,
    anilistId: current.anilistId || show.anilistId,
    malId: current.malId || show.malId,
    title: preferred.title || current.title || show.title,
    romajiTitle: preferred.romajiTitle || current.romajiTitle || show.romajiTitle || "",
    nativeTitle: preferred.nativeTitle || current.nativeTitle || show.nativeTitle || "",
    aliases: preferred.aliases || current.aliases || show.aliases || [],
    status: preferred.status || current.status || show.status || "",
    format: preferred.format || current.format || show.format || "",
    duration: preferred.duration || current.duration || show.duration || "",
    year: preferred.year || current.year || show.year || "",
    score: preferred.score || current.score || show.score || null,
    genre: preferred.genre || current.genre || show.genre || "anime",
    genres: preferred.genres?.length ? preferred.genres : (current.genres || show.genres || []),
    day: preferred.day || current.day || show.day || "TBA",
    time: preferred.time || current.time || show.time || "TBA",
    episode: mergedEpisode,
    image: current.image || show.image,
    banner: preferred.banner || current.banner || show.banner || "",
    description: preferred.description || current.description || show.description || "",
    siteUrl: animeAv1Page?.siteUrl || show.siteUrl || current.siteUrl || "",
    fallbackProvider: fallbackOwner?.fallbackProvider || show.fallbackProvider || current.fallbackProvider || "",
    fallbackProviderKey: fallbackOwner?.fallbackProviderKey || show.fallbackProviderKey || current.fallbackProviderKey || "",
    fallbackProviderAnimeSlug: fallbackOwner?.fallbackProviderAnimeSlug || show.fallbackProviderAnimeSlug || current.fallbackProviderAnimeSlug || "",
    fallbackEpisodeMap: fallbackOwner?.fallbackEpisodeMap || show.fallbackEpisodeMap || current.fallbackEpisodeMap || null,
    fallbackEpisodeIds: fallbackOwner?.fallbackEpisodeIds || show.fallbackEpisodeIds || current.fallbackEpisodeIds || null,
    fallbackPlayableEpisodeCount: fallbackOwner?.fallbackPlayableEpisodeCount
      || show.fallbackPlayableEpisodeCount
      || current.fallbackPlayableEpisodeCount
      || 0,
    fallbackInventoryChecked: Boolean(fallbackOwner),
    fallbackInventoryCheckedAt: fallbackOwner?.fallbackInventoryCheckedAt
      || show.fallbackInventoryCheckedAt
      || current.fallbackInventoryCheckedAt
      || "",
    fallbackSiteUrl: fallbackOwner?.fallbackSiteUrl || show.fallbackSiteUrl || current.fallbackSiteUrl || "",
    sourceFallbackVerified: Boolean(fallbackOwner),
    hasLatinoDub: Boolean(show.hasLatinoDub || current.hasLatinoDub),
    latinoEpisodeCount: Math.max(
      Number(show.latinoEpisodeCount || 0),
      Number(current.latinoEpisodeCount || 0)
    ),
    source: mergeSourceLabels(current.source, show.source)
  };
}

// The AnimeAV1 slug is the only identity that is OURS: it is what the source
// serves episodes under, so a row that loses it stops being playable.
function animeAv1SlugOf(show) {
  const direct = String(show?.animeAv1Slug || show?._av1Slug || "").trim();
  if (direct) return direct;
  const match = /^animeav1-(.+)$/.exec(String(show?.id || ""));
  return match ? match[1] : "";
}

function catalogIdentitiesAreCompatible(left, right) {
  if (!left || !right) return true;
  if (left.anilistId && right.anilistId && String(left.anilistId) !== String(right.anilistId)) return false;
  if (left.malId && right.malId && String(left.malId) !== String(right.malId)) return false;
  // Two DIFFERENT AnimeAV1 entries are two different shows, whatever identity a
  // matcher proposed for them. artwork-map.json currently hands one AniList id
  // to two slugs in eight cases - "Nukitashi the Animation" and "Nukitashi the
  // Animation Specials" are both 174188 - and merging on that guess deleted the
  // base series from the catalogue outright, leaving only the specials
  // reachable. Six shows were unplayable this way.
  //
  // An id can be wrong; the slug cannot, because it is the key the source
  // itself serves under. So the slug wins.
  const leftSlug = animeAv1SlugOf(left);
  const rightSlug = animeAv1SlugOf(right);
  if (leftSlug && rightSlug && leftSlug !== rightSlug) return false;
  return true;
}

function mergeShows(items) {
  const byKey = new Map();
  const idMap = new Map(); // malId -> anilistId or vice versa

  // First pass: Link IDs
  items.forEach((show) => {
    if (show.malId && show.anilistId) {
      idMap.set(`mal-${show.malId}`, `anilist-${show.anilistId}`);
      idMap.set(`anilist-${show.anilistId}`, `mal-${show.malId}`);
    }
  });

  items.forEach((show) => {
    const malKey = show.malId ? `mal-${show.malId}` : null;
    const aniKey = show.anilistId ? `anilist-${show.anilistId}` : null;
    const titleKey = `title-${normalizeTitle(show.title)}`;

    // Find the best primary key for this show
    let key = malKey || aniKey || titleKey;
    if (malKey && idMap.has(malKey)) key = idMap.get(malKey);
    else if (aniKey && idMap.has(aniKey)) key = aniKey; // prefer anilist as master key

    const matches = new Set([key, malKey, aniKey, titleKey]
      .map((candidate) => byKey.get(candidate))
      .filter((candidate) => candidate && catalogIdentitiesAreCompatible(candidate, show)));
    let merged = null;
    matches.forEach((match) => { merged = mergeCatalogShow(merged, match); });
    merged = mergeCatalogShow(merged, show);

    // Replace every alias that pointed at an older object. Previously those stale
    // objects remained in Map.values(), so the same AniList identity was returned
    // twice after a Jikan row enriched it.
    if (matches.size) {
      byKey.forEach((value, alias) => {
        if (matches.has(value)) byKey.set(alias, merged);
      });
    }

    byKey.set(key, merged);
    if (malKey) byKey.set(malKey, merged);
    if (aniKey) byKey.set(aniKey, merged);
    if (titleKey) byKey.set(titleKey, merged);
  });

  const unique = new Map();
  [...new Set(byKey.values())].forEach((show) => {
    // Key on the AnimeAV1 slug FIRST where there is one. Keying on anilistId
    // re-collapsed exactly what the compatibility check above kept apart: two
    // slugs sharing one guessed id came back through here as a single row.
    // Rows that already merged carry one slug, so this never splits them.
    const slug = animeAv1SlugOf(show);
    const identity = slug
      ? `av1-${slug}`
      : show.anilistId
        ? `anilist-${show.anilistId}`
        : show.malId
          ? `mal-${show.malId}`
          : show.id
            ? `id-${show.id}`
            : `title-${normalizeTitle(show.title)}-${show.year || ""}-${show.format || ""}`;
    unique.set(identity, mergeCatalogShow(unique.get(identity), show));
  });
  return [...unique.values()];
}

function normalizeTitle(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(season|part|tv|ova|ona|the|a|an)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function pickGenre(genres = []) {
  const normalized = genres.map((genre) => String(genre).toLowerCase());
  if (normalized.includes("action")) return "action";
  if (normalized.includes("comedy")) return "comedy";
  if (normalized.includes("fantasy")) return "fantasy";
  if (normalized.includes("romance")) return "romance";
  if (normalized.includes("drama")) return "drama";
  return normalized[0] || "anime";
}

function cleanDescription(value) {
  if (!value) return "";
  return String(value)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?[^>]+(>|$)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 6000);
}

function cleanTranslationText(value) {
  return String(value || "")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, "\"")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 12000) {
        reject(new Error("Body too large"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function decodeUnderHentaiImage(value = "") {
  if (!value) return "";
  try {
    const parsed = new URL(decodeHtmlEntities(value), UNDERHENTAI_BASE);
    const pageSpeedMatch = parsed.pathname.match(/^(.*\/)x?([^/,]+\.(?:jpe?g|png|webp|avif)),[^/]*\.pagespeed\.[^/]+$/i);
    if (pageSpeedMatch) {
      parsed.pathname = `${pageSpeedMatch[1]}${pageSpeedMatch[2]}`;
    } else {
      const wasPageSpeed = /\.pagespeed\./i.test(parsed.pathname);
      const pathname = parsed.pathname.replace(/\.pagespeed\.[^/]+$/i, "");
      let filename = pathname.split("/").pop() || "";
      filename = filename.replace(/^\d+x\d+x/i, "");
      if (wasPageSpeed && /^x(?=\d)/i.test(filename)) filename = filename.slice(1);
      const slash = pathname.lastIndexOf("/");
      parsed.pathname = `${slash >= 0 ? pathname.slice(0, slash + 1) : "/"}${filename}`;
    }
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function isUnderHentaiTitleArtwork(value = "") {
  try {
    const parsed = new URL(decodeHtmlEntities(value), UNDERHENTAI_BASE);
    const pathname = parsed.pathname.toLowerCase();
    if (pathname.endsWith("/no_image_p.jpg")) return true;
    return parsed.hostname.toLowerCase() === "static.underhentai.net"
      && (pathname.startsWith("/assets/") || pathname.startsWith("/uploads/"))
      && /\.(?:avif|jpe?g|png|webp)$/.test(pathname)
      && !pathname.includes("/themes/");
  } catch {
    return false;
  }
}

function underHentaiAttribute(tag = "", name = "") {
  const match = String(tag).match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return decodeHtmlEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

function normalizeUnderHentaiSafetyText(value = "") {
  const confusables = {
    "а": "a", "е": "e", "і": "i", "ј": "j", "к": "k", "м": "m",
    "о": "o", "р": "p", "с": "c", "т": "t", "у": "y", "х": "x",
    "α": "a", "β": "b", "ε": "e", "η": "h", "ι": "i", "κ": "k",
    "μ": "m", "ν": "n", "ο": "o", "ρ": "p", "τ": "t", "χ": "x"
  };
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[аеіјкморстухαβεηικμνορτχ]/g, (character) => confusables[character] || character)
    .replace(/[_-]+/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// The adult catalog is served unfiltered by deliberate policy: the title-text
// screen this used to run was rejecting playable entries, so it was disabled
// upstream by returning early. That early return left the whole body dead,
// which is a real defect - it fails `no-unreachable`, and it leaves code that
// reads as if it still runs. The policy is unchanged; it is now simply stated
// directly instead of being expressed as an unreachable remainder.
//
// Every input answers true - undefined, {}, {safetyExcluded: true}, partial or
// complete metadata alike. Restoring a filter is a policy decision, not a
// tidy-up, so it does not belong in this cleanup.
function isSafeAdultMetadata() {
  return true;
}

function handleUnderHentaiReleases(url, response) {
  const requestedYear = url.searchParams.get("year");
  if (requestedYear && !/^\d{4}$/.test(requestedYear)) {
    sendJson(response, { error: "Invalid release year." }, 400);
    return;
  }
  try {
    const snapshot = require("./scraper/underhentai_releases.json");
    const years = Object.keys(snapshot.years).map(Number).sort((a, b) => b - a);
    const year = requestedYear ? Number(requestedYear) : Math.min(new Date().getUTCFullYear(), years[0]);
    if (!years.includes(year)) {
      sendJson(response, { error: "Release year not found.", years }, 404);
      return;
    }
    sendJson(response, { source: snapshot.source, generatedAt: snapshot.generatedAt, year, years, items: snapshot.years[year] }, 200, {
      "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400"
    });
  } catch {
    sendJson(response, { error: "Release calendar is temporarily unavailable." }, 503);
  }
}

const CURATED_UNDERHENTAI_PORTRAITS = Object.freeze({
  "nonohara-yuka-no-himitsu-no-haishin": {
    url: "https://img.hentaihaven.xxx/images/hh/y/c/s_Nonohara-Yuka-no-Himitsu-no-Haishin-Episode-2.jpg",
    source: "HentaiLA"
  },
  "shiawase-nara-niku-o-morou-the-animation": {
    url: "https://shikimori.one/system/animes/original/49580.jpg?1706499404",
    source: "Shikimori"
  },
  "ane-kyun-joshi-ga-ie-ni-kita": {
    url: "https://shikimori.one/system/animes/original/24967.jpg?1711940647",
    source: "Shikimori"
  },
  "otome-hime": {
    url: "https://shikimori.one/system/animes/original/27909.jpg?1711968089",
    source: "Shikimori"
  },
  "nee-summer": {
    url: "https://shikimori.one/system/animes/original/11321.jpg?1711965812",
    source: "Shikimori"
  },
  "boku-dake-no-hentai-kanojo-motto-the-animation": {
    url: "https://shikimori.one/system/animes/original/36109.jpg?1711944293",
    source: "Shikimori"
  }
});

const RETIRED_ADULT_ARTWORK_HOSTS = new Set([
  "veohentai.com",
  "www.veohentai.com"
]);

function isUsableAdultPortraitArtwork(value = "") {
  try {
    const parsed = new URL(String(value || "").trim());
    return parsed.protocol === "https:" && !RETIRED_ADULT_ARTWORK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function readAdultPortraitArtworkMap() {
  if (adultPortraitArtworkMap) return adultPortraitArtworkMap;
  try {
    let payload;
    try {
      payload = require("./scraper/adult_portrait_map.json");
    } catch {
      payload = JSON.parse(fs.readFileSync(ADULT_PORTRAIT_MAP_FILE, "utf8"));
    }
    const entries = payload?.items && typeof payload.items === "object"
      ? Object.entries(payload.items)
      : [];
    adultPortraitArtworkMap = new Map(entries.filter(([slug, artwork]) => (
      slug && isUsableAdultPortraitArtwork(artwork?.url)
    )));
  } catch {
    adultPortraitArtworkMap = new Map();
  }
  return adultPortraitArtworkMap;
}

function resolveUnderHentaiPortraitArtwork(item = {}) {
  const explicit = String(item.adultPortraitCover || "").trim();
  if (isUsableAdultPortraitArtwork(explicit)) {
    return { url: explicit, source: item.adultPortraitSource || "UnderHentai" };
  }
  const slug = String(item.slug || "").trim().toLowerCase();
  if (CURATED_UNDERHENTAI_PORTRAITS[slug]) return CURATED_UNDERHENTAI_PORTRAITS[slug];
  return slug ? readAdultPortraitArtworkMap().get(slug) || null : null;
}

function applyUnderHentaiPortraitArtwork(item = {}) {
  const artwork = resolveUnderHentaiPortraitArtwork(item);
  if (!artwork?.url) return item;
  return {
    ...item,
    adultPortraitCover: artwork.url,
    adultPortraitSource: artwork.source
  };
}

function underHentaiRecentEpisodes() {
  const bySlug = new Map();
  try {
    const { years, additions = [] } = require("./scraper/underhentai_releases.json");
    const now = Date.now();
    const calendar = Object.values(years).flat().filter(entry => entry.available);
    const recent = [...additions, ...calendar]
      .filter(entry => Date.parse(entry.date) <= now && entry.episode > 0)
      .sort((a, b) => b.date.localeCompare(a.date) || b.episode - a.episode);
    const seen = new Set();
    for (const { slug, episode, date } of recent) {
      const key = slug + ":" + episode;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!bySlug.has(slug)) bySlug.set(slug, []);
      bySlug.get(slug).push({ number: episode, publishedAt: date });
      if (seen.size >= 108) break;
    }
  } catch {
    // The main catalog is still useful if the calendar is temporarily missing.
  }
  return bySlug;
}

function readUnderHentaiCatalog() {
  try {
    let payload;
    try {
      payload = require("./scraper/underhentai_catalog.json");
    } catch {
      payload = JSON.parse(fs.readFileSync(UNDERHENTAI_CATALOG_FILE, "utf8"));
    }
    const storedItems = Array.isArray(payload.items) ? payload.items : [];
    const recent = underHentaiRecentEpisodes();
    const items = storedItems.filter(isSafeAdultMetadata).map(item => {
      const card = applyUnderHentaiPortraitArtwork(item);
      return recent.has(item.slug) ? { ...card, underReleases: recent.get(item.slug) } : card;
    });
    return {
      ...payload,
      excludedForSafety: Number(payload.excludedForSafety || 0) + (storedItems.length - items.length),
      incompleteMetadataCount: Number(payload.incompleteMetadataCount || 0),
      items
    };
  } catch {
    return { source: "UnderHentai", generatedAt: null, totalFound: 0, excludedForSafety: 0, items: [] };
  }
}

function readUnderHentaiDetails() {
  if (underHentaiDetailsSnapshot) return underHentaiDetailsSnapshot;
  try {
    let payload;
    try {
      payload = require("./scraper/underhentai_details.json");
    } catch {
      payload = JSON.parse(fs.readFileSync(UNDERHENTAI_DETAILS_FILE, "utf8"));
    }
    const items = Array.isArray(payload.items)
      ? payload.items.filter(isSafeAdultMetadata).map(applyUnderHentaiPortraitArtwork)
      : [];
    underHentaiDetailsSnapshot = {
      ...payload,
      items,
      bySlug: new Map(items.map((item) => [String(item.slug || "").toLowerCase(), item]))
    };
  } catch {
    underHentaiDetailsSnapshot = { source: "UnderHentai", generatedAt: null, items: [], bySlug: new Map() };
  }
  return underHentaiDetailsSnapshot;
}

function hasUnderHentaiDirectEmbed(sourceOption = {}) {
  return Array.isArray(sourceOption.embeds) && sourceOption.embeds.some(isSupportedUnderHentaiEmbed);
}

function chooseUnderHentaiDisplayImage(image = "", banner = "") {
  const primary = String(image || "").trim();
  const fallback = String(banner || "").trim();
  if (isUnderHentaiPlaceholderArtwork(primary)) {
    return isUnderHentaiPlaceholderArtwork(fallback) ? "" : fallback;
  }
  try {
    const parsed = new URL(primary);
    const unavailableUpload = parsed.hostname.toLowerCase() === "static.underhentai.net"
      && parsed.pathname.toLowerCase().startsWith("/uploads/");
    if (unavailableUpload && fallback && !isUnderHentaiPlaceholderArtwork(fallback)) return fallback;
  } catch { /* use the normal fallback below */ }
  if (isUnderHentaiPlaceholderArtwork(fallback)) return primary;
  return primary || fallback;
}

function isUnderHentaiPlaceholderArtwork(value = "") {
  try {
    const pathname = new URL(String(value || ""), UNDERHENTAI_BASE).pathname.toLowerCase();
    return pathname.endsWith("/no_image_p.jpg")
      || pathname.includes("/themes/")
      || pathname.includes("/logo");
  } catch {
    return !String(value || "").trim();
  }
}

function getUnderHentaiArtwork(item = {}, titleArtwork = "") {
  const screenshots = [
    ...(Array.isArray(item.screenshots) ? item.screenshots : []),
    ...(Array.isArray(item.episodes) ? item.episodes.flatMap((episode) => Array.isArray(episode?.screenshots) ? episode.screenshots : []) : [])
  ]
    .map((value) => decodeUnderHentaiImage(value))
    .filter((value, index, values) => value && values.indexOf(value) === index);
  const preferredBackground = [
    item.highQualityBackground,
    item.background,
    item.backdrop,
    item.banner
  ].map((value) => decodeUnderHentaiImage(value)).find((value) => value && !isUnderHentaiPlaceholderArtwork(value));
  const backgroundArtwork = preferredBackground
    || screenshots[0]
    || titleArtwork;
  return { screenshots, backgroundArtwork };
}

function isBlockedPlaybackUrl(value = "") {
  try {
    return BLOCKED_PLAYBACK_HOSTS.has(new URL(value).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function cleanTitleForMatching(title) {
  if (!title) return "";
  return String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

function findTitleMatch(underHentaiItem, collection) {
  const uTitle = cleanTitleForMatching(underHentaiItem.title);
  const uOfficial = cleanTitleForMatching(underHentaiItem.officialTitle);
  if (!uTitle && !uOfficial) return null;

  return collection.find(item => {
    const oTitle = cleanTitleForMatching(item.title);
    const oOfficial = cleanTitleForMatching(item.officialTitle);

    if (uTitle && (uTitle === oTitle || uTitle === oOfficial)) return true;
    if (uOfficial && (uOfficial === oTitle || uOfficial === oOfficial)) return true;
    return false;
  });
}

function prepareUnderHentaiSnapshotItem(item = {}) {
  const episodes = (item.episodes || []).map(cleanSnapshotEpisode);
  item = { ...item, episodes, screenshots: episodes.flatMap(episode => episode.screenshots) };
  const slug = String(item.slug || "").toLowerCase();
  const mainWallpaper = decodeUnderHentaiImage(item.mainWallpaper || item.image || item.poster || item.cover || "");
  const legacyBanner = decodeUnderHentaiImage(item.banner || "");
  const displayImage = chooseUnderHentaiDisplayImage(mainWallpaper, legacyBanner);
  const { screenshots, backgroundArtwork } = getUnderHentaiArtwork(item, displayImage || legacyBanner);
  const titleArtwork = displayImage || screenshots[0] || backgroundArtwork || legacyBanner;

  return {
    ...item,
    image: titleArtwork,
    mainWallpaper: titleArtwork,
    banner: backgroundArtwork,
    poster: titleArtwork,
    cover: titleArtwork,
    thumbnail: titleArtwork,
    coverImage: titleArtwork,
    backdrop: backgroundArtwork,
    highQualityBackground: backgroundArtwork,
    adultBackground: backgroundArtwork,
    underHentaiBackdrop: backgroundArtwork,
    screenshots,
    images: {
      poster: titleArtwork,
      cover: titleArtwork,
      thumbnail: titleArtwork,
      banner: backgroundArtwork,
      backdrop: backgroundArtwork
    },
    episodes: (Array.isArray(item.episodes) ? item.episodes : []).map((episode, episodeIndex) => {
      const epNum = Number(episode.number || episode.episode);

      const underHentaiOptions = (Array.isArray(episode.sourceOptions) ? episode.sourceOptions : [])
        .filter(hasUnderHentaiDirectEmbed)
        .map((sourceOption, releaseIndex) => ({
          id: `underhentai-e${epNum}-r${episodeIndex + 1}-v${releaseIndex + 1}`,
          label: sourceOption.label || `Stream ${releaseIndex + 1}`,
          type: "resolver",
          streamResolver: {
            type: "underhentai",
            endpoint: `/api/adult/underhentai/stream?slug=${encodeURIComponent(slug)}&episode=${encodeURIComponent(epNum)}&release=${encodeURIComponent(sourceOption.releaseIndex ?? releaseIndex)}${sourceOption.watchUrl ? `&watch=${encodeURIComponent(sourceOption.watchUrl)}` : ""}`
          },
          variant: sourceOption.variant || "",
          format: sourceOption.format || "",
          size: sourceOption.size || "",
          subtitles: sourceOption.subtitles || "",
          audio: sourceOption.audio || ""
        }));

      const mergedOptions = underHentaiOptions;
      const epImage = decodeUnderHentaiImage(episode.image || "");
      const epThumbnail = decodeUnderHentaiImage(episode.thumbnail || episode.image || "");

      return {
        ...episode,
        image: epImage,
        thumbnail: epThumbnail,
        banner: epImage || epThumbnail || titleArtwork,
        sourceOptions: mergedOptions,
        locked: !mergedOptions.length
      };
    })
  };
}

function parseUnderHentaiListing(html = "", page = 1) {
  const items = [];
  const articlePattern = /<article\b[^>]*>([\s\S]*?)<\/article>/gi;
  for (const match of String(html).matchAll(articlePattern)) {
    const block = match[1];
    const heading = block.match(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/i);
    const linkTag = block.match(/<a\b[^>]*href\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*>[\s\S]*?<h[23]\b/i)?.[0]
      || block.match(/<h[23]\b[^>]*>[\s\S]*?<a\b[^>]*>/i)?.[0]
      || block.match(/<a\b[^>]*href\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*>/i)?.[0]
      || "";
    const href = underHentaiAttribute(linkTag, "href");
    const title = stripHtml(heading?.[1] || "");
    const image = [...block.matchAll(/<img\b[^>]*>/gi)]
      .map((imageMatch) => underHentaiAttribute(imageMatch[0], "src") || underHentaiAttribute(imageMatch[0], "data-src"))
      .find(isUnderHentaiTitleArtwork) || "";
    if (!title || !href) continue;
    try {
      const itemUrl = new URL(href, UNDERHENTAI_BASE);
      if (!["underhentai.net", "www.underhentai.net"].includes(itemUrl.hostname.toLowerCase())) continue;
      const slug = itemUrl.pathname.split("/").filter(Boolean).pop() || "";
      if (slug && !["page", "watch", "out", "genre", "brand"].includes(slug)) {
        items.push({ slug, title, url: itemUrl.toString(), image, banner: image, page, genres: [], episodeCount: 0 });
      }
    } catch { /* malformed listing link */ }
  }
  const seen = new Set();
  return items.filter((item) => isSafeAdultMetadata(item) && !seen.has(item.slug) && seen.add(item.slug));
}

async function loadLiveUnderHentaiCatalog(page = 1, query = "", { force = false } = {}) {
  const safePage = Math.max(1, Math.min(60, Number(page) || 1));
  const cacheKey = `${safePage}:${normalizeUnderHentaiSafetyText(query)}`;
  const cached = underHentaiLiveCatalogCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.ts < UNDERHENTAI_CACHE_TTL_MS) return cached.items;

  const listingUrl = new URL(safePage > 1 ? `/page/${safePage}/` : "/", UNDERHENTAI_BASE);
  if (query) listingUrl.searchParams.set("s", query);
  const listingResponse = await fetchWithRetry(listingUrl.toString(), { headers: UNDERHENTAI_HEADERS }, 2);
  if (!listingResponse.ok) throw new Error(`Catalog page returned HTTP ${listingResponse.status}`);
  const listed = parseUnderHentaiListing(await listingResponse.text(), safePage);
  const detailed = (await Promise.all(listed.map(async (listedItem, sourceOrder) => {
    try {
      const detailResponse = await fetchWithRetry(listedItem.url, { headers: UNDERHENTAI_HEADERS }, 1);
      if (!detailResponse.ok) return null;
      const item = parseUnderHentaiTitlePage(await detailResponse.text(), listedItem.url);
      if (!item) return null;
      item.sourceOrder = sourceOrder;
      underHentaiDetailCache.set(item.slug, { data: item, ts: Date.now() });
      return item;
    } catch {
      return null;
    }
  }))).filter(Boolean);
  underHentaiLiveCatalogCache.set(cacheKey, { items: detailed, ts: Date.now() });
  return detailed;
}

async function handleUnderHentaiCatalog(url, response) {
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const query = String(url.searchParams.get("q") || "").trim();
  const refresh = url.searchParams.get("refresh") === "1";

  const snapshot = readUnderHentaiCatalog();
  let items = [];

  let liveItems = [];
  if (UNDERHENTAI_LIVE_CATALOG_ENABLED) {
    try {
      liveItems = await loadLiveUnderHentaiCatalog(page, query, { force: refresh });
    } catch (error) {
      log("warn", "Live UnderHentai catalog refresh failed", { error: error.message });
    }
  }
  // Only use the configured catalog. Retired snapshots are excluded from the
  // production bundle and must not silently expand localhost's title list.
  const seen = new Set();
  items = [...liveItems, ...snapshot.items]
    .filter((item) => item.slug && !seen.has(item.slug) && seen.add(item.slug))
    .map(applyUnderHentaiPortraitArtwork);

  const normalizedQuery = query.toLowerCase();
  const filtered = normalizedQuery
    ? items.filter((item) => `${item.title} ${item.officialTitle || ""} ${(item.genres || []).join(" ")}`.toLowerCase().includes(normalizedQuery))
    : items;

  const processed = filtered.map(item => {
    const mainWallpaper = decodeUnderHentaiImage(item.mainWallpaper || item.image || item.poster || item.cover || "");
    const legacyBanner = decodeUnderHentaiImage(item.banner || "");
    const displayImage = chooseUnderHentaiDisplayImage(mainWallpaper, legacyBanner);
    const { screenshots, backgroundArtwork } = getUnderHentaiArtwork(item, displayImage || legacyBanner);
    const titleArtwork = displayImage || screenshots[0] || backgroundArtwork || legacyBanner;
    return {
      ...item,
      image: titleArtwork,
      mainWallpaper: titleArtwork,
      banner: backgroundArtwork,
      poster: titleArtwork,
      cover: titleArtwork,
      thumbnail: titleArtwork,
      coverImage: titleArtwork,
      backdrop: backgroundArtwork,
      highQualityBackground: backgroundArtwork,
      adultBackground: backgroundArtwork,
      underHentaiBackdrop: backgroundArtwork,
      screenshots,
      images: {
        poster: titleArtwork,
        cover: titleArtwork,
        thumbnail: titleArtwork,
        banner: backgroundArtwork,
        backdrop: backgroundArtwork
      }
    };
  });

  sendJson(response, {
    ok: true,
    source: "UnderHentai",
    adultOnly: true,
    generatedAt: snapshot.generatedAt,
    liveUpdatedAt: liveItems.length ? new Date().toISOString() : null,
    refreshed: refresh,
    count: filtered.length,
    totalFound: filtered.length,
    excludedForSafety: snapshot.excludedForSafety || 0,
    incompleteMetadataCount: snapshot.incompleteMetadataCount || 0,
    items: processed
  }, 200, {
    "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
    "Vercel-CDN-Cache-Control": "public, s-maxage=300, stale-while-revalidate=600"
  });
}

function readXmlValue(block = "", tag = "") {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const value = String(block).match(new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "i"))?.[1] || "";
  return decodeHtmlEntities(value.replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, "").trim());
}

function hentaiOceanSeriesParts(slug = "", title = "") {
  const slugMatch = String(slug).match(/^(.*)-(\d+)$/);
  const titleMatch = String(title).trim().match(/^(.*\S)\s+(\d+)$/);
  if (slugMatch && titleMatch && Number(slugMatch[2]) === Number(titleMatch[2])) {
    return {
      slug: slugMatch[1],
      title: titleMatch[1].trim(),
      episode: Math.max(1, Number(slugMatch[2]) || 1)
    };
  }
  return { slug: String(slug), title: String(title).trim(), episode: 1 };
}

function parseHentaiOceanRss(xml = "") {
  const groups = new Map();
  for (const match of String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = match[1];
    const episodeSlug = readXmlValue(block, "guid");
    const episodeTitle = readXmlValue(block, "title");
    const link = readXmlValue(block, "link");
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(episodeSlug) || !episodeTitle) continue;
    const parts = hentaiOceanSeriesParts(episodeSlug, episodeTitle);
    const thumbnail = decodeHtmlEntities(
      block.match(/<media:thumbnail\b[^>]*\burl\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i)?.slice(1).find(Boolean) || ""
    );
    const pubDate = readXmlValue(block, "pubDate");
    const publishedMs = Date.parse(pubDate) || 0;
    const episode = {
      slug: episodeSlug,
      number: parts.episode,
      title: `Episode ${parts.episode}`,
      sourceTitle: episodeTitle,
      image: thumbnail,
      thumbnail,
      banner: `${HENTAIOCEAN_BASE}/thumbnail/${encodeURIComponent(episodeSlug)}.webp`,
      storyboard: `${HENTAIOCEAN_BASE}/storyboard/${encodeURIComponent(episodeSlug)}.webp`,
      pubDate,
      publishedMs,
      url: link || `${HENTAIOCEAN_BASE}/watch/${encodeURIComponent(episodeSlug)}`,
      embedUrl: `${HENTAIOCEAN_BASE}/embed/${encodeURIComponent(episodeSlug)}?la=1`
    };
    if (!groups.has(parts.slug)) groups.set(parts.slug, { slug: parts.slug, title: parts.title, episodes: [] });
    groups.get(parts.slug).episodes.push(episode);
  }

  return [...groups.values()].map((group) => {
    group.episodes.sort((a, b) => a.number - b.number || a.publishedMs - b.publishedMs);
    const latest = group.episodes.reduce((best, episode) => episode.publishedMs >= best.publishedMs ? episode : best, group.episodes[0]);
    const item = {
      slug: group.slug,
      title: group.title,
      image: latest.image,
      mainWallpaper: latest.image,
      banner: latest.banner,
      backdrop: latest.banner,
      highQualityBackground: latest.banner,
      description: "",
      url: `${HENTAIOCEAN_BASE}/watch/${encodeURIComponent(latest.slug)}`,
      pubDate: latest.pubDate,
      publishedMs: latest.publishedMs,
      aired: latest.pubDate,
      episodeCount: group.episodes.length,
      genres: ["Hentai"],
      source: "Hentai Ocean",
      adultSource: "Hentai Ocean",
      episodes: group.episodes
    };
    return isSafeAdultMetadata(item) ? item : null;
  }).filter(Boolean).sort((a, b) => b.publishedMs - a.publishedMs);
}

async function getHentaiOceanCatalog({ force = false } = {}) {
  if (!force && hentaiOceanCatalogCache && Date.now() - hentaiOceanCatalogCacheAt < HENTAIOCEAN_CACHE_TTL_MS) {
    return hentaiOceanCatalogCache;
  }
  const upstream = await fetchWithRetry(`${HENTAIOCEAN_BASE}/rss.xml`, {
    headers: {
      "User-Agent": UNDERHENTAI_HEADERS["User-Agent"],
      Accept: "application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8"
    }
  }, 2);
  if (!upstream.ok) throw new Error(`Hentai Ocean RSS returned HTTP ${upstream.status}`);
  const items = parseHentaiOceanRss(await upstream.text());
  if (!items.length) throw new Error("Hentai Ocean RSS did not contain any usable titles");
  hentaiOceanCatalogCache = items;
  hentaiOceanCatalogCacheAt = Date.now();
  return items;
}

function publicHentaiOceanItem(item = {}, sourceOrder = 0) {
  const image = String(item.image || "").trim();
  const banner = String(item.banner || "").trim();
  return {
    ...item,
    sourceOrder,
    poster: image,
    cover: image,
    thumbnail: image,
    coverImage: image,
    mainWallpaper: image,
    backdrop: banner,
    highQualityBackground: banner,
    adultBackground: banner,
    hentaiOceanImage: image,
    hentaiOceanBackdrop: banner,
    images: { poster: image, cover: image, thumbnail: image, banner, backdrop: banner },
    isAdult: true,
    adult: true,
    adultSource: "Hentai Ocean",
    source: "Hentai Ocean"
  };
}

async function handleHentaiOceanCatalog(url, response) {
  const query = normalizeUnderHentaiSafetyText(url.searchParams.get("q") || "");
  const refresh = url.searchParams.get("refresh") === "1";
  try {
    const catalog = await getHentaiOceanCatalog({ force: refresh });
    const filtered = query
      ? catalog.filter((item) => normalizeUnderHentaiSafetyText(`${item.title} ${(item.genres || []).join(" ")}`).includes(query))
      : catalog;
    sendJson(response, {
      ok: true,
      source: "Hentai Ocean",
      adultOnly: true,
      refreshed: refresh,
      count: filtered.length,
      episodeCount: filtered.reduce((sum, item) => sum + Number(item.episodeCount || 0), 0),
      items: filtered.map(publicHentaiOceanItem)
    }, 200, { "Cache-Control": "public, max-age=1800, stale-while-revalidate=21600" });
  } catch (error) {
    sendJson(response, { ok: false, error: error.message || "Hentai Ocean catalog is unavailable." }, 502);
  }
}

async function getHentaiOceanEpisodeMetadata(episodeSlug = "") {
  const cached = hentaiOceanDetailCache.get(episodeSlug);
  if (cached && Date.now() - cached.ts < HENTAIOCEAN_CACHE_TTL_MS) return cached.data;
  const endpoint = new URL("/api", HENTAIOCEAN_BASE);
  endpoint.searchParams.set("action", "hentai");
  endpoint.searchParams.set("slug", episodeSlug);
  const upstream = await fetchWithRetry(endpoint.toString(), {
    headers: { "User-Agent": UNDERHENTAI_HEADERS["User-Agent"], Accept: "application/json" }
  }, 2);
  if (!upstream.ok) throw new Error(`Hentai Ocean metadata returned HTTP ${upstream.status}`);
  const payload = await upstream.json();
  const info = Array.isArray(payload?.info) ? payload.info[0] : payload?.info;
  const data = {
    info: info || {},
    genres: (Array.isArray(payload?.genres) ? payload.genres : []).map((entry) => String(entry?.genre || entry || "").trim()).filter(Boolean),
    mirrors: (Array.isArray(payload?.mirrors) ? payload.mirrors : [])
      .map((entry) => String(entry?.mirrorurl || entry?.url || entry || "").trim())
      .filter(Boolean)
  };
  hentaiOceanDetailCache.set(episodeSlug, { data, ts: Date.now() });
  return data;
}

async function handleHentaiOceanDetails(url, response) {
  const slug = String(url.searchParams.get("slug") || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(slug)) {
    sendJson(response, { ok: false, error: "Missing or invalid Hentai Ocean title id." }, 400);
    return;
  }
  try {
    const catalog = await getHentaiOceanCatalog();
    const catalogItem = catalog.find((item) => item.slug === slug);
    if (!catalogItem) {
      sendJson(response, { ok: false, error: "Hentai Ocean title was not found." }, 404);
      return;
    }
    const newestEpisode = [...catalogItem.episodes].sort((a, b) => b.publishedMs - a.publishedMs)[0];
    const metadata = await getHentaiOceanEpisodeMetadata(newestEpisode.slug).catch(() => ({ info: {}, genres: [] }));
    const coverName = String(metadata.info?.coverimg || "").trim();
    const image = coverName ? `${HENTAIOCEAN_BASE}/assets/cover/${encodeURIComponent(coverName)}` : catalogItem.image;
    const banner = newestEpisode.banner || catalogItem.banner;
    const episodes = catalogItem.episodes.map((episode) => {
      const episodeBanner = episode.banner || banner;
      const screenshots = [...new Set([
        episode.storyboard || `${HENTAIOCEAN_BASE}/storyboard/${encodeURIComponent(episode.slug)}.webp`,
        episodeBanner
      ].filter(Boolean))];
      return {
        ...episode,
        episode: episode.number,
        season: 1,
        image: episode.image || image,
        thumbnail: episode.image || image,
        banner: episodeBanner,
        backdrop: episodeBanner,
        adultBackground: episodeBanner,
        screenshots,
        server: "Hentai Ocean",
        locked: false,
        sourceOptions: [{
          id: `hentaiocean-${episode.slug}`,
          label: "Hentai Ocean",
          provider: "Hentai Ocean",
          type: "resolver",
          streamResolver: {
            type: "hentaiocean",
            endpoint: `/api/adult/hentaiocean/stream?episode=${encodeURIComponent(episode.slug)}`
          },
          siteUrl: episode.url,
          sourceRank: 90
        }]
      };
    });
    const released = String(metadata.info?.releasedate || "");
    const item = publicHentaiOceanItem({
      ...catalogItem,
      image,
      mainWallpaper: image,
      banner,
      backdrop: banner,
      highQualityBackground: banner,
      description: cleanDescription(metadata.info?.description || ""),
      genres: metadata.genres.length ? metadata.genres : catalogItem.genres,
      aired: released || catalogItem.aired,
      year: released.slice(0, 4),
      episodeCount: episodes.length,
      totalEpisodes: episodes.length,
      episodes,
      seasons: [{
        season: 1,
        title: "Season 1",
        sourceTitle: catalogItem.title,
        image,
        banner,
        highQualityBackground: banner,
        adultBackground: banner,
        playable: true,
        episodes
      }]
    });
    sendJson(response, { ok: true, source: "Hentai Ocean", adultOnly: true, item });
  } catch (error) {
    sendJson(response, { ok: false, error: error.message || "Hentai Ocean title metadata is unavailable." }, 502);
  }
}

function hentaiOceanDirectCandidates(mirrors = [], episodeSlug = "") {
  const candidates = [];
  const seen = new Set();
  for (const value of mirrors) {
    try {
      const mirror = new URL(String(value?.mirrorurl || value?.url || value || ""));
      const host = mirror.hostname.toLowerCase();
      if (!["w1.hentaiocean.com", "w2.hentaiocean.com"].includes(host) || mirror.pathname !== "/play") continue;
      const videoName = String(mirror.searchParams.get("vid") || "").trim();
      if (!videoName || videoName.length > 512 || !/\.mp4$/i.test(videoName)) continue;
      const encodedName = encodeURIComponent(videoName);
      const definitions = [
        { suffix: `/video/${encodedName}`, codec: "av01", label: "Hentai Ocean AV1", rank: 90 },
        { suffix: `/video/h264/${encodedName}`, codec: "avc1", label: "Hentai Ocean H.264", rank: 91 }
      ];
      for (const definition of definitions) {
        const mediaUrl = `https://${host}${definition.suffix}`;
        if (seen.has(mediaUrl)) continue;
        seen.add(mediaUrl);
        candidates.push({
          id: `hentaiocean-${definition.codec}-${host.split(".")[0]}-${episodeSlug || candidates.length + 1}`,
          label: definition.label,
          provider: "Hentai Ocean",
          type: "direct",
          videoUrl: mediaUrl,
          downloadUrl: mediaUrl,
          mimeType: "video/mp4",
          container: "mp4",
          codec: definition.codec,
          sourceRank: definition.rank,
          refererHost: "hentaiocean.com"
        });
      }
    } catch {
      // Ignore third-party and malformed mirrors. The sandboxed embed remains
      // available below if Hentai Ocean changes its direct-media contract.
    }
  }
  return candidates;
}

function parseHentaiOceanEmbedData(html = "") {
  const source = String(html || "");
  const assignment = /\b(?:var|let|const)\s+jsondata\s*=\s*/i.exec(source);
  if (!assignment) return null;
  const start = source.indexOf("{", assignment.index + assignment[0].length);
  if (start < 0) return null;
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "{") depth += 1;
    if (character !== "}") continue;
    depth -= 1;
    if (depth !== 0) continue;
    try {
      return JSON.parse(source.slice(start, index + 1));
    } catch {
      return null;
    }
  }
  return null;
}

async function handleHentaiOceanStream(url, response) {
  const episodeSlug = String(url.searchParams.get("episode") || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(episodeSlug)) {
    sendJson(response, { ok: false, error: "Missing or invalid Hentai Ocean episode id." }, 400);
    return;
  }

  const cached = hentaiOceanStreamCache.get(episodeSlug);
  if (cached && Date.now() - cached.ts < 1000 * 60 * 20) {
    sendJson(response, { ...cached.data, cached: true });
    return;
  }

  const fallbackEmbedUrl = `${HENTAIOCEAN_BASE}/embed/${encodeURIComponent(episodeSlug)}?la=1`;
  try {
    const metadata = await getHentaiOceanEpisodeMetadata(episodeSlug);
    let mirrors = metadata.mirrors || [];
    if (!mirrors.length) {
      const embedResponse = await fetchWithRetry(fallbackEmbedUrl, {
        headers: {
          "User-Agent": UNDERHENTAI_HEADERS["User-Agent"],
          Accept: UNDERHENTAI_HEADERS.Accept,
          Referer: HENTAIOCEAN_BASE
        }
      }, 2);
      if (embedResponse.ok) {
        const embedData = parseHentaiOceanEmbedData(await embedResponse.text());
        mirrors = (Array.isArray(embedData?.mirrors) ? embedData.mirrors : [])
          .map((entry) => String(entry?.mirrorurl || entry?.url || entry || "").trim())
          .filter(Boolean);
      }
    }
    const directCandidates = hentaiOceanDirectCandidates(mirrors, episodeSlug);
    const checks = await Promise.all(directCandidates.map(async (candidate) => ({
      candidate,
      playable: await verifyAdultMediaUrl(candidate.videoUrl, "hentaiocean.com", 1, fallbackEmbedUrl)
    })));
    const sourceOptions = checks
      .filter((entry) => entry.playable)
      .map(({ candidate }) => ({
        ...candidate,
        videoUrl: sourceProxyPath(candidate.videoUrl, candidate.refererHost),
        downloadUrl: sourceProxyPath(candidate.downloadUrl, candidate.refererHost)
      }));

    if (sourceOptions.length) {
      const bestSource = sourceOptions[0];
      const payload = {
        ok: true,
        source: "Hentai Ocean",
        adultOnly: true,
        nativePlayer: true,
        videoUrl: bestSource.videoUrl,
        sourceOptions
      };
      hentaiOceanStreamCache.set(episodeSlug, { data: payload, ts: Date.now() });
      sendJson(response, payload);
      return;
    }
  } catch (error) {
    log("warn", "Hentai Ocean direct resolution failed", { episodeSlug, error: error.message });
  }

  const iframeFallback = {
    id: `hentaiocean-embed-${episodeSlug}`,
    label: "Hentai Ocean fallback",
    provider: "Hentai Ocean",
    type: "iframe",
    externalUrl: fallbackEmbedUrl,
    externalType: "iframe",
    sourceRank: 99
  };
  const payload = {
    ok: true,
    source: "Hentai Ocean",
    adultOnly: true,
    nativePlayer: false,
    videoUrl: "",
    externalUrl: fallbackEmbedUrl,
    externalType: "iframe",
    sourceOptions: [iframeFallback]
  };
  hentaiOceanStreamCache.set(episodeSlug, { data: payload, ts: Date.now() });
  sendJson(response, payload);
}

function normalizeAdultSourceTitle(value = "") {
  return normalizeUnderHentaiSafetyText(value)
    .replace(/\b(?:the )?animation\b/g, " ")
    .replace(/\b(?:ova|ona)\b/g, " ")
    .replace(/\bepisode\s*\d+\b/g, " ")
    .replace(/\s+\d+$/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseHanimeArtwork(html = "", expectedTitle = "") {
  const jsonLdText = [...String(html).matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1].trim())
    .find(Boolean) || "";
  let jsonLd = {};
  try { jsonLd = JSON.parse(decodeHtmlEntities(jsonLdText)); } catch { /* optional metadata */ }
  const canonicalTitle = String(jsonLd?.name || "").trim();
  const expected = normalizeAdultSourceTitle(expectedTitle);
  const actual = normalizeAdultSourceTitle(canonicalTitle);
  if (!expected || !actual || expected !== actual) return null;
  const cover = decodeHtmlEntities(
    String(html).match(/<meta\b[^>]*(?:property|name)=["']og:image["'][^>]*content=["']([^"']+)/i)?.[1] || ""
  );
  const encodedPoster = String(html).match(/poster_url(?:&quot;|\")?\s*(?::|&colon;)\s*(?:\[0,)?(?:&quot;|\")([^"<&]+)/i)?.[1]
    || String(html).match(/poster_url\\?"\s*:\s*\\?"([^"\\]+)/i)?.[1]
    || "";
  const poster = decodeHtmlEntities(encodedPoster.replace(/\\\//g, "/"));
  if (!cover && !poster) return null;
  return {
    title: canonicalTitle.replace(/\s+\d+$/, "").trim(),
    description: cleanDescription(jsonLd?.description || ""),
    cover,
    backdrop: poster,
    source: "Hanime"
  };
}

async function findHanimeArtwork(title = "", sourceSlug = "") {
  const cacheKey = `${normalizeAdultSourceTitle(title)}:${String(sourceSlug).toLowerCase()}`;
  const cached = hanimeArtworkCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < HANIME_ARTWORK_CACHE_TTL_MS) return cached.data;
  const titleSlug = String(title).toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const cleanSourceSlug = String(sourceSlug).toLowerCase()
    .replace(/^adult-(?:underhentai|hentaiocean)-/, "")
    .replace(/^-+|-+$/g, "");
  const candidates = [...new Set([
    cleanSourceSlug,
    cleanSourceSlug && !/-\d+$/.test(cleanSourceSlug) ? `${cleanSourceSlug}-1` : "",
    titleSlug,
    titleSlug && !/-\d+$/.test(titleSlug) ? `${titleSlug}-1` : ""
  ].filter((value) => /^[a-z0-9][a-z0-9-]*$/.test(value)))].slice(0, 4);
  let artwork = null;
  for (const slug of candidates) {
    try {
      const upstream = await fetchWithRetry(`${HANIME_BASE}/videos/hentai/${encodeURIComponent(slug)}`, {
        headers: {
          "User-Agent": UNDERHENTAI_HEADERS["User-Agent"],
          Accept: "text/html,application/xhtml+xml"
        }
      }, 1);
      if (!upstream.ok) continue;
      artwork = parseHanimeArtwork(await upstream.text(), title);
      if (artwork) break;
    } catch { /* try the next exact slug candidate */ }
  }
  hanimeArtworkCache.set(cacheKey, { data: artwork, ts: Date.now() });
  return artwork;
}

async function handleHanimeArtwork(url, response) {
  const title = String(url.searchParams.get("title") || "").trim().slice(0, 180);
  const slug = String(url.searchParams.get("slug") || "").trim().slice(0, 220);
  if (!title) {
    sendJson(response, { ok: false, error: "Missing adult title." }, 400);
    return;
  }
  // This provider's matcher needs a romanized title. Other artwork providers can
  // still match a native-script title without guessing from the URL slug.
  if (!normalizeAdultSourceTitle(title)) {
    sendJson(response, { ok: true, source: "Hanime", adultOnly: true, artwork: null });
    return;
  }
  try {
    const artwork = await findHanimeArtwork(title, slug);
    sendJson(response, { ok: true, source: "Hanime", adultOnly: true, artwork });
  } catch (error) {
    sendJson(response, { ok: false, error: error.message || "Hanime artwork is unavailable." }, 502);
  }
}

function readVeoHentaiDetails() {
  if (veoHentaiDetailsSnapshot) return veoHentaiDetailsSnapshot;
  try {
    let payload;
    try {
      payload = require("./scraper/veohentai_details.json");
    } catch {
      payload = JSON.parse(fs.readFileSync(VEOHENTAI_DETAILS_FILE, "utf8"));
    }
    const items = Array.isArray(payload.items) ? payload.items.filter(isSafeAdultMetadata) : [];
    veoHentaiDetailsSnapshot = {
      ...payload,
      items,
      bySlug: new Map(items.map((item) => [String(item.slug || "").toLowerCase(), item]))
    };
  } catch {
    veoHentaiDetailsSnapshot = { source: "VeoHentai", generatedAt: null, items: [], bySlug: new Map() };
  }
  return veoHentaiDetailsSnapshot;
}

async function handleVeoHentai(url, response) {
  try {
    const provider = require("./lib/veohentai.cjs");
    if (url.pathname.endsWith("/rankings")) {
      const rows = await provider.rankings();
      sendJson(response, { ok: true, adultOnly: true, ...rows }, 200, {
        "Cache-Control": "public, max-age=300, stale-while-revalidate=900"
      });
      return;
    }
    const { snapshot, slugs } = provider.catalog(readVeoHentaiCatalog);
    if (url.pathname.endsWith("/catalog")) {
      sendJson(response, { ok: true, adultOnly: true, ...snapshot }, 200, {
        "Cache-Control": "public, max-age=900, stale-while-revalidate=3600"
      });
      return;
    }
    const slug = url.searchParams.get("episode");
    if (!slugs.has(slug)) {
      sendJson(response, { ok: false, error: "Unknown VeoHentai episode." }, 404);
      return;
    }
    const playback = await provider.episodePlayback(slug);
    if (!playback) throw new Error("No playable episode source");
    sendJson(response, { ok: true, ...playback }, 200, {
      "Cache-Control": playback.videoUrl ? "private, no-store" : "private, max-age=300"
    });
  } catch {
    sendJson(response, { ok: false, error: "VeoHentai is temporarily unavailable." }, 502);
  }
}

function readVeoHentaiCatalog() {
  try {
    let payload;
    try {
      payload = require("./scraper/veohentai_catalog.json");
    } catch {
      payload = JSON.parse(fs.readFileSync(VEOHENTAI_CATALOG_FILE, "utf8"));
    }
    const items = Array.isArray(payload.items) ? payload.items.filter(isSafeAdultMetadata) : [];
    return { ...payload, items };
  } catch {
    return { source: "VeoHentai", generatedAt: null, totalFound: 0, excludedForSafety: 0, items: [] };
  }
}

function parseUnderHentaiInfoBlock(html = "", label = "") {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html.match(new RegExp(`<p>\\s*${escaped}\\s*<\\/p>([\\s\\S]*?)<\\/div>`, "i"))?.[1] || "";
}

function parseUnderHentaiMetaRow(html = "", label = "") {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<([a-z0-9]+)\\b[^>]*class\\s*=\\s*(?:"[^"]*\\brow-label\\b[^"]*"|'[^']*\\brow-label\\b[^']*')[^>]*>\\s*${escaped}\\s*<\\/\\1>`
      + `[\\s\\S]*?<([a-z0-9]+)\\b[^>]*class\\s*=\\s*(?:"[^"]*\\brow-value\\b[^"]*"|'[^']*\\brow-value\\b[^']*')[^>]*>([\\s\\S]*?)<\\/\\2>`,
    "i"
  );
  return stripHtml(html.match(pattern)?.[3] || "");
}

function parseUnderHentaiTitlePage(html = "", sourceUrl = "") {
  const slug = (() => {
    try { return new URL(sourceUrl).pathname.split("/").filter(Boolean).pop() || ""; } catch { return ""; }
  })();
  const title = stripHtml(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "");
  const currentOfficialTitle = html.match(/class\s*=\s*(?:"[^"]*\bsection-header\b[^"]*"|'[^']*\bsection-header\b[^']*')[^>]*>[\s\S]*?<h1\b[^>]*>[\s\S]*?<\/h1>\s*<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] || "";
  const officialTitle = stripHtml(parseUnderHentaiInfoBlock(html, "Official Title") || currentOfficialTitle);
  const brand = stripHtml(parseUnderHentaiInfoBlock(html, "Brand")) || parseUnderHentaiMetaRow(html, "Brand");
  const airedStart = stripHtml(parseUnderHentaiInfoBlock(html, "Aired")) || parseUnderHentaiMetaRow(html, "Aired");
  const airedEnd = parseUnderHentaiMetaRow(html, "Ended");
  const aired = [airedStart, airedEnd && airedEnd !== airedStart ? airedEnd : ""].filter(Boolean).join(" - ");
  const genreBlock = parseUnderHentaiInfoBlock(html, "Genres");
  const currentGenreBlock = html.match(/class\s*=\s*(?:"[^"]*\brow-tags\b[^"]*"|'[^']*\brow-tags\b[^']*')[^>]*>[\s\S]*?<ul\b[^>]*class\s*=\s*(?:"[^"]*\btags-list\b[^"]*"|'[^']*\btags-list\b[^']*')[^>]*>([\s\S]*?)<\/ul>/i)?.[1] || "";
  const genreSource = genreBlock || currentGenreBlock;
  const genres = [...genreSource.matchAll(/<a\b[^>]*href\s*=\s*(?:"[^"]*\/genre\/[^"]*"|'[^']*\/genre\/[^']*')[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((match) => stripHtml(match[1]))
    .filter((value, index, values) => value && values.indexOf(value) === index);
  const originalCover = [...html.matchAll(/<a\b[^>]*class\s*=\s*(?:"[^"]*\bglightbox\b[^"]*"|'[^']*\bglightbox\b[^']*')[^>]*>/gi)]
    .map((match) => underHentaiAttribute(match[0], "href"))
    .find(isUnderHentaiTitleArtwork) || "";
  const inlineCover = [...html.matchAll(/<img\b[^>]*>/gi)]
    .map((match) => underHentaiAttribute(match[0], "src") || underHentaiAttribute(match[0], "data-src"))
    .find(isUnderHentaiTitleArtwork) || "";
  const parsedImage = decodeUnderHentaiImage(originalCover || inlineCover || "");
  const sectionMatches = [...html.matchAll(/class\s*=\s*(?:"[^"]*\b(?:ep2-header|ep-header)\b[^"]*"|'[^']*\b(?:ep2-header|ep-header)\b[^']*'|(?:ep2-header|ep-header))[^>]*>([\s\S]*?)<\/div>/gi)];
  const episodes = new Map();

  sectionMatches.forEach((header, sectionIndex) => {
    const number = Number(stripHtml(header[1]).match(/(\d+)/)?.[1] || sectionIndex + 1);
    const sectionStart = header.index + header[0].length;
    const sectionEnd = sectionMatches[sectionIndex + 1]?.index ?? html.length;
    const section = html.slice(sectionStart, sectionEnd);
    const pageImages = [
      ...[...section.matchAll(/\bdata-src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)].map((match) => match[1] || match[2] || match[3] || ""),
      ...[...section.matchAll(/https:\/\/static\.underhentai\.net\/thumbs\/[^"'\s<>]+/gi)].map((match) => match[0])
    ].map(decodeUnderHentaiImage).filter((value, index, values) => value && values.indexOf(value) === index);
    const streams = [...section.matchAll(/<a\b[^>]*>/gi)].filter((stream) => {
      const className = underHentaiAttribute(stream[0], "class");
      const href = underHentaiAttribute(stream[0], "href");
      return /\bep2-stream\b/i.test(className) || /\/watch\/\?/i.test(href);
    });
    const sourceOptions = streams.map((stream, streamIndex) => {
      const before = section.slice(0, stream.index);
      const cardStart = Math.max(
        before.lastIndexOf('class="ep2-card'),
        before.lastIndexOf("class=ep2-card"),
        before.lastIndexOf("class='ep2-card"),
        before.lastIndexOf('class="variant-header'),
        before.lastIndexOf("class='variant-header")
      );
      const card = before.slice(Math.max(0, cardStart));
      const variant = stripHtml(
        card.match(/class\s*=\s*(?:"ep2-vtype"|'ep2-vtype'|ep2-vtype)[^>]*>(?:\s*<span\b[^>]*>[\s\S]*?<\/span>)?\s*([^<]+)/i)?.[1]
        || card.match(/class\s*=\s*(?:"[^"]*\bvariant-label\b[^"]*"|'[^']*\bvariant-label\b[^']*')[^>]*>([\s\S]*?)<\//i)?.[1]
        || "Stream"
      );
      const metadata = {};
      for (const pair of card.matchAll(/<(span|div)\b[^>]*class\s*=\s*(?:"[^"]*\b(?:ep2-meta-label|meta-label)\b[^"]*"|'[^']*\b(?:ep2-meta-label|meta-label)\b[^']*')[^>]*>([\s\S]*?)<\/\1>\s*<(span|div)\b[^>]*class\s*=\s*(?:"[^"]*\b(?:ep2-meta-value|meta-value)\b[^"]*"|'[^']*\b(?:ep2-meta-value|meta-value)\b[^']*')[^>]*>([\s\S]*?)<\/\3>/gi)) {
        metadata[stripHtml(pair[2]).toLowerCase()] = stripHtml(pair[4]).replace(/^[^A-Za-z0-9]+/, "");
      }
      const watchUrl = new URL(underHentaiAttribute(stream[0], "href"), sourceUrl || UNDERHENTAI_BASE).toString();
      const details = [variant, metadata.subs, metadata.audio].filter(Boolean).join(" - ");
      return {
        id: `underhentai-e${number}-v${streamIndex + 1}`,
        label: details || `Stream ${streamIndex + 1}`,
        type: "resolver",
        releaseIndex: streamIndex,
        watchUrl,
        embeds: [],
        streamResolver: {
          type: "underhentai",
          endpoint: `/api/adult/underhentai/stream?slug=${encodeURIComponent(slug)}&episode=${encodeURIComponent(number)}&release=${encodeURIComponent(streamIndex)}&watch=${encodeURIComponent(watchUrl)}`
        },
        variant,
        format: metadata.format || "",
        size: metadata.size || "",
        subtitles: metadata.subs || "",
        audio: metadata.audio || ""
      };
    });
    const screenshots = episodeGallery(pageImages, sourceOptions, number);
    episodes.set(number, {
      episode: number,
      number,
      title: `Episode ${number}`,
      image: screenshots[0] || parsedImage,
      screenshots,
      sourceOptions,
      locked: !sourceOptions.length
    });
  });

  const descriptionBlock = html.match(/class\s*=\s*(?:"[^"]*\brow-desc\b[^"]*"|'[^']*\brow-desc\b[^']*')[^>]*>[\s\S]*?class\s*=\s*(?:"[^"]*\brow-label\b[^"]*"|'[^']*\brow-label\b[^']*')[^>]*>[\s\S]*?<\/div>([\s\S]*?)<\/div>\s*<hr/i)?.[1] || "";
  const screenshots = [...new Set([...episodes.values()].flatMap((episode) => episode.screenshots || []))];
  const titleArtwork = chooseUnderHentaiDisplayImage(parsedImage, screenshots[0]) || screenshots[0] || parsedImage;
  const backgroundArtwork = screenshots[0] || titleArtwork;
  const item = {
    slug,
    title,
    officialTitle,
    brand,
    aired,
    genres,
    image: titleArtwork,
    mainWallpaper: titleArtwork,
    poster: titleArtwork,
    cover: titleArtwork,
    thumbnail: titleArtwork,
    coverImage: titleArtwork,
    banner: backgroundArtwork,
    backdrop: backgroundArtwork,
    highQualityBackground: backgroundArtwork,
    adultBackground: backgroundArtwork,
    underHentaiBackdrop: backgroundArtwork,
    screenshots,
    images: {
      poster: titleArtwork,
      cover: titleArtwork,
      thumbnail: titleArtwork,
      banner: backgroundArtwork,
      backdrop: backgroundArtwork
    },
    url: sourceUrl,
    episodeCount: episodes.size,
    description: stripHtml(descriptionBlock) || [brand ? `Studio: ${brand}` : "", aired ? `Released: ${aired}` : ""].filter(Boolean).join(". "),
    episodes: [...episodes.values()].sort((a, b) => a.episode - b.episode)
  };
  return isSafeAdultMetadata(item) ? item : null;
}

function prepareVeoHentaiSnapshotItem(item = {}) {
  const displayImage = String(item.image || item.banner || "").trim();
  const banner = String(item.banner || item.image || "").trim();

  return {
    ...item,
    slug: `veohentai-${item.slug}`,
    image: displayImage,
    banner,
    poster: displayImage,
    cover: displayImage,
    thumbnail: displayImage,
    coverImage: displayImage,
    backdrop: banner || displayImage,
    highQualityBackground: banner || displayImage,
    images: {
      poster: displayImage,
      cover: displayImage,
      thumbnail: displayImage,
      banner,
      backdrop: banner || displayImage
    },
    episodes: (Array.isArray(item.episodes) ? item.episodes : []).map((episode) => {
      const epNum = Number(episode.number || episode.episode);

      const sourceOptions = (Array.isArray(episode.sourceOptions) ? episode.sourceOptions : [])
        .map((sourceOption, releaseIndex) => ({
          id: `veohentai-e${epNum}-v${releaseIndex + 1}`,
          label: sourceOption.label || `Stream ${releaseIndex + 1}`,
          type: "resolver",
          streamResolver: {
            type: "underhentai",
            endpoint: `/api/adult/underhentai/stream?watch=${encodeURIComponent(sourceOption.watchUrl)}`
          },
          variant: sourceOption.variant || "",
          format: sourceOption.format || "",
          size: sourceOption.size || "",
          subtitles: sourceOption.subtitles || "",
          audio: sourceOption.audio || ""
        }));

      const epImage = String(episode.image || "");
      const epThumbnail = String(episode.thumbnail || episode.image || "");

      return {
        ...episode,
        image: epImage,
        thumbnail: epThumbnail,
        banner: epImage || epThumbnail || banner || displayImage,
        sourceOptions,
        locked: !sourceOptions.length
      };
    })
  };
}

async function loadUnderHentaiDetails(slug, snapshotItem) {
  const sourceUrl = `${UNDERHENTAI_BASE}/${encodeURIComponent(slug)}/`;
  try {
    const upstream = await fetchWithRetry(sourceUrl, { headers: UNDERHENTAI_HEADERS }, 2);
    if (!upstream.ok) throw new Error(`Title page returned HTTP ${upstream.status}`);
    const item = parseUnderHentaiTitlePage(await upstream.text(), sourceUrl);
    if (!item) {
      return { status: 404, payload: { ok: false, error: "This title is excluded by the adult-content safety filter." } };
    }
    item.slug = slug;
    const enrichedItem = applyUnderHentaiPortraitArtwork(item);
    underHentaiDetailCache.set(slug, { data: enrichedItem, ts: Date.now() });
    return { status: 200, payload: { ok: true, source: "UnderHentai", adultOnly: true, item: enrichedItem } };
  } catch (error) {
    if (snapshotItem) {
      const item = prepareUnderHentaiSnapshotItem(snapshotItem);
      underHentaiDetailCache.set(slug, { data: item, ts: Date.now() });
      return { status: 200, payload: { ok: true, source: "UnderHentai", adultOnly: true, bundled: true, stale: true, item } };
    }
    return { status: 502, payload: { ok: false, error: error.message || "Adult title metadata is unavailable." } };
  }
}

async function handleUnderHentaiDetails(url, response) {
  const slug = String(url.searchParams.get("slug") || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(slug)) {
    sendJson(response, { ok: false, error: "Missing or invalid adult title id." }, 400);
    return;
  }
  const cached = underHentaiDetailCache.get(slug);
  if (cached && Date.now() - cached.ts < UNDERHENTAI_CACHE_TTL_MS) {
    sendJson(response, { ok: true, source: "UnderHentai", adultOnly: true, cached: true, item: cached.data });
    return;
  }
  if (slug.startsWith("veohentai-")) {
    const rawSlug = slug.replace(/^veohentai-/, "");
    const veoItem = readVeoHentaiDetails().bySlug.get(rawSlug) || readVeoHentaiCatalog().items.find((i) => i.slug === rawSlug);
    if (veoItem) {
      const item = prepareVeoHentaiSnapshotItem(veoItem);
      underHentaiDetailCache.set(slug, { data: item, ts: Date.now() });
      sendJson(response, { ok: true, source: "VeoHentai", adultOnly: true, bundled: true, item });
      return;
    }
  }

  // A detail page can be requested concurrently by route hydration and card
  // prefetching. Share one upstream fetch so an outage yields one response, not
  // a burst of duplicate retries and 502s.
  let lookup = underHentaiDetailInflight.get(slug);
  if (!lookup) {
    const snapshotItem = readUnderHentaiDetails().bySlug.get(slug);
    lookup = loadUnderHentaiDetails(slug, snapshotItem)
      .finally(() => underHentaiDetailInflight.delete(slug));
    underHentaiDetailInflight.set(slug, lookup);
  }
  const { status, payload } = await lookup;
  sendJson(response, payload, status);
}
async function verifyAdultMediaUrl(mediaUrl = "", refererHost = "", attempts = 2, refererUrl = "") {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const parsed = new URL(mediaUrl);
      if (parsed.protocol !== "https:" || isBlockedPlaybackUrl(parsed.toString())) return false;
      const headers = {
        "User-Agent": UNDERHENTAI_HEADERS["User-Agent"],
        Accept: "*/*"
      };
      if (refererHost) {
        headers.Referer = refererUrl || `https://${refererHost}/`;
        headers.Origin = `https://${refererHost}`;
      }
      const isHls = /\.m3u8(?:$|[?#])/i.test(parsed.toString());
      if (!isHls) headers.Range = "bytes=0-1023";
      const upstream = await fetchWithTimeout(parsed.toString(), { headers }, 5000);
      if (!upstream.ok) throw new Error(`Adult media returned HTTP ${upstream.status}`);
      if (!isHls) {
        const contentType = String(upstream.headers.get("content-type") || "").toLowerCase();
        if (upstream.body) await upstream.body.cancel().catch(() => {});
        if (/video|octet-stream/.test(contentType) || upstream.status === 206) return true;
        throw new Error(`Unexpected adult media type: ${contentType || "unknown"}`);
      }
      const playlist = await upstream.text();
      if (/^#EXTM3U\b/m.test(playlist) && /#EXT-X-|#EXTINF:/m.test(playlist)) return true;
    } catch {
      // A CDN edge may briefly fail while its signed URL propagates.
    }
    if (attempt + 1 < attempts) await wait(180 * (attempt + 1));
  }
  return false;
}

async function resolveZoPlayer(embedUrl = "") {
  try {
    const parsed = new URL(embedUrl);
    if (!["gupload.xyz", "www.gupload.xyz"].includes(parsed.hostname.toLowerCase())) return "";
    const mediaId = parsed.pathname.match(/^\/(?:data\/)?e\/([a-z0-9_-]+)(?:\/|$)/i)?.[1] || "";
    if (!mediaId) return "";
    const mediaUrl = `https://gupload.xyz/data/e/hls/${mediaId}/720p.m3u8`;
    if (!await verifyAdultMediaUrl(mediaUrl, "gupload.xyz", 1)) return "";
    return sourceProxyPath(mediaUrl, "gupload.xyz");
  } catch {
    return "";
  }
}

function decodePackedJsString(value = "") {
  let decoded = "";
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character !== "\\") {
      decoded += character;
      continue;
    }
    const escaped = value[index + 1] || "";
    index += 1;
    if (escaped === "n") decoded += "\n";
    else if (escaped === "r") decoded += "\r";
    else if (escaped === "t") decoded += "\t";
    else if (escaped === "b") decoded += "\b";
    else if (escaped === "f") decoded += "\f";
    else if (escaped === "v") decoded += "\v";
    else if (escaped === "x" && /^[a-f0-9]{2}$/i.test(value.slice(index + 1, index + 3))) {
      decoded += String.fromCharCode(Number.parseInt(value.slice(index + 1, index + 3), 16));
      index += 2;
    } else if (escaped === "u" && /^[a-f0-9]{4}$/i.test(value.slice(index + 1, index + 5))) {
      decoded += String.fromCharCode(Number.parseInt(value.slice(index + 1, index + 5), 16));
      index += 4;
    } else {
      decoded += escaped;
    }
  }
  return decoded;
}

// Decode provider configuration as inert text. Never execute the packed script.
function unpackPackerScript(script = "") {
  const match = String(script).match(
    /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('((?:\\.|[^'])*)',(\d+),(\d+),'((?:\\.|[^'])*)'\.split\('\|'\)/i
  );
  if (!match) return "";
  const radix = Number(match[2]);
  const symbolCount = Number(match[3]);
  if (radix < 2 || radix > 62 || symbolCount < 1 || symbolCount > 10000) return "";
  const payload = decodePackedJsString(match[1]);
  const symbols = decodePackedJsString(match[4]).split("|");
  if (symbols.length < symbolCount) return "";

  const digitValue = (character) => {
    const code = character.charCodeAt(0);
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 97 && code <= 122) return code - 87;
    if (code >= 65 && code <= 90) return code - 29;
    return -1;
  };
  return payload.replace(/\b[0-9A-Za-z]+\b/g, (token) => {
    let value = 0;
    for (const character of token) {
      const digit = digitValue(character);
      if (digit < 0 || digit >= radix) return token;
      value = value * radix + digit;
    }
    return symbols[value] || token;
  });
}

async function resolveLuluStream(embedUrl = "", verifyReplacement = false) {
  const cacheKey = String(embedUrl || "");
  const cached = luluStreamDirectCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 1000 * 60 * 15) return cached.url;

  try {
    const parsed = new URL(embedUrl);
    if (verifyReplacement) {
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port || !luluAliasHost(parsed.hostname)) return "";
    } else if (!isLuluStreamEmbed(embedUrl)) return "";
    const mediaId = parsed.pathname.match(/\/(?:embed|e)\/([a-z0-9_-]+)(?:\/|$)/i)?.[1] || "";
    const providerPages = [parsed];
    if (!verifyReplacement && mediaId && ["luluvdo.com", "lulustream.com"].includes(luluAliasHost(parsed.hostname))) {
      for (const host of LULU_HOSTS.slice(-2).reverse()) {
        if (host !== luluAliasHost(parsed.hostname)) providerPages.push(new URL(`https://${host}/e/${mediaId}`));
      }
    }

    for (const providerPage of providerPages) {
      const providerHost = providerPage.hostname.toLowerCase();
      const upstream = await fetchWithRetry(providerPage.toString(), {
        ...(verifyReplacement ? { redirect: "manual" } : {}),
        headers: {
          "User-Agent": UNDERHENTAI_HEADERS["User-Agent"],
          Accept: "*/*",
          Referer: `https://${providerHost}/`,
          Origin: `https://${providerHost}`,
          "Sec-Fetch-Dest": "empty",
          "Sec-Fetch-Mode": "cors",
          "Sec-Fetch-Site": "cross-site"
        }
      }, 1).catch(() => null);
      if (!upstream?.ok) continue;
      const html = await upstream.text();
      for (const scriptMatch of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (!scriptMatch[1].includes("eval(function(p,a,c,k,e,d)")) continue;
        const unpacked = unpackPackerScript(scriptMatch[1]);
        const mediaMatch = unpacked.match(/(?:file|src)\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);
        if (!mediaMatch) continue;
        const mediaUrl = new URL(decodeHtmlEntities(mediaMatch[1]).replace(/\\\//g, "/"));
        if (mediaUrl.protocol !== "https:" || isBlockedPlaybackUrl(mediaUrl.toString())) continue;
        if (!await verifyAdultMediaUrl(mediaUrl.toString(), providerHost, 2, providerPage.toString())) continue;
        const url = sourceProxyPath(mediaUrl.toString(), providerHost);
        luluStreamDirectCache.set(cacheKey, { url, ts: Date.now() });
        return url;
      }
    }
  } catch (error) {
    log("warn", "LuluStream direct resolution failed", { url: embedUrl, error: error.message });
  }
  return "";
}

function normalizeHentaiPlayerSubtitleTracks(value) {
  const raw = Array.isArray(value)
    ? value
    : value && typeof value === "object"
      ? Object.entries(value).map(([language, url]) => ({ language, url }))
      : [];
  return raw.map((track) => {
    if (!track) return null;
    if (typeof track === "string") {
      return /^https?:\/\//i.test(track) ? { url: track, language: "es", label: "Español" } : null;
    }
    const url = track.url || track.file || track.src || track.href;
    if (!url || !/^https?:\/\//i.test(String(url))) return null;
    const label = track.label || track.name || track.language || track.lang || "Español";
    const language = String(track.language || track.lang || track.srclang || label || "es").toLowerCase();
    return { url: String(url), language, label: String(label), kind: track.kind || "subtitles" };
  }).filter(Boolean);
}

async function resolveHentaiPlayerEmbedPage(embedUrl) {
  if (!/\/v\//i.test(String(embedUrl))) return embedUrl;
  const res = await fetchWithRetry(embedUrl, {
    headers: {
      "User-Agent": UNDERHENTAI_HEADERS["User-Agent"],
      Accept: UNDERHENTAI_HEADERS.Accept,
      Referer: "https://veohentai.com/"
    }
  }, 1);
  if (!res.ok) return embedUrl;
  const html = await res.text();
  const match = html.match(/data-id\s*=\s*["'](\/player\.php\?[^"']+)["']/i);
  return match ? `https://hentaiplayer.com${decodeHtmlEntities(match[1])}` : embedUrl;
}

async function resolveHentaiPlayer(embedUrl) {
  const cacheKey = String(embedUrl || "");
  const cached = hentaiPlayerDirectCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 1000 * 60 * 20) return cached.data;

  const headers = {
    "User-Agent": UNDERHENTAI_HEADERS["User-Agent"],
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    Referer: "https://veohentai.com/"
  };

  const fallbackDecode = async (playerOrEmbedUrl) => {
    try {
      const res = await fetchWithRetry(playerOrEmbedUrl, { headers }, 1);
      if (!res.ok) return null;
      const html = await res.text();
      const match = html.match(/data-id\s*=\s*["']\/player\.php\?([^"']+)["']/i) ||
        html.match(/window\._pV\s*=\s*({[^}]+});/i);
      if (!match) return null;
      const queryStr = match[1].startsWith("{") ? "" : match[1];
      const params = new URLSearchParams(queryStr);
      const vid = params.get("vid") || (match[1].match(/vid\s*:\s*["']([^"']+)["']/) || [])[1];
      if (!vid) return null;
      const decodedVid = Buffer.from(vid, "base64").toString("utf8");
      const videoUrl = decodedVid.split("|")[0];
      return videoUrl && /^https?:\/\//i.test(videoUrl) ? { url: videoUrl, subtitles: [] } : null;
    } catch {
      return null;
    }
  };

  try {
    log("info", "Attempting HentaiPlayer resolution", { url: embedUrl });
    const playerUrl = await resolveHentaiPlayerEmbedPage(embedUrl);
    if (!/player\.php/i.test(playerUrl)) {
      const decoded = await fallbackDecode(embedUrl);
      if (decoded?.url) hentaiPlayerDirectCache.set(cacheKey, { data: decoded, ts: Date.now() });
      return decoded;
    }

    const pageRes = await fetchWithRetry(playerUrl, { headers }, 1);
    if (!pageRes.ok) return await fallbackDecode(embedUrl);
    const pageHtml = await pageRes.text();

    let cookies = [];
    if (typeof pageRes.headers.getSetCookie === "function") {
      cookies = pageRes.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
    }
    if (!cookies.length) {
      const cookieHeader = pageRes.headers.get("set-cookie");
      if (cookieHeader) cookies = [cookieHeader.split(";")[0]];
    }
    const cookieString = cookies.join("; ");

    const pVMatch = pageHtml.match(/window\._pV\s*=\s*({[^}]+});/);
    const scriptSrcMatch = pageHtml.match(/<script\s+src=["'](player-core-v2\.php\?[^"']+)["']/i);
    if (!pVMatch || !scriptSrcMatch) return await fallbackDecode(embedUrl);

    const pVStr = pVMatch[1];
    const vid = (pVStr.match(/vid\s*:\s*["']([^"']+)["']/) || [])[1];
    const ct = (pVStr.match(/c\s*:\s*["']([^"']+)["']/) || pVStr.match(/ct\s*:\s*["']([^"']+)["']/) || [])[1];
    const pid = (pVStr.match(/pid\s*:\s*["']([^"']+)["']/) || [])[1] || "";
    const st = (pVStr.match(/st\s*:\s*["']([^"']+)["']/) || [])[1] || "";
    if (!vid || !ct) return await fallbackDecode(embedUrl);

    const scriptUrl = `https://hentaiplayer.com/${scriptSrcMatch[1]}`;
    const scriptRes = await fetchWithRetry(scriptUrl, {
      headers: { ...headers, Cookie: cookieString, Referer: playerUrl }
    }, 1);
    if (!scriptRes.ok) return await fallbackDecode(embedUrl);
    const scriptContent = await scriptRes.text();

    const sc = (scriptContent.match(/var\s+[a-zA-Z0-9_$]+\s*=\s*['"]([a-f0-9]{8}\.[a-f0-9]{16})['"]/i) || [])[1];
    const rid = (scriptContent.match(/var\s+[a-zA-Z0-9_$]+\s*=\s*['"]([a-f0-9]{16})['"]/i) || [])[1];
    const idMatches = [...scriptContent.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((match) => match[1]);
    const attrMatches = [...scriptContent.matchAll(/getAttribute\(['"](data-[^'"]+)['"]\)/g)].map((match) => match[1]);
    if (!sc || !rid || idMatches.length < 5 || attrMatches.length < 3) return await fallbackDecode(embedUrl);

    const [id1, id2, id3, id4, id5] = idMatches;
    const [attr1, attr2, attr3] = attrMatches;
    const p1 = (pageHtml.match(new RegExp(`<[^>]*id=["']${id1}["'][^>]*${attr1}=["']([^"']+)["']`, "i")) || [])[1] || "";
    const p2 = (pageHtml.match(new RegExp(`<input[^>]*id=["']${id2}["'][^>]*value=["']([^"']+)["']`, "i")) ||
      pageHtml.match(new RegExp(`<input[^>]*value=["']([^"']+)["'][^>]*id=["']${id2}["']`, "i")) || [])[1] || "";
    const p3 = (pageHtml.match(new RegExp(`<[^>]*id=["']${id3}["'][^>]*${attr2}=["']([^"']+)["']`, "i")) || [])[1] || "";
    const p4 = (pageHtml.match(new RegExp(`<template[^>]*id=["']${id4}["'][^>]*>([\\s\\S]*?)<\\/template>`, "i")) || [])[1]?.replace(/<[^>]+>/g, "").trim() || "";
    const ts = (pageHtml.match(new RegExp(`<[^>]*id=["']${id5}["'][^>]*${attr3}=["']([^"']+)["']`, "i")) || [])[1] || "";
    if (!p1 || !p2 || !p3 || !p4 || !ts) return await fallbackDecode(embedUrl);

    const powChallenge = p1 + p2 + p3 + p4 + ts;
    let pow = "";
    for (let n = 0; n < 10000000; n += 1) {
      const hex = n.toString(16);
      const hash = crypto.createHash("sha256").update(powChallenge + hex).digest();
      if (hash[0] === 0 && hash[1] === 0) {
        pow = hex;
        break;
      }
    }
    if (!pow) return await fallbackDecode(embedUrl);

    const fp = Buffer.from(JSON.stringify({
      t: 2500,
      mm: [[100, 100, 100], [105, 105, 120], [110, 112, 140]],
      tm: [],
      cl: [[100, 100, 2000]],
      kp: [],
      sc: [],
      i: 1,
      mc: 3,
      tc: 0,
      cc: 1,
      kc: 0,
      b: {
        w: "ANGLE (Google, Vulkan 1.3.0, SwiftShader)",
        v: "Google Inc. (Google)",
        sw: 1920,
        sh: 1080,
        aw: 1920,
        ah: 1080,
        cd: 24,
        pd: 24,
        tz: -120,
        hc: 8,
        dm: 8,
        pl: "Win32",
        lang: "en-US",
        langs: "en-US,en",
        dpr: 1,
        ww: 1920,
        wh: 1080,
        touch: false,
        pdf: true,
        fonts: 0
      }
    })).toString("base64");

    const params = new URLSearchParams({ vid, c: ct, p1, p2, p3, p4, t: ts, sc, rid, fp, df: "", pow, pid, st });
    const getRes = await fetchWithRetry(`https://hentaiplayer.com/get-video-url-v2.php?${params.toString()}`, {
      headers: {
        "X-Requested-With": "XMLHttpRequest",
        "User-Agent": headers["User-Agent"],
        Referer: playerUrl,
        Cookie: cookieString
      }
    }, 1);
    if (!getRes.ok) return await fallbackDecode(embedUrl);
    const payload = await getRes.json();
    const direct = payload.url || payload.file || payload.src || payload.videoUrl || "";
    if (!direct || !/^https?:\/\//i.test(String(direct))) return await fallbackDecode(embedUrl);
    const subtitles = normalizeHentaiPlayerSubtitleTracks(payload.subtitles || payload.subs || payload.tracks || payload.captions || payload.vtt || payload.subtitle);
    const data = { url: String(direct), subtitles };
    hentaiPlayerDirectCache.set(cacheKey, { data, ts: Date.now() });
    log("info", "HentaiPlayer resolution successful", { hasSubtitles: subtitles.length > 0 });
    return data;
  } catch (error) {
    log("error", "HentaiPlayer resolution error", { url: embedUrl, error: error.message });
    return await fallbackDecode(embedUrl);
  }
}

async function resolveKrakenFiles(embedUrl) {
  try {
    log("info", "Attempting KrakenFiles resolution", { url: embedUrl });
    const res = await fetchWithRetry(embedUrl, {
      headers: {
        "User-Agent": UNDERHENTAI_HEADERS["User-Agent"],
        Accept: UNDERHENTAI_HEADERS.Accept,
        Referer: UNDERHENTAI_BASE
      }
    }, 2);
    if (!res.ok) {
      log("warn", "KrakenFiles embed page fetch failed", { status: res.status, url: embedUrl });
      return null;
    }
    const html = await res.text();

    // Kraken's current embed page exposes the temporary signed MP4 directly.
    // Prefer this clean media URL so the app never needs the provider iframe,
    // advertising click handlers, fingerprinting, or telemetry scripts.
    const sourceMatch = html.match(/<source\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    const sourceUrl = decodeHtmlEntities(sourceMatch?.[1] || sourceMatch?.[2] || sourceMatch?.[3] || "");
    if (sourceUrl) {
      try {
        const parsed = new URL(sourceUrl);
        if (parsed.protocol === "https:" && /(?:^|\.)krakencloud\.net$/i.test(parsed.hostname)) {
          if (await verifyAdultMediaUrl(parsed.toString(), "krakenfiles.com", 1)) {
            log("info", "KrakenFiles direct source found in embed page", { host: parsed.hostname });
            return parsed.toString();
          }
        }
      } catch { /* continue with the legacy resolver */ }
    }

    const idMatch = embedUrl.match(/\/embed-video\/([a-zA-Z0-9]+)/);
    if (!idMatch) {
      log("warn", "KrakenFiles ID not found in URL", { url: embedUrl });
      return null;
    }
    const id = idMatch[1];

    // Try multiple patterns for the data-token
    const tokenMatch = html.match(/data-token="([^"]+)"/) ||
                       html.match(/data-token='([^']+)'/) ||
                       html.match(/token:\s*['"]([^'"]+)['"]/);

    if (!tokenMatch) {
      log("warn", "KrakenFiles token not found in HTML", { url: embedUrl });
      return null;
    }
    const token = tokenMatch[1];

    const ajaxUrl = `https://krakenfiles.com/ajax/video-url/${id}`;
    log("info", "Fetching KrakenFiles direct URL via AJAX", { id, ajaxUrl });

    const ajaxRes = await fetchWithRetry(ajaxUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Referer": embedUrl,
        "X-Requested-With": "XMLHttpRequest",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36"
      },
      body: `token=${token}`
    }, 1);

    if (!ajaxRes.ok) {
      log("warn", "KrakenFiles AJAX request failed", { status: ajaxRes.status, url: ajaxUrl });
      return null;
    }
    const data = await ajaxRes.json();
    if (data.url) {
      if (await verifyAdultMediaUrl(data.url, "krakenfiles.com", 1)) {
        log("info", "KrakenFiles resolution successful", { id });
        return data.url;
      }
      log("warn", "KrakenFiles direct media check failed", { id });
      return null;
    } else {
      log("warn", "KrakenFiles AJAX returned no URL", { data });
      return null;
    }
  } catch (error) {
    log("error", "KrakenFiles resolution error", { url: embedUrl, error: error.message });
    return null;
  }
}

async function handleUnderHentaiStream(url, response) {
  const watch = String(url.searchParams.get("watch") || "").trim();
  const slug = String(url.searchParams.get("slug") || "").trim().toLowerCase();
  const episodeNumber = Number(url.searchParams.get("episode"));
  const releaseIndex = Number(url.searchParams.get("release"));
  let embeds = [];
  let originWatchUrl = "";
  let currentPlayers = null;
  let sourceSubtitles = "";
  let sourceAudio = "";

  try {
    if (/^[a-z0-9][a-z0-9_-]*$/.test(slug) && episodeNumber > 0 && releaseIndex >= 0 && !slug.startsWith("veohentai-")) {
      const bundledItem = readUnderHentaiDetails().bySlug.get(slug);
      const cachedItem = underHentaiDetailCache.get(slug)?.data;
      let sourceItem = cachedItem;
      if (!sourceItem) {
        try {
          const sourceUrl = `${UNDERHENTAI_BASE}/${encodeURIComponent(slug)}/`;
          const upstream = await fetchWithRetry(sourceUrl, { headers: UNDERHENTAI_HEADERS }, 2);
          if (upstream.ok) {
            sourceItem = parseUnderHentaiTitlePage(await upstream.text(), sourceUrl);
            if (sourceItem) underHentaiDetailCache.set(slug, { data: sourceItem, ts: Date.now() });
          }
        } catch {
          // Use the bundled title metadata until the source page is reachable again.
        }
      }
      sourceItem ||= bundledItem;
      if (!sourceItem || sourceItem.safetyExcluded === true) {
        sendJson(response, { ok: false, error: "Adult title source is unavailable." }, 404);
        return;
      }
      const findRelease = (item, requireWatch = false) => {
        for (const candidateEpisode of item?.episodes || []) {
          if (Number(candidateEpisode.number || candidateEpisode.episode) !== episodeNumber) continue;
          const candidateSource = candidateEpisode.sourceOptions?.find((entry, index) => {
            if (Number(entry.releaseIndex ?? index) !== releaseIndex) return false;
            if (!requireWatch) return true;
            return String(entry.watchUrl || "") === watch;
          });
          if (candidateSource) return { episode: candidateEpisode, source: candidateSource };
        }
        return null;
      };
      const sourceMatch = (watch ? findRelease(sourceItem, true) : null)
        || (watch ? findRelease(bundledItem, true) : null)
        || findRelease(sourceItem)
        || findRelease(bundledItem);
      const bundledMatch = (watch ? findRelease(bundledItem, true) : null) || findRelease(bundledItem);
      const episode = sourceMatch?.episode;
      const sourceOption = sourceMatch?.source;
      const bundledEpisode = bundledMatch?.episode;
      const bundledSourceOption = bundledMatch?.source;
      if (!sourceOption) {
        sendJson(response, { ok: false, error: "Adult episode release is unavailable." }, 404);
        return;
      }
      sourceSubtitles = sourceOption?.subtitles || bundledSourceOption?.subtitles || episode?.subtitles || bundledEpisode?.subtitles || "";
      sourceAudio = sourceOption?.audio || bundledSourceOption?.audio || episode?.audio || bundledEpisode?.audio || "";
      const knownEmbeds = [
        ...(Array.isArray(sourceOption?.embeds) ? sourceOption.embeds : []),
        ...(Array.isArray(bundledSourceOption?.embeds) ? bundledSourceOption.embeds : [])
      ].filter((embed, index, values) => values.indexOf(embed) === index);
      embeds = knownEmbeds.filter((embed) => isSupportedUnderHentaiEmbed(embed) && !isBlockedPlaybackUrl(embed));
      const watchReference = sourceOption.watchUrl || bundledSourceOption?.watchUrl || "";
      if (watchReference) {
        const watchUrl = new URL(watchReference);
        const isAllowedWatch = ["https://underhentai.net", "https://www.underhentai.net"].includes(watchUrl.origin)
          && !watchUrl.username && !watchUrl.password && watchUrl.pathname === "/watch/";
        if (isAllowedWatch) {
          const id = watchUrl.searchParams.get("id"), ep = watchUrl.searchParams.get("ep");
          if (/^\d+$/.test(id) && /^\d+$/.test(ep)) {
            originWatchUrl = `https://www.underhentai.net/watch/?id=${id}&ep=${ep}#sto`;
          }
          try {
            const upstream = await fetchWithRetry(watchUrl.toString(), { headers: UNDERHENTAI_HEADERS }, 2);
            if (upstream.ok) {
              const liveEmbeds = parseUnderHentaiEmbeds(await upstream.text(), decodeHtmlEntities);
              if (liveEmbeds.length) {
                currentPlayers = new Set(liveEmbeds);
                embeds = [...new Set([...liveEmbeds, ...embeds])];
              }
            }
          } catch {
            // Keep the bundled provider list when a live refresh is unavailable.
          }
        }
      }
    } else {
      sendJson(response, { ok: false, error: "Missing adult episode source reference." }, 400);
      return;
    }
    if (!embeds.length) {
      sendJson(response, { ok: false, error: "No supported playback provider was found for this release." }, 404);
      return;
    }

    const indexedEmbeds = embeds.map((embed, index) => ({ embed, index }));
    // Older players do not understand StreamOrigin's separate playback flow.
    const inApp = url.searchParams.get("streamorigin") === "direct";
    const directFirst = inApp && url.searchParams.get("preferDirect") === "1";
    const supportsOrigin = inApp || url.searchParams.get("streamorigin") === "1";
    const preferred = [
      ...indexedEmbeds.filter(({ embed }) => supportsOrigin && isStreamOriginEmbed(embed)),
      ...indexedEmbeds.filter(({ embed }) => isUnderHentaiMegaEmbed(embed))
    ];
    const providerTiers = [
      indexedEmbeds.filter(({ embed }) => isLuluStreamEmbed(embed)),
      indexedEmbeds.filter(({ embed }) => /hentaiplayer/i.test(embed)),
      indexedEmbeds.filter(({ embed }) => /^https?:\/\/(?:www\.)?gupload\.xyz\//i.test(embed)),
      indexedEmbeds.filter(({ embed }) => /krakenfiles/i.test(embed))
    ].filter((tier) => tier.length);

    const resolveProvider = async ({ embed, index }) => {
      const isOrigin = isStreamOriginEmbed(embed);
      const isMega = isUnderHentaiMegaEmbed(embed);
      const isKraken = /krakenfiles/i.test(embed);
      const isHentaiPlayer = /hentaiplayer/i.test(embed);
      const isZoPlayer = /^https?:\/\/(?:www\.)?gupload\.xyz\//i.test(embed);
      const isLuluStream = isLuluStreamEmbed(embed);
      let directUrl = null;
      let subtitleTracks = [];
      if (isOrigin || isMega) {
        // These are official player links, never direct media URLs.
        directUrl = "";
      } else if (isKraken) {
        directUrl = await resolveKrakenFiles(embed);
      } else if (isHentaiPlayer) {
        const resolved = await resolveHentaiPlayer(embed);
        directUrl = typeof resolved === "string" ? resolved : (resolved?.url || "");
        subtitleTracks = Array.isArray(resolved?.subtitles) ? resolved.subtitles : [];
        if (directUrl && !await verifyAdultMediaUrl(directUrl, "hentaiplayer.com", 1)) directUrl = "";
      } else if (isZoPlayer) {
        directUrl = await resolveZoPlayer(embed);
      } else if (isLuluStream) {
        directUrl = await resolveLuluStream(embed);
      }
      if (directUrl && isKraken) {
        directUrl = sourceProxyPath(directUrl, "krakenfiles.com");
      } else if (directUrl && isHentaiPlayer && /^https?:\/\//i.test(directUrl)) {
        directUrl = sourceProxyPath(directUrl, "hentaiplayer.com");
      }
      return {
        id: `underhentai-r${releaseIndex + 1}-provider-${index + 1}`,
        ...(isOrigin ? { provider: "StreamOrigin", watchUrl: originWatchUrl } : {}),
        label: isOrigin ? "UnderHentai · StreamOrigin" : isMega ? "UnderHentai · MEGA" : isKraken ? "KrakenFiles" : isHentaiPlayer ? "HentaiPlayer" : isZoPlayer ? "ZoPlayer" : "LuluStream",
        type: directUrl ? "direct" : "iframe",
        videoUrl: directUrl || "",
        externalUrl: directUrl ? "" : embed,
        externalType: directUrl ? "" : "iframe",
        subtitles: subtitleTracks.length ? subtitleTracks : sourceSubtitles,
        audio: sourceAudio,
        hasSpanishSubtitles: /spanish|español|es\b|spa/i.test(String(sourceSubtitles)) || subtitleTracks.some((track) => /spanish|español|es\b|spa/i.test(`${track.language || ""} ${track.label || ""}`))
      };
    };

    const checkFrame = async (candidate) => {
      const { embed } = candidate;
      if (isBlockedPlaybackUrl(embed)) return null;
      try {
        const parsed = new URL(embed);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port
            || !isSupportedUnderHentaiEmbed(embed)) return null;
        parsed.hash = "";
        const page = await fetchWithTimeout(parsed.href, {
          redirect: "manual",
          headers: { "User-Agent": UNDERHENTAI_HEADERS["User-Agent"], Accept: "text/html" }
        }, 2500);
        const html = page.status === 200 && /^text\/html\b/i.test(page.headers.get("content-type") || "");
        if (html && inApp && isStreamOriginEmbed(embed)) {
          const videoUrl = await streamOriginMedia(page, embed);
          if (!videoUrl || isBlockedPlaybackUrl(videoUrl)) return null;
          const { id, label, provider, subtitles, audio, hasSpanishSubtitles } = await resolveProvider(candidate);
          return { id, label, provider, subtitles, audio, hasSpanishSubtitles, type: "direct", adFree: true, videoUrl };
        }
        await page.body?.cancel();
        if (!html) return null;
        if (/\b(?:deny|sameorigin)\b/i.test(page.headers.get("x-frame-options") || "")) return null;
        const policy = page.headers.get("content-security-policy") || "";
        if (/(?:^|[;,])\s*frame-ancestors\s+(?!\*\s*(?:[;,]|$))/i.test(policy)) return null;
        return candidate.option || resolveProvider(candidate);
      } catch {
        return null;
      }
    };

    // Look for verified media on the selected release, never an external
    // player. Don't spend the startup budget on mirrors removed from a live page.
    const frames = Promise.all(preferred.map(checkFrame));
    const directCandidates = directFirst ? providerTiers.flat()
      .filter(({ embed }) => !currentPlayers || currentPlayers.has(embed))
      .slice(0, 4) : [];
    let sourceOptions;
    if (directCandidates.length) {
      const firstMedia = Promise.any(directCandidates.map(async candidate => {
        const option = await resolveProvider(candidate);
        if (option.type !== "direct" || !option.videoUrl) throw new Error("No direct media");
        return { ...option, provider: option.label };
      })).catch(() => null);
      // Start all checks together. A stalled mirror cannot hold up a usable MEGA release.
      let timer;
      const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(null), 1600); });
      try {
        sourceOptions = (await frames).filter(Boolean);
        if (!sourceOptions.some(option => option.videoUrl)) {
          const media = sourceOptions.length ? await Promise.race([firstMedia, deadline]) : await firstMedia;
          if (media) sourceOptions.unshift(media);
        }
      } finally {
        clearTimeout(timer);
      }
    } else {
      sourceOptions = (await frames).filter(Boolean);
    }
    if (!sourceOptions.length && !directCandidates.length) {
      const fallbackFrames = [];
      for (const tier of providerTiers) {
        const resolved = await Promise.all(tier.map(resolveProvider));
        const seen = new Set();
        for (const [i, option] of resolved.entries()) {
          if (option.type === "iframe") fallbackFrames.push({ ...tier[i], option });
          else if (option.videoUrl && !seen.has(option.videoUrl)) {
            sourceOptions.push(option);
            seen.add(option.videoUrl);
          }
        }
        if (sourceOptions.length) break;
      }
      if (!inApp && !sourceOptions.length) sourceOptions = (await Promise.all(fallbackFrames.map(checkFrame))).filter(Boolean);
    }
    if (!sourceOptions.length) {
      sendJson(response, {
        ok: false,
        error: "No supported in-app playback source is currently available for this release."
      }, 404);
      return;
    }
    const bestSource = sourceOptions[0];
    const payload = {
      ok: true,
      source: "UnderHentai",
      adultOnly: true,
      videoUrl: bestSource.videoUrl || "",
      externalUrl: bestSource.type === "iframe" ? bestSource.externalUrl || "" : "",
      externalType: bestSource.type === "iframe" ? bestSource.externalType || "iframe" : "",
      sourceOptions,
      subtitles: Array.isArray(bestSource.subtitles) ? bestSource.subtitles : [],
      defaultSubs: /spanish|español|es\b|spa/i.test(String(bestSource.subtitles || sourceSubtitles)) ? "spanish" : "",
      hasSpanishSubtitles: Boolean(bestSource.hasSpanishSubtitles)
    };
    sendJson(response, payload);
  } catch (error) {
    sendJson(response, { ok: false, error: error.message || "Adult episode playback is unavailable." }, 502);
  }
}

function sendJson(response, payload, status = 200, extraHeaders = {}, encodedBody = null) {
  const cors = corsHeaders();
  const vary = [...new Set(
    [cors.Vary, extraHeaders.Vary]
      .flatMap((value) => String(value || "").split(","))
      .map((value) => value.trim())
      .filter(Boolean)
  )].join(", ");
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    // Default to never caching an API response, but let a caller that knows
    // better override it. This literal used to sit AFTER the extraHeaders spread,
    // so every caller-supplied Cache-Control was silently discarded and their
    // caching intent never reached the browser or the CDN.
    "Cache-Control": "no-store, max-age=0",
    ...extraHeaders,
    "Content-Type": "application/json; charset=utf-8",
    ...cors,
    ...(vary ? { "Vary": vary } : {})
  });
  response.end(encodedBody ?? JSON.stringify(payload));
}

function sendCorsPreflight(response) {
  response.writeHead(204, {
    ...SECURITY_HEADERS,
    ...corsHeaders(),
    "Access-Control-Max-Age": "86400"
  });
  response.end();
}

function maskSecret(value, visible = 4) {
  const text = String(value || "");
  if (!text) return "";
  if (text.length <= visible) return "*".repeat(text.length);
  return `${text.slice(0, visible)}${"*".repeat(Math.min(12, Math.max(4, text.length - visible)))}`;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fetchJikanJson(pathname, { deadlineAt = Infinity } = {}) {
  const cooldown = jikanCircuitError();
  if (cooldown) return Promise.reject(cooldown);
  // Include queue time and body decoding in the budget, not only HTTP headers.
  const remainingMs = Math.min(deadlineAt - Date.now(), JIKAN_REQUEST_BUDGET_MS);
  const timeoutError = new Error("Jikan request deadline exceeded");
  timeoutError.code = "JIKAN_TIMEOUT";
  if (remainingMs <= 0) return Promise.reject(timeoutError);
  const controller = new AbortController();
  let timer;
  let upstreamActive = false;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (upstreamActive) recordJikanUpstreamFailure(timeoutError);
      controller.abort(timeoutError);
      reject(timeoutError);
    }, remainingMs);
  });
  const requestJson = async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (controller.signal.aborted) throw timeoutError;
      const outage = jikanCircuitError();
      if (outage) throw outage;
      if (jikanRetryAt > Date.now()) {
        const error = new Error("Jikan rate-limit cooldown is active");
        error.status = 429;
        error.retryAfterMs = jikanRetryAt - Date.now();
        throw error;
      }
      const waitMs = Math.max(0, 350 - (Date.now() - jikanLastRequestAt));
      if (waitMs) await wait(waitMs);
      if (controller.signal.aborted) throw timeoutError;
      const queuedOutage = jikanCircuitError();
      if (queuedOutage) throw queuedOutage;
      if (jikanRetryAt > Date.now()) {
        const error = new Error("Jikan rate-limit cooldown is active");
        error.status = 429;
        error.retryAfterMs = jikanRetryAt - Date.now();
        throw error;
      }
      jikanLastRequestAt = Date.now();
      try {
        upstreamActive = true;
        const upstream = await fetch(`${JIKAN_API}${pathname}`, { signal: controller.signal });
        if (upstream.ok) {
          const payload = await upstream.json();
          // Jikan occasionally responds HTTP 200 while its JSON body reports an
          // upstream 5xx. Treat that as a retryable failure instead of caching an
          // empty episode list for a full day (Naruto exposed this exact case).
          const logicalStatus = Number(payload?.status || 0);
          if (logicalStatus >= 400) {
            const error = new Error(`Jikan payload ${logicalStatus}`);
            error.status = logicalStatus;
            throw error;
          }
          resetJikanCircuit();
          return payload;
        }
        await upstream.body?.cancel();
        const error = upstreamHttpError("Jikan", upstream, JIKAN_FAILURE_TTL_MS);
        if (isPermanentJikanError(error)) resetJikanCircuit();
        if (error.status === 429) {
          jikanRetryAt = Math.max(jikanRetryAt, Date.now() + error.retryAfterMs);
        }
        throw error;
      } catch (error) {
        upstreamActive = false;
        if (controller.signal.aborted) throw timeoutError;
        recordJikanUpstreamFailure(error);
        // A 429 is an instruction to stop. Remember its Retry-After across all
        // keys instead of multiplying the rate-limit problem with local retries.
        if (error.status === 429) throw error;
        if (jikanCircuitError()) throw error;
        const retryable = !error.status || [408, 429, 500, 502, 503, 504].includes(error.status);
        if (!retryable || attempt === 2) throw error;
        await wait(650 * (2 ** attempt));
      } finally {
        upstreamActive = false;
      }
    }
  };
  // Race inside the queue as well so an expired body cannot block later work.
  const run = () => Promise.race([requestJson(), deadline]);
  const request = jikanRequestQueue.then(run, run);
  jikanRequestQueue = request.catch(() => {});
  return Promise.race([request, deadline]).finally(() => clearTimeout(timer));
}

async function handleJikanFull(url, response) {
  const malId = url.searchParams.get("id");
  if (!malId) return sendJson(response, { error: "Missing ID" }, 400);
  const fullKey = `full:${malId}`;
  const cached = jikanFullCache.get(String(malId));
  try {
    if (cached && Date.now() - cached.ts < JIKAN_EPISODE_CACHE_TTL_MS) {
      return sendJson(response, { data: cached.data, cached: true }, 200, JIKAN_FULL_CACHE);
    }
    if (jikanCoolingDown(fullKey)) {
      return sendJikanUnavailable(response, cached?.data, null);
    }
    const data = await coalesceInflight(jikanInflight, fullKey, async () => {
      const payload = await fetchJikanJson(`/anime/${encodeURIComponent(malId)}/full`);
      const found = payload.data || null;
      jikanFullCache.set(String(malId), { data: found, ts: Date.now() });
      return found;
    });
    noteJikanSuccess(fullKey);
    sendJson(response, { data, ok: true, notFound: !data }, 200, JIKAN_FULL_CACHE);
  } catch (error) {
    if (isPermanentJikanError(error)) {
      jikanFullCache.set(String(malId), { data: null, ts: Date.now() });
      noteJikanSuccess(fullKey);
      return sendJson(response, { data: null, ok: true, notFound: true }, 200, JIKAN_FULL_CACHE);
    }
    noteJikanFailure(fullKey, error);
    sendJikanUnavailable(response, cached?.data, null, error);
  }
}

async function handleJikanSearch(url, response) {
  const query = String(url.searchParams.get("q") || "").trim();
  if (!query) return sendJson(response, { error: "Missing query" }, 400);
  const cacheKey = normalizeTitle(query);
  const cached = jikanSearchCache.get(cacheKey);
  try {
    if (cached && Date.now() - cached.ts < JIKAN_EPISODE_CACHE_TTL_MS) {
      return sendJson(response, { data: cached.data, cached: true }, 200, JIKAN_SEARCH_CACHE);
    }
    // Serve whatever we have rather than re-hitting an upstream we just saw fail.
    if (jikanCoolingDown(cacheKey)) {
      return sendJikanUnavailable(response, cached?.data, []);
    }
    const data = await coalesceInflight(jikanInflight, `search:${cacheKey}`, async () => {
      const payload = await fetchJikanJson(`/anime?q=${encodeURIComponent(query)}&limit=5&sfw=true`);
      const found = payload.data || [];
      jikanSearchCache.set(cacheKey, { data: found, ts: Date.now() });
      return found;
    });
    noteJikanSuccess(cacheKey);
    // ok:true with an empty array means "Jikan has no such title" - a real
    // answer, distinct from unavailable:true which means "we could not ask".
    sendJson(response, { data, ok: true, notFound: data.length === 0 }, 200, JIKAN_SEARCH_CACHE);
  } catch (error) {
    if (isPermanentJikanError(error)) {
      // A definitive "not found" is a result, so cache it like one rather than
      // burning a cooldown slot and re-asking every 60s.
      jikanSearchCache.set(cacheKey, { data: [], ts: Date.now() });
      noteJikanSuccess(cacheKey);
      return sendJson(response, { data: [], ok: true, notFound: true }, 200, JIKAN_SEARCH_CACHE);
    }
    noteJikanFailure(cacheKey, error);
    sendJikanUnavailable(response, cached?.data, [], error);
  }
}

async function handleJikanEpisodes(url, response) {
  const malId = url.searchParams.get("id");
  if (!malId) return sendJson(response, { error: "Missing ID" }, 400);
  const requestedEpisode = Number(url.searchParams.get("episode"));
  const expectedEpisode = Number.isFinite(requestedEpisode) && requestedEpisode > 0
    ? requestedEpisode
    : null;

  const episodesKey = `episodes:${malId}`;
  const cached = jikanEpisodeCache.get(String(malId));
  try {
    const cacheHasExpectedEpisode = !expectedEpisode || cached?.data?.some((episode) =>
      Number(episode?.episode) === expectedEpisode
    );
    if (cached && Date.now() - cached.ts < JIKAN_EPISODE_CACHE_TTL_MS && cacheHasExpectedEpisode) {
      return sendJson(response, { data: cached.data, cached: true }, 200, JIKAN_EPISODES_CACHE);
    }
    if (jikanCoolingDown(episodesKey)) {
      return sendJikanUnavailable(response, cached?.data, []);
    }

    const result = await coalesceInflight(jikanInflight, episodesKey, async () => {
      const deadlineAt = Date.now() + JIKAN_EPISODE_BUDGET_MS;
      const firstPayload = await fetchJikanJson(`/anime/${encodeURIComponent(malId)}/episodes?page=1`, { deadlineAt });
      const pageCount = Math.max(1, Math.min(30, Number(firstPayload.pagination?.last_visible_page || 1)));
      const payloads = [firstPayload];

      for (let page = 2; page <= pageCount; page += 2) {
        const batch = [page, page + 1].filter((value) => value <= pageCount);
        const results = await Promise.all(batch.map((pageNumber) =>
          fetchJikanJson(`/anime/${encodeURIComponent(malId)}/episodes?page=${pageNumber}`, { deadlineAt })
        ));
        payloads.push(...results);
      }

      const episodes = payloads
        .flatMap((payload) => payload.data || [])
        .map(normalizeJikanEpisode)
        .sort((a, b) => Number(a.episode || 0) - Number(b.episode || 0));
      jikanEpisodeCache.set(String(malId), { data: episodes, ts: Date.now() });
      return { episodes, pageCount };
    });
    const { episodes, pageCount } = result;
    noteJikanSuccess(episodesKey);
    sendJson(response, { data: episodes, pages: pageCount, ok: true, notFound: episodes.length === 0 }, 200, JIKAN_EPISODES_CACHE);
  } catch (error) {
    if (isPermanentJikanError(error)) {
      jikanEpisodeCache.set(String(malId), { data: [], ts: Date.now() });
      noteJikanSuccess(episodesKey);
      return sendJson(response, { data: [], ok: true, notFound: true }, 200, JIKAN_EPISODES_CACHE);
    }
    noteJikanFailure(episodesKey, error);
    sendJikanUnavailable(response, cached?.data, [], error);
  }
}

function normalizeJikanEpisode(ep) {
  return {
    episode: ep.mal_id,
    title: ep.title,
    title_japanese: ep.title_japanese,
    image: ep.images?.webp?.image_url || ep.images?.jpg?.image_url || "",
    aired: ep.aired,
    filler: ep.filler,
    recap: ep.recap,
    forum_url: ep.forum_url
  };
}

// ΓöÇΓöÇ TMDB proxy ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
// Thin proxy that keeps the TMDB credentials server-side. The client-side
// ImageResolver does the title matching / confidence scoring / caching; here we
// only forward search, show, and season requests (with shared server caching).
function tmdbCooldownError() {
  if (tmdbRetryAt <= Date.now()) return null;
  const error = new Error("TMDB rate-limit cooldown is active");
  error.status = 429;
  error.retryAfterMs = tmdbRetryAt - Date.now();
  return error;
}

async function readTmdbUpstream(upstream, provider) {
  if (!upstream.ok) {
    const error = upstreamHttpError(provider, upstream, 30000);
    try { await upstream.body?.cancel?.(); } catch { /* response may already be closed */ }
    if (error.status === 429) {
      tmdbRetryAt = Math.max(tmdbRetryAt, Date.now() + error.retryAfterMs);
    }
    throw error;
  }
  return upstream.json();
}

function tmdbFetch(pathname, params = {}) {
  const cooldownError = tmdbCooldownError();
  if (cooldownError) return Promise.reject(cooldownError);
  if (!TMDB_CONFIGURED && TMDB_PROXY_BASE) {
    const proxyParams = new URLSearchParams();
    let route = "";
    const tvMatch = pathname.match(/^\/tv\/(\d+)$/);
    const seasonMatch = pathname.match(/^\/tv\/(\d+)\/season\/(\d+)$/);
    if (pathname === "/search/tv" || pathname === "/search/movie") {
      route = "search";
      proxyParams.set("q", String(params.query || ""));
      if (pathname === "/search/movie") proxyParams.set("type", "movie");
      const searchYear = params.first_air_date_year || params.primary_release_year;
      if (searchYear) proxyParams.set("year", String(searchYear));
      if (String(params.include_adult || "").toLowerCase() === "true") proxyParams.set("adult", "1");
    } else if (seasonMatch) {
      route = "season";
      proxyParams.set("id", seasonMatch[1]);
      proxyParams.set("season", seasonMatch[2]);
    } else if (tvMatch) {
      route = "tv";
      proxyParams.set("id", tvMatch[1]);
      if (params.language === "es-ES") proxyParams.set("lang", "es");
    } else {
      return Promise.reject(new Error("Unsupported TMDB proxy route"));
    }
    const requestUrl = `${TMDB_PROXY_BASE}/${route}?${proxyParams.toString()}`;
    return fetchWithTimeout(requestUrl, { headers: { Accept: "application/json" } }, TMDB_TIMEOUT_MS)
      .then((upstream) => readTmdbUpstream(upstream, "TMDB proxy"));
  }

  const search = new URLSearchParams(params);
  // v3 key goes in the query string; a v4 token goes in the Authorization header.
  const headers = { Accept: "application/json" };
  if (TMDB_READ_TOKEN) headers.Authorization = `Bearer ${TMDB_READ_TOKEN}`;
  else if (TMDB_API_KEY) search.set("api_key", TMDB_API_KEY);
  const qs = search.toString();
  const requestUrl = `${TMDB_API_BASE}${pathname}${qs ? `?${qs}` : ""}`;
  // Reserve part of the browser's 12 s deadline for the container
  // controller's independent connection. Never retry a provider HTTP error.
  const recoverable = typeof process !== "undefined" && process.env.ZENKAI_HOSTED_RUNTIME === "1"
    && /^\/tv\/\d+(?:\/season\/\d+)?$/.test(pathname);
  return fetchWithTimeout(requestUrl, { headers }, recoverable ? Math.min(TMDB_TIMEOUT_MS, 4500) : TMDB_TIMEOUT_MS)
    .catch(error => {
      if (recoverable && (error.name === "AbortError" || error.message === "fetch failed")) error.tmdbDisconnected = true;
      throw error;
    })
    .then((upstream) => readTmdbUpstream(upstream, "TMDB"));
}

function tmdbNotConfigured(response) {
  // Not an error: the client treats configured:false as "fall back to AniList".
  sendJson(response, { ok: true, configured: false, results: [] }, 200, TMDB_SEARCH_CACHE_HEADERS);
}

async function handleTmdbSearch(url, response) {
  if (!TMDB_AVAILABLE) return tmdbNotConfigured(response);
  const query = String(url.searchParams.get("q") || "").trim();
  if (!query) return sendJson(response, { ok: false, configured: true, error: "Missing query" }, 400);
  const year = String(url.searchParams.get("year") || "").trim();
  const includeAdult = url.searchParams.get("adult") === "1";
  // Include the media type: the tv and movie indexes answer the same query
  // differently, and sharing one key would serve a film result for a series.
  const cacheKey = `${normalizeTitle(query)}|${year}|${String(url.searchParams.get("type") || "tv").toLowerCase()}|${includeAdult ? "adult" : "safe"}`;
  const cached = tmdbSearchCache.get(cacheKey);
  try {
    if (cached && Date.now() - cached.ts < TMDB_CACHE_TTL_MS) {
      return sendJson(response, { ok: true, configured: true, cached: true, results: cached.data,
        ...(cached.yearFallbackApplied ? { yearFallbackApplied: true } : {}) }, 200, TMDB_SEARCH_CACHE_HEADERS);
    }
    const wantMovie = String(url.searchParams.get("type") || "").toLowerCase() === "movie";
    const searchResult = await coalesceInflight(tmdbInflight, `search:${cacheKey}`, async () => {
      const route = wantMovie ? "/search/movie" : "/search/tv";
      const yearKey = wantMovie ? "primary_release_year" : "first_air_date_year";
      const params = { query, include_adult: includeAdult ? "true" : "false", language: "en-US" };
      if (year) params[yearKey] = year;
      let payload = await tmdbFetch(route, params);
      let results = Array.isArray(payload.results) ? payload.results : [];
      let yearFallbackApplied = false;
      if (year && !results.length) {
        const fallbackParams = { query, include_adult: includeAdult ? "true" : "false", language: "en-US" };
        payload = await tmdbFetch(route, fallbackParams);
        yearFallbackApplied = true;
        results = Array.isArray(payload.results) ? payload.results : [];
      }
      // A movie result carries title/original_title/release_date. Alias them to the
      // TV field names so callers never have to branch on the media type.
      const found = results.slice(0, 10).map((r) => (wantMovie
        ? { ...r, name: r.name || r.title, original_name: r.original_name || r.original_title, first_air_date: r.first_air_date || r.release_date, media_type: "movie" }
        : r));
      tmdbSearchCache.set(cacheKey, { data: found, ts: Date.now(), yearFallbackApplied });
      return { results: found, yearFallbackApplied };
    });
    sendJson(response, { ok: true, configured: true, results: searchResult.results,
      ...(searchResult.yearFallbackApplied ? { yearFallbackApplied: true } : {}) }, 200, TMDB_SEARCH_CACHE_HEADERS);
  } catch (error) {
    log("warn", "TMDB search failed", {
      query,
      upstreamStatus: Number(error.status || 0) || null,
      retryAfterMs: Number(error.retryAfterMs || 0) || null,
      error: error.message
    });
    if (cached) {
      sendJson(response, { ok: true, configured: true, cached: true, stale: true, results: cached.data }, 200, METADATA_STALE_CACHE_HEADERS);
      return;
    }
    sendJson(response, {
      ok: false,
      configured: true,
      error: error.message,
      upstreamStatus: Number(error.status || 0) || null,
      retryAfterMs: Number(error.retryAfterMs || 0) || undefined,
      results: []
    }, 502);
  }
}

async function handleTmdbTv(url, response) {
  if (!TMDB_AVAILABLE) return tmdbNotConfigured(response);
  const id = String(url.searchParams.get("id") || "").trim();
  if (!/^\d+$/.test(id) || Number(id) <= 0) {
    return sendJson(response, { ok: false, configured: true, error: "Missing or invalid id" }, 400);
  }
  const language = url.searchParams.get("lang") === "es" ? "es-ES" : "en-US";
  const cacheKey = `${id}:${language}`;
  const cached = tmdbTvCache.get(cacheKey);
  try {
    if (cached && Date.now() - cached.ts < TMDB_CACHE_TTL_MS) {
      return sendJson(response, {
        ok: true,
        configured: true,
        cached: true,
        notFound: cached.data === null,
        show: cached.data
      }, 200, TMDB_TV_CACHE_HEADERS);
    }
    const show = await coalesceInflight(tmdbInflight, `tv:${cacheKey}`, async () => {
      const raw = await tmdbFetch(`/tv/${encodeURIComponent(id)}`, { language });
      const payload = raw?.show || raw;
      const found = {
        id: payload.id,
        name: payload.name,
        original_name: payload.original_name,
        overview: payload.overview || "",
        first_air_date: payload.first_air_date,
        poster_path: payload.poster_path,
        backdrop_path: payload.backdrop_path,
        number_of_seasons: payload.number_of_seasons,
        number_of_episodes: payload.number_of_episodes,
        genres: payload.genres || [],
        seasons: Array.isArray(payload.seasons)
          ? payload.seasons.map((s) => ({
              season_number: s.season_number,
              name: s.name,
              poster_path: s.poster_path,
              air_date: s.air_date,
              episode_count: s.episode_count
            }))
          : []
      };
      tmdbTvCache.set(cacheKey, { data: found, ts: Date.now() });
      return found;
    });
    sendJson(response, { ok: true, configured: true, show }, 200, TMDB_TV_CACHE_HEADERS);
  } catch (error) {
    log("warn", "TMDB tv fetch failed", {
      id,
      upstreamStatus: Number(error.status || 0) || null,
      retryAfterMs: Number(error.retryAfterMs || 0) || null,
      error: error.message
    });
    if (error.status === 404) {
      tmdbTvCache.set(cacheKey, { data: null, ts: Date.now() });
      sendJson(response, { ok: true, configured: true, notFound: true, show: null }, 200, TMDB_TV_CACHE_HEADERS);
      return;
    }
    if (cached) {
      sendJson(response, {
        ok: true,
        configured: true,
        cached: true,
        stale: true,
        notFound: cached.data === null,
        show: cached.data
      }, 200, METADATA_STALE_CACHE_HEADERS);
      return;
    }
    sendJson(response, {
      ok: false,
      configured: true,
      error: error.message,
      upstreamStatus: Number(error.status || 0) || null,
      retryAfterMs: Number(error.retryAfterMs || 0) || undefined
    }, 502, error.tmdbDisconnected ? { "X-Zenkai-TMDB": "disconnected", "Retry-After": "10" } : {});
  }
}

async function handleTmdbSeason(url, response) {
  if (!TMDB_AVAILABLE) return tmdbNotConfigured(response);
  const id = String(url.searchParams.get("id") || "").trim();
  const season = String(url.searchParams.get("season") || "").trim();
  if (!/^\d+$/.test(id) || Number(id) <= 0 || !/^\d+$/.test(season)) {
    return sendJson(response, { ok: false, configured: true, error: "Missing or invalid id or season" }, 400);
  }
  const cacheKey = `${id}:${season}`;
  const cached = tmdbSeasonCache.get(cacheKey);
  try {
    if (cached && Date.now() - cached.ts < TMDB_CACHE_TTL_MS) {
      return sendJson(response, {
        ok: true,
        configured: true,
        cached: true,
        notFound: cached.data === null,
        season: cached.data
      }, 200, TMDB_SEASON_CACHE_HEADERS);
    }
    const data = await coalesceInflight(tmdbInflight, `season:${cacheKey}`, async () => {
      const raw = await tmdbFetch(`/tv/${encodeURIComponent(id)}/season/${encodeURIComponent(season)}`, { language: "en-US" });
      const payload = raw?.season || raw;
      const found = {
        season_number: payload.season_number,
        name: payload.name,
        poster_path: payload.poster_path,
        air_date: payload.air_date,
        episodes: Array.isArray(payload.episodes)
          ? payload.episodes.map((ep) => ({
              episode_number: ep.episode_number,
              name: ep.name,
              overview: ep.overview,
              still_path: ep.still_path,
              air_date: ep.air_date
            }))
          : []
      };
      tmdbSeasonCache.set(cacheKey, { data: found, ts: Date.now() });
      return found;
    });
    sendJson(response, { ok: true, configured: true, season: data }, 200, TMDB_SEASON_CACHE_HEADERS);
  } catch (error) {
    log("warn", "TMDB season fetch failed", {
      id,
      season,
      upstreamStatus: Number(error.status || 0) || null,
      retryAfterMs: Number(error.retryAfterMs || 0) || null,
      error: error.message
    });
    if (error.status === 404) {
      tmdbSeasonCache.set(cacheKey, { data: null, ts: Date.now() });
      sendJson(response, { ok: true, configured: true, notFound: true, season: null }, 200, TMDB_SEASON_CACHE_HEADERS);
      return;
    }
    if (cached) {
      sendJson(response, {
        ok: true,
        configured: true,
        cached: true,
        stale: true,
        notFound: cached.data === null,
        season: cached.data
      }, 200, METADATA_STALE_CACHE_HEADERS);
      return;
    }
    sendJson(response, {
      ok: false,
      configured: true,
      error: error.message,
      upstreamStatus: Number(error.status || 0) || null,
      retryAfterMs: Number(error.retryAfterMs || 0) || undefined
    }, 502, error.tmdbDisconnected ? { "X-Zenkai-TMDB": "disconnected", "Retry-After": "10" } : {});
  }
}
