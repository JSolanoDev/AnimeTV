// Seasons, films and episodes of an open anime.
// Part of client.js: same global scope, loaded before it, and only declarations.

function compactMetadataLine(show = {}) {
  if (isAdultCatalogShow(show)) {
    return [
      show.genre ? String(show.genre).toUpperCase() : "",
      show.aired || detailStatusLabel(show.status),
      show.source || ""
    ].filter(Boolean).join(" | ");
  }
  return [
    show.genre ? String(show.genre).toUpperCase() : "",
    show.status ? String(show.status).replace(/_/g, " ") : "",
    show.score ? `${show.score}%` : "",
    show.source || ""
  ].filter(Boolean).join(" | ");
}

// Episode title without the redundant "Episode N" when that's all there is.
function episodeEntryTitle(episode = {}, index = 0, show = state.activeShow || {}) {
  const raw = String(episode.title || "").trim();
  const num = episode.episode || (episode.episode === 0 ? 0 : index + 1);
  if (raw && !/^(episode|ep|cap[ií]tulo)\s*\d+$/i.test(raw)) return raw;
  return `Episode ${num}`;
}

// Human air date ("May 25, 2026") from whatever date field the source provides.
function episodeAirDateLabel(episode = {}) {
  const dv = episode.airingAt || episode.releaseDate || episode.availableAt ||
             episode.airDate || episode.date || episode.aired || episode.released;
  if (!dv) return "";
  let ms;
  if (typeof dv === "number" || /^\d+$/.test(String(dv))) {
    const n = Number(dv);
    ms = n < 100000000000 ? n * 1000 : n; // seconds → ms
  } else {
    ms = Date.parse(dv);
  }
  if (!ms || Number.isNaN(ms)) return "";
  // One formatter per language: making it costs far more than using it.
  const language = typeof state !== "undefined" && state.appLanguage === "es" ? "es" : "";
  const formatters = episodeAirDateLabel.formatters || (episodeAirDateLabel.formatters = {});
  const formatter = formatters[language]
    || (formatters[language] = new Intl.DateTimeFormat(language || [], { year: "numeric", month: "short", day: "numeric" }));
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? "Invalid Date" : formatter.format(date);
}

// Episode thumbnail: TMDB still → existing per-episode still. Repeated or
// show-level artwork is rejected so one anime banner never fills every row.
// Returns "" so callers render a distinct episode placeholder.
const CAPTURED_EPISODE_FRAMES_KEY = "zenkaitv-captured-episode-frames-v1";
let capturedEpisodeFramesCache = null;

function capturedEpisodeFrames() {
  if (capturedEpisodeFramesCache) return capturedEpisodeFramesCache;
  try {
    const parsed = JSON.parse(localStorage.getItem(CAPTURED_EPISODE_FRAMES_KEY) || "{}");
    capturedEpisodeFramesCache = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    capturedEpisodeFramesCache = {};
  }
  return capturedEpisodeFramesCache;
}

function capturedEpisodeFrameKey(show = {}, seasonNumber = 1, episodeNumber = 1) {
  return buildWatchKey(show, Number(seasonNumber) || 1, parseEpisodeNumber(episodeNumber, 1));
}

function getCapturedEpisodeFrame(show = {}, seasonNumber = 1, episodeNumber = 1) {
  const key = capturedEpisodeFrameKey(show, seasonNumber, episodeNumber);
  const record = key ? capturedEpisodeFrames()[key] : null;
  return String(record?.dataUrl || "");
}

function getBestCapturedEpisodeFrame(show = {}, season = null) {
  const seasonNumber = Number(season?.season || state.activeSeasonIndex + 1 || 1);
  const active = state.activeEpisode?.episode;
  if (state.activeShow?.id === show.id && active) {
    const direct = getCapturedEpisodeFrame(show, seasonNumber, active.episode || active.number || 1);
    if (direct) return direct;
  }
  const prefix = `${getAnimeTrackId(show)}:s${seasonNumber}:e`;
  const newest = Object.entries(capturedEpisodeFrames())
    .filter(([key, value]) => key.startsWith(prefix) && value?.dataUrl)
    .sort((a, b) => Number(b[1]?.capturedAt || 0) - Number(a[1]?.capturedAt || 0))[0];
  return String(newest?.[1]?.dataUrl || "");
}

function saveCapturedEpisodeFrame(show = {}, seasonNumber = 1, episode = {}, dataUrl = "") {
  const value = String(dataUrl || "");
  const episodeNumber = Number(episode?.episode || episode?.number || 1);
  if (!show?.id || !value.startsWith("data:image/jpeg;base64,") || value.length > 220000) return false;
  const key = capturedEpisodeFrameKey(show, seasonNumber, episodeNumber);
  if (!key) return false;
  const records = capturedEpisodeFrames();
  records[key] = { dataUrl: value, capturedAt: Date.now() };
  const ordered = Object.entries(records)
    .sort((a, b) => Number(b[1]?.capturedAt || 0) - Number(a[1]?.capturedAt || 0));
  ordered.slice(18).forEach(([oldKey]) => delete records[oldKey]);
  episode._capturedFrame = value;
  try {
    localStorage.setItem(CAPTURED_EPISODE_FRAMES_KEY, JSON.stringify(records));
    return true;
  } catch {
    ordered.slice(6).forEach(([oldKey]) => delete records[oldKey]);
    try {
      localStorage.setItem(CAPTURED_EPISODE_FRAMES_KEY, JSON.stringify(records));
      return true;
    } catch {
      return false;
    }
  }
}

function captureNativeEpisodeFrame(video, episode = {}) {
  if (!video || video.dataset.artworkFrameCaptured || Number(video.currentTime || 0) < 8) return;
  if (!video.videoWidth || !video.videoHeight) return;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 270;
    const context = canvas.getContext("2d");
    if (!context) return;
    const sourceRatio = video.videoWidth / video.videoHeight;
    const targetRatio = canvas.width / canvas.height;
    let sx = 0;
    let sy = 0;
    let sw = video.videoWidth;
    let sh = video.videoHeight;
    if (sourceRatio > targetRatio) {
      sw = video.videoHeight * targetRatio;
      sx = (video.videoWidth - sw) / 2;
    } else if (sourceRatio < targetRatio) {
      sh = video.videoWidth / targetRatio;
      sy = (video.videoHeight - sh) / 2;
    }
    context.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
    const { seasonNumber } = selectedSeasonIdentity(state.activeShow || {}, state.activeEpisode);
    if (saveCapturedEpisodeFrame(state.activeShow || {}, seasonNumber, episode, dataUrl)) {
      video.dataset.artworkFrameCaptured = "1";
    }
  } catch {
    // Some third-party streams intentionally block canvas reads.
  }
}

function comparableImageUrl(value = "") {
  const url = hqImage(String(value || "").trim());
  if (!url) return "";
  // A long list asks for the same pictures thousands of times each time it is drawn.
  const whole = /^https?:/i.test(url); // the others depend on the page they are on
  const known = comparableImageUrl.known || (comparableImageUrl.known = new Map());
  if (whole && known.has(url)) return known.get(url);
  let comparable = url;
  try {
    const parsed = new URL(url, location.href);
    parsed.search = "";
    parsed.hash = "";
    comparable = parsed.toString();
  } catch { /* compared as it is written */ }
  if (whole) {
    if (known.size > 6000) known.clear();
    known.set(url, comparable);
  }
  return comparable;
}

function episodeMetadataForNumber(show = {}, number = 0, seasonNumber = 0) {
  const sNum = Number(seasonNumber || 0);
  // Multi-season shows store per-season TMDB metadata so Season 2's titles/stills
  // don't collide with Season 1's on the same local episode number.
  let tmdb = null;
  if (typeof ImageResolver !== "undefined" && ImageResolver.getSeasonEpisodeMeta) {
    tmdb = ImageResolver.getSeasonEpisodeMeta(show, sNum, number);
  } else if (sNum && show.tmdbEpisodesBySeasonNum && show.tmdbEpisodesBySeasonNum[sNum]) {
    const scoped = show.tmdbEpisodesBySeasonNum[sNum];
    tmdb = scoped[number] || null;
    if (!tmdb) {
      const localMax = Math.max(0, ...Object.keys(scoped).map((key) => Number(key) || 0));
      if (Number(number) > localMax) tmdb = show.tmdbEpisodesByNum?.[number] || null;
    }
  } else {
    tmdb = show.tmdbEpisodesByNum?.[number] || null;
  }
  const scopedStreamed = sNum
    ? show.streamingEpisodesBySeasonNum?.[sNum]?.[number] || null
    : null;
  const flatStreamed = show.streamingEpisodesByNum?.[number] || null;
  const streamed = scopedStreamed
    || (flatStreamed && !requiresSeasonScopedEpisodeMetadata(show) ? flatStreamed : null);
  if (!tmdb) return streamed;
  if (!streamed) return tmdb;
  return {
    ...tmdb,
    ...streamed,
    title: tmdb.title && !/^(?:episode|ep)\s*\d+$/i.test(tmdb.title)
      ? tmdb.title
      : (streamed.title || tmdb.title),
    thumbnail: tmdb.thumbnail || streamed.thumbnail || "",
    aired: tmdb.aired || streamed.aired || ""
  };
}

function episodeCandidateImage(episode = {}, number = 0, show = {}, seasonNumber = 0) {
  const metadata = episodeMetadataForNumber(show, number, seasonNumber);
  return hqImage(
    metadata?.thumbnail ||
    episode.image || episode.thumbnail || episode.still || episode.snapshot || ""
  );
}

function repeatedEpisodeArtwork(episodes = [], show = {}, seasonNumber = 0) {
  const counts = new Map();
  episodes.forEach((episode, index) => {
    const number = Number(episode.episode || index + 1);
    const key = comparableImageUrl(episodeCandidateImage(episode, number, show, seasonNumber));
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  });
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([url]) => url));
}

