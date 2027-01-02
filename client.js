// Constants, translations, and pure utilities are loaded from:
// js/constants.js → js/translations.js → js/utils.js → js/normalize.js

installAdBlockGuards();

function installAdBlockGuards() {
  const blockedOpen = (url = "") => {
    console.info("ZenkaiTV blocked a popup/ad window.", url);
    return null;
  };

  try {
    window.open = blockedOpen;
  } catch (error) {
    console.warn("Popup guard could not replace window.open:", error);
  }

  document.addEventListener("click", (event) => {
    const target = event.target?.closest?.("a[target='_blank'], a[href^='javascript:']");
    if (!target) return;
    // The app's own links out, pressed on purpose.
    if (event.isTrusted && target.matches(".player-download-action, .trailer-modal-link, [data-feedback-send]")) return;
    event.preventDefault();
    event.stopPropagation();
    blockedOpen(target.href || target.getAttribute("href") || "");
  }, true);
}

// TRANSLATIONS is defined in js/translations.js

let anipubCatalogCache = readResponseCache("anipub-full-catalog", CATALOG_CACHE_TTL);
let anipubCatalogLoadingPromise = null;
let adultCatalogLoadingPromise = null;
const adultDetailFlights = new WeakMap();
let adultCatalogLoadedAt = 0;
const anipubEpisodesCache = new Map();
if (!localStorage.getItem(LANGUAGE_PREFERENCES_KEY)) setDefaultLanguage("japanese", "spanish");

// readUiPreferences is defined in js/utils.js

const LOCAL_FINDER_SOURCE_ID = "local-finder";
const WATCH_LANGUAGE_CHOICE_KEY = "zenkaitv-watch-language-v1";
const LOCAL_FINDER_SOURCE = {
  id: LOCAL_FINDER_SOURCE_ID,
  name: "Local Finder",
  enabled: true,
  type: "playback-addon",
  endpoint: "/api/scraped-catalog?limit=5000&page=1",
  pageSize: 5000,
  paginated: true,
  hidden: true,
  playbackOnly: true,
  noCache: true
};

const fallbackShows = [
  ["Sky Guard Returns", 9, "action", "Mon", "7:00 PM", "#68d8ff", "#1a2458"],
  ["Second Crown Chronicle", 8, "fantasy", "Tue", "8:30 PM", "#efb25f", "#402060"],
  ["Kind Gal Next Door", 7, "romance", "Wed", "6:30 PM", "#ffc6df", "#5b3155"],
  ["Vending Hero Maze", 8, "comedy", "Thu", "7:45 PM", "#fbdf74", "#3b5e94"],
  ["Masked City Season 2", 10, "action", "Fri", "9:00 PM", "#57d28f", "#18322c"],
  ["Zero World Memory", 7, "fantasy", "Sat", "8:00 PM", "#77b7ff", "#272266"],
  ["Rental Summer Fifth", 7, "romance", "Sun", "5:30 PM", "#ff9bc5", "#704154"],
  ["Elite Classroom IV", 11, "drama", "Mon", "10:00 PM", "#d9a05c", "#241f30"],
  ["Tiny Dragon Errand", 7, "comedy", "Tue", "5:00 PM", "#f8c2bd", "#674864"],
  ["Left-Handed Rogue", 7, "action", "Wed", "9:30 PM", "#92a9ff", "#161c3d"]
].map((item, index) => ({
  id: `demo-${index}`,
  title: item[0],
  episode: item[1],
  genre: item[2],
  genres: [item[2]],
  day: item[3],
  time: item[4],
  colors: [item[5], item[6]],
  score: null,
  source: "Demo",
  image: "",
  banner: "",
  siteUrl: "",
  description: "Temporary offline placeholder while ZenkaiTV reconnects to metadata sources.",
  videoUrl: ""
}));

// AnimeNeon is the regular catalog's language-aware primary source. AnimeAV1,
// JKAnime, and TioAnime are queried after a confirmed AnimeNeon miss, or lazily
// after a real playback failure. Adult playback stays isolated behind the
// UnderHentai adapter and its providers.
const KNOWN_SOURCE_SERVERS = [
  {
    key: "animeyt", label: "AnimeYT", desc: "Verified direct-media primary",
    match: (s) => isAnimeYTSource(s)
  },
  {
    key: "underhentai",
    label: "Adult Source",
    desc: "Selected adult release and provider",
    match: (s) =>
      (s.id || "").includes("underhentai") ||
      (s.id || "").includes("hentaiocean") ||
      (s.label || "").toLowerCase().includes("underhentai") ||
      (s.label || "").toLowerCase().includes("hentai ocean") ||
      (s.label || "").toLowerCase().includes("veohentai") ||
      (s.label || "").toLowerCase().includes("hentaiplayer") ||
      (s.label || "").toLowerCase().includes("hentaila") ||
      (s.provider || "").toLowerCase().includes("veohentai") ||
      (s.provider || "").toLowerCase().includes("hentaiplayer") ||
      (s.provider || "").toLowerCase().includes("hentai ocean") ||
      (s.streamResolver?.endpoint || "").toLowerCase().includes("/api/adult/underhentai/stream") ||
      (s.label || "").toLowerCase().includes("zoplayer") ||
      (s.label || "").toLowerCase().includes("krakenfiles") ||
      (s.label || "").toLowerCase().includes("lulustream")
  },
  {
    key: "animeneon",
    label: "AnimeNeon",
    desc: "Primary Spanish or subtitled source",
    match: (s) =>
      (s.id || "").includes("animeneon") ||
      (s.label || "").toLowerCase().includes("animeneon") ||
      (s.siteUrl || "").includes("animeneon.net")
  },
  {
    key: "animeav1",
    label: "AnimeAV1",
    desc: "Fast AnimeAV1 scraper (HLS)",
    match: (s) =>
      (s.id || "").includes("animeav1") ||
      (s.label || "").toLowerCase().includes("animeav1") ||
      (s.externalUrl || s.videoUrl || "").includes("animeav1.com")
  },
  {
    key: "jkanime",
    label: "JKAnime Backup",
    desc: "Backup source checked after an AnimeAV1 miss or playback failure",
    match: (s) =>
      (s.id || "").includes("jkanime") ||
      (s.label || "").toLowerCase().includes("jkanime") ||
      (s.siteUrl || "").includes("jkanime.net")
  },
  {
    key: "tioanime",
    label: "TioAnime Backup",
    desc: "Backup source checked after an AnimeAV1 miss or playback failure",
    match: (s) =>
      (s.id || "").includes("tioanime") ||
      (s.label || "").toLowerCase().includes("tioanime") ||
      (s.siteUrl || "").includes("tioanime.com")
  }
];

// Built-in playback scrapers shown on the Sources tab as toggleable cards.
const PLAYBACK_SCRAPERS = [
  {
    id: "animeyt", name: "AnimeYT", desc: "Native-player sources for matching subtitled releases.",
    endpoint: "/api/animeyt/sources", health: "/api/animeyt/health"
  },
  {
    id: "animeneon",
    name: "AnimeNeon",
    desc: "Primary Sub Espanol / Spanish audio source with verified servers.",
    endpoint: "/api/animeneon/sources",
    health: "/api/animeneon/health"
  },
  {
    id: "animeav1",
    name: "AnimeAV1",
    desc: "Direct HLS / Mega / MP4Upload scraper — fast, ad-free playback.",
    endpoint: "/api/animeav1/sources",
    // Was /api/animeav1/info, which this server does not implement. It only
    // ever passed because unknown /api paths used to answer 200 with the SPA
    // shell, so the button reported "online" whatever the scraper was doing.
    health: "/api/animeav1/health"
  },
  {
    id: "jkanime",
    name: "JKAnime Backup",
    desc: "Optional backup. Enable to try JKAnime when another source fails.",
    endpoint: "/api/jkanime/sources",
    health: "/api/jkanime/health"
  },
  {
    id: "tioanime",
    name: "TioAnime Backup",
    desc: "Backup embeds requested after an AnimeAV1 miss or playback failure.",
    endpoint: "/api/tioanime/sources",
    health: "/api/tioanime/health"
  }
];

function isScraperEnabled(id) {
  return state.scraperEnabled[id] !== false;
}

function setScraperEnabled(id, enabled) {
  state.scraperEnabled = { ...state.scraperEnabled, [id]: enabled };
  try { localStorage.setItem("zenkaitv-scrapers", JSON.stringify(state.scraperEnabled)); } catch { /* ignore */ }
}

// A few screens at a time: the rest is added before the scroll gets there.
const LIBRARY_ON_PHONE = typeof window !== "undefined" && window.innerWidth <= 760;
const LIBRARY_INITIAL_RENDER_LIMIT = LIBRARY_ON_PHONE ? 32 : 56;
const LIBRARY_RENDER_STEP = LIBRARY_ON_PHONE ? 32 : 56;

const verticalArt = new Set();

const FAVORITES_STORAGE_KEY = "anime-tv-favorites";
const FAVORITES_DISPOSABLE_CACHE_KEYS = new Set([
  "animetv-anipub-title-map",
  "zenkaitv-av1-latest-cache",
  "zenkaitv-av1-latest-cache-at",
  "zenkaitv-captured-episode-frames-v1",
  "zenkaitv-franchise-routes-v3",
  "zenkaitv:img-failed:v1",
  "ztv:hero-art"
]);
const FAVORITES_DISPOSABLE_CACHE_PREFIXES = [
  "animetv-response-cache:",
  "animetv-anipub-episode:",
  "animetv-anime1v-fallback:",
  "animetv-jimov-fallback:",
  "animetv-allanime-fallback:",
  "animetv-rapid-fallback:",
  "animetv-anilist-meta:",
  "animetv-subtitle-translation:",
  "zenkaitv:anime-metadata:",
  "zenkaitv:show-extras:",
  "zenkaitv:tmdb-match:",
  "zenkaitv:tmdb-season-art:",
  "zenkaitv-trailer:"
];

function normalizeFavoriteIds(values) {
  if (!Array.isArray(values)) return [];
  return Array.from(new Set(values
    .filter((value) => value !== undefined && value !== null && value !== "")
    .map(String)));
}

function readFavoriteIds(storage = localStorage) {
  try {
    return normalizeFavoriteIds(JSON.parse(storage.getItem(FAVORITES_STORAGE_KEY) || "[]"));
  } catch {
    return [];
  }
}

function isDisposableFavoriteCacheKey(key) {
  return FAVORITES_DISPOSABLE_CACHE_KEYS.has(key)
    || FAVORITES_DISPOSABLE_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function persistFavoriteIds(values, storage = localStorage) {
  const payload = JSON.stringify(normalizeFavoriteIds(values));
  const tryWrite = () => {
    try {
      storage.setItem(FAVORITES_STORAGE_KEY, payload);
      return true;
    } catch {
      return false;
    }
  };
  if (tryWrite()) return true;

  // Favorites are durable user data. If the browser quota is full, reclaim
  // only reproducible caches, largest first, and retry after each removal.
  let cacheEntries = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key || !isDisposableFavoriteCacheKey(key)) continue;
      cacheEntries.push({ key, size: String(storage.getItem(key) || "").length });
    }
  } catch {
    return false;
  }
  cacheEntries = cacheEntries.sort((a, b) => b.size - a.size);
  for (const { key } of cacheEntries) {
    try {
      storage.removeItem(key);
    } catch {
      continue;
    }
    if (tryWrite()) return true;
  }
  return false;
}

const state = {
  route: "home",
  catalogTier: "none",
  filter: "all",
  search: "",
  activeShow: null,
  activeEpisodeUrl: "",
  activeEpisode: null,
  watchLanguageChoice: localStorage.getItem(WATCH_LANGUAGE_CHOICE_KEY) || "",
  preferredSource: localStorage.getItem("animetv-preferred-playback-source") || "auto",
  sourcePickerFilter: "preferred:best-servers",
  activeDetailTab: "episodes",
  pendingLatestEpisodeReveal: null,
  adultGalleryKey: "",
  adultGalleryHidden: false,
  libraryLetter: "all",
  libraryType: "all",
  libraryGenre: "all",
  libraryYear: "all",
  libraryStatus: "all",
  librarySort: "default",
  libraryVisibleLimit: LIBRARY_INITIAL_RENDER_LIMIT,
  libraryQuerySig: "",
  activeSettingsTab: "general",
  activeLegalTab: "terms",
  activeSeasonIndex: 0,
  activeEpisodeChunkIndex: 0,
  episodeChunkByContext: {},
  carouselIndex: 0,
  shows: [],
  bootstrapReleases: [],
  av1Latest: (() => {
    try {
      const cached = localStorage.getItem("zenkaitv-av1-latest-cache");
      return cached ? JSON.parse(cached) : [];
    } catch { return []; }
  })(),
  av1LatestAt: Number(localStorage.getItem("zenkaitv-av1-latest-cache-at") || 0),
  isLoadingCatalog: true,
  homeCardLimit: HOME_INITIAL_CARD_LIMIT,
  addonSections: [],
  addonVisible: {},
  externalSourcesLoaded: false,
  externalSourcesRequested: false,
  anipubLoading: false,
  anipubFallbackCache: readAniPubFallbackCache(),
  localSources: [],
  customSources: JSON.parse(localStorage.getItem("animetv-custom-sources") || "[]"),
  scraperEnabled: { animeneon: true, animeav1: true, jkanime: false, ...JSON.parse(localStorage.getItem("zenkaitv-scrapers") || "{}") },
  // Compact (collapsed) icon rail is the DEFAULT; expand to reveal labels.
  sidebarCollapsed: localStorage.getItem("animetv-sidebar-collapsed") !== "false",
  apiStatus: {
    metadata: "Checking",
    direct: "Checking",
    local: "No local sources loaded"
  },
  sourceOverrides: JSON.parse(localStorage.getItem("animetv-source-overrides") || "{}"),
  favorites: readFavoriteIds(),
  appLanguage: localStorage.getItem(APP_LANGUAGE_KEY) || "en",
  theme: localStorage.getItem(APP_THEME_KEY) || "dark",
  uiPreferences: readUiPreferences(),
  currentRouteInfo: null,
  pendingRouteFocus: "",
  pendingDeepLinkShowId: null,
  pendingDeepLinkTarget: null
};

const TITLE_LANGUAGE_ROMAJI_MIGRATION_KEY = "animetv-title-language-romaji-v1";
if (localStorage.getItem(TITLE_LANGUAGE_ROMAJI_MIGRATION_KEY) !== "done") {
  state.uiPreferences.titleLanguage = "romaji";
  localStorage.setItem(APP_UI_PREFS_KEY, JSON.stringify(state.uiPreferences));
  localStorage.setItem(TITLE_LANGUAGE_ROMAJI_MIGRATION_KEY, "done");
}

const appLoader = document.querySelector("#appLoader");
// The splash stays up until there is something to show, between a floor and a
// hard ceiling. See maybeHideAppLoader().
const APP_LOADER_MIN_MS = 1000;
const APP_LOADER_MAX_MS = 4000;
const _appLoaderSignals = new Set();
let _appLoaderHidden = false;
let _appLoaderTimer = 0;
const latestGrid = document.querySelector("#latestGrid");
const libraryGrid = document.querySelector("#libraryGrid");
const anipubGrid = document.querySelector("#anipubGrid");
const anipubSummary = document.querySelector("#anipubSummary");
const favoritesGrid = document.querySelector("#favoritesGrid");
const scheduleList = document.querySelector("#scheduleList");
const scheduleDays = document.querySelector("#scheduleDays");
const scheduleCount = document.querySelector("#scheduleCount");
const scheduleTimeZone = document.querySelector("#scheduleTimeZone");
const scheduleKicker = document.querySelector("#scheduleKicker");
const sourcesGrid = document.querySelector("#sourcesGrid");
const sourceSummary = document.querySelector("#sourceSummary");
const settingsGrid = document.querySelector("#settingsGrid");
const addonSections = document.querySelector("#addonSections");
const searchInput = document.querySelector("#searchInput");
const searchInputTop = document.querySelector("#searchInputTop");
const searchInputLibrary = document.querySelector("#searchInputLibrary");
const searchInputAniPub = document.querySelector("#searchInputAniPub");
const libraryResultCount = document.querySelector("#libraryResultCount");
const libraryAutoLoader = document.querySelector("#libraryAutoLoader");
const libraryAutoLoaderStatus = document.querySelector("#libraryAutoLoaderStatus");
const sidebarToggle = document.querySelector("#sidebarToggle");
const overlay = document.querySelector("#watchOverlay");
const watchDetailProgress = document.querySelector("#watchDetailProgress");
const closeOverlay = document.querySelector("#closeOverlay");
const favoriteButton = document.querySelector("#favoriteButton");
const fakePlay = document.querySelector("#fakePlay");
const watchVersionToggle = document.querySelector("#watchVersionToggle");
const trailerButton = document.querySelector("#trailerButton");
const shareButton = document.querySelector("#shareButton");
const castButton = document.querySelector("#castButton");
const episodeList = document.querySelector("#episodeList");
const sections = document.querySelectorAll("[data-section]");
const carouselBackdrop = document.querySelector("#carouselBackdrop");
const carouselBackdropImage = document.querySelector("#carouselBackdropImage");
const carouselBackdropBlur = document.querySelector("#carouselBackdropBlur");
const carouselTitle = document.querySelector("#carouselTitle");
const carouselText = document.querySelector("#carouselText");
const carouselMeta = document.querySelector("#carouselMeta");
const carouselOpen = document.querySelector("#carouselOpen");
const carouselStage = document.querySelector("#carouselStage");
const carouselIndicators = document.querySelector("#carouselIndicators");
let carouselTimer = null;
let _carouselIndicatorImagesReady = false;
let _carouselIndicatorHydrationQueued = false;
let _carouselIndicatorHydrationGeneration = 0;
let lastInputWasPointer = false;
// A small copy of the slide's own artwork, blurred, shown only while the full
// resolution backdrop loads. See showCarouselBlurPlaceholder().
const CAROUSEL_BLUR_WIDTH = 160;
const CAROUSEL_BLUR_QUALITY = 50;
let _carouselBlurToken = 0;
let _carouselPreviewShowId = "";
// The hero backdrop covers ~93% of the above-the-fold pixel area, but its URL is
// only known once the catalog resolves (~1.2 s in), so Speed Index is basically
// "when does the hero paint". Repaint the previous hero straight from storage so
// returning visitors get real artwork at ~0.4 s instead. When the catalog agrees
// the swap in renderCarousel is a no-op, so this costs nothing; when it
// disagrees the real art simply replaces it.
const HERO_MEMO_KEY = "ztv:hero-art";
// Bump when the stored shape changes - every older entry is then dropped on read
// instead of being fed to code that expects new fields.
const HERO_MEMO_SCHEMA = 5;
// Artwork gets replaced upstream; a memo older than this is more likely to be a
// dead URL than a useful head start, so it expires rather than living forever.
const HERO_MEMO_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function clearHeroMemo() {
  try { localStorage.removeItem(HERO_MEMO_KEY); } catch (err) { /* storage unavailable */ }
}

// Every failure mode returns null and leaves the normal render path untouched:
// storage disabled (Safari private mode throws on access), corrupt JSON, an old
// schema, an expired or future-dated stamp, or a src we would not be willing to
// load. Anything rejected is also deleted so it cannot be re-examined every load.
function readHeroMemo() {
  let raw = null;
  try { raw = localStorage.getItem(HERO_MEMO_KEY); } catch (err) { return null; }
  if (!raw) return null;
  let memo = null;
  try { memo = JSON.parse(raw); } catch (err) { clearHeroMemo(); return null; }
  if (!memo || typeof memo !== "object") { clearHeroMemo(); return null; }
  if (memo.schema !== HERO_MEMO_SCHEMA) { clearHeroMemo(); return null; }
  const age = Date.now() - memo.ts;
  // age < 0 means the clock moved backwards (or the stamp was tampered with).
  if (!Number.isFinite(memo.ts) || age < 0 || age > HERO_MEMO_TTL_MS) { clearHeroMemo(); return null; }
  // Same-origin proxy URLs only: a tampered value must not repoint the hero at
  // an arbitrary host.
  if (typeof memo.src !== "string" || !memo.src.startsWith("/api/image?")) { clearHeroMemo(); return null; }
  // The original final-art URL is required to build a tiny preview of that exact
  // image. Older memos only stored the full proxy URL and exposed its progressive
  // decode as a blocky sharp image, so schema 4 deliberately drops them once.
  if (typeof memo.art !== "string" || !/^https?:\/\//i.test(memo.art)) { clearHeroMemo(); return null; }
  if (memo.adult && (!adultCarouselDimensionsAreHD(memo.adultCarouselArtwork)
    || memo.adultCarouselArtwork.url !== cinematicArtworkSourceUrl(memo.art))) { clearHeroMemo(); return null; }
  if (!memo.adult && (!verifiedCarouselArtwork(memo.carouselArtwork, memo.art)
    || !confirmedCarouselAiringInstant(memo))) { clearHeroMemo(); return null; }
  try {
    const proxiedArt = new URL(memo.src, location.origin).searchParams.get("src");
    if (!proxiedArt || new URL(proxiedArt).href !== new URL(cinematicArtworkSourceUrl(memo.art)).href) {
      clearHeroMemo();
      return null;
    }
  } catch (err) { clearHeroMemo(); return null; }
  if (memo.srcset != null && typeof memo.srcset !== "string") { clearHeroMemo(); return null; }
  return memo;
}

function writeHeroMemo(entry) {
  try {
    localStorage.setItem(HERO_MEMO_KEY, JSON.stringify({
      ...entry, schema: HERO_MEMO_SCHEMA, ts: Date.now()
    }));
  } catch (err) { /* quota exceeded or storage disabled: the memo is only an optimisation */ }
}

let heroMemoActive = false;
let _carouselMemoId = "";
(function restoreHeroBackdrop() {
  if (!carouselBackdropImage) return;
  const memo = readHeroMemo();
  if (!memo) return;
  // Not a picture of the 18+ side while that is off. AdultMode is not loaded yet,
  // so its stored switch is asked.
  if (memo.adult && localStorage.getItem("zenkaitv:adult-mode:v1") !== "1") return;
  // A remembered URL can go dead upstream. If it fails to decode, drop the memo
  // and get out of the way so renderCarousel's normal path runs - a stale memo
  // must never leave a broken image sitting on the hero.
  carouselBackdropImage.addEventListener("error", () => {
    if (!heroMemoActive) return;   // real art already replaced it; not our problem
    heroMemoActive = false;
    clearHeroMemo();
    delete carouselBackdropImage.dataset.decodedSrc;
    carouselStage.classList.remove("is-backdrop-loading");
    resetCarouselBlurPlaceholder();
    carouselBackdropImage.classList.remove("has-banner");
    carouselBackdropImage.removeAttribute("srcset");
  });
  if (memo.srcset) {
    carouselBackdropImage.setAttribute("srcset", memo.srcset);
    carouselBackdropImage.setAttribute("sizes", "100vw");
  }
  carouselBackdropImage.addEventListener("load", () => {
    if (carouselBackdropImage.getAttribute("src") !== memo.src) return;
    const reveal = () => {
      if (carouselBackdropImage.getAttribute("src") !== memo.src || !carouselBackdropImage.naturalWidth) return;
      if (memo.adult && !adultCarouselDimensionsAreHD(artworkIntrinsicPixels(carouselBackdropImage))) {
        heroMemoActive = false;
        clearHeroMemo();
        carouselBackdropImage.classList.remove("has-banner");
        carouselStage.classList.remove("is-backdrop-loading");
        resetCarouselBlurPlaceholder();
        return;
      }
      applyCarouselArtworkLayout(carouselBackdropImage);
      carouselBackdropImage.dataset.decodedSrc = memo.src;
      carouselStage.classList.remove("is-backdrop-loading");
      clearCarouselBlurPlaceholder();
      signalAppLoader("hero");
      carouselPictureShown();
    };
    // Keep the sharp layer completely hidden until the browser has decoded it.
    // This prevents the low-detail progressive pass from becoming a visible
    // loading state on a cold cache.
    if (typeof carouselBackdropImage.decode === "function") {
      carouselBackdropImage.decode().then(reveal).catch(reveal);
    } else {
      reveal();
    }
  }, { once: true });
  carouselStage.classList.add("is-backdrop-loading");
  delete carouselBackdropImage.dataset.decodedSrc;
  carouselBackdropImage.src = memo.src;
  showCarouselBlurPlaceholder(memo.art, memo.src);
  carouselBackdropImage.classList.add("has-banner");
  carouselBackdropImage.classList.toggle("is-portrait-art", Boolean(memo.portrait));
  heroMemoActive = true;
  // Which show this picture belongs to. Without it the restored image sat next to
  // whatever title the first render produced - one anime's art over another
  // anime's name - and the lineup had no way to re-select the same show, so the
  // hero visibly changed anime a few seconds after load.
  _carouselMemoId = memo.id ? String(memo.id) : "";
  if (memo.title) {
    const titleEl = document.querySelector("#carouselTitle");
    if (titleEl) {
      titleEl.textContent = memo.title;
      sizeTitle(titleEl, String(memo.title));
    }
  }
})();
// The splash used to come down almost as soon as it went up: loadAnimeSources()
// called hideAppLoader() as its very FIRST statement, before any catalogue had
// loaded, with a flat 850ms timer behind it as a backstop. On home that handed
// the viewer an empty hero surface and a loading rail instead.
//
// Now it waits until the page has something to show - on home, the hero (its
// blurred preview is enough, so the sharpening happens in view); on any other
// route, the first catalogue install. A floor stops it flashing on a warm cache,
// and a hard ceiling means a slow network can never trap anyone behind it.
function hideAppLoader() {
  if (_appLoaderHidden || !appLoader) return;
  _appLoaderHidden = true;
  performance.mark?.("zenkai:open");
  // The TV app keeps its own logo over the page until now.
  if (typeof onTv === "function" && onTv()) openTvScreen();
  if (_appLoaderTimer) { window.clearTimeout(_appLoaderTimer); _appLoaderTimer = 0; }
  appLoader.classList.add("is-hidden");
  window.setTimeout(() => appLoader.remove(), 480);
}

// Only the bare home page has a hero worth waiting for. A deep link such as
// /anime/<slug> is classified "home" by the boot script too, but it opens the
// detail view instead - waiting for a carousel there would sit out the ceiling.
function appLoaderWantsHero() {
  const route = document.body?.dataset?.route || "home";
  const pathname = String(location.pathname || "/").replace(/\/+$/, "") || "/";
  // ".../index.html" is home too: the Android app's asset fallback loads that path.
  return route === "home" && (pathname === "/" || /\/index\.html$/i.test(pathname));
}

function maybeHideAppLoader() {
  if (_appLoaderHidden) return;
  const elapsed = typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : APP_LOADER_MAX_MS;
  // A TV opens with its first row in place as well, as the app of a set does (js/tv.js).
  const wanted = !appLoaderWantsHero() ? ["catalog"] : typeof onTv === "function" && onTv() ? ["hero", "shelf"] : ["hero"];
  const ready = wanted.every((name) => _appLoaderSignals.has(name));
  if (elapsed >= APP_LOADER_MAX_MS || (ready && elapsed >= APP_LOADER_MIN_MS)) {
    hideAppLoader();
    return;
  }
  // Re-check at the next boundary: the floor if already ready, otherwise the
  // ceiling. A signal that arrives sooner re-checks for itself.
  const next = (ready ? APP_LOADER_MIN_MS : APP_LOADER_MAX_MS) - elapsed;
  if (_appLoaderTimer) window.clearTimeout(_appLoaderTimer);
  _appLoaderTimer = window.setTimeout(() => {
    _appLoaderTimer = 0;
    maybeHideAppLoader();
  }, Math.max(16, next));
}

function signalAppLoader(name) {
  if (_appLoaderHidden) return;
  _appLoaderSignals.add(name);
  maybeHideAppLoader();
}

function setWatchDetailLoading(loading, openToken = state.activeOpenToken) {
  if (!overlay) return;
  if (!loading && openToken && state.activeOpenToken !== openToken) return;
  const active = Boolean(loading);
  overlay.classList.toggle("is-hydrating-details", active);
  overlay.setAttribute("aria-busy", active ? "true" : "false");
  if (watchDetailProgress) watchDetailProgress.hidden = !active;
}

function watchDetailsReady(show, seasons = []) {
  if (!show) return false;
  const hasMetadata = Boolean(
    String(show.description || "").trim()
    && (show.year || show.format || show.score || show.status || show.genres?.length || show.genre)
  );
  const hasEpisodes = (Array.isArray(seasons) ? seasons : []).some((season) => season?.episodes?.length);
  return hasMetadata && hasEpisodes;
}

function applySidebarState() {
  document.body.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
  if (sidebarToggle) {
    sidebarToggle.setAttribute("aria-pressed", String(state.sidebarCollapsed));
    sidebarToggle.setAttribute("aria-label", pageWord(state.sidebarCollapsed ? "Show sidebar labels" : "Hide sidebar labels"));
    // The chevron is a static inline SVG in index.html and CSS rotates the span on
    // collapse, so there is nothing to sync here. This used to force the span's
    // textContent back to the "‹" glyph on every call, which silently deleted the
    // SVG on first render - the markup was correct and the button still showed the
    // old off-centre glyph.
  }
}

function applyUiPreferences() {
  // One dark design for everyone: no setting chooses another, so a "light" kept from an
  // old version would only leave that person with a page they cannot change back.
  document.body.dataset.theme = "dark";
  document.body.classList.toggle("reduce-motion", !state.uiPreferences.motion);
  document.body.classList.toggle("soft-focus", !state.uiPreferences.focusGlow);
  document.body.classList.toggle("hero-paused", !state.uiPreferences.autoplayHero);
}

function saveUiPreferences(next = {}) {
  state.uiPreferences = { ...state.uiPreferences, ...next };
  localStorage.setItem(APP_UI_PREFS_KEY, JSON.stringify(state.uiPreferences));
  applyUiPreferences();
}

let _sidebarToggleTimer = null;
function toggleSidebar() {
  state.sidebarCollapsed = !state.sidebarCollapsed;
  localStorage.setItem("animetv-sidebar-collapsed", String(state.sidebarCollapsed));
  // Fire a transient class so the logo can play a one-shot reaction that's
  // synced with the sidebar slide (see .is-toggling rules in styles.css).
  // Remove ALL transient classes first — otherwise rapid/alternating clicks
  // leave both is-collapsing AND is-expanding on the body at once, which runs
  // conflicting animations and makes the toggle look broken after a few uses.
  document.body.classList.remove("is-toggling", "is-collapsing", "is-expanding");
  requestAnimationFrame(() => {
    document.body.classList.add("is-toggling", state.sidebarCollapsed ? "is-collapsing" : "is-expanding");
  });
  clearTimeout(_sidebarToggleTimer);
  _sidebarToggleTimer = window.setTimeout(() => {
    document.body.classList.remove("is-toggling", "is-collapsing", "is-expanding");
  }, 640);
  applySidebarState();
  refreshFocusables();
}

function t(key) {
  return TRANSLATIONS[state.appLanguage]?.[key] || TRANSLATIONS.en[key] || key;
}

function updateFilterButtons() {
  const isAdult = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const filters = isAdult
    ? [
        { id: "all", label: t("all") },
        { id: "yuri", label: "Yuri" },
        { id: "milf", label: "Milf" },
        { id: "netorare", label: "Netorare" },
        { id: "harem", label: "Harem" }
      ]
    : [
        { id: "all", label: t("all") },
        { id: "action", label: t("action") },
        { id: "comedy", label: t("comedy") },
        { id: "fantasy", label: t("fantasy") },
        { id: "romance", label: t("romance") }
      ];

  document.querySelectorAll(".filters").forEach((group) => {
    const buttons = group.querySelectorAll("button");
    buttons.forEach((btn, index) => {
      const f = filters[index];
      if (f && btn) {
        if (btn.dataset.filter !== f.id) btn.dataset.filter = f.id;
        if (btn.textContent !== f.label) btn.textContent = f.label;
        btn.classList.toggle("is-selected", state.filter === f.id);
      }
    });
  });
}

function applyAppLanguage() {
  if (document.documentElement.lang !== state.appLanguage) document.documentElement.lang = state.appLanguage;
  // Scoped to .main-nav on purpose. These used to be bare [data-route="..."]
  // selectors, and <body> also carries data-route - so querySelector returned the
  // BODY (it comes first in document order) and wrote the label into the body's
  // last child, leaving a stray " Home" text node floating at the bottom of the
  // page. The :not(.brand) guard shows this was known about; it just missed body.
  const navLabel = (route, key) => {
    const link = document.querySelector(`.main-nav [data-route="${route}"]`);
    const label = ` ${t(key)}`;
    if (link?.lastChild && link.lastChild.textContent !== label) link.lastChild.textContent = label;
  };
  navLabel("home", "navHome");
  navLabel("library", "navSearch");
  navLabel("schedule", "navSchedule");
  navLabel("releases", "navReleases");
  navLabel("favorites", "navFavorites");
  navLabel("settings", "navSettings");
  if (typeof translateLibraryFilters === "function") translateLibraryFilters();
  if (typeof translatePage === "function") translatePage();
  document.querySelectorAll("#randomButton, #randomToggle").forEach((button) => {
    button.dataset.tip = state.appLanguage === "es" ? "Anime al azar" : "Random anime";
    button.setAttribute("aria-label", button.dataset.tip);
  });
  setText(".carousel-info .eyebrow", "featuredNow");
  if (!carouselTitle.textContent || /loading|cargando/i.test(carouselTitle.textContent)) carouselTitle.textContent = t("loadingAnime");
  if (!carouselText.textContent || /fetching|buscando/i.test(carouselText.textContent)) carouselText.textContent = t("fetchingAnime");
  if (!carouselMeta.textContent || /loading|cargando/i.test(carouselMeta.textContent)) carouselMeta.textContent = t("loading");
  carouselOpen.querySelector("span:last-child").textContent = t("play");
  if (!document.getElementById("latest")?.classList.contains("adult-shelf")) {
    setText("#latest .section-heading h2", "latestEpisodes");
  }
  setText("#continueWatching .section-heading h2", "continueWatching");
  setText("#continueWatchingAdult .section-heading h2", "continueWatching");
  setText("#clearContinueBtn", "clear");
  setText("#clearContinueBtnAdult", "clear");
  if (!state.search) setText("#library .section-heading h2", "animeLibrary");
  setText("#schedule .schedule-page-heading h1", "weeklySchedule");
  setText("#anipubSummary", "anipubSummary");
  setText("#favorites .section-heading h2", "favorites");
  if (!state.search) setText("#libraryIntro", "libraryIntro");
  setText("#scheduleIntro", "scheduleIntro");
  setText("#favoritesIntro", "favoritesIntro");
  setText("#emptyFavoritesText", "emptyFavorites");
  setText("#emptyFavoritesTitle", "emptyFavoritesTitle");
  setText("#emptyFavoritesBrowse", "browseAnime");
  setText("#carouselDetails", "details");
  setText("#sources .section-heading h2", "sourcesAddons");
  setText("#settings .section-heading h2", "settingsTitle");
  setText("#settingsSummary", "settingsSummary");
  setPlaceholder(searchInput, "searchShort");
  setPlaceholder(searchInputTop, "searchLong");
  setPlaceholder(searchInputLibrary, "searchAnime");
  setPlaceholder(searchInputAniPub, "searchAniPub");
  updateFilterButtons();
  if (typeof syncPlayLabel === "function") syncPlayLabel(); else if (fakePlay) fakePlay.textContent = t("play");
  if (castButton) castButton.textContent = t("cast");
  setFavoriteButtonState(Boolean(state.activeShow && isFavoriteShow(state.activeShow)));
  if (typeof syncSeenButton === "function") syncSeenButton();
  if (state.activeShow && overlay && !overlay.hidden) renderWatchDescription(state.activeShow);
  updateInstallRecommendationCopy();
  document.querySelector("#videoFrame [data-i18n-placeholder]")?.removeAttribute("data-i18n-placeholder");
}

function pageWord(text) {
  return state.appLanguage === "es" && PAGE_WORDS_ES[text] || text;
}

// The page is written in English. What it says in its own HTML is looked up once, and put
// in the language of the viewer whenever that changes.
let _pageWords = null;
function translatePage() {
  if (!_pageWords) {
    if (state.appLanguage !== "es") return;
    _pageWords = [];
    document.querySelectorAll("[aria-label], [title]").forEach((node) => ["aria-label", "title"].forEach((name) => {
      const word = node.getAttribute(name);
      if (word && PAGE_WORDS_ES[word]) _pageWords.push({ node, name, word, now: word });
    }));
    document.querySelectorAll(".sr-only, .releases-kicker, .page-intro, footer *, .app-loader *, #libraryAutoLoader *").forEach((node) => {
      const word = node.childElementCount ? "" : node.textContent.trim().replace(/\s+/g, " ");
      if (word && PAGE_WORDS_ES[word]) _pageWords.push({ node, name: "", word, now: word });
    });
  }
  _pageWords.forEach((entry) => {
    const { node, name } = entry;
    // Changed meanwhile by something that speaks both languages already.
    if ((name ? node.getAttribute(name) : node.textContent.trim().replace(/\s+/g, " ")) !== entry.now) return;
    entry.now = pageWord(entry.word);
    if (name) node.setAttribute(name, entry.now); else node.textContent = entry.now;
  });
}

function setText(selector, key) {
  const node = document.querySelector(selector);
  const label = t(key);
  if (node && node.textContent !== label) node.textContent = label;
}

function setPlaceholder(input, key) {
  if (input && input.placeholder !== t(key)) input.placeholder = t(key);
}

function resetCatalogModeControls() {
  cancelLibraryAutoLoad();
  state.filter = "all";
  state.search = "";
  resetLibraryFilters();
  resetFilterPanels();
  clearTimeout(_liveSearchTimer);
  state.libraryVisibleLimit = LIBRARY_INITIAL_RENDER_LIMIT;
  state.libraryQuerySig = "";
  state.carouselIndex = 0;
  [searchInput, searchInputTop, searchInputLibrary, searchInputAniPub].forEach((el) => {
    if (el) el.value = "";
  });
  document.querySelectorAll(".search-box .search-clear").forEach((button) => { button.hidden = true; });
  if (typeof _carouselStableIds !== "undefined") _carouselStableIds = [];
  if (typeof _carouselPaintedId !== "undefined") _carouselPaintedId = null;
  if (typeof _carouselPaintedShow !== "undefined") _carouselPaintedShow = null;
  if (typeof _carouselMemoId !== "undefined") _carouselMemoId = "";
  if (typeof _carouselDotsHtml !== "undefined") _carouselDotsHtml = null;
  if (typeof _carouselIndicatorImagesReady !== "undefined") _carouselIndicatorImagesReady = false;
  if (typeof _carouselIndicatorHydrationQueued !== "undefined") _carouselIndicatorHydrationQueued = false;
  if (typeof _carouselIndicatorHydrationGeneration !== "undefined") _carouselIndicatorHydrationGeneration += 1;
  if (carouselIndicators) {
    carouselIndicators.hidden = true;
    carouselIndicators.setAttribute("aria-busy", "true");
    carouselIndicators.innerHTML = "";
  }
}

// A catalogue upgrade must not yank the hero back to slide 1. Once a hero has been
// painted the viewer may have advanced, or clicked a thumbnail - resetting the index
// under them made the carousel jump to a different anime a second or two after they
// picked one. Only a carousel that has never painted starts from the beginning.
function resetCarouselIndexForFreshCatalog() {
  if (_carouselPaintedId) return;
  state.carouselIndex = 0;
}

// `tier` says how complete this catalogue is. The bootstrap payload is ~54 titles
// and the full one ~1100, and the carousel pool is "recently aired that has
// artwork" - in a 54-title catalogue that bar is met by titles from 1995, so the
// bootstrap hero is both wrong and guaranteed to be replaced seconds later.
// Every catalogue install rebuilds the show objects through mergeShows, and a
// new object has none of the airing data the last enrichment attached. Home
// installs the catalogue two or three times (bootstrap -> cached -> full), so
// the day and time applied at 7s were being thrown away by the next install:
// measured on production, 0 of 996 rows kept a day even though state.shows
// carried lastEpisodeAt on 76 of them, and calling the enrichment by hand
// immediately produced 74 days and 74 airing instants.
//
// Debounced, because three installs in a row must not mean three fetches.
let _airingEnrichTimer = 0;
// The catalogue is installed and merged in several asynchronous passes. Keep
// the Schedule memo tied to those passes so an early empty result can never be
// reused after airing fields arrive or a later source rebuilds the show rows.
let _scheduleDataRevision = 0;
let _scheduleMemo = { key: "", at: 0, value: null };

function invalidateScheduleData() {
  _scheduleDataRevision += 1;
  _scheduleMemo = { key: "", at: 0, value: null };
}

function scheduleAiringEnrichment(delay = 1200) {
  if (typeof window === "undefined") return;
  if (_airingEnrichTimer) window.clearTimeout(_airingEnrichTimer);
  _airingEnrichTimer = window.setTimeout(() => {
    _airingEnrichTimer = 0;
    enrichCatalogAiringData();
  }, delay);
}

// A provider page can carry several split cours. Its slug identifies where the
// video comes from, not which AniList/MAL season the UI is showing. Never let a
// shared playback slug collapse two canonical season identities during a late
// bootstrap -> full-catalog replacement.
function catalogShowsShareIdentity(left, right) {
  if (!left || !right) return false;
  if (left.id && right.id && String(left.id) === String(right.id)) return true;

  const leftAni = left.anilistId ? String(left.anilistId) : "";
  const rightAni = right.anilistId ? String(right.anilistId) : "";
  if (leftAni && rightAni) return leftAni === rightAni;

  const leftMal = left.malId ? String(left.malId) : "";
  const rightMal = right.malId ? String(right.malId) : "";
  if (leftMal && rightMal) return leftMal === rightMal;

  const leftSlug = String(left.animeAv1Slug || "");
  const rightSlug = String(right.animeAv1Slug || "");
  return Boolean(leftSlug && rightSlug && leftSlug === rightSlug);
}

// Merging and indexing thousands of titles in one go froze weaker devices, so the
// next list is made ready on the side, one step at a time. Only the home rows need
// the index.
async function prepareRegularCatalog(items) {
  await yieldToViewer();
  const shows = await mergeShowsInSteps(items);
  await yieldToViewer();
  if (state.route === "home") {
    buildCatalogKeyIndex(shows);
    await prepareDiscoverRails(shows);
  }
  await yieldToViewer();
  return shows;
}

function replaceRegularCatalog(items = [], tier = "full", prepared = null) {
  const adultItems = state.shows.filter((item) =>
    typeof AdultMode !== "undefined" && AdultMode.isAdultContent(item)
  );
  state.catalogTier = tier;
  if (prepared && !adultItems.length) state.shows = prepared;
  else state.shows = mergeShows([...items, ...adultItems], Infinity);
  invalidateScheduleData();
  // The lightweight latest feed refreshes every five minutes, while the full
  // catalog can still be yesterday's build. Re-apply those exact provider
  // observations after every catalog replacement so a newly posted card opens
  // a title object that already contains the same episode.
  reconcileAnimeAv1LatestInventory(state.av1Latest, state.shows);
  // mergeShows returns NEW objects. Leaving state.activeShow pointing at the old
  // one splits an open show in two: enrichment lands on whichever copy it was
  // handed, so the watch page and the card grid disagree - one has the TMDB
  // backdrop, the other still has the scraped cover - and a later render can swap
  // the good art back out. Measured on "Kaguya-sama: Love is War -Ultra Romantic-":
  // activeShow had tmdbBackdrop, its catalogue twin did not.
  // Deep links hit this every time, because the catalogue is replaced two or three
  // times (bootstrap -> cached -> full) while the show is already open.
  let open = state.activeShow;
  const routeInfo = state.currentRouteInfo || {};
  const routeAnimeId = routeInfo.params?.animeId || "";
  if (open && routeAnimeId && ["anime", "anime-seasons", "anime-season", "anime-episode", "watch"].includes(routeInfo.name)) {
    const routed = findShowBySlugOrId(routeAnimeId);
    const sameIdentity = routed && catalogShowsShareIdentity(routed, open);
    if (routed && !sameIdentity) {
      // A lightweight cached row can satisfy a sequel slug through an alternate
      // title before the full relation graph arrives. Once the full catalog is
      // installed, rebind the still-open clean URL to its exact relation identity.
      state.activeShow = routed;
      open = routed;
      const target = { ...(routeInfo.target || {}), skipHistory: true };
      window.requestAnimationFrame(() => {
        if (state.currentRouteInfo?.params?.animeId !== routeAnimeId || state.activeShow !== routed) return;
        updateRouteMeta(state.currentRouteInfo, routed, target);
        openShow(routed.id, target);
      });
    }
  }
  if (open) {
    const twin = state.shows.find((s) => catalogShowsShareIdentity(s, open));
    if (twin && twin !== open) {
      // Keep the fresh catalogue values, carry over anything only the open copy
      // has resolved (tmdbBackdrop, episodes, franchise, ...).
      Object.keys(open).forEach((k) => {
        const v = twin[k];
        if (v === undefined || v === null || v === "") twin[k] = open[k];
      });
      // Keep one live object. The detail hydrator closes over `open`; swapping in
      // `twin` left that async work able to render the stale object again because
      // both rows share the same id. Mutating the live object gives the catalog,
      // the overlay, and every in-flight hydrator the same canonical metadata.
      Object.assign(open, twin);
      const readyIndex = _catalogKeyIndexShows === state.shows ? _catalogKeyIndex : null;
      state.shows = state.shows.map((show) => show === twin ? open : show);
      if (readyIndex) {
        // Its row is another object now, and brings the names only it had.
        for (const [key, row] of readyIndex) if (row === twin) readyIndex.set(key, open);
        indexCatalogKeys(readyIndex, open);
        _catalogKeyIndexShows = state.shows;
      }
      state.activeShow = open;
      // Deep links can open from the lightweight bootstrap/Latest row before the
      // full catalog arrives. The replacement above then gains the baked season
      // chain, but render() does not rebuild an already-open detail panel. Refresh
      // that panel with the canonical route target so reload/direct URLs do not
      // remain stuck on the sole latest-feed episode.
      const routedTarget = routeInfo.target || {};
      const routedEpisodeNumber = routedTarget.episodeNumber == null
        ? null
        : parseEpisodeNumber(routedTarget.episodeNumber);
      const restorePlayingRoute = Boolean(
        state.playIntent
        && routedTarget.playIntent
        && routedEpisodeNumber !== null
      );
      if ((!state.playIntent || restorePlayingRoute) && typeof window !== "undefined") {
        const selected = state.activeEpisode;
        const episodeNumber = selected
          ? getCanonicalEpisodeNumber(selected.episode, selected.episodeIndex + 1)
          : null;
        window.requestAnimationFrame(() => {
          if (state.activeShow !== open || overlay?.hidden) return;
          ensureFranchiseShowsInCatalog(open);

          if (restorePlayingRoute) {
            const currentRoute = state.currentRouteInfo || {};
            const currentTarget = currentRoute.target || {};
            if (
              currentRoute.params?.animeId !== routeAnimeId
              || parseEpisodeNumber(currentTarget.episodeNumber) !== routedEpisodeNumber
            ) return;

            if (!state.playIntent) return;
            const current = state.activeEpisode;
            if (selectedEpisodeMatchesTarget(open, current, currentTarget)) {
              // The current episode owns its in-flight media checks. A catalog
              // placeholder for the same episode has none of that state.
              applyOpenTarget(open, currentTarget, null, current);
              renderEpisodeList(open);
              syncWatchHeading(open, state.activeEpisode?.season || null);
              refreshFocusables();
              return;
            }
            if (state.activeEpisode !== selected || !applyOpenTarget(open, currentTarget)) return;
            const restored = state.activeEpisode;
            if (selectedEpisodeMatchesTarget(open, restored, currentTarget)) {
              selectEpisodeByPosition(restored.seasonIndex, restored.episodeIndex, true);
            }
            return;
          }

          if (state.playIntent) return;
          if (selected && episodeNumber !== null) {
            const identity = selectedSeasonIdentity(open, selected);
            applyOpenTarget(open, {
              seasonNumber: identity.seasonNumber,
              seasonPart: identity.seasonPart,
              episodeNumber
            });
          }
          renderEpisodeList(open);
          syncWatchHeading(open, state.activeEpisode?.season || null);
          refreshFocusables();
        });
      }
    }
  }
  // Re-apply the airing data this install just discarded.
  scheduleAiringEnrichment();
  // Routes without a hero only need a catalogue before the splash can go.
  signalAppLoader("catalog");
  return state.shows;
}

function regularCatalogSnapshot() {
  return state.shows.filter((item) =>
    typeof AdultMode === "undefined" || !AdultMode.isAdultContent(item)
  );
}

async function fetchHomepageBootstrapCatalog() {
  if (location.protocol === "file:") return [];
  // This is a static CDN file, not a Function route. Revalidate its ETag so a
  // newly deployed release list cannot remain pinned behind the browser's old
  // unversioned response; unchanged snapshots still complete as a cheap 304.
  const response = await fetchWithTimeout(HOMEPAGE_BOOTSTRAP_ENDPOINT, { cache: "no-cache" }, 2500);
  if (!response.ok) throw new Error("Homepage bootstrap unavailable");
  const payload = await response.json();
  const rawItems = Array.isArray(payload)
    ? payload
    : payload.items || payload.results || payload.anime || payload.catalog || payload.data || [];
  const source = { id: "homepage-bootstrap", name: payload.source || "ZenkaiTV Bootstrap" };
  const normalized = rawItems.map((item, index) => normalizeExternalShow(item, source, index)).filter(Boolean);
  state.bootstrapReleases = normalized;
  return normalized;
}

let _latestLoadTimer = 0;
const DISCOVERY_RELEASE_REFRESH_MS = 15 * 60 * 1000;
let _discoveryReleaseTimer = 0;
let _discoveryReleaseAttemptAt = 0;

function discoveryReleaseRefreshAllowed() {
  return document.visibilityState !== "hidden"
    && (state.route === "home" || state.route === "schedule")
    && overlay.hidden
    && !(typeof AdultMode !== "undefined" && AdultMode.isEnabled());
}

function scheduleDiscoveryReleaseRefresh() {
  window.clearTimeout(_discoveryReleaseTimer);
  _discoveryReleaseTimer = 0;
  if (!discoveryReleaseRefreshAllowed()) return;
  // From its own last turn: the episode list is also asked for on its own, more often.
  _discoveryReleaseAttemptAt ||= Number(state.av1LatestAt || 0);
  const lastCheck = _discoveryReleaseAttemptAt;
  const delay = Math.max(1000, DISCOVERY_RELEASE_REFRESH_MS - (Date.now() - lastCheck));
  _discoveryReleaseTimer = window.setTimeout(refreshDiscoveryReleases, delay);
}

async function refreshDiscoveryReleases() {
  _discoveryReleaseTimer = 0;
  if (!discoveryReleaseRefreshAllowed()) {
    // An overlay may close without changing routes. Keep a quiet timer so
    // discovery resumes, but never refresh metadata while video is playing.
    if (document.visibilityState !== "hidden" && (state.route === "home" || state.route === "schedule")) {
      _discoveryReleaseTimer = window.setTimeout(refreshDiscoveryReleases, DISCOVERY_RELEASE_REFRESH_MS);
    }
    return;
  }
  _discoveryReleaseAttemptAt = Date.now();
  try {
    await loadAnimeAv1Latest();
    if (discoveryReleaseRefreshAllowed()) await enrichCatalogAiringData();
    // Re-evaluate date-sensitive eligibility even when the feed is unchanged.
    if (discoveryReleaseRefreshAllowed()) {
      invalidateScheduleData();
      if (state.route === "schedule") renderSchedule();
      else renderCarousel();
    }
  } catch (error) {
    console.warn("Discovery refresh kept the previous release data:", error);
  } finally {
    scheduleDiscoveryReleaseRefresh();
  }
}

function scheduleAnimeAv1LatestLoad(delayMs = 0) {
  if (_latestLoadTimer || state.av1LatestLoading) return;
  // The tiny latest feed determines the hero. Waiting for the full page `load`
  // event put it behind every poster request, then held the carousel empty.
  _latestLoadTimer = window.setTimeout(() => {
    _latestLoadTimer = 0;
    void loadAnimeAv1Latest();
  }, delayMs);
}

async function applyServerCatalog(serverCatalog = [], label = "ZenkaiTV API") {
  if (!serverCatalog.length) return false;
  const adult = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const prepared = adult ? null : await prepareRegularCatalog(serverCatalog);
  // No step from here to renderNow(), and not render(), which may wait 80 ms: the
  // cards on screen carry the old list's ids, and a click would find nothing to open.
  const upgradesProvisionalArtwork = ["none", "bootstrap", "cache"].includes(state.catalogTier);
  replaceRegularCatalog(serverCatalog, "full", prepared);
  // A latest-feed-only row can share the same id as the newly installed full
  // catalog row. Force that one slide to repaint so its baked TMDB backdrop is
  // not stranded behind the id-only render guard.
  if (upgradesProvisionalArtwork) _carouselPaintedId = null;
  state.isLoadingCatalog = false;
  resetCarouselIndexForFreshCatalog();
  state.apiStatus.metadata = "Online";
  state.apiStatus.direct = "Standby";
  // Not copied to localStorage: at ~21 MB it never fitted the 5 MB quota, so
  // every load serialized it only to fail. The browser's HTTP cache keeps the
  // response, and its ETag makes an unchanged catalog a 304.
  setSourceStatus(catalogStatusLabel(label, state.shows));
  if (adult) await renderCatalogInSteps();
  else renderNow();
  scheduleVisibleMetadataWarm();
  scheduleHomeRailExpansion();
  return true;
}

// Draws new details of the titles already listed. Their ids stay the same, so a
// click between the steps still finds its title.
async function renderCatalogInSteps() {
  await yieldToViewer();
  const adult = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  if (state.route === "home" && !adult) buildCatalogKeyIndex();
  await yieldToViewer();
  render();
}

function scheduleDeferredServerCatalogRefresh(delayMs = 1500) {
  let started = false;
  const events = ["pointerdown", "keydown", "wheel", "touchstart"];
  const cleanup = () => events.forEach((event) => window.removeEventListener(event, startRefresh, true));
  const refresh = async () => {
    const serverCatalog = await timedRequest("ZenkaiTV metadata API", () => fetchLocalMetadataCatalog("low")).catch(() => []);
    if (await applyServerCatalog(serverCatalog)) return;
    // The full catalog is the final artwork authority. If it is unreachable,
    // release the cached/provider fallback instead of leaving the hero waiting
    // forever; this happens only after the bounded catalog request has failed.
    if (["none", "bootstrap", "cache"].includes(state.catalogTier)) {
      state.catalogTier = "fallback";
      _carouselPaintedId = null;
      if (state.route === "home") renderCarousel();
    }
  };
  function startRefresh() {
    if (started) return;
    started = true;
    cleanup();
    if ("requestIdleCallback" in window) window.requestIdleCallback(refresh, { timeout: 5000 });
    else refresh();
  }
  events.forEach((event) => window.addEventListener(event, startRefresh, { capture: true, once: true, passive: true }));
  // Auto-load the FULL catalog (217 titles vs the 54-title bootstrap) shortly
  // AFTER first paint — not the old 45s wait — so every title is available within
  // a couple seconds even if the user never interacts. The fetch + 217-item merge
  // still runs inside requestIdleCallback (startRefresh), and the slow catalog
  // network latency naturally lands the re-render after the paint window, so
  // FCP/LCP/SI stay protected.
  // On a server that has just woken up, preparing the catalog holds back every
  // other answer, the banner's first picture included. That picture goes first,
  // for five seconds at most.
  const startAfterFirstPicture = (deadline) => {
    if (started) return;
    if (state.route === "home" && overlay.hidden && carouselPicturePending() && performance.now() < deadline) {
      window.setTimeout(() => startAfterFirstPicture(deadline), 250);
    } else startRefresh();
  };
  const autoStart = () => window.setTimeout(() => startAfterFirstPicture(performance.now() + 5000), delayMs);
  if (document.readyState === "complete") autoStart();
  else window.addEventListener("load", autoStart, { once: true });
}

async function loadAnimeSources() {
  setSourceStatus("Loading ZenkaiTV metadata API...");
  render();
  // Arm the splash rather than drop it: it comes down once there is content.
  maybeHideAppLoader();

  const isDirectDetailRoute = /^\/(?:anime|watch)\//.test(location.pathname);
  const preferBootstrap = state.route === "home" && !isDirectDetailRoute;
  const installCachedCatalog = () => {
    const cachedCatalog = readResponseCache("main-catalog", CATALOG_CACHE_TTL);
    if (!cachedCatalog?.length) return false;
    replaceRegularCatalog(cachedCatalog, "cache");
    state.isLoadingCatalog = false;
    resetCarouselIndexForFreshCatalog();
    setSourceStatus(catalogStatusLabel("Cached ZenkaiTV catalog", cachedCatalog));
    render();
    scheduleVisibleMetadataWarm();
    return true;
  };
  let hasInitialCatalog = !preferBootstrap && installCachedCatalog();

  // A direct route can paint instantly from a previously cached full catalog,
  // but that cache may predate newly curated static artwork. Overlay the small
  // CDN-served homepage snapshot in parallel while the authoritative catalog
  // refresh continues. This upgrades recent titles without clearing user data
  // or spending another Vercel Function invocation.
  if (hasInitialCatalog && isDirectDetailRoute) {
    void fetchHomepageBootstrapCatalog().then((bootstrapUpgrade) => {
      if (!bootstrapUpgrade.length || state.catalogTier !== "cache") return;
      replaceRegularCatalog(mergeShows([...regularCatalogSnapshot(), ...bootstrapUpgrade]), "cache");
      render();
    }).catch(() => {});
  }

  if (!hasInitialCatalog) {
    const bootstrapCatalog = await fetchHomepageBootstrapCatalog().catch(() => []);
    if (bootstrapCatalog.length) {
      replaceRegularCatalog(bootstrapCatalog, "bootstrap");
      state.isLoadingCatalog = false;
      resetCarouselIndexForFreshCatalog();
      setSourceStatus(catalogStatusLabel("ZenkaiTV bootstrap", bootstrapCatalog));
      render();
      hasInitialCatalog = true;
      scheduleVisibleMetadataWarm();
    }
  }

  if (!hasInitialCatalog && preferBootstrap) hasInitialCatalog = installCachedCatalog();

  if (hasInitialCatalog && state.route === "home" && !isDirectDetailRoute) {
    state.apiStatus.metadata = "Deferred";
    setSourceStatus("Using fast ZenkaiTV homepage catalog");
    scheduleDeferredServerCatalogRefresh();
    scheduleHomeRailExpansion();
    scheduleAnimeAv1LatestLoad();
    return;
  }

  const serverCatalog = await timedRequest("ZenkaiTV metadata API", () => fetchLocalMetadataCatalog(hasInitialCatalog ? "low" : "auto")).catch(() => []);
  if (await applyServerCatalog(serverCatalog)) return;

  state.apiStatus.metadata = "Unavailable";
  state.apiStatus.direct = hasInitialCatalog ? "Deferred" : "Loading";
  setSourceStatus(hasInitialCatalog ? "Using cached ZenkaiTV catalog" : "Loading AniList and Jikan directly...");

  const cachedDirect = readResponseCache("direct-catalog", CATALOG_CACHE_TTL);
  if (!state.shows.length && cachedDirect?.length) {
    replaceRegularCatalog(cachedDirect);
    state.isLoadingCatalog = false;
    resetCarouselIndexForFreshCatalog();
    setSourceStatus(catalogStatusLabel("Cached AniList + Jikan", cachedDirect));
    render();
    hasInitialCatalog = true;
  }

  if (hasInitialCatalog) {
    render();
    window.setTimeout(() => loadDirectCatalogFallback(), 14000);
    scheduleHomeRailExpansion();
    scheduleAnimeAv1LatestLoad();
    return;
  }

  await loadDirectCatalogFallback();
  scheduleHomeRailExpansion();
  scheduleAnimeAv1LatestLoad();
}

function scheduleLazyAddonCatalogLoad(delayMs = 6000) {
  const run = () => {
    if ("requestIdleCallback" in window) {
      window.requestIdleCallback(() => loadLazyAddonCatalogs(), { timeout: 4000 });
    } else {
      window.setTimeout(() => loadLazyAddonCatalogs(), 300);
    }
  };
  window.setTimeout(run, delayMs);
}

async function loadLazyAddonCatalogs() {
  const anipub = state.localSources.find((s) => s.id === "anipub-catalog" && s.enabled);
  if (!anipub) return;
  try {
    const catalog = await fetchExternalCatalogData(anipub);
    if (catalog?.items?.length) {
      const baseShows = [...state.shows];
      state.shows = mergeShows([...baseShows, ...catalog.items]);
      invalidateScheduleData();
      setSourceStatus(catalogStatusLabel("AniList + Jikan + Sources", state.shows));
      enrichCatalogAiringData();
      render();
    }
  } catch (error) {
    console.warn("Lazy loading of AniPub catalog failed:", error);
  }
}

async function loadDirectCatalogFallback() {
  if (state.apiStatus.direct === "Online") return;
  state.apiStatus.direct = "Loading";
  // No AniList here. fetchAniListTrending() POSTs to graphql.anilist.co, which
  // a browser can never read - AniList sends no Access-Control-Allow-Origin - so
  // it contributed six guaranteed CORS failures per page load and zero rows.
  // Proxying it would not help either: this path only runs when /api/catalog is
  // already unreachable, and that is our own server. Jikan does send CORS
  // headers, so the three lookups below are the ones that actually work.
  const [jikanTop, jikanSeason, jikanPopular] = await Promise.allSettled([
    timedRequest("Jikan Airing", () => fetchJikanPages(JIKAN_TOP_ENDPOINT, "Jikan Airing", 3)),
    timedRequest("Jikan Season", () => fetchJikanPages(JIKAN_SEASON_ENDPOINT, "Jikan Season", 3)),
    timedRequest("Jikan Popular", () => fetchJikanPages(JIKAN_POPULAR_ENDPOINT, "Jikan Popular", 3))
  ]);

  const loaded = [
    ...(jikanTop.status === "fulfilled" ? jikanTop.value : []),
    ...(jikanSeason.status === "fulfilled" ? jikanSeason.value : []),
    ...(jikanPopular.status === "fulfilled" ? jikanPopular.value : [])
  ];

  const merged = mergeShows(loaded);
  if (merged.length) {
    replaceRegularCatalog(merged);
    state.isLoadingCatalog = false;
    resetCarouselIndexForFreshCatalog();
    state.apiStatus.direct = "Online";
    writeResponseCache("direct-catalog", merged);
    writeResponseCache("main-catalog", merged);
    setSourceStatus(catalogStatusLabel("Jikan", merged));
    scheduleVisibleMetadataWarm();
  } else {
    state.apiStatus.direct = "Offline";
    if (!state.shows.length) replaceRegularCatalog(fallbackShows);
    state.isLoadingCatalog = false;
    setSourceStatus("Offline catalog");
  }

  render();
  // Always patch in authoritative airing data (latest-aired episode, ids) from
  // the server catalog — regardless of whether shows came from cache, the live
  // merge, or the offline fallback.
  window.setTimeout(() => enrichCatalogAiringData(), 7000);
}

// Overlay the compact airing feed onto the catalog already in memory. This used
// to download the complete multi-megabyte /api/catalog response a second time
// seven seconds after startup, even though loadAnimeSources had just installed
// that same catalog. Reusing state.shows keeps the identity data and removes one
// function invocation plus a large transfer from every page load.
const CATALOG_AIRING_REFRESH_MS = 60 * 60 * 1000;
let _catalogAiringRows = [];
let _airingWeek = null;
let _catalogAiringAttemptAt = 0;
let _catalogAiringPending = null;

async function loadCatalogAiringRows() {
  if (_catalogAiringPending) return _catalogAiringPending;
  if (_catalogAiringAttemptAt && Date.now() - _catalogAiringAttemptAt < CATALOG_AIRING_REFRESH_MS) return _catalogAiringRows;
  _catalogAiringAttemptAt = Date.now();
  _catalogAiringPending = (async () => {
    try {
      const response = await fetchWithTimeout("/api/anilist/airing", { priority: "low" }, 12000);
      if (!response.ok) return _catalogAiringRows;
      const payload = await response.json();
      if (Array.isArray(payload?.items) && payload.items.length) _catalogAiringRows = payload.items;
      if (Array.isArray(payload?.week?.media) && payload.week.media.length) _airingWeek = payload.week;
    } catch { /* Keep the last good schedule; retry on the hourly cadence. */ }
    return _catalogAiringRows;
  })();
  try { return await _catalogAiringPending; }
  finally { _catalogAiringPending = null; }
}

async function enrichCatalogAiringData(attempt = 0) {
  try {
    const items = Array.isArray(state.shows) ? state.shows : [];
    if (!items.length) throw new Error("catalog empty");
    // /api/catalog carries identity, status and artwork but no airing instants
    // at all - measured, 0 of 994 rows have nextAiringAt - so despite its name
    // this function had nothing to enrich WITH, and the Weekly Schedule stayed
    // empty. /api/anilist/airing answers the whole week in one proxied request;
    // the browser cannot reach graphql.anilist.co itself. An empty answer (the
    // route degrades to [] when AniList is rate-limited) leaves the behaviour
    // exactly as it was rather than clearing anything.
    const airingRows = await loadCatalogAiringRows();
    const byAni = new Map();
    const byMal = new Map();
    items.forEach((it) => {
      if (it.anilistId) byAni.set(String(it.anilistId), it);
      if (it.malId) byMal.set(String(it.malId), it);
    });
    // Airing rows overlay the catalogue ones under the same identity: same show,
    // strictly better airing fields.
    airingRows.forEach((row) => {
      const previous = (row.anilistId && byAni.get(String(row.anilistId)))
                    || (row.malId && byMal.get(String(row.malId)))
                    || {};
      const merged = { ...previous, ...row };
      if (row.anilistId) byAni.set(String(row.anilistId), merged);
      if (row.malId) byMal.set(String(row.malId), merged);
    });
    let changed = false;
    await yieldToViewer();
    // Patch the live catalog (state.shows) so later array swaps don't lose this.
    (state.shows || []).forEach((s) => {
      const it = (s.anilistId && byAni.get(String(s.anilistId)))
              || (s.malId && byMal.get(String(s.malId)));
      if (!it) return;
      if (it.latestAiredEp != null) s.latestAiredEp = it.latestAiredEp;
      if (it.nextAiringEpisodeNumber != null) s.nextAiringEpisodeNumber = it.nextAiringEpisodeNumber;
      if (Number(it.nextAiringAt || 0) > 0) s.nextAiringAt = Number(it.nextAiringAt);
      // The airing INSTANT was merged, but the two display strings the Weekly
      // Schedule actually reads were not. /api/catalog sends no day at all, so
      // every row kept the "Local" default - a value the Schedule explicitly
      // excludes - and the week rendered seven empty columns even once real
      // airing data had arrived from AniList. Derive both from the merged
      // instant, in the viewer's timezone, through the same formatter the
      // carousel uses, so the two surfaces can never describe different moments.
      // With no AniList there is no nextAiringEpisode, so fall back to the
      // baked broadcast slot and work out when it next airs. Measured before
      // this: 0 of 996 rows had an airing instant and all 996 carried day
      // "Local", so all seven schedule columns read "No new episodes".
      // The source's own publish time first: a real UTC instant from the
      // provider that serves the episodes, so there is no timezone to model and
      // nothing to disagree with.
      applyScheduleAiringFields(s, it);
      if (it.totalEpisodes != null) s.totalEpisodes = it.totalEpisodes;
      if (it.status) s.status = it.status;
      if (it.episode != null && it.episode !== "?") s.episode = it.episode;
      if (!s.anilistId && it.anilistId) s.anilistId = it.anilistId;
      changed = true;
    });
    if (changed) {
      invalidateScheduleData();
      if (state.apiStatus.direct === "Online") {
        writeResponseCache("direct-catalog", regularCatalogSnapshot());
      }
      await yieldToViewer();
      render();
      // The Weekly Schedule paints from this same airing data, but it is built
      // by its own renderer rather than by render(), so it kept whatever it drew
      // BEFORE the merge landed - measured in production: an empty week cached
      // under signature "6|" while 40 shows with a real broadcast day sat in the
      // catalogue. Refresh it explicitly, but only on screen: the data revision
      // bumped above makes the route repaint when it is opened, while drawing it
      // unseen named large posters that Chrome then downloaded for the home row.
      if (state.route === "schedule" && typeof renderSchedule === "function") { try { renderSchedule(); } catch { /* one bad row must not break the merge */ } }
    }
  } catch {
    // The initial catalog may still be installing; retry a few times.
    if (attempt < 5) window.setTimeout(() => enrichCatalogAiringData(attempt + 1), 3000);
  }
}

// @part js/source-manager.js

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
          format
          duration
          seasonYear
          startDate { year month day }
          status
          siteUrl
          nextAiringEpisode { episode airingAt }
        }
      }
    }
  `;

  const pages = await Promise.allSettled([1, 2, 3, 4, 5, 6].map(async (page) => {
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

async function fetchJikanList(endpoint, source) {
  const response = await fetchWithRetry(endpoint);
  if (!response.ok) throw new Error(`${source} request failed`);
  const payload = await response.json();
  return payload.data.map((entry) => normalizeJikanShow(entry, source));
}

async function fetchJikanPages(endpoint, source, pages) {
  const pageRequests = [];
  for (let page = 1; page <= pages; page += 1) {
    const separator = endpoint.includes("?") ? "&" : "?";
    pageRequests.push(fetchJikanList(`${endpoint}${separator}page=${page}`, source));
  }
  const results = await Promise.allSettled(pageRequests);
  return results
    .filter((result) => result.status === "fulfilled")
    .flatMap((result) => result.value);
}

// fetchWithRetry and wait are defined in js/utils.js

// normalizeAniListShow, normalizeJikanShow, mergeShows, mergeEpisodes, mergeSeasons,
// getShowKey, normalizeTitle, getFranchiseKey, extractSeasonNumber, romanToNumber,
// wordSeasonToNumber, pickGenre, cleanDescription are defined in js/normalize.js and js/utils.js


function setSourceStatus(message) {
  // Catalog totals now live in Settings (not on the Home hero). Keep the latest
  // string in state so the Settings panel can show it whenever it's opened, and
  // update the live element if Settings is currently rendered.
  state.catalogStatus = message;
  const el = document.querySelector("#settingsCatalogStatus");
  if (el) el.textContent = message;
}

function catalogStatusLabel(sourceLabel, shows = []) {
  // Remember the regular source name so the stat can be rebuilt for the active
  // mode later (the adult label always contains "adult").
  if (!/adult/i.test(sourceLabel)) state.regularSourceLabel = sourceLabel;
  const titleCount = Array.isArray(shows) ? shows.length : 0;
  const episodeCount = countLoadedEpisodes(shows);
  return `${sourceLabel} | ${formatCount(titleCount, "title")} | ${formatCount(episodeCount, "episode")}`;
}

// Rebuild the catalog stat line for whichever mode is active: in 18+ mode it
// counts only the adult source's titles/episodes; otherwise only the regular
// catalog (the two are merged into state.shows, so a fixed string would show
// the wrong totals after switching modes).
function refreshCatalogStatus() {
  if (typeof AdultMode === "undefined") return;
  if (AdultMode.isEnabled()) {
    const adultShows = AdultMode.filterCatalog(state.shows);
    const name = (typeof AdultSourceRegistry !== "undefined" && AdultSourceRegistry.isConfigured())
      ? `${AdultSourceRegistry.get().name} adult catalog`
      : "Adult catalog";
    setSourceStatus(catalogStatusLabel(name, adultShows));
  } else {
    const regularShows = state.shows.filter((s) => !AdultMode.isAdultContent(s));
    setSourceStatus(catalogStatusLabel(state.regularSourceLabel || "ZenkaiTV catalog", regularShows));
  }
}

// formatCount, countLoadedEpisodes, getLoadedEpisodeCount, sortCarouselQuality, setDefaultLanguage
// are defined in js/utils.js and js/normalize.js


function visibleShows() {
  return catalogShows().filter((show) => {
    const matchesSearch = matchesShowSearch(show);
    const matchesFilter = state.filter === "all" ||
      (show.genre && String(show.genre).toLowerCase() === state.filter.toLowerCase()) ||
      (Array.isArray(show.genres) && show.genres.some(g => String(g).toLowerCase() === state.filter.toLowerCase()));
    return matchesSearch && matchesFilter;
  });
}

function showGenres(show) {
  return [
    show?.genre,
    ...(Array.isArray(show?.genres) ? show.genres : []),
    ...(Array.isArray(show?.tags) ? show.tags : [])
  ].filter(Boolean).map((g) => String(g).toLowerCase());
}

function showType(show) {
  return String(show?.format || show?.type || show?.mediaType || "tv").toLowerCase().replace(/_/g, "-");
}

function showYear(show) {
  const direct = Number(show?.year || show?.seasonYear || show?.releaseYear || show?.startDate?.year);
  if (Number.isFinite(direct) && direct > 1900) return direct;
  const dateText = String(show?.releaseDate || show?.aired || show?.premiered || show?.date || "");
  const match = dateText.match(/\b(19|20)\d{2}\b/);
  return match ? Number(match[0]) : 0;
}

function effectiveShowStatus(show = {}) {
  const status = String(show.status || show.airingStatus || show.anilistStatus || "");
  const key = status.toUpperCase();
  const sourceEpisodeCount = Number(show.sourceEpisodeCount || show.playableEpisodeCount || 0);
  const lastEpisodeAt = Date.parse(show.lastEpisodeAt || "");
  const hasPublishedEpisode = (Number.isFinite(sourceEpisodeCount) && sourceEpisodeCount > 0)
    || (Number.isFinite(lastEpisodeAt) && lastEpisodeAt <= Date.now());

  // AniList/MAL can lag behind a provider at a season premiere. Once the daily
  // source probe has observed a published episode, a future-status flag is
  // stale by definition. Do not infer anything for a title with no source proof.
  if (hasPublishedEpisode && (key === "NOT_YET_RELEASED" || key === "UPCOMING")) {
    return "RELEASING";
  }
  return status;
}

function showStatusKey(show) {
  const status = effectiveShowStatus(show).toLowerCase();
  if (/not_yet|upcoming|not yet|soon/.test(status)) return "upcoming";
  if (/releasing|airing|ongoing|currently/.test(status)) return "airing";
  if (/finished|complete|ended|cancelled/.test(status)) return "finished";
  return "";
}

function matchesLibraryAdvancedFilters(show) {
  const title = getShowTitle(show) || show?.title || "";
  if (state.libraryLetter !== "all") {
    const first = String(title).trim().charAt(0).toUpperCase();
    const isLetter = /^[A-Z]$/.test(first);
    if (state.libraryLetter === "other") {
      if (isLetter) return false;
    } else if (first !== state.libraryLetter) {
      return false;
    }
  }

  if (state.libraryType !== "all") {
    const type = showType(show);
    if (state.libraryType === "tv") {
      if (!["tv", "tv-short", "anime"].includes(type)) return false;
    } else if (!type.includes(state.libraryType)) {
      return false;
    }
  }

  if (state.libraryGenre !== "all") {
    const genres = showGenres(show);
    if (!genres.some((g) => g === state.libraryGenre || g.includes(state.libraryGenre))) return false;
  }

  if (state.libraryYear !== "all") {
    const year = showYear(show);
    if (state.libraryYear === "older") {
      if (!year || year >= 2022) return false;
    } else if (year !== Number(state.libraryYear)) {
      return false;
    }
  }

  if (state.libraryStatus !== "all" && showStatusKey(show) !== state.libraryStatus) return false;
  return true;
}

function sortLibraryShows(shows) {
  const list = shows.slice();
  const titleOf = (show) => getShowTitle(show) || show?.title || "";
  if (state.librarySort === "title") {
    return list.sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
  }
  if (state.librarySort === "score") {
    return list.sort((a, b) => Number(b.score || b.averageScore || 0) - Number(a.score || a.averageScore || 0));
  }
  if (state.librarySort === "year") {
    return list.sort((a, b) => showYear(b) - showYear(a));
  }
  if (state.librarySort === "episodes") {
    return list.sort((a, b) => Number(b.totalEpisodes || b.episode || b.episodes || 0) - Number(a.totalEpisodes || a.episode || a.episodes || 0));
  }
  return state.search ? sortSearchResults(list, state.search) : list;
}

function updateLibraryResultCount(count) {
  if (!libraryResultCount) return;
  libraryResultCount.textContent = `${count.toLocaleString()} ${state.appLanguage === "es" ? "resultado" : "Result"}${count === 1 ? "" : "s"}`;
}

let libraryAutoLoadObserver = null;
// Which axis libraryAutoLoadObserver was built for, so it can be rebuilt on a flip.
let libraryAutoLoadObserverHorizontal = null;
let libraryAutoLoadPending = false;
let libraryAutoLoadIndicatorTimer = 0;
let libraryAutoLoadStartedAt = 0;
let libraryAutoLoadGeneration = 0;
let libraryScrollSentinel = null;
let libraryFallbackScrollWired = false;

function setLibraryAutoLoadPending(isPending, immediate = false) {
  const wasPending = libraryAutoLoadPending;
  if (!isPending && !wasPending && !immediate) return;
  libraryAutoLoadPending = isPending;
  if (libraryGrid) libraryGrid.setAttribute("aria-busy", isPending ? "true" : "false");
  window.clearTimeout(libraryAutoLoadIndicatorTimer);
  if (!libraryAutoLoader) return;
  if (immediate) {
    libraryAutoLoader.hidden = true;
    return;
  }
  if (isPending) {
    libraryAutoLoadStartedAt = performance.now();
    libraryAutoLoader.hidden = false;
    libraryAutoLoader.classList.remove("is-complete");
    if (libraryAutoLoaderStatus) libraryAutoLoaderStatus.textContent = pageWord("Loading titles");
    return;
  }
  if (!wasPending) return;
  libraryAutoLoader.classList.add("is-complete");
  if (libraryAutoLoaderStatus) libraryAutoLoaderStatus.textContent = pageWord("Titles ready");
  // Keep quick completion feedback readable without delaying the actual cards.
  libraryAutoLoadIndicatorTimer = window.setTimeout(() => {
    if (!libraryAutoLoadPending) libraryAutoLoader.hidden = true;
  }, Math.max(0, 450 - (performance.now() - libraryAutoLoadStartedAt)));
}

function cancelLibraryAutoLoad() {
  libraryAutoLoadGeneration += 1;
  setLibraryAutoLoadPending(false, true);
}

function libraryRailIsNearEnd() {
  if (!libraryGrid || libraryGrid.dataset.hasMore !== "true") return false;
  // Desktop and tablet: the grid is its own horizontal scroller.
  if (libraryGrid.scrollWidth > libraryGrid.clientWidth + 1) {
    const remaining = libraryGrid.scrollWidth - libraryGrid.clientWidth - libraryGrid.scrollLeft;
    return remaining <= Math.max(640, libraryGrid.clientWidth * 1.15);
  }
  // Phones wrap the Library into a vertical grid, so it no longer scrolls on its
  // own axis and this test was permanently true - it would have appended the whole
  // catalogue in a loop. Measure against the page, which is the real scroller.
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
  if (!viewportHeight) return false;
  return libraryGrid.getBoundingClientRect().bottom - viewportHeight <= Math.max(640, viewportHeight * 1.15);
}

function requestNextLibraryBatch() {
  if (libraryAutoLoadPending || state.route !== "library" || !libraryRailIsNearEnd()) return;
  const querySig = state.libraryQuerySig;
  const total = Number(libraryGrid?.dataset.totalCards || 0);
  const visible = Number(libraryGrid?.dataset.visibleCards || 0);
  if (!total || visible >= total) return;

  const generation = ++libraryAutoLoadGeneration;
  setLibraryAutoLoadPending(true);
  const appendBatch = () => {
    if (generation !== libraryAutoLoadGeneration) return;
    if (state.route !== "library" || state.libraryQuerySig !== querySig) {
      cancelLibraryAutoLoad();
      return;
    }
    try {
      state.libraryVisibleLimit = Math.min(total, visible + LIBRARY_RENDER_STEP);
      renderNow();
    } finally {
      setLibraryAutoLoadPending(false);
    }
  };

  // Paint feedback before the next batch does its synchronous DOM work.
  window.requestAnimationFrame(() => {
    if (generation !== libraryAutoLoadGeneration) return;
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(appendBatch, { timeout: 280 });
    } else {
      window.setTimeout(appendBatch, 0);
    }
  });
}

function observeLibraryScrollSentinel(sentinel) {
  if (!sentinel || !libraryGrid) return;
  if (typeof window.IntersectionObserver === "function") {
    // Which axis the sentinel approaches from depends on the layout: the grid is
    // its own horizontal scroller on desktop/tablet, but on phones it wraps into a
    // vertical grid that the PAGE scrolls, and an observer rooted at an element
    // that no longer scrolls, with a right-side margin, never fires. Rebuild when
    // the axis flips so a rotation or resize past 760px cannot strand a dead one.
    const railScrollsHorizontally = libraryGrid.scrollWidth > libraryGrid.clientWidth + 1;
    if (libraryAutoLoadObserver && libraryAutoLoadObserverHorizontal !== railScrollsHorizontally) {
      libraryAutoLoadObserver.disconnect();
      libraryAutoLoadObserver = null;
    }
    if (!libraryAutoLoadObserver) {
      libraryAutoLoadObserverHorizontal = railScrollsHorizontally;
      libraryAutoLoadObserver = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) requestNextLibraryBatch();
      }, {
        root: railScrollsHorizontally ? libraryGrid : null,
        rootMargin: railScrollsHorizontally ? "0px 115% 0px 0px" : "0px 0px 115% 0px",
        threshold: 0
      });
    }
    libraryAutoLoadObserver.observe(sentinel);
  }

  // An intersection can fire just before the near-end distance check passes.
  // Keep a cheap scroll check so that early event cannot strand the next batch.
  if (!libraryFallbackScrollWired) {
    libraryFallbackScrollWired = true;
    let scrollFrame = 0;
    const checkNearEnd = () => {
      if (scrollFrame) return;
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = 0;
        requestNextLibraryBatch();
      });
    };
    libraryGrid.addEventListener("scroll", checkNearEnd, { passive: true });
    window.addEventListener("scroll", checkNearEnd, { passive: true });
    window.addEventListener("resize", () => {
      if (libraryScrollSentinel) observeLibraryScrollSentinel(libraryScrollSentinel);
      checkNearEnd();
    }, { passive: true });
  }
}

function ensureLibraryScrollSentinel() {
  if (!libraryGrid) return null;
  let sentinel = libraryGrid.querySelector(":scope > .library-scroll-sentinel");
  if (!sentinel) {
    sentinel = document.createElement("span");
    sentinel.className = "library-scroll-sentinel";
    sentinel.setAttribute("aria-hidden", "true");
    libraryGrid.appendChild(sentinel);
  }
  if (libraryScrollSentinel !== sentinel) {
    if (libraryScrollSentinel) libraryAutoLoadObserver?.unobserve(libraryScrollSentinel);
    libraryScrollSentinel = sentinel;
    observeLibraryScrollSentinel(sentinel);
  }
  return sentinel;
}

function updateLibraryAutoLoader(total = 0, visible = 0) {
  if (!libraryGrid) return;
  const hasMore = visible < total;
  libraryGrid.dataset.hasMore = hasMore ? "true" : "false";
  libraryGrid.dataset.totalCards = String(total);
  libraryGrid.dataset.visibleCards = String(visible);
  if (!hasMore) {
    if (libraryScrollSentinel) libraryAutoLoadObserver?.unobserve(libraryScrollSentinel);
    libraryScrollSentinel?.remove();
    libraryScrollSentinel = null;
    return;
  }

  ensureLibraryScrollSentinel();
  // Covers browsers without IntersectionObserver and a rail that is initially
  // too short to overflow after a narrow filter is applied.
  window.requestAnimationFrame(requestNextLibraryBatch);
}

// The catalog limited to the currently-active mode. Adult mode shows ONLY adult
// content; default mode shows ONLY non-adult content — they never mix. Every
// content surface (rails, library, search, favorites, continue watching) draws
// from this so the two catalogs stay mutually exclusive.
// ── Adult catalog sort helpers ────────────────────────────────────────────────
// Parse the latest date mentioned in an aired string like:
//   "29 May 2026 → Ongoing"   →  Date(2026-05-29).getTime()
//   "24 Oct 2025 → 12 Mar 2026"  →  the later date (Mar 2026)
function parseAdultAiredDate(aired = "") {
  const monthMap = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
  };
  // Find all "DD Mon YYYY" patterns and return the most recent timestamp
  const matches = String(aired).matchAll(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/g);
  let best = -Infinity;
  for (const m of matches) {
    const day = Number(m[1]);
    const mon = monthMap[m[2].toLowerCase()];
    const yr  = Number(m[3]);
    if (mon !== undefined) {
      const ts = new Date(yr, mon, day).getTime();
      if (ts > best) best = ts;
    }
  }
  return best;
}

// Rank for the library and hero carousel in adult mode.
// Primary:   sourceOrder ascending (position on the source website = newest first).
// Secondary: most recent date parsed from the "aired" string (descending).
function adultShowRank(show) {
  if (!show) {
    return { order: Number.MAX_SAFE_INTEGER, airedMs: -Infinity, ep: 0 };
  }
  if (show._airedMs === undefined) {
    show._airedMs = parseAdultAiredDate(show.aired || show.status || "");
  }
  return {
    order:    Number(show.sourceOrder ?? Number.MAX_SAFE_INTEGER),
    airedMs:  show._airedMs,
    ep:       Number(show.episode || show.totalEpisodes || show.latestAiredEp || 0)
  };
}
function compareAdultShows(a, b) {
  const ra = adultShowRank(a);
  const rb = adultShowRank(b);
  // 1. sourceOrder (ascending — 0 = top of the source website = newest)
  if (ra.order !== rb.order) return ra.order - rb.order;
  // 2. most recent aired date (descending)
  if (ra.airedMs !== rb.airedMs) return rb.airedMs - ra.airedMs;
  // 3. episode count (descending) as last tiebreak
  return rb.ep - ra.ep;
}

function adultRandomShowIdentity(show = {}) {
  if (!show || typeof show !== "object" || !Object.keys(show).length) return "";
  return String(show.id || getShowKey(show) || "").trim();
}

function pickRandomAdultShow(shows = [], excludedIds = [], random = Math.random) {
  const unique = [];
  const seen = new Set();
  for (const show of Array.isArray(shows) ? shows : []) {
    const key = adultRandomShowIdentity(show);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(show);
  }
  if (!unique.length) return null;

  const excluded = new Set(excludedIds.map((id) => String(id || "").trim()).filter(Boolean));
  let candidates = unique.filter((show) => !excluded.has(adultRandomShowIdentity(show)));
  // With a two-title catalog, excluding both the current and previous title
  // would leave nothing. Prefer changing the current title over repeating it.
  if (!candidates.length && excludedIds.length > 1) {
    const current = String(excludedIds[0] || "").trim();
    candidates = unique.filter((show) => adultRandomShowIdentity(show) !== current);
  }
  if (!candidates.length) candidates = unique;

  const sample = Number(typeof random === "function" ? random() : random);
  const bounded = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 0.999999999) : 0;
  return candidates[Math.floor(bounded * candidates.length)] || candidates[0];
}

// `wanted` leaves out the rest first: telling the two catalogues apart is the slow part.
function catalogShows(wanted = null) {
  const shows = wanted ? state.shows.filter(wanted) : state.shows;
  if (typeof AdultMode === "undefined") return shows;
  const filtered = AdultMode.filterCatalog(shows);
  if (!AdultMode.isEnabled()) return filtered;
  return filtered.sort(compareAdultShows);
}

function isolateAdultSourceMetadata(show) {
  if (!show || !show.adultSource) return show;
  [
    "anilistId", "malId", "tmdbId", "tmdbPoster", "tmdbBackdrop",
    "tmdbSeasonPoster", "tmdbEpisodeStills", "tmdbEpisodesByNum",
    "streamingEpisodes", "streamingEpisodesByNum", "jikanImage",
    "jikanBackground", "franchise", "relations", "relatedShows", "trailer"
  ].forEach((key) => delete show[key]);
  show.score = 0;
  show.year = show.year || String(show.aired || "").match(/\b(?:19|20)\d{2}\b/)?.[0] || "";
  show.duration = Number(show.duration || 0);
  show.format = show.format || "";
  show.studios = Array.isArray(show.studios) && show.studios.length
    ? show.studios
    : (show.brand ? [show.brand] : []);
  show.nativeTitle = show.nativeTitle || show.officialTitle || "";
  show.genre = show.genre || show.genres?.[0] || "Hentai";
  show.genres = show.genres?.length ? show.genres : [show.genre || "Hentai"];
  show._canonicalMetadataLoaded = true;
  show._extrasTried = true;
  show._tmdbResolved = true;
  return show;
}

const ADULT_CINEMATIC_CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
const adultCinematicFlights = new Map();

function adultCinematicTitles(show = {}) {
  return [...new Set([
    show.title,
    show.officialTitle,
    show.romajiTitle,
    show.nativeTitle,
    show.englishTitle
  ].map((value) => String(value || "").trim()).filter(Boolean))].slice(0, 2);
}

function adultCinematicCacheKey(show = {}) {
  const identity = [show.adultSource, show.id || show.adultId || show.slug, AdultSourceAdapter.titleKey(show.title), show.year];
  return 'adult-cinematic-art:v4:' + JSON.stringify(identity);
}

function adultArtworkCandidate(show, candidate, year = 0) {
  const titles = adultCinematicTitles(show).map(AdultSourceAdapter.titleKey).filter(Boolean);
  const candidates = animeTitleCandidates(candidate).map(AdultSourceAdapter.titleKey);
  if (!titles.some(title => candidates.includes(title))) return 0;
  const showYear = Number(show.year || 0);
  const candidateYear = Number(year || 0);
  if (showYear && candidateYear && Math.abs(showYear - candidateYear) > 1) return 0;
  return 112;
}

function applyAdultCinematicArtwork(show, artwork = {}) {
  const url = String(artwork.url || "").trim();
  if (!url) return false;
  show.adultCinematicBackdrop = url;
  show.adultCinematicSource = String(artwork.source || "metadata");
  const cover = String(artwork.cover || "").trim();
  if (cover) {
    show.adultPortraitCover = cover;
    show.image = cover;
    show.poster = cover;
    show.cover = cover;
    show.coverImage = cover;
    show.coverImageLarge = cover;
    show.thumbnail = cover;
    show.images = { ...(show.images || {}), poster: cover, cover, thumbnail: cover };
  }
  if (artwork.canonicalTitle && !show.officialTitle) show.officialTitle = artwork.canonicalTitle;
  // Keep artwork already displayed by the hero; enrichment is for unpainted views.
  return true;
}

async function findAdultCinematicArtwork(show, title) {
  const year = String(show.year || "").trim();
  const suffix = `${year ? `&year=${encodeURIComponent(year)}` : ""}&adult=1`;
  const hanimeEndpoint = new URL("/api/adult/hanime/artwork", location.origin);
  hanimeEndpoint.searchParams.set("title", title);
  hanimeEndpoint.searchParams.set("slug", show.slug || show.adultId || "");
  try {
    const hanimeResponse = await fetchWithTimeout(hanimeEndpoint.pathname + hanimeEndpoint.search, { cache: "no-store" }, 10000);
    const hanimePayload = hanimeResponse.ok ? await hanimeResponse.json() : null;
    const hanimeArtwork = hanimePayload?.artwork;
    const score = hanimeArtwork?.title
      ? adultArtworkCandidate(show, { title: hanimeArtwork.title }, show.year)
      : 0;
    if (score && hanimeArtwork?.backdrop) {
      return {
        url: hanimeArtwork.backdrop,
        cover: hanimeArtwork.cover || "",
        canonicalTitle: hanimeArtwork.title,
        source: "Hanime",
        score,
        preference: 3
      };
    }
  } catch { /* continue with TMDB and AniList */ }
  const tmdbRequests = [
    fetchWithTimeout(`/api/tmdb/search?q=${encodeURIComponent(title)}${suffix}`, {}, 10000),
    fetchWithTimeout(`/api/tmdb/search?q=${encodeURIComponent(title)}${suffix}&type=movie`, {}, 10000)
  ];
  const readSettledPayloads = async (requests) => Promise.all((await Promise.allSettled(requests)).map(async (entry) => {
    if (entry.status !== "fulfilled" || !entry.value.ok) return null;
    try { return await entry.value.json(); } catch { return null; }
  }));

  const choices = [];
  (await readSettledPayloads(tmdbRequests)).forEach((payload) => {
    (Array.isArray(payload?.results) ? payload.results : []).forEach((media) => {
      const path = String(media?.backdrop_path || "").trim();
      if (!path) return;
      const candidate = {
        title: media.name || media.title,
        nativeTitle: media.original_name || media.original_title
      };
      const candidateYear = String(media.first_air_date || media.release_date || "").slice(0, 4);
      const score = adultArtworkCandidate(show, candidate, candidateYear);
      if (score) choices.push({
        url: /^https?:/i.test(path) ? path : `https://image.tmdb.org/t/p/original${path}`,
        cover: media.poster_path
          ? (/^https?:/i.test(media.poster_path) ? media.poster_path : `https://image.tmdb.org/t/p/original${media.poster_path}`)
          : "",
        source: "TMDB",
        score,
        preference: 2
      });
    });
  });
  if (choices.length) return choices.sort((a, b) => b.score - a.score || b.preference - a.preference)[0];

  const [aniPayload] = await readSettledPayloads([
    fetchWithTimeout(`/api/anilist/search?q=${encodeURIComponent(title)}&adult=1`, {}, 10000)
  ]);
  const aniMedia = Array.isArray(aniPayload?.results) && aniPayload.results.length
    ? aniPayload.results
    : (aniPayload?.media ? [aniPayload.media] : []);
  aniMedia.forEach((media) => {
    const url = String(media?.bannerImage || "").trim();
    if (!url || media?.isAdult === false) return;
    const candidate = {
      title: media.title?.english || media.title?.romaji || media.title?.userPreferred,
      romajiTitle: media.title?.romaji,
      nativeTitle: media.title?.native,
      aliases: media.synonyms || []
    };
    const score = adultArtworkCandidate(show, candidate, media.seasonYear);
    if (score) choices.push({
      url,
      cover: media.coverImage?.extraLarge || media.coverImage?.large || "",
      source: "AniList",
      score,
      preference: 1
    });
  });

  return choices.sort((a, b) => b.score - a.score || b.preference - a.preference)[0] || null;
}

async function hydrateAdultCinematicArtwork(show) {
  if (!isAdultCatalogShow(show)) return show;
  const titles = adultCinematicTitles(show);
  const queryKey = titles.map(AdultSourceAdapter.titleKey).filter(Boolean).join("|");
  if (!queryKey || (show._adultCinematicResolved && show._adultCinematicQueryKey === queryKey)) return show;
  const flightKey = `${show.id || show.adultId || queryKey}:${queryKey}`;
  if (adultCinematicFlights.has(flightKey)) return adultCinematicFlights.get(flightKey);

  const request = (async () => {
    const sourceBackdrop = String(show.veoBackdrop || show.hentaiOceanBackdrop || "").trim();
    if (sourceBackdrop && await preloadCinematicBackdrop(sourceBackdrop, false)) {
      const artwork = { url: sourceBackdrop, source: show.veoBackdrop ? "VeoHentai" : "Hentai Ocean" };
      applyAdultCinematicArtwork(show, artwork);
      writeResponseCache(adultCinematicCacheKey(show), artwork);
      show._adultCinematicResolved = true;
      show._adultCinematicQueryKey = queryKey;
      return show;
    }
    const cached = readResponseCache(adultCinematicCacheKey(show), ADULT_CINEMATIC_CACHE_TTL);
    if (cached?.url && await preloadCinematicBackdrop(cached.url, false)) {
      applyAdultCinematicArtwork(show, cached);
      show._adultCinematicResolved = true;
      show._adultCinematicQueryKey = queryKey;
      return show;
    }

    let artwork = null;
    for (const title of titles) {
      artwork = await findAdultCinematicArtwork(show, title).catch(() => null);
      if (artwork) break;
    }
    if (artwork && await preloadCinematicBackdrop(artwork.url, false)) {
      applyAdultCinematicArtwork(show, artwork);
      writeResponseCache(adultCinematicCacheKey(show), artwork);
    }
    show._adultCinematicResolved = true;
    show._adultCinematicQueryKey = queryKey;
    return show;
  })().finally(() => adultCinematicFlights.delete(flightKey));
  adultCinematicFlights.set(flightKey, request);
  return request;
}

function warmAdultCinematicBackdrops(items = []) {
  const recent = adultSourceOrderedShows(8);
  const targets = (recent.length ? recent : items.slice(0, 8)).map(card => card._adultCatalogShow || card)
    .filter(show => !show.veoBackdrop && !show.adultCinematicBackdrop);
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) await hydrateAdultCinematicArtwork(targets[cursor++]);
  };
  Promise.allSettled([worker(), worker()]).then(() => {
    if (typeof AdultMode !== "undefined" && AdultMode.isEnabled() && state.route === "home") renderCarousel();
  });
}

const ADULT_CATALOG_CACHE_NAME = "zenkaitv-adult-catalog-v1";

async function readDurableAdultCatalog(cacheKey) {
  if (typeof caches === "undefined") return null;
  try {
    const cache = await caches.open(ADULT_CATALOG_CACHE_NAME);
    const response = await cache.match(`/__zenkaitv-cache/${encodeURIComponent(cacheKey)}.json`);
    if (!response) return null;
    const cached = await response.json();
    if (!cached?.timestamp || Date.now() - cached.timestamp > CATALOG_CACHE_TTL || !Array.isArray(cached.data)) {
      await cache.delete(`/__zenkaitv-cache/${encodeURIComponent(cacheKey)}.json`);
      return null;
    }
    return cached.data;
  } catch {
    return null;
  }
}

async function writeDurableAdultCatalog(cacheKey, items) {
  if (typeof caches === "undefined") return false;
  try {
    const cache = await caches.open(ADULT_CATALOG_CACHE_NAME);
    await cache.put(
      `/__zenkaitv-cache/${encodeURIComponent(cacheKey)}.json`,
      new Response(JSON.stringify({ timestamp: Date.now(), data: items }), {
        headers: { "Content-Type": "application/json" }
      })
    );
    return true;
  } catch {
    return false;
  }
}

async function loadAdultCatalog(force = false) {
  if (typeof AdultSourceRegistry === "undefined" || !AdultSourceRegistry.isConfigured()) {
    state.isLoadingCatalog = false;
    render();
    return [];
  }
  const isSourceItem = (item) => typeof AdultMode !== "undefined" && AdultMode.isSourceContent(item);
  if (adultCatalogLoadingPromise) return adultCatalogLoadingPromise;
  if (!force && adultCatalogLoadedAt && Date.now() - adultCatalogLoadedAt < 5 * 60 * 1000) {
    const loadedItems = state.shows.filter(isSourceItem);
    if (loadedItems.length) return loadedItems;
  }
  const adapter = AdultSourceRegistry.get();
  const cacheKey = `adult-catalog:${adapter.name}:multi-source-v16-series-aliases`;
  const applyAdultItems = (items = [], labelPrefix = adapter.name) => {
    const adultItems = Array.isArray(items)
      ? items.filter(isSourceItem).map(isolateAdultSourceMetadata)
      : [];
    const regularItems = state.shows.filter((item) => !isSourceItem(item));
    state.shows = [...regularItems, ...adultItems];
    if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) {
      resetReleaseCarouselLineup();
      state.isLoadingCatalog = false;
      setSourceStatus(catalogStatusLabel(`${labelPrefix} adult catalog`, adultItems));
      render();
      window.setTimeout(() => warmAdultCinematicBackdrops(adultItems), 120);
    }
    return adultItems;
  };

  adultCatalogLoadingPromise = (async () => {
    let cachedItems = readResponseCache(cacheKey, CATALOG_CACHE_TTL);
    if (!cachedItems?.length) cachedItems = await readDurableAdultCatalog(cacheKey);
    if (cachedItems?.length) applyAdultItems(cachedItems, `Cached ${adapter.name}`);
    adapter.restoreCatalog?.(state.shows.filter(isSourceItem));

    try {
      const items = await adapter.listLatest(1, { refresh: force });
      const adultItems = applyAdultItems(items);
      if (adultItems.length && adapter.catalogRefreshComplete !== false) {
        adultCatalogLoadedAt = Date.now();
        const storedDurably = await writeDurableAdultCatalog(cacheKey, adultItems);
        if (!storedDurably) writeResponseCache(cacheKey, adultItems);
        else {
          try { localStorage.removeItem(`${RESPONSE_CACHE_PREFIX}${cacheKey}`); } catch { /* ignore */ }
        }
      }
      return adultItems;
    } catch (error) {
      console.warn("Adult catalog could not load:", error);
      const visibleAdultItems = state.shows.filter(isSourceItem);
      const adultItems = visibleAdultItems.length
        ? visibleAdultItems
        : (cachedItems?.length ? applyAdultItems(cachedItems, `Cached ${adapter.name}`) : []);
      if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) {
        state.isLoadingCatalog = false;
        if (!adultItems.length) setSourceStatus("Adult catalog is temporarily unavailable");
        render();
      }
      return adultItems;
    }
  })().finally(() => {
    adultCatalogLoadingPromise = null;
    if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) render();
  });
  return adultCatalogLoadingPromise;
}

async function hydrateAdultShowDetails(show) {
  if (!show || typeof AdultSourceRegistry === "undefined") return show;
  if (adultDetailFlights.has(show)) return adultDetailFlights.get(show);
  if (show.adultDetailsLoaded) return show;
  const flight = loadAdultShowDetails(show).finally(() => adultDetailFlights.delete(show));
  adultDetailFlights.set(show, flight);
  return flight;
}

async function loadAdultShowDetails(show) {
  isolateAdultSourceMetadata(show);
  const adapter = AdultSourceRegistry.get();
  const details = await adapter.getDetails(show.adultId || show.slug || show.id, show);
  if (!details) return show;
  const stableId = show.id;
  const sourceOrder = show.sourceOrder;
  const catalogDescription = show.description || "";
  Object.assign(show, details, { id: stableId, sourceOrder, adultDetailsLoaded: true });
  if (catalogDescription.length > String(show.description || "").length) show.description = catalogDescription;
  isolateAdultSourceMetadata(show);
  hydrateAdultCinematicArtwork(show).then(() => {
    if (state.activeShow?.id === stableId) syncWatchHeading(show);
  }).catch(() => {});
  await Promise.all((show.episodes || []).map((episode) =>
    attachPlaybackSourceOptions(show, episode, Number(episode.season || 1) || 1)
  ));
  state.shows = state.shows.map((entry) => entry === show || entry.id === stableId ? show : entry);
  if (state.activeShow?.id === stableId) state.activeShow = show;
  return show;
}

// Reflect the saved 18+ state in the page chrome (theme class + header badge).
function syncAdultModeChrome() {
  if (typeof AdultMode === "undefined") return;
  const on = AdultMode.isEnabled();
  document.body.classList.toggle("adult-mode", on);
  const badge = document.querySelector("#adultModeBadge");
  if (badge) badge.hidden = !on;
  const headerToggle = document.querySelector("#adultModeToggleHeader");
  if (headerToggle) {
    headerToggle.classList.toggle("is-active", on);
    headerToggle.setAttribute("aria-pressed", on ? "true" : "false");
  }
  if (on && state.route === "schedule") setRoute("releases");
}

// 18+ age-confirmation gate shown the first time adult mode is enabled.
// Resolves true only on an explicit "I am 18+" confirmation.
function confirmAdultMode() {
  const words = (english, spanish) => (state.appLanguage === "es" ? spanish : english);
  return askViewer({
    kind: "is-adult",
    mark: "18+",
    title: words("Are you 18 or older?", "¿Tienes 18 años o más?"),
    text: words("This section is for adults only. While it is on, the rest of the catalog is hidden. You can turn it off at any time.", "Esta sección es solo para adultos. Mientras está activa, el resto del catálogo se oculta. Puedes desactivarla cuando quieras."),
    yes: words("Yes, I am 18 or older", "Sí, tengo 18 o más")
  });
}

// Every yes-or-no question of the app. It says what will happen, its button names the
// action, and it opens on Cancel. Resolves true only when the action itself is chosen.
// more: what goes between the text and the buttons. only: nothing to choose, one button.
function askViewer({ title, text, yes, kind = "", mark = "", pictures = [], more = "", no = "", only = false }) {
  return new Promise((resolve) => {
    document.querySelector(".ask-backdrop")?.remove();
    const opener = document.activeElement;
    const backdrop = document.createElement("div");
    backdrop.className = "ss-modal-backdrop ask-backdrop";
    backdrop.innerHTML = `
      <div class="ss-modal ask-window ${kind}" role="alertdialog" aria-modal="true" aria-labelledby="askTitle" aria-describedby="askText">
        ${pictures.length ? `<div class="ask-pictures" aria-hidden="true">${pictures.map((url) => `<img src="${escapeHtml(url)}" alt="" decoding="async" referrerpolicy="no-referrer">`).join("")}</div>` : ""}
        ${mark ? `<span class="ask-mark" aria-hidden="true">${escapeHtml(mark)}</span>` : ""}
        <h3 id="askTitle">${escapeHtml(title)}</h3>
        <p class="ss-modal-sub" id="askText">${escapeHtml(text)}</p>
        ${more}
        <div class="ss-modal-actions">
          ${only ? "" : `<button class="ss-btn ss-btn-ghost focusable" type="button" data-ask="no">${escapeHtml(no || (state.appLanguage === "es" ? "Cancelar" : "Cancel"))}</button>`}
          <button class="ss-btn ss-btn-primary focusable" type="button" data-ask="yes">${escapeHtml(yes)}</button>
        </div>
      </div>`;
    document.body.appendChild(backdrop);

    const buttons = [...backdrop.querySelectorAll("button")];
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      backdrop.classList.add("is-leaving");
      setTimeout(() => backdrop.remove(), 160);
      if (opener?.isConnected) opener.focus?.({ preventScroll: true });
      resolve(value);
    };
    // The keyboard and the remote stay in the question until it is answered.
    const onKey = (event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); return; }
      if (event.key !== "Tab" && !/^Arrow/.test(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const at = buttons.indexOf(document.activeElement);
      const back = event.shiftKey || event.key === "ArrowLeft" || event.key === "ArrowUp";
      const next = event.key === "Tab" ? (at + (back ? -1 : 1) + buttons.length) % buttons.length : back ? 0 : buttons.length - 1;
      buttons[next].focus();
    };
    document.addEventListener("keydown", onKey, true);
    backdrop.addEventListener("click", (event) => { if (event.target === backdrop) finish(false); });
    backdrop.querySelector("[data-ask='no']")?.addEventListener("click", () => finish(false));
    backdrop.querySelector("[data-ask='yes']").addEventListener("click", () => finish(true));
    buttons[0].focus({ preventScroll: true });
    if (typeof refreshFocusables === "function") refreshFocusables();
  });
}

// Lowercase + strip accents so search is case/diacritic-insensitive.
function normalizeSearchText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function searchEditDistance(left, right, maxDistance = 2) {
  const a = String(left || "");
  const b = String(right || "");
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;

  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row += 1) {
    const current = [row];
    let rowMinimum = row;
    for (let column = 1; column <= b.length; column += 1) {
      const substitution = previous[column - 1] + (a[row - 1] === b[column - 1] ? 0 : 1);
      const value = Math.min(previous[column] + 1, current[column - 1] + 1, substitution);
      current[column] = value;
      rowMinimum = Math.min(rowMinimum, value);
    }
    if (rowMinimum > maxDistance) return maxDistance + 1;
    previous = current;
  }
  return previous[b.length];
}

function searchTokenMatches(token, haystack, words = []) {
  if (!token || haystack.includes(token)) return true;
  if (token.length < 3 || /^\d+$/.test(token)) return false;
  const tolerance = token.length >= 7 ? 2 : 1;
  return words.some((word) => {
    if (!word || Math.abs(word.length - token.length) > tolerance) return false;
    return searchEditDistance(token, word, tolerance) <= tolerance;
  });
}

function matchesShowSearch(show) {
  if (!state.search) return true;
  const query = normalizeSearchText(state.search);
  if (!query) return true;
  // Match every query token across the complete title/alias index. A one-letter
  // typo on a normal word is tolerated, while short and numeric tokens stay
  // exact so broad searches do not become noisy ("lier game" finds "Liar Game").
  const sourceText = [
    getShowTitle(show), show.title, show.englishTitle, show.romajiTitle, show.nativeTitle,
    show.source, show.genre, ...(show.genres || []), ...(show.aliases || []),
    ...(show.alternativeTitles || []), ...(show.synonyms || [])
  ].filter(Boolean).join(" ");
  if (show._searchSourceText !== sourceText) {
    show._searchSourceText = sourceText;
    show._searchHaystack = normalizeSearchText(sourceText);
    show._searchWords = [...new Set(show._searchHaystack.split(/[^a-z0-9]+/).filter(Boolean))];
  }
  const localMatch = query.split(" ").every((token) => searchTokenMatches(token, show._searchHaystack, show._searchWords));
  if (localMatch) return true;

  // AnimeAV1 expands some searches with alternate/translated-title matches
  // that are not printed on its catalog cards. Keep typo-tolerant local search,
  // then union in the source's own result set once the debounced lookup lands.
  const sourceMatches = _animeAv1CatalogSearchMatches.get(query);
  return Boolean(sourceMatches?.has(animeAv1CatalogSlugForShow(show)));
}

function searchRankingText(value) {
  return normalizeSearchText(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function searchResultTitles(show) {
  const values = [getShowTitle(show), show.title, show.englishTitle, show.romajiTitle, show.nativeTitle,
    ...(show.aliases || []), ...(show.alternativeTitles || []), ...(show.synonyms || [])].filter(Boolean);
  const signature = JSON.stringify(values);
  if (show._searchRankingSignature !== signature) {
    show._searchRankingSignature = signature;
    show._searchRankingTitles = [...new Set(values.map(searchRankingText).filter(Boolean))];
  }
  return show._searchRankingTitles;
}

function searchResultRank(titles, query) {
  const tokens = query.split(" ");
  let rank = 5; // Genre/provider-only matches stay available, after title matches.
  for (const title of titles) {
    if (title === query) return 0;
    if (title.startsWith(`${query} `)) rank = Math.min(rank, 1);
    else if (` ${title} `.includes(` ${query} `)) rank = Math.min(rank, 2);
    else if (tokens.every(token => title.includes(token))) rank = Math.min(rank, 3);
    else if (rank > 4 && tokens.every(token => searchTokenMatches(token, title, title.split(" ")))) rank = 4;
  }
  return rank;
}

function searchSeriesTitle(title) {
  // Only explicit season/part suffixes. Numbers inside a name (86, Thunder 3)
  // are not themselves evidence that two titles belong to the same series.
  return title.replace(/\s+(?:(?:\d+(?:st|nd|rd|th)|second|third|fourth|fifth|final)\s+season|(?:season|part|cour)\s+(?:\d+|[ivx]+))\b.*$/, "").trim();
}

function sortSearchResults(shows, rawQuery) {
  const query = searchRankingText(rawQuery);
  if (!query || shows.length < 2) return shows.slice();
  const identityKeys = show => [
    show.anilistId ? (/^mal-/.test(String(show.anilistId)) ? String(show.anilistId) : `anilist-${show.anilistId}`) : "",
    show.malId ? `mal-${show.malId}` : ""
  ].filter(Boolean);
  const seasonNodes = new Map();
  for (const show of shows) {
    const chain = Array.isArray(show.franchiseSeasons) ? show.franchiseSeasons : [];
    for (const season of chain) {
      for (const id of identityKeys(season)) {
        if ((seasonNodes.get(id)?.length || 0) < chain.length) seasonNodes.set(id, { season, length: chain.length });
      }
    }
  }
  const records = shows.map((show, index) => {
    const titles = searchResultTitles(show);
    const chain = Array.isArray(show.franchiseSeasons) ? show.franchiseSeasons : [];
    const ids = identityKeys(show);
    const self = ids.map(id => seasonNodes.get(id)?.season).find(Boolean);
    const parsed = SeasonNormalization.parseTitle(String(show.romajiTitle || show.title || getShowTitle(show) || ""));
    const type = showType(show);
    const count = Number(show.anilistEpisodeCount || show.totalEpisodes || show.episodeCount || 0);
    const oneOff = count === 1 && /finished|complete/i.test(String(show.status || show.airingStatus || ""));
    return {
      show, index, titles, chain, ids, rank: searchResultRank(titles, query),
      extra: !["tv", "tv-short", "ona", "anime"].includes(type) || oneOff ? 1 : 0,
      order: Number(self?.order) || (parsed.isFinalSeason ? 9000 : Number(show.canonicalSeasonNumber || parsed.seasonNumber) || 1),
      year: showYear(show) || Number(self?.seasonYear) || 9999,
      startedAt: Number(self?.startedAt) || 0,
      part: Number(parsed.partNumber) || 1
    };
  });

  // Connect only the already-filtered results. Neither grouping nor ordering
  // changes membership, provider links, episode numbers, or explicit filters.
  const parents = records.map((_, index) => index);
  const find = index => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  };
  const owners = new Map();
  const connect = (key, index) => {
    if (owners.has(key)) parents[find(index)] = find(owners.get(key));
    else owners.set(key, index);
  };
  const titleOwners = new Map();
  for (const row of records) {
    for (const id of [...row.ids, ...row.chain.flatMap(identityKeys)]) connect(`id:${id}`, row.index);
    for (const title of row.titles) {
      const base = searchSeriesTitle(title);
      if (base.length < 3 || /^(?:the|and|anime|season|movie|special)$/.test(base)) continue;
      connect(`title:${base}`, row.index);
      if (!titleOwners.has(base)) titleOwners.set(base, row.index);
    }
  }
  // A catalog may lack relations for a named sequel such as Naruto Shippuden.
  // Link it only when its complete leading title is itself a result, not merely
  // because two unrelated anime share the user's search word.
  for (const row of records) {
    for (const title of row.titles) {
      const words = title.split(" ");
      for (let length = words.length - 1; length > 0; length--) {
        const owner = titleOwners.get(words.slice(0, length).join(" "));
        if (owner !== undefined) { parents[find(row.index)] = find(owner); break; }
      }
    }
  }
  const compareTitles = (a, b) => String(getShowTitle(a.show) || a.show.title || "")
    .localeCompare(String(getShowTitle(b.show) || b.show.title || ""), undefined, { numeric: true });
  const groups = new Map();
  for (const row of records) {
    const key = find(row.index);
    if (!groups.has(key)) groups.set(key, { rank: row.rank, rows: [] });
    const group = groups.get(key);
    group.rank = Math.min(group.rank, row.rank);
    group.rows.push(row);
  }
  for (const group of groups.values()) {
    group.rows.sort((a, b) => Number(b.rank === 0) - Number(a.rank === 0)
      || a.extra - b.extra || a.year - b.year || a.order - b.order
      || a.startedAt - b.startedAt || a.part - b.part || compareTitles(a, b)
      || String(a.show.id || "").localeCompare(String(b.show.id || "")) || a.index - b.index);
  }
  return [...groups.values()]
    .sort((a, b) => a.rank - b.rank || a.rows[0].extra - b.rows[0].extra || compareTitles(a.rows[0], b.rows[0]))
    .flatMap(group => group.rows.map(row => row.show));
}

// ── Live AniList search ───────────────────────────────────────────────────────
// The local catalog only holds ~trending shows, so searching for anything niche
// (e.g. "Super no Ura de Yani Suu Futari") finds nothing. When the user types a
// query we also ask AniList directly and fold any new matches into the catalog so
// they show up as openable, favouritable cards — letting the user add ANY anime.
let _liveSearchTimer = null;
let _liveSearchSeq = 0;
const _liveSearchDone = new Set(); // queries already fetched this session
let _animeAv1CatalogSearchSeq = 0;
const _animeAv1CatalogSearchDone = new Set();
const _animeAv1CatalogSearchMatches = new Map();

function animeAv1CatalogSlugForShow(show = {}) {
  return animeAv1ProviderSlugForShow(show).toLowerCase();
}

function animeAv1ProviderSlugForShow(show = {}) {
  const idSlug = String(show.id || "").match(/^animeav1-(.+)$/i)?.[1] || "";
  return String(show.animeAv1Slug || show._av1Slug || idSlug).trim();
}

function animeAv1LatestEpisodeIdentity(item = {}) {
  const providerEpisodeId = Number(item.episode);
  if (!Number.isFinite(providerEpisodeId) || providerEpisodeId < 0) return null;
  return {
    providerEpisodeId,
    // AnimeAV1 uses route /0 for some one-part movies and specials. The app
    // presents that single release as Episode 1 while retaining provider id 0.
    displayEpisode: providerEpisodeId === 0 ? 1 : providerEpisodeId
  };
}

function animeAv1LatestTitleMatches(show = {}, item = {}) {
  const latestKey = av1Key(item.title);
  if (!latestKey) return false;
  return [getShowTitle(show), show.title, show.romajiTitle, show.nativeTitle, ...(show.aliases || [])]
    .filter(Boolean)
    .some((title) => av1Key(title) === latestKey);
}

function applyAnimeAv1LatestEpisodeToShow(show, item, observedAt = Date.now()) {
  const identity = animeAv1LatestEpisodeIdentity(item);
  if (!show || !identity) return false;

  const { providerEpisodeId, displayEpisode } = identity;
  const sourceInventoryPartial = show.sourceInventoryPartial === true
    || (show.sourceInventoryChecked !== true && Number.isInteger(providerEpisodeId) && providerEpisodeId > 1);
  const previousIds = Array.isArray(show.sourceEpisodeIds) ? show.sourceEpisodeIds : [];
  const isNewProviderEpisode = !previousIds
    .map(Number)
    .some((number) => Number.isFinite(number) && number === providerEpisodeId);
  const sourceEpisodeIds = [...new Set([
    ...previousIds.map(Number).filter((number) => Number.isFinite(number) && number >= 0),
    providerEpisodeId
  ])].sort((a, b) => a - b);
  const latestProviderDisplay = sourceEpisodeIds.reduce(
    (latest, number) => Math.max(latest, number === 0 ? 1 : number),
    0
  );
  const sourceEpisodeCount = Math.max(
    Number(show.sourceEpisodeCount) || 0,
    latestProviderDisplay,
    displayEpisode
  );
  const sourcePlayableEpisodeCount = Math.max(
    Number(show.sourcePlayableEpisodeCount) || 0,
    sourceEpisodeIds.length
  );
  const previousSignature = JSON.stringify([
    show.sourceEpisodeIds,
    show.sourceEpisodeCount,
    show.sourcePlayableEpisodeCount,
    show.latestAiredEp,
    show.lastEpisodeAt,
    show.sourceInventoryChecked,
    show.sourceInventoryPartial
  ]);
  const checkedAt = new Date(Number(observedAt) || Date.now()).toISOString();

  show.sourceEpisodeIds = sourceEpisodeIds;
  show.sourceEpisodeCount = sourceEpisodeCount;
  show.sourcePlayableEpisodeCount = sourcePlayableEpisodeCount;
  show.sourceInventoryChecked = true;
  show.sourceInventoryPartial = sourceInventoryPartial;
  show.sourceInventoryCheckedAt = checkedAt;
  show.latestAiredEp = sourceEpisodeCount;
  const releasedAt = Date.parse(item.releasedAt || "");
  if (Number.isFinite(releasedAt) && releasedAt > (Date.parse(show.lastEpisodeAt || "") || 0)) {
    show.lastEpisodeAt = new Date(releasedAt).toISOString();
  }
  show.episode = Math.max(Number(show.episode) || 0, displayEpisode);
  show.nextAiringEpisodeNumber = Math.max(
    Number(show.nextAiringEpisodeNumber) || 0,
    displayEpisode + 1
  );

  if (Array.isArray(show.sourceUnavailableEpisodeIds)) {
    show.sourceUnavailableEpisodeIds = show.sourceUnavailableEpisodeIds
      .map(Number)
      .filter((number) => Number.isFinite(number) && number >= 0 && number !== providerEpisodeId);
  }

  // A newly published provider route can arrive before the daily metadata
  // caches do. Let the normal background hydrators check specifically for this
  // episode again; complete caches remain untouched.
  if (isNewProviderEpisode) {
    show._metadataPreloadComplete = false;
    show._extrasTried = false;
    delete show._tmdbResolved;
  }

  // A normalized catalog row ordinarily owns one provider season. Keep that
  // nested ceiling in step too; getSeasonEpisodeLimit deliberately lets a
  // season-level inventory override the show-level value when one is present.
  if (Array.isArray(show.seasons) && show.seasons.length === 1) {
    const season = show.seasons[0];
    season.sourceEpisodeIds = [...sourceEpisodeIds];
    season.sourceEpisodeCount = sourceEpisodeCount;
    season.sourcePlayableEpisodeCount = sourcePlayableEpisodeCount;
    season.sourceInventoryChecked = true;
    season.sourceInventoryPartial = sourceInventoryPartial;
    season.sourceInventoryCheckedAt = checkedAt;
  }

  const nextSignature = JSON.stringify([
    show.sourceEpisodeIds,
    show.sourceEpisodeCount,
    show.sourcePlayableEpisodeCount,
    show.latestAiredEp,
    show.lastEpisodeAt,
    show.sourceInventoryChecked,
    show.sourceInventoryPartial
  ]);
  return previousSignature !== nextSignature;
}

function reconcileAnimeAv1LatestInventory(latestItems = [], shows = state.shows || []) {
  if (!Array.isArray(latestItems) || !latestItems.length || !Array.isArray(shows)) return 0;
  const bySlug = new Map();
  shows.forEach((show) => {
    const slug = animeAv1CatalogSlugForShow(show);
    if (!slug) return;
    if (!bySlug.has(slug)) bySlug.set(slug, []);
    bySlug.get(slug).push(show);
  });

  let changed = 0;
  latestItems.forEach((item) => {
    const slug = String(item?.slug || "").trim().toLowerCase();
    const candidates = bySlug.get(slug) || [];
    if (!candidates.length || !animeAv1LatestEpisodeIdentity(item)) return;

    // A provider page can be shared by separately modeled cours. Update one
    // canonical row only: prefer the row whose own title matches the latest
    // card, then the source-backed inventory row used by the card index.
    const show = candidates.find((candidate) => animeAv1LatestTitleMatches(candidate, item))
      || candidates.find((candidate) => candidate.sourceInventoryChecked)
      || candidates[0];
    if (applyAnimeAv1LatestEpisodeToShow(show, item, state.av1LatestAt || Date.now())) changed += 1;
  });
  return changed;
}

function queueLiveSearch(query) {
  // An adult search stays in the local catalog, including across mode changes.
  clearTimeout(_liveSearchTimer);
  if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) return;
  const q = normalizeSearchText(query);
  if (q.length < 3) return;
  _liveSearchTimer = window.setTimeout(() => {
    if (!_liveSearchDone.has(q)) liveSearchAniList(query);
    if (!_animeAv1CatalogSearchDone.has(q)) liveSearchAnimeAv1Catalog(query);
  }, 350);
}

async function liveSearchAnimeAv1Catalog(query) {
  if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) return;
  const raw = String(query || "").trim();
  const q = normalizeSearchText(raw);
  if (q.length < 3 || _animeAv1CatalogSearchDone.has(q)) return;
  const seq = ++_animeAv1CatalogSearchSeq;
  try {
    const res = await fetchWithTimeout(`/api/animeav1/catalog-search?q=${encodeURIComponent(raw)}`, {}, 10000);
    if (!res.ok) return;
    const payload = await res.json();
    const items = Array.isArray(payload.items) ? payload.items : [];
    _animeAv1CatalogSearchDone.add(q);
    if (seq !== _animeAv1CatalogSearchSeq) return;

    const matchedSlugs = new Set(items.map((item) => String(item.slug || "").trim().toLowerCase()).filter(Boolean));
    _animeAv1CatalogSearchMatches.set(q, matchedSlugs);

    // The durable A-Z crawl updates daily. A just-posted title can still appear
    // in source search first, so surface a lightweight playable row immediately.
    const known = new Set(state.shows.map(animeAv1CatalogSlugForShow).filter(Boolean));
    const added = [];
    for (const item of items) {
      const slug = String(item.slug || "").trim().toLowerCase();
      if (!slug || known.has(slug)) continue;
      known.add(slug);
      const show = makeAv1OnlyShow({ ...item, slug, episode: item.episode || 0 });
      show.fromSearch = true;
      added.push(show);
    }
    if (added.length) state.shows = [...state.shows, ...added];
    if (normalizeSearchText(state.search) === q) render();
  } catch (_) {
    // The complete local catalog and fuzzy matcher remain usable offline.
  }
}

async function liveSearchAniList(query) {
  if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) return;
  const raw = String(query || "").trim();
  const q = normalizeSearchText(raw);
  if (q.length < 3 || _liveSearchDone.has(q)) return;
  const seq = ++_liveSearchSeq;
  try {
    const res = await fetchWithTimeout(`/api/anilist/search?q=${encodeURIComponent(raw)}`, {}, 9000);
    if (!res.ok) return;
    const json = await res.json();
    const results = Array.isArray(json.results) && json.results.length
      ? json.results
      : (json.media ? [json.media] : []);
    _liveSearchDone.add(q);                 // don't refetch the same query
    if (!results.length || seq !== _liveSearchSeq) return;
    const byKey = new Map(state.shows.map((s) => [getShowKey(s), s]));
    const added = [];
    let upgraded = false;
    for (const media of results) {
      let show;
      try { show = normalizeAniListShow(media); } catch { continue; }
      const key = getShowKey(show);
      if (!key) continue;
      const existing = byKey.get(key);
      if (existing) {
        // Repair an entry added earlier while AniList was rate-limited (no art /
        // description) by filling in the freshly-fetched high-res fields.
        if (!existing.image && show.image) { existing.image = show.image; upgraded = true; }
        if (!existing.banner && show.banner) { existing.banner = show.banner; upgraded = true; }
        if ((!existing.description || existing.description.length < 8) && show.description) { existing.description = show.description; upgraded = true; }
        continue;
      }
      byKey.set(key, show);
      show.fromSearch = true;
      added.push(show);
    }
    if (added.length) state.shows = [...state.shows, ...added];
    if ((added.length || upgraded) && state.search) render();   // surface matches immediately
    if (added.length || upgraded) {
      if (state.activeShow && getShowKey(state.activeShow)) {
        // If the open overlay shows one of these, refresh its poster too.
        const fresh = byKey.get(getShowKey(state.activeShow));
        if (fresh && !state.activeShow.image && fresh.image) state.activeShow.image = fresh.image;
      }
    }
  } catch (_) {
    // Offline / rate-limited — keep the local results already shown.
  }
}

// Weekday name -> 0..6, for whatever locale wrote the string.
//
// show.day comes out of toLocaleDateString({weekday:"short"}), so it is in the
// locale of the machine that built the row: the server bakes Spanish ("sab",
// "mie"), while a row normalised in the browser uses the viewer's locale. The
// old table listed the seven English abbreviations and nothing else, so every
// Spanish row simply returned null and dropped out of the recently-aired pool
// without a word. Ask Intl for the names instead of guessing at them.
//
// Folded to letters-only and three characters so "mie"/"mie" and "Mo."/"Mo"
// land on the same key. Earlier locales win, so the viewer's own locale is
// authoritative and en/es only fill gaps.
let _weekdayIndexByName = null;
function weekdayIndexFromName(value) {
  const fold = (name) => String(name || "").toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, "").slice(0, 3);
  if (!_weekdayIndexByName) {
    _weekdayIndexByName = new Map();
    // 2023-01-01 was a Sunday, so +i days is weekday i.
    const locales = [...new Set([
      ...(navigator.languages || []), navigator.language, "en", "es"
    ].filter(Boolean))];
    for (const locale of locales) {
      for (let i = 0; i < 7; i++) {
        const date = new Date(Date.UTC(2023, 0, 1 + i));
        for (const width of ["short", "long"]) {
          try {
            const key = fold(new Intl.DateTimeFormat(locale, { weekday: width, timeZone: "UTC" }).format(date));
            if (key && !_weekdayIndexByName.has(key)) _weekdayIndexByName.set(key, i);
          } catch (error) { /* unknown locale: the next one still works */ }
        }
      }
    }
  }
  return _weekdayIndexByName.get(fold(value));
}

/**
 * Absolute timestamp (ms) of when a show's most-recently-released episode aired,
 * or null if the show has no usable airing signal / nothing has aired yet.
 *
 * Prefers AniList's exact `nextAiringAt` instant (the next episode's air time) and
 * steps it back by the weekly cadence to the most recent PAST airing. Because that
 * instant is absolute (UTC-based), it is correct in the viewer's own timezone —
 * fixing late-night shows that Jikan labels "Wed 01:59" (JST) when they actually
 * drop on Tuesday for most of the world. Falls back to reconstructing from the
 * broadcast day + time strings when no airing timestamp is known.
 */
function lastEpisodeAiredMs(show, nowMs = Date.now()) {
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

  // The daily provider schedule records the actual publication instant. Use it
  // before reconstructing a date from metadata: batch/stage releases may have
  // no next-airing value or weekly broadcast slot at all.
  const observedAt = Date.parse(show.lastEpisodeAt || "");
  if (Number.isFinite(observedAt) && observedAt <= nowMs) return observedAt;

  // Precise path: walk the next-episode instant back to the last past airing.
  const nextAt = Number(show.nextAiringAt || 0);
  if (nextAt > 0) {
    // Nothing has aired yet if the next episode is #1.
    if (Number(show.nextAiringEpisodeNumber) === 1) return null;
    let t = nextAt;
    while (t > nowMs) t -= WEEK_MS;
    return t;
  }

  // Fallback: reconstruct from the broadcast day + time (viewer-local).
  if (!show.day || show.day === "TBA" || show.day === "Local") return null;
  const dayNum = weekdayIndexFromName(show.day);
  if (dayNum === undefined) return null;

  let airH = 0, airM = 0;
  if (show.time && show.time !== "TBA") {
    const m = show.time.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
    if (m) {
      airH = parseInt(m[1], 10);
      airM = parseInt(m[2], 10);
      const ap = m[3]?.toLowerCase();
      if (ap === "pm" && airH !== 12) airH += 12;
      if (ap === "am" && airH === 12)  airH  = 0;
    }
  }
  const now = new Date(nowMs);
  const daysBack = (now.getDay() - dayNum + 7) % 7;
  const d = new Date(now);
  d.setDate(d.getDate() - daysBack);
  d.setHours(airH, airM, 0, 0);
  if (d.getTime() > nowMs) d.setDate(d.getDate() - 7);
  return d.getTime();
}

/**
 * Return the most recently aired shows for the carousel (up to `limit`).
 * Only currently-airing shows are considered, ranked by when their latest episode
 * actually dropped (timezone-correct via lastEpisodeAiredMs), most recent first.
 */
function recentlyAiredShows(limit = 8) {
  const nowMs = Date.now();
  const seenTitles = new Set();

  const candidates = catalogShows()
    .filter((show) => {
      if (!getCarouselArtwork(show)) return false;
      const status = (show.status || "").toUpperCase();
      if (status === "FINISHED" || status === "CANCELLED") return false;
      return true;
    })
    .map((show) => ({ show, lastAiredMs: lastEpisodeAiredMs(show, nowMs) }))
    // Keep only shows with a real recent airing (within ~3 weeks, generous for gaps).
    .filter((x) => x.lastAiredMs != null && (nowMs - x.lastAiredMs) <= 21 * 24 * 60 * 60 * 1000);

  // Sort most-recent first, then by score. Every candidate already has a
  // dedicated landscape banner, so portrait covers never enter the hero.
  candidates.sort((a, b) => {
    const timeDiff = b.lastAiredMs - a.lastAiredMs;
    if (timeDiff !== 0) return timeDiff;
    return Number(b.show.score || 0) - Number(a.show.score || 0);
  });

  // Deduplicate by normalised title and collect up to `limit` shows
  const result = [];
  for (const { show } of candidates) {
    const key = normalizeTitle(show.title);
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    result.push(show);
    if (result.length >= limit) break;
  }

  return result;
}

// Keep the old name as an alias so nothing else breaks
function todayShows() {
  return recentlyAiredShows(8);
}

/**
 * Shows for the Home "Latest Episodes" rail — the newest episode releases, sorted
 * so today's drops lead and the rest of the week follows in recency order. Uses
 * each currently-airing show's broadcast day + time to work out when its latest
 * episode actually dropped. Unlike the carousel pool this only needs a poster
 * (not a landscape banner), so the rail can be filled with real recent releases.
 * Honours the active search/genre filter, and pads with the rest of the catalog
 * only if there genuinely aren't enough airing titles to fill the rail.
 */
function latestEpisodeReleases(limit = HOME_CARD_LIMIT) {
  const nowMs = Date.now();
  const seenTitles = new Set();
  // Telling adult titles apart costs more than all the other tests together, so
  // it comes last, for the few titles that pass them.
  const isAdult = typeof AdultMode !== "undefined" && !AdultMode.isEnabled() ? AdultMode.isAdultContent : null;

  const ranked = (isAdult ? state.shows : catalogShows())
    .filter((show) => {
      if (!matchesShowSearch(show)) return false;
      if (state.filter !== "all") {
        const matchesG = (show.genre && String(show.genre).toLowerCase() === state.filter.toLowerCase()) ||
          (Array.isArray(show.genres) && show.genres.some(g => String(g).toLowerCase() === state.filter.toLowerCase()));
        if (!matchesG) return false;
      }
      if (!(show.image || show.poster || show.cover)) return false;
      const status = (show.status || "").toUpperCase();
      if (status === "CANCELLED") return false;
      if (status.includes("FINISH")) {
        const publishedAt = Date.parse(show.lastEpisodeAt || "");
        if (!Number.isFinite(publishedAt) || publishedAt > nowMs
          || publishedAt < nowMs - 21 * 24 * 60 * 60 * 1000) return false;
      }
      return true;
    })
    .map((show) => ({ show, lastAiredMs: lastEpisodeAiredMs(show, nowMs) }))
    .filter((x) => x.lastAiredMs != null && !isAdult?.(x.show))
    .sort((a, b) => (b.lastAiredMs - a.lastAiredMs) || (Number(b.show.score || 0) - Number(a.show.score || 0)));

  const result = [];
  for (const { show } of ranked) {
    const key = normalizeTitle(show.title);
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    result.push(show);
    if (result.length >= limit) break;
  }

  // Pad with the rest of the (filtered) catalog so the rail is never sparse, while
  // keeping the genuinely-recent releases up front.
  if (result.length < limit) {
    for (const show of visibleShows()) {
      const key = normalizeTitle(show.title);
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
      result.push(show);
      if (result.length >= limit) break;
    }
  }

  return result;
}

// Both home surfaces use one entry per series, ordered by the most recent
// available episode from either provider. Keep library records untouched.
let adultReleaseRanking = null;
function adultLatestEpisodeCards(limit = HOME_CARD_LIMIT) {
  const now = Date.now();
  const key = JSON.stringify([state.search, state.filter, Math.floor(now / 60000)]);
  if (adultReleaseRanking?.shows !== state.shows || adultReleaseRanking?.key !== key) {
    const shows = visibleShows();
    const releases = new Map();
    for (const show of shows) {
      const series = AdultSourceAdapter.titleKey(show.title).replace(/\s+/g, "") || show.id;
      const record = ep => {
        const timestamp = Date.parse(ep.publishedAt);
        const number = Number(ep.number);
        if (!Number.isFinite(timestamp) || timestamp > now || !Number.isInteger(number) || number < 1) return;
        const current = releases.get(series);
        if (!current || timestamp > current.timestamp || (timestamp === current.timestamp && number > current.number)) {
          releases.set(series, { show, number, timestamp });
        }
      };
      show.underReleases?.forEach(record);
      show.veoEpisodes?.forEach(record);
    }
    const ranked = [...releases.values()]
      .sort((a, b) => b.timestamp - a.timestamp || a.show.sourceOrder - b.show.sourceOrder)
      .slice(0, HOME_CARD_LIMIT)
      .map(({ show, number }) => Object.assign(Object.create(show), {
        _adultReleaseEpisode: number, _adultCatalogShow: show
      }));
    adultReleaseRanking = { shows: state.shows, key, cards: ranked.length ? ranked : shows };
  }
  return adultReleaseRanking.cards.slice(0, limit);
}

function adultSourceOrderedShows(limit = HOME_CARD_LIMIT) {
  if (typeof AdultMode === "undefined" || !AdultMode.isEnabled()) return [];
  return adultLatestEpisodeCards(limit);
}

// ── AnimeAV1 "Últimos Episodios" feed ─────────────────────────────────────────
// The Home "Latest Episodes" rail mirrors AnimeAV1's homepage list (same order,
// same items). Catalog shows supply rich art/metadata where the title matches;
// AnimeAV1-only entries (niche shows the AniList catalog lacks) get a lightweight
// card so the full list matches. Falls back to the airing-based order if the
// AnimeAV1 feed is unavailable.

// Compact alphanumeric key for fuzzy title/slug matching.
function av1Key(value) {
  const text = String(value || "");
  // A plain title has no accents to strip, and the index is built from thousands.
  const folded = /[^\x00-\x7f]/.test(text) ? normalizeSearchText(text) : text.toLowerCase();
  return folded.replace(/[^a-z0-9]+/g, "");
}

let _catalogKeyIndex = null;
let _catalogKeyIndexShows = null;

function indexCatalogKeys(idx, show) {
  [getShowTitle(show), show.title, show.romajiTitle, show.nativeTitle, ...(show.aliases || [])]
    .filter(Boolean)
    .forEach((t) => { const k = av1Key(t); if (k && !idx.has(k)) idx.set(k, show); });
  // Index the AnimeAV1 SLUG too, taken from the row id (or a card that already
  // carries one). Titles alone are not a stable join key: the latest-episodes
  // feed is keyed by AnimeAV1's own title, and enriching the catalogue replaces
  // that title with AniList's - "Otome Game Sekai wa Mob ni Kibishii Sekai desu 2"
  // became "Otomege Sekai wa Mob ni Kibishii Sekai desu 2". Both the title and
  // slug lookups in buildLatestEpisodesList then missed, so the rail fabricated a
  // SECOND, id-less av1-only card for a show already in the catalogue: the same
  // anime twice, and the fabricated one does not open.
  //
  // The slug never changes, so this join survives any renaming.
  const av1Slug = String(show.id || "").match(/animeav1-(.+)$/)?.[1] || show._av1Slug || "";
  if (av1Slug) { const k = av1Key(av1Slug); if (k) idx.set(k, show); }
}

function buildCatalogKeyIndex(shows = state.shows) {
  // render() can ask both the hero and Latest Episodes for the same join. With
  // 4,000+ titles, rebuilding this map for every carousel tick was one of the
  // largest avoidable main-thread costs. Catalog installs and metadata merges
  // replace state.shows, which naturally invalidates this reference cache.
  if (_catalogKeyIndex && _catalogKeyIndexShows === shows) return _catalogKeyIndex;
  const idx = new Map();
  for (const show of shows) indexCatalogKeys(idx, show);
  _catalogKeyIndex = idx;
  _catalogKeyIndexShows = shows;
  return idx;
}

function makeAv1OnlyShow(item) {
  const sourceImage = item.image || "";
  const identity = animeAv1LatestEpisodeIdentity(item) || { providerEpisodeId: 1, displayEpisode: 1 };
  const { providerEpisodeId, displayEpisode } = identity;
  const show = {
    id: `animeav1-${item.slug}`,
    title: item.title,
    romajiTitle: item.title,
    image: (item.tmdbPosterBorrowed ? "" : item.tmdbPoster) || item.coverImageLarge || animeAv1ArtworkVariant(sourceImage, "poster") || sourceImage,
    banner: item.banner || animeAv1ArtworkVariant(sourceImage, "backdrop") || "",
    coverImageLarge: item.coverImageLarge || "",
    tmdbBackdrop: item.tmdbBackdrop || "",
    carouselArtwork: item.carouselArtwork || null,
    confirmedNextAiringAt: item.confirmedNextAiringAt || null,
    broadcastDay: item.broadcastDay || "",
    broadcastTime: item.broadcastTime || "",
    broadcastTimezone: item.broadcastTimezone || "",
    tmdbPoster: item.tmdbPoster || "",
    tmdbPosterBorrowed: Boolean(item.tmdbPosterBorrowed),
    tmdbId: item.tmdbId || null,
    anilistId: item.anilistId || null,
    malId: item.malId || null,
    canonicalSeasonNumber: item.canonicalSeasonNumber,
    providerEpisodeOffset: Number(item.providerEpisodeOffset) || 0,
    episodeThumbnailFallback: item.episodeThumbnailFallback || "",
    year: item.year || "",
    score: item.score || null,
    duration: item.duration || "",
    studios: item.studios || [],
    countryOfOrigin: item.countryOfOrigin || "",
    episode: displayEpisode,
    latestAiredEp: displayEpisode,
    lastEpisodeAt: item.releasedAt || "",
    nextAiringEpisodeNumber: displayEpisode + 1,
    status: "RELEASING",
    source: "AnimeAV1",
    genre: "",
    genres: item.genres || [],
    colors: ["#8a5cff", "#211942"],
    description: item.description || "",
    animeAv1Slug: item.slug,
    sourceEpisodeIds: [providerEpisodeId],
    sourceEpisodeCount: displayEpisode,
    sourcePlayableEpisodeCount: 1,
    sourceInventoryChecked: true,
    sourceInventoryPartial: Number.isInteger(providerEpisodeId) && providerEpisodeId > 1,
    _av1Slug: item.slug,
    _av1Episode: displayEpisode,
    _av1ProviderEpisode: providerEpisodeId
  };
  if (Number(item.nextAiringAt) > 0 || Number(item.animeytScheduleAt) > 0 || item.broadcastDay) applyScheduleAiringFields(show, item);
  return show;
}

function registerAv1Show(show) {
  if (!state.av1Shows) state.av1Shows = new Map();
  if (!state.av1Shows.has(show.id)) state.av1Shows.set(show.id, show);
  return state.av1Shows.get(show.id);
}

function jojoLatestReleaseCard(show) {
  const scope = typeof SeasonNormalization !== "undefined" ? SeasonNormalization.jojoEntryScope?.(show) : null;
  if (!scope || ![6, 7].includes(scope.seasonNumber)) return show;
  const providerEpisodeId = parseEpisodeNumber(show._av1ProviderEpisode ?? show._av1Episode ?? show.episode);
  if (!(providerEpisodeId > scope.offset)) return show;
  if (scope.seasonNumber === 7) {
    const current = jojoPartShow(show, 1) || show;
    return { ...show, ...current, routeSlug: getShowSlug(current),
      title: "JoJo no Kimyou na Bouken: Steel Ball Run",
      romajiTitle: "JoJo no Kimyou na Bouken: Steel Ball Run",
      episode: providerEpisodeId, latestAiredEp: providerEpisodeId,
      sourceEpisodeCount: providerEpisodeId,
      _av1Episode: providerEpisodeId, _av1ProviderEpisode: providerEpisodeId,
      _av1Slug: show._av1Slug || show.animeAv1Slug || "",
      lastEpisodeAt: show.lastEpisodeAt || "",
      canonicalSeasonNumber: 7, canonicalSeasonPart: null };
  }
  const resolved = resolveJojoOpenTarget(show, { episodeNumber: providerEpisodeId - scope.offset,
    seasonNumber: scope.seasonNumber });
  const current = resolved?.show || show;
  const currentScope = SeasonNormalization.jojoEntryScope(current);
  const episode = providerEpisodeId - currentScope.offset;
  if (!(episode > 0 && episode <= currentScope.count)) return show;
  // Keep the provider's absolute ID while naming the batch users will open.
  return { ...show, ...current, episode, latestAiredEp: episode, _av1Episode: episode,
    sourceEpisodeCount: episode,
    _av1ProviderEpisode: providerEpisodeId, _av1Slug: show._av1Slug || show.animeAv1Slug || "",
    canonicalSeasonNumber: scope.seasonNumber, canonicalSeasonPart: currentScope.partNumber,
    lastEpisodeAt: show.lastEpisodeAt || "" };
}

function buildAnimeAv1ReleaseCards(limit = HOME_CARD_LIMIT, { applyUiFilters = true } = {}) {
  const av1 = state.av1Latest || [];
  if (!av1.length) return [];

  const idx = buildCatalogKeyIndex();
  const list = [];
  const usedIds = new Set();
  const usedTitles = new Set();
  // Same anime can arrive twice (two episode drops, or a catalog match plus an
  // AnimeAV1-only card for the same show) — dedupe by id AND by a season-aware
  // title key so the rail never shows the same anime twice.
  const titleKeyOf = (card) => normalizeTitle(getShowTitle(card) || card.title || "");

  for (const item of av1) {
    const match = [idx.get(av1Key(item.slug)), idx.get(av1Key(item.title))].find((candidate) => {
      if (!candidate) return false;
      // Franchise aliases may name a sequel whose provider page is still new.
      // Never attach that release to a different season's explicit source id.
      const slug = String(candidate.id || "").match(/animeav1-(.+)$/i)?.[1]
        || String(candidate.catalogAnimeId || "").match(/animeav1-(.+)$/i)?.[1]
        || candidate.animeAv1Slug || candidate._av1Slug || "";
      return !slug || av1Key(slug) === av1Key(item.slug);
    });
    const identity = animeAv1LatestEpisodeIdentity(item) || { providerEpisodeId: 1, displayEpisode: 1 };
    const { providerEpisodeId, displayEpisode } = identity;
    let card;
    if (match) {
      // Reuse the rich catalog card but show AnimeAV1's episode number + open target.
      card = {
        ...match,
        episode: displayEpisode,
        latestAiredEp: displayEpisode,
        lastEpisodeAt: item.releasedAt || match.lastEpisodeAt || "",
        nextAiringEpisodeNumber: displayEpisode + 1,
        status: match.status || "RELEASING",
        _av1Slug: item.slug,
        _av1Episode: displayEpisode,
        _av1ProviderEpisode: providerEpisodeId
      };
    } else {
      card = registerAv1Show(makeAv1OnlyShow(item));
      // Feed-only titles are registered once; a later release must update its
      // target rather than leaving the original episode on the carousel.
      card.episode = displayEpisode;
      card.latestAiredEp = displayEpisode;
      card._av1Episode = displayEpisode;
      card._av1ProviderEpisode = providerEpisodeId;
      card.lastEpisodeAt = item.releasedAt || card.lastEpisodeAt || "";
    }
    if (Number(item.nextAiringAt) > 0 || Number(item.animeytScheduleAt) > 0 || item.broadcastDay) applyScheduleAiringFields(card, item);
    if (item.carouselArtwork) card.carouselArtwork = item.carouselArtwork;
    if (item.tmdbBackdrop) card.tmdbBackdrop = item.tmdbBackdrop;
    if (item.confirmedNextAiringAt) card.confirmedNextAiringAt = item.confirmedNextAiringAt;
    if (item.broadcastDay) {
      card.broadcastDay = item.broadcastDay;
      card.broadcastTime = item.broadcastTime;
      card.broadcastTimezone = item.broadcastTimezone;
    }
    card = typeof jojoLatestReleaseCard === "function" ? jojoLatestReleaseCard(card) : card;
    const titleKey = titleKeyOf(card);
    if (usedIds.has(card.id) || (titleKey && usedTitles.has(titleKey))) continue;
    if (typeof AdultMode !== "undefined" && !AdultMode.matchesActiveCatalog(card)) continue;
    if (applyUiFilters && !matchesShowSearch(card)) continue;
    if (applyUiFilters && state.filter !== "all") {
      const matchesG = (card.genre && String(card.genre).toLowerCase() === state.filter.toLowerCase()) ||
        (Array.isArray(card.genres) && card.genres.some(g => String(g).toLowerCase() === state.filter.toLowerCase()));
      if (!matchesG) continue;
    }
    usedIds.add(card.id);
    if (titleKey) usedTitles.add(titleKey);
    list.push(card);
    if (list.length >= limit) break;
  }

  return list;
}

function buildLatestEpisodesList(limit = HOME_CARD_LIMIT) {
  if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) {
    return adultLatestEpisodeCards(limit);
  }
  const nowMs = Date.now();
  const releaseTimeOf = (show) => {
    const time = Date.parse(show?.lastEpisodeAt || "");
    return Number.isFinite(time) && time <= nowMs ? time : 0;
  };
  const feedCards = state.av1Latest?.length ? buildAnimeAv1ReleaseCards(limit) : [];
  const bootstrapObserved = (Array.isArray(state.bootstrapReleases) ? state.bootstrapReleases : [])
    .filter((show) => {
      if (state.search && !matchesShowSearch(show)) return false;
      if (state.filter && state.filter !== "all") {
        const filter = String(state.filter).toLowerCase();
        return String(show.genre || "").toLowerCase() === filter
          || (Array.isArray(show.genres) && show.genres.some((genre) => String(genre).toLowerCase() === filter));
      }
      return true;
    });
  const observedReleases = [...bootstrapObserved, ...latestEpisodeReleases(HOME_CARD_LIMIT)]
    .sort((left, right) => (Date.parse(right.lastEpisodeAt || "") || 0) - (Date.parse(left.lastEpisodeAt || "") || 0));
  const feedById = new Map(feedCards.map((show) => [String(show.id), show]));
  const feedBySlug = new Map(feedCards.filter((show) => show._av1Slug)
    .map((show) => [String(show._av1Slug), show]));
  const feedByTitle = new Map(feedCards.map((show) => [
    normalizeTitle(getShowTitle(show) || show.title || ""), show
  ]).filter(([title]) => title));
  const catalogIndex = typeof buildCatalogKeyIndex === "function"
    ? buildCatalogKeyIndex()
    : new Map();
  const list = [];
  const usedIds = new Set();
  const usedTitles = new Set();
  const titleKeyOf = (card) => normalizeTitle(getShowTitle(card) || card.title || "");
  const releaseEpisodeOf = (show = {}) => {
    const providerEpisodes = Array.isArray(show.sourceEpisodeIds)
      ? show.sourceEpisodeIds
        .map(Number)
        .filter((number) => Number.isFinite(number) && number >= 0)
        .map((number) => number === 0 ? 1 : number)
      : [];
    return Math.max(
      0,
      Number(show._av1Episode) || 0,
      Number(show.latestAiredEp || show.latestAiredEpisode) || 0,
      Number(show.sourceEpisodeCount) || 0,
      Number(show.episode) || 0,
      ...providerEpisodes
    );
  };
  const mergeObservedRelease = (observed, liveCard) => {
    if (!liveCard) return observed;
    const observedEpisode = releaseEpisodeOf(observed);
    const lastEpisodeAt = releaseTimeOf(observed) > releaseTimeOf(liveCard)
      ? observed.lastEpisodeAt : liveCard.lastEpisodeAt;
    if (observedEpisode <= releaseEpisodeOf(liveCard)) {
      return lastEpisodeAt === liveCard.lastEpisodeAt ? liveCard : { ...liveCard, lastEpisodeAt };
    }

    const providerIds = Array.isArray(observed.sourceEpisodeIds)
      ? observed.sourceEpisodeIds
        .map(Number)
        .filter((number) => Number.isFinite(number) && number >= 0)
        .sort((a, b) => a - b)
      : [];
    const matchingProviderId = providerIds.find((number) => (number === 0 ? 1 : number) === observedEpisode);
    const providerEpisodeId = matchingProviderId ?? observedEpisode;

    // The small live homepage feed can remain cached after the authoritative
    // daily schedule has seen a newer release. Keep the live card's source slug
    // and artwork, but never let it move a verified episode count backwards.
    return {
      ...liveCard,
      episode: observedEpisode,
      latestAiredEp: observedEpisode,
      nextAiringEpisodeNumber: observedEpisode + 1,
      sourceEpisodeCount: Math.max(Number(liveCard.sourceEpisodeCount) || 0, Number(observed.sourceEpisodeCount) || 0, observedEpisode),
      sourcePlayableEpisodeCount: Math.max(Number(liveCard.sourcePlayableEpisodeCount) || 0, Number(observed.sourcePlayableEpisodeCount) || 0),
      sourceEpisodeIds: providerIds.length ? providerIds : liveCard.sourceEpisodeIds,
      sourceInventoryPartial: providerIds.length
        ? observed.sourceInventoryPartial === true : liveCard.sourceInventoryPartial === true,
      totalEpisodes: Math.max(Number(liveCard.totalEpisodes) || 0, Number(observed.totalEpisodes) || 0, observedEpisode),
      lastEpisodeAt,
      _av1Episode: observedEpisode,
      _av1ProviderEpisode: providerEpisodeId
    };
  };
  const canonicalCatalogRelease = (observed = {}) => {
    if (!catalogIndex?.size) return null;
    const idSlug = String(observed.id || "").match(/animeav1-(.+)$/i)?.[1] || "";
    const siteSlug = String(observed.siteUrl || "").match(/animeav1\.com\/media\/([^/?#]+)/i)?.[1] || "";
    const identitySlugs = [observed.catalogAnimeId, observed.providerAnimeId]
      .map((value) => String(value || "").replace(/^animeav1-/i, ""));
    const observedSlug = idSlug || siteSlug || observed.animeAv1Slug || observed._av1Slug || "";
    const candidates = [
      observed.animeAv1Slug,
      observed._av1Slug,
      idSlug,
      siteSlug,
      ...identitySlugs,
      getShowTitle(observed),
      observed.title,
      observed.romajiTitle,
      observed.englishTitle
    ];
    for (const candidate of candidates) {
      const key = av1Key(candidate);
      if (!key) continue;
      const match = catalogIndex.get(key);
      if (!match) continue;
      const matchSlug = String(match.id || "").match(/animeav1-(.+)$/i)?.[1]
        || String(match.catalogAnimeId || "").match(/animeav1-(.+)$/i)?.[1]
        || match.animeAv1Slug || match._av1Slug || "";
      if (observedSlug && matchSlug && av1Key(observedSlug) !== av1Key(matchSlug)) continue;
      return match;
    }
    return null;
  };
  const openableObservedRelease = (observed) => {
    const titleKey = titleKeyOf(observed);
    const providerSlug = observed._av1Slug || observed.animeAv1Slug || "";
    const liveCard = feedBySlug.get(String(providerSlug))
      || feedById.get(String(observed.id)) || feedByTitle.get(titleKey);
    const canonicalCard = liveCard || canonicalCatalogRelease(observed);
    if (canonicalCard) return mergeObservedRelease(observed, canonicalCard);

    // A release can reach the static homepage snapshot before the daily full
    // catalog. Keep that genuinely new card usable through the same side registry
    // as live AnimeAV1-only entries instead of rendering a link whose intercepted
    // click has no matching show object.
    return typeof registerAv1Show === "function" ? registerAv1Show(observed) : observed;
  };
  const add = (show) => {
    if (!show || list.length >= limit) return;
    show = typeof jojoLatestReleaseCard === "function" ? jojoLatestReleaseCard(show) : show;
    const id = String(show.id || "");
    const titleKey = titleKeyOf(show);
    if ((id && usedIds.has(id)) || (titleKey && usedTitles.has(titleKey))) return;
    if (id) usedIds.add(id);
    if (titleKey) usedTitles.add(titleKey);
    list.push(show);
  };

  // Merge before limiting the rail: a full saved snapshot must not crowd out
  // live-only premieres. Recent specials remain available after leaving the feed.
  const recentCutoff = nowMs - (21 * 24 * 60 * 60 * 1000);
  const recentCards = observedReleases
    .filter((show) => releaseTimeOf(show) >= recentCutoff)
    .map(openableObservedRelease);
  [...recentCards, ...feedCards]
    .sort((left, right) => releaseTimeOf(right) - releaseTimeOf(left))
    .forEach(add);

  // Top up with the remaining airing-based list if the merged feed is short.
  if (list.length < limit && !state.search) {
    for (const show of observedReleases) {
      add(openableObservedRelease(show));
      if (list.length >= limit) break;
    }
  }
  return list;
}

const ANIMEAV1_LATEST_CACHE_KEY = "zenkaitv-av1-latest-cache";
const ANIMEAV1_LATEST_CACHE_AT_KEY = "zenkaitv-av1-latest-cache-at";

function readAnimeAv1LatestCache() {
  for (const storageName of ["localStorage", "sessionStorage"]) {
    let storage;
    try { storage = globalThis[storageName]; } catch { continue; }
    if (!storage) continue;
    try {
      const cached = storage.getItem(ANIMEAV1_LATEST_CACHE_KEY);
      if (!cached) continue;
      return {
        items: JSON.parse(cached),
        cachedAt: Number(storage.getItem(ANIMEAV1_LATEST_CACHE_AT_KEY)) || 0
      };
    } catch {
      // A full or disabled storage area must not block the in-memory feed.
    }
  }
  return null;
}

function writeAnimeAv1LatestCache(items, cachedAt) {
  const encoded = JSON.stringify(items);
  for (const storageName of ["localStorage", "sessionStorage"]) {
    let storage;
    try { storage = globalThis[storageName]; } catch { continue; }
    if (!storage) continue;
    try {
      storage.setItem(ANIMEAV1_LATEST_CACHE_KEY, encoded);
      storage.setItem(ANIMEAV1_LATEST_CACHE_AT_KEY, String(cachedAt));
      return true;
    } catch {
      try {
        storage.removeItem(ANIMEAV1_LATEST_CACHE_KEY);
        storage.removeItem(ANIMEAV1_LATEST_CACHE_AT_KEY);
      } catch {
        // Continue to the next storage area.
      }
    }
  }
  return false;
}

async function loadAnimeAv1Latest(force = false) {
  if (state.av1LatestLoading) return;

  // 1. Try to load from localStorage cache first if state is empty
  if (!state.av1Latest || !state.av1Latest.length) {
    try {
      const cached = readAnimeAv1LatestCache();
      if (cached?.items) {
        state.av1Latest = cached.items;
        state.av1LatestAt = cached.cachedAt;
        reconcileAnimeAv1LatestInventory(state.av1Latest, state.shows);
        // Paint immediately with cached data. Deeper metadata hydration is
        // delayed by scheduleVisibleMetadataWarm so it cannot compete with
        // the hero and first visible row during Speed Index measurement.
        render();
        scheduleVisibleMetadataWarm();
      }
    } catch (e) {
      console.warn("Failed to load av1-latest cache:", e);
    }
  }

  // 2. Decide if we need to fetch fresh data
  // Older clients cached this feed before it carried release timestamps. Treat
  // that one legacy shape as stale so the first post-update render can order the
  // rail by real provider times instead of inferred schedule slots.
  const hasReleaseTimes = state.av1Latest?.some((item) => Number.isFinite(Date.parse(item?.releasedAt || "")));
  const fresh = state.av1Latest?.length && hasReleaseTimes
    && Date.now() - (state.av1LatestAt || 0) < 5 * 60 * 1000;
  if (fresh && !force) return;

  state.av1LatestLoading = true;
  try {
    // The hero line-up comes from this gateway-cached feed; do not hold it (and
    // the hero artwork request that follows) behind the health round trip.
    const res = await fetchWithTimeout("/api/animeav1/latest", { optimisticRead: true }, 9000);
    if (!res.ok) throw new Error(`AnimeAV1 latest HTTP ${res.status}`);
    const json = await res.json();
    if (Array.isArray(json.items) && json.items.length) {
      const previous = state.av1Latest || [];
      const items = keepFirstReleaseTimes(json.items, previous);
      const isChanged = releaseFeedSignature(previous) !== releaseFeedSignature(items);
      // The first answer of a visit is the page loading; only later ones bring news.
      const isLive = state.av1LatestLive === true && typeof NewEpisodes !== "undefined";
      const arrivals = isLive ? NewEpisodes.arrivalsIn(items, previous) : [];
      state.av1LatestLive = true;
      state.av1Latest = items;
      state.av1LatestAt = Date.now();
      reconcileAnimeAv1LatestInventory(state.av1Latest, state.shows);

      // Keep the memory update even when a device has exhausted localStorage.
      // sessionStorage is a reload-safe fallback with an independent quota.
      writeAnimeAv1LatestCache(items, state.av1LatestAt);

      if (isChanged) {
        if (isLive) keepCarouselSlide();
        else resetReleaseCarouselLineup();
        if (arrivals.length) {
          NewEpisodes.receive(arrivals);
          renderNow();
          NewEpisodes.show();
        } else {
          render();   // repaint the rail in AnimeAV1 order
        }
        scheduleVisibleMetadataWarm();
      }
    }
  } catch (err) {
    console.error("Failed to fetch fresh av1-latest:", err);
  } finally {
    state.av1LatestLoading = false;
  }
}

// The provider only says "1 hour ago", so the same release gets a new time with every
// answer. The earliest one is the closest to the truth, and it keeps the order still.
function keepFirstReleaseTimes(items, previous = []) {
  const known = new Map(previous.map((item) => [`${item.slug}:${item.episode}`, Date.parse(item.releasedAt || "")]));
  return items.map((item) => {
    const first = known.get(`${item.slug}:${item.episode}`);
    return first < Date.parse(item.releasedAt || "") ? { ...item, releasedAt: new Date(first).toISOString() } : item;
  });
}

function releaseFeedSignature(items = []) {
  return JSON.stringify(items.map((item) => ({ ...item, releasedAt: undefined })));
}

// @part js/artwork.js

// @part js/carousel.js

// @part js/anime-details.js

// @part js/routes.js


function getStableShowHue(show = {}) {
  const str = String(show.id || show.title || "");
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  return Math.abs(hash) % 360;
}

// Latino dub is parked: flip to true to bring back the pill, toggle, prompt and setting.
const LATINO_DUB_ENABLED = false;

function showHasLatinoDub(show = {}) {
  if (!LATINO_DUB_ENABLED) return false;
  return show.hasLatinoDub === true && Number(show.latinoEpisodeCount || 0) > 0;
}

function cardTemplate(show, index = 0) {
  const isFavorite = isFavoriteShow(show);
  const colors = Array.isArray(show.colors) && show.colors.length >= 2 ? show.colors : ["#00d2ff", "#251d47"];
  const rawTitle = getShowTitle(show);
  const title = escapeHtml(rawTitle);
  const showHue = getStableShowHue(show);
  const artStyle = `--thumb-a: ${colors[0]}; --thumb-b: ${colors[1]}; --episode-hue: ${showHue}`;
  const meta = show._weeklyRank
    ? (state.appLanguage === "es" ? "Episodio " : "Episode ") + show._adultReleaseEpisode
    : cardMeta(show, isFavorite);
  const target = getCardTarget(show);
  const sourceIntentSlug = String(show._av1Slug || show.animeAv1Slug || "").trim();
  const sourceIntentEpisode = show._av1ProviderEpisode;
  const sourceIntentAttrs = sourceIntentSlug
    ? ` data-open-provider-slug="${escapeHtml(sourceIntentSlug)}"${sourceIntentEpisode !== undefined && sourceIntentEpisode !== null ? ` data-open-provider-episode="${escapeHtml(String(sourceIntentEpisode))}"` : ""}`
    : "";
  const posterCandidates = show._shelfImage
    ? [...new Set([show._shelfImage, ...getCardPosterCandidates(show)])]
    : getCardPosterCandidates(show);
  const adultPosterOptions = (url) => (
    isAdultCatalogShow(show) && /^https:\/\/static\.underhentai\.net\//i.test(String(url || ""))
      ? { aspectRatio: 2 / 3, fit: "cover" }
      : null
  );
  const deliverPoster = (url, width, forceProxy = false) => {
    const options = adultPosterOptions(url);
    return imageDeliveryUrl(
      url,
      width,
      90,
      options ? Math.round(width / options.aspectRatio) : 0,
      options?.fit || "",
      forceProxy
    );
  };
  const deliveredCandidates = [...new Set(posterCandidates.flatMap((url) => {
    const delivered = deliverPoster(url, 400);
    const raw = String(url || "").trim();
    const isAnimeAv1Cover = /^https:\/\/cdn\.animeav1\.com\/covers\//i.test(raw);
    if (delivered === raw) {
      const proxyFallback = deliverPoster(url, 400, true);
      return proxyFallback && proxyFallback !== raw ? [raw, proxyFallback] : [raw];
    }
    // AnimeAV1 covers are already tiny, card-sized JPEGs. Loading them directly
    // is faster and avoids making every phone poster depend on a serverless image
    // resize. Proxied hosts still retain the original, while direct CDN hosts
    // retain a forced proxy fallback so either delivery path can recover.
    return isAnimeAv1Cover ? [raw, delivered] : [delivered, raw];
  }).filter(Boolean))];
  const posterUrl = deliveredCandidates[0] || "";
  // Per-device poster sizing: a small card needs ~200px on a phone but ~400px on
  // a retina desktop. srcset lets the browser pick, keeping cards crisp on every
  // screen while mobile downloads far fewer bytes.
  const directAnimeAv1Cover = /^https:\/\/cdn\.animeav1\.com\/covers\//i.test(String(posterCandidates[0] || ""));
  const leadingPosterOptions = adultPosterOptions(posterCandidates[0]);
  let posterSrcSet = posterCandidates.length && !directAnimeAv1Cover
    ? imageDeliverySrcSet(posterCandidates[0], [200, 280, 360, 400, 480], 90, leadingPosterOptions || {})
    : "";
  // A 1x laptop draws this card at ~150px: w185 covers it for under half of w342,
  // and the hero strip already downloads that same file for the same titles.
  // A denser screen needs more pixels than that, and older Chromium versions
  // would still settle for w185 there if it were offered.
  if ((window.devicePixelRatio || 1) <= 1
    && /^https:\/\/image\.tmdb\.org\/t\/p\/w342\/\S+ 342w,/.test(posterSrcSet)) {
    posterSrcSet = `${posterSrcSet.split(" ")[0].replace("/w342/", "/w185/")} 185w, ${posterSrcSet}`;
  }
  const srcsetAttr = posterSrcSet
    // 30vw described the 120px home-rail card only. The Library/Favorites phone
    // grid is 2 columns of ~46vw, and under-hinting there picks a 280w file for a
    // 340px slot, which looks soft. The home rails step up one rung in exchange.
    // The wider bands follow the grid's own column steps.
    // A TV always shows seven across, and unpacking a picture larger than that is what
    // made it stutter.
    ? ` sizes="${document.documentElement?.classList?.contains("tv") ? "12vw" : "(max-width: 760px) 46vw, (max-width: 900px) 17.5vw, (max-width: 1024px) 21vw, (max-width: 1440px) 11.5vw, 14vw"}" srcset="${escapeHtml(posterSrcSet)}"`
    : "";
  const fallbackData = deliveredCandidates.length
    ? ` data-image-fallbacks="${escapeHtml(encodeURIComponent(JSON.stringify(deliveredCandidates)))}" data-image-fallback-index="0"`
    : "";
  // Above-the-fold posters load eagerly, but the hero remains the only
  // high-priority image so LCP is not delayed by a dozen competing card fetches.
  const eager = !show._adultShelf && Number(index) < 7;
  // Above-the-fold posters were eager but had no priority hint, so they queued
  // behind lazy/low-priority artwork. Mark them high so the first visible row
  // paints as early as possible.
  const loadingAttrs = eager
    ? `loading="eager" fetchpriority="high"`
    : `loading="lazy" fetchpriority="low"`;
  const image = posterUrl
    ? `
        <span class="art-sheen" aria-hidden="true"></span>
        <img referrerpolicy="no-referrer" class="thumb-poster" src="${escapeHtml(posterUrl)}" alt="" width="240" height="360" ${loadingAttrs} decoding="async"${srcsetAttr}${fallbackData}>
      `
    : `
        <span class="poster-placeholder" aria-hidden="true">
          <span class="poster-placeholder-mark">Z</span>
        </span>
      `;
  const label = typeof splitCardTitle === "function" ? splitCardTitle(getShowTitle(show), state.appLanguage) : { name: getShowTitle(show), season: "" };
  return `
    <a class="show-card focusable" href="${escapeHtml(animePathForShow(show))}" style="--card-index: ${index}" data-open-show="${escapeHtml(show.id)}" data-open-season="${target.seasonNumber}" data-open-episode="${target.episodeNumber}"${sourceIntentAttrs} aria-label="Open ${title}${show._adultReleaseEpisode ? ", " + cardEpisodeLabel(show) : ""}">
      <span class="thumb-art" style="${artStyle}" data-artwork-title="${title}">
        ${image}
        ${showHasLatinoDub(show) ? '<span class="latino-pill">LATINO</span>' : ""}
        ${show._weeklyRank
          ? `<span class="adult-position" aria-hidden="true">${String(show._weeklyRank).padStart(2, "0")}</span>`
          : typeof NewEpisodes !== "undefined" && NewEpisodes.isNewOnCard(show)
          ? `<span class="episode-pill is-new"><b>${state.appLanguage === "es" ? "Nuevo" : "New"}<i aria-hidden="true"> \u00b7 </i></b>${cardKind(show) === "movie" ? cardEpisodeLabel(show) : `EP ${cardEpisodeNumber(show)}`}</span>`
          : `<span class="episode-pill" data-kind="${cardKind(show)}">${cardEpisodeLabel(show)}</span>`}
        ${show._viewLabel ? `<span class="adult-views"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.7-7 10-7 10 7 10 7-3.7 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>${escapeHtml(show._viewLabel)}</span>` : ""}
      </span>
      <span>
        <span class="show-title" title="${title}">${escapeHtml(label.name)}</span>
        <span class="show-meta">${label.season ? `<b>${escapeHtml(label.season)}</b>${meta ? " \u00b7 " : ""}` : ""}${escapeHtml(meta)}</span>
      </span>
    </a>
  `;
}

// Episode number to SHOW on a card/badge: for airing series this is the latest
// AIRED episode (not the planned total — Jikan overwrites that in the merge),
// for finished series it's the real total. Falls back gracefully.
function cardEpisodeNumber(show = {}) {
  if (show._adultReleaseEpisode) return show._adultReleaseEpisode;
  const status = String(show.status || "").toUpperCase();
  // "RELEASING" (AniList) / "Currently Airing" (Jikan) = airing. Must NOT match
  // "Finished Airing", so don't use a loose includes("AIRING").
  const airing = status.includes("RELEASING") || status.includes("CURRENTLY AIRING") || status === "AIRING";
  const latest = Number(show.latestAiredEp || show.latestAiredEpisode || 0);
  const next   = Number(show.nextAiringEpisodeNumber || show.nextAiringEp || 0);
  const source = Number(
    show.sourceEpisodeCount
    || show.playableEpisodeCount
    || show.franchiseEpisodeCount
    || (Array.isArray(show.episodes) ? show.episodes.length : 0)
    || 0
  );
  const total  = Number(
    show.totalEpisodes
    || show.anilistEpisodeCount
    || show.episodeCount
    || show.episodesCount
    || 0
  );
  const ep     = Number(show.episode);
  if (airing) {
    if (Number.isFinite(latest) && latest > 0) return latest;
    if (Number.isFinite(next) && next > 1) return next - 1;
    // Prefer the provider routes observed by the daily source probe. This is a
    // current episode count, while totalEpisodes can still be a planned value.
    if (Number.isFinite(source) && source > 0) return source;
    if (Number.isFinite(ep) && ep > 0) return ep;
    if (Number.isFinite(total) && total > 0) return total;
    return 0;
  }
  if (Number.isFinite(source) && source > 0) return source;
  if (Number.isFinite(total) && total > 0) return total;
  if (Number.isFinite(ep) && ep > 0) return ep;
  if (Number.isFinite(latest) && latest > 0) return latest;
  return 0;
}

function cardEpisodeLabel(show = {}) {
  const n = cardEpisodeNumber(show);
  // A film or an OVA says what it is; how many episodes only matters when there are more.
  const kind = cardKind(show);
  if (kind !== "main") return kind !== "movie" && n > 1 ? `${workKindWord(kind)} \u00b7 ${n} EP` : workKindWord(kind);
  return n > 0 ? `EP ${n}` : "EP TBA";
}

// The adult catalog is all OVAs: saying it on every card would tell nothing.
function cardKind(show = {}) {
  return typeof workKind !== "function" || show._adultReleaseEpisode || isAdultCatalogShow(show) ? "main" : workKind(show);
}

function getCardTarget(show) {
  if (show._adultReleaseEpisode) return { seasonNumber: 1, episodeNumber: show._adultReleaseEpisode };
  const feedEpisode = parseEpisodeNumber(show._av1Episode);
  const seasonNumber = feedEpisode !== null && Number(show.canonicalSeasonNumber) > 0
    ? Number(show.canonicalSeasonNumber)
    : extractSeasonNumber(show.title, 1);
  const scope = typeof SeasonNormalization !== "undefined" ? SeasonNormalization.jojoEntryScope?.(show) : null;
  // Library cards name one batch; only an explicit release may target a later batch.
  const episodeNumber = feedEpisode !== null && feedEpisode > 0
    ? feedEpisode : Math.min(cardEpisodeNumber(show), Number(scope?.count) || Infinity);
  return {
    seasonNumber,
    episodeNumber: episodeNumber > 0 ? episodeNumber : ""
  };
}

// The episode is already on the artwork, so the line below only says what the
// title is and how it is rated.
function cardMeta(show) {
  const genre = String(show.genre || "").toLowerCase().replace(/(^|[\s-])\p{L}/gu, (letter) => letter.toUpperCase());
  const pieces = [typeof catalogWord === "function" ? catalogWord(genre) : genre].filter(Boolean);
  if (show.score) pieces.push(`${show.score}%`);
  if (isAdultCatalogShow(show) && show.year) pieces.push(String(show.year));
  return pieces.join(" · ");
}

// Draws the row again around the cards that are still right: they keep their element, so
// their picture, their focus and their place in an animation are not lost.
function replaceCardsKeeping(container, list, keys) {
  const kept = new Map([...container.children].filter((card) => card._cardKey).map((card) => [card._cardKey, card]));
  const focusedId = container.contains(document.activeElement) ? document.activeElement.dataset.openShow : "";
  const holder = document.createElement("template");
  const cards = list.map((show, index) => {
    const old = kept.get(keys[index]);
    if (old) {
      old.style.setProperty("--card-index", index);
      old.classList.add("is-settled");
      return old;
    }
    holder.innerHTML = cardTemplate(show, index);
    return holder.content.querySelector(".show-card");
  });
  const wanted = new Set(cards);
  [...container.childNodes].forEach((node) => { if (!wanted.has(node)) node.remove(); });
  cards.forEach((card, index) => {
    if (container.children[index] !== card) container.insertBefore(card, container.children[index] || null);
  });
  if (focusedId && !container.contains(document.activeElement)) {
    cards.find((card) => card.dataset.openShow === focusedId)?.focus({ preventScroll: true });
  }
}

function renderCards(container, list, options = {}) {
  if (!container) return;
  // Skip redundant repaints. render() runs on many background events (catalog
  // enrichment, trailer lookups, route syncs); re-writing identical cards replays
  // the staggered entrance animation and reloads every <img>, which reads as a
  // flash/"blink". Only touch the DOM when the cards (order + badge + favourite
  // state + available poster art) actually change.
  const keys = list
    .map((show) => {
      const posterKey = [show._shelfImage || getCardPosterCandidates(show)[0], show._weeklyRank, show._viewLabel].join(":");
      const favorite = isFavoriteShow(show);
      const isNew = typeof NewEpisodes !== "undefined" && NewEpisodes.isNewOnCard(show);
      return `${show.id}:${getShowTitle(show)}:${isNew ? "new " : ""}${cardEpisodeLabel(show)}:${favorite ? 1 : 0}:${showHasLatinoDub(show) ? 1 : 0}:${cardMeta(show, favorite)}:${posterKey}`;
    });
  const signature = keys.join("|");
  const previousSignature = container.dataset.cardsSig || "";
  const previousCount = Number(container.dataset.cardsCount || 0);
  if (previousSignature === signature) {
    return { changed: false, appendedFrom: list.length };
  }

  const renderedCards = container.querySelectorAll(":scope > .show-card").length;
  const canAppend = previousSignature
    && !container.classList.contains("is-skeleton-loading")
    && previousCount > 0
    && previousCount === renderedCards
    && previousCount < list.length
    && signature.startsWith(`${previousSignature}|`);

  if (canAppend) {
    const newCards = list
      .slice(previousCount)
      .map((show, index) => cardTemplate(show, previousCount + index))
      .join("");
    const sentinel = container.querySelector(":scope > .library-scroll-sentinel");
    if (sentinel) sentinel.insertAdjacentHTML("beforebegin", newCards);
    else container.insertAdjacentHTML("beforeend", newCards);
    container.dataset.cardsSig = signature;
    container.dataset.cardsCount = String(list.length);
    syncCompletedArtwork(container);
    return { changed: true, appendedFrom: previousCount };
  }

  container.dataset.cardsSig = signature;
  container.dataset.cardsCount = String(list.length);
  container.classList.remove("is-skeleton-loading");
  if (options.keep && previousCount > 0) replaceCardsKeeping(container, list, keys);
  else container.innerHTML = list.map((show, index) => cardTemplate(show, index)).join("");
  if (options.keep) [...container.children].forEach((card, index) => { card._cardKey = keys[index]; });
  syncCompletedArtwork(container);
  return { changed: true, appendedFrom: 0 };
}

function renderSkeletonCards(container, count = 7) {
  if (!container) return;
  const signature = `skeleton:${count}`;
  if (container.dataset.cardsSig === signature && container.classList.contains("is-skeleton-loading")) return;
  container.dataset.cardsSig = signature;
  container.dataset.cardsCount = "0";
  container.classList.add("is-skeleton-loading");
  container.innerHTML = Array.from({ length: count }, (_, index) => `
    <div class="show-card skeleton-card" style="--card-index: ${index}" aria-hidden="true">
      <span class="thumb-art"></span>
      <span>
        <span class="show-title"></span>
        <span class="show-meta"></span>
      </span>
    </div>
  `).join("");
}

// @part js/schedule.js

// @part js/fallback-sources.js

function isAniPubShow(show) {
  return String(show?.source || "").toLowerCase().includes("anipub") || String(show?.id || "").includes("anipub");
}

// render() is debounced to 80ms but still fires ~12x/sec while the catalog
// enriches, and this used to rewrite every add-on rail on every one of those
// passes - even when the produced HTML was byte-identical. Each rewrite threw
// away every <img> and built a new one, so the poster repainted the dark "Z"
// placeholder and restarted the loading sheen before its (already cached)
// bitmap decoded. Many times a second, across whole rails, that is the
// flashing on the home page. Every sibling renderer already memoizes this way.
let _addonSectionsHtml = null;

// Home shelves drawn from the regular catalogue that is already in memory: no
// extra request. They are rebuilt only when the line-up can really differ, since
// render() runs many times while the catalogue is being enriched.
const DISCOVER_SHELF_SIZE = 20;
let _discoverKey = "";
let _discoverReady = null;

function discoverFranchiseKey(show) {
  return getShowTitle(show).toLowerCase()
    .replace(/\b(?:season|part|cour)\s*\d+|\b\d+(?:st|nd|rd|th)\s+season\b|\b(?:ii|iii|iv|v)\b|\b(?:movie|ova|ona|special)\b/g, " ")
    .split(/[:\u2013\u2014]| - /)[0].replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function discoverShelves(shows) {
  const ranked = shows
    .filter((show) => Number(show.score) > 0)
    .sort((a, b) => Number(b.score) - Number(a.score));
  const used = new Set();
  const take = (matches) => {
    const items = [];
    for (const show of ranked) {
      if (items.length === DISCOVER_SHELF_SIZE) break;
      const key = discoverFranchiseKey(show) || String(show.id);
      // The pictures are worked out only for the titles that reach a shelf.
      if (used.has(key) || !matches(show) || !getCardPosterCandidates(show).length) continue;
      used.add(key);
      items.push(show);
    }
    return items;
  };
  const shelves = [{ id: "top", title: t("topRated"), items: take(() => true) }];
  for (const genre of ["action", "fantasy", "romance", "comedy"]) {
    shelves.push({ id: genre, genre, title: t(genre), items: take((show) => showGenres(show).includes(genre)) });
  }
  return shelves.filter((shelf) => shelf.items.length >= 6);
}

// Only use measured episode rankings. Associate a row with a known series
// before rendering it, so a changed slug cannot add a second catalog title.
let adultRankData = null;
let adultRankRequest = null;
let adultRanksAfter = 0;
let adultRankFailed = false;

function joinAdultRankings(shows, data, kind, limit) {
  const episodes = new Map();
  for (const show of shows) {
    for (const ep of show.veoEpisodes || []) episodes.set(ep.slug, { show, ep });
  }
  const seen = new Set();
  const result = [];
  for (const row of data[kind] || []) {
    const match = episodes.get(row.slug);
    if (!match) continue;
    const { show, ep } = match;
    const key = AdultSourceAdapter.titleKey(show.title).replace(/\s+/g, "") || show.id;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(Object.assign(Object.create(show), {
      _adultCatalogShow: show, _adultReleaseEpisode: ep.number,
      _adultShelf: kind, _weeklyRank: kind === "weekly" ? result.length + 1 : 0,
      _shelfImage: kind === "weekly" ? ep.backdrop || show.highQualityBackground || show.banner : ep.poster,
      _viewLabel: row.views
    }));
    if (result.length >= limit) break;
  }
  return result;
}

function renderAdultShelves(latest) {
  const root = document.querySelector("#adultRankings");
  const section = document.querySelector("#latest");
  if (!root || !section) return;
  const enabled = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const es = state.appLanguage === "es";
  section.classList.toggle("adult-shelf", enabled);
  if (!enabled) {
    root.replaceChildren();
    section.classList.remove("is-expanded");
    section.querySelector(".shelf-more")?.remove();
    section.querySelector("h2").textContent = t("latestEpisodes");
    return;
  }
  if (!latest.length && !state.shows.some(AdultMode.isSourceContent)) {
    section.querySelector(".shelf-more")?.remove();
    root.innerHTML = '<div class="empty-state" role="status"><strong></strong><span></span><button class="focusable" type="button"></button></div>';
    const empty = root.firstElementChild;
    showCatalogRetry(empty);
    empty.querySelector("button").onclick = retryAdultLibrary;
    return;
  }
  if (!adultRankRequest && Date.now() >= adultRanksAfter) {
    adultRanksAfter = Date.now() + 60000;
    adultRankFailed = false;
    adultRankRequest = fetchWithTimeout("/api/adult/veohentai/rankings", { cache: "default" }, 9000)
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (!Array.isArray(data?.weekly) || !Array.isArray(data.popular)) throw new Error("Missing rankings");
        if (data.weekly.length || data.popular.length) {
          adultRankData = data;
          adultRanksAfter = Date.now() + (data.weekly.length && data.popular.length ? 1800000 : 60000);
        } else adultRankFailed = true;
      }).catch(() => { adultRankFailed = true; }).finally(() => {
        adultRankRequest = null;
        if (state.route === "home" && AdultMode.isEnabled()) render();
      });
  }
  const heading = (band, grid, title) => {
    const header = band.querySelector(".section-heading");
    header.querySelector("h2").textContent = title;
    band.setAttribute("aria-label", title);
    if (header.dataset.shelfLanguage === state.appLanguage && header.querySelector(".shelf-more")) return;
    header.dataset.shelfLanguage = state.appLanguage;
    for (const arrow of band.querySelectorAll(".rail-arrow")) {
      const prev = arrow.dataset.scrollDir === "-1";
      const action = prev ? (es ? "Anterior" : "Previous") : (es ? "Siguiente" : "Next");
      arrow.setAttribute("aria-label", action + " · " + title);
    }
    header.querySelector(".shelf-more")?.remove();
    const more = document.createElement("button");
    more.className = "shelf-more focusable";
    more.type = "button";
    more.setAttribute("aria-controls", grid.id);
    header.appendChild(more);
    const update = () => {
      const open = band.classList.contains("is-expanded");
      more.setAttribute("aria-expanded", String(open));
      more.textContent = open ? (es ? "Ver menos" : "Show less") : t("seeAll");
      more.setAttribute("aria-label", more.textContent + " · " + title);
    };
    more.onclick = () => {
      band.classList.toggle("is-expanded");
      grid.scrollLeft = 0;
      update();
      refitAfterRender();
      refreshFocusables();
    };
    update();
  };
  heading(section, latestGrid, es ? "Episodios recientes" : "Latest Episodes");
  if (!adultRankData && adultRankFailed) {
    root.innerHTML = `<div class="empty-state" role="status">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V9m8 11V4m8 16v-7"/></svg>
      <strong>${es ? "Clasificaciones no disponibles" : "Rankings unavailable"}</strong>
      <span>${es ? "No pudimos cargar las listas de popularidad. Vuelve a intentarlo." : "We couldn't load the charts. Try again."}</span>
      <button class="focusable" type="button">${es ? "Reintentar" : "Try again"}</button></div>`;
    root.querySelector("button").onclick = () => { adultRanksAfter = 0; render(); };
    return;
  }
  root.querySelector(".empty-state")?.remove();
  const views = new Map([...(adultRankData?.popular || []), ...(adultRankData?.recent || [])].map(row => [row.slug, row.views]));
  latest.forEach((card, index) => {
    const ep = card.veoEpisodes?.find(entry => entry.number === card._adultReleaseEpisode);
    if (ep) latest[index] = Object.assign(Object.create(card), { _viewLabel: views.get(ep.slug), _shelfImage: ep.poster });
  });
  const shows = visibleShows();
  for (const [kind, limit, title] of [
    ["weekly", 10, es ? "Top 10 de la semana" : "Top 10 this week"],
    ["popular", 36, es ? "Más vistos" : "Most watched"]
  ]) {
    const cards = adultRankData ? joinAdultRankings(shows, adultRankData, kind, limit) : [];
    let band = root.querySelector("." + kind);
    if (!cards.length && adultRankData) { band?.remove(); continue; }
    if (!band) {
      band = document.createElement("section");
      band.className = "content-band discover-band adult-shelf " + kind;
      band.innerHTML = `<div class="section-heading"><h2></h2></div><div class="rail-shell">
        <button type="button" class="rail-arrow rail-arrow-left focusable" data-scroll-rail="adult-${kind}" data-scroll-dir="-1">‹</button>
        <div class="poster-grid" id="adult-${kind}"></div>
        <button type="button" class="rail-arrow rail-arrow-right focusable" data-scroll-rail="adult-${kind}" data-scroll-dir="1">›</button>
      </div>`;
      if (kind === "weekly") root.prepend(band);
      else root.appendChild(band);
    }
    const grid = band.querySelector(".poster-grid");
    heading(band, grid, title);
    band.querySelector(".shelf-more").hidden = cards.length < 2;
    grid.setAttribute("aria-busy", String(!adultRankData));
    if (adultRankData) renderCards(grid, cards);
    else renderSkeletonCards(grid, Math.min(limit, 12));
  }
}

function discoverKey(shows, tier) {
  return [shows.length, tier, state.appLanguage, getShowTitle(shows[0] || {})].join("|");
}

function discoverShelfHtml({ id, genre, title, items }) {
  return `
    <section class="content-band discover-band" aria-label="${escapeHtml(title)}">
      <div class="section-heading">
        <h2>${escapeHtml(title)}</h2>
        ${genre ? `<button class="shelf-more focusable" type="button" data-discover-genre="${genre}" aria-label="${escapeHtml(`${t("seeAll")}: ${title}`)}">${t("seeAll")}</button>` : ""}
      </div>
      <div class="rail-shell">
        <button class="rail-arrow rail-arrow-left focusable" data-scroll-rail="discover-${id}" data-scroll-dir="-1" aria-label="Scroll ${escapeHtml(title)} left">‹</button>
        <div class="poster-grid" id="discover-${id}">${items.map((show, index) => cardTemplate(show, index + 7)).join("")}</div>
        <button class="rail-arrow rail-arrow-right focusable" data-scroll-rail="discover-${id}" data-scroll-dir="1" aria-label="Scroll ${escapeHtml(title)} right">›</button>
      </div>
    </section>`;
}

// The shelves of a catalog that is still on its way in, written out one by one, so that
// the moment it is swapped in has nothing left to work out.
async function prepareDiscoverRails(shows) {
  if (!document.querySelector("#discoverRails")) return;
  await yieldToViewer();
  const shelves = discoverShelves(typeof AdultMode === "undefined" ? shows : AdultMode.filterCatalog(shows));
  const html = [];
  for (const shelf of shelves) {
    await yieldToViewer();
    html.push(discoverShelfHtml(shelf));
  }
  _discoverReady = { key: discoverKey(shows, "full"), html: html.join("") };
}

function renderDiscoverRails() {
  const host = document.querySelector("#discoverRails");
  if (!host) return;
  const unavailable = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  if (unavailable || state.isLoadingCatalog) {
    if (unavailable && _discoverKey) {
      host.replaceChildren();
      document.querySelector("#trailerRail")?.replaceChildren();
      _discoverKey = "";
    }
    return;
  }
  const key = discoverKey(state.shows, state.catalogTier);
  if (key === _discoverKey) return;
  _discoverKey = key;
  const ready = _discoverReady?.key === key ? _discoverReady.html : null;
  _discoverReady = null;
  if (typeof VideoPreviews !== "undefined") {
    VideoPreviews.renderShelf().catch(() => {});
  }
  host.innerHTML = ready ?? discoverShelves(catalogShows()).map(discoverShelfHtml).join("");
  host.querySelectorAll("[data-discover-genre]").forEach((button) => {
    button.addEventListener("click", () => {
      state.libraryGenre = button.dataset.discoverGenre;
      const select = document.querySelector("#libraryGenreFilter");
      if (select) select.value = state.libraryGenre;
      setRoute("library");
    });
  });
  syncCompletedArtwork(host);
}

function renderAddonSections() {
  if (!addonSections) return;

  const loadedSections = state.addonSections
    .filter((section) =>
      section.id !== "anipub-catalog"
      && !section.source?.hidden
      && !section.source?.playbackOnly
      && section.items?.length
    );

  // Show loading skeleton while sources are still being fetched
  if (state.externalSourcesRequested && !state.externalSourcesLoaded && !loadedSections.length && state.route === "home") {
    _addonSectionsHtml = null;
    addonSections.innerHTML = `<div class="addon-loading-hint">Loading sources…</div>`;
    addonSections.hidden = false;
    return;
  }

  const sections = loadedSections
    .map((section) => {
      const railId = `addonRail-${cssSafeId(section.id)}`;
      const matchingItems = section.items.filter((show) => {
        const matchesSearch = matchesShowSearch(show);
        const matchesFilter = state.filter === "all" ||
          (show.genre && String(show.genre).toLowerCase() === state.filter.toLowerCase()) ||
          (Array.isArray(show.genres) && show.genres.some(g => String(g).toLowerCase() === state.filter.toLowerCase()));
        return matchesSearch && matchesFilter;
      });
      const visibleLimit = state.search
        ? SEARCH_CARD_LIMIT
        : state.addonVisible[section.id] || ADDON_CARD_LIMIT;
      const items = matchingItems.slice(0, visibleLimit).map(resolveAddonShow);
      if (!items.length) return "";
      const totalLabel = section.totalResults
        ? `${matchingItems.length} of ${section.totalResults}`
        : `${matchingItems.length}`;
      return `
        <section class="content-band addon-band" data-addon-source="${section.id}">
          <div class="section-heading">
            <span class="addon-dot" aria-hidden="true"></span>
            <h2>${escapeHtml(section.name)}</h2>
            <small>${totalLabel} available</small>
          </div>
          <div class="rail-shell">
            <button class="rail-arrow rail-arrow-left focusable" data-scroll-rail="${railId}" data-scroll-dir="-1" aria-label="Scroll ${escapeHtml(section.name)} left">‹</button>
            <div class="poster-grid" id="${railId}">${items.map((show, index) => cardTemplate(show, index)).join("")}</div>
            <button class="rail-arrow rail-arrow-right focusable" data-scroll-rail="${railId}" data-scroll-dir="1" aria-label="Scroll ${escapeHtml(section.name)} right">›</button>
          </div>
          ${(section.hasMore || matchingItems.length > items.length) && !state.search && !/anipub/i.test(section.name || section.id) ? `
            <button class="addon-more focusable" data-addon-more="${section.id}">
              ${section.hasMore ? `Load More ${escapeHtml(section.name)}` : `Show More ${escapeHtml(section.name)}`}
            </button>
          ` : ""}
        </section>
      `;
    })
    .join("");
  if (_addonSectionsHtml !== sections) {
    _addonSectionsHtml = sections;
    addonSections.innerHTML = sections;
    wireAddonMoreButtons();
  }
  addonSections.hidden = state.route !== "home" || !sections;
}

function wireAddonMoreButtons() {
  addonSections?.querySelectorAll("[data-addon-more]").forEach((button) => {
    button.addEventListener("click", async () => {
      const id = button.dataset.addonMore;
      const section = state.addonSections.find((entry) => entry.id === id);
      if (section?.hasMore && section.source) {
        await loadMoreAddonSection(section, button);
        return;
      }
      state.addonVisible[id] = (state.addonVisible[id] || ADDON_CARD_LIMIT) + ADDON_CARD_LIMIT;
      renderAddonSections();
      wireOpenButtons();
      wireRailButtons();
      refreshFocusables();
    });
  });
}

async function loadMoreAddonSection(section, button) {
  if (button) {
    button.disabled = true;
    button.textContent = "Loading...";
  }
  try {
    const nextPage = section.nextPage || (section.page || 1) + 1;
    const catalog = await fetchExternalCatalogData(withSourcePage(section.source, nextPage), nextPage);
    const existingKeys = new Set(section.items.map(getShowKey));
    const newItems = catalog.items.filter((item) => !existingKeys.has(getShowKey(item)));
    section.items.push(...newItems);
    section.page = catalog.page;
    section.nextPage = catalog.nextPage;
    section.hasMore = catalog.hasMore;
    section.totalResults = catalog.totalResults || section.totalResults;
    if (!state.addonSections.some((entry) => entry.id === section.id)) {
      state.addonSections.push(section);
    }
    if (section.id !== "anipub-catalog") {
      state.shows = mergeShows([...state.shows, ...newItems]);
      invalidateScheduleData();
    }
    state.apiStatus.local = `${section.items.length}${section.totalResults ? ` of ${section.totalResults}` : ""} ${section.name} titles`;
    render();
  } catch (error) {
    if (button) {
      button.disabled = false;
      button.textContent = "Load Failed";
      window.setTimeout(() => renderAddonSections(), 1100);
    }
  }
}

function resolveAddonShow(show) {
  const key = getShowKey(show);
  return state.shows.find((entry) => entry.id === show.id || getShowKey(entry) === key) || show;
}

// @part js/settings-page.js

// Debounced render — avoids UI freezes when multiple background enrichments
// trigger render() in rapid succession. The first call executes immediately;
// subsequent calls within 80ms are coalesced into a single trailing call.
let _renderTimer = 0;
let _renderImmediate = true;
const _renderCore = _render;
function render() {
  if (_renderImmediate) {
    _renderImmediate = false;
    _renderCore();
    _renderTimer = window.setTimeout(() => { _renderImmediate = true; }, 80);
    return;
  }
  window.clearTimeout(_renderTimer);
  _renderTimer = window.setTimeout(() => {
    _renderImmediate = true;
    _renderCore();
  }, 80);
}

// User-initiated updates (tab switches) must paint NOW. Going through the
// debounce meant a tab click could sit up to 80ms behind a queued background
// render before anything appeared, which reads as lag. Background enrichment
// still uses the debounced render().
function renderNow() {
  window.clearTimeout(_renderTimer);
  _renderImmediate = false;
  _renderCore();
  _renderTimer = window.setTimeout(() => { _renderImmediate = true; }, 80);
}

// A cover stands in for the wide picture only until there is one. Whatever brings it, a
// catalog refresh or the page's own lookup, the open page changes over by itself.
function replaceStandInCover() {
  if (typeof overlay === "undefined" || overlay?.hidden || !state.activeShow) return;
  const backdrop = document.querySelector("#watchBackdrop.is-poster-fit");
  const show = state.activeShow;
  const wide = show.tmdbBackdrop || state.shows.find((item) => item.id === show.id)?.tmdbBackdrop || "";
  if (!backdrop || !wide || backdrop.dataset.standInFor === wide) return;
  backdrop.dataset.standInFor = wide;
  show.tmdbBackdrop = wide;
  const seasons = getDetailSeasons(show);
  applyWatchBackdrop(show, seasons[state.activeSeasonIndex] || seasons[0] || null);
}

function latestRowList() {
  return buildLatestEpisodesList(typeof AdultMode !== "undefined" && AdultMode.isEnabled()
    ? HOME_CARD_LIMIT : state.homeCardLimit || HOME_INITIAL_CARD_LIMIT);
}

function _render() {
  if (typeof replaceStandInCover === "function") replaceStandInCover();
  const isHome = state.route === "home";
  const isLibrary = state.route === "library";
  const isFavorites = state.route === "favorites";
  const isSchedule = state.route === "schedule";
  const isSources = state.route === "sources";
  const isSettings = state.route === "settings";
  const isProfile = state.route === "profile";

  const adultFeedPending = adultCatalogLoadingPromise && typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  if ((isHome || isLibrary) && (state.isLoadingCatalog || adultFeedPending)
    && !state.shows.some(show => typeof AdultMode === "undefined" || AdultMode.matchesActiveCatalog(show))) {
    if (isHome) {
      if (adultFeedPending) document.querySelector("#adultRankings .empty-state")?.remove();
      renderSkeletonCards(latestGrid, HOME_INITIAL_CARD_LIMIT);
    }
    if (isLibrary) {
      document.getElementById("emptyLibrary").hidden = true;
      renderSkeletonCards(libraryGrid, 14);
      updateLibraryResultCount(0);
      updateLibraryAutoLoader(0, 0);
    }
  } else {
    if (isHome) {
      if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) {
        const latest = latestRowList();
        renderAdultShelves(latest);
        renderCards(latestGrid, latest);
      } else {
        if (latestGrid.closest?.(".adult-shelf")) renderAdultShelves([]);
        if (typeof NewEpisodes === "undefined" || !NewEpisodes.holdsRow()) renderCards(latestGrid, latestRowList(), { keep: true });
      }
    }
    if (isLibrary) {
      const catalog = catalogShows();
      syncLibraryOptions(catalog);
      const libraryFiltered = sortLibraryShows(
        catalog
          .filter(matchesShowSearch)
          .filter(matchesLibraryAdvancedFilters)
      );
      if (state.search && typeof dropLooseMatches === "function") dropLooseMatches(libraryFiltered);
      updateLibraryResultCount(libraryFiltered.length);
      if (typeof showLibraryAnswer === "function") showLibraryAnswer(libraryFiltered, !catalog.length);
      const modeKey = typeof AdultMode !== "undefined" && AdultMode.isEnabled() ? "adult" : "regular";
      const libraryQuerySig = [
        modeKey,
        state.search,
        state.libraryLetter,
        state.libraryType,
        state.libraryGenre,
        state.libraryYear,
        state.libraryStatus,
        state.librarySort
      ].join("|");
      if (state.libraryQuerySig !== libraryQuerySig) {
        cancelLibraryAutoLoad();
        state.libraryQuerySig = libraryQuerySig;
        state.libraryVisibleLimit = LIBRARY_INITIAL_RENDER_LIMIT;
        if (libraryGrid) libraryGrid.scrollLeft = 0;
      }
      const visibleLimit = Math.min(
        libraryFiltered.length,
        Math.max(state.libraryVisibleLimit || LIBRARY_INITIAL_RENDER_LIMIT, LIBRARY_INITIAL_RENDER_LIMIT)
      );
      const visibleLibraryShows = libraryFiltered.slice(0, visibleLimit);
      const cardRender = renderCards(libraryGrid, visibleLibraryShows);
      updateLibraryAutoLoader(libraryFiltered.length, visibleLimit);
      const metadataStart = cardRender?.appendedFrom || 0;
      const metadataBatch = visibleLibraryShows.slice(metadataStart, metadataStart + 48);
      if (metadataBatch.length) warmVisibleShowMetadata(metadataBatch, metadataBatch.length);
    }
  }

  if (isHome) {
    renderContinueWatching();
    renderCarousel();
    renderDiscoverRails();
    renderAddonSections();
  }
  if (isFavorites) {
    const favoriteShows = catalogShows().filter((show) => isFavoriteShow(show));
    renderCards(favoritesGrid, state.search ? favoriteShows.filter(matchesShowSearch) : favoriteShows);
    const emptyFavorites = document.querySelector("#emptyFavorites");
    if (emptyFavorites && favoritesGrid) emptyFavorites.hidden = favoritesGrid.children.length > 0;
  }
  if (isSchedule) renderSchedule();
  if (typeof refitAfterRender === "function") refitAfterRender();
  if (state.route === "releases" && typeof AdultReleases !== "undefined") {
    AdultReleases.render({ language: state.appLanguage, shows: state.shows, imageUrl: imageDeliveryUrl, posterCandidates: getCardPosterCandidates, syncArtwork: syncCompletedArtwork, escape: escapeHtml, animePath: animePathForShow,
      adult: typeof AdultMode !== "undefined" && AdultMode.isEnabled(),
      title: getShowTitle,
      label: (entry) => splitCardTitle(getShowTitle(entry), state.appLanguage),
      openTrailer: (entry, meta) => openTrailerModal(entry.trailerId, "youtube", trailerWatchUrl({ id: entry.trailerId, site: "youtube" }), null, { title: getShowTitle(entry), meta }) });
  }
  if (isSources) renderSources();
  if (isSettings) renderSettings();
  if (isProfile) renderProfile();
  applyAppLanguage();
  if (typeof syncPageBackdrop === "function") syncPageBackdrop();
  wireOpenButtons();
  wireRailButtons();
  syncRouteVisibility();
  refreshFocusables();
  // A clean /anime/<slug> or /watch/<slug>/<episode> deep link may arrive before
  // the catalog has loaded. Wait here until that show exists, then open it.
  if (state.pendingDeepLinkShowId && deepLinkShowExists(state.pendingDeepLinkShowId)) {
    const show = findShowBySlugOrId(state.pendingDeepLinkShowId);
    const target = state.pendingDeepLinkTarget || { skipHistory: true };
    state.pendingDeepLinkShowId = null;
    state.pendingDeepLinkTarget = null;
    if (show) {
      updateRouteMeta(state.currentRouteInfo || {}, show, target);
      openShow(show.id, { ...target, skipHistory: true });
    }
  }
}

// Rail arrows used to show on rails that cannot scroll: #latest exactly fills
// the 7x2 grid at most desktop widths, and Continue Watching often holds a
// single card, so the page offered two controls that visibly did nothing. CSS
// already hides the empty case (:has(.poster-grid:empty)) but cannot express
// "has cards yet does not overflow", so that part is driven from here.
//
// Deliberately NOT wired into render(): render() fires ~12x/sec during catalog
// enrichment and reading scrollWidth forces synchronous layout. These observers
// fire only when a rail's content or box actually changes, and every read is
// batched into a single rAF, so a burst of card renders costs one layout pass.
const railOverflowObserved = new WeakSet();
let railOverflowFrame = 0;
// The page under an open anime is not laid out or painted (see coverPage).
let pageFrozen = false;
let pageSize = null;

function syncRailOverflow() {
  if (typeof onTv === "function" && onTv()) return; // no arrows there
  railOverflowFrame = 0;
  if (pageFrozen) return;
  // Every rail is measured before any is changed, so the page is laid out once.
  const rails = [...document.querySelectorAll(".rail-shell")].map((shell) => [shell, shell.querySelector(".poster-grid")]).filter(([, grid]) => grid);
  // 4px tolerance: sub-pixel grid rounding otherwise reports phantom overflow.
  const overflows = rails.map(([, grid]) => grid.scrollWidth - grid.clientWidth > 4);
  rails.forEach(([shell], index) => {
    const scrollable = overflows[index];
    // The class HIDES arrows, so a JS failure degrades to the old always-visible
    // behaviour instead of stripping the controls entirely.
    shell.classList.toggle("rail-static", !scrollable);
  });
}

// Each stop of the scroll is one whole screen: as many rows as fit, with the space
// left over shared out between them, so that nothing is seen cut (styles.css, "one
// screen at a time"). Runs when the page changes size, never from render().
let fitFrame = 0;
const setFit = (element, name, value) => {
  const text = `${Math.round(value)}px`;
  if (element.style.getPropertyValue(name) !== text) element.style.setProperty(name, text);
};
const readFit = (element, name) => parseFloat(element.style.getPropertyValue(name)) || 0;

function fitScreens() {
  fitFrame = 0;
  if (pageFrozen) return;
  const bar = document.querySelector(".topbar")?.getBoundingClientRect();
  const main = document.querySelector("main");
  if (!bar || !main) return;
  const height = window.innerHeight;
  const clientWidth = document.documentElement.clientWidth;
  const barBelow = bar.top > height / 2;
  const top = barBelow ? 0 : bar.height;
  const bottom = barBelow ? height - bar.top : 0;
  setFit(document.documentElement, "--screen-top", top);
  setFit(document.documentElement, "--screen-bottom", bottom);
  if (screenRoute !== state.route) {
    // A page always opens at its top, wherever the last one was left.
    document.querySelector(".bottom-bar")?.style.removeProperty("margin-top");
    screenRoute = state.route;
    screenRouteAt = Date.now();
    screenStop = 0;
    screenRest = 0;
  }
  // One layout for every TV: there is nothing to fit, and measuring it took half a second.
  if (typeof onTv === "function" && onTv()) { readListTitles(main); return; }
  if (state.route === "home") setFit(document.documentElement, "--list-title", 0);
  document.documentElement.classList.toggle("short-names", fitColumns(height - bottom - top, clientWidth));
  if (state.route === "home") fitHomeScreens(height - bottom, height - bottom - top);
  else if (state.route === "settings") fitAboutScreens(height - bottom, height - bottom - top);
  else fitListScreens(main, height - bottom, height - bottom - top);
  if (state.route === "home") {
    // A few pixels past the last screen would hide its heading under the bar.
    const bands = [...main.querySelectorAll(".content-band")].filter((element) => element.offsetHeight);
    const band = bands.pop();
    // Rows that arrive later take the last place from the one that was trimmed.
    bands.forEach((element) => { if (element.style.marginBottom) element.style.marginBottom = ""; });
    // Measured without its own trim: part of it is lost in the page's end, and working
    // from the trimmed height gave another answer every time, without ever stopping.
    if (band?.style.marginBottom) band.style.marginBottom = "";
    const stops = screenStops();
    const past = document.documentElement.scrollHeight - height - stops.at(-1);
    const margin = past > 0 && past <= 40 && stops.length > 1 ? `${-Math.ceil(past)}px` : "";
    if (band && band.style.marginBottom !== margin) band.style.marginBottom = margin;
  }
  readListTitles(main);
  if (typeof watchArrivals === "function") watchArrivals(main);
  // Rows that arrive later move the stops: stay on the one that was being looked at.
  if (screenStop > 0 && !screenMoving) {
    const stop = screenStops()[screenStop];
    if (stop !== undefined && Math.abs(stop - window.scrollY) > 2) window.scrollTo({ top: stop, behavior: "instant" });
  }
}

// Kept until the window changes: asking the page for it settles every pending style.
var rootFontPx = 0;
function rootFontSize() {
  if (!rootFontPx) rootFontPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return rootFontPx;
}
window.addEventListener("resize", () => { rootFontPx = 0; }, { passive: true });

// One poster size for every page: the largest that lets whole rows fill the window,
// two of them, or three on an upright tablet. It depends on the window alone, so that
// nothing changes size between tabs or while the catalog loads. Returns whether names
// take one line. Lengths are those of the V3 rules in styles.css, in rem.
function fitColumns(available, clientWidth) {
  const root = document.documentElement;
  const rem = rootFontSize();
  // The sum itself is in the <head> of index.html, which needs it before the first paint.
  const { columns, short } = window.posterColumns(window.innerWidth, window.innerHeight, clientWidth, rem, available);
  if (root.style.getPropertyValue("--cols") !== String(columns)) root.style.setProperty("--cols", columns);
  return short;
}

// The most air the fitting may add in one place. What is left over after that stays at the
// end of the screen, where the next row shows: a page never opens holes to fill a window.
function mostAir() {
  return window.innerWidth <= 760 ? 0 : 16;
}

function listRowGap() {
  return window.innerWidth > 760 && window.innerHeight > 620 ? 26 : 19;
}

// Settings > About is the one page to read down: its sections move on whole, and
// the last screen ends with the footer.
function fitAboutScreens(limit, available) {
  const panel = document.querySelector("#settings-legal.is-active");
  const footer = document.querySelector(".bottom-bar");
  if (!panel?.offsetHeight || !footer) return;
  const text = panel.querySelector(".settings-legal-content");
  const parts = text.children.length === 1 ? [...text.firstElementChild.children] : [...text.children];
  const blocks = [[panel.querySelector(".settings-about")], [panel.querySelector(".settings-legal-tabs")]];
  parts.forEach((part, index) => {
    if (!index || /^H\d$/.test(part.tagName)) blocks.push([part]);
    else blocks.at(-1).push(part);
  });
  blocks.push([footer]);
  const heads = blocks.map(([head]) => head);
  heads.forEach((head) => { head.style.paddingTop = ""; head.style.marginTop = ""; head.style.scrollMarginTop = ""; head.classList.remove("is-screen-start"); });
  const tops = heads.map((head) => head.getBoundingClientRect().top + window.scrollY);
  const ends = blocks.map((block) => block.at(-1).getBoundingClientRect().bottom + window.scrollY);
  if (ends.at(-1) <= limit) return;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  // Narrow windows keep the tabs on top instead of a title.
  const tabs = window.innerWidth <= 980 ? document.querySelector(".settings-rail") : null;
  const title = tabs ? tabs.offsetHeight + 1.2 * rem : LIST_TITLE_REM * rem;
  setFit(document.documentElement, "--list-title", title);
  const extra = heads.map(() => 0);
  const starts = [];
  let moved = 0;
  let edge = limit;
  heads.forEach((head, index) => {
    if (index < 2 || ends[index] + moved <= edge - 8) return;
    extra[index] = Math.max(0, edge + title - tops[index] - moved);
    moved += extra[index];
    starts.push(index);
    edge = tops[index] + moved - title + available;
  });
  // The last screen is full too: it takes whole sections from the one before.
  const last = starts.pop();
  moved -= extra[last];
  extra[last] = 0;
  const shift = (index) => extra.slice(0, index + 1).reduce((sum, value) => sum + value, 0);
  const end = ends.at(-1) + shift(heads.length - 1);
  let from = last;
  while (from > 2 && !starts.includes(from) && end - tops[from - 1] - shift(from - 1) + title <= available) from -= 1;
  if (!starts.includes(from)) starts.push(from);
  extra[heads.length - 1] += Math.max(0, available - title - (end - tops[from] - shift(from)));
  heads.forEach((head, index) => {
    if (head === footer) head.style.marginTop = extra[index] ? `${Math.round(extra[index])}px` : "";
    else if (extra[index]) head.style.paddingTop = `${Math.round(extra[index] + parseFloat(getComputedStyle(head).paddingTop))}px`;
    if (!starts.includes(index)) return;
    head.classList.add("is-screen-start");
    head.style.scrollMarginTop = `${Math.round(title - extra[index])}px`;
  });
}

// Only a name that does not fit needs the extra line its card opens when focused.
function markCutTitle(event) {
  const title = event.target.closest?.(".show-card")?.querySelector(".show-title");
  if (title?.textContent && title.scrollHeight > title.clientHeight + 4) title.classList.add("is-cut");
}
if (!(typeof onTv === "function" && onTv())) document.addEventListener("focusin", markCutTitle, true); // a TV has js/tv.js cutName

// The name of what is on screen once its own heading has gone by, always in the
// same place. Same look as the headings of Home.
const LIST_TITLE_REM = 2.9;
let listTitles = [];
function readListTitles(main) {
  const section = [...main.children].find((element) => element.offsetHeight && element.matches("section:not(#home)"));
  const at = (element, edge) => element.getBoundingClientRect()[edge] + window.scrollY;
  const tabs = state.route === "settings" && window.innerWidth <= 980;
  const headings = section && !tabs && ["library", "favorites", "schedule", "releases", "settings"].includes(state.route)
    ? state.route === "settings" ? [...section.querySelectorAll(".settings-panel.is-active h3")] : [...section.querySelectorAll(".release-month-heading h2")]
    : [];
  const own = headings.length || !section || !["library", "favorites"].includes(state.route) ? null : section.querySelector(":scope > .section-heading h1, :scope > .section-heading h2, h1");
  listTitles = (own ? [own] : headings).filter((heading) => heading.offsetHeight).map((heading) => ({
    // A month keeps its own heading in sight (position: sticky), so its place is its group's.
    month: heading.closest(".release-month-heading"),
    from: at(heading.closest(".release-month-group") || heading, own ? "bottom" : "top") + (own ? 0 : heading.closest(".release-month-group") ? -2 : 1),
    left: heading.getBoundingClientRect().left,
    name: heading.textContent.trim(),
    note: heading.parentElement.matches(".release-month-heading") ? heading.nextElementSibling?.textContent.trim() || "" : ""
  }));
  showListTitle();
}

function showListTitle() {
  const bar = document.getElementById("listTitle");
  if (!bar) return;
  const line = window.scrollY + readFit(document.documentElement, "--screen-top");
  const current = listTitles.findLast((title) => title.from <= line);
  listTitles.forEach((title) => {
    title.month?.classList.toggle("is-stuck", title === current);
    title.month?.classList.toggle("is-past", title !== current && title.from <= line); // it would show through the bar
  });
  bar.classList.toggle("is-shown", Boolean(current) && !current.month);
  document.body.classList.toggle("month-stuck", Boolean(current?.month));
  if (!current || current.month) return;
  if (bar.firstElementChild.textContent !== current.name) bar.firstElementChild.textContent = current.name;
  if (bar.lastElementChild.textContent !== current.note) bar.lastElementChild.textContent = current.note;
  setFit(bar, "--left", current.left);
}

// Where each screen begins. The first one is always the top of the page.
let screenStop = 0;
let screenRoute = "";
let screenRouteAt = 0;
let screenMoving = false;
let screenRest = 0;
let screenLast = 0;
let screenDown = true;
function screenStops() {
  const top = readFit(document.documentElement, "--screen-top");
  const starts = [...document.querySelectorAll("main .is-screen-start")].filter((element) => element.offsetHeight)
    .map((element) => Math.round(element.getBoundingClientRect().top + window.scrollY - top - (parseFloat(element.style.scrollMarginTop) || 0)));
  return [0, ...new Set(starts)];
}

// The page scrolls freely. Once it has rested for a moment, a short movement is
// finished at the next screen in the direction it had; after a long or fast one the
// page eases to the nearest screen, so that nothing is left cut.
const SCREEN_REST_MS = 180;
let settleTimer = 0;
function settleScreen() {
  if (screenHeld || (typeof onTv === "function" && onTv())) return;
  document.body.classList.remove("is-scrolling");
  // A phone scrolls as the finger left it, like any app: nothing pulls it to a screen.
  if (window.innerWidth <= 760) { screenMoving = false; screenStop = 0; return; }
  const y = Math.round(window.scrollY);
  screenMoving = false;
  // The end of a movement that belonged to the page just left.
  if (Date.now() - screenRouteAt < 400) return;
  const stops = screenStops();
  const end = document.documentElement.scrollHeight - window.innerHeight;
  const at = stops.findIndex((stop) => Math.abs(stop - y) <= 2);
  if (at >= 0) { screenStop = at; screenRest = y; return; }
  const moved = Math.abs(y - screenRest);
  const far = moved > window.innerHeight;
  // The last movement decides, also when it cut short a previous one.
  let next = screenDown ? stops.findIndex((stop) => stop > y) : stops.findLastIndex((stop) => stop < y);
  if (far) {
    next = stops.reduce((best, stop, index) => Math.abs(stop - y) < Math.abs(stops[best] - y) ? index : best, 0);
  }
  // Left between two screens: nothing may move the page from there.
  if (next < 0 || y >= end - 2) { screenStop = y >= end - 2 ? stops.length - 1 : 0; screenRest = y; return; }
  // A nudge too small to mean anything goes back to where it was.
  const target = moved < 24 && stops.includes(screenRest) ? screenRest : stops[next];
  screenStop = stops.indexOf(target);
  screenMoving = true;
  window.scrollTo({ top: target, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
}
function restScreen() {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(settleScreen, "onscrollend" in window ? SCREEN_REST_MS : SCREEN_REST_MS + 80);
}
document.addEventListener("onscrollend" in window ? "scrollend" : "scroll", (event) => { if (event.target === document) restScreen(); }, { passive: true });
// A new movement always wins over the one the page was about to make.
let screenHeld = false;
["wheel", "touchstart", "pointerdown", "keydown"].forEach((name) => window.addEventListener(name, () => clearTimeout(settleTimer), { passive: true, capture: true }));
window.addEventListener("touchstart", () => { screenHeld = true; }, { passive: true });
["touchend", "touchcancel"].forEach((name) => window.addEventListener(name, (event) => {
  screenHeld = event.touches.length > 0;
  if (!screenHeld && screenMoving) restScreen();
}, { passive: true }));
["wheel", "keyup", "pointerup"].forEach((name) => window.addEventListener(name, () => { if (screenMoving) restScreen(); }, { passive: true }));
let scrollFrame = 0;
window.addEventListener("scroll", () => {
  if (typeof onTv === "function" && onTv()) return; // the remote already chose where to stop
  screenMoving = true;
  clearTimeout(settleTimer);
  if (!("onscrollend" in window)) restScreen();
  // One reading per frame, and no hover effects for the cards that pass under the pointer.
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    const y = window.scrollY;
    if (y !== screenLast) screenDown = y > screenLast;
    screenLast = y;
    document.body.classList.add("is-scrolling");
    showListTitle();
  });
}, { passive: true });

function fitHomeScreens(limit, available) {
  const bands = [...document.querySelectorAll("main .content-band")].filter((band) => band.offsetHeight);
  if (!bands.length) return;
  const rows = bands.map((band) => ({ band, height: band.offsetHeight - readFit(band, "--fit-top") - readFit(band, "--fit-bottom"), space: parseFloat(getComputedStyle(band).paddingBottom) - readFit(band, "--fit-bottom") }));
  const screens = [];
  let used = bands[0].getBoundingClientRect().top + window.scrollY;
  let room = limit;
  let screen = [];
  rows.forEach((row) => {
    // The space below the last row may go past the edge; the row itself may not.
    if (screen.length && used + row.height - row.space > room) {
      screens.push({ rows: screen, free: room - used });
      screen = [];
      used = 0;
      room = available;
    }
    screen.push(row);
    used += row.height;
  });
  // The last screen also holds the footer.
  const footer = document.querySelector(".bottom-bar")?.offsetHeight || 0;
  screens.push({ rows: screen, free: screens.length ? room - used - footer : 0 });
  // A row never stays alone in the middle of an empty screen: the last one is
  // shown under the row before it, which the last step keeps in view.
  const last = screens.at(-1);
  const before = screens.at(-2)?.rows.at(-1);
  const joins = Boolean(before) && last.rows.length === 1 && before.height + last.rows[0].height - last.rows[0].space <= available;
  let share = 0;
  const most = mostAir();
  screens.forEach(({ rows: group, free }, index) => group.forEach(({ band }, position) => {
    const first = index === 0;
    const joined = joins && group === last.rows;
    const spare = Math.min(most, joined ? Math.max(0, available - before.height - last.rows[0].height - footer - 2 * share) / 2 : Math.max(0, free) / (group.length * 2));
    if (!first && !joined) share = spare;
    const lone = group.length === 1 && !joined;
    band.classList.toggle("is-screen-start", joins && band === before.band ? true : index > 0 && position === 0 && !joined);
    setFit(band, "--fit-top", first || lone ? 0 : joined ? Math.min(spare, share || spare) : spare);
    setFit(band, "--fit-bottom", first ? (position === group.length - 1 && !(joins && screens.length === 2) ? Math.min(most, Math.max(0, free)) : 0) : spare);
  }));
}

// The library opens on its titles and the filters wait behind their button, which says how
// many are on. What the viewer opens stays open until the page is loaded again.
let libraryFiltersWanted = false;
let libraryFiltersFor = "";
function updateFilterCount(badge, count, es) {
  badge.hidden = !count;
  const label = es ? (count === 1 ? " activo" : " activos") : " on";
  if (badge.firstElementChild.textContent !== String(count)) badge.firstElementChild.textContent = String(count);
  if (badge.lastElementChild.textContent !== label) badge.lastElementChild.textContent = label;
}

function showFilterPanel(toggle, panel, open) {
  panel.classList.remove("is-closing");
  panel.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.classList.toggle("is-active", open);
}

function showLibraryFilters(open) {
  showFilterPanel(document.getElementById("libraryFilterToggle"), document.getElementById("libraryFilters"), open);
}

function resetFilterPanels() {
  libraryFiltersWanted = false;
  libraryFiltersFor = "";
  showLibraryFilters(false);
  updateFilterCount(document.getElementById("libraryFilterCount"), 0, state.appLanguage === "es");
  document.getElementById("emptyLibrary").hidden = true;
  window.clearTimeout(_libraryAnswerTimer);
  _libraryAnswer = null;
  // Cross-fading between two catalogs would leave the previous picture visible.
  const backdrop = document.getElementById("pageBackdrop");
  backdrop.replaceChildren();
  delete backdrop.dataset.art;
  syncLibraryOptions(AdultMode.isEnabled() ? catalogShows() : []);
  if (typeof AdultReleases !== "undefined") AdultReleases.reset();
}

// Preserve the regular catalog's curated choices. The adult feed has no formats or
// ratings and supplies its own genres. Rebuild only when the catalog is replaced.
let libraryOptionSource = null;
const regularGenres = [...document.getElementById("libraryGenreFilter").options];
function syncLibraryOptions(catalog) {
  const adult = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const source = adult ? state.shows : null;
  if (source === libraryOptionSource) return;
  libraryOptionSource = source;
  const genre = document.getElementById("libraryGenreFilter");
  const type = document.getElementById("libraryTypeFilter").parentElement;
  type.hidden = adult;
  const score = document.querySelector('#librarySortFilter option[value="score"]');
  score.hidden = score.disabled = adult;
  if (adult) {
    const names = new Map();
    for (const show of catalog) {
      for (const name of show.genres || []) {
        const label = String(name).trim();
        if (label) names.set(label.toLowerCase(), label);
      }
    }
    const choices = [...names].sort((a, b) => a[0].localeCompare(b[0]));
    genre.replaceChildren(regularGenres[0], ...choices.map(([key, label]) => new Option(label, key)));
  } else {
    genre.replaceChildren(...regularGenres);
  }
  genre.value = state.libraryGenre;
  const statuses = adult ? new Set(catalog.map(showStatusKey)) : null;
  for (const option of document.getElementById("libraryStatusFilter").options) {
    option.disabled = adult && option.value !== "all" && !statuses.has(option.value);
  }
}

function fitLibraryFilters() {
  // In a search the best answer takes that room.
  const moment = state.search ? "search" : "all";
  if (libraryFiltersFor === moment) return;
  libraryFiltersFor = moment;
  showLibraryFilters(!state.search && libraryFiltersWanted);
}

const libraryFilterCount = () => [state.libraryLetter, state.libraryType, state.libraryGenre, state.libraryYear, state.libraryStatus]
  .filter((value) => value && value !== "all").length;
const libraryFiltersInUse = () => libraryFilterCount() > 0;

// A search says so on top, with how much it found, and its first answer gets the room over
// the rows: what it is, in the picture of that anime (syncPageBackdrop).
let _libraryAnswer = null;
let _libraryAnswerTimer = 0;
function showCatalogRetry(empty) {
  const es = state.appLanguage === "es";
  empty.querySelector("strong").textContent = es ? "Biblioteca no disponible" : "Library unavailable";
  empty.querySelector("span").textContent = es ? "No se pudo cargar el catálogo." : "We couldn’t load the catalog.";
  empty.querySelector("button").textContent = es ? "Reintentar" : "Try again";
}

function retryAdultLibrary() {
  if (!AdultMode.isEnabled()) return;
  loadAdultCatalog(true);
  renderNow();
}

function showLibraryAnswer(list, missingCatalog) {
  const es = state.appLanguage === "es";
  const searching = Boolean(state.search);
  const count = list.length;
  // On a phone the search box itself is under the heading, with the words in it.
  const narrow = window.innerWidth <= 760;
  const heading = searching ? narrow ? (es ? "Resultados" : "Results") : (es ? `Resultados de \u201c${state.search}\u201d` : `Results for \u201c${state.search}\u201d`) : t("animeLibrary");
  const intro = searching ? `${count.toLocaleString(es ? "es" : "en")} ${es ? (count === 1 ? "t\u00edtulo" : "t\u00edtulos") : (count === 1 ? "title" : "titles")}` : t("libraryIntro");
  const write = (selector, text) => { const node = document.querySelector(selector); if (node && node.textContent !== text) node.textContent = text; };
  write("#library .section-heading h2", heading);
  write("#libraryIntro", intro);
  updateFilterCount(document.getElementById("libraryFilterCount"), libraryFilterCount(), es);
  const unavailable = missingCatalog && typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const before = _libraryAnswer?.show;
  _libraryAnswer = searching && count ? { show: bestLibraryAnswer(list), count } : null;
  // The same one opens the rows, unless the viewer chose an order.
  if (_libraryAnswer && state.librarySort === "default") list.unshift(...list.splice(list.indexOf(_libraryAnswer.show), 1));
  const empty = document.getElementById("emptyLibrary");
  if (empty) {
    const filtered = libraryFiltersInUse();
    empty.hidden = count > 0 || state.isLoadingCatalog || !(searching || filtered || unavailable);
    empty.toggleAttribute("data-retry", unavailable);
    const words = es
      ? ["No encontramos ese anime", filtered ? "Prueba a quitar los filtros o a escribir otro nombre." : "Revisa c\u00f3mo est\u00e1 escrito o prueba con otro nombre.", "Ver todo el cat\u00e1logo"]
      : ["We couldn\u2019t find that anime", filtered ? "Try removing the filters or another name." : "Check the spelling or try another name.", "Browse everything"];
    if (unavailable) showCatalogRetry(empty);
    else if (!empty.hidden) [...empty.querySelectorAll("strong, span, button")].forEach((node, index) => { if (node.textContent !== words[index]) node.textContent = words[index]; });
  }
  // The picture follows the words once they stop changing.
  if (before === _libraryAnswer?.show) return;
  window.clearTimeout(_libraryAnswerTimer);
  _libraryAnswerTimer = window.setTimeout(syncPageBackdrop, 320);
}

// A word that only resembles the one asked for ("beach" for "bleach") is a help when
// nothing has that name, and noise when something does.
function dropLooseMatches(list) {
  const query = searchRankingText(state.search);
  const ranks = list.map((show) => searchResultRank(searchResultTitles(show), query));
  if (!ranks.some((rank) => rank < 4)) return;
  const kept = list.filter((show, index) => ranks[index] !== 4);
  list.splice(0, list.length, ...kept);
}

// The series itself comes before its shorts, films and later seasons.
function bestLibraryAnswer(list) {
  const query = searchRankingText(state.search);
  // The name at the start or anywhere in the title is the same answer: not every row
  // brings its English title.
  const rank = (show) => { const found = searchResultRank(searchResultTitles(show), query); return found === 2 ? 1 : found; };
  const first = rank(list[0]);
  if (!first) return list[0];
  const weigh = (show) => (showType(show) === "tv" ? 0 : 1000) + (Number(show.canonicalSeasonNumber) || SeasonNormalization.parseTitle(String(show.romajiTitle || show.title || "")).seasonNumber || 1) * 10 - (Number(show.score) || 0) / 20;
  return list.slice(0, 24).filter((show) => rank(show) === first).sort((a, b) => weigh(a) - weigh(b))[0] || list[0];
}

// Returns the height the answer takes, or 0 when there is no search or no room for it.
function placeLibraryAnswer(section, list, room) {
  let answer = document.getElementById("topAnswer");
  const show = state.route === "library" ? _libraryAnswer?.show : null;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  if (!show || room < 7.5 * rem) {
    if (answer && !answer.hidden) answer.hidden = true;
    return 0;
  }
  if (!answer) {
    answer = document.createElement("a");
    answer.id = "topAnswer";
    answer.className = "top-answer focusable";
  }
  if (list.previousElementSibling !== answer) list.before(answer);
  const es = state.appLanguage === "es";
  const kind = workKind(show);
  const story = (es ? cachedSpanishDescription(show, cleanDescription(show.description || "", Infinity)) : cleanDescription(show.description || "", Infinity)) || "";
  const facts = [showYear(show) || "", ...(show.genres || []).slice(0, 3).map((genre) => catalogWord(genre)), Number(show.score) ? `${Math.round(Number(show.score))}%` : ""].filter(Boolean).join(" \u00b7 ");
  const html = `<small>${es ? "Mejor resultado" : "Top result"}</small>
    <b>${escapeHtml(getShowTitle(show))}</b>
    <span>${kind === "main" ? "" : `<i class="work-kind" data-kind="${kind}">${escapeHtml(workKindWord(kind))}</i>`}${escapeHtml(facts)}</span>
    <p>${escapeHtml(story)}</p>
    <em>${escapeHtml(t("details"))}</em>`;
  if (answer._html !== html) {
    answer._html = html;
    answer.innerHTML = html;
    answer.href = animePathForShow(show);
    answer.dataset.openShow = show.id;
    if (typeof refreshFocusables === "function") refreshFocusables();
  }
  answer.classList.toggle("is-short", room < 15 * rem || !story);
  setFit(answer, "--answer", room);
  if (answer.hidden) answer.hidden = false;
  return room;
}

// What a list has to add in the room its own rows leave: wide pictures, in an order that
// answers the next question of that page. `single` says the whole list is already in view.
const _pageShelves = {};
function pageShelfItems(route, single) {
  const es = state.appLanguage === "es";
  const adult = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const wide = (show) => adult ? getCarouselArtwork(show) : show.tmdbBackdrop || verifiedCarouselArtwork(show.carouselArtwork, show.tmdbBackdrop) || (show.toCome && show.trailerId && show.banner) || "";
  // The adult catalog has no scores: there the newest comes first.
  const rating = (show) => adult ? Number(showYear(show)) || 1 : Number(show.score) || 0;
  const loaded = state.shows.length > 500;
  const recent = route === "releases" && adult ? adultSourceOrderedShows(36) : [];
  const key = [route, single, loaded, adult, recent[0]?.id, recent.length, state.appLanguage, route === "library" ? `${state.libraryQuerySig}|${_libraryAnswer?.show.id || ""}` : "",
    route === "favorites" ? state.favorites.join() : "", route === "schedule" ? `${_scheduleSelectedDay}|${_scheduleMemo.key}` : ""].join("|");
  // Pictures keep arriving while the catalog loads: a short list is looked at again.
  const known = _pageShelves[route];
  if (known?.key === key && (known.items.length >= 12 || Date.now() - known.at < 800)) return known;
  const seen = new Set();
  const once = (show) => {
    // One title for each franchise: "Name: The Final" and "Name." count as "Name".
    const full = splitCardTitle(getShowTitle(show), "en").name;
    const name = normalizeTitle(full.split(/[:.\u00b0]/).find((part) => part.trim().length > 3) || full);
    return !seen.has(name) && Boolean(seen.add(name));
  };
  const genres = (show) => [adult ? showYear(show) || "" : workKindWord(workKind(show)), ...(show.genres || []).slice(0, 2).map((genre) => catalogWord(genre))].filter(Boolean).join(" \u00b7 ");
  let title = "";
  let items = [];
  if (route === "library" && _libraryAnswer) {
    title = es ? "M\u00e1s como esto" : "More like this";
    const like = new Set(_libraryAnswer.show.genres || []);
    const fit = (show) => { const own = show.genres || []; const both = own.filter((genre) => like.has(genre)).length; return both / Math.max(1, own.length + like.size - both) * 100 + rating(show) * 0.6; };
    once(_libraryAnswer.show);
    items = catalogShows().filter((show) => wide(show) && rating(show) && !matchesShowSearch(show)).map((show) => [show, fit(show)])
      .sort((a, b) => b[1] - a[1]).filter(([show]) => once(show)).slice(0, 18).map(([show]) => [show, genres(show)]);
  } else if (route === "library") {
    const shown = catalogShows().filter((show) => wide(show) && rating(show));
    const pool = single ? shown : shown.filter(matchesShowSearch).filter(matchesLibraryAdvancedFilters);
    title = single ? (es ? "Tambi\u00e9n te puede gustar" : "You may also like") : adult ? (es ? "Lo m\u00e1s nuevo" : "Newest") : (es ? "Mejor valorados" : "Top rated");
    items = pool.sort((a, b) => rating(b) - rating(a)).filter(once).slice(0, 18).map((show) => [show, genres(show)]);
  } else if (route === "releases" && adult) {
    title = es ? "Ya en la biblioteca" : "Now in the library";
    items = recent.filter(wide).filter(once).slice(0, 18).map((show) => [show, genres(show)]);
  } else if (route === "favorites") {
    const saved = catalogShows().filter((show) => isFavoriteShow(show));
    if (!single) {
      title = es ? "Guardados hace poco" : "Recently saved";
      const order = (show) => Math.max(state.favorites.indexOf(String(show.id)), state.favorites.indexOf(String(show.anilistId || "")));
      items = saved.filter(wide).sort((a, b) => order(b) - order(a)).filter(once).slice(0, 18).map((show) => [show, genres(show)]);
    } else {
      title = es ? "Porque te puede gustar" : "More like your favorites";
      const liked = {};
      saved.forEach((show) => { once(show); (show.genres || []).forEach((genre) => { liked[genre] = (liked[genre] || 0) + 1; }); });
      const fit = (show) => (show.genres || []).reduce((sum, genre) => sum + (liked[genre] || 0), 0) / Math.max(2, (show.genres || []).length) * 100 + rating(show);
      items = catalogShows().filter((show) => wide(show) && rating(show) && !isFavoriteShow(show)).map((show) => [show, fit(show)])
        .sort((a, b) => b[1] - a[1]).filter(([show]) => once(show)).slice(0, 18).map(([show]) => [show, genres(show)]);
    }
  } else if (route === "schedule") {
    title = es ? "Pr\u00f3ximos d\u00edas" : "Coming up next";
    const today = (new Date().getDay() + 6) % 7;
    const from = _scheduleSelectedDay === -1 ? today : _scheduleSelectedDay + 1;
    const day = (show) => (weekdayIndexFromName(show.day) + 6) % 7;
    const wait = (show) => (day(show) - from + 7) % 7;
    items = (_scheduleMemo.value || []).filter((show) => wide(show) && weekdayIndexFromName(show.day) !== undefined && (_scheduleSelectedDay === -1 || day(show) !== _scheduleSelectedDay))
      .sort((a, b) => wait(a) - wait(b)).filter(once).slice(0, 18).map((show) => [show, `${show.toCome ? t("schedulePremiere") : scheduleAiringTimeText(show)} \u00b7 ${scheduleDayName(day(show))}`]);
  }
  return (_pageShelves[route] = { key, title, at: Date.now(), items: items.map(([show, note]) => ({ show, note, art: wide(show) })) });
}

// One row of wide pictures, as large as the room allows, whose width is always filled.
// Returns the height it takes, or 0 when the room or the pictures do not give for it.
function placePageShelf(section, list, single, free, width) {
  let shelf = document.getElementById("pageShelf");
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const heading = 2.5 * rem;
  const gap = Math.min(0.95 * rem, Math.max(0.6 * rem, window.innerWidth * 0.01));
  // The arrangement that leaves the least over, with the largest pictures among equals.
  // A day of the schedule that goes on below keeps its own rows together.
  const asked = free - heading - 28 >= 5.2 * rem && (single || state.route !== "schedule" || _scheduleSelectedDay === -1)
    && (state.route !== "releases" || AdultReleases.showRecent());
  const { title, items } = asked ? pageShelfItems(state.route, single) : { items: [] };
  const room = free - heading - 28;
  let columns = 0;
  let rows = 0;
  let filled = 0;
  const least = window.innerWidth <= 760 ? 1 : window.innerWidth <= 980 ? 2 : 3;
  for (let across = least; across <= 12; across += 1) {
    const tall = (width - gap * (across - 1)) / across * 9 / 16;
    const down = Math.min(3, Math.floor(items.length / across), Math.floor((room + gap) / (tall + gap)));
    const height = down * tall + (down - 1) * gap;
    if (down < 1 || tall < 5.2 * rem || height < filled + room * 0.25) continue;
    [columns, rows, filled] = [across, down, height];
  }
  if (!columns) {
    if (shelf && !shelf.hidden) shelf.hidden = true;
    return 0;
  }
  if (!shelf) {
    shelf = document.createElement("section");
    shelf.id = "pageShelf";
    shelf.className = "page-shelf";
  }
  if (single ? list.nextElementSibling !== shelf : list.previousElementSibling !== shelf) list[single ? "after" : "before"](shelf);
  const key = [_pageShelves[state.route].key, columns, rows, items.length].join("|");
  if (shelf.dataset.key !== key) {
    shelf.dataset.key = key;
    shelf.setAttribute("aria-label", title);
    shelf.innerHTML = `<h2>${escapeHtml(title)}</h2><div class="page-shelf-row">${items.slice(0, columns * rows).map(({ show, note, art }) => `
      <${show.toCome ? "button" : "a"} class="wide-card focusable" ${show.toCome ? `type="button" data-trailer="${escapeHtml(show.trailerId)}"` : `href="${escapeHtml(animePathForShow(show))}" data-open-show="${escapeHtml(show.id)}"`} title="${escapeHtml(getShowTitle(show))}">
        <img src="${escapeHtml(imageDeliveryUrl(art, columns > 4 ? 480 : 780, 84))}" alt="" width="480" height="270" decoding="async" referrerpolicy="no-referrer">
        <span><b>${escapeHtml(splitCardTitle(getShowTitle(show), state.appLanguage).name)}</b><small>${escapeHtml(note)}</small></span>
      </${show.toCome ? "button" : "a"}>`).join("")}</div>`;
    if (typeof refreshFocusables === "function") refreshFocusables();
  }
  shelf.style.setProperty("--shelf-cols", columns);
  setFit(shelf, "--shelf-gap", gap);
  if (shelf.hidden) shelf.hidden = false;
  return heading + filled;
}

// Library, Favourites, Schedule and Releases: every row is a block, and the first row
// of a month brings its heading along.
function fitListScreens(main, limit, available) {
  const section = [...main.children].find((element) => element.offsetHeight && element.matches("section:not(#home)"));
  const grids = section ? [...section.querySelectorAll(".poster-grid, .release-grid")].filter((grid) => grid.offsetHeight) : [];
  // The outline of what is coming is placed like the real row, so nothing moves later.
  const waiting = Boolean(grids[0]?.closest(".is-waiting"));
  const CARD = waiting ? ".release-skeleton" : ".show-card, .release-card";
  const firstCard = grids[0]?.querySelector(CARD);
  if (!firstCard) {
    const shelf = document.getElementById("pageShelf");
    if (shelf) shelf.hidden = true;
    const answer = document.getElementById("topAnswer");
    if (answer) answer.hidden = true;
    // Nothing found: something to watch goes under the words.
    const empty = state.route === "library" && document.getElementById("emptyLibrary");
    if (empty && !empty.hidden) {
      fitLibraryFilters();
      const room = limit - (empty.getBoundingClientRect().bottom + window.scrollY) - 16;
      const height = placePageShelf(section, empty, true, room, section.querySelector(".page-intro").clientWidth);
      if (height) {
        setFit(document.getElementById("pageShelf"), "--shelf-top", Math.max(0, room - height));
        setFit(document.getElementById("pageShelf"), "--shelf-bottom", 0);
      }
      section.classList.add("is-whole");
      setFit(section, "--tail", 0);
    }
    return;
  }
  const height = Math.max(...[...grids[0].children].slice(0, 24).map((card) => card.matches(CARD) ? card.offsetHeight : 0));
  const columns = getComputedStyle(grids[0]).gridTemplateColumns.split(" ").length;
  const gap = listRowGap();
  const groupGap = gap * 1.6;
  const firstBlock = grids[0].closest(".release-month-group") || grids[0];
  const list = [...section.children].find((element) => element.id !== "pageShelf" && element.contains(grids[0]));
  const shelf = document.getElementById("pageShelf");
  const shelfAbove = () => (shelf || document.getElementById("pageShelf"))?.parentElement === section && document.getElementById("pageShelf").compareDocumentPosition(list) & 4 ? document.getElementById("pageShelf").offsetHeight : 0;
  const answerAbove = () => document.getElementById("topAnswer")?.parentElement === section ? document.getElementById("topAnswer").offsetHeight : 0;
  const firstAt = () => firstBlock.getBoundingClientRect().top + window.scrollY;
  setFit(section, "--drop", 0);
  if (state.route === "library") fitLibraryFilters();
  const firstTop = firstAt() - shelfAbove() - answerAbove();
  // Every screen after the first has the name of its section on top: the month's own
  // heading, or the fixed title that stands exactly where that heading would be.
  const firstGroup = grids[0].closest(".release-month-group");
  const title = firstGroup ? Math.round(grids[0].getBoundingClientRect().top - firstGroup.getBoundingClientRect().top) : LIST_TITLE_REM * parseFloat(getComputedStyle(document.documentElement).fontSize);
  setFit(document.documentElement, "--list-title", title);
  const room = (block) => block.elements[0].matches(".release-month-group") ? 0 : title;
  const blocks = grids.flatMap((grid, gridIndex) => {
    const group = grid.closest(".release-month-group");
    const heading = group ? grid.getBoundingClientRect().top - group.getBoundingClientRect().top : 0;
    const cards = [...grid.children].filter((card) => card.matches(CARD)).slice(0, waiting ? columns : undefined);
    // After a resize, a card can move into the first row. The month owns that
    // row's spacing, so remove any offsets the card had on a later screen.
    if (group) for (const card of cards.slice(0, columns)) {
      if (!card.style.marginTop && !card.style.scrollMarginTop) continue;
      card.style.marginTop = "";
      card.style.scrollMarginTop = "";
      card.classList.remove("is-screen-start");
    }
    return Array.from({ length: Math.ceil(cards.length / columns) }, (_, row) => {
      const starts = row === 0 && group;
      return {
        elements: starts ? [group] : cards.slice(row * columns, (row + 1) * columns),
        before: row ? gap : gridIndex ? groupGap : 0,
        height: height + (starts ? heading : 0)
      };
    });
  });
  const screens = [{ blocks: [], room: limit - firstTop, used: 0 }];
  blocks.forEach((block) => {
    let screen = screens[screens.length - 1];
    if (screen.blocks.length && screen.used + block.before + block.height > screen.room - 2) {
      screen = { blocks: [], room: available, used: room(block) };
      screens.push(screen);
    }
    screen.used += (screen.blocks.length ? block.before : 0) + block.height;
    screen.blocks.push(block);
  });
  let below = 0;
  let previous = null;
  let tail = null;
  const most = mostAir();
  screens.forEach((screen, index) => {
    // The space left over goes between the rows first, then above and below them.
    const spare = Math.max(0, screen.room - screen.used);
    const complete = index < screens.length - 1;
    if (previous && !complete) {
      // What is left over goes on under the rows before it: the last step shows
      // as many whole rows as fit, never a few at the top of an empty screen.
      const rows = [...previous.screen.blocks, ...screen.blocks];
      // After the first screen, whose row stands at the bottom, the next one starts out of sight.
      const lead = (block) => block === screen.blocks[0] && previous.first ? Math.max(0, below - gap + 8) : previous.between;
      const space = (block, after) => (block.elements[0].matches(".release-month-group") && after ? groupGap : gap) + lead(block);
      let filled = rows.at(-1).height;
      let from = rows.length - 1;
      while (from > 0 && filled + space(rows[from], true) + rows[from - 1].height + room(rows[from - 1]) <= available - 2) {
        filled += space(rows[from], true) + rows[from - 1].height;
        from -= 1;
      }
      const inset = room(rows[from]);
      rows.forEach((block, position) => block.elements.forEach((element) => {
        const added = position >= previous.screen.blocks.length;
        if (added) element.style.marginTop = `${Math.round(lead(block) + (element.matches(".release-month-group") ? groupGap : 0))}px`;
        if (added || position === from) {
          element.classList.toggle("is-screen-start", position === from);
          element.style.scrollMarginTop = position === from ? `${Math.round(inset)}px` : "";
        }
      }));
      tail = Math.min(24, available - filled - inset);
      return;
    }
    const between = complete && screen.blocks.length > 1 ? Math.min(spare / screen.blocks.length, most) : 0;
    const free = spare - between * (screen.blocks.length - 1);
    let above = room(screen.blocks[0]);
    if (index === 0) {
      // The room left over is shared: first a row of wide pictures as large as fits,
      // and whatever remains becomes even air between what is already there.
      const single = screens.length === 1;
      section.classList.toggle("is-whole", single);
      // What the list itself keeps under its last row counts as taken.
      const under = single ? Math.max(0, list.getBoundingClientRect().bottom - grids.at(-1).lastElementChild.getBoundingClientRect().bottom) : 0;
      const left = free - 16 - under;
      // In a search the first answer goes over the rows, and what is like it under them.
      const tall = Math.min(left, Math.max(0.36 * available, 200));
      const answers = !waiting && state.route === "library" && _libraryAnswer && left >= 130;
      const shelfHeight = waiting ? 0 : placePageShelf(section, list, single, answers ? (single ? left - tall : 0) : left, grids[0].clientWidth);
      const answerHeight = placeLibraryAnswer(section, list, answers ? (single ? Math.min(left - shelfHeight, Math.max(tall, shelfHeight ? 0 : 0.5 * available)) : left) : 0);
      const air = Math.min(most + 12, Math.max(0, left - shelfHeight) / 2);
      const controls = [...section.children].filter((element) => element.offsetHeight && element.compareDocumentPosition(list) & 4 && element.matches(".library-filter-panel, .releases-toolbar, #releaseFilters, .releases-months, .releases-summary"));
      const step = shelfHeight || answerHeight ? 0 : Math.min(most, Math.max(0, free - 16) / (controls.length + 1));
      controls.forEach((element, position) => { element.style.translate = step ? `0 ${Math.round(step * (position + 1))}px` : ""; });
      const shelfNow = document.getElementById("pageShelf");
      if (shelfHeight) {
        setFit(shelfNow, "--shelf-top", answerHeight ? Math.min(28, Math.max(0, left - answerHeight - shelfHeight)) : air);
        setFit(shelfNow, "--shelf-bottom", single ? 0 : air);
      }
      above = shelfHeight ? (single ? air : 0) : Math.min(Math.max(0, free - 16), step * (controls.length + 1));
      if (answerHeight) above = 0;
      const target = firstTop + (answerHeight || (shelfHeight && !single ? shelfHeight + 2 * air : above));
      setFit(section, "--drop", above);
      const off = target - firstAt();
      if (Math.abs(off) > 1) setFit(section, "--drop", Math.max(0, above + off));
      if ((shelfHeight || answerHeight) && !single) above = free - 16;
      setFit(document.documentElement, "--cover", target + height / 2);
    }
    screen.blocks.forEach((block, position) => block.elements.forEach((element) => {
      const opens = index > 0 && position === 0;
      element.classList.toggle("is-screen-start", opens);
      const margin = opens ? `${Math.round(below)}px` : position && between ? `${Math.round(between + (element.matches(".release-month-group") ? groupGap : 0))}px` : "";
      if (element.style.marginTop !== margin) element.style.marginTop = margin;
      const inset = opens ? `${Math.round(above)}px` : "";
      if (element.style.scrollMarginTop !== inset) element.style.scrollMarginTop = inset;
    }));
    below = Math.min(most, index === 0 ? free - above : free);
    previous = { screen, between, first: index === 0 };
  });
  // Enough room under the last rows for their screen to be reached.
  setFit(section, "--tail", tail ?? 0);
  setFit(section, "--row-gap", gap);
}

// Data that arrives without changing any height (pictures, ratings) is fitted once it settles.
let refitTimer = 0;
function refitAfterRender() {
  if (refitTimer || !["library", "favorites", "schedule"].includes(state.route)) return;
  refitTimer = setTimeout(() => { refitTimer = 0; if (!screenMoving) scheduleFitScreens(); }, 900);
}

function scheduleFitScreens() {
  if (!fitFrame) fitFrame = requestAnimationFrame(fitScreens);
}
window.addEventListener("resize", scheduleFitScreens, { passive: true });
if (typeof ResizeObserver === "function") {
  const main = document.querySelector("main");
  const observer = new ResizeObserver(scheduleFitScreens);
  [main, document.querySelector(".bottom-bar")].forEach((element) => element && observer.observe(element));
}

// Which arrows have something on their side. Scroll events do not bubble.
document.addEventListener("scroll", (event) => {
  const rail = event.target;
  if (typeof onTv === "function" && onTv()) return; // no arrows there
  const shell = rail.parentElement?.classList?.contains("rail-shell") ? rail.parentElement : null;
  if (!shell) return;
  shell.classList.toggle("rail-moved", rail.scrollLeft > 8);
  shell.classList.toggle("rail-end", rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 8);
}, { capture: true, passive: true });

function scheduleRailOverflowSync() {
  if (railOverflowFrame) return;
  railOverflowFrame = requestAnimationFrame(syncRailOverflow);
}

const railResizeObserver = typeof ResizeObserver === "function"
  ? new ResizeObserver(scheduleRailOverflowSync)
  : null;
const railContentObserver = typeof MutationObserver === "function"
  ? new MutationObserver(scheduleRailOverflowSync)
  : null;

function observeRailOverflow() {
  let added = false;
  document.querySelectorAll(".poster-grid").forEach((grid) => {
    if (railOverflowObserved.has(grid)) return;
    railOverflowObserved.add(grid);
    added = true;
    // Resize catches viewport/sidebar changes; childList catches cards arriving.
    railResizeObserver?.observe(grid);
    railContentObserver?.observe(grid, { childList: true });
  });
  if (added) scheduleRailOverflowSync();
}

function wireRailButtons() {
  observeRailOverflow();
  document.querySelectorAll("[data-scroll-rail]").forEach((button) => {
    button.onclick = (event) => {
      event.stopPropagation();
      const rail = document.getElementById(button.dataset.scrollRail);
      if (!rail) return;
      const direction = Number(button.dataset.scrollDir || 1);
      // As many whole cards as are in view.
      const gap = parseFloat(getComputedStyle(rail).columnGap) || 0;
      const step = (rail.firstElementChild?.getBoundingClientRect().width || rail.clientWidth) + gap;
      const amount = Math.max(1, Math.floor((rail.clientWidth + gap) / step)) * step;
      rail.scrollBy({ left: amount * direction, behavior: "smooth" });
    };
  });
}

// The picture behind each page's title. One per page and visit, so that it does not
// change while the catalog fills in; each page starts at a different anime.
const PAGE_BACKDROP_START = { library: 0, schedule: 1, releases: 2, favorites: 3, settings: 4, sources: 5, profile: 6, "not-found": 7 };
let _pageBackdrops = {};
let _pageBackdropLooked = new Set();

function syncPageBackdrop() {
  const host = document.querySelector("#pageBackdrop");
  if (!host) return;
  const route = state.route;
  const wanted = route in PAGE_BACKDROP_START;
  const art = wanted ? pageBackdropArtwork(route) : "";
  host.classList.toggle("is-answer", Boolean(art && route === "library" && _libraryAnswer));
  if ((host.dataset.art || "") === art) return;
  host.dataset.art = art;
  [...host.children].forEach((old) => {
    old.classList.remove("is-ready");
    setTimeout(() => old.remove(), 700);
  });
  if (!art) return;
  const img = new Image();
  img.alt = "";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.onload = () => img.classList.add("is-ready");
  img.onerror = () => img.remove();
  img.src = imageDeliveryUrl(art, 1280, 84);
  host.appendChild(img);
}

function pageBackdropArtwork(route) {
  if (route === "library" && _libraryAnswer) return _libraryAnswer.show.tmdbBackdrop || getCarouselArtwork(_libraryAnswer.show) || "";
  // Each catalog has its own pictures: none of one ever stands behind the other.
  const adult = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  if (_pageBackdrops.adult !== adult) _pageBackdrops = { adult };
  if (_pageBackdrops[route]) return _pageBackdrops[route];
  if (state.isLoadingCatalog && !state.shows.length) return "";
  const landscape = (show) => adult ? (isAdultCatalogShow(show) ? getCarouselArtwork(show) : "") : show.tmdbBackdrop || verifiedCarouselArtwork(show.carouselArtwork, show.tmdbBackdrop) || "";
  const favorites = route === "favorites" ? catalogShows().filter((show) => isFavoriteShow(show)) : [];
  const pool = favorites.length ? favorites : catalogShows().slice(0, 60);
  const ready = pool.filter(landscape);
  const start = favorites.length ? 0 : PAGE_BACKDROP_START[route];
  if (ready.length) return (_pageBackdrops[route] = landscape(ready[start % ready.length]));
  const next = adult ? null : pool[start % Math.max(pool.length, 1)];
  if (next && !_pageBackdropLooked.has(next.id) && _pageBackdropLooked.size < 6) {
    _pageBackdropLooked.add(next.id);
    Promise.resolve(enrichTmdbImages(next, { refresh: false })).then(syncPageBackdrop).catch(() => {});
  }
  return "";
}

// --- Motion -----------------------------------------------------------------
// One vocabulary for the whole app: things arrive slowing down, rise a little and never
// bounce. Only opacity and transform move, so the page is not laid out again, and every
// element is moved by itself: a fading parent would switch the glass of the controls off.
const MOTION = { arrive: "cubic-bezier(0.05, 0.7, 0.1, 1)", page: 420, card: 380, step: 26 };
const MOTION_CARDS = ".show-card, .release-card, .trailer-card, .wide-card, .continue-card";
function motionAllowed() {
  return typeof Element.prototype.animate === "function" && !document.body.classList.contains("reduce-motion")
    && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function arrive(element, delay, rise, duration) {
  element.animate([{ opacity: 0, transform: `translateY(${rise}px)` }, { opacity: 1, transform: "none" }],
    { duration, delay, easing: MOTION.arrive, fill: "backwards" });
}

// Cards in view arrive from left to right and from top to bottom.
function arriveCards(root, wait = 0) {
  if (!root || !motionAllowed()) return;
  if (typeof onTv === "function" && onTv()) return;
  [...root.querySelectorAll(MOTION_CARDS)].slice(0, 90).forEach((card) => {
    const box = card.getBoundingClientRect();
    if (!box.width || box.top > window.innerHeight || box.bottom < 0 || box.left > window.innerWidth) return;
    arrive(card, wait + Math.round(box.left / window.innerWidth * 8 + box.top / window.innerHeight * 4) * MOTION.step, 16, MOTION.card);
  });
}

function arriveRoute(route) {
  if (!motionAllowed()) return;
  if (typeof onTv === "function" && onTv()) { arriveOnTv(document.querySelector("main")); return; }
  const sections = route === "home" ? [...document.querySelectorAll("main .content-band")] : [document.getElementById(route)];
  const shown = sections.filter((section) => section?.offsetHeight && section.getBoundingClientRect().top < window.innerHeight);
  shown.forEach((section) => {
    section.querySelectorAll(":scope > .section-heading, .releases-heading-copy, .settings-page-heading, .page-intro, .library-search, .library-letter-row, .library-select-wrap, .library-sort-wrap, .library-filter-reset, .releases-toolbar > *, .releases-year-nav, .releases-months, .releases-summary, .release-month-heading, .page-shelf > h2, .settings-rail, .settings-panel.is-active > *")
      .forEach((element, index) => { if (index < 24 && element.getBoundingClientRect().top < window.innerHeight) arrive(element, Math.min(index, 8) * 18, 10, MOTION.page); });
    arriveCards(section, 90);
  });
}

// Rows arrive as the page reaches them, once for each card.
const arrivedCards = new WeakSet();
const cardArrivals = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
  const allowed = motionAllowed();
  entries.forEach((entry) => {
    if (!entry.isIntersecting) return;
    cardArrivals.unobserve(entry.target);
    // Coming from below and barely in sight: never a card that was already being looked at.
    if (!allowed || entry.intersectionRatio > 0.4 || entry.boundingClientRect.top < window.innerHeight * 0.5) return;
    arrive(entry.target, Math.round(entry.boundingClientRect.left / window.innerWidth * 6) * MOTION.step, 22, MOTION.card);
  });
}, { threshold: 0 }) : null;
function watchArrivals(main) {
  if (!cardArrivals || (typeof onTv === "function" && onTv())) return;
  main.querySelectorAll(MOTION_CARDS).forEach((card) => {
    if (arrivedCards.has(card) || !card.offsetParent) return;
    arrivedCards.add(card);
    cardArrivals.observe(card);
  });
}

// The mark of the current tab travels from the one that had it.
function moveNavMark(from, to) {
  if (!from || !to || from === to || !motionAllowed()) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  if (!a.width || !b.width || Math.abs(a.top - b.top) > 4) return;
  try {
    to.animate([{ transform: `translateX(${a.left + a.width / 2 - b.left - b.width / 2}px)` }, { transform: "none" }], { duration: 360, easing: MOTION.arrive, pseudoElement: "::after" });
  } catch {}
}

// Another day, month or kind: what it brings arrives too. Runs after the lists' own handlers.
document.addEventListener("click", (event) => {
  if (!event.target.closest?.("[data-schedule-day], [data-release-month], [data-release-filter]")) return;
  arriveCards(document.getElementById(state.route));
});

// A premiere of the schedule, as a card or in the wide row, plays its trailer.
document.addEventListener("click", (event) => {
  const premiere = event.target.closest?.("#schedule [data-trailer]");
  const show = premiere && (_scheduleMemo.value || []).find((item) => item.toCome && item.trailerId === premiere.dataset.trailer);
  if (show) openTrailerModal(show.trailerId, "youtube", trailerWatchUrl({ id: show.trailerId, site: "youtube" }), null, { title: getShowTitle(show), meta: [scheduleCardNote(show).text, ...(show.genres || [])].join(" \u00b7 ") });
});

let _routeHistoryInit = false;
function setRoute(route, options = {}) {
  const requestedRoute = route;
  // Adult Mode uses the dated release calendar in place of the weekly schedule.
  if (route === "schedule" && typeof AdultMode !== "undefined" && AdultMode.isEnabled()) {
    route = "releases";
  }
  if (route !== requestedRoute && options.skipHistory) {
    appRouter()?.replace?.(routePathFor(route), { silent: true });
    state.currentRouteInfo = appRouter()?.current?.();
    updateRouteMeta(state.currentRouteInfo);
  }
  if (!APP_ROUTES.includes(route)) route = "not-found";
  if (route !== "library") cancelLibraryAutoLoad();
  if (route === "schedule") _scheduleSelectedDay = (new Date().getDay() + 6) % 7;
  const changed = state.route !== route;
  const markFrom = typeof moveNavMark === "function" ? document.querySelector(".nav-link.is-active") : null;
  state.route = route;
  document.body.dataset.route = route;
  if (typeof syncVideoPreviews === "function") syncVideoPreviews();
  if (!options.skipHistory) {
    const path = routePathFor(route);
    const router = appRouter();
    if (router?.navigate) {
      router.navigate(path, { replace: !_routeHistoryInit, silent: true });
    } else if (location.pathname !== path) {
      history[_routeHistoryInit ? "pushState" : "replaceState"](null, "", path);
    }
    state.currentRouteInfo = router?.parsePath ? router.parsePath(location.pathname) : state.currentRouteInfo;
    updateRouteMeta(state.currentRouteInfo || { name: route, title: document.title });
  }
  _routeHistoryInit = true;
  // Returning Home starts fresh: clear any active search so Home shows the full
  // Latest Episodes instead of a filtered leftover from the Search tab.
  const clearedSearch = route === "home" && Boolean(state.search);
  if (clearedSearch) {
    state.search = "";
    [searchInput, searchInputTop, searchInputLibrary, searchInputAniPub].forEach((el) => {
      if (el) el.value = "";
    });
    document.querySelectorAll(".search-box .search-clear").forEach((c) => { c.hidden = true; });
  }
  document.querySelectorAll(".nav-link").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.route === route || (route === "not-found" && button.dataset.route === "home"));
  });

  syncRouteVisibility();
  if (route === "home" || route === "schedule") {
    scheduleAnimeAv1LatestLoad();
  }
  if (route === "schedule" && typeof airingWeekIndex === "function" && !airingWeekIndex()) enrichCatalogAiringData();
  scheduleDiscoveryReleaseRefresh();
  if ((route === "sources" || route === "library") && !state.externalSourcesLoaded) {
    scheduleExternalSourcesLoad({ force: true });
  }
  renderNow();
  if (changed && typeof arriveRoute === "function") {
    moveNavMark(markFrom, document.querySelector(".nav-link.is-active"));
    // In the same frame as the change, once the rows have their place.
    window.scrollTo({ top: 0, behavior: "instant" });
    if (typeof fitScreens === "function") fitScreens();
    arriveRoute(route);
  }
  if (!options.keepScroll || changed) scrollToRoute(route);
  refreshFocusables();
}

function syncRouteVisibility() {
  document.querySelectorAll("[data-section]").forEach((section) => {
    if (section.id === "continueWatching" || section.id === "continueWatchingAdult") {
      if (state.route !== "home") {
        section.classList.add("is-hidden");
        section.setAttribute("aria-hidden", "true");
      }
      return;
    }
    const isHomeExtra = state.route === "home" && section.id === "latest";
    const isTarget = section.id === state.route;
    const hidden = !(isHomeExtra || isTarget);
    section.classList.toggle("is-hidden", hidden);
    section.setAttribute("aria-hidden", hidden ? "true" : "false");
  });
  // Tag whichever band ends up last so CSS can drop its bottom padding. That
  // padding is the gap to the NEXT band, and on the last one it is just dead
  // space closing the page - roughly 95px of nothing sat under the final row of
  // cards once the rail's own padding and main's were added to it. A CSS
  // :last-of-type cannot do this: the DOM-last band is usually a hidden route
  // (#profile on home), so the last VISIBLE one has to be found here.
  const bands = [...document.querySelectorAll("main > .content-band")];
  let lastVisibleBand = null;
  bands.forEach((band) => {
    band.classList.remove("is-last-band");
    if (!band.classList.contains("is-hidden")) lastVisibleBand = band;
  });
  lastVisibleBand?.classList.add("is-last-band");
  if (searchInputTop) searchInputTop.closest(".stremio-search").hidden = state.route !== "home";
  if (searchInputLibrary) searchInputLibrary.closest(".library-search").hidden = state.route !== "library";
  if (addonSections) addonSections.hidden = state.route !== "home" || !addonSections.innerHTML.trim();
}

function scrollToRoute(route) {
  window.requestAnimationFrame(() => {
    const target = state.pendingRouteFocus ? document.getElementById(state.pendingRouteFocus) : null;
    if (target && !target.classList.contains("is-hidden")) {
      target.scrollIntoView({ block: "start", behavior: "smooth" });
      state.pendingRouteFocus = "";
      return;
    }
    window.scrollTo({ top: 0, behavior: "auto" });
    screenStop = 0;
    screenRest = 0;
  });
}

async function openShow(id, target = {}) {
  // The page of a title has code of its own (index.html, data-title-part), and this is in the last of it.
  if (typeof clearMegaPreparation !== "function") {
    const from = location.pathname;
    try { await window.ZenkaiTitleParts(); }
    catch { await wait(700); await window.ZenkaiTitleParts(); }
    if (location.pathname !== from) return; // gone somewhere else meanwhile
  }
  const openStartedAt = Date.now();
  const wantedId = String(id || "");
  // Remember the card + scroll offset so closing the detail view returns the
  // user exactly where they were instead of snapping back to the top.
  if (!overlay || overlay.hidden) {
    state.lastOpenedShowId = wantedId;
    state.catalogScrollY = window.scrollY || window.pageYOffset || 0;
    if (typeof measurePage === "function") measurePage();
  }
  const paintedShow = target.showRef;
  let show = paintedShow && (String(paintedShow.id) === wantedId || getShowKey(paintedShow) === wantedId)
    ? paintedShow
    : state.shows.find((entry) => String(entry.id) === wantedId || getShowKey(entry) === wantedId);
  if (!show) {
    const addonShow = state.addonSections.flatMap((section) => section.items || []).find((entry) => String(entry.id) === wantedId || getShowKey(entry) === wantedId);
    if (addonShow) {
      show = addonShow;
      if (!state.shows.some((entry) => entry.id === addonShow.id || getShowKey(entry) === getShowKey(addonShow))) {
        state.shows = [...state.shows, addonShow];
      }
    }
  }
  // AnimeAV1-only "Latest Episodes" cards (niche shows not in the AniList catalog)
  // live in a side registry — promote into the catalog so the open flow can run.
  if (!show && state.av1Shows?.has(wantedId)) {
    show = state.av1Shows.get(wantedId);
    if (!state.shows.some((entry) => entry.id === show.id)) state.shows = [...state.shows, show];
  }
  if (!show) return;
  if (typeof NewEpisodes !== "undefined") NewEpisodes.opened(show);
  const jojoTarget = resolveDiamondOpenTarget(show, target) || resolveJojoOpenTarget(show, target);
  if (jojoTarget) {
    show = jojoTarget.show;
    target = jojoTarget.target;
    if (target.skipHistory) {
      appRouter()?.replace?.(target.episodeNumber
        ? episodePathForShow(show, target.seasonNumber, target.episodeNumber, target.seasonPart)
        : animePathForShow(show), { silent: true });
      state.currentRouteInfo = appRouter()?.parsePath?.(location.pathname) || state.currentRouteInfo;
    }
  }
  if (!target.skipHistory) {
    const path = target.playIntent && target.episodeNumber
      ? episodePathForShow(show, target.seasonNumber || extractSeasonNumber(show.title, 1), target.episodeNumber, target.seasonPart || "")
      : animePathForShow(show);
    appRouter()?.navigate?.(path, { silent: true });
    state.currentRouteInfo = appRouter()?.parsePath?.(location.pathname) || state.currentRouteInfo;
  }
  state.activeShow = show;
  // A watch link can start skip-time lookup now. Detail-only visits wait for Play.
  if (target.playIntent) warmSkipTimes(show);
  state.activeEpisodeUrl = "";
  state.activeEpisode = null;
  // Opening a show from a card/poster must land on the detail view, not start
  // playing. applyOpenTarget below still pre-selects an episode (it falls back to
  // show.episode, the latest one), which is wanted for highlighting - but that
  // selection alone must never mount the player. Only a Play button or an episode
  // click sets this.
  state.playIntent = Boolean(target.playIntent);
  // Metadata now lives on the cinematic left column, so the right panel opens
  // straight to the episode list (matches the reference composition).
  state.activeDetailTab = target.tab === "seasons" ? "seasons" : "episodes";
  state.activeSeasonIndex = 0;
  state.activeEpisodeChunkIndex = 0;
  state.detailTabSwitched = true;
  const openToken = `${show.id || getShowKey(show)}:${Date.now()}`;
  clearMegaPreparation();
  state.activeOpenToken = openToken;
  watchDescriptionExpanded = false;
  state.pendingLatestEpisodeReveal = target.revealLatestEpisode ? openToken : null;
  _latestEpisodeRowsObserver?.disconnect();
  updateRouteMeta(state.currentRouteInfo || {}, show, target);
  setWatchDetailLoading(true, openToken);

  // ── Stop warming the rest of the catalogue while a show is open ──────────
  // The warm fires ~80 requests across two workers, and a browser only opens
  // about six connections per host - so the show you just opened queued behind
  // all of it at the connection level, not in any app queue. Observed on
  // production: a detail page still showing "Local source title." with no
  // metadata and no episode list 40s after opening, while the network log was
  // full of 200s for other titles. Yielding the connections to the show being
  // looked at is the whole fix. Warming resumes on close; partially-warmed shows
  // are only skipped once _metadataPreloadComplete is set, so nothing is
  // stranded half-done.
  pauseVisibleMetadataWarm();

  // A direct /watch route already identifies its provider episode. Start that
  // lookup before any franchise/season work so network time overlaps the first
  // paint. Episode activation later joins the same lookup.
  Promise.resolve(warmPrimaryPlaybackIntent(show, target)).catch(() => {});

  // Paint from fields already present on the card. Passing an empty season list
  // deliberately avoids relation normalization and placeholder episode repair
  // on this first frame; the authoritative season snapshot replaces it just
  // after the browser has displayed the overlay.
  const openingSeasons = [];
  resetVideoFrame(openingSeasons);
  syncWatchHeading(show, null, openingSeasons);
  renderWatchDescription(show);
  setFavoriteButtonState(isFavoriteShow(show));
  if (episodeList) {
    episodeList.hidden = true;
    episodeList.replaceChildren();
    episodeList.dataset.scrollContext = "";
  }
  overlay.hidden = false;
  if (typeof coverPage === "function") coverPage(true);
  overlay.classList.remove("is-closing");
  document.body.classList.add("watch-detail-open");

  // Kick off only the already-known card artwork here. Season-specific artwork
  // waits until the canonical season has been selected below.
  try {
    const poster = getWatchPosterArtwork(show, null);
    const background = getWatchBackdropArtwork(show, null);
    if (poster) preloadArtworkImage(poster, 640, 90, true);
    if (background && background !== poster) preloadCinematicBackdrop(background, true);
  } catch { /* non-fatal */ }

  // Land focus on the Play action (remote-friendly) so OK plays and D-pad reaches
  // the episode list — instead of the easily-missed close button.
  const playBtn = document.querySelector("#fakePlay");
  // On a TV the page opens at its top: where the button is need not be asked.
  if (playBtn && typeof onTv === "function" && onTv()) { playBtn.focus({ preventScroll: true }); setTvFocus(playBtn); }
  else if (playBtn) focusElement(playBtn); else closeOverlay.focus();

  // A requestAnimationFrame callback itself runs before paint. Queue the work as
  // a task from that callback so the shell above is committed first, then build
  // the canonical franchise and episode UI without delaying the click response.
  requestAnimationFrame(() => {
    window.setTimeout(() => {
      if (state.activeOpenToken !== openToken) return; // user already closed/navigated

      // Provider pages number each separately published sequel/cour as Season 1.
      // Apply the baked relation identity before building the one shared season
      // snapshot, otherwise sequel routes can cache metadata under Season 1.
      ensureFranchiseShowsInCatalog(show);
      const detailSeasons = getDetailSeasons(show);
      applyOpenTarget(show, target, detailSeasons);
      const activeSeason = detailSeasons[state.activeSeasonIndex] || detailSeasons[0] || null;

      resetVideoFrame(detailSeasons);

      // Attach the coalesced primary lookup to the real episode while metadata
      // and artwork hydrate. Fuzzy matching and fallbacks stay in the normal
      // fully-hydrated playback pipeline.
      const targetEpisode = state.activeEpisode?.episode;
      const isAdultShow = typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show);
      if (state.playIntent && targetEpisode && !isAdultShow && (
        isScraperEnabled("animeneon") || isScraperEnabled("animeav1")
      )) {
        const { seasonNumber } = selectedSeasonIdentity(show, state.activeEpisode);
        Promise.resolve(warmEpisodePlaybackIntent(show, targetEpisode, seasonNumber, {
          timeoutMs: 6500,
          prefetchSegment: true
        })).catch(() => {});
      } else if (!isAdultShow && !state.playIntent && !document.hidden
        && !navigator.connection?.saveData && !/^(slow-)?2g$/.test(navigator.connection?.effectiveType || "")) {
        // Warm the selected episode, or the default Play row on an untargeted page.
        // Warm its source metadata. Media requests wait for episode intent.
        const row = targetEpisode || (target.episodeNumber == null && detailSeasons[0]?.episodes?.[0]);
        if (row && !row.locked && !row.unavailable) {
          Promise.resolve(warmPrimaryPlaybackIntent(show, {
            episodeNumber: getCanonicalEpisodeNumber(row, 1),
            providerEpisodeId: getInventoryProviderEpisodeId(show, row),
            providerAnimeSlug: row.providerAnimeSlug
          })).catch(() => {});
        }
        if (typeof scheduleLikelyEpisodePreload === "function") scheduleLikelyEpisodePreload(show, openToken);
      }

      renderEpisodeList(show, {
        seasons: detailSeasons,
        franchiseReady: !isAdultShow,
        hydrateExtras: false
      });
      if (watchDetailsReady(show, detailSeasons)) {
        setWatchDetailLoading(false, openToken);
        if (typeof smartPreload !== "undefined") smartPreload?.opened(Date.now() - openStartedAt);
      }
      resetEpisodePanelScroll();
      refreshFocusables();

      try {
        const poster = getWatchPosterArtwork(show, activeSeason);
        const background = getWatchBackdropArtwork(show, activeSeason);
        if (poster) preloadArtworkImage(poster, 640, 90, true);
        if (background && background !== poster) preloadCinematicBackdrop(background, true);
        scheduleSeasonArtworkWarm(show, state.activeSeasonIndex, detailSeasons);
      } catch { /* non-fatal */ }

      hydrateOpenShowDetails(show, target, openToken);
    }, 0);
  });
}

async function hydrateOpenShowDetails(show, target = {}, openToken = "") {
  try {
    void hydrateFullShowDescription(show);
    if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) {
      await hydrateAdultShowDetails(show);
      if (state.activeOpenToken !== openToken || state.activeShow?.id !== show.id) return;
      if (!state.activeEpisode) applyOpenTarget(show, target);
      const adultSeasons = getDetailSeasons(show);
      // Don't rebuild the episode list out from under an open source picker.
      if (!episodeList?.querySelector(".side-source-picker")) {
        renderEpisodeList(show, { seasons: adultSeasons, hydrateExtras: false });
      }
      syncWatchHeading(show, null, adultSeasons);
      renderWatchDescription(show);
      if (state.activeEpisode && target.playIntent) {
        const frame = document.querySelector("#videoFrame");
        const background = getWatchBackdropArtwork(show, state.activeEpisode.season);
        frame?.style.setProperty("--watch-bg", background ? `url("${background}")` : "none");
        const selected = state.activeEpisode;
        const { seasonNumber } = selectedSeasonIdentity(show, selected);
        schedulePlaybackSourceOptions(show, selected.episode, seasonNumber, { autoReplay: true });
        // Keep the episode list up rather than swapping it for the source picker -
        // see selectEpisodeByPosition. Servers stay reachable from the Servers
        // button under the player.
        if (frame) renderEpisodeList(show, { seasons: adultSeasons, hydrateExtras: false });
      } else {
        resetVideoFrame(adultSeasons);
        prepareSelectedMega(show, likelyEpisodeSelection(show, adultSeasons)?.episode);
      }
      refreshFocusables();
      return;
    }
    // For metadata-only shows (scrapled, AniList/Jikan, etc.) that have no
    // native episode endpoint, run ALL source hydrators in parallel so the
    // episode list fills in from whichever provider matches the title fastest.
    const isNativeSource = isAniPubShow(show) || isJimovShow(show);
    // Several providers can settle in the same task. Collapse those completions
    // into one frame so a long episode list is never rebuilt four times in a row.
    let refreshQueued = false;
    let redrawCost = 0;
    const refreshSeasonsNow = () => {
      if (state.activeOpenToken !== openToken || state.activeShow?.id !== show.id) return;
      const startedAt = performance.now();
      try {
        const seasons = getDetailSeasons(show);
        syncWatchHeading(show, null, seasons);
        renderWatchDescription(show);
        // Don't clobber the source picker if the user has already selected an
        // episode. The left-side metadata can still update independently.
        if (!episodeList?.querySelector(".side-source-picker")) {
          renderEpisodeList(show, {
            seasons,
            franchiseReady: true,
            hydrateExtras: false,
            onlyIfChanged: true
          });
        }
        if (watchDetailsReady(show, seasons)) setWatchDetailLoading(false, openToken);
        refreshFocusables();
      } catch (error) { /* non-fatal */ }
      redrawCost = performance.now() - startedAt;
    };
    const refreshSeasonsIfActive = () => {
      if (refreshQueued || state.activeOpenToken !== openToken || state.activeShow?.id !== show.id) return;
      refreshQueued = true;
      // A phone that takes long to draw the list gets time for a tap or a scroll
      // before the next one, and the answers that arrive meanwhile share it.
      // On a TV the page has just been drawn, and the first answers come together.
      const schedule = typeof onTv === "function" && onTv()
        ? (callback) => window.setTimeout(callback, Math.max(450, Math.min(redrawCost * 3, 900)))
        : redrawCost > 24
        ? (callback) => window.setTimeout(callback, Math.min(redrawCost * 3, 900))
        : window.requestAnimationFrame || ((callback) => window.setTimeout(callback, 0));
      schedule(() => {
        if (!refreshQueued) return;
        refreshQueued = false;
        refreshSeasonsNow();
      });
    };

    // Metadata identity becomes usable as soon as AniList returns, not after the
    // slower Jikan enrichment finishes. Franchise, episode-title and TMDB work can
    // start from that point and run concurrently.
    let identityResolved = false;
    let resolveIdentity;
    const identityReady = new Promise((resolve) => { resolveIdentity = resolve; });
    const revealIdentity = () => {
      if (identityResolved) return;
      if (!show.anilistId && !show.malId) return;
      identityResolved = true;
      resolveIdentity(show);
    };
    revealIdentity();

    const canonicalMetadata = Promise.resolve(hydrateCanonicalAnimeMetadata(show, {
      onProgress: () => {
        revealIdentity();
        refreshSeasonsIfActive();
      }
    })).catch(() => show).then(() => {
      if (!identityResolved) {
        identityResolved = true;
        resolveIdentity(show);
      }
      refreshSeasonsIfActive();
      return show;
    });

    const aniPubEpisodes = Promise.resolve(
      isAniPubShow(show) ? hydrateAniPubEpisodes(show) : show
    ).then((value) => { refreshSeasonsIfActive(); return value; });
    const jimovEpisodes = Promise.resolve(
      isJimovShow(show) ? hydrateJimovEpisodes(show) : show
    ).then((value) => { refreshSeasonsIfActive(); return value; });
    const addonSources = Promise.resolve(
      !isNativeSource ? enrichShowFromAllSources(show) : show
    ).then((value) => { refreshSeasonsIfActive(); return value; });

    const franchise = identityReady
      .then(() => hydrateShowAniListFranchise(show))
      .then((value) => {
        ensureFranchiseShowsInCatalog(show);
        refreshSeasonsIfActive();
        return value;
      });
    show._extrasTried = true;
    const extras = identityReady
      .then(() => fetchAniListShowExtras(show))
      .then((value) => { refreshSeasonsIfActive(); return value; });
    const tmdb = identityReady
      .then(() => enrichTmdbImages(show, { refresh: false }))
      .then((value) => { refreshSeasonsIfActive(); return value; });
    const animeAv1 = Promise.resolve(hydrateAnimeAv1Slug(show)).then(async (value) => {
      if (
        state.activeOpenToken === openToken
        && state.activeShow?.id === show.id
        && state.activeEpisode?.episode
        && isScraperEnabled("animeav1")
      ) {
        await attachAnimeAv1Sources(show, state.activeEpisode.episode);
        warmTopEpisodeSources(state.activeEpisode.episode, 1);
      }
      return value;
    });

    await Promise.allSettled([
      aniPubEpisodes,
      jimovEpisodes,
      addonSources,
      canonicalMetadata,
      franchise,
      extras,
      tmdb,
      animeAv1
    ]);
    if (state.activeOpenToken !== openToken || state.activeShow?.id !== show.id) return;
    // Ensure every franchise entry (movies, OVAs, related seasons) has a minimal
    // show object in state.shows so openShow() can navigate to them on click.
    ensureFranchiseShowsInCatalog(show);
    if (typeof onTv === "function" && onTv()) requestIdleCallback(() => scheduleFranchiseArtworkWarm(show), { timeout: 4000 });
    else scheduleFranchiseArtworkWarm(show);
    if (typeof yieldToPage === "function") {
      await yieldToPage();
      if (state.activeOpenToken !== openToken || state.activeShow?.id !== show.id) return;
    }
    const hydratedSeasons = getDetailSeasons(show);
    scheduleSeasonArtworkWarm(show, state.activeSeasonIndex, hydratedSeasons);
    // Only re-apply the open target if no episode was selected yet (e.g. episodes
    // weren't loaded at openShow time). Skip if the user already navigated manually.
    if (!state.activeEpisode) {
      applyOpenTarget(show, target, hydratedSeasons);
    }
    if (state.activeEpisode?.episode) {
      const { seasonNumber } = selectedSeasonIdentity(show, state.activeEpisode);
      await attachPlaybackSourceOptions(show, state.activeEpisode.episode, seasonNumber);
      if (state.activeOpenToken !== openToken || state.activeShow?.id !== show.id) return;
    }
    // Background hydration finished. If the user already opened the source picker
    // (Play / episode click), DON'T rebuild the episode list — it lives inside
    // #episodeList and rebuilding would close the picker mid-load and bounce them
    // back to the episode list. The picker refreshes itself as new sources land.
    refreshQueued = false;
    if (!episodeList?.querySelector(".side-source-picker")) {
      renderEpisodeList(show, {
        seasons: hydratedSeasons,
        franchiseReady: true,
        hydrateExtras: false,
        onlyIfChanged: true
      });
    }
    syncWatchHeading(show, null, hydratedSeasons);
    renderWatchDescription(show);
    setFavoriteButtonState(isFavoriteShow(show));
    // Pre-fetch sources in the background so they're ready, but only OPEN the
    // source picker when the user explicitly intends to play (Play button or an
    // episode click). Opening a show from a card/poster lands on the detail view.
    if (state.activeEpisode) {
      const ep = state.activeEpisode;
      const { seasonNumber } = selectedSeasonIdentity(show, ep);
      schedulePlaybackSourceOptions(show, ep.episode, seasonNumber, { autoReplay: Boolean(target.playIntent) });
      if (target.playIntent) {
        const frame = document.querySelector("#videoFrame");
        if (frame && !document.body.classList.contains("player-cinema-open")) {
          const background = getWatchBackdropArtwork(show, ep.season);
          frame.style.setProperty("--watch-bg", background ? `url("${background}")` : "none");
          // Keep the episode list up rather than swapping it for the source picker -
          // see selectEpisodeByPosition. Regular shows pick a server in the
          // player's own menu.
          renderEpisodeList(show, {
            seasons: hydratedSeasons,
            franchiseReady: true,
            hydrateExtras: false
          });
        }
      }
    }
    refreshFocusables();
  } catch (error) {
    console.warn("Anime details continued without remote episode hydration:", error);
  } finally {
    if (state.activeOpenToken === openToken && state.activeShow?.id === show.id) {
      setWatchDetailLoading(false, openToken);
    }
  }
}

async function hydrateAnime1vEpisodes(show) {
  if (!show || show.anime1vEpisodesLoaded) return show;
  const animeUrl = show.anime1vUrl || show.siteUrl;
  const provider = show.provider || inferAnime1vProvider(animeUrl);
  const endpoint = show.episodeEndpoint || "/api/anime1v/episodes";
  if (!animeUrl || !endpoint) return show;
  try {
    const url = new URL(resolveSourceEndpoint(endpoint), location.href);
    url.searchParams.set("url", animeUrl);
    if (provider) url.searchParams.set("provider", provider);
    if (getAnime1vApiKey()) url.searchParams.set("apiKey", getAnime1vApiKey());
    const response = await fetchWithTimeout(url.toString(), { cache: "no-store" }, 20000);
    if (!response.ok) throw new Error("Anime1v episode endpoint unavailable");
    const payload = await response.json();
    if (!payload.ok || !Array.isArray(payload.episodes) || !payload.episodes.length) return show;
    const mergedImage = payload.image || payload.poster || payload.cover || payload.thumbnail || show.image || "";
    const mergedDescription = payload.description || payload.synopsis || show.description || "";
    if (mergedImage && !show.image) show.image = mergedImage;
    if (payload.banner || payload.backdrop || mergedImage) show.banner = payload.banner || payload.backdrop || show.banner || mergedImage;
    if (mergedDescription) {
      const description = cleanDescription(mergedDescription, Infinity);
      if (description.length > String(show.description || "").length) show.description = description;
    }
    const seasonNumber = extractSeasonNumber(payload.title || show.title, extractSeasonNumber(show.title, 1));
    const episodes = repairEpisodeGaps(payload.episodes.map((episode) => ({
      ...episode,
      id: episode.id || `${show.id}-anime1v-${episode.episode || episode.number}`,
      title: episode.title || `Episode ${episode.episode || episode.number}`,
      season: episode.season || seasonNumber,
      episode: episode.episode || episode.number,
      server: episode.server || provider || "Anime1v",
      sourceOptions: normalizeEpisodeSourceOptions(episode),
      locked: episode.locked ?? !(getEpisodeUrl(episode) || episode.externalUrl || episode.streamResolver),
      availableAudio: episode.availableAudio || ["japanese"],
      availableSubs: episode.availableSubs || ["spanish", "none"],
      defaultAudio: episode.defaultAudio || "japanese",
      defaultSubs: episode.defaultSubs || "spanish"
    })), seasonNumber);
    show.episode = episodes.length;
    show.episodes = episodes;
    show.seasons = [{
      season: seasonNumber,
      title: `Season ${seasonNumber}`,
      sourceTitle: show.title,
      image: show.image || mergedImage,
      playable: true,
      episodes
    }];
    show.anime1vEpisodesLoaded = true;
    state.shows = state.shows.map((entry) => entry.id === show.id ? show : entry);
    state.addonSections = state.addonSections.map((section) => ({
      ...section,
      items: (section.items || []).map((entry) => entry.id === show.id ? show : entry)
    }));
  } catch (error) {
    console.warn("Anime1v episodes could not load:", error);
    show.anime1vError = error.message;
  }
  return show;
}

function isAnime1vShow(show) {
  return /anime1v/i.test(String(show?.source || ""))
    || /anime1v/i.test(String(show?.id || ""))
    || Boolean(show?.anime1vUrl);
}

async function hydrateConsumetEpisodes(show) {
  if (!show || show.consumetEpisodesLoaded) return show;
  const consumetId = show.consumetId || show.consumetUrl || show.siteUrl;
  const endpoint = show.episodeEndpoint || "/api/consumet/kickassanime/info";
  if (!consumetId || !endpoint) return show;
  try {
    const url = new URL(resolveSourceEndpoint(endpoint), location.href);
    url.searchParams.set("id", consumetId);
    const response = await fetchWithTimeout(url.toString(), { cache: "no-store" }, 20000);
    if (!response.ok) throw new Error("Consumet KickAssAnime episode endpoint unavailable");
    const payload = await response.json();
    if (!payload.ok || !Array.isArray(payload.episodes) || !payload.episodes.length) return show;
    if (payload.image && !show.image) show.image = payload.image;
    if (payload.banner && !show.banner) show.banner = payload.banner;
    if (payload.description) {
      const description = cleanDescription(payload.description, Infinity);
      if (description.length > String(show.description || "").length) show.description = description;
    }
    const seasonNumber = extractSeasonNumber(payload.title || show.title, extractSeasonNumber(show.title, 1));
    const episodes = repairEpisodeGaps(payload.episodes.map((episode) => ({
      ...episode,
      id: episode.id || `${show.id}-consumet-${episode.episode || episode.number}`,
      season: episode.season || seasonNumber,
      episode: episode.episode || episode.number,
      server: episode.server || "Consumet KickAssAnime",
      sourceOptions: normalizeEpisodeSourceOptions(episode),
      locked: episode.locked ?? !(getEpisodeUrl(episode) || episode.externalUrl || episode.streamResolver),
      availableAudio: episode.availableAudio || ["japanese"],
      availableSubs: episode.availableSubs || ["spanish", "spanish-translated", "english", "none"],
      defaultAudio: episode.defaultAudio || "japanese",
      defaultSubs: episode.defaultSubs || "spanish"
    })), seasonNumber);
    show.episode = episodes.length;
    show.episodes = episodes;
    show.seasons = [{
      season: seasonNumber,
      title: `Season ${seasonNumber}`,
      sourceTitle: show.title,
      image: show.image,
      playable: true,
      episodes
    }];
    show.consumetEpisodesLoaded = true;
    state.shows = state.shows.map((entry) => entry.id === show.id ? show : entry);
    state.addonSections = state.addonSections.map((section) => ({
      ...section,
      items: (section.items || []).map((entry) => entry.id === show.id ? show : entry)
    }));
  } catch (error) {
    console.warn("Consumet KickAssAnime episodes could not load:", error);
    show.consumetError = error.message;
  }
  return show;
}

function isConsumetShow(show) {
  return /consumet|kickassanime/i.test(String(show?.source || ""))
    || /consumet-kaa/i.test(String(show?.id || ""))
    || Boolean(show?.consumetId || show?.consumetUrl);
}

async function hydrateRapidAnimeEpisodes(show) {
  if (!show || show.rapidAnimeEpisodesLoaded) return show;
  const animeId = show.rapidAnimeId || show.aliases?.[0] || show.siteUrl || show.id;
  const endpoint = show.episodeEndpoint || "/api/rapid-anime/info";
  if (!animeId || !endpoint) return show;
  try {
    const url = new URL(resolveSourceEndpoint(endpoint), location.href);
    url.searchParams.set("id", String(animeId).replace(/^rapid-anime-/, ""));
    const response = await fetchWithTimeout(url.toString(), { cache: "no-store" }, 20000);
    if (!response.ok) throw new Error("RapidAPI episode endpoint unavailable");
    const payload = await response.json();
    if (!payload.ok || !Array.isArray(payload.episodes) || !payload.episodes.length) return show;
    if (payload.image && !show.image) show.image = payload.image;
    if (payload.banner && !show.banner) show.banner = payload.banner;
    if (payload.description) {
      const description = cleanDescription(payload.description, Infinity);
      if (description.length > String(show.description || "").length) show.description = description;
    }
    const seasonNumber = extractSeasonNumber(payload.title || show.title, extractSeasonNumber(show.title, 1));
    const episodes = repairEpisodeGaps(payload.episodes.map((episode) => ({
      ...episode,
      id: episode.id || `${show.id}-rapid-${episode.episode || episode.number}`,
      title: episode.title || `Episode ${episode.episode || episode.number}`,
      season: episode.season || seasonNumber,
      episode: episode.episode || episode.number,
      server: episode.server || "RapidAPI Anime Streaming",
      sourceOptions: normalizeEpisodeSourceOptions(episode),
      locked: episode.locked ?? !(getEpisodeUrl(episode) || episode.externalUrl || episode.streamResolver),
      availableAudio: episode.availableAudio || ["japanese"],
      availableSubs: episode.availableSubs || ["spanish", "spanish-translated", "english", "none"],
      defaultAudio: episode.defaultAudio || "japanese",
      defaultSubs: episode.defaultSubs || "spanish"
    })), seasonNumber);
    show.episode = episodes.length;
    show.episodes = episodes;
    show.seasons = [{
      season: seasonNumber,
      title: `Season ${seasonNumber}`,
      sourceTitle: show.title,
      image: show.image,
      playable: true,
      episodes
    }];
    show.rapidAnimeEpisodesLoaded = true;
    state.shows = state.shows.map((entry) => entry.id === show.id ? show : entry);
    state.addonSections = state.addonSections.map((section) => ({
      ...section,
      items: (section.items || []).map((entry) => entry.id === show.id ? show : entry)
    }));
  } catch (error) {
    console.warn("RapidAPI Anime Streaming episodes could not load:", error);
    show.rapidAnimeError = error.message;
  }
  return show;
}

function isRapidAnimeShow(show) {
  return /rapidapi anime streaming|rapid-anime/i.test(String(show?.source || ""))
    || /rapid-anime/i.test(String(show?.id || ""))
    || Boolean(show?.rapidAnimeId);
}

async function hydrateJimovEpisodes(show) {
  if (!show || show.jimovEpisodesLoaded) return show;
  const jimovUrl = show.jimovUrl || show.siteUrl;
  const endpoint = show.episodeEndpoint || "/api/jimov/tioanime/info";
  if (!jimovUrl || !endpoint) return show;
  try {
    const url = new URL(resolveSourceEndpoint(endpoint), location.href);
    url.searchParams.set("url", jimovUrl);
    const response = await fetchWithTimeout(url.toString(), { cache: "no-store" }, 20000);
    if (!response.ok) throw new Error("JIMOV episode endpoint unavailable");
    const payload = await response.json();
    if (!payload.ok || !Array.isArray(payload.episodes) || !payload.episodes.length) return show;
    if (payload.image && !show.image) show.image = payload.image;
    if (payload.banner && !show.banner) show.banner = payload.banner;
    if (payload.description) {
      const description = cleanDescription(payload.description, Infinity);
      if (description.length > String(show.description || "").length) show.description = description;
    }
    const episodes = repairEpisodeGaps(payload.episodes.map((episode) => ({
      ...episode,
      id: episode.id || `${show.id}-jimov-${episode.episode || episode.number}`,
      season: episode.season || 1,
      episode: episode.episode || episode.number,
      server: episode.server || "JIMOV TioAnime",
      sourceOptions: normalizeEpisodeSourceOptions(episode),
      locked: episode.locked ?? !(getEpisodeUrl(episode) || episode.externalUrl || episode.streamResolver),
      availableAudio: episode.availableAudio || ["japanese"],
      availableSubs: episode.availableSubs || ["spanish", "none"],
      defaultAudio: episode.defaultAudio || "japanese",
      defaultSubs: episode.defaultSubs || "spanish"
    })), 1);
    show.episode = episodes.length;
    show.episodes = episodes;
    show.seasons = [{
      season: 1,
      title: "Season 1",
      sourceTitle: show.title,
      image: show.image,
      playable: true,
      episodes
    }];
    show.jimovEpisodesLoaded = true;
    state.shows = state.shows.map((entry) => entry.id === show.id ? show : entry);
    state.addonSections = state.addonSections.map((section) => ({
      ...section,
      items: (section.items || []).map((entry) => entry.id === show.id ? show : entry)
    }));
  } catch (error) {
    console.warn("JIMOV episodes could not load:", error);
    show.jimovError = error.message;
  }
  return show;
}

function isJimovShow(show) {
  return /jimov/i.test(String(show?.source || ""))
    || /jimov/i.test(String(show?.id || ""))
    || Boolean(show?.jimovUrl);
}

// Enrich a metadata-only show (scrapled-catalog, AniList/Jikan) by searching
// all available sources by title in parallel. Each successful hit patches the
// show's image/banner/description and unlocks the matching episode objects so
// they are playable without re-fetching.
async function enrichShowFromAllSources(show) {
  if (!show || show.enriched) return show;
  show.enriched = true;
  const title = normalizeTitle(show.title);
  if (!title) return show;

  // Search each addon section for a title match and copy metadata + episode URLs
  const addonMatches = state.addonSections.flatMap((section) =>
    (section.items || []).filter((item) => {
      const score = titleMatchScore(item, show);
      return score >= 80;
    })
  );
  addonMatches.forEach((match) => {
    if (!show.image && match.image) show.image = match.image;
    if (!show.banner && match.banner) show.banner = match.banner;
    if (show.description?.length < 60 && match.description?.length > show.description?.length) {
      show.description = match.description;
    }
    // Copy any direct video URL or externalUrl from matched episode 0
    const matchEp = match.episodes?.[0] || {};
    const existingEp = show.episodes?.[0];
    if (existingEp && !getEpisodeUrl(existingEp) && getEpisodeUrl(matchEp)) {
      existingEp.videoUrl = getEpisodeUrl(matchEp);
      existingEp.locked = false;
    }
    if (existingEp && !existingEp.externalUrl && matchEp.externalUrl) {
      existingEp.externalUrl = matchEp.externalUrl;
      existingEp.externalType = matchEp.externalType || "iframe";
      existingEp.locked = false;
    }
  });

  // Sync updated show back into state
  state.shows = state.shows.map((entry) => entry.id === show.id ? show : entry);
  return show;
}

function inferAnime1vProvider(url = "") {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (host) return host;
  } catch (error) {
    return "";
  }
  return "";
}

async function hydrateAniPubEpisodes(show) {
  const aniPubId = show.aniPubId || String(show.id || "").replace(/^source-anipub-catalog-anipub-/, "").replace(/^anipub-/, "");
  if (!aniPubId || show.aniPubEpisodesLoaded) return show;
  try {
    let payload = getAniPubEpisodeCache(aniPubId);
    if (!payload) {
      const response = await fetchWithTimeout(`/api/anipub/episodes/${encodeURIComponent(aniPubId)}`, { cache: "no-store" }, 12000);
      if (!response.ok) throw new Error("AniPub episode endpoint unavailable");
      payload = await response.json();
      setAniPubEpisodeCache(aniPubId, payload);
    }
    if (!payload.ok || !Array.isArray(payload.episodes) || !payload.episodes.length) return show;
    const seasonNumber = extractSeasonNumber(payload.title || show.title, extractSeasonNumber(show.title, 1));
    const episodes = repairEpisodeGaps(payload.episodes.map((episode) => ({
      id: `${show.id}-${episode.number || episode.episode}`,
      title: episode.title || `Episode ${episode.number || episode.episode}`,
      season: seasonNumber,
      episode: episode.number || episode.episode,
      externalUrl: episode.externalUrl,
      externalType: episode.externalType || "iframe",
      sourceOptions: normalizeEpisodeSourceOptions({ ...episode, viaAniPub: true }),
      audioTracks: episode.audioTracks || ["japanese"],
      subtitles: episode.subtitles || ["spanish"],
      server: "AniPub",
      viaAniPub: true,
      locked: false
    })), seasonNumber);
    show.episode = episodes.length;
    show.episodes = episodes;
    show.seasons = [{
      season: seasonNumber,
      title: `Season ${seasonNumber}`,
      sourceTitle: show.title,
      image: show.image,
      playable: true,
      episodes
    }];
    show.integrity = validateEpisodeIntegrity(show);
    show.aniPubEpisodesLoaded = true;
    state.shows = state.shows.map((entry) => entry.id === show.id ? show : entry);
    state.addonSections = state.addonSections.map((section) => ({
      ...section,
      items: (section.items || []).map((entry) => entry.id === show.id ? show : entry)
    }));
  } catch (error) {
    console.warn("AniPub episodes could not load:", error);
  }
  return show;
}

function applyOpenTarget(show, target = {}, knownSeasons = null, playingSelection = null) {
  const seasonNumber = Number(target.seasonNumber || extractSeasonNumber(show.title, 1));
  const seasonPart = target.seasonPart ? Number(target.seasonPart) : "";
  // Only a real episode route/card target may select an episode. Catalog rows
  // often store their newest episode in show.episode; treating that as a deep
  // link made Naruto/One Piece open on their final 100-episode range by default.
  const rawEpisodeTarget = target.episodeNumber;
  const episodeNumber = parseEpisodeNumber(rawEpisodeTarget);
  const hasEpisodeTarget = episodeNumber !== null && Number.isFinite(episodeNumber) && episodeNumber >= 0;
  const hasSeasonTarget = Number.isFinite(seasonNumber) && seasonNumber > 1;
  if (!hasEpisodeTarget && !hasSeasonTarget) return false;

  const seasons = Array.isArray(knownSeasons) ? knownSeasons : getDetailSeasons(show);
  let seasonIndex = seasons.findIndex((season) => {
    if (Number(season.season) !== seasonNumber) return false;
    if (!seasonPart) return true;
    const partText = `${season.part || ""} ${season.formatBadge || ""} ${season.title || ""}`.toLowerCase();
    return Number(season.part) === seasonPart || partText.includes(`part ${seasonPart}`) || partText.includes(`part-${seasonPart}`);
  });
  if (seasonIndex < 0) seasonIndex = seasons.findIndex((season) => Number(season.season) === seasonNumber);
  seasonIndex = Math.max(0, seasonIndex);
  const activeSeason = seasons[seasonIndex] || seasons[0];
  state.activeSeasonIndex = seasonIndex;
  state.activeDetailTab = "episodes";

  if (!hasEpisodeTarget) return true;
  if (!activeSeason?.episodes?.length) return false;
  const episodeIndex = activeSeason.episodes.findIndex((episode) => getCanonicalEpisodeNumber(episode) === episodeNumber);
  // Positional fallback is useful for legacy rows without canonical numbers,
  // but never clamp an out-of-range deep link to the newest available episode.
  // Lightweight startup rows commonly contain only that newest episode; doing
  // so made /s1-e877 silently play One Piece episode 1180 until refresh.
  const positionalEpisodeIndex = Number.isInteger(episodeNumber)
    && episodeNumber >= 1
    && episodeNumber <= activeSeason.episodes.length
    ? episodeNumber - 1
    : episodeNumber === 0
      ? 0
      : -1;
  const safeEpisodeIndex = episodeIndex >= 0 ? episodeIndex : positionalEpisodeIndex;
  if (safeEpisodeIndex < 0) return false;
  const episode = activeSeason.episodes[safeEpisodeIndex];
  if (!episode) return false;
  const selection = { season: activeSeason, episode, seasonIndex, episodeIndex: safeEpisodeIndex };
  if (playingSelection) {
    if (!selectedEpisodeMatchesTarget(show, selection, target)) return false;
    // Keep the verified media and promises, but use the full season's new
    // position for Prev/Next and pagination.
    selection.episode = playingSelection.episode;
  }
  state.activeEpisode = selection;
  state.activeEpisodeUrl = getEpisodeUrl(selection.episode);
  setEpisodeChunkIndex(show, activeSeason, seasonIndex, Math.floor(safeEpisodeIndex / 100));
  return true;
}

function selectedEpisodeMatchesTarget(show, selected, target = {}) {
  if (!show || !selected?.episode) return false;
  const targetEpisode = parseEpisodeNumber(target.episodeNumber);
  if (targetEpisode === null) return false;
  const targetSeason = Number(target.seasonNumber || extractSeasonNumber(show.title, 1));
  const targetPart = target.seasonPart ? Number(target.seasonPart) : 0;
  const identity = selectedSeasonIdentity(show, selected);
  const selectedEpisode = getCanonicalEpisodeNumber(selected.episode, selected.episodeIndex + 1);
  return selectedEpisode === targetEpisode
    && Number(identity.seasonNumber) === targetSeason
    && (!targetPart || Number(identity.seasonPart || 0) === targetPart);
}

// What is behind an open anime is out of reach of Tab, the remote and screen readers.
// Back says where it goes: the page that is underneath.
function syncBackLabel() {
  const label = document.querySelector("#backTo");
  if (!label) return;
  const key = { home: "navHome", library: "navSearch", schedule: "navSchedule", releases: "navReleases", favorites: "navFavorites", settings: "navSettings" }[state.route] || "navHome";
  label.textContent = t(key);
  closeOverlay.setAttribute("aria-label", playerWords(`Back to ${t(key)}`, `Volver a ${t(key)}`));
}

// Read before anything changes, when it costs nothing.
function measurePage() {
  const shell = document.querySelector(".app-shell");
  pageSize = { height: shell?.offsetHeight || 0, scrollbar: Math.max(0, window.innerWidth - document.documentElement.clientWidth) };
}

// Under an open anime the browser leaves the whole page out of its work, and keeps it as
// it was. Its height is held, so the scroll does not move.
const CAN_FREEZE = typeof CSS !== "undefined" && Boolean(CSS.supports?.("content-visibility", "hidden"));
function freezePage(frozen) {
  if (!CAN_FREEZE || pageFrozen === frozen) return;
  const shell = document.querySelector(".app-shell");
  if (!shell) return;
  if (frozen) {
    if (!pageSize) measurePage();
    shell.style.setProperty("contain-intrinsic-size", `auto ${pageSize.height}px`);
  }
  pageFrozen = frozen;
  shell.classList.toggle("is-frozen", frozen);
  if (frozen) return;
  shell.style.removeProperty("contain-intrinsic-size");
  scheduleFitScreens();
  scheduleRailOverflowSync();
}

function coverPage(covered) {
  const shell = document.querySelector(".app-shell");
  const showOpen = Boolean(overlay && !overlay.hidden);
  // Signing in over an open anime: when that closes, the anime still covers the page.
  if (!covered && showOpen) return;
  // What is frozen is out of reach already, and inert would restyle every card.
  if (shell && !(CAN_FREEZE && showOpen)) shell.inert = covered;
  if (covered && showOpen && !document.documentElement.classList.contains("is-covered")) {
    if (!pageSize) measurePage();
  }
  // The page's scrollbar goes too, or its strip stays empty beside the picture.
  // What is underneath keeps the width it had.
  const root = document.documentElement;
  if (covered && !root.classList.contains("is-covered")) {
    const scrollbar = showOpen && pageSize ? pageSize.scrollbar : Math.max(0, window.innerWidth - root.clientWidth);
    root.style.setProperty("--scrollbar", `${scrollbar}px`);
  }
  if (showOpen || !covered) freezePage(covered);
  pageSize = null;
  root.classList.toggle("is-covered", covered);
  if (covered) syncBackLabel();
}

function closeShow(options = {}) {
  if (overlay.classList.contains("is-closing") && !options.immediate) return;
  if (!options.skipHistory && /^\/(?:anime|watch)\//.test(location.pathname)) {
    appRouter()?.replace?.(routePathFor(state.route === "not-found" ? "home" : state.route), { silent: true });
    state.currentRouteInfo = appRouter()?.parsePath?.(location.pathname) || state.currentRouteInfo;
    updateRouteMeta(state.currentRouteInfo || {});
  }
  // Invalidate pending detail work and any older animated close immediately.
  // A string, not a Symbol: redraws still pending while the page closes build
  // their row keys from this token, and a Symbol cannot be put into a string.
  closeShow.count = (closeShow.count || 0) + 1;
  const closeToken = `watch-close:${closeShow.count}`;
  state.activeOpenToken = closeToken;
  const played = typeof clearMegaPreparation === "function";
  if (played) clearMegaPreparation();
  state.playIntent = false;
  if (typeof smartPreload !== "undefined") {
    smartPreload?.cancelAll();
    smartPreload?.playEnded();
    if (played) dropPreparedVodFragments();
  }
  stopActivePlayback();
  state.pendingLatestEpisodeReveal = null;
  _latestEpisodeRowsObserver?.disconnect();
  setPlayerCinemaOpen(false);
  document.body.classList.remove("has-embedded-player");
  setWatchDetailLoading(false, state.activeOpenToken);
  overlay.classList.add("is-closing");
  // The page shows through while this fades.
  if (typeof freezePage === "function") freezePage(false);
  if (typeof syncVideoPreviews === "function") syncVideoPreviews();
  const finishClose = () => {
    if (state.activeOpenToken !== closeToken) return;
    overlay.hidden = true;
    if (typeof coverPage === "function") coverPage(false);
    overlay.classList.remove("is-closing");
    document.body.classList.remove("watch-detail-open");
    state.activeShow = null;
    state.activeEpisodeUrl = "";
    state.activeEpisode = null;
    state.activeDetailTab = "episodes";
    state.adultGalleryHidden = false;
    state.activeSeasonIndex = 0;
    state.activeEpisodeChunkIndex = 0;
    if (episodeList) {
      episodeList.hidden = true;
      episodeList.innerHTML = "";
    }
    hideAdultGalleryPanel();
    refreshFocusables();
    // Focus memory: return to the card that was opened and restore the catalog
    // scroll offset. focusElement() calls scrollIntoView(), which on the FIRST
    // card yanked the page back to the top - so focus without scrolling here.
    const savedY = Number(state.catalogScrollY || 0);
    let returnCard = null;
    if (state.lastOpenedShowId) {
      try {
        const raw = String(state.lastOpenedShowId);
        const safe = (typeof CSS !== "undefined" && CSS.escape) ? CSS.escape(raw) : null;
        if (safe) returnCard = document.querySelector("[data-open-show=\"" + safe + "\"]");
      } catch (_) { returnCard = null; }
    }
    const targetCard = returnCard || document.querySelector(".show-card:not([hidden])");
    if (targetCard) {
      try { targetCard.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      try { setTvFocus(targetCard); } catch (_) { /* ignore */ }
    }
    if (savedY > 0) window.scrollTo({ top: savedY, behavior: "auto" });
    // Returning to Home — resume the hero cover→trailer cycle.
    if (state.route === "home") renderCarousel();
    if (typeof NewEpisodes !== "undefined") NewEpisodes.closed();
    if (typeof syncVideoPreviews === "function") syncVideoPreviews();
    // The show is closed, so the connections openShow handed to it are free
    // again. Replays whatever was requested while it was open, and shows the
    // pause interrupted resume from where they were left - the worker only skips
    // a show once _metadataPreloadComplete is set, so nothing is stranded.
    resumeVisibleMetadataWarm();
  };
  if (options.immediate) finishClose();
  else setTimeout(finishClose, 200);
}

function handleWatchBack() {
  const frame = document.querySelector("#videoFrame");
  if (
    document.body.classList.contains("player-cinema-open") ||
    document.body.classList.contains("has-embedded-player") ||
    frame?.querySelector(".source-picker")
  ) {
    exitPlayerToSources();
    return;
  }

  const epList = document.querySelector("#episodeList");
  if (epList?.querySelector(".side-source-picker")) {
    hideAdultGalleryPanel?.();
    if (state.activeShow) renderEpisodeList(state.activeShow);
    else showEpisodeListTab();
    refreshFocusables();
    return;
  }

  closeShow();
}

function hideAdultGalleryPanel() {
  const galleryPanel = document.getElementById("adultGalleryPanel");
  if (!galleryPanel) return;
  galleryPanel.innerHTML = "";
  galleryPanel.hidden = true;
  galleryPanel.style.left = "";
  galleryPanel.style.width = "";
}

// The picture viewer, the same one everywhere: one picture at a time over its own light, the
// rest in a strip below. Arrows, swipe, remote and keyboard all move it.
// pictures: [{ src, label }]; done(index) is told where the viewer was left.
function openPictureViewer(pictures, start = 0, done) {
  if (!pictures.length) return;
  document.querySelector(".picture-viewer")?.remove();
  const words = (english, spanish) => (state.appLanguage === "es" ? spanish : english);
  const many = pictures.length > 1;
  const cameFrom = document.activeElement;
  const viewer = document.createElement("div");
  viewer.className = "picture-viewer";
  viewer.setAttribute("role", "dialog");
  viewer.setAttribute("aria-modal", "true");
  viewer.setAttribute("aria-label", words("Gallery", "Galería"));
  viewer.tabIndex = -1;
  const arrow = (turn) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${turn < 0 ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"}"></path></svg>`;
  viewer.innerHTML = `
    <div class="picture-viewer-light" aria-hidden="true"></div>
    <header class="picture-viewer-head">
      <p><strong></strong><span aria-live="polite"></span></p>
      <button class="picture-viewer-button" type="button" data-viewer="close" aria-label="${words("Close", "Cerrar")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg></button>
    </header>
    <div class="picture-viewer-stage"></div>
    ${many ? `
    <button class="picture-viewer-button is-side is-previous" type="button" data-viewer="-1" aria-label="${words("Previous picture", "Foto anterior")}">${arrow(-1)}</button>
    <button class="picture-viewer-button is-side is-next" type="button" data-viewer="1" aria-label="${words("Next picture", "Foto siguiente")}">${arrow(1)}</button>
    <div class="picture-viewer-strip">${pictures.map((picture, index) => `
      <button type="button" data-viewer-go="${index}" aria-label="${words("Picture", "Foto")} ${index + 1}"><img referrerpolicy="no-referrer" src="${escapeHtml(picture.src)}" alt="" loading="lazy" decoding="async"></button>`).join("")}
    </div>` : ""}`;
  const stage = viewer.querySelector(".picture-viewer-stage");
  const light = viewer.querySelector(".picture-viewer-light");
  const strip = viewer.querySelector(".picture-viewer-strip");
  let at = -1;
  let whole = false;

  // Sharp first: never more than 1.6 times its own size, unless the viewer asks for it.
  const fit = () => {
    const image = stage.querySelector("img:last-of-type");
    if (!image?.naturalWidth) return;
    const room = Math.min(stage.clientWidth / image.naturalWidth, stage.clientHeight / image.naturalHeight);
    const scale = whole ? room : Math.min(room, 1.6);
    image.style.width = `${Math.round(image.naturalWidth * scale)}px`;
    stage.classList.toggle("can-grow", room > 1.6);
    stage.classList.toggle("is-whole", whole);
  };
  const ready = new Map();
  const load = (index) => {
    const picture = pictures[(index + pictures.length) % pictures.length];
    if (!ready.has(picture.src)) {
      const image = new Image();
      image.referrerPolicy = "no-referrer";
      image.decoding = "async";
      image.draggable = false;
      image.src = picture.src;
      ready.set(picture.src, image);
    }
    return ready.get(picture.src);
  };
  const show = (index, turn = 0) => {
    const next = (index + pictures.length) % pictures.length;
    if (next === at) return;
    at = next;
    const picture = pictures[at];
    viewer.querySelector("strong").textContent = picture.label || "";
    viewer.querySelector(".picture-viewer-head span").textContent = many ? `${at + 1} / ${pictures.length}` : "";
    strip?.querySelectorAll("button").forEach((button, i) => {
      if (i === at) button.setAttribute("aria-current", "true"); else button.removeAttribute("aria-current");
    });
    const current = strip?.children[at];
    if (current) strip.scrollTo({ left: current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2, behavior: turn && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
    const image = load(at);
    stage.classList.add("is-waiting");
    const placed = at;
    const put = (failed) => {
      if (placed !== at || !viewer.isConnected) return;
      stage.classList.remove("is-waiting");
      if (failed) {
        ready.delete(picture.src);
        stage.replaceChildren(Object.assign(document.createElement("p"), { textContent: words("This picture is not available right now.", "Esta foto no está disponible ahora.") }));
        light.style.backgroundImage = "";
        return;
      }
      image.alt = `${picture.label || ""} ${at + 1}`.trim();
      image.style.setProperty("--turn", turn);
      stage.replaceChildren(image);
      light.style.backgroundImage = `url("${String(picture.src).replace(/["\\\n]/g, encodeURIComponent)}")`;
      fit();
    };
    if (image.complete && image.naturalWidth) put(false);
    else { image.onload = () => put(false); image.onerror = () => put(true); }
    if (many) { load(at + 1); load(at - 1); }
  };
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", fit);
    viewer.remove();
    done?.(at);
    if (cameFrom?.isConnected && !document.activeElement?.closest?.(".watch-side")) cameFrom.focus?.({ preventScroll: true });
  };
  const grow = () => { if (stage.classList.contains("can-grow")) { whole = !whole; fit(); } };
  const onKey = (event) => {
    if (!viewer.isConnected) { document.removeEventListener("keydown", onKey, true); return; }
    const button = document.activeElement?.closest?.(".picture-viewer button");
    const act = {
      Escape: close, Backspace: close, GoBack: close, BrowserBack: close,
      ArrowLeft: () => show(at - 1, -1), ArrowUp: () => show(at - 1, -1),
      ArrowRight: () => show(at + 1, 1), ArrowDown: () => show(at + 1, 1),
      Home: () => show(0, -1), End: () => show(pictures.length - 1, 1),
      Enter: () => (button ? button.click() : grow()), " ": () => (button ? button.click() : grow())
    }[event.key];
    event.stopPropagation();
    if (event.key === "Tab") {
      const all = [...viewer.querySelectorAll(".picture-viewer-button")];
      const place = all.indexOf(document.activeElement);
      event.preventDefault();
      all[(place + (event.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
    } else if (act) { event.preventDefault(); act(); }
  };
  viewer.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button?.dataset.viewer === "close") close();
    else if (button?.dataset.viewer) show(at + Number(button.dataset.viewer), Number(button.dataset.viewer));
    else if (button?.dataset.viewerGo) show(Number(button.dataset.viewerGo), Number(button.dataset.viewerGo) - at);
    else if (event.target.matches(".picture-viewer-stage img")) grow();
    else if (event.target === stage) close();
  });
  let from = null;
  stage.addEventListener("pointerdown", (event) => { if (event.pointerType !== "mouse") from = { x: event.clientX, y: event.clientY }; });
  stage.addEventListener("pointerup", (event) => {
    if (!from) return;
    const x = event.clientX - from.x;
    const y = event.clientY - from.y;
    from = null;
    if (Math.abs(x) > 40 && Math.abs(x) > Math.abs(y) * 1.3 && many) show(at - Math.sign(x), -Math.sign(x));
    else if (y > 90 && y > Math.abs(x) * 1.5) close();
  });
  stage.addEventListener("pointercancel", () => { from = null; });
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", fit);
  document.body.appendChild(viewer);
  viewer.focus({ preventScroll: true });
  show(Math.max(0, Math.min(start, pictures.length - 1)));
}

let activePlaybackAttemptSequence = 0;
let activePlaybackRun = null;
// Servers the viewer picked, by playbackSelectionKey (enrichment replaces the
// episode objects), and the one pressed in the player that is still being checked.
const viewerServers = new Map();
let viewerServerRequest = null;
const playbackShowKeys = new WeakMap();

function playbackSelectionKey(show = state.activeShow, selected = state.activeEpisode) {
  // Catalog enrichment can update the id on the same live show object. An
  // active attempt and its mounted player must keep the key they started with.
  const showKey = playbackShowKeys.get(show) || String(show?.id || getShowKey(show || {}) || "show");
  if (show && !playbackShowKeys.has(show)) playbackShowKeys.set(show, showKey);
  const episode = selected?.episode || null;
  if (!episode) return `${showKey}:auto`;
  const indexedSeason = Number(selected?.seasonIndex);
  const seasonNumber = Number(
    episode.canonicalSeason
    ?? selected?.season?.canonicalSeason
    ?? selected?.season?.season
    ?? (Number.isFinite(indexedSeason) ? indexedSeason + 1 : 1)
  ) || 1;
  const indexedEpisode = Number(selected?.episodeIndex);
  const episodeNumber = getCanonicalEpisodeNumber(
    episode,
    Number.isFinite(indexedEpisode) ? indexedEpisode + 1 : 1
  );
  return `${showKey}:s${seasonNumber}:e${episodeNumber}:id${String(episode.id || "")}`;
}

function invalidateActivePlaybackAttempt() {
  activePlaybackAttemptSequence += 1;
  activePlaybackRun = null;
}

function isPlaybackAttemptCurrent(context, show = context?.show, episode = context?.episode) {
  if (!context || context.attempt !== activePlaybackAttemptSequence) return false;
  const selected = episode
    ? { ...(state.activeEpisode || {}), episode }
    : state.activeEpisode;
  return playbackSelectionKey(show, selected) === playbackSelectionKey(state.activeShow, state.activeEpisode);
}

function stopActivePlayback() {
  if (typeof teardownPlayerAutoHide !== "function") return; // nothing has been played yet
  // Source discovery, embed resolution and health checks can all finish after a
  // viewer presses Next. Invalidate them before tearing down the old frame so a
  // late completion cannot replace the newly selected episode.
  invalidateActivePlaybackAttempt();
  viewerServerRequest = null;
  teardownPlayerAutoHide();
  const ctx = _activeProgressPlayer;
  if (ctx && ctx.player) {
    try {
      saveWatchProgress(ctx.player, ctx.episode, { force: true });
    } catch (e) {
      console.warn("Could not save watch progress on stopActivePlayback:", e);
    }
  }
  _activeProgressPlayer = null;

  const frame = document.querySelector("#videoFrame");
  if (!frame) return;
  frame.querySelectorAll("video").forEach((video) => {
    try {
      video._disposeAdjacentWarmup?.();
      if (video._playerComponentInstance) {
        console.log("[VideoPlayer] Destroying VideoPlayer instance in stopActivePlayback.");
        video._playerComponentInstance.destroy();
        video._playerComponentInstance = null;
      } else if (video._animeTvHls) {
        console.log("[VideoPlayer] Destroying HLS instance in stopActivePlayback.");
        video._animeTvHls.destroy();
        video._animeTvHls = null;
      }
      video.pause();
      video.removeAttribute("src");
      video.load();
    } catch (error) {
      console.warn("Video could not be stopped cleanly:", error);
    }
  });
  frame.querySelectorAll("iframe").forEach((iframe) => {
    try {
      iframe._zenkaiMegaStart?.cancel();
      iframe._zenkaiPlayerController?._disposeAdjacentWarmup?.();
      iframe._zenkaiPlayerController?.destroy?.();
      iframe._zenkaiPlayerController = null;
    } catch (error) {
      console.warn("Embedded player controller could not be stopped cleanly:", error);
    }
    iframe.src = "about:blank";
    iframe.removeAttribute("src");
  });
  frame.innerHTML = "";
}

// A favourite matches on EITHER the catalog id (legacy saves) or the stable
// getShowKey() identity. Catalog ids are NOT stable between sessions - the same
// show can arrive from AniList one load and AnimeAV1 the next, changing show.id -
// which silently emptied the Favorites tab. Compared as strings so a number id
// saved earlier still matches a string id today.
function favoriteIdsOf(show) {
  // The calendar's own id for a premiere the catalog did not have yet.
  return [show.id, getShowKey(show), show.anilistId ? `premiere-${show.anilistId}` : ""]
    .filter((v) => v !== undefined && v !== null && v !== "")
    .map(String);
}

function isFavoriteShow(show) {
  if (!show || !Array.isArray(state.favorites) || !state.favorites.length) return false;
  const wanted = favoriteIdsOf(show);
  if (!wanted.length) return false;
  return state.favorites.some((fav) => wanted.includes(String(fav)));
}

function toggleFavorite() {
  if (!state.activeShow) return;
  const isAdding = setFavorite(state.activeShow);
  setFavoriteButtonState(isFavoriteShow(state.activeShow));
  animateFavoriteButton(isAdding);
}

// Adds the show to the list, or takes it off. Returns whether it is on it now.
function setFavorite(show) {
  const id = show.id;
  const key = getShowKey(show);
  const isAdding = !isFavoriteShow(show);
  if (isAdding) {
    // Save BOTH the catalog id and the stable key so the entry survives the
    // show being served by a different source next session.
    state.favorites = normalizeFavoriteIds([...state.favorites, id, key]);
  } else {
    const drop = favoriteIdsOf(show);
    state.favorites = state.favorites.filter((fav) => !drop.includes(String(fav)));
  }
  persistFavoriteIds(state.favorites);
  render();

  // Database sync
  if (supabaseClient && state.user) {
    if (isAdding) {
      supabaseClient.from("favorites").upsert({
        user_id: state.user.id,
        anime_id: String(id),
        anime_title: show.title || "",
        poster_url: show.image || ""
      }).then(({ error }) => {
        if (error) console.warn("DB favorite upsert error:", error.message);
      });
    } else {
      supabaseClient.from("favorites").delete()
        .eq("user_id", state.user.id)
        .in("anime_id", favoriteIdsOf(show))
        .then(({ error }) => {
          if (error) console.warn("DB favorite delete error:", error.message);
        });
    }
  }
  return isAdding;
}

// Recompute ONLY the watch hero backdrop for the active show + season. Called
// when season-specific TMDB art arrives asynchronously (ensureSeasonStills) so
// each season shows its own backdrop without a heavy full resetVideoFrame (which
// would stop playback). No-op while the cinematic player is open.
function refreshActiveWatchBackdrop() {
  const show = state.activeShow;
  if (!show) return;
  if (document.body.classList.contains("player-cinema-open")) return;
  const frame = document.querySelector("#videoFrame");
  if (!frame) return;
  const seasons = getDetailSeasons(show);
  const activeSeason = seasons[state.activeSeasonIndex] || seasons[0] || null;
  const background = getWatchBackdropArtwork(show, activeSeason);
  frame.style.setProperty("--watch-bg", background ? `url("${background}")` : "none");
}

function watchPosterDeliveryCandidates(show = {}, season = null) {
  const poster = getWatchPosterArtwork(show, season);
  const candidates = [
    poster,
    show.images?.poster,
    show.images?.cover,
    show.tmdbSeasonPoster,
    show.tmdbPoster,
    show.coverImageLarge,
    show.image,
    "logo-round.png"
  ].map((url) => hqImage(String(url || "").trim())).filter(Boolean);
  return [...new Set(candidates)].map((url) => imageDeliveryUrl(url, 480, 88));
}

function refreshActiveWatchPoster(show = state.activeShow, season = null) {
  if (!show || document.body.classList.contains("player-cinema-open")) return;
  const wrap = document.querySelector("#videoFrame .watch-ready-poster-wrap");
  if (!wrap) return;
  const delivered = watchPosterDeliveryCandidates(show, season);
  if (!delivered.length) return;
  let image = wrap.querySelector(".watch-poster");
  if (!image) {
    wrap.replaceChildren();
    image = document.createElement("img");
    image.className = "watch-poster";
    image.referrerPolicy = "no-referrer";
    image.loading = "eager";
    image.fetchPriority = "high";
    image.decoding = "async";
    image.onerror = () => handleWatchPosterError(image);
    wrap.appendChild(image);
  }
  if (image.getAttribute("src") === delivered[0]) return;
  image.alt = getShowTitle(show);
  delete image.dataset.imgFallback;
  image.dataset.imageFallbacks = encodeURIComponent(JSON.stringify(delivered));
  image.dataset.imageFallbackIndex = "0";
  image.src = delivered[0];
}

function resetVideoFrame(knownSeasons = null) {
  stopActivePlayback();
  const show = state.activeShow;
  const seasons = Array.isArray(knownSeasons)
    ? knownSeasons
    : (show ? getDetailSeasons(show) : []);
  const activeSeason = seasons[state.activeSeasonIndex] || seasons[0] || null;
  const background = getWatchBackdropArtwork(show, activeSeason);
  const frame = document.querySelector("#videoFrame");
  frame.style.setProperty("--watch-bg", background ? `url("${background}")` : "none");

  // Count available episodes across all seasons for the hint text
  const totalEps = seasons.reduce((sum, s) => sum + (s.episodes?.length || 0), 0);
  const sourceCount = show ? getEpisodePlaybackSources(show.episodes?.[0] || {}).length : 0;

  const hintLine = totalEps
    ? playerWords(`${totalEps} episode${totalEps === 1 ? "" : "s"} · select one below to watch`, `${totalEps} episodio${totalEps === 1 ? "" : "s"} · elige uno para verlo`)
    : "Select an episode below to load playback sources";

  const sourceLine = sourceCount
    ? `${sourceCount} source${sourceCount === 1 ? "" : "s"} ready`
    : show?.source
      ? `${playerWords("Source", "Fuente")}: ${escapeHtml(show.source)}`
      : "";

  const deliveredCandidates = watchPosterDeliveryCandidates(show, activeSeason);
  const watchPosterUrl = deliveredCandidates[0] || "";
  const watchFallbackData = deliveredCandidates.length
    ? ` data-image-fallbacks="${escapeHtml(encodeURIComponent(JSON.stringify(deliveredCandidates)))}" data-image-fallback-index="0"`
    : "";

  frame.innerHTML = `
    <div class="watch-ready-state" id="watchArt">
      <div class="watch-ready-poster-wrap" data-artwork-title="${escapeHtml(getShowTitle(show))}">
        ${
          watchPosterUrl
            ? `<img referrerpolicy="no-referrer" class="watch-poster" src="${escapeHtml(watchPosterUrl)}" alt="${escapeHtml(getShowTitle(show))}" loading="eager" fetchpriority="high" decoding="async"${watchFallbackData}>`
            : `<div class="watch-poster-placeholder" aria-hidden="true"><span class="watch-poster-placeholder-mark">Z</span><span class="watch-poster-placeholder-copy">${escapeHtml(getShowTitle(show))}</span></div>`
        }
      </div>
      <div class="watch-ready-cta">
        ${sourceLine ? `<span class="watch-ready-source">${sourceLine}</span>` : ""}
        <p class="watch-ready-hint">${hintLine}</p>
        <div class="watch-ready-arrow" aria-hidden="true">↓</div>
      </div>
    </div>
  `;
}

function selectedSeasonIdentity(show = state.activeShow || {}, selected = state.activeEpisode, fallbackIndex = state.activeSeasonIndex) {
  if (typeof SeasonNormalization !== "undefined" && SeasonNormalization.jojoEntryScope?.(show)?.seasonNumber === 7) {
    return { seasonNumber: 7, seasonPart: "" };
  }
  const season = selected?.season || {};
  const episode = selected?.episode || {};
  const showSeason = Number(show?.canonicalSeasonNumber);
  const singleProviderSeason = !Array.isArray(show?.seasons) || show.seasons.length <= 1;
  let relationSeason = null;
  let relationPart = null;
  let normalizedTitleSeason = null;
  let normalizedTitlePart = null;
  if (typeof SeasonNormalization !== "undefined") {
    try {
      const parsed = SeasonNormalization.parseTitle(show?.normalizedSeasonTitle || "");
      normalizedTitleSeason = parsed?.seasonNumber ?? null;
      normalizedTitlePart = parsed?.partNumber ?? null;

      // A provider can expose several local season buckets even though this
      // catalogue row is one separately-published sequel/cour. Resolve that row
      // against the authoritative AniList relation chain instead of trusting the
      // provider's local "Season 1" wrapper.
      if (Array.isArray(show?.franchiseSeasons) && show.franchiseSeasons.length > 1) {
        const groups = SeasonNormalization.normalizeFranchise(
          show.franchiseSeasons.map((entry) => ({ ...entry, mainline: true }))
        )?.groups || [];
        const ownAniListId = String(show?.anilistId || "");
        const ownMalId = String(show?.malId || "");
        const group = groups.find((candidate) => (candidate.items || []).some((entry) =>
          (ownAniListId && String(entry.anilistId || "") === ownAniListId) ||
          (ownMalId && String(entry.malId || "") === ownMalId)
        ));
        relationSeason = group?.seasonNumber ?? null;
        relationPart = group?.partNumber ?? null;
      }
    } catch { /* malformed optional relation metadata cannot block playback */ }
  }
  const canonicalFranchiseEntry = Boolean(
    show?.isFranchiseEntry || relationSeason || normalizedTitleSeason
  );
  const providerOwnsOneLogicalSeason = singleProviderSeason || canonicalFranchiseEntry;
  const seasonNumberCandidates = [
    providerOwnsOneLogicalSeason && Number.isInteger(showSeason) && showSeason > 0 ? showSeason : null,
    providerOwnsOneLogicalSeason ? relationSeason : null,
    providerOwnsOneLogicalSeason ? normalizedTitleSeason : null,
    season.canonicalSeasonNumber,
    episode.canonicalSeason,
    season.season,
    season.seasonNumber,
    episode.season,
    Number(fallbackIndex) + 1
  ];
  const seasonNumber = seasonNumberCandidates
    .map((value) => Number(value))
    .find((value) => Number.isInteger(value) && value > 0) || 1;
  const authoritativePartCandidates = [
    show?.canonicalSeasonPart,
    relationPart,
    normalizedTitlePart
  ];
  const hasAuthoritativeSeasonIdentity = providerOwnsOneLogicalSeason && Boolean(
    (Number.isInteger(showSeason) && showSeason > 0)
    || relationSeason
    || normalizedTitleSeason
  );
  // An authoritative season with no part is different from an unknown part.
  // Once the relation/title identity says plain Season 3, do not fall through
  // to a provider wrapper's stale `part: 1` value.
  const seasonPart = hasAuthoritativeSeasonIdentity
    ? (authoritativePartCandidates.find((value) => value !== undefined && value !== null && String(value) !== "") ?? "")
    : ([season.canonicalSeasonPart, season.part]
        .find((value) => value !== undefined && value !== null && String(value) !== "") ?? "");
  return { seasonNumber, seasonPart };
}

function selectedSeasonLabel(selected = state.activeEpisode) {
  const season = selected?.season || {};
  const show = state.activeShow || {};
  if (typeof SeasonNormalization !== "undefined" && SeasonNormalization.jojoEntryScope?.(show)?.seasonNumber === 7) {
    return "Season 6: Steel Ball Run";
  }
  const { seasonNumber, seasonPart } = selectedSeasonIdentity(show, selected);
  const canonicalLabel = `Season ${seasonNumber}${seasonPart ? ` Part ${seasonPart}` : ""}`;
  const normalizedTitle = String(show.normalizedSeasonTitle || "").trim();
  if (normalizedTitle && (show.isFranchiseEntry || (show.franchiseSeasons || []).length > 1)) {
    return normalizedTitle;
  }
  const title = String(season.title || "").trim();
  if (!title || /^(?:episodes?|season)$/i.test(title)) return canonicalLabel;
  const seasonOwnNumber = Number(season.canonicalSeasonNumber ?? season.season ?? season.seasonNumber);
  const seasonOwnPart = season.canonicalSeasonPart ?? season.part ?? "";
  if (
    (Number.isInteger(seasonOwnNumber) && seasonOwnNumber > 0 && seasonOwnNumber !== seasonNumber) ||
    (seasonPart && String(seasonOwnPart || "") !== String(seasonPart))
  ) {
    return canonicalLabel;
  }
  if (typeof SeasonNormalization !== "undefined") {
    const parsedTitle = SeasonNormalization.parseTitle(title);
    if (
      (parsedTitle?.seasonNumber && Number(parsedTitle.seasonNumber) !== seasonNumber) ||
      (seasonPart && Number(parsedTitle?.partNumber || 0) !== Number(seasonPart))
    ) {
      return canonicalLabel;
    }
  }
  return title;
}

function normalizeDisplayText(value = "") {
  if (typeof normalizeTitle === "function") return normalizeTitle(value);
  return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function currentEpisodeNumberLabel(selected = state.activeEpisode) {
  if (!selected) return "Selected episode";
  const episodeNumber = getCanonicalEpisodeNumber(selected.episode, selected.episodeIndex + 1);
  const kind = typeof cardKind === "function" ? cardKind(state.activeShow || {}) : "main";
  if (kind === "movie") return workKindWord(kind);
  const label = `${kind === "main" ? selectedSeasonLabel(selected) : workKindWord(kind)} Episode ${episodeNumber}`;
  return typeof numberWords === "function" ? numberWords(label) : label;
}

function currentEpisodeKicker(selected = state.activeEpisode) {
  const numberLabel = currentEpisodeNumberLabel(selected);
  const showName = getShowTitle(state.activeShow) || "";
  return showName ? `${showName} — ${numberLabel}` : numberLabel;
}

function currentEpisodeTitle(selected = state.activeEpisode) {
  if (!selected) return getShowTitle(state.activeShow) || "Selected episode";
  const episode = selected.episode || {};
  const episodeNumber = getCanonicalEpisodeNumber(episode, selected.episodeIndex + 1);
  const { seasonNumber } = selectedSeasonIdentity(state.activeShow || {}, selected);
  const meta = episodeMetadataForNumber(state.activeShow || {}, episodeNumber, seasonNumber);
  const showKey = normalizeDisplayText(getShowTitle(state.activeShow) || "");
  const numberKey = normalizeDisplayText(`Episode ${episodeNumber}`);
  const seasonEpisodeKey = normalizeDisplayText(currentEpisodeNumberLabel(selected));
  const candidates = [
    meta?.title ? cleanEpisodeTitle(meta.title, episodeNumber) : "",
    episode.title ? cleanEpisodeTitle(episode.title, episodeNumber) : "",
    episode.name ? cleanEpisodeTitle(episode.name, episodeNumber) : ""
  ];

  for (const candidate of candidates) {
    const text = String(candidate || "").trim();
    const key = normalizeDisplayText(text);
    if (!text || !key) continue;
    if (key === showKey || key === numberKey || key === seasonEpisodeKey) continue;
    if (/^(?:season\s*\d+\s*)?(?:episode|ep|cap[ií]tulo|cap)\s*\d+$/i.test(text)) continue;
    return text;
  }
  return currentEpisodeNumberLabel(selected);
}

function currentEpisodeLabel(selected = state.activeEpisode) {
  if (!selected) return getShowTitle(state.activeShow) || "Selected episode";
  const numberLabel = currentEpisodeNumberLabel(selected);
  const title = currentEpisodeTitle(selected);
  return title && normalizeDisplayText(title) !== normalizeDisplayText(numberLabel)
    ? `${numberLabel} · ${title}`
    : numberLabel;
}

function baseSeasonTitle(title) {
  return String(title || "")
    .replace(/\s*[-:]\s*(season|part|cour)\s*\d+\s*$/i, "")
    .replace(/\s+(season|part|cour)\s*\d+\s*$/i, "")
    .replace(/\s+\d+(st|nd|rd|th)\s*season\s*$/i, "")
    .replace(/\s+season\s+[ivxlcdm]+\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function getSeasonDisplayTitle(show, season) {
  const seasonNumber = Number(season?.season || state.activeSeasonIndex + 1 || 1);
  const exactSeasonTitle = season?.sourceTitle && extractSeasonNumber(season.sourceTitle, seasonNumber) === seasonNumber
    ? season.sourceTitle
    : "";
  if (exactSeasonTitle && exactSeasonTitle !== show?.title) return exactSeasonTitle;
  // Respect romaji preference for the watch-overlay heading
  const titleSource = getShowTitle(show) || show?.title || exactSeasonTitle || "Selected anime";
  // If the title already encodes this season number don't append "Season N" again.
  // Also catches bare trailing digits like "…wo! 3" that extractSeasonNumber won't match.
  if (seasonNumber > 1 && extractSeasonNumber(titleSource, 0) === seasonNumber) return titleSource;
  if (seasonNumber > 1 && new RegExp(`(?:^|\\s)${seasonNumber}\\s*$`).test(titleSource)) return titleSource;
  const baseTitle = baseSeasonTitle(titleSource);
  return seasonNumber > 1 ? `${baseTitle} Season ${seasonNumber}` : baseTitle;
}

// Keep the heart icon intact while reflecting favorite state via class/aria
// (the button is now an icon button, so we must not overwrite its textContent).
function setFavoriteButtonState(isFav) {
  if (!favoriteButton) return;
  favoriteButton.classList.toggle("is-active", Boolean(isFav));
  favoriteButton.setAttribute("aria-pressed", isFav ? "true" : "false");
  const label = isFav ? t("favorited") : t("favorite");
  favoriteButton.setAttribute("aria-label", label);
  favoriteButton.dataset.tip = label;
}

let _favoriteFeedbackTimer = 0;
function animateFavoriteButton(isAdding) {
  if (!favoriteButton) return;
  favoriteButton.classList.remove("favorite-feedback", "is-favorite-added", "is-favorite-removed");
  // Restart the same CSS animation when someone taps the heart repeatedly.
  void favoriteButton.offsetWidth;
  favoriteButton.classList.add(
    "favorite-feedback",
    isAdding ? "is-favorite-added" : "is-favorite-removed"
  );
  window.clearTimeout(_favoriteFeedbackTimer);
  _favoriteFeedbackTimer = window.setTimeout(() => {
    favoriteButton.classList.remove("favorite-feedback", "is-favorite-added", "is-favorite-removed");
  }, 520);
}

// Genres, states and filters come in English from the catalog and from the page.
const SPANISH_CATALOG_WORDS = {
  Action: "Acción", Adventure: "Aventura", Comedy: "Comedia", Fantasy: "Fantasía", Horror: "Terror",
  "Mahou Shoujo": "Chica mágica", Music: "Música", Mystery: "Misterio", Psychological: "Psicológico",
  "Sci-Fi": "Ciencia ficción", "Slice of Life": "Vida cotidiana", "Slice Of Life": "Vida cotidiana", Sports: "Deportes", Supernatural: "Sobrenatural", Thriller: "Suspense",
  Airing: "En emisión", Finished: "Finalizado", Upcoming: "Próximamente", Cancelled: "Cancelado", Hiatus: "En pausa",
  Movie: "Película", Special: "Especial", "TV Short": "Corto de TV", Older: "Anteriores", All: "Todos",
  Filters: "Filtros", "Type:": "Tipo:", "Genre:": "Género:", "Year:": "Año:", "Status:": "Estado:", Reset: "Restablecer",
  "Sort by:": "Orden:", Default: "Predeterminado", "Title A-Z": "Título A-Z", Score: "Puntuación", "Newest Year": "Más recientes", Episodes: "Episodios"
};
function catalogWord(word) {
  return state.appLanguage === "es" && SPANISH_CATALOG_WORDS[word] || word;
}
// The words of the filters, which are written in the page itself.
function translateLibraryFilters() {
  const es = state.appLanguage === "es";
  document.querySelector("#libraryResetFilters").setAttribute("aria-label", es ? "Restablecer filtros" : "Reset all filters");
  document.querySelector(".library-letter-row").setAttribute("aria-label", es ? "Filtrar por inicial" : "Filter by first letter");
  document.querySelectorAll("#libraryFilterToggle span:not(.filter-icon), .library-filter-panel :is(option, .library-select-wrap > span, .library-sort-wrap > span, .library-filter-reset span:not(.reset-icon))").forEach((node) => {
    node.dataset.word ||= node.textContent.trim();
    const word = catalogWord(node.dataset.word);
    if (node.textContent !== word) node.textContent = word;
  });
}

function detailFormatLabel(format) {
  if (!format) return "";
  const map = {
    TV: "TV", TV_SHORT: "TV Short", MOVIE: "Movie", SPECIAL: "Special",
    OVA: "OVA", ONA: "ONA", MUSIC: "Music"
  };
  const key = String(format).toUpperCase();
  return map[key] || String(format).replace(/_/g, " ");
}

function detailStatusLabel(status) {
  if (!status) return "";
  const map = {
    RELEASING: "Airing", FINISHED: "Finished", NOT_YET_RELEASED: "Upcoming",
    CANCELLED: "Cancelled", HIATUS: "Hiatus", CURRENTLY_AIRING: "Airing",
    FINISHED_AIRING: "Finished"
  };
  const key = String(status).toUpperCase();
  return map[key] || String(status).replace(/_/g, " ");
}

function trailerWatchUrl(tr) {
  if (!tr || !tr.id) return "";
  const site = String(tr.site || "youtube").toLowerCase();
  if (site === "dailymotion") return `https://www.dailymotion.com/video/${tr.id}`;
  return `https://www.youtube.com/watch?v=${tr.id}`;
}

// Reveal the Trailer action only when AniList actually has one for this show.
// For adult titles (no trailers) the same button jumps to the Gallery tab instead.
function updateTrailerButton(show) {
  if (!trailerButton || !show) return;
  const isAdult = show.adultSource || (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show));
  const hasGalleryShots = (show.seasons || []).some((s) =>
    (s.episodes || []).some((e) => Array.isArray(e.screenshots) && e.screenshots.filter(Boolean).length));
  if (isAdult && hasGalleryShots) {
    trailerButton.hidden = false;
    trailerButton.dataset.galleryMode = "1";
    trailerButton.dataset.trailerUrl = "";
    trailerButton.dataset.trailerId = "";
    trailerButton.dataset.trailerSite = "";
    trailerButton.setAttribute("aria-label", "View gallery");
    trailerButton.dataset.tip = "Gallery";
    return;
  }
  trailerButton.dataset.galleryMode = "";
  trailerButton.setAttribute("aria-label", pageWord("Watch trailer"));
  trailerButton.dataset.tip = "Trailer";
  const cached = show.anilistId ? _readTrailerCache(show.anilistId) : null;
  if (cached && cached.id) {
    trailerButton.hidden = false;
    trailerButton.dataset.trailerUrl = trailerWatchUrl(cached);
    trailerButton.dataset.trailerId = String(cached.id);
    trailerButton.dataset.trailerSite = String(cached.site || "youtube");
    return;
  }
  trailerButton.hidden = true;
  trailerButton.dataset.trailerUrl = "";
  trailerButton.dataset.trailerId = "";
  trailerButton.dataset.trailerSite = "";
  // Look the trailer up at most ONCE per show. We must not recurse into
  // updateTrailerButton from the .then(): fetchAniListTrailers() returns early
  // (without writing the cache) whenever another fetch is already in flight, so
  // re-checking an undefined cache would spin an unbounded microtask loop that
  // starves the main thread and crashes the (TV) WebView.
  if (show.anilistId && cached === undefined && !show._trailerTried && typeof fetchAniListTrailers === "function") {
    show._trailerTried = true;
    Promise.resolve(fetchAniListTrailers([show.anilistId])).then(() => {
      if (state.activeShow?.id !== show.id) return;
      const tr = _readTrailerCache(show.anilistId);
      if (tr && tr.id) {
        trailerButton.hidden = false;
        trailerButton.dataset.trailerUrl = trailerWatchUrl(tr);
        trailerButton.dataset.trailerId = String(tr.id);
        trailerButton.dataset.trailerSite = String(tr.site || "youtube");
      }
    }).catch(() => {});
  }
}

// Fill the cinematic left column: meta row, genre pills, cast (when available).
function renderDetailMeta(show) {
  if (!show) return;
  const metaRow = document.querySelector("#watchMetaRow");
  if (metaRow) {
    const chips = [];
    const fmt = catalogWord(detailFormatLabel(show.format));
    const year = show.year ? String(show.year) : "";
    const dur = Number(show.duration) ? `${show.duration} min` : "";
    const status = catalogWord(detailStatusLabel(effectiveShowStatus(show)));
    const studios = (show.studios || [])[0] || "";
    [fmt, year, dur, status, studios].filter(Boolean).forEach((txt) => {
      chips.push(`<span class="watch-meta-chip${txt === studios ? " watch-meta-studio" : ""}">${escapeHtml(txt)}</span>`);
    });
    if (showHasLatinoDub(show)) {
      chips.push('<span class="watch-meta-chip watch-meta-latino">LATINO</span>');
    }
    if (show.score) chips.push(`<span class="watch-meta-chip watch-meta-score">★ ${escapeHtml(String(show.score))}%</span>`);
    metaRow.innerHTML = chips.join("");
    metaRow.hidden = chips.length === 0;
  }

  const genresWrap = document.querySelector("#watchGenres");
  if (genresWrap) {
    const genres = (show.genres && show.genres.length ? show.genres : (show.genre ? [show.genre] : []))
      .map((g) => (typeof g === "string" ? g : g?.name))
      .filter(Boolean)
      .filter((g, i, arr) => arr.indexOf(g) === i)
      .slice(0, 4);
    genresWrap.innerHTML = genres.map((g) => `<span class="watch-pill">${escapeHtml(catalogWord(String(g)))}</span>`).join("");
    genresWrap.hidden = genres.length === 0;
  }

  // Cast/studios/producers — hidden gracefully when no data source provides it.
  const castWrap = document.querySelector("#watchCast");
  if (castWrap) {
    const cast = (show.cast || show.actors || show.characters || [])
      .map((c) => (typeof c === "string" ? c : c?.name))
      .filter(Boolean);
    const credits = [
      ...cast,
      ...(show.producers || []).map((name) => `Producer: ${name}`)
    ].filter((value, index, values) => values.indexOf(value) === index).slice(0, 5);
    castWrap.innerHTML = credits.map((c) => `<span class="watch-pill watch-pill-cast">${escapeHtml(String(c))}</span>`).join("");
    castWrap.hidden = credits.length === 0;
  }

  updateTrailerButton(show);
  if (typeof syncVideoPreviews === "function") syncVideoPreviews();
  syncWatchVersionToggle(show);
}

// One rule for names on the hero and on the detail page: the longer the name, the
// smaller the step. CSS caps the lines; the whole name stays in the tooltip.
function sizeTitle(node, title) {
  node.classList.toggle("is-long-title", title.length > 45 && title.length <= 80);
  node.classList.toggle("is-xlong-title", title.length > 80);
  node.title = title;
}

function syncWatchHeading(show = state.activeShow, season = null, knownSeasons = null) {
  if (!show) return;
  const seasons = Array.isArray(knownSeasons) ? knownSeasons : getDetailSeasons(show);
  const activeSeason = season || seasons[state.activeSeasonIndex] || seasons[0];
  const title = activeSeason?.jojoCombined
    ? "JoJo no Kimyou na Bouken: Steel Ball Run"
    : getShowTitle(show) || "Selected anime";
  const titleNode = document.querySelector("#watchTitle");
  const metaNode = document.querySelector("#watchMeta");
  if (titleNode) {
    titleNode.textContent = title;
    // Size the hero title to its length so very long romaji names do not
    // wrap to ~10 lines and cover the artwork (CSS steps the font down).
    sizeTitle(titleNode, title);
  }
  if (metaNode) {
    metaNode.textContent = compactMetadataLine(show);
  }
  renderDetailMeta(show);
  applyWatchBackdrop(show, activeSeason);
  refreshActiveWatchPoster(show, activeSeason);
}

// @part js/detail-artwork.js

// @part js/episode-list.js

const PRIMARY_SOURCE_FILTERS = [
  {
    value: "preferred:best-servers",
    label: "Best servers",
    match: (source) => (
      (isAnimeNeonSource(source) && (
        source.type === "direct" || isDirectMediaResolverCandidate(source)
      )) ||
      (isAnimeAv1Source(source) && isHlsSource(source)) ||
      (isAnimeAv1Source(source) && isMp4UploadSource(source))
    )
  }
];

// Source classification and ranking (sourceIdentityText ... getEpisodePlaybackSources)
// now lives in js/source-classification.js, loaded before this file.

// The single transition that turns a RESOLVED source list into active player
// state. Source resolution is async: selectEpisode/playEpisodeByPosition set
// state.activeEpisodeUrl = getEpisodeUrl(episode) immediately, which is "" while
// the lookup is still running, and playActiveShow mounts nothing. When the lookup
// finished, attachPlaybackSourceOptions only refreshed the source PICKER - it
// never selected a source, never promoted a URL, and never re-invoked the mount.
//
// getEpisodeUrl -> pickPlayableUrl reads only episode.videoUrl and its siblings;
// it does not look at episode.sourceOptions. So a fully resolved episode could
// sit with sourceOptions[0].videoUrl valid, selectedSourceId null, videoUrl "",
// activeEpisodeUrl "" and no player at all - no spinner, no error, nothing.
//
// Deliberately conservative so it cannot disturb a working playback path:
//   - only acts when the episode has NO playable URL yet
//   - only acts when this episode is STILL the active one (stale-response guard:
//     a late response for a previously-clicked episode must never mount over the
//     episode the user has since switched to)
//   - reuses getSelectedEpisodeSource for priority/preference, so ranking logic
//     is not duplicated here
// Dev-only breadcrumb. Stale-vs-replaced is the whole point of the identity rule
// below and is otherwise invisible, but it must not chatter in production.
function debugPromotion(message) {
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
    console.debug(`[promote] ${message}`);
  }
}

function promoteResolvedEpisodeSource(resolved) {
  if (!resolved) return false;
  // Auto-mounting is only ever correct when the user asked to play. Opening a
  // show pre-selects its latest episode, and promoting that would drop the
  // viewer straight into cinema mode over the episode list they came to browse.
  if (!state.playIntent) return false;
  const active = state.activeEpisode?.episode;
  if (!active) return false;

  // Identity by canonical id, NOT object reference. The resolver closure holds
  // the episode object that existed when the lookup started; a render or a
  // direct /watch/<show>/s1-e10 navigation can leave a DIFFERENT object for the
  // same episode in state (getDetailSeasons rebuilds episode objects on every
  // call - verified: different references, identical ids). A reference-only
  // check rejected those legitimate promotions and left the player unmounted
  // with no spinner and no error.
  //
  // Ids are `<showId>-s<season>-e<episode>` (e.g. anilist-178789-s1-e10),
  // verified present, unique and stable across renders, repeated
  // getDetailSeasons() calls, and the episode list.
  const sameEpisode = active === resolved
    || Boolean(active.id && resolved.id && active.id === resolved.id);
  if (!sameEpisode) {
    // A genuinely different episode: the user moved on. The resolver's own
    // object keeps its results for cache purposes; global playback is untouched.
    debugPromotion(`stale resolution ignored (${resolved.id} finished while ${active.id} is active)`);
    return false;
  }

  // Promote onto the object STATE owns. Mutating the resolver's copy would leave
  // getEpisodeUrl(state.activeEpisode.episode) empty and change nothing.
  const target = active;
  if (target !== resolved) {
    debugPromotion(`same episode via different object (${resolved.id}); promoting onto the state-owned copy`);
    // Carry across only what the lookup produced, and only where the target has
    // nothing already - never clobber a user's explicit choice or live state.
    if (!Array.isArray(target.sourceOptions) || !target.sourceOptions.length) {
      target.sourceOptions = resolved.sourceOptions;
    }
    if (resolved.sourceOptionsChecked) target.sourceOptionsChecked = resolved.sourceOptionsChecked;
    if (resolved.serverChecks && !target.serverChecks) target.serverChecks = resolved.serverChecks;
    if (resolved.animeAv1SourcesChecked) target.animeAv1SourcesChecked = true;
    if (resolved.jkAnimeSourcesChecked) target.jkAnimeSourcesChecked = true;
    if (resolved.tioAnimeSourcesChecked) target.tioAnimeSourcesChecked = true;
    if (resolved.playbackSourceLookupComplete) target.playbackSourceLookupComplete = true;
    if (resolved.locked === false) target.locked = false;
    target.sourceOptionsPending = false;
  }

  // A resolver commonly writes videoUrl before this completion callback runs.
  // That means "has a URL" is not the same as "has a mounted player". Returning
  // merely because videoUrl existed caused a first episode-row click to stop on
  // an empty frame; pressing the main Play button later worked with that cached
  // URL. Only suppress replay when a real player is already mounted.
  const existingUrl = getEpisodeUrl(target);
  const frame = document.querySelector("#videoFrame");
  const mountedPlayer = frame?.querySelector("#animePlayerFrame, #animePlayer, #anipubEmbeddedPlayer");
  if (mountedPlayer) {
    if (existingUrl) state.activeEpisodeUrl = existingUrl;
    return false;
  }
  if (existingUrl) {
    state.activeEpisodeUrl = existingUrl;
    Promise.resolve(playActiveShow({ allowSourceLookup: false })).catch(() => {});
    return true;
  }

  // Selection policy stays with the existing helper - honours an explicit
  // selectedSourceId, the saved preference and sourcePreferenceScore. Never
  // blindly sourceOptions[0].
  const selected = getSelectedEpisodeSource(target);
  if (!selected) return false;
  if (!target.selectedSourceId) target.selectedSourceId = selected.id;
  if (selected.videoUrl) target.videoUrl = selected.videoUrl;
  const url = getEpisodeUrl(target);
  // A late fallback is commonly an iframe. Re-enter the normal playback path
  // once so it can resolve or mount that source after the quick pass returned.
  if (!url && (selected.type === "iframe" || selected.type === "resolver" || selected.streamResolver)) {
    Promise.resolve(playActiveShow({ allowSourceLookup: false })).catch(() => {});
    return true;
  }
  if (!url) return false;
  state.activeEpisodeUrl = url;
  // allowSourceLookup:false - the lookup that triggered this has just finished;
  // re-running it here would loop.
  Promise.resolve(playActiveShow({ allowSourceLookup: false })).catch(() => {});
  return true;
}

function getSelectedEpisodeSource(episode = {}) {
  const sources = getEpisodePlaybackSources(episode);
  if (!sources.length) return null;
  const failedSourceIds = episode._failedSourceIds;
  const availableSources = sources.filter((source) => !failedSourceIds?.has(source.id));
  if (!availableSources.length) return null;
  const cleanAdultSource = availableSources.find(isPreferredAdultSource);
  if (episode.selectedSourceId && episode.selectedSourceId !== "auto") {
    const selected = availableSources.find((source) => source.id === episode.selectedSourceId);
    if (
      selected
      && cleanAdultSource
      && selected.streamResolver?.type !== "veohentai"
      && isAdultFallbackSource(selected)
      && !isPreferredAdultSource(selected)
    ) {
      episode.selectedSourceId = cleanAdultSource.id;
      episode.videoUrl = "";
      state.activeEpisodeUrl = "";
      return cleanAdultSource;
    }
    return selected || availableSources[0];
  }
  const savedPreference = state.preferredSource;
  if (savedPreference && savedPreference !== "auto") {
    const preferred = availableSources.find((source) => source.id === savedPreference);
    if (preferred && (!cleanAdultSource || isPreferredAdultSource(preferred))) {
      // Only honour the remembered server when it is at least as good as the
      // best one available for THIS episode. Otherwise one past manual pick
      // outranked AnimeAV1/HLS (preference score 0) on every anime forever,
      // so the top source was never the one that opened first.
      if (sourcePreferenceScore(preferred) <= sourcePreferenceScore(availableSources[0])) {
        return preferred;
      }
    }
  }
  return availableSources[0];
}

function selectEpisodePlaybackSource(episode, sourceId) {
  if (!episode || !sourceId) return null;
  episode.selectedSourceId = sourceId;
  const selected = getEpisodePlaybackSources(episode).find((source) => source.id === sourceId) || null;
  if (selected?.streamResolver || selected?.type === "resolver" || selected?.type === "iframe") {
    episode.videoUrl = "";
    state.activeEpisodeUrl = "";
  }
  if (episode._failedSourceIds) {
    // A manual choice retries only the source the viewer selected. Keep the
    // other confirmed failures out of the picker so a dead primary cannot
    // immediately re-enter the fallback loop.
    episode._failedSourceIds.delete(sourceId);
  }
  episode._playbackFallbackPromptActive = false;
  return selected;
}

function renderPlayerSourceOptions(episode = {}, selectedSource = null) {
  const sources = getEpisodePlaybackSources(episode);
  if (!sources.length) return "";
  return `
    <div class="player-server-options" aria-label="Playback servers">
      <div class="player-source-heading">
        <strong>Watch options</strong>
        <span>${sources.length} source${sources.length === 1 ? "" : "s"} found</span>
      </div>
      ${sources.map((source, index) => `
        <button class="player-server-option focusable ${selectedSource?.id === source.id ? "is-selected" : ""}" data-player-source="${escapeHtml(source.id)}" type="button">
          <span>Option ${index + 1}</span>
          <strong>${escapeHtml(source.label || source.id || "Server")}</strong>
          <small>${source.type === "direct" ? "Direct video" : source.type === "resolver" ? "Resolver" : "Embedded player"}</small>
        </button>
      `).join("")}
    </div>
  `;
}

function getEpisodeNavigationTargets() {
  const selected = state.activeEpisode;
  const seasons = getDetailSeasons(state.activeShow || {});
  if (!selected || !seasons.length) return { previous: null, next: null, total: 0 };
  let seasonIndex = Number.isInteger(Number(selected.seasonIndex)) ? Number(selected.seasonIndex) : 0;
  const selectedSeasonNumber = Number(
    selected.season?.season
      || selected.season?.seasonNumber
      || selected.episode?.season
      || seasonIndex + 1
  );
  const selectedPart = String(selected.season?.part || selected.episode?.part || "");
  const indexedSeason = seasons[seasonIndex];
  const indexedSeasonNumber = Number(indexedSeason?.season || indexedSeason?.seasonNumber || seasonIndex + 1);
  const indexedPart = String(indexedSeason?.part || "");
  if (!indexedSeason || indexedSeasonNumber !== selectedSeasonNumber || (selectedPart && indexedPart !== selectedPart)) {
    const resolvedSeasonIndex = seasons.findIndex((candidate, index) => {
      if (candidate === selected.season) return true;
      const candidateNumber = Number(candidate?.season || candidate?.seasonNumber || index + 1);
      const candidatePart = String(candidate?.part || "");
      return candidateNumber === selectedSeasonNumber && (!selectedPart || candidatePart === selectedPart);
    });
    if (resolvedSeasonIndex >= 0) seasonIndex = resolvedSeasonIndex;
  }

  const season = seasons[seasonIndex];
  const episodes = season?.episodes || [];
  let episodeIndex = Number.isInteger(Number(selected.episodeIndex)) ? Number(selected.episodeIndex) : 0;
  const selectedEpisodeNumber = getCanonicalEpisodeNumber(selected.episode, episodeIndex + 1);
  const indexedEpisode = episodes[episodeIndex];
  const indexedEpisodeNumber = getCanonicalEpisodeNumber(indexedEpisode, episodeIndex + 1);
  if (!indexedEpisode || indexedEpisodeNumber !== selectedEpisodeNumber) {
    const selectedEpisodeId = String(selected.episode?.id || selected.episode?.episodeId || "");
    const resolvedEpisodeIndex = episodes.findIndex((candidate, index) => {
      if (candidate === selected.episode) return true;
      const candidateId = String(candidate?.id || candidate?.episodeId || "");
      if (selectedEpisodeId && candidateId === selectedEpisodeId) return true;
      return getCanonicalEpisodeNumber(candidate, index + 1) === selectedEpisodeNumber;
    });
    if (resolvedEpisodeIndex >= 0) episodeIndex = resolvedEpisodeIndex;
  }
  let previous = episodeIndex > 0 ? { seasonIndex, episodeIndex: episodeIndex - 1 } : null;
  let next = episodeIndex < episodes.length - 1 ? { seasonIndex, episodeIndex: episodeIndex + 1 } : null;

  if (!previous) {
    for (let index = seasonIndex - 1; index >= 0; index -= 1) {
      const priorEpisodes = seasons[index]?.episodes || [];
      if (priorEpisodes.length) {
        previous = { seasonIndex: index, episodeIndex: priorEpisodes.length - 1 };
        break;
      }
    }
  }
  if (!next) {
    for (let index = seasonIndex + 1; index < seasons.length; index += 1) {
      if (seasons[index]?.episodes?.length) {
        next = { seasonIndex: index, episodeIndex: 0 };
        break;
      }
    }
  }

  const jojoScope = typeof SeasonNormalization !== "undefined"
    ? SeasonNormalization.jojoEntryScope?.(state.activeShow) : null;
  if (jojoScope?.seasonNumber === 6) {
    if (!previous) previous = jojoAdjacentPartTarget(state.activeShow, jojoScope.partNumber - 1, true);
    if (!next) next = jojoAdjacentPartTarget(state.activeShow, jojoScope.partNumber + 1);
  }

  return {
    previous,
    next,
    current: { seasonIndex, episodeIndex },
    total: seasons.reduce((count, item) => count + (item?.episodes?.length || 0), 0)
  };
}

function renderPlayerEpisodeActions() {
  // Kept as a compatibility hook for every player state. Navigation remains in
  // the player topbar/controls and source selection remains in the source picker.
  return "";
}

function formatPlayerTime(value = 0) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}

function getPlayableDuration(player) {
  const duration = Number(player?.duration);
  if (Number.isFinite(duration) && duration > 0) return duration;
  try {
    const ranges = player?.seekable;
    const end = ranges?.length ? Number(ranges.end(ranges.length - 1)) : 0;
    return Number.isFinite(end) && end > 0 ? end : 0;
  } catch {
    return 0;
  }
}

const playerWords = (english, spanish) => (state.appLanguage === "es" ? spanish : english);
// The numbered labels the app makes up itself ("Season 1 Episode 2"); real names stay.
const numberWords = (label) => playerWords(label, String(label)
  .replace(/\bSeason (?=\d)/g, "Temporada ").replace(/\bEpisode (?=\d)/g, "Episodio ").replace(/\bPart (?=\d)/g, "Parte ")
  .replace(/^Final Season\b/, "Temporada final").replace(/\bFinal Chapters\b/, "Capítulos finales"));

// "1 h 57 min", "24 min"
const durationWords = (minutes) => {
  const total = Math.round(Number(minutes) || 0);
  if (!total) return "";
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h${total % 60 ? ` ${total % 60} min` : ""}`;
};

// ── The player in the window ────────────────────────────────────────────────
// Out of full screen the video has a 16:9 frame of its own, with what is playing
// under it and the episodes beside it. A TV, a phone and a window too low for both
// use the whole window.
const PLAYER_WINDOW_ROOM = window.matchMedia("(min-width: 861px) and (min-height: 560px)");

function syncPlayerView() {
  const body = document.body;
  const open = body.classList.contains("player-cinema-open");
  const frame = document.querySelector("#animePlayerFrame");
  const full = document.fullscreenElement || document.webkitFullscreenElement;
  const windowed = open && PLAYER_WINDOW_ROOM.matches && !body.classList.contains("is-tv")
    && !(full && full.closest?.("#videoFrame"));
  body.classList.toggle("player-window", windowed);
  if (windowed) renderWatchNow();
  if (!frame) return;
  postApkPlayerCommand(frame, "view", {
    windowed,
    tv: body.classList.contains("is-tv"),
    // The list is on the page, beside the picture or under it: no need for another.
    list: windowed || Boolean(!full && pinnedPlayer()),
    episodes: canPickServer() && getEpisodeNavigationTargets().total > 1,
    report: typeof Feedback !== "undefined" && canPickServer()
  });
}

// From the error of the player to the form, with the subject already chosen.
function reportPlayerProblem() {
  const { season, episode } = state.activeEpisode || {};
  Feedback.about("video", {
    title: state.activeShow ? getShowTitle(state.activeShow) : "",
    season: season?.canonicalSeasonNumber ?? season?.season,
    episode: getCanonicalEpisodeNumber(episode, (state.activeEpisode?.episodeIndex || 0) + 1)
  });
  state.activeSettingsTab = "feedback";
  Promise.resolve(exitPlayerToSources()).catch(() => {}).then(() => {
    if (!overlay.hidden) closeShow({ skipHistory: true });
    setRoute("settings");
  });
}

// ── The episodes, inside the player ─────────────────────────────────────────
// With the picture over everything the list of the page is out of reach, so the
// player asks for it and shows it over the picture (mountShelf in player.js). The
// same seasons, titles, pictures and progress as the list; a hundred at a time.
const PLAYER_EPISODES_AT_ONCE = 100;

function playerEpisodeSeasons(show = state.activeShow) {
  ensureFranchiseShowsInCatalog(show);
  const own = getDetailSeasons(show);
  const here = getEpisodeNavigationTargets().current?.seasonIndex ?? state.activeSeasonIndex;
  const found = new Map();
  for (const entry of buildSeasonNav(show, own)) {
    const related = entry.relatedShowId
      ? state.shows.find((other) => String(other.id) === entry.relatedShowId || getShowKey(other) === entry.relatedShowId) : null;
    if (entry.relatedShowId && !related) continue;
    const seasonIndex = related ? 0 : entry.localIndex >= 0 ? entry.localIndex : here;
    const season = (related ? getDetailSeasons(related) : own)[seasonIndex];
    const id = related ? `show ${entry.relatedShowId}` : `season ${seasonIndex}`;
    if (season?.episodes?.length && !found.has(id)) {
      found.set(id, { id, entry, show: related || show, season, seasonIndex, current: !related && seasonIndex === here });
    }
  }
  return [...found.values()];
}

function playerEpisodeMenu(wanted = {}) {
  const show = state.activeShow;
  if (!show || !state.activeEpisode || !canPickServer(show)) return null;
  const seasons = playerEpisodeSeasons(show);
  const shown = seasons.find((entry) => entry.id === wanted?.season) || seasons.find((entry) => entry.current);
  if (!shown) return null;
  const { season, seasonIndex } = shown;
  const episodes = season.episodes;
  const seasonNum = Number(season.season) || seasonIndex + 1;
  const playing = shown.current ? getEpisodeNavigationTargets().current.episodeIndex : -1;
  const many = episodes.length > PLAYER_EPISODES_AT_ONCE * 1.5;
  const size = many ? PLAYER_EPISODES_AT_ONCE : episodes.length;
  const ranges = many ? Array.from({ length: Math.ceil(episodes.length / size) }, (_, i) => {
    const last = Math.min((i + 1) * size, episodes.length) - 1;
    return `${getCanonicalEpisodeNumber(episodes[i * size], i * size + 1)}-${getCanonicalEpisodeNumber(episodes[last], last + 1)}`;
  }) : [];
  const asked = Number.isInteger(wanted?.range) ? wanted.range : Math.floor(Math.max(0, playing) / size);
  const range = Math.max(0, Math.min(Math.max(0, ranges.length - 1), asked));
  const backdrop = getWatchBackdropArtwork(shown.show, season) || "";
  const art = {
    repeatedImages: repeatedEpisodeArtwork(episodes, shown.show, seasonNum),
    repeatedTmdbImages: repeatedTmdbStillSet(episodes, shown.show, seasonNum),
    seriesPictures: [backdrop, getWatchPosterArtwork(shown.show, season), shown.show.images?.backdrop, shown.show.images?.banner,
      shown.show.tmdbBackdrop, shown.show.banner, shown.show.bannerImage].map(comparableImageUrl).filter(Boolean)
  };
  const own = getDetailSeasons(shown.show);
  return {
    seasons: seasons.map(({ id, entry }) => ({ id, ...seasonHeading(entry, seasons.length < 2) })),
    season: shown.id,
    ranges,
    range,
    playing,
    backdrop: backdrop ? imageDeliveryUrl(backdrop, 360, 80) : "",
    items: episodes.slice(range * size, (range + 1) * size).map((episode, i) => {
      const index = range * size + i;
      const card = episodeCard(shown.show, season, seasonNum, episode, index, art);
      const facts = episodeFacts(shown.show, season, seasonNum, own, episode, card.num, card.epMeta);
      const numbered = /^(?:episode|episodio)\s*\d+(?:\.\d+)?$/i.test(card.title);
      return {
        index,
        number: getCanonicalEpisodeNumber(episode, index + 1),
        title: numberWords(numbered ? card.title : `${card.num}. ${card.title}`),
        meta: facts.metaLine,
        isNew: Boolean(facts.justOut),
        locked: Boolean(facts.locked),
        watched: Boolean(facts.watch?.watched),
        progress: facts.watch?.watched ? 100 : Math.round(facts.pct || 0),
        pictures: card.isFallback ? [] : card.pictures.slice(0, 3)
      };
    })
  };
}

// The answer, and once more when the pictures of a season nobody had opened arrive.
function sendPlayerEpisodes(iframe, wanted = {}) {
  const menu = playerEpisodeMenu(wanted);
  postApkPlayerCommand(iframe, "episodes", menu);
  const shown = menu && playerEpisodeSeasons().find((entry) => entry.id === menu.season);
  if (!shown || shown.current || shown.show._relatedSeasonArtworkReady) return;
  warmRelatedSeasonShow(shown.show).then(() => {
    if (!iframe.isConnected || !shown.show._relatedSeasonArtworkReady) return;
    postApkPlayerCommand(iframe, "episodes", { ...playerEpisodeMenu({ season: menu.season, range: menu.range }), update: true });
  }).catch(() => {});
}

function playPlayerEpisode({ season: id = "", index = -1, number = null } = {}) {
  const chosen = playerEpisodeSeasons().find((entry) => entry.id === id);
  const episodes = chosen?.season.episodes || [];
  // The list can have grown since it was sent: the number says which one it was.
  const at = episodes[index] && getCanonicalEpisodeNumber(episodes[index], index + 1) === number ? index
    : episodes.findIndex((episode, i) => getCanonicalEpisodeNumber(episode, i + 1) === number);
  if (at < 0 || isEpisodeUnavailable(episodes[at])) return false;
  if (chosen.show === state.activeShow) return playEpisodeByPosition(chosen.seasonIndex, at);
  void openShow(chosen.show.id, {
    showRef: chosen.show, playIntent: true,
    seasonNumber: chosen.season.season, seasonPart: chosen.season.part || "", episodeNumber: number
  });
  return true;
}

// ── Full screen from one episode to the next ────────────────────────────────
// A player is replaced with each episode and each server, and full screen would go
// with it. So it belongs to #videoFrame, which stays: the player asks for it there
// (usePageFullscreen in player.js), and so do the keys of the page.
function playerKeepsFullscreen() {
  const full = document.fullscreenElement || document.webkitFullscreenElement;
  return Boolean(full) && full.id === "videoFrame";
}

// Nothing may be left filling the screen with no player in it.
let emptyFullscreenTimer = 0;
function watchPlayerFullscreen() {
  clearInterval(emptyFullscreenTimer);
  if (!playerKeepsFullscreen()) return;
  let empty = 0;
  emptyFullscreenTimer = setInterval(() => {
    const there = !overlay.hidden && document.querySelector("#videoFrame .vidstream-player");
    empty = there ? 0 : empty + 1;
    // Another season takes a moment to open; with nothing on its way it ends at once.
    if (empty >= (state.playIntent && !overlay.hidden ? 40 : 3)) void exitApiFullscreenQuietly();
  }, 500);
}
document.addEventListener("fullscreenchange", watchPlayerFullscreen);
document.addEventListener("webkitfullscreenchange", watchPlayerFullscreen);

// What is playing, under the picture: the show small, the episode large.
function renderWatchNow() {
  const box = document.querySelector("#watchNow");
  if (!box || !state.activeEpisode) return;
  const plain = currentEpisodeNumberLabel();
  const label = numberWords(plain);
  const title = currentEpisodeTitle();
  const named = title && title !== plain;
  const markup = `<p>${escapeHtml(getShowTitle(state.activeShow) || "")}</p>
    <h2 title="${escapeHtml(named ? title : label)}">${escapeHtml(named ? title : label)}</h2>${named ? `<span>${escapeHtml(label)}</span>` : ""}`;
  if (box.innerHTML !== markup) box.innerHTML = markup;
}

PLAYER_WINDOW_ROOM.addEventListener?.("change", syncPlayerView);
document.addEventListener("fullscreenchange", syncPlayerView);
window.matchMedia("(orientation: portrait)").addEventListener?.("change", syncPlayerView);

// The bar over every player screen that is not the player itself: waiting, failing and
// the hosts' own players. Same pieces in the same places as the player's bar, so going
// from one to the other moves nothing.
function renderVidstreamTopbar(label = "", filterHtml = "", waiting = false) {
  const nav = waiting ? {} : getEpisodeNavigationTargets();
  const split = !label || label === currentEpisodeLabel();
  const step = (way, target, words, path) => target ? `
      <button class="vid-icon-button player-bar-button vid-topbar-nav focusable" type="button" data-player-${way}
        aria-label="${words}" title="${words}"><svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg></button>` : "";
  return `
    <div class="vid-topbar player-bar">
      <button class="vid-icon-button player-bar-button player-bar-back focusable" type="button"
        data-player-exit aria-label="${playerWords("Back to episodes", "Volver a los episodios")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg></button>
      <div class="player-bar-title">
        ${split ? `<span>${escapeHtml(currentEpisodeKicker())}</span>` : ""}
        <strong>${escapeHtml(split ? currentEpisodeTitle() : label)}</strong>
      </div>
      ${filterHtml}
      ${step("prev", nav.previous, playerWords("Previous episode", "Episodio anterior"), '<path d="M19 6v12l-9-6zM6 6v12"/>')}
      ${step("next", nav.next, playerWords("Next episode", "Siguiente episodio"), '<path d="M5 6v12l9-6zM18 6v12"/>')}
    </div>
  `;
}

// One wait from the press to the first frame: the picture of the anime that is already on
// screen, and a thin ring. The ring turns by the clock, so replacing it is not seen.
function playerWaitLayer(kind = "") {
  const shown = document.querySelector("#watchBackdrop")?.style.backgroundImage || "";
  const art = /^url\(/.test(shown) ? ` --wait-art: ${escapeHtml(shown)};` : "";
  return `<div class="player-wait ${kind}" role="status" aria-label="${playerWords("Loading the video", "Cargando el vídeo")}" style="--spin: -${Math.round(performance.now() % 900)}ms;${art}">
    <svg class="player-ring" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="20"/><circle cx="24" cy="24" r="20" pathLength="100"/></svg>
    <strong aria-hidden="true">${playerWords("Getting the video ready", "Preparando el vídeo")}</strong>
  </div>`;
}

// The wait stays over the new player until it has something to show.
function liftPlayerWait(frame, player) {
  const wait = frame.querySelector(".player-wait.is-over");
  if (!wait) return;
  // Its arrow works before the player has loaded its own.
  const bar = frame.querySelector(".player-bar");
  bar?.querySelector("[data-player-exit]")?.addEventListener("click", exitPlayerToSources);
  let lifted = false;
  const lift = () => {
    if (lifted) return;
    lifted = true;
    clearTimeout(limit);
    wait.classList.add("is-leaving");
    if (bar?.contains(document.activeElement)) frame.querySelector("iframe")?.focus({ preventScroll: true });
    setTimeout(() => { wait.remove(); bar?.remove(); }, 600);
  };
  const limit = setTimeout(lift, 8000);
  ["canplay", "error"].forEach((type) => player?.addEventListener?.(type, lift));
}

function renderPlayerPopupMessage(frame, title = "Loading episode", message = "Preparing the player.", stateClass = "is-loading") {
  if (!frame) return;
  const isLoading = String(stateClass).includes("is-loading");
  const content = isLoading ? ""
    : `<div class="play-symbol" aria-hidden="true"></div>
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(message)}</p>`;
  frame.innerHTML = `
    <div class="video-player-shell vidstream-player is-popup-message">
      <div class="vid-player-stage">
        ${isLoading ? playerWaitLayer() : `<div class="episode-video-empty ${escapeHtml(stateClass)}">
          ${content}
        </div>`}
        ${renderVidstreamTopbar(currentEpisodeLabel(), "", isLoading)}
      </div>
      ${renderPlayerEpisodeActions("")}
    </div>
  `;
  const shell = frame.querySelector(".vidstream-player");
  setPlayerCinema(shell, true);
  frame.querySelector("[data-player-exit]")?.addEventListener("click", exitPlayerToSources);
  frame.querySelector("[data-player-back]")?.addEventListener("click", () => showEpisodeListTab());
  wirePlayerChrome(frame);
  refreshFocusables();
}

function handleWatchPosterError(image) {
  if (!image) return;
  if (!image.isConnected) return;
  try { ImageResolver.markImageFailed(image.src); } catch { /* resolver optional */ }
  const frame = document.querySelector("#videoFrame");
  if (image.isConnected && frame?.contains(image)) resetVideoFrame();
}

function renderVidstreamControls() {
  const nav = getEpisodeNavigationTargets();
  const fit = state.uiPreferences.playerFit || "contain";
  return `
    <div class="vid-controls" aria-label="Video controls">
      <button class="vid-skip-intro focusable" type="button" data-player-skip-intro hidden>Skip Intro »</button>
      <div class="vid-timeline">
        <input class="vid-seek focusable" id="playerSeek" type="range" min="0" max="1000" value="0" aria-label="Seek">
        <span class="vid-time" id="playerTime">0:00 / --:--</span>
      </div>
      <div class="vid-control-row">
        <button class="vid-icon-button focusable" type="button" data-player-prev ${nav.previous ? "" : "disabled"} aria-label="Previous episode" title="Previous episode">⏮</button>
        <button class="vid-icon-button vid-skip-button focusable" type="button" data-player-rewind aria-label="Rewind 10 seconds" title="Rewind 10 seconds">↶<span>10</span></button>
        <button class="vid-icon-button focusable" type="button" data-player-toggle aria-label="Play or pause">▶</button>
        <button class="vid-icon-button vid-skip-button focusable" type="button" data-player-forward aria-label="Forward 10 seconds" title="Forward 10 seconds">↷<span>10</span></button>
        <button class="vid-icon-button focusable" type="button" data-player-next ${nav.next ? "" : "disabled"} aria-label="Next episode" title="Next episode">⏭</button>
        <div class="vid-volume-control">
          <button class="vid-icon-button focusable" type="button" data-player-volume aria-label="Mute or unmute">▸</button>
          <input class="vid-volume-slider focusable" id="playerVolume" type="range" min="0" max="100" value="50" aria-label="Volume">
        </div>
        <span class="vid-spacer"></span>
        <button class="vid-tool-button focusable" type="button" data-player-fit aria-label="Video fit mode">${fit === "cover" ? "□" : fit === "fill" ? "▣" : "▭"}</button>
        <button class="vid-tool-button focusable" type="button" data-player-panel="speed" aria-label="Playback speed">◴</button>
        <button class="vid-tool-button focusable" type="button" data-player-fullscreen aria-label="Fullscreen (F)">⛶</button>
        <button class="vid-tool-button focusable" type="button" data-player-panel="more" aria-label="More options">⋮</button>
      </div>
      <div class="vid-panel" id="playerPanel" hidden></div>
    </div>
  `;
}

function setPlayerCinema(container, enabled) {
  if (!container) return;
  container.classList.toggle("is-cinema", enabled);
  setPlayerCinemaOpen(enabled);
}

// Mobile browsers do not consistently treat body overflow as the viewport
// scroll lock. Mirror the state on <html> so portrait playback cannot move the
// document behind the fixed detail overlay.
function setPlayerCinemaOpen(enabled) {
  const opens = enabled && !document.body?.classList.contains("player-cinema-open");
  document.documentElement?.classList.toggle("player-cinema-open", enabled);
  document.body?.classList.toggle("player-cinema-open", enabled);
  if (typeof syncPlayerView === "function") syncPlayerView();
  if (typeof syncVideoPreviews === "function") syncVideoPreviews();
  // Opening it moves every row on a phone, so the viewer's own place is gone.
  if (opens && pinnedPlayer()) episodeListMovedFor = "";
}

// True when the Fullscreen API put us in fullscreen (in-app button / player).
function isApiFullscreen() {
  return Boolean(
    document.fullscreenElement ||
    document.webkitFullscreenElement ||
    document.mozFullScreenElement ||
    document.msFullscreenElement
  );
}

function isTouchFullscreenSurface() {
  try {
    const touchPoints = typeof navigator !== "undefined" ? Number(navigator.maxTouchPoints || 0) : 0;
    const coarsePointer = Boolean(window.matchMedia?.("(pointer: coarse)").matches);
    return touchPoints > 0 || coarsePointer;
  } catch (e) {}
  return false;
}

// True when the *browser* is fullscreen via F11 (separate from the Fullscreen
// API — it never sets document.fullscreenElement and never fires
// fullscreenchange). Modern browsers expose F11 through the display-mode media
// query; we keep a viewport≈screen size check as a fallback for the rest.
function isBrowserNativeFullscreen() {
  if (isApiFullscreen()) return false;
  try {
    if (window.matchMedia && window.matchMedia("(display-mode: fullscreen)").matches) return true;
  } catch (e) {}
  // Mobile browser bars collapse while scrolling and can make innerHeight match
  // screen.height. That is not fullscreen, and treating it as F11 leaves the
  // button stuck on "Exit fullscreen" with no page fullscreen to exit.
  if (isTouchFullscreenSurface()) return false;
  // Desktop fallback: the viewport must cover both axes and have no browser
  // chrome. Checking width as well as height avoids maximized-window false hits.
  try {
    const noChrome = Math.abs(window.outerHeight - window.innerHeight) <= 2
      && Math.abs(window.outerWidth - window.innerWidth) <= 2;
    const fillsScreen = Math.abs(window.innerHeight - screen.height) <= 2
      && Math.abs(window.innerWidth - screen.width) <= 2;
    return noChrome && fillsScreen;
  } catch (e) {}
  return false;
}

// True for either kind of fullscreen — used to drive the toggle button state.
function isAnyFullscreen() {
  return isApiFullscreen() || isBrowserNativeFullscreen();
}

function callFullscreenMethod(method, receiver) {
  try {
    // Older WebKit fullscreen methods return void rather than a Promise.
    return Promise.resolve(method.call(receiver));
  } catch (error) {
    return Promise.reject(error);
  }
}

function exitApiFullscreenQuietly() {
  if (!isApiFullscreen()) return Promise.resolve();
  const exitFs = (
    document.exitFullscreen ||
    document.webkitExitFullscreen ||
    document.mozCancelFullScreen ||
    document.msExitFullscreen
  );
  if (!exitFs) return Promise.resolve();
  return callFullscreenMethod(exitFs, document).catch(() => {});
}

async function toggleNativeFullscreen(el) {
  const isFs = isApiFullscreen();

  // F11 browser fullscreen can't be exited from JS (only the user can, via
  // F11 / Esc). Detect it so the button gives a useful hint instead of trying
  // to re-enter fullscreen on top of it.
  if (!isFs && isBrowserNativeFullscreen()) {
    showToast(playerWords("Press F11 or Esc to exit fullscreen.", "Pulsa F11 o Esc para salir de la pantalla completa."));
    return;
  }

  if (isFs) {
    const exitFs = (
      document.exitFullscreen ||
      document.webkitExitFullscreen ||
      document.mozCancelFullScreen ||
      document.msExitFullscreen
    );
    if (exitFs) {
      try {
        await callFullscreenMethod(exitFs, document);
      } catch (error) {
        showToast(playerWords("Fullscreen could not be closed.", "No se pudo salir de la pantalla completa."));
      }
    }
  } else {
    let target = null;
    if (el && typeof el.requestFullscreen === "function") {
      target = el;
    } else if (el && typeof el.webkitRequestFullscreen === "function") {
      target = el;
    } else if (el && typeof el.mozRequestFullScreen === "function") {
      target = el;
    } else if (el && typeof el.msRequestFullscreen === "function") {
      target = el;
    }

    if (!target) {
      target = document.querySelector(".vidstream-player.is-cinema") || document.documentElement;
    }

    const requestFs = (
      target.requestFullscreen ||
      target.webkitRequestFullscreen ||
      target.mozRequestFullScreen ||
      target.msRequestFullscreen
    );

    if (requestFs) {
      try {
        // Passing FullscreenOptions breaks older mobile WebKit implementations.
        // The no-argument form is supported by both current and prefixed APIs.
        await callFullscreenMethod(requestFs, target);
      } catch (error) {
        showToast(playerWords("Fullscreen blocked by this browser.", "El navegador no permite la pantalla completa."));
      }
    } else {
      showToast(playerWords("Fullscreen is not supported by this browser.", "Este navegador no admite la pantalla completa."));
    }
  }
}

// @part js/source-picker.js

let playerExitToEpisodesPromise = null;
function exitPlayerToSources() {
  if (playerExitToEpisodesPromise) return playerExitToEpisodesPromise;

  // The viewer left the player: a server that is found from now on must not open
  // it again, least of all under the finger that presses an episode.
  state.playIntent = false;
  const openToken = state.activeOpenToken;
  if (state.activeEpisode?.episode) {
    state.activeEpisode.episode._playbackFallbackPromptActive = false;
  }
  setPlayerCinemaOpen(false);
  document.body.classList.remove("has-embedded-player");

  // Removing a fullscreen iframe before the browser has finished leaving
  // fullscreen can strand mobile Chrome on a blank surface. Exit first, then
  // rebuild the ordinary episode view. The token prevents a late completion
  // from repainting a show that the user has already closed or replaced.
  playerExitToEpisodesPromise = exitApiFullscreenQuietly()
    .then(() => {
      if (openToken !== state.activeOpenToken || !state.activeShow) return;
      const frame = document.querySelector("#videoFrame");
      if (!frame) return;
      appRouter()?.replace?.(animePathForShow(state.activeShow), { silent: true });
      state.currentRouteInfo = appRouter()?.parsePath?.(location.pathname) || state.currentRouteInfo;
      updateRouteMeta(state.currentRouteInfo || {}, state.activeShow);
      resetVideoFrame();
      showEpisodeListTab({ skipFullscreenExit: true });
    })
    .finally(() => {
      playerExitToEpisodesPromise = null;
    });
  return playerExitToEpisodesPromise;
}

// @part js/player-page.js

function selectEpisodeByPosition(seasonIndex, episodeIndex, shouldPlay = true, renderedSeasons = null) {
  // A button's indices belong to the list the viewer actually pressed.
  const seasons = renderedSeasons || getDetailSeasons(state.activeShow || {});
  const season = seasons[seasonIndex];
  const episode = season?.episodes?.[episodeIndex];
  if (!season || !episode) return;
  const selectionKey = playbackSelectionKey(state.activeShow, { season, episode, seasonIndex, episodeIndex });
  if (shouldPlay && selectionKey === playbackSelectionKey() && (
    mountedEpisodePlayback(state.activeShow, episode) || activePlaybackRun?.key === selectionKey
  )) {
    state.playIntent = true;
    Promise.resolve(playActiveShow()).catch(() => {});
    const shell = document.querySelector(".vidstream-player");
    if (shell) setPlayerCinema(shell, true);
    renderEpisodeList(state.activeShow);
    refreshFocusables();
    return;
  }
  // This is the episode-row click path. shouldPlay already carries the caller's
  // intent, so mirror it: a row click may auto-mount, merely opening a show may not.
  state.playIntent = Boolean(shouldPlay);
  state.activeSeasonIndex = seasonIndex;
  state.activeDetailTab = "episodes";
  state.activeEpisode = { season, episode, seasonIndex, episodeIndex };
  state.activeEpisodeUrl = getEpisodeUrl(episode);
  setEpisodeChunkIndex(state.activeShow, season, seasonIndex, Math.floor(episodeIndex / 100));
  const { seasonNumber, seasonPart } = selectedSeasonIdentity(
    state.activeShow || {},
    state.activeEpisode,
    seasonIndex
  );
  const episodeNumber = getCanonicalEpisodeNumber(episode, episodeIndex + 1);
  if (state.activeShow) {
    // replace, not navigate: the show already owns one history entry. Pushing
    // one per episode meant Back had to walk through every episode the viewer
    // had clicked before it would leave the show. The URL still updates, so
    // deep links and refresh are unaffected.
    appRouter()?.replace?.(episodePathForShow(state.activeShow, seasonNumber, episodeNumber, seasonPart), { silent: true });
    state.currentRouteInfo = appRouter()?.parsePath?.(location.pathname) || state.currentRouteInfo;
    updateRouteMeta(state.currentRouteInfo || {}, state.activeShow, { seasonNumber, episodeNumber });
  }
  if (episode._failedSourceIds) {
    episode._failedSourceIds.clear();
  }
  if (shouldPlay) {
    const frame = document.querySelector("#videoFrame");
    const show = state.activeShow;
    if (frame && show) {
      stopActivePlayback();
      setPlayerCinemaOpen(false);
      const background = getWatchBackdropArtwork(show, season);
      frame.style.setProperty("--watch-bg", background ? `url("${background}")` : "none");
      // Give the click immediate visual feedback while the primary source lookup
      // finishes. The same compact loader remains in place when playActiveShow
      // takes over, so this adds no extra transition or player reinitialization.
      renderPlayerPopupMessage(frame, currentEpisodeLabel(), "");
      // Start bounded verification now, rather than waiting for a complete
      // background sweep. playActiveShow coalesces the same provider requests.
      Promise.resolve(playActiveShow()).catch(() => {});
      // Keep the episode list on screen. Picking an episode used to replace it
      // with the source picker, so the list you were browsing vanished the
      // moment you used it - and when the "best servers" filter matched nothing
      // you were left staring at "No sources match this filter" where your
      // episodes had been. Regular shows pick a server in the player's own menu.
      renderEpisodeList(show);
      refreshFocusables();
      // Scrolling to the player happens where the player actually mounts, not
      // here: at this point the source has not resolved yet and #videoFrame is
      // still empty, so scrolling to it lands on nothing.
      return;
    }
  }
  renderEpisodeList(state.activeShow);
  refreshFocusables();
}


function revealEpisodeBrowserPanel() {
  const sidePanel = episodeList?.closest?.(".watch-side") || document.querySelector(".watch-side");
  const panel = sidePanel?.closest?.(".watch-panel");
  const outer = panel?.closest?.(".watch-overlay");
  if (outer) outer.scrollTop = 0;

  if (panel && ["auto", "scroll"].includes(getComputedStyle(panel).overflowY)) {
    const panelRect = panel.getBoundingClientRect();
    const sideRect = sidePanel.getBoundingClientRect();
    // On phones the rows scroll with the panel: on to the selected one and the next.
    const row = episodeList?.querySelector?.(".ep-row.is-selected")?.getBoundingClientRect();
    const beyond = row ? row.bottom + row.height - panelRect.bottom : 0;
    panel.scrollTo({
      top: Math.max(0, panel.scrollTop + Math.max(sideRect.top - panelRect.top, beyond)),
      behavior: "auto"
    });
    return;
  }

  if (sidePanel && ["auto", "scroll"].includes(getComputedStyle(sidePanel).overflowY)) {
    sidePanel.scrollTo({ top: 0, behavior: "auto" });
  }
}

function showEpisodeListTab(options = {}) {
  // If in cinema / fullscreen mode, exit it first so the episode panel is visible
  if (document.body.classList.contains("player-cinema-open")) {
    const container = document.querySelector(".vidstream-player");
    container?.classList.remove("is-cinema");
  }
  setPlayerCinemaOpen(false);

  if (!options.skipFullscreenExit) void exitApiFullscreenQuietly();

  state.activeDetailTab = "episodes";
  episodeListMovedFor = "";
  renderEpisodeList(state.activeShow);
  // Move only the detail panel. scrollIntoView() also moved the fixed overlay on
  // compact layouts, exposing the page behind it instead of the episode rows.
  window.setTimeout(revealEpisodeBrowserPanel, 0);
  refreshFocusables();
}

function getSourcePickerPlaybackSources(episode = {}) {
  const available = getEpisodePlaybackSources(episode)
    .filter((source) => !episode._failedSourceIds?.has(source.id));
  if (!episode._playbackFallbackPromptActive) return available;
  const verifiedId = episode._verifiedFallbackSourceId;
  return verifiedId ? available.filter((source) => source.id === verifiedId) : [];
}

function getSourcePickerServerDefinitions(show, episode, sources) {
  const definitions = (
    typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)
  )
    ? KNOWN_SOURCE_SERVERS.filter((def) => def.key === "underhentai")
    : KNOWN_SOURCE_SERVERS.filter((def) => def.key !== "underhentai");
  if (!episode?._playbackFallbackPromptActive) return definitions;
  return definitions.filter((def) => sources.some(def.match));
}

function showSourcePickerPanel() {
  // The video-frame is intentionally a zero-size mount point outside cinema
  // mode. Leave cinema first, then place the chooser in the visible side panel.
  showEpisodeListTab();
  renderSourcePickerInSidePanel();
  window.setTimeout(revealEpisodeBrowserPanel, 0);
}

function wirePlayerChrome(frame) {
  wireSourceButtonWarmups(frame, state.activeEpisode?.episode);
  frame.querySelectorAll("[data-player-source]").forEach((button) => {
    button.addEventListener("click", () => {
      const selectedEpisode = state.activeEpisode?.episode;
      if (!selectedEpisode) return;
      if (playViewerServer(button.dataset.playerSource)) return;
      warmEpisodeSourceById(selectedEpisode, button.dataset.playerSource, { timeoutMs: 1600 });
      selectEpisodePlaybackSource(selectedEpisode, button.dataset.playerSource);
      state.preferredSource = selectedEpisode.selectedSourceId;
      try {
        localStorage.setItem(PREFERRED_SOURCE_KEY, state.preferredSource);
      } catch (error) {
        console.warn("Preferred source could not be saved:", error);
      }
      playActiveShow();
    });
  });

  // When the source picker is open, prev/next jump to the adjacent episode's
  // SOURCE SELECTOR. When actually playing, they play the adjacent episode.
  const goAdjacent = (target) => {
    if (!target) return;
    if (target.relatedShowId) {
      openShow(target.relatedShowId, { ...target, playIntent: true });
      return;
    }
    const inPicker = Boolean(frame.querySelector(".source-picker"));
    if (inPicker) selectEpisodeByPosition(target.seasonIndex, target.episodeIndex, true);
    else playEpisodeByPosition(target.seasonIndex, target.episodeIndex);
  };

  frame.querySelectorAll("[data-player-prev]").forEach((button) => {
    button.addEventListener("click", () => goAdjacent(getEpisodeNavigationTargets().previous));
  });

  frame.querySelectorAll("[data-player-next]").forEach((button) => {
    button.addEventListener("click", () => goAdjacent(getEpisodeNavigationTargets().next));
  });

  frame.querySelectorAll("[data-player-list]").forEach((button) => {
    button.addEventListener("click", () => showEpisodeListTab());
  });

  // Toggles the side panel between the episode list and the server picker. Both
  // renderers already exist; this is the entry point that went missing when the
  // picker stopped taking the panel over on its own.
  frame.querySelectorAll("[data-player-sources]").forEach((button) => {
    button.addEventListener("click", () => {
      if (episodeList?.querySelector(".side-source-picker")) showEpisodeListTab();
      else showSourcePickerPanel();
    });
  });
}

// @part js/watch-history.js

// ── Native (Android) player → web bridge ────────────────────────────────────
// The TV ExoPlayer plays outside the WebView, so it calls these to persist
// progress and refresh the home rail when the user returns. No-ops on desktop.
// Servers that failed in the app's player, kept while the same episode is being tried.
let _nativeTrouble = { key: "", broken: new Set(), resumeMs: 0 };

// Everything the app's player says about an episode, in one piece.
function nativeEpisode(ctx, url, type, referer, startMs) {
  if (_nativeTrouble.key !== ctx.key) _nativeTrouble = { key: ctx.key, broken: new Set(), resumeMs: 0 };
  const adult = typeof AdultMode !== "undefined" && AdultMode.isAdultContent(ctx.show);
  const next = nativeNextEpisode(ctx.show);
  Promise.resolve(warmSkipTimes(ctx.show, ctx.entry)).then(() => {
    const times = nativeSkipTimes(ctx);
    if (_nativePlayContext === ctx && (times.intro || times.outro)) window.ZenkaiNative.episodeInfo(JSON.stringify({ episodeKey: ctx.key, ...times }));
  }).catch(() => {});
  return {
    url, type, referer, episodeKey: ctx.key,
    startMs: _nativeTrouble.resumeMs || startMs,
    show: getShowTitle(ctx.show) || "",
    title: currentEpisodeLabel(),
    language: state.appLanguage || "",
    hasNext: Boolean(next),
    nextTitle: next?.title || "",
    autoNext: state.uiPreferences.autoplayNext !== false,
    hasEpisodes: canPickServer(ctx.show) && getEpisodeNavigationTargets().total > 1,
    canReplace: !adult,
    art: nativeArt(ctx),
    ...nativeServers(ctx),
    ...nativeSkipTimes(ctx)
  };
}

// The same list as the "Server" row of the web player.
function nativeServers(ctx) {
  if (!ctx?.source || !canPickServer(ctx.show)) return {};
  const { current, servers } = viewerServerMenu(ctx.entry, ctx.source);
  return { server: current, servers: servers.map(({ id, label }) => {
    // "AnimeNeon Sub Espanol - voe": the server first, and who brings it under it.
    const [from, ...rest] = label.replace(/\bEspanol\b/g, "Espa\u00f1ol").split(" - ");
    const name = rest.join(" \u00b7 ") || from;
    return { id, name: name[0].toUpperCase() + name.slice(1), from: rest.length ? from : "", failed: Boolean(ctx.entry._failedSourceIds?.has(id)) };
  }) };
}

// The list was opened: providers can have answered since the video started.
window.ZenkaiServers = function (episodeKey) {
  const ctx = _nativePlayContext;
  if (ctx?.key !== episodeKey) return;
  const tell = () => { if (_nativePlayContext === ctx) window.ZenkaiNative.episodeInfo(JSON.stringify({ episodeKey, ...nativeServers(ctx) })); };
  tell();
  Promise.resolve(attachPlaybackFailureFallbacks(ctx.show, ctx.entry)).then(tell, () => {});
};

// Another server pressed in the app's player. What is on screen goes on until the new one
// has proved real video, so a dead server costs the viewer nothing.
window.ZenkaiPickServer = async function (episodeKey, sourceId) {
  const ctx = _nativePlayContext;
  const source = ctx?.entry && ctx.key === episodeKey && canPickServer(ctx.show) ? findServer(pickableServers(ctx.entry), sourceId) : null;
  const request = _nativeTrouble.picking = {};
  const wanted = () => _nativePlayContext === ctx && _nativeTrouble.picking === request;
  const verified = source && await checkViewerServer(ctx.entry, source, { softFailure: true });
  if (!wanted()) return;
  if (!verified) {
    if (source) (ctx.entry._failedSourceIds ||= new Set()).add(source.id);
    window.ZenkaiNative.episodeInfo(JSON.stringify({ episodeKey, deadServer: sourceId }));
    return;
  }
  for (const url of [sourceDirectUrl(source), sourceDirectUrl(verified)]) _nativeTrouble.broken.delete(url);
  await startViewerServer(ctx.show, ctx.entry, source.id, null);
};

// The same list the web player shows over the picture, for the one of the app.
window.ZenkaiEpisodes = function (episodeKey, season = "", range = null) {
  const ctx = _nativePlayContext;
  if (ctx?.key !== episodeKey) return;
  const whole = (address) => address ? new URL(address, location.origin).href : "";
  const tell = (asked, update) => {
    const menu = _nativePlayContext === ctx ? playerEpisodeMenu(asked) : null;
    if (!menu) return null;
    menu.backdrop = whole(menu.backdrop);
    menu.items.forEach((item) => { item.pictures = item.pictures.map(whole); });
    window.ZenkaiNative.episodeInfo(JSON.stringify({ episodeKey, episodes: { ...menu, update } }));
    return menu;
  };
  const menu = tell({ season, range }, false);
  const shown = menu && playerEpisodeSeasons().find((entry) => entry.id === menu.season);
  if (!shown || shown.current || shown.show._relatedSeasonArtworkReady) return;
  warmRelatedSeasonShow(shown.show).then(() => {
    if (shown.show._relatedSeasonArtworkReady) tell({ season: menu.season, range: menu.range }, true);
  }).catch(() => {});
};

window.ZenkaiPlayEpisode = function (episodeKey, season, index, number) {
  if (_nativePlayContext?.key !== episodeKey || playPlayerEpisode({ season, index, number }) === false) {
    window.ZenkaiNative?.episodeInfo?.(JSON.stringify({ episodeKey, nothing: true }));
  }
};

// The picture of the page the viewer comes from.
function nativeArt(ctx) {
  const picture = getWatchBackdropArtwork(ctx.show, state.activeEpisode?.season) || "";
  return picture ? new URL(imageDeliveryUrl(picture, 1280, 80), location.origin).href : "";
}

function nativeSkipTimes(ctx) {
  const known = episodeSkipSegmentsPayload(ctx.show, ctx.entry);
  const pair = (segment) => segment ? [segment.start, segment.end] : undefined;
  return { intro: pair(known.intro), outro: pair(known.outro) };
}

function nativeNextEpisode(show) {
  const target = getEpisodeNavigationTargets().next;
  if (!target) return null;
  if (target.relatedShowId) return { title: "" };
  const season = getDetailSeasons(show)[target.seasonIndex];
  const episode = season?.episodes?.[target.episodeIndex];
  if (!episode || episode.locked) return null;
  const selection = { ...target, season, episode };
  return { selection, title: currentEpisodeLabel(selection) };
}

window.ZenkaiPlayNext = function () {
  if (!playAdjacentEpisode("next")) window.ZenkaiNative?.episodeInfo?.(JSON.stringify({ episodeKey: _nativePlayContext?.key || "", nothing: true }));
};

// The server on screen stopped or never started: the same search the web player does.
window.ZenkaiReplaceSource = async function (episodeKey, posMs) {
  const ctx = _nativePlayContext;
  const give = () => window.ZenkaiNative?.episodeInfo?.(JSON.stringify({ episodeKey, nothing: true }));
  if (!ctx?.entry || ctx.key !== episodeKey) return give();
  for (const url of [ctx.url, sourceDirectUrl(ctx.source || {})]) if (url) _nativeTrouble.broken.add(url);
  _nativeTrouble.resumeMs = Math.max(0, Number(posMs) || 0);
  if (ctx.source) {
    // As when it fails in the web player: what proved it a moment ago no longer counts.
    (ctx.entry._failedSourceIds ||= new Set()).add(ctx.source.id);
    playbackSourceHealthCache.delete(playbackSourceHealthKey(ctx.source));
    recordPlaybackFamilyHealth(ctx.source, false);
    for (const source of [ctx.source, ...(ctx.entry.sourceOptions || [])]) if (source.id === ctx.source.id) source.verifiedAt = 0;
    viewerServers.delete(playbackSelectionKey());
  }
  const isCurrent = () => _nativePlayContext === ctx; // the catalog may renew the show meanwhile
  const search = () => findRuntimePlaybackFallback(ctx.show, ctx.entry, ctx.source, { excludedMedia: _nativeTrouble.broken, isCurrent });
  let found = await search();
  if (!found && isCurrent()) {
    // The app notices within half a second, sooner than the other servers have answered.
    await wait(1500);
    found = isCurrent() ? await search() : null;
  }
  if (!found || !isCurrent()) return give();
  selectEpisodePlaybackSource(ctx.entry, found.id);
  await playActiveShow({ allowSourceLookup: false, restart: true, excludedMedia: _nativeTrouble.broken });
};

window.ZenkaiTrackProgress = function (episodeKey, posMs, durMs, completed) {
  try {
    const left = (Number(durMs) || 0) - (Number(posMs) || 0);
    if (_nativePlayContext?.key === episodeKey && !_nativePlayContext.warmed && left > 0 && left < 90000
      && state.uiPreferences.autoplayNext !== false && window.ZenkaiNative?.playEpisode) {
      // The next one is made ready before this one ends.
      _nativePlayContext.warmed = true;
      const { show } = _nativePlayContext;
      const next = nativeNextEpisode(show)?.selection;
      if (next) void warmEpisodePlaybackIntent(show, next.episode, selectedSeasonIdentity(show, next, next.seasonIndex).seasonNumber, { timeoutMs: 8000 });
    }
    const posSec = Math.floor((Number(posMs) || 0) / 1000);
    const durSec = Math.floor((Number(durMs) || 0) / 1000);
    const ctx = _nativePlayContext;
    if (ctx && ctx.key === episodeKey && ctx.show) {
      recordWatchProgress({
        show: ctx.show, season: ctx.season, episode: ctx.episode,
        positionSec: posSec, durationSec: durSec,
        episodeTitle: ctx.episodeTitle, thumb: ctx.thumb, completed: Boolean(completed)
      });
      return;
    }
    // Fallback: reconstruct the show from the key (animeId:sN:eM).
    const parts = /^(.+):s(\d+):e(\d+(?:\.\d+)?)$/.exec(String(episodeKey || ""));
    if (!parts) return;
    const animeId = parts[1];
    const show = state.shows.find((s) => getAnimeTrackId(s) === animeId);
    if (!show) return;
    recordWatchProgress({
      show, season: Number(parts[2]), episode: Number(parts[3]),
      positionSec: posSec, durationSec: durSec, completed: Boolean(completed)
    });
  } catch (error) {
    console.warn("ZenkaiTrackProgress failed:", error);
  }
};

window.ZenkaiRefreshHome = function () {
  if (_nativePlayContext?.open) {
    // Back from the app's player: the page behind was still saying that the video is coming.
    _nativePlayContext.open = false;
    if (!document.querySelector("#videoFrame .is-error")) {
      Promise.resolve(exitPlayerToSources()).then(() => focusElement(document.querySelector("#fakePlay"))).catch(() => {});
    }
  }
  try { renderContinueWatching(); } catch (error) { /* ignore */ }
};

function isActiveEpisode(seasonIndex, episodeIndex) {
  return state.activeEpisode?.seasonIndex === seasonIndex && state.activeEpisode?.episodeIndex === episodeIndex;
}

async function selectEpisode(season, episode, seasonIndex, episodeIndex) {
  if (!episode) return;
  state.activeSeasonIndex = seasonIndex;
  state.activeDetailTab = "episodes";
  state.activeEpisode = { season, episode, seasonIndex, episodeIndex };
  state.activeEpisodeUrl = getEpisodeUrl(episode);
  state.playIntent = true;                 // explicit: the user picked this episode
  const frame = document.querySelector("#videoFrame");
  const show = state.activeShow;
  if (frame && show) {
    stopActivePlayback();
    setPlayerCinemaOpen(false);
    const background = getWatchBackdropArtwork(show, season);
    frame.style.setProperty("--watch-bg", background ? `url("${background}")` : "none");
    Promise.resolve(playActiveShow()).catch(() => {});
    // Keep the episode list up rather than swapping it for the source picker -
    // see selectEpisodeByPosition. Regular shows pick a server in the player's
    // own menu.
    renderEpisodeList(show);
    return;
  }
  renderEpisodeList(state.activeShow);
  refreshFocusables();
}

function getPlayableUrl(show) {
  if (!show) return "";
  if (state.activeEpisode) return getEpisodeUrl(state.activeEpisode.episode);
  return state.activeEpisodeUrl || show.videoUrl || getEpisodeUrl(show.seasons?.[0]?.episodes?.[0]) || getEpisodeUrl(show.episodes?.[0]) || "";
}

// @part js/franchises.js

// ── TioAnime source integration ───────────────────────────────────────────────

const _tioAnimeSlugCache = new Map(); // anilistId/showKey → slug
const _tioAnimeSlugInflight = new Map();
const _tioAnimeMissCache = new Set();
const _tioAnimeEpisodeSourceCache = new Map();
const _tioAnimeEpisodeSourceInflight = new Map();
let _tioAnimeSlugCatalogPromise = null;
let _tioAnimeSlugTitleMap = null;
let _tioAnimeWarmStarted = false;
const TIOANIME_SEARCH_TIMEOUT_MS = 4200;
const TIOANIME_SOURCE_TIMEOUT_MS = 6500;

// @part js/providers.js

// @part js/seasons.js

// @part js/playback.js

// @part js/playback-start.js

// What the short notices say in Spanish; the ones with a name inside come after.
const TOASTS_ES = {
  "Source added": "Fuente a\u00f1adida", "Player setting saved": "Ajuste del reproductor guardado", "Player controls style saved": "Estilo de controles guardado",
  "Spanish audio preferred": "Se preferir\u00e1 el audio en espa\u00f1ol", "Sub Espanol preferred": "Se preferir\u00e1n los subt\u00edtulos en espa\u00f1ol",
  "Adult catalog refreshed": "Cat\u00e1logo para adultos actualizado", "Adult catalog refresh is temporarily unavailable": "Ahora no se puede actualizar el cat\u00e1logo para adultos",
  "Press F11 or Esc to exit fullscreen.": "Pulsa F11 o Esc para salir de pantalla completa.",
  "Fullscreen could not be closed.": "No se pudo cerrar la pantalla completa.", "Fullscreen blocked by this browser.": "Este navegador bloque\u00f3 la pantalla completa.",
  "Fullscreen is not supported by this browser.": "Este navegador no admite pantalla completa.", "No playable video source found.": "No hay ning\u00fan video disponible.",
  "Opening native player\u2026": "Abriendo el reproductor\u2026", "HLS is not supported.": "Este navegador no admite este video.", "No copyable link found.": "No hay ning\u00fan enlace para copiar.",
  "Copy failed.": "No se pudo copiar.", "Opening download/host website...": "Abriendo la p\u00e1gina de descarga\u2026", "Download URL not found.": "No hay enlace de descarga.",
  "Download action failed.": "No se pudo descargar.", "Rewind 10s": "Retroceder 10 s", "Forward 10s": "Avanzar 10 s", "Tap play again if the browser blocked autoplay.": "Toca reproducir otra vez si el navegador lo bloque\u00f3.",
  "Stop casting to change the server.": "Deja de transmitir para cambiar de servidor.", "Press play to start this episode.": "Pulsa reproducir para empezar este episodio.",
  "That server stopped responding. Back to the previous one.": "Ese servidor dej\u00f3 de responder. Volvemos al anterior.",
  "That server did not respond. Trying the others.": "Ese servidor no respondi\u00f3. Probamos los dem\u00e1s.", "That server is no longer available. Trying the others.": "Ese servidor ya no est\u00e1 disponible. Probamos los dem\u00e1s.",
  "Link copied to clipboard!": "Enlace copiado", "Anime link copied \u2014 paste it to share": "Enlace copiado: p\u00e9galo donde quieras compartirlo", "Couldn't copy the link": "No se pudo copiar el enlace",
  "Latino audio selected": "Audio latino elegido", "Sub Espanol selected": "Subt\u00edtulos en espa\u00f1ol elegidos", "No titles are available yet.": "A\u00fan no hay t\u00edtulos disponibles.", "Muted": "Sin sonido", "Unmuted": "Con sonido"
};
const TOAST_PARTS_ES = [[/^Added /, "A\u00f1adido: "], [/^Volume /, "Volumen "], [/^Quality: /, "Calidad: "], [/^Speed x/, "Velocidad x"], [/^Subtitles: off$/, "Subt\u00edtulos: no"],
  [/^Subtitles: /, "Subt\u00edtulos: "], [/^Playback failed\. Trying server: /, "Fall\u00f3 la reproducci\u00f3n. Probamos el servidor "], [/ is online \u2713$/, " funciona"], [/ is offline$/, " no responde"]];

// A short notice at the foot of the screen, or under the top bar while something plays.
// With an action it stays longer, shows how long is left, and waits under the pointer.
function showToast(message, duration = 3000, action = null) {
  const text = state.appLanguage === "es"
    ? TOASTS_ES[message] || TOAST_PARTS_ES.reduce((words, [from, to]) => words.replace(from, to), String(message)) : String(message);
  document.querySelector(".custom-toast")?.remove();
  const toast = document.createElement("div");
  toast.className = "custom-toast";
  toast.setAttribute("role", "status");
  if (action?.picture) {
    const picture = document.createElement("img");
    picture.className = "toast-picture";
    picture.alt = "";
    picture.referrerPolicy = "no-referrer";
    picture.onerror = () => picture.remove();
    picture.src = action.picture;
    toast.append(picture);
  }
  const words = document.createElement("span");
  words.className = "toast-words";
  if (action?.kicker) {
    const kicker = document.createElement("small");
    kicker.textContent = action.kicker;
    words.append(kicker);
  }
  words.append(text);
  toast.append(words);
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toast-action focusable";
    button.innerHTML = action.icon ?? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
    button.append(action.label);
    button.addEventListener("click", () => { toast.remove(); action.run(); });
    toast.append(button);
    toast.classList.add("has-action");
    toast.style.setProperty("--toast-time", `${duration}ms`);
  }
  document.body.appendChild(toast);
  let left = duration;
  let since = Date.now();
  let timer = 0;
  const leave = () => {
    toast.classList.add("fade-out");
    window.setTimeout(() => toast.remove(), 300);
  };
  const wait = () => { since = Date.now(); timer = window.setTimeout(leave, left); };
  if (action) {
    toast.addEventListener("pointerenter", () => { window.clearTimeout(timer); left = Math.max(1200, left - (Date.now() - since)); toast.classList.add("is-held"); });
    toast.addEventListener("pointerleave", () => { toast.classList.remove("is-held"); wait(); });
    if (typeof refreshFocusables === "function") refreshFocusables();
    // The control that was used may have left with what it removed. News nobody asked
    // for never takes the focus.
    const active = document.activeElement;
    if (action.quiet) { /* stays where it is */ }
    else if (!active || active === document.body || !active.getClientRects().length) toast.querySelector("button").focus({ preventScroll: true });
  }
  wait();
}

async function castActiveEpisode() {
  const show = state.activeShow;
  const frame = document.querySelector("#videoFrame");
  const activeEpisode = state.activeEpisode?.episode;
  if (!show || !frame) return;

  const selectedSource = getSelectedEpisodeSource(activeEpisode);
  let url = selectedSource?.type === "direct" ? selectedSource.videoUrl : getPlayableUrl(show);
  const selectedIframeUrl = selectedSource?.type === "iframe" ? selectedSource.externalUrl : "";
  if (selectedIframeUrl || isExternalIframeEpisode(activeEpisode)) {
    renderEmbeddedAniPubPlayer(show, selectedIframeUrl || activeEpisode.externalUrl);
    window.setTimeout(() => prepareIframeCast(frame), 180);
    return;
  }

  if (!url && activeEpisode?.streamResolver) {
    frame.innerHTML = `
      <div class="episode-video-empty is-loading">
        <div class="play-symbol" aria-hidden="true"></div>
        <strong>${pageWord("Preparing Cast...")}</strong>
        <p>${pageWord("Checking this episode for a direct full-quality stream.")}</p>
      </div>
    `;
    url = await resolveEpisodeStream(activeEpisode);
  }

  if (!url && isExternalIframeEpisode(activeEpisode)) {
    renderEmbeddedAniPubPlayer(show, activeEpisode.externalUrl);
    window.setTimeout(() => prepareIframeCast(frame), 180);
    return;
  }

  if (!url && selectedSource?.type === "iframe" && selectedSource.externalUrl) {
    renderEmbeddedAniPubPlayer(show, selectedSource.externalUrl);
    window.setTimeout(() => prepareIframeCast(frame), 180);
    return;
  }

  if (!url || isEmbedUrl(url)) {
    renderCastMessage("No Cast Stream", "Cast needs a direct .mp4 or .m3u8 URL. This episode does not have one connected yet.");
    return;
  }

  let video = document.querySelector("#animePlayer");
  if (!video || video.getAttribute("src") !== url) {
    renderDirectVideoPlayer(frame, url, activeEpisode);
    video = document.querySelector("#animePlayer");
  }

  try {
    if (video.remote?.prompt) {
      await video.remote.prompt();
      renderCastToast("Choose your TV from the browser Cast picker.");
      return;
    }
    if (video.webkitShowPlaybackTargetPicker) {
      video.webkitShowPlaybackTargetPicker();
      renderCastToast("Choose your TV from the AirPlay picker.");
      return;
    }
    renderCastMessage("Cast Not Available", "Your current browser does not expose a Cast picker for this player. Try Chrome on PC/Android or Safari AirPlay on iPhone.");
  } catch (error) {
    renderCastMessage("Cast Cancelled", "The Cast picker closed or no TV was selected. The episode is still ready in the main player.");
  }
}

function renderCastMessage(title, message) {
  const frame = document.querySelector("#videoFrame");
  if (!frame) return;
  const poster = state.activeShow?.image || state.activeShow?.banner || "";
  frame.innerHTML = `
    <div class="episode-video-empty cast-message">
      ${poster ? `<img referrerpolicy="no-referrer" class="cast-mini-poster" src="${escapeHtml(poster)}" alt="">` : `<div class="play-symbol" aria-hidden="true"></div>`}
      <strong>${pageWord(title)}</strong>
      <p>${pageWord(message)}</p>
      <button class="external-play-button focusable" type="button" data-cast-play>${pageWord("Play Here")}</button>
    </div>
  `;
  frame.querySelector("[data-cast-play]")?.addEventListener("click", () => playActiveShow());
  refreshFocusables();
}

function renderCastToast(message) {
  const frame = document.querySelector("#videoFrame");
  if (!frame || frame.querySelector(".cast-toast")) return;
  const toast = document.createElement("div");
  toast.className = "cast-toast";
  toast.textContent = pageWord(message);
  frame.appendChild(toast);
  window.setTimeout(() => toast.remove(), 3600);
}

function isAndroidTV() {
  const agent = navigator.userAgent || "";
  const bridge = window.ZenkaiNative;
  if (bridge && typeof bridge.isTv === "function") {
    try { return Boolean(bridge.isTv()); } catch { /* fall through */ }
  }
  // Older phone APKs do not expose isTv(). Their WebView UA includes Mobile;
  // reject it before the large-screen fallback so high-resolution phones and
  // tablets are never mistaken for a television.
  if (/Mobile/i.test(agent)) return false;
  return /Android/i.test(agent)
    && (/TV|AFT|BRAVIA|SHIELD|MiBOX|Leanback/i.test(agent) || Math.max(screen.width, screen.height) >= 1280);
}

function openExternalPlaybackUrl(externalUrl, errorPanel) {
  console.info("Embedding external playback inside ZenkaiTV instead of opening a new window.", externalUrl);
  renderEmbeddedAniPubPlayer(state.activeShow || { title: "AniPub" }, externalUrl);
}

function showExternalOpenFailure(errorPanel) {
  if (!errorPanel) return;
  errorPanel.hidden = false;
  refreshFocusables();
}

async function copyExternalUrl(externalUrl) {
  if (!externalUrl) return;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(externalUrl);
      showToast("Link copied to clipboard!");
      return;
    } catch (err) {
      console.warn("navigator.clipboard.writeText failed, trying fallback...", err);
    }
  }

  // Fallback using document.execCommand
  try {
    const textarea = document.createElement("textarea");
    textarea.value = externalUrl;
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "0";
    textarea.style.width = "2em";
    textarea.style.height = "2em";
    textarea.style.padding = "0";
    textarea.style.border = "none";
    textarea.style.outline = "none";
    textarea.style.boxShadow = "none";
    textarea.style.background = "transparent";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const successful = document.execCommand("copy");
    document.body.removeChild(textarea);
    if (successful) {
      showToast("Link copied to clipboard!");
      return;
    }
  } catch (err) {
    console.warn("document.execCommand copy failed:", err);
  }

  // Final fallback
  try {
    window.prompt("Copy this link", externalUrl);
  } catch (err) {
    showToast("Copy failed. Link: " + externalUrl);
  }
}

// Open-show handling is DELEGATED from the document once, instead of attaching
// three listeners to every [data-open-show] element on every render(). The old
// per-element wiring re-walked the whole catalog/addon DOM each render (and
// leaked a fresh pointerenter/focus closure per card per render) — at prod scale
// that ran for seconds during the post-navigation enrichment render-burst, which
// is what froze the Schedule/Favorites switch. Delegation is O(1) per render.
let _openButtonsDelegated = false;
function wireOpenButtons() {
  if (_openButtonsDelegated) return;
  _openButtonsDelegated = true;
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    episodeList?.addEventListener(type, () => {
      episodeListMovedFor = selectedEpisodeRowKey();
      state.pendingLatestEpisodeReveal = null;
      _latestEpisodeRowsObserver?.disconnect();
    }, { passive: true });
  }
  const buttonFrom = (event) => (event.target && event.target.closest)
    ? event.target.closest("[data-open-show]")
    : null;
  // Catalogue navigation warms only the title the viewer actually opens.
  document.addEventListener("click", (e) => {
    const button = buttonFrom(e);
    if (!button) return;
    // The card is an <a href="/anime/<slug>">. Modified clicks (Ctrl/Cmd/Shift)
    // and middle-click let the browser open that link in a NEW TAB natively —
    // don't hijack those. Plain left-click = in-app navigation.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
    e.preventDefault();
    openShow(button.dataset.openShow, {
      seasonNumber: button.dataset.openSeason,
      episodeNumber: button.dataset.openEpisode,
      providerAnimeSlug: button.dataset.openProviderSlug,
      providerEpisodeId: button.dataset.openProviderEpisode,
      revealLatestEpisode: Boolean(button.closest("#latestGrid")),
      playIntent: false
    });
  });
}

function openCarouselShow(playIntent = true) {
  const current = _carouselPaintedShow;
  if (!current) return;
  const target = getCardTarget(current);
  openShow(current.id, {
    seasonNumber: carouselOpen.dataset.openSeason || target.seasonNumber,
    episodeNumber: carouselOpen.dataset.openEpisode || target.episodeNumber,
    // Carousel "Play" is an explicit play action — allow the source picker to open.
    playIntent,
    showRef: current._adultCatalogShow || current
  });
}

function getFocusableItems() {
  // Trap remote focus inside the active overlay (authOverlay or watchOverlay)
  // so D-pad cannot wander onto the elements behind them.
  const authOverlay = document.getElementById("authOverlay");
  const root = (authOverlay && !authOverlay.hidden) ? authOverlay :
               ((overlay && !overlay.hidden) ? overlay : document);
  return [...root.querySelectorAll(".focusable:not([disabled])")]
    .filter((el) => !el.closest("[hidden]") && !el.closest(".is-hidden"));
}

function refreshFocusables() {
  // Only elements that actually carry the TV focus ring need clearing (usually
  // 0–1). The old form called getFocusableItems(), which does a `.closest()`
  // tree-walk for EVERY ".focusable" in the document (~30ms on a large catalog/
  // addon DOM) and ran on every render() — a big contributor to the route-switch
  // freeze. This is behaviour-equivalent and effectively O(1).
  document.querySelectorAll(".is-tv-focused").forEach((element) => element.classList.remove("is-tv-focused"));
}

function setTvFocus(element) {
  refreshFocusables();
  if (lastInputWasPointer) return;
  element?.classList.add("is-tv-focused");
}

// Focus an element for D-pad/remote use: move real focus, paint the TV ring, and
// scroll it into view (centered so rails/lists track the selection nicely).
function focusElement(element) {
  if (!element) return;
  if (typeof onTv === "function" && onTv()) { focusOnTv(element); return; }
  try { element.focus({ preventScroll: true }); } catch (_) { element.focus(); }
  setTvFocus(element);
  const lockHorizontal = Boolean(element.closest?.(".adult-gallery-panel, .side-source-picker, .watch-side"));
  element.scrollIntoView({ block: "nearest", inline: lockHorizontal ? "nearest" : "center", behavior: "smooth" });
  if (lockHorizontal) {
    requestAnimationFrame(() => {
      document.documentElement.scrollLeft = 0;
      document.body.scrollLeft = 0;
    });
  }
}

// 1-D overlap of two boxes on an axis ("x" or "y"); >0 means they line up there.
function axisOverlap(a, b, axis) {
  const aStart = axis === "x" ? a.left : a.top;
  const aEnd = axis === "x" ? a.right : a.bottom;
  const bStart = axis === "x" ? b.left : b.top;
  const bEnd = axis === "x" ? b.right : b.bottom;
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

// Directional spatial navigation. Among focusables strictly in `direction`, prefer
// the one that lines up on the cross-axis (directly beside/above/below) and is
// closest along the travel axis — so grids/lists/sidebars move predictably.
function moveFocus(direction) {
  if (typeof onTv === "function" && onTv()) { moveTvFocus(direction); return; }
  const items = getFocusableItems();
  if (!items.length) return;
  const active = document.activeElement;
  const current = items.indexOf(active);

  // Nothing focused yet → start on the first sensible on-screen control.
  if (current < 0) {
    focusElement(initialFocusTarget(items));
    return;
  }

  const r = items[current].getBoundingClientRect();
  const horizontal = direction === "left" || direction === "right";
  const crossAxis = horizontal ? "y" : "x";

  // The top bar floats over the page, so geometry alone would mix its links with
  // whatever is scrolled beneath it. Move along the bar sideways, leave it with
  // Down, and reach it with Up only once nothing else is left above.
  const inBar = (el) => Boolean(el.closest?.(".topbar, .fs-toggle, .random-toggle"));
  const fromBar = inBar(items[current]);
  const barOnTop = typeof window.matchMedia === "function" && window.matchMedia("(min-width: 761px)").matches;
  let candidates = items;
  if (barOnTop && fromBar) candidates = items.filter((el) => inBar(el) === horizontal);
  else if (barOnTop) candidates = items.filter((el) => !inBar(el));

  let best = null;
  let bestScore = Infinity;
  for (const el of candidates) {
    if (el === items[current]) continue;
    const b = el.getBoundingClientRect();
    if (!b.width && !b.height) continue;

    // "along" = distance travelled in the requested direction (must be positive).
    let along;
    if (direction === "right")      along = b.left - r.right;
    else if (direction === "left")  along = r.left - b.right;
    else if (direction === "down")  along = b.top - r.bottom;
    else                            along = r.top - b.bottom;
    // Allow slightly-overlapping neighbours (e.g. cards in the same rail) through.
    const center = horizontal
      ? (b.left + b.right) / 2 - (r.left + r.right) / 2
      : (b.top + b.bottom) / 2 - (r.top + r.bottom) / 2;
    const movingForward = direction === "right" || direction === "down";
    if (along < -2 && (movingForward ? center <= 4 : center >= -4)) continue;

    const overlap = axisOverlap(r, b, crossAxis);
    const crossDist = horizontal
      ? Math.abs((b.top + b.bottom) / 2 - (r.top + r.bottom) / 2)
      : Math.abs((b.left + b.right) / 2 - (r.left + r.right) / 2);

    // Aligned candidates (cross-axis overlap) win big; otherwise penalise the
    // off-axis drift heavily so focus never leaps diagonally across the screen.
    const travel = Math.max(0, along);
    const score = travel + (overlap > 0 ? crossDist * 0.15 : crossDist * 6 + 800);
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (!best && barOnTop && !fromBar && direction === "up") {
    best = items.find((el) => inBar(el) && el.classList.contains("is-active")) || items.find(inBar);
  }

  if (best) focusElement(best);
}

// First control to focus when entering a view with the remote: prefer the active
// content area (a card/play button in the visible section) over the sidebar/brand.
function initialFocusTarget(items) {
  const inActiveSection = items.find((el) => {
    const sec = el.closest("section, .watch-panel, .source-picker");
    if (!sec) return false;
    if (sec.classList.contains("is-hidden") || sec.hidden) return false;
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.top < window.innerHeight && !el.closest(".main-nav, .topbar");
  });
  return inActiveSection || items.find((el) => !el.closest(".main-nav, .brand, .topbar")) || items[0];
}

// What the parts of this file need doing once, when everything is in place.
window.addEventListener("resize", () => { if (overlay && !overlay.hidden) placeArtwork(); });
// The words take more or less room once the synopsis arrives or is opened.
if (typeof ResizeObserver === "function" && overlay?.querySelector?.(".watch-stage")) {
  new ResizeObserver(() => { if (!overlay.hidden) placeArtwork(); }).observe(overlay.querySelector(".watch-stage"));
}

document.addEventListener("error", (event) => {
  const img = event.target;
  handleArtworkImageError(img);
  if (!(img instanceof HTMLImageElement)) return;
  if (img.classList.contains("continue-img")) continueImageFailed(img);
  else if (img.classList.contains("watch-poster") && !img.dataset.failed) { img.dataset.failed = "1"; handleWatchPosterError(img); }
}, true);

document.addEventListener("load", (event) => {
  const img = event.target;
  if (img instanceof HTMLImageElement && (img.classList.contains("thumb-poster") || img.classList.contains("ep-thumb-img") || img.classList.contains("release-poster-img"))) {
    markArtworkReady(img);
  } else if (img instanceof HTMLImageElement && img.classList.contains("continue-img")) fitArtworkToFrame(img);
}, true);


// Cast lives in the PLAYER IFRAME (player/player.js), because that is where the
// Cast SDK is initialised and where the video element is. DevTools evaluates
// against the top frame by default, so window.__ZENKAI_CAST_DEBUG__ read as
// undefined there and looked like the build had not loaded at all. This bridge
// delegates to the frame so the console works without switching context, and
// says plainly when the player simply is not open yet.
window.__ZENKAI_CAST_DEBUG__ = {
  frame: "top (bridge)",
  get playerWindow() {
    const frame = document.getElementById("animePlayerFrame");
    try { return frame?.contentWindow || null; } catch (error) { return null; }
  },
  get inner() {
    try { return this.playerWindow?.__ZENKAI_CAST_DEBUG__ || null; } catch (error) { return null; }
  },
  get available() { return Boolean(this.inner); },
  snapshot() {
    const inner = this.inner;
    if (!inner) {
      return {
        error: "player frame not available",
        hint: "open an episode so the player iframe exists, then run this again",
        playerFramePresent: Boolean(document.getElementById("animePlayerFrame")),
        topFrame: window.location.href
      };
    }
    return { ...inner.snapshot(), readVia: "top-frame bridge" };
  }
};

console.log("[Cast] debug bridge installed", window.location.href);

document.addEventListener("focusin", (event) => {
  if (event.target.classList?.contains("focusable")) {
    if (lastInputWasPointer) {
      event.target.classList.remove("is-tv-focused");
      return;
    }
    setTvFocus(event.target);
  }
});

document.addEventListener("pointerdown", () => {
  if (!lastInputWasPointer) {
    lastInputWasPointer = true;
    refreshFocusables();
  }
});

document.addEventListener("pointermove", () => {
  if (!lastInputWasPointer) {
    lastInputWasPointer = true;
    refreshFocusables();
  }
});

let navTurn = 0;
document.querySelectorAll("[data-route]").forEach((element) => {
  // <body> now carries a data-route attribute (set by the path-based router), so
  // it must NOT get this nav handler — otherwise EVERY click bubbles to body and
  // re-runs setRoute()/render(), which wipes open modals (e.g. the 18+ gate) and
  // wastes a full re-render on every interaction. Only real nav controls qualify.
  if (element === document.body || element === document.documentElement) return;
  element.addEventListener("click", (event) => {
    event.preventDefault();
    const go = () => setRoute(element.dataset.route);
    if (!element.classList.contains("nav-link") || document.hidden) { go(); return; }
    // The tab answers in the next frame; the page, which takes longer, comes right after.
    const turn = ++navTurn;
    document.querySelectorAll(".nav-link.is-going").forEach((link) => link.classList.remove("is-going"));
    element.classList.add("is-going");
    let gone = false;
    const arrive = () => {
      if (gone) return;
      gone = true;
      element.classList.remove("is-going");
      if (turn === navTurn) go();
    };
    requestAnimationFrame(() => setTimeout(arrive, 0));
    // A window that is not being painted has no next frame: the page must come anyway.
    setTimeout(arrive, 150);
  });
});

document.querySelectorAll("[data-filter]").forEach((button) => {
  button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    document.querySelectorAll("[data-filter]").forEach((chip) => chip.classList.toggle("is-selected", chip === button));
    render();
  });
});

// Library and Releases share one transition. Moving the results in the same frame
// keeps the first row in place while the controls unfold.
function toggleFilters(toggle, grid, selector) {
  const panel = document.getElementById(toggle.getAttribute("aria-controls"));
  const open = panel.hidden || panel.classList.contains("is-closing");
  const calm = !motionAllowed();
  const timing = { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" };
  const folded = { opacity: 0, transform: "translateY(-8px)" };
  const unfolded = { opacity: 1, transform: "none" };
  const parts = [...panel.querySelectorAll(selector)].filter(part => !part.hidden);
  const place = () => {
    const before = grid.getBoundingClientRect().top;
    showFilterPanel(toggle, panel, open);
    fitScreens();
    const moved = before - grid.getBoundingClientRect().top;
    if (!calm && Math.abs(moved) > 1) grid.animate([{ transform: `translateY(${moved}px)` }, { transform: "none" }], timing);
  };
  parts.forEach(part => part.getAnimations?.().forEach(animation => animation.cancel()));
  if (open || calm) {
    place();
    if (!calm) parts.forEach((part, index) => part.animate([folded, unfolded], { ...timing, delay: index * 18, fill: "backwards" }));
    return;
  }
  panel.classList.add("is-closing");
  toggle.classList.remove("is-active");
  const leaving = parts.map(part => part.animate([unfolded, folded], { ...timing, duration: 160, fill: "forwards" }));
  Promise.all(leaving.map(animation => animation.finished)).then(() => {
    if (panel.classList.contains("is-closing")) place();
    leaving.forEach(animation => animation.cancel());
  }, () => {});
}

document.getElementById("libraryFilterToggle")?.addEventListener("click", (event) => {
  const panel = document.getElementById("libraryFilters");
  if (!state.search) libraryFiltersWanted = panel.hidden || panel.classList.contains("is-closing");
  toggleFilters(event.currentTarget, libraryGrid, ".library-letter-row, .library-select-wrap, .library-sort-wrap, .library-filter-reset, #libraryResultCount");
});

document.querySelectorAll("[data-library-letter]").forEach((button) => {
  button.addEventListener("click", () => {
    state.libraryLetter = button.dataset.libraryLetter || "all";
    document.querySelectorAll("[data-library-letter]").forEach((letter) => {
      letter.classList.toggle("is-selected", letter === button);
    });
    render();
  });
});

[
  ["#libraryTypeFilter", "libraryType"],
  ["#libraryGenreFilter", "libraryGenre"],
  ["#libraryYearFilter", "libraryYear"],
  ["#libraryStatusFilter", "libraryStatus"],
  ["#librarySortFilter", "librarySort"]
].forEach(([selector, key]) => {
  document.querySelector(selector)?.addEventListener("change", (event) => {
    state[key] = event.target.value || "all";
    render();
  });
});

function resetLibraryFilters() {
  // Clear every library filter back to its default and re-render. Filtering is
  // already live on each control's change, so there is no separate "apply".
  state.libraryLetter = "all";
  state.libraryType = "all";
  state.libraryGenre = "all";
  state.libraryYear = "all";
  state.libraryStatus = "all";
  state.librarySort = "default";
  // Reset the letter row selection back to "#".
  document.querySelectorAll("[data-library-letter]").forEach((letter) => {
    letter.classList.toggle("is-selected", letter.dataset.libraryLetter === "all");
  });
  // Reset every dropdown to its first option.
  ["#libraryTypeFilter", "#libraryGenreFilter", "#libraryYearFilter", "#libraryStatusFilter"].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el) el.value = "all";
  });
  const sortEl = document.querySelector("#librarySortFilter");
  if (sortEl) sortEl.value = "default";
}

document.querySelector("#libraryResetFilters")?.addEventListener("click", () => {
  resetLibraryFilters();
  render();
});

document.querySelector("[data-open-first]")?.addEventListener("click", () => openShow(visibleShows()[0]?.id));
carouselStage.addEventListener("pointerdown", stopCarouselTimer, { passive: true });
// On a touch screen the banner follows the finger and moves on when it is let go.
{
  let from = null;
  let swipedAt = 0;
  const moved = () => [carouselBackdropImage, carouselStage.querySelector(".carousel-info")].filter(Boolean);
  const place = (x, back) => moved().forEach((element, index) => {
    element.style.transition = back ? "transform 260ms cubic-bezier(0.2, 0, 0, 1), opacity 180ms ease" : "opacity 180ms ease";
    element.style.transform = x ? `translate3d(${Math.round(x * (index ? 0.55 : 0.3))}px, 0, 0)` : "";
  });
  const rest = () => {
    place(0, true);
    setTimeout(() => { if (!from) moved().forEach((element) => { element.style.transition = ""; }); }, 280);
  };
  carouselStage.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch" && event.isPrimary) from = { x: event.clientX, y: event.clientY, at: event.timeStamp, dx: 0 };
  }, { passive: true });
  carouselStage.addEventListener("pointermove", (event) => {
    if (!from || !event.isPrimary) return;
    from.dx = event.clientX - from.x;
    if (Math.abs(from.dx) > 6 && Math.abs(from.dx) > Math.abs(event.clientY - from.y)) place(from.dx, false);
  }, { passive: true });
  const end = (event) => {
    if (!from || !event.isPrimary) return;
    const { dx, at } = from;
    const level = Math.abs(dx) > Math.abs(event.clientY - from.y) * 1.2;
    from = null;
    rest();
    if (event.type !== "pointercancel" && level && Math.abs(dx) > 10) swipedAt = Date.now();
    const quick = Math.abs(dx) > 24 && event.timeStamp - at < 260;
    if (event.type !== "pointercancel" && level && (Math.abs(dx) > 56 || quick) && carouselIndicators?.childElementCount > 1) moveCarousel(dx < 0 ? 1 : -1);
    else restartCarouselTimer();
  };
  carouselStage.addEventListener("pointerup", end, { passive: true });
  carouselStage.addEventListener("pointercancel", end, { passive: true });
  // The end of a swipe is not a press on the title.
  carouselStage.addEventListener("click", (event) => {
    if (Date.now() - swipedAt > 350) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
carouselOpen.addEventListener("click", (event) => {
  event.stopPropagation();
  openCarouselShow();
});
document.querySelector("#carouselDetails")?.addEventListener("click", (event) => {
  event.stopPropagation();
  openCarouselShow(false);
});
carouselStage.addEventListener("click", (event) => {
  if (event.target.closest("button")) return;
  openCarouselShow(false);
});
document.querySelector("#emptyFavoritesBrowse")?.addEventListener("click", () => setRoute("library"));

// The top bar is clear over the hero and solid once content passes under it.
let topbarScrolled = false;
window.addEventListener("scroll", () => {
  const next = window.scrollY > 24;
  if (next === topbarScrolled) return;
  topbarScrolled = next;
  document.body.classList.toggle("is-scrolled", next);
}, { passive: true });
function handleSearchInput(event) {
  state.search = event.target.value.trim();
  if (searchInput && searchInput !== event.target) searchInput.value = state.search;
  if (searchInputLibrary && searchInputLibrary !== event.target) searchInputLibrary.value = state.search;
  if (searchInputTop && searchInputTop !== event.target) searchInputTop.value = state.search;
  if (searchInputAniPub && searchInputAniPub !== event.target) searchInputAniPub.value = state.search;
  // Keep every search box's custom clear (×) button in sync with its value.
  document.querySelectorAll(".search-box").forEach((box) => {
    const i = box.querySelector("input");
    const c = box.querySelector(".search-clear");
    if (i && c) c.hidden = !i.value;
  });
  render();
  // Also search AniList directly so niche titles not in the local catalog still
  // turn up (debounced; folds new matches into the catalog as openable cards).
  if (event.target !== searchInputAniPub) queueLiveSearch(state.search);
  // Only jump to the results tab when there's actually something to search for.
  // Clearing the home search (× button / deleting the text) must NOT bounce the
  // user to an empty Library — they stay on Home.
  const fromTopbar = event.target === searchInput;
  if ((state.route === "home" || (fromTopbar && state.route !== "library")) && state.search) {
    const goAniPub = event.target === searchInputAniPub;
    setRoute(goAniPub ? "anipub" : "library");
    // Typing on the home search switches to Library/AniPub, which hides the home
    // input and would drop focus. Re-focus the now-visible search box and put the
    // caret at the end so the user can keep typing seamlessly.
    const nextInput = goAniPub ? searchInputAniPub : searchInputLibrary;
    // The top bar stays on screen, so its own box simply keeps the focus.
    if (!fromTopbar && nextInput && nextInput !== event.target) {
      nextInput.focus();
      const end = nextInput.value.length;
      try { nextInput.setSelectionRange(end, end); } catch (_) {}
    }
  }
}

searchInput?.addEventListener("input", handleSearchInput);
searchInputTop?.addEventListener("input", handleSearchInput);
searchInputLibrary?.addEventListener("input", handleSearchInput);
searchInputAniPub?.addEventListener("input", handleSearchInput);

// Make the magnifying-glass icon clickable: focus its search box and, if there's
// already a query, run the search (switches to results).
document.querySelectorAll(".search-box").forEach((box) => {
  const icon = box.querySelector("span:last-child");
  const input = box.querySelector("input");
  if (!input) return;

  // The icon span is aria-hidden (decorative). Do NOT give it role/tabindex —
  // the wrapping <label> already activates the input on click.
  // We keep the click shortcut so keyboard-only users can use the label itself.
  if (icon) {
    // Remove any residual focusable attributes that may have been set
    icon.removeAttribute("role");
    icon.removeAttribute("aria-label");
    icon.removeAttribute("tabindex");
    icon.addEventListener("click", (event) => {
      event.preventDefault();
      input.focus();
      if (input.value.trim()) handleSearchInput({ target: input });
    });
  }

  // Cross-browser clear (×) button — Firefox has no ::-webkit-search-cancel-button.
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "search-clear";
  clearBtn.setAttribute("aria-label", "Clear search");
  clearBtn.textContent = "✕";
  clearBtn.hidden = !input.value;
  clearBtn.addEventListener("click", (event) => {
    event.preventDefault();
    input.value = "";
    handleSearchInput({ target: input });
    input.focus();
  });
  input.insertAdjacentElement("afterend", clearBtn);
  const syncClear = () => { clearBtn.hidden = !input.value; };
  input.addEventListener("input", syncClear);
  input.addEventListener("search", syncClear); // Esc / native clear
});

// Nothing found: back to the whole catalog, without the words and the filters.
document.querySelector("#emptyLibrary button")?.addEventListener("click", (event) => {
  if (event.currentTarget.closest("[data-retry]")) return retryAdultLibrary();
  document.querySelector(".library-filter-reset")?.click();
  const input = [searchInput, searchInputLibrary].find((box) => box?.value);
  if (input) { input.value = ""; handleSearchInput({ target: input }); }
  input?.focus();
});

sidebarToggle?.addEventListener("click", toggleSidebar);

document.getElementById("clearContinueBtn")?.addEventListener("click", () => clearContinueWatchingList(false));
document.getElementById("clearContinueBtnAdult")?.addEventListener("click", () => clearContinueWatchingList(true));

closeOverlay.addEventListener("click", handleWatchBack);
document.getElementById("watchDescriptionToggle")?.addEventListener("click", () => {
  watchDescriptionExpanded = !watchDescriptionExpanded;
  updateWatchDescriptionToggle();
  if (!watchDescriptionExpanded) document.querySelector("#watchDescription")?.scrollTo?.(0, 0);
});
favoriteButton.addEventListener("click", toggleFavorite);
document.querySelector("#seenButton")?.addEventListener("click", toggleSeasonSeen);
// The check of a row sits inside the button that plays it, so it is answered first.
episodeList?.addEventListener("click", (event) => {
  const mark = event.target.closest?.("[data-ep-mark]");
  if (!mark) return;
  event.preventDefault();
  event.stopPropagation();
  toggleEpisodeSeen(Number(mark.dataset.epMark));
}, true);
episodeList?.addEventListener("keydown", (event) => {
  const row = event.target.closest?.(".ep-row");
  if (!row || !/^w$/i.test(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  event.stopPropagation();
  const index = Number(row.dataset.episodeIndex);
  toggleEpisodeSeen(index);
  episodeList.querySelector(`.ep-row[data-episode-index="${index}"]`)?.focus({ preventScroll: true });
});
watchVersionToggle?.addEventListener("click", (event) => {
  const button = event.target.closest?.("[data-watch-version]");
  if (!button || button.disabled) return;
  const show = state.activeShow;
  const selected = state.activeEpisode;
  const episode = selected?.episode;
  const next = button.dataset.watchVersion === "spanish" ? "spanish" : "sub";
  if (next === "spanish" && !episodeHasLatinoDub(show, episode)) {
    showToast(`Latino audio is available through episode ${Number(show?.latinoEpisodeCount || 0)}`);
    return;
  }
  saveWatchLanguageChoice(next);
  syncWatchVersionToggle(show || {});
  if (show && episode) {
    const { seasonNumber } = selectedSeasonIdentity(show, selected);
    Promise.resolve(warmEpisodePlaybackIntent(show, episode, seasonNumber, {
      timeoutMs: 6500,
      prefetchSegment: true
    })).catch(() => {});
  }
  showToast(next === "spanish" ? "Latino audio selected" : "Sub Espanol selected");
});
fakePlay.addEventListener("click", () => {
  const ep = state.activeEpisode;
  const frame = document.querySelector("#videoFrame");
  const show = state.activeShow;
  if (frame && show && ep) {
    state.playIntent = true;
    const { seasonNumber, seasonPart } = selectedSeasonIdentity(show, ep);
    const episodeNumber = ep.episode?.episode || ep.episodeIndex + 1 || 1;
    // replace, not navigate: the show already owns one history entry. Pushing
    // one per episode meant Back had to walk through every episode the viewer
    // had clicked before it would leave the show. The URL still updates, so
    // deep links and refresh are unaffected.
    appRouter()?.replace?.(episodePathForShow(show, seasonNumber, episodeNumber, seasonPart), { silent: true });
    state.currentRouteInfo = appRouter()?.parsePath?.(location.pathname) || state.currentRouteInfo;
    updateRouteMeta(state.currentRouteInfo || {}, show, { seasonNumber, episodeNumber });
    // If already in cinema mode, just play
    if (document.body.classList.contains("player-cinema-open")) {
      playActiveShow();
      return;
    }
    stopActivePlayback();
    const background = getWatchBackdropArtwork(show, ep.season);
    frame.style.setProperty("--watch-bg", background ? `url("${background}")` : "none");
    renderPlayerPopupMessage(frame, currentEpisodeLabel(), "");
    Promise.resolve(playActiveShow()).catch(() => {});
    // Keep the episode list up rather than swapping it for the source picker -
    // see selectEpisodeByPosition. Regular shows pick a server in the player's
    // own menu.
    renderEpisodeList(show);
  } else if (show) {
    // No episode selected — select the first one
    const seasons = getDetailSeasons(show);
    const firstEpisode = seasons[0]?.episodes?.[0];
    if (firstEpisode) selectEpisodeByPosition(0, 0);
  }
});
castButton?.addEventListener("click", () => {
  castActiveEpisode();
});

// Build a full-controls, audible embed URL for the trailer modal (unlike the
// muted/chrome-free hero background embed).
function trailerModalEmbedUrl(id, site) {
  const vid = encodeURIComponent(id);
  if (String(site).toLowerCase() === "dailymotion") {
    return `https://www.dailymotion.com/embed/video/${vid}?autoplay=1`;
  }
  return `https://www.youtube-nocookie.com/embed/${vid}?autoplay=1&rel=0&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`;
}

function openTrailerModal(id, site, watchUrl, show = null, details = {}) {
  if (!id) return;
  document.querySelector(".trailer-modal")?.remove();
  const title = details.title || (show ? getShowTitle(show) : "") || (state.activeShow ? getShowTitle(state.activeShow) : t("trailer"));
  const opener = document.activeElement;
  const modal = document.createElement("div");
  modal.className = "trailer-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", `${t("trailer")}: ${title}`);
  modal.innerHTML = `
    <div class="trailer-modal-inner">
      <div class="trailer-modal-head">
        <div><h2>${escapeHtml(title)}</h2>${details.meta ? `<p>${escapeHtml(details.meta)}</p>` : ""}</div>
        <button class="trailer-modal-close focusable" type="button" aria-label="${escapeHtml(t("close"))}"><svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
      </div>
      <div class="trailer-modal-frame">
        <iframe src="${escapeHtml(trailerModalEmbedUrl(id, site))}"
          title="${escapeHtml(t("trailer"))}" frameborder="0" allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          ${legacyIframeFullscreenAttribute()} referrerpolicy="strict-origin-when-cross-origin"></iframe>
        <p class="trailer-modal-blocked" hidden>${escapeHtml(t("trailerBlocked"))}</p>
      </div>
      <div class="trailer-modal-actions">
        ${show ? `<button class="hero-details focusable" type="button" data-trailer-open>${escapeHtml(t("viewAnime"))}</button>` : ""}
        ${watchUrl ? `<a class="trailer-modal-link focusable" href="${escapeHtml(watchUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t("openOriginal"))}</a>` : ""}
      </div>
    </div>
  `;
  const frame = modal.querySelector("iframe");
  const player = {}; // what YouTube says of the video: its state and where it is
  const showBlocked = () => {
    if (typeof VideoPreviews !== "undefined") VideoPreviews.block(id);
    frame.remove();
    modal.querySelector(".trailer-modal-blocked").hidden = false;
  };
  const close = () => {
    modal.remove();
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("message", onPlayer);
    // The shelf may have been redrawn meanwhile: look for the same card again.
    const back = opener?.isConnected ? opener : [...document.querySelectorAll("[data-trailer]")].find((card) => card.dataset.trailer === id);
    back?.focus({ preventScroll: true });
    if (typeof VideoPreviews !== "undefined") VideoPreviews.finish();
  };
  const onKey = (e) => {
    if (e.key === "Escape" || e.key === "Backspace") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (typeof onTv === "function" && onTv() && frame.isConnected && steerTvTrailer(frame, player, e)) return;
    // Keep the remote and Tab inside the dialog while it is open.
    const forward = ["Tab", "ArrowRight", "ArrowDown"].includes(e.key) && !e.shiftKey;
    const back = ["ArrowLeft", "ArrowUp"].includes(e.key) || (e.key === "Tab" && e.shiftKey);
    if (!forward && !back) return;
    const items = [...modal.querySelectorAll(".focusable")];
    const at = items.indexOf(document.activeElement);
    e.preventDefault();
    e.stopPropagation();
    items[(at + (forward ? 1 : -1) + items.length) % items.length]?.focus();
  };
  // The owner of a video can forbid playing it outside YouTube. Say so, and
  // leave the link, instead of showing YouTube's error inside the app.
  const onPlayer = (e) => {
    if (e.origin !== "https://www.youtube-nocookie.com" || e.source !== frame.contentWindow) return;
    try {
      const data = JSON.parse(e.data);
      if (data.event === "onError" && [100, 101, 150].includes(Number(data.info))) showBlocked();
      if (data.info && typeof data.info === "object") Object.assign(player, data.info);
    } catch { /* not a player message */ }
  };
  modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
  modal.querySelector(".trailer-modal-close")?.addEventListener("click", close);
  modal.querySelector("[data-trailer-open]")?.addEventListener("click", () => {
    close();
    const target = getCardTarget(show);
    openShow(show.id, { seasonNumber: target.seasonNumber, episodeNumber: target.episodeNumber, showRef: show });
  });
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("message", onPlayer);
  frame.addEventListener("load", () => {
    frame.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "https://www.youtube-nocookie.com");
  });
  document.body.appendChild(modal);
  if (typeof syncVideoPreviews === "function") syncVideoPreviews();
  if (typeof VideoPreviews !== "undefined" && VideoPreviews.isBlocked(id)) showBlocked();
  modal.querySelector(".trailer-modal-close")?.focus();
}

trailerButton?.addEventListener("click", () => {
  // Adult titles have no trailer — jump to the Gallery tab instead.
  if (trailerButton.dataset.galleryMode === "1") {
    if (!state.activeShow) return;
    // Exit any cinema/fullscreen so the side panel is visible (this also forces
    // the "episodes" tab), THEN switch to the gallery tab and re-render.
    showEpisodeListTab?.();
    state.activeDetailTab = "gallery";
    state.detailTabSwitched = true;
    renderEpisodeList(state.activeShow);
    refreshFocusables();
    return;
  }
  const id = trailerButton.dataset.trailerId;
  const site = trailerButton.dataset.trailerSite || "youtube";
  if (id) {
    openTrailerModal(id, site, trailerButton.dataset.trailerUrl);
    return;
  }
  // Fallback: no embeddable id resolved — open the watch URL externally.
  const url = trailerButton.dataset.trailerUrl;
  if (url) window.open(url, "_blank", "noopener");
});

// Build a shareable deep link to a specific anime, e.g.
// https://zenkaitv.com/anime/naruto.
function buildAnimeShareUrl(show) {
  if (!show) return "https://zenkaitv.com";
  const base = /^https?:\/\/(localhost|127\.|192\.168\.|\[?::1)/i.test(location.origin)
    ? "https://zenkaitv.com"   // never share a localhost link
    : location.origin;
  return `${base}${animePathForShow(show)}`;
}

// Copy text to the clipboard, with a legacy execCommand fallback for browsers
// or insecure contexts where navigator.clipboard is unavailable.
async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) { /* fall through to legacy path */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}

shareButton?.addEventListener("click", async () => {
  const show = state.activeShow;
  if (!show) return;
  const title = getShowTitle(show) || show.title || "ZenkaiTV";
  const url = buildAnimeShareUrl(show);
  // Always copy the link so the user can paste it to a friend. On devices with a
  // native share sheet, offer that too (cancelling it still leaves the copy).
  const copied = await copyTextToClipboard(url);
  if (copied) showToast(playerWords("Anime link copied — paste it to share", "Enlace copiado"));
  try {
    // Only trigger the native share sheet on mobile/touch devices.
    // On desktop Chrome it opens a black native OS dialog for ~1 second, which
    // is jarring — the clipboard copy above is already sufficient on desktop.
    const isMobileDevice = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
    if (navigator.share && isMobileDevice) {
      await navigator.share({ title, text: `Watch ${title} on ZenkaiTV`, url });
    } else if (!copied) {
      showToast(playerWords("Couldn't copy the link", "No se pudo copiar el enlace"));
    }
  } catch (error) {
    if (error?.name !== "AbortError") console.warn("Share failed:", error);
  }
});

// Global fullscreen toggle (top-right, every screen). Reuses the player's
// document-level fullscreen helper; the icon swaps via the body class below.
const fullscreenToggle = document.querySelector("#fullscreenToggle");
fullscreenToggle?.addEventListener("click", () => toggleNativeFullscreen());

const randomToggle = document.querySelector("#randomToggle");
let lastRandomAdultShowId = "";
let adultRandomCatalogLoading = false;

async function openRandomAdultCatalogShow() {
  if (adultRandomCatalogLoading || typeof AdultMode === "undefined" || !AdultMode.isEnabled()) return;
  let candidates = catalogShows();
  if (!candidates.length) {
    adultRandomCatalogLoading = true;
    [randomToggle, randomButton].forEach((button) => button?.setAttribute("aria-busy", "true"));
    try {
      await loadAdultCatalog();
      candidates = catalogShows();
    } catch (error) {
      console.warn("Random title could not load the adult catalog:", error);
      candidates = catalogShows();
    } finally {
      adultRandomCatalogLoading = false;
      [randomToggle, randomButton].forEach((button) => button?.removeAttribute("aria-busy"));
    }
  }

  if (!AdultMode.isEnabled()) return;

  const currentId = adultRandomShowIdentity(state.activeShow || {});
  const show = pickRandomAdultShow(candidates, [currentId, lastRandomAdultShowId]);
  if (!show) {
    showToast(playerWords("No titles are available yet.", "Aún no hay títulos."));
    return;
  }
  lastRandomAdultShowId = adultRandomShowIdentity(show);
  openShow(lastRandomAdultShowId, { showRef: show });
}


// ── Another anime, whichever ─────────────────────────────────────────────
// Only ones that can be watched and have a picture, never the one on screen nor
// one of the last ones that came up.
const randomButton = document.querySelector("#randomButton");
const stageFullscreen = document.querySelector("#stageFullscreen");
const recentRandomShows = [];

async function openRandomShow(event) {
  const pressed = event.currentTarget;
  pressed.classList.remove("is-shuffling");
  void pressed.offsetWidth;
  pressed.classList.add("is-shuffling");
  if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) {
    await openRandomAdultCatalogShow();
  } else {
    const current = adultRandomShowIdentity(state.activeShow || {});
    const pool = catalogShows().filter((show) => (show.banner || show.image || show.poster)
      && (show.episodes?.length || Number(show.episodeCount || show.totalEpisodes) > 0)
      && !/not_yet|not yet|upcoming/i.test(String(show.status || "")));
    const show = pickRandomAdultShow(pool, [current, ...recentRandomShows]);
    if (!show) {
      showToast(playerWords("No titles are available yet.", "Aún no hay títulos disponibles."));
      return;
    }
    recentRandomShows.push(adultRandomShowIdentity(show));
    if (recentRandomShows.length > 30) recentRandomShows.shift();
    openShow(adultRandomShowIdentity(show), { showRef: show });
  }
  if (pressed !== randomButton) return;
  // The words come in again with the new anime, and the button stays at hand.
  const words = document.querySelector(".watch-stage-body");
  if (words) {
    words.style.animation = "none";
    void words.offsetWidth;
    words.style.animation = "";
  }
  randomButton.focus({ preventScroll: true });
}
randomButton?.addEventListener("click", openRandomShow);
randomToggle?.addEventListener("click", openRandomShow);
stageFullscreen?.addEventListener("click", () => toggleNativeFullscreen());

let _lastFullscreenActive = null;
function syncFullscreenToggleState() {
  // Reflects EITHER Fullscreen-API fullscreen (in-app button / player) OR
  // browser-native F11 fullscreen, so the button icon + label stay correct.
  const active = isAnyFullscreen();
  document.body.classList.toggle("is-fullscreen", active);
  if (stageFullscreen) {
    stageFullscreen.dataset.tip = active ? playerWords("Exit fullscreen", "Salir de pantalla completa") : playerWords("Fullscreen", "Pantalla completa");
    stageFullscreen.setAttribute("aria-label", stageFullscreen.dataset.tip);
  }
  if (fullscreenToggle) {
    fullscreenToggle.setAttribute("aria-label", active ? "Exit fullscreen" : "Toggle fullscreen");
    fullscreenToggle.dataset.tip = active ? "Exit fullscreen" : "Fullscreen";
    fullscreenToggle.title = active ? "Exit fullscreen" : "Fullscreen";
    // Only replay the pulse when the state actually flips (avoid spurious
    // pulses from resize events that don't change fullscreen state).
    if (active !== _lastFullscreenActive) {
      fullscreenToggle.classList.remove("fs-pulse");
      requestAnimationFrame(() => fullscreenToggle.classList.add("fs-pulse"));
      window.setTimeout(() => fullscreenToggle.classList.remove("fs-pulse"), 480);
    }
  }
  _lastFullscreenActive = active;
}
["fullscreenchange", "webkitfullscreenchange", "mozfullscreenchange", "MSFullscreenChange"].forEach((evt) =>
  document.addEventListener(evt, syncFullscreenToggleState)
);
// F11 browser fullscreen never fires fullscreenchange. Modern browsers surface
// it through the display-mode media query; resize is the cross-browser fallback.
try {
  const _fsMedia = window.matchMedia("(display-mode: fullscreen)");
  (_fsMedia.addEventListener
    ? _fsMedia.addEventListener.bind(_fsMedia, "change")
    : _fsMedia.addListener.bind(_fsMedia))(syncFullscreenToggleState);
} catch (e) {}
let _fsResizeRaf = 0;
window.addEventListener("resize", () => {
  if (_fsResizeRaf) cancelAnimationFrame(_fsResizeRaf);
  _fsResizeRaf = requestAnimationFrame(syncFullscreenToggleState);
});
// Initial sync in case the app loads while already in F11 fullscreen.
syncFullscreenToggleState();

// Flush the current playback position when the tab is hidden or the app closes,
// so an abrupt exit (TV home button, tab close) still records where you were.
// ── Predictive preloading ──────────────────────────────────────────────────
// js/smart-preload.js owns timing, limits, cancellation and metrics. These are
// only the app-side actions, all built from what a real open/Play already runs.
const smartPreload = typeof SmartPreload === "undefined" ? null : (() => {
  let session = null;
  try { session = window.sessionStorage; } catch { /* storage is optional */ }
  // On a TV always, and only the episode of the title that is open: a remote is slow to get
  // to Play, and finding a server that answers was most of the wait.
  const enabled = SmartPreload.flag({ search: location.search, hostname: location.hostname, storage: session }) || (typeof onTv === "function" && onTv());
  const manager = SmartPreload.create({
    enabled: () => enabled,
    // Playback, or an attempt to start it, owns the connection. The next
    // episode is prepared separately, only once the player has a full buffer.
    busy: () => document.hidden || state.playIntent || Boolean(document.querySelector("#animePlayerFrame, #animePlayer")),
    connection: () => navigator.connection
  });
  SmartPreload.enabled = enabled;
  SmartPreload.report = manager.report;
  // Numbers only, kept in this tab: window.SmartPreload.report() in DevTools.
  window.SmartPreload = SmartPreload;
  return manager;
})();

function smartPreloadEnabled() {
  return Boolean(smartPreload && SmartPreload.enabled);
}

function preloadShowDetails(show, { immediate = false } = {}) {
  if (!smartPreloadEnabled() || !show || (typeof onTv === "function" && onTv())) return;
  const adult = typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show);
  smartPreload.request("detail", {
    key: String(show.id || getShowKey(show)),
    priority: immediate ? 2 : 1,
    run: async ({ signal }) => {
      const poster = getWatchPosterArtwork(show, null);
      const background = getWatchBackdropArtwork(show, null);
      const artwork = [
        poster && preloadArtworkImage(poster, 640, 90, true),
        background && background !== poster && preloadCinematicBackdrop(background, true)
      ];
      prefetchPlayerShell();
      // An adult title's details also resolve every episode's sources. That is
      // far too much server work for a hover, so only its artwork is prepared.
      if (!adult) {
        await hydrateCanonicalAnimeMetadata(show);
        if (signal.aborted) return false;
        await enrichTmdbImages(show, { refresh: false });
        if (signal.aborted) return false;
        await fetchAniListShowExtras(show);
      }
      await Promise.allSettled(artwork);
      return !signal.aborted;
    }
  });
}

function smartPreloadEpisodeKey(show, selection) {
  return playbackSelectionKey(show, selection);
}

// Returns false only when asking again shortly could help: right after a page
// opens, its episodes are listed but locked until the live catalogue supplies
// their sources.
function preloadEpisodeStream(show, selection, priority = 1) {
  const episode = selection?.episode;
  if (!smartPreloadEnabled() || !show) return true;
  if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) return true;
  if (!episode || episode.locked) return false;
  if (episode.unavailable) return true;
  const { seasonNumber } = selectedSeasonIdentity(show, selection, selection.seasonIndex);
  const key = smartPreloadEpisodeKey(show, selection);
  smartPreload.request("stream", {
    key,
    priority,
    run: ({ signal, addBytes }) => Promise.resolve(typeof warmEpisodePlaybackIntent === "function" || window.ZenkaiTitleParts()).then(() => warmEpisodePlaybackIntent(show, episode, seasonNumber, {
      timeoutMs: 6500,
      prefetchSegment: true,
      signal,
      onBytes: addBytes,
      owner: { show, episode, prepared: key }
    })).then((source) => hasFreshVerifiedPlaybackSource(source || {}))
  });
  return true;
}

const SMART_LOCKED_RETRY_MS = 600;
const SMART_LOCKED_RETRIES = 15;

// What this viewer will most plausibly play from a detail page: the episode the
// page selected, else where their own history left off, else the first one.
function likelyEpisodeSelection(show, seasons = []) {
  if (state.activeEpisode?.episode) return state.activeEpisode;
  const seasonIndex = seasons[state.activeSeasonIndex] ? state.activeSeasonIndex : 0;
  const season = seasons[seasonIndex];
  const episodes = season?.episodes || [];
  const { seasonNumber } = selectedSeasonIdentity(show, { season, episode: episodes[0], seasonIndex, episodeIndex: 0 }, seasonIndex);
  let index = 0;
  for (let i = episodes.length - 1; i >= 0; i -= 1) {
    const entry = getEpisodeWatchState(show, seasonNumber, getCanonicalEpisodeNumber(episodes[i], i + 1));
    if (!entry) continue;
    index = entry.watched ? i + 1 : i;
    break;
  }
  const episode = episodes[index];
  return episode ? { season, episode, seasonIndex, episodeIndex: index } : null;
}

let smartOpenTimer = 0;
function scheduleLikelyEpisodePreload(show, openToken) {
  window.clearTimeout(smartOpenTimer);
  if (!smartPreloadEnabled()) return;
  // The live catalogue can replace the show object while the page stays open, so
  // the open token says whether this is still the same page, never the object.
  let retries = SMART_LOCKED_RETRIES;
  const guess = () => {
    if (state.activeOpenToken !== openToken || state.playIntent) return;
    const current = state.activeShow || show;
    if (!preloadEpisodeStream(current, likelyEpisodeSelection(current, getDetailSeasons(current)), 0) && retries-- > 0) {
      smartOpenTimer = window.setTimeout(guess, SMART_LOCKED_RETRY_MS);
    }
  };
  smartOpenTimer = window.setTimeout(guess, typeof onTv === "function" && onTv() ? 250 : SmartPreload.OPEN_DWELL_MS);
}

function wireSmartPreload() {
  if (!smartPreloadEnabled()) return;
  let timer = 0;
  let current = null;
  const cardFrom = (event) => event.target?.closest?.("[data-open-show], [data-continue-key][data-show-id]") || null;
  const showFor = (card) => {
    const id = String(card.dataset.openShow || card.dataset.showId || "");
    return state.shows.find((entry) => String(entry.id) === id) || state.av1Shows?.get?.(id) || null;
  };
  const leave = () => {
    window.clearTimeout(timer);
    current = null;
  };
  const enter = (event) => {
    if (event.pointerType === "touch") return;
    const card = cardFrom(event);
    if (!card) { if (current) leave(); return; }
    if (card === current) return;
    leave();
    current = card;
    timer = window.setTimeout(() => {
      if (current === card && card.isConnected && !state.activeShow) preloadShowDetails(showFor(card));
    }, SmartPreload.CARD_DWELL_MS);
  };
  // Mouse, then keyboard and TV remote (both move real focus).
  document.addEventListener("pointerover", enter, { passive: true });
  document.addEventListener("focusin", enter);
  document.addEventListener("focusout", leave);
  // A finger has no hover. Its press precedes the click by about 100 ms.
  document.addEventListener("pointerdown", (event) => {
    const card = event.pointerType === "touch" && !state.activeShow && cardFrom(event);
    if (card) preloadShowDetails(showFor(card), { immediate: true });
  }, { passive: true });
  // Episode rows. Real movement only: the list scrolls itself to the newest
  // episode and redraws as metadata lands, which slides rows under a resting
  // pointer without anyone choosing them. Tracked by episode, not by element, so
  // a redraw does not lose a choice either.
  let rowTimer = 0;
  let rowKey = "";
  let last = "";
  const leaveRow = () => {
    window.clearTimeout(rowTimer);
    rowKey = "";
  };
  const enterRow = (row) => {
    if (!row || !state.activeShow) { if (rowKey) leaveRow(); return; }
    const seasonIndex = Number(row.dataset.seasonIndex);
    const episodeIndex = Number(row.dataset.episodeIndex);
    const key = `${state.activeOpenToken}:${seasonIndex}:${episodeIndex}`;
    if (key === rowKey) return;
    leaveRow();
    rowKey = key;
    let retries = SMART_LOCKED_RETRIES;
    const prepare = () => {
      const show = state.activeShow;
      if (rowKey !== key || !show || state.playIntent || !key.startsWith(`${state.activeOpenToken}:`)) return;
      const season = getDetailSeasons(show)[seasonIndex];
      const episode = season?.episodes?.[episodeIndex];
      if (!preloadEpisodeStream(show, { season, episode, seasonIndex, episodeIndex }, 1) && retries-- > 0) {
        rowTimer = window.setTimeout(prepare, SMART_LOCKED_RETRY_MS);
      }
    };
    rowTimer = window.setTimeout(prepare, SmartPreload.ROW_DWELL_MS);
  };
  const rowFrom = (event) => event.target?.closest?.("#episodeList [data-season-index][data-episode-index]") || null;
  document.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return;
    const at = `${event.clientX},${event.clientY}`;
    if (at === last) return;
    last = at;
    enterRow(rowFrom(event));
  }, { passive: true });
  document.addEventListener("focusin", (event) => { const row = rowFrom(event); if (row) enterRow(row); });
  fakePlay?.addEventListener("pointerenter", () => {
    const show = state.activeShow;
    if (show && !state.playIntent) preloadEpisodeStream(show, likelyEpisodeSelection(show, getDetailSeasons(show)), 1);
  }, { passive: true });
  document.addEventListener("visibilitychange", () => { if (document.hidden) smartPreload.cancelAll(); });
}
wireSmartPreload();

document.addEventListener("visibilitychange", () => { if (document.hidden && typeof clearMegaPreparation === "function") clearMegaPreparation(); });
document.addEventListener("visibilitychange", scheduleDiscoveryReleaseRefresh);
window.addEventListener("pageshow", scheduleDiscoveryReleaseRefresh);
if (typeof NewEpisodes !== "undefined") NewEpisodes.start();
if (typeof Feedback !== "undefined") Feedback.start();
if (typeof ReleaseNotes !== "undefined") ReleaseNotes.start(!(state.favorites?.size || Object.keys(getWatchMap() || {}).length));
window.addEventListener("pagehide", () => {
  window.clearTimeout(_discoveryReleaseTimer);
  _discoveryReleaseTimer = 0;
});
["pagehide", "visibilitychange"].forEach((evt) =>
  window.addEventListener(evt, () => {
    if (evt === "visibilitychange" && document.visibilityState !== "hidden") return;
    const ctx = _activeProgressPlayer;
    if (ctx?.player) saveWatchProgress(ctx.player, ctx.episode, { force: true });
  })
);

// TV remote: make search boxes read-only by default (Android TV app only) so spatial
// focus can pass over them without popping the on-screen keyboard. OK enters edit
// mode (see keydown); leaving the field re-locks it. Desktop is untouched.
function setupTvTextInputs() {
  if (!window.ZenkaiNative || !isAndroidTV()) return;
  if (typeof lockTvField !== "function") return; // js/tv.js comes with the TV app only
  // The TV WebView runs on a weak GPU (often at 4K). Flag it so the stylesheet can
  // drop expensive backdrop-filter blurs and the continuous backdrop zoom, which
  // can OOM/crash the renderer.
  document.body.classList.add("is-tv");
  document.querySelectorAll(".search-box input").forEach(lockTvField);
  // Pages draw their own fields later on.
  document.addEventListener("focusin", (event) => lockTvField(event.target));
  window.addEventListener("load", () => startTvFocus());
}

// An open dropdown answers its own keys: arrows, letters, Enter and Escape.
function isDropdownOpen(target) {
  const select = target?.closest?.("select");
  if (!select) return false;
  try { return target !== select || select.matches(":open"); } catch { return target !== select; }
}

document.addEventListener("keydown", (event) => {
  lastInputWasPointer = false;
  if (isDropdownOpen(event.target)) return;
  // OK on the remote, and Enter, open it: the arrows only move between controls.
  if (event.key === "Enter" && event.target?.tagName === "SELECT" && typeof event.target.showPicker === "function") {
    event.preventDefault();
    try { event.target.showPicker(); } catch {}
    return;
  }

  // Intercept player shortcuts
  const cinema = document.querySelector(".vidstream-player.is-cinema");
  const player = document.querySelector("#animePlayer")
    || document.querySelector("#animePlayerFrame")?._zenkaiPlayerController;
  if (cinema && player && !cinema.querySelector(".source-picker")) {
    const ae = document.activeElement;
    const editingText = !!ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && ae.type !== "range" && !ae.readOnly;
    const isControlFocused = ae && (ae.classList.contains("focusable") || ae.closest(".vid-controls") || ae.closest(".vid-topbar") || ae.closest(".vid-panel"));
    
    if (!editingText) {
      let handled = false;
      // The player answers its own keys wherever the focus is, in the same way.
      if (player.isApkPlayer && !isControlFocused && !event.ctrlKey && !event.metaKey && !event.altKey
          && /^(?: |Arrow(?:Left|Right|Up|Down)|Home|[0-9jklmscnpte<>,.])$/i.test(event.key)) {
        event.preventDefault();
        postApkPlayerCommand(document.querySelector("#animePlayerFrame"), "key", { key: event.key, shift: event.shiftKey, repeat: event.repeat });
        return;
      }
      if (event.key === " ") {
        if (!isControlFocused || ae.tagName !== "BUTTON") {
          event.preventDefault();
          if (player.paused) player.play().catch(() => {});
          else player.pause();
          handled = true;
        }
      } else if (event.key === "ArrowLeft" && !isControlFocused) {
        event.preventDefault();
        player.currentTime = Math.max(0, player.currentTime - 10);
        showToast(playerWords("Rewind 10s", "Retroceder 10 s"));
        handled = true;
      } else if (event.key === "ArrowRight" && !isControlFocused) {
        event.preventDefault();
        player.currentTime = Math.min(getPlayableDuration(player) || Infinity, player.currentTime + 10);
        showToast(playerWords("Forward 10s", "Adelantar 10 s"));
        handled = true;
      } else if (event.key === "ArrowUp" && !isControlFocused) {
        event.preventDefault();
        player.volume = Math.min(1, player.volume + 0.1);
        player.muted = false;
        showToast(playerWords("Volume", "Volumen") + ` ${Math.round(player.volume * 100)}%`);
        handled = true;
      } else if (event.key === "ArrowDown" && !isControlFocused) {
        event.preventDefault();
        player.volume = Math.max(0, player.volume - 0.1);
        if (player.volume === 0) player.muted = true;
        showToast(playerWords("Volume", "Volumen") + ` ${Math.round(player.volume * 100)}%`);
        handled = true;
      } else if (event.key === "f" || event.key === "F") {
        event.preventDefault();
        toggleNativeFullscreen(cinema.closest("#videoFrame") || cinema);
        handled = true;
      } else if (event.key === "m" || event.key === "M") {
        event.preventDefault();
        player.muted = !player.muted;
        showToast(player.muted ? "Muted" : "Unmuted");
        handled = true;
      }
      
      if (handled) {
        if (typeof _playerIdleKeyHandler === "function") {
          _playerIdleKeyHandler();
        }
        return;
      }
    }
  }

  const keyMap = {
    ArrowRight: "right",
    ArrowLeft: "left",
    ArrowDown: "down",
    ArrowUp: "up"
  };

  // TV: search boxes are read-only so the remote can pass over them without
  // popping the on-screen keyboard. OK enters edit mode (keyboard); the field
  // re-locks on blur (Back closes the keyboard and exits editing).
  const ae = document.activeElement;
  if (ae && ae.matches?.(".search-box input[readonly], [data-tv-locked][readonly]") && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    ae.removeAttribute("readonly");
    ae.focus();
    return;
  }
  // Don't hijack arrows for spatial navigation while actually typing in a field.
  const editingText = !!ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && !ae.readOnly;

  // Hero carousel: when the stage is focused (Android TV D-pad / arrow keys),
  // Left/Right cycle slides instead of moving spatial focus. Up/Down still move
  // focus out of the carousel as usual.
  if ((event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      state.route === "home" && overlay.hidden &&
      document.activeElement === carouselStage) {
    event.preventDefault();
    moveCarousel(event.key === "ArrowRight" ? 1 : -1);
    return;
  }

  if (keyMap[event.key] && !editingText) {
    event.preventDefault();
    moveFocus(keyMap[event.key]);
  }

  if ((event.key === "Enter" || event.key === " ") && document.activeElement === carouselStage) {
    event.preventDefault();
    openCarouselShow();
  }

  // Backspace is the TV/remote "go back" key, but while the user is typing in a
  // text field (e.g. the login email/password) Backspace must delete a
  // character instead of closing the overlay. Escape still always closes.
  if (event.key === "Escape" || (event.key === "Backspace" && !editingText)) {
    const authOverlay = document.getElementById("authOverlay");
    if (authOverlay && !authOverlay.hidden) {
      event.preventDefault();
      authOverlay.hidden = true;
      sessionStorage.setItem("auth-skipped", "true");
      
      // Restore focus to a sensible page control
      const items = getFocusableItems();
      if (items.length) {
        focusElement(initialFocusTarget(items));
      }
      return;
    }
    const openLightbox = document.querySelector(".picture-viewer");
    if (openLightbox) {
      event.preventDefault();
      openLightbox.querySelector('[data-viewer="close"]').click();
      return;
    }
    if (typeof onTv === "function" && onTv() && closeTvLayer()) {
      event.preventDefault();
      return;
    }
    if (!overlay.hidden) {
      event.preventDefault();
      handleWatchBack();
    } else if (state.route === "library" || state.route === "releases") {
      const toggle = document.querySelector('#' + state.route + ' .library-filter-toggle[aria-expanded="true"]:not([hidden])');
      if (toggle) {
        event.preventDefault();
        if (!document.getElementById(toggle.getAttribute("aria-controls")).classList.contains("is-closing")) toggle.click();
        focusElement(toggle);
      }
    }
    if (!event.defaultPrevented && typeof onTv === "function" && onTv() && tvBack()) event.preventDefault();
  }

  const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey ? event.key.toLowerCase() : "";
  if (overlay.hidden && (shortcut === "k" || (event.key === "/" && !editingText))) {
    event.preventDefault();
    // Phones have no search box in the bar; the Library has its own.
    if (!searchInput.offsetWidth) setRoute("library");
    const box = searchInput.offsetWidth ? searchInput : searchInputLibrary;
    box?.focus();
    box?.select();
    return;
  }
  if (overlay.hidden && shortcut === ",") {
    event.preventDefault();
    setRoute("settings");
    return;
  }

  if ((event.key === "f" || event.key === "F") && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const cinema = document.querySelector(".vidstream-player.is-cinema");
    if (cinema && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
      event.preventDefault();
      toggleNativeFullscreen(cinema.closest("#videoFrame") || cinema);
    }
  }
});

if ("scrollRestoration" in history) {
  history.scrollRestoration = "manual";
}

const INSTALL_RECOMMENDATION_DISABLED_KEY = "zenkaitv-install-recommendation-disabled-v1";
let deferredInstallPrompt = null;
let installRecommendationMode = "native";
let installRecommendationTimer = 0;
let installRecommendationDismissedForPage = false;
let installRecommendationInstalledForPage = false;

function isInstalledDisplayMode() {
  return Boolean(
    window.matchMedia?.("(display-mode: standalone)")?.matches
    || window.navigator?.standalone === true
  );
}

function isAppInstallationComplete() {
  return Boolean(
    window.ZenkaiNative
    || isAndroidTV()
    || installRecommendationInstalledForPage
    || isInstalledDisplayMode()
  );
}

function isIosSafariInstallCandidate() {
  const agent = navigator.userAgent || "";
  const isIos = /iPad|iPhone|iPod/i.test(agent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return isIos && /Safari/i.test(agent) && !/(CriOS|FxiOS|EdgiOS|OPiOS)/i.test(agent);
}

function isInstallRecommendationPermanentlyDisabled(storage = localStorage) {
  try {
    return storage.getItem(INSTALL_RECOMMENDATION_DISABLED_KEY) === "1";
  } catch {
    return false;
  }
}

function permanentlyDisableInstallRecommendation(storage = localStorage) {
  installRecommendationDismissedForPage = true;
  try {
    storage.setItem(INSTALL_RECOMMENDATION_DISABLED_KEY, "1");
  } catch {
    // Storage can be unavailable in private browsing; the page-level dismissal remains.
  }
}

function canOfferInstallRecommendation() {
  return !isAppInstallationComplete()
    && !installRecommendationDismissedForPage
    && !isInstallRecommendationPermanentlyDisabled();
}

function updateInstallRecommendationCopy() {
  const card = document.getElementById("installRecommendation");
  if (!card) return;
  const ios = installRecommendationMode === "ios";
  const setCopy = (id, key) => {
    const node = document.getElementById(id);
    if (node) node.textContent = t(key);
  };
  setCopy("installRecommendationKicker", "installKicker");
  setCopy("installRecommendationTitle", "installTitle");
  setCopy("installRecommendationMessage", "installMessage");
  setCopy("installRecommendationNever", "installNever");
  setCopy("installRecommendationActionText", ios ? "installSteps" : "installAction");
  const action = document.getElementById("installRecommendationAction");
  const close = document.getElementById("installRecommendationClose");
  if (action) action.setAttribute("aria-label", ios ? t("installSteps") : t("installTitle"));
  if (close) {
    close.setAttribute("aria-label", t("installDismiss"));
    close.title = t("installDismiss");
  }
}

async function requestAppInstallation() {
  if (isAppInstallationComplete()) return "installed";
  if (isIosSafariInstallCandidate()) return "ios";
  const promptEvent = deferredInstallPrompt;
  if (!promptEvent) return "unavailable";
  deferredInstallPrompt = null;
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice?.outcome === "accepted") installRecommendationInstalledForPage = true;
    return choice?.outcome || "dismissed";
  } catch {
    // The browser owns this prompt and may cancel it during navigation.
    return "unavailable";
  }
}

// What installing gives, in the app's own window. Only the browser can install, so its own
// window follows; where it has none, this one tells the steps instead.
async function openInstallWindow() {
  if (isAppInstallationComplete()) return;
  const words = (english, spanish) => (state.appLanguage === "es" ? spanish : english);
  const ios = isIosSafariInstallCandidate();
  const ready = Boolean(deferredInstallPrompt) && !ios;
  const phone = window.matchMedia?.("(max-width: 860px)")?.matches;
  const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  const rows = ready ? [
    [icon('<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3 9h18"/>'), words("Its own window, without tabs or address bar", "Su propia ventana, sin pesta\u00f1as ni barra de direcciones")],
    [icon('<path d="M5 12h13"/><path d="m12.5 6 6 6-6 6"/>'), phone ? words("One tap from your home screen", "A un toque desde tu pantalla de inicio") : words("One click from your taskbar or desktop", "A un clic desde tu barra de tareas o escritorio")],
    [icon('<path d="M6.5 4h11v16L12 16l-5.5 4z"/>'), words("Your list and progress stay as they are", "Tu lista y tu progreso siguen igual")]
  ] : (ios ? [
    words("Tap Share in Safari", "Pulsa Compartir en Safari"),
    words("Choose Add to Home Screen", "Elige A\u00f1adir a pantalla de inicio"),
    words("Tap Add", "Pulsa A\u00f1adir")
  ] : [
    words("Open your browser's menu", "Abre el men\u00fa de tu navegador"),
    words("Choose Install or Add to Home Screen", "Elige Instalar o A\u00f1adir a pantalla de inicio"),
    words("Not there? Try Chrome or Edge, or look among your apps: it may be installed already", "\u00bfNo aparece? Prueba con Chrome o Edge, o b\u00fascala entre tus apps: puede que ya est\u00e9 instalada")
  ]).map((text, index) => [index + 1, text]);
  const agreed = await askViewer({
    kind: "is-install",
    pictures: ["/install/wide-home.jpg"],
    title: words("Install ZenkaiTV", "Instala ZenkaiTV"),
    text: ready ? words("All your anime, like any other app.", "Todo tu anime, como una app m\u00e1s.") : words("It takes three steps in your browser.", "Son tres pasos en tu navegador."),
    more: `<ul class="ask-rows">${rows.map(([mark, text]) => `<li><span>${mark}</span>${escapeHtml(text)}</li>`).join("")}</ul>${ready ? `<p class="ask-note">${words("Your browser will ask you to confirm.", "Tu navegador te pedir\u00e1 confirmarlo.")}</p>` : ""}`,
    no: words("Not now", "Ahora no"),
    yes: ready ? t("installAction") : t("installGotIt"),
    only: !ready
  });
  if (!agreed || !ready) return;
  const outcome = await requestAppInstallation();
  if (outcome === "accepted") showToast(t("installAccepted"));
  else if (outcome === "unavailable") showToast(t("installUnavailable"));
}

function hideInstallRecommendation({ dismissed = false } = {}) {
  const card = document.getElementById("installRecommendation");
  if (dismissed) installRecommendationDismissedForPage = true;
  window.clearTimeout(installRecommendationTimer);
  if (!card) return;
  card.classList.remove("is-visible");
  window.setTimeout(() => {
    if (!card.classList.contains("is-visible")) card.hidden = true;
  }, 180);
}

function installRecommendationHomeVisible() {
  return state.route === "home" && !/^\/(?:anime|watch)\//.test(location.pathname)
    && !document.body.matches(".watch-detail-open, .player-cinema-open, .has-embedded-player, .is-tv");
}

function showInstallRecommendation(mode = "native") {
  const card = document.getElementById("installRecommendation");
  if (!card || !canOfferInstallRecommendation() || !installRecommendationHomeVisible()) return;
  installRecommendationMode = mode;
  updateInstallRecommendationCopy();
  card.hidden = false;
  window.requestAnimationFrame(() => card.classList.add("is-visible"));
}

function scheduleInstallRecommendation(mode, delay) {
  window.clearTimeout(installRecommendationTimer);
  installRecommendationTimer = window.setTimeout(() => showInstallRecommendation(mode), delay);
}

function setupInstallRecommendation() {
  const card = document.getElementById("installRecommendation");
  const action = document.getElementById("installRecommendationAction");
  const close = document.getElementById("installRecommendationClose");
  const never = document.getElementById("installRecommendationNever");
  if (!card || !action || !close || !never || card.dataset.ready === "true") return;
  card.dataset.ready = "true";
  updateInstallRecommendationCopy();

  close.addEventListener("click", () => hideInstallRecommendation({ dismissed: true }));
  never.addEventListener("click", () => {
    permanentlyDisableInstallRecommendation();
    hideInstallRecommendation();
    if (state.route === "settings") renderSettings();
  });
  action.addEventListener("click", async () => {
    hideInstallRecommendation({ dismissed: true });
    await openInstallWindow();
  });

  window.addEventListener("beforeinstallprompt", (event) => {
    deferredInstallPrompt = event;
    if (state.route === "settings") renderSettings();
    event.userChoice?.then(() => {
      if (deferredInstallPrompt !== event) return;
      deferredInstallPrompt = null;
      if (state.route === "settings") renderSettings();
    }).catch(() => {});
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    installRecommendationInstalledForPage = true;
    hideInstallRecommendation();
    if (state.route === "settings") renderSettings();
  });

  const displayMode = window.matchMedia?.("(display-mode: standalone)");
  displayMode?.addEventListener?.("change", (event) => {
    if (event.matches) {
      installRecommendationInstalledForPage = true;
      hideInstallRecommendation();
      if (state.route === "settings") renderSettings();
    }
  });

  if (isIosSafariInstallCandidate() && canOfferInstallRecommendation()) {
    const offerIosInstall = () => scheduleInstallRecommendation("ios", 3600);
    if (document.readyState === "complete") offerIosInstall();
    else window.addEventListener("load", offerIosInstall, { once: true });
  }
}

setupInstallRecommendation();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/service-worker.js").catch(() => {});
    navigator.serviceWorker.ready.then((registration) => {
      registration.sync?.register("animetv-update-check").catch(() => {});
    }).catch(() => {});
  });
}

let catalogModeChangeGeneration = 0;

function handleCatalogModeChange(on) {
  if (typeof clearMegaPreparation === "function") clearMegaPreparation();
  const generation = ++catalogModeChangeGeneration;
  resetCatalogModeControls();
  if (on) state.sourcePickerFilter = "all";
  syncAdultModeChrome();
  if (on) state.isLoadingCatalog = !state.shows.some(AdultMode.isSourceContent);
  refreshCatalogStatus();
  renderNow();

  if (!on) return;
  // Let the selected theme and cached cards paint before starting refresh work.
  window.requestAnimationFrame(() => window.setTimeout(async () => {
    if (generation !== catalogModeChangeGeneration || !AdultMode.isEnabled()) return;
    try {
      await loadAdultCatalog();
    } catch (error) {
      console.warn("Catalog refresh could not complete:", error);
    } finally {
      if (generation === catalogModeChangeGeneration && AdultMode.isEnabled()) {
        state.isLoadingCatalog = false;
        refreshCatalogStatus();
        render();
      }
    }
  }, 0));
}

// Restore the saved 18+ mode (theme + header badge) before the first paint.
if (typeof AdultMode !== "undefined") {
  AdultMode.load();
  syncAdultModeChrome();
  AdultMode.onChange(handleCatalogModeChange);
}

// @part js/account.js

render();
function deepLinkShowExists(id) {
  return Boolean(findShowBySlugOrId(id));
}
function openAnimeDeepLink(id) {
  const show = findShowBySlugOrId(id);
  if (show) {
    state.pendingDeepLinkShowId = null;
    state.pendingDeepLinkTarget = null;
    openShow(show.id, { skipHistory: true });
  } else {
    state.pendingDeepLinkShowId = String(id || "");
    state.pendingDeepLinkTarget = { skipHistory: true };
  }
}

window.addEventListener("zenkaitv:route", (event) => handleCleanRoute(event.detail));
const migratedRoute = appRouter()?.migrateHashRoute?.();
handleCleanRoute(migratedRoute || appRouter()?.current?.() || { name: "home", appRoute: "home", path: "/", params: {} });
applySidebarState();
applyUiPreferences();
setupTvTextInputs();
renderSources();
setupDeferredHomeAddons();
loadAnimeSources();
if (typeof AdultMode !== "undefined" && AdultMode.isEnabled()) {
  loadAdultCatalog();
}
restartCarouselTimer();
if (typeof VideoPreviews !== "undefined") VideoPreviews.init();

if (typeof window !== "undefined") {
  // The auth modal markup (#authOverlay and its close/guest/social/login
  // buttons) lives AFTER this script tag in index.html, so it has not been
  // parsed yet when this code runs. Wiring now would call getElementById on
  // elements that don't exist → null → none of the modal handlers attach
  // (the modal opens from the topbar button, but ✕ / Continue as Guest /
  // Google / Facebook / Login all do nothing). Defer until the DOM is parsed.
  const startAuth = () => {
    wireAuthEvents();
    updateAuthUi();
    // Only attempt Supabase session restore when auth is enabled
    if (ENABLE_SUPABASE_AUTH && hasSupabaseSession()) {
      const run = () => initSupabase();
      if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 3000 });
      else window.setTimeout(run, 1600);
    }
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startAuth, { once: true });
  } else {
    startAuth();
  }
}

function startUpdateManagerWhenIdle() {
  const start = async () => {
    try {
      if (!window.UpdateManager) await loadExternalScript("/update-manager.js?v=1217");
      if (window.UpdateManager && !window.animeTVUpdater) {
        window.animeTVUpdater = new window.UpdateManager({ currentVersion: "1.3.0" });
        window.animeTVUpdater.start();
      }
    } catch { /* Update checks are non-critical for first paint. */ }
  };
  const later = () => {
    if ("requestIdleCallback" in window) window.requestIdleCallback(start, { timeout: 5000 });
    else start();
  };
  window.setTimeout(later, 15000);
}
startUpdateManagerWhenIdle();
// Floor and ceiling for the splash (see maybeHideAppLoader). The ceiling is a
// plain hide, deliberately independent of the readiness logic, so no bug in that
// logic can ever keep anyone behind the splash.
window.setTimeout(maybeHideAppLoader, APP_LOADER_MIN_MS);
window.setTimeout(hideAppLoader, APP_LOADER_MAX_MS);
// Best-effort background refresh of stale full-site crawls (if a crawler is wired).
window.setTimeout(() => { try { checkSourceRefreshes(); } catch { /* ignore */ } }, 30000);

window.runZenkaiDebugReport = window.runDevelopmentDebugReport = function() {
  console.log("=== ZenkaiTV / AnimeTV Diagnostics Report ===");
  if (!state.shows || state.shows.length === 0) {
    console.warn("No shows loaded in state.shows.");
    return;
  }
  
  const report = [];
  state.shows.forEach((show) => {
    const title = show.title || show.name || "Unknown Title";
    const id = show.id || show.slug || "Unknown ID";
    
    const hasPoster = !!(show.images?.poster || show.image || show.coverImage || show.coverImageLarge || show.poster);
    const hasBanner = !!(show.images?.banner || show.banner || show.bannerImage || show.backdrop || show.images?.backdrop);
    
    const posterUrl = show.images?.poster || show.image || "";
    const isPosterBroken = posterUrl && typeof ImageResolver !== "undefined" && ImageResolver.isImageFailed(posterUrl);
    const bannerUrl = show.images?.banner || show.banner || "";
    const isBannerBroken = bannerUrl && typeof ImageResolver !== "undefined" && ImageResolver.isImageFailed(bannerUrl);
    
    const seasonsList = show.seasons || (show.episodes ? (typeof groupEpisodesBySeason !== "undefined" ? groupEpisodesBySeason(show.episodes) : []) : []);
    const seasonNumbers = seasonsList.map(s => s.seasonNumber ?? s.season ?? null).filter(n => n !== null);
    const duplicateSeasons = seasonNumbers.filter((item, index) => seasonNumbers.indexOf(item) !== index);
    
    let hasDuplicateEpisodes = false;
    let missingEpisodeThumbnailsCount = 0;
    const episodes = show.episodes || [];
    const totalEpisodes = episodes.length;
    
    const epNumbers = episodes.map(e => e.episode ?? e.number ?? null).filter(n => n !== null);
    const dupEps = epNumbers.filter((item, index) => epNumbers.indexOf(item) !== index);
    if (dupEps.length > 0) {
      hasDuplicateEpisodes = true;
    }
    
    episodes.forEach(ep => {
      const epThumb = ep.image || ep.thumbnail || ep.still || ep.snapshot || "";
      if (!epThumb) {
        missingEpisodeThumbnailsCount++;
      }
    });

    const isSuspiciousMerge = (seasonsList.length > 15) || (dupEps.length > totalEpisodes * 0.2);

    report.push({
      ID: id,
      Title: title,
      "Total Seasons": seasonsList.length,
      "Total Episodes": totalEpisodes,
      "Has Poster": hasPoster ? (isPosterBroken ? "Broken" : "Yes") : "No",
      "Has Banner": hasBanner ? (isBannerBroken ? "Broken" : "Yes") : "No",
      "Dup Seasons": duplicateSeasons.length > 0 ? duplicateSeasons.join(", ") : "None",
      "Dup Episodes": hasDuplicateEpisodes ? `${[...new Set(dupEps)].slice(0, 5).join(", ")}${dupEps.length > 5 ? "..." : ""}` : "None",
      "Missing Ep Thumbs": missingEpisodeThumbnailsCount,
      "Suspicious Merge": isSuspiciousMerge ? "Yes" : "No"
    });
  });
  
  console.table(report);
  
  const totalShows = state.shows.length;
  const missingPosterCount = report.filter(r => r["Has Poster"] === "No").length;
  const brokenPosterCount = report.filter(r => r["Has Poster"] === "Broken").length;
  const missingBannerCount = report.filter(r => r["Has Banner"] === "No").length;
  const brokenBannerCount = report.filter(r => r["Has Banner"] === "Broken").length;
  const showsWithDupSeasons = report.filter(r => r["Dup Seasons"] !== "None").length;
  const showsWithDupEpisodes = report.filter(r => r["Dup Episodes"] !== "None").length;
  
  console.log(`Summary:
- Total Shows: ${totalShows}
- Missing Posters: ${missingPosterCount}
- Broken Posters: ${brokenPosterCount}
- Missing Banners: ${missingBannerCount}
- Broken Banners: ${brokenBannerCount}
- Shows with Duplicate Seasons: ${showsWithDupSeasons}
- Shows with Duplicate Episodes: ${showsWithDupEpisodes}
`);
};

// ── AniméOnlineNinja source integration (Latino dub) ─────────────────────────
const _animeonlineNinjaSlugCache = new Map();
const _animeonlineMissCache = new Set();
const _animeonlineSourceCache = new Map();
const ANIMEONLINE_SEARCH_TIMEOUT_MS = 5000;
const ANIMEONLINE_SOURCE_TIMEOUT_MS = 12000;

async function hydrateAnimeonlineNinjaSlug(show, options = {}) {
  if (!show || (show.animeonlineNinjaSlugChecked && !options.force)) return show;
  const missKey = show.anilistId || normalizeTitle(show.title || "");
  if (_animeonlineMissCache.has(missKey)) { show.animeonlineNinjaSlugChecked = true; return show; }
  try {
    const candidates = tioAnimeSearchCandidates(show); // reuse existing title-candidate generator
    for (const title of candidates) {
      const key = `t:${normalizeTitle(title)}`;
      if (_animeonlineNinjaSlugCache.has(key)) {
        show.animeonlineNinjaSlug = _animeonlineNinjaSlugCache.get(key);
        show.animeonlineNinjaSlugChecked = true;
        return show;
      }
      const res = await fetchWithTimeout(
        `/api/animeonlineninja/search?title=${encodeURIComponent(title)}`,
        { cache: "no-store" }, ANIMEONLINE_SEARCH_TIMEOUT_MS
      ).catch(() => null);
      if (res?.ok) {
        const data = await res.json().catch(() => null);
        if (data?.ok && data.slug) {
          _animeonlineNinjaSlugCache.set(key, data.slug);
          show.animeonlineNinjaSlug = data.slug;
          show.animeonlineNinjaSlugChecked = true;
          return show;
        }
      }
    }
  } catch (error) {
    console.warn("AniméOnlineNinja slug search failed:", error);
  }
  _animeonlineMissCache.add(missKey);
  show.animeonlineNinjaSlugChecked = true;
  return show;
}

async function attachAnimeonlineNinjaSources(show, episode) {
  if (!show || !episode) return;
  if (!show.animeonlineNinjaSlug) await hydrateAnimeonlineNinjaSlug(show, { force: true });
  const slug = show.animeonlineNinjaSlug;
  if (!slug) { episode.animeonlineNinjaSourcesChecked = true; return; }
  const epNum = episode.episode || episode.number;
  if (!epNum) { episode.animeonlineNinjaSourcesChecked = true; return; }
  const cacheKey = `${slug}:${epNum}:LAT`;
  const cached = _animeonlineSourceCache.get(cacheKey);
  if (cached) {
    mergeAnimeonlineNinjaSources(episode, cached, slug, epNum);
    episode.animeonlineNinjaSourcesChecked = true;
    return;
  }
  try {
    const res = await fetchWithTimeout(
      `/api/animeonlineninja/sources?slug=${encodeURIComponent(slug)}&episode=${encodeURIComponent(epNum)}&lang=LAT`,
      { cache: "no-store" }, ANIMEONLINE_SOURCE_TIMEOUT_MS
    );
    if (!res.ok) { episode.animeonlineNinjaSourcesChecked = true; return; }
    const data = await res.json();
    if (!data.ok || !Array.isArray(data.sources)) { episode.animeonlineNinjaSourcesChecked = true; return; }
    _animeonlineSourceCache.set(cacheKey, data);
    mergeAnimeonlineNinjaSources(episode, data, slug, epNum);
  } catch (error) {
    console.warn("AniméOnlineNinja sources unavailable:", error);
  }
  episode.animeonlineNinjaSourcesChecked = true;
}

function mergeAnimeonlineNinjaSources(episode, data, slug, epNum) {
  if (!episode || !Array.isArray(data?.sources)) return;
  const existing = new Set((episode.sourceOptions || []).map((s) => s.externalUrl || s.videoUrl));
  const newOptions = data.sources
    .filter((s) => s.externalUrl && !existing.has(s.externalUrl))
    .map((s, i) => ({
      id:          `animeonlineninja-${normalizeTitle(s.provider || "source")}-${simpleHash(`${slug}:${epNum}:${s.provider || i}:${s.externalUrl}`)}`,
      label:       `AniméOnline LAT — ${s.provider || `Server ${i + 1}`}`,
      type:        "iframe",
      externalUrl: s.externalUrl,
      videoUrl:    "",
      downloadUrl: "",
      streamResolver: null,
      sourceRank:  embedProviderRank(s.provider),
      adWalled:    embedProviderRank(s.provider) === 2,
      language:    "es-419"
    }));
  if (newOptions.length > 0) {
    episode.sourceOptions = [...(episode.sourceOptions || []), ...newOptions];
    episode.locked = false;
    episode.server = episode.server || "AniméOnline";
  }
}
