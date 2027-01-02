/**
 * ZenkaiTV Season Normalization System
 * 
 * Handles grouping anime entries into a logical hierarchy of Seasons, Parts, 
 * and Extras (Movies, OVAs, etc.) based on metadata and title parsing.
 */

const SeasonNormalization = (function() {
  'use strict';

  // Constants for grouping
  const TYPE_MAIN = 'main';
  const TYPE_SPECIAL = 'special';
  const TYPE_MOVIE = 'movie';
  const TYPE_RECAP = 'recap';

  // Act II starts a new numbering cycle in provider titles, not in this franchise.
  // As with JOJO_IDS below: any other title leaves at once.
  const DIAMOND_IDS = new Set([213658, 64505, 177634, 58877, 105749, 38731, 21085, 30230, 18689]);
  function diamondEntryScope(entry = {}) {
    if (entry.isAdult || entry.adultSource) return null;
    const aid = String(entry.anilistId || "");
    const mid = Number(entry.malId || aid.match(/^mal-(\d+)$/)?.[1] || 0);
    const rawTitle = String(entry.sourceTitle || entry.title?.romaji || entry.title || entry.romajiTitle || "");
    if (!/diamond/i.test(rawTitle) && !DIAMOND_IDS.has(mid) && !DIAMOND_IDS.has(Number(aid))) return null;
    const title = rawTitle
      .replace(/[:-]/g, " ").replace(/\s+/g, " ").trim();
    if (/\b(ova|oav|special|recap|movie)\b/i.test(title) || /^(OVA|SPECIAL|MOVIE)$/i.test(entry.format || "")) return null;
    const known = (a, m) => aid === String(a) || mid === m;
    const diamond = /^(?:diamond no ace|ace of (?:the )?diamond)\b/i.test(title);
    const actII = /\bact\s*(?:ii|2)\b/i.test(title);
    const second = /\b(?:second|2nd) season\b|\bseason\s*2\b/i.test(title);
    let scope = null;
    if (known(213658, 64505) || (diamond && actII && second && /\bpart\s*2\b/i.test(title))) scope = [4, 2, 13, 0];
    else if (known(177634, 58877) || (diamond && actII && second && !/\bpart\b/i.test(title))) scope = [4, 1, 0, 13];
    else if (known(105749, 38731) || (diamond && /\bact\s*(?:ii|2)$/i.test(title))) scope = [3, null, 0, 52];
    else if (known(21085, 30230) || (diamond && !actII && second && !/\bpart\b/i.test(title))) scope = [2, null, 0, 51];
    else if (known(18689, 18689) || /^(?:diamond no ace|ace of (?:the )?diamond)$/i.test(title)) scope = [1, null, 0, 75];
    if (!scope) return null;
    const [seasonNumber, partNumber, offset, count] = scope;
    return { seasonNumber, partNumber, tmdbSeasonNumber: seasonNumber, offset, count, tmdbId: 60761,
      ...(seasonNumber === 4 ? {
        backdropPath: partNumber === 2 ? "/dZwWHWxCJaLoDmXPtLI0alF6qrq.jpg" : "/hAy6Du8IWd1wfIEQMsKX48T7u47.jpg",
        posterUrl: partNumber === 2 ? "https://cdn.myanimelist.net/images/anime/1271/158770l.jpg"
          : "https://image.tmdb.org/t/p/original/pdKVf4O4HVhJVt6qDzru4u4rUYN.jpg"
      } : {}) };
  }

  // Every id the rule below knows. It is asked for each title of the catalogue and
  // for each episode of a list, so anything else has to leave at once.
  const JOJO_IDS = new Set([14719, 20474, 20899, 20799, 26055, 21450, 31933, 102883, 37991,
    53273, 146722, 51367, 131942, 48661, 210482, 190327, 61469]);

  // Display the official TV seasons without renumbering existing watch/progress IDs.
  function jojoEntryScope(entry = {}) {
    if (entry.isAdult || entry.adultSource) return null;
    const aid = String(entry.anilistId || "");
    const mid = Number(entry.malId || aid.match(/^mal-(\d+)$/)?.[1] || 0);
    const title = String(entry.sourceTitle || entry.title?.romaji || entry.title || entry.romajiTitle || "");
    const known = (a, m) => aid === String(a) || mid === m;
    const isJojo = /jojo|stone ocean|steel ball run/i.test(title);
    if (!isJojo && !JOJO_IDS.has(mid) && !JOJO_IDS.has(Number(aid))) return null;
    let scope = null;
    if (known(14719, 14719)) scope = [1, null, 1, 0, 26, "Phantom Blood / Battle Tendency"];
    else if (known(20474, 20899) || (isJojo && /stardust crusaders/i.test(title) && !/egypt|2nd season/i.test(title))) scope = [2, null, 2, 0, 24, "Stardust Crusaders - Part 1"];
    else if (known(20799, 26055) || (isJojo && /stardust crusaders/i.test(title) && /egypt|2nd season/i.test(title))) scope = [3, null, 2, 24, 24, "Stardust Crusaders - Egypt Arc"];
    else if (known(21450, 31933) || (isJojo && /diamond wa kudakenai|diamond is unbreakable/i.test(title))) scope = [4, null, 3, 0, 39, "Diamond Is Unbreakable"];
    else if (known(102883, 37991) || (isJojo && /ougon no kaze|golden wind/i.test(title))) scope = [5, null, 4, 0, 39, "Golden Wind"];
    else if (mid === 53273 || (isJojo && /stone ocean.*part\s*3/i.test(title))) scope = [6, 3, 5, 24, 14, "Stone Ocean - Part 3"];
    else if (known(146722, 51367) || (isJojo && /stone ocean.*part\s*2/i.test(title))) {
      scope = [6, 2, 5, 12, 12, "Stone Ocean - Part 2"];
    } else if (known(131942, 48661) || (isJojo && /stone ocean/i.test(title))) scope = [6, 1, 5, 0, 12, "Stone Ocean - Part 1"];
    else if (aid === "210482" || (isJojo && /steel ball run.*2nd/i.test(title))) scope = [7, 2, 6, 1, 11, "Steel Ball Run - Stages 2 & 3"];
    else if (known(190327, 61469) || (isJojo && /steel ball run/i.test(title))) scope = [7, 1, 6, 0, 1, "Steel Ball Run - 1st Stage"];
    if (!scope) return null;
    const [seasonNumber, partNumber, tmdbSeasonNumber, offset, count, name] = scope;
    return { seasonNumber, partNumber, tmdbSeasonNumber, offset, count,
      title: `Season ${tmdbSeasonNumber}: ${name}` };
  }

  function scopeJojoEpisodes(episodes, entry, provider) {
    const scope = jojoEntryScope(entry);
    if (!scope || !Array.isArray(episodes)) return episodes;
    const providerScope = jojoEntryScope(provider);
    const combined = providerScope && providerScope.seasonNumber === scope.seasonNumber
      && providerScope.offset === 0 && episodes.length > providerScope.count;
    const offset = combined ? scope.offset : 0;
    return episodes.filter((episode, index) => {
      const number = Number(episode.providerEpisodeId ?? episode.sourceEpisodeNumber ?? episode.episode ?? index + 1);
      return !combined || (number > offset && number <= offset + scope.count);
    }).slice(0, scope.count).map((episode, index) => {
      const number = combined
        ? Number(episode.providerEpisodeId ?? episode.sourceEpisodeNumber ?? episode.episode ?? index + 1) - offset
        : Number(episode.canonicalEpisode ?? episode.episode ?? index + 1);
      return { ...episode, canonicalEpisode: number, displayEpisodeNumber: number, episode: number,
        anilistId: entry.anilistId || episode.anilistId, malId: entry.malId || episode.malId };
    });
  }

  /**
   * Main entry point: takes a list of related anime entries (from AniList franchise or similar)
   * and returns a normalized structure of groups.
   */
  function normalizeFranchise(entries) {
    if (!Array.isArray(entries) || !entries.length) return { groups: [] };
    // AniList's second entry combines the final two batches. Give the third
    // batch its existing MAL identity even when a partial relation feed omits it.
    if (entries.some(entry => jojoEntryScope(entry)?.seasonNumber === 6)
        && !entries.some(entry => jojoEntryScope(entry)?.seasonNumber === 6 && jojoEntryScope(entry)?.partNumber === 3)) {
      entries = [...entries, { anilistId: "mal-53273", malId: 53273,
        title: "JoJo no Kimyou na Bouken: Stone Ocean Part 3", format: "ONA",
        status: "FINISHED", seasonYear: 2022, episodes: 14 }];
    }

    // A "franchise" with a single entry has nothing to be an extra OF — it's
    // just that show's own episodes, regardless of its AniList format (ONA/OVA/
    // SPECIAL anime are often the only release for a title).
    const isStandalone = entries.length === 1;

    // AniList marks virtually every Chinese donghua and Korean aeni as ONA, so in a
    // franchise where nothing is TV or MOVIE, ONA IS the main format. Demoting it
    // filed the real first season under "OVAs / Specials": Link Click is eight ONA
    // entries, and its Season 1 (Shiguang Dailiren, 11 eps) landed there while the
    // picker showed Season 2, Season 3 and Season 5 with no Season 1 at all.
    const onaNative = !entries.some((entry) => {
      const f = String(entry.format || "").toUpperCase();
      return f === "TV" || f === "TV_SHORT" || f === "MOVIE";
    });
    // Shortest title in the franchise, used only in the ONA-native path below to
    // tell "the show itself" from "a spin-off of the show".
    const baseTitle = entries
      .map((entry) => String(entry.title?.romaji || entry.title?.english || entry.title || ""))
      .filter(Boolean)
      .sort((a, b) => a.length - b.length)[0] || "";

    // 1. Initial pass: parse each entry to get its identity
    const items = entries.map((entry) => parseEntryIdentity(entry, isStandalone, { onaNative, baseTitle })).sort((a, b) => {
      // Sort by air date / year primarily
      const dateA = a.yearStart || 9999;
      const dateB = b.yearStart || 9999;
      if (dateA !== dateB) return dateA - dateB;
      // Fallback to title order if same year
      return String(a.title).localeCompare(b.title);
    });

    const groups = [];
    let currentMainSeasonNumber = 1;

    // 2. Grouping pass
    items.forEach(item => {
      // Determine target group ID and label
      const { groupId, groupTitle, seasonNumber, partNumber, groupType } = determineGroup(item, groups, currentMainSeasonNumber, isStandalone);
      
      // FINAL_SEASON_SORT is a sort position, not a count: numbering the next
      // entry from it put "Season 9003" on screen.
      if (groupType === TYPE_MAIN && seasonNumber && seasonNumber < FINAL_SEASON_SORT) {
        currentMainSeasonNumber = Math.max(currentMainSeasonNumber, seasonNumber);
      }

      let group = groups.find(g => g.id === groupId);
      if (!group) {
        group = {
          id: groupId,
          title: groupTitle,
          seasonNumber: seasonNumber,
          partNumber: partNumber,
          type: groupType,
          yearStart: item.yearStart,
          yearEnd: item.yearStart,
          episodeCount: 0,
          items: []
        };
        groups.push(group);
      }

      group.items.push(item);
      group.episodeCount += (item.episodeCount || 0);
      if (item.yearStart) {
        group.yearStart = group.yearStart ? Math.min(group.yearStart, item.yearStart) : item.yearStart;
        group.yearEnd = group.yearEnd ? Math.max(group.yearEnd, item.yearStart) : item.yearStart;
      }
    });

    // 2b. Relabel split seasons consistently. When a plain numbered season ends
    // up with several groups (a base cour + its "Part 2/3"), present them all as
    // "Season N Part 1/2/3" so the base cour isn't an unnumbered "Season N" next
    // to a "Season N Part 2". Only plain "Season N" labels are touched — Final
    // Season / arc / chapters titles are left exactly as they are.
    const seasonBuckets = new Map();
    groups.forEach((g) => {
      if (g.type !== TYPE_MAIN || !g.seasonNumber) return;
      const arr = seasonBuckets.get(g.seasonNumber) || [];
      arr.push(g);
      seasonBuckets.set(g.seasonNumber, arr);
    });
    seasonBuckets.forEach((arr, seasonNum) => {
      if (arr.length < 2) return;
      if (!arr.every((g) => /^Season \d+( Part \d+)?$/i.test(g.title))) return; // skip Final/arc labels
      arr.sort((a, b) => (a.partNumber || 1) - (b.partNumber || 1));
      arr.forEach((g, i) => {
        g.partNumber = i + 1;
        g.title = `Season ${seasonNum} Part ${i + 1}`;
        g.id = `season-${seasonNum}-part-${i + 1}`;
      });
    });

    // 3. Final polish: sort groups and ensure labels are clean
    return {
      groups: groups.sort((a, b) => {
        // Main seasons first, then movies, then specials
        const typeOrder = { [TYPE_MAIN]: 1, [TYPE_MOVIE]: 2, [TYPE_SPECIAL]: 3, [TYPE_RECAP]: 4 };
        const orderA = typeOrder[a.type] || 99;
        const orderB = typeOrder[b.type] || 99;
        if (orderA !== orderB) return orderA - orderB;
        
        if (a.type === TYPE_MAIN) {
          if (a.seasonNumber !== b.seasonNumber) return (a.seasonNumber || 0) - (b.seasonNumber || 0);
          return (a.partNumber || 0) - (b.partNumber || 0);
        }
        
        return (a.yearStart || 0) - (b.yearStart || 0);
      })
    };
  }

  /**
   * Parses an individual entry to extract identity markers.
   * `isStandalone` is true when this entry is the ONLY one in its franchise —
   * in that case it can't be "an extra" of anything, so it's always treated
   * as the show's main content regardless of AniList format (ONA/OVA/SPECIAL
   * formats are common for shows that only ever get a single release).
   */
  function parseEntryIdentity(entry, isStandalone = false, context = {}) {
    const { onaNative = false, baseTitle = "" } = context;
    const title = entry.title || entry.romajiTitle || entry.userPreferred || "";
    const format = String(entry.format || "").toUpperCase();

    // Extract metadata
    const yearStart = entry.seasonYear || entry.year || (entry.startDate ? entry.startDate.year : null);
    const episodeCount = entry.episodes || entry.totalEpisodes || (entry.episode && Number.isFinite(entry.episode) ? entry.episode : 0);

    // Title parsing
    const parsed = parseTitle(title);
    const jojo = jojoEntryScope(entry);
    const declaredSeason = Number(entry.canonicalSeasonNumber ?? entry.seasonNumber);
    if (Number.isInteger(declaredSeason) && declaredSeason > 0) {
      parsed.seasonNumber = declaredSeason;
    } else if (isStandalone && !hasExplicitSeasonMarker(title)) {
      // A trailing number is not proof of a sequel when there is no relation
      // chain to support it: Thunder 3 and 86 are names, not Season 3/86. Keep
      // explicit "Season 3" titles and catalog-declared identities intact.
      parsed.seasonNumber = null;
    }

    if (jojo) {
      parsed.seasonNumber = jojo.seasonNumber;
      parsed.partNumber = jojo.partNumber;
    }
    const diamond = diamondEntryScope(entry);
    if (diamond) {
      parsed.seasonNumber = diamond.seasonNumber;
      parsed.partNumber = diamond.partNumber;
    }

    // Classification
    let type = TYPE_MAIN;
    if (!isStandalone) {
      if (format === 'MOVIE') type = TYPE_MOVIE;
      else if (parsed.isRecap || /\b(recap|summary|digest)\b/i.test(title)) type = TYPE_RECAP;
      else if (/^(?:diamond no ace|ace of (?:the )?diamond)\b/i.test(title)
          && (format === 'OVA' || format === 'SPECIAL' || parsed.isSpecial)) {
        type = TYPE_SPECIAL;
        parsed.seasonNumber = null;
        parsed.partNumber = null;
      }
      else if (entry.mainline === false) {
        type = TYPE_SPECIAL;
        parsed.seasonNumber = null;
        parsed.partNumber = null;
      }
      else if (onaNative && format === 'ONA' && !parsed.isSpecial) {
        // ONA is this franchise's main format, so the format says nothing. Decide
        // from the title instead: the base title, alone or with a season marker, is
        // the show; anything carrying a further subtitle is a spin-off.
        // "Shiguang Dailiren" / "... II" -> seasons. "... : Xiao Juchang 2" -> a
        // shorts spin-off, which was being read as Season 2 off its trailing digit.
        if (isSpinOffOfBase(title, baseTitle)) {
          type = TYPE_SPECIAL;
          parsed.seasonNumber = null;
          parsed.partNumber = null;
        }
      }
      else if (format === 'SPECIAL' || format === 'OVA' || format === 'ONA' || parsed.isSpecial) {
        // If it has a season/part number, it might be main content (e.g. AoT Final Chapters)
        if (!parsed.seasonNumber && !parsed.partNumber && !parsed.isFinalSeason) {
          type = TYPE_SPECIAL;
        }
      }
    }

    return {
      ...entry,
      identityTitle: title,
      type,
      seasonNumber: parsed.seasonNumber,
      partNumber: parsed.partNumber,
      isFinalSeason: parsed.isFinalSeason,
      isFinalChapters: parsed.isFinalChapters,
      arcName: parsed.arcName,
      yearStart,
      episodeCount: jojo ? jojo.count : episodeCount,
      ...(jojo ? { displaySeasonTitle: jojo.title, episodes: jojo.count } : {})
    };
  }

  function hasExplicitSeasonMarker(title) {
    const text = String(title || "");
    return /(?:\bseason\s*(?:\d+|iv|iii|ii|v|vi|vii|viii|ix|x)\b|\b\d+(?:st|nd|rd|th)\s+season\b|\b(?:second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+season\b|\bs\d+\b|第\s*\d+\s*[季期]|\d+\s*[季期])/i.test(text);
  }

  // Everything the title carries beyond the franchise's base name. An empty
  // remainder, or one that is purely a season marker, means this IS the show;
  // anything else is a spin-off. Only consulted for ONA-native franchises, so
  // arc-named seasons of TV shows ("Bleach: Sennen Kessen-hen") never reach it.
  function isSpinOffOfBase(title, baseTitle) {
    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
    const t = norm(title);
    const b = norm(baseTitle);
    if (!b || t === b) return false;
    if (!t.startsWith(b + " ")) return false;   // unrelated title - leave it alone
    const rest = t.slice(b.length).trim();
    const SEASON_MARKER = /^(?:i{1,3}|iv|vi{0,3}|ix|x|\d{1,2}|season\s*\d+|\d+(?:st|nd|rd|th)\s*season|part\s*\d+|cour\s*\d+)$/;
    return !SEASON_MARKER.test(rest);
  }

  // "The Final" names a season only when it closes the title or opens a part of
  // it ("Fruits Basket: The Final", "The Final Part 2"). In "...Reincarnated as
  // the Villainess... by the Final Boss" or "The Final-Boss Prince" it is an adjective.
  const FINAL_SEASON_TITLE = /\bfinal\s+season\b|\bthe\s+final\s*(?:$|[:–—(\[]|-(?!\w)|\d|(?:part|season|cour|act)\b)/i;

  function parseTitle(title) {
    const t = String(title).toLowerCase().trim();
    
    const isFinalSeason = FINAL_SEASON_TITLE.test(t);
    const isFinalChapters = /\bfinal\s+chapters\b|kanketsu/i.test(t);
    const isRecap = /\b(recap|summary|digest|総集編)\b/i.test(t);
    const isSpecial = /\b(ova|oav|special|extra|ona)\b/i.test(t);

    // Part / Cour parsing (parse this first so we know if trailing number is part-related)
    let partNumber = null;
    const pm = t.match(/\bpart\s*(\d+)\b/i) || t.match(/\bcour\s*(\d+)\b/i)
            || t.match(/\b(\d+)(?:st|nd|rd|th)\s+(?:part|cour)\b/i);
    if (pm) partNumber = parseInt(pm[1], 10);

    // Season parsing
    let seasonNumber = null;
    const sm = t.match(/\bseason\s*(\d+)\b/i) || t.match(/\b(\d+)(?:st|nd|rd|th)\s*season\b/i) || t.match(/第\s*(\d+)\s*[季期]/);
    if (sm) {
      seasonNumber = parseInt(sm[1], 10);
    } else if (/\b(second|2nd)\s+season\b/i.test(t)) {
      seasonNumber = 2;
    } else if (/\b(third|3rd)\s+season\b/i.test(t)) {
      seasonNumber = 3;
    } else if (/\b(fourth|4th)\s+season\b/i.test(t)) {
      seasonNumber = 4;
    } else if (/\b(fifth|5th)\s+season\b/i.test(t)) {
      seasonNumber = 5;
    } else if (/\b(sixth|6th)\s+season\b/i.test(t)) {
      seasonNumber = 6;
    } else {
      // Check trailing Roman numerals
      // A closing X is part of a name (Triage X, Gundam X, To Be Hero X), never a tenth season.
      const romanMatch = t.match(/\b(ii|iii|iv|v|vi|vii|viii|ix)$/i) || t.match(/\bseason\s+(x)$/i);
      if (romanMatch) {
        const table = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
        seasonNumber = table[romanMatch[1].toLowerCase()] || null;
      } else {
        // Check trailing bare numbers: must not be preceded by part/cour/ep/episode/v/vol/volume/movie/recap/special
        const trailingNumMatch = t.match(/\b(\d{1,2})$/);
        if (trailingNumMatch) {
          const num = parseInt(trailingNumMatch[1], 10);
          const context = t.substring(0, trailingNumMatch.index).trim();
          const isPartOrEp = /\b(part|cour|episode|ep|v|vol|volume|movie|recap|special)\s*$/i.test(context);
          // Years ('98), decimals (9.5), fractions (22/7), ranges (17-26) and
          // an opponent (vs Genius 10) and anything past 20 (Area 88) belong to the name.
          const isNamePart = num > 20 || /(?:['’]|\d\s*[./-]|\bno\.)$|\bvs\b/i.test(context);
          if (!isPartOrEp && !isNamePart) {
            seasonNumber = num;
          }
        }
      }
    }

    const diamond = diamondEntryScope({ title });
    if (diamond) {
      seasonNumber = diamond.seasonNumber;
      partNumber = diamond.partNumber;
    }

    // Arc parsing
    let arcName = null;
    const arcMatches = [
      title.match(/:\s*([^:]+?)\s*Arc\b/i),
      title.match(/\b([^:]+?)\s+Arc\b/i),
      title.match(/-\s*([^:-]+?)\s*Arc\b/i),
      title.match(/\b(shibuya\s+incident|hashira\s+training|entertainment\s+district|mugen\s+train|swordsmith\s+village)\b/i)
    ];
    
    for (const m of arcMatches) {
      if (m) {
        arcName = (m[1] || m[0]).trim();
        // Capitalize first letter of each word
        arcName = arcName.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
        break;
      }
    }

    return { seasonNumber, partNumber, isFinalSeason, isFinalChapters, isRecap, isSpecial, arcName };
  }

  // A "Final Season" with no number in its title is, by definition, after every
  // numbered one. Large rather than Infinity so it survives arithmetic and JSON.
  const FINAL_SEASON_SORT = 9000;

  function determineGroup(item, existingGroups, currentMaxSeason, isStandalone = false) {
    if (item.displaySeasonTitle) {
      return { groupId: `season-${item.seasonNumber}${item.partNumber ? `-part-${item.partNumber}` : ""}`,
        groupTitle: item.displaySeasonTitle, seasonNumber: item.seasonNumber,
        partNumber: item.partNumber, groupType: TYPE_MAIN };
    }
    // 1. Movies, Specials, Recaps get their own broad groups if they don't have season markers
    if (item.type === TYPE_MOVIE && !item.seasonNumber) {
      return { groupId: 'movies', groupTitle: 'Movies', groupType: TYPE_MOVIE };
    }
    if (item.type === TYPE_RECAP) {
      return { groupId: 'recaps', groupTitle: 'Recaps / Summaries', groupType: TYPE_RECAP };
    }
    if (item.type === TYPE_SPECIAL && !item.seasonNumber && !item.isFinalChapters) {
      return { groupId: 'specials-ovas', groupTitle: 'OVAs / Specials', groupType: TYPE_SPECIAL };
    }

    // 2. Main content grouping
    let sNum = item.seasonNumber;
    let pNum = item.partNumber;
    let baseTitle = "";

    if (item.isFinalChapters) {
      // Sorts after every numbered season. It used to default to 4, which is only
      // right for Attack on Titan - the franchise this grouping was written
      // against. My Hero Academia's Final Season is the 8th, so a default of 4 put
      // it between Season 4 and Season 5 in the picker.
      sNum = sNum || FINAL_SEASON_SORT;
      baseTitle = "Final Season: Final Chapters";
      if (pNum) baseTitle += ` Part ${pNum}`;
      return { groupId: `final-chapters-${pNum || 1}`, groupTitle: baseTitle, seasonNumber: sNum, partNumber: pNum || 3, groupType: TYPE_MAIN };
    }

    if (item.isFinalSeason) {
      sNum = sNum || FINAL_SEASON_SORT;
      baseTitle = "Final Season";
      if (pNum) {
        return { groupId: `final-season-part-${pNum}`, groupTitle: `Final Season Part ${pNum}`, seasonNumber: sNum, partNumber: pNum, groupType: TYPE_MAIN };
      }
      return { groupId: 'final-season', groupTitle: 'Final Season', seasonNumber: sNum, partNumber: null, groupType: TYPE_MAIN };
    }

    if (sNum) {
      baseTitle = `Season ${sNum}`;
      if (pNum) {
        return { groupId: `season-${sNum}-part-${pNum}`, groupTitle: `Season ${sNum} Part ${pNum}`, seasonNumber: sNum, partNumber: pNum, groupType: TYPE_MAIN };
      }
      if (item.arcName) {
        return { groupId: `season-${sNum}-arc-${item.arcName.toLowerCase().replace(/\s+/g, '-')}`, groupTitle: `Season ${sNum}: ${item.arcName}`, seasonNumber: sNum, partNumber: null, groupType: TYPE_MAIN };
      }
      return { groupId: `season-${sNum}`, groupTitle: `Season ${sNum}`, seasonNumber: sNum, partNumber: null, groupType: TYPE_MAIN };
    }

    if (item.arcName) {
       return { groupId: `arc-${item.arcName.toLowerCase().replace(/\s+/g, '-')}`, groupTitle: `${item.arcName} Arc`, groupType: TYPE_MAIN };
    }

    // A bare "Part N" / "Cour N" (N >= 2) with NO explicit season number is the
    // next cour of the CURRENT season, not a brand-new season — e.g. Dr. STONE
    // "New World Part 2" or "Science Future Cour 2/3". Attaching it to the
    // current season keeps split-cour shows from inflating into Season 5/6/7.
    // (The base cour, which has no part number, created the current season just
    // before this; the relabel pass below renumbers them Part 1/2/3.)
    if (pNum && pNum >= 2 && existingGroups.some((g) => g.type === TYPE_MAIN)) {
      const baseSeason = currentMaxSeason || 1;
      return { groupId: `season-${baseSeason}-part-${pNum}`, groupTitle: `Season ${baseSeason} Part ${pNum}`, seasonNumber: baseSeason, partNumber: pNum, groupType: TYPE_MAIN };
    }

    // Fallback: If no markers but it's main type, it's likely Season 1 or the "Next" season
    // Check if it should be merged into the last main group if it aired very close? 
    // No, better to keep it as a new "Season" if it's a separate entry in AniList SEQUEL chain.
    
    // A single-entry anime is still Season 1. Keeping that label explicit makes
    // the selector, watch route and saved progress use the same vocabulary.
    const isOnlyMain = !existingGroups.some(g => g.type === TYPE_MAIN);
    if (isOnlyMain) {
       if (isStandalone) {
         return { groupId: 'season-1', groupTitle: 'Season 1', seasonNumber: 1, groupType: TYPE_MAIN };
       }
       return { groupId: 'season-1', groupTitle: 'Season 1', seasonNumber: 1, groupType: TYPE_MAIN };
    }

    // Incremental fallback for SEQUELs that don't have a season number in title
    const nextSeason = currentMaxSeason + 1;
    return { groupId: `season-${nextSeason}`, groupTitle: `Season ${nextSeason}`, seasonNumber: nextSeason, groupType: TYPE_MAIN };
  }

  // ── One row per work ───────────────────────────────────────────────────────
  // The groups above carry the season numbers that routes, progress and providers
  // use, and they stay as they are. To choose what to watch, a film is a film and
  // not one of "Movies": every entry of a group gets its own row.
  const isSeries = (item) => /^TV$/i.test(item.format || "") && Number(item.episodeCount || item.episodes) >= 8
    || /^ONA$/i.test(item.format || "") && item.mainline !== false
    && Number(item.episodeCount || item.episodes) >= 6
    && (Number(item.duration) ? Number(item.duration) >= 15 : Number(item.episodeCount || item.episodes) >= 10);

  function workType(item, group) {
    if (group.type === TYPE_RECAP) return TYPE_RECAP;
    if (/^MOVIE$/i.test(item.format || "")) return TYPE_MOVIE;
    if (group.type !== TYPE_MAIN) return isSeries(item) ? TYPE_MAIN : TYPE_SPECIAL;
    const extra = /^(OVA|SPECIAL)$/i.test(item.format || "");
    return extra && group.items.some((other) => /^(TV|TV_SHORT|ONA)$/i.test(other.format || "")) ? TYPE_SPECIAL : TYPE_MAIN;
  }

  function separateWorks(groups) {
    return (groups || []).flatMap((group, slot) => {
      const items = group.items || [];
      if (!items.length || items.some((item) => jojoEntryScope(item))) return [{ ...group, slot }];
      return items.map((item) => ({
        ...group,
        slot,
        items: [item],
        type: workType(item, group),
        groupEpisodeCount: group.episodeCount,
        episodeCount: items.length > 1 ? (item.episodeCount || Number(item.episodes) || 0) : group.episodeCount,
        yearStart: items.length > 1 ? (item.seasonYear || item.startDate?.year || item.yearStart || null) : group.yearStart
      }));
    });
  }

  // Two accounts of one franchise (the relations baked with the catalogue, and the
  // ones read live): the seasons come from the one that knows more of them, and the
  // films and OVAs only the other one has join them. `live` wins a draw of seasons
  // when it has more in all.
  function joinAccounts(live, baked) {
    const known = (list) => (list || []).flatMap((row) => row.items || [row]);
    const seasons = (list) => known((list || []).filter((row) => !row.type || row.type === TYPE_MAIN)).length;
    const base = known(live).length > known(baked).length && seasons(live) >= seasons(baked) ? live : (known(baked).length ? baked : live);
    const ids = new Set(known(base).flatMap((item) => [item.anilistId && `a${item.anilistId}`, item.malId && `m${item.malId}`]).filter(Boolean));
    const isNew = (item) => (item.anilistId || item.malId) && !ids.has(`a${item.anilistId}`) && !ids.has(`m${item.malId}`);
    const extras = (base === live ? baked : live) || [];
    return [...(base || []), ...extras.flatMap((row) => {
      if (!row.type || row.type === TYPE_MAIN) return [];
      if (!row.items) return isNew(row) ? [row] : [];
      const items = row.items.filter(isNew);
      return items.length ? [{ ...row, items }] : [];
    })];
  }

  const SEASON_WORDS = /^[\s:;,.\-–—~!?°'’"()[\]]*(?:(?:the\s+)?(?:(?:season|part|cour)\s*\d+|\d+(?:st|nd|rd|th)\s+(?:season|part|cour)|i{1,3}|iv|v|vi{1,3}|ix|x|\d{1,2}|tv|movie)[\s:;,.\-–—()]*)*$/i;

  // When a work came out: the day, or the middle of its year.
  function releasedAt(item = {}) {
    const { year, month, day } = item.startDate || {};
    return Number(item.startedAt) || (year && month ? Date.UTC(year, month - 1, day || 1) : 0);
  }

  // What a title adds to the name of its series: "Kimetsu no Yaiba: Yuukaku-hen"
  // is "Yuukaku-hen" in the list of Kimetsu no Yaiba. "" when it adds nothing.
  function ownName(title, baseTitle) {
    const clean = String(title || "").replace(/\s*\(TV\)\s*$/i, "").trim();
    const key = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const words = clean.split(/\s+/);
    const base = String(baseTitle || "").replace(/\s*\(TV\)\s*$/i, "").trim().split(/\s+/);
    let shared = 0;
    while (shared < words.length && shared < base.length && key(words[shared]) === key(base[shared])) shared++;
    const rest = words.slice(shared).join(" ");
    if (shared && SEASON_WORDS.test(rest)) return "";
    // "… IV: Shin Shou Meikyuu-hen": the number goes, the name stays.
    const [, numbered = ""] = shared === base.length
      && rest.match(/^(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|i{1,3}|iv|vi{0,3}|ix|x|\d{1,2})\s*[:\-–—]\s*(.+)$/i) || [];
    if (numbered.replace(/[^\p{L}\p{N}]/gu, "").length > 2) return numbered.trim();
    const parted = shared && (/[:;\-–—]$/.test(words[shared - 1]) || /^[-–—:~[(]/.test(rest)
      || (shared === base.length && /^movie\b/i.test(rest)));
    if (!parted) return clean;
    const name = rest.replace(/^movie\s*[:\-–—]\s*/i, "").replace(/^[\s:;~\-–—]+/, "").trim();
    return name.replace(/[^\p{L}\p{N}]/gu, "").length > 2 ? name : clean;
  }

  // The rows in the order they came out, each with its kind and two names: the
  // number of the season, when it is really its own, and what it is called.
  function describeWorks(rows, titleOf = (row) => row.entryTitle || row.sourceTitle || row.title) {
    const when = (row) => Number(row.startedAt) || (row.year ? Date.UTC(row.year, 6, 1) : Infinity);
    const sorted = rows.map((row, index) => ({ row, index }))
      .sort((a, b) => (when(a.row) - when(b.row) || 0) || a.index - b.index).map(({ row }) => row);
    const main = (row) => !row.type || row.type === TYPE_MAIN;
    // The parts of one season keep the order of their numbers, whatever their dates say.
    sorted.forEach((row, index) => {
      if (!main(row) || !Number(row.part)) return;
      for (let next = index + 1; next < sorted.length; next++) {
        const other = sorted[next];
        if (main(other) && other.season === sorted[index].season && Number(other.part) < Number(sorted[index].part)) {
          [sorted[index], sorted[next]] = [other, sorted[index]];
        }
      }
    });
    const baseTitle = titleOf(sorted.find(main) || sorted[0] || {});
    const counts = {};
    const described = sorted.map((row) => {
      const title = titleOf(row);
      const name = ownName(title, baseTitle);
      const label = String(row.title || "");
      if (!main(row)) {
        const word = row.type === TYPE_MOVIE ? "Movie" : row.type === TYPE_RECAP ? "Recap"
          : /^OVA$/i.test(row.format || "") ? "OVA" : "Special";
        counts[word] = (counts[word] || 0) + 1;
        return { ...row, kind: row.type, number: "", name: name || title, word, place: counts[word] };
      }
      const [, numbered = "", named = ""] = label.match(/^(Season \d+(?: Part \d+)?)(?:\s*[:–-]\s*(.+))?$/) || [];
      if (named) return { ...row, kind: TYPE_MAIN, number: numbered, name: named };
      // Two with one number: it belongs to the one whose title says it, or to the first.
      const twins = numbered ? sorted.filter((other) => main(other) && other.title === row.title) : [row];
      const owner = twins.find((other) => hasExplicitSeasonMarker(titleOf(other)) && titleOf(other).startsWith(baseTitle.split(/\s+/)[0]) && !ownName(titleOf(other), baseTitle)) || twins[0];
      if (!numbered || owner !== row) {
        return { ...row, kind: TYPE_MAIN, number: "", name: nameFinal(row, sorted) || name || title || label };
      }
      // "MF Ghost 2nd Season" is the third of Initial D by no count of its own.
      const [, ordinal, plain] = name.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b|\bseason\s*(\d+)\b/i) || [];
      if ((ordinal || plain) && Number(ordinal || plain) !== Number(row.season)) return { ...row, kind: TYPE_MAIN, number: "", name };
      return { ...row, kind: TYPE_MAIN, number: numbered, name: name === title && sorted.find(main) === row ? "" : name };
    }).map((row) => row.word && counts[row.word] === 1 ? { ...row, place: 0 } : row);

    // A count that goes back (Season 3, then Season 2) says nothing: the names do.
    const numbers = described.filter((row) => row.kind === TYPE_MAIN && row.number).map((row) => Number(row.number.match(/\d+/)[0]));
    const climbs = numbers.every((number, index) => !index || number >= numbers[index - 1]);
    // Where the others go by a whole title of their own, the first one does too.
    const ownTitles = described.some((row) => row.kind === TYPE_MAIN && row.name && row.name === titleOf(row) && row.name !== baseTitle);
    return described.map((row) => {
      if (row.kind !== TYPE_MAIN) return row;
      const name = row.name || (ownTitles && titleOf(row) === baseTitle ? baseTitle : "");
      return { ...row, name, number: climbs || !name ? row.number : "" };
    });
  }

  // "Final Season Part 2" is a name of its own, when the title says final too and
  // no other entry has the same.
  function nameFinal(row, rows) {
    const label = String(row.title || "");
    return /^final/i.test(label) && /final season|kanketsu/i.test(`${row.entryTitle || ""} ${row.sourceTitle || ""}`)
      && rows.filter((other) => other.title === label).length === 1 ? label : "";
  }

  return {
    normalizeFranchise,
    separateWorks,
    describeWorks,
    releasedAt,
    joinAccounts,
    ownName,
    parseTitle,
    jojoEntryScope,
    diamondEntryScope,
    scopeJojoEpisodes
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = SeasonNormalization;
}
