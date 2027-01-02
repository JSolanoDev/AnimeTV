// Other places to look when an episode has no working source.
// Part of client.js: same global scope, loaded before it, and only declarations.

function renderAniPubCatalog() {
  if (!anipubGrid) return;
  const section = getAniPubSection();
  const allItems = section.items || [];
  const filteredByMode = typeof AdultMode !== "undefined"
    ? AdultMode.filterCatalog(allItems)
    : allItems;
  const filtered = filteredByMode.filter((show) => {
    const matchesSearch = matchesShowSearch(show);
    const matchesFilter = state.filter === "all" ||
      (show.genre && String(show.genre).toLowerCase() === state.filter.toLowerCase()) ||
      (Array.isArray(show.genres) && show.genres.some(g => String(g).toLowerCase() === state.filter.toLowerCase()));
    return matchesSearch && matchesFilter;
  });
  renderCards(anipubGrid, filtered);
  if (anipubSummary) {
    const total = section.totalResults || filtered.length;
    anipubSummary.textContent = `${filtered.length}${total ? ` of ${total}` : ""} available`;
  }
}

async function ensureAniPubCatalogLoaded() {
  const section = getAniPubSection();
  if (state.anipubLoading || section.items?.length) return section;
  state.anipubLoading = true;
  if (anipubGrid) renderSkeletonCards(anipubGrid, 14);
  if (anipubSummary) anipubSummary.textContent = "Loading AniPub...";
  try {
    const source = getAniPubSource();
    const catalog = await timedRequest("AniPub catalog", () => fetchExternalCatalogData(source));
    const loadedSection = {
      id: source.id,
      name: source.name || source.id,
      type: source.type || "online-addon",
      items: catalog.items,
      source,
      page: catalog.page,
      nextPage: catalog.nextPage,
      hasMore: catalog.hasMore,
      totalResults: catalog.totalResults,
      paginated: Boolean(source.paginated || catalog.nextPage || catalog.hasMore)
    };
    state.addonSections = [
      ...state.addonSections.filter((entry) => entry.id !== loadedSection.id),
      loadedSection
    ];
    render();
    return loadedSection;
  } catch (error) {
    if (anipubSummary) anipubSummary.textContent = "AniPub unavailable";
    return section;
  } finally {
    state.anipubLoading = false;
  }
}

function anipubCatalogItems() {
  const sectionItems = getAniPubSection().items || [];
  const cachedItems = Array.isArray(anipubCatalogCache?.items)
    ? anipubCatalogCache.items
    : Array.isArray(anipubCatalogCache)
      ? anipubCatalogCache
      : [];
  return sectionItems.length >= cachedItems.length ? sectionItems : cachedItems;
}

function animeTitleCandidates(showOrTitle) {
  if (typeof showOrTitle === "string") return [showOrTitle];
  // Cross-match on EVERY title variant — a show opened under its English title
  // ("Behind the Supermarket, Smoking") must still match a source listed under its
  // romaji ("Super no Ura de Yani Suu Futari"), so playback servers from added
  // sources (jkanime crawl, AniPub, etc.) attach regardless of which title shows.
  return [
    showOrTitle?.title,
    showOrTitle?.romajiTitle,
    showOrTitle?.nativeTitle,
    showOrTitle?.englishTitle,
    showOrTitle?.romaji,
    showOrTitle?.name,
    ...(showOrTitle?.aliases || [])
  ].filter(Boolean);
}

function normalizeMatchTitle(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(season|part|cour)\s*\d+\b/g, " ")
    .replace(/\b\d+(st|nd|rd|th)\s*season\b/g, " ")
    .replace(/\bseason\s*[ivxlcdm]+\b/g, " ")
    .replace(/\b(that time i got reincarnated as a slime)\b/g, "tensei shitara slime datta ken")
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matchAnimeTitle(mainTitle, anipubTitle) {
  const normalizedMain = normalizeMatchTitle(mainTitle);
  const normalizedAnipub = normalizeMatchTitle(anipubTitle);
  if (!normalizedMain || !normalizedAnipub) return false;
  return normalizedMain.includes(normalizedAnipub)
    || normalizedAnipub.includes(normalizedMain)
    || normalizedMain.split(" ").slice(0, 3).join(" ") === normalizedAnipub.split(" ").slice(0, 3).join(" ");
}

function titleMatchScore(show, candidate) {
  const mainTitles = animeTitleCandidates(show);
  const candidateTitles = animeTitleCandidates(candidate);
  const mainSeason = extractSeasonNumber(show.title, 1);
  const candidateSeason = extractSeasonNumber(candidate.title, 1);
  let best = 0;
  mainTitles.forEach((mainTitle) => {
    candidateTitles.forEach((candidateTitle) => {
      const main = normalizeMatchTitle(mainTitle);
      const ani = normalizeMatchTitle(candidateTitle);
      if (!main || !ani) return;
      
      let score = 0;
      if (main === ani) {
        score = 100;
      } else if (main.includes(ani) || ani.includes(main)) {
        score = 80;
        const mainWords = new Set(main.split(" "));
        const aniWords = new Set(ani.split(" "));
        const symDiff = new Set();
        mainWords.forEach(w => { if (!aniWords.has(w)) symDiff.add(w); });
        aniWords.forEach(w => { if (!mainWords.has(w)) symDiff.add(w); });
        const stopWords = new Set([
          "movie", "film", "pelicula", "tv", "special", "ova", "ona", "the", "of", "in", "a", "an",
          "sub", "dub", "esp", "lat", "spanish", "latino", "la", "el", "y", "en", "con", "de", "del",
          "un", "una", "las", "los", "capitulo", "episode", "ep", "temporada", "season", "part", "parte",
          "hd", "sd", "bluray", "bd", "uncut", "censored", "uncensored"
        ]);
        const filteredDiff = [...symDiff].filter(w => w && !stopWords.has(w));
        if (filteredDiff.length > 0) {
          score = 0; 
        }
      } else if (matchAnimeTitle(mainTitle, candidateTitle)) {
        score = 60;
      }
      // Romanisations disagree about punctuation far more often than about
      // letters: the AnimeAV1 catalogue writes "Tenkou-saki no Seiso Karen...",
      // AniList writes "Tenkousaki no Seiso Karen...". normalizeMatchTitle turns
      // punctuation into a SPACE, so those become "tenkou saki ..." vs
      // "tenkousaki ..." - not equal, neither containing the other, and the
      // match was thrown away. Comparing the space-free forms makes them the one
      // title they actually are.
      if (score < 100) {
        const mainCompact = main.replace(/\s+/g, "");
        const aniCompact = ani.replace(/\s+/g, "");
        if (mainCompact && mainCompact === aniCompact) score = 100;
      }
      best = Math.max(best, score);
    });
  });
  if (best && mainSeason === candidateSeason) best += 12;
  if (best && mainSeason !== candidateSeason && /season|part|\d+(st|nd|rd|th)/i.test(show.title)) best -= 18;
  return best;
}

