// The weekly schedule.
// Part of client.js: same global scope, loaded before it, and only declarations.

// UI state for the Schedule. Its data memo lives beside the catalogue install
// lifecycle above, where every replacement can invalidate it immediately.
let _scheduleSelectedDay = null;
let _scheduleControlsWired = false;

function applyScheduleAiringFields(show, source = show) {
  if (!show || !source) return false;
  let changed = false;
  const now = Date.now();
  const oldestSlot = now - 7 * 86400000;
  const scheduleAt = [source.animeytScheduleAt, show.animeytScheduleAt].map(Number)
    .find((at) => Number.isSafeInteger(at) && at > oldestSlot && at < now + 7 * 86400000) || 0;
  if (scheduleAt && Number(show.animeytScheduleAt) !== scheduleAt) {
    show.animeytScheduleAt = scheduleAt;
    changed = true;
  }
  let nextAiringAt = [source.nextAiringAt, show.nextAiringAt].map(Number)
    .find((at) => Number.isFinite(at) && at > oldestSlot && at <= 8640000000000000) || 0;
  if (source.airingTimeSource === "AnimeYT" && Number(source.animeytAiringAt) > 0) {
    show.airingTimeSource = source.airingTimeSource;
    show.animeytAiringAt = source.animeytAiringAt;
    show.animeytAiringEpisode = source.animeytAiringEpisode;
  }
  if (typeof animeYTConfirmedAiringInstant === "function") {
    nextAiringAt = animeYTConfirmedAiringInstant(show) || nextAiringAt;
  }
  // A provider upload can arrive hours or days after broadcast. Prefer the
  // show's declared weekly slot, and use upload time only when no schedule
  // metadata exists. Exact next-airing timestamps stay authoritative because
  // they include one-off delays and reschedules.
  if (!(nextAiringAt > 0) && !scheduleAt && source.broadcastDay) {
    nextAiringAt = broadcastInstant(source.broadcastDay, source.broadcastTime, source.broadcastTimezone);
  }
  if (!(nextAiringAt > 0) && !scheduleAt && source.lastEpisodeAt) {
    const numericLast = Number(source.lastEpisodeAt);
    const lastMs = Number.isFinite(numericLast) && numericLast > 0
      ? numericLast
      : Date.parse(source.lastEpisodeAt);
    nextAiringAt = nextWeeklyAiringFrom(lastMs);
    if (nextAiringAt > 0 && show.lastEpisodeAt !== source.lastEpisodeAt) {
      show.lastEpisodeAt = source.lastEpisodeAt;
      changed = true;
    }
  }
  if (!(nextAiringAt > 0) && !scheduleAt) {
    // An expired snapshot without a known slot must not invent a weekly release.
    if (source.nextAiringAt || show.nextAiringAt || source.animeytScheduleAt || show.animeytScheduleAt) {
      if (show.nextAiringAt || show.day !== "TBA" || show.time) changed = true;
      show.nextAiringAt = null;
      show.animeytScheduleAt = 0;
      show.day = "TBA";
      show.time = "";
    }
    return changed;
  }

  if (!scheduleAt && show.animeytScheduleAt != null && show.animeytScheduleAt !== 0) {
    show.animeytScheduleAt = 0;
    changed = true;
  }
  if (nextAiringAt > 0 && Number(show.nextAiringAt || 0) !== nextAiringAt) {
    show.nextAiringAt = nextAiringAt;
    changed = true;
  }
  const airingDate = new Date(scheduleAt || nextAiringAt);
  const day = formatAiringWeekday(airingDate);
  const time = formatAiringClock(airingDate);
  if (day && show.day !== day) {
    show.day = day;
    changed = true;
  }
  if (time && show.time !== time) {
    show.time = time;
    changed = true;
  }
  return changed;
}

function scheduleLocale() {
  return state.appLanguage === "es" ? "es" : "en";
}

function scheduleDayName(index, width = "long") {
  const locale = scheduleLocale();
  const value = new Intl.DateTimeFormat(locale, { weekday: width, timeZone: "UTC" })
    .format(new Date(Date.UTC(2023, 0, 2 + index)));
  return value ? value.charAt(0).toLocaleUpperCase(locale) + value.slice(1) : "";
}

