// What was watched, where it was left, and Continue Watching.
// Part of client.js: same global scope, loaded before it, and only declarations.

// Stable per-anime id used for watch tracking (animeId in episodeKey).
function getAnimeTrackId(show = {}) {
  return String(show.id || show.anilistId || show.malId || normalizeTitle(show.title) || "anime");
}

// episodeKey = animeId-season-episode (e.g. "21-1-5"). Kept colon-formatted
// internally for back-compat with previously saved data.
function buildWatchKey(show, seasonNumber, episodeNumber) {
  if (!show) return "";
  return `${getAnimeTrackId(show)}:s${seasonNumber ?? 1}:e${episodeNumber ?? 1}`;
}

function getWatchKey(show = state.activeShow, episode = state.activeEpisode?.episode) {
  if (!show || !episode) return "";
  const selected = state.activeEpisode?.episode === episode
    ? state.activeEpisode
    : { season: { season: episode.canonicalSeason ?? episode.season }, episode };
  const { seasonNumber } = selectedSeasonIdentity(show, selected);
  return buildWatchKey(show, seasonNumber, getCanonicalEpisodeNumber(episode, 1));
}

function readStoredMap(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "{}");
  } catch (error) {
    return {};
  }
}

// In-memory cache of the resume/progress map so reads (badges, stats, continue
// watching) are cheap and survive metadata refreshes. Loaded once, written through.
let _watchMapCache = null;
let _activeProgressPlayer = null;   // { player, episode } for save-on-close
let _nativePlayContext = null;      // { show, season, episode, key } for native player callbacks
function isAdultImageUrl(url) {
  if (!url) return false;
  const l = url.toLowerCase();
  return l.includes("underhentai") || l.includes("hentai") || l.includes("/adult/") || l.includes("h-hentai") || l.includes("adultimage") || l.includes("hentaicdn");
}

function sanitizeWatchEntry(entry) {
  if (!entry) return;
  const isAdult = isEntryAdult(entry);
  if (!isAdult) {
    if (isAdultImageUrl(entry.thumb)) entry.thumb = "";
    if (isAdultImageUrl(entry.poster)) entry.poster = "";
  }
}

function getWatchMap() {
  if (!_watchMapCache) {
    _watchMapCache = readStoredMap(RESUME_POSITIONS_KEY);
    for (const key in _watchMapCache) {
      if (_watchMapCache[key]) {
        sanitizeWatchEntry(_watchMapCache[key]);
      }
    }
  }
  return _watchMapCache;
}
function persistWatchMap() {
  try { localStorage.setItem(RESUME_POSITIONS_KEY, JSON.stringify(_watchMapCache || {})); } catch { /* quota / disabled */ }
}

function recordWatchProgress({ show, season, episode, positionSec, durationSec, episodeTitle, thumb, completed }) {
  if (!show) return;
  const seasonNumber = Number(season) || 1;
  const parsedEpisode = parseEpisodeNumber(episode);
  const episodeNumber = parsedEpisode !== null ? parsedEpisode : 1;
  const key = buildWatchKey(show, seasonNumber, episodeNumber);
  if (!key) return;
  const map = getWatchMap();
  const prev = map[key] || {};
  const dur = Math.floor(durationSec || prev.duration || 0);
  let pos = Math.max(0, Math.floor(positionSec || 0));
  let progress = dur > 0 ? Math.min(100, Math.round((pos / dur) * 100)) : (prev.progress || 0);
  if (completed) { progress = 100; pos = dur || pos; }
  const isAdult = Boolean(
    show.isAdult || show.adult || show.adultSource || 
    (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show))
  );
  map[key] = {
    episodeKey: key,
    animeId: getAnimeTrackId(show),
    showId: show.id || null,
    // Stable identity as well as the row id. showId is a CATALOGUE ROW id and
    // those are not permanent - see findShowForWatchEntry.
    anilistId: show.anilistId || null,
    malId: show.malId || null,
    title: getShowTitle(show) || show.title || prev.title || "",
    season: seasonNumber,
    episode: episodeNumber,
    episodeTitle: episodeTitle || prev.episodeTitle || "",
    thumb: thumb || prev.thumb || show.image || show.banner || "",
    poster: show.image || prev.poster || "",
    progress,
    lastPosition: pos,
    position: pos,
    duration: dur,
    watched: progress >= 90 || Boolean(prev.marked), // marked by hand: playing it again does not undo it
    ...(prev.marked ? { marked: true } : {}),
    lastWatchedAt: Date.now(),
    updatedAt: Date.now(),
    isAdult: isAdult || prev.isAdult || false
  };
  sanitizeWatchEntry(map[key]);
  persistWatchMap();
  _continueItems = null;
  scheduleContinueWatchingRefresh();

  // Database sync
  if (supabaseClient && state.user) {
    supabaseClient.from("watch_progress").upsert({
      user_id: state.user.id,
      anime_id: getAnimeTrackId(show),
      episode_id: key,
      episode_number: String(episodeNumber),
      anime_title: getShowTitle(show) || show.title || "",
      episode_title: episodeTitle || "",
      poster_url: thumb || show.image || "",
      progress_seconds: pos,
      duration_seconds: dur,
      updated_at: new Date().toISOString()
    }).then(({ error }) => {
      if (error) console.warn("DB progress upsert error:", error.message);
    });
  }
}

