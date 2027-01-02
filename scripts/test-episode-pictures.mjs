import { readAppSource } from "./lib/app-source.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { isAnimeWork, isOtherKindOfWork } from "./lib/anime-work.mjs";

const source = readAppSource().replace(/\r\n/g, "\n");
const section = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
const rejected = new Set();
const app = vm.createContext({
  isAdultCatalogShow: () => false,
  isArtworkLowQuality: (url) => rejected.has(url),
  animeAv1BackdropCandidates: (show) => (show.cover ? [show.cover] : [])
});
vm.runInContext(section("function sourceEpisodeCapture(", "function episodeThumb("), app);
vm.runInContext(section("function isBlankLight(", "function pictureBlankness("), app);

const show = { animeAv1Slug: "one", cover: "https://cdn.animeav1.com/backdrops/197.jpg" };
const capture = (number) => `https://cdn.animeav1.com/screenshots/197/${number}.jpg`;

test("every episode has the capture of that episode, the newest and number 0 included", () => {
  assert.equal(app.sourceEpisodeCapture({ episode: 1180 }, show), capture(1180));
  assert.equal(app.sourceEpisodeCapture({ episode: 0, sourceEpisodeNumber: 0 }, show), capture(0));
  assert.equal(app.sourceEpisodeCapture({ episode: 1, sourceEpisodeNumber: 13 }, show), capture(13));
});

test("no capture is invented, borrowed from another series or used again once found black", () => {
  assert.equal(app.sourceEpisodeCapture({ episode: 1 }, { animeAv1Slug: "two" }), "");
  assert.equal(app.sourceEpisodeCapture({ episode: 1, providerAnimeSlug: "other" }, show), "");
  rejected.add(capture(1175));
  assert.equal(app.sourceEpisodeCapture({ episode: 1175 }, show), "");
});

test("only a single release may wear the picture of its title", () => {
  assert.equal(app.isSingleRelease({ format: "MOVIE" }, { episodes: [{}] }), true);
  assert.equal(app.isSingleRelease({ format: "OVA" }, { episodes: [{}, {}] }), false);
  assert.equal(app.isSingleRelease({ format: "TV" }, { episodes: [{}] }), false);
});

test("black and plain frames are told apart from dark scenes", () => {
  const frame = (...values) => Array.from({ length: 336 }, (_, index) => values[index % values.length]);
  assert.equal(app.isBlankLight(frame(6, 7)), true);
  assert.equal(app.isBlankLight(frame(250, 251)), true);
  assert.equal(app.isBlankLight(frame(4, 4, 4, 90)), false);
  assert.equal(app.isBlankLight(frame(30, 70, 120)), false);
});

test("a drama of the same name never lends its pictures; an unknown work is not accused", () => {
  const drama = { genre_ids: [35, 18], original_language: "ja" };
  assert.equal(isOtherKindOfWork(drama), true);
  assert.equal(isAnimeWork(drama), false);
  assert.equal(isOtherKindOfWork({ genres: [{ id: 16 }, { id: 35 }] }), false);
  assert.equal(isOtherKindOfWork({ genre_ids: [] }), false);
  assert.equal(isAnimeWork({ genre_ids: [16], original_language: "en" }), false);
});
