// What is known about an anime: trailers, descriptions, episode names and pictures.
// Part of client.js: same global scope, loaded before it, and only declarations.

// ── Hero trailer playback ────────────────────────────────────────────────────
// Each carousel slide shows the cover image for a beat, then auto-plays the
// anime's trailer (muted) over the backdrop. Any slide change / leaving home /
// opening a show stops the current trailer. Trailers come from AniList and are
// only fetched for the on-air carousel pool (≤ a couple dozen ids), then cached.

const CAROUSEL_ADVANCE_MS    = 7000;  // auto-advance dwell per slide
const _trailerCache = new Map();       // anilistId(str) -> {id, site} | null | undefined
const _TRAILER_LS_PREFIX = "zenkaitv-trailer:v2:";
const TRAILER_MISSING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
let _trailerQueue = Promise.resolve();

// "No trailer" is a fact about today: new shows get one later, so it expires.
function _readTrailerCache(id) {
  const key = String(id);
  if (_trailerCache.has(key)) return _trailerCache.get(key);
  try {
    const raw = localStorage.getItem(_TRAILER_LS_PREFIX + key);
    if (raw !== null) {
      const saved = JSON.parse(raw);
      if (saved?.none && Date.now() - saved.none > TRAILER_MISSING_TTL_MS) return undefined;
      const value = saved?.id ? saved : null;
      _trailerCache.set(key, value);
      return value;
    }
  } catch { /* storage may be unavailable */ }
  return undefined; // not yet known
}

function _writeTrailerCache(id, value) {
  const key = String(id);
  _trailerCache.set(key, value);
  try { localStorage.setItem(_TRAILER_LS_PREFIX + key, JSON.stringify(value || { none: Date.now() })); } catch { /* ignore */ }
}

// AniList ids can carry stray whitespace, which the embedded player rejects.
function normalizeTrailer(trailer) {
  const id = String(trailer?.id || "").trim();
  if (!/^[\w-]{5,24}$/.test(id)) return null;
  return { id, site: String(trailer.site || "youtube").trim().toLowerCase() };
}

function fetchAniListTrailers(ids) {
  // One request at a time; a caller that arrives meanwhile asks for what is
  // still missing afterwards instead of being turned away.
  const run = () => requestAniListTrailers(ids);
  _trailerQueue = _trailerQueue.then(run, run);
  return _trailerQueue;
}

async function requestAniListTrailers(ids) {
  const need = [...new Set(ids.map(String))].filter((id) => _readTrailerCache(id) === undefined).slice(0, 50);
  if (!need.length) return;
  // A failed lookup says nothing about the trailer: leave it out for this visit
  // only, and never write it down as "has none".
  const skipForNow = () => need.forEach((id) => _trailerCache.set(id, null));
  // Through our own proxy, never straight to AniList: the browser cannot read
  // that response (no Access-Control-Allow-Origin), so a direct call is a
  // guaranteed CORS failure that only ever produced console noise.
  try {
    const res = await fetch(`/api/anilist/trailers?ids=${need.map(Number).join(",")}`);
    const json = res.ok ? await res.json() : null;
    if (!json?.ok) { skipForNow(); return; }
    const found = new Map((json.media || []).map((media) => [String(media.id), normalizeTrailer(media.trailer)]));
    need.forEach((id) => _writeTrailerCache(id, found.get(id) || null));
  } catch {
    skipForNow();
  }
}

// ── AniList per-show extras: HQ banner backdrop + per-episode titles/thumbnails
const _showExtrasCache = new Map();     // anilistId -> { banner, episodes:[{title,thumbnail}] }
const _showExtrasInFlight = new Map();
// v3 adds the source identity to every cached episode-metadata payload. Earlier
// cache rows could be written while a lightweight route object was being replaced
// by its canonical catalog twin, then replay Season 1 titles onto a later season.
const SHOW_EXTRAS_CACHE_PREFIX = "zenkaitv:show-extras:v3:";
const SHOW_EXTRAS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SHOW_EXTRAS_MISSING_EPISODE_RETRY_MS = 5 * 60 * 1000;
const _showExtrasMissingEpisodeAttemptAt = new Map();
// When the names of a title were last asked for in vain, and the titles that lack
// nothing but the second provider (Jikan), which has a pause of its own.
const _showExtrasFailedAt = new Map();
const _showExtrasOnlyPaused = new Set();
// A title can gain its AniList id between two lookups, so it goes by both.
const showExtrasKeys = (show) => [show?.anilistId, show?.malId && `mal-${show.malId}`].filter(Boolean).map(String);
const ANIME_METADATA_CACHE_PREFIX = "zenkaitv:anime-metadata:v2:";
const DESCRIPTION_ES_CACHE_PREFIX = "zenkaitv:description-es:v2:";
const descriptionTranslationFlights = new Map();

function cachedSpanishDescription(show, source) {
  if (show._descriptionEsSource === source && show.descriptionEs) return show.descriptionEs;
  const key = DESCRIPTION_ES_CACHE_PREFIX + String(show.anilistId || show.malId || show.id || show.title);
  try {
    const cached = JSON.parse(localStorage.getItem(key) || "null");
    if (cached?.source === source && cached.text) {
      show.descriptionEs = cached.text;
      show._descriptionEsSource = source;
      return cached.text;
    }
  } catch { /* Private browsing and small TV storage may block this cache. */ }
  return "";
}

