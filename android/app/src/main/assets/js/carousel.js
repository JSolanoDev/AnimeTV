// The hero of Home: its slides, its miniatures, and pictures that fail or arrive late.
// Part of client.js: same global scope, loaded before it, and only declarations.

// Stable hero line-up. Once a healthy set of featured shows is chosen we keep it
// fixed across background re-renders (trailers resolving, airing-data enrichment)
// so the hero never visibly reshuffles — that reshuffle was what made the title
// appear to "blink" on load and during updates.
let _carouselStableIds = [];
let _carouselPaintedId = null;
let _carouselPaintedShow = null;

function buildStableCarouselItems(pool) {
  const MAX = 8;
  const adult = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const selectedId = adult ? _carouselStableIds[state.carouselIndex] : "";
  const ordered = [];
  const seen = new Set();
  for (const show of pool) {
    if (!show) continue;
    const id = String(show.id || getShowKey(show));
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ordered.push(show);
    if (ordered.length >= MAX) break;
  }
  _carouselStableIds = ordered.map((s) => String(s.id));
  if (selectedId) {
    const selectedIndex = _carouselStableIds.indexOf(selectedId);
    if (selectedIndex >= 0) state.carouselIndex = selectedIndex;
  }
  return ordered;
}

function resetReleaseCarouselLineup() {
  state.carouselIndex = 0;
  _carouselStableIds = [];
  _carouselPaintedId = null;
  _carouselPaintedShow = null;
  _carouselDotsHtml = null;
  _carouselIndicatorImagesReady = false;
  _carouselIndicatorHydrationQueued = false;
  _carouselIndicatorHydrationGeneration += 1;
  if (carouselIndicators) {
    carouselIndicators.hidden = true;
    carouselIndicators.setAttribute("aria-busy", "true");
    carouselIndicators.innerHTML = "";
  }
}

// A release that arrives takes its place in the line-up without changing the title the
// viewer is looking at.
function keepCarouselSlide() {
  const index = recentReleaseCarouselShows(8).findIndex((show) => String(show.id || "") === _carouselPaintedId);
  if (index >= 0) state.carouselIndex = index;
}

function recentReleaseCarouselShows(limit = 8) {
  if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) {
    const ready = [];
    for (const show of adultSourceOrderedShows(HOME_CARD_LIMIT)) {
      if (!carouselResolvedBackdropArtwork(show)) continue;
      ready.push(show);
      if (ready.length >= limit) break;
    }
    return ready;
  }
  const providerReleases = buildAnimeAv1ReleaseCards(HOME_CARD_LIMIT, { applyUiFilters: false })
    .filter((show) => carouselShowIsReady(show));
  if (providerReleases.length) return providerReleases.slice(0, limit);
  if (state.av1Latest?.length) return [];
  return recentlyAiredShows(HOME_CARD_LIMIT).filter((show) => carouselShowIsReady(show)).slice(0, limit);
}

function carouselShowIsReady(show = {}) {
  const art = verifiedCarouselArtwork(show.carouselArtwork, show.tmdbBackdrop);
  return Boolean(art && confirmedCarouselAiringInstant(show)
    && !isArtworkLowQuality(art, "backdrop")
    && (typeof ImageResolver === "undefined" || !ImageResolver.isImageFailed(art)));
}

// Hero backdrop: prefer a dedicated landscape banner, fall back to the poster so
// the carousel still shows real artwork when banners are missing.
function carouselArtworkOrPoster(show = {}) {
  return getCarouselArtwork(show) || String(show.image || show.poster || show.cover || "").trim();
}

function adultCarouselDimensionsAreHD(dimensions = {}) {
  const width = Number(dimensions?.width || 0);
  const height = Number(dimensions?.height || 0);
  const ratio = width / height;
  return width >= 1280 && height >= 720 && ratio >= 1.35 && ratio <= 2.6;
}

function adultCarouselArtworkCandidates(show = {}) {
  // Never stretch a cover or a shallow banner into a cinematic hero. Reuse the
  // dimensions of images already requested; do not probe the catalog again.
  const candidates = [...new Set([
    show.adultCinematicBackdrop, show.veoBackdrop, show.hentaiOceanBackdrop, show.tmdbBackdrop,
    show.highQualityBackground, show.underHentaiBackdrop, show.adultBackground,
    show.images?.backdrop, show.images?.banner, show.backdrop, show.banner,
    show.heroImage, show.wideImage, show.landscapeImage
  ].map((value) => cinematicArtworkSourceUrl(hqImage(String(value || "").trim())))
    .filter((value) => value && !isArtworkLowQuality(value, "adult-carousel")
      && !isArtworkLowQuality(value, "backdrop")
      && (typeof ImageResolver === "undefined" || !ImageResolver.isImageFailed(value))))];
  const ready = [];
  const pending = [];
  for (const url of candidates) {
    const dimensions = preloadedArtworkDimensions.get(cinematicBackdropUrl(url));
    if (!dimensions) pending.push(url);
    else if (adultCarouselDimensionsAreHD(dimensions)) ready.push(url);
  }
  return [...ready, ...pending];
}

function carouselResolvedBackdropArtwork(show = {}) {
  const adult = isAdultCatalogShow(show);
  if (!adult) return carouselShowIsReady(show) ? show.carouselArtwork.url : "";
  return adultCarouselArtworkCandidates(show)[0] || "";
}

// Give the live latest feed a brief head start. The bootstrap is rebuilt from
// current catalog data on each deployment, so it can safely paint if that feed
// is slow instead of leaving the home hero empty for six seconds.
const CAROUSEL_PROVISIONAL_HOLD_MS = 1500;
let _carouselProvisionalSince = 0;

function carouselLineupIsProvisional() {
  if (state.av1Latest?.length || (typeof AdultMode !== "undefined" && AdultMode.isEnabled())) {
    _carouselProvisionalSince = 0;
    return false;
  }
  if (state.catalogTier !== "bootstrap") { _carouselProvisionalSince = 0; return false; }
  const now = Date.now();
  if (!_carouselProvisionalSince) {
    _carouselProvisionalSince = now;
    // Nothing else repaints if the full catalogue never lands, so book the one
    // render that ends the hold.
    window.setTimeout(() => { if (state.route === "home") renderCarousel(); }, CAROUSEL_PROVISIONAL_HOLD_MS + 50);
  }
  return (now - _carouselProvisionalSince) < CAROUSEL_PROVISIONAL_HOLD_MS;
}

// A blurred PREVIEW of the slide while its full-resolution backdrop loads - the
// effect the anime detail page uses, but NOT the same file. Painting the 4K image
// itself as a second blurred layer is exactly what was removed from here:
// Chromium composited an extra full-screen surface, and the progressive decode
// exposed a blocky half of the next slide. A small copy of the same artwork
// decodes in one go and looks right once blurred - for TMDB it is the CDN's own
// w342, so not even a function invocation.
function carouselBlurSourceUrl(art) {
  const raw = String(art || "").trim();
  return raw ? imageDeliveryUrl(cinematicArtworkSourceUrl(raw), CAROUSEL_BLUR_WIDTH, CAROUSEL_BLUR_QUALITY) : "";
}

