// Each provider: finding an anime in it and adding its servers.
// Part of client.js: same global scope, loaded before it, and only declarations.

// TIOANIME_API points at a separate Python service (default http://localhost:5000).
// When it is not reachable - the normal case in production - every lookup burned
// its full 4.2s/6.5s timeout, once per show, stalling enrichment and flooding the
// console. After a transport failure or a 5xx, skip TioAnime for a few minutes
// instead of retrying it for every title. A per-title 404 is NOT treated as an
// outage: that just means this show is not on TioAnime.
const TIOANIME_COOLDOWN_MS = 5 * 60 * 1000;
let _tioAnimeDownUntil = 0;
function tioAnimeIsDown() { return Date.now() < _tioAnimeDownUntil; }
function markTioAnimeDown() { _tioAnimeDownUntil = Date.now() + TIOANIME_COOLDOWN_MS; }

function sourceTitleValues(show = {}) {
  return [
    show.title,
    getShowTitle(show),
    show.romajiTitle,
    show.nativeTitle,
    show.englishTitle,
    show.sourceTitle,
    ...(show.aliases || []),
    ...(show.alternativeTitles || []),
    ...(show.synonyms || [])
  ].filter(Boolean);
}

function explicitSourceInstallmentIdentity(title = "") {
  const text = String(title || "");
  const seasonMatch = text.match(/\bseason\s*(\d+)\b/i) || text.match(/\b(\d+)(?:st|nd|rd|th)\s*season\b/i);
  if (seasonMatch && Number(seasonMatch[1]) > 1) return `season:${Number(seasonMatch[1])}`;
  const partMatch = text.match(/\bpart\s*(\d+)\b/i);
  if (partMatch && Number(partMatch[1]) > 1) return `part:${Number(partMatch[1])}`;
  return "";
}

function sourceInstallmentIdentityForShow(show = {}) {
  return sourceTitleValues(show).map(explicitSourceInstallmentIdentity).find(Boolean) || "";
}