// --- What really airs this week ----------------------------------------------
// A catalog row keeps its weekly slot after the anime ends or stops for months. The
// dated episodes of the week (see loadAiringWeek in the server) decide who stays.
const SCHEDULE_DAY_MS = 86400000;
let _airingWeekIndex = { week: null, byId: new Map(), byName: new Map() };
// "Zekkai no Kuu" and "Zekkai No Ku" are the same name written by two sources.
const airingNameKey = (title) => String(title || "").toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").replace(/(.)\1+/gu, "$1");

function airingWeekIndex(now = Date.now()) {
  if (!_airingWeek || now - Number(_airingWeek.at) > SCHEDULE_DAY_MS) return null;
  if (_airingWeekIndex.week !== _airingWeek) {
    const byId = new Map();
    const byName = new Map();
    _airingWeek.media.forEach((row) => {
      byId.set(String(row.anilistId), row);
      [row.romajiTitle, row.englishTitle].map(airingNameKey).filter(Boolean).forEach((name) => byName.set(name, row));
    });
    _airingWeekIndex = { week: _airingWeek, byId, byName };
  }
  return _airingWeekIndex;
}

// The days shown: from the start of today to the end of the sixth day after it, so a
// weekday never means two dates.
function scheduleWindow(now = Date.now()) {
  const start = new Date(now).setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  return { start, end: end.getTime() };
}

// The episode of the week of one dated row, or null when none is left to show.
function airingWeekEpisode(row, now = Date.now()) {
  const { start, end } = scheduleWindow(now);
  // The answer may be an hour old: what was to come may be out by now.
  const out = row.next && row.next.at <= now ? row.next : row.last;
  const coming = row.next && row.next.at > now && row.next.at < end ? row.next : null;
  const total = Number(row.episodes) || 0;
  const isLast = (episode) => total > 0 && episode.episode >= total;
  if (out && isLast(out)) return null;
  const shown = out && out.at >= start ? out : coming;
  return shown && { ...shown, premiere: shown.episode === 1, finale: total > 1 && isLast(shown) };
}

// undefined: nothing better is known than the slot of the catalog.
function scheduleEpisodeOf(show, now = Date.now()) {
  const index = airingWeekIndex(now);
  if (!index) return undefined;
  const names = [show.title, show.romajiTitle, show.englishTitle].map(airingNameKey).filter(Boolean);
  const row = index.byId.get(String(show.anilistId || "")) || (show.anilistId ? null : names.map((name) => index.byName.get(name)).find(Boolean));
  // A dated event of the provider that serves it stands by itself.
  const provided = Number(show.animeytScheduleAt || 0) > now;
  if (row) return airingWeekEpisode(row, now) || (provided && !/FINISHED|CANCELLED/.test(row.status) ? undefined : null);
  if (provided) return undefined;
  if (show.anilistId) return null;
  // Unknown to AniList: it stays while its episodes keep arriving.
  const arrived = Date.parse(show.lastEpisodeAt || "");
  return Number.isFinite(arrived) && now - arrived > 9 * SCHEDULE_DAY_MS ? null : undefined;
}

// On arrival the week is asked for. Its answer changes who is in the list, so for a
// moment the list waits instead of showing one thing and then another.
let _scheduleOpenedAt = 0;
function scheduleIsWaiting(count) {
  if (state.route !== "schedule" || !window.releaseSkeleton || AdultMode.isEnabled()) return false;
  if (!_scheduleOpenedAt) {
    _scheduleOpenedAt = Date.now();
    setTimeout(() => { if (state.route === "schedule") renderSchedule(); }, 3100);
  }
  return Date.now() - _scheduleOpenedAt < (count ? 3000 : 8000) && !airingWeekIndex();
}