function clearCarouselBlurPlaceholder() {
  if (!carouselStage || !carouselBackdropBlur) return;
  // Called on every repaint of a settled slide, so do nothing when there is
  // nothing to clear.
  if (!carouselStage.classList.contains("has-blur-placeholder") && !carouselBackdropBlur.style.backgroundImage) return;
  const token = ++_carouselBlurToken;
  // Hold the class until the wait surface has finished fading out (160ms).
  // Dropping it at once would snap that surface back to its opaque background
  // mid-fade and flash a dark frame over the image that just arrived.
  window.setTimeout(() => {
    if (token !== _carouselBlurToken) return;
    carouselStage.classList.remove("has-blur-placeholder");
    // Then drop the image, so the blurred layer stops existing as a GPU
    // surface: it is a loading aid, not part of the design.
    window.setTimeout(() => {
      if (token !== _carouselBlurToken) return;
      carouselBackdropBlur.style.backgroundImage = "";
    }, 420);
  }, 200);
}

// Drop whatever preview is up, AT ONCE: it belongs to an earlier image - on a
// slide change, another anime. (The fade hold in clearCarouselBlurPlaceholder is
// only for a reveal of the same slide.) Without this, a next slide that is still
// resolving its artwork, or that loads no preview, sat under the previous
// slide's blurred art - the wait surface is transparent while the class is on.
function resetCarouselBlurPlaceholder() {
  if (!carouselStage || !carouselBackdropBlur) return 0;
  const token = ++_carouselBlurToken;
  carouselStage.classList.remove("has-blur-placeholder");
  if (carouselBackdropBlur.style.backgroundImage) {
    // Release the old image once it has faded - unless a newer preview has
    // already landed and switched the layer back on.
    window.setTimeout(() => {
      if (token !== _carouselBlurToken) return;
      if (carouselStage.classList.contains("has-blur-placeholder")) return;
      carouselBackdropBlur.style.backgroundImage = "";
    }, 420);
  }
  return token;
}

function showCarouselBlurPlaceholder(art, deliveredArt) {
  if (!carouselStage || !carouselBackdropBlur || !carouselBackdropImage) return;
  // First, whatever was up goes - even when no new preview follows.
  const token = resetCarouselBlurPlaceholder();
  const source = carouselBlurSourceUrl(art);
  // No gain when the preview would be the very file already being fetched (a
  // TMDB portrait resolves to w342 either way; so does any file:// asset).
  if (!source || source === deliveredArt) return;
  const preview = new Image();
  preview.referrerPolicy = "no-referrer";
  preview.decoding = "async";
  preview.onload = () => {
    // Only for the slide still being loaded, and only if the real image has not
    // already arrived - a preview landing after it would just flash.
    if (token !== _carouselBlurToken) return;
    if (carouselBackdropImage.getAttribute("src") !== deliveredArt) return;
    if (!carouselStage.classList.contains("is-backdrop-loading")) return;
    // `complete` only means the response finished. Chromium can still be
    // decoding its first low-detail pass, so only a URL explicitly committed by
    // the full-image decode callback is safe to reveal.
    if (carouselBackdropImage.dataset.decodedSrc === deliveredArt) return;
    carouselBackdropBlur.style.backgroundImage = `url("${source}")`;
    carouselStage.classList.add("has-blur-placeholder");
    // A recognisable preview is enough to lift the splash; the sharpening then
    // happens in view.
    signalAppLoader("hero");
  };
  // A failed preview leaves the existing quiet loading surface, unchanged.
  preview.onerror = () => {};
  preview.src = source;
}

function applyCarouselArtworkLayout(img) {
  // Missing wide artwork must not turn a decoded poster into a permanent blur.
  // Keep small/portrait/strip fallbacks within their native width instead.
  img.classList.remove("is-soft-art");
  img.classList.toggle("is-contained-art", !artworkDimensionsAreUseful(img, "carousel"));
  img.style.setProperty("--carousel-native-width", `${img.naturalWidth}px`);
}

