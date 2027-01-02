// Which picture each anime gets, and how it is delivered.
// Part of client.js: same global scope, loaded before it, and only declarations.

// AniList cover sizes can have different filenames. Use the catalog URL verbatim.
function hqImage(url) {
  const u = String(url || "").trim();
  if (!u) return u;
  // AnimeAV1: the /covers/ image is ~2x the resolution of the /thumbnails/ still.
  if (u.includes("cdn.animeav1.com")) {
    return u.replace("/thumbnails/", "/covers/");
  }
  if (u.includes("image.tmdb.org/t/p/")) {
    return u.replace(/\/w(?:92|154|185|300|342|500)\//, "/w780/");
  }
  return u;
}

function isRetiredAdultArtwork(url = "") {
  if (!/veohentai/i.test(url)) return false;
  try {
    const parsed = new URL(String(url || "").trim(), location.href);
    return /^(?:www\.)?veohentai\.com$/i.test(parsed.hostname)
      && !(parsed.protocol === "https:" && /^\/media\/\d{4}\/\d{2}\//.test(parsed.pathname));
  } catch {
    return false;
  }
}

// The same few hundred pictures are asked for on every redraw, and the answer never changes.
function imageDeliveryUrl(url, width = 360, quality = 70, height = 0, fit = "", forceProxy = false) {
  const known = imageDeliveryUrl.known || (imageDeliveryUrl.known = new Map());
  const key = `${width}|${quality}|${height}|${fit}|${forceProxy}|${url || ""}`;
  let answer = known.get(key);
  if (answer === undefined) {
    answer = buildImageDeliveryUrl(url, width, quality, height, fit, forceProxy);
    if (known.size >= 4000) known.clear();
    known.set(key, answer);
  }
  return answer;
}

function buildImageDeliveryUrl(url, width, quality, height, fit, forceProxy) {
  const raw = String(url || "").trim();
  if (!raw || raw.startsWith("data:") || raw.startsWith("blob:") || raw.startsWith("./") || raw.startsWith("/")) return raw;
  if (!/^https?:$/i.test(location.protocol)) return raw;
  try {
    const parsed = new URL(raw, location.href);
    if (parsed.origin === location.origin) return raw;
    const host = parsed.hostname.toLowerCase();
    const allowed = host === "cdn.myanimelist.net" ||
      host === "s4.anilist.co" ||
      host === "s4.anilistcdn.com" ||
      host === "cdn.animeav1.com" ||
      host === "image.tmdb.org" ||
      host === "media.themoviedb.org" ||
      host === "static.underhentai.net" ||
      host === "underhentai.net" ||
      host === "veohentai.com" ||
      host === "www.veohentai.com" ||
      host === "hentaila.tv" ||
      host === "www.hentaila.tv" ||
      host === "img.hentaihaven.xxx" ||
      host === "coverlanyvd.org" ||
      host === "hentaiplayer.com" ||
      host === "hentaiocean.com" ||
      host === "www.hentaiocean.com" ||
      host === "hanime-cdn.com" ||
      host === "www.hanime-cdn.com" ||
      host === "shikimori.one" ||
      host === "lain.bgm.tv";
    if (!allowed) return raw;
    // TMDB already publishes the sizes we were asking the proxy to produce, so
    // for small artwork the proxy earns nothing. Measured on one poster: our
    // WebP at w=360 q=88 came to 57,996 bytes against TMDB's own w342 at 57,397
    // - 1% LARGER - for the price of a function invocation and a sharp decode,
    // resize and re-encode. Hand those to the CDN directly.
    //
    // Above 780 the proxy keeps its job, because there the transcode is worth
    // real bytes: the hero at w=2560 q=92 is 336 KB of WebP against a 976 KB
    // TMDB original. Other regular CDNs are handled below; adult hosts remain
    // proxied exactly as before.
    if (!forceProxy && (host === "image.tmdb.org" || host === "media.themoviedb.org") && Number(width) > 0 && Number(width) <= 780) {
      // Only rewrite a path that really is /t/p/<size>/<file>; anything else
      // keeps the proxy rather than having a size invented for it.
      const sized = parsed.pathname.match(/^(\/t\/p\/)[^/]+(\/.+)$/);
      if (sized) {
        const native = Number(width) <= 342 ? "w342" : Number(width) <= 500 ? "w500" : "w780";
        parsed.pathname = `${sized[1]}${native}${sized[2]}`;
        return parsed.toString();
      }
    }
    // These regular-catalog hosts are image CDNs and are browser-readable
    // without ZenkaiTV headers. Card and thumbnail requests can therefore go
    // straight to their edge instead of paying for a Vercel function plus a
    // Sharp transcode. Keep tiny blur previews (<180px), cinematic artwork,
    // explicit crops, and all adult hosts on /api/image so their behavior and
    // visual quality remain unchanged.
    const directRegularArtwork = host === "cdn.myanimelist.net"
      || host === "s4.anilist.co"
      || host === "s4.anilistcdn.com"
      || host === "cdn.animeav1.com";
    if (!forceProxy && directRegularArtwork
      && Number(width) >= 180 && Number(width) <= 780
      && Number(quality) >= 70 && !Number(height) && !fit) {
      return parsed.toString();
    }
    const proxy = new URL("/api/image", location.origin);
    proxy.searchParams.set("src", parsed.toString());
    if (width) proxy.searchParams.set("w", String(width));
    if (quality) proxy.searchParams.set("q", String(quality));
    if (height) proxy.searchParams.set("h", String(height));
    if (height && fit === "cover") proxy.searchParams.set("fit", "cover");
    return proxy.pathname + proxy.search;
  } catch {
    return raw;
  }
}

// One canonical backdrop file is shared by the home carousel, detail preview,
// sharp detail layer, quality probe, and preloaders. Keeping the URL byte-for-byte
// identical lets the browser coalesce every consumer into one network request.
// Sized to the display, computed ONCE so every consumer (carousel, detail
// preview, sharp layer, quality probe, preloader) still shares one byte-for-byte
// identical URL and the browser coalesces them into a single request - which is
// the whole point of this constant.
//
// It was a flat 1920: correct for a 1080p laptop, but a 4K screen then upscaled
// that 2x and the backdrop looked soft. Rounded to 320px steps so there are only
// a handful of distinct URLs across all devices, keeping the proxy cache warm.
const CINEMATIC_BACKDROP_WIDTH = (() => {
  try {
    // A TV has the screen of a cinema and the memory of an old phone.
    if (document.documentElement?.classList?.contains("tv")) return 1280;
    const viewport = Math.max(
      Number(window.innerWidth || 0),
      Number(document.documentElement?.clientWidth || 0),
      Number(window.screen?.width || 0)
    );
    const density = Math.min(2, Math.max(1, Number(window.devicePixelRatio || 1)));
    const wanted = Math.ceil((viewport * density) / 320) * 320;
    return Math.max(1280, Math.min(3840, wanted || 1920));
  } catch {
    return 1920;
  }
})();
// 85, measured against the TMDB originals at 1920w: 30-38% fewer bytes than 92
// with SSIM 0.979->0.976 and 0.982->0.976 (scripts/benchmark-images.mjs notes).
const CINEMATIC_BACKDROP_QUALITY = 85;

function cinematicArtworkSourceUrl(url) {
  const raw = String(url || "").trim();
  try {
    const parsed = new URL(raw);
    if (["image.tmdb.org", "media.themoviedb.org"].includes(parsed.hostname.toLowerCase())
      && /^\/t\/p\/(?:w\d{2,4}|original)\/.+/.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/^(\/t\/p\/)(?:w\d{2,4}|original)\//, "$1original/");
      return parsed.toString();
    }
  } catch { /* Local assets and unknown image hosts retain their existing URL. */ }
  return raw;
}

function cinematicBackdropUrl(url) {
  if (url === HELL_MODE_WATCH_BACKDROP) {
    return url.replace("/original/", CINEMATIC_BACKDROP_WIDTH <= 1280 ? "/w1280/" : "/original/");
  }
  // This verified original is only 1280x720 (154 KB). A larger transcode cannot
  // improve it; reuse the native CDN file for decode, preview and final paint.
  const original = cinematicArtworkSourceUrl(url);
  if (original === "https://image.tmdb.org/t/p/original/1nvQIKGeY4nY672DvIrKbk1RYRg.jpg") return original;
  // Resizing a w780 input cannot restore the detail discarded by that CDN size.
  const delivered = imageDeliveryUrl(original, CINEMATIC_BACKDROP_WIDTH, CINEMATIC_BACKDROP_QUALITY);
  if (cinematicProxyInTrouble() && isCinematicProxyUrl(delivered)) return directCinematicArtworkUrl(original) || delivered;
  return delivered;
}

// The hero and detail backgrounds are transcoded by the container (/api/image).
// When it is cold, restarting or erroring, both pages used to sit on an empty
// background - and one failed request rejected that artwork for the whole
// session. A failure or a stall on a cold backend now switches cinematic art to
// the CDN's own file for a few minutes instead. The artwork itself is unchanged.
const CINEMATIC_PROXY_TROUBLE_MS = 5 * 60 * 1000;
const CINEMATIC_PROXY_COLD_STALL_MS = 4500;
const CINEMATIC_PROXY_HARD_STALL_MS = 12000;
let cinematicProxyTroubleUntil = 0;
// When the oldest still-unanswered transcode was requested. The carousel moves
// on every ~7s, so a per-slide deadline would never be reached; the hard
// deadline is measured from here and only a delivered transcode resets it.
let cinematicProxyWaitingSince = 0;

function cinematicProxyInTrouble() {
  return Date.now() < cinematicProxyTroubleUntil;
}

function noteCinematicProxyTrouble(reason) {
  if (!cinematicProxyInTrouble()) console.warn(`[ZenkaiTV] image proxy ${reason}; using the artwork CDN directly for 5 minutes`);
  cinematicProxyTroubleUntil = Date.now() + CINEMATIC_PROXY_TROUBLE_MS;
}

function noteCinematicProxyLoaded(url) {
  if (isCinematicProxyUrl(url)) cinematicProxyWaitingSince = 0;
}

function isCinematicProxyUrl(url) {
  return String(url || "").startsWith("/api/image?");
}

// The CDN file a proxied cinematic URL stands in for; "" when there is none.
function directCinematicArtworkUrl(original) {
  try {
    const parsed = new URL(String(original || ""));
    if (["image.tmdb.org", "media.themoviedb.org"].includes(parsed.hostname.toLowerCase())
      && /^\/t\/p\/original\/.+/.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/^\/t\/p\/original\//, "/t/p/w1280/");
      return parsed.toString();
    }
  } catch { /* not an absolute CDN URL */ }
  return "";
}

// A healthy backend that is merely slow (a phone on a weak network) keeps the
// sharper transcode; only a backend not known to be up gets the early switch.
function backendKnownHealthy() {
  try { return typeof backendReadyAt !== "undefined" && backendReadyAt > 0 && Date.now() - backendReadyAt < 4 * 60 * 1000; }
  catch { return false; }
}

// Calls onStall once if `stillWaiting()` holds after the cold-backend or hard
// deadline. Returns a cancel function.
function watchCinematicProxyStall(url, stillWaiting, onStall) {
  if (!isCinematicProxyUrl(url)) return () => {};
  let done = false;
  if (!cinematicProxyWaitingSince) cinematicProxyWaitingSince = Date.now();
  const fire = (hard) => {
    if (done || !stillWaiting()) return;
    if (!hard && backendKnownHealthy()) return;
    done = true;
    noteCinematicProxyTrouble(hard ? "stalled" : "stalled while the backend was not ready");
    onStall();
  };
  const cold = window.setTimeout(() => fire(false), CINEMATIC_PROXY_COLD_STALL_MS);
  const hard = window.setTimeout(() => fire(true),
    Math.max(0, cinematicProxyWaitingSince + CINEMATIC_PROXY_HARD_STALL_MS - Date.now()));
  return () => { done = true; window.clearTimeout(cold); window.clearTimeout(hard); };
}

// Builds a responsive srcset string so each device downloads an image sized for
// its own viewport/DPR instead of one giant width for everyone. This keeps full
// per-device sharpness while cutting bytes (and LCP) on smaller screens — the
// proxy clamps width at 2560 and never upscales (withoutEnlargement).
function imageDeliverySrcSet(url, widths, quality = 80, options = {}) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  // Every candidate has to be described by the width it ACTUALLY is. The proxy
  // resizes to whatever ?w= asks for, so there the requested width is the file
  // width. A direct TMDB file only exists in its own native sizes, so several
  // requested widths collapse onto one file - describing that file by the width
  // we asked for would lie to the browser's candidate picking and to
  // artworkIntrinsicPixels. Deduplicate, and label each by its real size.
  //
  // A host that is not delivery-eligible returns the raw URL for every width, so
  // it collapses to a single entry and yields no srcset - as before.
  const candidates = new Map();
  for (const w of widths) {
    const aspectRatio = Number(options.aspectRatio || 0);
    const height = aspectRatio > 0 ? Math.round(w / aspectRatio) : 0;
    const delivered = imageDeliveryUrl(raw, w, quality, height, options.fit || "");
    if (!delivered || delivered === raw) continue;
    const native = /\/t\/p\/w(\d{2,4})\//.exec(delivered);
    if (!candidates.has(delivered)) candidates.set(delivered, native ? Number(native[1]) : w);
  }
  if (candidates.size < 2) return "";
  return [...candidates].map(([url_, w]) => `${url_} ${w}w`).join(", ");
}

const artworkImagePreloads = new Map();
const preloadedArtworkDimensions = new Map();
const relatedSeasonWarmFlights = new Map();

function rememberArtworkDimensions(delivered, image) {
  const dimensions = artworkIntrinsicPixels(image);
  if (!dimensions.width || !dimensions.height) return;
  preloadedArtworkDimensions.set(delivered, dimensions);
  if (preloadedArtworkDimensions.size > 2000) {
    preloadedArtworkDimensions.delete(preloadedArtworkDimensions.keys().next().value);
  }
}

function preloadArtworkImage(url, width, quality, priority = false, deliveredUrl = "") {
  const raw = String(url || "").trim();
  if (!raw || typeof Image === "undefined") return Promise.resolve(false);
  const delivered = deliveredUrl || imageDeliveryUrl(raw, width, quality);
  if (artworkImagePreloads.has(delivered)) return artworkImagePreloads.get(delivered);

  const request = new Promise((resolve) => {
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    image.decoding = "async";
    image.fetchPriority = priority ? "high" : "low";
    const finish = (loaded) => {
      if (!loaded) artworkImagePreloads.delete(delivered);
      else rememberArtworkDimensions(delivered, image);
      resolve(loaded);
    };
    image.onload = () => {
      if (typeof image.decode === "function") {
        image.decode().then(() => finish(true)).catch(() => finish(true));
      } else {
        finish(true);
      }
    };
    image.onerror = () => finish(false);
    image.src = delivered;
  });
  artworkImagePreloads.set(delivered, request);
  return request;
}

function preloadCinematicBackdrop(url, priority = false) {
  return preloadArtworkImage(url, CINEMATIC_BACKDROP_WIDTH, CINEMATIC_BACKDROP_QUALITY, priority, cinematicBackdropUrl(url));
}

async function warmSeasonArtwork(show, seasonIndex = 0, options = {}) {
  if (!show) return show;
  let seasons = getDetailSeasons(show);
  const index = Math.max(0, Math.min(Number(seasonIndex || 0), Math.max(0, seasons.length - 1)));
  let season = seasons[index] || seasons[0] || null;
  const seasonNumber = Number(season?.season || index + 1 || 1);

  // TMDB episode stills and titles arrive through enrichTmdbImages(), which until
  // now was only ever called at the END of hydrateCanonicalAnimeMetadata - so they
  // were gated behind AniList/Jikan. With both providers down (AniList 403, Jikan
  // search 504) that never ran, and EVERY episode list rendered as bare "Episode N"
  // with no thumbnail, even for the ~980 shows whose tmdbId now ships with the
  // catalogue and needs no lookup at all.
  //
  // TMDB is a separate provider and is up. When the id is already known, go
  // straight for the stills instead of waiting on a chain that cannot complete.
  // hydrateTmdbImages() guards itself with _tmdbResolved, so this is at most one
  // fetch per show per session.
  if (show.tmdbId && !show._tmdbResolved && typeof enrichTmdbImages === "function") {
    enrichTmdbImages(show);
  }

  // Every verified TMDB identity gets season-scoped metadata. A sequel can be a
  // single catalogue row while still mapping to TMDB Season 2/3/4, so gating this
  // on a locally assembled multi-season list silently sent those rows through the
  // flat Season 1 path and produced the wrong titles, dates, and thumbnails.
  if (show.tmdbId && typeof ImageResolver !== "undefined" && ImageResolver.ensureSeasonStills) {
    await ImageResolver.ensureSeasonStills(show, seasonNumber, season);
    seasons = getDetailSeasons(show);
    season = seasons[index] || seasons[0] || season;
  }

  // Let the active detail panel repaint as soon as the season metadata lands.
  // Image preloading below is intentionally not part of this signal: waiting for
  // every still to decode left the generated placeholders visible indefinitely
  // when the first render happened before TMDB completed.
  if (typeof options.onSeasonReady === "function") {
    options.onSeasonReady({ show, season, seasonIndex: index, seasonNumber });
  }

  const priority = Boolean(options.priority);
  const visibleCount = Math.max(0, Number(options.visibleCount ?? (priority ? 12 : 6)));
  const jobs = [];
  const backdrop = getWatchBackdropArtwork(show, season);
  const poster = getWatchPosterArtwork(show, season);
  if (backdrop) jobs.push(preloadCinematicBackdrop(backdrop, priority));
  if (poster) jobs.push(preloadArtworkImage(poster, 640, 90, false));

  const episodes = (season?.episodes || []).slice(0, visibleCount);
  const repeatedImages = repeatedEpisodeArtwork(episodes, show, seasonNumber);
  const repeatedTmdb = repeatedTmdbStillSet(episodes, show, seasonNumber);
  episodes.forEach((episode) => {
    const thumb = episodeThumb(episode, season, show, repeatedImages, repeatedTmdb);
    if (thumb) jobs.push(preloadArtworkImage(thumb, 360, 88, priority));
  });
  await Promise.allSettled(jobs);
  return show;
}

function seasonEpisodeArtworkSignature(show, seasonNumber) {
  const stills = show?.tmdbStillsBySeason?.[seasonNumber] || {};
  const metadata = show?.tmdbEpisodesBySeasonNum?.[seasonNumber] || {};
  return JSON.stringify([
    Object.entries(stills),
    Object.entries(metadata).map(([number, episode]) => [
      number,
      episode?.title || "",
      episode?.thumbnail || "",
      episode?.aired || ""
    ])
  ]);
}

function scheduleSeasonArtworkWarm(show, activeIndex = 0, knownSeasons = null) {
  if (!show) return;
  const seasons = Array.isArray(knownSeasons) ? knownSeasons : getDetailSeasons(show);
  if (!seasons.length) return;
  const current = Math.max(0, Math.min(Number(activeIndex || 0), seasons.length - 1));
  const key = `${show.id || show.anilistId || show.title}:${show.tmdbId || "pending"}:${show.isFranchiseEntry ? "franchise" : "standard"}:${seasons.length}:${current}`;
  if (show._seasonArtworkWarmKey === key) return;
  show._seasonArtworkWarmKey = key;

  const order = [current];
  for (let distance = 1; distance < seasons.length; distance += 1) {
    if (current + distance < seasons.length) order.push(current + distance);
    if (current - distance >= 0) order.push(current - distance);
  }
  let cursor = 0;
  const next = async () => {
    const index = order[cursor++];
    if (index === undefined) return;
    const distance = Math.abs(index - current);
    const scheduledSeason = seasons[index] || seasons[0] || null;
    const scheduledSeasonNumber = Number(scheduledSeason?.season || index + 1 || 1);
    const beforeSignature = index === current
      ? seasonEpisodeArtworkSignature(show, scheduledSeasonNumber)
      : "";
    await warmSeasonArtwork(show, index, {
      priority: distance === 0,
      visibleCount: distance <= 1 ? 12 : 3,
      onSeasonReady: index === current ? () => {
        const refreshedSeasons = getDetailSeasons(show);
        const refreshedSeason = refreshedSeasons[current] || refreshedSeasons[0] || scheduledSeason;
        const refreshedSeasonNumber = Number(refreshedSeason?.season || current + 1 || 1);
        const afterSignature = seasonEpisodeArtworkSignature(show, refreshedSeasonNumber);
        if (afterSignature === beforeSignature) return;
        if (state.activeShow?.id !== show.id || state.activeSeasonIndex !== current || overlay?.hidden) return;
        if (episodeList?.querySelector(".side-source-picker")) return;
        renderEpisodeList(show, {
          seasons: refreshedSeasons,
          franchiseReady: true,
          hydrateExtras: false
        });
      } : null
    });
    if (cursor >= order.length) return;
    if ("requestIdleCallback" in window) window.requestIdleCallback(next, { timeout: 1800 });
    else window.setTimeout(next, 180);
  };
  return next().catch(() => {});
}

function warmRelatedSeasonShow(target, priority = false) {
  if (!target) return Promise.resolve(target);
  const key = String(target.id || target.anilistId || target.title);
  if (target._relatedSeasonArtworkReady) return warmSeasonArtwork(target, 0, { priority, visibleCount: 12 });
  if (relatedSeasonWarmFlights.has(key)) return relatedSeasonWarmFlights.get(key);

  const request = (async () => {
    const initialSeason = getDetailSeasons(target)[0] || null;
    const initialBackdrop = getWatchBackdropArtwork(target, initialSeason);
    if (initialBackdrop) await preloadCinematicBackdrop(initialBackdrop, priority);
    await hydrateCanonicalAnimeMetadata(target);
    await Promise.allSettled([
      fetchAniListShowExtras(target),
      enrichTmdbImages(target)
    ]);
    applyTmdbEpisodeMetadata(target);
    await warmSeasonArtwork(target, 0, { priority, visibleCount: 12 });
    target._relatedSeasonArtworkReady = true;
    return target;
  })().catch(() => target).finally(() => relatedSeasonWarmFlights.delete(key));

  relatedSeasonWarmFlights.set(key, request);
  return request;
}

function scheduleFranchiseArtworkWarm(show) {
  if (!show?.anilistFranchise) return;
  ensureFranchiseShowsInCatalog(show);
  const seasons = getDetailSeasons(show);
  const nav = buildSeasonNav(show, seasons);
  let active = nav.findIndex((entry) => entry.isCurrent);
  if (active < 0) active = 0;
  const ordered = nav
    .map((entry, index) => ({ entry, index, distance: Math.abs(index - active) }))
    .filter(({ entry }) => entry.relatedShowId)
    .sort((a, b) => a.distance - b.distance || a.index - b.index);
  const targets = ordered
    .map(({ entry, distance }) => ({
      target: state.shows.find((candidate) => String(candidate.id) === String(entry.relatedShowId) || getShowKey(candidate) === String(entry.relatedShowId)),
      priority: distance <= 1
    }))
    .filter(({ target }) => target);
  if (!targets.length) return;

  const warmKey = targets.map(({ target }) => target.id || target.anilistId).join("|");
  if (show._franchiseArtworkWarmKey === warmKey) return;
  show._franchiseArtworkWarmKey = warmKey;
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const item = targets[cursor++];
      await warmRelatedSeasonShow(item.target, item.priority);
    }
  };
  Promise.allSettled([worker(), worker()]).catch(() => {});
}

