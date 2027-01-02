// The wide picture behind an open anime.
// Part of client.js: same global scope, loaded before it, and only declarations.

// ── The picture of the anime, in the room the page leaves it ─────────────────
// The list of episodes used to cover whoever was on the right of the picture. Now
// the picture is moved so that what matters in it lands between the words and the
// list: a small copy is read once, column by column, for where its detail, colour
// and skin are, and the place that leaves most of that in sight wins.
const ART_GUESS = { ratio: 16 / 9, columns: null };
const artworkReadings = new Map();

function readArtworkColumns(image) {
  const width = 64;
  const height = 36;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const light = (x, y) => {
    const i = (y * width + x) * 4;
    return data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
  };
  const columns = new Array(width).fill(0);
  for (let y = 1; y < height - 1; y++) {
    // Faces are in the upper two thirds; the foot of the picture is under a shade.
    const row = y < height * 0.66 ? 1 : 0.35;
    for (let x = 1; x < width - 1; x++) {
      const i = (y * width + x) * 4;
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      const edge = Math.abs(light(x + 1, y) - light(x - 1, y)) + Math.abs(light(x, y + 1) - light(x, y - 1));
      const skin = r > 170 && g > 115 && b > 90 && r > g && g >= b * 0.95 && r - b > 18 && r - b < 120;
      columns[x] += row * (Math.min(edge, 90) + (skin && edge > 6 ? 70 : 0));
    }
  }
  // Only what stands out of the background counts.
  const floor = [...columns].sort((a, b) => a - b)[Math.floor(width * 0.4)];
  return columns.map((value) => Math.max(0, value - floor));
}

// Left edge and width of the picture, for a screen and where its list starts.
function artworkPlace({ ratio, columns }, screen, listStart) {
  const width = Math.max(screen.height * ratio, listStart * 0.72);
  const words = Math.min(listStart * 0.52, screen.words);
  const last = Math.max(listStart + screen.width * 0.05 - width, 0);
  const first = Math.min(listStart + screen.width * 0.05 - width, 0);
  // It always reaches the list; it may leave the side of the words, which is dark.
  const to = Math.max(last, Math.min(listStart * 0.3, listStart * 0.95 - width * 0.35));
  if (!columns) return { left: Math.min(to, Math.max(first, listStart * 0.72 - width * 0.6)), width };
  let best = { score: -Infinity, left: first };
  for (let step = 0; step <= 60; step++) {
    const left = first + (to - first) * step / 60;
    let score = 0;
    columns.forEach((value, index) => {
      const x = left + (index + 0.5) / columns.length * width;
      if (x < 0) return;
      if (x > listStart) { score -= value * 0.5; return; }
      const edge = Math.min(1, (listStart - x) / (listStart * 0.08));
      score += value * (x < words ? 0.3 : edge);
    });
    score *= 1 - 0.12 * Math.max(0, left) / listStart;
    if (score > best.score) best = { score, left };
  }
  return { left: best.left, width };
}

// With the list underneath, the whole width is the picture's: which part of it to show.
function artworkCrop({ ratio, columns }, width, height) {
  const seen = width / (height * ratio);
  if (seen >= 1 || !columns) return 50;
  let best = { score: -1, at: 0.5 };
  for (let step = 0; step <= 50; step++) {
    const from = (1 - seen) * step / 50;
    let score = 0;
    columns.forEach((value, index) => {
      const x = ((index + 0.5) / columns.length - from) / seen;
      if (x > 0 && x < 1) score += value * (1 - Math.abs(x - 0.55));
    });
    if (score > best.score) best = { score, at: step / 50 };
  }
  return best.at * 100;
}

