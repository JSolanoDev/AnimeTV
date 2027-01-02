// The catalogs and servers a viewer adds: loading them, adding, removing and checking them.
// Part of client.js: same global scope, loaded before it, and only declarations.

function scheduleExternalSourcesLoad(options = {}) {
  if (state.externalSourcesRequested && !options.force) return;
  state.externalSourcesRequested = true;
  const run = () => loadExternalSources();
  const delayMs = state.route === "home" ? 1200 : 700;
  if ("requestIdleCallback" in window) {
    window.setTimeout(() => window.requestIdleCallback(run, { timeout: 1600 }), delayMs);
    return;
  }
  window.setTimeout(run, delayMs);
}

async function loadExternalSources() {
  try {
    state.externalSourcesLoaded = false; // mark loading in progress for skeleton
    renderAddonSections();               // show "Loading sources…" hint immediately
    const response = await fetch("/sources.json", { cache: "no-store" });
    if (!response.ok) throw new Error("sources.json unavailable");
    const config = await response.json();
    const configuredSources = Array.isArray(config.sources) ? config.sources : [];
    const sources = [...configuredSources, ...state.customSources];
    state.localSources = sources.map(applySourceOverride).filter((source) => !source.deleted);
    renderSources();

    state.externalSourcesLoaded = true; // sources.json parsed — fan-out begins
    const enabledSources = state.localSources.filter(
      (source) => source.enabled && source.endpoint && source.id !== "anipub-catalog"
    );

    // Merge each source into the LIVE catalog. A snapshot taken here becomes
    // stale when the deferred full /api/catalog response lands while these
    // requests are in flight, and the final addon merge used to replace all
    // 1,001 current rows (including baked season chains) with that old snapshot.
    const addonSections = [];
    const allLoaded = [];

    // Each source renders as soon as it arrives — no waiting for others.
    await Promise.allSettled(enabledSources.map(async (source) => {
      try {
        const catalog = await timedRequest(
          `External source ${source.name || source.id}`,
          () => fetchExternalCatalogData(source)
        );
        const items = catalog.items;
        markSourceStatus(
          source.name,
          items.length
            ? `${items.length}${catalog.totalResults ? ` of ${catalog.totalResults}` : ""} titles`
            : "Connected, no playable items"
        );
        if (!items.length) return;

        // Remove any prior entry for this source, then push the fresh one
        const existingIdx = addonSections.findIndex((s) => s.id === source.id);
        const section = {
          id: source.id,
          name: source.name || source.id,
          type: source.type || "addon",
          items,
          source,
          page: catalog.page,
          nextPage: catalog.nextPage,
          hasMore: catalog.hasMore,
          totalResults: catalog.totalResults,
          paginated: Boolean(source.paginated || catalog.nextPage || catalog.hasMore)
        };
        if (existingIdx >= 0) addonSections[existingIdx] = section;
        else addonSections.push(section);

        if (!source.playbackOnly) allLoaded.push(...items);

        // Update global state and re-render addon rails right away
        state.addonSections = [...addonSections];
      state.shows = mergeShows([...state.shows, ...allLoaded]);
      invalidateScheduleData();
      if (_animeAv1SlugTitleMap) state.shows.forEach((show) => applyAnimeAv1SlugFromMap(show, _animeAv1SlugTitleMap));
      if (!source.playbackOnly) {
          renderAddonSections();
          renderCarousel();
        }
      } catch (error) {
        markSourceStatus(source.name, "Server offline or wrong URL");
      }
    }));

    // Final consolidated state + full render
    state.addonSections = addonSections;
    if (allLoaded.length || addonSections.length) {
      state.shows = mergeShows([...state.shows, ...allLoaded]);
      invalidateScheduleData();
      warmAnimeAv1SlugCatalog(state.shows);
      warmVisibleShowMetadata(state.shows);
      const addonCount = addonSections.reduce((t, s) => t + (s.items?.length || 0), 0);
      state.apiStatus.local = allLoaded.length
        ? `${allLoaded.length} local titles`
        : `${addonCount} addon titles`;
      setSourceStatus(catalogStatusLabel("AniList + Jikan + Sources", state.shows));
      render();
      // Re-apply authoritative airing data — this merge rebuilt the show objects
      // and dropped the earlier enrichment.
      enrichCatalogAiringData();
    } else {
      state.apiStatus.local = enabledSources.length ? "No titles loaded" : "No enabled sources";
      state.addonSections = [];
      renderAddonSections();
      renderSources();
    }
  } catch (error) {
    state.localSources = [];
    state.addonSections = [];
    state.apiStatus.local = "sources.json unavailable";
    renderAddonSections();
    renderSources();
  }
}

