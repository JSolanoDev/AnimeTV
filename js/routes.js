// Addresses: from a URL to a page or an anime, and the title and description of each.
// Part of client.js: same global scope, loaded before it, and only declarations.

const APP_ROUTES = ["home", "library", "schedule", "releases", "favorites", "settings", "sources", "profile", "not-found"];
const ROUTE_SLUG_ALIASES = {
  "demon-slayer": ["kimetsu-no-yaiba", "kimetsu-no-yaiba-yuukaku-hen", "kimetsu-no-yaiba-katanakaji-no-sato-hen"],
  "naruto": ["naruto"],
  "naruto-shippuden": ["naruto-shippuuden", "naruto-shippuden"],
  "one-piece": ["one-piece"],
  "bleach": ["bleach", "bleach-sennen-kessen-hen"]
};

function appRouter() {
  return typeof window !== "undefined" ? window.ZenkaiRouter : null;
}

function routePathFor(route) {
  return ({
    home: "/",
    library: "/browse",
    schedule: "/schedule",
    releases: "/releases",
    favorites: "/favorites",
    settings: "/settings",
    sources: "/sources",
    profile: "/profile",
    "not-found": "/404"
  })[route] || "/";
}

function getShowSlug(show = {}) {
  const router = appRouter();
  const base = show.slug || show.routeSlug || show.romajiTitle || show.title?.romaji || show.title || show.englishTitle || show.id;
  return router?.slugify ? router.slugify(base) : String(base || "anime").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function animePathForShow(show = {}) {
  return `/anime/${encodeURIComponent(getShowSlug(show))}`;
}

function episodePathForShow(show = {}, seasonNumber = 1, episodeNumber = 1, seasonPart = "") {
  const router = appRouter();
  const canonical = selectedSeasonIdentity(show, {
    season: { season: seasonNumber, part: seasonPart }
  }, Math.max(0, Number(seasonNumber) - 1));
  const ep = router?.episodeSlug
    ? router.episodeSlug(canonical.seasonNumber, episodeNumber, canonical.seasonPart)
    : `s${canonical.seasonNumber}-e${episodeNumber ?? 1}`;
  return `/watch/${encodeURIComponent(getShowSlug(show))}/${encodeURIComponent(ep)}`;
}

const FRANCHISE_ROUTE_CACHE_KEY = "zenkaitv-franchise-routes-v3";

function readFranchiseRoutes() {
  try {
    const entries = JSON.parse(localStorage.getItem(FRANCHISE_ROUTE_CACHE_KEY) || "[]");
    return Array.isArray(entries) ? entries.filter((entry) => {
      const show = entry?.show;
      const identity = /^(anilist|jikan)-(\d+)$/.exec(String(show?.id || ""));
      if (!show?.isFranchiseEntry || show.adultSource || !identity) return false;
      // The id is the durable route identity. Reject caches produced by the old
      // merge bug where an `anilist-166873` row could carry another season's
      // AniList id, poster and description. The baked relation chain below can
      // reconstruct a clean row, so a corrupt convenience cache is never trusted.
      const identityMatches = identity[1] === "anilist"
        ? String(show.anilistId || "") === identity[2]
        : String(show.malId || "") === identity[2];
      return identityMatches && Date.now() - Number(entry.savedAt) < 30 * 86400000;
    }).slice(-64) : [];
  } catch { return []; }
}

function rememberFranchiseRoutes(shows) {
  // Keep only metadata stubs, never full episode lists or expiring playback URLs.
  const entries = new Map(readFranchiseRoutes().map(entry => [entry.show.id, entry]));
  for (const show of shows) {
    if (!show.isFranchiseEntry || show.adultSource || !/^(anilist|jikan)-\d+$/.test(String(show.id))) continue;
    const stub = {};
    for (const key of ["id", "anilistId", "malId", "tmdbId", "tmdbFranchiseFallback", "tmdbFranchiseCarrierSeason", "catalogAnimeId", "providerAnimeId", "animeAv1Slug", "title", "romajiTitle", "nativeTitle", "providerBaseTitle", "episode", "totalEpisodes", "franchiseEpisodeCount", "latestAiredEp", "nextAiringEp", "nextAiringEpisodeNumber", "canonicalSeasonNumber", "canonicalSeasonPart", "providerEpisodeOffset", "normalizedSeasonTitle", "franchiseSeasons", "genre", "genres", "format", "status", "year", "source", "isFranchiseEntry", "image", "coverImageLarge", "banner", "highQualityBackground", "description", "colors", "score"]) {
      if (show[key] != null) stub[key] = show[key];
    }
    entries.delete(show.id);
    entries.set(show.id, { savedAt: Date.now(), show: stub });
  }
  try { localStorage.setItem(FRANCHISE_ROUTE_CACHE_KEY, JSON.stringify([...entries.values()].slice(-64))); } catch { /* storage unavailable */ }
}

function findShowBySlugOrId(value) {
  const wanted = String(value || "");
  const wantedSlug = getShowSlug({ title: wanted, slug: wanted });
  const acceptedSlugs = new Set([wanted, wantedSlug, ...(ROUTE_SLUG_ALIASES[wantedSlug] || [])].filter(Boolean));
  const exactIdentity = (entry) => Boolean(entry) && (
    String(entry.id) === wanted || getShowKey(entry) === wanted
  );
  const matches = (entry) => {
    if (!entry) return false;
    const entrySlug = getShowSlug(entry);
    return exactIdentity(entry) || acceptedSlugs.has(entrySlug);
  };
  // Explicit ids are unambiguous and retain backwards compatibility with old
  // bookmarked routes. A title slug is weaker and is resolved against the
  // relationship graph below before it may select a catalog row.
  let show = state.shows.find(exactIdentity);
  if (show) return show;
  show = (state.addonSections || []).flatMap((section) => section.items || []).find(exactIdentity);
  if (show) return show;
  if (state.av1Shows?.has(wanted)) return state.av1Shows.get(wanted);
  // A literal route slug outranks franchise aliases. Without this, /anime/naruto
  // could select Naruto Shippuden from a lightweight bootstrap before the exact
  // Naruto row arrived, then keep that wrong identity for the whole session.
  const exactSlug = (entry) => {
    if (!entry) return false;
    const providerIdSlug = String(entry.id || "").replace(/^animeav1-/i, "");
    const explicitSlugs = [
      entry.slug,
      entry.routeSlug,
      entry.animeAv1Slug,
      entry._av1Slug,
      /^animeav1-/i.test(String(entry.id || "")) ? providerIdSlug : ""
    ].map((slug) => getShowSlug({ slug })).filter(Boolean);
    if (explicitSlugs.length) return explicitSlugs.includes(wantedSlug);
    return [wanted, wantedSlug].includes(getShowSlug(entry));
  };
  show = state.shows.find(exactSlug);
  if (show) return show;
  show = (state.addonSections || []).flatMap((section) => section.items || []).find(exactSlug);
  if (show) return show;
  // A clean direct URL can point at a related season/cour that is not one of the
  // provider's current catalog rows. Rebuild that exact relation-backed row from
  // a catalog chain before consulting localStorage. This makes refresh and shared
  // URLs deterministic even in a fresh browser, and removes correctness from the
  // 30-day route cache's responsibilities.
  let matchingRelation = null;
  const relationCarrier = state.shows.find((entry) => {
    if (!Array.isArray(entry?.franchiseSeasons)) return false;
    matchingRelation = entry.franchiseSeasons.find((related) => acceptedSlugs.has(getShowSlug(related))) || null;
    return Boolean(matchingRelation);
  });
  if (relationCarrier) {
    ensureFranchiseShowsInCatalog(relationCarrier);
    const rawAniListId = String(matchingRelation?.anilistId || "");
    const surrogateMalId = (rawAniListId.match(/^mal-(\d+)$/i) || [])[1] || "";
    const aniListId = /^\d+$/.test(rawAniListId) ? rawAniListId : "";
    const malId = String(matchingRelation?.malId || surrogateMalId || "");
    show = state.shows.find((entry) =>
      (typeof SeasonNormalization === "undefined" || !SeasonNormalization.jojoEntryScope?.(matchingRelation)
        || franchiseEntryMatches(matchingRelation, entry)) && (
      (aniListId && String(entry?.anilistId || "") === aniListId)
      || (malId && String(entry?.malId || "") === malId)
      || (aniListId && String(entry?.id || "") === `anilist-${aniListId}`)
      || (malId && String(entry?.id || "") === `jikan-${malId}`))
    );
    if (show) return show;
  }
  show = state.shows.find(matches);
  if (show) return show;
  show = (state.addonSections || []).flatMap((section) => section.items || []).find(matches);
  if (show) return show;
  for (const entry of state.av1Shows?.values?.() || []) {
    if (matches(entry)) return entry;
  }
  const cached = readFranchiseRoutes().find(entry => matches(entry.show));
  if (cached) {
    show = { ...cached.show, seasons: [], episodes: [], videoUrl: "" };
    state.shows = [...state.shows, show];
    return show;
  }
  return null;
}

function ensureNotFoundSection() {
  const words = (english, spanish) => (state.appLanguage === "es" ? spanish : english);
  let section = document.getElementById("not-found");
  const isNew = !section;
  section ||= document.createElement("section");
  section.id = "not-found";
  if (isNew) {
    section.className = "content-band is-hidden";
    section.dataset.section = "not-found";
    section.setAttribute("aria-hidden", "true");
  }
  section.innerHTML = `
    <div class="empty-state">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/></svg>
      <strong role="heading" aria-level="2">${words("This page is not here", "Esta p\u00e1gina no est\u00e1 aqu\u00ed")}</strong>
      <span>${words("The address may have changed, or it was typed wrong.", "Puede que la direcci\u00f3n haya cambiado o est\u00e9 mal escrita.")}</span>
      <div class="empty-actions">
        <button class="primary-action focusable" type="button" data-lost="home">${words("Go to Home", "Ir a Inicio")}</button>
        <button class="secondary-action focusable" type="button" data-lost="library">${words("Browse anime", "Explorar anime")}</button>
      </div>
    </div>
  `;
  section.querySelectorAll("[data-lost]").forEach((button) => button.addEventListener("click", () => setRoute(button.dataset.lost)));
  if (isNew) document.querySelector("main")?.appendChild(section);
  return section;
}

// An anime is searched for by either of its names. Same words as animePageTitle() in
// scripts/build-anime-pages.mjs, which writes them for the page before the app runs.
function showPageTitle(show, name) {
  const key = (value) => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const own = key(name);
  const other = [show.englishTitle, show.romajiTitle].find((title) => title && !own.includes(key(title)) && !key(title).includes(own));
  const full = `Watch ${name} (${other}) - ZenkaiTV`;
  return other && full.length <= 70 ? full : `Watch ${name} - ZenkaiTV`;
}

function shortDescription(value, limit = 155) {
  const text = String(value || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > limit / 2 ? cut.lastIndexOf(" ") : cut.length).replace(/[\s,;:.]+$/, "")}…`;
}

// One address for each page: an episode belongs to its anime, and searches and filters
// to their list. Otherwise a search engine keeps the same page many times over.
function setPageAddress(path) {
  const address = `https://zenkaitv.com${path || "/"}`;
  let link = document.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "canonical";
    document.head.appendChild(link);
  }
  link.href = address;
  document.querySelector('meta[property="og:url"]')?.setAttribute("content", address);
}