let placedArtwork = { url: "", reading: ART_GUESS };
let tvRem = 0; // a TV never changes its letter size, and asking for it works out every style
function placeArtwork(reading = placedArtwork.reading) {
  if (!overlay) return;
  const tv = typeof onTv === "function" && onTv();
  const rem = (tv && tvRem) || parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  if (tv) tvRem = rem;
  const vw = window.innerWidth;
  const between = (low, value, high) => Math.max(low * rem, Math.min(value, high * rem));
  const rail = between(1.4, vw * 0.032, 3.4);
  const listStart = vw - rail - between(20.5, vw * 0.24, 30);
  const screen = { width: vw, height: window.innerHeight, words: rail + 40 * rem };
  const art = artworkPlace(reading, screen, listStart);
  const video = artworkPlace({ ratio: 16 / 9, columns: null }, screen, listStart);
  const set = (name, value, unit = "px") => overlay.style.setProperty(name, `${Math.round(value)}${unit}`);
  // Where the picture has gone before the list ends: never past its own edge.
  const gone = (place) => Math.min(listStart + 16 * rem, place.left + place.width) - place.left;
  set("--list-start", listStart);
  set("--art-left", art.left);
  set("--art-width", art.width);
  set("--art-fade", art.left > 1 ? Math.min(art.width * 0.3, art.left * 0.8 + 120) : 0);
  set("--video-left", video.left);
  set("--video-width", video.width);
  set("--video-fade", video.left > 1 ? video.width * 0.2 : 0);
  set("--art-gone", gone(art));
  set("--video-gone", gone(video));
  const stage = overlay.querySelector(".watch-stage");
  const tall = tv ? window.innerHeight : Math.min(window.innerHeight, (stage?.offsetHeight || window.innerHeight) + 4 * rem);
  set("--art-height", tall);
  // Only a cover, or a picture too small for the screen: whole and sharp at its own size,
  // in the room between the words and the list, until a wide one arrives.
  const layer = overlay.querySelector("#watchBackdrop");
  const shape = reading.shape || 2 / 3;
  const space = listStart - screen.words - 3 * rem;
  const size = Math.min(space - 2.5 * rem, window.innerHeight * 0.69 * shape, (reading.pixels || 460) * 1.25);
  const framed = layer?.classList.contains("is-poster-fit") || (reading.pixels > 0 && reading.pixels * 1.75 < art.width);
  overlay.classList.toggle("is-composed", vw > 860 && framed && size > (shape < 1 ? 9.5 : 17) * rem);
  set("--cover-width", size);
  set("--cover-left", screen.words + 3 * rem + (space - size) / 2);
  overlay.style.setProperty("--cover-shape", shape.toFixed(3));
  set("--art-crop", artworkCrop(reading, vw, tall), "%");
}

// Opening a picture to measure it stops a TV for a tenth of a second. This opens a small
// copy of it on the side.
async function smallPicture(url, width, height) {
  try {
    const picture = await (await fetch(url)).blob();
    return await createImageBitmap(picture, { resizeWidth: width, resizeHeight: height });
  } catch { return null; }
}

// Hidden until its place is known: it appears where it is going to stay.
function settleArtwork(url) {
  const layer = document.querySelector("#watchBackdrop");
  if (!layer || placedArtwork.url === url) return;
  const settle = (reading) => {
    if (placedArtwork.url !== url) return;
    placedArtwork.reading = reading;
    placeArtwork(reading);
    layer.classList.remove("is-placing");
  };
  placedArtwork = { url, reading: ART_GUESS };
  if (!url || artworkReadings.has(url)) { settle(artworkReadings.get(url) || ART_GUESS); return; }
  layer.classList.add("is-placing");
  readArtworkPlace(url, settle);
}

function readArtworkPlace(url, settle) {
  const image = new Image();
  image.onload = async () => {
    let columns = null;
    const small = typeof onTv === "function" && onTv() ? await smallPicture(url, 64, 36) : null;
    try { columns = readArtworkColumns(small || image); } catch { /* another site's picture cannot be read */ }
    const reading = { ratio: Math.min(5, Math.max(1.5, image.naturalWidth / image.naturalHeight || 16 / 9)), columns,
      pixels: image.naturalWidth, shape: Math.min(2.4, image.naturalWidth / image.naturalHeight || 2 / 3) };
    if (artworkReadings.size > 80) artworkReadings.delete(artworkReadings.keys().next().value);
    artworkReadings.set(url, reading);
    settle(reading);
  };
  image.onerror = () => settle(ART_GUESS);
  image.src = url;
}