function renderCarousel() {
  // The hero mirrors the provider's newest release feed. It never pads with old
  // high-scoring catalog entries, so every slide represents a recent episode.
  let pool = recentReleaseCarouselShows(8);
  // See CAROUSEL_PROVISIONAL_HOLD_MS: a line-up chosen from the bootstrap
  // snapshot is guaranteed to be replaced, so decline to choose one yet. An
  // empty pool falls into the not-ready branch below, which already leaves a
  // restored hero alone and only paints the placeholder when there is genuinely
  // nothing to show.
  if (carouselLineupIsProvisional()) pool = [];
  // Stable line-up so the hero doesn't reshuffle/blink when trailers or airing
  // data resolve in the background.
  const items = buildStableCarouselItems(pool);
  if (!items.length) {
    const waitingForCatalog = ["none", "bootstrap", "cache"].includes(state.catalogTier) && !state.av1Latest?.length;
    if (!waitingForCatalog && heroMemoActive) {
      heroMemoActive = false;
      clearHeroMemo();
    }
    _carouselPaintedId = null;
    _carouselPaintedShow = null;
    carouselStage.classList.add("is-loading");
    _carouselPreviewShowId = "";
    // No slide, so no slide's preview either.
    resetCarouselBlurPlaceholder();
    // A restored hero is real artwork for a real show, and it is already on
    // screen. Replacing it with the placeholder for the ~150ms before the
    // catalogue arrives is what made every load read as "it shows one anime,
    // then something else": memo art -> placeholder + "Loading anime..." ->
    // the actual hero. Measured: placeholder at 405ms, real art at 560ms.
    // Only paint the placeholder when there is genuinely nothing to show.
    if (!heroMemoActive) {
      carouselBackdrop.classList.remove("has-banner");
      carouselBackdrop.style.backgroundImage = "linear-gradient(135deg, #121733 0%, #1b1a3b 38%, #0b2637 100%)";
      if (carouselBackdropImage) {
        carouselBackdropImage.src = "hero-backdrop-placeholder.webp?v=1217";
        carouselBackdropImage.removeAttribute("srcset");
        carouselBackdropImage.classList.remove("has-banner");
      }
      carouselTitle.textContent = waitingForCatalog ? "Loading ZenkaiTV..." : "ZenkaiTV";
      carouselText.textContent = waitingForCatalog ? "Getting the catalog ready." : "";
      carouselMeta.textContent = waitingForCatalog ? "Please wait" : "";
    }
    if (!waitingForCatalog) signalAppLoader("hero");
    carouselOpen.removeAttribute("data-open-show");
    carouselOpen.disabled = true;
    if (carouselIndicators) {
      carouselIndicators.hidden = true;
      carouselIndicators.setAttribute("aria-busy", "true");
      carouselIndicators.innerHTML = "";
    }
    return;
  }
  carouselStage.classList.remove("is-loading");
  carouselOpen.disabled = false;
  if (state.carouselIndex >= items.length) state.carouselIndex = 0;
  if (state.carouselIndex < 0) state.carouselIndex = items.length - 1;
  const show = items[state.carouselIndex];

  // Keep the indicator strip in sync (cheap), but skip the heavy title / backdrop
  // / trailer repaint when the displayed anime hasn't actually changed. Repainting
  // identical content on every background render is what made the hero "blink".
  renderCarouselIndicators(items);
  // Hold the restored hero while the catalogue is still the bootstrap payload.
  // Painting a bootstrap pick over a correct remembered one, only to replace it
  // again when the full catalogue lands, is the "it loads another anime first"
  // behaviour. With no memo (first ever visit) this does not apply and the
  // bootstrap hero paints as before - there is nothing better to show.
  const hasFreshReleaseLineup = Boolean(state.av1Latest?.length)
    || (typeof AdultMode !== "undefined" && AdultMode.isEnabled() && adultSourceOrderedShows().length);
  if (heroMemoActive && state.catalogTier === "bootstrap" && !hasFreshReleaseLineup) return;
  if (String(show.id || "") === _carouselPaintedId
    && (!isAdultCatalogShow(show) || show._adultCarouselSelectedArtwork === carouselResolvedBackdropArtwork(show))) {
    // A newly confirmed slot or episode can arrive without changing the title.
    // Refresh its text/target without restarting the decoded backdrop or trailer.
    updateReleaseCarouselMeta(show);
    return;
  }
  _carouselPaintedId = String(show.id || "");
  // Metadata refreshes reset the paint cache, but still belong to the same image.
  // Only a different anime should discard a preview whose full image is pending.
  if (_carouselPreviewShowId !== artworkShowIdentity(show)) {
    _carouselPreviewShowId = artworkShowIdentity(show);
    resetCarouselBlurPlaceholder();
  }

  // Load only the high-resolution TMDB backdrop as the final hero. Once that URL
  // is known, a tiny copy of that exact image supplies the blurred loading state;
  // provider artwork is never shown first because it may be a different picture.
  // A show with no TMDB match falls back to its source artwork. Bounded: resolve
  // once per show, current item only.
  const hiResArt = carouselResolvedBackdropArtwork(show);
  // Resolve the backdrop AT MOST ONCE per show (_carouselResolveTried). Without
  // this guard, a show whose TMDB resolution THROWS (network error) never sets
  // _tmdbResolved, so `resolving` stays true and the .then below re-renders the
  // carousel forever — an infinite loop that freezes the tab and spams the proxy.
  // After one attempt we just fall back to the banner.
  const shouldStartResolution = !hiResArt
    && !show._tmdbResolved
    && !show._carouselResolveTried
    && !show._carouselResolvePending
    && typeof enrichTmdbImages === "function";
  const catalogArtworkPending = !isAdultCatalogShow(show)
    && ["none", "bootstrap", "cache"].includes(state.catalogTier);
  const resolving = !hiResArt && (
    Boolean(show._carouselResolvePending) || shouldStartResolution || catalogArtworkPending
  );
  if (shouldStartResolution) {
    // The artwork lookup is part of loading too. Without this class, a restored
    // low-resolution release image and the selector remain visible for the full
    // TMDB request, even though the final backdrop has not been chosen yet.
    carouselStage.classList.add("is-backdrop-loading");
    show._carouselResolveTried = true;
    show._carouselResolvePending = true;
    const repaintResolvedArtwork = () => {
      show._carouselResolvePending = false;
      if (state.route === "home" && String(items[state.carouselIndex]?.id || "") === String(show.id)) {
        _carouselPaintedId = null; // force a repaint now that the backdrop resolved
        renderCarousel();
      }
    };
    // A failed lookup still needs a repaint. _carouselResolveTried prevents a
    // retry loop, and the next render selects the source artwork fallback.
    enrichTmdbImages(show, { refresh: false })
      .then(repaintResolvedArtwork, repaintResolvedArtwork)
      .catch(() => {});
  }
  // Warm only the immediate next slide and preload its hero image. It has the
  // full seven-second dwell of the current slide to finish; warming three future
  // shows at once only competed with the visible image and video intent requests.
  const preloadHeroImage = (s) => {
    const a = s ? carouselResolvedBackdropArtwork(s) : "";
    if (a) preloadCinematicBackdrop(a, false);
    if (a && typeof onTv === "function" && onTv()) readyTvPicture(cinematicBackdropUrl(a));
  };
  if (typeof enrichTmdbImages === "function" && items.length > 1) {
    const next = items[(state.carouselIndex + 1) % items.length];
    if (next && String(next.id) !== String(show.id)) {
      // Even at low priority, starting the next slide's full backdrop together
      // with the visible one split the connection: measured 498 KB next-slide
      // bytes arriving alongside a 231 KB visible hero. Wait for the visible
      // hero (bounded), then warm the next slide well inside the dwell.
      const paintedId = String(show.id || "");
      const warmNext = () => {
        if (_carouselPaintedId !== paintedId) return;
        // A remote goes back as easily as forward.
        if (typeof onTv === "function" && onTv()) preloadHeroImage(items[(state.carouselIndex + items.length - 1) % items.length]);
        if (!isAdultCatalogShow(next) || next._tmdbResolved) preloadHeroImage(next);
        else enrichTmdbImages(next, { refresh: false }).then(() => preloadHeroImage(next)).catch(() => {});
      };
      if (!hiResArt || !carouselBackdropImage) warmNext();
      else Promise.race([
        new Promise((resolve) => {
          // Checked after this render has assigned the visible hero's src.
          window.setTimeout(() => {
            if (carouselBackdropImage.complete && carouselBackdropImage.naturalWidth) { resolve(); return; }
            carouselBackdropImage.addEventListener("load", resolve, { once: true });
            carouselBackdropImage.addEventListener("error", resolve, { once: true });
          }, 0);
        }),
        new Promise((resolve) => window.setTimeout(resolve, 4000))
      ]).then(warmNext, warmNext);
    }
  }
  const hasLandscapeBanner = Boolean(hiResArt || show.banner || show.backdrop || show.heroImage || show.wideImage || show.landscapeImage);
  const art = hiResArt;
  const deliveredArt = art ? cinematicBackdropUrl(art) : "";
  if (isAdultCatalogShow(show)) show._adultCarouselSelectedArtwork = art || "";
  else show._paintedCarouselArtwork = art || "";
  carouselBackdrop.classList.toggle("has-banner", Boolean(art));
  carouselBackdrop.classList.toggle("is-portrait-blur", Boolean(art && !hasLandscapeBanner));
  // The sharp <img> below is the only artwork layer. Painting the same 4K file
  // onto this div as well made Chromium composite a second full-screen surface,
  // then blur and scale it while the image decoded. Besides the GPU cost, that
  // exposed a blocky, half-loaded copy of the next slide. Keep a quiet app-color
  // surface here and reveal the decoded image once it is genuinely ready.
  carouselBackdrop.style.backgroundImage = "linear-gradient(115deg, #090c16 0%, #111728 58%, #0a101b 100%)";
  if (carouselBackdropImage) {
    // Don't let a restored hero be DOWNGRADED. The memo holds the TMDB backdrop
    // this very show had last visit; on a fresh load show.tmdbBackdrop has not
    // resolved yet, so getCarouselArtwork() falls back to the AnimeAV1 1900x400
    // strip. Swapping to that reads as the hero getting worse a moment after it
    // appears (measured on production: TMDB art at 145ms, AnimeAV1 strip at 422ms,
    // same anime). Hold the memo until real TMDB art is available for it again -
    // the upgrade path below then repaints normally once it resolves.
    const memoStillBetter = heroMemoActive
      && _carouselMemoId === String(show.id || "")
      && /image\.tmdb\.org/.test(decodeURIComponent(carouselBackdropImage.getAttribute("src") || ""))
      && !/image\.tmdb\.org/.test(String(art || ""));
    // Real art supersedes any restored hero.
    if (art && !memoStillBetter) heroMemoActive = false;
    // Keep the restored hero styled as a banner until real art lands, otherwise
    // it would be un-styled for the ~800 ms the catalog is still resolving.
    carouselBackdropImage.classList.toggle("has-banner", Boolean(art) || heroMemoActive);
    if (art) {
      carouselBackdropImage.classList.toggle("is-portrait-art", !hasLandscapeBanner);
    }
    if (art && !memoStillBetter && carouselBackdropImage.getAttribute("src") !== deliveredArt) {
      carouselStage.classList.add("is-backdrop-loading");
      carouselBackdropImage.removeAttribute("srcset");
      carouselBackdropImage.removeAttribute("sizes");
      const revealBackdrop = () => {
        if (carouselBackdropImage.getAttribute("src") !== deliveredArt) return;
        const reveal = () => {
          if (carouselBackdropImage.getAttribute("src") !== deliveredArt || !carouselBackdropImage.naturalWidth) return;
          if (isAdultCatalogShow(show)) {
            if (typeof AdultMode === "undefined" || !AdultMode.isEnabled()
              || state.route !== "home" || _carouselPaintedId !== String(show.id || "")) return;
            rememberArtworkDimensions(deliveredArt, carouselBackdropImage);
            if (!adultCarouselDimensionsAreHD(artworkIntrinsicPixels(carouselBackdropImage))) {
              markArtworkLowQuality(art, "adult-carousel");
              show._paintedCarouselArtwork = "";
              _carouselPaintedId = null;
              renderCarousel();
              return;
            }
          }
          applyCarouselArtworkLayout(carouselBackdropImage);
          noteCinematicProxyLoaded(deliveredArt);
          if (isAdultCatalogShow(show)) show._paintedCarouselArtwork = art;
          carouselBackdropImage.dataset.decodedSrc = deliveredArt;
          carouselStage.classList.remove("is-backdrop-loading");
          clearCarouselBlurPlaceholder();
          signalAppLoader("hero");
          carouselPictureShown();
          // Only the canonical transcode is remembered; a CDN stand-in would be
          // rejected (and the memo cleared) by readHeroMemo on the next visit.
          if (isCinematicProxyUrl(deliveredArt)) writeHeroMemo({
            id: String(show.id || ""),
            title: getShowTitle(show) || show.title || "",
            art,
            src: deliveredArt,
            srcset: "",
            portrait: !hasLandscapeBanner,
            adult: isAdultCatalogShow(show),
            adultCarouselArtwork: isAdultCatalogShow(show)
              ? { url: cinematicArtworkSourceUrl(art), ...artworkIntrinsicPixels(carouselBackdropImage) } : undefined,
            carouselArtwork: show.carouselArtwork,
            confirmedNextAiringAt: show.confirmedNextAiringAt,
            broadcastDay: show.broadcastDay,
            broadcastTime: show.broadcastTime,
            broadcastTimezone: show.broadcastTimezone
          });
        };
        if (typeof carouselBackdropImage.decode === "function") {
          carouselBackdropImage.decode().then(reveal).catch(reveal);
        } else {
          reveal();
        }
      };
      carouselBackdropImage.onload = revealBackdrop;
      carouselBackdropImage.onerror = () => {
        if (carouselBackdropImage.getAttribute("src") !== deliveredArt) return;
        if (isAdultCatalogShow(show) && (typeof AdultMode === "undefined" || !AdultMode.isEnabled()
          || state.route !== "home" || _carouselPaintedId !== String(show.id || ""))) return;
        delete carouselBackdropImage.dataset.decodedSrc;
        clearCarouselBlurPlaceholder();
        // A proxy failure says nothing about the artwork: repaint the same art
        // from the CDN instead of rejecting it for the rest of the session.
        if (isCinematicProxyUrl(deliveredArt) && directCinematicArtworkUrl(cinematicArtworkSourceUrl(art))) {
          noteCinematicProxyTrouble("failed");
        } else if (isAdultCatalogShow(show)) markArtworkLowQuality(art, "adult-carousel");
        else {
          markArtworkLowQuality(art, "backdrop");
          try { ImageResolver.markImageFailed(art); } catch { /* resolver optional */ }
        }
        show._paintedCarouselArtwork = "";
        _carouselPaintedId = null;
        renderCarousel();
      };
      if (typeof onTv === "function" && onTv()) showTvPicture(deliveredArt);
      delete carouselBackdropImage.dataset.decodedSrc;
      carouselBackdropImage.src = deliveredArt;
      if (directCinematicArtworkUrl(cinematicArtworkSourceUrl(art))) {
        watchCinematicProxyStall(deliveredArt,
          () => carouselBackdropImage.getAttribute("src") === deliveredArt
            && carouselBackdropImage.dataset.decodedSrc !== deliveredArt
            && !(carouselBackdropImage.complete && carouselBackdropImage.naturalWidth),
          () => {
            show._paintedCarouselArtwork = "";
            _carouselPaintedId = null;
            renderCarousel();
          });
      }
      // Load a small copy of this exact final artwork while the sharp file
      // decodes. The two visible states therefore never use different images.
      showCarouselBlurPlaceholder(art, deliveredArt);
    } else if (art && carouselBackdropImage.dataset.decodedSrc === deliveredArt) {
      carouselStage.classList.remove("is-backdrop-loading");
      clearCarouselBlurPlaceholder();
      signalAppLoader("hero");
    } else if (art && !memoStillBetter) {
      // A bootstrap row may acquire a new provider id while this same URL loads.
      // Keep the blur even after `complete` flips true: decode can still be
      // pending, and that interval was exposing Chromium's blocky first pass.
      carouselStage.classList.add("is-backdrop-loading");
      if (!carouselStage.classList.contains("has-blur-placeholder")) showCarouselBlurPlaceholder(art, deliveredArt);
    } else if (!art && !heroMemoActive) {
      // Keep the sharp layer empty while artwork resolves. The provider image may
      // not match the final TMDB backdrop, so keep the neutral wait surface until
      // the final URL is known instead of briefly showing a different picture.
      // A restored hero is deliberately left alone here — blanking it to
      // transparent and fading back in a moment later is a visible flash.
      const emptyBackdrop = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
      delete carouselBackdropImage.dataset.decodedSrc;
      carouselBackdropImage.src = emptyBackdrop;
      carouselBackdropImage.removeAttribute("srcset");
      if (!resolving) carouselStage.classList.remove("is-backdrop-loading");
      // Genuinely nothing to load for this slide, so nothing to hold the splash for.
      if (!resolving) {
        clearCarouselBlurPlaceholder();
        signalAppLoader("hero");
      }
    }
  }
  if (art && deliveredArt) {
    let lcp = document.getElementById("lcpPreload");
    const addPreload = !lcp;
    if (!lcp) {
      lcp = document.createElement("link");
      lcp.id = "lcpPreload";
      lcp.rel = "preload";
      lcp.as = "image";
      lcp.fetchPriority = "high";
    }
    // Preload the exact same canonical file used by both visual layers.
    lcp.removeAttribute("imagesrcset");
    lcp.removeAttribute("imagesizes");
    lcp.href = deliveredArt;
    if (addPreload) document.head.appendChild(lcp);
  }
  carouselTitle.textContent = getShowTitle(show);
  if (typeof sizeTitle === "function") sizeTitle(carouselTitle, carouselTitle.textContent);
  carouselText.textContent = simpleCarouselText(show);
  // Same derived clock as the Schedule, so one timestamp reads identically on
  // both surfaces instead of the carousel printing a stale 24-hour string.
  //
  // "Local" and "TBA" are placeholders normalizeExternalShow falls back to when
  // no broadcast day is known - they are not weekdays, and printing them put
  // "Local | ACTION" on the hero, which says nothing to a viewer. Drop them and
  // show only what is actually known; no day is better than a fake one.
  updateReleaseCarouselMeta(show);
  carouselStage.dataset.openShow = String(show.id || "");
  // Commit the clickable title only after its text, artwork and episode target
  // have all been painted. This exact object remains the click target even if an
  // auto-advance render starts between pointerdown and click.
  _carouselPaintedShow = show;
  if (typeof syncVideoPreviews === "function") syncVideoPreviews();
}