function updateRouteMeta(routeInfo = {}, show = null, target = {}) {
  let title = routeInfo.title || "ZenkaiTV - Watch Anime Online";
  let description = routeInfo.description || "Watch anime online in HD on ZenkaiTV.";
  const isAdultMode = typeof AdultMode !== "undefined" && AdultMode.isEnabled();

  if (isAdultMode && !show) {
    title = title
      .replace("Watch Anime Online", "Watch Adult Anime Online")
      .replace("Search Anime", "Search Adult Anime")
      .replace("Anime Library", "Adult Anime Library")
      .replace("Latest Episodes", "Latest Adult Episodes")
      .replace("Weekly Schedule", "Weekly Adult Schedule")
      .replace("Favorites", "Adult Favorites");

    description = description
      .replace("Watch anime online", "Watch adult anime online")
      .replace("Search anime", "Search adult anime")
      .replace("Browse the full ZenkaiTV anime library", "Browse the full ZenkaiTV 18+ adult catalog");
  }

  if (show) {
    const showTitle = getShowTitle(show);
    const ep = getCanonicalEpisodeNumber({
      episode: target.episodeNumber ?? state.activeEpisode?.episode?.episode
    });
    if (routeInfo.name === "watch" && ep !== null) {
      title = `${showTitle} Episode ${ep} - ZenkaiTV`;
      description = `Watch ${showTitle} episode ${ep} on ZenkaiTV.`;
    } else {
      title = showPageTitle(show, showTitle);
      description = shortDescription(show.description) || `Watch ${showTitle} on ZenkaiTV.`;
    }
  }
  document.title = title;
  setPageAddress(show ? animePathForShow(show) : location.pathname);
  document.querySelector('meta[name="description"]')?.setAttribute("content", description);
  document.querySelector('meta[property="og:title"]')?.setAttribute("content", title);
  document.querySelector('meta[property="og:description"]')?.setAttribute("content", description);
}

