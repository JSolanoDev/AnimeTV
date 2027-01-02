// The seasons of an anime and the episodes each one has.
// Part of client.js: same global scope, loaded before it, and only declarations.

/**
 * After AniList franchise hydration, make sure every franchise entry
 * (movie, OVA, related TV seasons) has a minimal show object in state.shows.
 * This allows openShow() to find them when the user clicks a season card.
 */
const materializedFranchiseCache = new WeakMap();

function ensureFranchiseShowsInCatalog(show) {
  const cached = materializedFranchiseCache.get(show);
  if (cached?.catalog === state.shows &&
      cached.franchise === show.anilistFranchise &&
      cached.localChain === show.franchiseSeasons &&
      cached.anilistId === show.anilistId && cached.malId === show.malId) return;
  const franchise = show.anilistFranchise;
  const baked = bakedChainFor(show);
  const bakedGroups = baked?.chain?.length && typeof SeasonNormalization !== "undefined"
    ? SeasonNormalization.normalizeFranchise(baked.chain.map((entry) => ({ ...entry, mainline: true }))).groups
    : [];
  if (!franchise && !bakedGroups.length) return;

  const liveGroups = Array.isArray(franchise?.groups) ? franchise.groups : [];
  // Use the same completeness rule as getFranchiseSeasonList(). A shallow
  // Jikan fallback can report two mislabeled groups while the baked AniList
  // relation chain contains all five real entries. Letting that shallow graph
  // stamp identity while the picker used the baked graph produced a Season 3
  // button whose watch URL still said Season 3 Part 1.
  const groups = typeof SeasonNormalization !== "undefined" && SeasonNormalization.joinAccounts
    ? SeasonNormalization.joinAccounts(liveGroups, bakedGroups)
    : liveGroups.length > bakedGroups.length ? liveGroups : (bakedGroups.length ? bakedGroups : liveGroups);
  const groupOffsets = new Map();
  const baseTitles = new Map();
  const groupedEntries = groups.flatMap((group, groupIndex) => {
    const items = Array.isArray(group?.items) ? group.items : [];
    const seasonNumber = Number(group.seasonNumber) || groupIndex + 1;
    const offset = groupOffsets.get(seasonNumber) || 0;
    const groupEpisodeCount = Number(group.episodeCount) || items.reduce((sum, item) => sum + (Number(item.episodes || item.episodeCount) || 0), 0);
    groupOffsets.set(seasonNumber, offset + groupEpisodeCount);
    if (!baseTitles.has(seasonNumber) && items[0]?.title) baseTitles.set(seasonNumber, items[0].title);
    return items.map((entry) => ({
      ...entry,
      canonicalSeasonNumber: seasonNumber,
      canonicalSeasonPart: group.partNumber || null,
      providerEpisodeOffset: offset,
      providerBaseTitle: baseTitles.get(seasonNumber) || entry.title || "",
      franchiseEpisodeCount: Number(entry.episodes || entry.episodeCount) || groupEpisodeCount || null,
      normalizedSeasonTitle: group.title || `Season ${seasonNumber}`
    }));
  });
  const allEntries = groupedEntries.length
    ? groupedEntries
    : [
        ...(Array.isArray(franchise?.tvSeasons) ? franchise.tvSeasons : []),
        ...(Array.isArray(franchise?.movies) ? franchise.movies : []),
        ...(Array.isArray(franchise?.ovas) ? franchise.ovas : []),
        ...(Array.isArray(franchise?.onas) ? franchise.onas : []),
        ...(Array.isArray(franchise?.specials) ? franchise.specials : []),
        ...(Array.isArray(franchise?.recaps) ? franchise.recaps : [])
      ];

  const carrierEntry = groupedEntries.find((entry) => {
    const rawAniListId = String(entry?.anilistId || "");
    const surrogateMalId = (rawAniListId.match(/^mal-(\d+)$/i) || [])[1] || "";
    return Boolean(
      (show.anilistId && /^\d+$/.test(rawAniListId) && String(show.anilistId) === rawAniListId)
      || (show.malId && String(show.malId) === String(entry?.malId || surrogateMalId || ""))
    );
  });
  const franchiseTmdbCarrierSeason = Number(
    carrierEntry?.canonicalSeasonNumber || show.canonicalSeasonNumber || 0
  ) || null;

  // The first row of the catalogue with each id, found in one pass for all the entries.
  const firstRow = { id: new Map(), ani: new Map(), mal: new Map() };
  const wantRow = (kind, value) => value && firstRow[kind].set(value, Infinity);
  for (const entry of allEntries) {
    const ani = Number(entry.anilistId) || 0;
    const mal = Number(entry.malId || (String(entry.anilistId || "").match(/^mal-(\d+)$/i) || [])[1]) || 0;
    wantRow("ani", ani);
    wantRow("ani", Number(entry.extraAnilistId) || 0);
    wantRow("mal", mal);
    wantRow("id", ani ? `anilist-${ani}` : mal && `jikan-${mal}`);
  }
  const rowFor = (kind, value) => firstRow[kind].get(value) ?? Infinity;
  state.shows.forEach((row, index) => {
    if (firstRow.id.get(row.id) === Infinity) firstRow.id.set(row.id, index);
    const ani = Number(row.anilistId);
    if (ani && firstRow.ani.get(ani) === Infinity) firstRow.ani.set(ani, index);
    const mal = Number(row.malId);
    if (mal && firstRow.mal.get(mal) === Infinity) firstRow.mal.set(mal, index);
  });

  const added = [];
  const seenEntries = new Set();
  for (const entry of allEntries) {
    const rawAniListId = String(entry.anilistId || "");
    const surrogateMalId = (rawAniListId.match(/^mal-(\d+)$/i) || [])[1] || "";
    const aniId = /^\d+$/.test(rawAniListId) ? rawAniListId : "";
    const malId = String(entry.malId || surrogateMalId || "");
    const extraId = String(entry.extraAnilistId || "");
    const identity = franchiseEntryKey(entry);
    if (!identity || seenEntries.has(identity)) continue;
    seenEntries.add(identity);

    const syntheticId = aniId ? `anilist-${aniId}` : `jikan-${malId}`;
    // Worked out once here, not once per title of the catalogue.
    const anyEntry = typeof SeasonNormalization === "undefined" || !SeasonNormalization.jojoEntryScope?.(entry);
    const existing = anyEntry
      ? state.shows[Math.min(rowFor("id", syntheticId), rowFor("ani", Number(aniId)), rowFor("mal", Number(malId)), rowFor("ani", Number(extraId)))]
      : state.shows.find(s => franchiseEntryMatches(entry, s) && (
        s.id === syntheticId ||
        (aniId && s.anilistId && String(s.anilistId) === aniId) ||
        (malId && s.malId && String(s.malId) === malId) ||
        (extraId && s.anilistId && String(s.anilistId) === extraId))
      );
    const isOpenEntry = Boolean(
      (anyEntry || franchiseEntryMatches(entry, show)) && (
      (aniId && show.anilistId && String(show.anilistId) === aniId) ||
      (malId && show.malId && String(show.malId) === malId) ||
      (extraId && show.anilistId && String(show.anilistId) === extraId))
    );
    // state.shows can contain two representations of the same anime while the
    // full catalog replaces the bootstrap catalog. `find()` returns only the
    // first one, but the detail overlay may own the other. Stamp both so the
    // click handlers built from the live object cannot keep provider-local S1
    // placeholders while the selector (built from the catalog twin) says S2.
    const identityTargets = [...new Set([existing, isOpenEntry ? show : null].filter(Boolean))];
    if (identityTargets.length) {
      for (const target of identityTargets) {
        const syntheticTarget = isSyntheticFranchiseRow(target);
        target.isFranchiseEntry = true;
        // A relation-backed stub must keep the identity of that exact relation.
        // It may have been materialized from a sibling row before the complete
        // chain arrived, so authoritative relation data also replaces stale fields.
        if (syntheticTarget) {
          target.anilistId = aniId ? Number(aniId) : null;
          target.malId = entry.malId || null;
          target.tmdbId = typeof SeasonNormalization !== "undefined" && SeasonNormalization.jojoEntryScope?.(entry)
            ? 45790 : (entry.tmdbId || null);
          target.tmdbFranchiseFallback = Boolean(entry.tmdbFranchiseFallback);
          target.tmdbFranchiseCarrierSeason = entry.tmdbFranchiseCarrierSeason || franchiseTmdbCarrierSeason;
        }
        target.canonicalSeasonNumber = entry.canonicalSeasonNumber || target.canonicalSeasonNumber || null;
        // `null` is meaningful here: the relation normalizer is explicitly
        // saying this season is not a split cour. Nullish fallback preserved a
        // provider-local `part: 1`, so Season 3 routes became `s3-part-1` even
        // while the selector correctly displayed plain "Season 3".
        target.canonicalSeasonPart = Object.prototype.hasOwnProperty.call(entry, "canonicalSeasonPart")
          ? entry.canonicalSeasonPart
          : (target.canonicalSeasonPart ?? null);
        // A real source row owns its own local numbering. Only relation-only
        // stubs borrow the base cour's combined provider slug and need an offset.
        target.providerEpisodeOffset = syntheticTarget
          ? (Number(entry.providerEpisodeOffset) || 0)
          : 0;
        target.providerBaseTitle = syntheticTarget
          ? (entry.providerBaseTitle || target.providerBaseTitle || "")
          : (target.title || entry.title || "");
        target.franchiseEpisodeCount = entry.franchiseEpisodeCount || target.franchiseEpisodeCount || null;
        target.normalizedSeasonTitle = entry.normalizedSeasonTitle || target.normalizedSeasonTitle || "";
        if (baked?.chain?.length && !target.franchiseSeasons) target.franchiseSeasons = baked.chain;
        if (entry.image && (syntheticTarget || !target.image)) target.image = entry.image;
        if (entry.image && (syntheticTarget || !target.coverImageLarge)) target.coverImageLarge = entry.image;
        if (entry.banner && (syntheticTarget || !target.banner)) target.banner = entry.banner;
        if (entry.banner && (syntheticTarget || !target.highQualityBackground)) target.highQualityBackground = entry.banner;
        if (entry.description && (syntheticTarget || !target.description || target.description.length < 60)) {
          target.description = cleanDescription(entry.description, Infinity);
        }
        if (entry.genres?.length && (syntheticTarget || !target.genres?.length)) target.genres = entry.genres;
        if (syntheticTarget && entry.title) target.title = entry.title;
        if (syntheticTarget && entry.romajiTitle) target.romajiTitle = entry.romajiTitle;
        if (syntheticTarget && entry.englishTitle) target.englishTitle = entry.englishTitle;
        if (syntheticTarget && entry.format) target.format = entry.format;
        if (syntheticTarget && entry.status) target.status = entry.status;
        if (syntheticTarget && entry.seasonYear) target.year = entry.seasonYear;
        if (syntheticTarget && entry.score != null) target.score = entry.score;
      }
      continue;
    }

    const epCount = getSeasonEpisodeLimit(entry);
    added.push({
      id:           syntheticId,
      anilistId:    aniId ? Number(aniId) : null,
      malId:        entry.malId || null,
      tmdbId:       entry.tmdbId || null,
      tmdbFranchiseFallback: Boolean(entry.tmdbFranchiseFallback),
      tmdbFranchiseCarrierSeason: entry.tmdbFranchiseCarrierSeason || franchiseTmdbCarrierSeason,
      title:        entry.title || syntheticId,
      romajiTitle:  entry.romajiTitle || "",
      nativeTitle:  entry.nativeTitle || "",
      episode:      epCount || "?",
      totalEpisodes: entry.episodes || null,
      latestAiredEp: entry.latestAiredEp || null,
      nextAiringEp: entry.nextAiringEp || null,
      nextAiringEpisodeNumber: entry.nextAiringEp || null,
      genre:        entry.genres?.[0] || "anime",
      genres:       entry.genres?.length ? entry.genres : [],
      format:       entry.format || "",
      status:       entry.status || "",
      year:         entry.seasonYear || "",
      source:       aniId ? "AniList" : "Jikan",
      isFranchiseEntry: true,
      canonicalSeasonNumber: entry.canonicalSeasonNumber || null,
      canonicalSeasonPart: entry.canonicalSeasonPart || null,
      providerEpisodeOffset: Number(entry.providerEpisodeOffset) || 0,
      providerBaseTitle: entry.providerBaseTitle || "",
      franchiseEpisodeCount: entry.franchiseEpisodeCount || null,
      normalizedSeasonTitle: entry.normalizedSeasonTitle || "",
      franchiseSeasons: baked?.chain?.length ? baked.chain : null,
      image:        entry.image || "",
      coverImageLarge: entry.image || "",
      banner:       entry.banner || "",
      highQualityBackground: entry.banner || "",
      description:  entry.description || "",
      videoUrl:     "",
      seasons:      [],
      episodes:     [],
      colors:       show.colors || ["#40dfc2", "#251d47"],
      day:          "TBA",
      time:         "",
      score:        entry.score || null,
    });
  }

  if (added.length > 0) {
    state.shows = [...state.shows, ...added];
    rememberFranchiseRoutes(added);
  }
  materializedFranchiseCache.set(show, {
    catalog: state.shows,
    franchise: show.anilistFranchise,
    localChain: show.franchiseSeasons,
    anilistId: show.anilistId,
    malId: show.malId
  });
}