function getCarouselArtwork(show = {}) {
  const poster = String(show.image || show.poster || show.cover || "").trim();
  const candidates = [
    // Prefer the high-resolution TMDB backdrop when it has resolved — it's much
    // sharper than the AniList banner, which keeps the hero looking professional.
    show.tmdbBackdrop,
    show.adultCinematicBackdrop,
    show.highQualityBackground,
    show.images?.backdrop,
    show.images?.banner,
    show.banner,
    show.backdrop,
    show.heroImage,
    show.wideImage,
    show.landscapeImage
  ];
  return pickImage(candidates
    .map((value) => String(value || "").trim())
    .map((value) => hqImage(value))
    .filter((value) => value && value !== poster && !isArtworkLowQuality(value, "backdrop")));
}

// A strip (1900 x 400) over a tall screen is blown up two or three times. There the cover,
// whole and at its own size, looks better: see "composed" in placeArtwork.
function stripIsTooShort(url) {
  return /\/media\/anime\/banner\/|cdn\.animeav1\.com\/backdrops\//.test(String(url || ""))
    && typeof window !== "undefined" && window.innerWidth > 860 && window.innerHeight > 640;
}

// Best vertical poster/card art: TMDB season poster → TMDB show poster →
// AniList extraLarge/large cover → existing cover. (Pre-player poster chain.)
function getWatchPosterArtwork(show = {}, season = null) {
  show = show || {};
  season = season || {};
  const rawCandidates = [
    show.adultPortraitCover,
    typeof SeasonNormalization !== "undefined" ? SeasonNormalization.diamondEntryScope?.(show)?.posterUrl : "",
    curatedDottoKoniArtwork(show)?.poster,
    // TMDB key art first, season-specific before show-wide. It is 2000x3000 where
    // the scraped cover is 225x350 and the AniList one 460x690, so leading with
    // images.poster - which for a scraped row is whatever the source supplied -
    // meant the sharpest art available sat unused behind it.
    show.tmdbSeasonPoster,
    show.tmdbPosterBorrowed ? show.coverImageLarge : show.tmdbPoster,
    show.images?.poster,
    show.images?.cover,
    show.images?.thumbnail,
    show.coverImageLarge,
    show.image,
    show.poster,
    show.cover,
    show.coverImage,
    show.thumbnail,
    show.veoPoster,
    season?.image,
    show.images?.banner,
    show.images?.backdrop,
    show.banner,
    show.backdrop
  ];
  const candidates = rawCandidates.flatMap((value) => {
    const raw = String(value || "").trim();
    const sourcePoster = animeAv1ArtworkVariant(raw, "poster");
    return [sourcePoster, raw].map((url) => hqImage(url)).filter(Boolean);
  });
  candidates.forEach((url) => { if (url) verticalArt.add(url); });
  return pickImage(candidates);
}

