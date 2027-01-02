import { readAppSource } from "./lib/app-source.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const client = readAppSource();
const section = (start, end) => {
  const from = client.indexOf(start);
  const to = client.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing source section: ${start}`);
  return client.slice(from, to);
};

function ladder() {
  const low = new Set();
  const failed = new Set();
  const context = vm.createContext({
    low, failed, verticalArt: new Set(), stableArtworkChoices: new Map(),
    curatedDottoKoniArtwork: () => null, isAdultCatalogShow: () => false, isRetiredAdultArtwork: () => false,
    animeAv1ArtworkVariant: () => "", artworkShowIdentity: (show) => show.id,
    isArtworkLowQuality: (url) => low.has(url), ImageResolver: { isImageFailed: (url) => failed.has(url) }
  });
  vm.runInContext(`${section("function hqImage(", "function isRetiredAdultArtwork(")}
    ${section("function stableArtworkCandidates(", "function getBackdropSeasonNumber(")}`, context);
  return { low, failed, vertical: context.verticalArt, of: (show) => [...context.getCardPosterCandidates(show)] };
}

const season = {
  id: "part-2", image: "https://cdn.animeav1.com/covers/1.jpg", coverImageLarge: "https://s4.anilist.co/own.jpg",
  tmdbPoster: "https://image.tmdb.org/t/p/original/series.jpg", tmdbPosterBorrowed: true,
  tmdbBackdrop: "https://image.tmdb.org/t/p/original/wide.jpg"
};
const [OWN, SOURCE, SERIES, WIDE] = [season.coverImageLarge, season.image, season.tmdbPoster, season.tmdbBackdrop];

test("its own cover, the source's, the nearest season's poster and the wide picture, in that order", () => {
  const cards = ladder();
  assert.deepEqual(cards.of(season), [OWN, SOURCE, SERIES, WIDE]);
  assert.equal(cards.vertical.has(WIDE), false, "a wide picture stays available to the hero");
});

test("a picture that does not load gives way to the next one", () => {
  const cards = ladder();
  cards.failed.add(OWN);
  assert.deepEqual(cards.of(season), [SOURCE, SERIES, WIDE]);
});

test("a small square picture is used when it is the only one", () => {
  const cards = ladder();
  cards.low.add(SOURCE);
  assert.deepEqual(cards.of({ id: "only", image: SOURCE }), [SOURCE]);
});

test("the catalogue reader keeps the title's own cover", () => {
  assert.match(read("js/normalize.js"), /coverImageLarge: item\.coverImageLarge \|\| ""/);
});