// How many episodes this season is known to have. getSeasonEpisodeLimit already
// answers exactly that - last aired for an airing show, planned total for a
// finished one - and returns null when nothing is known, which is the case
// where no floor should be applied at all.
function seasonAiredFloor(show, season) {
  try {
    const limit = getSeasonEpisodeLimit(show, season || {});
    return Number.isFinite(limit) && limit > 0 ? limit : 0;
  } catch { return 0; }
}

function detailFallbackSeasonNumber(show, parsed = {}) {
  const canonical = Number(show?.canonicalSeasonNumber || show?.seasonNumber);
  if (Number.isInteger(canonical) && canonical > 0) return canonical;

  const title = String(show?.title || show?.romajiTitle || "");
  const hasExplicitSeasonMarker = /(?:\bseason\s*(?:\d+|iv|iii|ii|v|vi|vii|viii|ix|x)\b|\b\d+(?:st|nd|rd|th)\s+season\b|\b(?:second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+season\b|\bs\d+\b|第\s*\d+\s*期|\d+\s*期)/i.test(title);
  if (hasExplicitSeasonMarker) return extractSeasonNumber(title, 1);

  const hasRelationEvidence = Boolean(
    show?.isFranchiseEntry
    || (Array.isArray(show?.franchiseSeasons) && show.franchiseSeasons.length > 1)
    || (Array.isArray(show?.anilistFranchise?.groups) && show.anilistFranchise.groups.length > 1)
  );
  const parsedSeason = Number(parsed?.seasonNumber);
  if (hasRelationEvidence && Number.isInteger(parsedSeason) && parsedSeason > 0) return parsedSeason;

  // A bare suffix can be part of the real name (Thunder 3, 86, etc.). Without
  // explicit wording or a relation-backed identity it describes Season 1.
  return 1;
}

const jojoDetailProviderCache = new WeakMap();

function getDetailSeasons(show) {
  const scope = typeof SeasonNormalization !== "undefined" ? SeasonNormalization.jojoEntryScope?.(show) : null;
  if (!scope) return getProviderDetailSeasons(show);
  let provider = show;
  let continuation = null;
  if ([6, 7].includes(scope.seasonNumber)) {
    let cached = jojoDetailProviderCache.get(show);
    if (cached?.catalog !== state.shows) {
      const anchorId = scope.seasonNumber === 6 ? "131942" : "190327";
      const anchorMal = scope.seasonNumber === 6 ? 48661 : 61469;
      const anchor = state.shows.find(row => (String(row.anilistId) === anchorId || Number(row.malId) === anchorMal)
        && SeasonNormalization.jojoEntryScope(row)?.partNumber === 1);
      const stageTwo = scope.seasonNumber === 7 ? state.shows.find(row => {
        const rowScope = SeasonNormalization.jojoEntryScope(row);
        return rowScope?.seasonNumber === 7 && rowScope.partNumber === 2 && !isSyntheticFranchiseRow(row);
      }) : null;
      cached = { catalog: state.shows, anchor, continuation: stageTwo };
      jojoDetailProviderCache.set(show, cached);
    }
    const map = new Map([[scope.seasonNumber === 6 ? "131942" : "190327", cached.anchor]]);
    provider = scope.seasonNumber === 7 ? (cached.anchor || show) : (jojoEpisodeProvider(show, show, map) || show);
    continuation = cached.continuation;
  }
  if (scope.seasonNumber === 7) {
    const byNumber = new Map();
    // The provider's observed sequence is authoritative. Never expand it to the
    // planned 12 episodes or fill holes while combining the display batches.
    const rows = [...new Set([provider, continuation, show].filter(Boolean))];
    for (const row of rows) {
      if (isSyntheticFranchiseRow(row)) continue;
      const rowScope = SeasonNormalization.jojoEntryScope(row);
      for (const episode of getProviderDetailSeasons(row).flatMap(season => season.episodes || [])) {
        const local = getCanonicalEpisodeNumber(episode);
        const absolute = local + rowScope.offset;
        if (!(absolute >= 1 && absolute <= 10000) || byNumber.has(absolute)) continue;
        byNumber.set(absolute, { ...episode, canonicalSeason: 7,
          canonicalEpisode: absolute, displayEpisodeNumber: absolute, episode: absolute });
      }
    }
    return [{ season: 7, canonicalSeasonNumber: 7, part: null, canonicalSeasonPart: null,
      title: "Season 6: Steel Ball Run", sourceTitle: "JoJo no Kimyou na Bouken: Steel Ball Run", jojoCombined: true,
      anilistId: provider.anilistId, malId: provider.malId,
      episodes: [...byNumber.values()].sort((a, b) => a.episode - b.episode) }];
  }
  const seasons = getProviderDetailSeasons(provider);
  const episodes = SeasonNormalization.scopeJojoEpisodes(seasons.flatMap(season => season.episodes || []), show, provider);
  return [{ ...seasons[0], season: scope.seasonNumber, canonicalSeasonNumber: scope.seasonNumber,
    part: scope.partNumber, canonicalSeasonPart: scope.partNumber, title: scope.title,
    anilistId: show.anilistId, malId: show.malId, sourceTitle: show.title, episodes }];
}

function getProviderDetailSeasons(show) {
  if (!show) return [];

  // If we already have a list of episodes, we can use SeasonNormalization to group them
  // if they aren't already grouped.
  const rawEpisodes = show.episodes || [];
  const sourceSeasons = show.seasons || [];

  if (sourceSeasons.length > 0) {
    return sourceSeasons.map((s, i) => {
      const seasonNumber = sourceSeasons.length === 1
        ? (show.canonicalSeasonNumber || s.canonicalSeasonNumber || s.season || i + 1)
        : (s.canonicalSeasonNumber || s.season || i + 1);
      const seasonPart = sourceSeasons.length === 1
        ? (show.canonicalSeasonPart ?? s.canonicalSeasonPart ?? s.part ?? null)
        : (s.canonicalSeasonPart ?? s.part ?? null);
      const normalizedSeason = {
        ...s,
        season: seasonNumber,
        canonicalSeasonNumber: seasonNumber,
        part: seasonPart,
        canonicalSeasonPart: seasonPart,
        title: sourceSeasons.length === 1 && show.normalizedSeasonTitle
          ? show.normalizedSeasonTitle
          : (s.title || `Season ${seasonNumber}`)
      };
      normalizedSeason.episodes = clampSeasonEpisodes(repairEpisodeGaps(
        s.episodes || [],
        seasonNumber,
        seasonAiredFloor(show, normalizedSeason),
        show
      ), show, normalizedSeason);
      return normalizedSeason;
    });
  }

  if (rawEpisodes.length > 0) {
    const canonicalSeasonNumber = Number(show.canonicalSeasonNumber);
    const ownsCanonicalSeason = Boolean(
      show.isFranchiseEntry && Number.isInteger(canonicalSeasonNumber) && canonicalSeasonNumber > 0
    );
    if (ownsCanonicalSeason) {
      const seasonPart = show.canonicalSeasonPart ?? null;
      const normalizedSeason = {
        season: canonicalSeasonNumber,
        canonicalSeasonNumber,
        part: seasonPart,
        canonicalSeasonPart: seasonPart,
        title: show.normalizedSeasonTitle || `Season ${canonicalSeasonNumber}${seasonPart ? ` Part ${seasonPart}` : ""}`,
        sourceTitle: show.title,
        image: show.image,
        source: show.source,
        score: show.score,
        playable: true
      };
      normalizedSeason.episodes = clampSeasonEpisodes(repairEpisodeGaps(
        rawEpisodes,
        canonicalSeasonNumber,
        seasonAiredFloor(show, normalizedSeason),
        show
      ), show, normalizedSeason);
      return [normalizedSeason];
    }
    // Attempt to group by season number in episodes
    const grouped = groupEpisodesBySeason(rawEpisodes);
    return grouped.map(s => ({
      ...s,
      episodes: clampSeasonEpisodes(repairEpisodeGaps(s.episodes || [], s.season, seasonAiredFloor(show, s), show), show, s)
    }));
  }

  // Fallback: Use SeasonNormalization title parsing to determine identity
  const parsed = SeasonNormalization.parseTitle(show.title || show.romajiTitle || "");
  const seasonNumber = detailFallbackSeasonNumber(show, parsed);
  const partNumber = show.canonicalSeasonPart ?? parsed.partNumber;

  let title = "Episodes";
  if (parsed.isFinalChapters) title = "Final Chapters";
  else if (parsed.isFinalSeason) title = "Final Season" + (partNumber ? ` Part ${partNumber}` : "");
  else if (seasonNumber > 1) title = `Season ${seasonNumber}` + (partNumber ? ` Part ${partNumber}` : "");
  else if (partNumber) title = `Part ${partNumber}`;

  return [{
    season: seasonNumber,
    part: partNumber,
    title: title,
    sourceTitle: show.title,
    image: show.image,
    source: show.source,
    score: show.score,
    playable: false,
    episodes: makePlaceholderEpisodes(show, seasonNumber)
  }];
}

function makePlaceholderEpisodes(show, seasonNumber) {
  const knownCount = getSeasonEpisodeLimit(show);
  if (knownCount === 0) return [];
  const releaseFormat = /^(?:MOVIE|OVA|ONA|SPECIAL)$/i.test(String(show.format || show.type || ""));
  const releaseThumbnail = releaseFormat
    ? (show.tmdbBackdrop || show.highQualityBackground || show.banner || show.tmdbPoster || show.image || show.poster || "")
    : "";
  const sourceEpisodeIds = Array.isArray(show.sourceEpisodeIds)
    ? [...new Set(show.sourceEpisodeIds.map(Number).filter((number) => Number.isFinite(number) && number >= 0))]
      .sort((a, b) => a - b)
    : [];
  // A latest-feed item proves its release, not that earlier episodes are absent.
  // Only a complete inventory may restrict the list to the observed IDs.
  if (show.sourceInventoryChecked && !show.sourceInventoryPartial && sourceEpisodeIds.length) {
    const soleMovieOrSpecial = sourceEpisodeIds.length === 1 && sourceEpisodeIds[0] === 0;
    return sourceEpisodeIds.map((providerEpisodeId) => {
      const displayEpisode = soleMovieOrSpecial ? 1 : providerEpisodeId;
      return {
        id: `${show.id || show.anilistId || show.malId || "anime"}-s${seasonNumber}-e${displayEpisode}`,
        catalogAnimeId: show.catalogAnimeId || show.id || null,
        providerAnimeId: show.providerAnimeId || show.animeAv1Slug || show.id || null,
        providerAnimeSlug: show.animeAv1Slug || "",
        providerEpisodeId,
        sourceEpisodeNumber: providerEpisodeId,
        canonicalSeason: seasonNumber,
        canonicalEpisode: displayEpisode,
        absoluteEpisode: displayEpisode,
        displayEpisodeNumber: displayEpisode,
        season: seasonNumber,
        episode: displayEpisode,
        title: "",
        thumbnail: releaseThumbnail,
        needsResolve: true,
        animeId: show.anilistId ?? show.id ?? null,
        anilistId: show.anilistId ?? null,
        malId: show.malId ?? null,
        startYear: show.year ?? show.seasonYear ?? show.startDate?.year ?? null
      };
    });
  }
  // When nothing is known this used to invent a flat 12 episodes, so a show with
  // no episode data at all was offered as a 12-part series: The Ribbon Hero is a
  // single 109-minute film, Pluto has 8 episodes and Kimi ni Todoke 3rd Season 5.
  // AniList's own count now ships with the catalogue, so use it before guessing.
  const declared = Number(show.franchiseEpisodeCount || show.anilistEpisodeCount);
  const guess = Number.isFinite(declared) && declared > 0 ? declared : 12;
  const count = Number.isFinite(knownCount) && knownCount > 0 ? knownCount : guess;
  // Cap high enough for long-running shounen (Naruto 220, Bleach 366,
  // One Piece 1100+) so their episode lists are never truncated.
  // These are aired episodes — playable on click (servers resolve then), so we
  // mark them resolvable rather than "Not available".
  const providerEpisodeOffset = Number(show.providerEpisodeOffset) || 0;
  return Array.from({ length: Math.min(count, 2000) }, (_, index) => ({
    id: `${show.id || show.anilistId || show.malId || "anime"}-s${seasonNumber}-e${index + 1}`,
    catalogAnimeId: show.catalogAnimeId || show.id || null,
    providerAnimeId: show.providerAnimeId || show.animeAv1Slug || show.id || null,
    providerAnimeSlug: show.animeAv1Slug || "",
    providerEpisodeId: providerEpisodeOffset + index + 1,
    sourceEpisodeNumber: providerEpisodeOffset + index + 1,
    canonicalSeason: seasonNumber,
    canonicalEpisode: index + 1,
    absoluteEpisode: providerEpisodeOffset + index + 1,
    displayEpisodeNumber: index + 1,
    season: seasonNumber,
    episode: index + 1,
    title: "",
    thumbnail: releaseThumbnail,
    needsResolve: true,
    // Stable provenance so totals never combine across different anime IDs.
    animeId: show.anilistId ?? show.id ?? null,
    anilistId: show.anilistId ?? null,
    malId: show.malId ?? null,
    startYear: show.year ?? show.seasonYear ?? show.startDate?.year ?? null
  }));
}

function getSeasonEpisodeLimit(show = {}, season = {}) {
  const status = String(season.status || season.anilistStatus || show.anilistStatus || show.status || "").toUpperCase();
  const format = String(season.format || show.format || "").toUpperCase();
  const fallbackCount = Number(
    season.fallbackPlayableEpisodeCount
    ?? show.fallbackPlayableEpisodeCount
    ?? 0
  );
  if (
    (season.sourceFallbackVerified === true || show.sourceFallbackVerified === true)
    && (season.fallbackInventoryChecked === true || show.fallbackInventoryChecked === true)
    && Number.isInteger(fallbackCount)
    && fallbackCount > 0
  ) {
    return fallbackCount;
  }
  if (season.sourceInventoryChecked || show.sourceInventoryChecked) {
    const inventoryCount = Number(season.sourceEpisodeCount ?? show.sourceEpisodeCount ?? 0);
    return Number.isFinite(inventoryCount) && inventoryCount >= 0 ? inventoryCount : 0;
  }
  if (format === "MOVIE") return 1;

  // The SOURCE is the authority on what can actually be played, and everything
  // below this line is metadata's opinion about it. An airing show renders its
  // PLANNED total because that is all a metadata provider knows; measured on
  // production, every currently-airing show carried exactly three rows that
  // 404 - Mushoku Tensei III offered 14 where AnimeAV1 serves 11, Mebius Dust
  // and Thunder 3 offered 12 where it serves 9.
  //
  // sourceEpisodeCount is probed against the source itself at build time, so it
  // is a measurement rather than a guess and outranks the rest. It is only ever
  // baked for airing shows - a finished season's planned total IS its real one.
  const servedBySource = Number(season.sourceEpisodeCount || show.sourceEpisodeCount || 0);
  if (Number.isFinite(servedBySource) && servedBySource > 0) return servedBySource;

  const latestAired = Number(
    season.latestAiredEp
    || season.latestAiredEpisode
    || show.latestAiredEp
    || show.latestAiredEpisode
    || show.latestEpisode
    || 0
  );
  const nextAiring = Number(
    season.nextAiringEp
    || season.nextAiringEpisodeNumber
    || show.nextAiringEp
    || show.nextAiringEpisodeNumber
    || 0
  );
  const displayedEpisode = Number(season.episode || show.episode || 0);
  const numericShowEpisodes = Number(show.episodes);
  const plannedTotal = Number(
    season.franchiseEpisodeCount
    || show.franchiseEpisodeCount
    || season.totalEpisodes
    || season.episodesCount
    || show.totalEpisodes
    || show.episodeCount
    || show.episodesCount
    || (Number.isFinite(numericShowEpisodes) ? numericShowEpisodes : 0)
    || 0
  );
  const isAiring = status === "RELEASING" || status === "AIRING";
  const isFuture = status === "NOT_YET_RELEASED" || status === "UPCOMING";

  // Authoritative override: if AniList still has a NEXT episode scheduled, the
  // season is mid-air — cap at the last aired episode (= nextAiring - 1) no
  // matter how the catalog spelled the status. This keeps "till today" correct
  // for every airing anime, even when the status string isn't recognized.
  if (Number.isFinite(nextAiring) && nextAiring > 1) {
    return Number.isFinite(latestAired) && latestAired > 0 ? latestAired : nextAiring - 1;
  }

  if (isFuture) return 0;
  if (isAiring) {
    if (Number.isFinite(latestAired) && latestAired > 0) return latestAired;
    if (Number.isFinite(nextAiring) && nextAiring > 1) return nextAiring - 1;
    if (Number.isFinite(displayedEpisode) && displayedEpisode > 0) return displayedEpisode;
    // The show is airing but NOTHING here says how many episodes have aired.
    // This used to return 0, and clampSeasonEpisodes() reads 0 as "keep episodes
    // numbered <= 0" - i.e. throw the whole list away. "Unknown" is not "none":
    // returning null means do not clamp, and the episodes we actually have get
    // shown.
    //
    // This was latent until v626 started shipping AniList status with the
    // catalogue. Before that these rows had status:"" so isAiring was false and
    // the limit came out null; afterwards 67 currently-airing shows - One Piece,
    // Bleach, Frieren S2, the ones people actually open - computed a limit of 0
    // and rendered an empty episode list. Verified on production by flipping
    // status back to "" on One Piece: null before, 0 after.
    return null;
  }

  if (Number.isFinite(plannedTotal) && plannedTotal > 0) return plannedTotal;
  if (Number.isFinite(latestAired) && latestAired > 0) return latestAired;
  if (Number.isFinite(displayedEpisode) && displayedEpisode > 0) return displayedEpisode;
  return null;
}

function clampSeasonEpisodes(episodes = [], show = {}, season = {}) {
  if (!Array.isArray(episodes) || !episodes.length) return [];
  const limit = getSeasonEpisodeLimit(show, season);
  if (limit === null || limit === undefined) return episodes;
  if (!Number.isFinite(limit) || limit <= 0) {
    // A limit of 0 means the METADATA believes nothing has aired. That must never
    // delete episodes the SOURCE actually has - data beats metadata. AniList still
    // lists Link Click Season 3, Bleach: Thousand-Year Blood War - The Conflict and
    // The Elusive Samurai Season 2 as NOT_YET_RELEASED while AnimeAV1 is already
    // serving 12, 5 and 5 episodes of them, so the whole list was thrown away and
    // those pages rendered no episodes at all.
    //
    // Unreleased shows that genuinely have nothing keep returning [] - the guard
    // only fires when real, unlocked episodes exist.
    return episodes.some((episode) => !episode.locked) ? episodes : [];
  }
  return episodes.filter((episode) => {
    // An UNLOCKED episode is one the source is actually serving, and those are
    // never hidden. The clamp exists to keep episodes that have not aired yet
    // out of the list - not to delete playable ones - and the airing metadata
    // it leans on is regularly wrong or missing. Mebius Dust serves episodes
    // 4 through 8, every one of them unlocked, while reporting latestAiredEp 2:
    // the clamp threw all five away and repairEpisodeGaps backfilled two empty
    // placeholder rows in their place.
    //
    // This is the same rule the limit<=0 branch above already applies, just
    // applied at every limit: data beats metadata. Locked episodes - the ones
    // that genuinely have not dropped - are still held back by the limit.
    if (!episode.locked) return true;
    return getCanonicalEpisodeNumber(episode, 0) <= limit;
  });
}

function validateEpisodeIntegrity(show) {
  const episodes = (show.seasons?.length ? show.seasons.flatMap((season) => season.episodes || []) : show.episodes || [])
    .filter(Boolean);
  const numbersBySeason = new Map();
  episodes.forEach((episode) => {
    const season = Number(episode.season || 1);
    if (!numbersBySeason.has(season)) numbersBySeason.set(season, []);
    const number = getCanonicalEpisodeNumber(episode);
    if (Number.isFinite(number) && number > 0) numbersBySeason.get(season).push(number);
  });
  const missing = [];
  numbersBySeason.forEach((numbers, season) => {
    const sorted = [...new Set(numbers)].sort((a, b) => a - b);
    for (let number = 1; number <= (sorted.at(-1) || 0); number += 1) {
      if (!sorted.includes(number)) missing.push({ season, episode: number });
    }
  });
  return { ok: missing.length === 0, missing, seasons: numbersBySeason.size };
}

// knownAired is how many episodes the show is KNOWN to have, from its own
// airing metadata. Without it the list can only be repaired up to the highest
// number it already contains, so a season whose source returned a single
// episode rendered exactly one row even when the metadata said eleven had
// aired - which is what "it is not showing the total amount of episodes"
// looks like. The episodes it adds are marked missing/locked, so the app says
// "Not available yet" rather than pretending it can play them.
function repairEpisodeGaps(episodes = [], seasonNumber = 1, knownAired = 0, show = {}) {
  const normalizedSeason = Number(seasonNumber) || 1;
  const byNumber = new Map();
  episodes.filter(Boolean).forEach((episode) => {
    const number = getCanonicalEpisodeNumber(episode);
    if (!Number.isFinite(number) || number < 0) return;
    const existing = byNumber.get(number);
    byNumber.set(number, {
      ...existing,
      ...episode,
      videoUrl: getEpisodeUrl(episode) || existing?.videoUrl || "",
      sourceOptions: normalizeEpisodeSourceOptions({
        ...existing,
        ...episode,
        sourceOptions: [
          ...(existing?.sourceOptions || []),
          ...(episode.sourceOptions || [])
        ]
      }),
      episode: number,
      canonicalEpisode: episode.canonicalEpisode ?? number,
      canonicalSeason: normalizedSeason,
      season: normalizedSeason
    });
  });
  // Episode 0 and decimal specials are valid identities but are not integer gaps.
  // Keep them ordered alongside the main run without coercing either value.
  const specialEpisodes = [...byNumber.entries()]
    .filter(([number]) => number === 0 || !Number.isInteger(number))
    .map(([, episode]) => episode);
  specialEpisodes.forEach((episode) => byNumber.delete(getCanonicalEpisodeNumber(episode)));
  // 2000 is a sanity ceiling, not a product rule: a corrupt total must not be
  // able to allocate an unbounded list. The longest real season here is One
  // Piece's ~1177, so nothing legitimate comes close to it.
  const floor = Math.min(Math.max(0, Math.floor(Number(knownAired) || 0)), 2000);
  const maxEpisode = Math.max(0, floor, ...byNumber.keys());
  if (!maxEpisode) return specialEpisodes.sort((a, b) => getCanonicalEpisodeNumber(a, 0) - getCanonicalEpisodeNumber(b, 0));
  const providerEpisodeOffset = Number(show.providerEpisodeOffset) || 0;
  const canResolveFromProvider = Boolean(show.animeAv1Slug || show.providerBaseTitle);
  const repaired = Array.from({ length: maxEpisode }, (_, index) => {
    const episode = index + 1;
    return byNumber.get(episode) || {
      id: `missing-s${seasonNumber}-e${episode}`,
      title: canResolveFromProvider ? `Episode ${episode}` : "Not available yet",
      season: normalizedSeason,
      episode,
      canonicalSeason: normalizedSeason,
      canonicalEpisode: episode,
      displayEpisodeNumber: episode,
      sourceEpisodeNumber: providerEpisodeOffset + episode,
      providerEpisodeId: providerEpisodeOffset + episode,
      providerAnimeId: show.providerAnimeId || show.animeAv1Slug || show.id || null,
      providerAnimeSlug: show.animeAv1Slug || "",
      needsResolve: canResolveFromProvider,
      locked: !canResolveFromProvider,
      missing: !canResolveFromProvider,
      unavailable: !canResolveFromProvider,
      server: canResolveFromProvider ? "AnimeAV1" : "Missing from source"
    };
  });
  return specialEpisodes.length
    ? [...specialEpisodes, ...repaired].sort((a, b) => getCanonicalEpisodeNumber(a, 0) - getCanonicalEpisodeNumber(b, 0))
    : repaired;
}