function repeatedTmdbStillSet(episodes = [], show = {}, seasonNumber = 0) {
  if (typeof ImageResolver === "undefined") return new Set();
  const counts = new Map();
  const sNum = Number(seasonNumber || 0);
  episodes.forEach((episode, index) => {
    const num = Number(episode.episode || index + 1);
    const still = ImageResolver.getEpisodeStill(show, { episode: num }, sNum);
    const key = comparableImageUrl(still);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  });
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([url]) => url));
}

// The source keeps one capture per episode, the newest included: small, but it is that
// episode. It comes through our own image route so that a black one can be told apart.
function sourceEpisodeCapture(episode = {}, show = {}) {
  if (typeof animeAv1BackdropCandidates !== "function" || isAdultCatalogShow(show)) return "";
  const slug = String(episode.providerAnimeSlug || "");
  if (slug && slug !== show.animeAv1Slug) return "";
  const media = /\/backdrops\/(\d+)\./.exec(animeAv1BackdropCandidates(show)[0] || "")?.[1];
  const number = Number(episode.sourceEpisodeNumber ?? episode.episode ?? episode.number);
  if (!media || !(number >= 0)) return "";
  const url = `https://cdn.animeav1.com/screenshots/${media}/${number}.jpg`;
  return isArtworkLowQuality(url, "episode") ? "" : url;
}

// A film or a one-off may wear the picture of the title. In a list, the same picture on
// every row says nothing, so a row is left with its number before it repeats another.
function isSingleRelease(show = {}, season = null) {
  return /^(movie|film|ova|ona|special)$/i.test(String(show.format || show.type || season?.format || ""))
    && (season?.episodes?.length || 1) < 2;
}

function episodeThumb(episode = {}, season = {}, show = {}, repeatedImages = new Set(), repeatedTmdb = new Set()) {
  const seasonNum = Number(season?.season) || 0;
  const episodeNum = Number(episode?.episode || episode?.number || 1);
  const capturedFrame = episode._capturedFrame || getCapturedEpisodeFrame(show, seasonNum || 1, episodeNum);
  let ownImage = hqImage(episode.image || episode.thumbnail || episode.still || episode.snapshot || "");
  const isAdultShow = show.adultSource || (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show));
  const isStandaloneRelease = /^(movie|film|ova|ona|special)$/i.test(String(show.format || show.type || season.format || ""));
  const fallbackArtwork = getWatchPosterArtwork(show, season);
  const exactEpisodeFallback = !isAdultShow
    ? hqImage(String(show.episodeThumbnailFallback || curatedDottoKoniArtwork(show)?.backdrop || "").trim())
    : "";
  // Standalone shorts must not inherit their parent series' episode stills.
  // TV fallbacks are used below, after genuine per-episode images.
  if (exactEpisodeFallback && isStandaloneRelease) {
    return capturedFrame || ownImage || exactEpisodeFallback;
  }
  if (isStandaloneRelease && !isAdultShow) {
    return capturedFrame || ownImage || getWatchBackdropArtwork(show, season) || fallbackArtwork;
  }
  if (!isAdultShow && isAdultImageUrl(ownImage)) ownImage = "";
  const comparable = comparableImageUrl(ownImage);
  const showLevelArt = new Set([
    show.image, show.poster, show.cover, show.thumbnail,
    show.tmdbPoster, show.tmdbSeasonPoster, season?.image
  ].map(comparableImageUrl).filter(Boolean));
  if (!isAdultShow && comparable && (repeatedImages.has(comparable) || showLevelArt.has(comparable))) ownImage = "";
  if (typeof ImageResolver !== "undefined") {
    let tmdbStill = ImageResolver.getEpisodeStill(show, episode, seasonNum);
    if (!tmdbStill && ImageResolver.getNearestEpisodeStill) {
      tmdbStill = ImageResolver.getNearestEpisodeStill(show, episode, seasonNum);
    }
    if (!isAdultShow && isAdultImageUrl(tmdbStill)) tmdbStill = "";
    const num = Number(episode?.episode || episode?.episodeNumber || 0);
    // When this season has its own TMDB-season map loaded, that map is
    // authoritative — don't fire the flat (absolute-numbered) lazy fetch, which
    // would mis-key stills for a season that restarts numbering at 1.
    const seasonScoped = seasonNum && show.tmdbStillsBySeason && show.tmdbStillsBySeason[seasonNum];
    const seasonScopedMax = seasonScoped && !tmdbStill
      ? Math.max(0, ...Object.keys(seasonScoped).map((key) => Number(key) || 0))
      : 0;
    const seasonScopedCoversEpisode = Boolean(seasonScoped && num <= seasonScopedMax);
    if (show.tmdbId && num && !tmdbStill && !seasonScopedCoversEpisode) {
      ImageResolver.lazyFetchEpisodeStill(show, num);
    }
    const tmdbComparable = comparableImageUrl(tmdbStill);
    if (!isAdultShow && tmdbComparable && (repeatedImages.has(tmdbComparable) || repeatedTmdb.has(tmdbComparable) || showLevelArt.has(tmdbComparable))) tmdbStill = "";
    const resolved = ImageResolver.resolveEpisodeThumbnail(
      { ...episode, image: ownImage, thumbnail: ownImage, still: ownImage, snapshot: ownImage },
      show,
      { episodeStill: tmdbStill }
    );
    if (!isAdultShow && isAdultImageUrl(resolved)) return "";
    return resolved || capturedFrame || exactEpisodeFallback || fallbackArtwork;
  }
  return ownImage || capturedFrame || exactEpisodeFallback || fallbackArtwork;
}

// ── Series, films and OVAs ──────────────────────────────────────────────────
// What a title is, for the tags and the sections: "main" | "movie" | "ova" | "special".
function workKind(show = {}) {
  const format = String(show.format || show.type || "").toLowerCase();
  if (/movie|film|pel[ií]cula/.test(format)) return "movie";
  if (/\bova\b|\boad\b/.test(format)) return "ova";
  return /special|especial/.test(format) ? "special" : "main";
}

function workKindWord(kind) {
  return { movie: playerWords("Movie", "Película"), ova: "OVA", special: playerWords("Special", "Especial"),
    recap: playerWords("Recap", "Resumen") }[kind] || "";
}

const WORK_SECTIONS = [
  { types: ["main"], words: ["Seasons", "Temporadas"] },
  { types: ["movie"], words: ["Movies", "Películas"] },
  { types: ["special"], words: ["OVAs and specials", "OVAs y especiales"] },
  { types: ["recap"], words: ["Recaps", "Resúmenes"] }
];

// Every work of a franchise in the order the viewer chose: by kind, or as they
// came out. The panel, the arrows and the next season all follow this one list.
function arrangeWorks(list, show = {}) {
  if (!list.some((row) => row.entryTitle) || !SeasonNormalization.describeWorks) return list;
  const rows = SeasonNormalization.describeWorks(list, (row) => getShowTitle({
    title: row.entryTitle || row.sourceTitle, englishTitle: row.englishTitle, countryOfOrigin: show.countryOfOrigin
  }));
  if (state.uiPreferences?.worksOrder === "release") return rows;
  return WORK_SECTIONS.flatMap(({ types }) => rows.filter((row) => types.includes(row.kind)));
}

// "Season 3: Enchousen", "Film: Mugen Ressha-hen": the name for the one line there is.
function workLabel(row) {
  if (!row.kind) return "";
  if (row.kind === "main") return [row.number, row.name].filter(Boolean).join(": ");
  return row.name;
}

// Linear list of seasons for the dropdown + Prev/Next, spanning the franchise
// (so split seasons like Iruma Temporada 1–4 appear together). Each entry knows
// how to navigate: a related show opens it; an own season just switches index.
function buildSeasonNav(show, seasons, franchise = getFranchiseSeasonList(show) || []) {
  const list = (franchise.length ? franchise : seasons).map((entry, i) => {
    const related = entry.relatedShowId && !entry.isCurrentShow ? String(entry.relatedShowId) : "";
    let localIndex = -1;
    if (!related) {
      localIndex = seasons.indexOf(entry);
      if (localIndex < 0) localIndex = seasons.findIndex((s) => Number(s.season) === Number(entry.season) && s.part === entry.part);
      if (localIndex < 0 && !franchise.length) localIndex = i;
    }
    // Use the title from the normalization system if available (it has the "Part X" info)
    const label = (typeof workLabel === "function" && workLabel(entry)) || entry.title || (entry.formatBadge ? entry.formatBadge : `Season ${entry.season || i + 1}`);
    // The currently-open entry: a franchise entry flagged isCurrentShow, or (for
    // local-only season lists) the one matching the active season index.
    const isCurrent = entry.isCurrentShow != null
      ? Boolean(entry.isCurrentShow)
      : (!related && localIndex === state.activeSeasonIndex);
    return {
      label,
      epCount: entry.episodes?.length || 0,
      badge: entry.formatBadge || "",
      kind: entry.kind || "",
      relatedShowId: related,
      localIndex,
      isCurrent
    };
  });
  return list.length ? list : seasons.map((s, i) => ({
    label: s.title || `Season ${s.season || i + 1}`, epCount: s.episodes.length, badge: "", relatedShowId: "", localIndex: i, isCurrent: i === state.activeSeasonIndex
  }));
}