const stableArtworkChoices = new Map();

function artworkShowIdentity(show = {}) {
  if (show.anilistId) return `anilist-${show.anilistId}`;
  if (show.malId) return `mal-${show.malId}`;
  return String(show.id || show.slug || show.title || "");
}

function stableArtworkCandidates(show, candidates, role) {
  const identity = artworkShowIdentity(show);
  const key = `${role}:${identity}`;
  const diamondPoster = role === "poster" && typeof SeasonNormalization !== "undefined"
    ? SeasonNormalization.diamondEntryScope?.(show)?.posterUrl : "";
  const previous = diamondPoster || stableArtworkChoices.get(key);
  const valid = (url) => url && !isArtworkLowQuality(url, role)
    && (typeof ImageResolver === "undefined" || !ImageResolver.isImageFailed(url));
  const choices = [...new Set([previous, ...candidates].filter(valid))];
  if (choices.length) {
    stableArtworkChoices.set(key, choices[0]);
    if (stableArtworkChoices.size > 2000) stableArtworkChoices.delete(stableArtworkChoices.keys().next().value);
  } else stableArtworkChoices.delete(key);
  return choices;
}

function getCardPosterCandidates(show = {}) {
  const curated = curatedDottoKoniArtwork(show);
  const candidates = [
    show.adultPortraitCover,
    typeof SeasonNormalization !== "undefined" ? SeasonNormalization.diamondEntryScope?.(show)?.posterUrl : "",
    curated?.poster,
    show.tmdbSeasonPoster,
    show.tmdbPosterBorrowed ? "" : show.tmdbPoster,
    show.coverImageLarge,
    show.images?.poster,
    show.images?.cover,
    show.jikanImage,
    show.coverImage,
    show.image,
    show.poster,
    show.cover,
    show.thumbnail,
    show.images?.thumbnail
  ];
  if (isAdultCatalogShow(show)) {
    candidates.push(
      show.veoPoster,
      show.underHentaiBackdrop,
      show.adultBackground,
      show.images?.backdrop,
      show.images?.banner,
      show.backdrop,
      show.banner,
      show.highQualityBackground
    );
  }
  const expanded = [];
  candidates.forEach((value) => {
    const raw = String(value || "").trim();
    if (!raw) return;
    // VeoHentai removed its historical /wp-content/uploads poster set. Ignore
    // those URLs even when an older catalog is restored from browser cache, so
    // cards immediately reach their verified source artwork.
    if (isRetiredAdultArtwork(raw)) return;
    if (/(^|\/)logo-(?:round|mark|wordmark|transparent)/i.test(raw)) return;
    const sourcePoster = animeAv1ArtworkVariant(raw, "poster");
    [sourcePoster, raw].filter(Boolean).forEach((candidate) => {
      const upgraded = hqImage(candidate);
      if (upgraded) expanded.push(upgraded);
      if (candidate !== upgraded) expanded.push(candidate);
    });
  });
  // Its own pictures come first; then the poster of its nearest season.
  if (show.tmdbPosterBorrowed && show.tmdbPoster) expanded.push(hqImage(show.tmdbPoster));
  expanded.forEach((url) => { if (url) verticalArt.add(url); });
  // And last its wide picture, which the card shows whole.
  if (!isAdultCatalogShow(show) && show.tmdbBackdrop) expanded.push(hqImage(show.tmdbBackdrop));
  const reachable = [...new Set(expanded)].filter((url) => {
    try { return typeof ImageResolver === "undefined" || !ImageResolver.isImageFailed(url); }
    catch { return true; }
  });
  const usable = reachable.filter((url) => !isArtworkLowQuality(url, "poster"));
  // A title-specific repair must also replace artwork restored by an older build.
  if (curated && usable.includes(curated.poster)) {
    stableArtworkChoices.set(`poster:${artworkShowIdentity(show)}`, curated.poster);
  }
  const chosen = stableArtworkCandidates(show, usable, "poster");
  // A small or square picture still beats an empty card.
  return chosen.length ? chosen : reachable;
}

