// The Continue Watching row: one card per anime, the next episode after a finished
// one, and removal that can be undone without forgetting what was watched.
// Run: node --test scripts/test-continue-watching.mjs
import { readAppSource } from "./lib/app-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const client = readAppSource().replace(/\r\n/g, "\n");
const section = (from, to) => {
  const start = client.indexOf(from);
  const end = client.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `missing section ${from}`);
  return client.slice(start, end);
};

function row(map, { shows = [], user = null, tier = "full" } = {}) {
  const toasts = [], synced = [];
  const c = vm.createContext({
    Date, Map, Set, Object, Number, String, Infinity, console, toasts,
    state: { shows, user, appLanguage: "en", catalogTier: tier }, supabaseClient: null, document: {},
    getWatchMap: () => c._watchMapCache, persistWatchMap: () => {}, renderContinueWatching: () => {},
    reconcileWatchMapSeasons: () => false, sanitizeWatchEntry: () => {},
    findShowForWatchEntry: (entry) => shows.find((show) => show.id === entry.showId)
      || shows.find((show) => show.anilistId && show.anilistId === entry.anilistId) || null,
    buildWatchShowLookup: (list) => ({ byRow: new Map(list.map((s) => [String(s.id), s])) }),
    isEntryAdult: () => false, getAnimeTrackId: (s) => s.id, getShowTitle: (s) => s.title || s.id, syncSeenOnServer: (list) => synced.push(...list), synced, getDetailSeasons: (show) => show.seasons,
    getCanonicalEpisodeNumber: (episode, fallback) => Number(episode.episode || fallback),
    isEpisodeUnavailable: (episode) => Boolean(episode.missing || episode.airingAt),
    buildWatchKey: (show, season, episode) => `${show.id}:s${season}:e${episode}`,
    episodeThumb: () => "", showToast: (message, ms, action) => toasts.push(action)
  });
  vm.runInContext(`var _watchMapCache = ${JSON.stringify(map)};
    ${section("function isResumableWatchEntry(", "function authoritativeWatchSeason(")}
    ${section("function adoptMovedWatchEntries(", "let _cwTimer = null;")}`, c);
  return c;
}
const entry = (showId, episode, at, extra = {}) => ({
  episodeKey: `${showId}:s1:e${episode}`, animeId: showId, showId, title: showId, season: 1, episode,
  progress: 40, position: 300, duration: 1400, watched: false, lastWatchedAt: at, ...extra
});
const mapOf = (...entries) => Object.fromEntries(entries.map((e) => [e.episodeKey, e]));
const done = { progress: 100, watched: true };
const show = (id, episodes) => ({ id, seasons: [{ season: 1, episodes }] });
const keys = (c) => [...c.continueWatchingItems()].map((e) => e.episodeKey);

test("an anime with several started episodes takes one card, for the latest", () => {
  const c = row(mapOf(entry("a", 1, 10), entry("a", 2, 30), entry("b", 5, 20)));
  assert.deepEqual(keys(c), ["a:s1:e2", "b:s1:e5"]);
});

test("a finished episode offers the next one only when it is out and unwatched", () => {
  const shows = [show("a", [{ episode: 1 }, { episode: 2 }]), show("b", [{ episode: 1 }, { episode: 2, airingAt: 9 }]), show("c", [{ episode: 1 }])];
  const c = row(mapOf(entry("a", 1, 30, done), entry("b", 1, 20, done), entry("c", 1, 10, done)), { shows });
  assert.deepEqual(keys(c), ["a:s1:e2"]);
  assert.equal(c.continueWatchingItems()[0].nextUp, true);
  const seen = row(mapOf(entry("a", 1, 30, done), entry("a", 2, 20, done)), { shows });
  assert.deepEqual(keys(seen), []);
});

