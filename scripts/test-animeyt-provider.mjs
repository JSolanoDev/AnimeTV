import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const provider = require("../lib/animeyt-provider.cjs");
const classification = require("../js/source-classification.js");
const snapshot = { items: [{ slug: "sample-series", title: "Sample Series", season: 1 },
  { slug: "sample-series-temporada-2", title: "Sample Series", season: 2 }], schedule: [] };
const video = "https://archive.org/download/sample/episode.mp4";
const episodePage = `<iframe data-src="https://mytsumi.com/container.php?id=SampleId1234&amp;only=SUB"></iframe>`;
const containerPage = `<button data-player-kind="video" data-player-label="Omega" data-player-url="${video}"></button>`;
const episodesPage = `<article data-episode-id="1234"><a class="aniyt-episode-media" href="https://animeyt.cc/1234/anime/sample-capitulo-1/"></a>
 <div class="aniyt-episode-card-meta">T2 <span class="aniyt-episode-meta-chip--episode">EP 1</span></div></article>`;
const request = { titles: ["Sample Series Season 2"], season: 2, episode: 1, language: "sub" };
function harness(overrides = {}) {
  const calls = [];
  let clock = Date.parse("2026-10-05T12:00:00Z");
  const p = provider.createProvider({ snapshot, now: () => clock, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return new Response(url.includes("/tv/") ? episodesPage : url.includes("/anime/") ? episodePage : containerPage);
  }, ...overrides });
  return { p, calls, advance: ms => { clock += ms; } };
}

test("exact installment matching rejects wrong seasons and ambiguous names", () => {
  const index = provider.buildIdentityIndex(snapshot.items);
  assert.equal(provider.matchTitle(index, ["Sample Series 2nd Season"], 2).slug, "sample-series-temporada-2");
  assert.equal(provider.matchTitle(index, ["Sample Series II"], 2).season, 2);
  assert.equal(provider.matchTitle(index, ["Sample Series Season 2"], 1), null);
  assert.equal(provider.matchTitle(index, ["Sample Series Other"], 1), null);
  const ambiguous = provider.buildIdentityIndex([...snapshot.items, { slug: "sample-series-remake", title: "Sample Series", season: 1 }]);
  assert.equal(provider.matchTitle(ambiguous, ["Sample Series"], 1), null);
  assert.equal(provider.titleIdentity("sample-2023-temporada-2").season, 2);
});

test("catalog parser decodes titles and admits only canonical TV identities", () => {
  assert.deepEqual(provider.catalogRows([{ link: "https://animeyt.cc/tv/sample-series/", title: { rendered: "Sample &amp; Series" } },
    { link: "https://other.test/tv/sample/", title: { rendered: "Wrong" } }]), [{ slug: "sample-series", title: "Sample & Series", season: 1 }]);
});

test("episode parser preserves exact season/number; never picks first link by position", () => {
  assert.deepEqual(provider.parseEpisodes(episodesPage), [{ season: 2, episode: 1, url: "https://animeyt.cc/1234/anime/sample-capitulo-1/" }]);
  assert.equal(provider.parseEpisodes(episodesPage.replace("animeyt.cc", "evil.test")).length, 0);
  assert.equal(provider.parseEpisodes(episodesPage.replace("T2", "")).length, 0);
  assert.equal(provider.parseEpisodes('<h1 class="aniyt-series-title-line">Sample Series</h1>' + episodesPage.replace("T2", ""), 1, "Sample Series")[0].season, 1);
  assert.equal(provider.parseEpisodes('<h1 class="aniyt-series-title-line">Different Series</h1>' + episodesPage.replace("T2", ""), 1, "Sample Series").length, 0);
});

test("public container URL is fixed-origin, language constrained and unambiguous", () => {
  const url = new URL(provider.parseContainer(episodePage));
  assert.equal(url.origin, "https://mytsumi.com");
  assert.equal(url.searchParams.get("open"), "1");
  assert.equal(url.searchParams.get("only"), "SUB");
  assert.ok(provider.parseContainer(episodePage.replace("SampleId1234", "Sample_Id-1234")));
  assert.equal(provider.parseContainer(episodePage.replace("mytsumi.com", "127.0.0.1")), "");
  assert.equal(provider.parseContainer('<iframe src="https://mytsumi.com/multiplayer/options.php?server=multi&amp;value=SampleId1234"></iframe>'),
    "https://mytsumi.com/multiplayer/contenedor.php?id=SampleId1234");
});

test("only tested native Omega media admitted; embeds/downloads/signed links excluded", () => {
  assert.equal(provider.parseNativeSources(containerPage).length, 1);
  for (const change of [containerPage.replace("video", "iframe"), containerPage.replace("Omega", "MEGA"),
    containerPage.replace(video, "https://127.0.0.1/episode.mp4"), containerPage.replace(video, `${video}?token=secret`),
    containerPage.replace(video, "https://archive.org@evil.test/episode.mp4"), `<a href="${video}">Download Omega</a>`]) {
    assert.equal(provider.parseNativeSources(change).length, 0);
  }
});