function findAniPubShowForTitle(showOrTitle) {
  const items = anipubCatalogItems();
  const ranked = items
    .map((item) => ({ item, score: titleMatchScore(typeof showOrTitle === "string" ? { title: showOrTitle } : showOrTitle, item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.item || null;
}

function debugAniPubMatch(showOrTitle) {
  const sourceShow = typeof showOrTitle === "string" ? { title: showOrTitle } : showOrTitle;
  return anipubCatalogItems()
    .map((item) => ({ title: item.title, id: item.id, score: titleMatchScore(sourceShow, item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}

async function loadAnipubCatalogInBackground() {
  if (anipubCatalogCache || anipubCatalogLoadingPromise) return anipubCatalogLoadingPromise;
  anipubCatalogLoadingPromise = (async () => {
    try {
      const source = { ...getAniPubSource(), endpoint: ANIPUB_FULL_CATALOG_ENDPOINT, pageSize: 12000 };
      const catalog = await timedRequest("AniPub full catalog", () => fetchExternalCatalogData(source));
      anipubCatalogCache = catalog;
      writeResponseCache("anipub-full-catalog", catalog);
      if (!getAniPubSection().items?.length) {
        state.addonSections = [
          ...state.addonSections.filter((entry) => entry.id !== source.id),
          {
            id: source.id,
            name: source.name || "AniPub",
            type: source.type || "online-addon",
            items: catalog.items,
            source,
            page: catalog.page,
            nextPage: catalog.nextPage,
            hasMore: catalog.hasMore,
            totalResults: catalog.totalResults,
            paginated: Boolean(catalog.hasMore || catalog.nextPage)
          }
        ];
        if (state.route === "anipub") render();
      }
      console.log(`AniPub catalog loaded: ${catalog.items.length} anime`);
    } catch (error) {
      console.warn("Failed to load AniPub catalog:", error);
    } finally {
      anipubCatalogLoadingPromise = null;
    }
  })();
  return anipubCatalogLoadingPromise;
}

async function loadAniPubUntilMatch(title, maxPages = 10) {
  await waitForAniPubCatalog(2000);
  await ensureAniPubCatalogLoaded();
  let match = findAniPubShowForTitle(title);
  if (match) return match;
  const section = getAniPubSection();
  for (let attempt = 0; section.hasMore && attempt < maxPages; attempt += 1) {
    await loadMoreAddonSection(section);
    match = findAniPubShowForTitle(title);
    if (match) return match;
  }
  return null;
}

async function waitForAniPubCatalog(timeoutMs = 2000) {
  if (anipubCatalogCache) return;
  if (!anipubCatalogLoadingPromise) loadAnipubCatalogInBackground();
  const start = Date.now();
  while (!anipubCatalogCache && Date.now() - start < timeoutMs) {
    await wait(100);
  }
}

function getAniPubEpisodeFallbackKey(show, episode, seasonNumber = 1) {
  const title = normalizeMatchTitle(show?.title || show || "unknown");
  const episodeNumber = Number(episode?.episode || episode?.number || episode || 1) || 1;
  return `${ANIPUB_EPISODE_FALLBACK_PREFIX}${title}:s${Number(seasonNumber) || 1}:e${episodeNumber}`;
}

function readAniPubEpisodeFallback(key) {
  try {
    const cached = JSON.parse(localStorage.getItem(key) || "null");
    if (!cached || cached.expiry <= Date.now()) {
      localStorage.removeItem(key);
      return null;
    }
    return cached;
  } catch (error) {
    localStorage.removeItem(key);
    return null;
  }
}

function writeAniPubEpisodeFallback(key, payload) {
  localStorage.setItem(key, JSON.stringify({
    ...payload,
    catalogSize: anipubCatalogItems().length,
    expiry: Date.now() + ANIPUB_EPISODE_FALLBACK_TTL
  }));
}

function getAniPubEpisodeCache(id) {
  const key = String(id || "");
  const memory = anipubEpisodesCache.get(key);
  if (memory?.expiry > Date.now()) return memory.payload;
  if (memory) anipubEpisodesCache.delete(key);
  try {
    const cached = JSON.parse(localStorage.getItem(`${ANIPUB_EPISODE_FALLBACK_PREFIX}list:${key}`) || "null");
    if (!cached?.expiry || cached.expiry <= Date.now()) {
      localStorage.removeItem(`${ANIPUB_EPISODE_FALLBACK_PREFIX}list:${key}`);
      return null;
    }
    anipubEpisodesCache.set(key, cached);
    return cached.payload;
  } catch (error) {
    localStorage.removeItem(`${ANIPUB_EPISODE_FALLBACK_PREFIX}list:${key}`);
    return null;
  }
}

function setAniPubEpisodeCache(id, payload) {
  const key = String(id || "");
  const cached = {
    payload,
    expiry: Date.now() + ANIPUB_EPISODE_FALLBACK_TTL
  };
  anipubEpisodesCache.set(key, cached);
  try {
    localStorage.setItem(`${ANIPUB_EPISODE_FALLBACK_PREFIX}list:${key}`, JSON.stringify(cached));
  } catch (error) {
    // Offline fallback is best-effort on TV browsers.
  }
}


function getLanguagePreferences() {
  try {
    const preferences = JSON.parse(localStorage.getItem(LANGUAGE_PREFERENCES_KEY) || "null");
    return {
      audio: preferences?.audio || "japanese",
      subtitles: preferences?.subtitles || "spanish"
    };
  } catch (error) {
    return { audio: "japanese", subtitles: "spanish" };
  }
}

let watchLanguageChoicePromise = null;

function preferredWatchLanguage() {
  if (!LATINO_DUB_ENABLED) return "sub";
  if (state.watchLanguageChoice === "spanish") return "spanish";
  return "sub";
}

function episodeHasLatinoDub(show = state.activeShow || {}, episode = state.activeEpisode?.episode) {
  if (!showHasLatinoDub(show)) return false;
  if (!episode) return true;
  const episodeNumber = getCanonicalEpisodeNumber(episode, null);
  if (episodeNumber === null) return true;
  return episodeNumber <= Number(show.latinoEpisodeCount || 0);
}

function preferredWatchLanguageForEpisode(show = state.activeShow || {}, episode = state.activeEpisode?.episode) {
  return preferredWatchLanguage() === "spanish" && episodeHasLatinoDub(show, episode)
    ? "spanish"
    : "sub";
}

function syncWatchVersionToggle(show = state.activeShow || {}) {
  if (!watchVersionToggle) return;
  const isAdultShow = typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show);
  const tagged = !isAdultShow && showHasLatinoDub(show);
  watchVersionToggle.hidden = !tagged;
  if (!tagged) return;

  const activeEpisode = state.activeEpisode?.episode;
  const latinoAvailable = episodeHasLatinoDub(show, activeEpisode);
  const selected = preferredWatchLanguageForEpisode(show, activeEpisode);
  const subButton = watchVersionToggle.querySelector('[data-watch-version="sub"]');
  const latinoButton = watchVersionToggle.querySelector('[data-watch-version="spanish"]');
  if (subButton) {
    subButton.classList.toggle("is-selected", selected === "sub");
    subButton.setAttribute("aria-pressed", selected === "sub" ? "true" : "false");
  }
  if (latinoButton) {
    latinoButton.disabled = !latinoAvailable;
    latinoButton.classList.toggle("is-selected", selected === "spanish");
    latinoButton.setAttribute("aria-pressed", selected === "spanish" ? "true" : "false");
    latinoButton.title = latinoAvailable
      ? "Play with Latino audio"
      : `Latino audio is available through episode ${Number(show.latinoEpisodeCount || 0)}`;
  }
}

function invalidateAnimeNeonLanguageSelection(show, episode) {
  if (!show || !episode) return;
  episode._animeNeonLanguageGeneration = Number(episode._animeNeonLanguageGeneration || 0) + 1;
  resetEpisodeProviderSource(show, episode, "animeneon");
  episode._playbackIntentWarmPromise = null;
  episode._playbackIntentEagerPromise = null;
  episode._reliablePrimaryWarmPromise = null;
  episode.sourceOptionsChecked = "";
  episode.playbackSourceLookupComplete = false;
  episode.playbackFailureFallbacksComplete = false;
}

function saveWatchLanguageChoice(choice, options = {}) {
  const next = choice === "spanish" ? "spanish" : "sub";
  const changed = state.watchLanguageChoice !== next;
  state.watchLanguageChoice = next;
  localStorage.setItem(WATCH_LANGUAGE_CHOICE_KEY, next);
  localStorage.setItem(LANGUAGE_PREFERENCES_KEY, JSON.stringify(
    next === "spanish"
      ? { audio: "spanish", subtitles: "none" }
      : { audio: "japanese", subtitles: "spanish" }
  ));
  if (changed && options.refreshActive !== false) {
    invalidateAnimeNeonLanguageSelection(state.activeShow, state.activeEpisode?.episode);
  }
  syncWatchVersionToggle(state.activeShow || {});
  return next;
}

function ensureWatchLanguageChoice(show) {
  if (!show || (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show))) {
    return Promise.resolve(preferredWatchLanguage());
  }
  if (!episodeHasLatinoDub(show, state.activeEpisode?.episode)) return Promise.resolve("sub");
  if (state.watchLanguageChoice) return Promise.resolve(preferredWatchLanguage());
  if (watchLanguageChoicePromise) return watchLanguageChoicePromise;

  const spanishUi = state.appLanguage === "es";
  const backdrop = document.createElement("div");
  backdrop.className = "watch-language-backdrop";
  backdrop.innerHTML = `
    <section class="watch-language-dialog" role="dialog" aria-modal="true" aria-labelledby="watchLanguageTitle">
      <div class="watch-language-mark" aria-hidden="true">文</div>
      <div class="watch-language-heading">
        <span>${spanishUi ? "VERSION DE REPRODUCCION" : "PLAYBACK VERSION"}</span>
        <h2 id="watchLanguageTitle">${spanishUi ? "¿Como quieres verlo?" : "How do you want to watch?"}</h2>
        <p>${spanishUi
          ? "ZenkaiTV priorizara esta version cuando este disponible. Puedes cambiarla en Configuracion."
          : "ZenkaiTV will prefer this version when it is available. You can change it in Settings."}</p>
      </div>
      <div class="watch-language-options">
        <button class="watch-language-option focusable" type="button" data-watch-language="spanish">
          <b>${spanishUi ? "Audio latino" : "Latino audio"}</b>
          <small>${spanishUi ? "Doblaje en español latino" : "Latin American Spanish dub"}</small>
          <span aria-hidden="true">ES</span>
        </button>
        <button class="watch-language-option is-recommended focusable" type="button" data-watch-language="sub">
          <b>Sub Español</b>
          <small>${spanishUi ? "Audio japones con subtitulos" : "Japanese audio with Spanish subtitles"}</small>
          <span aria-hidden="true">JP</span>
        </button>
      </div>
    </section>
  `;
  document.body.appendChild(backdrop);
  document.body.classList.add("watch-language-open");

  watchLanguageChoicePromise = new Promise((resolve) => {
    const finish = (choice) => {
      const selected = saveWatchLanguageChoice(choice);
      backdrop.remove();
      document.body.classList.remove("watch-language-open");
      watchLanguageChoicePromise = null;
      resolve(selected);
    };
    backdrop.querySelectorAll("[data-watch-language]").forEach((button) => {
      button.addEventListener("click", () => finish(button.dataset.watchLanguage));
    });
    window.setTimeout(() => backdrop.querySelector('[data-watch-language="sub"]')?.focus(), 0);
  });
  refreshFocusables();
  return watchLanguageChoicePromise;
}

function getAvailableAudioTracks(episode = {}) {
  const values = [
    episode.audioTracks,
    episode.audio,
    episode.audios,
    episode.languages
  ].find((value) => Array.isArray(value) || typeof value === "string");
  const tracks = Array.isArray(values) ? values : values ? [values] : [];
  const normalized = tracks.map(normalizeLanguagePreference).filter(Boolean);
  return [...new Set(["japanese", ...normalized, "spanish", "english"])];
}

function getAvailableSubtitles(episode = {}) {
  const tracks = normalizeSubtitleTracks(episode);
  const normalized = tracks
    .map((track) => normalizeLanguagePreference(track.language || track.label))
    .filter(Boolean);
  const extra = [episode.subtitles, episode.subs, episode.captions]
    .flatMap((value) => Array.isArray(value) ? value : value ? [value] : [])
    .map((value) => normalizeLanguagePreference(typeof value === "string" ? value : value.language || value.lang || value.label || value.name))
    .filter(Boolean);
  return [...new Set(["spanish", "spanish-translated", ...normalized, ...extra, "english", "none"])];
}

function normalizeLanguagePreference(value) {
  const text = String(value || "").toLowerCase();
  if (/\b(ja|jp|jpn|japanese|japon[eé]s)\b/.test(text)) return "japanese";
  if (/\b(es|spa|spanish|español|castellano)\b/.test(text)) return "spanish";
  if (/spanish-translated|translated-spanish|es-translated/.test(text)) return "spanish-translated";
  if (/\b(en|eng|english|ingl[eé]s)\b/.test(text)) return "english";
  if (text === "none") return "none";
  return "";
}

function languageOptionLabel(value, type = "audio") {
  const names = {
    japanese: type === "audio" ? t("japaneseAudio") : "Japanese Subtitles",
    spanish: type === "audio" ? t("spanishAudio") : t("spanishSubtitles"),
    "spanish-translated": t("translatedSpanishSubtitles"),
    english: type === "audio" ? t("englishAudio") : t("englishSubtitles"),
    none: t("noSubtitles")
  };
  return names[value] || value;
}

function getAniPubEpisodeList(matched) {
  if (!matched) return [];
  const cacheKey = matched.aniPubId || matched.id;
  const cached = getAniPubEpisodeCache(cacheKey);
  if (cached?.length) return cached;
  if (!anipubEpisodesCache.has(cacheKey)) {
    const seasons = matched.seasons?.length ? matched.seasons : groupEpisodesBySeason(matched.episodes || []);
    const episodes = seasons.flatMap((season) =>
      (season.episodes || []).map((episode) => ({
        ...episode,
        season: episode.season || season.season || 1
      }))
    );
    setAniPubEpisodeCache(cacheKey, episodes);
  }
  return anipubEpisodesCache.get(cacheKey)?.payload || [];
}

function findAniPubEpisode(matched, episodeNumber, seasonNumber = 1) {
  const episodes = getAniPubEpisodeList(matched);
  const exact = episodes.find((entry) =>
    Number(entry.episode || entry.number) === Number(episodeNumber)
    && Number(entry.season || 1) === Number(seasonNumber || 1)
  );
  return exact || episodes.find((entry) => Number(entry.episode || entry.number) === Number(episodeNumber));
}

async function resolveEpisodeWithAniPubFallback(show, episode) {
  if (!show || !episode) return null;
  await waitForAniPubCatalog(5000);
  let matched = findAniPubShowForTitle(show);
  if (!matched) matched = await loadAniPubUntilMatch(show.title);
  console.log(`Searching AniPub for: "${show.title}"`);
  console.log(`Found match: ${matched?.title || "none"}`);
  if (!matched) return null;

  const episodeNumber = Number(episode.episode || episode.number);
  const targetEpisode = findAniPubEpisode(matched, episodeNumber, episode.season || 1);
  console.log(`Episode ${episodeNumber} externalUrl: ${targetEpisode?.externalUrl || targetEpisode?.streamResolver?.endpoint || ""}`);
  if (!targetEpisode?.streamResolver && !targetEpisode?.externalUrl) return null;
  return {
    streamResolver: targetEpisode.streamResolver,
    externalUrl: targetEpisode.externalUrl,
    externalType: targetEpisode.externalType || (targetEpisode.externalUrl ? "iframe" : ""),
    source: "AniPub",
    match: matched
  };
}

async function resolveEpisodeWithFallback(show, episode, seasonNumber = 1) {
  const directUrl = getEpisodeUrl(episode);
  if (directUrl) return { type: "direct", url: directUrl };
  if (!show || !episode || isAniPubShow(show)) return { type: "none" };

  const cacheKey = getAniPubEpisodeFallbackKey(show, episode, seasonNumber);
  const cached = readAniPubEpisodeFallback(cacheKey);
  if (cached) {
    if (cached.found && cached.externalUrl) {
      episode.externalUrl = cached.externalUrl;
      episode.externalType = "iframe";
      episode.server = "via AniPub";
      episode.viaAniPub = true;
      episode.locked = false;
      addEpisodeSourceOption(episode, {
        id: "anipub",
        label: "AniPub",
        type: "iframe",
        externalUrl: cached.externalUrl
      });
      return { type: "iframe", externalUrl: cached.externalUrl, source: "AniPub" };
    }
    const currentCatalogSize = anipubCatalogItems().length;
    if (cached.catalogSize >= 1000 && currentCatalogSize <= cached.catalogSize) return { type: "none" };
    localStorage.removeItem(cacheKey);
  }

  await waitForAniPubCatalog(anipubCatalogItems().length >= 1000 ? 1000 : 9000);
  let matched = findAniPubShowForTitle(show);
  if (!matched) matched = await loadAniPubUntilMatch(show.title, 20);
  console.log(`Searching AniPub for: "${show.title}"`);
  console.log(`Found match: ${matched?.title || "none"}`);
  if (!matched) console.log("AniPub top candidates:", debugAniPubMatch(show));
  if (!matched) {
    if (anipubCatalogCache || getAniPubSection().items?.length) writeAniPubEpisodeFallback(cacheKey, { found: false });
    const anime1vFallback = await resolveEpisodeWithAnime1vFallback(show, episode, seasonNumber);
    return anime1vFallback.type !== "none" ? anime1vFallback : { type: "none" };
  }

  const episodeNumber = Number(episode.episode || episode.number || 1);
  const targetEpisode = findAniPubEpisode(matched, episodeNumber, seasonNumber);
  console.log(`Episode ${episodeNumber} externalUrl: ${targetEpisode?.externalUrl || targetEpisode?.streamResolver?.endpoint || ""}`);
  if (!targetEpisode) {
    writeAniPubEpisodeFallback(cacheKey, { found: false });
    const anime1vFallback = await resolveEpisodeWithAnime1vFallback(show, episode, seasonNumber);
    return anime1vFallback.type !== "none" ? anime1vFallback : { type: "none" };
  }

  if (targetEpisode.externalUrl) {
    episode.externalUrl = targetEpisode.externalUrl;
    episode.externalType = targetEpisode.externalType || "iframe";
    episode.server = "via AniPub";
    episode.viaAniPub = true;
    episode.locked = false;
    addEpisodeSourceOption(episode, {
      id: "anipub",
      label: "AniPub",
      type: "iframe",
      externalUrl: targetEpisode.externalUrl
    });
    writeAniPubEpisodeFallback(cacheKey, { found: true, externalUrl: targetEpisode.externalUrl });
    return { type: "iframe", externalUrl: targetEpisode.externalUrl, source: "AniPub" };
  }

  if (targetEpisode.streamResolver) {
    episode.streamResolver = targetEpisode.streamResolver;
    episode.server = "via AniPub";
    episode.viaAniPub = true;
    episode.locked = false;
    const resolvedDirectUrl = await resolveEpisodeStream(episode);
    if (resolvedDirectUrl) return { type: "direct", url: resolvedDirectUrl };
    if (episode.externalUrl) {
      writeAniPubEpisodeFallback(cacheKey, { found: true, externalUrl: episode.externalUrl });
      return { type: "iframe", externalUrl: episode.externalUrl, source: "AniPub" };
    }
  }

  writeAniPubEpisodeFallback(cacheKey, { found: false });
  const anime1vFallback = await resolveEpisodeWithAnime1vFallback(show, episode, seasonNumber);
  if (anime1vFallback.type !== "none") return anime1vFallback;
  return { type: "none" };
}

async function resolveEpisodeWithAnime1vFallback(show, episode, seasonNumber = 1) {
  if (!show || !episode || isAnime1vShow(show)) return { type: "none" };
  const episodeNumber = Number(episode.episode || episode.number || 1);
  const cacheKey = `${ANIME1V_FALLBACK_PREFIX}${normalizeTitle(show.title)}:s${seasonNumber}:e${episodeNumber}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached?.expiry > Date.now()) {
      if (!cached.found) return { type: "none" };
      if (cached.videoUrl) {
        episode.videoUrl = cached.videoUrl;
        episode.locked = false;
        addEpisodeSourceOption(episode, {
          id: "anime1v",
          label: "Anime1v",
          type: "direct",
          videoUrl: cached.videoUrl
        });
        return { type: "direct", url: cached.videoUrl, source: "Anime1v" };
      }
      if (cached.externalUrl) {
        episode.externalUrl = cached.externalUrl;
        episode.externalType = "iframe";
        episode.locked = false;
        addEpisodeSourceOption(episode, {
          id: "anime1v",
          label: "Anime1v",
          type: "iframe",
          externalUrl: cached.externalUrl
        });
        return { type: "iframe", externalUrl: cached.externalUrl, source: "Anime1v" };
      }
    }
  } catch (error) {
    localStorage.removeItem(cacheKey);
  }

  try {
    const searchUrl = withAnime1vApiKey(`/api/anime1v/search?q=${encodeURIComponent(stripSeasonFromTitle(show.title))}`);
    const searchResponse = await fetchWithTimeout(searchUrl, { cache: "no-store" }, 12000);
    if (!searchResponse.ok) throw new Error("Anime1v search unavailable");
    const searchPayload = await searchResponse.json();
    const candidates = Array.isArray(searchPayload.items) ? searchPayload.items : [];
    const matched = candidates
      .map((candidate) => ({ candidate, score: titleMatchScore(show, candidate) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.candidate;
    if (!matched?.anime1vUrl) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + ANIME1V_FALLBACK_TTL }));
      return { type: "none" };
    }

    const episodeUrl = new URL(withAnime1vApiKey("/api/anime1v/episodes"), location.origin);
    episodeUrl.searchParams.set("url", matched.anime1vUrl);
    if (matched.provider) episodeUrl.searchParams.set("provider", matched.provider);
    const episodeResponse = await fetchWithTimeout(episodeUrl.toString(), { cache: "no-store" }, 16000);
    if (!episodeResponse.ok) throw new Error("Anime1v episode list unavailable");
    const episodePayload = await episodeResponse.json();
    const episodes = Array.isArray(episodePayload.episodes) ? episodePayload.episodes : [];
    const targetEpisode = episodes.find((entry) => Number(entry.episode || entry.number) === episodeNumber);
    if (!targetEpisode) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + ANIME1V_FALLBACK_TTL }));
      return { type: "none" };
    }

    Object.assign(episode, targetEpisode, {
      server: targetEpisode.server || "via Anime1v",
      locked: false
    });
    const directUrl = getEpisodeUrl(episode);
    if (directUrl) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: true, videoUrl: directUrl, expiry: Date.now() + ANIME1V_FALLBACK_TTL }));
      addEpisodeSourceOption(episode, {
        id: "anime1v",
        label: "Anime1v",
        type: "direct",
        videoUrl: directUrl
      });
      return { type: "direct", url: directUrl, source: "Anime1v" };
    }
    if (episode.streamResolver) {
      const resolvedUrl = await resolveEpisodeStream(episode);
      if (resolvedUrl) {
        localStorage.setItem(cacheKey, JSON.stringify({ found: true, videoUrl: resolvedUrl, expiry: Date.now() + ANIME1V_FALLBACK_TTL }));
        addEpisodeSourceOption(episode, {
          id: "anime1v",
          label: "Anime1v",
          type: "direct",
          videoUrl: resolvedUrl
        });
        return { type: "direct", url: resolvedUrl, source: "Anime1v" };
      }
    }
    if (episode.externalUrl) {
      episode.externalType = episode.externalType || "iframe";
      localStorage.setItem(cacheKey, JSON.stringify({ found: true, externalUrl: episode.externalUrl, expiry: Date.now() + ANIME1V_FALLBACK_TTL }));
      addEpisodeSourceOption(episode, {
        id: "anime1v",
        label: "Anime1v",
        type: "iframe",
        externalUrl: episode.externalUrl
      });
      return { type: "iframe", externalUrl: episode.externalUrl, source: "Anime1v" };
    }
  } catch (error) {
    console.warn("Anime1v fallback failed:", error);
  }
  return { type: "none" };
}

async function resolveEpisodeWithJimovFallback(show, episode, seasonNumber = 1) {
  if (!show || !episode || isJimovShow(show)) return { type: "none" };
  const episodeNumber = Number(episode.episode || episode.number || 1);
  const cacheKey = `${JIMOV_FALLBACK_PREFIX}${normalizeTitle(show.title)}:s${seasonNumber}:e${episodeNumber}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached?.expiry > Date.now()) {
      if (!cached.found) return { type: "none" };
      (cached.sourceOptions || []).forEach((option) => addEpisodeSourceOption(episode, option));
      if (cached.videoUrl) episode.videoUrl = episode.videoUrl || cached.videoUrl;
      if (cached.externalUrl) {
        episode.externalUrl = episode.externalUrl || cached.externalUrl;
        episode.externalType = episode.externalType || "iframe";
      }
      episode.locked = false;
      if (cached.videoUrl) return { type: "direct", url: cached.videoUrl, source: "JIMOV TioAnime" };
      if (cached.externalUrl) return { type: "iframe", externalUrl: cached.externalUrl, source: "JIMOV TioAnime" };
    }
  } catch (error) {
    localStorage.removeItem(cacheKey);
  }

  try {
    const catalogUrl = new URL("/api/jimov/tioanime/catalog", location.origin);
    catalogUrl.searchParams.set("q", stripSeasonFromTitle(show.title));
    catalogUrl.searchParams.set("limit", "12");
    const catalogResponse = await fetchWithTimeout(catalogUrl.toString(), { cache: "no-store" }, 12000);
    if (!catalogResponse.ok) throw new Error("JIMOV catalog unavailable");
    const catalogPayload = await catalogResponse.json();
    const candidates = Array.isArray(catalogPayload.items) ? catalogPayload.items : [];
    const matched = candidates
      .map((candidate) => ({ candidate, score: titleMatchScore(show, candidate) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.candidate;
    if (!matched?.jimovUrl && !matched?.siteUrl) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + JIMOV_FALLBACK_TTL }));
      return { type: "none" };
    }

    const infoUrl = new URL("/api/jimov/tioanime/info", location.origin);
    infoUrl.searchParams.set("url", matched.jimovUrl || matched.siteUrl);
    const infoResponse = await fetchWithTimeout(infoUrl.toString(), { cache: "no-store" }, 16000);
    if (!infoResponse.ok) throw new Error("JIMOV episode list unavailable");
    const infoPayload = await infoResponse.json();
    const episodes = Array.isArray(infoPayload.episodes) ? infoPayload.episodes : [];
    const targetEpisode = episodes.find((entry) => Number(entry.episode || entry.number) === episodeNumber);
    if (!targetEpisode) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + JIMOV_FALLBACK_TTL }));
      return { type: "none" };
    }

    const sourceOptions = normalizeEpisodeSourceOptions(targetEpisode).map((option) => ({
      ...option,
      id: option.id?.startsWith("jimov") ? option.id : `jimov-${option.id || option.label || "source"}`,
      label: option.label || "JIMOV TioAnime"
    }));
    sourceOptions.forEach((option) => addEpisodeSourceOption(episode, option));
    const directUrl = getEpisodeUrl(targetEpisode);
    const externalUrl = targetEpisode.externalUrl || "";
    if (directUrl && !getEpisodeUrl(episode)) episode.videoUrl = directUrl;
    if (externalUrl && !episode.externalUrl) {
      episode.externalUrl = externalUrl;
      episode.externalType = targetEpisode.externalType || "iframe";
    }
    episode.server = episode.server || "JIMOV TioAnime";
    episode.locked = false;
    localStorage.setItem(cacheKey, JSON.stringify({
      found: Boolean(directUrl || externalUrl || sourceOptions.length),
      videoUrl: directUrl,
      externalUrl,
      sourceOptions,
      expiry: Date.now() + JIMOV_FALLBACK_TTL
    }));
    if (directUrl) return { type: "direct", url: directUrl, source: "JIMOV TioAnime" };
    if (externalUrl) return { type: "iframe", externalUrl, source: "JIMOV TioAnime" };
  } catch (error) {
    console.warn("JIMOV fallback failed:", error);
  }
  return { type: "none" };
}

