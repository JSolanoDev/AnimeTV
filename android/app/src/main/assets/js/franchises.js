// Which seasons, films and parts belong together.
// Part of client.js: same global scope, loaded before it, and only declarations.

// Opening a title asks for this half a dozen times. It is made again for another list, or
// when a title of this one has got an id.
let _showsByAniListId = null;

function _buildShowsByAniListId() {
  let ids = state.shows.length;
  for (const s of state.shows) ids = (ids * 31 + (Number(s.anilistId) || 0) * 7 + (Number(s.malId) || 0)) % 2147483647;
  if (_showsByAniListId?.shows === state.shows && _showsByAniListId.ids === ids) return _showsByAniListId.map;
  const map = new Map();
  for (const s of state.shows) {
    const taken = s.anilistId && map.get(String(s.anilistId));
    // The catalogue gives a few pairs one AniList id ("Gintama" and its third
    // season, a series and its recap). It belongs to the older of the two, or to
    // the one with the plainer title; the other is still found by its MAL id.
    const other = taken && taken.malId && s.malId && String(taken.malId) !== String(s.malId)
      && (Number(taken.year) || 9999) - (Number(s.year) || 9999) + (String(taken.title).length - String(s.title).length) / 1000 <= 0;
    if (s.anilistId && !other) map.set(String(s.anilistId), s);
    if (s.malId) map.set(`mal-${s.malId}`, s);
  }
  _showsByAniListId = { shows: state.shows, ids, map };
  return map;
}

// The season chain baked into the catalogue by scripts/build-airing-map.mjs.
//
// This is the SAME relation data the runtime path uses - AniList SEQUEL and
// PREQUEL edges, nothing inferred from titles - so it carries the same accuracy
// guarantee the note below demands. It exists because graphql.anilist.co answers
// 403 to both the browser and the Vercel functions, so show.anilistFranchise is
// never populated in production and a three-season show could only ever offer
// the parts of the one you opened.
//
// Entries already arrive ordered by release date, which is the only ordering
// that survives inconsistent numbering ("II", "2nd Season", "Final Season
// Part 2"). A chain entry that is not in the catalogue still gets a row, built
// from its own episode count, so the season exists in the picker even when we
// cannot play it.
// The opened show is not always the catalogue row that carries the baked data.
// The deep-link path builds an object with the source's raw id ("animeav1-x")
// while the catalogue row is normalised ("source-<source>-animeav1-x") - the
// same show as two objects. Measured: the API row and the catalogue entry both
// had the chain while state.activeShow had none. Match on AniList id first,
// then on the id suffix, so either object finds it.
const bakedChainCache = new WeakMap();

