import assert from "node:assert/strict";
import test from "node:test";
import { addSeasonArtwork, worksWithSharedPicture, startDates } from "./lib/season-artwork.mjs";
import { shareFamilyArtwork } from "./lib/family-artwork.mjs";

const day = (text) => Date.parse(text);
const SHARED = "https://image.tmdb.org/t/p/original/series.jpg";
const row = (anilistId, year, more = {}) => ({ anilistId, tmdbId: 7, tmdbBackdrop: SHARED, meta: { format: "TV", year, episodes: 12 }, ...more });
const airing = { a: { franchiseSeasons: [
  { anilistId: 1, startedAt: day("2020-01-05") }, { anilistId: 2, startedAt: day("2022-01-05") }, { anilistId: 3, startedAt: day("2024-01-05") }
] } };
const season = (number, start, stills = true) => ({ season_number: number, air_date: start, poster_path: `/p${number}.jpg`,
  episodes: Array.from({ length: 12 }, (_, index) => ({ episode_number: index + 1, still_path: stills ? `/s${number}e${index + 1}.jpg` : null,
    air_date: new Date(day(start) + index * 7 * 864e5).toISOString().slice(0, 10) })) });

test("the first work keeps the picture of the series; the later ones and their twins look for theirs", () => {
  const entries = { a: row(1, 2020), b: row(2, 2022), twin: row(2, 2022), film: row(3, 2024, { meta: { format: "MOVIE", year: 2024 } }) };
  assert.deepEqual(worksWithSharedPicture(entries, startDates(airing)).map((work) => work.ids), [["b", "twin"]]);
});

test("a later season gets its own official cover, never a scene of an episode", async () => {
  const entries = { a: row(1, 2020), b: row(2, 2022, { seasonBackdrop: "a scene", seasonArtworkAt: "2024-01-01" }) };
  const options = { getSeasons: async () => [season(1, "2020-01-05"), season(2, "2022-01-05")], now: day("2025-01-01") };
  await addSeasonArtwork(entries, airing, options);
  assert.equal(entries.b.seasonPoster, "https://image.tmdb.org/t/p/original/p2.jpg");
  assert.equal(entries.b.seasonBackdrop, undefined);
  assert.equal(entries.b.tmdbBackdrop, SHARED);
  assert.equal(entries.a.seasonPoster, undefined);
  assert.equal((await addSeasonArtwork(entries, airing, options)).asked, 0, "not asked again the next night");
});

test("a silent TMDB is asked again", async () => {
  const entries = { a: row(1, 2020), b: row(2, 2022) };
  await addSeasonArtwork(entries, airing, { getSeasons: async () => null, now: day("2025-01-01") });
  assert.equal(entries.b.seasonArtworkAt, undefined);
});

test("a title without a picture borrows from the closest work in time, never from a film first", () => {
  const entries = {
    one: row(1, 2020, { tmdbBackdrop: "first" }), three: row(3, 2024, { tmdbBackdrop: "third", seasonPoster: "third-cover" }),
    film: row(9, 2022, { tmdbBackdrop: "film", meta: { format: "MOVIE", year: 2022 } }),
    special: { anilistId: 8, meta: { format: "SPECIAL", year: 2024 }, status: "rejected" }
  };
  const catalog = [["one", "Kaze no Machi"], ["three", "Kaze no Machi 3rd Season"], ["film", "Kaze no Machi Movie"], ["special", "Kaze no Machi Specials"]].map(([id, title]) => ({ id, title }));
  shareFamilyArtwork(entries, catalog, airing);
  assert.equal(entries.special.tmdbBackdrop, "third");
  assert.equal(entries.special.tmdbBackdropFrom, "three");
  assert.equal(entries.special.status, "rejected");
});