// Throttled writer wired to the web player's timeupdate (saves ~every 10s);
// force=true for pause/exit/ended so we never lose the final position.
function saveWatchProgress(video, episode, opts = {}) {
  if (!video || !Number.isFinite(video.currentTime)) return;
  // Left, or broken, before it played: second 0 would replace the saved place.
  if (!opts.completed && !video.currentTime && video._startsAt) return;
  const now = Date.now();
  if (!opts.force && now - (saveWatchProgress._last || 0) < 9500) return;
  saveWatchProgress._last = now;
  const ep = episode || state.activeEpisode?.episode || {};
  const seasonObj = state.activeEpisode?.season || {};
  const { seasonNumber } = selectedSeasonIdentity(state.activeShow || {}, {
    season: seasonObj,
    episode: ep,
    seasonIndex: state.activeEpisode?.seasonIndex
  });
  recordWatchProgress({
    show: state.activeShow,
    season: seasonNumber,
    episode: ep.episode || ep.number || 1,
    positionSec: video.currentTime,
    durationSec: video.duration,
    episodeTitle: ep.title || "",
    thumb: episodeThumb(ep, seasonObj, state.activeShow || {}),
    completed: opts.completed
  });
}

const activeRecoveryPositions = new WeakMap();

function getResumePosition(episode) {
  const recovery = activeRecoveryPositions.get(episode);
  if (recovery && recovery.show === state.activeShow) return recovery.position;
  const key = getWatchKey(state.activeShow, episode);
  const item = key ? getWatchMap()[key] : null;
  return item?.lastPosition > 8 ? item.lastPosition : 0;
}

// ── Watch-state readers (badges / stats / continue-watching) ────────────────
// Helper to identify if a continue watching entry belongs to an adult/18+ catalog title
function isEntryAdult(entry) {
  if (!entry) return false;
  if (entry.isAdult === true || entry.adult === true) return true;
  if (String(entry.animeId || "").startsWith("adult-") || 
      String(entry.showId || "").startsWith("adult-") || 
      String(entry.episodeKey || "").startsWith("adult-")) {
    return true;
  }
  const show = state.shows.find((s) => String(s.id) === String(entry.showId || entry.animeId));
  if (show && (show.isAdult || show.adult || show.adultSource || (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)))) {
    return true;
  }
  if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(entry)) {
    return true;
  }
  return false;
}

function continueTimeLeft(entry) {
  const spanish = state.appLanguage === "es";
  if (entry.nextUp) return spanish ? "Siguiente episodio" : "Next episode";
  const minutes = Math.ceil((Number(entry.duration || 0) - Number(entry.position || entry.lastPosition || 0)) / 60);
  // No duration was ever reported for this source, so there is nothing to count.
  if (!(Number(entry.duration) > 0) || minutes < 1) return spanish ? "Continuar" : "Resume";
  const text = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return spanish ? `Quedan ${text}` : `${text} left`;
}

function renderContinueCardHtml(e, lookup = null) {
  let img = e.thumb && e.thumb !== e.poster ? e.thumb : (continueBackdrop(e, lookup) || e.thumb || e.poster || "");
  let fallback = e.poster && e.poster !== img ? e.poster : "";
  if (!img || !fallback) {
    // Same staleness as the click target: match on the row id first, then the
    // stable ids, or the card renders with no artwork at all.
    const show = lookup || !img ? findShowForWatchEntry(e, lookup) : null;
    const art = show ? (show.image || show.poster || show.banner || "") : "";
    if (!img) img = art;
    else if (art !== img) fallback = art;
  }
  const spanish = state.appLanguage === "es";
  const about = typeof workKind === "function" && !isEntryAdult(e) ? findShowForWatchEntry(e, lookup) : null;
  const kind = about ? workKind(about) : "main";
  const place = kind === "main" ? `${spanish ? "T" : "S"}${e.season} E${e.episode}`
    : `${workKindWord(kind)}${kind !== "movie" && Number(e.episode) > 1 ? ` \u00b7 E${e.episode}` : ""}`;
  // "Episode 8" under "S1 E8" says the same thing twice.
  const name = /^(?:episode|episodio|ep|cap[ií]tulo)?[\s.]*\d*$/i.test(String(e.episodeTitle || "").trim()) ? "" : e.episodeTitle;
  const left = continueTimeLeft(e);
  const remove = spanish ? "Quitar de Seguir viendo" : "Remove from Continue Watching";
  return `
  <div class="show-card continue-card${e.nextUp ? " is-next-up" : ""}">
    <button class="continue-open focusable" type="button" aria-label="${escapeHtml(`${e.title}, ${place}, ${left}`)}"
            data-continue-key="${escapeHtml(e.episodeKey)}" data-show-id="${escapeHtml(String(e.showId || e.animeId))}">
      <span class="continue-thumb">
        ${img ? `<img class="continue-img" referrerpolicy="no-referrer" src="${escapeHtml(imageDeliveryUrl(img, 500, 84))}"${fallback ? ` data-fallback="${escapeHtml(imageDeliveryUrl(fallback, 500, 84))}"` : ""} alt="" loading="lazy" decoding="async" onerror="continueImageFailed(this)">` : ""}
        <span class="continue-play" aria-hidden="true"></span>
        ${e.nextUp ? "" : `<span class="continue-bar-outside"><span style="width:${Math.max(3, Number(e.progress) || 0)}%"></span></span>`}
      </span>
      <strong class="continue-card-title" title="${escapeHtml(e.title)}">${escapeHtml(typeof splitCardTitle === "function" ? splitCardTitle(e.title).name : e.title)}</strong>
      <span class="continue-card-sub"><span>${escapeHtml(name ? `${place} · ${name}` : place)}</span><em>${escapeHtml(left)}</em></span>
    </button>
    <button class="continue-remove" type="button" data-continue-remove="${escapeHtml(e.episodeKey)}" aria-label="${escapeHtml(`${remove}: ${e.title}`)}" title="${escapeHtml(remove)}"><svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
  </div>`;
}