async function fetchLocalMetadataCatalog(priority = "auto") {
  if (location.protocol === "file:") return [];
  // The complete catalog is a multi-megabyte response. It is served from the
  // shared cache now, but the longer timeout still protects viewers on a slow
  // connection and remains off the critical first-paint path.
  const response = await fetchWithTimeout(LOCAL_METADATA_ENDPOINT, { priority }, 20000);
  if (!response.ok) throw new Error("ZenkaiTV metadata API unavailable");
  await yieldToViewer();
  const payload = splitCatalogText(await response.text());
  const rawItems = Array.isArray(payload)
    ? payload
    : payload.items || payload.results || payload.anime || payload.catalog || payload.data || [];
  const source = { id: "animetv-api", name: payload.source || "ZenkaiTV API" };
  const shows = [];
  let sliceStart = Date.now();
  for (let index = 0; index < rawItems.length; index += 1) {
    const row = rawItems[index];
    const show = normalizeExternalShow(typeof row === "string" ? JSON.parse(row) : row, source, index);
    if (show) shows.push(show);
    // Thousands of rows in one go froze scrolling and clicks. Hand the page back
    // between slices; browsers without scheduler.yield keep the single pass,
    // because timers would be throttled to a crawl in a background tab.
    if (Date.now() - sliceStart > 12 && typeof scheduler !== "undefined" && typeof scheduler.yield === "function") {
      await yieldToViewer();
      sliceStart = Date.now();
    }
  }
  return shows;
}

// The server writes one title per line. Parsing fourteen megabytes in one go
// froze weaker devices, so the lines are left for the loop above to parse in its
// slices. Any other JSON, like a copy cached before this, is parsed whole.
function splitCatalogText(text) {
  const start = text.indexOf('"items":[\n');
  const end = text.lastIndexOf("\n]}");
  if (start < 0 || end < start) return JSON.parse(text);
  const items = text.slice(start + 10, end).split(",\n").filter(Boolean);
  return { ...JSON.parse(`${text.slice(0, start)}"items":[]}`), items };
}

async function fetchExternalCatalog(source) {
  const catalog = await fetchExternalCatalogData(source);
  return catalog.items;
}

async function fetchExternalCatalogData(source, page = null) {
  // Crawled / direct-video sources carry their catalog inline — no endpoint to hit.
  if (Array.isArray(source.catalog)) {
    return {
      items: source.catalog.map((item, index) => normalizeExternalShow(item, source, index)).filter(Boolean),
      page: 1,
      nextPage: null,
      hasMore: false,
      totalResults: source.catalog.length
    };
  }
  const cacheKey = `external:${source.id || source.name}:${page || getSourcePage(source) || 1}`;
  const useCache = !source.noCache && !source.playbackOnly;
  const cached = useCache ? readResponseCache(cacheKey, CATALOG_CACHE_TTL) : null;
  if (cached) return cached;
  const response = await fetchCatalogResponse(source);
  if (!response.ok) throw new Error(`${source.name} failed`);
  const payload = await response.json();
  const rawItems = Array.isArray(payload)
    ? payload
    : payload.items || payload.results || payload.anime || payload.catalog || payload.data || [];
  const items = Array.isArray(rawItems) ? rawItems : [];
  const catalog = {
    items: items.map((item, index) => normalizeExternalShow(item, source, index)).filter(Boolean),
    page: Number(payload.page || page || getSourcePage(source) || 1),
    nextPage: payload.nextPage || null,
    hasMore: Boolean(payload.hasMore || payload.nextPage),
    totalResults: Number(payload.totalResults || payload.total || payload.count || 0) || null
  };
  if (useCache) writeResponseCache(cacheKey, catalog);
  return catalog;
}