function getBackdropSeasonNumber(season = null) {
  const explicit = Number(season?.season || season?.seasonNumber || 0);
  if (explicit) return explicit;
  const active = Number(state.activeSeasonIndex || 0) + 1;
  return active > 0 ? active : 1;
}

function seasonWideBackdropCandidates(show = {}, season = null) {
  const seasonNumber = getBackdropSeasonNumber(season);
  return [
    season?.tmdbBackdrop,
    season?.highQualityBackground,
    season?.banner,
    season?.backdrop,
    seasonNumber && show.tmdbSeasonBackdropsBySeason ? show.tmdbSeasonBackdropsBySeason[seasonNumber] : "",
    season?.wideImage,
    season?.landscapeImage
  ].map((value) => hqImage(String(value || "").trim()));
}

function seasonPosterFallbackCandidates(show = {}, season = null) {
  const seasonNumber = getBackdropSeasonNumber(season);
  return [
    seasonNumber && show.tmdbSeasonPostersBySeason ? show.tmdbSeasonPostersBySeason[seasonNumber] : "",
    season?.tmdbSeasonPoster,
    show.tmdbSeasonPoster,
    season?.poster,
    season?.image
  ].map((value) => hqImage(String(value || "").trim()));
}

function animeAv1BackdropCandidates(show = {}, season = null) {
  return [
    show.animeAv1Backdrop,
    show.images?.poster,
    show.images?.cover,
    show.image,
    show.poster,
    show.cover,
    show.thumbnail,
    season?.image,
    season?.poster
  ].map((value) => animeAv1ArtworkVariant(value, "backdrop")).filter(Boolean);
}