test("100 simultaneous viewers share exactly three upstream page requests", async () => {
  const h = harness();
  const results = await Promise.all(Array.from({ length: 100 }, () => h.p.sources(request)));
  assert.equal(h.calls.length, 3);
  assert.ok(results.every(result => result?.ok && result.sources[0].videoUrl === video));
  await h.p.sources(request);
  assert.equal(h.calls.length, 3);
  assert.ok(h.calls.every(call => call.options.signal && call.options.redirect === "error"));
});

test("missing title, Spanish track and missing episode do not create cascaded lookups", async () => {
  const h = harness();
  assert.equal(await h.p.sources({ ...request, titles: ["Absent Show"] }), null);
  assert.equal(await h.p.sources({ ...request, language: "spanish" }), null);
  assert.equal(h.calls.length, 0);
  assert.equal(await h.p.sources({ ...request, episode: 2 }), null);
  assert.equal(h.calls.length, 1);
  await h.p.sources({ ...request, episode: 2 });
  assert.equal(h.calls.length, 1);
});

test("a missing episode page leaves another episode available on its first request", async () => {
  const both = episodesPage + episodesPage.replaceAll("1234", "1235").replaceAll("capitulo-1", "capitulo-2").replace("EP 1", "EP 2");
  for (const status of [404, 410]) {
    let misses = 0;
    const {p} = harness({fetchImpl: async url => {
      if (url.includes("/tv/")) return new Response(both);
      if (url.includes("capitulo-1")) { misses++; return new Response(null, {status}); }
      return new Response(url.includes("/anime/") ? episodePage : containerPage);
    }});
    assert.equal(await p.sources(request), null);
    assert.equal(await p.sources(request), null);
    assert.equal(misses, 1);
    assert.equal((await p.sources({...request, episode: 2})).sources[0].videoUrl, video);
  }
});

test("source cache expires quickly while static episode/container pages are reused", async () => {
  const h = harness();
  await h.p.sources(request);
  h.advance(61000);
  await h.p.sources(request);
  assert.equal(h.calls.length, 4);
});

test("429 honors Retry-After without retrying or caching a broken source", async () => {
  let count = 0;
  const h = harness({ fetchImpl: async () => { count++; return new Response("limited", { status: 429, headers: { "Retry-After": "120" } }); } });
  await assert.rejects(h.p.sources(request), /429/);
  h.advance(60000);
  await assert.rejects(h.p.sources(request), /cooling down/);
  assert.equal(count, 1);
  h.advance(61000);
  await assert.rejects(h.p.sources(request), /429/);
  assert.equal(count, 2);
});

test("schedules use absolute UTC seconds, not server weekday or upload dates", () => {
  const at = Date.parse("2026-10-06T01:30:00Z");
  const events = provider.parseSchedule(`<a data-aniyt-schedule-event data-aniyt-day="tue" data-aniyt-ts="${at / 1000}" href="https://animeyt.cc/tv/sample-series/">EP 2</a>`);
  assert.deepEqual(events, [{ slug: "sample-series", episode: 2, at }]);
  const h = harness({ snapshot: { ...snapshot, schedule: events } });
  const item = h.p.enrich({ title: "Sample Series" });
  assert.equal(item.nextAiringAt, at);
  assert.equal(new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "America/Denver" }).format(at), "Mon");
  assert.equal(new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/Denver" }).format(at), "7:30 PM");
  assert.equal(h.p.enrich({ title: "Sample Series", nextAiringAt: at + 1000 }).nextAiringAt, at + 1000);
  assert.equal(h.p.enrich({ title: "Sample Series", nextAiringAt: at + 1800000, nextAiringEpisodeNumber: 2 }).nextAiringAt, at);
  assert.equal(h.p.enrich({ title: "Sample Series", nextAiringAt: at + 9 * 86400000, nextAiringEpisodeNumber: 2 }).nextAiringAt, at,
    "fresh release clocks win for the same episode even when broadcast metadata differs by days");
  assert.equal(h.p.enrich({ title: "Sample Series", nextAiringAt: at + 1800000, nextAiringEpisodeNumber: 3 }).nextAiringAt, at + 1800000);
  h.advance(8 * 86400000);
  assert.equal(h.p.enrich({ title: "Sample Series" }).nextAiringAt, undefined);
});