function weekdayInAppLanguage(day) {
  const index = typeof weekdayIndexFromName === "function" && typeof scheduleDayName === "function" ? weekdayIndexFromName(day) : undefined;
  return index === undefined ? day : scheduleDayName((index + 6) % 7, "short");
}

function updateReleaseCarouselMeta(show) {
  const instant = isAdultCatalogShow(show) ? 0 : confirmedCarouselAiringInstant(show);
  const confirmedDate = instant ? new Date(instant) : null;
  const heroDay = confirmedDate ? weekdayInAppLanguage(formatAiringWeekday(confirmedDate))
    : (["Local", "TBA", ""].includes(String(show.day || "").trim()) ? "" : weekdayInAppLanguage(show.day));
  const releaseEpisode = Number(show._adultReleaseEpisode || show._av1Episode || show.latestAiredEp || show.episode || 0);
  const meta = [
    typeof cardKind === "function" && cardKind(show) !== "main" ? cardEpisodeLabel(show) : releaseEpisode > 0 ? `EP ${releaseEpisode}` : "",
    showHasLatinoDub(show) ? "LATINO" : "",
    heroDay,
    confirmedDate ? formatAiringClock(confirmedDate) : showAiringTimeText(show),
    (typeof catalogWord === "function" ? catalogWord : String)(String(show.genre || "").replace(/^./, (letter) => letter.toUpperCase()))
  ].filter(Boolean).join("  ·  ");
  if (carouselMeta.textContent !== meta) carouselMeta.textContent = meta;
  const target = getCardTarget(show);
  carouselOpen.dataset.openShow = String(show.id || "");
  carouselOpen.dataset.openSeason = String(target.seasonNumber || "");
  carouselOpen.dataset.openEpisode = String(target.episodeNumber || "");
  const providerSlug = String(show._av1Slug || show.animeAv1Slug || "").trim();
  if (providerSlug) carouselOpen.dataset.openProviderSlug = providerSlug;
  else delete carouselOpen.dataset.openProviderSlug;
  if (show._av1ProviderEpisode !== undefined && show._av1ProviderEpisode !== null) {
    carouselOpen.dataset.openProviderEpisode = String(show._av1ProviderEpisode);
  } else {
    delete carouselOpen.dataset.openProviderEpisode;
  }
  _carouselPaintedShow = show;
  if (typeof syncVideoPreviews === "function") syncVideoPreviews();
}