async function fetchSpanishDescription(show, source) {
  const isMovie = /^(?:MOVIE|FILM)$/i.test(String(show.format || show.type || ""));
  let localizedOverview = "";
  if (show.tmdbId && !isMovie) {
    try {
      const response = await fetchWithTimeout(`/api/tmdb/tv?id=${encodeURIComponent(show.tmdbId)}&lang=es`, {}, 12000);
      const payload = response.ok ? await response.json() : null;
      const overview = cleanDescription(payload?.show?.overview || "", Infinity);
      if (overview && overview.toLocaleLowerCase() !== source.toLocaleLowerCase()) {
        localizedOverview = overview;
        if (overview.length >= source.length * 0.9) return overview;
      }
    } catch { /* A localized TMDB synopsis is optional; translation remains available. */ }
  }
  try {
    const response = await fetchWithTimeout(TRANSLATE_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: source, from: /[\u3040-\u30ff\u3400-\u9fff]/.test(source) ? "ja" : "en", to: "es", mode: "description" })
    }, 28000);
    const payload = response.ok ? await response.json() : null;
    const translated = cleanDescription(payload?.translatedText || "", Infinity);
    if (!payload?.ok || !translated || translated.toLocaleLowerCase() === source.toLocaleLowerCase()) {
      throw new Error("Spanish description unavailable");
    }
    return translated;
  } catch (error) {
    if (localizedOverview) return localizedOverview;
    throw error;
  }
}

let watchDescriptionExpanded = false;
let watchDescriptionRenderId = 0;

function updateWatchDescriptionToggle() {
  const node = document.querySelector("#watchDescription");
  const toggle = document.querySelector("#watchDescriptionToggle");
  if (!node || !toggle) return;
  node.classList.remove("is-expanded");
  const hasMore = Boolean(node.textContent.trim()) && node.scrollHeight > node.clientHeight + 2;
  node.classList.toggle("is-expanded", hasMore && watchDescriptionExpanded);
  const wasHidden = toggle.hidden;
  toggle.hidden = !hasMore;
  toggle.textContent = t(hasMore && watchDescriptionExpanded ? "seeLess" : "seeMore");
  toggle.setAttribute("aria-expanded", String(hasMore && watchDescriptionExpanded));
  if (wasHidden !== toggle.hidden && overlay && !overlay.hidden) refreshFocusables();
}

function setWatchDescriptionText(node, value, language) {
  node.textContent = value;
  node.lang = language;
  const renderId = ++watchDescriptionRenderId;
  requestAnimationFrame(() => {
    if (renderId === watchDescriptionRenderId && overlay && !overlay.hidden) updateWatchDescriptionToggle();
  });
}

function renderWatchDescription(show) {
  const node = document.querySelector("#watchDescription");
  if (!node || !show) return;
  const source = cleanDescription(show.description || "", Infinity);
  if (state.appLanguage === "es" && /^animeav1-/.test(String(show.catalogAnimeId || show.id || "")) &&
      source.endsWith("…") && !show._fullDescriptionResolved) {
    setWatchDescriptionText(node, t("descriptionLoading"), "es");
    return;
  }
  if (!source || state.appLanguage !== "es") {
    setWatchDescriptionText(node, stripDescriptionCredit(source), "en");
    return;
  }
  const cached = cachedSpanishDescription(show, source);
  if (cached) {
    setWatchDescriptionText(node, stripDescriptionCredit(cached), "es");
    return;
  }
  if (Date.now() < Number(show._descriptionEsRetryAt || 0)) {
    setWatchDescriptionText(node, stripDescriptionCredit(source), "en");
    return;
  }
  setWatchDescriptionText(node, t("descriptionLoading"), "es");
  const key = `${show.anilistId || show.malId || show.id}:${source}`;
  if (!descriptionTranslationFlights.has(key)) {
    const flight = fetchSpanishDescription(show, source)
      .then((text) => {
        show.descriptionEs = text;
        show._descriptionEsSource = source;
        try {
          localStorage.setItem(
            DESCRIPTION_ES_CACHE_PREFIX + String(show.anilistId || show.malId || show.id || show.title),
            JSON.stringify({ source, text })
          );
        } catch { /* The in-memory translation still works. */ }
        return text;
      })
      .finally(() => descriptionTranslationFlights.delete(key));
    descriptionTranslationFlights.set(key, flight);
  }
  descriptionTranslationFlights.get(key).then((text) => {
    if (state.appLanguage !== "es" || state.activeShow?.id !== show.id ||
        cleanDescription(state.activeShow.description || "", Infinity) !== source) return;
    setWatchDescriptionText(node, stripDescriptionCredit(text), "es");
  }).catch(() => {
    show._descriptionEsRetryAt = Date.now() + 60000;
    if (state.appLanguage !== "es" || state.activeShow?.id !== show.id ||
        cleanDescription(state.activeShow.description || "", Infinity) !== source) return;
    setWatchDescriptionText(node, stripDescriptionCredit(source), "en");
  });
}