// First episodes of the week whose anime the catalog does not have yet.
function schedulePremieres(known, now = Date.now()) {
  const index = airingWeekIndex(now);
  if (!index) return [];
  const ids = new Set(known.map((show) => String(show.anilistId || "")));
  const names = new Set(known.flatMap((show) => [show.title, show.romajiTitle, show.englishTitle].map(airingNameKey)));
  return [...index.byId.values()].map((row) => {
    if (ids.has(String(row.anilistId)) || [row.romajiTitle, row.englishTitle].some((title) => title && names.has(airingNameKey(title)))) return null;
    const episode = airingWeekEpisode(row, now);
    if (!episode?.premiere) return null;
    const date = new Date(episode.at);
    return {
      id: `premiere-${row.anilistId}`, anilistId: row.anilistId, title: row.romajiTitle || row.englishTitle,
      romajiTitle: row.romajiTitle, englishTitle: row.englishTitle, genres: row.genres, image: row.poster, banner: row.banner,
      trailerId: row.trailerId, episode: 1, nextAiringAt: episode.at, day: formatAiringWeekday(date), time: formatAiringClock(date),
      toCome: true, airingEpisode: episode
    };
  }).filter(Boolean);
}

function revealSelectedScheduleDay() {
  if (!scheduleDays || scheduleDays.offsetParent === null) return;
  const selected = scheduleDays.querySelector('[aria-pressed="true"]');
  if (!selected) return;
  scheduleDays.scrollLeft = selected.offsetLeft - scheduleDays.offsetLeft
    - ((scheduleDays.clientWidth - selected.offsetWidth) / 2);
}

function scheduleAiringTimeText(show) {
  // The calendar slot may differ from the next-episode metadata clock.
  const at = Number(show.animeytScheduleAt || 0);
  return Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000
    ? formatAiringClock(new Date(at)) : showAiringTimeText(show);
}

function getSchedulePosterCandidates(show) {
  // Different source sizes can resolve to one CDN file. Keep each delivered
  // URL once, and skip failures remembered by the existing image resolver.
  return [...new Set(getCardPosterCandidates(show).map((url) => imageDeliveryUrl(url, 480, 85)))]
    .filter((url) => url && (typeof ImageResolver === "undefined" || !ImageResolver.isImageFailed(url)));
}

// "Jan 4" on a premiere, "Final episode" on the last one.
function scheduleCardNote(show) {
  const episode = show.airingEpisode;
  if (episode?.premiere) {
    const date = new Intl.DateTimeFormat(scheduleLocale(), { month: "short", day: "numeric" }).format(new Date(episode.at));
    return { text: `${t("schedulePremiere")} \u00b7 ${date}`, tone: "is-soon" };
  }
  return episode?.finale ? { text: t("scheduleFinale"), tone: "is-upcoming" } : { text: t("scheduleAiring"), tone: "is-available" };
}

// The episode that airs, when it follows the last one of the catalog: otherwise the
// two count differently and the card keeps the number the anime page shows.
function scheduleEpisodeLabel(show) {
  const episode = show.airingEpisode;
  if (show.toCome) return `${t("episodeShort")} 1`;
  return episode && episode.at > Date.now() && episode.episode === Number(show.episode) + 1 && /^EP \d+$/.test(cardEpisodeLabel(show))
    ? `${t("episodeShort")} ${episode.episode}` : cardEpisodeLabel(show);
}