let _carouselDotsHtml = null;
let _carouselIntentWarmTimer = null;

function carouselIndicatorArtwork(show = {}) {
  if (isAdultCatalogShow(show)) return carouselResolvedBackdropArtwork(show);
  // The strip is landscape, like the banner it selects; a poster loses two thirds.
  return carouselResolvedBackdropArtwork(show) || getCardPosterCandidates(show)[0] || carouselArtworkOrPoster(show);
}

// The strip thumbnail is 7.2rem wide (5.5rem on small screens). TMDB has no
// size between w185 and w342, and imageDeliveryUrl rounds 180 up to w342, so a
// 1x desktop downloaded ~3x the pixels it shows. Pick w185 only when it still
// covers the drawn device pixels; 2x/3x screens keep w342. The hydration preload
// and the <img> use this same URL, so the browser never fetches both.
function carouselIndicatorDeliveredUrl(art) {
  const delivered = imageDeliveryUrl(art, 180, 72);
  try {
    const rem = typeof rootFontSize === "function" ? rootFontSize() : parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const devicePx = Math.ceil(7.2 * rem * Math.max(1, Number(window.devicePixelRatio) || 1));
    if (devicePx <= 185 && /^https:\/\/image\.tmdb\.org\/t\/p\/w342\//.test(delivered)) {
      return delivered.replace("/t/p/w342/", "/t/p/w185/");
    }
  } catch { /* keep the default size */ }
  return delivered;
}

function carouselIndicatorImageUrl(show = {}) {
  const art = carouselIndicatorArtwork(show);
  if (!art) return "";
  return isAdultCatalogShow(show) ? imageDeliveryUrl(art, 360, 86)
    : carouselIndicatorDeliveredUrl(art);
}

function warmCarouselIndicatorTarget(show, immediate = false) {
  window.clearTimeout(_carouselIntentWarmTimer);
  if (!show) return;
  const warm = () => {
    const warmResolvedArtwork = () => {
      const art = carouselResolvedBackdropArtwork(show);
      if (!art) return;
      // Start the tiny request first. On a click it paints the blur from the
      // selector cache while the one intended full-resolution request continues.
      void preloadArtworkImage(art, CAROUSEL_BLUR_WIDTH, CAROUSEL_BLUR_QUALITY, true);
      void preloadCinematicBackdrop(art, true);
    };
    if (carouselResolvedBackdropArtwork(show)) {
      warmResolvedArtwork();
      return;
    }
    const resolver = isAdultCatalogShow(show)
      ? hydrateAdultCinematicArtwork(show)
      : (typeof enrichTmdbImages === "function" ? enrichTmdbImages(show, { refresh: false }) : Promise.resolve(show));
    Promise.resolve(resolver).then(warmResolvedArtwork).catch(() => {});
  };
  if (immediate) warm();
  else _carouselIntentWarmTimer = window.setTimeout(warm, 90);
}

function renderCarouselIndicators(items) {
  if (!carouselIndicators) return;
  if (!_carouselIndicatorImagesReady) {
    // Hide the empty strip only until the first thumbnail has decoded.
    carouselIndicators.hidden = true;
    carouselIndicators.setAttribute("aria-busy", "true");
    if (carouselIndicators.childElementCount) carouselIndicators.innerHTML = "";
    _carouselDotsHtml = null;
    scheduleCarouselIndicatorHydration(items);
    return;
  }

  carouselIndicators.hidden = false;
  carouselIndicators.setAttribute("aria-busy", "false");
  const dotsHtml = items.slice(0, 8).map((show, index) => `
    <button class="carousel-dot focusable" data-carousel-index="${index}" aria-label="Show ${escapeHtml(getShowTitle(show))}">
      ${!document.documentElement?.classList?.contains("tv") && carouselIndicatorArtwork(show) ? `<img referrerpolicy="no-referrer" src="${escapeHtml(carouselIndicatorImageUrl(show))}" alt="" width="180" height="101" loading="eager" decoding="async" fetchpriority="low">` : "<span></span>"}
    </button>
  `).join("");

  // The lineup/artwork controls DOM identity; selection is a class update. This
  // keeps all eight decoded thumbnail nodes alive during every auto-advance.
  if (_carouselDotsHtml !== dotsHtml) {
    _carouselDotsHtml = dotsHtml;
    carouselIndicators.innerHTML = dotsHtml;
    carouselIndicators.querySelectorAll("[data-carousel-index]").forEach((button) => {
      const targetShow = items[Number(button.dataset.carouselIndex)];
      button.addEventListener("pointerenter", () => warmCarouselIndicatorTarget(targetShow), { passive: true });
      button.addEventListener("focus", () => warmCarouselIndicatorTarget(targetShow), { passive: true });
      button.addEventListener("pointerdown", () => warmCarouselIndicatorTarget(targetShow, true), { passive: true });
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        warmCarouselIndicatorTarget(targetShow, true);
        state.carouselIndex = Number(button.dataset.carouselIndex);
        carouselStage.classList.add("is-changing");
        window.setTimeout(() => carouselStage.classList.remove("is-changing"), 240);
        renderCarousel();
        restartCarouselTimer();
      });
    });
  }
  carouselIndicators.querySelectorAll("[data-carousel-index]").forEach((button) => {
    const selected = Number(button.dataset.carouselIndex) === state.carouselIndex;
    button.classList.toggle("is-selected", selected);
    if (selected) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  });
}