// A season in two lines: first the part that says which one it is, always whole, and
// under it its own name, that can be as long as it likes. A title with nothing to
// choose from is already on the page in large, so its list only says what it is.
function seasonHeading(entry, alone = false) {
  const label = String(entry?.label || "");
  const [, main, name] = label.match(/^((?:Season \d+|Final Season)(?: Part \d+)?)(?::\s*(.+))?$/) || [];
  if (main) return { main: numberWords(main), name: alone ? "" : name || "" };
  const word = workKindWord(entry?.kind || workKind({ format: entry?.badge }));
  if (alone) return { main: word || playerWords("Episodes", "Episodios"), name: "" };
  return word && word !== label ? { main: word, name: label } : { main: label, name: "" };
}

function resetEpisodePanelScroll() {
  // The list of a TV scrolls in a box of its own, drawn anew and at its top.
  if (typeof onTv === "function" && onTv()) return;
  const sidePanel = episodeList?.closest(".watch-side") || episodeList?.parentElement;
  if (sidePanel) sidePanel.scrollTop = 0;
  const rows = episodeList?.querySelector("#epRows");
  if (rows) rows.scrollTop = 0;
}

// With the player open, phones and upright tablets scroll the whole panel, and the
// rows pass under the player, which is pinned to its top.
function pinnedPlayer() {
  const player = document.querySelector("#videoFrame");
  return player && getComputedStyle(player).position === "sticky" ? player : null;
}

// Where the viewer moved the list to is where it stays on a redraw, until
// another episode is selected.
let episodeListMovedFor = "";
function selectedEpisodeRowKey() {
  const row = episodeList?.querySelector(".ep-row.is-selected");
  return row ? `${state.activeOpenToken}:${row.dataset.seasonIndex}:${row.dataset.episodeIndex}` : "";
}

let _latestEpisodeRowsObserver = null;
function revealLatestSelectedEpisode() {
  if (!state.pendingLatestEpisodeReveal || state.pendingLatestEpisodeReveal !== state.activeOpenToken || state.playIntent) return;
  const rows = episodeList?.querySelector("#epRows");
  const selectedRow = rows?.querySelector(".ep-row.is-selected");
  if (!selectedRow) return;
  if (["auto", "scroll"].includes(getComputedStyle(rows).overflowY)) {
    const rowRect = selectedRow.getBoundingClientRect();
    const listRect = rows.getBoundingClientRect();
    rows.scrollTo({
      top: rows.scrollTop + rowRect.top - listRect.top - (rows.clientHeight - rowRect.height) / 2,
      behavior: "instant"
    });
  } else {
    // On the stacked phone/tablet layout, scrollIntoView() scrolls every
    // eligible ancestor. Both .watch-panel and the fixed .watch-overlay are
    // programmatically scrollable, so the old call moved them both and exposed
    // a strip of the blurred backdrop below the episode panel. Move only the
    // actual panel and keep its fixed outer shell at the viewport origin.
    const panel = selectedRow.closest?.(".watch-panel");
    if (panel && ["auto", "scroll"].includes(getComputedStyle(panel).overflowY)) {
      const outer = panel.closest?.(".watch-overlay");
      if (outer) outer.scrollTop = 0;
      const rowRect = selectedRow.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      panel.scrollTo({
        top: panel.scrollTop + rowRect.top - panelRect.top - (panel.clientHeight - rowRect.height) / 2,
        behavior: "instant"
      });
    } else {
      selectedRow.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }
}

// Bring the selected episode into view, unless the viewer moved the list since it
// was selected. Runs once the new rows are laid out; a row in view stays put.
function revealSelectedEpisode() {
  const selectedRow = episodeList.querySelector(".ep-row.is-selected");
  if (!selectedRow || episodeListMovedFor === selectedEpisodeRowKey()) return;
  episodeListMovedFor = "";
  if (state.pendingLatestEpisodeReveal && state.pendingLatestEpisodeReveal === state.activeOpenToken && !state.playIntent) {
    if (!(typeof onTv === "function" && onTv())) revealLatestSelectedEpisode();
    return;
  }
  const player = pinnedPlayer();
  if (player) {
    const panel = player.closest(".watch-panel");
    const row = selectedRow.getBoundingClientRect();
    const top = player.getBoundingClientRect().bottom;
    const bottom = panel.getBoundingClientRect().bottom;
    if (row.top < top || row.bottom > bottom) {
      panel.scrollTo({ top: panel.scrollTop + row.top - (top + bottom - row.height) / 2, behavior: "instant" });
    }
    return;
  }
  // On wide screens the rows scroll in a box of their own, else with the panel.
  const rows = selectedRow.closest("#epRows");
  const rowsScroll = rows && ["auto", "scroll"].includes(getComputedStyle(rows).overflowY);
  const sidePanel = rowsScroll ? rows : episodeList.closest(".watch-side") || episodeList.parentElement;
  if (sidePanel) {
    const rowTop = rowsScroll
      ? selectedRow.getBoundingClientRect().top - rows.getBoundingClientRect().top
      : selectedRow.offsetTop - (sidePanel.scrollTop || 0);
    if (rowTop >= 0 && rowTop + selectedRow.offsetHeight <= sidePanel.clientHeight) return;
  }
  selectedRow.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function observeLatestEpisodeRows() {
  _latestEpisodeRowsObserver?.disconnect();
  if (!state.pendingLatestEpisodeReveal || state.pendingLatestEpisodeReveal !== state.activeOpenToken || typeof ResizeObserver === "undefined") return;
  const rows = episodeList?.querySelector("#epRows");
  if (!rows) return;
  _latestEpisodeRowsObserver = new ResizeObserver(revealLatestSelectedEpisode);
  _latestEpisodeRowsObserver.observe(rows);
}

function episodeChunkContextKey(show, season, seasonIndex = state.activeSeasonIndex) {
  const showId = String(show?.id || getShowKey(show || {}) || "show");
  const seasonNumber = Number(season?.canonicalSeasonNumber || season?.season || seasonIndex + 1) || 1;
  const seasonPart = Number(season?.part || season?.seasonPart || 1) || 1;
  return `${showId}:s${seasonNumber}:p${seasonPart}`;
}

function setEpisodeChunkIndex(show, season, seasonIndex, chunkIndex) {
  const safeIndex = Math.max(0, Number(chunkIndex) || 0);
  state.activeEpisodeChunkIndex = safeIndex;
  state.episodeChunkByContext[episodeChunkContextKey(show, season, seasonIndex)] = safeIndex;
  return safeIndex;
}

function getEpisodeChunkIndex(show, season, seasonIndex, chunksCount, chunkSize) {
  const key = episodeChunkContextKey(show, season, seasonIndex);
  let requested = state.episodeChunkByContext[key];
  if (!Number.isInteger(requested) && state.activeEpisode?.seasonIndex === seasonIndex) {
    requested = Math.floor((Number(state.activeEpisode.episodeIndex) || 0) / chunkSize);
  }
  const safeIndex = Math.max(0, Math.min(Number(requested) || 0, Math.max(0, chunksCount - 1)));
  state.activeEpisodeChunkIndex = safeIndex;
  state.episodeChunkByContext[key] = safeIndex;
  return safeIndex;
}

let deferredEpisodeListRender = 0;

function bindEpisodeRowWarmup(button, isEligible, warm) {
  let timer;
  let warmed = false;
  const cancel = () => {
    window.clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (event) => {
    if (event.pointerType === "touch" || warmed || timer !== undefined || !isEligible()) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      if (!button.isConnected || !isEligible()) return;
      warmed = true;
      warm();
    }, 180);
  };
  button.addEventListener("pointerenter", schedule, { passive: true });
  button.addEventListener("focus", schedule);
  button.addEventListener("pointerleave", cancel);
  button.addEventListener("blur", cancel);
  return cancel;
}

// The real stills come from TMDB a moment after the page opens. Showing the
// poster, then the backdrop, then the still made every row jump twice, so rows
// with nothing of their own wait on a quiet tile for a short, bounded time.
const EPISODE_ART_WAIT_MS = 4000;
const EPISODE_FADE_MS = 450;
let episodeArtWait = { key: "", since: 0, timer: 0 };

function episodeArtworkPending(show, seasonNumber) {
  if (Object.keys(show.tmdbStillsBySeason?.[seasonNumber] || {}).length) return false;
  if (show._tmdbResolved && (!show.tmdbId || show._seasonStillsTried?.has?.(seasonNumber))) return false;
  const key = `${state.activeOpenToken}:${seasonNumber}`;
  if (episodeArtWait.key !== key) {
    window.clearTimeout(episodeArtWait.timer);
    episodeArtWait = { key, since: Date.now(), timer: 0 };
    episodeArtWait.timer = window.setTimeout(() => {
      if (episodeArtWait.key !== key || !state.activeShow || overlay?.hidden) return;
      // Nothing came: show the fallback picture. Never over the source picker.
      if (episodeList?.querySelector(".ep-thumb.is-awaiting")) renderEpisodeList(state.activeShow, { hydrateExtras: false });
    }, EPISODE_ART_WAIT_MS + 20);
  }
  return Date.now() - episodeArtWait.since < EPISODE_ART_WAIT_MS;
}

// A lookup that failed (server restarting, TMDB busy, connection lost) left
// "Episode 1, 2..." on the page until it was reloaded. While a title is open the
// page asks again by itself: a few times, further and further apart, long enough
// to outlast a restart. Opening the title again starts over, at once.
const OPEN_LOOKUP_RETRY_MS = [3000, 6000, 10000, 15000, 20000, 30000];
let openLookupRetry = { key: "" };

function scheduleOpenLookupRetry(seasonNumber) {
  const show = state.activeShow;
  const openToken = state.activeOpenToken;
  const extrasFailedAt = () => Math.max(0, ...showExtrasKeys(show).map((name) => _showExtrasFailedAt.get(name) || 0));
  const artworkFailedAt = (typeof ImageResolver !== "undefined" && ImageResolver.lookupFailedAt?.(show, seasonNumber)) || 0;
  const failedAt = Math.max(extrasFailedAt(), artworkFailedAt);
  if (!failedAt || overlay?.hidden) return;
  const key = `${openToken}:${seasonNumber}`;
  if (openLookupRetry.key !== key) {
    window.clearTimeout(openLookupRetry.timer);
    openLookupRetry = { key, tries: 0, at: 0, timer: 0, due: Infinity };
  }
  const attempt = openLookupRetry;
  if (attempt.tries >= OPEN_LOOKUP_RETRY_MS.length) return;
  const isOpen = () => openLookupRetry === attempt && state.activeOpenToken === openToken
    && state.activeShow === show && !overlay?.hidden;
  // Nothing is asked while our own server is known to be away. Only the second
  // provider missing: sooner than its pause ends is pointless too.
  const onlyPaused = !artworkFailedAt && showExtrasKeys(show).some((name) => _showExtrasOnlyPaused.has(name));
  const due = Math.max(Math.max(failedAt, attempt.at) + OPEN_LOOKUP_RETRY_MS[attempt.tries],
    backendUnavailableUntil, onlyPaused ? jikanMetadataRetryAt : 0);
  // One retry at a time, but another lookup that fails later may be due sooner.
  if (due >= attempt.due) return;
  window.clearTimeout(attempt.timer);
  attempt.due = due;
  attempt.timer = window.setTimeout(async () => {
    if (!isOpen()) return;
    attempt.due = 0; // asking now: nothing else is planned until it is over
    attempt.tries += 1;
    // The show first: it names the season the second lookup asks for.
    await enrichTmdbImages(show, { refresh: false, retry: true });
    if (!isOpen()) return;
    const season = getDetailSeasons(show)[state.activeSeasonIndex] || null;
    await Promise.allSettled([
      show.tmdbId ? ImageResolver.ensureSeasonStills(show, seasonNumber, season, { retry: true }) : null,
      extrasFailedAt() ? fetchAniListShowExtras(show) : null
    ]);
    if (!isOpen()) return;
    attempt.due = Infinity;
    attempt.at = Date.now();
    // Never over the source picker: closing it draws the list again.
    if (!episodeList?.querySelector(".side-source-picker")) {
      renderEpisodeList(show, { franchiseReady: true, hydrateExtras: false, onlyIfChanged: true });
    }
    scheduleOpenLookupRetry(seasonNumber);
  }, Math.max(0, due - Date.now()));
}

// The same picture can arrive directly or through the image proxy.
function sameArtwork(a, b) {
  const [first, second] = [a, b].map((img) => {
    const url = new URL(img.getAttribute("src") || "", location.href);
    return comparableImageUrl(url.pathname === "/api/image" ? url.searchParams.get("src") : url.href);
  });
  return first === second;
}

function snapshotEpisodeRows() {
  const rows = new Map();
  episodeList.querySelectorAll("#epRows .ep-row").forEach((row) => {
    rows.set(`${row.dataset.seasonIndex}:${row.dataset.episodeIndex}`, row);
  });
  return rows;
}

// The list is redrawn whole each time metadata lands. Pictures that did not
// change keep their own element, so they never reload or blink; the ones that
// did fade in over what the row was showing.
function carryEpisodeRows(previous) {
  const now = performance.now();
  const still = document.body.classList.contains("reduce-motion");
  let step = 0;
  episodeList.querySelectorAll("#epRows .ep-row").forEach((row) => {
    const old = previous.get(`${row.dataset.seasonIndex}:${row.dataset.episodeIndex}`);
    if (!old) return;
    let changed = false;
    for (const selector of [".ep-row-title", ".ep-row-meta"]) {
      const line = row.querySelector(selector);
      const oldLine = old.querySelector(selector);
      if (!line || !oldLine) continue;
      if (line.textContent !== oldLine.textContent) {
        line.classList.add("is-new-text");
        line._fadeAt = now;
        changed = true;
      } else if (now - oldLine._fadeAt < EPISODE_FADE_MS) {
        // Redrawn mid-fade: go on from where it was.
        line.classList.add("is-new-text");
        line._fadeAt = oldLine._fadeAt;
        line.style.animationDelay = `${oldLine._fadeAt - now}ms`;
      }
    }
    const thumb = row.querySelector(".ep-thumb");
    const oldThumb = old.querySelector(".ep-thumb");
    const img = thumb?.querySelector(".ep-thumb-img");
    const oldImg = oldThumb?.querySelector(".ep-thumb-img");
    const oldGhost = oldThumb?.querySelector(".ep-thumb-ghost");
    if (img && oldThumb) {
      if (oldImg && !oldImg.dataset.imgFallback && sameArtwork(oldImg, img)) {
        img.replaceWith(oldImg);
        if (oldGhost) oldImg.before(oldGhost);
        if (oldImg.classList.contains("img-ready")) {
          thumb.classList.add("img-ready");
          // Moving an element ends its transition, so finish the fade by hand.
          if (now - oldImg._fadeAt < EPISODE_FADE_MS && !still && oldImg.animate) {
            oldImg.animate([{ opacity: 0, offset: 0 }], { duration: EPISODE_FADE_MS, easing: "ease" }).startTime = oldImg._fadeAt;
          }
        }
      } else {
        let ghost = oldGhost;
        if (!ghost || oldImg?.classList.contains("img-ready")) {
          oldGhost?.remove();
          if (oldImg && !oldImg.classList.contains("img-ready")) oldImg.remove();
          ghost = oldThumb;
          ghost.querySelectorAll(".ep-thumb-num, .ep-thumb-play, .ep-progress, .art-sheen").forEach((node) => node.remove());
          ghost.querySelectorAll(".ep-thumb-img").forEach((node) => { node.className = "ep-thumb-ghost-img"; });
          ghost.classList.add("ep-thumb-ghost");
          ghost.setAttribute("aria-hidden", "true");
        }
        img.before(ghost);
        // Fade once the page is painting again: the redraws after an open keep the
        // browser busy, and a fade started in the middle of them is never seen.
        img._startFade = () => {
          img._startFade = () => {};
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
            img._startFade = null;
            img._fadeAt = performance.now();
            img.classList.add("img-ready");
            img.closest(".ep-thumb")?.classList.add("img-ready");
            window.setTimeout(() => ghost.remove(), 1100);
          }));
        };
        changed = true;
      }
    }
    // A light cascade down the list instead of every row at the same instant.
    if (changed) row.style.setProperty("--row-delay", `${Math.min(step++, 8) * 35}ms`);
  });
}