function scheduleCardTemplate(show, index) {
  const target = getCardTarget(show);
  const title = getShowTitle(show);
  const deliveredCandidates = getSchedulePosterCandidates(show);
  // The schedule is also pre-rendered while Home is on screen. Eager, high-priority
  // posters there cost ~1 MB that competed with the visible hero. Lazy images
  // inside the hidden route are not fetched until the route is shown.
  const onScreen = state.route === "schedule";
  const fallbackData = deliveredCandidates.length > 1
    ? ` data-image-fallbacks="${escapeHtml(encodeURIComponent(JSON.stringify(deliveredCandidates)))}" data-image-fallback-index="0"`
    : "";
  const poster = deliveredCandidates[0]
    ? `<img referrerpolicy="no-referrer" class="schedule-thumb-img release-poster-img" src="${escapeHtml(deliveredCandidates[0])}" alt="" width="259" height="370" loading="${onScreen && index < 12 ? "eager" : "lazy"}" fetchpriority="${onScreen && index < 6 ? "high" : "auto"}" decoding="async"${fallbackData}>`
    : "";
  const time = scheduleAiringTimeText(show);
  const note = scheduleCardNote(show);
  // A premiere has no page yet: it plays its trailer, if there is one.
  const tag = !show.toCome ? "a" : show.trailerId ? "button" : "article";
  const action = !show.toCome
    ? `href="${escapeHtml(animePathForShow(show))}" data-open-show="${escapeHtml(show.id)}" data-open-season="${target.seasonNumber}" data-open-episode="${target.episodeNumber}" aria-label="Open ${escapeHtml(title)}"`
    : show.trailerId ? `type="button" data-trailer="${escapeHtml(show.trailerId)}" data-trailer-url="${escapeHtml(trailerWatchUrl({ id: show.trailerId, site: "youtube" }))}" aria-label="${escapeHtml(`${t("trailer")}: ${title}`)}"` : "";
  return `
    <${tag} class="release-card schedule-card${tag === "article" ? "" : " focusable"}" ${action}>
      <div class="release-poster schedule-poster" data-artwork-title="${escapeHtml(title)}">
        ${poster}
        <span class="release-episode" data-kind="${typeof cardKind === "function" ? cardKind(show) : "main"}">${escapeHtml(scheduleEpisodeLabel(show))}</span>
        ${show.toCome ? (show.trailerId ? '<span class="trailer-card-play" aria-hidden="true"></span>' : "") : '<span class="release-open"><span class="release-icon release-icon-arrow-up-right" aria-hidden="true"></span></span>'}
      </div>
      <div class="release-card-copy">
        <div class="release-card-meta">
          <time>${time ? escapeHtml(time) : escapeHtml(t("scheduleTimeTba"))}</time>
          <span class="release-status ${note.tone}">${escapeHtml(note.text)}</span>
        </div>
        <h3 title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
      </div>
    </${tag}>`;
}