function bakedChainFor(show) {
  const cached = bakedChainCache.get(show);
  if (cached?.catalog === state.shows && cached.localChain === show.franchiseSeasons &&
      cached.anilistId === show.anilistId && cached.malId === show.malId) return cached.result;
  const hasChain = (s) => Array.isArray(s.franchiseSeasons) && s.franchiseSeasons.length;
  const identity = (value = {}) => {
    const anilistId = String(value.anilistId || "");
    const surrogateMalId = (anilistId.match(/^mal-(\d+)$/i) || [])[1] || "";
    return { anilistId, malId: String(value.malId || surrogateMalId || "") };
  };
  const showIdentity = identity(show);
  const sameIdentity = (left = {}, right = showIdentity) => {
    const candidate = identity(left);
    return Boolean(
      (right.anilistId && candidate.anilistId && right.anilistId === candidate.anilistId)
      || (right.malId && candidate.malId && right.malId === candidate.malId)
    );
  };
  // sameIdentity for the show itself, asked for every season of every chain.
  const { anilistId: thisAni, malId: thisMal } = showIdentity;
  const isThisShow = (entry) => Boolean(
    (thisAni && String(entry.anilistId || "") === thisAni)
    || (thisMal && (entry.malId ? String(entry.malId) === thisMal : identity(entry).malId === thisMal)));
  const rawId = String(show.id || "");
  const sameSourceRow = (candidate = {}) => {
    if (sameIdentity(candidate)) return true;
    const candidateId = String(candidate.id || "");
    return Boolean(rawId && candidateId && (candidateId.endsWith(rawId) || rawId.endsWith(candidateId)));
  };

  // Different rows in the same franchise can carry different snapshots. For
  // example, the original Bleach row can have only itself while a newer TYBW
  // row carries all five releases. A direct return of the one-entry snapshot
  // made the other 403 episodes disappear depending on which route was opened.
  // Consider exact rows and chains that explicitly contain this title, then
  // retain the richest verified relation snapshot.
  let best = hasChain(show) ? { row: show, chain: show.franchiseSeasons } : null;
  // The few rows that belong here are picked first: whether a row is of this catalog takes longer.
  const belongs = (candidate) => hasChain(candidate) && (candidate.franchiseSeasons.some(isThisShow) || sameSourceRow(candidate));
  for (const candidate of typeof catalogShows === "function" ? catalogShows(belongs) : []) {
    if (!belongs(candidate)) continue;
    if (!best || candidate.franchiseSeasons.length > best.chain.length) {
      best = { row: candidate, chain: candidate.franchiseSeasons };
    }
  }
  if (!best) {
    bakedChainCache.set(show, { catalog: state.shows, localChain: show.franchiseSeasons,
      anilistId: show.anilistId, malId: show.malId, result: null });
    return null;
  }

  const currentEntry = best.chain.find((entry) => sameIdentity(entry));
  const currentRow = currentEntry || (sameSourceRow(best.row) ? best.row : show);
  const currentIdentity = identity(currentRow);
  const result = {
    chain: best.chain,
    selfAniListId: show.anilistId || currentRow.anilistId || null,
    selfMalId: show.malId || currentRow.malId || currentIdentity.malId || null
  };
  bakedChainCache.set(show, { catalog: state.shows, localChain: show.franchiseSeasons,
    anilistId: show.anilistId, malId: show.malId, result });
  return result;
}

// ensureFranchiseShowsInCatalog() materialises a row for every franchise entry
// so each season has a navigation target even when our paginated catalogue
// omitted that cour. Those rows are synthetic - "anilist-108465" - and carry no
// AnimeAV1 slug, so they are navigable but nothing is known to play behind them.
// Counting them as a match is what made all five Mushoku Tensei seasons read
// PLAYABLE when only two had a source: the other three would have failed on
// click, which is the same complaint that started this.
function isSyntheticFranchiseRow(row) {
  return /^(anilist|jikan)-\d+$/.test(String(row?.id || ""));
}

function jojoEpisodeProvider(entry, matched, showsMap) {
  if (typeof SeasonNormalization === "undefined" || !SeasonNormalization.jojoEntryScope) return matched;
  const scope = SeasonNormalization.jojoEntryScope(entry);
  if (!scope || ![6, 7].includes(scope.seasonNumber)) return matched;
  const anchor = scope.seasonNumber === 6
    ? (showsMap.get("131942") || showsMap.get("mal-48661"))
    : (showsMap.get("190327") || showsMap.get("mal-61469"));
  const anchorScope = SeasonNormalization.jojoEntryScope(anchor);
  // Reuse the measured absolute provider inventory, not an invented planned total.
  const count = Math.max(Number(anchor?.sourceEpisodeCount) || 0,
    ...(Array.isArray(anchor?.sourceEpisodeIds) ? anchor.sourceEpisodeIds.map(Number).filter(Number.isFinite) : [0]));
  if (anchor && !isSyntheticFranchiseRow(anchor) && anchorScope && count > anchorScope.count
      && (!matched || isSyntheticFranchiseRow(matched) || matched === anchor)) return anchor;
  return matched;
}