// The frame is landscape: without a still of the episode, the show's own wide
// artwork suits it better than its poster.
function continueBackdrop(entry, lookup = null) {
  const show = findShowForWatchEntry(entry, lookup);
  return String(show?.tmdbBackdrop || show?.carouselArtwork?.url || "");
}

const _continueArtworkAsked = new Set();
function loadContinueBackdrops(entries, lookup) {
  if (typeof enrichTmdbImages !== "function") return;
  for (const entry of entries.slice(0, 10)) {
    if (entry.thumb && entry.thumb !== entry.poster) continue;
    const show = findShowForWatchEntry(entry, lookup);
    if (!show || show.tmdbBackdrop || _continueArtworkAsked.has(show.id)) continue;
    _continueArtworkAsked.add(show.id);
    Promise.resolve(enrichTmdbImages(show, { refresh: false }))
      .then(() => { if (show.tmdbBackdrop) renderContinueWatching(); })
      .catch(() => { /* the poster stays */ });
  }
}

// An episode still can vanish from its provider; the poster is still the show.
function continueImageFailed(img) {
  const fallback = img.dataset.fallback;
  delete img.dataset.fallback;
  if (fallback) img.src = fallback;
  else img.style.visibility = "hidden";
}

function getEpisodeWatchState(show, seasonNumber, episodeNumber) {
  const key = buildWatchKey(show, seasonNumber, episodeNumber);
  return key ? getWatchMap()[key] || null : null;
}

// The button says which episode it will play, and whether it goes on with it.
function syncPlayLabel(show = state.activeShow, seasons = null) {
  const button = document.querySelector("#fakePlay");
  if (!button) return;
  const season0 = show && !state.activeEpisode ? (seasons || getDetailSeasons(show))[state.activeSeasonIndex] : null;
  const selected = state.activeEpisode
    || (season0?.episodes?.length ? { season: season0, episode: season0.episodes[0], seasonIndex: state.activeSeasonIndex, episodeIndex: 0 } : null);
  const count = selected?.season?.episodes?.length || 0;
  let words = t("play");
  if (show && selected && count > 1) {
    const number = getCanonicalEpisodeNumber(selected.episode, selected.episodeIndex + 1);
    const season = Number(selected.season?.season) || Number(selected.seasonIndex) + 1;
    const seen = getEpisodeWatchState(show, season, number);
    const going = seen && !seen.watched && Number(seen.progress) > 0;
    words = `${going ? playerWords("Continue", "Continuar") : t("play")} E${number}`;
  }
  if (button.textContent !== words) button.textContent = words;
  button.setAttribute("aria-label", words);
}

function getSeasonStats(show, season, seasonNumber) {
  const episodes = season?.episodes || [];
  let watched = 0;
  episodes.forEach((ep, i) => {
    const st = getEpisodeWatchState(show, seasonNumber, ep.episode || i + 1);
    if (st?.watched) watched += 1;
  });
  const total = episodes.length;
  return {
    watched,
    remaining: Math.max(0, total - watched),
    total,
    percent: total ? Math.round((watched / total) * 100) : 0
  };
}

// ── "Ya lo vi": what was watched somewhere else ─────────────────────────────
// The season on screen, or one episode, in one press and always with a way back.
// Episodes that are not out yet are never marked.
function episodesOut(show, seasonIndex = state.activeSeasonIndex, seasons = null) {
  const season = show && (seasons || getDetailSeasons(show))[seasonIndex];
  const seasonNumber = Number(season?.season) || seasonIndex + 1;
  return (season?.episodes || []).map((episode, index) => {
    const number = getCanonicalEpisodeNumber(episode, index + 1);
    return { episode, index, season, seasonNumber, number, key: buildWatchKey(show, seasonNumber, number) };
  }).filter(({ episode }) => !isEpisodeUnavailable(episode) && !(Date.parse(episode.airDate || episode.date || "") > Date.now()));
}

function isSeasonSeen(show, out = episodesOut(show)) {
  const map = getWatchMap();
  return out.length > 0 && out.every(({ key }) => map[key]?.watched);
}