function watchBackdropKey(show = {}, season = null) {
  return `${show?.id || show?.anilistId || show?.title || "show"}:s${getBackdropSeasonNumber(season)}`;
}

function isAdultCatalogShow(show = {}) {
  if (!show) return false;
  return Boolean(
    show.adultSource ||
    show.isAdult ||
    show.adult ||
    String(show.id || "").startsWith("adult-underhentai-") ||
    (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show))
  );
}

function underHentaiBackdropCandidates(show = {}, season = null) {
  if (!isAdultCatalogShow(show)) return [];
  const screenshots = [
    ...(Array.isArray(season?.screenshots) ? season.screenshots : []),
    ...(Array.isArray(show?.screenshots) ? show.screenshots : []),
    ...(Array.isArray(season?.episodes) ? season.episodes.flatMap((episode) => [
      ...(Array.isArray(episode?.screenshots) ? episode.screenshots : []),
      episode?.banner,
      episode?.backdrop,
      episode?.adultBackground
    ]) : [])
  ];
  return [
    show.adultCinematicBackdrop,
    show.veoBackdrop,
    season?.highQualityBackground,
    show.highQualityBackground,
    show.underHentaiBackdrop,
    season?.underHentaiBackdrop,
    show.adultBackground,
    season?.adultBackground,
    ...screenshots,
    show.images?.backdrop,
    show.images?.banner,
    show.backdrop,
    show.banner,
    season?.backdrop,
    season?.banner,
    show.mainWallpaper,
    season?.mainWallpaper,
    show.underHentaiImage,
    season?.underHentaiImage,
    show.images?.poster,
    show.images?.cover,
    show.image,
    show.poster,
    show.cover,
    show.thumbnail,
    show.coverImage
  ].map((value) => hqImage(String(value || "").trim()));
}