function scheduleCarouselIndicatorHydration(items = []) {
  if (_carouselIndicatorHydrationQueued || _carouselIndicatorImagesReady) return;
  _carouselIndicatorHydrationQueued = true;
  const generation = _carouselIndicatorHydrationGeneration;
  const reveal = () => {
    if (generation !== _carouselIndicatorHydrationGeneration || _carouselIndicatorImagesReady) return;
    _carouselIndicatorImagesReady = true;
    _carouselIndicatorHydrationQueued = false;
    if (state.route === "home") renderCarousel();
  };
  const artwork = [...new Set(items.slice(0, 8).map((show) => carouselIndicatorArtwork(show)).filter(Boolean))];
  const adult = items.some((show) => isAdultCatalogShow(show));
  // Start the same eight small URLs immediately. One slow image must not hide
  // every decoded thumbnail; the shared preload cache prevents duplicate loads.
  void Promise.allSettled(artwork.map((url) =>
    (adult ? preloadArtworkImage(url, 360, 86, false) : preloadArtworkImage(url, 180, 72, false, carouselIndicatorDeliveredUrl(url))).then((loaded) => {
      if (loaded) reveal();
    })
  )).then(reveal);
}

function simpleCarouselText(show) {
  const episodeNumber = Number(show?._adultReleaseEpisode || show?._av1Episode || show?.latestAiredEp || show?.episode || 0);
  const clean = show.description || (episodeNumber > 0
    ? `Episode ${episodeNumber} is now available on ZenkaiTV.`
    : "A recent anime release, now available on ZenkaiTV.");
  // Word-safe truncation (no mid-word cuts like "...No").
  return cleanDescription(clean, 150);
}

const rejectedArtworkByRole = {
  poster: new Set(),
  episode: new Set(),
  backdrop: new Set(),
  "adult-carousel": new Set()
};
const backdropQualityCache = new Map();

function artworkQualityKey(value = "") {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw, location.href);
    parsed.searchParams.delete("w");
    parsed.searchParams.delete("q");
    return parsed.toString();
  } catch {
    return raw;
  }
}

function markArtworkLowQuality(value, role) {
  const key = artworkQualityKey(value);
  if (key && rejectedArtworkByRole[role]) rejectedArtworkByRole[role].add(key);
}

function isArtworkLowQuality(value, role) {
  // Asked thousands of times per page, and most of the time nothing was rejected.
  if (!rejectedArtworkByRole[role]?.size) return false;
  const key = artworkQualityKey(value);
  return Boolean(key && rejectedArtworkByRole[role]?.has(key));
}

function artworkRoleForImage(img) {
  if (img.classList.contains("thumb-poster")) return "poster";
  if (img.classList.contains("ep-thumb-img")) return "episode";
  return "";
}

// A responsive <img> reports DENSITY-CORRECTED intrinsic dimensions. With w
// descriptors, naturalWidth is the chosen file's real pixel width divided by
// (candidateWidth / sizesWidth) - so the SAME 280x420 poster reports 280x420 with
// no srcset but 112x168 under the card hint on a 375px phone. The poster gate
// below wants >= 180x250 in REAL pixels, so on phones every srcset poster looked
// tiny, was marked low quality, and got refetched as the raw 780px TMDB JPEG -
// losing its srcset for the rest of the session. Measured on production: 38 of 54
// posters sat on their fallback candidate. Recover the real width from the
// candidate the browser actually picked; our delivery URLs always carry ?w=.
function artworkIntrinsicPixels(img) {
  const width = Number(img.naturalWidth || 0);
  const height = Number(img.naturalHeight || 0);
  if (!width || !height) return { width: 0, height: 0 };
  if (!img.getAttribute || !img.getAttribute("srcset")) return { width, height };
  // Two URL shapes carry the width of the candidate the browser picked. The
  // proxy states it in the query (?w=360); a direct TMDB file names it in the
  // path (/t/p/w342/file.jpg). Without the second shape every phone poster
  // served straight from TMDB failed the gate: naturalWidth is density
  // corrected to ~172 on a 375px screen, below the 180 poster floor, and the
  // artwork cascaded to a fallback.
  //
  // Deliberately narrow: \\d{2,4} only, so /t/p/wabc/ and /t/p/bad/ match
  // nothing, and /original/ is not treated as a width because it states none.
  // Anything unmatched falls through to the raw naturalWidth exactly as before.
  const src = img.currentSrc || "";
  const picked = /[?&]w=(\d{2,4})(?:&|$)/.exec(src) || /\/t\/p\/w(\d{2,4})\//.exec(src);
  // w185 is only ever offered beside the w342 of the same picture, so judge that
  // picture by the size the gates were written for, not by its small copy.
  const real = picked ? (picked[0] === "/t/p/w185/" ? 342 : Number(picked[1])) : 0;
  // Only ever correct upward, and only when we can read the candidate width.
  if (!real || real <= width) return { width, height };
  return { width: real, height: Math.round(height * (real / width)) };
}

function artworkDimensionsAreUseful(img, role) {
  const { width, height } = artworkIntrinsicPixels(img);
  if (!width || !height) return false;
  const ratio = width / height;
  if (role === "poster") return width >= 180 && height >= 250 && ratio >= 0.48 && ratio <= 0.9;
  if (role === "episode" && /screenshots(?:%2F|\/)\d+/i.test(img.currentSrc || img.src || "")) return width >= 160 && ratio >= 1.22 && ratio <= 2.5;
  if (role === "episode") return width >= 240 && height >= 120 && ratio >= 1.22 && ratio <= 2.5;
  if (role === "banner") return width >= 1200 && height >= 320 && ratio >= 2.4 && ratio <= 5.2;
  if (role === "backdrop") return width >= 960 && height >= 480 && ratio >= 1.35 && ratio <= 2.6;
  if (role === "carousel") {
    const minimumWidth = Math.min(1280, CINEMATIC_BACKDROP_WIDTH);
    return width >= minimumWidth && height >= minimumWidth * 9 / 16 && ratio >= 1.35 && ratio <= 2.6;
  }
  if (role === "adult-backdrop") return width >= 560 && height >= 300 && ratio >= 1.25 && ratio <= 3.2;
  return true;
}

function artworkCanUseContainedPoster(img) {
  const { width, height } = artworkIntrinsicPixels(img);
  if (width < 240 || height < 120) return false;
  const ratio = width / height;
  return ratio >= 0.9 && ratio <= 2.4;
}

function backdropPixelsLookUseful(img) {
  if (!artworkDimensionsAreUseful(img, "backdrop")) return false;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 18;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return true;
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const luminance = [];
    for (let index = 0; index < pixels.length; index += 4) {
      luminance.push((pixels[index] * 0.2126) + (pixels[index + 1] * 0.7152) + (pixels[index + 2] * 0.0722));
    }
    const mean = luminance.reduce((sum, value) => sum + value, 0) / luminance.length;
    const variance = luminance.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / luminance.length;
    const contrast = Math.sqrt(variance);
    return mean >= 30 && mean <= 242 && contrast >= 18 && !(mean < 50 && contrast < 30);
  } catch {
    // Cross-origin canvases can be unreadable even when the image itself is fine.
    return true;
  }
}