async function fetchCatalogResponse(source) {
  const endpoint = withAnime1vApiKey(resolveSourceEndpoint(source.endpoint), source);
  try {
    return await fetchWithTimeout(endpoint, { cache: "no-store" });
  } catch (error) {
    if (location.protocol === "file:") throw error;
    const proxyUrl = `${LOCAL_SOURCE_PROXY_ENDPOINT}?url=${encodeURIComponent(endpoint)}`;
    return fetchWithTimeout(proxyUrl, { cache: "no-store" });
  }
}

function getAnime1vApiKey() {
  return localStorage.getItem(ANIME1V_API_KEY_STORAGE) || "";
}

function withAnime1vApiKey(endpoint, source = null) {
  if (!endpoint || !(source?.id === "anime1v-spanish" || /\/api\/anime1v\//i.test(endpoint))) return endpoint;
  const apiKey = getAnime1vApiKey();
  if (!apiKey) return endpoint;
  try {
    const url = new URL(String(endpoint).replace(/^\.\//, "/"), location.origin);
    // The key is for our own server. An address that only looks like it gets nothing.
    if (url.origin !== location.origin) return endpoint;
    url.searchParams.set("apiKey", apiKey);
    return url.toString();
  } catch (error) {
    return endpoint;
  }
}

function getSourcePage(source) {
  try {
    return Number(new URL(resolveSourceEndpoint(source.endpoint)).searchParams.get("page") || 1);
  } catch (error) {
    return 1;
  }
}

function withSourcePage(source, page) {
  const endpoint = resolveSourceEndpoint(source.endpoint);
  try {
    const url = new URL(endpoint);
    url.searchParams.set("page", String(page));
    url.searchParams.set("limit", String(source.pageSize || url.searchParams.get("limit") || 50));
    return { ...source, endpoint: url.toString() };
  } catch (error) {
    return source;
  }
}

function resolveSourceEndpoint(endpoint) {
  if (!endpoint || location.protocol === "file:") return endpoint;
  if (String(endpoint).startsWith("/")) return new URL(endpoint, location.origin).toString();
  try {
    const url = new URL(endpoint);
    const appHost = location.hostname;
    const sourceIsLoopback = ["127.0.0.1", "localhost", "::1"].includes(url.hostname);
    const appIsLoopback = ["127.0.0.1", "localhost", "::1"].includes(appHost);
    if (sourceIsLoopback && !appIsLoopback) {
      if (url.pathname.startsWith("/api/")) {
        return new URL(`${url.pathname}${url.search}${url.hash}`, location.origin).toString();
      }
      url.hostname = appHost;
      url.port = location.port;
      url.protocol = location.protocol;
    }
    return url.toString();
  } catch (error) {
    return endpoint;
  }
}

function getAniPubSource() {
  return state.localSources.find((source) => source.id === "anipub-catalog")
    || state.customSources.find((source) => source.id === "anipub-catalog")
    || { id: "anipub-catalog", name: "AniPub", endpoint: "/api/anipub/catalog/all?limit=100&page=1", pageSize: 100, paginated: true };
}

function getLocalFinderSource() {
  return state.localSources.find((source) => source.id === LOCAL_FINDER_SOURCE_ID)
    || state.customSources.find((source) => source.id === LOCAL_FINDER_SOURCE_ID)
    || LOCAL_FINDER_SOURCE;
}

async function ensureLocalFinderSectionLoaded() {
  const existing = state.addonSections.find((section) => section.id === LOCAL_FINDER_SOURCE_ID && section.items?.length);
  if (existing) return existing;
  const source = applySourceOverride(getLocalFinderSource());
  if (!source?.enabled || !source.endpoint || source.deleted) return null;
  try {
    const catalog = await fetchExternalCatalogData(source);
    if (!catalog.items?.length) return null;
    const section = {
      id: source.id,
      name: source.name || source.id,
      type: source.type || "playback-addon",
      items: catalog.items,
      source,
      page: catalog.page,
      nextPage: catalog.nextPage,
      hasMore: catalog.hasMore,
      totalResults: catalog.totalResults,
      paginated: Boolean(source.paginated || catalog.nextPage || catalog.hasMore)
    };
    state.addonSections = [
      ...state.addonSections.filter((entry) => entry.id !== source.id),
      section
    ];
    return section;
  } catch (error) {
    console.warn("Local Finder catalog unavailable:", error);
    return null;
  }
}

function getAniPubSection() {
  return state.addonSections.find((section) => section.id === "anipub-catalog")
    || { id: "anipub-catalog", name: "AniPub", items: [], page: 0, hasMore: true, source: getAniPubSource() };
}

// readAniPubFallbackCache, saveAniPubFallbackCache, readResponseCache, writeResponseCache,
// timedRequest, and fetchWithTimeout are defined in js/utils.js

// normalizeExternalShow, normalizeSeasons, normalizeEpisodes, groupEpisodesBySeason,
// pickPlayableUrl, normalizeEpisodeSourceOptions, cleanPlaybackSourceLabel, isAnime1vEpisode,
// sourceLabelFromResolver, comparePlaybackSources, playbackSourceRank, addEpisodeSourceOption,
// normalizeSubtitleTracks, getEpisodeUrl are defined in js/normalize.js

function markSourceStatus(name, status) {
  state.localSources = state.localSources.map((source) =>
    source.name === name ? { ...source, status } : source
  );
  renderSources();
}

function applySourceOverride(source) {
  const override = state.sourceOverrides[source.id] || {};
  return {
    ...source,
    ...override,
    status: override.enabled ?? source.enabled ? "Ready" : "Disabled"
  };
}

function saveSourceOverride(sourceId, patch) {
  state.sourceOverrides[sourceId] = {
    ...(state.sourceOverrides[sourceId] || {}),
    ...patch
  };
  localStorage.setItem("animetv-source-overrides", JSON.stringify(state.sourceOverrides));
}

function saveCustomSources() {
  localStorage.setItem("animetv-custom-sources", JSON.stringify(state.customSources));
}

// "Add Source" now opens the Smart Source modal (analyzes the pasted link and
// decides what to do). The old direct-add logic is kept as addBasicAddonSource,
// used by the API / addon strategies and as a fallback.
function addCustomSource() {
  if (typeof openSmartSourceModal === "function") return openSmartSourceModal();
  return addBasicAddonSource(window.prompt("Paste a catalog/addon URL.") || "");
}

function addBasicAddonSource(endpoint, opts = {}) {
  const normalizedEndpoint = normalizeSourceUrl(endpoint);
  if (!normalizedEndpoint) throw new Error("Use a valid http:// or https:// URL.");
  const isOnline = isOnlineSource(normalizedEndpoint);
  const name = opts.name || (isOnline ? "Online Anime Addon" : "My Anime Addon");
  const source = {
    id: opts.id || `custom-${Date.now()}`,
    name,
    enabled: true,
    custom: true,
    type: opts.type || (isOnline ? "online-addon" : "local-addon"),
    endpoint: normalizedEndpoint,
    description: opts.description || (isOnline
      ? "Online addon added from ZenkaiTV. It should return normalized catalog JSON from a source you are allowed to use."
      : "Local addon added from ZenkaiTV. It should return normalized catalog JSON.")
  };
  persistSmartSource(source);
  return source;
}

// Persist any source (basic addon, crawled, direct video) into the live list.
function persistSmartSource(source) {
  state.customSources = [...state.customSources.filter((s) => s.id !== source.id), source];
  saveCustomSources();
  saveSourceOverride(source.id, { enabled: true });
  state.localSources = [...state.localSources.filter((s) => s.id !== source.id), applySourceOverride(source)];
  renderSources();
  loadExternalSources();
}

// normalizeSourceUrl and isOnlineSource are defined in js/utils.js

async function removeSource(sourceId) {
  const source = state.localSources.find((item) => item.id === sourceId);
  if (!source) return;
  const es = state.appLanguage === "es";
  const name = source.name || (es ? "esta fuente" : "this source");
  const confirmed = await askViewer({
    title: es ? `\u00bfQuitar ${name}?` : `Remove ${name}?`,
    text: es ? "Su cat\u00e1logo dejar\u00e1 de aparecer en ZenkaiTV." : "Its catalog will no longer appear in ZenkaiTV.",
    yes: es ? "Quitar fuente" : "Remove source"
  });
  if (!confirmed) return;

  if (source.custom) {
    state.customSources = state.customSources.filter((item) => item.id !== sourceId);
    delete state.sourceOverrides[sourceId];
    saveCustomSources();
  } else {
    saveSourceOverride(sourceId, { deleted: true, enabled: false });
  }

  localStorage.setItem("animetv-source-overrides", JSON.stringify(state.sourceOverrides));
  state.localSources = state.localSources.filter((item) => item.id !== sourceId);
  state.addonSections = state.addonSections.filter((section) => section.id !== sourceId);
  renderAddonSections();
  renderSources();
}

// Remove a source without the confirm() prompt (used by the merge resolver).
function removeSourceSilent(sourceId) {
  state.customSources = state.customSources.filter((item) => item.id !== sourceId);
  delete state.sourceOverrides[sourceId];
  saveCustomSources();
  localStorage.setItem("animetv-source-overrides", JSON.stringify(state.sourceOverrides));
  state.localSources = state.localSources.filter((item) => item.id !== sourceId);
  state.addonSections = state.addonSections.filter((section) => section.id !== sourceId);
}

// ── Smart Source integration ─────────────────────────────────────────────────
// Analyze a pasted link and add it the right way: direct video, single episode,
// anime series, full-site crawl, API catalog, or addon. Crawling is delegated to
// the user's scraper via window.ZenkaiScraper.crawl(...) or a POST crawl endpoint.

function smartCrawlEndpoint() {
  try { return localStorage.getItem("zenkaitv-crawl-endpoint") || "/api/crawl"; }
  catch { return "/api/crawl"; }
}

// kind: "site" | "anime" | "episode". Returns { name, catalog, totalEpisodes, playableCount, duration }.
async function smartCrawlBackend(kind, url, onProgress = () => {}) {
  onProgress({ stage: "connect", message: "Connecting to crawler…" });
  // 1) In-page scraper hook the user can wire up.
  if (window.ZenkaiScraper && typeof window.ZenkaiScraper.crawl === "function") {
    return await window.ZenkaiScraper.crawl({ kind, url, onProgress });
  }
  // 2) HTTP crawl endpoint (POST {kind, url}).
  let res;
  try {
    res = await fetchWithTimeout(smartCrawlEndpoint(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, url })
    }, 180000);
  } catch {
    const e = new Error("CRAWLER_UNAVAILABLE"); e.code = "CRAWLER_UNAVAILABLE"; throw e;
  }
  if (res.status === 404 || res.status === 501) {
    const e = new Error("CRAWLER_UNAVAILABLE"); e.code = "CRAWLER_UNAVAILABLE"; throw e;
  }
  if (!res.ok) throw new Error(`Crawler returned HTTP ${res.status}`);
  const data = await res.json();
  if (!data || data.ok === false) throw new Error(data?.error || "Crawl failed.");
  return data;
}

function buildCrawledSource(kind, url, data) {
  const catalog = Array.isArray(data.catalog) ? data.catalog : [];
  const totalEpisodes = Number(
    data.totalEpisodes ?? catalog.reduce((n, a) => n + ((a.episodes && a.episodes.length) || 0), 0)
  ) || 0;
  const playableCount = Number(data.playableCount ?? totalEpisodes) || 0;
  const domain = SmartSource.domainOf(url);
  const name = data.name
    || (kind === "site" ? SmartSource.domainName(url)
        : (catalog[0]?.title || SmartSource.domainName(url)));
  return {
    id: `crawl-${Date.now()}`,
    name: kind === "site" ? `${name} (${catalog.length} anime, ${playableCount} playable)` : name,
    enabled: true,
    custom: true,
    type: kind === "site" ? "full-site-crawl" : kind === "anime" ? "single-anime" : "single-episode",
    url,
    endpoint: url,
    catalog,
    metadata: {
      totalAnime: catalog.length,
      totalEpisodes,
      playableCount,
      lastCrawled: new Date().toISOString(),
      crawlDuration: data.duration || null,
      crawlKind: kind
    },
    status: `${catalog.length} anime · ${playableCount} playable`,
    description: `Crawled from ${domain || "a site"} · ${catalog.length} anime · ${playableCount} playable`
  };
}

function addDirectVideoSource(analysis) {
  const url = analysis.url;
  let name = "Direct Video";
  try { name = decodeURIComponent(url.split("/").pop().split("?")[0]) || name; } catch { /* keep default */ }
  const id = `video-${Date.now()}`;
  const source = {
    id, name, enabled: true, custom: true,
    type: "single-video", url, endpoint: url,
    catalog: [{
      id, title: name, romajiTitle: name, episode: 1, totalEpisodes: 1,
      genre: "anime", status: "", image: "",
      description: "Direct video added via Smart Source.",
      videoUrl: url,
      episodes: [{ episode: 1, season: 1, title: name, videoUrl: url }]
    }],
    metadata: { totalAnime: 1, totalEpisodes: 1, playableCount: 1, lastCrawled: new Date().toISOString() },
    status: "1 playable",
    description: `Single video from ${SmartSource.domainOf(url) || "a direct link"}`
  };
  persistSmartSource(source);
  return source;
}

function findDuplicateSource(url) {
  const domain = SmartSource.domainOf(url);
  if (!domain) return null;
  return state.localSources.find((s) =>
    s.custom && (SmartSource.domainOf(s.url || s.endpoint || "") === domain)
  ) || null;
}

async function runCrawlStrategy(kind, analysis, opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  const dup = findDuplicateSource(analysis.url);
  if (dup && opts.resolveMerge) {
    const choice = await opts.resolveMerge(dup);   // "replace" | "separate" | "cancel"
    if (choice === "cancel") { const e = new Error("CANCELLED"); e.code = "CANCELLED"; throw e; }
    if (choice === "replace") removeSourceSilent(dup.id);
  }
  onProgress({ stage: "crawl", message: `Crawling ${SmartSource.domainOf(analysis.url) || analysis.url}…` });
  const data = await smartCrawlBackend(kind, analysis.url, onProgress);
  const source = buildCrawledSource(kind, analysis.url, data);
  onProgress({ stage: "done", message: `${source.metadata.totalAnime} anime · ${source.metadata.playableCount} playable` });
  persistSmartSource(source);
  return source;
}

const smartIntegrator = (typeof SmartSourceIntegrator === "function")
  ? new SmartSourceIntegrator({
      addDirectVideo: (a) => addDirectVideoSource(a),
      addApi: (a) => addBasicAddonSource(a.url, { type: "online-addon", name: `${SmartSource.domainName(a.url)} API`, description: "JSON catalog endpoint added via Smart Source." }),
      addAddon: (a) => addBasicAddonSource(a.url, { type: "online-addon", name: `${SmartSource.domainName(a.url)} Addon`, description: "Addon manifest added via Smart Source." }),
      crawl: (kind, a, opts) => runCrawlStrategy(kind, a, opts)
    })
  : null;

// Periodically refresh full-site crawls older than 7 days (best-effort, silent).
async function checkSourceRefreshes() {
  const now = Date.now();
  for (const source of state.localSources) {
    if (source.type !== "full-site-crawl" || !source.metadata?.lastCrawled) continue;
    const ageDays = (now - new Date(source.metadata.lastCrawled).getTime()) / 86400000;
    if (ageDays < 7) continue;
    try {
      const data = await smartCrawlBackend(source.metadata.crawlKind || "site", source.url, () => {});
      const fresh = buildCrawledSource("site", source.url, data);
      fresh.id = source.id;                         // keep the same id
      const before = source.metadata.totalEpisodes || 0;
      persistSmartSource(fresh);
      const added = (fresh.metadata.totalEpisodes || 0) - before;
      if (added > 0) showToast(`${SmartSource.domainOf(source.url)} updated (${added} new episodes)`);
    } catch { /* crawler offline — try again next time */ }
  }
}

// The Smart Source modal: paste a link, see what ZenkaiTV will do, then confirm.
function openSmartSourceModal() {
  if (!smartIntegrator) { addBasicAddonSource(window.prompt("Paste a catalog/addon URL.") || ""); return; }
  document.querySelector(".smart-source-backdrop")?.remove();

  const backdrop = document.createElement("div");
  backdrop.className = "ss-modal-backdrop smart-source-backdrop";
  backdrop.innerHTML = `
    <div class="ss-modal" role="dialog" aria-modal="true" aria-label="${playerWords("Add a source", "Añadir una fuente")}">
      <button class="ss-modal-close focusable" type="button" aria-label="${playerWords("Close", "Cerrar")}">✕</button>
      <h3>${playerWords("Add a source", "Añadir una fuente")}</h3>
      <p class="ss-modal-sub">${playerWords("Paste a link: a website, an episode, a video or an API. ZenkaiTV works out the rest.", "Pega un enlace: una web, un episodio, un vídeo o una API. ZenkaiTV se encarga del resto.")}</p>
      <input class="ss-modal-input focusable" type="url" inputmode="url" autocomplete="off" spellcheck="false"
             placeholder="https://…" aria-label="${playerWords("Link", "Enlace")}">
      <div class="ss-modal-detect" hidden></div>
      <div class="ss-modal-progress" hidden></div>
      <div class="ss-modal-actions">
        <button class="ss-btn ss-btn-ghost focusable" type="button" data-ss-cancel>${playerWords("Cancel", "Cancelar")}</button>
        <button class="ss-btn ss-btn-primary focusable" type="button" data-ss-confirm disabled>${playerWords("Add", "Añadir")}</button>
      </div>
    </div>`;
  document.body.appendChild(backdrop);

  const input = backdrop.querySelector(".ss-modal-input");
  const detect = backdrop.querySelector(".ss-modal-detect");
  const progress = backdrop.querySelector(".ss-modal-progress");
  const confirmBtn = backdrop.querySelector("[data-ss-confirm]");
  const cancelBtn = backdrop.querySelector("[data-ss-cancel]");
  const closeBtn = backdrop.querySelector(".ss-modal-close");
  let current = null;
  let busy = false;

  const close = () => { if (!busy) backdrop.remove(); };
  closeBtn.addEventListener("click", close);
  cancelBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (event) => { if (event.target === backdrop) close(); });
  const onEsc = (event) => {
    if (event.key === "Escape") { close(); if (!document.body.contains(backdrop)) document.removeEventListener("keydown", onEsc); }
  };
  document.addEventListener("keydown", onEsc);

  const updateDetect = () => {
    const value = input.value.trim();
    if (!value) { detect.hidden = true; confirmBtn.disabled = true; current = null; return; }
    const analysis = smartIntegrator.analyzeInput(value);
    const host = SmartSource.domainOf(analysis.url || "") || "";
    const spanish = state.appLanguage === "es" && {
      direct_playable_url: ["Vídeo directo", "Se añade este archivo como una sola fuente."],
      anime_episode_page: ["Un episodio", `Se añade solo este episodio de ${host}.`],
      anime_series_page: ["Una serie", `Se buscan todos sus episodios en ${host}.`],
      full_website_domain: ["Una web entera", `Se buscan todos los anime de ${host}. Tarda uno o dos minutos.`],
      api_endpoint: ["Un catálogo", "Se usa esta dirección como catálogo."],
      addon_repo: ["Un complemento", "Se instala y se une su catálogo."],
      unsupported: ["No se puede usar", "Prueba con otro enlace."]
    };
    const words = spanish && (spanish[analysis.type] || ["Enlace no reconocido", "Prueba con otro enlace."]);
    const plan = words ? { title: words[0], detail: words[1] } : smartIntegrator.describePlan(analysis);
    current = analysis;
    detect.hidden = false;
    detect.className = `ss-modal-detect ss-type-${analysis.type}`;
    detect.innerHTML = `<span class="ss-detect-text"><strong>${escapeHtml(plan.title)}</strong><small>${escapeHtml(plan.detail)}</small></span>`;
    const blocked = analysis.type === "unsupported" || analysis.type === "unknown";
    confirmBtn.disabled = blocked;
    confirmBtn.textContent = analysis.type === "full_website_domain" ? playerWords("Scan and add", "Explorar y añadir")
      : playerWords("Add", "Añadir");
  };
  input.addEventListener("input", updateDetect);

  const setProgress = (entry) => {
    progress.hidden = false;
    const line = typeof entry === "string" ? entry : (entry && entry.message) || "";
    if (!line) return;
    const div = document.createElement("div");
    div.className = "ss-progress-line";
    div.textContent = line;
    progress.appendChild(div);
    progress.scrollTop = progress.scrollHeight;
  };

  const resolveMerge = (dup) => new Promise((resolve) => {
    detect.hidden = true;
    progress.hidden = false;
    progress.innerHTML = `<div class="ss-merge">
      <p>“${escapeHtml(dup.name || SmartSource.domainOf(dup.url || ""))}” ${playerWords("is already here for this site.", "ya existe para esta web.")}</p>
      <div class="ss-merge-actions">
        <button class="ss-btn ss-btn-primary focusable" data-ss-merge="replace">${playerWords("Replace", "Sustituir")}</button>
        <button class="ss-btn ss-btn-ghost focusable" data-ss-merge="separate">${playerWords("Keep both", "Dejar las dos")}</button>
        <button class="ss-btn ss-btn-ghost focusable" data-ss-merge="cancel">${playerWords("Cancel", "Cancelar")}</button>
      </div></div>`;
    progress.querySelectorAll("[data-ss-merge]").forEach((button) => button.addEventListener("click", () => {
      progress.innerHTML = "";
      resolve(button.dataset.ssMerge);
    }));
  });

  confirmBtn.addEventListener("click", async () => {
    if (!current || busy) return;
    busy = true;
    confirmBtn.disabled = true; cancelBtn.disabled = true; closeBtn.disabled = true;
    input.disabled = true; detect.hidden = true;
    progress.hidden = false; progress.innerHTML = "";
    setProgress(playerWords("Working…", "Trabajando…"));
    try {
      const source = await smartIntegrator.addSmartSource(input.value.trim(), { onProgress: setProgress, resolveMerge });
      setProgress(playerWords(`Added “${source?.name || "source"}”.`, `Añadida: “${source?.name || "fuente"}”.`));
      showToast(playerWords(`Added ${source?.name || "source"}`, `Añadida: ${source?.name || "fuente"}`));
      window.setTimeout(() => backdrop.remove(), 800);
    } catch (err) {
      busy = false;
      input.disabled = false; closeBtn.disabled = false; cancelBtn.disabled = false; confirmBtn.disabled = false;
      if (err.code === "CANCELLED") { progress.hidden = true; updateDetect(); return; }
      if (err.code === "CRAWLER_UNAVAILABLE") {
        setProgress(playerWords("This kind of page needs a scanner that is not connected.", "Este tipo de página necesita un explorador que no está conectado."));
        const offer = document.createElement("button");
        offer.className = "ss-btn ss-btn-primary focusable ss-offer";
        offer.textContent = playerWords("Add it as a catalog instead", "Añadirla como catálogo");
        offer.addEventListener("click", () => {
          try { addBasicAddonSource(current.url); showToast(playerWords("Source added", "Fuente añadida")); backdrop.remove(); }
          catch (e2) { setProgress(e2.message); }
        });
        progress.appendChild(offer);
        return;
      }
      setProgress(err.message || playerWords("Could not add this source.", "No se pudo añadir esta fuente."));
    }
  });

  window.setTimeout(() => input.focus(), 50);
}
