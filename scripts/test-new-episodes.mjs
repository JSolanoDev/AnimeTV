import { readAppSource } from "./lib/app-source.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const client = readAppSource();
const moduleSource = read("js/new-episodes.js");
const section = (start, end) => {
  const from = client.indexOf(start);
  const to = client.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing source section: ${start}`);
  return client.slice(from, to);
};

function harness({ live = true } = {}) {
  const clock = { now: Date.UTC(2027, 0, 1, 12) };
  const timers = new Map();
  let id = 0;
  const calls = [];
  const classes = new Set();
  const answers = [];
  const context = vm.createContext({
    Date: class extends Date { static now() { return clock.now; } },
    console: { warn() {}, error() {}, log() {} }, location: { protocol: "https:" }, queueMicrotask,
    document: {
      visibilityState: "visible", addEventListener() {}, querySelector: () => null,
      body: { classList: { contains: (name) => classes.has(name) }, matches: () => classes.has("player-cinema-open") }
    },
    window: {
      setTimeout: (run, delay) => { timers.set(++id, { run, delay }); return id; }, clearTimeout: (timer) => timers.delete(timer),
      addEventListener() {}, matchMedia: () => ({ matches: false }), innerHeight: 800
    },
    overlay: { hidden: true }, episodeList: null, _continueItems: [1], adult: false,
    AdultMode: { isEnabled: () => context.adult },
    state: { route: "library", shows: [], search: "", filter: "all", appLanguage: "en", av1Latest: [], av1LatestAt: 0, av1LatestLive: live },
    animeAv1ProviderSlugForShow: (show) => show.animeAv1Slug || "",
    animeAv1LatestEpisodeIdentity: (item) => ({ displayEpisode: Number(item.episode) || 1 }),
    cardEpisodeNumber: (show) => show.episode,
    invalidateScheduleData: () => calls.push("schedule"),
    readAnimeAv1LatestCache: () => null, writeAnimeAv1LatestCache() {}, reconcileAnimeAv1LatestInventory() {},
    fetchWithTimeout: async () => { calls.push("ask"); return { ok: true, json: async () => ({ items: answers.shift() }) }; },
    resetReleaseCarouselLineup: () => calls.push("reset hero"), keepCarouselSlide: () => calls.push("keep hero"),
    render: () => calls.push("render"), renderNow: () => calls.push("render now"), scheduleVisibleMetadataWarm() {},
    buildAnimeAv1ReleaseCards: () => [], HOME_CARD_LIMIT: 30
  });
  vm.runInContext(`${moduleSource}\nglobalThis.NewEpisodes = NewEpisodes;`, context);
  vm.runInContext(section("async function loadAnimeAv1Latest(", "// AniList cover sizes can have"), context);
  return { context, calls, timers, answers, clock, classes, news: context.NewEpisodes };
}

const item = (slug, episode, hour = 9) => ({ slug, episode, title: slug, releasedAt: new Date(Date.UTC(2027, 0, 1, hour)).toISOString() });
const names = (items) => items.map(({ slug }) => slug).join(",");

test("only an episode that went up or a title placed above a known one counts as new", () => {
  const { news } = harness();
  const before = [item("a", 3), item("b", 5), item("c", 1)];
  assert.equal(names(news.arrivalsIn(before, before)), "");
  assert.equal(names(news.arrivalsIn([item("b", 6), item("a", 3), item("c", 1)], before)), "b");
  assert.equal(names(news.arrivalsIn([item("new", 1), ...before], before)), "new");
  assert.equal(names(news.arrivalsIn([item("a", 3), item("c", 1), item("old", 9)], before)), "", "an old title filling the foot of the list is not news");
  assert.equal(names(news.arrivalsIn([item("a", 2), item("b", 5)], before)), "", "a late answer from a cache never announces anything");
});

test("an answer that only moves the relative times repaints nothing and keeps the first time", async () => {
  const { context, calls, answers } = harness();
  context.state.av1Latest = [item("a", 3, 9)];
  answers.push([item("a", 3, 10)]);
  await context.loadAnimeAv1Latest(true);
  assert.deepEqual(calls, ["ask"]);
  assert.equal(context.state.av1Latest[0].releasedAt, item("a", 3, 9).releasedAt);
});

test("news is drawn without resetting the hero, lights its card and is told once", async () => {
  const { context, calls, answers, news } = harness();
  context.state.av1Latest = [item("a", 3), item("b", 5)];
  answers.push([item("a", 4), item("b", 5)], [item("a", 3), item("b", 5)], [item("a", 4), item("b", 5)]);
  await context.loadAnimeAv1Latest(true);
  assert.deepEqual(calls, ["ask", "keep hero", "schedule", "render now"]);
  const card = { _av1Slug: "a", episode: 4 };
  assert.equal(news.isNewOnCard(card), true);
  assert.equal(news.isNewOnCard({ _av1Slug: "b", episode: 5 }), false);
  news.opened(card);
  assert.equal(news.isNewOnCard(card), false, "opening the anime puts its card out");
  calls.length = 0;
  await context.loadAnimeAv1Latest(true);
  await context.loadAnimeAv1Latest(true);
  assert.equal(calls.includes("schedule"), false, "two caches that disagree must not announce it again");
});

test("the first answer of a visit is the page loading, not news", async () => {
  const { context, calls, answers } = harness({ live: false });
  context.state.av1Latest = [item("a", 3)];
  answers.push([item("a", 4)]);
  await context.loadAnimeAv1Latest(true);
  assert.deepEqual(calls, ["ask", "reset hero", "render"]);
});

test("it asks every five minutes, and never for a hidden page, over a video or in the adult mode", async () => {
  const h = harness();
  h.context.state.av1LatestAt = h.clock.now;
  h.news.start();
  assert.deepEqual([...h.timers.values()].map(({ delay }) => delay), [5 * 60000]);
  for (const [set, clear] of [
    [() => { h.context.document.visibilityState = "hidden"; }, () => { h.context.document.visibilityState = "visible"; }],
    [() => h.classes.add("player-cinema-open"), () => h.classes.delete("player-cinema-open")],
    [() => { h.context.adult = true; }, () => { h.context.adult = false; }]
  ]) {
    set();
    await h.news.check();
    assert.deepEqual(h.calls, []);
    clear();
  }
  h.timers.clear();
  h.clock.now += 20 * 60000;
  h.news.closed();
  assert.equal([...h.timers.values()][0].delay, 1500, "closing the video asks at once for what was missed");
});

test("the row keeps the cards that are still right and every page loads the module before the app", () => {
  assert.match(client, /renderCards\(latestGrid, latestRowList\(\), \{ keep: true \}\)/);
  const html = read("index.html");
  assert.ok(html.indexOf("js/new-episodes.js") > 0 && html.indexOf("js/new-episodes.js") < html.indexOf("client.js?v="));
});