const ALLANIME_FALLBACK_PREFIX = "animetv-allanime-fallback:";
const ALLANIME_FALLBACK_TTL = 1000 * 60 * 45;

async function resolveEpisodeWithAllAnimeFallback(show, episode, seasonNumber = 1) {
  if (!show || !episode) return { type: "none" };
  const episodeNumber = Number(episode.episode || episode.number || 1);
  const cacheKey = `${ALLANIME_FALLBACK_PREFIX}${normalizeTitle(show.title)}:s${seasonNumber}:e${episodeNumber}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached?.expiry > Date.now()) {
      if (!cached.found) return { type: "none" };
      (cached.sourceOptions || []).forEach((option) => addEpisodeSourceOption(episode, option));
      if (cached.videoUrl) episode.videoUrl = episode.videoUrl || cached.videoUrl;
      if (cached.externalUrl && !episode.externalUrl) {
        episode.externalUrl = cached.externalUrl;
        episode.externalType = cached.externalType || "iframe";
      }
      episode.locked = false;
      if (cached.videoUrl) return { type: "direct", url: cached.videoUrl, source: "AllAnime" };
      if (cached.externalUrl) return { type: "iframe", externalUrl: cached.externalUrl, source: "AllAnime" };
    }
  } catch (error) {
    localStorage.removeItem(cacheKey);
  }

  try {
    // 1. Search AllAnime for this show
    const searchUrl = new URL("/api/allanime/search", location.origin);
    searchUrl.searchParams.set("q", stripSeasonFromTitle(show.title));
    searchUrl.searchParams.set("limit", "8");
    const searchResponse = await fetchWithTimeout(searchUrl.toString(), { cache: "no-store" }, 10000);
    if (!searchResponse.ok) throw new Error("AllAnime search unavailable");
    const searchPayload = await searchResponse.json();
    const candidates = Array.isArray(searchPayload.items) ? searchPayload.items : [];
    const matched = candidates
      .map((candidate) => ({ candidate, score: titleMatchScore(show, candidate) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.candidate;
    if (!matched?.allAnimeId && !matched?.id) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + ALLANIME_FALLBACK_TTL }));
      return { type: "none" };
    }

    // 2. Get stream URLs for this episode
    const watchUrl = new URL("/api/allanime/watch", location.origin);
    watchUrl.searchParams.set("id", matched.allAnimeId || matched.id);
    watchUrl.searchParams.set("ep", String(episodeNumber));
    watchUrl.searchParams.set("lang", "sub");
    const watchResponse = await fetchWithTimeout(watchUrl.toString(), { cache: "no-store" }, 10000);
    if (!watchResponse.ok) throw new Error("AllAnime watch unavailable");
    const watchPayload = await watchResponse.json();
    const streamItems = Array.isArray(watchPayload.sources) ? watchPayload.sources : [];
    if (!streamItems.length) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + ALLANIME_FALLBACK_TTL }));
      return { type: "none" };
    }

    // 3. Build source options from stream items
    const sourceOptions = streamItems.slice(0, 6).map((item, index) => ({
      id: `allanime-${item.sourceName || index}`,
      label: `AllAnime · ${item.sourceName || `Source ${index + 1}`}`,
      type: item.type === "direct" ? "direct" : "iframe",
      videoUrl: item.type === "direct" ? item.url : "",
      externalUrl: item.type !== "direct" ? item.url : "",
      externalType: "iframe"
    })).filter((option) => option.videoUrl || option.externalUrl);

    if (!sourceOptions.length) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + ALLANIME_FALLBACK_TTL }));
      return { type: "none" };
    }

    sourceOptions.forEach((option) => addEpisodeSourceOption(episode, option));
    const directOption = sourceOptions.find((option) => option.videoUrl);
    const iframeOption = sourceOptions.find((option) => option.externalUrl);
    if (directOption) episode.videoUrl = episode.videoUrl || directOption.videoUrl;
    if (iframeOption && !episode.externalUrl) {
      episode.externalUrl = iframeOption.externalUrl;
      episode.externalType = "iframe";
    }
    episode.server = episode.server || "AllAnime";
    episode.locked = false;

    const saveVideoUrl = directOption?.videoUrl || "";
    const saveExternalUrl = iframeOption?.externalUrl || "";
    const saveExternalType = saveExternalUrl ? "iframe" : "";
    localStorage.setItem(cacheKey, JSON.stringify({
      found: true,
      videoUrl: saveVideoUrl,
      externalUrl: saveExternalUrl,
      externalType: saveExternalType,
      sourceOptions,
      expiry: Date.now() + ALLANIME_FALLBACK_TTL
    }));
    if (saveVideoUrl) return { type: "direct", url: saveVideoUrl, source: "AllAnime" };
    if (saveExternalUrl) return { type: "iframe", externalUrl: saveExternalUrl, source: "AllAnime" };
  } catch (error) {
    console.warn("AllAnime fallback failed:", error);
  }
  return { type: "none" };
}

async function resolveEpisodeWithRapidAnimeFallback(show, episode, seasonNumber = 1) {
  if (!show || !episode || isRapidAnimeShow(show)) return { type: "none" };
  const episodeNumber = Number(episode.episode || episode.number || 1);
  const cacheKey = `animetv-rapid-fallback:${normalizeTitle(show.title)}:s${seasonNumber}:e${episodeNumber}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached?.expiry > Date.now()) {
      if (!cached.found) return { type: "none" };
      if (cached.sourceOptions?.length) cached.sourceOptions.forEach((option) => addEpisodeSourceOption(episode, option));
      if (cached.videoUrl) episode.videoUrl = episode.videoUrl || cached.videoUrl;
      episode.locked = false;
      if (cached.videoUrl) return { type: "direct", url: cached.videoUrl, source: "RapidAPI" };
    }
  } catch (error) {
    localStorage.removeItem(cacheKey);
  }

  try {
    const searchUrl = new URL("/api/rapid-anime/search", location.origin);
    searchUrl.searchParams.set("q", stripSeasonFromTitle(show.title));
    const searchResponse = await fetchWithTimeout(searchUrl.toString(), { cache: "no-store" }, 28000);
    if (!searchResponse.ok) throw new Error("RapidAPI search unavailable");
    const searchPayload = await searchResponse.json();
    const candidates = Array.isArray(searchPayload.items) ? searchPayload.items : [];
    const matched = candidates
      .map((candidate) => ({ candidate, score: titleMatchScore(show, candidate) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.candidate;
    const rapidId = matched?.rapidAnimeId || String(matched?.id || "").replace(/^rapid-anime-/, "");
    if (!rapidId) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + RESPONSE_CACHE_TTL }));
      return { type: "none" };
    }

    const infoUrl = new URL("/api/rapid-anime/info", location.origin);
    infoUrl.searchParams.set("id", rapidId);
    const infoResponse = await fetchWithTimeout(infoUrl.toString(), { cache: "no-store" }, 28000);
    if (!infoResponse.ok) throw new Error("RapidAPI episode list unavailable");
    const infoPayload = await infoResponse.json();
    const episodes = Array.isArray(infoPayload.episodes) ? infoPayload.episodes : [];
    const targetEpisode = episodes.find((entry) =>
      Number(entry.episode || entry.number) === episodeNumber
      && Number(entry.season || 1) === Number(seasonNumber || 1)
    ) || episodes.find((entry) => Number(entry.episode || entry.number) === episodeNumber);
    if (!targetEpisode) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + RESPONSE_CACHE_TTL }));
      return { type: "none" };
    }

    const rapidOptions = normalizeEpisodeSourceOptions(targetEpisode).map((option) => ({
      ...option,
      id: option.id?.startsWith("rapid") ? option.id : `rapid-${option.id || normalizeTitle(option.label || "source")}`,
      label: option.label || "RapidAPI"
    }));
    rapidOptions.forEach((option) => addEpisodeSourceOption(episode, option));
    if (targetEpisode.streamResolver) addEpisodeSourceOption(episode, {
      id: "rapid-resolver",
      label: "RapidAPI",
      type: "resolver",
      streamResolver: targetEpisode.streamResolver
    });
    const directUrl = getEpisodeUrl(targetEpisode);
    if (directUrl && !getEpisodeUrl(episode)) episode.videoUrl = directUrl;
    episode.locked = false;
    localStorage.setItem(cacheKey, JSON.stringify({
      found: Boolean(directUrl || rapidOptions.length || targetEpisode.streamResolver),
      videoUrl: directUrl,
      sourceOptions: rapidOptions,
      expiry: Date.now() + RESPONSE_CACHE_TTL
    }));
    if (directUrl) return { type: "direct", url: directUrl, source: "RapidAPI" };
  } catch (error) {
    console.warn("RapidAPI fallback failed:", error);
  }
  return { type: "none" };
}

