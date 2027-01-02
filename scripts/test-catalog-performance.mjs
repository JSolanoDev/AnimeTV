import { readAppSource } from "./lib/app-source.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { CompositeAdultSourceAdapter, UnderHentaiAdultSourceAdapter, HentaiOceanAdultSourceAdapter } = require("../js/adult-source-adapter.js");
const client = readAppSource().replace(/\r\n/g, "\n");
const server = readFileSync(new URL("../animetv-server.js", import.meta.url), "utf8");
const utils = readFileSync(new URL("../js/utils.js", import.meta.url), "utf8");
const normalize = readFileSync(new URL("../js/normalize.js", import.meta.url), "utf8");
const section = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from);
  return source.slice(from, to);
};

test("JKAnime shares simultaneous title lookups and recovers from transient failures", async () => {
  const responses = [new Response(null, { status: 503 }), Response.json({ ok: false, retryable: true }),
    Response.json({ ok: true, slug: "sample" })];
  let count = 0;
  const c = vm.createContext({ fetchWithTimeout: async () => responses[count++] });
  vm.runInContext(section(client, "const _jkAnimeSlugCache", "async function ensureJKAnimeSlugCatalog"), c);
  const lookup = () => c.fetchJKAnimeSlugSearch("title", "Sample", "t:sample");
  await Promise.all([assert.rejects(lookup(), /503/), assert.rejects(lookup(), /503/)]);
  assert.equal(count, 1);
  await assert.rejects(lookup(), /temporarily unavailable/);
  assert.deepEqual(await Promise.all([lookup(), lookup(), lookup()]), ["sample", "sample", "sample"]);
  assert.equal(await lookup(), "sample");
  assert.equal(count, 3);
});

test("a JKAnime search outage expires independently of the successful title cache", async () => {
  let now = 1000;
  let attempts = 0;
  const c = vm.createContext({
    Date: { now: () => now }, jkAnimeSlugSearchCache: new Map(),
    JKANIME_SLUG_CACHE_TTL_MS: 12 * 3600000, JKANIME_MISS_CACHE_TTL_MS: 480000,
    normalizeTitle: text => text.trim(), sendJson: (response, data) => { response.data = data; },
    findJKAnimeSlugForShow: async () => {
      if (++attempts === 1) throw new Error("temporary");
      return { slug: "sample", title: "Sample" };
    }
  });
  vm.runInContext(section(server, "async function handleJKAnimeSearch(", "async function handleJKAnimeSources("), c);
  const url = new URL("https://example.test/api/jkanime/search?title=sample");
  const response = {};
  await c.handleJKAnimeSearch(url, response);
  await c.handleJKAnimeSearch(url, response);
  assert.equal(response.data.retryable, true);
  assert.equal(attempts, 1);
  now += 15001;
  await c.handleJKAnimeSearch(url, response);
  assert.equal(response.data.slug, "sample");
  now += 15001;
  await c.handleJKAnimeSearch(url, response);
  assert.equal(attempts, 2);
});

test("catalog joins normalize each title once instead of scanning every pair", () => {
  const adapter = new CompositeAdultSourceAdapter();
  const primary = Array.from({ length: 2000 }, (_, i) => ({ id: `p${i}`, title: `Series ${i} Alpha` }));
  const secondary = Array.from({ length: 1000 }, (_, i) => ({ id: `s${i}`, title: `Series ${i} Alpha` }));
  let calls = 0;
  const keys = adapter._keys.bind(adapter);
  adapter._keys = item => { calls++; return keys(item); };
  const merged = adapter._mergeCatalogs(primary, secondary);
  assert.equal(merged.length, primary.length);
  assert.equal(calls, primary.length + secondary.length);
  assert.deepEqual(merged.map(item => item.id), primary.map(item => item.id));
});

test("gallery joins prefer the canonical title and decline ambiguous aliases and different installments", () => {
  const adapter = new CompositeAdultSourceAdapter();
  const first = { title: "Other Title", aliases: ["Shared Alias"] };
  const exact = { title: "Exact Title", aliases: ["Shared Alias"] };
  adapter._mergeCatalogs([], [first, exact]);
  assert.equal(adapter._findExactOceanMatch({ title: "Exact Title", aliases: ["Shared Alias"] }), exact);
  assert.equal(adapter._findExactOceanMatch({ title: "Exact Title The Animation" }), exact);
  for (const title of ["Shared Alias", "Exact Title 2", "Exact Title (Part Two)", ""]) {
    assert.equal(adapter._findExactOceanMatch({ title }), null);
  }
});

test("a refreshed source replaces the title index and retains unmatched rows", () => {
  const adapter = new CompositeAdultSourceAdapter();
  adapter._mergeCatalogs([], [{ id: "old", title: "Old Series" }]);
  const next = { id: "new", title: "New Series" };
  const merged = adapter._mergeCatalogs([{ id: "primary", title: "Primary Series" }], [next]);
  assert.deepEqual(merged.map(item => item.id), ["primary", "new"]);
  assert.equal(adapter._findExactOceanMatch({ title: "Old Series" }), null);
  assert.equal(adapter._findExactOceanMatch({ title: "New Series" }), next);
});