function stripExplicitSourceInstallment(title = "") {
  return String(title || "")
    .replace(/\bseason\s*\d+\b/ig, " ")
    .replace(/\b\d+(?:st|nd|rd|th)\s*season\b/ig, " ")
    .replace(/\bpart\s*\d+\b/ig, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tioAnimeSearchCandidates(show = {}) {
  const candidates = sourceTitleValues(show);
  const expectedInstallment = sourceInstallmentIdentityForShow(show);
  const withCleaned = [];
  candidates.forEach((title) => {
    const installment = explicitSourceInstallmentIdentity(title);
    if (expectedInstallment && installment !== expectedInstallment) return;
    withCleaned.push(title);
    withCleaned.push(String(title).replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim());
    if (!expectedInstallment) withCleaned.push(stripSeasonFromTitle(title));
    tioAnimeSeasonTitleVariants(title).forEach((variant) => withCleaned.push(variant));
  });

  const seen = new Set();
  return withCleaned
    .map((title) => String(title || "").trim())
    .filter((title) => {
      if (title.length < 2) return false;
      const key = normalizeTitle(title);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8);
}

function tioAnimeSeasonTitleVariants(title = "") {
  const text = String(title || "").trim();
  if (!text) return [];
  const variants = new Set();
  const add = (value) => {
    const clean = String(value || "").replace(/\s+/g, " ").trim();
    if (clean) variants.add(clean);
  };
  const base = stripExplicitSourceInstallment(text);
  const seasonMatch = text.match(/\bseason\s*(\d+)\b/i) || text.match(/\b(\d+)(?:st|nd|rd|th)\s*season\b/i);
  const partMatch = text.match(/\bpart\s*(\d+)\b/i);
  if (base && seasonMatch) {
    const num = Number(seasonMatch[1]);
    const ordinal = ordinalSeasonLabel(num);
    add(`${base} ${num}`);
    add(`${base} season ${num}`);
    add(`${base} ${ordinal}`);
    add(`${base} ${ordinal} season`);
  }
  if (base && partMatch) {
    const num = Number(partMatch[1]);
    add(`${base} part ${num}`);
    add(`${base} ${num}`);
  }
  return [...variants];
}

function ordinalSeasonLabel(value) {
  const num = Number(value) || 0;
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  const suffix = num % 10 === 1 ? "st" : num % 10 === 2 ? "nd" : num % 10 === 3 ? "rd" : "th";
  return `${num}${suffix}`;
}

function tioAnimeSlugFromSearchPayload(data = {}) {
  return data.slug
    || data.anime?.slug
    || data.result?.slug
    || data.item?.slug
    || data.results?.[0]?.slug
    || data.items?.[0]?._slug
    || data.items?.[0]?.slug
    || "";
}

async function fetchTioAnimeSlugSearch(paramName, value, cacheKey) {
  if (!value || _tioAnimeMissCache.has(cacheKey)) return "";
  if (_tioAnimeSlugCache.has(cacheKey)) return _tioAnimeSlugCache.get(cacheKey);
  if (tioAnimeIsDown()) return "";
  if (_tioAnimeSlugInflight.has(cacheKey)) return _tioAnimeSlugInflight.get(cacheKey);
  const lookup = requestTioAnimeSlug(paramName, value, cacheKey);
  _tioAnimeSlugInflight.set(cacheKey, lookup);
  try {
    return await lookup;
  } finally {
    _tioAnimeSlugInflight.delete(cacheKey);
  }
}

async function requestTioAnimeSlug(paramName, value, cacheKey) {
  const qs = `${paramName}=${encodeURIComponent(value)}`;
  let res;
  try {
    res = await fetchWithTimeout(`/api/tioanime/search?${qs}`, { cache: "no-store" }, TIOANIME_SEARCH_TIMEOUT_MS);
  } catch (error) {
    markTioAnimeDown();
    return "";
  }
  if (!res.ok) {
    if (res.status >= 500) markTioAnimeDown();
    return "";
  }
  const data = await res.json();
  const slug = data.ok ? tioAnimeSlugFromSearchPayload(data) : "";
  if (slug) {
    _tioAnimeSlugCache.set(cacheKey, slug);
    return slug;
  }
  _tioAnimeMissCache.add(cacheKey);
  return "";
}

async function ensureTioAnimeSlugCatalog() {
  if (_tioAnimeSlugTitleMap) return _tioAnimeSlugTitleMap;
  if (!_tioAnimeSlugCatalogPromise) {
    _tioAnimeSlugCatalogPromise = fetchWithTimeout(TIOANIME_SLUGS_ENDPOINT, { cache: "no-store" }, 18000)
      .then((res) => res.ok ? res.json() : null)
      .then((payload) => {
        _tioAnimeSlugTitleMap = payload?.ok && payload.byTitle ? payload.byTitle : {};
        Object.entries(_tioAnimeSlugTitleMap).forEach(([key, slug]) => {
          if (key && slug) _tioAnimeSlugCache.set(`t:${key}`, slug);
        });
        return _tioAnimeSlugTitleMap;
      })
      .catch((error) => {
        console.warn("TioAnime slug catalog unavailable:", error);
        _tioAnimeSlugTitleMap = {};
        return _tioAnimeSlugTitleMap;
      });
  }
  return _tioAnimeSlugCatalogPromise;
}

function applyTioAnimeSlugFromMap(show, slugMap = _tioAnimeSlugTitleMap || {}) {
  if (!show || !slugMap) return null;
  if (show.tioAnimeSlug) return { slug: show.tioAnimeSlug, matchedTitle: show.tioAnimeSlugSource || show.title || "", key: "cached-show" };
  const expectedInstallment = sourceInstallmentIdentityForShow(show);
  for (const title of tioAnimeSearchCandidates(show)) {
    const key = normalizeTitle(title);
    const slug = slugMap[key];
    if (slug) {
      show.tioAnimeSlug = slug;
      show.tioAnimeSlugSource = title;
      _tioAnimeSlugCache.set(`t:${key}`, slug);
      return { slug, matchedTitle: title, key };
    }
    const strippedKey = normalizeTitle(stripSeasonFromTitle(title));
    if (!expectedInstallment && strippedKey && slugMap[strippedKey]) {
      show.tioAnimeSlug = slugMap[strippedKey];
      show.tioAnimeSlugSource = title;
      _tioAnimeSlugCache.set(`t:${strippedKey}`, show.tioAnimeSlug);
      return { slug: show.tioAnimeSlug, matchedTitle: title, key: strippedKey };
    }
  }
  // Fallback: squashed matching (ignores minor hyphens/spaces differences)
  for (const title of tioAnimeSearchCandidates(show)) {
    const key = normalizeTitle(title);
    const squashedKey = key.replace(/\s+/g, "");
    if (!squashedKey) continue;
    for (const [mapKey, mapSlug] of Object.entries(slugMap)) {
      if (mapKey.replace(/\s+/g, "") === squashedKey) {
        show.tioAnimeSlug = mapSlug;
        show.tioAnimeSlugSource = title;
        _tioAnimeSlugCache.set(`t:${mapKey}`, mapSlug);
        return { slug: mapSlug, matchedTitle: title, key: mapKey };
      }
    }
  }
  return null;
}

async function resolveTioAnimeSlugFromCatalog(show) {
  const slugMap = await ensureTioAnimeSlugCatalog();
  return applyTioAnimeSlugFromMap(show, slugMap);
}

// ── In-flight fetch deduplication ────────────────────────────────────────────
// Prevents duplicate parallel requests for the same URL.
// E.g. anilist/media?id=169580 called 4× simultaneously becomes 1 network hit.
const _inflightFetch = new Map();
function fetchDeduped(url, init) {
  const method = String(init?.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return fetch(url, init);

  const key = `${method}:${String(url)}`;
  let pending = _inflightFetch.get(key);
  if (!pending) {
    pending = fetch(url, init).finally(() => {
      if (_inflightFetch.get(key) === pending) _inflightFetch.delete(key);
    });
    _inflightFetch.set(key, pending);
  }
  // Response bodies are single-use. Every consumer gets its own clone while
  // still sharing the underlying network request.
  return pending.then((response) => typeof response?.clone === "function" ? response.clone() : response);
}

let visibleMetadataWarmGeneration = 0;
let visibleMetadataWarmActiveKey = "";
let latestMetadataWarmScheduled = false;

// Both workers re-check the generation on every iteration, so bumping it lands
// them after the show they are on rather than mid-cascade. Used to hand the
// browser's connections to a show the moment it is opened - see openShow.
function pauseVisibleMetadataWarm() {
  visibleMetadataWarmGeneration += 1;
  visibleMetadataWarmActiveKey = "";
}

// Warms requested while a show was open, replayed once it closes. Stored as
// IDs rather than show objects on purpose: the catalogue is still loading
// during a deep-link open, and mergeShows() replaces the objects wholesale -
// replaying stale ones would warm orphans that no card is bound to.
let _deferredMetadataWarm = null;

function resumeVisibleMetadataWarm() {
  const pending = _deferredMetadataWarm;
  _deferredMetadataWarm = null;
  if (!pending) return scheduleVisibleMetadataWarm(state.shows);
  const byId = new Map((state.shows || []).map((show) => [String(show.id || getShowKey(show)), show]));
  const shows = [...pending.ids].map((id) => byId.get(id)).filter(Boolean);
  scheduleVisibleMetadataWarm(shows.length ? shows : state.shows, pending.limit || HOME_INITIAL_CARD_LIMIT);
}

// A show can enter the catalogue twice. Before AniList resolves, getShowKey falls
// back to title:year:format, so the AnimeAV1 row (romaji title, slug, episodes) and
// the AniList row (English title, no slug) key differently and both survive
// mergeShows. Enrichment then stamps the AniList id onto the scraped row and the
// two finally agree - long after the merge ran. Measured on production: 30 such
// pairs in a 1227-title catalogue ("Mushoku Tensei III" / "Mushoku Tensei: Jobless
// Reincarnation Season 3", "Grand Blue Season 3" / "Grand Blue Dreaming Season 3",
// "Youjo Senki II" / "Saga of Tanya the Evil Season 2", ...).
//
// Re-merging collapses them, and keeps the best of both: mergeShows prefers the
// first row for image/banner/description (the scraped art) while the AniList row
// supplies title/metadata - so getShowTitle() can finally honour the english vs
// romaji preference, which a romaji-only scraped row could not.
function dedupeCatalogShows() {
  // Never while a show is open: mergeShows returns NEW objects, and state.activeShow
  // would be left pointing at one no longer in the catalogue.
  if (state.activeShow) return false;
  const shows = state.shows || [];
  if (shows.length < 2 || !catalogHasDuplicates(shows)) return false;
  state.shows = mergeShows(shows, Infinity);
  return true;
}

function warmVisibleShowMetadata(shows = state.shows, limit = HOME_INITIAL_CARD_LIMIT, alreadyRanked = false) {
  // Never warm the catalogue while a show is open. The warm fires ~80 requests
  // across two workers and a browser only opens about six connections per host,
  // so the show being looked at queued behind the catalogue at the CONNECTION
  // level - not in any application queue. Symptom: a detail page still reading
  // "Local source title." with no metadata and no episode list, while the network
  // log is full of 200s for other titles.
  //
  // openShow's generation bump alone is not enough: it stops workers already
  // running, but a warm is started from nine places and several are deferred by
  // seconds (load + 4s + idle). A direct load of /anime/<slug> opens the show
  // BEFORE any warm exists, so the bump had nothing to stop and the burst landed
  // on top of it anyway - which is exactly how this was reported. Hold the
  // request here instead, and replay it from closeShow.
  if (state.activeShow) {
    if (!_deferredMetadataWarm) _deferredMetadataWarm = { ids: new Set(), limit: 0 };
    (Array.isArray(shows) ? shows : []).forEach((show) => {
      if (show) _deferredMetadataWarm.ids.add(String(show.id || getShowKey(show)));
    });
    _deferredMetadataWarm.limit = Math.max(_deferredMetadataWarm.limit, limit || 0);
    return;
  }
  const providedShows = Array.isArray(shows) ? shows : [];
  // Catalog cards already have their baked poster and metadata. Warm only the
  // first few; the rest hydrate on open, leaving connections free for clicks.
  const warmLimit = Math.min(limit, state.route === "home" ? 2 : 4);
  const latestShows = alreadyRanked ? [] : buildLatestEpisodesList(warmLimit);
  const prioritized = [
    ...(state.route === "library" ? providedShows : latestShows),
    ...(state.route === "library" ? latestShows : providedShows)
  ];
  // Deduplicate by stable ID and cap at limit. Prioritise the first 20 on page
  // load so we don't fire 64× parallel hydrations at startup.
  const queue = [...new Map(
    prioritized
      .filter((show) => show)
      // Several release cards can refer to one series. Hydrate the catalog record.
      .map((show) => [String(show.id || getShowKey(show)), show._adultCatalogShow || show])
  ).values()].slice(0, warmLimit);
  const queueKey = `${state.route}:${queue.map((show) => String(show.id || getShowKey(show))).join(",")}`;
  if (visibleMetadataWarmActiveKey === queueKey) return;
  visibleMetadataWarmActiveKey = queueKey;
  const generation = ++visibleMetadataWarmGeneration;
  let cursor = 0;

  let changed = false;
  const worker = async () => {
    while (cursor < queue.length && generation === visibleMetadataWarmGeneration) {
      const show = queue[cursor++];
      if (!show || show._metadataPreloadComplete || show._metadataPreloadStarted || show.adultDetailsLoaded) continue;
      // The daily snapshot already has these cards' canonical identity and art.
      // Their episode extras still hydrate on open, where the user needs them.
      if (hasBakedCanonicalMetadata(show)) {
        show._metadataPreloadComplete = true;
        continue;
      }
      // Bounded retry. Previously a failure reset _metadataPreloadStarted, so a
      // show whose metadata kept failing (Jikan 429 / AniList 502 / TMDB 429) was
      // re-requested on EVERY render - effectively an endless request loop.
      // Back off after each failure, then stop asking altogether.
      if (show._metadataPreloadNextTry && Date.now() < show._metadataPreloadNextTry) continue;
      if ((show._metadataPreloadFails || 0) >= 3) continue;
      show._metadataPreloadStarted = true;
      try {
        if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) {
          await hydrateAdultShowDetails(show);
          if (generation !== visibleMetadataWarmGeneration) {
            show._metadataPreloadStarted = false;
            return;
          }
          await hydrateAdultCinematicArtwork(show);
          show.adultDetailsLoaded = true;
          show._metadataPreloadComplete = true;
        } else {
          await hydrateCanonicalAnimeMetadata(show);
          if (generation !== visibleMetadataWarmGeneration) {
            show._metadataPreloadStarted = false;
            return;
          }
          // refresh: false - this only fills in a card. With it on, every warmed
          // title also downloaded its season and episode pictures, unseen unless
          // the title is opened, and opening it warms them anyway.
          await Promise.allSettled([
            fetchAniListShowExtras(show),
            enrichTmdbImages(show, { refresh: false })
          ]);
          if (generation !== visibleMetadataWarmGeneration) {
            show._metadataPreloadStarted = false;
            return;
          }
          applyTmdbEpisodeMetadata(show);

          const isNativeSource = isAniPubShow(show) || isJimovShow(show);
          await Promise.allSettled([
            isAniPubShow(show)  ? hydrateAniPubEpisodes(show)  : Promise.resolve(show),
            isJimovShow(show)   ? hydrateJimovEpisodes(show)   : Promise.resolve(show),
            (!isNativeSource ? Promise.resolve(enrichShowFromAllSources(show)) : Promise.resolve(show)),
            hydrateShowAniListFranchise(show),
            hydrateAnimeAv1Slug(show)
          ]);
          show._metadataPreloadComplete = true;
        }
        changed = true;
      } catch (err) {
        show._metadataPreloadFails = (show._metadataPreloadFails || 0) + 1;
        // 30s, then 2min, then 8min - after 3 failures the show is left alone.
        show._metadataPreloadNextTry = Date.now() + 30000 * Math.pow(4, show._metadataPreloadFails - 1);
        show._metadataPreloadStarted = false;
      }
    }
  };

  // 2 concurrent workers — enough to keep the pipeline busy without
  // hammering external APIs (jikan 429s, anilist 502s seen in production).
  Promise.allSettled([worker(), worker()]).then(async () => {
    if (generation !== visibleMetadataWarmGeneration) return;
    visibleMetadataWarmActiveKey = "";
    // This batch may have stamped AniList ids onto scraped rows, which is what
    // reveals a duplicate pair. Collapse once per batch - never from render().
    // A collapsed pair took an id off the list, so its card is redrawn at once.
    if (dedupeCatalogShows()) renderNow();
    else if (changed) await renderCatalogInSteps();
  }).catch(() => {});
}

// Defer the visible-metadata warm until the browser is idle so its ~6-calls-per-
// show hydration cascade (AniList / TMDB / jkanime / tioanime — ~80 requests for
// the first screen) doesn't fight the critical /api/catalog fetch and the hero
// LCP image during the initial render. Cards already show catalog data; warming
// only upgrades posters/episode metadata afterward — a big Speed-Index win with
// no visible content lost. Opening a show before warming runs still works (it
// hydrates on demand via hydrateOpenShowDetails).
function scheduleVisibleMetadataWarm(shows = null, limit = HOME_INITIAL_CARD_LIMIT) {
  // Bootstrap, the cached catalog, and the release feed can arrive in one burst.
  // Read the latest cards when the idle slot runs so they share one warm-up.
  if (shows === null) {
    if (latestMetadataWarmScheduled) return;
    latestMetadataWarmScheduled = true;
  }
  const run = () => {
    if (shows === null) latestMetadataWarmScheduled = false;
    try {
      warmVisibleShowMetadata(shows ?? buildLatestEpisodesList(limit), limit, shows === null);
    } catch { /* optional metadata */ }
  };
  const idle = () => {
    if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 2500 });
    else window.setTimeout(run, 300);
  };
  // Wait for `load` (hero LCP image + critical resources done) before even
  // scheduling the idle warm, so the ~80-request hydration burst lands AFTER the
  // visual-complete window instead of competing inside it. Immediate clicks are
  // handled by openShow as soon as a title is selected.
  // 4s (was 45s): waiting for `load` already puts this burst after the LCP /
  // Speed-Index window, so the extra 45s bought no Lighthouse score -- it just
  // left posters and episode metadata un-upgraded for the best part of a minute.
  const defer = () => window.setTimeout(idle, 4000);
  if (document.readyState === "complete") defer();
  else window.addEventListener("load", defer, { once: true });
}

function warmTioAnimeSlugCatalog(shows = state.shows) {
  if (_tioAnimeSlugTitleMap) {
    (shows || []).forEach((show) => applyTioAnimeSlugFromMap(show, _tioAnimeSlugTitleMap));
    return;
  }
  if (_tioAnimeWarmStarted) return;
  _tioAnimeWarmStarted = true;
  ensureTioAnimeSlugCatalog()
    .then((slugMap) => {
      const currentShows = state.shows?.length ? state.shows : shows;
      (currentShows || []).forEach((show) => applyTioAnimeSlugFromMap(show, slugMap));
      const matched = (currentShows || []).filter((show) => show.tioAnimeSlug).length;
      if (matched) console.info(`Prepared TioAnime source matching for ${matched} anime.`);
    })
    .catch((error) => {
      _tioAnimeWarmStarted = false;
      console.warn("TioAnime slug warmup failed:", error);
    });
}

/**
 * Resolve and store show.tioAnimeSlug by calling the Python service.
 * Never throws — silently skips if the service is offline.
 */
async function hydrateTioAnimeSlug(show, options = {}) {
  if (!show || (show.tioAnimeSlugChecked && !options.force)) return show;
  try {
    const catalogMatch = await resolveTioAnimeSlugFromCatalog(show);
    if (catalogMatch?.slug) {
      show.tioAnimeSlug = catalogMatch.slug;
      show.tioAnimeSlugSource = catalogMatch.matchedTitle;
      _tioAnimeSlugCache.set(`t:${catalogMatch.key}`, catalogMatch.slug);
      show.tioAnimeSlugChecked = true;
      return show;
    }

    if (show.anilistId) {
      const idKey = `al:${show.anilistId}`;
      const idSlug = await fetchTioAnimeSlugSearch("id", show.anilistId, idKey);
      if (idSlug) {
        show.tioAnimeSlug = idSlug;
        show.tioAnimeSlugChecked = true;
        return show;
      }
    }

    for (const title of tioAnimeSearchCandidates(show)) {
      const titleKey = `t:${normalizeTitle(title)}`;
      const slug = await fetchTioAnimeSlugSearch("title", title, titleKey);
      if (slug) {
        show.tioAnimeSlug = slug;
        show.tioAnimeSlugSource = title;
        show.tioAnimeSlugChecked = true;
        return show;
      }
    }
  } catch (error) {
    console.warn("TioAnime search unavailable:", error);
  }
  show.tioAnimeSlugChecked = true;
  return show;
}

/**
 * Fetch TioAnime sources for a specific episode and merge them into the
 * episode's sourceOptions array so they appear in the source picker.
 */
async function attachTioAnimeSources(show, episode, options = {}) {
  if (!show || !episode) return;
  const verifiedFallback = getVerifiedFallbackSourceEpisode(show, episode, "tioanime");
  if (!verifiedFallback && !show.tioAnimeSlug) await hydrateTioAnimeSlug(show, { force: true });
  // AnimeAV1 and TioAnime commonly use the same title slug. The authoritative
  // source slug is a safe last candidate when TioAnime's directory snapshot has
  // not indexed a new movie or OVA yet (The Ribbon Hero is one such release).
  const slug = verifiedFallback?.providerAnimeSlug
    || show.tioAnimeSlug
    || animeAv1CatalogSlugForShow(show);
  if (!slug) {
    episode.tioAnimeSourcesChecked = true;
    return;
  }
  const epNum = verifiedFallback?.providerEpisodeId ?? episode.episode ?? episode.number;
  if (!epNum) {
    episode.tioAnimeSourcesChecked = true;
    return;
  }
  const cacheKey = `${slug}:${epNum}`;
  const forceRefresh = Boolean(options.forceRefresh);
  const cached = readEpisodeSourcePayloadCache(_tioAnimeEpisodeSourceCache, cacheKey);
  const coolingDown = tioAnimeIsDown() || playbackProviderIsCoolingDown("tioanime");
  if (cached && (!forceRefresh || coolingDown)) {
    mergeTioAnimeSourcesIntoEpisode(show, episode, cached, slug, epNum);
    episode.tioAnimeSourcesChecked = true;
    return;
  }
  if (episodeSourceRecentlyMissing("tioanime", cacheKey, forceRefresh) || coolingDown) {
    episode.tioAnimeSourcesChecked = true;
    return;
  }
  if (forceRefresh) _tioAnimeEpisodeSourceCache.delete(cacheKey);
  try {
    const inflightKey = forceRefresh ? `${cacheKey}:refresh` : cacheKey;
    let lookup = _tioAnimeEpisodeSourceInflight.get(inflightKey);
    if (!lookup) {
      lookup = fetchWithTimeout(
        `/api/tioanime/sources?slug=${encodeURIComponent(slug)}&episode=${encodeURIComponent(epNum)}${forceRefresh ? "&refresh=1" : ""}`,
        { cache: forceRefresh ? "no-store" : "default" }, TIOANIME_SOURCE_TIMEOUT_MS
      ).then(async (res) => {
        if (!res.ok) {
          rememberEpisodeSourceMiss("tioanime", cacheKey, res);
          deferPlaybackProviderOnFailure("tioanime", res);
          if (res.status >= 500) markTioAnimeDown();
          return null;
        }
        const data = await res.json();
        if (!data.ok || !Array.isArray(data.sources)) return null;
        return writeEpisodeSourcePayloadCache(_tioAnimeEpisodeSourceCache, cacheKey, data);
      }).finally(() => _tioAnimeEpisodeSourceInflight.delete(inflightKey));
      _tioAnimeEpisodeSourceInflight.set(inflightKey, lookup);
    }
    const data = await lookup;
    if (!data) {
      episode.tioAnimeSourcesChecked = true;
      return;
    }
    mergeTioAnimeSourcesIntoEpisode(show, episode, data, slug, epNum);
  } catch (error) {
    if (error?.name === "AbortError") return;
    markTioAnimeDown();
    console.warn("TioAnime episode sources unavailable:", error);
  }
  episode.tioAnimeSourcesChecked = true;
}

// Rank embed providers by ad behaviour so the player auto-selects ad-free hosts.
//   0 = ad-free / plays under iframe sandbox (no "Sandbox not allowed" wall)
//   1 = neutral / usually fine
//   2 = ad-walled (VOE, Netu/hqq, StreamSB) — block sandbox to force ads
function embedProviderRank(provider = "") {
  const p = String(provider).toLowerCase().replace(/[^a-z0-9]/g, "");
  const adFree  = ["upnshare", "animeav1unsbio", "mega", "mp4upload", "yourupload", "youupload", "okru", "ok", "streamwish", "filelions"];
  const adWalled = ["voe", "netu", "hqq", "streamsb", "embedsb", "sb", "dood", "doodstream", "filemoon", "vidhide", "mixdrop"];
  if (adFree.some(k => p.includes(k)))   return 0;
  if (adWalled.some(k => p.includes(k))) return 2;
  return 1;
}

function mergeTioAnimeSourcesIntoEpisode(show, episode, data, slug, epNum) {
  if (!episode || !Array.isArray(data?.sources)) return;
  const existing = new Set((episode.sourceOptions || []).map(s => s.videoUrl || s.externalUrl || s.url));
  const newOptions = data.sources
    .filter((s) => {
      const url = s.videoUrl || s.externalUrl || s.url || "";
      if (!url || existing.has(url) || isBlockedPlaybackSource(s)) return false;
      // Download pages cannot be handed to the built-in video player.
      if (/mega\.nz|mediafire\.com/i.test(url) || /^(?:mega|mediafire)\b/i.test(s.provider || "")) return false;
      existing.add(url);
      return true;
    })
    .map((s, index) => {
      const url = s.videoUrl || s.externalUrl || s.url || "";
      const direct = s.type === "direct";
      const rank = direct ? 0 : embedProviderRank(s.provider);
      return {
        id:          `tioanime-${normalizeTitle(s.provider || "source")}-${simpleHash(`${slug}:${epNum}:${s.provider || index}:${url}`)}`,
        label:       `TioAnime - ${s.provider || `Source ${index + 1}`}${rank === 2 ? " (ads)" : ""}`,
        provider:    s.provider || "TioAnime",
        type:        direct ? "direct" : "iframe",
        externalUrl: direct ? "" : url,
        videoUrl:    direct ? url : "",
        downloadUrl: "",
        streamResolver: null,
        siteUrl:     s.siteUrl || data.episodeUrl || `https://tioanime.com/ver/${slug}-${epNum}`,
        referer:     s.referer || s.referrer || s.siteUrl || data.episodeUrl || "https://tioanime.com/",
        providerAnimeSlug: slug,
        providerEpisodeId: epNum,
        mimeType:    s.mimeType || s.contentType || "",
        container:   s.container || "",
        codec:       s.codec || s.codecs || "",
        headers:     s.headers || null,
        sourceRank:  rank,
        adWalled:    rank === 2,
      };
    })
    // Ad-free first, ad-walled last; keep scraper order within a rank
    .sort((a, b) => a.sourceRank - b.sourceRank);

  if (newOptions.length > 0) {
    if (show && !show.tioAnimeSlug) {
      show.tioAnimeSlug = slug;
      show.tioAnimeSlugSource = "validated-episode-source";
    }
    episode.sourceOptions = [...(episode.sourceOptions || []), ...newOptions];
    episode.locked = false;
    episode.server = episode.server || "TioAnime";
  }

  if (data.mega?.length && !episode.downloadUrl) {
    episode.downloadUrl = data.mega[0];
  }
}

const animeYTEpisodeCache = new Map();
const animeYTEpisodeInflight = new Map();

function animeYTTarget(show, episode) {
  if (!show || !episode || !isScraperEnabled("animeyt")
    || (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show))
    || preferredWatchLanguageForEpisode(show, episode) !== "sub") return null;
  const season = getDetailSeasons(show).find(entry => entry.episodes?.some(candidate => (
    candidate === episode || (candidate.id && candidate.id === episode.id)
  )));
  const episodeSeason = Number(season?.canonicalSeasonNumber || season?.season || episode.canonicalSeason || episode.season || show.animeytSeason || 1);
  let target = show;
  if (show.animeytSeason && episodeSeason !== Number(show.animeytSeason)) {
    target = season?.relatedShowId ? findShowBySlugOrId(season.relatedShowId) : null;
  }
  if (!target?.animeytSlug || Number(target.animeytSeason) !== episodeSeason) return null;
  return { title: target.animeytSlug, season: episodeSeason, episode: getCanonicalEpisodeNumber(episode, 1) };
}

