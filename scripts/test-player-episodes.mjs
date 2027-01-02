// The episodes inside the player, and full screen that outlives an episode.
import { readAppSource } from "./lib/app-source.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const client = readAppSource().replace(/\r\n/g, "\n");
const player = readFileSync(new URL("../player/player.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const section = (source, from, to) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `missing ${from}`);
  return source.slice(start, end);
};
const plain = (value) => JSON.parse(JSON.stringify(value));

function page({ episodes = 24, playing = 4, adult = false } = {}) {
  const list = (show, count, season) => Array.from({ length: count }, (_, i) => ({ id: `${show}-${i + 1}`, episode: i + 1, season }));
  const first = { id: "one", title: "First", seasons: [{ season: 1, episodes: list("one", episodes, 1) }] };
  const second = { id: "two", title: "Second", seasons: [{ season: 2, episodes: list("two", 11, 2) }] };
  const empty = { id: "three", title: "Third", seasons: [{ season: 3, episodes: [] }] };
  const calls = [];
  const c = vm.createContext({
    Map, Set, Math, Number, String, Boolean, Array, Object, Promise, calls,
    state: { shows: [first, second, empty], activeShow: first, activeSeasonIndex: 0, activeEpisode: { season: first.seasons[0], seasonIndex: 0, episodeIndex: playing } },
    playerWords: (en) => en, numberWords: (label) => label, workKind: () => "main", workKindWord: (kind) => ({ movie: "Movie", ova: "OVA" })[kind] || "",
    ensureFranchiseShowsInCatalog() {}, getShowKey: (show) => show.id, getDetailSeasons: (show) => show.seasons,
    getEpisodeNavigationTargets: () => ({ current: { seasonIndex: 0, episodeIndex: playing }, total: episodes }),
    buildSeasonNav: () => [
      { label: "Season 1", localIndex: -1, relatedShowId: "", isCurrent: true },
      { label: "Season 2: A Name That Goes On", localIndex: -1, relatedShowId: "two" },
      { label: "Season 3", localIndex: -1, relatedShowId: "three" },
      { label: "Season 4", localIndex: -1, relatedShowId: "missing" }
    ],
    canPickServer: () => !adult, getCanonicalEpisodeNumber: (episode, fallback) => episode?.episode ?? fallback,
    getWatchBackdropArtwork: () => "", getWatchPosterArtwork: () => "", repeatedEpisodeArtwork: () => new Set(), repeatedTmdbStillSet: () => new Set(),
    comparableImageUrl: (url) => url, imageDeliveryUrl: (url) => url,
    episodeCard: (_show, _season, _num, episode) => ({ num: episode.episode, title: `Name ${episode.episode}`, epMeta: null, isFallback: false, pictures: ["a", "b", "c", "d"] }),
    episodeFacts: (_show, _season, _num, _own, episode) => ({ locked: Boolean(episode.locked), watch: episode.episode === 2 ? { watched: true } : null, pct: episode.episode === 3 ? 40.4 : 0, justOut: false, metaLine: "24 min" }),
    isEpisodeUnavailable: (episode) => Boolean(episode.locked),
    playEpisodeByPosition: (...at) => { calls.push(["play", ...at]); return true; },
    openShow: (id, target) => { calls.push(["open", id, { ...target, showRef: undefined }]); return Promise.resolve(); },
    postApkPlayerCommand() {}, warmRelatedSeasonShow: () => Promise.resolve(), document: { addEventListener() {} }
  });
  vm.runInContext(section(client, "function seasonHeading(", "function resetEpisodePanelScroll("), c);
  vm.runInContext(section(client, "const PLAYER_EPISODES_AT_ONCE", "// ── Full screen from one episode to the next"), c);
  return c;
}

test("the player gets the season being watched, with its progress", () => {
  const menu = plain(page().playerEpisodeMenu());
  assert.equal(menu.season, "season 0");
  assert.equal(menu.playing, 4);
  assert.equal(menu.items.length, 24);
  assert.deepEqual(menu.ranges, []);
  assert.equal(menu.items[0].title, "1. Name 1");
  assert.equal(menu.items[1].progress, 100);
  assert.equal(menu.items[2].progress, 40);
  assert.equal(menu.items[0].pictures.length, 3);
});

test("only seasons with episodes are offered, and a long name has a line of its own", () => {
  assert.deepEqual(plain(page().playerEpisodeMenu().seasons), [
    { id: "season 0", main: "Season 1", name: "" }, { id: "show two", main: "Season 2", name: "A Name That Goes On" }
  ]);
});

test("a very long season comes a hundred at a time, opened where the viewer is", () => {
  const c = page({ episodes: 1180, playing: 1043 });
  const menu = plain(c.playerEpisodeMenu());
  assert.equal(menu.ranges.length, 12);
  assert.equal(menu.ranges[10], "1001-1100");
  assert.equal(menu.range, 10);
  assert.equal(menu.items[43].index, 1043);
  assert.equal(c.playerEpisodeMenu({ season: "season 0", range: 99 }).items.length, 80);
});

test("choosing plays it here, or opens the season it belongs to", () => {
  const c = page();
  assert.equal(c.playPlayerEpisode({ season: "season 0", index: 6, number: 7 }), true);
  // The list grew by one at the front since it was sent.
  c.playPlayerEpisode({ season: "season 0", index: 9, number: 9 });
  c.playPlayerEpisode({ season: "show two", index: 1, number: 2 });
  assert.equal(c.playPlayerEpisode({ season: "nothing", index: 1, number: 2 }), false);
  c.state.activeShow.seasons[0].episodes[11].locked = true;
  assert.equal(c.playPlayerEpisode({ season: "season 0", index: 11, number: 12 }), false);
  assert.deepEqual(plain(c.calls), [["play", 0, 6], ["play", 0, 8],
    ["open", "two", { playIntent: true, seasonNumber: 2, seasonPart: "", episodeNumber: 2 }]]);
});

test("a title without the server menu has no list in the player either", () => {
  assert.equal(page({ adult: true }).playerEpisodeMenu(), null);
});

test("the heading of a list never repeats a whole title", () => {
  const { seasonHeading } = page();
  assert.deepEqual(plain(seasonHeading({ label: "A Title So Long That It Would Leave Its Panel" }, true)), { main: "Episodes", name: "" });
  assert.deepEqual(plain(seasonHeading({ label: "Season 4 Part 2: Second Season Part 2" })), { main: "Season 4 Part 2", name: "Second Season Part 2" });
  assert.deepEqual(plain(seasonHeading({ label: "A Long Film", kind: "movie" })), { main: "Movie", name: "A Long Film" });
  assert.deepEqual(plain(seasonHeading({ label: "Season 3: Own Name" }, true)), { main: "Season 3", name: "" });
});

test("full screen belongs to the page, and the next player finds it on", async () => {
  const listeners = {};
  const host = { requestFullscreen() { pageDocument.fullscreenElement = host; listeners.fullscreenchange?.(); return Promise.resolve(); } };
  const pageDocument = {
    fullscreenEnabled: true, fullscreenElement: null,
    exitFullscreen() { pageDocument.fullscreenElement = null; listeners.fullscreenchange?.(); return Promise.resolve(); },
    addEventListener: (name, fn) => { listeners[name] = fn; }, removeEventListener: (name) => { delete listeners[name]; }
  };
  host.ownerDocument = pageDocument;
  const open = () => {
    const events = {};
    const said = [];
    const c = vm.createContext({ Promise, Boolean, Object, said, document: {}, playerCleanups: [], isPhonePlayer: () => false, lockLandscape() {},
      window: { parent: {}, frameElement: { closest: () => host } } });
    vm.runInContext(`let art = null;\n${section(player, "function pageScreen(", "// ── The episodes, over the picture")}`, c);
    c.instance = { template: { $player: { classList: { toggle() {} } } }, on: (name, fn) => { events[name] = fn; }, emit: (name, value) => { if (name === "fullscreen") said.push(value); } };
    vm.runInContext("art = instance; usePageFullscreen();", c);
    return { c, said, events };
  };
  const before = open();
  before.c.instance.fullscreen = true;
  assert.equal(pageDocument.fullscreenElement, host);
  // Artplayer defines its own once the video is known; the page's comes back.
  Object.defineProperty(before.c.instance, "fullscreen", { get: () => false, set() {} });
  before.events["video:loadedmetadata"]();
  assert.equal(before.c.instance.fullscreen, true);
  before.c.playerCleanups.forEach((clean) => clean());
  const after = open();
  assert.deepEqual(after.said, [true]);
  after.c.instance.fullscreen = false;
  assert.equal(pageDocument.fullscreenElement, null);
  assert.deepEqual(after.said, [true, false]);
});