// Paint the cinematic pre-player background: a sharp wide backdrop layer plus a
// blurred fill behind it (so lower-resolution or off-aspect art still looks
// cinematic and text stays readable). Prefers TMDB backdrop / AniList banner
// over small episode thumbnails, and self-heals if the chosen art fails to load.
function applyWatchBackdrop(show, season) {
  const backdrop = document.querySelector("#watchBackdrop");
  if (!backdrop) return;
  const blur = document.querySelector("#watchBackdropBlur");
  const titleArt = document.querySelector("#watchBackdropTitleArt");
  const titleArtText = document.querySelector("#watchBackdropTitleText");
  const key = watchBackdropKey(show, season);
  const showKey = String(show?.id || show?.anilistId || show?.title || "show");
  const targetIsCurrent = () => {
    const activeShow = state.activeShow;
    const activeShowKey = String(activeShow?.id || activeShow?.anilistId || activeShow?.title || "show");
    if (!activeShow || activeShowKey !== showKey) return false;
    const activeSeasons = getDetailSeasons(activeShow);
    const activeSeason = activeSeasons[state.activeSeasonIndex] || activeSeasons[0] || null;
    return watchBackdropKey(activeShow, activeSeason) === key;
  };
  const adultShow = isAdultCatalogShow(show);
  const curatedBackdrop = curatedWatchBackdrop(show);
  const carouselBackdrop = getCarouselArtwork(show);
  const adultBackdropSources = new Set([
    carouselBackdrop,
    ...underHentaiBackdropCandidates(show, season)
  ].map((value) => hqImage(String(value || "").trim())).filter(Boolean));
  const sourceBackdrops = animeAv1BackdropCandidates(show, season);
  // Restore the original banner-first treatment while retaining TMDB as a
  // fallback when the source and AniList artwork are unavailable.
  const wideSources = new Set([
    curatedBackdrop,
    ...sourceBackdrops,
    show.images?.backdrop, show.images?.banner,
    show.tmdbBackdrop, show.adultCinematicBackdrop, show.highQualityBackground, show.banner, show.bannerImage,
    show.backdrop, show.heroImage, show.wideImage,
    show.landscapeImage, show.jikanBackground,
    ...seasonWideBackdropCandidates(show, season),
    season?.tmdbBackdrop, season?.highQualityBackground,
    season?.banner, season?.backdrop
  ].map((value) => hqImage(String(value || "").trim()))
   .filter((url) => url && !verticalArt.has(url)));
  // The same wide fields WITHOUT the verticalArt filter, used only to decide the
  // composition. verticalArt accumulates every url the POSTER candidate builders
  // have ever seen, and those builders read banner/backdrop fields too - so a
  // genuine 16:9 backdrop can land in it and then be dropped from wideSources.
  // Deciding poster-fit from that set rendered landscape art in the portrait
  // treatment: measured on ONE PIECE, whose 3840x2160 TMDB backdrop was in
  // verticalArt, so the hero showed a contained image with dead space either side.
  const wideArtFields = new Set([
    curatedBackdrop,
    ...sourceBackdrops,
    show.images?.backdrop, show.images?.banner,
    show.tmdbBackdrop, show.adultCinematicBackdrop, show.highQualityBackground, show.banner, show.bannerImage,
    show.backdrop, show.heroImage, show.wideImage,
    show.landscapeImage, show.jikanBackground,
    ...seasonWideBackdropCandidates(show, season),
    season?.tmdbBackdrop, season?.highQualityBackground,
    season?.banner, season?.backdrop
  ].map((value) => hqImage(String(value || "").trim())).filter(Boolean));
  const bannerSources = new Set([
    ...sourceBackdrops,
    show.highQualityBackground,
    show.banner,
    show.bannerImage,
    show.images?.banner,
    season?.highQualityBackground,
    season?.banner
  ].map((value) => hqImage(String(value || "").trim())).filter(Boolean));
  // The genuinely high-resolution "final" art — the TMDB backdrop (show or season)
  // and any explicitly-high-quality background. Used to decide whether the current
  // art is good enough to show sharp, or whether to hold on the blurred fill until
  // TMDB resolves (an AniList banner is wide but NOT in here, so it's "low-res").
  const seasonNum = getBackdropSeasonNumber(season);
  // Genuinely high-resolution final art only. Adding the AnimeAV1 strip here
  // disabled the blur-hold for ~80% of the catalogue: the strip counted as
  // "final", so the page committed to it instead of waiting the moment it takes
  // the TMDB backdrop to land.
  const highResSources = new Set([
    curatedBackdrop,
    show.tmdbBackdrop, show.adultCinematicBackdrop, show.highQualityBackground,
    season?.tmdbBackdrop, season?.highQualityBackground,
    seasonNum && show.tmdbSeasonBackdropsBySeason ? show.tmdbSeasonBackdropsBySeason[seasonNum] : ""
  ].map((value) => hqImage(String(value || "").trim())).filter(Boolean));
  // Set the sharp backdrop image + classes (no crossfade — used for the first
  // paint and the fallback/poster cases).
  const setBackdropArt = (url, optimized, posterFit) => {
    backdrop.classList.remove("is-blur-hold"); // leaving the blurred-hold state
    if (posterFit) {
      backdrop.style.backgroundImage = optimized ? `url("${optimized}")` : animeBackdropFallback(show);
      backdrop.classList.remove("has-art");
      backdrop.classList.add("has-fallback-art");
    } else {
      backdrop.style.backgroundImage = optimized ? `url("${optimized}")` : animeBackdropFallback(show);
      backdrop.classList.toggle("has-art", Boolean(url));
      backdrop.classList.toggle("has-fallback-art", !url);
    }
    backdrop.classList.toggle("is-poster-fit", posterFit);
    if (typeof settleArtwork === "function") settleArtwork(optimized);
  };
  const commitBackdropMeta = (url) => {
    backdrop.dataset.backdropKey = key;
    backdrop.dataset.backdropUrl = url || "";
    backdrop.dataset.backdropShowKey = showKey;
    if (backdrop.dataset.backdropPendingKey === key) {
      delete backdrop.dataset.backdropPendingKey;
      delete backdrop.dataset.backdropPendingUrl;
    }
    delete backdrop.dataset.backdropHeldUrl;
    const capturedFrame = url ? "" : getBestCapturedEpisodeFrame(show, season);
    if (blur) {
      const blurUrl = url ? cinematicBackdropUrl(url) : capturedFrame;
      blur.style.backgroundImage = blurUrl ? `url("${blurUrl}")` : "";
      blur.classList.toggle("is-visible", Boolean(blurUrl));
    }
    if (titleArtText) titleArtText.textContent = getShowTitle(show) || show.title || "ZenkaiTV";
    if (titleArt) {
      titleArt.hidden = Boolean(url);
      titleArt.classList.remove("is-loading");
    }
    // Always cinematic; .has-art only switches image-backdrop vs gradient fallback.
    overlay?.classList.add("cinematic");
    overlay?.classList.toggle("has-backdrop-art", Boolean(url));
  };

  // On the first frame after a card click, the blurred and sharp layers point to
  // the exact same canonical file. CSS supplies the temporary blur while decode
  // finishes, so there is one request and no low-resolution image swap.
  const showBackdropPreview = (url) => {
    if (!url) return;
    const preview = cinematicBackdropUrl(url);
    const canKeepCurrentSeasonArt = backdrop.dataset.backdropShowKey === showKey
      && (backdrop.classList.contains("has-art") || backdrop.classList.contains("is-poster-fit"))
      && Boolean(backdrop.dataset.backdropUrl);
    if (blur) {
      blur.style.backgroundImage = preview ? `url("${preview}")` : "";
      blur.classList.toggle("is-visible", Boolean(preview));
    }
    if (canKeepCurrentSeasonArt) return;
    backdrop.style.backgroundImage = "none";
    backdrop.style.transition = "";
    backdrop.style.opacity = "";
    backdrop.classList.remove("has-art", "has-fallback-art", "is-poster-fit");
    backdrop.classList.add("is-blur-hold");
    backdrop.dataset.backdropKey = key;
    backdrop.dataset.backdropUrl = "";
    backdrop.dataset.backdropShowKey = showKey;
    backdrop.dataset.backdropHeldUrl = url;
    if (titleArtText) titleArtText.textContent = getShowTitle(show) || show.title || "ZenkaiTV";
    if (titleArt) {
      titleArt.hidden = false;
      titleArt.classList.add("is-loading");
    }
    overlay?.classList.add("cinematic", "has-backdrop-art");
  };

  // Safety net for the blurred-hold below: if TMDB resolution never flips
  // _tmdbResolved (e.g. the search request threw), don't sit on the blur forever —
  // after a few seconds force the best-available sharp art for this show/season.
  const scheduleHighResFallback = () => {
    if (backdrop.dataset.backdropFallbackKey === key) return; // already armed for this key
    backdrop.dataset.backdropFallbackKey = key;
    window.setTimeout(() => {
      const activeShowKey = String(state.activeShow?.id || state.activeShow?.anilistId || state.activeShow?.title || "show");
      if ((backdrop.dataset.backdropKey === key || backdrop.dataset.backdropPendingKey === key)
          && (backdrop.classList.contains("is-blur-hold") || backdrop.dataset.backdropPendingKey === key)
          && activeShowKey === showKey && targetIsCurrent()) {
        show._backdropForceSharp = true;
        applyWatchBackdrop(show, season);
      }
      // 1200ms, was 4000: the hold now only engages when there is no wide art at
      // all, so this is a backstop for a stalled TMDB resolve rather than something
      // most shows wait out.
    }, 1200);
  };

  // Anything we fall back to that is NOT one of this show's wide sources is
  // portrait key art. Also requiring verticalArt.has(url) made this false on a
  // directly-opened watch page - verticalArt is populated as a side effect of
  // building CARD candidates - so portrait art was probed with the "backdrop"
  // role, which demands ratio 1.35-2.6. A 0.67 poster failed that, was marked
  // low quality, every remaining candidate was discarded the same way, and the
  // page sat on the blurred fill with background-image: none. Measured on
  // "Tefuda ga Oome no Victoria 2": no sharp art at all, 12s after open.
  const isPosterFallback = (url) => Boolean(url) && !wideArtFields.has(url);
  const paint = (url) => {
    // Portrait key art is composed, not cropped - see .is-poster-fit.
    const posterFit = isPosterFallback(url);
    const artIsHighRes = Boolean(url) && highResSources.has(url);
    const optimized = url ? cinematicBackdropUrl(url) : "";
    const sameTarget = backdrop.dataset.backdropKey === key;
    const reduceMotion = document.body.classList.contains("reduce-motion");
    const detailVisible = Boolean(overlay && !overlay.hidden);

    // HOLD FOR HIGH-RES (user preference): while TMDB is still resolving and the
    // only wide art we have is lower-res (e.g. an AniList banner), DON'T show that
    // sharp — display just the blurred fill and fade the high-res TMDB backdrop in
    // when it lands, instead of popping low→high. _tmdbResolved flips true on every
    // resolve outcome (match / no-match / reject), so a show that truly has no TMDB
    // art falls through to its AniList sharp; scheduleHighResFallback covers the
    // rare case where resolution threw and never set the flag.
    const tmdbPending = !adultShow && !show._tmdbResolved && !show._backdropForceSharp;
    // ...but only when the alternative is genuinely poor. If wide art is already in
    // hand (AniList banner, AnimeAV1 strip), paint it NOW and crossfade to TMDB when
    // it lands - the swap is a 280ms dip-and-fade, not a pop, so holding a blurred
    // fill to avoid it is a bad trade. Measured before this: the hold ran its full
    // 4s on every show and the sharp background landed 6.2-10.9s after open.
    //
    // This became universal when AnimeAV1 strips were (correctly) dropped from
    // highResSources: ~80% of the catalogue has no TMDB art at open time, so
    // artIsHighRes went false for all of it and every show started holding.
    const haveWideArt = Boolean(url) && wideSources.has(url);
    const blurHold = Boolean(url) && !posterFit && !artIsHighRes && tmdbPending && !haveWideArt;

    if (blurHold) {
      const keepCurrentArt = detailVisible
        && backdrop.classList.contains("has-art")
        && Boolean(backdrop.dataset.backdropKey)
        && backdrop.dataset.backdropKey !== key;
      if (keepCurrentArt) {
        if (backdrop.dataset.backdropPendingKey === key && backdrop.dataset.backdropPendingUrl === url) return;
        backdrop.dataset.backdropPendingKey = key;
        backdrop.dataset.backdropPendingUrl = url;
        if (blur) {
          blur.style.backgroundImage = `url("${cinematicBackdropUrl(url)}")`;
          blur.classList.add("is-visible");
        }
        scheduleHighResFallback();
        return;
      }
      // Dedupe across the enrichment render-burst (same show + same held url).
      if (backdrop.classList.contains("is-blur-hold")
          && backdrop.dataset.backdropKey === key
          && backdrop.dataset.backdropHeldUrl === url) return;
      backdrop.style.backgroundImage = "none";
      backdrop.style.transition = "";
      backdrop.style.opacity = "";
      backdrop.classList.remove("has-art", "has-fallback-art", "is-poster-fit");
      backdrop.classList.add("is-blur-hold"); // makes the sharp layer transparent → blur shows
      backdrop.dataset.backdropKey = key;
      backdrop.dataset.backdropUrl = "";        // no committed sharp art yet
      backdrop.dataset.backdropHeldUrl = url;
      if (blur) { blur.style.backgroundImage = `url("${cinematicBackdropUrl(url)}")`; blur.classList.add("is-visible"); }
      overlay?.classList.add("cinematic");
      overlay?.classList.add("has-backdrop-art");
      scheduleHighResFallback();
      return;
    }

    const prevUrl = backdrop.dataset.backdropUrl || "";
    // A cover stands in only until a wide picture arrives, which then melts in like any other.
    const prevHadArt = backdrop.classList.contains("has-art") || backdrop.classList.contains("is-poster-fit");
    // While the detail view is already open, keep the old season art visible until
    // the incoming image has decoded. This removes the blank/blurred gap on season
    // changes while preserving an immediate first paint when opening from home.
    const canTransitionVisibleDetail = detailVisible && prevHadArt && prevUrl && prevUrl !== url;
    const wantFade = Boolean(url) && !posterFit && typeof Image !== "undefined" && !reduceMotion
      && canTransitionVisibleDetail && (sameTarget || backdrop.dataset.backdropKey !== key);

    if (!wantFade) {
      setBackdropArt(url, optimized, posterFit);
      commitBackdropMeta(url);
      return;
    }

    if (backdrop.dataset.backdropPendingKey === key && backdrop.dataset.backdropPendingUrl === url) return;
    backdrop.dataset.backdropPendingKey = key;
    backdrop.dataset.backdropPendingUrl = url;

    // Decode the incoming image off-screen, then dip the sharp layer's opacity to
    // reveal the (re-blurred) fill behind it — never a flash to black — swap the
    // image while hidden, and fade it back in. Idempotent + self-healing: a safety
    // timer guarantees the new art is committed at opacity 1 even if transitionend
    // never fires, so the worst case degrades to today's instant swap, never to a
    // stuck/blank backdrop.
    let done = false;
    const commitSwap = () => {
      if (done) return;
      done = true;
      if (!targetIsCurrent()) {
        if (backdrop.dataset.backdropPendingKey === key) {
          delete backdrop.dataset.backdropPendingKey;
          delete backdrop.dataset.backdropPendingUrl;
          backdrop.style.transition = "";
          backdrop.style.opacity = "";
        }
        return;
      }
      setBackdropArt(url, optimized, posterFit);
      commitBackdropMeta(url);
      void backdrop.offsetWidth; // flush before fading back in
      backdrop.style.opacity = "1";
      setTimeout(() => { backdrop.style.transition = ""; backdrop.style.opacity = ""; }, 280);
    };
    const beginDip = () => {
      if (!targetIsCurrent()) {
        if (backdrop.dataset.backdropPendingKey === key) {
          delete backdrop.dataset.backdropPendingKey;
          delete backdrop.dataset.backdropPendingUrl;
        }
        return;
      }
      // Match the incoming image on the blurred fill first so the dip shows the
      // NEW art (blurred), not the old one.
      if (blur) blur.style.backgroundImage = `url("${cinematicBackdropUrl(url)}")`;
      backdrop.style.transition = "opacity 220ms ease";
      backdrop.style.opacity = "0";
      backdrop.addEventListener("transitionend", commitSwap, { once: true });
      setTimeout(commitSwap, 300); // safety net if transitionend is missed
    };
    const probe = new Image();
    probe.referrerPolicy = "no-referrer";
    if (typeof probe.decode === "function") {
      probe.src = optimized || url;
      probe.decode().then(beginDip).catch(beginDip);
    } else {
      probe.onload = beginDip;
      probe.onerror = beginDip;
      probe.src = optimized || url;
    }
  };

  let art = getWatchBackdropArtwork(show, season);
  const currentKey = backdrop.dataset.backdropKey || "";
  const currentUrl = backdrop.dataset.backdropUrl || "";
  let currentFailed = false;
  try { currentFailed = Boolean(currentUrl && typeof ImageResolver !== "undefined" && ImageResolver.isImageFailed(currentUrl)); }
  catch { currentFailed = false; }
  const standIn = backdrop.classList.contains("is-poster-fit") && wideArtFields.has(art);
  if (currentKey === key && currentUrl && !currentFailed && art && art !== currentUrl && !curatedBackdrop && !standIn) {
    // Once the chosen artwork is visible, metadata hydration must not swap it. A cover
    // was never the chosen one: it only held the place of the wide picture.
    art = currentUrl;
  }
  if (!art) {
    paint("");
    return;
  }

  const deliveredArt = cinematicBackdropUrl(art);
  const qualityKey = artworkQualityKey(deliveredArt || art);
  const paintedCarouselArt = hqImage(String(show._paintedCarouselArtwork || "").trim());
  const matchesPaintedCarousel = Boolean(paintedCarouselArt && art === paintedCarouselArt);
  const posterFallback = isPosterFallback(art);
  const bannerFallback = bannerSources.has(art);
  const cachedQuality = backdropQualityCache.get(qualityKey);
  if (cachedQuality === true) {
    paint(art);
    return;
  }
  if (cachedQuality === false) {
    markArtworkLowQuality(art, "backdrop");
    paint(getWatchBackdropArtwork(show, season));
    return;
  }

  // A successful HTTP response is not enough for a full-screen background.
  // Hold the designed title artwork while the candidate is decoded, then only
  // reveal it when its dimensions, aspect and visual contrast are suitable.
  showBackdropPreview(art);
  const probe = new Image();
  probe.referrerPolicy = "no-referrer";
  // TMDB sends its CORS header only to requests that ask, and no Vary. The blurred
  // preview has just loaded this same file without asking, so a CORS probe would be
  // answered from the HTTP cache, blocked, and good artwork written off as broken.
  const directTmdb = String(deliveredArt || "").startsWith("https://image.tmdb.org/");
  if (art !== curatedBackdrop && !directTmdb) probe.crossOrigin = "anonymous";
  // The TMDB backdrop shipped with the catalogue is THE chosen background for
  // every title, and it is official key art - so judge it on dimensions alone.
  // backdropPixelsLookUseful() vetoes intentionally dark frames (measured: ~8% of
  // them, Mushoku Tensei III among them), and the next candidate after a veto is
  // a portrait poster in the composed layout - which reads as the background
  // suddenly not covering.
  const isChosenTmdbBackdrop = Boolean(art)
    && [curatedBackdrop, show.tmdbBackdrop, season?.tmdbBackdrop,
      seasonNum && show.tmdbSeasonBackdropsBySeason?.[seasonNum]]
      .some((value) => art === hqImage(String(value || "").trim()));
  probe.onload = () => {
    if (!targetIsCurrent()) return;
    // A carousel image has already loaded successfully at this exact URL. Trust
    // that result; the pixel-contrast heuristic can reject intentionally dark
    // artwork and previously caused the detail page to switch to another frame.
    const useful = matchesPaintedCarousel
      ? true
      : adultShow && adultBackdropSources.has(art)
      ? artworkDimensionsAreUseful(probe, "adult-backdrop")
      : posterFallback
        ? artworkDimensionsAreUseful(probe, "poster")
        : isChosenTmdbBackdrop
          ? artworkDimensionsAreUseful(probe, "backdrop")
          : bannerFallback
            ? artworkDimensionsAreUseful(probe, "banner")
            : backdropPixelsLookUseful(probe);
    backdropQualityCache.set(qualityKey, useful);
    if (useful) {
      paint(art);
      return;
    }
    markArtworkLowQuality(art, "backdrop");
    backdrop.dataset.backdropUrl = "";
    applyWatchBackdrop(show, season);
  };
  const proxyFallback = isCinematicProxyUrl(deliveredArt) && Boolean(directCinematicArtworkUrl(cinematicArtworkSourceUrl(art)));
  const cancelStall = proxyFallback
    ? watchCinematicProxyStall(deliveredArt, () => targetIsCurrent() && !probe.complete, () => {
      probe.onload = null;
      probe.onerror = null;
      backdrop.dataset.backdropUrl = "";
      applyWatchBackdrop(show, season);
    })
    : () => {};
  const validateLoaded = probe.onload;
  probe.onload = (...args) => { cancelStall(); noteCinematicProxyLoaded(deliveredArt); return validateLoaded?.(...args); };
  probe.onerror = () => {
    cancelStall();
    if (!targetIsCurrent()) return;
    // The proxy failed, not the artwork: retry the same art from the CDN.
    if (proxyFallback) {
      noteCinematicProxyTrouble("failed");
      backdrop.dataset.backdropUrl = "";
      applyWatchBackdrop(show, season);
      return;
    }
    try { ImageResolver.markImageFailed(art); }
    catch { backdropQualityCache.set(qualityKey, false); }
    backdrop.dataset.backdropUrl = "";
    applyWatchBackdrop(show, season);
  };
  probe.src = deliveredArt || art;
}