function setSeen(show, rows, seen, message) {
  const map = getWatchMap();
  const changed = rows.filter(({ key }) => Boolean(map[key]?.watched) !== seen);
  if (!changed.length) return;
  const before = changed.map(({ key }) => map[key]);
  const now = Date.now();
  const length = (Number(show.duration) || 24) * 60;
  const isAdult = Boolean(show.isAdult || show.adult || show.adultSource
    || (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)));
  changed.forEach((row, at) => {
    if (!seen) { delete map[row.key]; return; }
    const last = at === changed.length - 1;
    const duration = Number(map[row.key]?.duration) || length;
    map[row.key] = {
      episodeKey: row.key, animeId: getAnimeTrackId(show), showId: show.id || null,
      anilistId: show.anilistId || null, malId: show.malId || null,
      title: getShowTitle(show) || show.title || "", season: row.seasonNumber, episode: row.number,
      episodeTitle: row.episode.title || "", thumb: last ? episodeThumb(row.episode, row.season, show) : "",
      poster: last ? show.image || "" : "", progress: 100, position: duration,
      lastPosition: 0, // played again, it starts from the beginning
      duration, watched: true, marked: true, lastWatchedAt: now, updatedAt: now, isAdult,
      // Only the last one may offer the next episode in Continue Watching.
      ...(last ? {} : { dismissed: true })
    };
    sanitizeWatchEntry(map[row.key]);
  });
  const written = changed.map(({ key }) => map[key]);
  const refresh = () => {
    persistWatchMap();
    _continueItems = null;
    scheduleContinueWatchingRefresh();
    syncSeenOnServer(changed.map(({ key }) => key));
    if (state.activeShow === show) renderEpisodeList(show);
    syncSeenButton();
  };
  refresh();
  showToast(message, 7000, {
    label: playerWords("Undo", "Deshacer"),
    run: () => {
      changed.forEach(({ key }, at) => {
        if (map[key] !== written[at]) return; // watched since then: newer than what is being put back
        if (before[at]) map[key] = before[at];
        else delete map[key];
      });
      refresh();
    }
  });
}

// Leaves these episodes in the account as they are on this device.
function syncSeenOnServer(keys) {
  if (!supabaseClient || !state.user) return;
  const map = getWatchMap();
  const report = ({ error }) => { if (error) console.warn("Watched sync error:", error.message); };
  for (let i = 0; i < keys.length; i += 100) {
    const part = keys.slice(i, i + 100);
    const kept = part.filter((key) => map[key]);
    const gone = part.filter((key) => !map[key]);
    if (gone.length) supabaseClient.from("watch_progress").delete().eq("user_id", state.user.id).in("episode_id", gone).then(report);
    if (kept.length) supabaseClient.from("watch_progress").upsert(kept.map((key) => ({
      user_id: state.user.id, anime_id: map[key].animeId, episode_id: key, episode_number: String(map[key].episode),
      anime_title: map[key].title || "", episode_title: map[key].episodeTitle || "", poster_url: map[key].thumb || map[key].poster || "",
      progress_seconds: map[key].position || 0, duration_seconds: map[key].duration || 0,
      updated_at: new Date(map[key].updatedAt || Date.now()).toISOString()
    }))).then(report);
  }
}

function toggleSeasonSeen() {
  const show = state.activeShow;
  const rows = episodesOut(show);
  if (!rows.length) return;
  const seen = !isSeasonSeen(show);
  const what = state.activeSeasonWords || getShowTitle(show);
  setSeen(show, rows, seen, seen
    ? rows.length > 1 ? playerWords(`${what}: ${rows.length} episodes watched`, `${what}: ${rows.length} episodios vistos`) : playerWords(`${what}: watched`, `${what}: visto`)
    : playerWords(`${what}: not watched`, `${what}: sin ver`));
}

function toggleEpisodeSeen(episodeIndex) {
  const show = state.activeShow;
  const row = episodesOut(show).find(({ index }) => index === episodeIndex);
  if (!row) return;
  const seen = !getWatchMap()[row.key]?.watched;
  setSeen(show, [row], seen, seen
    ? playerWords(`Episode ${row.number} watched`, `Episodio ${row.number} visto`)
    : playerWords(`Episode ${row.number} not watched`, `Episodio ${row.number} sin ver`));
}

function syncSeenButton(seasons = null) {
  const button = document.querySelector("#seenButton");
  if (!button) return;
  const show = state.activeShow;
  const out = show ? episodesOut(show, state.activeSeasonIndex, seasons) : [];
  button.hidden = !out.length;
  if (button.hidden) return;
  const seen = isSeasonSeen(show, out);
  const season = state.activeSeasonWords;
  const label = (seen ? playerWords("Watched", "Visto") : playerWords("I've seen it", "Ya lo vi")) + (season ? ` · ${season}` : "");
  button.classList.toggle("is-active", seen);
  button.setAttribute("aria-pressed", String(seen));
  button.setAttribute("aria-label", label);
  button.dataset.tip = label;
}

// Most-recent in-progress episodes (progress 1–89%), newest first.
// progress is a ROUNDED percentage (Math.round((pos / dur) * 100) above), so
// anything under half a percent stores as 0 - that is the first ~7 seconds of a
// 24-minute episode. Gating Continue Watching on progress > 0 therefore hid every
// episode you had only just started, including the one auto-play had advanced you
// into: finish E7, get moved to E8, watch a few seconds, and the whole show left
// the rail, because E7 was watched and E8 still read as 0%. The identical test in
// clearContinueWatching() also meant those rows could never be cleared. An entry
// only exists because recordWatchProgress ran during playback, so any saved
// position counts as started.
function isResumableWatchEntry(entry) {
  if (!entry || entry.watched) return false;
  if (Number(entry.progress) >= 90) return false;
  if (Number(entry.progress) > 0) return true;
  return Number(entry.position || entry.lastPosition || 0) > 0;
}