// What tells the buttons of the list apart, to find the focused one after a redraw.
const EPISODE_LIST_CONTROLS = ["data-season-index", "data-episode-index", "data-detail-tab", "data-season-toggle",
  "data-season-step", "data-season-card", "data-works-order", "data-chunk-index"];

function renderEpisodeList(show, options = {}) {
  if (!episodeList || !show) return;
  if (deferredEpisodeListRender) {
    window.clearTimeout(deferredEpisodeListRender);
    deferredEpisodeListRender = 0;
  }
  // Replacing a pressed button before mouseup loses the browser's native click.
  // Coalesce competing renders until release, including cancelled touch gestures.
  const pressedRow = episodeList.querySelector("[data-episode-index]:active");
  if (pressedRow && state.activeShow === show) {
    const openToken = state.activeOpenToken;
    deferredEpisodeListRender = window.setTimeout(() => {
      deferredEpisodeListRender = 0;
      if (pressedRow.isConnected && state.activeOpenToken === openToken && state.activeShow === show) {
        renderEpisodeList(show, options);
      }
    }, 80);
    return;
  }
  if (!options.onlyIfChanged) hideAdultGalleryPanel();
  // Lazily pull AniList per-episode titles/thumbnails + HQ banner once the show's
  // anilistId is known (for scraped shows it arrives after source enrichment).
  const isAdultSourceShow = typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show);
  if (!isAdultSourceShow && !options.franchiseReady) ensureFranchiseShowsInCatalog(show);
  if (!isAdultSourceShow && options.hydrateExtras !== false && (show.anilistId || show.malId) && !show._extrasTried && !show.streamingEpisodes) {
    show._extrasTried = true;
    fetchAniListShowExtras(show).then(() => {
      // Don't rebuild while the in-panel source picker is open (user pressed Play
      // / picked an episode) — the picker lives inside #episodeList, so a
      // background re-render here would yank it closed mid-load and bounce the
      // user back to the episode list.
      if (episodeList?.querySelector(".side-source-picker")) return;
      if (state.activeShow?.id === show.id && (show.streamingEpisodes || show.banner)) renderEpisodeList(show);
    }).catch(() => {});
  }
  const seasons = Array.isArray(options.seasons) ? options.seasons : getDetailSeasons(show);
  const episodeHint = document.querySelector("#watchArt .watch-ready-hint");
  if (episodeHint) {
    const count = seasons.reduce((sum, season) => sum + (season.episodes?.length || 0), 0);
    episodeHint.textContent = count
      ? playerWords(`${count} episode${count === 1 ? "" : "s"} · select one below to watch`, `${count} episodio${count === 1 ? "" : "s"} · elige uno para verlo`)
      : "Select an episode below to load playback sources";
  }
  if (state.activeSeasonIndex >= seasons.length) state.activeSeasonIndex = 0;
  const activeSeason = seasons[state.activeSeasonIndex] || seasons[0];
  const seasonTitle = getSeasonDisplayTitle(show, activeSeason);
  syncWatchHeading(show, activeSeason, seasons);

  const franchiseList = getFranchiseSeasonList(show, !isAdultSourceShow && !options.franchiseReady) || [];
  const seasonNav = buildSeasonNav(show, seasons, franchiseList);
  // Highlight the season that's actually open. For franchise lists every entry
  // can have localIndex === -1 (each season is a separate show), so match on the
  // isCurrent flag first and only fall back to the index/0.
  let activeNavIndex = seasonNav.findIndex((s) => s.isCurrent);
  if (activeNavIndex < 0) activeNavIndex = seasonNav.findIndex((s) => !s.relatedShowId && s.localIndex === state.activeSeasonIndex);
  if (activeNavIndex < 0) activeNavIndex = 0;
  const activeNav = seasonNav[activeNavIndex] || { label: activeSeason?.title || "Season 1" };
  const multiSeason = seasonNav.length > 1;
  const heading = seasonHeading(activeNav, !multiSeason);
  // The title of the page says it already, in large, right beside this.
  if (getShowTitle(show).toLowerCase().includes(heading.name.toLowerCase())) heading.name = "";

  const episodes = activeSeason?.episodes || [];
  const activeSeasonNum = Number(activeSeason?.season) || state.activeSeasonIndex + 1;
  // Always scope TMDB metadata to the canonical season. Some sequels exist as a
  // single local row (for example a Season 4 title), so list length cannot tell us
  // whether Season 1 is the correct provider season.
  const seasonLookup = show.tmdbId &&
      typeof ImageResolver !== "undefined" && ImageResolver.ensureSeasonStills
    ? ImageResolver.ensureSeasonStills(show, activeSeasonNum, activeSeason)
    : null;
  if (!isAdultSourceShow) Promise.resolve(seasonLookup).then(() => scheduleOpenLookupRetry(activeSeasonNum));
  const repeatedImages = repeatedEpisodeArtwork(episodes, show, activeSeasonNum);
  const repeatedTmdbImages = repeatedTmdbStillSet(episodes, show, activeSeasonNum);
  const isAdultDetailShow = show.adultSource || (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show));
  const awaitingArtwork = !isAdultDetailShow
    && !/^(movie|film|special)$/i.test(String(show.format || show.type || activeSeason?.format || ""))
    && episodeArtworkPending(show, activeSeasonNum);
  const seriesPicture = getWatchBackdropArtwork(show, activeSeason) || "";
  const rowSeriesPictures = [seriesPicture, getWatchPosterArtwork(show, activeSeason), show.images?.backdrop, show.images?.banner,
    show.tmdbBackdrop, show.banner, show.bannerImage].map(comparableImageUrl).filter(Boolean);
  const rowArt = { repeatedImages, repeatedTmdbImages, seriesPictures: rowSeriesPictures };
  const tab = isAdultDetailShow && state.activeDetailTab === "gallery" ? "gallery"
    : multiSeason && state.activeDetailTab === "seasons" ? "seasons" : "episodes";
  const cardSeasons = franchiseList.length ? franchiseList : seasons;
  const worksOrder = state.uiPreferences?.worksOrder === "release" ? "release" : "type";
  const mixedWorks = new Set(cardSeasons.map((season) => season.kind).filter(Boolean)).size > 1;
  const adultEpisodeGalleryGroups = isAdultDetailShow && tab === "gallery"
    ? seasons.flatMap((season, seasonIndex) => {
        const seasonLabel = getSeasonDisplayTitle(show, season) || season.title || `Season ${season?.season || seasonIndex + 1}`;
        return (season?.episodes || []).map((episode, episodeIndex) => {
          const epNum = Number(episode.episode || episode.number || episodeIndex + 1) || episodeIndex + 1;
          const shots = Array.isArray(episode.screenshots) ? episode.screenshots.filter(Boolean) : [];
          return {
            seasonIndex,
            episodeIndex,
            episode,
            episodeNumber: epNum,
            label: `${seasons.length > 1 ? `${seasonLabel} · ` : ""}${playerWords("Episode", "Episodio")} ${epNum}`,
            title: episodeEntryTitle(episode, episodeIndex, show),
            screenshots: shots
          };
        }).filter((group) => group.screenshots.length);
      })
    : [];

  // Chunking/pagination for large episode lists (>150 episodes)
  const EPISODE_CHUNK_SIZE = 100;
  const totalEpisodes = episodes.length;
  const useChunking = totalEpisodes > 150;
  let chunkedEpisodes = episodes;
  let chunksCount = 0;
  let activeChunkIndex = 0;

  if (useChunking) {
    chunksCount = Math.ceil(totalEpisodes / EPISODE_CHUNK_SIZE);
    activeChunkIndex = getEpisodeChunkIndex(
      show,
      activeSeason,
      state.activeSeasonIndex,
      chunksCount,
      EPISODE_CHUNK_SIZE
    );
    const startIdx = activeChunkIndex * EPISODE_CHUNK_SIZE;
    const endIdx = startIdx + EPISODE_CHUNK_SIZE;
    chunkedEpisodes = episodes.slice(startIdx, endIdx);
  }

  const scrollContext = `${episodeChunkContextKey(show, activeSeason, state.activeSeasonIndex)}:${activeChunkIndex}`;
  const previousRows = episodeList.querySelector("#epRows");
  // Late metadata redraws this list under a viewer who is already on a row.
  // Without this, keyboard and remote focus falls to <body> and OK does nothing.
  // Keyed by the opened page, not the show id: live catalog data replaces the
  // bootstrap id while the page is open, and may give its season another number.
  const focusContext = `${state.activeOpenToken}:${scrollContext.slice(scrollContext.lastIndexOf(":s"))}`;
  const focusPlace = `${state.activeOpenToken}:${state.activeSeasonIndex}:${activeChunkIndex}`;
  const samePage = episodeList.dataset.focusContext === focusContext || episodeList.dataset.focusPlace === focusPlace;
  episodeList.hidden = false;
  // Drives the compact-width rules that drop the redundant Seasons tab but
  // keep the Gallery one. Set before the markup so the two can never disagree.
  episodeList.classList.toggle("is-adult-detail", !!isAdultDetailShow);
  if (typeof syncPlayLabel === "function") syncPlayLabel(show, seasons);
  state.activeSeasonWords = multiSeason ? heading.main : "";
  if (typeof syncSeenButton === "function") syncSeenButton(show === state.activeShow ? seasons : undefined);
  const markup = `
    ${isAdultDetailShow ? `
    <div class="detail-tabs detail-tabs-2" role="tablist" aria-label="Anime details">
      <button class="detail-tab focusable ${tab === "gallery" ? "is-selected" : ""}" data-detail-tab="gallery" role="tab" aria-selected="${tab === "gallery"}">${playerWords("Gallery", "Galería")}</button>
      <button class="detail-tab focusable ${tab === "gallery" ? "" : "is-selected"}" data-detail-tab="episodes" role="tab" aria-selected="${tab !== "gallery"}">${playerWords("Episodes", "Episodios")}</button>
    </div>` : ""}

    ${tab === "gallery" ? "" : `
      <div class="ep-panel-head ${multiSeason ? "" : "is-single"}">
        <button class="ep-nav-btn focusable" data-season-step="-1" ${activeNavIndex <= 0 ? "disabled" : ""} aria-label="${playerWords("Previous season", "Temporada anterior")}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg>
        </button>
        ${multiSeason ? `
        <button class="ep-season-btn focusable" data-season-toggle type="button" aria-controls="seasonPane" aria-expanded="${tab === "seasons"}">
          <span class="ep-season-text">
            <span class="ep-season-name">${tab === "seasons" ? playerWords("Seasons", "Temporadas") : escapeHtml(heading.main)}</span>${tab === "seasons" || !heading.name ? "" : `
            <small class="ep-season-own" title="${escapeHtml(heading.name)}">${escapeHtml(heading.name)}</small>`}
          </span>
          <svg class="ep-season-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9.5 6 6 6-6"/></svg>
        </button>` : `<h2 class="ep-season-name">${escapeHtml(heading.main)}</h2>`}
        <button class="ep-nav-btn focusable" data-season-step="1" ${activeNavIndex >= seasonNav.length - 1 ? "disabled" : ""} aria-label="${playerWords("Next season", "Temporada siguiente")}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 6 6 6-6 6"/></svg>
        </button>
      </div>`}

    <section class="detail-pane ${tab === "episodes" ? "is-active" : ""} ${state.detailTabSwitched ? "animate-switch" : ""}" data-detail-pane="episodes">
      ${(() => {
        const sNum = activeSeason?.season || state.activeSeasonIndex + 1;
        const stats = getSeasonStats(show, activeSeason, sNum);
        if (!stats.total || !stats.watched) return "";
        return `
        <div class="ep-stats" aria-label="Season progress">
          <span class="ep-stats-text">${playerWords(`<b>${stats.watched}</b> of ${stats.total} watched`, `<b>${stats.watched}</b> de ${stats.total} vistos`)}</span>
          <span class="ep-stats-pct">${stats.percent}%</span>
          <span class="ep-stats-bar"><span style="width:${stats.percent}%"></span></span>
        </div>`;
      })()}

      ${useChunking ? `
      <div class="ep-chunks-container">
        <div class="ep-chunks">
          ${Array.from({ length: chunksCount }).map((_, i) => {
            const firstIndex = i * EPISODE_CHUNK_SIZE;
            const lastIndex = Math.min((i + 1) * EPISODE_CHUNK_SIZE, totalEpisodes) - 1;
            const start = getCanonicalEpisodeNumber(episodes[firstIndex], firstIndex + 1);
            const end = getCanonicalEpisodeNumber(episodes[lastIndex], lastIndex + 1);
            const isSelected = i === activeChunkIndex;
            return `
            <button class="ep-chunk-btn focusable ${isSelected ? "is-selected" : ""}" data-chunk-index="${i}" type="button" aria-pressed="${isSelected}">
              ${start}-${end}
            </button>`;
          }).join("")}
        </div>
      </div>` : ""}

      <div class="ep-rows" id="epRows"${isAdultDetailShow ? "" : `${seriesPicture ? ` style="--series-picture:url('${escapeHtml(imageDeliveryUrl(seriesPicture, 300, 80).replace(/'/g, "%27"))}')"` : ""}`}>
        ${chunkedEpisodes.length ? chunkedEpisodes.map((episode, chunkLocalIndex) => {
          const episodeIndex = useChunking ? (activeChunkIndex * EPISODE_CHUNK_SIZE + chunkLocalIndex) : chunkLocalIndex;
          const { num, title, epMeta, isFallback, pictures: deliveredEpFallbacks }
            = episodeCard(show, activeSeason, activeSeasonNum, episode, episodeIndex, rowArt);
          const awaiting = awaitingArtwork && (isFallback || !deliveredEpFallbacks.length);
          if (awaiting) deliveredEpFallbacks.length = 0;
          const finalEpImgSrc = deliveredEpFallbacks[0] || "";
          // Some series only number their episodes: "4. Episode 4" says it twice.
          const rowTitle = /^(?:episode|episodio)\s*\d+(?:\.\d+)?$/i.test(title) ? title : `${num}. ${title}`;
          const eagerThumb = chunkLocalIndex < 10;
          const priorityThumb = chunkLocalIndex < 4;

          const epFallbackData = deliveredEpFallbacks.length
            ? ` data-image-fallbacks="${escapeHtml(encodeURIComponent(JSON.stringify(deliveredEpFallbacks)))}" data-image-fallback-index="0"`
            : "";
          const fallbackHue = (stableVisualHue(show.id || show.title) + (Number(num) * 19)) % 360;
          const selected = isActiveEpisode(state.activeSeasonIndex, episodeIndex);
          const search = `${num} ${title}`.toLowerCase();
          const { locked, watch, pct, justOut, metaLine } = episodeFacts(show, activeSeason, activeSeasonNum, seasons, episode, num, epMeta);
          const watchCls = watch?.watched ? "is-watched" : (pct > 0 ? "is-inprogress" : "");
          const badge = watch?.watched
            ? `<span class="ep-seen" role="img" aria-label="${playerWords("Watched", "Visto")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg></span>`
            : "";
          const progressBar = (pct > 0 || watch?.watched)
            ? `<span class="ep-progress"><span style="width:${watch?.watched ? 100 : pct}%"></span></span>`
            : "";
          return `
          <button class="ep-row focusable ${locked ? "is-locked" : ""} ${selected ? "is-selected" : ""} ${watchCls}"
                  data-season-index="${state.activeSeasonIndex}" data-episode-index="${episodeIndex}"
                  data-ep-search="${escapeHtml(search)}">
            <span class="ep-thumb ${finalEpImgSrc ? "has-image" : "is-placeholder"}${awaiting ? " is-awaiting" : isFallback ? " is-fallback" : ""}" style="--episode-hue:${fallbackHue}" data-artwork-title="${escapeHtml(title)}" data-artwork-kicker="Episode ${escapeHtml(String(num))}">
              ${finalEpImgSrc ? `<span class="art-sheen" aria-hidden="true"></span><img referrerpolicy="no-referrer" class="ep-thumb-img" src="${escapeHtml(finalEpImgSrc)}" alt="" width="360" height="203" loading="${eagerThumb ? "eager" : "lazy"}" fetchpriority="${priorityThumb ? "high" : "auto"}" decoding="async"${epFallbackData}>` : ""}
              ${finalEpImgSrc || awaiting ? "" : `<span class="ep-thumb-empty" aria-hidden="true"><span class="ep-thumb-empty-kicker">${escapeHtml(String(num))}</span><span class="ep-thumb-empty-copy">${escapeHtml(title)}</span></span>`}
              <span class="ep-thumb-num">${escapeHtml(String(num))}</span>
              <span class="ep-thumb-play" aria-hidden="true">▶</span>
              ${progressBar}
              ${badge}
            </span>
            <span class="ep-row-body">
              <strong class="ep-row-title">${escapeHtml(numberWords(rowTitle))}</strong>
              <small class="ep-row-meta">${justOut
                ? `<b class="ep-new">${playerWords("New", "Nuevo")}</b>${metaLine ? " \u00b7 " : ""}` : ""}${escapeHtml(metaLine)}</small>
            </span>
            ${locked ? "" : `<span class="ep-mark" data-ep-mark="${episodeIndex}" title="${watch?.watched ? playerWords("Mark as not watched", "Marcar como no visto") : playerWords("I've seen it", "Ya lo vi")}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12.300 2.700 2.700L16 9.700"/></svg></span>`}
          </button>`;
        }).join("") : `
          <p class="ep-empty">${activeSeason?.playable === false
            ? "Episodes are listed from metadata. Playback servers load when a matching source is available."
            : "No episodes found for this season yet."}</p>`}
      </div>
    </section>

    <section class="detail-pane ${tab === "episodes" ? "" : "is-active"} ${state.detailTabSwitched ? "animate-switch" : ""}" id="seasonPane" data-detail-pane="${tab === "gallery" ? "gallery" : "seasons"}">
      ${tab === "gallery" ? `
      <div class="adult-detail-gallery">
        ${adultEpisodeGalleryGroups.length ? adultEpisodeGalleryGroups.map((group) => `
          <article class="adult-detail-gallery-group">
            <header class="adult-detail-gallery-head">
              <strong>${escapeHtml(group.label)}</strong>
              <small>${group.screenshots.length}</small>
            </header>
            <div class="adult-detail-gallery-grid">
              ${group.screenshots.map((src, imageIndex) => `
                <button class="adult-detail-gallery-thumb focusable" type="button"
                        data-gallery-episode-season="${group.seasonIndex}"
                        data-gallery-episode-index="${group.episodeIndex}"
                        data-gallery-image-index="${imageIndex}"
                        aria-label="${escapeHtml(group.label)}, ${playerWords("picture", "foto")} ${imageIndex + 1}">
                  <img referrerpolicy="no-referrer" src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async">
                </button>
              `).join("")}
            </div>
          </article>
        `).join("") : `<p class="ep-empty">${playerWords("There are no pictures of this title yet.", "Todavía no hay fotos de este título.")}</p>`}
      </div>` : tab !== "seasons" ? "" : `
      ${mixedWorks ? `
      <div class="works-order" role="group" aria-label="${playerWords("Order", "Orden")}">
        ${[["type", playerWords("By type", "Por tipo")], ["release", playerWords("Release order", "Orden de estreno")]].map(([value, words]) => `
        <button class="focusable" type="button" data-works-order="${value}" aria-pressed="${value === worksOrder}">${words}</button>`).join("")}
      </div>` : ""}
      <div class="season-card-grid">
        ${cardSeasons.map((season, i) => {
            const nav = seasonNav[i] || {};
            const kind = !season.kind || season.kind === "main" ? "main" : season.kind === "recap" ? "recap" : workKind(season) === "main" ? "special" : workKind(season);
            const section = mixedWorks && worksOrder === "type" && season.kind !== cardSeasons[i - 1]?.kind
              ? WORK_SECTIONS.find(({ types }) => types.includes(season.kind)) : null;
            const heading = section ? `<h3 class="works-heading">${playerWords(...section.words)}</h3>` : "";
            const epc = season.episodes?.length || 0;
            const film = kind === "movie" && epc < 2;
            const length = film ? durationWords(season.duration) : "";
            const facts = [
              film ? length : epc ? playerWords(`${epc} episode${epc === 1 ? "" : "s"}`, `${epc} episodio${epc === 1 ? "" : "s"}`) : "",
              season.year,
              season.status === "NOT_YET_RELEASED" ? catalogWord("Upcoming") : ""
            ].filter(Boolean).join(" · ");
            const selected = nav.isCurrent != null ? nav.isCurrent : (nav.localIndex === state.activeSeasonIndex && !nav.relatedShowId);
            const seasonPosterCandidates = [
              season.image,
              show.tmdbSeasonPoster,
              show.tmdbPoster,
              show.coverImageLarge,
              show.image,
              "logo-round.png"
            ].map(u => String(u || "").trim()).filter(Boolean);
            const seasonPosterUrl = seasonPosterCandidates[0] || "";
            const seasonFallbackData = seasonPosterCandidates.length
              ? ` data-image-fallbacks="${escapeHtml(encodeURIComponent(JSON.stringify(seasonPosterCandidates)))}" data-image-fallback-index="0"`
              : "";
            const rawLabel = nav.label || season.title || `Season ${i + 1}`;
            const cardLabel = !season.kind && /^Season\s+\d+$/.test(rawLabel)
              ? getSeasonDisplayTitle(show, season)
              : rawLabel;
            // "Season 5: Stone Ocean - Part 1": the number small, the name whole. Two
            // with one name are told apart by the name their own page has.
            const [, number = "", name = cardLabel] = String(cardLabel).match(/^(Season \d+(?: Part \d+)?)\s*[:–-]\s*(.+)$/) || [];
            const twin = seasonNav.filter((other, at) => other.label === nav.label && cardSeasons[at]?.kind === season.kind).length > 1;
            const own = twin ? String(season.sourceTitle || "").trim() : "";
            const tag = season.kind ? (kind === "main" ? "" : workKindWord(kind)) : season.formatBadge ? catalogWord(season.formatBadge) : "";
            return `${heading}
            <button class="season-card focusable ${selected ? "is-selected" : ""}" data-season-card="${i}" ${selected ? 'aria-current="true"' : ""}>
              ${seasonPosterUrl ? `<img referrerpolicy="no-referrer" class="season-card-img" src="${escapeHtml(seasonPosterUrl)}" alt="" loading="lazy" decoding="async"${seasonFallbackData}>` : ""}
              <span class="season-card-words">
                ${number ? `<small>${escapeHtml(numberWords(number))}</small>` : ""}
                <strong>${escapeHtml(numberWords(own || name))}</strong>
                <small>${tag ? `<b class="work-kind" data-kind="${kind}">${escapeHtml(tag)}</b>` : ""}${escapeHtml(facts)}</small>
              </span>
              ${selected ? '<svg class="season-card-now" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg>' : ""}
            </button>`;
          }).join("")}
      </div>`}
    </section>
  `;
  if (options.onlyIfChanged) {
    if (previousRows?._markup === markup && (!previousRows._drawn || previousRows._drawn.show === show)) {
      // What is on screen stays; its buttons act on the newest episodes.
      if (previousRows._drawn) previousRows._drawn.seasons = seasons;
      return;
    }
  }
  // Asked only now: the answer makes the browser lay the page out.
  const previousScrollTop = samePage || episodeList.dataset.scrollContext === scrollContext ? previousRows?.scrollTop : null;
  const previousEpisodeRows = samePage ? snapshotEpisodeRows() : null;
  const focused = samePage ? document.activeElement?.closest?.("#episodeList button") : null;
  const focusedSelector = focused ? EPISODE_LIST_CONTROLS.filter((name) => focused.hasAttribute(name))
    .map((name) => `[${name}="${focused.getAttribute(name)}"]`).join("") : "";
  const focusedRing = Boolean(focused?.classList.contains("is-tv-focused"));
  // The row of hundreds and the grid of seasons scroll in boxes of their own.
  const otherPlaces = !samePage ? [] : [".ep-chunks-container", ".season-card-grid"].map((selector) => {
    const box = episodeList.querySelector(selector);
    return { selector, left: box?.scrollLeft || 0, top: box?.scrollTop || 0 };
  });
  episodeList.innerHTML = markup;
  const drawn = { show, seasons };
  const drawnRows = episodeList.querySelector("#epRows");
  if (drawnRows) Object.assign(drawnRows, { _markup: markup, _drawn: drawn });
  episodeList.dataset.scrollContext = scrollContext;
  episodeList.dataset.focusContext = focusContext;
  episodeList.dataset.focusPlace = focusPlace;
  if (previousScrollTop) { // a new list is at its top already
    const rows = episodeList.querySelector("#epRows");
    if (rows) rows.scrollTo({ top: previousScrollTop, behavior: "instant" });
  }
  otherPlaces.forEach(({ selector, left, top }) => {
    if (left || top) episodeList.querySelector(selector)?.scrollTo({ left, top, behavior: "instant" });
  });
  // On a TV the observer does it, once the page is laid out and before it is seen.
  if (!(typeof onTv === "function" && onTv())) revealLatestSelectedEpisode();
  observeLatestEpisodeRows();
  if (previousEpisodeRows?.size) carryEpisodeRows(previousEpisodeRows);
  syncCompletedArtwork(episodeList);

  if (isAdultDetailShow && adultEpisodeGalleryGroups.length) {
    const galleryImages = adultEpisodeGalleryGroups.flatMap((group) =>
      group.screenshots.map((src) => ({
        src,
        label: group.label
      }))
    );
    episodeList.querySelectorAll(".adult-detail-gallery-thumb").forEach((thumb) => {
      thumb.addEventListener("click", () => {
        const thumbs = [...episodeList.querySelectorAll(".adult-detail-gallery-thumb")];
        openPictureViewer(galleryImages, thumbs.indexOf(thumb), (index) => thumbs[index]?.focus({ preventScroll: false }));
      });
      thumb.addEventListener("mouseleave", () => {
        if (document.activeElement === thumb) thumb.blur();
      });
    });
  }

  // ── Detail tabs (Seasons / Episodes) ────────────────────────────────────
  episodeList.querySelectorAll("[data-detail-tab]").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      state.activeDetailTab = tabBtn.dataset.detailTab;
      state.detailTabSwitched = true;
      renderEpisodeList(show);
      refreshFocusables();
    });
  });

  // ── The season button opens the seasons in the place of the episodes ─────
  const showSeasons = (open) => {
    state.activeDetailTab = open ? "seasons" : "episodes";
    state.detailTabSwitched = true;
    renderEpisodeList(state.activeShow || show);
    refreshFocusables();
    const place = open && episodeList.querySelector(".season-card.is-selected") || episodeList.querySelector("[data-season-toggle]");
    place?.focus({ preventScroll: true });
    if (open && place?.matches(".season-card")) {
      const box = place.parentElement;
      box.scrollTop = Math.max(0, place.offsetTop - box.offsetTop - (box.clientHeight - place.offsetHeight) / 2);
    }
  };
  episodeList.querySelector("[data-season-toggle]")?.addEventListener("click", () => showSeasons(tab !== "seasons"));
  episodeList.querySelector(".season-card-grid")?.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    showSeasons(false);
  });

  // Resolve the live nav at click time so a stale render-time list (e.g. built
  // before the franchise finished loading) can never strand navigation.
  const liveNav = () => {
    const ctx = state.activeShow || show;
    // A background catalog refresh can replace the array after these cards render.
    // Restore linked entries before resolving the click to a playable show object.
    ensureFranchiseShowsInCatalog(ctx);
    const list = buildSeasonNav(ctx, getDetailSeasons(ctx));
    return { ctx, list: list.length ? list : seasonNav };
  };
  const navTo = (navIndex) => {
    const { ctx, list } = liveNav();
    const target = list[navIndex] || seasonNav[navIndex];
    if (!target) return;
    // The season on screen changes: what was playing of another one ends, and its
    // page takes the place of the player.
    state.activeDetailTab = "episodes";
    if (document.body.classList.contains("player-cinema-open")) {
      stopActivePlayback();
      state.playIntent = false;
      setPlayerCinemaOpen(false);
      document.body.classList.remove("has-embedded-player");
    }
    if (target.relatedShowId) {
      // Carry the already-built franchise to the season we're opening (it's the
      // SAME franchise), so the target renders its full season list + working
      // Prev/Next immediately instead of flashing a lone "Season 1" while it
      // re-hydrates. getFranchiseSeasonList recomputes the current-season flag.
      const tgt = state.shows.find((s) =>
        String(s.id) === String(target.relatedShowId) || getShowKey(s) === String(target.relatedShowId));
      if (tgt && ctx?.anilistFranchise && !tgt.anilistFranchise) {
        tgt.anilistFranchise = ctx.anilistFranchise;
        tgt.anilistFranchiseLoaded = true;
        tgt._franchiseVersion = ctx._franchiseVersion;
      }
      if (tgt) warmRelatedSeasonShow(tgt, true);
      openShow(target.relatedShowId);
      return;
    }
    state.activeSeasonIndex = Math.max(0, target.localIndex);
    state.activeEpisode = null;
    state.activeEpisodeUrl = "";
    const targetSeason = getDetailSeasons(ctx)[state.activeSeasonIndex];
    setEpisodeChunkIndex(ctx, targetSeason, state.activeSeasonIndex, 0);
    state.detailTabSwitched = true;
    renderEpisodeList(ctx);
    resetEpisodePanelScroll();
    resetVideoFrame();
    refreshFocusables();
  };

  episodeList.querySelectorAll("[data-season-step]").forEach((button) => {
    button.addEventListener("click", () => {
      // Recompute the current season from the live nav (not the render-time
      // closure) so Prev/Next always step relative to where we actually are.
      const { list } = liveNav();
      let curIdx = list.findIndex((s) => s.isCurrent);
      if (curIdx < 0) curIdx = activeNavIndex;
      const targetIdx = curIdx + Number(button.dataset.seasonStep);
      if (targetIdx < 0 || targetIdx >= list.length) return; // at the ends
      navTo(targetIdx);
    });
  });

  // ── Season cards (Seasons tab) → switch season and jump to Episodes ──────
  episodeList.querySelectorAll("[data-season-card]").forEach((card) => {
    card.addEventListener("click", () => {
      state.activeDetailTab = "episodes";
      navTo(Number(card.dataset.seasonCard));
    });
  });

  episodeList.querySelectorAll("[data-works-order]").forEach((button) => {
    button.addEventListener("click", () => {
      saveUiPreferences({ worksOrder: button.dataset.worksOrder });
      renderEpisodeList(state.activeShow || show);
      refreshFocusables();
      episodeList.querySelector(`[data-works-order="${button.dataset.worksOrder}"]`)?.focus({ preventScroll: true });
    });
  });

  // ── Episode selection ────────────────────────────────────────────────────
  episodeList.querySelectorAll("[data-season-index][data-episode-index]").forEach((button) => {
    const warm = (options = {}) => {
      const seasonIndex = Number(button.dataset.seasonIndex);
      const episodeIndex = Number(button.dataset.episodeIndex);
      const season = drawn.seasons[seasonIndex];
      const episode = season?.episodes?.[episodeIndex];
      if (!season || !episode) return;
      const { seasonNumber } = selectedSeasonIdentity(show, {
        season,
        episode,
        seasonIndex,
        episodeIndex
      }, seasonIndex);
      Promise.resolve(warmEpisodePlaybackIntent(show, episode, seasonNumber, options)).catch(() => {});
    };
    const cancelWarm = bindEpisodeRowWarmup(button,
      () => state.activeShow === show && !state.playIntent && !document.hidden && !navigator.connection?.saveData,
      () => {
        const seasonIndex = Number(button.dataset.seasonIndex);
        const episodeIndex = Number(button.dataset.episodeIndex);
        const episode = drawn.seasons[seasonIndex]?.episodes?.[episodeIndex];
        if (episode) void warmPrimaryPlaybackIntent(show, {
          episodeNumber: getCanonicalEpisodeNumber(episode),
          providerEpisodeId: episode.providerEpisodeId,
          providerAnimeSlug: episode.providerAnimeSlug,
          warmPlaylist: true
        }).catch(() => {});
      });
    const warmForPlay = () => {
      cancelWarm();
      warm({
        eagerBackups: true,
        timeoutMs: RELIABLE_PLAYBACK_FAST_TARGET_MS,
        primaryProbeMs: RELIABLE_PLAYBACK_FAST_PRIMARY_MS,
        prefetchSegment: true
      });
    };
    button.addEventListener("pointerdown", warmForPlay, { once: true, passive: true });
    button.addEventListener("click", () => {
      const season = drawn.seasons[Number(button.dataset.seasonIndex)];
      const episode = season?.episodes?.[Number(button.dataset.episodeIndex)];
      if (!season || !episode) return;
      // Keyboard activation has no pointerdown. Start the same shared eager
      // lookup before selection so playback can consume it without a second set
      // of provider requests.
      warmForPlay();
      selectEpisodeByPosition(Number(button.dataset.seasonIndex), Number(button.dataset.episodeIndex), true, drawn.seasons);
    });
  });

  if (focusedSelector) {
    const control = episodeList.querySelector(focusedSelector);
    control?.focus({ preventScroll: true });
    if (focusedRing) control?.classList.add("is-tv-focused");
  }

  // ── Chunk selection ──────────────────────────────────────────────────────
  episodeList.querySelectorAll("[data-chunk-index]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.chunkIndex);
      setEpisodeChunkIndex(show, activeSeason, state.activeSeasonIndex, idx);
      renderEpisodeList(show);
      const newBtn = episodeList.querySelector(`[data-chunk-index="${idx}"]`);
      if (newBtn) {
        try { newBtn.focus({ preventScroll: true }); } catch (_) { newBtn.focus(); }
        setTvFocus(newBtn);
        const container = newBtn.closest(".ep-chunks-container");
        if (container) {
          const btnLeft = newBtn.offsetLeft;
          const btnWidth = newBtn.clientWidth;
          const containerWidth = container.clientWidth;
          container.scrollTo({
            left: btnLeft - (containerWidth / 2) + (btnWidth / 2),
            behavior: "auto"
          });
        }
      } else {
        refreshFocusables();
      }
      const rows = episodeList.querySelector("#epRows");
      if (rows) rows.scrollTop = 0;
    });
  });
  // A hidden list forgets its place: coming back shows the selected episode.
  if (state.detailTabSwitched) episodeListMovedFor = "";
  state.detailTabSwitched = false;

  requestAnimationFrame(revealSelectedEpisode);
}