test("legacy player tables are parsed as JSON, never executed or confused with downloads", () => {
  const row = { tab_name: "Omega", url: video, status: "active", is_mp4: true, is_fake_player: false };
  const table = rows => `<script>const videoTabs = ${JSON.stringify(rows)}; throw new Error('must not execute');</script>`;
  assert.equal(provider.parseNativeSources(table([row])).length, 1);
  assert.equal(provider.parseNativeSources(table([{ ...row, is_fake_player: true }])).length, 0);
  assert.equal(provider.parseNativeSources(table([{ ...row, status: "disabled" }])).length, 0);
});

test("provider schedule carrier expires and cannot override a different episode", () => {
  const utils = require("../js/utils.js");
  const now = Date.parse("2026-11-01T07:00:00Z");
  const at = Date.parse("2026-11-01T09:30:00Z");
  const show = { airingTimeSource: "AnimeYT", animeytAiringAt: at, animeytAiringEpisode: 2, nextAiringEpisodeNumber: 2 };
  assert.equal(utils.animeYTConfirmedAiringInstant(show, now), at);
  assert.equal(utils.animeYTConfirmedAiringInstant({ ...show, nextAiringEpisodeNumber: 3 }, now), 0);
  assert.equal(utils.animeYTConfirmedAiringInstant(show, at + 1), 0);
  assert.equal(new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/Denver" }).format(at), "2:30 AM");
});

test("completed releases retain their weekly calendar slot without inventing next episodes", () => {
  const at = Date.parse("2026-10-05T13:00:00Z");
  const h = harness({ snapshot: { ...snapshot, schedule: [{ slug: "sample-series", at, episode: 2 }] } });
  h.advance(8 * 3600000);
  const next = Date.parse("2026-10-11T13:00:00Z");
  const show = h.p.enrich({ title: "Sample Series", episode: 2, nextAiringAt: next, nextAiringEpisodeNumber: 3 });
  assert.equal(show.animeytScheduleAt, at);
  assert.equal(show.nextAiringAt, next);
  assert.equal(show.nextAiringEpisodeNumber, 3);
  assert.equal(show.episode, 2);
  assert.equal(show.animeytAiringAt, undefined, "past slots must not become upcoming episode proof");
  assert.equal(h.p.enrich({ title: "Sample Series" }).nextAiringAt, undefined);
  assert.equal(h.p.enrich({ title: "Sample Series Season 2" }).animeytScheduleAt, undefined);
  h.advance(7 * 86400000);
  assert.equal(h.p.enrich({ title: "Sample Series" }).animeytScheduleAt, undefined);
  assert.equal(h.calls.length, 0);
});

test("metadata enrichment reuses the baked schedule without upstream calls and rejects invalid events", () => {
  const at = Date.parse("2026-10-06T01:30:00Z");
  const h = harness({ snapshot: { ...snapshot, schedule: [
    { slug: "sample-series", episode: 2, at: Infinity },
    { slug: "sample-series", episode: -1, at },
    { slug: "sample-series", episode: 2, at: at + 8 * 86400000 },
    { slug: "sample-series-temporada-2", episode: 1, at }
  ] } });
  for (let i = 0; i < 100; i++) {
    assert.equal(h.p.enrich({ title: "Sample Series" }).nextAiringAt, undefined);
    assert.equal(h.p.enrich({ title: "Sample Series Season 2", canonicalSeasonNumber: 2 }).nextAiringAt, at);
  }
  assert.equal(h.calls.length, 0);
});

test("normalization preserves AnimeYT identity during sparse metadata merges", () => {
  const normalize = readFileSync(new URL("../js/normalize.js", import.meta.url), "utf8");
  assert.match(normalize, /animeytSlug: show\.animeytSlug \|\| current\.animeytSlug/);
  assert.match(normalize, /animeytAiringAt: Number\(show\.animeytAiringAt\) \|\| Number\(current\.animeytAiringAt\)/);
});

test("episode normalization retains AnimeYT's verified identity instead of a synthetic Direct duplicate", () => {
  const normalize = readFileSync(new URL("../js/normalize.js", import.meta.url), "utf8");
  const sandbox = vm.createContext({ getProviderEpisodeId: () => 1, cleanPlaybackSourceLabel: label => label,
    comparePlaybackSources: () => 0 });
  vm.runInContext(normalize.slice(normalize.indexOf("function pickPlayableUrl("), normalize.indexOf("function cleanPlaybackSourceLabel(")), sandbox);
  const source = { id: "animeyt-sub-sample", label: "AnimeYT Omega", videoUrl: video, verifiedPlayable: true, verifiedAt: 12345 };
  const options = sandbox.normalizeEpisodeSourceOptions({ videoUrl: video, provider: "AnimeAV1", sourceOptions: [source] });
  assert.equal(options.length, 1);
  assert.equal(options[0].id, source.id);
  assert.equal(options[0].verifiedPlayable, true);
  assert.equal(options[0].verifiedAt, source.verifiedAt);
  const oldProvider = sandbox.normalizeEpisodeSourceOptions({ videoUrl: video, provider: "AnimeAV1", sourceOptions: [{ ...source, id: "animeav1-direct", verifiedPlayable: false }] });
  assert.equal(oldProvider[0].id, "direct", "unverified legacy provider normalization is unchanged");
  const selected = { id: "animeav1-hls", type: "direct", videoUrl: video, siteUrl: "https://provider.test/series/episode", verifiedPlayable: false };
  const promoted = sandbox.normalizeEpisodeSourceOptions({ videoUrl: video, selectedSourceId: selected.id, sourceOptions: [selected] });
  assert.equal(promoted[0].id, selected.id, "promoting a selected direct stream must preserve its probe identity");
  assert.equal(promoted[0].siteUrl, selected.siteUrl);
  const verifiedProvider = sandbox.normalizeEpisodeSourceOptions({ videoUrl: video, provider: "AnimeAV1", sourceOptions: [{ ...source, id: "animeav1-direct" }] });
  assert.equal(verifiedProvider[0].id, "animeav1-direct", "verified sources retain their identity and health");
  assert.equal(verifiedProvider[0].verifiedAt, source.verifiedAt);
});

test("preferred provider is still codec gated; adult source behavior is unchanged", () => {
  const source = { id: "animeyt-sub-test", label: "AnimeYT Sub - Omega", type: "direct", videoUrl: video };
  assert.equal(classification.isAnimeYTSource(source), true);
  assert.ok(classification.sourcePreferenceScore(source) < classification.sourcePreferenceScore({ id: "animeav1", type: "direct" }));
  assert.equal(classification.isAnimeYTSource({ id: "underhentai" }), false);
});

test("verified public Omega MP4s avoid video relay; other hosts and Cast keep their existing path", () => {
  const client = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const sandbox = vm.createContext({ URL, isAnimeYTSource: classification.isAnimeYTSource,
    originalStreamUrlFromProxy: url => new URL(url).searchParams.get("url") || url });
  vm.runInContext(client.slice(client.indexOf("function animeYTDirectPlaybackUrl("), client.indexOf("function buildApkPlayerUrl(")), sandbox);
  const source = { provider: "AnimeYT", verifiedPlayable: true };
  const proxy = `https://app.test/api/source?url=${encodeURIComponent(video)}`;
  assert.equal(sandbox.animeYTDirectPlaybackUrl(source, proxy), video);
  for (const [item, url] of [[null, proxy], [{ ...source, provider: "Other" }, proxy],
    [source, `${video}?token=test`], [source, "https://evil.test/episode.mp4"], [source, "https://archive.org@evil.test/episode.mp4"]]) {
    assert.equal(sandbox.animeYTDirectPlaybackUrl(item, url), "");
  }
  assert.match(client, /options\.castSrc = proxiedStreamUrl\(url, selectedSource\.referer \|\| selectedSource\.siteUrl \|\| ""\);\s*url = directAnimeYT;/);
  const player = readFileSync(new URL("../player/player.js", import.meta.url), "utf8");
  assert.match(player, /castSourceUrl = firstParam\("castSrc"\) \|\| sourceUrl/);
  const cast = vm.createContext({ URL, window: { location: { origin: "https://app.test" } }, castSourceUrl: proxy });
  const from = player.indexOf("function castMediaUrl()");
  vm.runInContext(player.slice(from, player.indexOf("// Set by the Cast ladder", from)), cast);
  assert.equal(cast.castMediaUrl(), proxy);
});

test("late lookup cannot cross a language switch and absent titles invoke no function", async () => {
  const client = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const from = client.indexOf("const animeYTEpisodeCache =");
  const to = client.indexOf("// AnimeNeon is queried first", from);
  let language = "sub";
  let release;
  let calls = 0;
  const response = new Promise(resolve => { release = resolve; });
  const show = { animeytSlug: "sample-series", animeytSeason: 1 };
  const episode = { canonicalSeason: 1, canonicalEpisode: 1, sourceOptions: [] };
  const context = vm.createContext({ URL, Map, Date, console: { warn() {} }, location: { origin: "http://localhost:4191" },
    isScraperEnabled: () => true, preferredWatchLanguageForEpisode: () => language,
    getDetailSeasons: () => [{ season: 1, episodes: [episode] }], getCanonicalEpisodeNumber: ep => ep.canonicalEpisode,
    playbackProviderIsCoolingDown: () => false, deferPlaybackProviderOnFailure() {}, simpleHash: () => "sample",
    fetchWithTimeout: () => { calls++; return response; } });
  vm.runInContext(client.slice(from, to), context);
  assert.equal(await context.attachAnimeYTSources({}, episode), undefined);
  assert.equal(calls, 0);
  const first = context.attachAnimeYTSources(show, episode);
  const second = context.attachAnimeYTSources(show, episode);
  assert.equal(calls, 1);
  language = "spanish";
  release(new Response(JSON.stringify({ ok: true, sources: [{ provider: "Omega", videoUrl: video }] })));
  await Promise.all([first, second]);
  assert.equal(episode.sourceOptions.length, 0);
});

test("a coalesced lookup cannot replace verified media with a duplicate raw source", async () => {
  const client = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const from = client.indexOf("const animeYTEpisodeCache =");
  const show = { animeytSlug: "sample-series", animeytSeason: 1 };
  const verified = { id: "animeyt-sub-sample", videoUrl: "/api/source?url=media", verifiedPlayable: true };
  const episode = { canonicalSeason: 1, canonicalEpisode: 1, sourceOptions: [verified] };
  const context = vm.createContext({ URL, Map, Date, console, location: { origin: "http://localhost:4191" },
    isScraperEnabled: () => true, preferredWatchLanguageForEpisode: () => "sub",
    getDetailSeasons: () => [{ season: 1, episodes: [episode] }], getCanonicalEpisodeNumber: ep => ep.canonicalEpisode,
    playbackProviderIsCoolingDown: () => false, deferPlaybackProviderOnFailure() {}, simpleHash: () => "sample",
    fetchWithTimeout: async () => new Response(JSON.stringify({ ok: true, sources: [{ provider: "Omega", videoUrl: video }] })) });
  vm.runInContext(client.slice(from, client.indexOf("// AnimeNeon is queried first", from)), context);
  await context.attachAnimeYTSources(show, episode);
  assert.equal(episode.sourceOptions.length, 1);
  assert.equal(episode.sourceOptions[0], verified);
});

test("Archive discovery yields only to the same pending episode and keeps the language guard", async () => {
  const client = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const from = client.indexOf("const animeYTEpisodeCache =");
  for (const [pendingKey, retry, expected] of [["series:1:SUB", false, 1], ["series:2:SUB", false, 0], ["series:1:SUB", true, 0]]) {
    const show = { animeytSlug: "sample-series", animeytSeason: 1 };
    const episode = { canonicalSeason: 1, canonicalEpisode: 1, providerAnimeSlug: "series",
      sourceOptions: [], _failedSourceIds: new Set(retry ? ["failed"] : []) };
    let language = "sub";
    const waits = [];
    const context = vm.createContext({ URL, Map, Date, console, location: { origin: "http://localhost:4191" },
      isScraperEnabled: () => true, preferredWatchLanguageForEpisode: () => language,
      getDetailSeasons: () => [{ season: 1, episodes: [episode] }], getCanonicalEpisodeNumber: ep => ep.canonicalEpisode,
      playbackProviderIsCoolingDown: () => false, simpleHash: () => "sample",
      _animeAv1EpisodeSourceInflight: new Map([[pendingKey, new Promise(() => {})]]),
      getInventoryProviderEpisodeId: () => 1, wait: async ms => { waits.push(ms); language = "spanish"; },
      fetchWithTimeout: async () => Response.json({ ok: true, sources: [{ provider: "Omega", videoUrl: video }] }) });
    vm.runInContext(client.slice(from, client.indexOf("// AnimeNeon is queried first", from)), context);
    await context.attachAnimeYTSources(show, episode);
    assert.deepEqual(waits, expected ? [40] : []);
    assert.equal(episode.sourceOptions.length, 1 - expected);
  }
});

test("stuck direct seeks recover once, completed and stale seeks never replace playback", () => {
  const player = readFileSync(new URL("../player/player.js", import.meta.url), "utf8");
  const from = player.indexOf("function installDirectMediaRecovery(");
  const relay = "https://test.invalid/api/source?url=" + encodeURIComponent(video);
  const v = Object.assign(new EventTarget(), { currentTime: 45, playbackRate: 1.25, isConnected: true,
    seeking: true, paused: false, dataset: {} });
  const timers = new Map(), events = [], cleanups = [];
  const noop = () => {};
  const ctx = vm.createContext({ URL, sourceUrl: video, castSourceUrl: relay, location: new URL(relay), MSE_PROGRESSIVE: false, mseSession: null,
    art: { video: v }, playGeneration: 0, pendingPreview: null, playbackHasStarted: true, document: { hidden: false }, playbackFailureReported: false,
    isCasting: () => false, playerCleanups: cleanups, cancelScheduledRecovery: noop, clearStartupWatchdog: noop,
    clearStallWatchdog: noop, showLoading: noop, getStatus: () => ({}), playableDuration: () => 500,
    startPlayback: noop, armSeekRecoveryGrace: noop, send: event => events.push(event),
    setTimeout: (fn, ms) => { timers.set(ms, fn); return ms; }, clearTimeout: ms => timers.delete(ms) });
  vm.runInContext(player.slice(from, player.indexOf("function wireArtEvents(", from)), ctx);
  ctx.installDirectMediaRecovery(v);
  v.dispatchEvent(new Event("seeking"));
  v.dispatchEvent(new Event("seeked"));
  assert.equal(timers.size, 0);
  v.dispatchEvent(new Event("seeking"));
  v.currentTime = 35;
  timers.get(2500)();
  assert.deepEqual(events, []);
  v.dispatchEvent(new Event("seeking"));
  timers.get(2500)();
  assert.equal(v.src, relay);
  v.currentTime = 0;
  v.playbackRate = 1;
  v.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(v.currentTime, 35);
  assert.equal(v.playbackRate, 1.25);
  v.dispatchEvent(new Event("playing"));
  v.dispatchEvent(new Event("seeking"));
  assert.equal(timers.size, 0);
  assert.deepEqual(events, ["recover"]);
  cleanups[0]();
  assert.equal(ctx.retryDirectMedia, null);
});

test("a recovered video clears its old error only when playback actually resumes", () => {
  const player = readFileSync(new URL("../player/player.js", import.meta.url), "utf8");
  const from = player.indexOf('art.on("video:playing", () => {');
  const playing = player.slice(from, player.indexOf('art.on("video:pause"', from));
  assert.match(playing, /playbackHasStarted = true;\s*hideError\(\);/);
  assert.match(player, /showError\("Video failed to load"/);
  assert.match(player, /send\("error", "playback-error"\)/);
});

test("an identical previously verified mirror adopts AnimeYT priority without losing its id or health", async () => {
  const client = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const from = client.indexOf("const animeYTEpisodeCache =");
  const show = { animeytSlug: "sample-series", animeytSeason: 1 };
  const episode = { canonicalSeason: 1, canonicalEpisode: 1, sourceOptions: [
    { id: "existing-mirror", videoUrl: video, verifiedPlayable: true, verifiedAt: 12345 }
  ] };
  const context = vm.createContext({ URL, Map, Date, console, location: { origin: "http://localhost:4191" },
    isScraperEnabled: () => true, preferredWatchLanguageForEpisode: () => "sub",
    getDetailSeasons: () => [{ season: 1, episodes: [episode] }], getCanonicalEpisodeNumber: ep => ep.canonicalEpisode,
    playbackProviderIsCoolingDown: () => false, deferPlaybackProviderOnFailure() {}, simpleHash: () => "sample",
    fetchWithTimeout: async () => new Response(JSON.stringify({ ok: true, sources: [{ provider: "Omega", videoUrl: video }] })) });
  vm.runInContext(client.slice(from, client.indexOf("// AnimeNeon is queried first", from)), context);
  await context.attachAnimeYTSources(show, episode);
  assert.equal(episode.sourceOptions.length, 1);
  assert.equal(episode.sourceOptions[0].id, "existing-mirror");
  assert.equal(episode.sourceOptions[0].verifiedAt, 12345);
  assert.equal(classification.isAnimeYTSource(episode.sourceOptions[0]), true);
});

test("direct playback needs advancing frames and has a single bounded reconnect on a starved relay", () => {
  const player = readFileSync(new URL("../player/player.js", import.meta.url), "utf8");
  const from = player.indexOf("function installDirectMediaRecovery(");
  const relay = "https://test.invalid/api/source?url=" + encodeURIComponent(video);
  let now = 1000, presented, deadline;
  const v = Object.assign(new EventTarget(), { currentTime: 120, playbackRate: 1.25, isConnected: true,
    seeking: false, paused: false, dataset: {}, readyState: 4,
    requestVideoFrameCallback(fn) { presented = fn; return 1; }, cancelVideoFrameCallback() { presented = null; } });
  const events = [], cleanups = [];
  const noop = () => {};
  const ctx = vm.createContext({ URL, sourceUrl: video, castSourceUrl: relay, location: new URL(relay), MSE_PROGRESSIVE: false, mseSession: null,
    art: { video: v }, playGeneration: 0, pendingPreview: null, playbackHasStarted: true, document: new EventTarget(), playbackFailureReported: false,
    isCasting: () => false, playerCleanups: cleanups, cancelScheduledRecovery: noop, clearStartupWatchdog: noop,
    clearStallWatchdog: noop, showLoading: noop, getStatus: () => ({}), playableDuration: () => 500,
    startPlayback: noop, armSeekRecoveryGrace: noop, send: (_, data) => events.push(data.reason),
    Date: { now: () => now }, bufferedAhead: () => 100, PLAYBACK_STALL_DEADLINE_MS: 5500,
    reportPlaybackStall: () => events.push("fallback"),
    setTimeout: (fn, ms) => { if (ms === 8000) deadline = fn; return ms; },
    clearTimeout: ms => { if (ms === 8000) deadline = null; } });
  vm.runInContext(player.slice(from, player.indexOf("function wireArtEvents(", from)), ctx);
  ctx.installDirectMediaRecovery(v);
  presented(0, { mediaTime: 120 });
  now += 3100; v.currentTime += 3;
  ctx.checkDirectFrames(v);
  assert.equal(v.currentTime, 123.05);
  now += 5600; ctx.checkDirectFrames(v);
  assert.equal(v.src, relay);
  v.dispatchEvent(new Event("loadedmetadata"));
  v.dispatchEvent(new Event("playing"));
  presented(0, { mediaTime: 123 }); presented(0, { mediaTime: 123 });
  assert.ok(deadline);
  presented(0, { mediaTime: 123.1 });
  assert.equal(deadline, null);
  v.readyState = 2;
  now += 3100; ctx.checkDirectFrames(v);
  assert.equal(v.src, relay);
  presented(0, { mediaTime: 123.1 }); presented(0, { mediaTime: 123.2 });
  now += 5600; ctx.checkDirectFrames(v);
  assert.deepEqual(events, ["frame-resync","direct-relay","relay-reconnect","fallback"]);
  cleanups[0]();
  assert.equal(presented, null);
  assert.equal(ctx.checkDirectFrames, null);

  // Metadata never arrives on the relay. Do not wait for a playing/status
  // event, lose the intended seek target or extend the absolute deadline.
  const timers = new Map();
  ctx.setTimeout = (fn, ms) => { timers.set(ms, fn); return ms; };
  ctx.clearTimeout = ms => timers.delete(ms);
  ctx.installDirectMediaRecovery(v);
  v.currentTime = 120;
  ctx.retryDirectMedia();
  assert.equal(v.src, relay);
  v.currentTime = 0;
  v.readyState = 0;
  v.playbackRate = 1;
  now += 4100;
  timers.get(4000)();
  assert.deepEqual([...timers.keys()], [3900]);
  assert.equal(v.src, video);
  v.readyState = 1;
  v.dispatchEvent(new Event("loadedmetadata"));
  v.readyState = 4;
  assert.equal(v.currentTime, 120);
  assert.equal(v.playbackRate, 1.25);
  presented(0, { mediaTime: 120 }); presented(0, { mediaTime: 120.04 });
  assert.equal(timers.size, 0);
  cleanups[1]();

  // FX E9 on staging completed its seek just 27 ms before the deadline.
  // Only an on-target ready relay may finish presenting its first two frames.
  for (const kind of ["advances", "frozen", "starved", "off-target", "stale"]) {
    timers.clear();
    ctx.playbackFailureReported = false;
    ctx.art.video = v;
    v.currentTime = 120;
    v.readyState = 4;
    ctx.installDirectMediaRecovery(v);
    ctx.retryDirectMedia();
    v.dispatchEvent(new Event("loadedmetadata"));
    now += 7973;
    v.readyState = kind === "starved" ? 2 : 4;
    if (kind === "off-target") v.currentTime = 0;
    v.dispatchEvent(new Event("seeked"));
    now += 27;
    const expire = timers.get(8000);
    timers.delete(8000);
    expire();
    if (kind === "starved" || kind === "off-target") {
      assert.equal(ctx.playbackFailureReported, true);
      assert.equal(timers.has(173), false);
    } else {
      assert.equal(ctx.playbackFailureReported, false);
      assert.ok(timers.has(173));
      presented(0, { mediaTime: 120 });
      presented(0, { mediaTime: 120 });
      assert.ok(timers.has(173));
      if (kind === "advances") {
        presented(0, { mediaTime: 120.042 });
        assert.equal(timers.size, 0);
      } else {
        if (kind === "stale") ctx.art.video = {};
        now += 173;
        timers.get(173)();
        assert.equal(ctx.playbackFailureReported, kind === "frozen");
        assert.equal(timers.size, 0);
      }
    }
    cleanups.at(-1)();
  }
});

function recoveryHarness() {
  const player = readFileSync(new URL("../player/player.js",import.meta.url),"utf8");
  const from = player.indexOf("function installDirectMediaRecovery(");
  const relay = "https://test.invalid/api/source?url="+encodeURIComponent(video);
  const timers = new Map(), cleanups = [], events = [];
  let now = 0, present, serial = 0;
  const noop = () => {};
  const v = Object.assign(new EventTarget(), { currentTime: 120, playbackRate: 1.25, readyState: 4,
    seeking: false, paused: false, isConnected: true, dataset: {},
    requestVideoFrameCallback(fn) { present = fn; return 1; }, cancelVideoFrameCallback:noop });
  const ctx = vm.createContext({URL,sourceUrl:video,castSourceUrl:relay,location:new URL(relay),art:{video:v},MSE_PROGRESSIVE:false,mseSession:null,
    document:new EventTarget(),playbackHasStarted:true,playbackFailureReported:false,playerCleanups:cleanups,
    pendingPreview:null,playGeneration:0,cancelScheduledRecovery:noop,clearStartupWatchdog:noop,clearStallWatchdog:noop,
    showLoading:noop,getStatus:()=>({}),isCasting:()=>false,playableDuration:()=>215,startPlayback:noop,armSeekRecoveryGrace:noop,
    send:(event,payload)=>events.push(payload.reason || payload), Date:{now:()=>now},bufferedAhead:()=>0,
    PLAYBACK_STALL_DEADLINE_MS:5500,reportPlaybackStall:reason=>{if (!ctx.playbackFailureReported) events.push(reason);ctx.playbackFailureReported=true;},
    setTimeout:(fn,ms)=>{timers.set(++serial,{fn,at:now+ms});return serial;},clearTimeout:id=>timers.delete(id)});
  vm.runInContext(player.slice(from,player.indexOf("function wireArtEvents(",from)),ctx);
  ctx.installDirectMediaRecovery(v);
  function tick(to) {
    while (true) {
      const item = [...timers.entries()].filter(([,t])=>t.at<=to).sort((a,b)=>a[1].at-b[1].at)[0];
      if (!item) break;
      const [key,t]=item;
      timers.delete(key); now=t.at; t.fn();
    }
    now=to;
  }
  const fire = type=>v.dispatchEvent(new Event(type));
  const frames = t=>{ v.currentTime=t; present(0,{mediaTime:t}); present(0,{mediaTime:t+0.04}); };
  return {v,ctx,timers,events,tick,fire,frames,relay,dispose:cleanups[0]};
}

test("moving metadata retains the same operation, target and absolute deadline",()=>{
  const {ctx,events,fire,v,tick,timers,frames,relay}=recoveryHarness();
  ctx.retryDirectMedia();
  v.readyState=0;
  const stale=[...timers.values()].map(t=>t.fn);
  for(const t of [3200,4100,5100]) {tick(t); fire("progress");}
  assert.equal(v.src,relay);
  assert.deepEqual(events,["direct-relay"]);
  for(const target of [90,110,80]) assert.ok(ctx.retargetRecovery(target));
  v.readyState=1;
  fire("loadedmetadata");
  assert.equal(v.currentTime,80);
  v.readyState=4;
  fire("seeked");
  frames(80);
  assert.equal(timers.size,0);
  for(const fn of stale) fn();
  tick(15000);
  assert.deepEqual(events,["direct-relay"]);
  assert.equal(v.src,relay);
});

test("metadata progress never buys more than the original eight seconds",()=>{
  const {ctx,events,fire,v,tick}=recoveryHarness();
  ctx.retryDirectMedia();
  v.readyState=0;
  for (let i=1;i<8;i++) {tick(i*1000);fire("progress");}
  tick(7999);
  assert.deepEqual(events,["direct-relay"]);
  tick(8000);
  assert.deepEqual(events,["direct-relay","direct-relay-timeout"]);
});

test("a failed direct reader cannot be selected by the metadata timer or library retries",()=>{
  const {v,events,fire,tick,relay}=recoveryHarness();
  v.error={code:2};
  fire("error");
  v.error=null;v.readyState=0;
  tick(4500);
  assert.equal(v.src,relay);
  v.error={code:4};
  fire("error");
  fire("error");
  tick(16000);
  assert.deepEqual(events,["direct-relay","relay-media"]);
});

test("a superseded seek and disposed callbacks cannot touch a new owner",()=>{
  const {ctx,v,fire,events,timers,dispose,tick}=recoveryHarness();
  v.seeking=true;
  fire("seeking");
  const old=[...timers.values()][0].fn;
  v.currentTime=90;
  fire("seeking");
  v.currentTime=120;
  fire("seeking");
  old();
  assert.deepEqual(events,[]);
  v.seeking=false;
  fire("seeked");
  tick(3000);
  assert.deepEqual(events,[]);
  ctx.retryDirectMedia();
  const pending=[...timers.values()];
  dispose();
  ctx.art.video={};
  pending.forEach(t=>t.fn());
  assert.deepEqual(events,["direct-relay"]);
  assert.equal(timers.size,0);
});

test("rapid forward and backward seeks never reset the reconnect budget",()=>{
  const {ctx,v,events,fire,tick,frames}=recoveryHarness();
  ctx.retryDirectMedia();
  fire("loadedmetadata");
  frames(120);
  v.readyState=2;
  tick(3100); ctx.checkDirectFrames(v);
  for(const at of [130,110,140,100]) {
    v.currentTime=at; v.seeking=true; fire("seeking");
  }
  v.seeking=false; fire("seeked");
  frames(100);
  tick(6400);ctx.checkDirectFrames(v);
  tick(8900);ctx.checkDirectFrames(v);
  assert.deepEqual(events,["direct-relay","relay-reconnect","frame-watchdog"]);
});