const HELL_MODE_WATCH_BACKDROP = "https://image.tmdb.org/t/p/original/gf62V8UBVBMFPpD9yI0UFvkFvq2.jpg";
const STEEL_BALL_RUN_WATCH_BACKDROP = "https://image.tmdb.org/t/p/original/4ATJwDwspxLCYEZaRbCpIyxd7Wo.jpg";
const NIA_LISTON_WATCH_BACKDROP = "https://image.tmdb.org/t/p/original/5obfnImCRn0LzQnRb4jxuCJRlxd.jpg";

const DOTTO_KONI_ARTWORK = Object.freeze({
  poster: "https://image.tmdb.org/t/p/original/3INoBmgKVIhs3VJ0zCPd7WOrk1Q.jpg",
  backdrop: "https://image.tmdb.org/t/p/original/1nvQIKGeY4nY672DvIrKbk1RYRg.jpg"
});

function curatedDottoKoniArtwork(show = {}) {
  if (isAdultCatalogShow(show)) return null;
  const ids = [show.catalogAnimeId, show.id].filter(Boolean).map(String);
  const exact = ids.some((id) => /(?:^|-)animeav1-dotto-koni-chan$/.test(id))
    || Number(show.anilistId || show.malId) === 1684;
  return exact ? DOTTO_KONI_ARTWORK : null;
}