function jojoPartShow(show, part) {
  if (typeof SeasonNormalization === "undefined" || !SeasonNormalization.jojoEntryScope) return null;
  const scope = SeasonNormalization.jojoEntryScope(show);
  if (![6, 7].includes(scope?.seasonNumber) || part < 1 || part > (scope.seasonNumber === 6 ? 3 : 2)) return null;
  return state.shows.find(row => {
    const candidate = SeasonNormalization.jojoEntryScope(row);
    return candidate?.seasonNumber === scope.seasonNumber && candidate.partNumber === part;
  }) || null;
}

function resolveDiamondOpenTarget(show, target = {}) {
  const scope = typeof SeasonNormalization !== "undefined" ? SeasonNormalization.diamondEntryScope?.(show) : null;
  if (scope?.seasonNumber !== 4 || scope.partNumber !== 2 || Number(target.seasonNumber) !== 2
      || (target.seasonPart && Number(target.seasonPart) !== 2)) return null;
  return { show, target: { ...target, seasonNumber: 4, seasonPart: 2 } };
}

function resolveJojoOpenTarget(show, target = {}) {
  if (typeof SeasonNormalization === "undefined" || !SeasonNormalization.jojoEntryScope) return null;
  const scope = SeasonNormalization.jojoEntryScope(show);
  const episode = parseEpisodeNumber(target.episodeNumber);
  if (scope?.seasonNumber === 7) {
    ensureFranchiseShowsInCatalog(show);
    const anchor = jojoPartShow(show, 1) || show;
    const absolute = episode === null ? null
      : episode + (Number(target.seasonPart) === 2 || (!target.seasonPart && scope.partNumber === 2) ? 1 : 0);
    if (absolute !== null && (!Number.isInteger(absolute) || absolute < 1 || absolute > 10000)) return null;
    if (typeof getWatchMap === "function" && typeof buildWatchKey === "function") {
      const map = getWatchMap();
      let changed = false;
      const legacy = jojoPartShow(show, 2);
      if (legacy && legacy !== anchor) {
        for (let number = 1; number <= 11; number++) {
          const oldKey = buildWatchKey(legacy, 7, number);
          const key = buildWatchKey(anchor, 7, number + 1);
          if (map[oldKey] && !map[key]) {
            map[key] = { ...map[oldKey], episodeKey: key, animeId: getAnimeTrackId(anchor),
              showId: anchor.id, anilistId: anchor.anilistId, malId: anchor.malId,
              title: "JoJo no Kimyou na Bouken: Steel Ball Run",
              season: 7, episode: number + 1 };
            changed = true;
          }
          if (map[oldKey] && map[key] && map[oldKey].jojoMergedInto !== key) {
            map[oldKey].jojoMergedInto = key;
            changed = true;
          }
        }
      }
      if (changed) persistWatchMap();
    }
    if (anchor === show && !target.seasonPart) return null;
    return { show: anchor, target: { ...target, showRef: anchor, seasonNumber: 7,
      seasonPart: "", ...(absolute !== null ? { episodeNumber: absolute } : {}) } };
  }
  if (![6, 7].includes(scope?.seasonNumber) || !Number.isInteger(episode) || episode < 1) return null;
  const requestedPart = Number(target.seasonPart) || scope.partNumber;
  const offsets = scope.seasonNumber === 6 ? [0, 12, 24] : [0, 1];
  const absolute = offsets[requestedPart - 1] + episode;
  if (!(absolute >= 1 && absolute <= (scope.seasonNumber === 6 ? 38 : 12))) return null;
  const part = scope.seasonNumber === 6 ? (absolute <= 12 ? 1 : absolute <= 24 ? 2 : 3) : (absolute === 1 ? 1 : 2);
  if (part === scope.partNumber && episode <= scope.count) return null;
  ensureFranchiseShowsInCatalog(show);
  const related = jojoPartShow(show, part);
  if (!related) return null;
  const canonicalEpisode = absolute - offsets[part - 1];
  if (typeof buildWatchKey === "function" && typeof getWatchMap === "function") {
    const map = getWatchMap();
    const previous = map[buildWatchKey(show, Number(target.seasonNumber) || scope.seasonNumber, episode)];
    const key = buildWatchKey(related, scope.seasonNumber, canonicalEpisode);
    if (previous && !map[key]) {
      // Retain saved positions from older combined provider episode routes.
      map[key] = { ...previous, episodeKey: key, animeId: getAnimeTrackId(related),
        showId: related.id, anilistId: related.anilistId, malId: related.malId,
        title: related.title, season: scope.seasonNumber, episode: canonicalEpisode };
      persistWatchMap();
    }
  }
  return { show: related, target: { ...target, showRef: related, seasonNumber: scope.seasonNumber,
    seasonPart: part, episodeNumber: canonicalEpisode } };
}