function authoritativeWatchSeason(show = {}, savedSeason = 1) {
  if (typeof SeasonNormalization !== "undefined" && SeasonNormalization.jojoEntryScope?.(show)?.seasonNumber === 7) {
    return 7;
  }
  const requested = Number(savedSeason) || 1;
  const seasonNumbers = [...new Set((Array.isArray(show.seasons) ? show.seasons : [])
    .map((season, index) => Number(
      season?.canonicalSeasonNumber ?? season?.season ?? index + 1
    ))
    .filter((season) => Number.isInteger(season) && season > 0))];
  if (!seasonNumbers.length || seasonNumbers.includes(requested)) return requested;

  const canonical = Number(show.canonicalSeasonNumber ?? show.seasonNumber);
  if (Number.isInteger(canonical) && seasonNumbers.includes(canonical)) return canonical;
  return seasonNumbers.length === 1 ? seasonNumbers[0] : requested;
}

// Catalog corrections must also repair progress saved before the correction.
// Otherwise a fixed title such as Thunder 3 still reopens at /s3-e1 because the
// stale localStorage key wins over the now-authoritative Season 1 metadata.
function reconcileWatchMapSeasons(map) {
  if (!map || !state.shows?.length) return false;
  let changed = false;
  const entries = Object.entries(map);
  const lookup = entries.length > 20 ? buildWatchShowLookup(state.shows) : null;

  entries.forEach(([storedKey, entry]) => {
    if (!entry) return;
    const show = findShowForWatchEntry(entry, lookup);
    if (!show) return;
    const keyMatch = /:s(\d+):e(\d+(?:\.\d+)?)$/.exec(storedKey);
    const savedSeason = Number(entry.season ?? keyMatch?.[1]) || 1;
    const targetSeason = authoritativeWatchSeason(show, savedSeason);
    if (targetSeason === savedSeason) return;

    const episodeNumber = parseEpisodeNumber(entry.episode ?? keyMatch?.[2], 1);
    const targetKey = buildWatchKey(show, targetSeason, episodeNumber);
    if (!targetKey) return;

    const seasons = getDetailSeasons(show);
    const targetSeasonRow = seasons.find((season, index) => Number(
      season?.canonicalSeasonNumber ?? season?.season ?? index + 1
    ) === targetSeason);
    const targetEpisode = targetSeasonRow?.episodes?.find((episode, index) =>
      getCanonicalEpisodeNumber(episode, index + 1) === episodeNumber
    );
    const repaired = {
      ...entry,
      episodeKey: targetKey,
      animeId: getAnimeTrackId(show),
      showId: show.id || entry.showId || null,
      anilistId: show.anilistId || entry.anilistId || null,
      malId: show.malId || entry.malId || null,
      title: getShowTitle(show) || show.title || entry.title || "",
      season: targetSeason,
      episode: episodeNumber,
      episodeTitle: targetEpisode?.title || entry.episodeTitle || "",
      thumb: targetEpisode
        ? episodeThumb(targetEpisode, targetSeasonRow, show)
        : (show.image || show.poster || entry.thumb || ""),
      poster: show.image || show.poster || entry.poster || "",
      updatedAt: Date.now()
    };
    sanitizeWatchEntry(repaired);

    const existing = map[targetKey];
    if (!existing || Number(repaired.lastWatchedAt || 0) >= Number(existing.lastWatchedAt || 0)) {
      map[targetKey] = repaired;
    }
    if (storedKey !== targetKey) delete map[storedKey];
    changed = true;
  });

  return changed;
}

// An anime can be saved under an id that no longer exists: a premiere opened from the
// calendar is "premiere-207782" until the catalog has a row of its own. Its episodes
// move to that row, so the card, the marks and the saved place are one again. Only
// with the whole catalog here, and only when a single row answers to the same id.
function adoptMovedWatchEntries(map) {
  const shows = state.shows || [];
  const isFull = !["none", "bootstrap", "cache", "fallback"].includes(state.catalogTier);
  if (!isFull || !shows.length) return [];
  const entries = Object.entries(map).filter(([, entry]) => entry && !isEntryAdult(entry));
  if (!entries.length) return [];
  const rows = continueShowLookup().byRow;
  const lost = entries.filter(([, entry]) => !rows.has(String(entry.showId || "")) && !rows.has(String(entry.animeId || "")));
  if (!lost.length) return [];
  const byAni = new Map();
  const byMal = new Map();
  const note = (index, id, show) => { if (id) index.set(String(id), index.has(String(id)) ? null : show); };
  for (const show of shows) {
    note(byAni, show.anilistId, show);
    note(byMal, show.malId, show);
  }
  const moved = new Map();
  for (const [oldKey, entry] of lost) {
    const aniId = entry.anilistId || /^(?:premiere|anilist)-(\d+)$/.exec(String(entry.animeId || ""))?.[1];
    const show = byAni.get(String(aniId || "")) || (!aniId && byMal.get(String(entry.malId || ""))) || null;
    const place = /:s(\d+):e(\d+(?:\.\d+)?)$/.exec(oldKey);
    if (!show || !place) continue;
    const key = buildWatchKey(show, Number(place[1]), Number(place[2]));
    if (!key || key === oldKey) continue;
    const there = map[key];
    if (!there || Number(entry.lastWatchedAt || 0) > Number(there.lastWatchedAt || 0)) {
      map[key] = { ...entry, episodeKey: key, animeId: getAnimeTrackId(show), showId: show.id,
        anilistId: show.anilistId || null, malId: show.malId || null, title: getShowTitle(show) || show.title || entry.title || "",
        ...(there?.marked ? { marked: true, watched: true } : {}) };
    }
    delete map[oldKey];
    moved.set(oldKey, key);
  }
  for (const entry of Object.values(map)) {
    if (moved.has(entry?.jojoMergedInto)) entry.jojoMergedInto = moved.get(entry.jojoMergedInto);
  }
  return [...moved].flat();
}