function curatedWatchBackdrop(show = {}) {
  // Exact identity only: the older pinned backdrop is 1320x743; this is the
  // same series' 1919x1080 original, not an enlarged banner or episode still.
  const niaListon = Number(show.anilistId) === 206949 || Number(show.malId) === 63382
    || Number(show.tmdbId) === 312850;
  if (niaListon && !isAdultCatalogShow(show)) return pickImage([NIA_LISTON_WATCH_BACKDROP]) || "";
  const diamond = typeof SeasonNormalization !== "undefined" ? SeasonNormalization.diamondEntryScope?.(show) : null;
  if (diamond?.backdropPath) return pickImage([`https://image.tmdb.org/t/p/original${diamond.backdropPath}`]) || "";
  // Also correct franchise artwork restored from an older client cache.
  const steelBallRun = [show.catalogAnimeId, show.id].some((id) =>
    /(?:^|-)animeav1-steel-ball-run-jojo-no-kimyou-na-bouken$/.test(String(id || "")))
    || Number(show.anilistId) === 190327 || Number(show.malId) === 61469;
  if (steelBallRun && !isAdultCatalogShow(show)) return pickImage([STEEL_BALL_RUN_WATCH_BACKDROP]) || "";
  const koniArt = curatedDottoKoniArtwork(show);
  if (koniArt) return pickImage([koniArt.backdrop]) || "";
  const identity = `${show.catalogAnimeId || show.id || ""} ${show.title || ""}`.toLowerCase();
  if (!/hell.mode.*yarikomi/.test(identity) && Number(show.tmdbId) !== 280049) return "";
  try {
    if (typeof ImageResolver !== "undefined" && ImageResolver.isImageFailed(HELL_MODE_WATCH_BACKDROP)) return "";
  } catch { /* Use the known artwork when the resolver is unavailable. */ }
  return HELL_MODE_WATCH_BACKDROP;
}

