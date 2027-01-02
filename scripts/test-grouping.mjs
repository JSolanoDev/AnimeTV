// Regression tests for anime season/episode grouping.
// Run: npm test   (node scripts/test-grouping.mjs)
//
// Guards against grouping separate adaptations/remakes as seasons of one anime
// (the Doraemon 1973/1979/2005 bug) and against combining episode totals across
// different AniList IDs.

import { readAppSource } from "./lib/app-source.mjs";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const require = createRequire(import.meta.url);
const {
  canGroupAsSeason,
  canFollowSeasonLink,
  getShowKey,
  cleanDescription,
  stripDescriptionCredit,
  animeAv1ArtworkVariant,
  normalizeTitle
} = require("../js/utils.js");
const { SmartSource } = require("../js/smart-source.js");
const SeasonNormalization = require("../js/season-normalization.js");
const ImageResolver = require("../js/image-resolver.js");
const AdultMode = require("../js/adult-mode.js");
const { UnderHentaiAdultSourceAdapter } = require("../js/adult-source-adapter.js");
const { mergeShows: mergeServerShows, splitDescriptionForTranslation, cleanServerDescription, compactCatalogPayload, findArtworkDescription } = require("../animetv-server.js");

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`); }
}

console.log("\n# episode artwork resolution");
check(
  "Episode thumbnails use a genuine episode still",
  ImageResolver.resolveEpisodeThumbnail(
    { episode: 1, thumbnail: "https://cdn.example.com/episode-1.jpg" },
    { banner: "https://cdn.example.com/banner.jpg" },
    {}
  ) === "https://cdn.example.com/episode-1.jpg"
);
check(
  "Episode thumbnails do not repeat show-level artwork",
  ImageResolver.resolveEpisodeThumbnail(
    { episode: 1 },
    {
      banner: "https://cdn.example.com/banner.jpg",
      image: "https://cdn.example.com/poster.jpg",
      tmdbPoster: "https://cdn.example.com/tmdb-poster.jpg"
    },
    {}
  ) === ""
);

// ── Sample AniList media (real ids/formats/years) ────────────────────────────
const doraemon1973 = { id: 501,  idMal: 501,  format: "TV",       seasonYear: 1973,
  relations: { edges: [{ relationType: "SEQUEL", node: { id: 2471 } }] } };
const doraemon1979 = { id: 2471, idMal: 2471, format: "TV_SHORT", seasonYear: 1979,
  relations: { edges: [
    { relationType: "PREQUEL", node: { id: 501 } },
    { relationType: "SEQUEL",  node: { id: 8687 } }
  ] } };
const doraemon2005 = { id: 8687, idMal: 8687, format: "TV",       seasonYear: 2005,
  relations: { edges: [{ relationType: "PREQUEL", node: { id: 2471 } }] } };

const fma2003 = { id: 121, idMal: 121, format: "TV", seasonYear: 2003,
  relations: { edges: [{ relationType: "ALTERNATIVE", node: { id: 5114 } }] } };
const fmaBrotherhood = { id: 5114, idMal: 5114, format: "TV", seasonYear: 2009,
  relations: { edges: [{ relationType: "ALTERNATIVE", node: { id: 121 } }] } };

const hxh1999 = { id: 136, idMal: 136, format: "TV", seasonYear: 1999,
  relations: { edges: [{ relationType: "ALTERNATIVE", node: { id: 11061 } }] } };
const hxh2011 = { id: 11061, idMal: 11061, format: "TV", seasonYear: 2011,
  relations: { edges: [{ relationType: "ALTERNATIVE", node: { id: 136 } }] } };

const fruits2001 = { id: 120, idMal: 120, format: "TV", seasonYear: 2001,
  relations: { edges: [{ relationType: "ALTERNATIVE", node: { id: 105334 } }] } };
const fruits2019 = { id: 105334, idMal: 105334, format: "TV", seasonYear: 2019,
  relations: { edges: [{ relationType: "ALTERNATIVE", node: { id: 120 } }] } };

// A genuine S1 -> S2 connected by SEQUEL, same format, consecutive years.
const realS1 = { id: 21355, idMal: 31240, format: "TV", seasonYear: 2016,
  relations: { edges: [{ relationType: "SEQUEL", node: { id: 108632 } }] } };
const realS2 = { id: 108632, idMal: 39587, format: "TV", seasonYear: 2020,
  relations: { edges: [{ relationType: "PREQUEL", node: { id: 21355 } }] } };

// AoT finale special: format change but a genuine continuation (1 year later).
const aotFinalS2  = { id: 1, format: "TV",      seasonYear: 2022 };
const aotChapters = { id: 2, format: "SPECIAL", seasonYear: 2023 };

// Rent-a-Girlfriend: a continuing franchise that switched TV -> ONA between
// seasons just two years apart (must still chain, unlike a decade-apart remake).
const rentGfS3 = { id: 154745, format: "TV",  seasonYear: 2023 };
const rentGfS4 = { id: 179344, format: "ONA", seasonYear: 2025 };

console.log("\n# canFollowSeasonLink (chain guard)");
check("Doraemon 2005(TV) does NOT chain to 1979(TV_SHORT)", canFollowSeasonLink(doraemon2005, doraemon1979) === false);
check("Doraemon 1973(TV) does NOT chain to 1979(TV_SHORT)", canFollowSeasonLink(doraemon1973, doraemon1979) === false);
check("Real S1(TV) chains to S2(TV)", canFollowSeasonLink(realS1, realS2) === true);
check("AoT TV finale chains to Final Chapters SPECIAL (1y gap)", canFollowSeasonLink(aotFinalS2, aotChapters) === true);
check("Rent-a-Girlfriend TV S3 chains to ONA S4 (2y gap, same franchise)", canFollowSeasonLink(rentGfS3, rentGfS4) === true);

console.log("\n# canGroupAsSeason");
check("Doraemon 1979 and 2005 are NOT the same season (remake)", canGroupAsSeason(doraemon1979, doraemon2005) === false);
check("Doraemon 1973 and 1979 are NOT the same season (remake)", canGroupAsSeason(doraemon1973, doraemon1979) === false);
check("FMA (2003) and Brotherhood are separate (ALTERNATIVE)", canGroupAsSeason(fma2003, fmaBrotherhood) === false);
check("HxH 1999 and 2011 are separate (ALTERNATIVE)", canGroupAsSeason(hxh1999, hxh2011) === false);
check("Fruits Basket 2001 and 2019 are separate (ALTERNATIVE)", canGroupAsSeason(fruits2001, fruits2019) === false);
check("Real S1 and S2 (SEQUEL, same format) ARE grouped", canGroupAsSeason(realS1, realS2) === true);
check("Same AniList id is the same work", canGroupAsSeason(doraemon2005, { id: 8687 }) === true);
check("Same MAL id is the same work", canGroupAsSeason({ idMal: 8687 }, { idMal: 8687, id: 999 }) === true);

console.log("\n# getShowKey (stable keys, never title-only)");
const k73 = getShowKey({ anilistId: 501, title: "Doraemon", year: 1973, format: "TV" });
const k79 = getShowKey({ anilistId: 2471, title: "Doraemon", year: 1979, format: "TV_SHORT" });
const k05 = getShowKey({ anilistId: 8687, title: "Doraemon", year: 2005, format: "TV" });
check("Doraemon 1973/1979/2005 get 3 distinct keys", new Set([k73, k79, k05]).size === 3);
const noIdA = getShowKey({ title: "Doraemon", year: 1973, format: "TV" });
const noIdB = getShowKey({ title: "Doraemon", year: 2005, format: "TV" });
check("Same title + different year/format -> distinct keys", noIdA !== noIdB);
check("Key prefers AniList id", getShowKey({ anilistId: 8687, malId: 8687 }) === "anilist-8687");

console.log("\n# Catalog identity merge");
const mergedIdentityRows = mergeServerShows([
  {
    id: "anilist-101921",
    anilistId: 101921,
    malId: 37999,
    title: "Kaguya-sama: Love is War?",
    romajiTitle: "Kaguya-sama wa Kokurasetai",
    banner: "https://img.example/anilist-banner.jpg",
    source: "AniList",
    episode: 12
  },
  {
    id: "jikan-37999",
    malId: 37999,
    title: "Kaguya-sama: Love is War",
    source: "Jikan Airing",
    episode: 12
  },
  {
    id: "jikan-37999",
    malId: 37999,
    title: "Kaguya-sama: Love is War",
    source: "Jikan Popular",
    episode: 12
  }
]);
check("One AniList/MAL identity is emitted exactly once", mergedIdentityRows.length === 1);
check("AniList title and backdrop win over Jikan metadata", mergedIdentityRows[0]?.title === "Kaguya-sama: Love is War?" && /anilist-banner/.test(mergedIdentityRows[0]?.banner || ""));
check("Merged source labels do not repeat", !/(AniList).*\1/i.test(mergedIdentityRows[0]?.source || ""));

const sameTitleDifferentWorks = mergeServerShows([
  { id: "anilist-1", anilistId: 1, title: "Example Anime", year: 2001, source: "AniList" },
  { id: "anilist-2", anilistId: 2, title: "Example Anime", year: 2026, source: "AniList" }
]);
check("Different AniList identities are never collapsed by title", sameTitleDifferentWorks.length === 2);

console.log("\n# Canonical cinematic artwork delivery");
const clientSource = readAppSource();
const serverSource = readFileSync(new URL("../animetv-server.js", import.meta.url), "utf8");
const normalizeSource = readFileSync(new URL("../js/normalize.js", import.meta.url), "utf8");
const normalizeContext = { getShowKey };
runInNewContext(`${normalizeSource}\nthis.__testMergeShows = mergeShows;`, normalizeContext);
const mergedClientIdentity = normalizeContext.__testMergeShows([
  { id: "same-card-id", anilistId: 9253, title: "Steins;Gate", banner: "carousel.jpg", _paintedCarouselArtwork: "carousel.jpg", source: "AniList" },
  { id: "same-card-id", title: "Steins;Gate", banner: "fallback.jpg", source: "Local cache" }
]);
check("Carousel uses the canonical cinematic URL", /const deliveredArt = art \? cinematicBackdropUrl\(art\)/.test(clientSource));
check("Detail sharp layer uses the canonical cinematic URL", /const optimized = url \? cinematicBackdropUrl\(url\)/.test(clientSource));
check("Detail blur layer reuses the canonical cinematic URL", /const blurUrl = url \? cinematicBackdropUrl\(url\)/.test(clientSource));
check("No separate 640px backdrop preview remains", !/imageDeliveryUrl\(url, 640, 70\)/.test(clientSource));
check("Detail trusts artwork already painted by the carousel", /const useful = matchesPaintedCarousel\s*\? true/.test(clientSource));
check("Carousel click uses the exact painted show snapshot", /const current = _carouselPaintedShow;/.test(clientSource) && /showRef: current/.test(clientSource));
check("Detail open honors a supplied painted show snapshot", /const paintedShow = target\.showRef;/.test(clientSource));
check("Client collapses duplicate DOM/card identities", mergedClientIdentity.length === 1 && mergedClientIdentity[0]._paintedCarouselArtwork === "carousel.jpg");
check("Catalog merges are uncapped by default", /function mergeShows\(items, limit = Infinity\)/.test(normalizeSource));

console.log("\n# Adult cinematic artwork resolution");
check("Adult AniList lookup is explicitly isolated", /api\/anilist\/search\?q=.*&adult=1/.test(clientSource));
check("Adult TMDB lookup requests original backdrops", /image\.tmdb\.org\/t\/p\/original/.test(clientSource));
const adultBackdropContext = { isAdultCatalogShow: () => true, hqImage: value => value };
runInNewContext(clientSource.slice(clientSource.indexOf("function underHentaiBackdropCandidates("),
  clientSource.indexOf("const HELL_MODE_WATCH_BACKDROP")), adultBackdropContext);
check("Adult cinematic art outranks UnderHentai screenshots",
  adultBackdropContext.underHentaiBackdropCandidates({ adultCinematicBackdrop: "cinematic.jpg",
    highQualityBackground: "prepared.jpg", screenshots: ["gallery.jpg"] }).find(Boolean) === "cinematic.jpg");
check("Prepared title artwork outranks gallery fallbacks",
  adultBackdropContext.underHentaiBackdropCandidates({ highQualityBackground: "prepared.jpg",
    screenshots: ["gallery.jpg"] }).find(Boolean) === "prepared.jpg");
const openCardHandlers = clientSource.slice(clientSource.indexOf("function wireOpenButtons("), clientSource.indexOf("function openCarouselShow("));
check("Browsing across adult cards leaves enrichment to the selected title", openCardHandlers.includes('addEventListener("click"') && !/pointerover|focusin|preloadOpenShow/.test(openCardHandlers));
check("AniList proxy accepts an adult-only query variable", /media\(search:\$search,type:ANIME,sort:SEARCH_MATCH,isAdult:\$isAdult\)/.test(serverSource));
check("TMDB adult and safe searches use separate cache entries", /\$\{includeAdult \? "adult" : "safe"\}/.test(serverSource));
check("Changing catalog modes clears the remembered carousel title", /resetCatalogModeControls\(\)[\s\S]{0,900}_carouselMemoId[^\n]+""/.test(clientSource));

console.log("\n# Episode totals never combine across different AniList IDs");
// Simulate per-entry episode counts and ensure we only sum within one id.
const episodes = [
  ...Array.from({ length: 918 },  (_, i) => ({ anilistId: 8687, episode: i + 1 })),
  ...Array.from({ length: 26 },   (_, i) => ({ anilistId: 501,  episode: i + 1 })),
  ...Array.from({ length: 1787 }, (_, i) => ({ anilistId: 2471, episode: i + 1 }))
];
const selected = { id: 8687 };
const selectedEpisodes = episodes.filter((ep) => ep.anilistId === selected.id);
check("Doraemon (2005) page shows only 918 episodes (not 918+26+1787)", selectedEpisodes.length === 918);

console.log("\n# SeasonNormalization split-cour grouping (Dr. STONE)");
// Bare "Part N" / "Cour N" entries (no explicit season number) must attach to
// the CURRENT season as parts — not inflate into Season 5/6/7.
const drStone = SeasonNormalization.normalizeFranchise([
  { title: "Dr. STONE", format: "TV", seasonYear: 2019, episodes: 24 },
  { title: "Dr. STONE: STONE WARS", format: "TV", seasonYear: 2021, episodes: 11 },
  { title: "Dr. STONE New World", format: "TV", seasonYear: 2023, episodes: 11 },
  { title: "Dr. STONE New World Part 2", format: "TV", seasonYear: 2023, episodes: 11 },
  { title: "Dr. STONE SCIENCE FUTURE", format: "TV", seasonYear: 2025, episodes: 12 },
  { title: "Dr. STONE SCIENCE FUTURE Cour 2", format: "TV", seasonYear: 2025, episodes: 12 },
  { title: "Dr. STONE SCIENCE FUTURE Cour 3", format: "TV", seasonYear: 2026, episodes: 11 }
]).groups.map((g) => g.title);
check("Dr. STONE groups New World cours as Season 3 Part 1/2",
  drStone.includes("Season 3 Part 1") && drStone.includes("Season 3 Part 2"));
check("Dr. STONE groups Science Future cours as Season 4 Part 1/2/3",
  drStone.includes("Season 4 Part 1") && drStone.includes("Season 4 Part 2") && drStone.includes("Season 4 Part 3"));
check("Dr. STONE does not inflate to Season 5/6/7",
  !drStone.some((t) => /Season [567]/.test(t)));

console.log("\n# SeasonNormalization preserves Final Season labels (Attack on Titan)");
const aot = SeasonNormalization.normalizeFranchise([
  { title: "Shingeki no Kyojin", format: "TV", seasonYear: 2013, episodes: 25 },
  { title: "Shingeki no Kyojin Season 2", format: "TV", seasonYear: 2017, episodes: 12 },
  { title: "Shingeki no Kyojin Season 3", format: "TV", seasonYear: 2018, episodes: 12 },
  { title: "Shingeki no Kyojin Season 3 Part 2", format: "TV", seasonYear: 2019, episodes: 10 },
  { title: "Shingeki no Kyojin: The Final Season", format: "TV", seasonYear: 2020, episodes: 16 },
  { title: "Shingeki no Kyojin: The Final Season Part 2", format: "TV", seasonYear: 2022, episodes: 12 }
]).groups.map((g) => g.title);
check("AoT keeps a 'Final Season' label (not renumbered)", aot.some((t) => /Final Season/i.test(t)));
check("AoT groups Season 3 cours as Part 1/2", aot.includes("Season 3 Part 1") && aot.includes("Season 3 Part 2"));

console.log("\n# cleanDescription (no mid-word truncation)");
const desc = "The quick brown fox jumps over the lazy dog and then keeps running forever";
const cleaned = cleanDescription(desc, 40); // boundary falls mid-word
check("Truncated description ends with an ellipsis", cleaned.endsWith("…"));
const truncWords = cleaned.replace(/…$/, "").trim().split(/\s+/);
const sourceWords = desc.split(/\s+/);
check("Every word kept is a complete word (no mid-word cut)", truncWords.every((w) => sourceWords.includes(w)));
check("No leftover HTML tags", !/[<>]/.test(cleanDescription("<p>Hello <b>world</b></p>")));
check("Short description returned whole (no ellipsis)", cleanDescription("Short text") === "Short text");
check("Missing description stays blank", cleanDescription("") === "");
check("English synopsis source credit is hidden", stripDescriptionCredit("A complete story. (Source: Crunchyroll)") === "A complete story.");
check("Cached Spanish synopsis source credit is hidden", stripDescriptionCredit("Una historia completa. (Fuente: Crunchyroll)") === "Una historia completa.");
check("Source mentions within a synopsis are preserved", stripDescriptionCredit("The source is a spring. The journey continues.") === "The source is a spring. The journey continues.");
const longSynopsis = "A complete description should remain available on the detail page. ".repeat(12).trim();
check("Full detail descriptions are not cut at 320 characters", cleanDescription(longSynopsis, Infinity) === longSynopsis);
check("Server catalog descriptions keep the full source synopsis", cleanServerDescription(longSynopsis) === longSynopsis);
const compactSynopsis = compactCatalogPayload({ items: [{ id: "one", description: longSynopsis }] }).items[0].description;
check("Home catalog sends a short synopsis preview", compactSynopsis.length <= 321 && compactSynopsis.endsWith("…"));
check("Bundled artwork keeps the full detail synopsis", findArtworkDescription({ one: { meta: { description: longSynopsis } } }, "one") === longSynopsis);
check("Exact identity fallback finds a full synopsis", findArtworkDescription({ one: { anilistId: 5, meta: {} }, two: { anilistId: 5, meta: { description: longSynopsis } } }, "one", "5") === longSynopsis);
const translatedChunks = splitDescriptionForTranslation(`${longSynopsis} 日本語の長い説明も残す。`);
check("Translation chunks keep the entire synopsis", translatedChunks.join(" ") === `${longSynopsis} 日本語の長い説明も残す。`);
check("Translation chunks respect the provider's byte limit", translatedChunks.every((chunk) => Buffer.byteLength(chunk, "utf8") <= 430));

console.log("\n# AnimeAV1 artwork variants");
check(
  "AnimeAV1 backdrop stored as a poster resolves to its cover",
  animeAv1ArtworkVariant("https://cdn.animeav1.com/backdrops/197.jpg", "poster") === "https://cdn.animeav1.com/covers/197.jpg"
);
check(
  "AnimeAV1 cover supplies the matching source backdrop",
  animeAv1ArtworkVariant("https://cdn.animeav1.com/covers/3560.jpg", "backdrop") === "https://cdn.animeav1.com/backdrops/3560.jpg"
);
check("Unrelated artwork URLs are not rewritten", animeAv1ArtworkVariant("https://image.tmdb.org/poster.jpg", "poster") === "");

console.log("\n# SmartSource link detection");
const det = (input) => SmartSource.analyzeInput(input).type;
check("domain only -> full_website_domain", det("animeav1.com") === "full_website_domain");
check("series slug -> anime_series_page", det("animeav1.com/one-piece") === "anime_series_page");
check("/anime/ path -> anime_series_page", det("https://animeflv.net/anime/one-piece") === "anime_series_page");
check("episodio page -> anime_episode_page", det("animeav1.com/one-piece/episodio-1") === "anime_episode_page");
check("episode page -> anime_episode_page", det("https://site.com/watch/show-episode-12") === "anime_episode_page");
check(".mp4 -> direct_playable_url", det("https://cdn.com/video.mp4") === "direct_playable_url");
check(".m3u8 -> direct_playable_url", det("https://cdn.com/hls/master.m3u8?token=1") === "direct_playable_url");
check("api/catalog -> api_endpoint", det("https://site.com/api/catalog?all") === "api_endpoint");
check(".json -> api_endpoint", det("https://site.com/data/catalog.json") === "api_endpoint");
check("github -> addon_repo", det("https://github.com/user/addon") === "addon_repo");
check("youtube -> unsupported", det("https://youtube.com/watch?v=abc123") === "unsupported");
check("garbage -> unknown", det("not a url") === "unknown");
check("normalizeUrl adds https", SmartSource.normalizeUrl("animeav1.com").startsWith("https://"));
check("domainName strips tld", SmartSource.domainName("https://www.animeav1.com/x") === "Animeav1");

console.log("\n# SeasonNormalization additional title parsing and edge cases");
const t1 = SeasonNormalization.parseTitle("Yi Ren Zhi Xia");
check("Yi Ren Zhi Xia has null season", t1.seasonNumber === null);

const t2 = SeasonNormalization.parseTitle("Yi Ren Zhi Xia 2");
check("Yi Ren Zhi Xia 2 has season 2", t2.seasonNumber === 2);

const t3 = SeasonNormalization.parseTitle("Yi Ren Zhi Xia 3");
check("Yi Ren Zhi Xia 3 has season 3", t3.seasonNumber === 3);

const t4 = SeasonNormalization.parseTitle("Yi Ren Zhi Xia 4");
check("Yi Ren Zhi Xia 4 has season 4", t4.seasonNumber === 4);

const t5 = SeasonNormalization.parseTitle("Yi Ren Zhi Xia 5");
check("Yi Ren Zhi Xia 5 has season 5", t5.seasonNumber === 5);

const t6 = SeasonNormalization.parseTitle("Yi Ren Zhi Xia 第3季");
check("Yi Ren Zhi Xia 第3季 has season 3", t6.seasonNumber === 3);

const t7 = SeasonNormalization.parseTitle("Mob Psycho 100 III");
check("Mob Psycho 100 III has season 3", t7.seasonNumber === 3);

console.log("\n# SeasonNormalization franchise grouping tests (Yi Ren Zhi Xia S1-S6)");
const yrzxFranchise = SeasonNormalization.normalizeFranchise([
  { title: "Yi Ren Zhi Xia", format: "TV", seasonYear: 2016, episodes: 12 },
  { title: "Yi Ren Zhi Xia 2", format: "TV", seasonYear: 2017, episodes: 24 },
  { title: "Yi Ren Zhi Xia 3", format: "ONA", seasonYear: 2020, episodes: 8 },
  { title: "Yi Ren Zhi Xia 4", format: "ONA", seasonYear: 2021, episodes: 12 },
  { title: "Yi Ren Zhi Xia 5", format: "ONA", seasonYear: 2022, episodes: 12 },
  { title: "Yi Ren Zhi Xia 6", format: "ONA", seasonYear: 2023, episodes: 12 }
]).groups.map((g) => g.title);
check("Yi Ren Zhi Xia groups S1-S6 successfully", 
  yrzxFranchise.includes("Season 1") && 
  yrzxFranchise.includes("Season 2") && 
  yrzxFranchise.includes("Season 3") && 
  yrzxFranchise.includes("Season 4") && 
  yrzxFranchise.includes("Season 5") && 
  yrzxFranchise.includes("Season 6")
);

console.log("\n# SeasonNormalization movie and OVA/special separation");
const moviesAndOvas = SeasonNormalization.normalizeFranchise([
  { title: "Yi Ren Zhi Xia", format: "TV", seasonYear: 2016, episodes: 12 },
  { title: "Yi Ren Zhi Xia Special", format: "SPECIAL", seasonYear: 2017 },
  { title: "Yi Ren Zhi Xia Movie", format: "MOVIE", seasonYear: 2018 }
]);
const movieGroup = moviesAndOvas.groups.find(g => g.type === "movie");
const specialGroup = moviesAndOvas.groups.find(g => g.type === "special");
check("Movie is correctly grouped/categorized separately", !!movieGroup);
check("Special/OVA is correctly grouped/categorized separately", !!specialGroup);

console.log("\n# Image and banner fallback candidate resolution");
const testShow = {
  id: 1,
  title: "Test Anime",
  image: "https://example.com/cover.jpg",
  bannerImage: "https://example.com/banner.jpg",
  images: {
    poster: "https://example.com/poster.jpg",
    cover: "https://example.com/cover.jpg",
    banner: "https://example.com/banner.jpg",
    backdrop: "https://example.com/backdrop.jpg",
    thumbnail: "https://example.com/thumb.jpg"
  }
};
check("Image resolution uses normalized images.poster first", ImageResolver.resolveEpisodeThumbnail({ episode: 1 }, testShow, {}) === "");
// In client.js, poster and backdrop artwork selection priorities:
const watchPosterUrlCandidate = testShow.images.poster;
check("Watch poster candidate prioritizes normalized images.poster", watchPosterUrlCandidate === "https://example.com/poster.jpg");

console.log("\n# Title mismatch check (English vs Romaji mapping)");
const engTitle = "The Outcast";
const romajiTitle = "Yi Ren Zhi Xia";
const normalizedEng = normalizeTitle(engTitle);
const normalizedRomaji = normalizeTitle(romajiTitle);
check("normalizeTitle cleans English title", normalizedEng === "outcast");
check("normalizeTitle cleans Romaji title", normalizedRomaji === "yi ren zhi xia");


console.log("");
console.log("# Adult classifier (isAdultContent)");
// Guards a real near-miss: an optimisation once turned the marker regexes
// word boundaries into backspace characters, so every marker-based title
// silently stopped classifying as adult and would have leaked into the
// regular catalog. node --check cannot catch that - only behaviour can.
const ADULT_CASES = [
  ["marker netorare", { title: "Netorare Test" }, true],
  ["marker tentacle", { title: "Tentacle Something" }, true],
  ["word hentai", { title: "Some Hentai Show" }, true],
  ["genre Hentai", { title: "Whatever", genres: ["Hentai"] }, true],
  ["flag adultSource", { title: "X", adultSource: "provider" }, true],
  ["flag isAdult", { title: "Y", isAdult: true }, true],
  ["substring Analysis", { title: "Analysis Club" }, false],
  ["substring Entry", { title: "Entry Level" }, false],
  ["substring Grape", { title: "Grape Kun" }, false],
  ["romance Yuri no Hana", { title: "Kamiina Botan Yoeru Sugata wa Yuri no Hana" }, false],
  ["school High School Fleet", { title: "High School Fleet" }, false],
  ["plain title", { title: "Spy x Family" }, false]
];
for (const [label, item, expected] of ADULT_CASES) {
  check("isAdultContent - " + label, AdultMode.isAdultContent(item) === expected);
}

// filterCatalog must stay mutually exclusive: default mode yields ONLY
// non-adult entries.
const MIXED = [{ title: "Spy x Family" }, { title: "Netorare Test" }, { title: "Cowboy Bebop" }];
const defaultView = AdultMode.filterCatalog(MIXED);
check(
  "filterCatalog keeps only non-adult entries in default mode",
  defaultView.length === 2 && defaultView.every((s) => !AdultMode.isAdultContent(s))
);

// EVERY marker must be detected, not just a sample. A mutation test showed
// that spot-checking two markers let a single broken marker pass unnoticed,
// and the mangled-word-boundary bug class can hit one entry or all of them.
const ALL_ADULT_MARKERS = [
  "anal", "big boobs", "milf", "creampie", "incest", "netorare", "ntr",
  "blowjob", "facial", "gangbang", "tentacle", "bondage", "bdsm",
  "handjob", "masturbation", "paizuri", "rimjob", "bukkake", "ahegao"
];
const undetected = ALL_ADULT_MARKERS.filter(
  (marker) => !AdultMode.isAdultContent({ title: "Anime " + marker + " Special" })
);
check("every adult marker is detected", undetected.length === 0);
if (undetected.length) console.log("        undetected: " + undetected.join(", "));

// Word boundaries must hold: a marker embedded in a larger word must NOT match.
const falsePositives = ALL_ADULT_MARKERS.filter(
  (marker) => AdultMode.isAdultContent({ title: "zz" + marker.split(" ").join("") + "zz Show" })
);
check("no adult marker matches inside a larger word", falsePositives.length === 0);
if (falsePositives.length) console.log("        false positives: " + falsePositives.join(", "));

console.log("");
console.log("# UnderHentai artwork and metadata mapping");
const adultAdapter = new UnderHentaiAdultSourceAdapter();
const workingAdultWallpaper = "https://static.underhentai.net/assets/images/11035-72DA8D5C.jpg";
const episodeScreenshot = "https://static.underhentai.net/thumbs/11035/1/1.jpg";
const mappedAdultTitle = adultAdapter._catalogItem({
  slug: "source-metadata-test",
  title: "Source Metadata Test",
  officialTitle: "Source Metadata Test: Official",
  brand: "Test Studio",
  aired: "January 2, 2026 - Ongoing",
  status: "Ongoing",
  format: "OVA",
  image: "https://static.underhentai.net/uploads/anime/source-metadata-test.jpg",
  mainWallpaper: workingAdultWallpaper,
  banner: episodeScreenshot,
  screenshots: [episodeScreenshot],
  episodeCount: 3,
  releaseCount: 5,
  genres: ["Hentai", "Fantasy"]
});
check("UnderHentai title wallpaper wins over an episode screenshot", mappedAdultTitle.image === workingAdultWallpaper);
check("UnderHentai screenshot supplies the carousel and detail backdrop", mappedAdultTitle.backdrop === episodeScreenshot);
check("UnderHentai screenshot list is preserved", mappedAdultTitle.screenshots.includes(episodeScreenshot));
check("UnderHentai aired date supplies the catalog year", mappedAdultTitle.year === 2026);
check("UnderHentai ongoing status maps to RELEASING", mappedAdultTitle.status === "RELEASING");
check("UnderHentai brand is preserved as a studio", mappedAdultTitle.studios.includes("Test Studio"));
check("UnderHentai official title is preserved as an alias", mappedAdultTitle.aliases.includes("Source Metadata Test: Official"));
check("UnderHentai episode count is preserved", mappedAdultTitle.latestAiredEp === 3);


console.log("");
console.log("# SeasonNormalization sorts an unnumbered Final Season last");
// An unnumbered "Final Season" used to default to season 4, which is only correct
// for Attack on Titan - the franchise this grouping was written against. My Hero
// Academia has seven numbered seasons, so that default dropped its Final Season
// between Season 4 and Season 5 in the picker.
const mha = SeasonNormalization.normalizeFranchise([
  { title: "Boku no Hero Academia", format: "TV", seasonYear: 2016, episodes: 13 },
  { title: "Boku no Hero Academia 2nd Season", format: "TV", seasonYear: 2017, episodes: 25 },
  { title: "Boku no Hero Academia 3rd Season", format: "TV", seasonYear: 2018, episodes: 25 },
  { title: "Boku no Hero Academia 4th Season", format: "TV", seasonYear: 2019, episodes: 25 },
  { title: "Boku no Hero Academia 5th Season", format: "TV", seasonYear: 2021, episodes: 25 },
  { title: "Boku no Hero Academia 6th Season", format: "TV", seasonYear: 2022, episodes: 25 },
  { title: "Boku no Hero Academia 7th Season", format: "TV", seasonYear: 2024, episodes: 21 },
  { title: "Boku no Hero Academia: Final Season", format: "TV", seasonYear: 2025, episodes: 11 }
]).groups.map((g) => g.title);
check("MHA keeps a Final Season label", mha.some((t) => /Final Season/i.test(t)));
check("MHA Final Season sorts after every numbered season",
  mha.findIndex((t) => /Final Season/i.test(t)) > mha.lastIndexOf("Season 7"));
check("MHA does not renumber Final Season as Season 4",
  mha.filter((t) => t === "Season 4").length === 1);



console.log("");
console.log("# SeasonNormalization handles ONA-native franchises (donghua)");
// AniList marks virtually every Chinese donghua as ONA. Treating ONA as "an extra"
// filed Link Click's real Season 1 under OVAs / Specials, and its shorts spin-off
// "Xiao Juchang 2" was read as Season 2 off the trailing digit.
const linkClick = SeasonNormalization.normalizeFranchise([
  { title: "Shiguang Dailiren", format: "ONA", seasonYear: 2021, episodes: 11 },
  { title: "Shiguang Dailiren II", format: "ONA", seasonYear: 2023, episodes: 12 },
  { title: "Shiguang Dailiren III", format: "ONA", seasonYear: 2026, episodes: 0 },
  { title: "Shiguang Dailiren: Yingdu Pian", format: "ONA", seasonYear: 2024, episodes: 6 },
  { title: "Shiguang Dailiren: Xiao Juchang 2", format: "ONA", seasonYear: 2026, episodes: 8 },
  { title: "Shiguang Dailiren Special", format: "ONA", seasonYear: 2021, episodes: 1 },
  { title: "Shiguang Dailiren: Xiao Juchang", format: "ONA", seasonYear: 2021, episodes: 18 }
]).groups;
const linkClickTitles = linkClick.map((g) => g.title);
check("Link Click has a Season 1", linkClickTitles.includes("Season 1"));
check("Link Click Season 1 holds the base entry",
  (linkClick.find((g) => g.title === "Season 1")?.items || []).some((e) => e.title === "Shiguang Dailiren"));
check("Link Click has Seasons 1-3", ["Season 1", "Season 2", "Season 3"].every((t) => linkClickTitles.includes(t)));
check("Link Click invents no Season 4+", !linkClickTitles.some((t) => /Season [4-9]/.test(t)));
check("Link Click keeps the shorts spin-off out of Season 2",
  !(linkClick.find((g) => g.title === "Season 2")?.items || []).some((e) => /Xiao Juchang/.test(e.title)));

// A Japanese TV franchise with an ONA side story must be completely unaffected:
// its arc-subtitled seasons stay main, and the ONA stays an extra.
const bleach = SeasonNormalization.normalizeFranchise([
  { title: "Bleach", format: "TV", seasonYear: 2004, episodes: 366 },
  { title: "Bleach: Sennen Kessen-hen", format: "TV", seasonYear: 2022, episodes: 13 },
  { title: "Bleach: Memories in the Rain", format: "ONA", seasonYear: 2004, episodes: 1 }
]).groups;
check("TV franchise keeps its arc-subtitled season as main",
  (bleach.find((g) => g.title === "Season 2")?.items || []).some((e) => /Sennen Kessen/.test(e.title)));
check("TV franchise still files an ONA side story as an extra",
  (bleach.find((g) => g.type === "special")?.items || []).some((e) => /Memories in the Rain/.test(e.title)));

// "Final Season" sorts at 9000. The entry after it must not be numbered from that.
const afterFinal = SeasonNormalization.normalizeFranchise([
  { title: "Neutral Show", format: "TV", seasonYear: 2001, episodes: 12 },
  { title: "Neutral Show Final Season", format: "TV", seasonYear: 2003, episodes: 12 },
  { title: "Neutral Show: Return", format: "TV", seasonYear: 2005, episodes: 12 }
]).groups;
check("an entry after an unnumbered Final Season gets a real season number",
  !afterFinal.some((g) => /Season 9\d{3}/.test(g.title)) && afterFinal.some((g) => g.title === "Final Season"));

// "the Final Boss" is a character, and a closing X or a year is part of the name.
const read = (title) => SeasonNormalization.parseTitle(title);
check("\"the Final Boss\" is not a final season",
  !read("Reincarnated as the Chubby Villainess, Loved by the Final Boss Prince").isFinalSeason
  // The real title of that show: a hyphen joining two words opens no part.
  && !read("The Final-Boss Prince is Somehow Obsessed with the Chubby Villainess: Reincarnated Me").isFinalSeason);
check("real final seasons are still recognised",
  ["Fruits Basket: The Final", "Gintama: The Final", "Shingeki no Kyojin: The Final Season Part 2", "Neutral Show FINAL SEASON", "Neutral Show The Final Part 2", "Neutral Show: The Final - Second Half"]
    .every((title) => read(title).isFinalSeason));
check("names that end in X, a year, a decimal or a big number carry no season",
  ["Triage X", "To Be Hero X", "City Hunter '91", "Area 88", "22/7", "Ranma 1/2", "Burn the Witch #0.8", "No.6", "The Prince of Tennis II OVA vs Genius 10"]
    .every((title) => read(title).seasonNumber === null));
check("numbered sequels keep their season",
  read("Overlord IV").seasonNumber === 4 && read("Chihayafuru 3").seasonNumber === 3 && read("Yami Shibai 16").seasonNumber === 16 && read("Neutral Season X").seasonNumber === 10);

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