async function hydrateFullShowDescription(show) {
  const catalogId = String(show.catalogAnimeId || show.id || "");
  if (!/^animeav1-/.test(catalogId) ||
      !String(show.description || "").endsWith("…") ||
      show._fullDescriptionResolved || show._fullDescriptionPending) return;
  show._fullDescriptionPending = true;
  try {
    const params = new URLSearchParams({ id: catalogId });
    if (show.anilistId) params.set("anilistId", String(show.anilistId));
    if (show.malId) params.set("malId", String(show.malId));
    const response = await fetchWithTimeout(`/api/description?${params}`, {}, 7000);
    const payload = response.ok ? await response.json() : null;
    const description = cleanDescription(payload?.description || "", Infinity);
    if (description.length > String(show.description || "").length) show.description = description;
  } catch { /* Canonical metadata and the catalog preview remain available. */ }
  finally {
    show._fullDescriptionResolved = true;
    show._fullDescriptionPending = false;
    if (state.activeShow?.id === show.id && overlay && !overlay.hidden) renderWatchDescription(show);
  }
}
const ANIME_METADATA_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function readAnimeMetadataCache(key) {
  try {
    const cached = JSON.parse(localStorage.getItem(ANIME_METADATA_CACHE_PREFIX + key) || "null");
    if (!cached || Date.now() - Number(cached.savedAt || 0) > ANIME_METADATA_CACHE_TTL_MS) {
      localStorage.removeItem(ANIME_METADATA_CACHE_PREFIX + key);
      return null;
    }
    return cached.data || null;
  } catch {
    return null;
  }
}