function applyDiscoveryRoute(routeInfo = {}) {
  if (routeInfo.name === "genre" && routeInfo.params?.genreName) state.libraryGenre = routeInfo.params.genreName;
  if (routeInfo.name === "year" && routeInfo.params?.year) state.libraryYear = routeInfo.params.year;
  if (routeInfo.name === "studio" && routeInfo.params?.studioName) state.search = routeInfo.params.studioName;
  if (routeInfo.name === "seasonal" && routeInfo.params?.seasonName) {
    state.libraryYear = routeInfo.params.year || "all";
    state.search = routeInfo.params.seasonName || "";
  }
}

function handleCleanRoute(routeInfo = appRouter()?.current?.()) {
  if (!routeInfo) routeInfo = { name: "home", appRoute: "home", path: "/", params: {} };
  state.currentRouteInfo = routeInfo;
  state.pendingRouteFocus = routeInfo.focus || "";
  updateRouteMeta(routeInfo);

  const isDetailRoute = ["anime", "anime-seasons", "anime-season", "anime-episode", "watch"].includes(routeInfo.name);
  // The browser's Back from a show returns to the page under it, where it was.
  const keepScroll = !isDetailRoute && !overlay.hidden && routeInfo.name === state.route;
  if (!isDetailRoute) {
    state.pendingDeepLinkShowId = null;
    state.pendingDeepLinkTarget = null;
    if (state.activeShow || !overlay.hidden) closeShow({ skipHistory: true, immediate: true });
  }

  if (routeInfo.name === "not-found") {
    ensureNotFoundSection();
    setRoute("not-found", { skipHistory: true });
    return;
  }

  if (routeInfo.name === "login") {
    setRoute("profile", { skipHistory: true });
    if (state.user) {
      appRouter()?.replace?.("/profile", { silent: true });
    } else {
      showAuthModal("login");
    }
    return;
  }

  if (isDetailRoute) {
    const showId = routeInfo.params?.animeId || "";
    const target = { ...(routeInfo.target || {}), skipHistory: true };
    const show = findShowBySlugOrId(showId);
    setRoute(routeInfo.appRoute || "home", { skipHistory: true });
    if (show) {
      state.pendingDeepLinkShowId = null;
      state.pendingDeepLinkTarget = null;
      updateRouteMeta(routeInfo, show, target);
      openShow(show.id, target);
    } else {
      state.pendingDeepLinkShowId = showId;
      state.pendingDeepLinkTarget = target;
    }
    return;
  }

  applyDiscoveryRoute(routeInfo);
  setRoute(routeInfo.appRoute || "home", keepScroll ? { skipHistory: true, keepScroll } : { skipHistory: true });
}