// One episode as a row or a card shows it: its number, its title and its pictures,
// best first. The list of the page and the one in the player both come from here.
function episodeCard(show, season, seasonNum, episode, episodeIndex, art) {
  const num = episode.episode || (episode.episode === 0 ? 0 : episodeIndex + 1); // some seasons open with an episode 0
  // Prefer AniList per-episode metadata (real title + still), matched by
  // episode number.
  const epMeta = episodeMetadataForNumber(show, num, seasonNum);
  const title = (epMeta && epMeta.title)
    ? cleanEpisodeTitle(epMeta.title, num)
    : episodeEntryTitle(episode, episodeIndex, show);
  // Resolve via the shared priority chain (TMDB still → per-episode still
  // → season/show poster → AniList banner/cover) so thumbnails are never
  // missing or low quality when better art exists.
  const thumb = episodeThumb(
    {
      ...episode,
      episode: num,
      image: (epMeta && epMeta.thumbnail) ||
             episode.image || episode.thumbnail || episode.still || episode.snapshot || ""
    },
    season,
    show,
    art.repeatedImages,
    art.repeatedTmdbImages
  );
  const seriesPictures = new Set();
  let tmdbStill = (typeof ImageResolver !== "undefined") ? ImageResolver.getEpisodeStill(show, { episode: num }, seasonNum) : "";
  const sourceCapture = sourceEpisodeCapture(episode, show);
  if (!tmdbStill && typeof ImageResolver !== "undefined" && ImageResolver.getNearestEpisodeStill) {
    const neighbour = ImageResolver.getNearestEpisodeStill(show, { episode: num }, seasonNum);
    if (!sourceCapture) tmdbStill = neighbour;
    else if (neighbour) seriesPictures.add(comparableImageUrl(neighbour)); // its own picture, not the one next to it
  }
  const epOwnImage = episode.image || episode.thumbnail || episode.still || episode.snapshot || epMeta?.thumbnail || "";
  const capturedFrame = episode._capturedFrame || getCapturedEpisodeFrame(show, seasonNum || 1, num);
  const epBackdrop = show.images?.backdrop || show.images?.banner || show.tmdbBackdrop || show.banner || show.bannerImage || "";
  const isAdultShow = show.adultSource || (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show));
  const isStandaloneShow = /^(movie|film|ova|ona|special)$/i.test(String(show.format || show.type || season?.format || ""));

  const showLevelArt = new Set([
    show.image, show.poster, show.cover, show.thumbnail,
    show.tmdbPoster, show.tmdbSeasonPoster, season?.image
  ].map(comparableImageUrl).filter(Boolean));

  const cleanFallback = (url) => {
    if (!url) return "";
    const comp = comparableImageUrl(url);
    if (comp && (art.repeatedImages.has(comp) || art.repeatedTmdbImages.has(comp) || showLevelArt.has(comp))) return "";
    return url;
  };

  for (const url of [...showLevelArt, ...art.seriesPictures]) seriesPictures.add(url);
  const epFallbacks = [
    thumb,
    cleanFallback(tmdbStill),
    capturedFrame,
    cleanFallback(epOwnImage),
    sourceCapture,
    isAdultShow || isSingleRelease(show, season) ? cleanFallback(epBackdrop) : ""
  ].map(u => String(u || "").trim())
   .filter(u => u && !isArtworkLowQuality(u, "episode") && (isAdultShow || !isAdultImageUrl(u)))
   .filter(u => isAdultShow || isSingleRelease(show, season) || !seriesPictures.has(comparableImageUrl(u)));
  const epImgSrc = epFallbacks[0] || "";

  // Detect if this thumbnail is a fallback (backdrop/banner or repeated image)
  const backdropArt = new Set([
    show.images?.backdrop, show.images?.banner, show.tmdbBackdrop,
    show.banner, show.bannerImage
  ].map(comparableImageUrl).filter(Boolean));
  const compSrc = comparableImageUrl(epImgSrc);
  const isFallback = !isAdultShow && !isStandaloneShow && epImgSrc && (
    backdropArt.has(compSrc) ||
    art.repeatedImages.has(compSrc) ||
    showLevelArt.has(compSrc)
  );
  const deliveredEpFallbacks = [...new Set([...new Set(epFallbacks)]
    .map((url) => imageDeliveryUrl(url, 360, 88, 0, "", url.includes("/screenshots/")))
    .filter(Boolean))];
  return { num, title, epMeta, isFallback, pictures: deliveredEpFallbacks };
}