function adultRefreshHarness() {
  const primary = new UnderHentaiAdultSourceAdapter();
  const secondary = new HentaiOceanAdultSourceAdapter();
  const rows = (adapter, prefix, count) => Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`, title: `Neutral ${prefix} Series ${index} Alpha`, isAdult: true,
    adultSource: adapter.name
  }));
  const primaryRows = rows(primary, "primary", 983);
  const secondaryRows = rows(secondary, "secondary", 269);
  let primaryFailure = false;
  let secondaryFailure = false;
  let emptyPrimary = false;
  let requests = 0;
  primary.listLatest = async () => {
    requests++;
    if (primaryFailure) throw new Error("Neutral primary unavailable");
    return emptyPrimary ? [] : primaryRows;
  };
  secondary.listLatest = async () => {
    requests++;
    if (secondaryFailure) throw new Error("Neutral secondary unavailable");
    return secondaryRows;
  };
  return { adapter: new CompositeAdultSourceAdapter([primary, secondary]), primaryRows, secondaryRows,
    failPrimary: () => { primaryFailure = true; }, failSecondary: () => { secondaryFailure = true; },
    emptyPrimary: () => { emptyPrimary = true; }, recover: () => { primaryFailure = secondaryFailure = emptyPrimary = false; },
    requests: () => requests };
}

test("a partial provider refresh keeps the full previously loaded catalog without retries", async () => {
  for (const failure of ["failPrimary", "failSecondary", "emptyPrimary"]) {
    const h = adultRefreshHarness();
    const full = await h.adapter.listLatest();
    assert.equal(full.length, 1252);
    assert.equal(h.adapter.catalogRefreshComplete, true);
    h[failure]();
    const partial = await h.adapter.listLatest();
    assert.equal(partial.length, full.length);
    assert.deepEqual(partial.map(item => item.id), full.map(item => item.id));
    assert.equal(h.adapter.catalogRefreshComplete, false);
    assert.equal(h.requests(), 4, "only one request per provider per refresh");
    h.recover();
    h.primaryRows.push({ id: "new-primary", title: "Neutral New Release", isAdult: true, adultSource: "UnderHentai" });
    assert.equal((await h.adapter.listLatest()).length, 1253);
    assert.equal(h.adapter.catalogRefreshComplete, true);
  }
});

test("a cold refresh restores saved provider catalogs and never imports regular or unknown sources", async () => {
  const h = adultRefreshHarness();
  h.adapter.restoreCatalog([...h.primaryRows, ...h.secondaryRows,
    { id: "regular", isAdult: false, adultSource: "UnderHentai" },
    { id: "unknown", isAdult: true, adultSource: "Unknown" }]);
  h.failPrimary(); h.failSecondary();
  assert.equal((await h.adapter.listLatest()).length, 1252);
  assert.equal(h.adapter.catalogRefreshComplete, false);
  assert.equal(h.requests(), 2);
  const empty = adultRefreshHarness();
  empty.failPrimary(); empty.failSecondary();
  await assert.rejects(empty.adapter.listLatest(), /unavailable/);
});

function loadHarness({ age = 0, empty = false, fail = false } = {}) {
  const items = [{ id: "fixture", isAdult: true, adultSource: "Fixture" }];
  const now = 1_000_000;
  let requests = 0;
  let reads = 0;
  const c = vm.createContext({
    adultCatalogLoadingPromise: null,
    adultCatalogLoadedAt: now - age,
    Date: { now: () => now },
    state: { shows: empty ? [] : items },
    AdultSourceRegistry: { isConfigured: () => true, get: () => ({ name: "Fixture", listLatest: async () => {
      requests++;
      if (fail) throw new Error("Fixture unavailable");
      return items;
    } }) },
    AdultMode: { isEnabled: () => false, isAdultContent: item => item.isAdult === true,
      isSourceContent: item => item?.isAdult === true && typeof item.adultSource === "string" && !!item.adultSource.trim() },
    isolateAdultSourceMetadata: item => item,
    render() {},
    readResponseCache: () => { reads++; return null; },
    readDurableAdultCatalog: async () => null,
    writeDurableAdultCatalog: async () => true,
    CATALOG_CACHE_TTL: 1000,
    RESPONSE_CACHE_PREFIX: "fixture:",
    localStorage: { removeItem() {} },
    console: { warn() {} }
  });
  vm.runInContext(section(client, "async function loadAdultCatalog(", "async function hydrateAdultShowDetails("), c);
  return { c, requests: () => requests, reads: () => reads, now };
}

test("a recent mode switch reuses memory without reading storage or fetching", async () => {
  const h = loadHarness();
  assert.equal((await h.c.loadAdultCatalog()).length, 1);
  assert.equal(h.requests(), 0);
  assert.equal(h.reads(), 0);
});

test("expired, empty and explicitly refreshed catalogs still fetch", async () => {
  for (const [options, force] of [[{ age: 300001 }, false], [{ empty: true }, false], [{}, true]]) {
    const h = loadHarness(options);
    assert.equal((await h.c.loadAdultCatalog(force)).length, 1);
    assert.equal(h.requests(), 1);
    assert.equal(h.c.adultCatalogLoadedAt, h.now);
  }
});

test("a failed refresh keeps existing cards and does not mark stale data fresh", async () => {
  const h = loadHarness({ age: 400000, fail: true });
  const before = h.c.adultCatalogLoadedAt;
  assert.equal((await h.c.loadAdultCatalog()).length, 1);
  assert.equal(h.c.adultCatalogLoadedAt, before);
  assert.equal(h.c.state.shows.length, 1);
});

test("partial provider results preserve regular rows and do not overwrite the durable complete snapshot", async () => {
  const h = loadHarness({ age: 400000 });
  h.c.state.shows = [{ id: "regular" }, { id: "saved-adult", isAdult: true, adultSource: "Fixture" }];
  const before = h.c.adultCatalogLoadedAt;
  let writes = 0;
  let restored;
  h.c.AdultSourceRegistry.get = () => ({ name: "Fixture", catalogRefreshComplete: false,
    restoreCatalog: items => { restored = items; },
    listLatest: async () => [...restored, { id: "new-adult", isAdult: true, adultSource: "Fixture" }] });
  h.c.writeDurableAdultCatalog = async () => { writes++; };
  const items = await h.c.loadAdultCatalog();
  assert.deepEqual(Array.from(items, item => item.id), ["saved-adult", "new-adult"]);
  assert.deepEqual(Array.from(h.c.state.shows, item => item.id), ["regular", "saved-adult", "new-adult"]);
  assert.equal(h.c.adultCatalogLoadedAt, before);
  assert.equal(writes, 0);
});

test("an in-flight addon load cannot replace a newer full catalog", async () => {
  let releaseCatalog;
  const sourceResult = new Promise((resolve) => { releaseCatalog = resolve; });
  const state = {
    customSources: [],
    localSources: [],
    addonSections: [],
    shows: [{ id: "bootstrap" }],
    apiStatus: {}
  };
  const c = vm.createContext({
    state,
    fetch: async () => ({
      ok: true,
      json: async () => ({ sources: [{ id: "fixture", name: "Fixture", enabled: true, endpoint: "/fixture" }] })
    }),
    applySourceOverride: (source) => source,
    fetchExternalCatalogData: async () => sourceResult,
    timedRequest: async (_label, request) => request(),
    mergeShows: (items) => [...new Map(items.map((item) => [item.id, item])).values()],
    markSourceStatus() {},
    renderAddonSections() {},
    renderCarousel() {},
    renderSources() {},
    render() {},
    warmAnimeAv1SlugCatalog() {},
    warmVisibleShowMetadata() {},
    applyAnimeAv1SlugFromMap() {},
    setSourceStatus() {},
    catalogStatusLabel: () => "fixture",
    enrichCatalogAiringData() {},
    _animeAv1SlugTitleMap: null,
    console: { warn() {} }
  });
  vm.runInContext(section(client, "async function loadExternalSources(", "async function fetchLocalMetadataCatalog("), c);

  const loading = c.loadExternalSources();
  await Promise.resolve();
  state.shows = [{ id: "full", franchiseSeasons: [{ anilistId: 1 }, { anilistId: 2 }] }];
  releaseCatalog({ items: [{ id: "addon" }], page: 1, hasMore: false });
  await loading;

  assert.deepEqual(state.shows.map((show) => show.id), ["full", "addon"]);
  assert.equal(state.shows[0].franchiseSeasons.length, 2);
});

test("direct anime and watch routes bypass the deferred homepage catalog path", () => {
  const loadSource = section(client, "async function loadAnimeSources(", "function scheduleLazyAddonCatalogLoad(");
  assert.match(loadSource, /isDirectDetailRoute\s*=\s*\/\^\\\/\(\?:anime\|watch\)\\\/\//);
  assert.match(loadSource, /state\.route === "home" && !isDirectDetailRoute/);
  assert.match(loadSource, /fetchHomepageBootstrapCatalog\(\)[\s\S]*?state\.catalogTier !== "cache"[\s\S]*?regularCatalogSnapshot\(\), \.\.\.bootstrapUpgrade/);
});

test("the AnimeAV1 catalog join index is reused until the catalog changes", () => {
  let titleReads = 0;
  const state = {
    shows: [
      { id: "animeav1-alpha", title: "Alpha", aliases: [] },
      { id: "beta", title: "Beta", aliases: ["Beta Two"] }
    ]
  };
  const c = vm.createContext({
    state,
    normalizeSearchText: (value) => String(value || "").toLowerCase(),
    getShowTitle: (show) => { titleReads += 1; return show.title; }
  });
  vm.runInContext(section(client, "function av1Key(", "function makeAv1OnlyShow("), c);

  const first = c.buildCatalogKeyIndex();
  const firstReads = titleReads;
  const second = c.buildCatalogKeyIndex();
  assert.equal(second, first);
  assert.equal(titleReads, firstReads);

  state.shows = [...state.shows, { id: "gamma", title: "Gamma", aliases: [] }];
  const third = c.buildCatalogKeyIndex();
  assert.notEqual(third, first);
  assert.ok(titleReads > firstReads);

  const next = [...state.shows, { id: "delta", title: "Delta", aliases: [] }];
  const ahead = c.buildCatalogKeyIndex(next);
  assert.equal(ahead.get("delta"), next[3], "the next list can be indexed before it is swapped in");
  const aheadReads = titleReads;
  state.shows = next;
  assert.equal(c.buildCatalogKeyIndex(), ahead);
  assert.equal(titleReads, aheadReads);
});

test("anime metadata paints the AniList result before the Jikan request settles", () => {
  const hydrate = section(client, "async function hydrateCanonicalAnimeMetadata(", "// Non-blocking TMDB image enrichment.");
  const earlyApply = hydrate.indexOf("applyCanonicalAnimeMetadata(show, { media, jikan: null })");
  const jikanFetch = hydrate.indexOf("/api/jikan/full?id=");
  assert.ok(earlyApply >= 0);
  assert.ok(jikanFetch > earlyApply);
  assert.match(hydrate, /options\.onProgress\?\.\(show\)/);
});

test("open-detail provider completions are coalesced into one render frame", () => {
  const hydrate = section(client, "async function hydrateOpenShowDetails(", "async function hydrateAnime1vEpisodes(");
  assert.match(hydrate, /let refreshQueued = false/);
  assert.match(hydrate, /if \(refreshQueued[^)]*\) return/);
  assert.match(hydrate, /window\.requestAnimationFrame/);
  assert.match(hydrate, /hydrateExtras: false/);
});

test("anime details paint before franchise and episode-list work", async () => {
  const calls = [];
  const animationFrames = [];
  const timers = [];
  const show = {
    id: "fixture",
    title: "Fixture",
    description: "Fixture description",
    animeAv1Slug: "fixture"
  };
  const episode = { episode: 1, providerAnimeSlug: "fixture" };
  const seasons = [{ season: 1, episodes: [episode] }];
  const overlayClasses = new Set(["is-closing"]);
  const overlay = { hidden: true, classList: { remove: (name) => overlayClasses.delete(name) } };
  const episodeList = {
    hidden: false,
    dataset: {},
    replaceChildren() { calls.push("clear-episodes"); }
  };
  const c = vm.createContext({
    _latestEpisodeRowsObserver: null,
    state: { shows: [show], addonSections: [], av1Shows: new Map() },
    overlay,
    episodeList,
    closeOverlay: { focus() {} },
    window: {
      scrollY: 0,
      pageYOffset: 0,
      setTimeout: (callback) => { timers.push(callback); }
    },
    requestAnimationFrame: (callback) => { animationFrames.push(callback); },
    document: {
      body: { classList: { add() {} } },
      querySelector: (selector) => selector === "#watchDescription"
        ? { textContent: "" }
        : selector === "#fakePlay" ? {} : null
    },
    AdultMode: { isAdultContent: () => false },
    Date,
    Promise,
    getShowKey: (value) => value.id,
    resolveDiamondOpenTarget: () => null,
    resolveJojoOpenTarget: () => null,
    clearMegaPreparation() {},
    warmSkipTimes() {},
    updateRouteMeta() {},
    setWatchDetailLoading() {},
    watchDetailsReady: () => true,
    pauseVisibleMetadataWarm() {},
    warmAnimeAv1PlaybackIntent() { calls.push("warm-source"); return Promise.resolve(); },
    warmPrimaryPlaybackIntent() { calls.push("warm-source"); return Promise.resolve(); },
    resetVideoFrame(value) { calls.push(value?.length ? "full-frame" : "opening-frame"); },
    syncWatchHeading(_value, _season, value) { calls.push(value?.length ? "full-heading" : "opening-heading"); },
    renderWatchDescription() {},
    setFavoriteButtonState() {},
    isFavoriteShow: () => false,
    getWatchPosterArtwork: () => "",
    getWatchBackdropArtwork: () => "",
    preloadArtworkImage() {},
    preloadCinematicBackdrop() {},
    focusElement() {},
    ensureFranchiseShowsInCatalog() { calls.push("franchise"); },
    getDetailSeasons() { calls.push("seasons"); return seasons; },
    applyOpenTarget(_show, _target, value) {
      calls.push(value === seasons ? "target-shared-seasons" : "target-rebuilt-seasons");
      c.state.activeEpisode = { season: seasons[0], episode };
    },
    isScraperEnabled: () => true,
    selectedSeasonIdentity: () => ({ seasonNumber: 1, seasonPart: 0 }),
    attachAnimeAv1Sources() { calls.push("attach-source"); return Promise.resolve(); },
    warmEpisodePlaybackIntent() { calls.push("warm-stream"); return Promise.resolve(); },
    warmTopEpisodeSources() { calls.push("warm-stream"); },
    renderEpisodeList(_show, options) {
      calls.push(options?.seasons === seasons ? "render-shared-seasons" : "render-rebuilt-seasons");
    },
    resetEpisodePanelScroll() {},
    refreshFocusables() {},
    scheduleSeasonArtworkWarm() {},
    hydrateOpenShowDetails() { calls.push("hydrate"); }
  });
  vm.runInContext(section(client, "async function openShow(", "async function hydrateOpenShowDetails("), c);

  await c.openShow("fixture", {
    skipHistory: true,
    playIntent: true,
    episodeNumber: 1,
    providerAnimeSlug: "fixture"
  });

  assert.equal(overlay.hidden, false);
  assert.equal(overlayClasses.has("is-closing"), false, "reopening must cancel the old close animation");
  assert.deepEqual(calls.slice(0, 4), ["warm-source", "opening-frame", "opening-heading", "clear-episodes"]);
  assert.equal(calls.includes("franchise"), false);
  assert.equal(animationFrames.length, 1);

  animationFrames.shift()();
  assert.equal(calls.includes("franchise"), false, "heavy work must not run inside the pre-paint callback");
  assert.equal(timers.length, 1);

  timers.shift()();
  assert.ok(calls.indexOf("franchise") > calls.indexOf("opening-heading"));
  assert.ok(calls.indexOf("seasons") > calls.indexOf("franchise"));
  assert.ok(calls.includes("target-shared-seasons"));
  assert.ok(calls.includes("render-shared-seasons"));
  assert.ok(calls.indexOf("attach-source") < calls.indexOf("hydrate"));
});

test("catalog replacement enriches the live detail object instead of orphaning it", () => {
  const open = { id: "same", title: "Example", franchiseSeasons: null };
  const fresh = { id: "same", title: "Example", franchiseSeasons: [{ anilistId: 1 }, { anilistId: 2 }] };
  const state = { shows: [open], activeShow: open, activeEpisode: null, playIntent: false, catalogTier: "cached" };
  const c = vm.createContext({
    state,
    AdultMode: { isAdultContent: () => false },
    mergeShows: (items) => items.map((item) => ({ ...item })),
    reconcileAnimeAv1LatestInventory() {},
    invalidateScheduleData() {},
    scheduleAiringEnrichment() {},
    signalAppLoader() {},
    window: { requestAnimationFrame: (callback) => callback() },
    overlay: { hidden: true }, _catalogKeyIndexShows: null
  });
  vm.runInContext(section(client, "function catalogShowsShareIdentity(", "function regularCatalogSnapshot("), c);
  c.replaceRegularCatalog([fresh], "full");
  assert.equal(state.activeShow, open);
  assert.equal(state.shows[0], open);
  assert.equal(open.franchiseSeasons.length, 2);
  assert.equal(state.catalogTier, "full");
});

test("full catalog arrival keeps the selected watch episode and its active media verification", () => {
  const open = { id: "bootstrap-show", animeAv1Slug: "neutral" };
  const refresh = { ...open, id: "full-show" };
  const selection = { episode: { id: "bootstrap-e2", episode: 2 }, seasonIndex: 0, episodeIndex: 0 };
  const fullSeason = { season: 1, episodes: [{ episode: 1 }, { episode: 2, id: "placeholder-e2" }, { episode: 3 }] };
  const route = { name: "watch", params: { animeId: "neutral" }, target: { playIntent: true, seasonNumber: 1, episodeNumber: 2 } };
  const state = { shows: [open], activeShow: open, activeEpisode: selection, currentRouteInfo: route, playIntent: true };
  const c = vm.createContext({
    state, mergeShows: items => items, invalidateScheduleData() {}, reconcileAnimeAv1LatestInventory() {},
    findShowBySlugOrId: () => refresh, selectedEpisodeMatchesTarget: (_show, row, target) => row?.episode.episode === target.episodeNumber,
    getCanonicalEpisodeNumber: ep => ep.episode, parseEpisodeNumber: Number, ensureFranchiseShowsInCatalog() {},
    overlay: { hidden: false }, window: { requestAnimationFrame: fn => fn() },
    scheduleAiringEnrichment() {}, signalAppLoader() {}, renderEpisodeList() {}, syncWatchHeading() {}, refreshFocusables() {},
    getDetailSeasons: () => [fullSeason], getEpisodeUrl: () => "", setEpisodeChunkIndex() {}, _catalogKeyIndexShows: null
  });
  vm.runInContext(section(client, "let activePlaybackAttemptSequence", "function stopActivePlayback()"), c);
  vm.runInContext(section(client, "function catalogShowsShareIdentity(", "function regularCatalogSnapshot("), c);
  vm.runInContext(section(client, "function applyOpenTarget(", "function selectedEpisodeMatchesTarget("), c);
  const key = c.playbackSelectionKey();
  c.replaceRegularCatalog([refresh], "full");
  assert.equal(state.activeShow.id, "full-show");
  assert.equal(state.activeEpisode.episode, selection.episode);
  assert.equal(state.activeEpisode.episodeIndex, 1);
  assert.equal(state.activeEpisode.season, fullSeason);
  assert.equal(c.playbackSelectionKey(), key);
  assert.notEqual(c.playbackSelectionKey(open, { ...selection, episode: { episode: 3, id: "e3" } }), key);
});

test("full catalog arrival rebinds a colliding sequel slug to its relation identity", () => {
  const requestedSlug = "example-season-two-part-two";
  const open = {
    id: "animeav1-lightweight",
    anilistId: 100,
    animeAv1Slug: "example-season-two",
    title: "Example Season Two",
    romajiTitle: "Example Season Two Part Two"
  };
  const carrier = {
    id: "animeav1-example-season-two",
    title: "Example Season Two",
    franchiseSeasons: [{ anilistId: 200, malId: 300, title: "Example Season Two Part Two" }]
  };
  const state = {
    shows: [open],
    activeShow: open,
    activeEpisode: null,
    playIntent: false,
    catalogTier: "cached",
    addonSections: [],
    av1Shows: new Map(),
    currentRouteInfo: { name: "anime", params: { animeId: requestedSlug }, target: {} }
  };
  let reopened = null;
  const slugify = (value) => String(value || "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const c = vm.createContext({
    state,
    AdultMode: { isAdultContent: () => false },
    mergeShows: (items) => items.map((item) => ({ ...item })),
    reconcileAnimeAv1LatestInventory() {},
    invalidateScheduleData() {},
    scheduleAiringEnrichment() {},
    signalAppLoader() {},
    window: { requestAnimationFrame: (callback) => callback() },
    overlay: { hidden: false },
    ROUTE_SLUG_ALIASES: {},
    getShowSlug: (show = {}) => slugify(show.slug || show.routeSlug || show.romajiTitle || show.title || show.id),
    getShowKey: (show = {}) => String(show.id || ""),
    ensureFranchiseShowsInCatalog: (source) => {
      const related = source.franchiseSeasons[0];
      state.shows.push({
        id: `anilist-${related.anilistId}`,
        anilistId: related.anilistId,
        malId: related.malId,
        animeAv1Slug: "example-season-two",
        title: related.title,
        isFranchiseEntry: true
      });
    },
    updateRouteMeta() {},
    openShow: (id, target) => { reopened = { id, target }; }
  });
  vm.runInContext(section(client, "function findShowBySlugOrId(", "function ensureNotFoundSection("), c);
  vm.runInContext(section(client, "function catalogShowsShareIdentity(", "function regularCatalogSnapshot("), c);
  c.replaceRegularCatalog([open, carrier], "full");
  assert.equal(state.activeShow.id, "anilist-200");
  assert.equal(reopened.id, "anilist-200");
  assert.equal(reopened.target.skipHistory, true);
});

test("a shared provider slug never merges two canonical cours", () => {
  const c = vm.createContext({});
  vm.runInContext(
    section(client, "function catalogShowsShareIdentity(", "function replaceRegularCatalog("),
    c
  );
  const partOne = {
    id: "anilist-100",
    anilistId: 100,
    malId: 150,
    animeAv1Slug: "one-provider-page"
  };
  const partTwo = {
    id: "anilist-200",
    anilistId: 200,
    malId: 250,
    animeAv1Slug: "one-provider-page"
  };
  assert.equal(c.catalogShowsShareIdentity(partOne, partTwo), false);
  assert.equal(c.catalogShowsShareIdentity(partOne, { ...partOne }), true);
  assert.equal(c.catalogShowsShareIdentity(
    { id: "source-a", animeAv1Slug: "one-provider-page" },
    { id: "source-b", animeAv1Slug: "one-provider-page" }
  ), true);
});

test("latest cards use observed source episode counts instead of a TV fallback", () => {
  const c = vm.createContext({});
  vm.runInContext(
    section(client, "function cardEpisodeNumber(", "function getCardTarget("),
    c
  );
  const airing = { status: "RELEASING", sourceEpisodeCount: 9, totalEpisodes: 12 };
  assert.equal(c.cardEpisodeNumber(airing), 9);
  assert.equal(c.cardEpisodeLabel(airing), "EP 9");
  assert.equal(c.cardEpisodeLabel({ status: "RELEASING" }), "EP TBA");
});

test("latest feed reconciles the episode into the canonical show and season", () => {
  const state = { av1LatestAt: Date.parse("2026-09-08T20:00:00.000Z") };
  const c = vm.createContext({
    state,
    Date,
    getShowTitle: (show = {}) => show.title || "",
    av1Key: (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "")
  });
  vm.runInContext(
    section(client, "function animeAv1CatalogSlugForShow(", "function queueLiveSearch("),
    c
  );

  const show = {
    id: "animeav1-current-show",
    title: "Current Show",
    animeAv1Slug: "current-show",
    sourceEpisodeIds: Array.from({ length: 9 }, (_, index) => index + 1),
    sourceEpisodeCount: 9,
    sourcePlayableEpisodeCount: 9,
    sourceInventoryChecked: true,
    latestAiredEp: 9,
    seasons: [{ season: 1, sourceEpisodeCount: 9, episodes: [] }]
  };
  const similarlyNamed = {
    id: "animeav1-current-show-special",
    title: "Current Show Special",
    animeAv1Slug: "current-show-special",
    sourceEpisodeIds: [1],
    sourceEpisodeCount: 1,
    sourcePlayableEpisodeCount: 1,
    sourceInventoryChecked: true
  };

  assert.equal(c.reconcileAnimeAv1LatestInventory([
    { slug: "current-show", title: "Current Show", episode: 10, releasedAt: "2026-09-08T18:00:00.000Z" }
  ], [show, similarlyNamed]), 1);
  assert.deepEqual([...show.sourceEpisodeIds], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(show.sourceEpisodeCount, 10);
  assert.equal(show.latestAiredEp, 10);
  assert.equal(show.lastEpisodeAt, "2026-09-08T18:00:00.000Z");
  assert.equal(show.seasons[0].sourceEpisodeCount, 10);
  assert.deepEqual([...similarlyNamed.sourceEpisodeIds], [1]);
});

test("recent exact schedule releases stay visible and cannot be downgraded by a stale live card", () => {
  const observed = {
    id: "animeav1-steel-ball-run",
    title: "Steel Ball Run",
    episode: 2,
    latestAiredEp: 2,
    totalEpisodes: 2,
    sourceEpisodeCount: 2,
    sourcePlayableEpisodeCount: 2,
    sourceEpisodeIds: [1, 2],
    lastEpisodeAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  };
  const feed = [
    {
      ...observed,
      episode: 1,
      latestAiredEp: 1,
      totalEpisodes: 1,
      sourceEpisodeCount: 1,
      sourcePlayableEpisodeCount: 1,
      sourceEpisodeIds: [1],
      _av1Slug: "steel-ball-run",
      _av1Episode: 1,
      _av1ProviderEpisode: 1
    },
    ...Array.from({ length: 13 }, (_, index) => ({
      id: `animeav1-live-${index}`,
      title: `Live ${index}`,
      episode: index + 1
    }))
  ];
  const c = vm.createContext({
    Date,
    HOME_CARD_LIMIT: 54,
    HOME_INITIAL_CARD_LIMIT: 14,
    state: {
      av1Latest: [{}],
      search: "",
      bootstrapReleases: [{
        id: "animeav1-kaijuu-8-gou-narumi-no-heijitsu",
        title: "Kaijuu 8-gou: Narumi no Heijitsu",
        episode: 4,
        latestAiredEp: 4,
        sourceEpisodeCount: 4,
        sourcePlayableEpisodeCount: 4,
        sourceEpisodeIds: [1, 2, 3, 4],
        lastEpisodeAt: new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString()
      }]
    },
    adultSourceOrderedShows: () => [],
    latestEpisodeReleases: () => [observed],
    buildAnimeAv1ReleaseCards: () => feed,
    normalizeTitle: (value) => String(value || "").toLowerCase(),
    getShowTitle: (show) => show.title
  });
  vm.runInContext(
    section(client, "function buildLatestEpisodesList(", "const ANIMEAV1_LATEST_CACHE_KEY"),
    c
  );

  const latest = c.buildLatestEpisodesList(14);
  assert.equal(latest.length, 14);
  const jojo = latest.find((show) => show.id === observed.id);
  assert.equal(jojo?.episode, 2);
  assert.equal(jojo?.latestAiredEp, 2);
  assert.equal(jojo?.totalEpisodes, 2);
  assert.equal(jojo?._av1Episode, 2);
  assert.equal(jojo?._av1ProviderEpisode, 2);
  assert.deepEqual([...jojo.sourceEpisodeIds], [1, 2]);
  const narumi = latest.find((show) => show.id === "animeav1-kaijuu-8-gou-narumi-no-heijitsu");
  assert.equal(narumi?.episode, 4);
  assert.deepEqual([...narumi.sourceEpisodeIds], [1, 2, 3, 4]);
});

test("bootstrap releases remain visible when the live latest feed is unavailable", () => {
  const releases = [
    { id: "animeav1-kaijuu-8-gou-narumi-no-heijitsu", title: "Narumi", episode: 4, lastEpisodeAt: new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString() },
    { id: "animeav1-steel-ball-run", title: "Steel Ball Run", episode: 2, lastEpisodeAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() }
  ];
  const c = vm.createContext({
    Date,
    HOME_CARD_LIMIT: 54,
    state: { av1Latest: [], bootstrapReleases: releases, search: "", filter: "all" },
    AdultMode: { isEnabled: () => false },
    adultSourceOrderedShows: () => [],
    latestEpisodeReleases: () => [],
    buildAnimeAv1ReleaseCards: () => { throw new Error("live feed should not be read"); },
    normalizeTitle: (value) => String(value || "").toLowerCase(),
    getShowTitle: (show) => show.title,
    matchesShowSearch: () => true
  });
  vm.runInContext(
    section(client, "function buildLatestEpisodesList(", "const ANIMEAV1_LATEST_CACHE_KEY"),
    c
  );

  assert.deepEqual(Array.from(c.buildLatestEpisodesList(14), (show) => show.id), releases.map((show) => show.id));
});

test("bootstrap latest cards rebind to canonical catalog ids after the full catalog loads", () => {
  const observed = {
    id: "source-homepage-bootstrap-animeav1-kore-kaite-shine",
    catalogAnimeId: "animeav1-kore-kaite-shine",
    animeAv1Slug: "kore-kaite-shine",
    title: "Kore Kaite Shine",
    episode: 11,
    latestAiredEp: 11,
    sourceEpisodeCount: 11,
    lastEpisodeAt: new Date(Date.now() - 60 * 60 * 1000).toISOString()
  };
  const canonical = {
    id: "source-animetv-api-animeav1-kore-kaite-shine",
    animeAv1Slug: "kore-kaite-shine",
    title: "Kore Kaite Shine",
    episode: 11,
    latestAiredEp: 11,
    sourceEpisodeCount: 11
  };
  const fallbackRegistry = new Map();
  const key = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const c = vm.createContext({
    Date,
    HOME_CARD_LIMIT: 54,
    state: {
      shows: [canonical],
      av1Latest: [],
      bootstrapReleases: [observed],
      search: "",
      filter: "all"
    },
    AdultMode: { isEnabled: () => false },
    adultSourceOrderedShows: () => [],
    latestEpisodeReleases: () => [],
    buildAnimeAv1ReleaseCards: () => [],
    buildCatalogKeyIndex: () => new Map([[key(canonical.animeAv1Slug), canonical]]),
    registerAv1Show: (show) => {
      fallbackRegistry.set(show.id, show);
      return show;
    },
    av1Key: key,
    normalizeTitle: (value) => String(value || "").toLowerCase(),
    getShowTitle: (show) => show.title,
    matchesShowSearch: () => true
  });
  vm.runInContext(
    section(client, "function buildLatestEpisodesList(", "const ANIMEAV1_LATEST_CACHE_KEY"),
    c
  );

  const [card] = c.buildLatestEpisodesList(14);
  assert.equal(card.id, canonical.id);
  assert.equal(card.animeAv1Slug, canonical.animeAv1Slug);
  assert.equal(fallbackRegistry.size, 0);
});

test("new premieres lead the latest rail even when the saved snapshot fills its limit", () => {
  const now = Date.now();
  const saved = Array.from({ length: 54 }, (_, index) => ({
    id: `animeav1-saved-${index}`, title: `Saved ${index}`, episode: 4,
    lastEpisodeAt: new Date(now - (index + 2) * 3600000).toISOString()
  }));
  const premiere = {
    id: "animeav1-new-premiere", title: "New Premiere", episode: 1,
    lastEpisodeAt: new Date(now - 60000).toISOString(), _av1ProviderEpisode: 1
  };
  const registry = new Map();
  const c = vm.createContext({
    Date, HOME_CARD_LIMIT: 54,
    state: { av1Latest: [{}], bootstrapReleases: saved, search: "", filter: "all" },
    latestEpisodeReleases: () => [], buildAnimeAv1ReleaseCards: () => [premiere],
    registerAv1Show: (show) => { registry.set(show.id, show); return show; },
    normalizeTitle: (value) => String(value).toLowerCase(), getShowTitle: (show) => show.title,
    fetch: () => { throw new Error("Ranking must not make requests"); }
  });
  vm.runInContext(section(client, "function buildLatestEpisodesList(", "const ANIMEAV1_LATEST_CACHE_KEY"), c);
  const cards = c.buildLatestEpisodesList(24);
  assert.equal(cards.length, 24);
  assert.equal(cards[0].id, premiere.id);
  assert.equal(cards[0]._av1ProviderEpisode, 1);
  assert.equal(new Set(cards.map((card) => card.id)).size, 24);
});

test("live release cards retain publication time instead of an older catalog timestamp", () => {
  const known = { id: "animeav1-current", title: "Current", episode: 5, lastEpisodeAt: "2026-09-20T10:00:00Z" };
  const published = "2026-09-30T10:00:00Z";
  const c = vm.createContext({
    state: { av1Latest: [{ slug: "current", title: "Current", episode: 6, releasedAt: published }], filter: "all" },
    buildCatalogKeyIndex: () => new Map([["current", known]]),
    av1Key: (value) => value.toLowerCase(),
    animeAv1LatestEpisodeIdentity: (item) => ({ providerEpisodeId: item.episode, displayEpisode: item.episode }),
    normalizeTitle: (value) => value.toLowerCase(), getShowTitle: (show) => show.title,
    matchesShowSearch: () => true
  });
  vm.runInContext(section(client, "function buildAnimeAv1ReleaseCards(", "function buildLatestEpisodesList("), c);
  const [card] = c.buildAnimeAv1ReleaseCards(24);
  assert.equal(card.lastEpisodeAt, published);
  assert.equal(card.episode, 6);
  assert.equal(known.episode, 5);
});

test("a recent completed special is ranked from its publication time", () => {
  const now = Date.now();
  const special = { id: "special", title: "Special", status: "FINISHED", image: "poster.jpg", lastEpisodeAt: new Date(now - 60000).toISOString() };
  const series = { id: "series", title: "Series", status: "RELEASING", image: "poster.jpg", lastEpisodeAt: new Date(now - 3600000).toISOString() };
  const c = vm.createContext({
    Date, state: { filter: "all" }, catalogShows: () => [series, special], visibleShows: () => [series, special],
    matchesShowSearch: () => true, normalizeTitle: (value) => value.toLowerCase(),
    lastEpisodeAiredMs: (show) => Date.parse(show.lastEpisodeAt)
  });
  vm.runInContext(section(client, "function latestEpisodeReleases(", "function adultSourceOrderedShows("), c);
  assert.equal(c.latestEpisodeReleases(1)[0].id, special.id);
});

test("a sequel release cannot join an older season through a franchise alias", () => {
  const previous = {
    id: "source-animetv-api-animeav1-sword", title: "Sword", aliases: ["Sword II"], episode: 12,
    catalogAnimeId: "animeav1-sword-ii", animeAv1Slug: "sword-ii"
  };
  const item = { slug: "sword-ii", title: "Sword II", episode: 1, releasedAt: new Date(Date.now() - 60000).toISOString() };
  const key = (value) => String(value).toLowerCase().replace(/[^a-z0-9]/g, "");
  const c = vm.createContext({
    Date, HOME_CARD_LIMIT: 54,
    state: { shows: [previous], av1Latest: [item], bootstrapReleases: [], filter: "all" },
    av1Key: key, normalizeSearchText: (value) => value.toLowerCase(),
    normalizeTitle: key, getShowTitle: (show) => show.title,
    animeAv1ArtworkVariant: (value) => value,
    animeAv1LatestEpisodeIdentity: (entry) => ({ providerEpisodeId: entry.episode, displayEpisode: entry.episode }),
    matchesShowSearch: () => true, latestEpisodeReleases: () => []
  });
  vm.runInContext(section(client, "let _catalogKeyIndex = null;", "const ANIMEAV1_LATEST_CACHE_KEY"), c);
  let [card] = c.buildLatestEpisodesList(24);
  assert.equal(card.id, "animeav1-sword-ii");
  assert.equal(card.title, "Sword II");
  assert.equal(card._av1Slug, "sword-ii");
  assert.ok(c.state.av1Shows.has(card.id));

  // A saved card with a previously mismatched title rebinds by its release slug.
  c.state.bootstrapReleases = [{ ...card, id: previous.id, title: previous.title }];
  let cards = c.buildLatestEpisodesList(24);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, "animeav1-sword-ii");

  // Keep the same identity when only the saved release remains available.
  c.state.bootstrapReleases = [card];
  c.state.av1Latest = [];
  [card] = c.buildLatestEpisodesList(24);
  assert.equal(card.id, "animeav1-sword-ii");

  // A full-catalog arrival wins over the earlier franchise alias in the index.
  const canonical = { ...card, id: "source-animetv-api-animeav1-sword-ii" };
  c.state.shows = [previous, canonical];
  c.state.av1Latest = [item];
  [card] = c.buildLatestEpisodesList(24);
  assert.equal(card.id, canonical.id);
});

test("published source episodes override only stale future status metadata", () => {
  const c = vm.createContext({ Date });
  vm.runInContext(
    section(client, "function effectiveShowStatus(", "function matchesLibraryAdvancedFilters("),
    c
  );
  assert.equal(c.effectiveShowStatus({ status: "NOT_YET_RELEASED", sourceEpisodeCount: 3 }), "RELEASING");
  assert.equal(c.effectiveShowStatus({ status: "UPCOMING", lastEpisodeAt: "2026-09-01T00:00:00Z" }), "RELEASING");
  assert.equal(c.effectiveShowStatus({ status: "NOT_YET_RELEASED" }), "NOT_YET_RELEASED");
  assert.equal(c.effectiveShowStatus({ status: "FINISHED", sourceEpisodeCount: 12 }), "FINISHED");
});

test("relation-only seasons inherit a marked TMDB franchise id", () => {
  const c = vm.createContext({});
  vm.runInContext(
    section(server, "function buildArtworkIdentityIndex(", "function readScrapedRegularCatalogItems("),
    c
  );
  const artwork = {
    "anilist-108268": {
      anilistId: 108268,
      malId: 39468,
      metadataCover: "season-one.jpg",
      canonicalSeasonNumber: 1,
      meta: { year: 2019, episodes: 14 }
    },
    "anilist-171110": {
      anilistId: 171110,
      malId: 57466,
      tmdbId: 91768,
      canonicalSeasonNumber: 4
    }
  };
  const [older] = c.enrichFranchiseSeasonEntries(
    [{ anilistId: 108268, title: "Honzuki no Gekokujou", episodes: 14 }],
    artwork,
    c.buildArtworkIdentityIndex(artwork),
    artwork["anilist-171110"]
  );
  assert.equal(older.tmdbId, 91768);
  assert.equal(older.tmdbFranchiseFallback, true);
  assert.equal(older.tmdbFranchiseCarrierSeason, 4);
  assert.equal(older.image, "season-one.jpg");
});

test("late episode metadata cannot cross from one canonical season into another", () => {
  const c = vm.createContext({
    mergeAiredEpisodeMetadata() {},
    parseEpisodeNumber: (value) => Number(value),
    SeasonNormalization: { parseTitle: () => ({ seasonNumber: null }) }
  });
  vm.runInContext(
    section(client, "function usesContinuousGlobalEpisodeMetadata(", "function mergeAiredEpisodeMetadata("),
    c
  );
  const show = { anilistId: 200, malId: 300, banner: "", streamingEpisodesByNum: {} };
  const stale = {
    anilistId: 100,
    malId: 150,
    banner: "stale-season.jpg",
    episodes: [{ episode: 2, title: "Wrong season" }]
  };
  assert.equal(c.applyAniListExtras(show, stale), false);
  assert.equal(show.banner, "");
  assert.deepEqual(show.streamingEpisodesByNum, {});

  const matching = {
    anilistId: 200,
    malId: 300,
    banner: "current-season.jpg",
    episodes: [{ episode: 2, title: "Current season" }]
  };
  assert.equal(c.applyAniListExtras(show, matching), true);
  assert.equal(show.banner, "current-season.jpg");
  assert.equal(show.streamingEpisodesByNum[2].title, "Current season");
  assert.match(client, /zenkaitv:show-extras:v3:/);

  const sequel = {
    anilistId: 178789,
    malId: 59193,
    title: "Mushoku Tensei III: Isekai Ittara Honki Dasu",
    seasonNumber: 3,
    canonicalSeasonNumber: 3,
    isFranchiseEntry: true,
    streamingEpisodesByNum: { 2: { title: "Wrong Season 1 title" } }
  };
  assert.equal(c.applyAniListExtras(sequel, {
    anilistId: 178789,
    malId: 59193,
    episodes: [{ episode: 2, title: "Howl, Mad Dog" }]
  }), true);
  assert.equal(sequel.streamingEpisodesBySeasonNum[3][2].title, "Howl, Mad Dog");
  assert.equal(sequel.streamingEpisodesByNum[2].title, "Wrong Season 1 title");
});

test("cached canonical metadata cannot mutate the selected title into another season", () => {
  const c = vm.createContext({});
  vm.runInContext(
    section(client, "function canonicalMetadataIdentityMatches(", "async function hydrateCanonicalAnimeMetadata("),
    c
  );
  const selected = { anilistId: 146065, malId: 51179, title: "Season 2" };
  const staleSeason = {
    media: { id: 178789, idMal: 59193, title: { romaji: "Season 3" } },
    jikan: { mal_id: 59193 }
  };
  assert.equal(c.applyCanonicalAnimeMetadata(selected, staleSeason), false);
  assert.deepEqual(selected, { anilistId: 146065, malId: 51179, title: "Season 2" });
  assert.match(client, /zenkaitv:anime-metadata:v2:/);
});

function newReleaseMetadataHarness(fetchImpl = async () => ({ ok: false })) {
  const cache = new Map();
  const calls = [];
  const utils = readFileSync(new URL("../js/utils.js", import.meta.url), "utf8");
  const c = vm.createContext({
    state: { shows: [] },
    localStorage: { removeItem() {} },
    ANIME_METADATA_CACHE_PREFIX: "fixture:",
    readAnimeMetadataCache: key => cache.get(key),
    writeAnimeMetadataCache: (key, value) => cache.set(key, value),
    normalizeTitle: value => String(value).toLowerCase(),
    hqImage: value => value,
    effectiveShowStatus: show => show.status,
    URL,
    location: { origin: "https://app.test", href: "https://app.test/" },
    fetchWithTimeout: async url => { calls.push(url); return fetchImpl(url); }
  });
  vm.runInContext([
    section(utils, "const metadataJsonCache =", "async function fetchWithRetry("),
    section(utils, "function extractSeasonNumber(", "function pickGenre("),
    section(utils, "function cleanDescription(", "function ").trim(),
    section(client, "function animeTitleCandidates(", "function findAniPubShowForTitle("),
    section(client, "function canonicalMetadataTitleKey(", "// Non-blocking TMDB image enrichment.")
  ].join("\n"), c);
  return { c, calls, cache };
}

const newSwordSeason = {
  id: 159042, idMal: 53913, format: "TV", seasonYear: 2026,
  title: { romaji: "Tensei Shitara Ken Deshita 2nd Season", english: "Reincarnated as a Sword Season 2" },
  description: "The second season of Tensei Shitara Ken Deshita.",
  bannerImage: "https://art.example/sword-season-2.jpg",
  coverImage: { extraLarge: "https://art.example/sword-season-2-poster.jpg" },
  genres: ["Fantasy"]
};

test("fresh release metadata matches Roman seasons without accepting season one", () => {
  const { c } = newReleaseMetadataHarness();
  const show = { title: "Tensei shitara Ken deshita II" };
  assert.ok(c.canonicalMetadataCandidateScore(show, newSwordSeason) >= 100);
  assert.equal(c.canonicalMetadataCandidateScore(show, {
    ...newSwordSeason, id: 139587, title: { romaji: "Tensei Shitara Ken Deshita" }
  }), 0);
  assert.equal(c.canonicalMetadataCandidateScore({ title: "Tensei Shitara Ken Deshita" }, newSwordSeason), 0);
  assert.equal(c.canonicalMetadataCandidateScore({ title: "Tensei Shitara Ken Deshita" }, {
    ...newSwordSeason, synonyms: ["Tensei Shitara Ken Deshita"]
  }), 0, "a generic franchise synonym cannot override the canonical season number");
  assert.equal(c.canonicalMetadataCandidateScore({ title: "Unrelated New Anime II" }, newSwordSeason), 0);
});

test("numbered films require the exact subtitle and movie format", () => {
  const { c } = newReleaseMetadataHarness();
  const show = { title: "Mononoke Movie 3: Hebigami" };
  const movie = { id: 179874, format: "MOVIE", title: { romaji: "Mononoke: Hebigami" } };
  assert.ok(c.canonicalMetadataCandidateScore(show, movie) >= 100);
  assert.equal(c.canonicalMetadataCandidateScore(show, { ...movie, format: "TV" }), 0);
  assert.equal(c.canonicalMetadataCandidateScore(show, { ...movie, title: { romaji: "Mononoke" } }), 0);
  assert.equal(c.canonicalMetadataCandidateScore(show, { ...movie, title: { romaji: "Mononoke Movie 2: Hebigami" } }), 0);
  assert.equal(c.canonicalMetadataCandidateScore(show, { ...movie, title: { romaji: "Mononoke: Karakasa" } }), 0);
  assert.ok(c.canonicalMetadataCandidateScore({ title: "Mononoke Movie III: Hebigami" }, movie) >= 100);
});

test("cached unnumbered metadata cannot overwrite a fresh sequel with no ids yet", () => {
  const { c } = newReleaseMetadataHarness();
  const show = { id: "animeav1-new-title-ii", title: "New Title II" };
  assert.equal(c.applyCanonicalAnimeMetadata(show, {
    media: { id: 10, title: { romaji: "New Title" }, description: "Wrong season" }
  }), false);
  assert.equal(show.anilistId, undefined);
  assert.equal(show.description, undefined);
});

test("fresh releases reuse successful metadata without render or reopen fetches", async () => {
  const { c, calls } = newReleaseMetadataHarness(async url => ({ ok: true, json: async () =>
    url.includes("anilist/search") ? { results: [
      { ...newSwordSeason, id: 139587, title: { romaji: "Tensei Shitara Ken Deshita" } },
      newSwordSeason
    ] } : { unavailable: true }
  }));
  const show = { id: "animeav1-tensei-shitara-ken-deshita-ii", title: "Tensei shitara Ken deshita II", sourceEpisodeIds: [1] };
  await c.hydrateCanonicalAnimeMetadata(show);
  assert.equal(show.anilistId, 159042);
  assert.equal(show.banner, newSwordSeason.bannerImage);
  assert.equal(show.description, newSwordSeason.description);
  assert.equal(show.id, "animeav1-tensei-shitara-ken-deshita-ii");
  assert.deepEqual(show.sourceEpisodeIds, [1]);
  assert.equal(calls.length, 2);
  await c.hydrateCanonicalAnimeMetadata(show);
  const reopened = { id: show.id, title: "Tensei shitara Ken deshita II" };
  await c.hydrateCanonicalAnimeMetadata(reopened);
  assert.equal(calls.length, 2, "successful reopen reads the existing metadata cache");
  assert.equal(reopened.anilistId, 159042);
});

test("Jikan search artwork and synopsis survive a failed full-details request", async () => {
  const jikan = { mal_id: 10, title: "Fixture Season 2", type: "TV", year: 2026,
    synopsis: "A complete synopsis for the new season.", images: { jpg: { large_image_url: "https://art.example/fixture.jpg" } } };
  const { c, calls } = newReleaseMetadataHarness(async url => ({ ok: true, json: async () =>
    url.includes("jikan/search") ? { data: [jikan] } : { unavailable: true }
  }));
  const show = { title: "Fixture II", image: "https://provider.example/tiny.jpg" };
  await c.hydrateCanonicalAnimeMetadata(show);
  assert.equal(show.malId, 10);
  assert.equal(show.description, jikan.synopsis);
  assert.equal(show.coverImageLarge, jikan.images.jpg.large_image_url);
  assert.equal(show.format, "TV");
  assert.equal(show.year, 2026);
  assert.equal(calls.length, 3);
});

test("episode rows keep title artwork as a fallback when an episode still is unpublished", () => {
  assert.match(client, /const finalEpImgSrc = deliveredEpFallbacks\[0\] \|\| "";/);
  assert.match(client, /isFallback \? " is-fallback"/);
  assert.match(client, /cleanFallback\(tmdbStill\)/);
});

test("local-only retired files cannot change the production catalog total", async () => {
  const results = [];
  const headers = [];
  for (const hasRetiredFile of [false, true]) {
    let retiredReads = 0;
    const c = vm.createContext({
      readUnderHentaiCatalog: () => ({ items: [{ slug: "fixture", title: "Fixture" }], excludedForSafety: 1 }),
      loadLiveUnderHentaiCatalog: async () => [],
      readVeoHentaiCatalog: () => { retiredReads++; return { items: hasRetiredFile ? [{ slug: "retired" }] : [] }; },
      prepareVeoHentaiSnapshotItem: item => item,
      applyUnderHentaiPortraitArtwork: item => item,
      decodeUnderHentaiImage: value => value,
      chooseUnderHentaiDisplayImage: value => value,
      getUnderHentaiArtwork: () => ({ screenshots: [], backgroundArtwork: "" }),
      UNDERHENTAI_LIVE_CATALOG_ENABLED: false,
      sendJson: (_response, payload, _status, responseHeaders) => {
        results.push(payload);
        headers.push(responseHeaders);
      },
      log() {}
    });
    vm.runInContext(section(server, "async function handleUnderHentaiCatalog(", "function readXmlValue("), c);
    await c.handleUnderHentaiCatalog(new URL("http://fixture/catalog"), {});
    assert.equal(retiredReads, 0);
  }
  assert.deepEqual(results.map(result => result.count), [1, 1]);
  assert.deepEqual(results.map(result => result.excludedForSafety), [1, 1]);
  for (const responseHeaders of headers) {
    assert.equal(responseHeaders["Cache-Control"], "public, max-age=60, s-maxage=300, stale-while-revalidate=600");
    assert.equal(responseHeaders["Vercel-CDN-Cache-Control"], "public, s-maxage=300, stale-while-revalidate=600");
  }
  assert.match(client, /multi-source-v16-series-aliases/, "retired browser snapshots must not be restored after upgrading");
});

test("catalog cold builds reuse the bundled snapshot instead of fan-out metadata calls", () => {
  const build = section(server, "async function buildCatalogPayload()", "async function handleCatalog(");
  assert.match(build, /readScrapedRegularCatalogItems\(\)/);
  assert.doesNotMatch(build, /await fetchAnimeAv1LatestEpisodes\(\)/);
  assert.match(build, /animeAv1LatestCache/);
  assert.doesNotMatch(build, /fetchAniListTrending\(/);
  assert.doesNotMatch(build, /fetchJikanPages\(/);
  assert.doesNotMatch(build, /animeAv1RowsMissingFromScrape\(/);
});

test("catalog omits scrape timestamps but keeps playback inventory", () => {
  const c = vm.createContext({});
  vm.runInContext(section(server, "function compactCatalogPayload(", "function findArtworkDescription("), c);
  const item = {
    id: "animeav1-fixture",
    lastScrapedAt: "2026-09-17T00:00:00Z",
    sourceEpisodeIds: [1, 2],
    sourceInventoryCheckedAt: "2026-09-17T00:00:00Z",
    description: "Short synopsis"
  };
  const compact = c.compactCatalogPayload({ ok: true, count: 1, items: [item] });
  assert.equal(compact.items[0].lastScrapedAt, undefined);
  assert.deepEqual(Array.from(compact.items[0].sourceEpisodeIds), [1, 2]);
  assert.equal(compact.items[0].sourceInventoryCheckedAt, item.sourceInventoryCheckedAt);
  assert.equal(compact.items[0].description, item.description);
  assert.equal(item.lastScrapedAt, "2026-09-17T00:00:00Z");
});

test("franchise chains carry short synopses only for seasons with their own row", () => {
  const c = vm.createContext({});
  vm.runInContext(section(server, "function catalogDescriptionPreview(", "function findArtworkDescription("), c);
  const long = "word ".repeat(200).trim();
  const chain = [{ anilistId: 1, description: long }, { malId: 2, description: long }, { anilistId: 9, malId: null, description: long }, { anilistId: 1, description: "Short" }];
  const items = [{ id: "a", anilistId: 1, description: long, franchiseSeasons: chain }, { id: "b", malId: "2" }];
  const [row, plain] = c.compactCatalogPayload({ items }).items;
  assert.ok(row.description.length <= 321 && row.description.endsWith("…"));
  const texts = Array.from(row.franchiseSeasons, (entry) => entry.description);
  assert.equal(texts[0], row.description);
  assert.equal(texts[1], row.description);
  assert.equal(texts[2], long, "nothing else can supply this one");
  assert.equal(texts[3], "Short");
  assert.equal(plain.description, undefined);
  assert.equal(chain[0].description, long, "the source rows are not modified");
});

test("closing a detail page leaves a token that pending redraws can put in a string", () => {
  const body = section(client, "function closeShow(", "state.playIntent = false;");
  assert.doesNotMatch(body, /Symbol\(/);
  assert.match(body, /const closeToken = `watch-close:\$\{closeShow\.count\}`/);
});

test("baked schedule enrichment cannot downgrade a newly persisted provider release", () => {
  const item = { id: "animeav1-neutral", title: "Neutral", source: "AnimeAV1",
    sourceInventoryChecked: true, sourceEpisodeIds: [1, 2, 3, 4], sourceEpisodeCount: 4,
    sourcePlayableEpisodeCount: 4, lastEpisodeAt: "2026-10-09T12:30:30.205Z" };
  const c = vm.createContext({ Date, JSON, root: "/neutral", path: { join: (...parts) => parts.join("/") },
    fs: { readFileSync: () => JSON.stringify({ items: [item] }) },
    applyRegularSourceFallback: value => value,
    readArtworkMap: () => ({}),
    readAiringMap: () => ({ [item.id]: { sourceEpisodeCount: 3, lastEpisodeAt: "2026-10-02T12:30:00Z" } }),
    buildArtworkIdentityIndex: () => ({ byAniList: new Map(), byMal: new Map() }),
    mergeExactArtworkRecords: () => ({}) });
  vm.runInContext(section(server, "function readScrapedRegularCatalogItems(", "function handleScrapedCatalog("), c);
  const [row] = c.readScrapedRegularCatalogItems();
  assert.equal(row.sourceEpisodeCount, 4);
  assert.equal(row.lastEpisodeAt, item.lastEpisodeAt);
  assert.deepEqual(Array.from(row.sourceEpisodeIds), [1, 2, 3, 4]);
});

test("catalog reads have a separate shared-IP limit without lifting other API limits", () => {
  const c = vm.createContext({
    Date,
    Map,
    rateLimitBuckets: new Map(),
    RATE_LIMIT_API_MAX_REQUESTS: 120,
    RATE_LIMIT_MEDIA_MAX_REQUESTS: 1800,
    RATE_LIMIT_WINDOW_MS: 60000,
    RATE_LIMIT_MAX_REQUESTS: 240
  });
  vm.runInContext(section(server, "function checkRateLimit(", "async function prewarmAllSources("), c);
  const request = { headers: { "x-forwarded-for": "203.0.113.10" } };
  const catalog = new URL("https://app.test/api/catalog");
  const generic = new URL("https://app.test/api/resolve");
  const catalogResults = Array.from({ length: 300 }, () => c.checkRateLimit(request, catalog));
  const genericResults = Array.from({ length: 121 }, () => c.checkRateLimit(request, generic));
  assert.equal(catalogResults.every((result) => result.allowed), true);
  assert.equal(genericResults.slice(0, 120).every((result) => result.allowed), true);
  assert.equal(genericResults[120].allowed, false);
});

test("one hundred identical catalog requests share one cold build", async () => {
  let builds = 0;
  let releaseBuild;
  const buildGate = new Promise((resolve) => { releaseBuild = resolve; });
  const c = vm.createContext({
    Date,
    catalogResponseCache: null,
    catalogResponseInflight: null,
    CATALOG_RESPONSE_TTL_MS: 600000,
    CATALOG_RESPONSE_CACHE_HEADERS: { "Cache-Control": "public, s-maxage=600" },
    buildCatalogPayload: async () => { builds += 1; return buildGate; },
    compactCatalogPayload: (payload) => payload,
    sendJson: (response, body, status = 200, headers = {}) => Object.assign(response, { body, status, headers }),
    log() {}
  });
  vm.runInContext(section(server, "const catalogGzipCache =", "async function handleSourceProxy("), c);

  const responses = Array.from({ length: 100 }, () => ({}));
  const requests = responses.map((response) => c.handleCatalog(response));
  await Promise.resolve();
  assert.equal(builds, 1);
  releaseBuild({ ok: true, count: 1, items: [{ id: "fixture" }] });
  await Promise.all(requests);
  assert.equal(responses.every((response) => response.status === 200 && response.body.count === 1), true);

  const cached = {};
  await c.handleCatalog(cached);
  assert.equal(builds, 1);
  assert.equal(cached.body.cached, true);
});

test("browser fetch deduplication clones responses for one hundred consumers", async () => {
  let requests = 0;
  let clones = 0;
  let releaseFetch;
  const response = { clone: () => ({ cloneId: ++clones }) };
  const c = vm.createContext({
    Map,
    Promise,
    fetch: () => {
      requests += 1;
      return new Promise((resolve) => { releaseFetch = () => resolve(response); });
    }
  });
  vm.runInContext(section(client, "const _inflightFetch = new Map();", "let visibleMetadataWarmGeneration"), c);

  const consumers = Array.from({ length: 100 }, () => c.fetchDeduped("/api/anilist/media?id=1"));
  assert.equal(requests, 1);
  releaseFetch();
  const results = await Promise.all(consumers);
  assert.equal(clones, 100);
  assert.equal(new Set(results.map((item) => item.cloneId)).size, 100);
});

test("identical visible-card warmups share one run and baked cards need no upstream metadata", async () => {
  const calls = [];
  const raw = { id: "missing-metadata", title: "Fixture" };
  const baked = { id: "baked", title: "Baked" };
  const c = vm.createContext({
    state: { activeShow: null, route: "home", shows: [raw, baked] },
    visibleMetadataWarmGeneration: 0,
    visibleMetadataWarmActiveKey: "",
    _deferredMetadataWarm: null,
    HOME_INITIAL_CARD_LIMIT: 4,
    getShowKey: (show) => show.id,
    buildLatestEpisodesList: () => [raw, baked],
    hasBakedCanonicalMetadata: (show) => show === baked,
    hydrateCanonicalAnimeMetadata: async () => { calls.push("canonical"); },
    fetchAniListShowExtras: async () => { calls.push("extras"); },
    enrichTmdbImages: async () => { calls.push("tmdb"); },
    isAniPubShow: () => false,
    isJimovShow: () => false,
    enrichShowFromAllSources: async () => {},
    hydrateShowAniListFranchise: async () => {},
    hydrateAnimeAv1Slug: async () => {},
    applyTmdbEpisodeMetadata() {},
    dedupeCatalogShows: () => false,
    render() {}, renderCatalogInSteps: async () => {},
    Date, Promise, Map
  });
  vm.runInContext(section(client, "function warmVisibleShowMetadata(", "// Defer the visible-metadata warm"), c);
  c.warmVisibleShowMetadata([raw, baked], 4);
  c.warmVisibleShowMetadata([raw, baked], 4);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter((call) => call === "canonical").length, 1);
  assert.equal(baked._metadataPreloadComplete, true);
});

test("startup catalog updates share an idle slot and read the current releases when it runs", () => {
  const loads = [], timers = [], idle = [], warmed = [];
  let current = ["cached"], reads = 0;
  const c = vm.createContext({
    document: { readyState: "loading" },
    window: {
      addEventListener: (_event, fn) => loads.push(fn),
      setTimeout: fn => timers.push(fn),
      requestIdleCallback: fn => idle.push(fn)
    },
    latestMetadataWarmScheduled: false, HOME_INITIAL_CARD_LIMIT: 12,
    buildLatestEpisodesList: () => { reads++; return current; },
    warmVisibleShowMetadata: (shows, limit) => warmed.push([shows, limit])
  });
  vm.runInContext(section(client, "function scheduleVisibleMetadataWarm(", "function warmTioAnimeSlugCatalog("), c);
  c.scheduleVisibleMetadataWarm();
  c.scheduleVisibleMetadataWarm();
  assert.equal(loads.length, 1);
  loads.shift()();
  c.document.readyState = "complete";
  c.scheduleVisibleMetadataWarm();
  assert.equal(timers.length, 1);
  timers.shift()();
  current = ["latest"];
  assert.equal(reads, 0);
  idle.shift()();
  assert.deepEqual(warmed, [[current, 12]]);
  c.scheduleVisibleMetadataWarm();
  c.scheduleVisibleMetadataWarm(["specific"], 1);
  assert.equal(timers.length, 2);
  timers.splice(0).forEach(fn => fn());
  idle.splice(0).forEach(fn => fn());
  assert.equal(reads, 2);
  assert.deepEqual(warmed[2], [["specific"], 1]);
});

test("generic upstream retries stop on 429 and honor Retry-After", async () => {
  let calls = 0;
  let waits = 0;
  const c = vm.createContext({
    fetchWithTimeout: async () => {
      calls++;
      return { ok: false, status: 429, headers: { get: () => "10" }, body: { cancel: async () => {} } };
    },
    wait: async () => { waits++; },
    Date
  });
  vm.runInContext(section(server, "function parseRetryAfterMs(", "async function fetchAniListJson("), c);
  vm.runInContext(section(server, "async function fetchWithRetry(", "async function fetchWithTimeout("), c);
  await assert.rejects(c.fetchWithRetry("https://upstream.test", {}, 3), (error) => {
    assert.equal(error.status, 429);
    assert.equal(error.retryAfterMs, 10000);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(waits, 0);
});

test("airing enrichment never downloads the full catalog twice", () => {
  const enrichment = section(client, "async function enrichCatalogAiringData(", "async function loadExternalSources(");
  assert.match(enrichment, /state\.shows/);
  assert.doesNotMatch(enrichment, /fetchWithTimeout\(["']\/api\/catalog/);
});

test("shared metadata cache lifetimes match the production policy", () => {
  const aniMedia = section(server, "const ANILIST_MEDIA_CACHE_HEADERS", "const ANILIST_SEARCH_CACHE_HEADERS");
  const aniSearch = section(server, "const ANILIST_SEARCH_CACHE_HEADERS", "const ANILIST_AIRING_CACHE_HEADERS");
  const aniAiring = section(server, "const ANILIST_AIRING_CACHE_HEADERS", "const ANILIST_UNAVAILABLE_CACHE_HEADERS");
  const tmdbTv = section(server, "const TMDB_TV_CACHE_HEADERS", "const TMDB_SEASON_CACHE_HEADERS");
  assert.match(aniMedia, /s-maxage=86400/);
  assert.match(aniSearch, /s-maxage=3600/);
  assert.match(aniAiring, /s-maxage=600/);
  assert.match(tmdbTv, /s-maxage=43200/);
  assert.match(server, /JIKAN_FULL_CACHE[\s\S]*?s-maxage=86400/);
  assert.match(server, /JIKAN_EPISODES_CACHE[\s\S]*?s-maxage=21600/);
  assert.match(server, /ANILIST_UNAVAILABLE_CACHE_HEADERS[\s\S]*?s-maxage=60/);
  assert.match(server, /JIKAN_UNAVAILABLE_CACHE[\s\S]*?s-maxage=60/);
  assert.match(server, /stale-if-error=604800/);
});

test("one hundred identical TMDB TV reads share one upstream request", async () => {
  let calls = 0;
  let releaseFetch;
  const gate = new Promise((resolve) => { releaseFetch = resolve; });
  const c = vm.createContext({
    Date,
    TMDB_AVAILABLE: true,
    TMDB_CACHE_TTL_MS: 604800000,
    TMDB_TV_CACHE_HEADERS: { "Cache-Control": "public, s-maxage=43200" },
    METADATA_STALE_CACHE_HEADERS: { "Cache-Control": "public, s-maxage=60" },
    tmdbTvCache: new Map(),
    tmdbInflight: new Map(),
    tmdbFetch: async () => { calls += 1; return gate; },
    sendJson: (response, body, status = 200, headers = {}) => Object.assign(response, { body, status, headers }),
    log() {}
  });
  vm.runInContext(section(server, "function coalesceInflight(", "function parseRetryAfterMs("), c);
  vm.runInContext(section(server, "async function handleTmdbTv(", "async function handleTmdbSeason("), c);

  const responses = Array.from({ length: 100 }, () => ({}));
  const requests = responses.map((response) => c.handleTmdbTv(new URL("https://app.test/api/tmdb/tv?id=1399"), response));
  await Promise.resolve();
  assert.equal(calls, 1);
  releaseFetch({ id: 1399, name: "Fixture", seasons: [] });
  await Promise.all(requests);
  assert.equal(responses.every((response) => response.status === 200 && response.body.show.id === 1399), true);
});

test("TMDB TV treats a missing upstream id as a cacheable result", async () => {
  let calls = 0;
  const c = vm.createContext({
    Date,
    TMDB_AVAILABLE: true,
    TMDB_CACHE_TTL_MS: 604800000,
    TMDB_TV_CACHE_HEADERS: { "Cache-Control": "public, s-maxage=43200" },
    METADATA_STALE_CACHE_HEADERS: { "Cache-Control": "public, s-maxage=60" },
    tmdbTvCache: new Map(),
    tmdbInflight: new Map(),
    tmdbFetch: async () => { calls += 1; const error = new Error("TMDB HTTP 404"); error.status = 404; throw error; },
    sendJson: (response, body, status = 200, headers = {}) => Object.assign(response, { body, status, headers }),
    log() {}
  });
  vm.runInContext(section(server, "function coalesceInflight(", "function parseRetryAfterMs("), c);
  vm.runInContext(section(server, "async function handleTmdbTv(", "async function handleTmdbSeason("), c);

  const first = {};
  await c.handleTmdbTv(new URL("https://app.test/api/tmdb/tv?id=999999999"), first);
  assert.equal(first.status, 200);
  assert.equal(first.body.notFound, true);
  assert.equal(first.body.show, null);

  const second = {};
  await c.handleTmdbTv(new URL("https://app.test/api/tmdb/tv?id=999999999"), second);
  assert.equal(calls, 1);
  assert.equal(second.body.cached, true);
  assert.equal(second.body.notFound, true);
});

test("adult detail and Play share one lookup and a failed lookup can be retried", async () => {
  const show = { id: "fixture", episodes: [] };
  let calls = 0, finish, reject;
  const c = vm.createContext({
    state: { shows: [show] }, adultDetailFlights: new WeakMap(),
    AdultSourceRegistry: { get: () => ({ getDetails() {
      calls++;
      return new Promise((resolve, fail) => { finish = resolve; reject = fail; });
    } }) },
    isolateAdultSourceMetadata() {}, hydrateAdultCinematicArtwork: async () => {}
  });
  vm.runInContext(section(client, "async function hydrateAdultShowDetails(", "function syncAdultModeChrome("), c);
  const load = () => c.hydrateAdultShowDetails(show);
  const pending = [load(), load()];
  assert.equal(calls, 1);
  reject(new Error("temporary fixture failure"));
  assert.ok((await Promise.allSettled(pending)).every(r => r.status === "rejected"));
  const retry = load();
  assert.equal(calls, 2);
  finish({ episodes: [] });
  assert.equal(await retry, show);
  assert.equal(await load(), show);
  assert.equal(calls, 2);
});

test("adult episode list builds screenshot groups only when Gallery is opened", () => {
  const groups = section(client, "const adultEpisodeGalleryGroups", "// Chunking/pagination");
  let visited = 0;
  const c = vm.createContext({
    isAdultDetailShow: true, show: {}, playerWords: (english) => english,
    seasons: [{ season: 1, episodes: Array.from({ length: 24 }, () => ({
      screenshots: Array(8).fill("fixture.png")
    })) }],
    getSeasonDisplayTitle: () => "Season 1",
    episodeEntryTitle() { visited++; return "Fixture"; }
  });
  const count = tab => vm.runInContext('(() => { const tab = "' + tab + '"; ' + groups +
    'return adultEpisodeGalleryGroups.flatMap(g => g.screenshots).length; })()', c);
  assert.equal(count("episodes"), 0);
  assert.equal(visited, 0);
  assert.equal(count("gallery"), 192);
  assert.equal(visited, 24);
});

test("the full catalog is prepared in slices, keeps its order, and still works without scheduler.yield", async () => {
  const source = `${section(utils, "function yieldToPage(", "function normalizeTitle(")}\n${section(client, "async function fetchLocalMetadataCatalog(", "async function fetchExternalCatalog(")}`;
  const items = Array.from({ length: 40 }, (_, id) => ({ id, skip: id === 7 }));
  const run = async (scheduler) => {
    let now = 0;
    const c = vm.createContext({ ...(scheduler ? { scheduler } : {}), Date: { now: () => now },
      location: { protocol: "https:" }, LOCAL_METADATA_ENDPOINT: "/api/catalog",
      fetchWithTimeout: async () => Response.json({ items }),
      normalizeExternalShow: (item, _source, index) => { now += 5; return item.skip ? null : { id: item.id, index }; } });
    vm.runInContext(source, c);
    return Array.from(await c.fetchLocalMetadataCatalog(), (show) => [show.id, show.index]);
  };
  const expected = items.filter((item) => !item.skip).map((item) => [item.id, item.id]);
  let yields = 0;
  assert.deepEqual(await run({ yield: async () => { yields += 1; } }), expected);
  assert.equal(yields, 14); // one before the text is split, then one per slice
  assert.deepEqual(await run(null), expected);
});

test("Continue Watching holds its place before the first render, and only when it will appear", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const inline = html.match(/<script>(\(function\(\)\{try\{var p=localStorage\.getItem\("animetv-resume-positions"\).*?)<\/script>/)[1];
  const held = (map, adult = false) => {
    const attributes = {};
    vm.runInNewContext(inline, { document: { documentElement: { setAttribute: (k, v) => { attributes[k] = v; } } },
      localStorage: { getItem: (key) => key === "animetv-resume-positions" ? (map && JSON.stringify(map))
        : key === "zenkaitv:adult-mode:v1" && adult ? "1" : null } });
    return attributes["data-continue"] || "";
  };
  const started = { animeId: "a", progress: 20 };
  assert.equal(held({ a: started }), "regular");
  assert.equal(held({ a: { position: 12 } }), "regular");
  assert.equal(held(null), "");
  assert.equal(held({}), "");
  assert.equal(held({ a: { ...started, watched: true }, b: { progress: 95 }, c: { progress: 0 }, d: null }), "");
  assert.equal(held({ a: { ...started, animeId: "adult-1" } }), "", "the regular row stays hidden");
  assert.equal(held({ a: { ...started, animeId: "adult-1" } }, true), "adult");
  assert.equal(held({ a: started }, true), "", "the adult row stays hidden");
  // The held space is real, and the first render hands over to the row itself.
  assert.match(html, /:root\[data-continue="regular"\] body\[data-route="home"\] #continueWatching\.is-hidden,:root\[data-continue="adult"\] body\[data-route="home"\] #continueWatchingAdult\.is-hidden\{display:block;visibility:hidden;min-height:var\(--continue-height\)\}/);
  const removed = [];
  const c = vm.createContext({ state: { route: "home", shows: [] }, continueWatchingItems: () => [], document: {
    documentElement: { removeAttribute: (name) => removed.push(name) }, querySelector: () => null } });
  vm.runInContext(section(client, "function renderContinueWatching(", "\n}\n") + "\n}", c);
  c.renderContinueWatching();
  assert.deepEqual(removed, ["data-continue"]);
});

test("poster sizes match the drawn card, and the hidden Schedule never names a larger copy", () => {
  const card = section(client, "function cardTemplate(", "function renderCards(");
  assert.match(card, /\.replace\("\/w342\/", "\/w185\/"\)\} 185w, \$\{posterSrcSet\}/);
  const sizing = section(card, "let posterSrcSet", "const srcsetAttr");
  const smallest = (devicePixelRatio, art) => vm.runInNewContext(`${sizing}; posterSrcSet`, {
    window: { devicePixelRatio }, posterCandidates: [art], directAnimeAv1Cover: false, leadingPosterOptions: null,
    imageDeliverySrcSet: () => `${art} 342w, ${art.replace("w342", "w500")} 500w` }).split(", ")[0];
  const poster = "https://image.tmdb.org/t/p/w342/fixture.jpg";
  assert.equal(smallest(1, poster), "https://image.tmdb.org/t/p/w185/fixture.jpg 185w");
  for (const dense of [1.25, 1.5, 2, 3]) assert.equal(smallest(dense, poster), `${poster} 342w`, "a dense screen is never offered w185");
  assert.equal(smallest(1, "/api/image?src=fixture&w=280"), "/api/image?src=fixture&w=280 342w");
  assert.match(card, /"\(max-width: 760px\) 46vw, \(max-width: 900px\) 17\.5vw, \(max-width: 1024px\) 21vw, \(max-width: 1440px\) 11\.5vw, 14vw"/);
  const enrich = section(client, "async function enrichCatalogAiringData(", "function scheduleExternalSourcesLoad(");
  assert.match(enrich, /if \(state\.route === "schedule" && typeof renderSchedule === "function"\)/);
});

test("animations that never stop use only compositor properties", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  for (const name of ["logo-breathe", "logo-breathe-halo", "logo-shimmer", "section-dot-glow", "skeleton-sheen", "carousel-wait-sweep"]) {
    const body = css.match(new RegExp("@keyframes " + name + " \\{([\\s\\S]*?)\\r?\\n\\}"))[1];
    const properties = [...body.matchAll(/([a-z-]+)\s*:/g)].map((match) => match[1]);
    assert.ok(properties.length && properties.every((property) => property === "opacity" || property === "transform"), name);
  }
  // The rail moves only while a slide loads, and the closed splash not at all.
  assert.deepEqual(css.match(/[^\r\n]*\{\s*animation: carousel-wait-sweep/g).map((rule) => rule.split(" {")[0]),
    [".carousel-stage:is(.is-loading, .is-backdrop-loading) .carousel-wait-track::after"]);
  assert.match(css, /\.app-loader\.is-hidden \*::after \{\s*animation-play-state: paused !important;/);
});

test("nothing is fetched or stored that nobody will see", () => {
  // The hero waits while the tab is in the background or a detail page covers it.
  let advance, moves = 0;
  const c = vm.createContext({ carouselTimer: null, CAROUSEL_ADVANCE_MS: 7000, overlay: { hidden: true }, document: { hidden: false },
    carouselStage: { classList: { contains: () => false } },
    state: { route: "home", uiPreferences: { autoplayHero: true } }, moveCarousel: () => { moves += 1; },
    window: { clearInterval() {}, setInterval: (fn) => { advance = fn; } } });
  vm.runInContext(section(client, "function restartCarouselTimer(", "// ── Hero trailer playback"), c);
  c.restartCarouselTimer();
  advance();
  assert.equal(moves, 1);
  c.document.hidden = true;
  advance();
  assert.equal(moves, 1, "no slide loads in a background tab");
  c.document.hidden = false;
  c.overlay.hidden = false;
  advance();
  assert.equal(moves, 1);
  c.overlay.hidden = true;
  advance();
  assert.equal(moves, 2, "it carries on when the tab is back");

  const warm = section(client, "function warmVisibleShowMetadata(", "// Defer the visible-metadata warm");
  assert.match(warm, /enrichTmdbImages\(show, \{ refresh: false \}\)/, "warming a card must not load its episode pictures");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.deepEqual([...html.matchAll(/rel="preconnect" href="([^"]+)"([^>]*)/g)].map((match) => match[1] + match[2]), ["https://image.tmdb.org"]);
  assert.doesNotMatch(section(client, "function applyServerCatalog(", "function scheduleDeferredServerCatalogRefresh("), /writeResponseCache\(/);
});

// ── v1085: a quieter, lighter start ──────────────────────────────────────────

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("saving the default language reads the reply, so the request does not stay open", async () => {
  let read = 0;
  let offline = false;
  const c = vm.createContext({
    LANGUAGE_PREFERENCES_KEY: "language", localStorage: { setItem() {} },
    fetch: async () => {
      if (offline) throw new Error("offline");
      return { text: async () => { read += 1; return "{}"; } };
    }
  });
  vm.runInContext(section(utils, "function setDefaultLanguage(", "// ── Season grouping validation"), c);
  c.setDefaultLanguage();
  await settle();
  assert.equal(read, 1);
  offline = true;
  assert.equal(c.setDefaultLanguage("japanese", "spanish").subtitles, "spanish", "an unreachable server stays silent");
  await settle();
});

function bannerTimer(state = {}) {
  const classes = new Set();
  const h = { classes, tick: null, armed: 0, moves: 0, now: 5000 };
  h.c = vm.createContext({
    carouselTimer: null, CAROUSEL_ADVANCE_MS: 7000, overlay: { hidden: true }, document: { hidden: false },
    carouselStage: { classList: { contains: (name) => classes.has(name) } }, performance: { now: () => h.now },
    state: { route: "home", catalogTier: "full", uiPreferences: { autoplayHero: true }, ...state },
    moveCarousel: () => { h.moves += 1; },
    window: {
      clearInterval: (id) => { if (id === h.armed) h.tick = null; },
      setInterval: (fn) => { h.tick = fn; h.armed += 1; return h.armed; }
    }
  });
  vm.runInContext(section(client, "function restartCarouselTimer(", "// ── Hero trailer playback"), h.c);
  h.c.restartCarouselTimer();
  return h;
}

test("a slide's seven seconds start when its picture appears, and a missing picture holds it one turn at most", () => {
  const late = bannerTimer();
  late.classes.add("is-backdrop-loading");
  late.tick();
  assert.equal(late.moves, 0, "its picture is still on its way");
  late.classes.clear();
  late.c.carouselPictureShown();
  assert.equal(late.armed, 2, "the full seven seconds start again");
  late.tick();
  assert.equal(late.moves, 1);

  for (const waiting of ["is-backdrop-loading", "is-loading"]) {
    const missing = bannerTimer();
    missing.classes.add(waiting);
    missing.tick();
    missing.tick();
    assert.equal(missing.moves, 1, "a picture that never arrives cannot stop the banner");
  }
  const reveal = section(section(client, "function renderCarousel()", "let _carouselDotsHtml"), "const reveal = () => {", "if (typeof carouselBackdropImage.decode");
  assert.match(reveal, /carouselStage\.classList\.remove\("is-backdrop-loading"\);[\s\S]*?carouselPictureShown\(\);/);
  const remembered = section(client, "(function restoreHeroBackdrop() {", "// The splash used to");
  assert.match(remembered, /classList\.remove\("is-backdrop-loading"\);\s*clearCarouselBlurPlaceholder\(\);\s*signalAppLoader\("hero"\);\s*carouselPictureShown\(\);/, "the picture kept from the last visit counts too");
});

test("the banner starts moving once the full catalog is in or has failed, thirty seconds at most", () => {
  for (const tier of ["none", "bootstrap", "cache"]) {
    const h = bannerTimer({ catalogTier: tier });
    h.tick();
    h.tick();
    assert.equal(h.moves, 0, tier + " is replaced, and that puts the banner back on its first slide");
    h.now = 30001;
    h.tick();
    assert.equal(h.moves, 1, "bounded");
  }
  for (const tier of ["full", "fallback"]) {
    const h = bannerTimer({ catalogTier: tier });
    h.tick();
    assert.equal(h.moves, 1, tier);
  }
});

test("a pressed banner stays put when its picture arrives, and so does one that is switched off", () => {
  const pressed = bannerTimer();
  pressed.c.stopCarouselTimer();
  pressed.c.carouselPictureShown();
  assert.equal(pressed.tick, null);
  assert.equal(pressed.armed, 1);
  assert.match(client, /carouselStage\.addEventListener\("pointerdown", stopCarouselTimer, \{ passive: true \}\);/);
  pressed.c.restartCarouselTimer();
  assert.equal(pressed.armed, 2, "choosing a slide starts it again");

  const off = bannerTimer({ uiPreferences: { autoplayHero: false } });
  off.c.carouselPictureShown();
  assert.equal(off.armed, 0);
});

function deferredCatalog({ pending = () => false, route = "home", overlayHidden = true } = {}) {
  const h = { now: 0, timers: [], listeners: {}, startedAt: null };
  h.c = vm.createContext({
    document: { readyState: "complete" }, performance: { now: () => h.now }, overlay: { hidden: overlayHidden },
    state: { route, catalogTier: "full" }, carouselPicturePending: () => pending(h.now),
    timedRequest: async (_label, request) => request(), applyServerCatalog: async () => false,
    fetchLocalMetadataCatalog: async () => { h.startedAt ??= h.now; return []; },
    window: {
      addEventListener: (name, fn) => { h.listeners[name] = fn; }, removeEventListener() {},
      setTimeout: (fn, ms) => { h.timers.push({ fn, at: h.now + ms }); }
    }
  });
  vm.runInContext(section(client, "function scheduleDeferredServerCatalogRefresh(", "async function loadAnimeSources()"), h.c);
  h.c.scheduleDeferredServerCatalogRefresh();
  h.until = (time) => {
    for (;;) {
      h.timers.sort((a, b) => a.at - b.at);
      if (!h.timers.length || h.timers[0].at > time) break;
      const next = h.timers.shift();
      h.now = Math.max(h.now, next.at);
      next.fn();
    }
    h.now = time;
  };
  return h;
}

test("the full catalog lets the banner's first picture go first, for a few seconds at most", () => {
  const ready = deferredCatalog();
  ready.until(20000);
  assert.equal(ready.startedAt, 1500, "nothing to wait for");

  const slow = deferredCatalog({ pending: (now) => now < 3000 });
  slow.until(20000);
  assert.ok(slow.startedAt >= 3000 && slow.startedAt <= 3300, `after the picture: ${slow.startedAt}`);

  const never = deferredCatalog({ pending: () => true });
  never.until(20000);
  assert.ok(never.startedAt > 5000 && never.startedAt <= 6800, `bounded: ${never.startedAt}`);

  for (const elsewhere of [{ route: "library" }, { overlayHidden: false }]) {
    const h = deferredCatalog({ pending: () => true, ...elsewhere });
    h.until(20000);
    assert.equal(h.startedAt, 1500, "no banner on screen");
  }
  const visitor = deferredCatalog({ pending: () => true });
  visitor.until(1600);
  visitor.listeners.pointerdown();
  assert.equal(visitor.startedAt, 1600, "a visitor who acts gets the catalog at once");
});

// The catalog install as the page runs it. `onYield` is where clicks get in.
function catalogInstall({ shows, open = null, route = "home", adultMode = false, onYield = () => {} }) {
  const h = { steps: [] };
  h.c = vm.createContext({
    state: { route, catalogTier: "bootstrap", apiStatus: {}, shows, activeShow: open }, _carouselPaintedId: "painted",
    AdultMode: { isEnabled: () => adultMode, isAdultContent: (show) => Boolean(show.adult) },
    mergeShows: (items) => { h.steps.push("merge"); return [...items]; },
    mergeShowsInSteps: async (items) => h.c.mergeShows(items),
    prepareDiscoverRails: async () => {},
    buildCatalogKeyIndex: (list) => { h.steps.push("index"); h.indexed = list; },
    yieldToViewer: async () => { h.steps.push("yield"); onYield(h.c.state, h.steps.filter((step) => step === "yield").length); },
    reconcileAnimeAv1LatestInventory: () => { h.steps.push("swap"); }, _render: () => { h.steps.push("draw"); },
    window: { setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame: () => 1 },
    invalidateScheduleData() {}, scheduleAiringEnrichment() {}, signalAppLoader() {}, resetCarouselIndexForFreshCatalog() {},
    setSourceStatus() {}, catalogStatusLabel: () => "", scheduleVisibleMetadataWarm() {}, scheduleHomeRailExpansion() {}
  });
  vm.runInContext([
    section(client, "async function prepareRegularCatalog(", "function regularCatalogSnapshot("),
    `async ${section(client, "function applyServerCatalog(", "function scheduleDeferredServerCatalogRefresh(")}`,
    section(client, "let _renderTimer = 0;", "function _render() {")
  ].join("\n"), h.c);
  return h;
}

test("the full catalog is made ready on the side, then swapped in and drawn in one go", async () => {
  const drawn = [{ id: "drawn" }];
  // A click between two steps opens the card it hit, so its title must still be there.
  const h = catalogInstall({ shows: drawn, onYield: (state) => assert.equal(state.shows, drawn, "cards and list belong together") });
  assert.equal(await h.c.applyServerCatalog([]), false);
  assert.deepEqual(h.steps, []);
  assert.equal(await h.c.applyServerCatalog([{ id: "a" }]), true);
  assert.deepEqual(h.steps, ["yield", "merge", "yield", "index", "yield", "swap", "draw"], "merged once, nothing between the swap and the drawing");
  assert.equal(h.indexed, h.c.state.shows, "the drawing finds the index ready");
  assert.equal(h.c.state.catalogTier, "full");
  assert.equal(h.c.state.isLoadingCatalog, false);
  assert.equal(client.match(/if \(await applyServerCatalog\(serverCatalog\)\) return;/g).length, 2);

  // The page was drawn a moment ago, so an ordinary render() would wait.
  const busy = catalogInstall({ shows: drawn });
  busy.c.render();
  await busy.c.applyServerCatalog([{ id: "a" }]);
  assert.deepEqual(busy.steps.slice(-2), ["swap", "draw"]);

  const library = catalogInstall({ shows: drawn, route: "library" });
  await library.c.applyServerCatalog([{ id: "a" }]);
  assert.deepEqual(library.steps, ["yield", "merge", "yield", "yield", "swap", "draw"], "only the home rows need the index");
  const adult = catalogInstall({ shows: drawn, adultMode: true });
  await adult.c.applyServerCatalog([{ id: "a" }]);
  assert.deepEqual(adult.steps, ["merge", "swap", "yield", "yield", "draw"], "the 18+ side installs it as before");
  const covered = catalogInstall({ shows: drawn, open: { id: "elsewhere" } });
  covered.c.catalogShowsShareIdentity = () => false;
  await covered.c.applyServerCatalog([{ id: "a" }]);
  assert.deepEqual(covered.steps.slice(-2), ["swap", "draw"], "a title that is closing still counts as open, and the cards behind it are next");
});

test("new details of the listed titles are drawn in steps that give the page back", async () => {
  for (const [where, steps, why] of [
    [{}, ["yield", "index", "yield", "draw"], "the index is ready before the home rows draw"],
    [{ route: "library" }, ["yield", "yield", "draw"], "only the home rows need the index"],
    [{ adultMode: true }, ["yield", "yield", "draw"], "the adult side has rows of its own"]
  ]) {
    const h = catalogInstall({ shows: [{ id: "a" }], ...where });
    await h.c.renderCatalogInSteps();
    assert.deepEqual(h.steps, steps, why);
  }
});

test("a title that is open during the install does not cost a second index", async () => {
  let reads = 0;
  // Opened from a feed card: only the open row knows this source slug.
  const open = { id: "feed-row", anilistId: 1, title: "Feed Name", _av1Slug: "source-slug" };
  const h = catalogInstall({ shows: [open], open });
  Object.assign(h.c, {
    normalizeSearchText: (value) => String(value || "").toLowerCase(), getShowTitle: (show) => { reads += 1; return show.title; },
    catalogShowsShareIdentity: (left, right) => left.anilistId === right.anilistId
  });
  vm.runInContext(section(client, "function av1Key(", "function makeAv1OnlyShow("), h.c);
  await h.c.applyServerCatalog([{ id: "catalog-row", anilistId: 1, title: "Catalog Name" }, { id: "b", anilistId: 2, title: "Other" }]);
  assert.equal(h.c.state.activeShow, open);
  assert.equal(h.c.state.shows[0], open, "page and list keep one object");
  assert.equal(reads, 3, "two rows of the new list and the open one, each once");
  const index = h.c.buildCatalogKeyIndex();
  assert.equal(reads, 3, "the index made ready on the side is still the one in use");
  assert.equal(index.get("catalogname"), open);
  assert.equal(index.get("sourceslug"), open, "or the feed would add a second card for this title");
  assert.equal(index.get("other"), h.c.state.shows[1]);
});

test("the picture kept from the last visit starts the slide's time once it is decoded", async () => {
  const visit = (memo, mode = null) => {
    const h = { shown: 0, run: {}, classes: new Set() };
    const image = h.image = { dataset: {}, naturalWidth: 1920, src: "", classList: { add() {}, remove() {}, toggle() {} }, getAttribute: () => image.src,
      setAttribute() {}, removeAttribute() {}, addEventListener: (type, run) => { h.run[type] = run; },
      decode: () => new Promise((done, failed) => { h.decoded = done; h.failed = failed; }) };
    vm.runInContext(section(client, "(function restoreHeroBackdrop() {", "// The splash used to"), vm.createContext({
      heroMemoActive: false, _carouselMemoId: "", carouselBackdropImage: image, document: { querySelector: () => null },
      carouselStage: { classList: { add: (name) => h.classes.add(name), remove: (name) => h.classes.delete(name) } },
      readHeroMemo: () => memo, localStorage: { getItem: (key) => { assert.equal(key, "zenkaitv:adult-mode:v1"); return mode; } },
      adultCarouselDimensionsAreHD: () => true, artworkIntrinsicPixels: () => ({}), applyCarouselArtworkLayout() {}, clearHeroMemo() {},
      clearCarouselBlurPlaceholder() {}, resetCarouselBlurPlaceholder() {}, showCarouselBlurPlaceholder() {}, signalAppLoader() {},
      carouselPictureShown: () => { h.shown += 1; }
    }));
    return h;
  };
  const memo = { src: "/api/image?src=neutral", art: "https://image.test/neutral.jpg" };
  for (const end of ["decoded", "failed"]) {
    const h = visit(memo);
    h.run.load();
    await null;
    assert.equal(h.shown, 0, "not while it is still being decoded");
    assert.ok(h.classes.has("is-backdrop-loading"));
    h[end]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.shown, 1);
    assert.equal(h.classes.has("is-backdrop-loading"), false);
  }
  // Each side of the site opens with a picture of its own.
  assert.equal(visit({ ...memo, adult: true }).image.src, "");
  assert.equal(visit({ ...memo, adult: true }, "0").image.src, "");
  assert.equal(visit({ ...memo, adult: true }, "1").image.src, memo.src);
});

test("adult rows that load while the catalog is made ready are not lost", async () => {
  const first = { id: "x1", adult: true };
  const second = { id: "x2", adult: true };
  const kept = catalogInstall({ shows: [first, { id: "old" }] });
  await kept.c.applyServerCatalog([{ id: "a" }]);
  assert.deepEqual(Array.from(kept.c.state.shows, (show) => show.id), ["a", "x1"]);
  for (const late of [[first, second], [second], []]) {
    const h = catalogInstall({ shows: [first, { id: "old" }], onYield: (state, count) => { if (count === 3) state.shows = [{ id: "old" }, ...late]; } });
    await h.c.applyServerCatalog([{ id: "a" }]);
    assert.deepEqual(Array.from(h.c.state.shows, (show) => show.id), ["a", ...late.map((show) => show.id)]);
  }
});

test("a warmed card is drawn in steps only while every title keeps its id", async () => {
  const run = async (collapsed, opened = false) => {
    const steps = [];
    const show = { id: "card" };
    const c = vm.createContext({
      state: { activeShow: null, route: "home", shows: [show] }, visibleMetadataWarmGeneration: 0, visibleMetadataWarmActiveKey: "",
      _deferredMetadataWarm: null, HOME_INITIAL_CARD_LIMIT: 4, getShowKey: (item) => item.id, buildLatestEpisodesList: () => [show],
      hasBakedCanonicalMetadata: () => false, hydrateCanonicalAnimeMetadata: async () => { if (opened) c.visibleMetadataWarmGeneration += 1; }, fetchAniListShowExtras: async () => {},
      enrichTmdbImages: async () => {}, isAniPubShow: () => false, isJimovShow: () => false, enrichShowFromAllSources: async () => {},
      hydrateShowAniListFranchise: async () => {}, hydrateAnimeAv1Slug: async () => {}, applyTmdbEpisodeMetadata() {},
      dedupeCatalogShows: () => collapsed, renderNow: () => { steps.push("draw"); }, renderCatalogInSteps: async () => { steps.push("steps"); }
    });
    vm.runInContext(section(client, "function warmVisibleShowMetadata(", "// Defer the visible-metadata warm"), c);
    c.warmVisibleShowMetadata([show], 4);
    await new Promise((resolve) => setImmediate(resolve));
    return steps;
  };
  assert.deepEqual(await run(false), ["steps"]);
  assert.deepEqual(await run(true), ["draw"], "a collapsed pair took an id off the list, so its card goes at once");
  assert.deepEqual(await run(true, true), [], "a title opened meanwhile: the list behind it is left alone");
});

test("yieldToPage never waits on a timer, which would crawl in a background tab", async () => {
  const source = section(utils, "function yieldToPage(", "\n}") + "\n}";
  let yields = 0;
  const modern = vm.createContext({ scheduler: { yield: async () => { yields += 1; } } });
  vm.runInContext(source, modern);
  await modern.yieldToPage();
  assert.equal(yields, 1);
  const old = vm.createContext({ setTimeout: () => assert.fail("no timer") });
  vm.runInContext(source, old);
  await old.yieldToPage();
});

// The catalogue helpers as the page runs them, with a call counter on getShowKey.
function catalogHelpers() {
  const c = vm.createContext({ console, keyReads: 0 });
  vm.runInContext([
    section(utils, "function getShowKey(", "function cssSafeId("),
    section(utils, "function normalizeTitle(", "\n}") + "\n}",
    section(normalize, "function catalogMetadataRank(", "function countLoadedEpisodes("),
    section(client, "function dedupeCatalogShows(", "function warmVisibleShowMetadata("),
    `const plainKey = getShowKey; getShowKey = (show) => { keyReads += 1; return plainKey(show); };`
  ].join("\n"), c);
  return c;
}

test("merging a catalog without duplicates works out each title's identity once", () => {
  const c = catalogHelpers();
  const rows = Array.from({ length: 50 }, (_, index) => ({ id: "row-" + index, anilistId: 1000 + index, title: "Fixture " + index, source: "A" }));
  const merged = c.mergeShows(rows);
  assert.equal(merged.length, 50);
  assert.equal(c.keyReads, 50);
  assert.ok(merged.every((row, index) => row !== rows[index] && row.id === rows[index].id), "still new objects, in order");
});

test("a merged title is found by its final name, not by one that a copy brought along", () => {
  const c = catalogHelpers();
  const rows = [{ id: "a", title: "One", format: "TV" }, { id: "a", title: "Uno", format: "TV" }, { id: "b", title: "Uno", format: "TV" }];
  assert.deepEqual(Array.from(c.mergeShows(rows), (show) => show.id), ["a", "b"]);
});

test("the duplicate check merges only when a merge would collapse something", () => {
  const c = catalogHelpers();
  let merges = 0;
  const merge = c.mergeShows;
  c.mergeShows = (...args) => { merges += 1; return merge(...args); };
  const dedupe = (shows) => { c.state = { activeShow: null, shows }; return c.dedupeCatalogShows(); };
  const distinct = [{ id: "a", anilistId: 1, title: "One" }, { id: "b", malId: 2, title: "Two" }, { id: "c", title: "Three", year: 2020, format: "TV" }];
  assert.equal(dedupe(distinct), false);
  assert.equal(merges, 0, "nothing to collapse, nothing merged");
  assert.equal(c.state.shows, distinct);
  assert.equal(dedupe([...distinct, { id: "d", anilistId: 1, title: "Uno" }]), true);
  assert.equal(merges, 1);
  assert.deepEqual(Array.from(c.state.shows, (show) => show.id), ["b", "c", "a"]);
  assert.equal(dedupe([...distinct, { id: "e", title: "Three", year: 2020, format: "TV" }]), true, "titles without ids still match");
  c.state = { activeShow: {}, shows: [{ id: "x", anilistId: 1 }, { id: "y", anilistId: 1 }] };
  assert.equal(c.dedupeCatalogShows(), false, "never while a title is open");

  // Same answer as the merge itself, for any mix of matching and conflicting ids.
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let round = 0; round < 1500; round += 1) {
    const rows = Array.from({ length: 2 + random(6) }, () => ({
      id: random(5) ? "id-" + random(9) : "", anilistId: random(3) ? random(7) : null, malId: random(3) ? random(7) : null,
      title: "T" + random(4), year: 2000 + random(2), format: "TV"
    }));
    assert.equal(c.catalogHasDuplicates(rows), merge(rows).length < rows.length, JSON.stringify(rows));
  }
});

test("the adult filter reads each title once and gives the verdicts of the one-by-one markers", () => {
  const source = readFileSync(new URL("../js/adult-mode.js", import.meta.url), "utf8");
  const c = vm.createContext({ reads: 0 });
  vm.runInContext(`const plainTest = RegExp.prototype.test; RegExp.prototype.test = function (text) { reads += 1; return plainTest.call(this, text); };\n${source}`, c);
  const mode = vm.runInContext("AdultMode", c);
  const markers = ["hentai", "anal", "big boobs", "milf", "creampie", "incest", "netorare", "ntr", "blowjob", "facial", "gangbang", "tentacle",
    "bondage", "bdsm", "handjob", "masturbation", "paizuri", "rimjob", "bukkake", "ahegao"];
  c.reads = 0;
  assert.equal(mode.isAdultContent({ title: "A plain fixture", genres: ["Drama"] }), false);
  assert.ok(c.reads <= 1, `${c.reads} patterns for one title`);
  const oneByOne = (item) => {
    const text = [item.title, item.romajiTitle, item.nativeTitle, ...(item.aliases || []), ...(item.genres || []), item.genre]
      .filter(Boolean).join(" ").toLowerCase().replace(/[_-]+/g, " ");
    return markers.some((marker) => new RegExp("\\b" + marker + "\\b", "i").test(text));
  };
  const frames = [(m) => m, (m) => `A ${m} B`, (m) => `A${m} B`, (m) => `A ${m}s`, (m) => `(${m})`, (m) => `x_${m}-y`, (m) => m.toUpperCase(), (m) => m.replace(" ", "-"),
    (m) => m.replace(" ", ""), (m) => `é${m}`, (m) => `${m}é`, (m) => `日本${m}日本`, (m) => `${m}1`, (m) => `${m}\n`];
  let adult = 0;
  for (const marker of [...markers, "analysis", "entry", "grape", "drama"]) for (const frame of frames) {
    const text = frame(marker);
    for (const item of [{ title: text }, { romajiTitle: text }, { nativeTitle: text }, { aliases: ["x", text] }, { genres: [text, "y"] }, { genre: text }]) {
      assert.equal(mode.isAdultContent(item), oneByOne(item), JSON.stringify(item));
      if (oneByOne(item)) adult += 1;
    }
  }
  assert.ok(adult > 500, "the comparison covers both verdicts");
});

test("a title key is the same for every title, without accent handling for plain ones", () => {
  const c = vm.createContext({ accentReads: 0 });
  vm.runInContext(["const plainNormalize = String.prototype.normalize; String.prototype.normalize = function (form) { accentReads += 1; return plainNormalize.call(this, form); };",
    section(client, "function normalizeSearchText(", "function searchEditDistance("), section(client, "function av1Key(", "let _catalogKeyIndex")].join("\n"), c);
  assert.equal(c.av1Key("Fixture: The 2nd Season!"), "fixturethe2ndseason");
  assert.equal(c.accentReads, 0, "a plain title needs none");
  const reference = (value) => c.normalizeSearchText(String(value || "")).replace(/[^a-z0-9]+/g, "");
  const pieces = ["a", "Z", "9", " ", "-", ":", "é", "Ü", "ñ", "ß", "İ", "ı", "ﬁ", "Ａ", "\u212a", "が", "日", "本", "ö", "e\u0301", "\u00a0", "🙂", "\n", "Ⅱ", "²"];
  let seed = 3;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let round = 0; round < 4000; round += 1) {
    const value = Array.from({ length: random(9) }, () => pieces[random(pieces.length)]).join("");
    assert.equal(c.av1Key(value), reference(value), JSON.stringify(value));
  }
  for (const value of [null, undefined, 0, 12, ""]) assert.equal(c.av1Key(value), reference(value));
});

test("the weekly airing list stays out of the way", async () => {
  let options;
  const airing = vm.createContext({ Date, fetchWithTimeout: async (_url, given) => { options = given; return Response.json({ items: [] }); } });
  vm.runInContext(section(client, "const CATALOG_AIRING_REFRESH_MS", "async function enrichCatalogAiringData("), airing);
  await airing.loadCatalogAiringRows();
  assert.equal(options.priority, "low");
  // The airing merge changes no ids, so its draw can wait for a click.
  assert.match(section(client, "async function enrichCatalogAiringData(", "function scheduleExternalSourcesLoad("),
    /await yieldToViewer\(\);\s*render\(\);/);
});

test("the catalog is written one title per line and read title by title", async () => {
  const s = vm.createContext({ WeakMap });
  vm.runInContext(section(server, "function catalogJson(", "function acceptsCatalogGzip("), s);
  const items = [
    { id: "a", title: "Line\nbreak \"items\":[\n and ]}", aliases: ["x,\n", "\u2028"] },
    { id: "b", title: "日本 🙂", description: "\r\n]}\n" }, { id: "c", nested: [{ items: [1, 2] }] }
  ];
  const payload = { ok: true, source: "Fixture", count: 3, items, cached: true };
  const text = s.catalogJson(payload);
  assert.deepEqual(JSON.parse(text), payload);
  assert.equal(text.split("\n").length, items.length + 2);
  assert.deepEqual(JSON.parse(s.catalogJson({ items: [] })), { items: [] });

  const source = `${section(utils, "function yieldToPage(", "function normalizeTitle(")}\n${section(client, "async function fetchLocalMetadataCatalog(", "async function fetchExternalCatalog(")}`;
  const read = async (body) => {
    let longest = 0;
    const c = vm.createContext({
      JSON: { parse: (value) => { longest = Math.max(longest, value.length); return JSON.parse(value); } }, Date,
      location: { protocol: "https:" }, LOCAL_METADATA_ENDPOINT: "/api/catalog", fetchWithTimeout: async () => new Response(body),
      normalizeExternalShow: (item, from, index) => ({ item, from: from.name, index })
    });
    vm.runInContext(source, c);
    return { shows: JSON.parse(JSON.stringify(await c.fetchLocalMetadataCatalog())), longest };
  };
  const expected = items.map((item, index) => ({ item, from: "Fixture", index }));
  const lines = await read(text);
  assert.deepEqual(lines.shows, expected);
  assert.ok(lines.longest < text.length / 2, "never the whole catalog at once");
  assert.deepEqual((await read(JSON.stringify(payload))).shows, expected, "a copy cached before this change still reads");
  assert.deepEqual((await read(JSON.stringify(items))).shows.map((show) => show.item), items);
  assert.deepEqual((await read(s.catalogJson({ ok: true, source: "Fixture", items: [] }))).shows, []);
  await assert.rejects(read(text.slice(0, 60)), "a cut-off answer is an error, not an empty catalog");
});

test("the latest-episodes list classifies only the titles that could appear in it", () => {
  const now = Date.now();
  const aired = (id, extra = {}) => ({ id, title: id, image: "poster.jpg", status: "RELEASING", lastEpisodeAt: new Date(now - 60000).toISOString(), ...extra });
  const shows = [aired("one"), aired("adult", { adult: true }), aired("two"), aired("no-picture", { image: "" }), aired("over", { status: "CANCELLED" }),
    ...Array.from({ length: 50 }, (_, index) => aired("old-" + index, { status: "FINISHED", lastEpisodeAt: "2020-01-01T00:00:00Z" }))];
  const run = (enabled) => {
    let classified = 0;
    const isAdultContent = (show) => { classified += 1; return Boolean(show.adult); };
    const c = vm.createContext({
      Date, state: { filter: "all", shows }, visibleShows: () => [], matchesShowSearch: () => true, normalizeTitle: (value) => value,
      AdultMode: { isEnabled: () => enabled, isAdultContent }, catalogShows: () => shows.filter((show) => show.adult),
      lastEpisodeAiredMs: (show) => Date.parse(show.lastEpisodeAt)
    });
    vm.runInContext(section(client, "function latestEpisodeReleases(", "function adultSourceOrderedShows("), c);
    return { ids: Array.from(c.latestEpisodeReleases(10), (show) => show.id), classified };
  };
  assert.deepEqual(run(false), { ids: ["one", "two"], classified: 3 });
  assert.deepEqual(run(true).ids, ["adult"], "the adult side keeps its own list");
});