// Best wide cinematic backdrop: show-wide wallpaper first, then season-specific
// art only when it is the best thing available. Known-broken URLs are skipped so
// a 404'd image never wins.
function getWatchBackdropArtwork(show = {}, season = null) {
  show = show || {};
  season = season || {};
  const curatedBackdrop = curatedWatchBackdrop(show);
  if (curatedBackdrop) return curatedBackdrop;
  // If this title was opened from the carousel, keep the exact artwork the user
  // just saw. It is already warm in cache and avoids a visually different detail
  // background while metadata enrichment finishes.
  const paintedCarouselArt = hqImage(String(show._paintedCarouselArtwork || "").trim());
  if (paintedCarouselArt) return paintedCarouselArt;
  const strips = typeof stripIsTooShort === "function" && !isAdultCatalogShow(show) ? stripIsTooShort : () => false;
  const carouselArt = getCarouselArtwork(show);
  if (carouselArt && !strips(carouselArt) && !isArtworkLowQuality(carouselArt, "backdrop")) return carouselArt;
  const adultArt = pickImage(underHentaiBackdropCandidates(show, season)
    .filter((url) => !isArtworkLowQuality(url, "backdrop")));
  if (adultArt) return adultArt;
  const candidates = [
    // Same order the carousel uses (getCarouselArtwork): the TMDB backdrop first,
    // because it is a true 16:9 frame at 1920x1080 or better, where every banner
    // source - AniList and AnimeAV1 alike - is a 1900x400 strip. Leading with
    // images.banner is what made the watch background look worse than the hero for
    // the same show.
    show.tmdbBackdrop,
    show.images?.backdrop,
    show.highQualityBackground,
    show.images?.banner,
    show.banner,
    show.bannerImage,
    show.backdrop,
    show.heroImage,
    show.wideImage,
    show.landscapeImage,
    show.jikanBackground,
    ...seasonWideBackdropCandidates(show, season),
    // AnimeAV1's own strip ranks last among the WIDE options. It is 1900x400
    // (ratio 4.75 - artworkDimensionsAreUseful() calls that a banner, not a
    // backdrop) and 377 of 977 derived URLs 403. Ranked first, as it was, a show
    // committed to the strip and never upgraded once TMDB resolved. It is still far
    // better than dropping to a portrait poster, so it stays above those - and it is
    // the only wide art the ~1000 scraped-only titles have at all.
    ...animeAv1BackdropCandidates(show, season),
    ...seasonPosterFallbackCandidates(show, season),
    show.coverImageLarge,
    show.images?.poster,
    show.images?.cover,
    show.tmdbPoster,
    show.poster,
    show.cover,
    show.coverImage,
    show.image
  ].map((value) => hqImage(String(value || "").trim()));
  const usable = candidates.filter((url) => !isArtworkLowQuality(url, "backdrop"));
  return pickImage(usable.filter((url) => !strips(url))) || pickImage(usable);
}

// Pick the first usable image, skipping known-broken URLs when the resolver is
// available. Falls back to a plain first-truthy when it isn't.
function pickImage(candidates) {
  if (typeof ImageResolver !== "undefined") return ImageResolver.firstValidImage(candidates) || "";
  return candidates.find(Boolean) || "";
}

function stableVisualHue(value = "") {
  let hash = 0;
  for (const char of String(value)) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  return Math.abs(hash) % 360;
}

function animeBackdropFallback(show = {}) {
  const hue = stableVisualHue(show.id || show.title || show.romajiTitle);
  const hue2 = (hue + 72) % 360;
  return [
    `radial-gradient(circle at 72% 24%, hsla(${hue2}, 78%, 55%, 0.28), transparent 38%)`,
    `radial-gradient(circle at 28% 72%, hsla(${hue}, 84%, 48%, 0.22), transparent 42%)`,
    "linear-gradient(118deg, #070811 0%, #111428 48%, #080914 100%)"
  ].join(", ");
}