// What is said of an episode under its title: when it aired and how long it is;
// once started, how much is left.
function episodeFacts(show, season, seasonNum, seasons, episode, num, epMeta) {
  const locked = isEpisodeUnavailable(episode);
  const watch = getEpisodeWatchState(show, seasonNum, num);
  const pct = watch ? watch.progress : 0;
  const left = pct > 0 && !watch?.watched && watch?.duration > 0
    ? Math.max(1, Math.round((watch.duration * (1 - pct / 100)) / 60)) : 0;
  const length = left ? playerWords(`${left} min left`, `quedan ${left} min`) : Number(show.duration) ? `${Number(show.duration)} min` : "";
  const status = locked || episode.sourceOptionsPending ? episodeDisplaySubtitle(episode) : "";
  // Just out: that says more than its planned date, which may still be to come.
  const justOut = typeof NewEpisodes !== "undefined" && !watch && NewEpisodes.isNewInList(show, season, seasons, num);
  const date = justOut ? "" : episodeAirDateLabel({ ...episode, aired: episode.aired || epMeta?.aired });
  return { locked, watch, pct, justOut, metaLine: status || (left ? [length] : [date, length]).filter(Boolean).join(" · ") };
}

function episodeDisplaySubtitle(episode = {}) {
  if (episode.sourceOptionsPending) return playerWords("Checking servers...", "Buscando servidores...");
  if (isEpisodeUnavailable(episode)) return episodeAvailabilityText(episode);
  // Aired but not yet resolved (servers load on click) — invite a tap instead of
  // implying the episode is missing/locked.
  if (!getEpisodePlaybackSources(episode).length && !getEpisodeUrl(episode)) return playerWords("▶ Play", "▶ Reproducir");
  return episode.server || episode.title || "Episode";
}

function isEpisodeUnavailable(episode = {}) {
  return Boolean(episode.missing || episode.unavailable || episode.future || episode.notAired || episode.airingAt || episode.releaseDate || episode.availableAt);
}

function episodeAvailabilityText(episode = {}) {
  const dateValue = episode.airingAt || episode.releaseDate || episode.availableAt || episode.airDate || episode.date;
  const date = Number(dateValue) > 1000000000
    ? new Date(Number(dateValue) * (Number(dateValue) < 100000000000 ? 1000 : 1))
    : dateValue ? new Date(dateValue) : null;
  if (date && !Number.isNaN(date.getTime())) {
    if (typeof state !== "undefined" && state.appLanguage === "es") {
      return `Aún no disponible · ${date.toLocaleDateString("es", { weekday: "short", month: "short", day: "numeric" })}, ${formatAiringClock(date)}`;
    }
    return `Not available yet - ${date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} at ${formatAiringClock(date)}`;
  }
  return typeof state !== "undefined" && state.appLanguage === "es" ? "Aún no disponible" : "Not available yet";
}