function advanceArtworkCandidate(img) {
  let candidates = [];
  try { candidates = JSON.parse(decodeURIComponent(img.dataset.imageFallbacks || "")); } catch { /* no fallback list */ }
  let index = Number(img.dataset.imageFallbackIndex || 0) + 1;
  while (index < candidates.length) {
    const next = String(candidates[index] || "").trim();
    index += 1;
    if (!next) continue;
    const role = artworkRoleForImage(img);
    if (role && isArtworkLowQuality(next, role)) continue;
    try {
      if (typeof ImageResolver !== "undefined" && ImageResolver.isImageFailed(next)) continue;
    } catch { /* resolver optional */ }
    img.dataset.imageFallbackIndex = String(index - 1);
    img.removeAttribute("srcset");
    img.removeAttribute("sizes");
    img.style.display = "";
    img.style.opacity = "";
    img.classList.remove("img-ready");
    img.closest(".thumb-art, .ep-thumb, .release-poster")?.classList.remove("img-ready");
    img.src = next;
    return true;
  }
  return false;
}

function markCurrentArtworkCandidateLowQuality(img, role) {
  markArtworkLowQuality(img.currentSrc || img.src, role);
  try {
    const candidates = JSON.parse(decodeURIComponent(img.dataset.imageFallbacks || ""));
    const index = Math.max(0, Number(img.dataset.imageFallbackIndex || 0));
    markArtworkLowQuality(candidates[index], role);
  } catch { /* no fallback list */ }
}

function artworkTitleForImage(img) {
  const owner = img.closest("[data-artwork-title]");
  const explicitTitle = owner?.dataset.artworkTitle;
  if (explicitTitle) return String(explicitTitle).trim();
  const card = img.closest(".show-card, .ep-row, .schedule-item, [aria-label]");
  const visibleTitle = card?.querySelector(".show-title, .ep-row-title, .schedule-title")?.textContent;
  if (visibleTitle) return String(visibleTitle).replace(/^\s*\d+\.\s*/, "").trim();
  const label = card?.getAttribute("aria-label") || "";
  return String(label.replace(/^Open\s+/i, "") || "ZenkaiTV").trim();
}

function applyArtworkPlaceholder(img) {
  const title = artworkTitleForImage(img);
  if (img.classList.contains("watch-poster")) {
    img.style.display = "none";
    const wrap = img.closest(".watch-ready-poster-wrap");
    if (wrap && !wrap.querySelector(".watch-poster-placeholder")) {
      const placeholder = document.createElement("div");
      placeholder.className = "watch-poster-placeholder";
      const mark = document.createElement("span");
      mark.className = "watch-poster-placeholder-mark";
      mark.textContent = "Z";
      const copy = document.createElement("span");
      copy.className = "watch-poster-placeholder-copy";
      copy.textContent = title;
      placeholder.append(mark, copy);
      wrap.appendChild(placeholder);
    }
    return;
  }
  if (img.classList.contains("ep-thumb-img")) {
    img.style.display = "none";
    const thumb = img.parentElement;
    if (!thumb) return;
    thumb.classList.remove("has-image");
    thumb.classList.add("is-placeholder");
    if (!thumb.querySelector(".ep-thumb-empty")) {
      const empty = document.createElement("span");
      empty.className = "ep-thumb-empty";
      const kicker = document.createElement("span");
      kicker.className = "ep-thumb-empty-kicker";
      kicker.textContent = String(thumb.dataset.artworkKicker || "").replace(/^\D+(?=\d)/, "");
      const copy = document.createElement("span");
      copy.className = "ep-thumb-empty-copy";
      copy.textContent = title;
      empty.append(kicker, copy);
      thumb.prepend(empty);
    }
    return;
  }
  if (img.classList.contains("season-card-img")) {
    img.style.display = "none";
    return;
  }
  if (img.classList.contains("thumb-poster") || img.classList.contains("thumb-backdrop") || img.classList.contains("schedule-thumb-img") || img.classList.contains("release-poster-img") || img.closest(".carousel-dot")) {
    img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    img.removeAttribute("srcset");
    img.style.opacity = "0";
    const card = img.closest(".thumb-art") || img.closest(".release-poster") || img.closest(".schedule-thumb") || img.closest(".carousel-dot");
    if (card && !card.querySelector(".poster-placeholder")) {
      const placeholder = document.createElement("div");
      placeholder.className = "poster-placeholder";
      placeholder.setAttribute("aria-hidden", "true");
      const mark = document.createElement("span");
      mark.className = "poster-placeholder-mark";
      mark.textContent = "Z";
      placeholder.append(mark);
      card.appendChild(placeholder);
    }
  }
}

// Never show a broken-image icon. When a poster/backdrop/watch image fails to
// load (404, hotlink-blocked, stale URL), hide it so the card's colour gradient
// shows through, and drop a clean placeholder into the watch overlay. Uses the
// capture phase because `error` events don't bubble.
function handleArtworkImageError(img) {
  if (!(img instanceof HTMLImageElement)) return;
  if (!img.isConnected) return; // Ignore unmounted/aborted image loads.
  // A cached failure may have already advanced this schedule image. Ignore a
  // queued error for its old URL while the backup loads or after it succeeds.
  if (img.classList.contains("schedule-thumb-img") && (!img.complete || img.naturalWidth)) return;
  
  const hasCandidates = img.classList.contains("thumb-poster") || 
                        img.classList.contains("thumb-backdrop") ||
                        img.classList.contains("ep-thumb-img") ||
                        img.classList.contains("season-card-img") ||
                        img.classList.contains("watch-poster") ||
                        img.classList.contains("schedule-thumb-img") ||
                        img.classList.contains("release-poster-img");
                        
  if (hasCandidates) {
    try { ImageResolver.markImageFailed(img.currentSrc || img.src); } catch { /* resolver optional */ }
    if (advanceArtworkCandidate(img)) return;
  }
  
  if (img.dataset.imgFallback) return;
  img.dataset.imgFallback = "1";
  
  applyArtworkPlaceholder(img);
  if (typeof retryPosterLater === "function") retryPosterLater(img);
}

// A poster lost to a slow or dropped connection is asked for again by itself, once its
// addresses are no longer held as failed (a minute), and three times at most.
const POSTER_RETRY_MS = 62000;
const missingPosters = new Set();
let posterRetryTimer = 0;

function retryPosterLater(img) {
  // Cards only: the schedule's posters have a recovery of their own.
  if (!img.classList.contains("thumb-poster") || Number(img.dataset.artworkTries || 0) >= 3) return;
  missingPosters.add(img);
  if (!posterRetryTimer) posterRetryTimer = window.setTimeout(retryMissingPosters, POSTER_RETRY_MS);
}

function retryMissingPosters() {
  posterRetryTimer = 0;
  const waiting = [...missingPosters];
  missingPosters.clear();
  for (const img of waiting) {
    if (!img.isConnected) continue;
    img.dataset.artworkTries = String(Number(img.dataset.artworkTries || 0) + 1);
    img.dataset.imageFallbackIndex = "-1";
    delete img.dataset.imgFallback;
    if (advanceArtworkCandidate(img)) img.parentElement.querySelector(".poster-placeholder")?.remove();
    else {
      img.dataset.imgFallback = "1";
      retryPosterLater(img);
    }
  }
}

// Frames have one shape and artwork has many. A close match fills the frame; any
// other picture is shown whole, over a blurred copy of itself, never cut. An upright
// poster always fills its card: bands at its sides look broken next to its neighbours.
const ARTWORK_FRAMES = { "thumb-poster": 2 / 3, "release-poster-img": 0.7, "ep-thumb-img": 16 / 9, "continue-img": 16 / 9 };
const ARTWORK_CROP_LIMIT = 0.075;
const POSTER_CROP_LIMIT = 0.28;