// Which anime a saved episode belongs to, whatever id it was saved under.
function watchedWorkId(entry, lookup = null) {
  const show = findShowForWatchEntry(entry, lookup);
  if (show?.id) return `row:${show.id}`;
  return entry.anilistId ? `anilist:${entry.anilistId}` : String(entry.animeId || entry.showId || entry.title);
}

function getContinueWatchingList(limit = 20) {
  const map = getWatchMap();
  const moved = typeof adoptMovedWatchEntries === "function" ? adoptMovedWatchEntries(map) : [];
  const fixed = reconcileWatchMapSeasons(map);
  if (fixed || moved.length) persistWatchMap();
  if (moved.length) syncSeenOnServer([...new Set(moved)]);
  const entries = Object.values(map)
    .filter(entry => !entry?.jojoMergedInto || !map[entry.jojoMergedInto])
    .filter(isResumableWatchEntry)
    .sort((a, b) => (b.lastWatchedAt || 0) - (a.lastWatchedAt || 0))
    .slice(0, limit);
  entries.forEach(sanitizeWatchEntry);
  return entries;
}

// The row shows each anime once: where it was left, or the next episode when the
// last one was finished. render() asks for this constantly, so it is remembered
// until something is watched, or for a few seconds while the catalog settles.
let _continueItems = null;

function continueWatchingItems(limit = 20) {
  const memo = _continueItems;
  if (memo && memo.map === _watchMapCache && memo.shows === state.shows && Date.now() - memo.at < 4000) return memo.items;
  const started = getContinueWatchingList(Infinity);
  const map = getWatchMap();
  const finished = Object.values(map).filter((entry) => entry?.watched && !entry.dismissed
    && (!entry.jojoMergedInto || !map[entry.jojoMergedInto]));
  const byShow = new Map();
  const newestFirst = [...started, ...finished].sort((a, b) => (b.lastWatchedAt || 0) - (a.lastWatchedAt || 0));
  const lookup = newestFirst.length ? continueShowLookup() : null;
  for (const entry of newestFirst) {
    if (byShow.size >= limit) break;
    const id = watchedWorkId(entry, lookup);
    if (byShow.has(id)) continue;
    const item = entry.watched ? nextUpEntry(entry, map, lookup) : entry;
    if (item) byShow.set(id, item);
  }
  const items = [...byShow.values()];
  _continueItems = { map: _watchMapCache, shows: state.shows, at: Date.now(), items };
  return items;
}

// Only an episode that is out and has not been watched yet is offered.
function nextUpEntry(entry, map, lookup = null) {
  const show = findShowForWatchEntry(entry, lookup);
  if (!show) return null;
  const wanted = Number(entry.episode) + 1;
  const season = getDetailSeasons(show).find((row, index) => Number(row?.canonicalSeasonNumber ?? row?.season ?? index + 1) === Number(entry.season));
  const episode = season?.episodes?.find((row, index) => getCanonicalEpisodeNumber(row, index + 1) === wanted);
  if (!episode || isEpisodeUnavailable(episode)) return null;
  if (Date.parse(episode.airDate || episode.date || "") > Date.now()) return null;
  const episodeKey = buildWatchKey(show, Number(entry.season), wanted);
  if (map[episodeKey]?.watched) return null;
  return {
    ...entry,
    episodeKey,
    showId: show.id,
    episode: wanted,
    episodeTitle: episode.title || "",
    thumb: episodeThumb(episode, season, show),
    poster: show.image || show.poster || entry.poster || "",
    progress: 0,
    position: 0,
    lastPosition: 0,
    duration: 0,
    watched: false,
    nextUp: true
  };
}

// Takes one anime off the row. Episodes already finished stay marked as watched.
function removeFromContinue(key) {
  const item = continueWatchingItems().find((entry) => entry.episodeKey === key);
  if (!item) return;
  const map = getWatchMap();
  const lookup = continueShowLookup();
  const work = watchedWorkId(item, lookup);
  const same = Object.entries(map).filter(([, entry]) => entry && watchedWorkId(entry, lookup) === work);
  takeOffContinue(same, state.appLanguage === "es" ? "Quitado de Seguir viendo" : "Removed from Continue Watching");
}