function renderSchedule() {
  if (!scheduleList) return;
  // Fixed Mon → Sun order
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  // Only shows with a confirmed weekly broadcast day AND an active airing status.
  // Exclude anything AniList/Jikan marks as FINISHED or CANCELLED — these are
  // completed series that still have a stored broadcast day (e.g. Naruto, HxH).
  // This filter+sort+dedupe walks the entire catalog (normalizeTitle per show)
  // and used to re-run on EVERY render() - and render() fires many times a
  // second during catalog enrichment, which is what made the Schedule route
  // feel laggy. Reuse the last result for a short window instead.
  const _schedKey = state.shows.length + ":" + ((typeof AdultMode !== "undefined" && AdultMode.isEnabled()) ? 1 : 0) + ":" + _scheduleDataRevision + ":" + (state.av1LatestAt || 0);
  const _schedNow = Date.now();
  const _schedFresh = Boolean(_scheduleMemo.value) && _scheduleMemo.key === _schedKey && (_schedNow - _scheduleMemo.at) < 500;
  const airingShows = _schedFresh ? _scheduleMemo.value : (() => {
    const seen = new Map();
    // Newly posted, source-backed titles already in the latest feed need not
    // wait for tomorrow's complete catalog snapshot to enter this calendar.
    [...catalogShows(), ...buildAnimeAv1ReleaseCards(HOME_CARD_LIMIT, { applyUiFilters: false })]
      .filter((show) => {
        // The catalog already carries either a provider publish instant or a
        // Jikan broadcast slot for current shows. Derive the viewer-local day
        // synchronously so the route does not flash an empty week while the
        // compact AniList airing request is still in flight.
        applyScheduleAiringFields(show);
        if (!show.day || show.day === "TBA" || show.day === "Local") return false;
        const status = (show.status || "").toUpperCase();
        // Exclude shows that have definitively ended
        if (status === "FINISHED" || status === "CANCELLED") return false;
        if (status.includes("FINISH")) return false; // catches "Finished Airing" from MAL
        const episode = typeof scheduleEpisodeOf === "function" ? scheduleEpisodeOf(show) : undefined;
        if (episode === null) return false;
        show.airingEpisode = episode;
        if (episode && !(Number(show.animeytScheduleAt) > 0)) {
          const date = new Date(episode.at);
          show.day = formatAiringWeekday(date);
          show.time = formatAiringClock(date);
        }
        return true;
      })
      .sort((a, b) => {
        const hasEp = (s) => s.episode && s.episode !== "?" ? 1 : 0;
        return hasEp(b) - hasEp(a);
      })
      .forEach((show) => {
        const slug = animeAv1CatalogSlugForShow(show);
        const key = slug ? `animeav1:${slug}` : normalizeTitle(show.title);
        if (!seen.has(key)) {
          seen.set(key, show);
        } else {
          const existing = seen.get(key);
          // Resolve whichever entry has a better image/time — spread carefully so
          // we never clobber an existing non-empty value with an empty one.
          const existingImg = existing.image || existing.images?.poster || existing.images?.cover || existing.cover || existing.poster || "";
          const showImg = show.image || show.images?.poster || show.images?.cover || show.cover || show.poster || "";
          const betterTime = show.time && show.time !== "TBA" && (!existing.time || existing.time === "TBA");
          const betterSchedule = Number(show.animeytScheduleAt) > Number(existing.animeytScheduleAt || 0);
          const betterImg = showImg && !existingImg;
          if (betterSchedule) {
            existing.animeytScheduleAt = show.animeytScheduleAt;
            existing.day = show.day;
            existing.time = show.time;
          }
          if (betterTime || betterImg) {
            seen.set(key, {
              ...existing,
              ...show,
              id: existing.id,
              // Always keep whichever image is non-empty
              image: existingImg || showImg,
              day: betterTime ? show.day : existing.day,
              time: betterTime ? show.time : (existing.time || show.time)
            });
          } else if (existingImg && !existing.image) {
            // The existing entry has the image in a non-.image field; normalise it.
            seen.set(key, { ...existing, image: existingImg });
          }
        }
      });
    const airing = [...seen.values()];
    const adult = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
    return adult || typeof schedulePremieres !== "function" ? airing : [...airing, ...schedulePremieres(airing)];
  })();
  if (!_schedFresh) _scheduleMemo = { key: _schedKey, at: _schedNow, value: airingShows };

  // Highlight the current weekday. getDay() is 0=Sun..6=Sat; our columns run
  // Mon..Sun, so shift by 6 to line up.
  const todayIdx = (new Date().getDay() + 6) % 7;
  const previousToday = Number(scheduleList.dataset.todayIndex);
  if (scheduleList.dataset.todayIndex !== undefined && previousToday !== todayIdx
    && _scheduleSelectedDay === previousToday) _scheduleSelectedDay = todayIdx;
  scheduleList.dataset.todayIndex = String(todayIdx);
  if (!Number.isInteger(_scheduleSelectedDay) || _scheduleSelectedDay < -1 || _scheduleSelectedDay > 6) {
    _scheduleSelectedDay = todayIdx;
  }

  const showsByDay = days.map(() => []);
  airingShows.forEach((show) => {
    const weekday = weekdayIndexFromName(show.day);
    if (weekday === undefined) return;
    showsByDay[(weekday + 6) % 7].push(show);
  });
  // Through the day, by the clock of the viewer.
  const clock = (show) => {
    const at = Number(show.animeytScheduleAt) || Number(show.airingEpisode?.at) || Number(show.nextAiringAt) || 0;
    const date = new Date(at);
    return at ? date.getHours() * 60 + date.getMinutes() : 1440;
  };
  showsByDay.forEach((shows) => shows.sort((a, b) => clock(a) - clock(b)));
  const totalShows = showsByDay.reduce((count, shows) => count + shows.length, 0);

  if (!_scheduleControlsWired && scheduleDays) {
    _scheduleControlsWired = true;
    scheduleDays.addEventListener("click", (event) => {
      const button = event.target.closest("[data-schedule-day]");
      if (!button) return;
      const nextDay = Number(button.dataset.scheduleDay);
      if (!Number.isInteger(nextDay) || nextDay < -1 || nextDay > 6 || nextDay === _scheduleSelectedDay) return;
      _scheduleSelectedDay = nextDay;
      renderSchedule();
      refreshFocusables();
    });
  }

  // Skip the rebuild when nothing changed. render() fires repeatedly during the
  // post-navigation metadata-enrichment burst; without this guard every one of
  // those renders tore down and recreated all ~84 schedule <img> elements
  // (re-decoding artwork each time) — a major cause of the Schedule freeze.
  const waiting = typeof scheduleIsWaiting === "function" && scheduleIsWaiting(totalShows);
  const scheduleSig = JSON.stringify([
    waiting,
    todayIdx,
    _scheduleSelectedDay,
    state.appLanguage,
    state.uiPreferences.titleLanguage,
    airingShows.map((show) => [
      show.id,
      show.day,
      scheduleAiringTimeText(show),
      scheduleEpisodeLabel(show),
      show.airingEpisode?.premiere, show.airingEpisode?.finale,
      getShowTitle(show),
      getSchedulePosterCandidates(show)
    ])
  ]);
  if (scheduleList.dataset.schedSig === scheduleSig) return;
  scheduleList.dataset.schedSig = scheduleSig;

  if (scheduleKicker) scheduleKicker.textContent = t("scheduleCalendar");
  if (scheduleDays) {
    const options = [
      { index: -1, label: t("scheduleAllDays"), title: t("scheduleAllDays"), count: totalShows },
      ...days.map((_, index) => ({
        index,
        label: scheduleDayName(index, "short"),
        title: scheduleDayName(index),
        count: showsByDay[index].length
      }))
    ];
    scheduleDays.setAttribute("aria-label", t("scheduleCalendar"));
    scheduleDays.innerHTML = options.map((option) => {
      const isToday = option.index === todayIdx;
      const title = `${option.title}${isToday ? ` - ${t("scheduleToday")}` : ""}`;
      return `<button type="button" class="focusable${isToday ? " is-today" : ""}" data-schedule-day="${option.index}" aria-pressed="${option.index === _scheduleSelectedDay}"${isToday ? ' aria-current="date"' : ""} title="${escapeHtml(title)}">${escapeHtml(option.label)}<span>${option.count || ""}</span></button>`;
    }).join("");
    requestAnimationFrame(revealSelectedScheduleDay);
  }

  const visibleDays = _scheduleSelectedDay === -1
    ? days.map((_, index) => index).filter((index) => showsByDay[index].length)
    : [_scheduleSelectedDay];
  const visibleCount = visibleDays.reduce((count, index) => count + showsByDay[index].length, 0);
  const selectedLabel = _scheduleSelectedDay === -1
    ? t("scheduleAllDays")
    : scheduleDayName(_scheduleSelectedDay);
  if (scheduleCount) {
    scheduleCount.textContent = `${visibleCount} ${t(visibleCount === 1 ? "scheduleEpisode" : "scheduleEpisodes")} · ${selectedLabel}${_scheduleSelectedDay === todayIdx ? ` · ${t("scheduleToday")}` : ""}`;
  }
  if (scheduleTimeZone) {
    let zone = "";
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, " "); } catch { /* timezone label is optional */ }
    scheduleTimeZone.textContent = [t("scheduleLocalTime"), zone].filter(Boolean).join(" · ");
  }

  if (waiting) {
    scheduleList.innerHTML = window.releaseSkeleton();
    return;
  }
  if (!visibleCount) {
    scheduleList.innerHTML = `<div class="releases-empty schedule-empty-state"><span class="release-icon release-icon-calendar-days" aria-hidden="true"></span><p>${escapeHtml(t("scheduleNoEpisodes"))}</p></div>`;
    return;
  }

  let cardIndex = 0;
  scheduleList.innerHTML = visibleDays.map((dayIndex) => {
    const shows = showsByDay[dayIndex];
    const todayLabel = dayIndex === todayIdx ? ` · ${t("scheduleToday")}` : "";
    return `
      <section class="release-month-group schedule-day-group"${dayIndex === todayIdx ? ' aria-current="date"' : ""}>
        <div class="release-month-heading">
          <h2>${escapeHtml(scheduleDayName(dayIndex))}</h2>
          <span>${shows.length} ${escapeHtml(t(shows.length === 1 ? "scheduleEpisode" : "scheduleEpisodes"))}${escapeHtml(todayLabel)}</span>
        </div>
        <div class="release-grid">
          ${shows.map((show) => {
            try { return scheduleCardTemplate(show, cardIndex++); }
            catch { return ""; }
          }).join("")}
        </div>
      </section>`;
  }).join("");
  syncCompletedArtwork(scheduleList);
}
