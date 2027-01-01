// TMDB has one wide picture per series, so every season of it opened with the same one.
// The first work keeps that picture; each later one has its own official cover, when
// TMDB has that season. A scene of an episode is never used: it is no cover.

const DAY = 864e5;
const IMG = "https://image.tmdb.org/t/p/";

export function startDates(airing) {
  const dates = new Map();
  for (const row of Object.values(airing)) {
    for (const season of row.franchiseSeasons || []) if (season.startedAt) dates.set(String(season.anilistId), season.startedAt);
  }
  return dates;
}

// The works that share a picture, without the first of each group.
export function worksWithSharedPicture(entries, dates) {
  const groups = new Map();
  for (const [id, entry] of Object.entries(entries)) {
    if (!entry.tmdbId || !entry.tmdbBackdrop || entry.tmdbBackdropFrom) continue;
    groups.set(entry.tmdbId, [...(groups.get(entry.tmdbId) || []), id]);
  }
  const later = [];
  for (const ids of groups.values()) {
    const users = new Map();
    for (const id of ids) users.set(entries[id].tmdbBackdrop, (users.get(entries[id].tmdbBackdrop) || new Set()).add(String(entries[id].anilistId)));
    const works = new Map();
    for (const id of ids) {
      const anilistId = String(entries[id].anilistId || "");
      if (!dates.has(anilistId) || entries[id].meta?.format === "MOVIE") continue;
      works.set(anilistId, [...(works.get(anilistId) || []), id]);
    }
    const ordered = [...works].sort((a, b) => dates.get(a[0]) - dates.get(b[0]));
    // A series without a date comes first when its year says so; a special never does.
    const undated = ids.filter((id) => !dates.has(String(entries[id].anilistId || "")) && /^(?:TV|ONA)$/.test(entries[id].meta?.format || ""));
    const first = Math.min(...undated.map((id) => entries[id].meta?.year || 9999)) < new Date(dates.get(ordered[0]?.[0]) || 0).getUTCFullYear();
    for (const [anilistId, same] of ordered.slice(first ? 0 : 1)) {
      // One with a picture nobody else shows needs no other.
      const alone = same.find((id) => users.get(entries[id].tmdbBackdrop).size === 1);
      if (!alone) later.push({ anilistId, ids: same, tmdbId: entries[same[0]].tmdbId, start: dates.get(anilistId) });
    }
  }
  // A season that only borrows has no TMDB series of its own, but the one it borrows from
  // may list it: the date it started has to be the date one of its seasons started.
  // Another row of the same work may have a picture already: that one is copied.
  const settled = new Set(Object.values(entries).filter((entry) => entry.tmdbBackdrop && !entry.tmdbBackdropFrom).map((entry) => String(entry.anilistId)));
  for (const [id, entry] of Object.entries(entries)) {
    if (settled.has(String(entry.anilistId))) continue;
    const tmdbId = entries[entry.tmdbBackdropFrom]?.tmdbId;
    const start = dates.get(String(entry.anilistId));
    if (!tmdbId || !start || !/^(?:TV|ONA)$/.test(entry.meta?.format || "")) continue;
    later.push({ anilistId: String(entry.anilistId), ids: [id], tmdbId, start });
  }
  return later;
}

const startedWith = (seasons, work) => seasons.find((season) => season.season_number > 0 && Math.abs(Date.parse(season.air_date) - work.start) < 21 * DAY);
export function seasonPoster(seasons, work) {
  const season = startedWith(seasons, work);
  return season?.poster_path ? `${IMG}original${season.poster_path}` : "";
}

// Every season of a TMDB series with its episodes, or null when it did not answer whole.
export async function tmdbSeasons(id, base, getJson) {
  const show = (await getJson(`${base}/api/tmdb/tv?id=${id}`))?.show;
  if (!show) return null;
  const seasons = [];
  for (const { season_number: number } of (show.seasons || []).filter((season) => season.season_number > 0)) {
    const season = (await getJson(`${base}/api/tmdb/season?id=${id}&season=${number}`))?.season;
    if (!season) return null;
    seasons.push(season);
  }
  return seasons;
}

// Fills seasonPoster. Only what was asked and answered is marked as checked.
export async function addSeasonArtwork(entries, airing, { getSeasons, concurrency = 6, limit = Infinity, now = Date.now(), recheckMs = 30 * DAY } = {}) {
  const all = worksWithSharedPicture(entries, startDates(airing));
  const waiting = new Set(all.flatMap((work) => work.ids));
  for (const [id, entry] of Object.entries(entries)) {
    delete entry.seasonBackdrop; // scenes of episodes, from before
    if (waiting.has(id) || !entry.seasonArtworkAt) continue; // it has the wide picture to itself now
    delete entry.seasonPoster; delete entry.seasonArtworkAt;
  }
  const works = all.filter((work) => {
    const entry = entries[work.ids[0]];
    return work.start < now && !entry.seasonPoster && !(now - Date.parse(entry.seasonArtworkAt || 0) < recheckMs);
  }).slice(0, limit);
  const series = new Map();
  const done = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < works.length) {
      const work = works[cursor++];
      try {
        if (!series.has(work.tmdbId)) series.set(work.tmdbId, getSeasons(work.tmdbId));
        const seasons = await series.get(work.tmdbId);
        if (!seasons) continue;
        const poster = seasonPoster(seasons, work);
        for (const id of work.ids) {
          if (poster) entries[id].seasonPoster = poster;
          entries[id].seasonArtworkAt = new Date(now).toISOString();
        }
        done.push({ ...work, poster });
      } catch { /* no answer: the next run asks again */ }
    }
  }));
  return { asked: works.length, done };
}