// Takes these saved episodes off the row, with a moment to put them back.
function takeOffContinue(saved, message) {
  const map = getWatchMap();
  const started = saved.filter(([, entry]) => isResumableWatchEntry(entry));
  const finished = saved.filter(([, entry]) => entry.watched && !entry.dismissed);
  started.forEach(([entryKey]) => { delete map[entryKey]; });
  finished.forEach(([, entry]) => { entry.dismissed = true; });
  const refresh = () => {
    persistWatchMap();
    _continueItems = null;
    renderContinueWatching();
  };
  const remote = supabaseClient && state.user ? () => supabaseClient.from("watch_progress") : null;
  const report = ({ error }) => { if (error) console.warn("Continue Watching sync error:", error.message); };
  if (remote && started.length) {
    remote().delete().eq("user_id", state.user.id).in("episode_id", started.map(([entryKey]) => entryKey)).then(report);
  }
  refresh();
  const spanish = state.appLanguage === "es";
  showToast(message, 7000, {
    label: spanish ? "Deshacer" : "Undo",
    run: () => {
      // Something watched since then is newer than what is being put back.
      started.forEach(([entryKey, entry]) => { map[entryKey] ||= entry; });
      finished.forEach(([, entry]) => { delete entry.dismissed; });
      if (remote && started.length) {
        remote().upsert(started.map(([entryKey, entry]) => ({
          user_id: state.user.id,
          anime_id: entry.animeId,
          episode_id: entryKey,
          episode_number: String(entry.episode),
          anime_title: entry.title || "",
          episode_title: entry.episodeTitle || "",
          poster_url: entry.thumb || entry.poster || "",
          progress_seconds: entry.position || 0,
          duration_seconds: entry.duration || 0,
          updated_at: new Date(entry.lastWatchedAt || Date.now()).toISOString()
        }))).then(report);
      }
      refresh();
    }
  });
}

let _continueLookup = null;
function continueShowLookup() {
  if (_continueLookup?.shows !== state.shows || _continueLookup.size !== state.shows.length) {
    _continueLookup = { shows: state.shows, size: state.shows.length, lookup: buildWatchShowLookup(state.shows) };
  }
  return _continueLookup.lookup;
}

function paintContinueGrid(grid, entries, cardHtml) {
  const lookup = continueShowLookup();
  const wide = (e) => (e.thumb && e.thumb !== e.poster ? "" : continueBackdrop(e, lookup));
  const sig = `${state.appLanguage}|${entries.map((e) => `${e.episodeKey}:${e.progress}:${e.nextUp ? 1 : 0}:${wide(e)}`).join("|")}`;
  if (grid.dataset.cardsSig === sig) return;
  grid.dataset.cardsSig = sig;
  loadContinueBackdrops(entries, lookup);
  grid.innerHTML = entries.map(cardHtml).join("");
  grid.querySelectorAll("[data-continue-key]").forEach((card) => {
    card.onclick = () => resumeFromContinue(card.dataset.showId, card.dataset.continueKey);
    card.onkeydown = (event) => {
      if (event.key !== "Delete") return;
      event.preventDefault();
      removeFromContinue(card.dataset.continueKey);
      (grid.querySelector("[data-continue-key]") || document.querySelector("#latestGrid .show-card"))?.focus();
    };
  });
  grid.querySelectorAll("[data-continue-remove]").forEach((button) => {
    button.onclick = () => removeFromContinue(button.dataset.continueRemove);
  });
}

let _cwTimer = null;
function scheduleContinueWatchingRefresh() {
  if (_cwTimer) return;
  _cwTimer = setTimeout(() => { _cwTimer = null; renderContinueWatching(); }, 300);
}

function renderContinueWatching() {
  if (state.route !== "home") return;
  // From here the row's own visibility decides; drop the pre-paint placeholder.
  document.documentElement?.removeAttribute?.("data-continue");
  const isAdultModeOn = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const allEntries = continueWatchingItems(20);
  const regularEntries = isAdultModeOn ? [] : allEntries.filter(e => !isEntryAdult(e));
  const adultEntries = isAdultModeOn ? allEntries.filter(e => isEntryAdult(e)) : [];
  const cardHtml = (entry) => renderContinueCardHtml(entry, continueShowLookup());

  // Render Regular section
  const regSection = document.querySelector("#continueWatching");
  const regGrid = document.querySelector("#continueGrid");
  if (regSection && regGrid) {
    if (!regularEntries.length) {
      regSection.classList.add("is-hidden");
      regSection.setAttribute("aria-hidden", "true");
      regGrid.dataset.cardsSig = "";
      regGrid.innerHTML = "";
    } else {
      regSection.classList.remove("is-hidden");
      regSection.setAttribute("aria-hidden", "false");
      paintContinueGrid(regGrid, regularEntries, cardHtml);
    }
  }

  // Render Adult section (only if Adult Mode is enabled/confirmed)
  const adultSection = document.querySelector("#continueWatchingAdult");
  const adultGrid = document.querySelector("#continueGridAdult");
  if (adultSection && adultGrid) {
    const isAdultModeOn = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
    if (!isAdultModeOn || !adultEntries.length) {
      adultSection.classList.add("is-hidden");
      adultSection.setAttribute("aria-hidden", "true");
      adultGrid.dataset.cardsSig = "";
      adultGrid.innerHTML = "";
    } else {
      adultSection.classList.remove("is-hidden");
      adultSection.setAttribute("aria-hidden", "false");
      paintContinueGrid(adultGrid, adultEntries, cardHtml);
    }
  }
}