function writeAnimeMetadataCache(key, data) {
  try {
    localStorage.setItem(ANIME_METADATA_CACHE_PREFIX + key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch { /* TV WebViews may have a small storage quota. */ }
}

function readShowExtrasCache(key) {
  try {
    const cached = JSON.parse(localStorage.getItem(SHOW_EXTRAS_CACHE_PREFIX + key) || "null");
    if (!cached || Date.now() - Number(cached.savedAt || 0) > SHOW_EXTRAS_CACHE_TTL_MS) {
      if (cached) localStorage.removeItem(SHOW_EXTRAS_CACHE_PREFIX + key);
      return null;
    }
    return cached.data || null;
  } catch {
    return null;
  }
}

function writeShowExtrasCache(key, data) {
  try {
    localStorage.setItem(SHOW_EXTRAS_CACHE_PREFIX + key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch { /* Keep the in-memory cache when TV storage is full. */ }
}

function canonicalMetadataTitleKey(value) {
  const roman = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
  return String(value || "").normalize("NFKC").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(\d+)(?:st|nd|rd|th)\s+(?:season|temporada)\b/g, "season $1")
    .replace(/\btemporada\s+(\d+)\b/g, "season $1")
    .replace(/\b(movie|film|chapter)\s+(viii|vii|iii|vi|iv|ii|ix|x|v|i)\b/g, (_, kind, n) => `${kind} ${roman[n]}`)
    .replace(/\bseason\s+(viii|vii|iii|vi|iv|ii|ix|x|v|i)\b/g, (_, n) => `season ${roman[n]}`)
    .replace(/\s+(viii|vii|iii|vi|iv|ii|ix|x|v)\s*$/g, (_, n) => ` season ${roman[n]}`)
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function canonicalMetadataCandidateScore(show, entry, provider = "anilist") {
  if (!show || !entry) return 0;
  const isJikan = provider === "jikan";
  const candidateId = isJikan ? entry.mal_id : entry.id;
  const knownId = isJikan ? show.malId : show.anilistId;
  if (knownId) return String(knownId) === String(candidateId) ? 120 : 0;
  if (!isJikan && show.malId && entry.idMal) {
    return String(show.malId) === String(entry.idMal) ? 120 : 0;
  }
  const names = isJikan
    ? [entry.title, entry.title_english, entry.title_japanese, ...(entry.titles || []).map(t => t.title), ...(entry.title_synonyms || [])]
    : [entry.title?.romaji, entry.title?.english, entry.title?.native, ...(entry.synonyms || [])];
  const wanted = [show.romajiTitle, show.title, show.englishTitle, show.nativeTitle].filter(Boolean);
  const format = String(isJikan ? entry.type : entry.format).toUpperCase();
  const primary = canonicalMetadataTitleKey(names.find(Boolean));
  const requested = canonicalMetadataTitleKey(wanted[0]);
  const primarySeason = Number(primary.match(/\bseason (\d+)\b/)?.[1] || 1);
  const requestedSeason = Number(requested.match(/\bseason (\d+)\b/)?.[1] || 1);
  if (primarySeason !== requestedSeason) return 0;
  let best = 0;
  for (const title of wanted) {
    const a = canonicalMetadataTitleKey(title);
    if (!a) continue;
    for (const name of names.filter(Boolean)) {
      const b = canonicalMetadataTitleKey(name);
      const aSeason = Number(a.match(/\bseason (\d+)\b/)?.[1] || 1);
      const bSeason = Number(b.match(/\bseason (\d+)\b/)?.[1] || 1);
      if (aSeason !== bSeason) continue;
      const aMovie = a.match(/\b(?:movie|film|chapter) (\d+|iii|ii|iv|i)\b/);
      const bMovie = b.match(/\b(?:movie|film|chapter) (\d+|iii|ii|iv|i)\b/);
      if (aMovie && format && format !== "MOVIE") continue;
      if (aMovie && bMovie && aMovie[1] !== bMovie[1]) continue;
      if (a.replace(/ /g, "") === b.replace(/ /g, "")) best = Math.max(best, 112);
      // A numbered movie may omit its number in the canonical title. Require
      // MOVIE plus an exact distinctive subtitle; never match the franchise alone.
      if (format === "MOVIE" && /[:|]/.test(title) && aMovie) {
        const withoutNumber = a.replace(aMovie[0], "").replace(/\s+/g, " ").trim();
        if (withoutNumber.replace(/ /g, "") === b.replace(/ /g, "")) best = Math.max(best, 110);
      }
      if (!aMovie && !bMovie) {
        best = Math.max(best, titleMatchScore({ title: a }, { title: b }));
      }
    }
  }
  return best;
}

function canonicalMetadataIdentityMatches(show, payload = {}) {
  if (!show || !payload) return false;
  const currentAniListId = String(show.anilistId || "");
  const currentMalId = String(show.malId || "");
  const mediaAniListId = String(payload.media?.id || "");
  const mediaMalId = String(payload.media?.idMal || "");
  const jikanMalId = String(payload.jikan?.mal_id || "");
  if (currentAniListId && mediaAniListId && currentAniListId !== mediaAniListId) return false;
  if (!currentAniListId && currentMalId && mediaMalId && currentMalId !== mediaMalId) return false;
  if (!mediaAniListId && currentMalId && jikanMalId && currentMalId !== jikanMalId) return false;
  if (mediaMalId && jikanMalId && mediaMalId !== jikanMalId) return false;
  if (!currentAniListId && !currentMalId) {
    if (payload.media && canonicalMetadataCandidateScore(show, payload.media) < 65) return false;
    if (!payload.media && payload.jikan && canonicalMetadataCandidateScore(show, payload.jikan, "jikan") < 65) return false;
  }
  return true;
}

function applyCanonicalAnimeMetadata(show, payload = {}) {
  if (!canonicalMetadataIdentityMatches(show, payload)) return false;
  const media = payload.media || null;
  const jikan = payload.jikan || null;
  if (media) {
    show.anilistId = media.id || show.anilistId;
    show.malId = media.idMal || show.malId;
    show.romajiTitle = media.title?.romaji || show.romajiTitle || "";
    show.englishTitle = media.title?.english || show.englishTitle || "";
    show.nativeTitle = media.title?.native || show.nativeTitle || "";
    // CN / KR / TW donghua and aeni. Their "romaji" is a transliteration of
    // Chinese or Korean, which reads as nonsense to most viewers - see
    // getShowTitle().
    show.countryOfOrigin = media.countryOfOrigin || show.countryOfOrigin || "";
    show.image = hqImage(media.coverImage?.extraLarge || media.coverImage?.large || show.image || "");
    show.banner = media.bannerImage || show.banner || "";
    show.highQualityBackground = media.bannerImage || show.highQualityBackground || "";
    show.description = cleanDescription(media.description || show.description || "", Infinity);
    show.genres = Array.isArray(media.genres) && media.genres.length ? media.genres : show.genres;
    show.genre = show.genres?.[0] || show.genre;
    show.score = media.averageScore || show.score;
    show.totalEpisodes = media.episodes || show.totalEpisodes;
    show.status = media.status || show.status;
    show.format = media.format || show.format;
    show.duration = media.duration || show.duration;
    show.year = media.seasonYear || media.startDate?.year || show.year;
    show.studios = (media.studios?.nodes || []).map((studio) => studio.name).filter(Boolean);
    // Structured image/title fields for the ImageResolver (kept alongside the
    // legacy flat fields so existing code is untouched).
    show.synonyms = Array.isArray(media.synonyms) && media.synonyms.length ? media.synonyms : (show.synonyms || []);
    show.seasonYear = media.seasonYear || media.startDate?.year || show.seasonYear || show.year;
    show.coverImage = hqImage(media.coverImage?.large || show.coverImage || show.image || "");
    show.coverImageLarge = hqImage(media.coverImage?.extraLarge || media.coverImage?.large || show.coverImageLarge || show.image || "");
    show.bannerImage = media.bannerImage || show.bannerImage || show.banner || "";
  }
  if (jikan) {
    show.malId = jikan.mal_id || show.malId;
    show.jikanImage = jikan.images?.webp?.large_image_url || jikan.images?.jpg?.large_image_url || "";
    if (!show.image) show.image = show.jikanImage;
    if (!show.highQualityBackground && !show.banner) show.jikanBackground = show.jikanImage;
    if (!show.description || show.description.length < 60) show.description = cleanDescription(jikan.synopsis || show.description || "", Infinity);
    if (!show.score && jikan.score) show.score = Math.round(Number(jikan.score) * 10);
    if (!media) {
      show.romajiTitle = jikan.title || show.romajiTitle;
      show.englishTitle = jikan.title_english || show.englishTitle;
      show.nativeTitle = jikan.title_japanese || show.nativeTitle;
      show.format = jikan.type || show.format;
      show.year = jikan.year || jikan.aired?.prop?.from?.year || show.year;
      show.coverImageLarge = hqImage(show.jikanImage || show.coverImageLarge || "");
    }
    show.malRank = jikan.rank || show.malRank;
    show.popularity = jikan.popularity || show.popularity;
    show.studios = show.studios?.length
      ? show.studios
      : (jikan.studios || []).map((studio) => studio.name).filter(Boolean);
    show.producers = (jikan.producers || []).map((producer) => producer.name).filter(Boolean);
    if ((!show.genres || !show.genres.length || show.genres.every((genre) => String(genre).toLowerCase() === "anime"))) {
      show.genres = (jikan.genres || []).map((genre) => genre.name).filter(Boolean);
      show.genre = show.genres[0] || show.genre;
    }
  }
  show.status = effectiveShowStatus(show);
  return true;
}

function hasBakedCanonicalMetadata(show) {
  return /^animeav1-/.test(String(show?.catalogAnimeId || ""))
    && Boolean(show.anilistId && show.malId && show.tmdbId && show._artworkPinned)
    && String(show.description || "").length >= 100
    && Number(show.year) > 0 && Number(show.score) > 0
    && Array.isArray(show.genres) && show.genres.length > 0
    && Array.isArray(show.studios) && show.studios.length > 0;
}

async function hydrateCanonicalAnimeMetadata(show, options = {}) {
  if (!show || show._canonicalMetadataLoaded) return show;
  // The daily catalog already carries the verified identity, synopsis, studio,
  // rating and artwork. AniList then Jikan would only delay this title's own
  // episode and image requests; missing fields still take the existing path.
  if (hasBakedCanonicalMetadata(show)) {
    show._canonicalMetadataLoaded = true;
    return show;
  }
  const reportProgress = () => {
    try { options.onProgress?.(show); } catch { /* rendering progress is optional */ }
  };
  // Waiting out the backoff from a previous empty result - see the tail of this
  // function.
  if (show._canonicalMetadataNextTry && Date.now() < show._canonicalMetadataNextTry) return show;
  const cacheKey = show.anilistId
    ? `anilist-${show.anilistId}`
    : `title-${normalizeTitle(show.romajiTitle || show.title)}`;
  const cached = readAnimeMetadataCache(cacheKey);
  if (cached) {
    if (applyCanonicalAnimeMetadata(show, cached)) {
      show._canonicalMetadataLoaded = true;
      reportProgress();
      return show;
    }
    // A response cached before the route object gained its stable ids belongs to
    // another title/season. Drop it and continue to the canonical endpoint.
    try { localStorage.removeItem(ANIME_METADATA_CACHE_PREFIX + cacheKey); } catch { /* storage unavailable */ }
  }

  let media = null;
  try {
    const endpoint = show.anilistId
      ? `/api/anilist/media?id=${encodeURIComponent(show.anilistId)}`
      : `/api/anilist/search?q=${encodeURIComponent(show.romajiTitle || show.title || "")}`;
    const payload = await fetchMetadataJson(endpoint, 8000);
    const candidates = [payload?.media, ...(Array.isArray(payload?.results) ? payload.results : [])]
      .filter(Boolean)
      .map((entry) => ({
        entry,
        score: canonicalMetadataCandidateScore(show, entry)
      }))
      .sort((a, b) => b.score - a.score);
    media = candidates[0]?.score >= 65 ? candidates[0].entry : null;
    if (media && !show.anilistId) {
      show.anilistMatchScore = candidates[0].score;
    }
    // AniList already carries the title, synopsis, genres, score, date and main
    // artwork. Paint that useful result immediately instead of holding all of it
    // behind the slower Jikan full-details request below.
    if (media && applyCanonicalAnimeMetadata(show, { media, jikan: null })) {
      reportProgress();
    }
  } catch { /* Jikan remains available below. */ }

  let malId = media?.idMal || show.malId;
  let jikan = null;
  if (!malId) {
    try {
      const payload = await fetchMetadataJson(`/api/jikan/search?q=${encodeURIComponent(show.romajiTitle || show.title || "")}`, 10000);
      const matches = Array.isArray(payload?.data) ? payload.data : [];
      const best = matches
        .map((entry) => ({
          entry,
          score: canonicalMetadataCandidateScore(show, entry, "jikan")
        }))
        .sort((a, b) => b.score - a.score)[0];
      if (best?.score >= 65) {
        malId = best.entry.mal_id;
        jikan = best.entry;
        if (applyCanonicalAnimeMetadata(show, { jikan })) reportProgress();
      }
    } catch { /* Animated fallback remains available. */ }
  }
  if (malId) {
    show.malId = malId;
    try {
      const payload = await fetchMetadataJson(`/api/jikan/full?id=${encodeURIComponent(malId)}`, 10000);
      jikan = payload?.data || jikan;
    } catch { /* Keep AniList metadata when Jikan is rate-limited. */ }
  }

  const data = { media, jikan };
  const metadataApplied = applyCanonicalAnimeMetadata(show, data);
  if ((media || jikan) && metadataApplied) {
    writeAnimeMetadataCache(cacheKey, data);
    show._canonicalMetadataLoaded = true;
    show._canonicalMetadataFails = 0;
    reportProgress();
  } else {
    // NOTHING came back - AniList cooling down after its own rate limit, the
    // MyAnimeList outage behind Jikan, or a timeout. Marking the show loaded here
    // pinned it empty for the rest of the session and it never asked again, which
    // is why a title with a perfectly good anilistId rendered as just "Movie" with
    // no year, score, genres or synopsis.
    //
    // Bounded the same way warmVisibleShowMetadata bounds its retries: back off,
    // then give up, so a title that genuinely has no match stops asking forever.
    show._canonicalMetadataFails = (show._canonicalMetadataFails || 0) + 1;
    if (show._canonicalMetadataFails >= 3) show._canonicalMetadataLoaded = true;
    else show._canonicalMetadataNextTry = Date.now() + 15000 * show._canonicalMetadataFails;
  }
  state.shows = state.shows.map((entry) => entry.id === show.id ? show : entry);
  return show;
}

// Non-blocking TMDB image enrichment. Falls through silently when TMDB is not
// configured or no confident match exists (the priority chains keep using
// AniList artwork in that case).
function enrichTmdbImages(show, options = {}) {
  if (typeof ImageResolver === "undefined" || !show) return Promise.resolve(show);
  const rememberArtworkAttempt = (enriched) => {
    if (enriched?._tmdbResolved) {
      show._tmdbResolved = true;
      show._tmdbLookupFailed = enriched._tmdbLookupFailed;
    }
    // Release cards are fresh copies of the catalog row on every render. A
    // no-match/error must survive that copy too, or repaint retries forever.
    const canonical = state.shows.find((entry) => entry.id === show.id);
    if (canonical && canonical !== show) {
      if (show._tmdbResolved) {
        canonical._tmdbResolved = true;
        canonical._tmdbLookupFailed = show._tmdbLookupFailed;
      }
      if (show._carouselResolveTried) canonical._carouselResolveTried = true;
    }
  };
  return Promise.resolve(ImageResolver.hydrateTmdbImages(show, { retry: options.retry === true })).then((enriched) => {
    rememberArtworkAttempt(enriched);
    if (!enriched || !enriched.tmdbId) return show;
    applyTmdbEpisodeMetadata(show);
    state.shows = state.shows.map((entry) => entry.id === show.id ? show : entry);
    if (options.refresh !== false) {
      scheduleSeasonArtworkWarm(show, state.activeShow?.id === show.id ? state.activeSeasonIndex : 0);
      if (state.activeShow?.id === show.id && !overlay?.hidden) {
        const seasons = getDetailSeasons(show);
        syncWatchHeading(show, null, seasons);
        renderEpisodeList(show, { seasons, franchiseReady: true });
      }
    }
    return show;
  }).catch(() => {
    rememberArtworkAttempt();
    return show;
  });
}

function usesContinuousGlobalEpisodeMetadata(show = {}) {
  if (!show || show.tmdbFranchiseFallback) return false;
  const providerRuns = [
    Number(show.totalEpisodes || 0),
    Number(show.episodeCount || 0),
    Number(show.latestAiredEp || show.episode || 0),
    Array.isArray(show.episodes) ? show.episodes.length : 0,
    ...(Array.isArray(show.seasons)
      ? show.seasons.map((season) => Array.isArray(season?.episodes) ? season.episodes.length : 0)
      : [])
  ];
  const longestProviderRun = Math.max(0, ...providerRuns);
  const tmdbEpisodeCount = (show.tmdbSeasons || [])
    .filter((season) => Number(season.season_number) > 0)
    .reduce((total, season) => total + Number(season.episode_count || 0), 0);
  const populatedProviderSeasons = (show.seasons || [])
    .filter((season) => Array.isArray(season?.episodes) && season.episodes.length);
  // Asked for every episode of a list: the title is read last, and once.
  if (!(longestProviderRun > 100 && tmdbEpisodeCount > 100 && populatedProviderSeasons.length <= 1)) return false;
  if (typeof SeasonNormalization === "undefined") return true;
  const title = show.romajiTitle || show.title || "";
  const self = usesContinuousGlobalEpisodeMetadata;
  if (self.title !== title) {
    self.title = title;
    self.season = Number(SeasonNormalization.parseTitle(title).seasonNumber || 1);
  }
  return self.season <= 1;
}

function requiresSeasonScopedEpisodeMetadata(show = {}) {
  if (usesContinuousGlobalEpisodeMetadata(show)) return false;
  const providerSeason = Number(show.seasonNumber || 0);
  return Boolean(
    show.isFranchiseEntry
    || show.canonicalSeasonNumber
    || show.canonicalSeasonPart
    || providerSeason > 1
    || (Array.isArray(show.seasons) && show.seasons.length > 1)
  );
}

function metadataSeasonNumber(show = {}) {
  const parsed = typeof SeasonNormalization !== "undefined"
    ? SeasonNormalization.parseTitle(show.romajiTitle || show.title || "")
    : {};
  return Number(
    show.canonicalSeasonNumber
    || show.seasonNumber
    || parsed.seasonNumber
    || 1
  ) || 1;
}

function applyTmdbEpisodeMetadata(show) {
  const tmdb = show?.tmdbEpisodesByNum;
  if (!tmdb || typeof tmdb !== "object") return;
  // A flat TMDB map has no season provenance. On a sequel/franchise object it
  // must never be copied into the flat streaming map, where S1E2 and S3E2 have
  // the same key. ensureSeasonStills() supplies the authoritative season-scoped
  // map for these entries; until then a generic title is better than a lie.
  if (requiresSeasonScopedEpisodeMetadata(show)) return;
  const merged = { ...(show.streamingEpisodesByNum || {}) };
  Object.entries(tmdb).forEach(([number, episode]) => {
    const existing = merged[number] || {};
    const tmdbTitle = String(episode?.title || "").trim();
    merged[number] = {
      ...episode,
      ...existing,
      episode: Number(number),
      title: existing.title && !/^(?:episode|ep)\s*\d+$/i.test(existing.title)
        ? existing.title
        : (tmdbTitle || existing.title || `Episode ${number}`),
      thumbnail: episode?.thumbnail || existing.thumbnail || "",
      aired: existing.aired || episode?.aired || ""
    };
  });
  show.streamingEpisodesByNum = merged;
  // Continuous series use a global TMDB episode map; a recent-source window
  // must not hide older arcs when the episode metadata is available.
  const continuous = (show.tmdbSeasons || []).filter(season => Number(season.season_number) > 0)
    .reduce((total, season) => total + Number(season.episode_count || 0), 0) > 100;
  if (continuous && SeasonNormalization.parseTitle(show.romajiTitle || show.title || "").seasonNumber <= 1) {
    mergeAiredEpisodeMetadata(show, Object.values(tmdb));
  }
}

function showExtrasIdentityMatches(show, data) {
  if (!show || !data) return false;
  const requestedAniListId = String(data.anilistId || "");
  const requestedMalId = String(data.malId || "");
  const currentAniListId = String(show.anilistId || "");
  const currentMalId = String(show.malId || "");
  if (requestedAniListId && currentAniListId && requestedAniListId !== currentAniListId) return false;
  if (requestedMalId && currentMalId && requestedMalId !== currentMalId) return false;
  return true;
}

function applyAniListExtras(show, data) {
  if (!showExtrasIdentityMatches(show, data)) return false;
  if (data.banner) show.banner = data.banner;               // high-res wide backdrop
  if (data.episodes && data.episodes.length) {
    show.streamingEpisodes = data.episodes;
    // AniList lists episodes newest-first and embeds the number in the title, so
    // key them by parsed episode number for reliable matching against our list.
    const scoped = requiresSeasonScopedEpisodeMetadata(show);
    const seasonNumber = metadataSeasonNumber(show);
    const byNum = {
      ...(scoped
        ? show.streamingEpisodesBySeasonNum?.[seasonNumber]
        : show.streamingEpisodesByNum || {})
    };
    data.episodes.forEach((e, index) => {
      const m = /episode\s*(\d+(?:\.\d+)?)/i.exec(e.title || "");
      const n = parseEpisodeNumber(e.episode ?? e.number ?? (m ? m[1] : index + 1));
      if (n !== null) {
        const existing = byNum[n] || {};
        byNum[n] = {
          ...e,
          ...existing,
          title: existing.title && !/^(?:episode|ep)\s*\d+$/i.test(existing.title)
            ? existing.title
            : (e.title || existing.title || `Episode ${n}`),
          thumbnail: existing.thumbnail || e.thumbnail || e.image || "",
          aired: existing.aired || e.aired || ""
        };
      }
    });
    if (scoped) {
      if (!show.streamingEpisodesBySeasonNum) show.streamingEpisodesBySeasonNum = {};
      show.streamingEpisodesBySeasonNum[seasonNumber] = byNum;
    } else {
      show.streamingEpisodesByNum = byNum;
    }
    mergeAiredEpisodeMetadata(show, data.episodes);
  }
  return true;
}

function mergeAiredEpisodeMetadata(show, metadata = []) {
  if (!show || show.adultSource || show.seasons?.length > 1) return;
  const season = show.seasons?.[0];
  const seasonNumber = Number(season?.season || show.seasonNumber || extractSeasonNumber(show.title, 1)) || 1;
  const episodes = new Map((season?.episodes || show.episodes || []).map(episode => [getCanonicalEpisodeNumber(episode), episode]));
  let latest = 0;
  // Entries get skipped for two very different reasons, and collapsing them is
  // what broke this. An entry dated in the FUTURE is genuinely unaired, so
  // `latest` is the truth. An entry with no usable date at all says nothing -
  // and counting it the same way turns "I could only date one episode" into
  // "only one episode aired". Mushoku Tensei S3 shipped 14 playable episodes
  // with a parseable date on just the first: latest came out 1, was written to
  // latestAiredEp, and getSeasonEpisodeLimit clamped the list to a single row.
  let undated = 0;
  let counted = 0;
  for (const entry of metadata) {
    const number = getCanonicalEpisodeNumber(entry);
    if (!Number.isFinite(number) || number < 0) continue;
    counted += 1;
    const aired = Date.parse(entry.aired || "");
    if (!Number.isFinite(aired)) { undated += 1; continue; }
    if (aired > Date.now()) continue;
    latest = Math.max(latest, number);
    const existing = episodes.get(number);
    episodes.set(number, existing && !existing.missing ? existing : {
      ...entry,
      season: seasonNumber,
      episode: number,
      needsResolve: true,
      anilistId: show.anilistId || null,
      malId: show.malId || null
    });
  }
  const merged = [...episodes.values()].sort((a, b) => getCanonicalEpisodeNumber(a, 0) - getCanonicalEpisodeNumber(b, 0));
  show.episodes = merged;
  if (season) season.episodes = merged;
  if (!latest) return;
  // Only authoritative when every entry could be dated - then anything above
  // `latest` was skipped for being in the future, which is exactly what the
  // clamp wants. With even one undated entry `latest` is a lower bound, and
  // publishing a lower bound here deletes real, playable episodes. The list we
  // already have still stands; it simply is not clamped by a guess.
  // ...and a feed that returned only a HANDFUL of rows is a PARTIAL feed, not
  // a short season. Jikan answers /episodes for Mushoku Tensei S3 with a single
  // dated row while the show is known to have 14, so `latest` came out 1 and a
  // 14-episode season rendered as one. `latest` is a ceiling only when the feed
  // accounted for essentially every episode the show is known to have; short of
  // that it is a lower bound, and neither field may be moved by it.
  const knownTotal = Number(show.totalEpisodes || show.anilistEpisodeCount || 0);
  const coversSeason = !(Number.isFinite(knownTotal) && knownTotal > 0) || counted >= knownTotal;
  if (!undated && coversSeason) {
    show.latestAiredEp = Math.max(Number(show.latestAiredEp) || 0, latest);
    show.episode = Math.max(Number(show.episode) || 0, latest);
  }
}

// Strip a leading "Episode 12 - " / "12 - " so the row shows the real title only.
function cleanEpisodeTitle(raw, num) {
  let t = String(raw || "").trim();
  t = t.replace(/^(episode|ep|cap[ií]tulo|cap)\s*\d+(?:\.\d+)?\s*(?:[-:–|]\s*)?/i, "")
       .replace(/^#?\d+(?:\.\d+)?\s*[-:–|]\s*/, "")
       .trim();
  return t || `Episode ${num}`;
}

function expectedPlayableMetadataEpisode(show = {}) {
  const providerEpisodes = Array.isArray(show.sourceEpisodeIds)
    ? show.sourceEpisodeIds
      .map(Number)
      .filter((number) => Number.isFinite(number) && number >= 0)
      .map((number) => number === 0 ? 1 : number)
    : [];
  return Math.max(0, Number(show.sourceEpisodeCount) || 0, ...providerEpisodes);
}

function showExtrasIncludeEpisode(data, expectedEpisode) {
  if (!expectedEpisode) return true;
  return Array.isArray(data?.episodes) && data.episodes.some((episode) =>
    Number(episode?.episode ?? episode?.number) === expectedEpisode
  );
}

async function fetchAniListShowExtras(show) {
  const id = show && show.anilistId;
  const malId = show && show.malId;
  if (!id && !malId) return;
  const key = String(id || `mal-${malId}`);
  const expectedEpisode = expectedPlayableMetadataEpisode(show);
  const memoryCached = _showExtrasCache.get(key);
  const stored = memoryCached || readShowExtrasCache(key);
  if (stored) {
    _showExtrasCache.set(key, stored);
    applyAniListExtras(show, stored);
    if (showExtrasIncludeEpisode(stored, expectedEpisode)) return stored;
  }
  if (_showExtrasInFlight.has(key)) {
    const data = await _showExtrasInFlight.get(key);
    if (data) applyAniListExtras(show, data);
    return data;
  }
  const missingEpisodeKey = `${key}:${expectedEpisode}`;
  const lastMissingAttempt = _showExtrasMissingEpisodeAttemptAt.get(missingEpisodeKey) || 0;
  if (stored && Date.now() - lastMissingAttempt < SHOW_EXTRAS_MISSING_EPISODE_RETRY_MS) return stored;
  if (expectedEpisode) _showExtrasMissingEpisodeAttemptAt.set(missingEpisodeKey, Date.now());

  const request = (async () => {
    const [aniResp, jikanResp] = await Promise.allSettled([
      // Same reason as the trailer lookup: a direct AniList call from the
      // browser is always a CORS failure. /api/anilist/media now carries
      // bannerImage and streamingEpisodes for exactly this.
      id ? fetchMetadataJson(`/api/anilist/media?id=${encodeURIComponent(id)}`, 8000) : Promise.resolve(null),
      malId ? fetchMetadataJson(
        `/api/jikan/episodes?id=${encodeURIComponent(malId)}${expectedEpisode ? `&episode=${encodeURIComponent(expectedEpisode)}` : ""}`,
        22000
      ) : Promise.resolve(null)
    ]);

    const media = (aniResp.status === "fulfilled" && aniResp.value && !aniResp.value.unavailable)
      ? aniResp.value.media
      : null;
    const jikanEps = (jikanResp.status === "fulfilled" && !jikanResp.value?.unavailable) ? jikanResp.value?.data : null;

    // "Unavailable" is no answer either: Jikan is down, or our server or this
    // browser is pausing it, perhaps because of another title.
    const failed = aniResp.status === "rejected" || jikanResp.status === "rejected"
      || Boolean(jikanResp.value?.unavailable);
    showExtrasKeys(show).forEach((name) => {
      if (failed) _showExtrasFailedAt.set(name, Date.now());
      else _showExtrasFailedAt.delete(name);
      if (failed && aniResp.status !== "rejected") _showExtrasOnlyPaused.add(name);
      else _showExtrasOnlyPaused.delete(name);
    });
    if (failed) _showExtrasMissingEpisodeAttemptAt.delete(missingEpisodeKey);

    if (!media && !jikanEps?.length) return;

    const mergedEpisodes = new Map();
    (Array.isArray(jikanEps) ? jikanEps : []).forEach((ep, index) => {
      const number = Number(ep.episode || index + 1) || index + 1;
      mergedEpisodes.set(number, {
        episode: number,
        title: ep.title || ep.title_japanese || `Episode ${number}`,
        titleJapanese: ep.title_japanese || "",
        aired: ep.aired || "",
        thumbnail: ep.thumbnail || ep.image || ""
      });
    });
    (media?.streamingEpisodes || []).forEach((ep, index) => {
      const match = /episode\s*(\d+)/i.exec(ep.title || "");
      const number = Number(match ? match[1] : index + 1) || index + 1;
      const existing = mergedEpisodes.get(number) || { episode: number, title: "" };
      mergedEpisodes.set(number, {
        ...existing,
        title: existing.title || ep.title || `Episode ${number}`,
        thumbnail: ep.thumbnail || existing.thumbnail || ""
      });
    });
    const data = {
      // Bind the response to the identity used to request it. Catalog replacement
      // deliberately mutates the open show object in place; without this token an
      // older in-flight request can land after that mutation and cross seasons.
      anilistId: media?.id || id || null,
      malId: media?.idMal || malId || null,
      banner: media?.bannerImage || "",
      episodes: Array.from(mergedEpisodes.values()).sort((a, b) => a.episode - b.episode)
    };

    if (failed) return data; // half an answer: use it, but do not remember it for a day
    _showExtrasCache.set(key, data);
    writeShowExtrasCache(key, data);
    if (showExtrasIncludeEpisode(data, expectedEpisode)) {
      _showExtrasMissingEpisodeAttemptAt.delete(missingEpisodeKey);
    }
    return data;
  })();
  _showExtrasInFlight.set(key, request);

  try {
    const data = await request;
    if (data) applyAniListExtras(show, data);
    return data;
  } catch {
    return undefined;
  } finally {
    _showExtrasInFlight.delete(key);
  }
}