async function attachAnimeYTSources(show, episode, options = {}) {
  const target = animeYTTarget(show, episode);
  if (!target) return;
  const key = `${target.title}:${target.season}:${target.episode}:sub`;
  const cache = animeYTEpisodeCache.get(key);
  let lookup = cache && Date.now() - cache.ts < 60000 ? Promise.resolve(cache.data) : animeYTEpisodeInflight.get(key);
  if (!lookup && playbackProviderIsCoolingDown("animeyt")) return;
  if (!lookup) {
    lookup = (async () => {
      const url = new URL("/api/animeyt/sources", location.origin);
      Object.entries(target).forEach(([name, value]) => url.searchParams.set(name, String(value)));
      url.searchParams.set("language", "sub");
      const response = await fetchWithTimeout(url, { cache: options.forceRefresh ? "no-store" : "default", priority: options.priority || "auto" }, 9500);
      let data = null;
      if (response.ok) data = await response.json();
      else if (response.status !== 404) {
        deferPlaybackProviderOnFailure("animeyt", response);
        if (playbackProviderIsCoolingDown("animeyt")) return null;
        throw new Error(`AnimeYT source HTTP ${response.status}`);
      }
      animeYTEpisodeCache.set(key, { data, ts: Date.now() });
      while (animeYTEpisodeCache.size > 150) animeYTEpisodeCache.delete(animeYTEpisodeCache.keys().next().value);
      return data;
    })().catch(error => {
      if (error?.name !== "AbortError") console.warn("AnimeYT source unavailable; using existing providers:", error);
      return null;
    }).finally(() => animeYTEpisodeInflight.delete(key));
    animeYTEpisodeInflight.set(key, lookup);
  }
  try {
    const data = await lookup;
    // An Archive MP4 can beat the preferred HLS lookup by just one frame
    // yet leave the decoder waiting for seconds. Only join an already running
    // lookup for this exact episode. Never start a request or delay a retry.
    if (data?.ok && !episode._failedSourceIds?.size && !episode.animeAv1SourcesChecked
      && typeof _animeAv1EpisodeSourceInflight !== "undefined" && _animeAv1EpisodeSourceInflight.size
      && isScraperEnabled("animeav1") && data.sources?.some(source =>
        /^https:\/\/(?:[\w.-]+\.)?archive\.org\/[^?#]+\.mp4$/i.test(source.videoUrl || ""))) {
      const slug = episode.providerAnimeSlug || animeAv1ProviderSlugForShow(show);
      const lookupKey = slug && `${slug}:${getInventoryProviderEpisodeId(show, episode)}:SUB`;
      const pending = lookupKey && _animeAv1EpisodeSourceInflight.get(lookupKey);
      if (pending) await Promise.race([pending.catch(() => null), wait(40)]);
    }
    // A language/season switch must not merge a late response into its replacement.
    const current = animeYTTarget(show, episode);
    if (!current || `${current.title}:${current.season}:${current.episode}:sub` !== key || !data?.ok) return;
    const mediaUrl = source => {
      const url = source.videoUrl || source.externalUrl || "";
      return typeof originalStreamUrlFromProxy === "function" ? originalStreamUrlFromProxy(url) : url;
    };
    const confirmedUrls = new Set((data.sources || []).map(mediaUrl));
    // Another provider can expose the exact same Omega file first. Retain its
    // existing id/verification, but recognize the confirmed preferred mirror.
    episode.sourceOptions = (episode.sourceOptions || []).map(source => confirmedUrls.has(mediaUrl(source))
      ? { ...source, animeytPreferred: true } : source);
    const existing = new Set(episode.sourceOptions.map(mediaUrl));
    const existingIds = new Set((episode.sourceOptions || []).map(source => source.id));
    const sources = (data.sources || []).filter(source => source.videoUrl && !existing.has(source.videoUrl)
      && !existingIds.has(`animeyt-sub-${simpleHash(source.videoUrl)}`)).map(source => ({
      ...source, id: `animeyt-sub-${simpleHash(source.videoUrl)}`, label: `AnimeYT Sub - ${source.provider}`,
      externalUrl: "", siteUrl: data.siteUrl, referer: data.siteUrl, sourceRank: 0, adWalled: false,
      languageVersion: "sub", audioLanguage: "ja", subtitleLanguage: "es"
    }));
    episode.sourceOptions = [...(episode.sourceOptions || []), ...sources];
    if (sources.length) episode.locked = false;
  } catch (error) {
    console.warn("Could not apply AnimeYT source options:", error);
  }
}

// AnimeNeon is queried first because it exposes separate Sub, Latino, and
// Castellano releases. Its iframe URLs still pass through /api/resolve and the
// same media-byte verification used by every other regular provider.
const _animeNeonEpisodeSourceCache = new Map();
const _animeNeonEpisodeSourceInflight = new Map();
const ANIMENEON_SOURCE_TIMEOUT_MS = 8500;
const ANIMENEON_CLIENT_CACHE_TTL_MS = 10 * 60 * 1000;
const ANIMENEON_CLIENT_MISS_TTL_MS = 60 * 1000;
const ANIMENEON_CLIENT_STALE_TTL_MS = 15 * 1000;
let animeNeonSourceRequestSequence = 0;

const playbackProviderRetryAt = new Map();

function playbackProviderIsCoolingDown(provider) {
  let retryAt = playbackProviderRetryAt.get(provider) || 0;
  if (!retryAt) {
    try {
      retryAt = Number(sessionStorage.getItem("zenkai:provider-retry:" + provider)) || 0;
      if (retryAt > Date.now()) playbackProviderRetryAt.set(provider, retryAt);
      else if (retryAt) sessionStorage.removeItem("zenkai:provider-retry:" + provider);
    } catch { /* Session storage can be unavailable. */ }
  }
  if (retryAt > Date.now()) return true;
  playbackProviderRetryAt.delete(provider);
  return false;
}

function deferPlaybackProviderOnFailure(provider, response) {
  const status = Number(response?.status) || 0;
  if (status !== 403 && status !== 429 && status < 500) return;
  const retryAfter = String(response.headers?.get?.("retry-after") || "").trim();
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  const retryMs = Number.isFinite(seconds)
    ? seconds * 1000
    : Math.max(0, (Date.parse(retryAfter) || 0) - Date.now());
  const delayMs = Math.max(retryMs, status === 403 || status === 429 ? 60000 : 15000);
  const retryAt = Math.max(Date.now() + delayMs, playbackProviderRetryAt.get(provider) || 0);
  playbackProviderRetryAt.set(provider, retryAt);
  try { sessionStorage.setItem("zenkai:provider-retry:" + provider, String(retryAt)); } catch { /* Memory still covers this page. */ }
}

function animeNeonSearchCandidates(show = {}) {
  return animeAv1SearchCandidates(show).slice(0, 5);
}

function animeNeonEpisodeSourceCacheKey(show = {}, episode = {}, language = "sub") {
  const episodeNumber = getCanonicalEpisodeNumber(episode, 1);
  const titleKey = animeNeonSearchCandidates(show).map(normalizeTitle).filter(Boolean).join("|");
  return `${language}:${normalizeTitle(show.format || show.type || "")}:${Number(show.year || 0)}:${titleKey}:${episodeNumber}`;
}

async function fetchAnimeNeonEpisodeSources(show, episode, options = {}) {
  const language = preferredWatchLanguageForEpisode(show, episode);
  const episodeNumber = getCanonicalEpisodeNumber(episode, 1);
  const titles = animeNeonSearchCandidates(show);
  if (!titles.length || !Number.isFinite(Number(episodeNumber))) return null;
  const cacheKey = animeNeonEpisodeSourceCacheKey(show, episode, language);
  const cached = _animeNeonEpisodeSourceCache.get(cacheKey);
  const cacheTtl = cached?.data?.stale ? ANIMENEON_CLIENT_STALE_TTL_MS
    : cached?.data?.ok ? ANIMENEON_CLIENT_CACHE_TTL_MS : ANIMENEON_CLIENT_MISS_TTL_MS;
  if (!options.forceRefresh && cached && Date.now() - cached.ts < cacheTtl) return cached.data;
  if (playbackProviderIsCoolingDown("animeneon")) return cached?.data?.ok && Date.now() - cached.ts < cacheTtl ? cached.data : null;
  const inflightKey = options.forceRefresh ? `${cacheKey}:refresh` : cacheKey;
  if (_animeNeonEpisodeSourceInflight.has(inflightKey)) {
    return _animeNeonEpisodeSourceInflight.get(inflightKey);
  }
  const requestSequence = ++animeNeonSourceRequestSequence;
  const remember = (data) => {
    const current = _animeNeonEpisodeSourceCache.get(cacheKey);
    if (Number(current?.requestSequence || 0) > requestSequence) return current.data;
    _animeNeonEpisodeSourceCache.set(cacheKey, { data, ts: Date.now(), requestSequence });
    return data;
  };

  const lookup = (async () => {
    const endpoint = new URL("/api/animeneon/sources", location.origin);
    titles.forEach((title) => endpoint.searchParams.append("title", title));
    endpoint.searchParams.set("episode", String(episodeNumber));
    endpoint.searchParams.set("language", language);
    if (show.format || show.type) endpoint.searchParams.set("format", show.format || show.type);
    if (Number(show.year) > 0) endpoint.searchParams.set("year", String(Number(show.year)));
    if (options.forceRefresh) endpoint.searchParams.set("refresh", "1");
    const response = await fetchWithTimeout(
      endpoint,
      { cache: options.forceRefresh ? "no-store" : "default", priority: options.priority || "auto" },
      ANIMENEON_SOURCE_TIMEOUT_MS
    );
    if (!response.ok) {
      deferPlaybackProviderOnFailure("animeneon", response);
      if (response.status === 404) {
        return remember(null);
      }
      throw new Error(`AnimeNeon source request failed (${response.status})`);
    }
    const data = await response.json();
    const result = data?.ok && Array.isArray(data.sources) && data.sources.length ? data : null;
    return remember(result);
  })().finally(() => {
    if (_animeNeonEpisodeSourceInflight.get(inflightKey) === lookup) {
      _animeNeonEpisodeSourceInflight.delete(inflightKey);
    }
  });
  _animeNeonEpisodeSourceInflight.set(inflightKey, lookup);
  return lookup;
}

async function attachAnimeNeonSources(show, episode, options = {}) {
  if (!show || !episode || !isScraperEnabled("animeneon")) return;
  const language = preferredWatchLanguageForEpisode(show, episode);
  if (episode._animeNeonRequestedLanguage && episode._animeNeonRequestedLanguage !== language) {
    invalidateAnimeNeonLanguageSelection(show, episode);
  }
  const generation = Number(episode._animeNeonLanguageGeneration || 0);
  try {
    const data = await fetchAnimeNeonEpisodeSources(show, episode, options);
    if (
      generation !== Number(episode._animeNeonLanguageGeneration || 0)
      || language !== preferredWatchLanguageForEpisode(show, episode)
    ) return;
    if (data) mergeAnimeNeonSourcesIntoEpisode(show, episode, data);
  } catch (error) {
    if (error?.name === "AbortError") return;
    console.warn("AnimeNeon episode sources unavailable:", error);
  }
  episode._animeNeonRequestedLanguage = language;
  episode.animeNeonSourcesChecked = true;
}

function mergeAnimeNeonSourcesIntoEpisode(show, episode, data = {}) {
  if (!episode || !Array.isArray(data.sources)) return;
  const match = data.match || {};
  const existing = new Set((episode.sourceOptions || []).map((source) => source.videoUrl || source.externalUrl));
  const languageLabel = data.requestedLanguage === "spanish" ? "Espanol" : "Sub Espanol";
  const newOptions = data.sources
    .filter((source) => source.externalUrl && !existing.has(source.externalUrl))
    .map((source, index) => {
      const provider = source.provider || `Server ${index + 1}`;
      const rank = embedProviderRank(provider);
      return {
        id: `animeneon-${data.requestedLanguage || "sub"}-${normalizeTitle(provider)}-${simpleHash(`${match.slug || show.id}:${data.episode}:${provider}:${source.externalUrl}`)}`,
        label: `AnimeNeon ${languageLabel} - ${provider}`,
        provider,
        type: "iframe",
        externalUrl: source.externalUrl,
        videoUrl: "",
        downloadUrl: "",
        streamResolver: null,
        siteUrl: source.siteUrl || data.siteUrl || "https://animeneon.net/",
        referer: source.referer || data.siteUrl || "https://animeneon.net/",
        providerAnimeSlug: match.slug || "",
        providerEpisodeId: data.episode,
        sourceRank: rank,
        adWalled: rank === 2,
        languageVersion: data.requestedLanguage || "sub",
        audioLanguage: data.audio || (data.requestedLanguage === "spanish" ? "es" : "ja"),
        subtitleLanguage: data.subtitles || (data.requestedLanguage === "sub" ? "es" : "none")
      };
    })
    .sort((a, b) => a.sourceRank - b.sourceRank);

  if (newOptions.length) {
    episode.sourceOptions = [...(episode.sourceOptions || []), ...newOptions];
    episode.locked = false;
    episode.server = "AnimeNeon";
    episode.audioTracks = data.requestedLanguage === "spanish" ? ["spanish"] : ["japanese"];
    if (data.episodeTitle && (!episode.title || /^episode\s*\d+$/i.test(episode.title))) {
      episode.title = data.episodeTitle;
    }
    if (data.episodeImage && !episode.thumbnail) episode.thumbnail = data.episodeImage;
  }
}

// ── AnimeAV1 source integration ──────────────────────────────────────────────

const _animeAv1SlugCache = new Map();
const _animeAv1MissCache = new Map();
const _animeAv1SlugSearchInflight = new Map();
const _animeAv1EpisodeSourceCache = new Map();
const _animeAv1EpisodeSourceInflight = new Map();
let _animeAv1SlugCatalogPromise = null;
let _animeAv1SlugTitleMap = null;
const _animeAv1CompactTitleIndexes = new WeakMap();
let _animeAv1WarmStarted = false;
const ANIMEAV1_SEARCH_TIMEOUT_MS = 4200;
// The hosted origin allows seven seconds before its provider deadline. Let a
// late success reach the existing playback race while other providers compete.
const ANIMEAV1_SOURCE_TIMEOUT_MS = 9000;

function animeAv1SearchCandidates(show = {}) {
  const candidates = [
    show.title,
    getShowTitle(show),
    show.romajiTitle,
    show.nativeTitle,
    show.englishTitle,
    show.sourceTitle,
    // Only populated from an explicit PREQUEL/SEQUEL split-cour relation.
    // It is not a fuzzy title fallback: it identifies the provider title that
    // owns the absolute episode numbers for this cour.
    show.providerBaseTitle,
    ...(show.aliases || []),
    ...(show.alternativeTitles || []),
    ...(show.synonyms || [])
  ];
  const expanded = [];
  candidates.filter(Boolean).forEach((title) => {
    const clean = String(title).replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    expanded.push(title, clean);
    tioAnimeSeasonTitleVariants(title).forEach((variant) => expanded.push(variant));
  });
  const seen = new Set();
  return expanded.filter((title) => {
    const key = normalizeTitle(title);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 12);
}

function animeAv1SlugFromSearchPayload(data = {}) {
  return data.slug
    || data.anime?.slug
    || data.result?.slug
    || data.item?.slug
    || data.results?.[0]?.slug
    || data.items?.[0]?._slug
    || data.items?.[0]?.slug
    || "";
}

async function fetchAnimeAv1SlugSearch(paramName, value, cacheKey) {
  const missedAt = _animeAv1MissCache.get(cacheKey) || 0;
  if (!value || (missedAt && Date.now() - missedAt < 90 * 1000)) return "";
  if (_animeAv1SlugCache.has(cacheKey)) return _animeAv1SlugCache.get(cacheKey);

  // Rendering and prewarming can resolve the same title concurrently. Coalesce
  // those requests so one miss creates one 404 instead of a burst of identical
  // provider lookups.
  let lookup = _animeAv1SlugSearchInflight.get(cacheKey);
  if (!lookup) {
    lookup = (async () => {
      const qs = `${paramName}=${encodeURIComponent(value)}`;
      const res = await fetchWithTimeout(`/api/animeav1/search?${qs}`, { cache: "no-store" }, ANIMEAV1_SEARCH_TIMEOUT_MS);
      if (!res.ok) {
        // A title miss can be retried shortly after the daily source refresh. A
        // transport/5xx failure is transient and is never cached as "not found".
        if (res.status === 404) _animeAv1MissCache.set(cacheKey, Date.now());
        return "";
      }
      const data = await res.json();
      const slug = data.ok ? animeAv1SlugFromSearchPayload(data) : "";
      if (slug) _animeAv1SlugCache.set(cacheKey, slug);
      else _animeAv1MissCache.set(cacheKey, Date.now());
      return slug;
    })().finally(() => _animeAv1SlugSearchInflight.delete(cacheKey));
    _animeAv1SlugSearchInflight.set(cacheKey, lookup);
  }
  return lookup;
}

async function ensureAnimeAv1SlugCatalog() {
  if (_animeAv1SlugTitleMap) return _animeAv1SlugTitleMap;
  if (!_animeAv1SlugCatalogPromise) {
    _animeAv1SlugCatalogPromise = fetchWithTimeout(ANIMEAV1_SLUGS_ENDPOINT, { cache: "no-store" }, 16000)
      .then((res) => res.ok ? res.json() : null)
      .then((payload) => {
        _animeAv1SlugTitleMap = payload?.ok && payload.byTitle ? payload.byTitle : {};
        Object.entries(_animeAv1SlugTitleMap).forEach(([key, slug]) => {
          if (key && slug) _animeAv1SlugCache.set(`t:${key}`, slug);
        });
        return _animeAv1SlugTitleMap;
      })
      .catch((error) => {
        console.warn("AnimeAV1 slug catalog unavailable:", error);
        _animeAv1SlugTitleMap = {};
        return _animeAv1SlugTitleMap;
      });
  }
  return _animeAv1SlugCatalogPromise;
}

function applyAnimeAv1SlugFromMap(show, slugMap = _animeAv1SlugTitleMap || {}) {
  if (!show || !slugMap) return null;
  if (show.animeAv1Slug) return { slug: show.animeAv1Slug, matchedTitle: show.animeAv1SlugSource || show.title || "", key: "cached-show" };
  const candidates = animeAv1SearchCandidates(show).map(title => ({ title, key: normalizeTitle(title) }));
  for (const { title, key } of candidates) {
    const slug = slugMap[key];
    if (slug) {
      show.animeAv1Slug = slug;
      show.animeAv1SlugSource = title;
      _animeAv1SlugCache.set(`t:${key}`, slug);
      return { slug, matchedTitle: title, key };
    }
  }
  // Fallback: squashed matching (ignores minor hyphens/spaces differences)
  let compactTitles = _animeAv1CompactTitleIndexes.get(slugMap);
  if (!compactTitles) {
    compactTitles = new Map();
    for (const mapKey of Object.keys(slugMap)) {
      const compact = mapKey.replace(/\s+/g, "");
      if (!compactTitles.has(compact)) compactTitles.set(compact, mapKey);
    }
    _animeAv1CompactTitleIndexes.set(slugMap, compactTitles);
  }
  for (const { title, key } of candidates) {
    const squashedKey = key.replace(/\s+/g, "");
    if (!squashedKey) continue;
    const mapKey = compactTitles.get(squashedKey);
    if (mapKey !== undefined) {
      const mapSlug = slugMap[mapKey];
      show.animeAv1Slug = mapSlug;
      show.animeAv1SlugSource = title;
      _animeAv1SlugCache.set(`t:${mapKey}`, mapSlug);
      return { slug: mapSlug, matchedTitle: title, key: mapKey };
    }
  }
  return null;
}

async function resolveAnimeAv1SlugFromCatalog(show) {
  const slugMap = await ensureAnimeAv1SlugCatalog();
  return applyAnimeAv1SlugFromMap(show, slugMap);
}

function warmAnimeAv1SlugCatalog(shows = state.shows) {
  if (_animeAv1SlugTitleMap) {
    (shows || []).forEach((show) => applyAnimeAv1SlugFromMap(show, _animeAv1SlugTitleMap));
    return;
  }
  if (_animeAv1WarmStarted) return;
  _animeAv1WarmStarted = true;
  ensureAnimeAv1SlugCatalog()
    .then((slugMap) => {
      const currentShows = state.shows?.length ? state.shows : shows;
      (currentShows || []).forEach((show) => applyAnimeAv1SlugFromMap(show, slugMap));
      const matched = (currentShows || []).filter((show) => show.animeAv1Slug).length;
      if (matched) console.info(`Prepared AnimeAV1 source matching for ${matched} anime.`);
    })
    .catch((error) => {
      _animeAv1WarmStarted = false;
      console.warn("AnimeAV1 slug warmup failed:", error);
    });
}

async function hydrateAnimeAv1Slug(show, options = {}) {
  if (!show || (show.animeAv1SlugChecked && !options.force)) return show;
  const knownSlug = animeAv1ProviderSlugForShow(show);
  if (knownSlug) {
    show.animeAv1Slug = knownSlug;
    show.animeAv1SlugChecked = true;
    return show;
  }
  try {
    const catalogMatch = await resolveAnimeAv1SlugFromCatalog(show);
    if (catalogMatch?.slug) {
      show.animeAv1Slug = catalogMatch.slug;
      show.animeAv1SlugSource = catalogMatch.matchedTitle;
      _animeAv1SlugCache.set(`t:${catalogMatch.key}`, catalogMatch.slug);
      show.animeAv1SlugChecked = true;
      return show;
    }

    if (show.anilistId) {
      const idKey = `al:${show.anilistId}`;
      const idSlug = await fetchAnimeAv1SlugSearch("id", show.anilistId, idKey);
      if (idSlug) {
        show.animeAv1Slug = idSlug;
        show.animeAv1SlugChecked = true;
        return show;
      }
    }

    for (const title of animeAv1SearchCandidates(show)) {
      const titleKey = `t:${normalizeTitle(title)}`;
      const slug = await fetchAnimeAv1SlugSearch("title", title, titleKey);
      if (slug) {
        show.animeAv1Slug = slug;
        show.animeAv1SlugSource = title;
        show.animeAv1SlugChecked = true;
        return show;
      }
    }
  } catch (error) {
    console.warn("AnimeAV1 search unavailable:", error);
  }
  show.animeAv1SlugChecked = true;
  return show;
}

let _playerShellPrefetched = false;

function prefetchPlayerShell() {
  if (typeof PLAYER_SHELL_VERSION === "undefined") return; // asked again when a title is opened
  if (_playerShellPrefetched) return;
  _playerShellPrefetched = true;
  const version = PLAYER_SHELL_VERSION ? `?v=${encodeURIComponent(PLAYER_SHELL_VERSION)}` : "";
  const assets = [
    { href: `/player/player.html${version}`, as: "document" },
    { href: `/player/player.css${version}`, as: "style" },
    { href: `/player/mp4-remux.js${version}`, as: "script" },
    { href: `/player/mse-session.js${version}`, as: "script" },
    { href: `/player/player.js${version}`, as: "script" },
    // These execute inside the same-origin player iframe. Browser caches are
    // shared with the parent, so low-priority prefetching here removes both CDN
    // downloads from the critical path when Play is pressed.
    { href: "https://cdn.jsdelivr.net/npm/artplayer@5.4.0/dist/artplayer.js", as: "script" },
    { href: "https://cdn.jsdelivr.net/npm/hls.js@1.6.16/dist/hls.min.js", as: "script" }
  ];
  assets.forEach(({ href, as }) => {
    const link = document.createElement("link");
    link.rel = "prefetch";
    link.as = as;
    // The player asks for the libraries this way; a different mode would download them twice.
    if (/^https:/.test(href)) link.crossOrigin = "anonymous";
    link.href = href;
    document.head.appendChild(link);
  });
}

function warmAnimeAv1PlaybackIntent(show, target = {}) {
  prefetchPlayerShell();
  if (!show || !isScraperEnabled("animeav1")) return Promise.resolve(null);
  if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) return Promise.resolve(null);

  const episodeNumber = parseEpisodeNumber(target.episodeNumber);
  const providerAnimeSlug = String(
    target.providerAnimeSlug || animeAv1ProviderSlugForShow(show)
  ).trim();
  if (episodeNumber === null || !providerAnimeSlug) return Promise.resolve(null);

  const rawProviderEpisodeId = target.providerEpisodeId;
  const providerEpisodeId = rawProviderEpisodeId !== undefined
    && rawProviderEpisodeId !== null
    && String(rawProviderEpisodeId).trim() !== ""
    ? rawProviderEpisodeId
    : episodeNumber;
  const probeEpisode = {
    canonicalEpisode: episodeNumber,
    episode: episodeNumber,
    providerEpisodeId,
    providerAnimeSlug,
    sourceOptions: []
  };

  // The real episode consumes the same cached payload when playback starts.
  // This detached probe avoids mutating the episode list merely because a card
  // received hover/focus, while the shared in-flight map also dedupes a quick click.
  return Promise.resolve(attachAnimeAv1Sources(show, probeEpisode))
    .then(() => {
      if (target.warmPlaylist && state.activeShow === show && !state.playIntent && !document.hidden
        && !navigator.connection?.saveData && !/^(slow-)?2g$/.test(navigator.connection?.effectiveType || "")) {
        const preferred = getEpisodePlaybackSources(probeEpisode).find(isFastPreferredPlaybackSource);
        const url = preferred && sourceDirectUrl(preferred);
        if (url && isLocalSourceProxyUrl(url) && streamTypeFromUrl(url) === "hls" && !hasRecentlyFailedPlaybackFamily(preferred)) {
          void probeHlsManifest(url, fallbackReferer(preferred), 0, {
            manifestOnly: true, cacheMode: "default", timeoutMs: FALLBACK_PROBE_TIMEOUT_MS
          }).catch(() => {});
        }
      }
      return probeEpisode;
    })
    .catch(() => null);
}

function warmPrimaryPlaybackIntent(show, target = {}) {
  prefetchPlayerShell();
  if (!show || (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show))) {
    return Promise.resolve(null);
  }
  const episodeNumber = parseEpisodeNumber(target.episodeNumber);
  if (episodeNumber === null) return Promise.resolve(null);
  const jojo = typeof SeasonNormalization !== "undefined" ? SeasonNormalization.jojoEntryScope?.(show) : null;
  if (jojo) {
    const episode = getDetailSeasons(show)[0]?.episodes?.find(row => getCanonicalEpisodeNumber(row) === episodeNumber);
    if (episode) target = { ...target, providerAnimeSlug: episode.providerAnimeSlug || target.providerAnimeSlug,
      providerEpisodeId: episode.providerEpisodeId ?? target.providerEpisodeId };
  }
  if (shouldPreferHlsLookup(show, { episode: episodeNumber })
    && (target.providerAnimeSlug || animeAv1CatalogSlugForShow(show))) {
    return warmAnimeAv1PlaybackIntent(show, target);
  }
  if (!isScraperEnabled("animeneon")) return warmAnimeAv1PlaybackIntent(show, target);

  const probeEpisode = {
    canonicalEpisode: episodeNumber,
    episode: episodeNumber,
    sourceOptions: []
  };
  // This uses the same client cache/in-flight key as the real episode. It warms
  // the primary metadata on hover/touch without starting every fallback or
  // adding more requests than the previous AnimeAV1-only card warmup.
  return Promise.resolve(attachAnimeNeonSources(show, probeEpisode))
    .then(() => probeEpisode)
    .catch(() => null);
}

async function attachAnimeAv1Sources(show, episode, options = {}) {
  if (!show || !episode) return;
  let slug = episode.providerAnimeSlug || animeAv1ProviderSlugForShow(show);
  if (!slug) {
    await hydrateAnimeAv1Slug(show, { force: true });
    slug = show.animeAv1Slug;
  }
  if (!slug) {
    episode.animeAv1SourcesChecked = true;
    return;
  }
  const epNum = getInventoryProviderEpisodeId(show, episode);
  if (epNum === null || epNum === undefined || String(epNum).trim() === "") {
    episode.animeAv1SourcesChecked = true;
    return;
  }
  try {
    const data = await fetchAnimeAv1EpisodeSourcePayload(slug, epNum, options);
    episode._animeAv1LookupTimeoutAt = 0;
    if (!data || (!Array.isArray(data.sources) && !Array.isArray(data.castSources))) {
      episode.animeAv1SourcesChecked = true;
      return;
    }
    mergeAnimeAv1SourcesIntoEpisode(show, episode, data, slug, epNum);
  } catch (error) {
    if (error?.name === "AbortError") return;
    if (error?.name === "TimeoutError") episode._animeAv1LookupTimeoutAt = Date.now();
    console.warn("AnimeAV1 episode sources unavailable:", error);
  }
  episode.animeAv1SourcesChecked = true;
}

function mergeAnimeAv1SourcesIntoEpisode(show, episode, data, slug, epNum) {
  if (!episode || !data) return;
  episode.sourceOptions = (episode.sourceOptions || []).filter((source) => !isBlockedPlaybackSource(source));
  const existing = new Set(episode.sourceOptions.map(s => s.videoUrl || s.externalUrl || s.url));
  // Both lists arrive in the same cached response. Keep mirrors ready without
  // fetching or probing them until the preferred source actually needs help.
  const payloadSources = [
    ...(Array.isArray(data.sources) ? data.sources : []),
    ...(Array.isArray(data.castSources) ? data.castSources : [])
  ];
  const newOptions = payloadSources
    .filter((s) => {
      const url = s.videoUrl || s.externalUrl || s.url || "";
      if (!url || existing.has(url) || isBlockedPlaybackSource(s)) return false;
      if (/mega\.nz|mediafire\.com/i.test(url) || /^(?:mega|mediafire)\b/i.test(s.provider || "")) return false;
      existing.add(url);
      return true;
    })
    .map((s, index) => {
      const url = s.videoUrl || s.externalUrl || s.url || "";
      const direct = s.type === "direct" || /\.(m3u8|mp4|webm|m4v)(?:$|[?#])/i.test(url);
      // Direct streams are always ad-free (rank 0); otherwise rank by provider
      const rank = direct ? 0 : embedProviderRank(s.provider);
      return {
        id:          `animeav1-${normalizeTitle(s.provider || "source")}-${simpleHash(`${slug}:${epNum}:${s.provider || index}:${url}`)}`,
        originalSourceId: s.id || s.sourceId || null,
        label:       `AnimeAV1 - ${s.provider || `Source ${index + 1}`}${rank === 2 ? " (ads)" : ""}`,
        provider:    s.provider || "AnimeAV1",
        type:        direct ? "direct" : "iframe",
        externalUrl: direct ? "" : url,
        videoUrl:    direct ? url : "",
        downloadUrl: "",
        streamResolver: null,
        siteUrl:     s.siteUrl || data.episodeUrl || `https://animeav1.com/media/${slug}/${epNum}`,
        providerAnimeId: slug,
        providerAnimeSlug: slug,
        providerEpisodeId: data.providerEpisodeId ?? epNum,
        mimeType:    s.mimeType || s.contentType || (direct && /\.m3u8(?:$|[?#])/i.test(url) ? "application/vnd.apple.mpegurl" : ""),
        container:   s.container || (/\.m3u8(?:$|[?#])/i.test(url) ? "hls" : ""),
        codec:       s.codec || s.codecs || "",
        resolution:  s.resolution || s.quality || "",
        bitrate:     s.bitrate ?? null,
        headers:     s.headers || null,
        referer:     s.referer || s.referrer || "",
        sourceRank:  rank,
        adWalled:    rank === 2,
      };
    })
    .sort((a, b) => a.sourceRank - b.sourceRank);

  if (newOptions.length > 0) {
    episode.sourceOptions = [...(episode.sourceOptions || []), ...newOptions];
    episode.locked = false;
    episode.server = episode.server || "AnimeAV1";
  }

  const download = (data.downloads || []).find((item) => item.downloadUrl || item.url);
  if (download && !episode.downloadUrl) {
    episode.downloadUrl = download.downloadUrl || download.url;
  }
}

// ── JKAnime source integration ───────────────────────────────────────────────

const _jkAnimeSlugCache = new Map();
const _jkAnimeSlugSearchInflight = new Map();
const _jkAnimeMissCache = new Set();
const _jkAnimeEpisodeSourceCache = new Map();
const _jkAnimeEpisodeSourceInflight = new Map();
let _jkAnimeSlugCatalogPromise = null;
let _jkAnimeSlugTitleMap = null;
let _jkAnimeWarmStarted = false;
const JKANIME_SEARCH_TIMEOUT_MS = 4200;
const JKANIME_SOURCE_TIMEOUT_MS = 8000;

function jkAnimeSearchCandidates(show = {}) {
  return tioAnimeSearchCandidates(show);
}

function jkAnimeSlugFromSearchPayload(data = {}) {
  return data.slug
    || data.anime?.slug
    || data.result?.slug
    || data.item?.slug
    || data.results?.[0]?.slug
    || data.items?.[0]?.slug
    || "";
}

async function fetchJKAnimeSlugSearch(paramName, value, cacheKey) {
  if (!value || _jkAnimeMissCache.has(cacheKey)) return "";
  if (_jkAnimeSlugCache.has(cacheKey)) return _jkAnimeSlugCache.get(cacheKey);
  if (_jkAnimeSlugSearchInflight.has(cacheKey)) return _jkAnimeSlugSearchInflight.get(cacheKey);
  const lookup = requestJKAnimeSlug(paramName, value, cacheKey);
  _jkAnimeSlugSearchInflight.set(cacheKey, lookup);
  try {
    return await lookup;
  } finally {
    _jkAnimeSlugSearchInflight.delete(cacheKey);
  }
}

async function requestJKAnimeSlug(paramName, value, cacheKey) {
  const qs = `${paramName}=${encodeURIComponent(value)}`;
  const res = await fetchWithTimeout(`/api/jkanime/search?${qs}`, { cache: "no-store" }, JKANIME_SEARCH_TIMEOUT_MS);
  if (!res.ok) {
    if (res.status !== 404) throw new Error(`JKAnime search HTTP ${res.status}`);
    _jkAnimeMissCache.add(cacheKey);
    return "";
  }
  const data = await res.json();
  if (data.retryable || (!data.ok && data.found !== false)) throw new Error("JKAnime search temporarily unavailable");
  const slug = data.ok ? jkAnimeSlugFromSearchPayload(data) : "";
  if (slug) {
    _jkAnimeSlugCache.set(cacheKey, slug);
    return slug;
  }
  _jkAnimeMissCache.add(cacheKey);
  return "";
}

async function ensureJKAnimeSlugCatalog() {
  if (_jkAnimeSlugTitleMap) return _jkAnimeSlugTitleMap;
  if (!_jkAnimeSlugCatalogPromise) {
    _jkAnimeSlugCatalogPromise = fetchWithTimeout(JKANIME_SLUGS_ENDPOINT, { cache: "no-store" }, 12000)
      .then((res) => res.ok ? res.json() : null)
      .then((payload) => {
        _jkAnimeSlugTitleMap = payload?.ok && payload.byTitle ? payload.byTitle : {};
        Object.entries(_jkAnimeSlugTitleMap).forEach(([key, slug]) => {
          if (key && slug) _jkAnimeSlugCache.set(`t:${key}`, slug);
        });
        return _jkAnimeSlugTitleMap;
      })
      .catch((error) => {
        console.warn("JKAnime slug catalog unavailable:", error);
        _jkAnimeSlugTitleMap = {};
        return _jkAnimeSlugTitleMap;
      });
  }
  return _jkAnimeSlugCatalogPromise;
}

function applyJKAnimeSlugFromMap(show, slugMap = _jkAnimeSlugTitleMap || {}) {
  if (!show || !slugMap) return null;
  if (show.jkAnimeSlug) return { slug: show.jkAnimeSlug, matchedTitle: show.jkAnimeSlugSource || show.title || "", key: "cached-show" };
  const expectedInstallment = sourceInstallmentIdentityForShow(show);
  for (const title of jkAnimeSearchCandidates(show)) {
    const key = normalizeTitle(title);
    const slug = slugMap[key];
    if (slug) {
      show.jkAnimeSlug = slug;
      show.jkAnimeSlugSource = title;
      _jkAnimeSlugCache.set(`t:${key}`, slug);
      return { slug, matchedTitle: title, key };
    }
    const strippedKey = normalizeTitle(stripSeasonFromTitle(title));
    if (!expectedInstallment && strippedKey && slugMap[strippedKey]) {
      show.jkAnimeSlug = slugMap[strippedKey];
      show.jkAnimeSlugSource = title;
      _jkAnimeSlugCache.set(`t:${strippedKey}`, show.jkAnimeSlug);
      return { slug: show.jkAnimeSlug, matchedTitle: title, key: strippedKey };
    }
  }
  for (const title of jkAnimeSearchCandidates(show)) {
    const key = normalizeTitle(title);
    const squashedKey = key.replace(/\s+/g, "");
    if (!squashedKey) continue;
    for (const [mapKey, mapSlug] of Object.entries(slugMap)) {
      if (mapKey.replace(/\s+/g, "") === squashedKey) {
        show.jkAnimeSlug = mapSlug;
        show.jkAnimeSlugSource = title;
        _jkAnimeSlugCache.set(`t:${mapKey}`, mapSlug);
        return { slug: mapSlug, matchedTitle: title, key: mapKey };
      }
    }
  }
  return null;
}

async function resolveJKAnimeSlugFromCatalog(show) {
  const slugMap = await ensureJKAnimeSlugCatalog();
  return applyJKAnimeSlugFromMap(show, slugMap);
}

function warmJKAnimeSlugCatalog(shows = state.shows) {
  if (_jkAnimeSlugTitleMap) {
    (shows || []).forEach((show) => applyJKAnimeSlugFromMap(show, _jkAnimeSlugTitleMap));
    return;
  }
  if (_jkAnimeWarmStarted) return;
  _jkAnimeWarmStarted = true;
  ensureJKAnimeSlugCatalog()
    .then((slugMap) => {
      const currentShows = state.shows?.length ? state.shows : shows;
      (currentShows || []).forEach((show) => applyJKAnimeSlugFromMap(show, slugMap));
      const matched = (currentShows || []).filter((show) => show.jkAnimeSlug).length;
      if (matched) console.info(`Prepared JKAnime source matching for ${matched} anime.`);
    })
    .catch((error) => {
      _jkAnimeWarmStarted = false;
      console.warn("JKAnime slug warmup failed:", error);
    });
}

async function hydrateJKAnimeSlug(show, options = {}) {
  if (!show || (show.jkAnimeSlugChecked && !options.force)) return show;
  try {
    const catalogMatch = await resolveJKAnimeSlugFromCatalog(show);
    if (catalogMatch?.slug) {
      show.jkAnimeSlug = catalogMatch.slug;
      show.jkAnimeSlugSource = catalogMatch.matchedTitle;
      _jkAnimeSlugCache.set(`t:${catalogMatch.key}`, catalogMatch.slug);
      show.jkAnimeSlugChecked = true;
      return show;
    }

    if (show.anilistId) {
      const idKey = `al:${show.anilistId}`;
      const idSlug = await fetchJKAnimeSlugSearch("id", show.anilistId, idKey);
      if (idSlug) {
        show.jkAnimeSlug = idSlug;
        show.jkAnimeSlugChecked = true;
        return show;
      }
    }

    for (const title of jkAnimeSearchCandidates(show)) {
      const titleKey = `t:${normalizeTitle(title)}`;
      const slug = await fetchJKAnimeSlugSearch("title", title, titleKey);
      if (slug) {
        show.jkAnimeSlug = slug;
        show.jkAnimeSlugSource = title;
        show.jkAnimeSlugChecked = true;
        return show;
      }
    }
  } catch (error) {
    console.warn("JKAnime search unavailable:", error);
    return show;
  }
  show.jkAnimeSlugChecked = true;
  return show;
}

function fetchJKAnimeEpisodeSourcePayload(slug, epNum, options = {}) {
  const cacheKey = `${slug}:${epNum}`;
  const forceRefresh = Boolean(options.forceRefresh);
  const cached = readEpisodeSourcePayloadCache(_jkAnimeEpisodeSourceCache, cacheKey);
  const coolingDown = playbackProviderIsCoolingDown("jkanime");
  if (cached && (!forceRefresh || coolingDown)) return Promise.resolve(cached);
  if (episodeSourceRecentlyMissing("jkanime", cacheKey, forceRefresh) || coolingDown) return Promise.resolve(null);
  if (forceRefresh) _jkAnimeEpisodeSourceCache.delete(cacheKey);
  const inflightKey = forceRefresh ? `${cacheKey}:refresh` : cacheKey;
  let lookup = _jkAnimeEpisodeSourceInflight.get(inflightKey);
  if (!lookup) {
    lookup = fetchWithTimeout(
      `/api/jkanime/sources?slug=${encodeURIComponent(slug)}&episode=${encodeURIComponent(epNum)}${forceRefresh ? "&refresh=1" : ""}`,
      { cache: forceRefresh ? "no-store" : "default" }, JKANIME_SOURCE_TIMEOUT_MS
    ).then(async (res) => {
      if (!res.ok) {
        rememberEpisodeSourceMiss("jkanime", cacheKey, res);
        deferPlaybackProviderOnFailure("jkanime", res);
        return null;
      }
      const data = await res.json();
      if (!data.ok || !Array.isArray(data.sources)) return null;
      return writeEpisodeSourcePayloadCache(_jkAnimeEpisodeSourceCache, cacheKey, data);
    }).finally(() => _jkAnimeEpisodeSourceInflight.delete(inflightKey));
    _jkAnimeEpisodeSourceInflight.set(inflightKey, lookup);
  }
  return lookup;
}

async function attachJKAnimeSources(show, episode, options = {}) {
  if (!show || !episode) return;
  const verifiedFallback = getVerifiedFallbackSourceEpisode(show, episode, "jkanime");
  const epNum = verifiedFallback?.providerEpisodeId ?? episode.episode ?? episode.number;
  let slug = verifiedFallback?.providerAnimeSlug
    || show.jkAnimeSlug
    || animeAv1CatalogSlugForShow(show)
    || episode.providerAnimeSlug
    || "";
  if (!slug || !epNum) {
    episode.jkAnimeSourcesChecked = true;
    return;
  }

  let data = null;
  try {
    data = await fetchJKAnimeEpisodeSourcePayload(slug, epNum, options);
    if (
      data
      && !verifiedFallback
      && !show.jkAnimeSlug
      && data.title
      && titleMatchScore(show, { title: data.title }) <= 0
    ) {
      data = null;
    }

    // Most AnimeAV1 and JKAnime routes share an exact slug. Try that cheap route
    // first; only pay for the broader title search when the direct candidate
    // really missed or returned a different title.
    if (!data && !verifiedFallback && !show.jkAnimeSlug && !playbackProviderIsCoolingDown("jkanime")) {
      await hydrateJKAnimeSlug(show, { force: true });
      const searchedSlug = show.jkAnimeSlug || "";
      if (searchedSlug && searchedSlug !== slug) {
        slug = searchedSlug;
        data = await fetchJKAnimeEpisodeSourcePayload(slug, epNum, options);
      }
    }

    if (data) {
      if (!show.jkAnimeSlug) {
        show.jkAnimeSlug = slug;
        show.jkAnimeSlugSource = verifiedFallback ? "verified-release-fallback" : "animeav1-slug-probe";
      }
      mergeJKAnimeSourcesIntoEpisode(show, episode, data, slug, epNum);
    }
  } catch (error) {
    if (error?.name === "AbortError") return;
    console.warn("JKAnime episode sources unavailable:", error);
  }
  episode.jkAnimeSourcesChecked = true;
}

function mergeJKAnimeSourcesIntoEpisode(show, episode, data, slug, epNum) {
  if (!episode || !Array.isArray(data?.sources)) return;
  const existing = new Set((episode.sourceOptions || []).map(s => s.videoUrl || s.externalUrl));
  const newOptions = data.sources
    .filter(s => (s.url || s.videoUrl || s.externalUrl) && !existing.has(s.url || s.videoUrl || s.externalUrl))
    .map((s, index) => {
      const url = s.videoUrl || s.externalUrl || s.url || "";
      // Embed routes can end in a filename-like `.mp4` even though the response
      // is still an HTML player (Streamtape /e/... is the common case).
      const embedRoute = /\/(?:e|embed)(?:\/|$)/i.test(new URL(url, location.origin).pathname);
      const direct = !embedRoute && (s.type === "direct" || /\.(m3u8|mp4|webm|m4v)(?:$|[?#])/i.test(url));
      const rank = direct ? 0 : embedProviderRank(s.provider);
      return {
        id: `jkanime-${normalizeTitle(s.provider || "source")}-${simpleHash(`${slug}:${epNum}:${s.provider || index}:${url}`)}`,
        label: `JKAnime - ${s.provider || `Source ${index + 1}`}${rank === 2 ? " (ads)" : ""}`,
        type: direct ? "direct" : "iframe",
        externalUrl: direct ? "" : url,
        videoUrl: direct ? url : "",
        downloadUrl: s.downloadUrl || "",
        streamResolver: null,
        sourceRank: rank,
        adWalled: rank === 2,
        siteUrl: s.siteUrl || data.episodeUrl || ""
      };
    })
    .sort((a, b) => a.sourceRank - b.sourceRank);

  if (newOptions.length > 0) {
    episode.sourceOptions = [...(episode.sourceOptions || []), ...newOptions];
    episode.locked = false;
    episode.server = episode.server || "JKAnime";
  }
}

const EPISODE_PROVIDER_REFRESH_COOLDOWN_MS = 45 * 1000;
const REGULAR_SOURCE_PROVIDER_KEYS = ["animeyt", "animeneon", "animeav1", "jkanime", "tioanime"];

function regularSourceProviderKey(source = {}) {
  if (typeof isAnimeYTSource === "function" && isAnimeYTSource(source)) return "animeyt";
  if (isAnimeNeonSource(source)) return "animeneon";
  if (isAnimeAv1Source(source)) return "animeav1";
  if (isJKAnimeSource(source)) return "jkanime";
  if (isTioAnimeSource(source)) return "tioanime";
  return "";
}

function regularSourceProviderMatch(providerKey, source = {}) {
  if (providerKey === "animeyt") return typeof isAnimeYTSource === "function" && isAnimeYTSource(source);
  if (providerKey === "animeneon") return isAnimeNeonSource(source);
  if (providerKey === "animeav1") return isAnimeAv1Source(source);
  if (providerKey === "jkanime") return isJKAnimeSource(source);
  if (providerKey === "tioanime") return isTioAnimeSource(source);
  return false;
}

function playbackRecoveryProviderKeys(episode = {}, activeSource = null) {
  const failedIds = episode._failedSourceIds instanceof Set
    ? episode._failedSourceIds
    : new Set();
  const activeProvider = regularSourceProviderKey(activeSource || {});
  const sources = getEpisodePlaybackSources(episode);
  return REGULAR_SOURCE_PROVIDER_KEYS.filter((providerKey) => {
    if (!isScraperEnabled(providerKey)) return false;
    if (providerKey === activeProvider) return true;
    const providerSources = sources.filter((source) => regularSourceProviderMatch(providerKey, source));
    // A provider with no source has not failed playback yet. Let its normal
    // cached lookup run first; forcing refresh=1 here bypasses the CDN and can
    // turn a sub-second JKAnime hit into a multi-second scrape. Retry explicitly
    // refreshes every provider after the first complete sweep has failed.
    return providerSources.length > 0 && providerSources.every((source) => (
      failedIds.has(source.id) || hasRecentlyFailedPlaybackFamily(source)
    ));
  });
}

function claimEpisodeProviderRefresh(episode, providerKey) {
  if (!episode || !REGULAR_SOURCE_PROVIDER_KEYS.includes(providerKey)) return false;
  const refreshedAt = episode._providerSourceRefreshedAt || {};
  const now = Date.now();
  if (now - Number(refreshedAt[providerKey] || 0) < EPISODE_PROVIDER_REFRESH_COOLDOWN_MS) return false;
  refreshedAt[providerKey] = now;
  episode._providerSourceRefreshedAt = refreshedAt;
  return true;
}

function resetEpisodeProviderSource(show, episode, providerKey) {
  if (!show || !episode || !providerKey) return;
  const existingSources = Array.isArray(episode.sourceOptions) ? episode.sourceOptions : [];
  const removed = existingSources.filter((source) => regularSourceProviderMatch(providerKey, source));
  const removedIds = new Set(removed.map((source) => source.id).filter(Boolean));
  removed.forEach((source) => {
    playbackSourceHealthCache.delete(playbackSourceHealthKey(source));
    const family = fallbackCandidateFamily(source);
    if (family) playbackFamilyHealthCache.delete(family);
  });
  if (episode._failedSourceIds instanceof Set) {
    removedIds.forEach((sourceId) => episode._failedSourceIds.delete(sourceId));
  }
  episode.sourceOptions = existingSources.filter((source) => !regularSourceProviderMatch(providerKey, source));

  if (removedIds.has(episode.selectedSourceId)) {
    episode.selectedSourceId = "auto";
    episode.videoUrl = "";
    episode.externalUrl = "";
    episode.streamResolver = null;
    if (state.activeEpisode?.episode === episode) state.activeEpisodeUrl = "";
  }

  if (providerKey === "animeyt") {
    const target = animeYTTarget(show, episode);
    if (target) animeYTEpisodeCache.delete(`${target.title}:${target.season}:${target.episode}:sub`);
  } else if (providerKey === "animeneon") {
    const language = episode._animeNeonRequestedLanguage || preferredWatchLanguage();
    _animeNeonEpisodeSourceCache.delete(animeNeonEpisodeSourceCacheKey(show, episode, language));
    episode.animeNeonSourcesChecked = false;
  } else if (providerKey === "animeav1") {
    const slug = episode.providerAnimeSlug || show.animeAv1Slug || animeAv1CatalogSlugForShow(show);
    const epNum = getInventoryProviderEpisodeId(show, episode);
    if (slug && epNum !== null && epNum !== undefined && String(epNum).trim() !== "") {
      _animeAv1EpisodeSourceCache.delete(`${slug}:${epNum}:SUB`);
    }
    episode.animeAv1SourcesChecked = false;
  } else if (providerKey === "tioanime") {
    const fallback = getVerifiedFallbackSourceEpisode(show, episode, "tioanime");
    const slug = fallback?.providerAnimeSlug || show.tioAnimeSlug || animeAv1CatalogSlugForShow(show);
    const epNum = fallback?.providerEpisodeId ?? episode.episode ?? episode.number;
    if (slug && epNum) _tioAnimeEpisodeSourceCache.delete(`${slug}:${epNum}`);
    episode.tioAnimeSourcesChecked = false;
  } else if (providerKey === "jkanime") {
    const fallback = getVerifiedFallbackSourceEpisode(show, episode, "jkanime");
    const slug = fallback?.providerAnimeSlug
      || show.jkAnimeSlug
      || animeAv1CatalogSlugForShow(show)
      || episode.providerAnimeSlug;
    const epNum = fallback?.providerEpisodeId ?? episode.episode ?? episode.number;
    if (slug && epNum) _jkAnimeEpisodeSourceCache.delete(`${slug}:${epNum}`);
    episode.jkAnimeSourcesChecked = false;
  }

  episode.playbackFailureFallbacksComplete = false;
}

function refreshFailedPlaybackProviders(show, episode, providerKeys = []) {
  if (!show || !episode) return Promise.resolve(episode);
  const requested = [...new Set(providerKeys)]
    .filter((providerKey) => REGULAR_SOURCE_PROVIDER_KEYS.includes(providerKey))
    .filter((providerKey) => isScraperEnabled(providerKey))
    .filter((providerKey) => claimEpisodeProviderRefresh(episode, providerKey));
  if (!requested.length) {
    return episode._playbackFailureFallbackPromise || Promise.resolve(episode);
  }

  const inFlight = episode._providerPlaybackRefreshPromises instanceof Map
    ? episode._providerPlaybackRefreshPromises
    : new Map();
  episode._providerPlaybackRefreshPromises = inFlight;
  const tasks = requested.map((providerKey) => {
    if (inFlight.has(providerKey)) return inFlight.get(providerKey);
    resetEpisodeProviderSource(show, episode, providerKey);
    let task;
    if (providerKey === "animeyt") {
      task = attachAnimeYTSources(show, episode, { forceRefresh: true });
    } else if (providerKey === "animeneon") {
      task = attachAnimeNeonSources(show, episode, { forceRefresh: true });
    } else if (providerKey === "animeav1") {
      task = attachAnimeAv1Sources(show, episode, { includeFallbacks: true, forceRefresh: true });
    } else if (providerKey === "jkanime") {
      task = attachJKAnimeSources(show, episode, { forceRefresh: true });
    } else if (providerKey === "tioanime") {
      task = attachTioAnimeSources(show, episode, { forceRefresh: true });
    }
    const refresh = Promise.resolve(task).finally(() => inFlight.delete(providerKey));
    inFlight.set(providerKey, refresh);
    return refresh;
  });

  return Promise.allSettled(tasks).then(() => {
    episode.sourceOptions = normalizeEpisodeSourceOptions(episode);
    for (const providerKey of requested) {
      const def = getKnownSourceServer(providerKey);
      const found = getEpisodePlaybackSources(episode).some(def.match);
      episode.serverChecks = episode.serverChecks || {};
      episode.serverChecks[providerKey] = found ? "found" : "notfound";
    }
    return episode;
  });
}

function resetRegularEpisodeSourceResolution(show, episode) {
  if (!show || !episode) return;
  for (const providerKey of REGULAR_SOURCE_PROVIDER_KEYS) {
    resetEpisodeProviderSource(show, episode, providerKey);
    const refreshedAt = episode._providerSourceRefreshedAt || {};
    refreshedAt[providerKey] = 0;
    episode._providerSourceRefreshedAt = refreshedAt;
  }
  episode.sourceOptionsChecked = "";
  episode.playbackSourceLookupComplete = false;
  episode.serverChecks = {};
  episode._verifiedFallbackSourceId = "";
  episode._verifiedFallbackSourceIds = [];
}