// A saved entry keeps the catalogue ROW id it was recorded under, and those are
// not permanent: the same anime arrives as a scraped row and as an AniList row,
// dedupeCatalogShows() merges the pair and one of the two ids stops existing, and
// franchise entries are minted at runtime with ids of their own. When the saved id
// is the one that went away, openShow() found nothing and the card did nothing at
// all when clicked - which is what "continue watching sometimes does not work"
// looks like. Fall back to the stable ids, then to the title.
function buildWatchShowLookup(shows) {
  const byRow = new Map();
  const byAni = new Map();
  const byMal = new Map();
  const byTrack = new Map();
  for (const show of shows) {
    const rowId = String(show.id ?? "");
    const aniId = show.anilistId ? String(show.anilistId) : "";
    const malId = show.malId ? String(show.malId) : "";
    if (rowId && !byRow.has(rowId)) byRow.set(rowId, show);
    if (aniId && !byAni.has(aniId)) byAni.set(aniId, show);
    if (malId && !byMal.has(malId)) byMal.set(malId, show);
    if (aniId && !byTrack.has(aniId)) byTrack.set(aniId, show);
    if (malId && !byTrack.has(malId)) byTrack.set(malId, show);
  }
  return { byRow, byAni, byMal, byTrack, byTitle: null };
}

function findShowForWatchEntry(entry, lookup = null) {
  const shows = state.shows || [];
  if (!entry || !shows.length) return null;
  const rowId = String(entry.showId || entry.animeId || "");
  if (rowId) {
    const byRow = lookup ? lookup.byRow.get(rowId) : shows.find((s) => String(s.id) === rowId);
    if (byRow) return byRow;
  }
  if (entry.anilistId) {
    const byAni = lookup
      ? lookup.byAni.get(String(entry.anilistId))
      : shows.find((s) => s.anilistId && String(s.anilistId) === String(entry.anilistId));
    if (byAni) return byAni;
  }
  if (entry.malId) {
    const byMal = lookup
      ? lookup.byMal.get(String(entry.malId))
      : shows.find((s) => s.malId && String(s.malId) === String(entry.malId));
    if (byMal) return byMal;
  }
  // animeId is whatever getAnimeTrackId produced, which for many rows IS the
  // AniList id, so it is worth trying against the stable fields too.
  if (rowId) {
    const byTrack = lookup
      ? lookup.byTrack.get(rowId)
      : shows.find((s) => String(s.anilistId || "") === rowId || String(s.malId || "") === rowId);
    if (byTrack) return byTrack;
  }
  const wanted = normalizeTitle(entry.title || "");
  if (wanted) {
    if (lookup && !lookup.byTitle) {
      lookup.byTitle = new Map();
      for (const show of shows) {
        const title = normalizeTitle(getShowTitle(show) || show.title || "");
        if (title && !lookup.byTitle.has(title)) lookup.byTitle.set(title, show);
      }
    }
    const byTitle = lookup
      ? lookup.byTitle.get(wanted)
      : shows.find((s) => normalizeTitle(getShowTitle(s) || s.title || "") === wanted);
    if (byTitle) return byTitle;
  }
  return null;
}

function resumeFromContinue(showId, key) {
  const m = /:s(\d+):e(\d+(?:\.\d+)?)$/.exec(key || "");
  const seasonNumber = m ? Number(m[1]) : 1;
  const episodeNumber = m ? Number(m[2]) : 1;
  const entry = key ? getWatchMap()[key] : null;
  const show = findShowForWatchEntry(entry || { showId });
  const targetId = show?.id || showId;
  if (!targetId) return;
  openShow(targetId, { seasonNumber, episodeNumber, playIntent: true });
}

// The same episode without the place where it was left.
function playContinueFromStart(showId, key) {
  const map = getWatchMap();
  if (map[key]) {
    map[key].lastPosition = 0;
    persistWatchMap();
  }
  resumeFromContinue(showId, key);
}

async function clearContinueWatchingList(isAdult = false) {
  const es = state.appLanguage === "es";
  const count = continueWatchingItems().filter((entry) => isEntryAdult(entry) === isAdult).length;
  // The same pictures the row shows, already loaded.
  const pictures = isAdult ? [] : [...document.querySelectorAll("#continueGrid .continue-card")]
    .map((card) => [...card.querySelectorAll("img")].findLast((image) => image.naturalWidth)?.currentSrc)
    .filter((url, index, all) => url && all.indexOf(url) === index).slice(0, 3);
  const confirmed = await askViewer({
    pictures,
    title: es ? "\u00bfVaciar Seguir viendo?" : "Clear Continue Watching?",
    text: es
      ? `${count === 1 ? "Saldr\u00e1 1 anime" : `Saldr\u00e1n ${count} animes`} de esta fila. Lo que ya terminaste seguir\u00e1 marcado como visto.`
      : `${count} anime will leave this row. What you finished stays marked as watched.`,
    yes: es ? "Vaciar fila" : "Clear row"
  });
  if (!confirmed) return;
  takeOffContinue(Object.entries(getWatchMap()).filter(([, entry]) => entry && isEntryAdult(entry) === isAdult),
    es ? "Seguir viendo est\u00e1 vac\u00edo" : "Continue Watching cleared");
}