function jojoAdjacentPartTarget(show, part, last = false) {
  const related = jojoPartShow(show, part);
  if (!related) return null;
  const season = getDetailSeasons(related)[0];
  if (!season?.episodes?.length) return null;
  return { relatedShowId: related.id, seasonNumber: season.season, seasonPart: part,
    episodeNumber: last ? getCanonicalEpisodeNumber(season.episodes.at(-1)) : 1 };
}

function buildSeasonListFromBakedChain(show, showsMap) {
  const resolved = bakedChainFor(show);
  const chain = resolved ? resolved.chain : [];
  if (chain.length < 2) return null;

  const currentAniListId = String(show.anilistId || resolved.selfAniListId || "");
  const surrogateCurrentMalId = (currentAniListId.match(/^mal-(\d+)$/i) || [])[1] || "";
  const currentMalId = String(show.malId || resolved.selfMalId || surrogateCurrentMalId || "");
  const normalized = typeof SeasonNormalization !== "undefined"
    ? SeasonNormalization.normalizeFranchise(chain.map((entry) => ({ ...entry, mainline: true }))).groups
    : chain.map((entry, index) => ({
        id: `season-${index + 1}`,
        title: `Season ${index + 1}`,
        seasonNumber: index + 1,
        partNumber: null,
        type: "main",
        yearStart: entry.seasonYear || null,
        episodeCount: Number(entry.episodes) || 0,
        items: [entry]
      }));
  const inventoryRows = new Map();
  normalized.forEach((group) => {
    for (const item of (Array.isArray(group.items) ? group.items : [])) {
      const row = showsMap.get(String(item.anilistId)) || (item.malId ? showsMap.get(`mal-${item.malId}`) : null);
      if (row && !isSyntheticFranchiseRow(row) && row.sourceInventoryChecked && !row.sourceInventoryPartial && Array.isArray(row.sourceEpisodeIds)) {
        inventoryRows.set(String(row.id || row.animeAv1Slug || item.anilistId), row);
      }
    }
  });
  const combinedSource = inventoryRows.size === 1 ? [...inventoryRows.values()][0] : null;
  const combinedIds = combinedSource
    ? [...new Set(combinedSource.sourceEpisodeIds.map(Number).filter((number) => Number.isFinite(number) && number >= 0))]
      .sort((a, b) => a - b)
    : [];
  const firstGroupCount = Number(normalized[0]?.episodeCount || normalized[0]?.items?.[0]?.episodes || 0);
  const firstSliceCount = firstGroupCount + (combinedIds[0] === 0 ? 1 : 0);
  let combinedSlices = null;
  // Some providers keep several seasons under one absolute sequence. Only split
  // when one verified provider row spans beyond the complete first season; two
  // separate source rows continue through their normal per-season path.
  if (combinedSource && normalized.length > 1 && firstGroupCount > 0 && combinedIds.length > firstSliceCount) {
    let cursor = 0;
    const slices = normalized.map((group, groupIndex) => {
      const expected = Number(group.episodeCount || group.items?.[0]?.episodes || 0);
      if (!(expected > 0)) return [];
      const includeSpecial = groupIndex === 0 && combinedIds[cursor] === 0 ? 1 : 0;
      const needed = expected + includeSpecial;
      const slice = combinedIds.slice(cursor, cursor + needed);
      if (slice.length !== needed) return [];
      cursor += needed;
      return slice;
    });
    if (slices.filter((slice) => slice.length).length > 1) combinedSlices = slices;
  }
  const episodesForCombinedSlice = (providerIds, seasonNumber) => {
    if (!combinedSource || !providerIds?.length) return [];
    const existing = new Map(makePlaceholderEpisodes(combinedSource, seasonNumber).map((episode) => [
      Number(episode.providerEpisodeId ?? episode.sourceEpisodeNumber), episode
    ]));
    const startsWithSpecial = providerIds[0] === 0;
    return providerIds.map((providerEpisodeId, index) => {
      const displayEpisode = startsWithSpecial ? index : index + 1;
      return {
        ...(existing.get(providerEpisodeId) || {}),
        id: `${combinedSource.id || combinedSource.animeAv1Slug || "anime"}-s${seasonNumber}-e${displayEpisode}`,
        catalogAnimeId: combinedSource.catalogAnimeId || combinedSource.id || null,
        providerAnimeId: combinedSource.providerAnimeId || combinedSource.animeAv1Slug || combinedSource.id || null,
        providerAnimeSlug: combinedSource.animeAv1Slug || "",
        providerEpisodeId,
        sourceEpisodeNumber: providerEpisodeId,
        canonicalSeason: seasonNumber,
        canonicalEpisode: displayEpisode,
        absoluteEpisode: providerEpisodeId,
        displayEpisodeNumber: displayEpisode,
        season: seasonNumber,
        episode: displayEpisode,
        needsResolve: true,
        locked: false,
        server: "AnimeAV1"
      };
    });
  };
  const offsets = new Map();
  const slotOffsets = [];
  normalized.forEach((group, slot) => {
    const number = Number(group.seasonNumber) || slot + 1;
    slotOffsets[slot] = offsets.get(number) || 0;
    offsets.set(number, slotOffsets[slot] + (Number(group.episodeCount) || 0));
  });
  // One row per work from here on: a film is not one of "Movies". Each keeps the
  // number and the offset of its group, which routes and progress already carry.
  const works = typeof SeasonNormalization !== "undefined" && SeasonNormalization.separateWorks
    ? SeasonNormalization.separateWorks(normalized) : normalized.map((group, slot) => ({ ...group, slot }));
  const sliceTaken = new Map();
  const list = works.map((group) => {
    const index = group.slot;
    const items = Array.isArray(group.items) ? group.items : [];
    const seasonNumber = Number(group.seasonNumber) || index + 1;
    const providerEpisodeOffset = slotOffsets[index];
    const slotSlice = combinedSlices?.[index] || [];
    const sliceStart = sliceTaken.get(index) || 0;
    const sliceEnd = group.groupEpisodeCount > group.episodeCount
      ? sliceStart + group.episodeCount + (slotSlice[sliceStart] === 0 ? 1 : 0) : slotSlice.length;
    sliceTaken.set(index, sliceEnd);
    const currentItem = items.find((entry) => {
      if (typeof SeasonNormalization !== "undefined" && SeasonNormalization.jojoEntryScope?.(entry)
          && !franchiseEntryMatches(entry, show)) return false;
      const entryAniListId = String(entry.anilistId || "");
      const surrogateEntryMalId = (entryAniListId.match(/^mal-(\d+)$/i) || [])[1] || "";
      const entryMalId = String(entry.malId || surrogateEntryMalId || "");
      return Boolean(
        (currentAniListId && entryAniListId === currentAniListId)
        || (currentMalId && entryMalId === currentMalId)
      );
    });
    const matchedItem = items.find((entry) => showsMap.has(String(entry.anilistId)) || (entry.malId && showsMap.has(`mal-${entry.malId}`)));
    const entry = currentItem || matchedItem || items[0] || {};
    const selectedSurrogateMalId = (String(entry.anilistId || "").match(/^mal-(\d+)$/i) || [])[1] || "";
    const isCurrent = Boolean(currentItem);
    const matched = matchedItem
      ? (showsMap.get(String(matchedItem.anilistId)) || showsMap.get(`mal-${matchedItem.malId}`))
      : null;
    let episodes = [];
    const combinedEpisodes = episodesForCombinedSlice(slotSlice.slice(sliceStart, sliceEnd), seasonNumber);
    const episodeProvider = jojoEpisodeProvider(entry, isCurrent ? show : matched, showsMap);
    if (episodeProvider && episodeProvider !== (isCurrent ? show : matched)) {
      episodes = makePlaceholderEpisodes(episodeProvider, seasonNumber);
    } else if (combinedEpisodes.length) {
      episodes = combinedEpisodes;
    } else if (isCurrent) {
      const rawDetail = typeof SeasonNormalization !== "undefined" && SeasonNormalization.jojoEntryScope?.(show)?.seasonNumber === 7
        ? getProviderDetailSeasons(show) : getDetailSeasons(show);
      episodes = (rawDetail || []).flatMap((s) => s.episodes || []);
    } else if (matched) {
      episodes = makePlaceholderEpisodes(matched, seasonNumber);
    } else if (Number(group.episodeCount || entry.episodes) > 0 && String(entry.status || "").toUpperCase() !== "NOT_YET_RELEASED") {
      // A related title can be absent from the four-page catalogue while its
      // exact provider page still exists. Keep these as unresolved canonical
      // episodes; the click path validates the relation-derived slug and only
      // reports unavailable when that real lookup fails.
      episodes = Array.from({ length: Math.min(Number(group.episodeCount || entry.episodes), 500) }, (_, i) => ({
        id: `chain-${entry.anilistId}-s${seasonNumber}-e${i + 1}`,
        title: "",
        animeId: entry.anilistId || entry.malId || null,
        anilistId: entry.anilistId || null,
        malId: entry.malId || null,
        canonicalSeason: seasonNumber,
        canonicalEpisode: i + 1,
        displayEpisodeNumber: i + 1,
        sourceEpisodeNumber: providerEpisodeOffset + i + 1,
        providerEpisodeId: providerEpisodeOffset + i + 1,
        season: seasonNumber,
        episode: i + 1,
        needsResolve: true,
        locked: false,
        server: "AnimeAV1"
      }));
    }
    if (typeof SeasonNormalization !== "undefined" && SeasonNormalization.scopeJojoEpisodes) {
      episodes = SeasonNormalization.scopeJojoEpisodes(episodes, entry, episodeProvider || matched || show);
    }
    episodes = episodes.map((episode, episodeIndex) => ({
      ...episode,
      canonicalSeason: seasonNumber,
      canonicalEpisode: getCanonicalEpisodeNumber(episode, episodeIndex + 1),
      displayEpisodeNumber: getCanonicalEpisodeNumber(episode, episodeIndex + 1),
      sourceEpisodeNumber: episode.sourceEpisodeNumber ?? providerEpisodeOffset + episodeIndex + 1,
      providerEpisodeId: episode.providerEpisodeId ?? providerEpisodeOffset + episodeIndex + 1,
      providerAnimeId: episode.providerAnimeId || matched?.providerAnimeId || matched?.animeAv1Slug || null,
      providerAnimeSlug: episode.providerAnimeSlug || matched?.animeAv1Slug || "",
      season: seasonNumber
    }));
    return {
      id: matched ? matched.id : `anilist-${entry.anilistId}`,
      season: seasonNumber,
      part: group.partNumber || null,
      type: group.type || "main",
      title: group.title || entry.title || `Season ${seasonNumber}`,
      sourceTitle: isCurrent ? show.title : (matched?.title || entry.title || ""),
      image: isCurrent ? (show.image || "") : (matched?.image || show.image || ""),
      format: entry.format || "",
      entryTitle: entry.romajiTitle || entry.title || "",
      englishTitle: entry.englishTitle || "",
      startedAt: typeof SeasonNormalization !== "undefined" && SeasonNormalization.releasedAt ? SeasonNormalization.releasedAt(entry) : 0,
      duration: entry.duration || matched?.duration || null,
      formatBadge: "",
      status: entry.status || "",
      year: group.yearStart || entry.seasonYear || null,
      anilistId: entry.anilistId,
      malId: matched?.malId || entry.malId || selectedSurrogateMalId || null,
      isCurrentShow: isCurrent,
      relatedShowId: isCurrent ? null : (matched ? matched.id : null),
      episodes,
      // Navigable is not the same as playable. relatedShowId above still points
      // at the synthetic row, so the season opens and resolves honestly there.
      playable: isCurrent || combinedEpisodes.length > 0 || Boolean(matched && !isSyntheticFranchiseRow(matched))
    };
  });

  // Worth using only if it actually says more than the single entry would.
  return list.some((s) => (s.episodes || []).length) ? list : null;
}