async function resolveEpisodeWithConsumetFallback(show, episode, seasonNumber = 1) {
  const episodeNumber = Number(episode?.episode || episode?.number || 1);
  const cacheKey = `${RESPONSE_CACHE_PREFIX}consumet-kickassanime:${normalizeTitle(show.title)}:s${seasonNumber}:e${episodeNumber}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached?.expiry > Date.now()) {
      if (cached.sourceOptions?.length) cached.sourceOptions.forEach((option) => addEpisodeSourceOption(episode, option));
      if (cached.videoUrl && !getEpisodeUrl(episode)) episode.videoUrl = cached.videoUrl;
      if (cached.found) return cached.videoUrl ? { type: "direct", url: cached.videoUrl, source: "KickAssAnime" } : { type: "resolver", source: "KickAssAnime" };
      return { type: "none" };
    }
  } catch (error) {
    localStorage.removeItem(cacheKey);
  }

  try {
    const searchUrl = new URL("/api/consumet/kickassanime/search", location.origin);
    searchUrl.searchParams.set("q", getFranchiseKey(show.title) || show.title);
    searchUrl.searchParams.set("limit", "24");
    searchUrl.searchParams.set("pages", "2");
    const searchResponse = await fetchWithTimeout(searchUrl.toString(), { cache: "no-store" }, 18000);
    if (!searchResponse.ok) throw new Error("Consumet search unavailable");
    const searchPayload = await searchResponse.json();
    const candidates = Array.isArray(searchPayload.items) ? searchPayload.items : [];
    const matched = candidates
      .map((candidate) => ({ candidate, score: titleMatchScore(show, candidate) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.candidate;
    if (!matched?.consumetId) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + RESPONSE_CACHE_TTL }));
      return { type: "none" };
    }

    const infoUrl = new URL("/api/consumet/kickassanime/info", location.origin);
    infoUrl.searchParams.set("id", matched.consumetId);
    const infoResponse = await fetchWithTimeout(infoUrl.toString(), { cache: "no-store" }, 20000);
    if (!infoResponse.ok) throw new Error("Consumet episode list unavailable");
    const infoPayload = await infoResponse.json();
    const episodes = Array.isArray(infoPayload.episodes) ? infoPayload.episodes : [];
    const targetEpisode = episodes.find((entry) =>
      Number(entry.episode || entry.number) === episodeNumber
      && Number(entry.season || 1) === Number(seasonNumber || 1)
    ) || episodes.find((entry) => Number(entry.episode || entry.number) === episodeNumber);
    if (!targetEpisode) {
      localStorage.setItem(cacheKey, JSON.stringify({ found: false, expiry: Date.now() + RESPONSE_CACHE_TTL }));
      return { type: "none" };
    }

    const sourceOptions = normalizeEpisodeSourceOptions(targetEpisode).map((option) => ({
      ...option,
      id: option.id?.startsWith("consumet") ? option.id : `consumet-${option.id || normalizeTitle(option.label || "source")}`,
      label: option.label || "KickAssAnime"
    }));
    sourceOptions.forEach((option) => addEpisodeSourceOption(episode, option));
    if (targetEpisode.streamResolver) addEpisodeSourceOption(episode, {
      id: "consumet-kickassanime-resolver",
      label: "KickAssAnime",
      type: "resolver",
      streamResolver: targetEpisode.streamResolver
    });
    const directUrl = getEpisodeUrl(targetEpisode);
    if (directUrl && !getEpisodeUrl(episode)) episode.videoUrl = directUrl;
    episode.locked = false;
    localStorage.setItem(cacheKey, JSON.stringify({
      found: Boolean(directUrl || sourceOptions.length || targetEpisode.streamResolver),
      videoUrl: directUrl,
      sourceOptions,
      expiry: Date.now() + RESPONSE_CACHE_TTL
    }));
    if (directUrl) return { type: "direct", url: directUrl, source: "KickAssAnime" };
  } catch (error) {
    console.warn("Consumet KickAssAnime fallback failed:", error);
  }
  return { type: "none" };
}

async function attachLoadedAddonFallbacks(show, episode, seasonNumber = 1) {
  if (!show || !episode) return;
  const episodeNumber = Number(episode.episode || episode.number || 1);
  await ensureLocalFinderSectionLoaded();
  const sections = state.addonSections.filter((section) =>
    section?.items?.length
    && !["anipub-catalog", "consumet-kickassanime", "anime1v-spanish", "jimov-tioanime", "rapidapi-anime-streaming"].includes(section.id)
  );
  sections.forEach((section) => {
    const matched = section.items
      .map((candidate) => ({ candidate, score: titleMatchScore(show, candidate) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.candidate;
    if (!matched) return;
    const seasons = matched.seasons?.length ? matched.seasons : groupEpisodesBySeason(matched.episodes || []);
    const targetSeason = seasons.find((season) => Number(season.season || 1) === Number(seasonNumber || 1)) || seasons[0];
    const targetEpisode = (targetSeason?.episodes || []).find((entry) => Number(entry.episode || entry.number) === episodeNumber);
    if (!targetEpisode) return;
    let foundPlayable = false;
    const scrapedLabel = scrapedPlaybackLabel(targetEpisode, matched, section);
    const scrapedIdBase = `${section.id}-${normalizeTitle(scrapedLabel) || "scraped"}`;
    const sourceOptions = normalizeEpisodeSourceOptions(targetEpisode);
    sourceOptions.forEach((option) => addEpisodeSourceOption(episode, {
      ...option,
      id: `${scrapedIdBase}-${option.id || normalizeTitle(option.label || "source")}`,
      label: option.label && !/^external|direct|source\s*\d+$/i.test(option.label) ? option.label : scrapedLabel
    }));
    if (sourceOptions.length) foundPlayable = true;
    if (targetEpisode.streamResolver) addEpisodeSourceOption(episode, {
      id: `${scrapedIdBase}-resolver`,
      label: scrapedLabel,
      type: "resolver",
      streamResolver: targetEpisode.streamResolver
    });
    if (targetEpisode.streamResolver) foundPlayable = true;
    const directUrl = getEpisodeUrl(targetEpisode);
    if (directUrl) {
      foundPlayable = true;
      if (!getEpisodeUrl(episode)) episode.videoUrl = directUrl;
      addEpisodeSourceOption(episode, {
        id: `${scrapedIdBase}-direct`,
        label: scrapedLabel,
        type: "direct",
        videoUrl: directUrl,
        downloadUrl: targetEpisode.downloadUrl || targetEpisode.download || targetEpisode.download_url || directUrl
      });
    }
    if (targetEpisode.externalUrl) {
      foundPlayable = true;
      if (!episode.externalUrl) {
        episode.externalUrl = targetEpisode.externalUrl;
        episode.externalType = targetEpisode.externalType || "iframe";
      }
      addEpisodeSourceOption(episode, {
        id: `${scrapedIdBase}-embed`,
        label: scrapedLabel,
        type: "iframe",
        externalUrl: targetEpisode.externalUrl,
        externalType: targetEpisode.externalType || "iframe",
        downloadUrl: targetEpisode.downloadUrl || targetEpisode.download || targetEpisode.download_url || ""
      });
    }
    if (foundPlayable) {
      episode.locked = false;
      episode.server = episode.server || scrapedLabel;
      episode.serverChecks = episode.serverChecks || {};
    }
  });
}

function scrapedPlaybackLabel(targetEpisode = {}, matched = {}, section = {}) {
  const directLabel = targetEpisode.server || targetEpisode.source || targetEpisode.provider || matched.source || "";
  if (directLabel) return cleanPlaybackSourceLabel(directLabel);
  const url = targetEpisode.siteUrl || targetEpisode.externalUrl || matched.siteUrl || "";
  if (/tioanime/i.test(url)) return "TioAnime";
  if (/animeflv/i.test(url)) return "AnimeFLV";
  if (/mega\\.nz/i.test(url)) return "MEGA";
  return cleanPlaybackSourceLabel(section.name || "Scraped Link");
}

function getShowAnilistId(show) {
  if (!show) return "";
  if (show.anilistId) return String(show.anilistId);
  const match = (show.id || "").match(/apk-1anime-(\d+)/);
  if (match) return match[1];
  if (show.anime1vUrl && /^\d+$/.test(String(show.anime1vUrl))) return String(show.anime1vUrl);
  return "";
}

function playbackLookupWithTimeout(label, promise, timeoutMs = 6500) {
  return Promise.race([
    Promise.resolve(promise),
    wait(timeoutMs).then(() => {
      console.warn(`${label} lookup timed out after ${timeoutMs}ms`);
      return { type: "none", timeout: true };
    })
  ]);
}

const SOURCE_FAST_FIRST_PASS_MS = 1800;
const SOURCE_FAST_SECOND_PASS_MS = 1400;
const SOURCE_EAGER_FALLBACK_DELAY_MS = 450;

function isDirectMediaResolverCandidate(source = {}) {
  const externalUrl = String(source.externalUrl || "").trim().toLowerCase();
  return source.type === "iframe"
    && (
      /^https?:\/\/(?:www\.)?voe\.[a-z]{2,}(?::\d+)?(?:\/|$)/i.test(externalUrl)
      || /^https?:\/\/(?:www\.)?streamtape\.com\/e\//i.test(externalUrl)
      || /^https?:\/\/[^/]*(?:streamwish|sfastwish|playerwish|wishfast)[^/]*\/e\//i.test(externalUrl)
      || /^https?:\/\/[^/]*vidhide[^/]*\/(?:embed|e)\//i.test(externalUrl)
    );
}

function isProductionIpBoundPlaybackSource(source = {}) {
  const hostname = typeof location === "undefined"
    ? "localhost"
    : String(location.hostname || "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return false;
  const identity = [
    source.id,
    source.label,
    source.provider,
    source.videoUrl,
    source.externalUrl,
    source.streamResolver?.endpoint
  ].filter(Boolean).join(" ").toLowerCase();
  const animeAv1Upn = identity.includes("animeav1")
    && (identity.includes("upnshare") || identity.includes("animeav1.uns.bio"));
  // VOE, Streamwish, and AnimeAV1 UPN sign media for the resolver's egress path.
  // Streamwish can also resolve successfully before its very first playlist is
  // rejected from a different Vercel worker. On Vercel,
  // the health probe and the next HLS request can use different function
  // instances, so a URL that just passed can immediately return 403 or stall.
  // Keep both available to the local/APK relay, while hosted playback selects
  // a portable mirror instead.
  return identity.includes("voe")
    || /(?:streamwish|sfastwish|playerwish|wishfast|cdn-centaurus\.com)/.test(identity)
    || identity.includes("cloudwindow-route.com")
    || animeAv1Upn;
}

function isFastPreferredPlaybackSource(source = {}) {
  const directUrl = source.videoUrl || source.streamUrl || source.file || source.playUrl || "";
  const identity = `${source.id || ""} ${source.label || ""} ${source.provider || ""} ${source.externalUrl || ""} ${directUrl}`.toLowerCase();
  if (isProductionIpBoundPlaybackSource(source)) return false;
  if (source.type === "direct" && isHlsSource(source)) {
    return browserSupportsDeclaredCodec(source) !== false;
  }
  if (/(?:upnshare|animeav1\.uns\.bio)/.test(identity)) {
    return browserSupportsDeclaredCodec(source) !== false;
  }
  // Recent continuation-checked media can compete on the next episode too.
  // This changes priority only; the new episode still needs its own live proof.
  if (/(?:mp4upload|yourupload|youupload)/.test(identity)
    && typeof playbackFamilyHealth === "function"
    && playbackFamilyHealth(source) === true) return true;
  // These hosts expose media through the resolver without mounting their ad
  // pages. Streamtape resolves quickly, but its progressive file can still
  // spend several seconds seeking MP4 metadata before the player rejects it.
  // Keep it available after the segmented candidates instead of letting that
  // shallow resolver success win the first-play race.
  if (isDirectMediaResolverCandidate(source)) return !identity.includes("streamtape");
  if (/(?:upnshare|animeav1\.uns\.bio|mp4upload|streamwish|sfastwish|streamtape|yourupload|youupload)/.test(identity)) return false;
  if (source.type === "direct" && directUrl) return true;
  return false;
}

function shouldPreferUpnShareLookup(show, episode) {
  return preferredWatchLanguageForEpisode(show, episode) !== "spanish"
    && !hasRecentlyFailedPlaybackFamily({ provider: "UPNShare" })
    && !isProductionIpBoundPlaybackSource({
      id: "animeav1-upnshare",
      provider: "UPNShare",
      externalUrl: "https://animeav1.uns.bio/"
    });
}

function shouldPreferHlsLookup(show, episode) {
  return preferredWatchLanguageForEpisode(show, episode) !== "spanish"
    && isScraperEnabled("animeav1");
}

function hasFastPreferredPlaybackSource(episode) {
  return getEpisodePlaybackSources(episode).some(isFastPreferredPlaybackSource);
}

const pendingPlaybackPromotions = new Map();

async function attachPlaybackSourceOptions(show, episode, seasonNumber = 1, options = {}) {
  if (!show || !episode) return episode;
  const episodeNumber = getCanonicalEpisodeNumber(episode, 1);
  const lookupKey = playbackLookupKey(show, episode, seasonNumber);
  if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) {
    if (episode.streamResolver?.type === "veohentai") {
      episode.externalUrl = "";
      episode.externalType = "";
    }
    const adultSources = Array.isArray(episode.sourceOptions) ? [...episode.sourceOptions] : [];
    episode.sourceOptions = adultSources;
    // A previous fallback belongs to its playback attempt, not the next visit.
    if (episode.streamResolver?.type === "hentaiocean"
        && !episode._failedSourceIds?.size
        && adultSources.some(option => option.streamResolver?.type === "underhentai")) {
      episode.selectedSourceId = "auto";
      episode.streamResolver = null;
      episode.videoUrl = "";
      episode.externalUrl = "";
      episode.externalType = "";
    }
    episode.sourceOptions = normalizeEpisodeSourceOptions(episode);
    episode.sourceOptionsChecked = lookupKey;
    episode.animeAv1SourcesChecked = true;
    episode.playbackSourceLookupComplete = true;
    episode.serverChecks = {
      underhentai: episode.sourceOptions.length ? "found" : "notfound"
    };
    episode.locked = !episode.sourceOptions.length;
    return episode;
  }
  if (episode.sourceOptionsChecked === lookupKey && episode.playbackSourceLookupComplete) return episode;

  // Keep only the regular providers. This also prevents adult or retired
  // source metadata from crossing into the regular player after cache merges.
  episode.sourceOptions = normalizeEpisodeSourceOptions(episode).filter((source) => (
    isAnimeYTSource(source) || isAnimeNeonSource(source) || isAnimeAv1Source(source) || isJKAnimeSource(source) || isTioAnimeSource(source)
  ));

  // Initialize per-server status tracking (undefined = still pending; "found" / "notfound")
  episode.serverChecks = {};

  const beforeCount = getEpisodePlaybackSources(episode).length;
  let firstSourceReleased = false;
  let releaseFirstSource;
  const firstSourceReady = new Promise((resolve) => {
    releaseFirstSource = (force = false) => {
      if (firstSourceReleased) return;
      if (!force && !hasFastPreferredPlaybackSource(episode)) return;
      firstSourceReleased = true;
      resolve(episode);
    };
  });
  releaseFirstSource();

  const refreshPicker = () => {
    const frame = document.querySelector("#videoFrame");
    if (frame?.querySelector(".source-picker")) {
      renderSourcePickerIn(frame);
    }
    // Also refresh the side-panel picker (when episode was clicked from the list)
    if (episodeList?.querySelector(".side-source-picker")) {
      renderSourcePickerInSidePanel();
    }
  };

  const updateServerCheck = (key, match) => {
    episode.sourceOptions = normalizeEpisodeSourceOptions(episode);
    const found = getEpisodePlaybackSources(episode).some(match);
    episode.serverChecks[key] = found ? "found" : "notfound";
    // Record when AnimeAV1 first becomes ready for the source picker.
    if (found) {
      episode.serverReadyAt = episode.serverReadyAt || {};
      if (!episode.serverReadyAt[key]) episode.serverReadyAt[key] = Date.now();
      releaseFirstSource();
    }
    refreshPicker();
  };

  // Respect the user's per-scraper enable toggles (Sources tab). Ordinary detail
  // browsing keeps backups dormant. An explicit play intent may start them after
  // a short grace period, so a stalled primary cannot add several seconds before
  // the app even begins preparing another provider.
  const runLookup = (key, label, taskFactory) => {
    const def = getKnownSourceServer(key);
    return Promise.resolve()
      .then(taskFactory)
      .catch((error) => {
        console.warn(`${label} source lookup failed:`, error);
        return null;
      })
      .then(() => updateServerCheck(key, def.match));
  };

  const lookupOptions = { priority: options.eagerFallbacks ? "high" : "auto" };
  const lookupAnimeNeon = () => {
    if (isScraperEnabled("animeneon")) {
      return runLookup("animeneon", "AnimeNeon", () => attachAnimeNeonSources(show, episode, lookupOptions));
    }
    episode.animeNeonSourcesChecked = true;
    episode.serverChecks.animeneon = "notfound";
  };
  const lookupAnimeAv1 = () => {
    if (isScraperEnabled("animeav1")) {
      return runLookup("animeav1", "AnimeAV1", () => attachAnimeAv1Sources(show, episode, lookupOptions));
    }
    episode.animeAv1SourcesChecked = true;
    episode.serverChecks.animeav1 = "notfound";
  };
  const preferHls = shouldPreferHlsLookup(show, episode);
  const preferUpnShare = preferHls || shouldPreferUpnShareLookup(show, episode);
  const providers = [];
  if (preferHls) providers.push(lookupAnimeAv1);
  if (typeof animeYTTarget === "function" && animeYTTarget(show, episode)) {
    providers.push(() => runLookup("animeyt", "AnimeYT", () => attachAnimeYTSources(show, episode, lookupOptions)));
  }
  if (preferHls) providers.push(lookupAnimeNeon);
  else if (preferUpnShare) providers.push(lookupAnimeAv1, lookupAnimeNeon);
  else providers.push(lookupAnimeNeon, lookupAnimeAv1);
  const primaryReady = () => getEpisodePlaybackSources(episode).some((source) => (
    (isAnimeYTSource(source) || (preferUpnShare ? isAnimeAv1Source(source) : isAnimeNeonSource(source))
      || (preferHls && isAnimeNeonSource(source)))
    && (isFastPreferredPlaybackSource(source) || (!preferUpnShare && isAnimeNeonSource(source)))
  ));
  // Each provider belongs to one lookup. A slow primary keeps running while an
  // explicit Play can try the next exact match after its head start.
  const discover = async () => {
    while (providers.length) {
      const lookup = providers.shift();
      await lookup();
      if (primaryReady()) return;
    }
  };
  const backupEligibleAt = Date.now() + SOURCE_EAGER_FALLBACK_DELAY_MS;
  const first = discover();
  let second;
  const prioritize = () => {
    if (second) return;
    lookupOptions.priority = "high";
    second = Promise.race([first, wait(Math.max(0, backupEligibleAt - Date.now()))]).then(() => {
      if (providers.length && !primaryReady()) return discover();
    });
  };
  pendingPlaybackPromotions.set(lookupKey, prioritize);
  if (options.eagerFallbacks) prioritize();
  const primaryLookup = (async () => {
    try {
      await first;
      await second;
    } finally {
      if (pendingPlaybackPromotions.get(lookupKey) === prioritize) pendingPlaybackPromotions.delete(lookupKey);
    }

    if (!preferUpnShare && getEpisodePlaybackSources(episode).some(isAnimeNeonSource)) {
      episode.animeAv1SourcesChecked = true;
      if (!episode.serverChecks.animeav1) episode.serverChecks.animeav1 = "notfound";
    }
  })();

  const runFallbackLookups = async () => {
    // A catalogued fallback is an exact canonical-episode -> provider-episode
    // mapping verified in scraper/regular-source-fallbacks.json. Use only that
    // provider for this release: a fuzzy lookup for an OVA can otherwise land on
    // Episode 1 of its parent TV series, which is playable but factually wrong.
    const verifiedFallback = getVerifiedFallbackSourceEpisode(show, episode);
    if (verifiedFallback) {
      episode.jkAnimeSourcesChecked = true;
      episode.tioAnimeSourcesChecked = true;
      episode.serverChecks.jkanime = "notfound";
      episode.serverChecks.tioanime = "notfound";
      if (verifiedFallback.providerKey === "jkanime" && isScraperEnabled("jkanime")) {
        episode.jkAnimeSourcesChecked = false;
        await runLookup("jkanime", "Verified JKAnime backup", () => attachJKAnimeSources(show, episode));
      } else if (verifiedFallback.providerKey === "tioanime" && isScraperEnabled("tioanime")) {
        episode.tioAnimeSourcesChecked = false;
        await runLookup("tioanime", "Verified TioAnime backup", () => attachTioAnimeSources(show, episode));
      }
      return;
    }

    const fallbacks = [];
    if (isScraperEnabled("jkanime")) {
      fallbacks.push(runLookup("jkanime", "JKAnime backup", () => attachJKAnimeSources(show, episode)));
    } else {
      episode.jkAnimeSourcesChecked = true;
      episode.serverChecks.jkanime = "notfound";
    }
    if (isScraperEnabled("tioanime")) {
      fallbacks.push(runLookup("tioanime", "TioAnime backup", () => attachTioAnimeSources(show, episode)));
    } else {
      episode.tioAnimeSourcesChecked = true;
      episode.serverChecks.tioanime = "notfound";
    }
    await Promise.allSettled(fallbacks);
  };

  const fallbackLookup = (async () => {
    await primaryLookup;

    const preferredReady = getEpisodePlaybackSources(episode).some((source) => (
      (isAnimeYTSource(source) || isAnimeNeonSource(source) || isAnimeAv1Source(source))
      && isAdFreeFallbackCandidate(source)
      && isFastPreferredPlaybackSource(source)
    ));
    if (preferredReady) {
      episode.jkAnimeSourcesChecked = true;
      episode.tioAnimeSourcesChecked = true;
      return;
    }

    const backups = runFallbackLookups();
    episode._eagerFallbackLookupPromise = backups;
    // If the grace-period timer won, the primary request is still alive. Await
    // both branches before declaring the server sweep complete.
    try {
      await Promise.allSettled([primaryLookup, backups]);
    } finally {
      if (episode._eagerFallbackLookupPromise === backups) {
        episode._eagerFallbackLookupPromise = null;
      }
    }
  })();

  const completeBackgroundLookup = fallbackLookup
    .then(() => {
      // Ensure unresolved servers are marked not-found after every source has had a chance.
      for (const def of KNOWN_SOURCE_SERVERS) {
        if (!episode.serverChecks[def.key]) episode.serverChecks[def.key] = "notfound";
      }
      episode.sourceOptions = normalizeEpisodeSourceOptions(episode);
      episode.sourceOptionsChecked = lookupKey;
      episode.playbackSourceLookupComplete = true;
      if (episode.sourceOptions.length > beforeCount) {
        console.info(`Loaded ${episode.sourceOptions.length} playback server option(s) for ${show.title} episode ${episodeNumber}.`);
      }
      releaseFirstSource(true);
    })
    .finally(() => {
      releaseFirstSource(true);
      sourceOptionsBackgroundLookups.delete(lookupKey);
      episode.sourceOptionsPending = false;
      refreshPicker();
      refreshFocusables();
      // Resolution is done: hand the result to the player. Without this the
      // episode stayed resolved-but-unplayable until some later render happened
      // to promote it - which is why a working source could sit behind an empty
      // screen for 15-20s. See promoteResolvedEpisodeSource.
      promoteResolvedEpisodeSource(episode);
    });
  sourceOptionsBackgroundLookups.set(lookupKey, completeBackgroundLookup);

  await Promise.race([
    primaryLookup,
    firstSourceReady,
    wait(SOURCE_FAST_FIRST_PASS_MS)
  ]);
  if (!hasFastPreferredPlaybackSource(episode)) {
    await Promise.race([
      firstSourceReady,
      completeBackgroundLookup,
      wait(SOURCE_FAST_SECOND_PASS_MS)
    ]);
  }

  episode.sourceOptionsChecked = lookupKey;
  episode.sourceOptions = normalizeEpisodeSourceOptions(episode);
  return episode;
}

async function attachPlaybackFailureFallbacks(show, episode, options = {}) {
  if (!show || !episode) return episode;
  if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) return episode;
  if (episode._playbackFailureFallbackPromise) return episode._playbackFailureFallbackPromise;
  const requestedRefreshes = Array.isArray(options.refreshProviderKeys)
    ? options.refreshProviderKeys
    : [options.refreshProviderKey].filter(Boolean);
  const refreshProviderKeys = requestedRefreshes.filter((providerKey) => (
    claimEpisodeProviderRefresh(episode, providerKey)
  ));
  if (episode.playbackFailureFallbacksComplete && !refreshProviderKeys.length) return episode;
  refreshProviderKeys.forEach((providerKey) => resetEpisodeProviderSource(show, episode, providerKey));

  episode.sourceOptionsPending = true;
  episode.serverChecks = episode.serverChecks || {};
  const lookup = (async () => {
    const tasks = [];
    if (typeof animeYTTarget === "function" && animeYTTarget(show, episode)) {
      tasks.push(attachAnimeYTSources(show, episode));
    }
    if (isScraperEnabled("animeneon")) {
      tasks.push(attachAnimeNeonSources(show, episode, {
        forceRefresh: refreshProviderKeys.includes("animeneon")
      }));
    }
    if (isScraperEnabled("animeav1")) {
      tasks.push(attachAnimeAv1Sources(show, episode, {
        includeFallbacks: true,
        forceRefresh: refreshProviderKeys.includes("animeav1")
      }));
    }
    if (isScraperEnabled("tioanime")) {
      tasks.push(attachTioAnimeSources(show, episode, {
        forceRefresh: refreshProviderKeys.includes("tioanime")
      }));
    }
    if (isScraperEnabled("jkanime")) {
      tasks.push(attachJKAnimeSources(show, episode, {
        forceRefresh: refreshProviderKeys.includes("jkanime")
      }));
    }

    let releaseFirstCandidate;
    let firstCandidateReleased = false;
    const firstCandidateReady = new Promise((resolve) => {
      releaseFirstCandidate = resolve;
    });
    const releaseWhenCandidateReady = () => {
      if (firstCandidateReleased) return;
      const hasCandidate = getEpisodePlaybackSources(episode)
        .filter((source) => !episode._failedSourceIds?.has(source.id))
        .some((source) => (
          isAdFreeFallbackCandidate(source)
          && isFastPreferredPlaybackSource(source)
        ));
      if (!hasCandidate) return;
      firstCandidateReleased = true;
      releaseFirstCandidate(episode);
    };
    episode._playbackFailureFastPromise = firstCandidateReady;
    releaseWhenCandidateReady();

    let pendingProviders = tasks.length;
    if (!pendingProviders) {
      firstCandidateReleased = true;
      releaseFirstCandidate(episode);
    } else {
      const providerSettled = () => {
        pendingProviders -= 1;
        releaseWhenCandidateReady();
        if (!pendingProviders && !firstCandidateReleased) {
          firstCandidateReleased = true;
          releaseFirstCandidate(episode);
        }
      };
      tasks.forEach((task) => Promise.resolve(task).then(providerSettled, providerSettled));
    }
    await Promise.allSettled(tasks);

    episode.sourceOptions = normalizeEpisodeSourceOptions(episode);
    episode.serverReadyAt = episode.serverReadyAt || {};
    for (const def of KNOWN_SOURCE_SERVERS) {
      if (def.key === "underhentai") continue;
      const found = getEpisodePlaybackSources(episode).some(def.match);
      episode.serverChecks[def.key] = found ? "found" : "notfound";
      if (found && !episode.serverReadyAt[def.key]) episode.serverReadyAt[def.key] = Date.now();
    }
    episode.playbackFailureFallbacksComplete = true;
    return episode;
  })().finally(() => {
    episode.sourceOptionsPending = false;
    episode._playbackFailureFallbackPromise = null;
    episode._playbackFailureFastPromise = null;
    redrawSideSources(episode);
  });

  episode._playbackFailureFallbackPromise = lookup;
  return lookup;
}

function playbackLookupKey(show, episode, seasonNumber = 1) {
  if (!show || !episode) return "";
  const providerEpisodeId = getInventoryProviderEpisodeId(show, episode);
  const canonical = canonicalEpisodeIdentity(episode, {
    animeId: show.catalogAnimeId || show.id || show.anilistId || show.malId,
    season: seasonNumber,
    title: show.title
  });
  return `${show.animeAv1Slug || episode.providerAnimeSlug || normalizeTitle(show.title)}:${canonical}:p${providerEpisodeId ?? "unknown"}`;
}

function getKnownSourceServer(key) {
  return KNOWN_SOURCE_SERVERS.find((def) => def.key === key) || { match: () => false };
}

function schedulePlaybackSourceOptions(show, episode, seasonNumber = 1, options = {}) {
  const lookupKey = playbackLookupKey(show, episode, seasonNumber);
  const withAutoReplay = (lookupPromise) => {
    if (!options.autoReplay) return lookupPromise;
    return Promise.resolve(lookupPromise).then((resolvedEpisode) => {
      const activeEpisode = state.activeEpisode?.episode;
      const sameEpisode = activeEpisode === episode
        || Boolean(activeEpisode?.id && episode?.id && activeEpisode.id === episode.id);
      const mountedPlayer = document.querySelector("#videoFrame")
        ?.querySelector("#animePlayerFrame, #animePlayer, #anipubEmbeddedPlayer");
      if (state.playIntent && state.activeShow === show && sameEpisode && !mountedPlayer) {
        Promise.resolve(playActiveShow({ allowSourceLookup: false })).catch(() => {});
      }
      return resolvedEpisode;
    });
  };
  if (!lookupKey) return Promise.resolve(episode);
  if (episode.sourceOptionsChecked === lookupKey && episode.playbackSourceLookupComplete) {
    return withAutoReplay(Promise.resolve(episode));
  }
  // Share the first usable result before waiting for the entire server sweep.
  const eagerFallbacks = !options.backgroundWarmup && Boolean(options.eagerFallbacks || options.autoReplay || state.playIntent);
  if (eagerFallbacks) pendingPlaybackPromotions.get(lookupKey)?.();
  if (pendingSourceLookups.has(lookupKey)) {
    return withAutoReplay(pendingSourceLookups.get(lookupKey));
  }
  if (sourceOptionsBackgroundLookups.has(lookupKey)) {
    return withAutoReplay(sourceOptionsBackgroundLookups.get(lookupKey));
  }

  episode.sourceOptionsPending = true;
  const promise = attachPlaybackSourceOptions(show, episode, seasonNumber, {
    // A background next-episode warm-up should fetch the primary once, but must
    // not fan out to every provider merely because the current episode has play
    // intent. Confirmed primary misses still use the normal fallback path.
    eagerFallbacks
  })
    .catch((error) => {
      console.warn("Playback source lookup failed:", error);
      return episode;
    })
    .finally(() => {
      episode.sourceOptionsPending = sourceOptionsBackgroundLookups.has(lookupKey);
      pendingSourceLookups.delete(lookupKey);
      const selected = state.activeEpisode;
      if (selected?.episode === episode && state.activeShow === show) {
        // Refresh source picker if it's currently open (user pressed ✕ and sees picker)
        const frame = document.querySelector("#videoFrame");
        if (frame?.querySelector(".source-picker")) {
          renderSourcePickerIn(frame);
        }
        // Refresh side-panel picker if it's open, otherwise show episode list
        if (episodeList?.querySelector(".side-source-picker")) {
          renderSourcePickerInSidePanel();
        } else {
          renderEpisodeList(show);
        }
      }
      refreshFocusables();
    });

  pendingSourceLookups.set(lookupKey, promise);
  return withAutoReplay(promise);
}

function stripSeasonFromTitle(title = "") {
  return String(title)
    .replace(/\bseason\s*\d+\b/ig, "")
    .replace(/\bpart\s*\d+\b/ig, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function attachAniPubFallback(show, episode) {
  if (!show || !episode || isAniPubShow(show)) return;
  const cacheKey = normalizeTitle(show.title);
  const cachedId = state.anipubFallbackCache[cacheKey];
  const cachedItems = anipubCatalogItems();
  let aniPubShow = cachedId ? cachedItems.find((item) => item.id === cachedId) : null;
  const fallback = aniPubShow
    ? await resolveEpisodeWithAniPubFallback(aniPubShow, episode)
    : await resolveEpisodeWithAniPubFallback(show, episode);
  if (!fallback?.streamResolver && !fallback?.externalUrl) return;
  aniPubShow = fallback.match || aniPubShow;
  state.anipubFallbackCache[cacheKey] = aniPubShow.id;
  saveAniPubFallbackCache();
  if (fallback.externalUrl) {
    episode.externalUrl = fallback.externalUrl;
    episode.externalType = fallback.externalType || "iframe";
    addEpisodeSourceOption(episode, {
      id: "anipub",
      label: "AniPub",
      type: "iframe",
      externalUrl: fallback.externalUrl
    });
  }
  if (fallback.streamResolver) episode.streamResolver = fallback.streamResolver;
  episode.server = "via AniPub";
  episode.viaAniPub = true;
  episode.locked = false;
}