test("removing an anime keeps watched episodes watched, and Undo restores the card", () => {
  const shows = [show("a", [{ episode: 1 }, { episode: 2 }, { episode: 3 }])];
  const c = row(mapOf(entry("a", 1, 10, done), entry("a", 2, 30), entry("b", 1, 5)), { shows });
  c.removeFromContinue("a:s1:e2");
  assert.deepEqual(keys(c), ["b:s1:e1"]);
  assert.equal(c._watchMapCache["a:s1:e1"].watched, true);
  c.toasts[0].run();
  assert.deepEqual(keys(c), ["a:s1:e2", "b:s1:e1"]);
  assert.equal(c._watchMapCache["a:s1:e1"].dismissed, undefined);
});

test("marking a season as seen skips what is not out, and Undo restores what there was", () => {
  const shows = [show("a", [{ episode: 1 }, { episode: 2 }, { episode: 3, airingAt: 9 }])];
  const c = row(mapOf(entry("a", 1, 10)), { shows });
  Object.assign(c, { getAnimeTrackId: (s) => s.id, getShowTitle: (s) => s.id, playerWords: (en) => en, syncSeenButton: () => {},
    scheduleContinueWatchingRefresh: () => {}, renderEpisodeList: () => {} });
  Object.assign(c.state, { activeShow: shows[0], activeSeasonIndex: 0 });
  vm.runInContext(section("function episodesOut(", "function syncSeenButton("), c);
  c.toggleSeasonSeen();
  assert.equal(c.isSeasonSeen(shows[0]), true);
  assert.deepEqual(Object.keys(c._watchMapCache), ["a:s1:e1", "a:s1:e2"]);
  assert.deepEqual(keys(c), [], "nothing is left to continue");
  c.toasts[0].run();
  assert.equal(c._watchMapCache["a:s1:e1"].progress, 40);
  assert.equal(c._watchMapCache["a:s1:e2"], undefined);
  c.toggleEpisodeSeen(1);
  assert.equal(c._watchMapCache["a:s1:e2"].watched, true);
  c.toggleEpisodeSeen(1);
  assert.equal(c._watchMapCache["a:s1:e2"], undefined);
});

test("an anime saved under two ids is one card, and its episodes move to the catalog's id", () => {
  const row1 = { ...show("source-odebu", [{ episode: 1 }, { episode: 2 }]), anilistId: 207782 };
  const saved = () => mapOf(entry("premiere-207782", 1, 30, { anilistId: 207782 }), entry("source-odebu", 1, 20, { anilistId: 207782 }));
  const early = row(saved(), { shows: [row1], tier: "bootstrap" });
  assert.equal(keys(early).length, 1, "one card while the catalog is arriving");
  assert.equal(Object.keys(early._watchMapCache).length, 2, "and nothing is moved yet");
  const c = row(saved(), { shows: [row1] });
  assert.deepEqual(keys(c), ["source-odebu:s1:e1"]);
  assert.deepEqual(Object.keys(c._watchMapCache), ["source-odebu:s1:e1"]);
  assert.equal(c._watchMapCache["source-odebu:s1:e1"].lastWatchedAt, 30, "the latest one is kept");
  assert.deepEqual([...c.synced].sort(), ["premiere-207782:s1:e1", "source-odebu:s1:e1"]);
});

test("different works never become one: rows of their own, or an id two rows share", () => {
  const tv = { ...show("ajin-tv", [{ episode: 1 }]), anilistId: 7 }, ova = { ...show("ajin-ova", [{ episode: 1 }]), anilistId: 7 };
  const c = row(mapOf(entry("ajin-tv", 1, 30), entry("ajin-ova", 1, 20)), { shows: [tv, ova] });
  assert.equal(keys(c).length, 2);
  const lost = row(mapOf(entry("gone", 1, 30, { anilistId: 7 })), { shows: [tv, ova] });
  lost.continueWatchingItems();
  assert.deepEqual(Object.keys(lost._watchMapCache), ["gone:s1:e1"]);
});