function combineSteelBallRunSeasonList(list, show) {
  if (typeof SeasonNormalization === "undefined") return list;
  const stages = list.filter(season => Number(season.season) === 7
    && SeasonNormalization.jojoEntryScope?.(season)?.seasonNumber === 7);
  if (!stages.length) return list;
  const anchor = state.shows.find(row => {
    const scope = SeasonNormalization.jojoEntryScope?.(row);
    return scope?.seasonNumber === 7 && scope.partNumber === 1;
  });
  if (!anchor) return list;
  const current = SeasonNormalization.jojoEntryScope?.(show)?.seasonNumber === 7;
  const combined = { ...stages[0], ...getDetailSeasons(anchor)[0], id: anchor.id,
    isCurrentShow: current, relatedShowId: current ? null : anchor.id, playable: true };
  return list.flatMap(season => stages.includes(season)
    ? (season === stages[0] ? [combined] : []) : [season]);
}

function getFranchiseSeasonList(show, alreadyEnsured = false) {
  // Materialize relation-backed entries before the map is built so every
  // selector row has a deterministic navigation target, even when the source's
  // paginated catalogue omitted that older cour.
  if (!alreadyEnsured) ensureFranchiseShowsInCatalog(show);
  const showsMap = _buildShowsByAniListId();
  const inChosenOrder = (list) => typeof arrangeWorks === "function" ? arrangeWorks(list, show) : list;

  // ── The relations, baked at build time ───────────────────────────────────
  const baked = buildSeasonListFromBakedChain(show, showsMap);

  // ── The same relations, resolved live ────────────────────────────────────
  // This used to run FIRST and win unconditionally, which was right while
  // AniList answered. It is not any more: the live traversal falls back to
  // Jikan, whose relation nodes are shallow, and it stops at whatever it could
  // expand on THIS page load. For Mushoku Tensei that is two entries labelled
  // "Season 3 Part 1" and "Season 3 Part 2" - the second being season 2
  // mislabelled - and they were overriding a baked chain holding all five
  // seasons in release order.
  //
  // Neither source is authoritative on its own, so prefer whichever actually
  // describes more of the franchise. The live one still wins when it is
  // genuinely richer: AniList recovering, or a season that aired since the
  // last bake.
  const live = show.anilistFranchise ? buildSeasonListFromAniListFranchise(
    show, showsMap, getDetailSeasons, makePlaceholderEpisodes
  ) : null;
  const joined = typeof SeasonNormalization !== "undefined" && SeasonNormalization.joinAccounts
    ? SeasonNormalization.joinAccounts(live, baked)
    : live && live.length > (baked ? baked.length : 0) ? live : baked;
  if (joined?.length && (joined.length > 1 || !baked)) return inChosenOrder(combineSteelBallRunSeasonList(joined, show));

  // ── No relation-based franchise available ────────────────────────────────
  // Do NOT group different shows just because they share a normalized title —
  // that merged separate adaptations/remakes (Doraemon 1973/1979/2005) into
  // fake seasons. Real seasons only come from AniList SEQUEL/PREQUEL above.
  // Otherwise show just this entry's own episodes.
  return getDetailSeasons(show);
}