function fitArtworkToFrame(img) {
  const frame = Object.keys(ARTWORK_FRAMES).find((name) => img.classList.contains(name));
  if (!frame || !img.naturalHeight || !img.parentElement) return;
  const shape = img.naturalWidth / img.naturalHeight / ARTWORK_FRAMES[frame];
  const cut = 1 - Math.min(shape, 1 / shape);
  const whole = cut > (ARTWORK_FRAMES[frame] < 1 ? POSTER_CROP_LIMIT : ARTWORK_CROP_LIMIT);
  const old = img.parentElement.querySelector(":scope > .art-fill");
  img.classList.toggle("is-whole", whole);
  if (!whole) { old?.remove(); return; }
  const fill = old || document.createElement("img");
  fill.className = "art-fill";
  fill.alt = "";
  fill.referrerPolicy = "no-referrer";
  fill.dataset.imgFallback = "1"; // decoration: no retries, no placeholder
  fill.src = img.currentSrc || img.src;
  if (!old) img.before(fill);
}

// Some episode pictures are a black or plain frame, caught before the scene began. TMDB
// lets its pixels be read only when asked to, so its tiny copy is the one that is measured.
const _blankPictures = new Map();

function isBlankPicture(img) {
  const canvas = document.createElement("canvas");
  canvas.width = 24;
  canvas.height = 14;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(img, 0, 0, 24, 14);
  const { data } = context.getImageData(0, 0, 24, 14);
  const light = [];
  for (let i = 0; i < data.length; i += 4) light.push(data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722);
  return isBlankLight(light);
}

function isBlankLight(light) {
  const mean = light.reduce((sum, value) => sum + value, 0) / light.length;
  const contrast = Math.sqrt(light.reduce((sum, value) => sum + (value - mean) ** 2, 0) / light.length);
  return contrast < 5 || (mean < 10 && contrast < 12);
}

function pictureBlankness(img) {
  const src = img.currentSrc || img.src;
  if (!_blankPictures.has(src)) {
    const tmdb = /^(https:\/\/image\.tmdb\.org\/t\/p\/)[^/]+(\/.+)$/.exec(src);
    const readable = src.startsWith(location.origin + "/");
    _blankPictures.set(src, (async () => {
      try {
        if (readable) return isBlankPicture((typeof onTv === "function" && onTv() && await smallPicture(src, 24, 14)) || img);
        if (!tmdb) return false;
        const probe = new Image();
        probe.crossOrigin = "anonymous";
        probe.src = `${tmdb[1]}w92${tmdb[2]}`;
        await probe.decode();
        return isBlankPicture(probe);
      } catch { return false; } // not readable: believe the picture
    })());
  }
  return _blankPictures.get(src);
}

async function rejectBlankEpisodePicture(img) {
  const src = img.currentSrc || img.src;
  if (typeof onTv === "function" && onTv()) await new Promise((free) => requestIdleCallback(free, { timeout: 2500 }));
  if (!(await pictureBlankness(img)) || !img.isConnected || (img.currentSrc || img.src) !== src) return;
  markCurrentArtworkCandidateLowQuality(img, "episode");
  if (advanceArtworkCandidate(img)) return;
  img.dataset.imgFallback = "1";
  applyArtworkPlaceholder(img);
}

function markArtworkReady(img) {
  if (!(img instanceof HTMLImageElement) || img.dataset.imgFallback) return;
  if (!img.naturalWidth) return;
  const role = artworkRoleForImage(img);
  if (role && !artworkDimensionsAreUseful(img, role)) {
    let contained = role === "poster" && artworkCanUseContainedPoster(img);
    if (!contained) {
      markCurrentArtworkCandidateLowQuality(img, role);
      if (advanceArtworkCandidate(img)) return;
      // Nothing better is left: shown whole, a small picture still beats an empty card.
      contained = role === "poster" && artworkIntrinsicPixels(img).width >= 120;
    }
    if (contained) {
      const art = img.closest(".thumb-art");
      const source = img.currentSrc || img.src;
      img.classList.add("is-contained-poster");
      if (art && source) {
        art.classList.add("has-contained-poster");
        art.style.setProperty("--contained-poster", `url("${source.replace(/"/g, "%22")}")`);
      }
      img.classList.add("img-ready");
      art?.classList.add("img-ready");
      return;
    }
    img.dataset.imgFallback = "1";
    applyArtworkPlaceholder(img);
    return;
  }
  if (typeof fitArtworkToFrame === "function") fitArtworkToFrame(img);
  if (role === "episode" && typeof rejectBlankEpisodePicture === "function") rejectBlankEpisodePicture(img);
  if (img._startFade) return img._startFade();
  img.classList.add("img-ready");
  img.closest(".thumb-art, .ep-thumb, .release-poster")?.classList.add("img-ready");
}

// Cached images can complete between innerHTML insertion and the delegated load
// event. Checking `complete` immediately keeps their loading rail from replaying.
function syncCompletedArtwork(root = document) {
  root.querySelectorAll?.(".thumb-poster, .ep-thumb-img, .release-poster-img").forEach((img) => {
    if (!img.complete) return;
    if (img.classList.contains("schedule-thumb-img") && !img.naturalWidth && !img.dataset.imgFallback) {
      handleArtworkImageError(img);
    } else markArtworkReady(img);
  });
}

function moveCarousel(step) {
  state.carouselIndex += step;
  carouselStage.classList.remove("is-changing", "is-prev", "is-next");
  if (typeof onTv === "function" && onTv()) moveTvWords(step);
  else window.requestAnimationFrame(() => {
    carouselStage.classList.add("is-changing", step < 0 ? "is-prev" : "is-next");
    window.setTimeout(() => carouselStage.classList.remove("is-changing", "is-prev", "is-next"), 260);
  });
  renderCarousel();
  restartCarouselTimer();
}

function restartCarouselTimer() {
  stopCarouselTimer();
  if (!state.uiPreferences.autoplayHero) return;
  let waitedForPicture = false;
  // Longer dwell so each slide can show its cover, then play a chunk of the
  // trailer before auto-advancing to the next anime.
  carouselTimer = window.setInterval(() => {
    // Nor in a background tab, where every slide would download unseen.
    if (!overlay.hidden || document.hidden) return;
    if (state.route !== "home") return;
    // The full catalog puts the banner back on its first slide. Moving on before
    // it is in downloads pictures only to throw them away.
    if (["none", "bootstrap", "cache"].includes(state.catalogTier) && performance.now() < CAROUSEL_STARTUP_HOLD_MS) return;
    // A picture still on its way gets one more turn, then the banner goes on.
    // The trailer moves the banner on itself when it ends.
    if (typeof VideoPreviews !== "undefined" && VideoPreviews.holdsHero()) return;
    if (carouselPicturePending() && !waitedForPicture) { waitedForPicture = true; return; }
    moveCarousel(1);
  }, CAROUSEL_ADVANCE_MS);
}

const CAROUSEL_STARTUP_HOLD_MS = 30000;

function stopCarouselTimer() {
  window.clearInterval(carouselTimer);
  carouselTimer = null;
}

// Lets the moving previews follow whatever is on screen now.
function syncVideoPreviews() {
  if (typeof VideoPreviews !== "undefined") queueMicrotask(VideoPreviews.sync);
}

function carouselPicturePending() {
  return carouselStage.classList.contains("is-loading") || carouselStage.classList.contains("is-backdrop-loading");
}

// A slide's seven seconds are for looking at its picture, so they start when it
// appears. Not after a press on the banner: that stops it where it is.
function carouselPictureShown() {
  if (carouselTimer) restartCarouselTimer();
}
