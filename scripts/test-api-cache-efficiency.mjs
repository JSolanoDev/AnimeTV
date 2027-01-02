import { readAppSource } from "./lib/app-source.mjs";
import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { gzip, gunzipSync } from "node:zlib";
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import embeds from "../lib/underhentai-embeds.cjs";
import { handleGateway } from "../ops/cloudflare/gateway.mjs";

const server = readFileSync(new URL("../animetv-server.js", import.meta.url), "utf8");
const client = readAppSource();
const section = (source, start, end) => {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing ${start}`);
  const to = source.indexOf(end, from);
  assert.notEqual(to, -1, `missing ${end}`);
  return source.slice(from, to);
};

function playlistHarness(fetchWithTimeout) {
  let now = 1000;
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    Map, Object, Promise, Response, String, URL, AbortController, setTimeout, clearTimeout,
    sourcePlaylistCache: new Map(),
    sourcePlaylistInflight: new Map(),
    SOURCE_PLAYLIST_MEMORY_TTL_MS: 15000,
    SOURCE_PLAYLIST_CACHE_MAX: 100,
    fetchWithTimeout,
    fetch: fetchWithTimeout
  });
  vm.runInContext(section(server, "function sourcePlaylistIsVod(", "async function handleSourceProxy("), context);
  return { context, advance: (ms) => { now += ms; } };
}

test("one hundred concurrent AnimeAV1 manifest reads share one upstream request", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const harness = playlistHarness(async () => {
    calls += 1;
    if (calls === 1) return gate;
    return new Response("#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1,\nb.m4s\n#EXT-X-ENDLIST", {
      status: 200,
      headers: { "content-type": "application/vnd.apple.mpegurl" }
    });
  });
  const requests = Array.from({ length: 100 }, () => harness.context.fetchCoalescedSourcePlaylist(
    "https://player.zilla-networks.com/m3u8/fixture",
    { Referer: "https://player.zilla-networks.com/play/fixture" },
    "fixture"
  ));
  await Promise.resolve();
  assert.equal(calls, 1);
  release(new Response("#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1,\na.m4s\n#EXT-X-ENDLIST", {
    status: 200,
    headers: { "content-type": "application/vnd.apple.mpegurl" }
  }));
  const responses = await Promise.all(requests);
  assert.equal(new Set(await Promise.all(responses.map((response) => response.text()))).size, 1);

  const cached = await harness.context.fetchCoalescedSourcePlaylist("ignored", {}, "fixture");
  assert.match(await cached.text(), /#EXT-X-ENDLIST/);
  assert.equal(calls, 1);

  harness.advance(15001);
  const expired = await harness.context.fetchCoalescedSourcePlaylist("ignored", {}, "fixture");
  assert.equal(calls, 2);
  assert.match(await expired.text(), /b\.m4s/);
});

test("public VOD reuse respects origin age, signed URLs, private policy and incomplete responses", async () => {
  for (const [policy, suffix, status, secondHit] of [
    ["public, max-age=300", "", 200, true], ["public, max-age=20", "", 200, false],
    ["public, max-age=300", "?expires=1", 200, false], ["private", "", 200, false],
    ["no-store", "", 200, false], ["public, max-age=300", "", 206, false]
  ]) {
    let calls = 0;
    const h = playlistHarness(() => {
      calls++;
      return new Response("#EXTM3U\n#EXTINF:5,\nmedia.ts\n#EXT-X-ENDLIST", {
        status, headers: { "cache-control": policy, age: "5" }
      });
    });
    const get = () => h.context.fetchCoalescedSourcePlaylist("https://media.test/movie.m3u8" + suffix, {}, "same");
    await get();
    h.advance(16000);
    const response = await get();
    assert.equal(calls, secondHit ? 1 : 2);
    if (secondHit) assert.equal(response.headers.get("age"), "21");
    if (status === 206 || /private|no-store/.test(policy)) assert.equal(h.context.sourcePlaylistCache.size, 0);
    h.advance(60000);
    await get();
    assert.equal(calls, secondHit ? 2 : 3);
  }
});

test("live manifests are coalesced in flight but never retained", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const harness = playlistHarness(async () => {
    calls += 1;
    if (calls === 1) return gate;
    return new Response("#EXTM3U\n#EXTINF:1,\nlive.m4s", { status: 200 });
  });
  const first = harness.context.fetchCoalescedSourcePlaylist("live", {}, "live");
  const second = harness.context.fetchCoalescedSourcePlaylist("live", {}, "live");
  await Promise.resolve();
  assert.equal(calls, 1);
  release(new Response("#EXTM3U\n#EXTINF:1,\nlive.m4s", { status: 200 }));
  await Promise.all([first, second]);
  await harness.context.fetchCoalescedSourcePlaylist("live", {}, "live");
  assert.equal(calls, 2);
  assert.equal(harness.context.sourcePlaylistCache.size, 0);
});

test("normal playback and Cast share one AnimeAV1 source lookup", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const context = vm.createContext({
    Array, Date, Map, Promise, encodeURIComponent,
    ANIMEAV1_SOURCE_TIMEOUT_MS: 6500,
    _animeAv1EpisodeSourceCache: new Map(),
    _animeAv1EpisodeSourceInflight: new Map(),
    fetchWithTimeout: async () => {
      calls += 1;
      return gate;
    }
  });
  vm.runInContext(section(
    client,
    "const EPISODE_SOURCE_PAYLOAD_TTL_MS",
    "async function buildAnimeAv1CastCandidate("
  ), context);

  const consumers = Array.from({ length: 100 }, () =>
    context.fetchAnimeAv1EpisodeSourcePayload("fixture", 7)
  );
  await Promise.resolve();
  assert.equal(calls, 1);
  const payload = { ok: true, sources: [], castSources: [{ provider: "UPNShare" }] };
  release({ ok: true, json: async () => payload });
  assert.equal((await Promise.all(consumers)).every((value) => value === payload), true);
  assert.equal(await context.fetchAnimeAv1EpisodeSourcePayload("fixture", 7), payload);
  assert.equal(calls, 1);
});

test("AnimeAV1 HLS fragments use the CDN's reliable open-range path", () => {
  const proxy = section(server, "async function handleSourceProxy(", "function compactCatalogPayload(");
  assert.match(proxy, /refererHost\.toLowerCase\(\) === "animeav1\.uns\.bio"/);
  assert.match(proxy, /isAnimeAv1VodSegment\) headers\.Range = "bytes=0-"/);
  assert.match(proxy, /signal: relayController\.signal/);
});

test("AnimeAV1 fragment verification requires a complete response", () => {
  const probe = section(client, "async function probeMediaBytes(", "function hlsManifestChildLine(");
  assert.match(probe, /refererHost === "animeav1\.uns\.bio"/);
  assert.match(probe, /options\.cacheCompleteSegment \|\| isAnimeAv1VodSegment/);
});

test("progressive health checks separate bounded startup from media throughput", () => {
  const probe = section(client, "async function probeMediaBytes(", "function hlsManifestChildLine(");
  assert.match(probe, /const startedAt = Date\.now\(\)/);
  assert.match(probe, /const bodyStartedAt = Date\.now\(\)/);
  assert.match(probe, /remainingMs = Math\.max\(0, timeoutMs - \(Date\.now\(\) - startedAt\)\)/);
  assert.match(probe, /bytesPerSecond = receivedBytes \/ Math\.max\(0\.001, \(Date\.now\(\) - bodyStartedAt\) \/ 1000\)/);
});

test("HLS verification proves complete first fragment and continuation of second fragment", () => {
  const probe = section(client, "async function probeHlsManifest(", "async function probePlayableFallback(");
  assert.match(probe, /cacheCompleteSegment: index === 0/);
  assert.doesNotMatch(probe, /cacheCompleteSegment: index === 0 && Boolean\(options\.prefetchSegment\)/);
  assert.match(probe, /hlsManifestMediaLines\(manifest, options\.startTime, 2\)/);
});

test("HLS verification rejects invalid first/second fragments and truncated responses", async () => {
  const manifest = "#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXTINF:4,\nseg1.ts\n#EXT-X-ENDLIST";
  const goodChunk = new Uint8Array(40 * 1024);
  for (const mode of ["good", "bad-first", "bad-second", "truncated-first", "wrong-start", "short-range", "wrong-length", "truncated-second", "extra-bytes", "bad-total", "bad-syntax", "html"]) {
    const seen = [];
    const context = vm.createContext({
      Date, URL, TextDecoder, AbortController, Headers, Response, navigator: {},
      location: { origin: "https://app.test", href: "https://app.test/" },
      window: { setTimeout, clearTimeout },
      FALLBACK_PROBE_TIMEOUT_MS: 1500,
      proxiedStreamUrl: (u) => u.startsWith("http") ? `/api/source?url=${encodeURIComponent(u)}` : u,
      originalStreamUrlFromProxy: (u) => u,
      fetchWithTimeout: async (url, init) => {
        seen.push(init.headers?.Range || null);
        if (url.includes("show.m3u8")) return new Response(manifest);
        if (url.includes("seg0.ts")) {
          if (mode === "bad-first") return new Response(null, { status: 404 });
          if (mode === "truncated-first") return new Response(new Uint8Array(1024), { headers: { "Content-Type": "video/mp2t", "Content-Length": String(goodChunk.length) } });
          return new Response(goodChunk, { headers: { "Content-Type": "video/mp2t" } });
        }
        if (url.includes("seg1.ts")) {
          if (mode === "bad-second") return new Response(null, { status: 404 });
          const range = {
            "wrong-start": "bytes 65536-106495/106496",
            "short-range": "bytes 0-40959/81920",
            "bad-total": "bytes 0-40959/40000",
            "bad-syntax": "bytes 0-40959?"
          }[mode] || "bytes 0-40959/40960";
          const headers = { "Content-Type": "video/mp2t", "Content-Range": range };
          if (mode === "wrong-length") headers["Content-Length"] = "65536";
          let body = goodChunk;
          if (mode === "truncated-second") body = goodChunk.slice(1);
          if (mode === "extra-bytes") body = new Uint8Array(goodChunk.length + 1);
          if (mode === "html") body = Buffer.concat([Buffer.from("<html>"), Buffer.alloc(goodChunk.length - 6)]);
          return new Response(body, { status: 206, headers });
        }
        return new Response(null, { status: 404 });
      }
    });
    vm.runInContext(section(client, "function manifestChildUrl(", "function persistVerifiedFallbackSource("), context);
    assert.equal(await context.probeHlsManifest("https://cdn.test/show.m3u8", "", 0, { timeoutMs: 1500 }), mode === "good", mode);
    assert.deepEqual(seen, [null, null, "bytes=0-65535"]);
  }
});

test("UPN second fragment rejects mid-stream failure after 64 KB and Range probes reject ignored or mismatched ranges", async () => {
  const manifest = "#EXTM3U\n#EXTINF:4,\nhttps://cdn.test/seg-1.woff2\n#EXTINF:4,\nhttps://cdn.test/seg-2.woff2\n#EXT-X-ENDLIST";
  const seg1 = new Uint8Array(64 * 1024);
  const upnCtx = vm.createContext({
    Date, URL, TextDecoder, AbortController, Headers, Response, navigator: {},
    location: { origin: "https://app.test", href: "https://app.test/" },
    window: { setTimeout, clearTimeout },
    FALLBACK_PROBE_TIMEOUT_MS: 1500,
    proxiedStreamUrl: (u) => `/api/source?url=${encodeURIComponent(u)}`,
    originalStreamUrlFromProxy: (u) => {
      const parsed = new URL(u, "https://app.test");
      return parsed.searchParams.get("url") || u;
    },
    fetchWithTimeout: async (url) => {
      if (url.includes("show.m3u8")) return new Response(manifest);
      if (url.includes("seg-1.woff2")) return new Response(seg1, { headers: { "Content-Type": "video/mp2t" } });
      if (url.includes("seg-2.woff2")) {
        let pulls = 0;
        return {
          ok: true, status: 200,
          headers: new Headers({ "Content-Type": "video/mp2t" }),
          body: { getReader: () => ({
            read: async () => (++pulls === 1 ? { done: false, value: new Uint8Array(70 * 1024) } : Promise.reject(new Error("reset"))),
            cancel: async () => {}
          }) }
        };
      }
      return new Response(null, { status: 404 });
    }
  });
  vm.runInContext(section(client, "function manifestChildUrl(", "function persistVerifiedFallbackSource("), upnCtx);
  assert.equal(await upnCtx.probeHlsManifest("https://cdn.test/show.m3u8", "https://animeav1.uns.bio/e/1", 0, { timeoutMs: 1500 }), false);

  for (const bad of [{ status: 200, headers: { "Content-Type": "video/mp4" } }, { status: 206, headers: { "Content-Type": "video/mp4", "Content-Range": "bytes 0-1023/2048" } }]) {
    const mp4Ctx = vm.createContext({
      Date, URL, TextDecoder, AbortController, Headers, Response, navigator: {},
      location: { origin: "https://app.test", href: "https://app.test/" },
      window: { setTimeout, clearTimeout },
      FALLBACK_PROBE_TIMEOUT_MS: 1500,
      proxiedStreamUrl: (u) => u,
      originalStreamUrlFromProxy: (u) => u,
      fetchWithTimeout: async () => new Response(new Uint8Array(64 * 1024), bad)
    });
    vm.runInContext(section(client, "function manifestChildUrl(", "function persistVerifiedFallbackSource("), mp4Ctx);
    assert.equal(await mp4Ctx.probeMediaBytes("https://cdn.test/video.mp4", "", 1500, "no-store", { rangeStart: 1024 * 1024 }), false);
  }
});

test("progressive verification requires complete movie data at both requested offsets", async () => {
  for (const start of [0, 1048576]) {
    for (const mode of ["valid", "html", "markup", "ignored", "unknown", "truncated", "wrong"]) {
      const size = 131072;
      const body = Buffer.alloc(size - Number(mode === "truncated"), 0x27);
      if (!start) body.write("\x00\x00\x00\x18ftypisom", "latin1");
      if (mode === "markup") body.write("<p>expired</p>");
      const ctx = vm.createContext({
        Date, URL, TextDecoder, AbortController, Headers, Response, navigator: {},
        location: { origin: "https://app.test", href: "https://app.test/" },
        window: { setTimeout, clearTimeout }, FALLBACK_PROBE_TIMEOUT_MS: 1500,
        proxiedStreamUrl: u => u, originalStreamUrlFromProxy: u => u,
        fetchWithTimeout: async () => {
          if (mode === "html") return new Response("<html>expired</html>".padEnd(48), { headers: { "content-type": "text/html" } });
          const headers = { "content-type": "video/mp4" };
          if (mode === "ignored") return new Response(body, { headers });
          headers["content-range"] = "bytes " + (start + Number(mode === "wrong")) + "-" +
            (start + size - 1) + "/" + (mode === "unknown" ? "*" : 2000000);
          return new Response(body, { status: 206, headers });
        }
      });
      vm.runInContext(section(client, "function manifestChildUrl(", "function persistVerifiedFallbackSource("), ctx);
      assert.equal(await ctx.probeMediaBytes("https://mp4upload.test/video.mp4", "", 1500, "no-store", { rangeStart: start }),
        mode === "valid", mode + " at " + start);
    }
  }
});

test("HLS verification follows extensionless variant playlists", async () => {
  const fetched = [];
  const probed = [];
  const context = vm.createContext({
    Date,
    URL,
    TextDecoder,
    window: { setTimeout, clearTimeout },
    fetchWithTimeout: async (url) => {
      fetched.push(url);
      if (url.includes("opaque-variant")) {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg-1.ts\n#EXTINF:6,\nseg-2.ts", {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" }
        });
      }
      return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000\nhttps://cdn.test/opaque-variant", {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" }
      });
    },
    proxiedStreamUrl: (url) => url,
    originalStreamUrlFromProxy: (url) => url,
    probeMediaBytes: async (url) => {
      probed.push(url);
      return /seg-[12]\.ts$/.test(url);
    }
  });
  vm.runInContext(
    `${section(client, "function manifestChildUrl(", "async function probeMediaBytes(")}\n${section(client, "function hlsManifestChildLine(", "async function probePlayableFallback(")}\n${section(client, "async function readPlaybackProbeText(", "function persistVerifiedFallbackSource(")}`,
    context
  );

  const ok = await context.probeHlsManifest("https://cdn.test/master", "", 0, {
    timeoutMs: 1000
  });
  assert.equal(ok, true);
  assert.equal(fetched.some((url) => url.includes("opaque-variant")), true);
  assert.deepEqual(Array.from(probed), [
    "https://cdn.test/seg-1.ts",
    "https://cdn.test/seg-2.ts"
  ]);
});

test("hosted playback excludes worker-bound VOE, Streamwish, and AnimeAV1 UPN without removing local playback", () => {
  const policy = section(client, "function isProductionIpBoundPlaybackSource(", "function isFastPreferredPlaybackSource(");
  const admission = section(client, "function isAdFreeFallbackCandidate(", "function verifiedFallbackPreference(");
  assert.match(policy, /hostname === "localhost"/);
  assert.match(policy, /identity\.includes\("voe"\)/);
  assert.match(policy, /streamwish\|sfastwish\|playerwish\|wishfast/);
  assert.match(policy, /cdn-centaurus\\\.com/);
  assert.match(policy, /identity\.includes\("cloudwindow-route\.com"\)/);
  assert.match(policy, /identity\.includes\("upnshare"\)/);
  assert.match(policy, /identity\.includes\("animeav1\.uns\.bio"\)/);
  assert.match(admission, /if \(isProductionIpBoundPlaybackSource\(source\)\) return false/);
});

test("Streamtape media ranges refresh and share a worker-local signed token", async () => {
  let calls = 0;
  let release;
  const context = vm.createContext({
    Date,
    Error,
    Map,
    URL,
    encodeURIComponent,
    GENERIC_CRAWL_HEADERS: {},
    HOSTED_RUNTIME: true,
    STREAMTAPE_RELAY_CACHE_TTL_MS: 8000,
    STREAMTAPE_RELAY_CACHE_MAX: 50,
    streamTapeRelayCache: new Map(),
    streamTapeRelayInflight: new Map(),
    fetchWithTimeout: async () => {
      calls += 1;
      await new Promise((resolve) => { release = resolve; });
      return { ok: true, text: async () => "fixture" };
    },
    extractStreamFromEmbed: () => ({
      url: "https://streamtape.com/get_video?id=fixture&expires=2&ip=worker&token=fresh",
      type: "mp4"
    }),
    upstreamHttpError: () => new Error("upstream")
  });
  vm.runInContext(section(
    server,
    "function streamTapeRelayMediaId(",
    "async function handleSourceProxy("
  ), context);

  const stale = "https://streamtape.com/get_video?id=fixture&expires=1&ip=other&token=stale";
  const first = context.resolveStreamTapeMediaForRelay(stale);
  const second = context.resolveStreamTapeMediaForRelay(stale);
  await Promise.resolve();
  assert.equal(calls, 1);
  release();
  const results = await Promise.all([first, second]);
  assert.equal(results[0], results[1]);
  assert.equal(new URL(results[0]).searchParams.get("token"), "fresh");
  assert.equal(await context.resolveStreamTapeMediaForRelay(stale), results[0]);
  assert.equal(calls, 1);

  const proxy = section(server, "async function handleSourceProxy(", "function compactCatalogPayload(");
  assert.match(proxy, /relayTarget = await resolveStreamTapeMediaForRelay\(targetUrl\)/);
  assert.match(proxy, /fetchWithTimeout\(relayTarget, \{ headers, signal: relayController\.signal \}, remainingMs\)/);
});

test("verified resolver VOD fragments are briefly reused by the player", () => {
  const proxy = section(server, "async function handleSourceProxy(", "function compactCatalogPayload(");
  assert.match(proxy, /const isReusableResolverVodSegment\s*=/);
  assert.match(proxy, /isReusableResolverVodSegment[\s\S]+s-maxage=900, stale-while-revalidate=1800/);
});

test("backup discovery waits for a fast production-eligible candidate", () => {
  const sourceLookup = section(client, "async function attachPlaybackSourceOptions(", "async function attachPlaybackFailureFallbacks(");
  const failureLookup = section(client, "async function attachPlaybackFailureFallbacks(", "function playbackLookupKey(");
  assert.match(sourceLookup, /&& isAdFreeFallbackCandidate\(source\)\s*&& isFastPreferredPlaybackSource\(source\)/);
  assert.match(failureLookup, /isAdFreeFallbackCandidate\(source\)\s*&& isFastPreferredPlaybackSource\(source\)/);
});

test("portable HLS verification has time to finish without extending server timeouts", () => {
  assert.match(client, /RELIABLE_PLAYBACK_TOTAL_BUDGET_MS = 14000/);
  assert.match(client, /RELIABLE_PLAYBACK_HANDOFF_VERIFY_MS = 10000/);
  const proxy = section(server, "async function handleSourceProxy(", "function compactCatalogPayload(");
  assert.match(proxy, /fetchMediaWithRecovery\(relayTarget, relayController\.signal/);
  assert.match(server, /return read\(timeoutMs - \(now - startedAt\)\)/);
});

test("JKAnime challenge pages do not become cached episode misses", () => {
  const episodeFetch = section(server, "async function fetchJkanimeEpisode(", "function buildCrawlCatalog(");
  const sourceRoute = section(server, "async function handleJKAnimeSources(", "async function fetchJKAnimeEpisodeSourcesDirect(");
  assert.match(episodeFetch, /async function fetchJkanimeEpisode\(slug, episode, attempt = 0\)/);
  assert.match(episodeFetch, /HOSTED_RUNTIME \? \(attempt === 0 \? 5000 : 8000\) : 12000/);
  assert.match(episodeFetch, /\[408, 500, 502, 503, 504\]/);
  assert.doesNotMatch(episodeFetch, /\[408, 429/);
  assert.match(episodeFetch, /if \(!embeds\.length\)/);
  assert.match(sourceRoute, /if \(status === 404\) jkAnimeSourceCache\.set/);
  assert.match(sourceRoute, /if \(cached\?\.data\?\.ok\)/);
  assert.match(sourceRoute, /stale: true/);
});

test("JKAnime retries one transient hosted abort and then returns sources", async () => {
  let calls = 0;
  const timeouts = [];
  const context = vm.createContext({
    Error,
    Number,
    Response,
    encodeURIComponent,
    JK_BASE: "https://jkanime.test",
    JK_HEADERS: {},
    HOSTED_RUNTIME: true,
    wait: async () => {},
    fetchWithTimeout: async (_url, _options, timeout) => {
      calls += 1;
      timeouts.push(timeout);
      if (calls === 1) throw Object.assign(new Error("timeout"), { name: "AbortError" });
      return new Response('<meta property="og:title" content="Example 7 Sub">');
    },
    parseJkanimeServers: () => [{ server: "Vidhide", url: "https://vidhide.test/embed/1" }],
    jkRankEmbeds: (embeds) => embeds,
    upstreamHttpError: (_label, response) => Object.assign(new Error(`HTTP ${response.status}`), { status: response.status }),
    decodeHtmlEntities: (value) => value,
    prettifyJkSlug: (value) => value
  });
  vm.runInContext(section(server, "async function fetchJkanimeEpisode(", "function buildCrawlCatalog("), context);
  const result = await context.fetchJkanimeEpisode("example", 7);
  assert.equal(calls, 2);
  assert.deepEqual(timeouts, [5000, 8000]);
  assert.equal(result.embeds.length, 1);
  assert.equal(result.title, "Example");
});

test("refreshing a provider clears stale source-family health", () => {
  const refresh = section(client, "function resetEpisodeProviderSource(", "function refreshFailedPlaybackProviders(");
  assert.match(refresh, /playbackSourceHealthCache\.delete/);
  assert.match(refresh, /playbackFamilyHealthCache\.delete\(family\)/);
});

const utils = readFileSync(new URL("../js/utils.js", import.meta.url), "utf8");

function startupHarness(fetchImpl, { cold = false, pathname, visibilityState = "visible", saveData = false } = {}) {
  const calls = [];
  const timers = new Set();
  const context = vm.createContext({
    URL, Response, AbortController, DOMException, API_TIMEOUT_MS: 1000,
    location: new URL(pathname || "/watch/neutral/s1-e1", "https://app.test"),
    document: pathname ? { visibilityState } : undefined,
    navigator: { onLine: true, connection: { saveData } },
    window: {
      setTimeout(fn, ms) { const timer = setTimeout(fn, ms); timers.add(timer); return timer; },
      clearTimeout(timer) { clearTimeout(timer); timers.delete(timer); }
    },
    fetch: async (url, options) => { calls.push({ url, options }); return fetchImpl(url, options); }
  });
  vm.runInContext(section(utils, "let backendReadyAt =", "const metadataJsonCache ="), context);
  if (!cold) vm.runInContext("backendReadyAt = Date.now()", context);
  return { context, calls, timers };
}

const startingResponse = () => Response.json({ ok: false }, {
  status: 503, headers: { "x-zenkai-backend-state": "starting", "cache-control": "no-store" }
});
const readyResponse = () => Response.json({ ok: true, app: "ZenkaiTV", api: "ready" });

test("marked backend startup reads share one health check and resume each request once", async () => {
  let release;
  const health = new Promise(resolve => { release = resolve; });
  const seen = new Set();
  const h = startupHarness(url => {
    if (url === "/api/health") return health;
    if (!seen.has(url)) { seen.add(url); return startingResponse(); }
    return Response.json({ ok: true });
  });
  const reads = ["/api/animeav1/sources?episode=1", "/api/animeav1/latest"].map(url => h.context.fetchWithTimeout(url));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.filter(c => c.url === "/api/health").length, 1);
  release(readyResponse());
  assert.deepEqual((await Promise.all(reads)).map(r => r.status), [200, 200]);
  assert.equal(h.calls.length, 5);
  assert.equal(h.timers.size, 0);
});

test("a marked restart shares the full container deadline on the second health probe", async () => {
  let checks = 0;
  let attempts = 0;
  let finishProbe;
  let secondProbeStarted;
  const started = new Promise(resolve => { secondProbeStarted = resolve; });
  const h = startupHarness(url => {
    if (url === "/api/health") {
      if (++checks === 1) return new Response(null, { status: 503, headers: {
        "x-zenkai-backend-state": "starting", "retry-after": "0"
      } });
      secondProbeStarted();
      return new Promise(resolve => { finishProbe = resolve; });
    }
    if (url.includes("episode=1") && ++attempts === 1) return startingResponse();
    return Response.json({ ok: true });
  });
  const timeouts = [];
  const setTimer = h.context.window.setTimeout;
  h.context.window.setTimeout = (fn, ms) => { timeouts.push(ms); return setTimer(fn, ms); };
  const first = h.context.fetchWithTimeout("/api/animeav1/sources?episode=1");
  await started;
  const second = h.context.fetchWithTimeout("/api/animeav1/sources?episode=2");
  assert.equal(timeouts.filter(ms => ms >= 20000).length, 2);
  finishProbe(readyResponse());
  assert.deepEqual((await Promise.all([first, second])).map(r => r.status), [200, 200]);
  assert.equal(checks, 2);
  assert.equal(attempts, 2);
  assert.equal(h.timers.size, 0);
});

test("cold readiness tolerates multiple marked starting responses within its bounded retry budget", async () => {
  let checks = 0;
  const h = startupHarness(url => {
    if (url === "/api/health") {
      if (++checks <= 2) return new Response(null, { status: 503, headers: {
        "x-zenkai-backend-state": "starting", "retry-after": "0"
      } });
      return readyResponse();
    }
    return Response.json({ ok: true });
  }, { cold: true });
  assert.equal((await h.context.fetchWithTimeout("/api/animeav1/sources")).status, 200);
  assert.equal(checks, 3);
  assert.equal(h.timers.size, 0);

  let stuckChecks = 0;
  const stuck = startupHarness(url => {
    if (url === "/api/health") {
      stuckChecks++;
      return new Response(null, { status: 503, headers: {
        "x-zenkai-backend-state": "starting", "retry-after": "0"
      } });
    }
    return Response.json({ ok: true });
  }, { cold: true });
  await assert.rejects(stuck.context.fetchWithTimeout("/api/animeav1/sources"), /Backend temporarily unavailable/);
  assert.equal(stuckChecks, 9);
  assert.equal(stuck.timers.size, 0);

  let clock = 100000;
  let fourCalls = 0;
  const four503s = startupHarness(url => {
    if (url === "/api/health") {
      clock += 600;
      if (++fourCalls <= 4) return new Response(null, { status: 503, headers: {
        "x-zenkai-backend-state": "starting", "retry-after": "10"
      } });
      return readyResponse();
    }
    return Response.json({ ok: true });
  }, { cold: true });
  four503s.context.Date = { now: () => clock };
  const origSetTimeout = four503s.context.window.setTimeout;
  four503s.context.window.setTimeout = (fn, ms) => {
    if (ms === 10000) { clock += 10000; return origSetTimeout(fn, 0); }
    return origSetTimeout(fn, ms);
  };
  assert.equal((await four503s.context.fetchWithTimeout("/api/animeav1/sources")).status, 200);
  assert.equal(fourCalls, 5);
  assert.equal(four503s.timers.size, 0);
});

test("the last health probe can only consume the time left in the shared startup window", async () => {
  let clock = 100000;
  let checks = 0;
  const h = startupHarness(() => {
    if (++checks > 2) return readyResponse();
    clock += 22000;
    return new Response(null, { status: 503, headers: { "x-zenkai-backend-state": "starting", "retry-after": "0" } });
  }, { cold: true });
  h.context.Date = { now: () => clock };
  const budgets = [];
  const arm = h.context.window.setTimeout;
  h.context.window.setTimeout = (fn, ms) => { if (ms) budgets.push(ms); return arm(fn, ms); };
  await h.context.ensureBackendReady();
  assert.deepEqual(budgets.filter(ms => ms >= 6000), [24000, 25000, 6000]);
  assert.equal(h.timers.size, 0);
});

test("ordinary outages, media bytes, other origins and writes are never startup-replayed", async () => {
  for (const [url, options, response] of [
    ["/api/animeav1/sources", {}, Response.json({}, { status: 503 })],
    ["/api/animeav1/sources", {}, Response.json({}, { status: 429 })],
    ["/api/source?url=opaque", { headers: { Range: "bytes=0-3" } }, startingResponse()],
    ["/api/health", {}, startingResponse()],
    ["https://provider.test/api/sources", {}, startingResponse()],
    ["/api/settings", { method: "POST", body: "neutral" }, startingResponse()]
  ]) {
    const h = startupHarness(() => response);
    assert.equal(await h.context.fetchWithTimeout(url, options), response);
    assert.equal(h.calls.length, 1);
    assert.equal(h.timers.size, 0);
  }
});

test("failed health and repeated startup errors do not loop or claim successful playback", async () => {
  for (const healthy of [true, false]) {
    const h = startupHarness(url => url === "/api/health"
      ? (healthy ? readyResponse() : Response.json({}, { status: 503 })) : startingResponse());
    assert.equal((await h.context.fetchWithTimeout("/api/animeav1/sources")).status, 503);
    assert.equal(h.calls.length, healthy ? 3 : 2);
    assert.equal(h.timers.size, 0);
  }
});

test("a failed health recovery holds detail requests until the next readiness window", async () => {
  let resolveHealth;
  const health = new Promise(resolve => { resolveHealth = resolve; });
  const h = startupHarness(url => url === "/api/health" ? health : startingResponse());
  const first = h.context.fetchWithTimeout("/api/animeav1/sources");
  await new Promise(setImmediate);
  const incoming = ["/api/anilist/media", "/api/description", "/api/skip-times"].map(url =>
    assert.rejects(h.context.fetchWithTimeout(url), /temporarily unavailable/));
  resolveHealth(new Response(null, {status: 503}));
  assert.equal((await first).status, 503);
  await Promise.all(incoming);
  await assert.rejects(h.context.fetchWithTimeout("/api/animeyt/sources"), /temporarily unavailable/);
  assert.deepEqual(h.calls.map(c => c.url), ["/api/animeav1/sources", "/api/health"]);
});

test("episode cancellation stops its startup recovery without cancelling another consumer", async () => {
  let release;
  const health = new Promise(resolve => { release = resolve; });
  const seen = new Set();
  const h = startupHarness(url => {
    if (url === "/api/health") return health;
    if (!seen.has(url)) { seen.add(url); return startingResponse(); }
    return Response.json({ ok: true });
  });
  const controller = new AbortController();
  const cancelled = h.context.fetchWithTimeout("/api/animeav1/sources?episode=1", { signal: controller.signal });
  const rejected = assert.rejects(cancelled, { name: "AbortError" });
  const next = h.context.fetchWithTimeout("/api/animeav1/sources?episode=2");
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await rejected;
  release(readyResponse());
  assert.equal((await next).status, 200);
  assert.equal(h.calls.filter(c => c.url.includes("episode=1")).length, 1);
  assert.equal(h.calls.filter(c => c.url === "/api/health").length, 1);
  assert.equal(h.timers.size, 0);
});

test("metadata startup recovery stays within the original caller timeout", async () => {
  let release;
  const health = new Promise(resolve => { release = resolve; });
  const h = startupHarness(url => url === "/api/health" ? health : startingResponse());
  await assert.rejects(h.context.fetchWithTimeout("/api/anilist/media", {}, 20), { name: "TimeoutError" });
  release(readyResponse());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 2);
  assert.equal(h.timers.size, 0);
});

test("a marked restart suspends only the source deadline and rearms it for one replay", async () => {
  let finishHealth;
  const health = new Promise(resolve => { finishHealth = resolve; });
  let attempts = 0;
  const h = startupHarness((url, { signal }) => {
    if (url === "/api/health") return health;
    if (++attempts === 1) return startingResponse();
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const pending = h.context.fetchWithTimeout("/api/animeav1/sources", {}, 15);
  const rejected = assert.rejects(pending, { name: "TimeoutError" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.timers.size, 1, "only the shared readiness timer runs while the container starts");
  finishHealth(readyResponse());
  await rejected;
  assert.equal(attempts, 2);
  assert.equal(h.timers.size, 0);
});

test("a visible detail or watch entry starts the shared readiness check ahead of Play", async () => {
  for (const pathname of ["/anime/neutral", "/watch/neutral/s1-e1"]) {
    let ready;
    const h = startupHarness(() => new Promise(resolve => { ready = resolve; }), { cold: true, pathname });
    assert.deepEqual(h.calls.map(c => c.url), ["/api/health"]);
    const play = h.context.ensureBackendReady();
    ready(readyResponse());
    await play;
    assert.equal(h.calls.length, 1);
    assert.equal(h.timers.size, 0);
  }
  for (const page of [{ pathname: "/" }, { pathname: "/anime/neutral", saveData: true },
    { pathname: "/watch/neutral/s1-e1", visibilityState: "hidden" }]) {
    const h = startupHarness(() => assert.fail("unexpected readiness request"), { cold: true, ...page });
    assert.equal(h.calls.length, 0);
  }
});

test("cold reads share readiness before their shorter source deadlines start", async () => {
  let release;
  const health = new Promise(resolve => { release = resolve; });
  const h = startupHarness(url => url === "/api/health" ? health : Response.json({ ok: true }), { cold: true });
  const reads = Array.from({ length: 20 }, (_, n) => h.context.fetchWithTimeout(`/api/animeav1/sources?episode=${n}`, {}, 10));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(h.calls.length, 1, "no source request or source timeout should run during startup");
  assert.equal(h.calls[0].url, "/api/health");
  release(readyResponse());
  assert.equal((await Promise.all(reads)).every(r => r.status === 200), true);
  assert.equal(h.calls.length, 21, "each original read is sent once, never replayed");
  await h.context.fetchWithTimeout("/api/animeav1/sources?episode=21");
  assert.equal(h.calls.filter(c => c.url === "/api/health").length, 1);
  assert.equal(h.timers.size, 0);
});

test("cold readiness cancellation neither sends the old episode nor cancels another consumer", async () => {
  let release;
  const health = new Promise(resolve => { release = resolve; });
  const h = startupHarness(url => url === "/api/health" ? health : Response.json({ ok: true }), { cold: true });
  const controller = new AbortController();
  const first = h.context.fetchWithTimeout("/api/animeav1/sources?episode=1", { signal: controller.signal });
  const rejected = assert.rejects(first, { name: "AbortError" });
  const next = h.context.fetchWithTimeout("/api/animeav1/sources?episode=2");
  controller.abort();
  await rejected;
  release(readyResponse());
  assert.equal((await next).status, 200);
  assert.deepEqual(h.calls.map(c => c.url), ["/api/health", "/api/animeav1/sources?episode=2"]);
  assert.equal(h.timers.size, 0);
});

test("an unavailable backend has a short shared cooldown without provider requests or polling", async () => {
  const h = startupHarness(() => Response.json({ ok: false }, { status: 503 }), { cold: true });
  await assert.rejects(h.context.fetchWithTimeout("/api/animeav1/sources"), /Backend temporarily unavailable/);
  await assert.rejects(h.context.fetchWithTimeout("/api/jkanime/sources"), /Backend temporarily unavailable/);
  assert.equal(h.calls.length, 1);
  vm.runInContext("backendUnavailableUntil = 0", h.context);
  await assert.rejects(h.context.ensureBackendReady(), /Backend temporarily unavailable/);
  assert.equal(h.calls.length, 2);
  assert.equal(h.timers.size, 0);
});

test("a failed readiness check counts as our own server being away, not as a lost provider", async () => {
  for (const health of [
    () => Response.json({ ok: false }, { status: 503 }), () => Response.json({ ok: false }), () => { throw new TypeError("Failed to fetch"); }
  ]) {
    const h = startupHarness(health, { cold: true });
    vm.runInContext(section(utils, "const metadataJsonCache =", "async function fetchWithRetry("), h.context);
    const away = { message: "Backend temporarily unavailable", status: 503 };
    await assert.rejects(h.context.ensureBackendReady(), away);
    await assert.rejects(h.context.fetchMetadataJson("/api/jikan/episodes?id=1"), away, "still in its own cooldown");
    const pause = vm.runInContext("jikanMetadataRetryAt - Date.now()", h.context);
    assert.ok(pause > 9000 && pause <= 10000, `${pause} ms`);
    assert.equal(h.calls.length, 1);
  }
});

test("readiness bounds both a stalled transport and a stalled health body", async () => {
  for (const stage of ["transport", "body"]) {
    const hung = new Promise(() => {});
    const h = startupHarness(() => stage === "transport" ? hung : { ok: true, json: () => hung }, { cold: true });
    const originalTimeout = h.context.window.setTimeout;
    h.context.window.setTimeout = (fn, ms) => {
      assert.equal(ms, 24000);
      return originalTimeout(fn, 20);
    };
    await assert.rejects(h.context.fetchWithTimeout("/api/animeav1/sources"), /Backend temporarily unavailable/);
    assert.equal(h.calls.length, 1);
    assert.equal(h.timers.size, 0);
  }
});

test("readiness expires before container sleep; cached API responses cannot extend it", async () => {
  const h = startupHarness(url => url === "/api/health" ? readyResponse()
    : Response.json({}, { headers: { "x-zenkai-gateway-cache": "BYPASS" } }), { cold: true });
  await h.context.fetchWithTimeout("/api/animeav1/latest");
  vm.runInContext("backendReadyAt = Date.now() - 240001", h.context);
  await h.context.fetchWithTimeout("/api/animeav1/latest");
  assert.equal(h.calls.filter(c => c.url === "/api/health").length, 2);
  vm.runInContext("backendReadyAt = Date.now() - 200000", h.context);
  await h.context.fetchWithTimeout("/api/animeav1/latest");
  assert.ok(vm.runInContext("Date.now() - backendReadyAt", h.context) >= 200000);
  const edge = startupHarness(() => Response.json({}, { headers: { "x-zenkai-gateway-cache": "HIT" } }));
  vm.runInContext("backendReadyAt = Date.now() - 200000", edge.context);
  await edge.context.fetchWithTimeout("/api/catalog");
  assert.ok(vm.runInContext("Date.now() - backendReadyAt", edge.context) >= 200000);
});

test("readiness never gates media, images, writes, other origins or file-based clients", async () => {
  for (const [url, options] of [
    ["/api/source?url=opaque", {}], ["/api/image?src=opaque", {}], ["/api/health", {}],
    ["/api/settings", { method: "POST" }], ["https://provider.test/api/sources", {}]
  ]) {
    const h = startupHarness(() => Response.json({}), { cold: true });
    await h.context.fetchWithTimeout(url, options);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].url, url);
  }
  const file = startupHarness(() => assert.fail("file-based clients must not issue a relative health fetch"), { cold: true });
  file.context.location.href = "file:///android_asset/index.html";
  await file.context.ensureBackendReady();
});

test("a pre-cancelled cold read does not wake the backend", async () => {
  const h = startupHarness(() => assert.fail("no network request"), { cold: true });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(h.context.fetchWithTimeout("/api/animeav1/sources", { signal: controller.signal }), { name: "AbortError" });
  assert.equal(h.timers.size, 0);
});

test("network rejection after the request deadline remains cancellation, not a fake provider error", async () => {
  const h = startupHarness((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new TypeError("network unavailable")), { once: true });
  }));
  await assert.rejects(h.context.fetchWithTimeout("/api/animeav1/sources", {}, 10), { name: "TimeoutError" });
  assert.equal(h.calls.length, 1);
  assert.equal(h.timers.size, 0);
});

test("the service worker preserves real provider responses and transport failures separately", async () => {
  const listeners = new Map();
  let result = Response.json({ ok: false, source: "neutral" }, { status: 503 });
  let cached;
  const context = vm.createContext({ URL, Response,
    self: { location: { origin: "https://app.test" }, addEventListener: (name, fn) => listeners.set(name, fn) },
    caches: { match: async () => cached },
    fetch: async () => { if (result instanceof Error) throw result; return result; }
  });
  vm.runInContext(readFileSync(new URL("../service-worker.js", import.meta.url), "utf8"), context);
  const read = (path = "/api/animeav1/sources") => {
    let promise;
    listeners.get("fetch")({ request: new Request("https://app.test" + path), respondWith: value => { promise = value; } });
    return promise;
  };
  assert.equal(await read(), result);
  result = new TypeError("network unavailable");
  await assert.rejects(read(), { name: "TypeError" });
  result = new DOMException("cancelled", "AbortError");
  await assert.rejects(read(), { name: "AbortError" });
  const route = "/anime/neutral-series";
  await assert.rejects(read(route), { name: "AbortError" });
  result = new TypeError("offline");
  const offline = await read(route);
  assert.equal(offline.status, 503);
  assert.equal(offline.statusText, "Offline");
  cached = new Response("cached");
  assert.equal(await read(route), cached);
});

function serviceWorkerCacheHarness({ fail = "", cached = null, writeGate = null, cacheKeys = [], response = new Response("neutral-image", {
  headers: { "Content-Type": "image/webp" }
}) } = {}) {
  const listeners = new Map();
  const requests = [];
  const reads = [];
  const writes = [];
  const deletes = [];
  const background = [];
  const cache = {
    match: async (key) => { reads.push(key); if (fail === "read") throw new Error("Cache unavailable"); return cached?.clone(); },
    put: async (key, value) => {
      writes.push({ key, status: value.status });
      if (writeGate) await writeGate;
      if (fail === "write") throw new DOMException("Storage full", "QuotaExceededError");
      if (value.status === 206 || value.headers.get("vary") === "*") throw new TypeError("Unsupported cache response");
    },
    keys: async () => cacheKeys,
    delete: async (key) => { deletes.push(key); if (fail === "trim") throw new Error("Cache unavailable"); return true; }
  };
  const context = vm.createContext({ URL, Response, Promise,
    self: { location: { origin: "https://app.test", href: "https://app.test/service-worker.js" },
      addEventListener: (name, fn) => listeners.set(name, fn) },
    caches: { open: async () => { if (fail === "open") throw new Error("Cache unavailable"); return cache; },
      match: cache.match },
    fetch: async (request) => { requests.push(request); return response.clone(); }
  });
  vm.runInContext(readFileSync(new URL("../service-worker.js", import.meta.url), "utf8"), context);
  return { requests, reads, writes, deletes, background,
    request: (url, init = {}, mode = "") => {
      let result;
      const request = new Request(url, init);
      if (mode) Object.defineProperty(request, "mode", { value: mode });
      listeners.get("fetch")({ request, respondWith: value => { result = value; },
        waitUntil: task => background.push(task) });
      return result;
    },
    drain: async () => { for (const task of background) await task; }
  };
}

test("service worker image cache write failure preserves a successful download", async () => {
  const h = serviceWorkerCacheHarness({ fail: "write" });
  const response = await h.request("https://app.test/api/image?src=neutral&w=400&q=80");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "neutral-image");
  await h.drain();
  assert.equal(h.requests.length, 1);
});

test("service worker slow cache writes do not hold a successful image response", async () => {
  let release;
  const writeGate = new Promise(resolve => { release = resolve; });
  const h = serviceWorkerCacheHarness({ writeGate });
  let timer;
  try {
    const result = await Promise.race([
      h.request("https://app.test/api/image?src=neutral"),
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Download waited for storage")), 2000); })
    ]);
    assert.equal(result.status, 200);
    assert.equal(await result.text(), "neutral-image");
    assert.equal(h.requests.length, 1);
    assert.equal(h.background.length, 1);
  } finally {
    clearTimeout(timer);
    release();
    await h.drain();
  }
});

test("service worker artwork trimming keeps its FIFO bound and tolerates deletion failure", async () => {
  for (const fail of ["", "trim"]) {
    const cacheKeys = Array.from({ length: 502 }, (_, index) => `neutral-${index}`);
    const h = serviceWorkerCacheHarness({ fail, cacheKeys });
    const response = await h.request("https://app.test/api/image?src=neutral");
    assert.equal(response.status, 200);
    await response.text();
    await h.drain();
    assert.deepEqual(h.deletes, cacheKeys.slice(0, 2));
    assert.equal(h.requests.length, 1);
  }
});

test("service worker image cache read/open failure falls through to one network request", async () => {
  for (const fail of ["open", "read"]) {
    const h = serviceWorkerCacheHarness({ fail });
    const response = await h.request("https://app.test/api/image?src=neutral");
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "neutral-image");
    await h.drain();
    assert.equal(h.requests.length, 1);
  }
});

test("service worker ignores legacy empty artwork responses instead of pinning a broken poster", async () => {
  const h = serviceWorkerCacheHarness({ cached: new Response(null, { status: 204 }) });
  const response = await h.request("https://app.test/api/image?src=neutral");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "neutral-image");
  await h.drain();
  assert.equal(h.requests.length, 1);
});

test("service worker healthy artwork cache hits need no network or background write", async () => {
  const h = serviceWorkerCacheHarness({ cached: new Response("cached-image", {
    headers: { "Content-Type": "image/webp" }
  }) });
  const response = await h.request("https://app.test/api/image?src=neutral");
  assert.equal(await response.text(), "cached-image");
  assert.equal(h.requests.length, 0);
  assert.equal(h.writes.length, 0);
  assert.equal(h.background.length, 0);
});

test("service worker does not persist empty, error or non-image artwork responses", async () => {
  for (const response of [new Response(null, { status: 204 }),
    new Response("unavailable", { status: 404 }), new Response("unavailable", { status: 503 }),
    new Response("neutral-page", { headers: { "Content-Type": "text/html" } })]) {
    const h = serviceWorkerCacheHarness({ response });
    const result = await h.request("https://app.test/api/image?src=neutral");
    assert.equal(result.status, response.status);
    assert.equal(await result.text(), await response.text());
    await h.drain();
    assert.equal(h.writes.length, 0);
    assert.equal(h.requests.length, 1);
  }
});

test("service worker player shell cache failures preserve one canonical document download", async () => {
  const version = readFileSync(new URL("../service-worker.js", import.meta.url), "utf8")
    .match(/CACHE_NAME = "zenkaitv-v(\d+)"/)[1];
  for (const fail of ["open", "read", "write"]) {
    const h = serviceWorkerCacheHarness({ fail, response: new Response("neutral-player", {
      headers: { "Content-Type": "text/html" }
    }) });
    const result = await h.request(`https://app.test/player/player.html?v=${version}&title=neutral`, {}, "navigate");
    assert.equal(result.status, 200);
    assert.equal(await result.text(), "neutral-player");
    await h.drain();
    assert.deepEqual(h.requests, [`./player/player.html?v=${version}`]);
  }
});

test("service worker player queries reuse only the canonical cached document", async () => {
  const version = readFileSync(new URL("../service-worker.js", import.meta.url), "utf8")
    .match(/CACHE_NAME = "zenkaitv-v(\d+)"/)[1];
  const h = serviceWorkerCacheHarness({ cached: new Response("cached-player") });
  for (const title of ["first", "second"]) {
    const result = await h.request(`https://app.test/player/player.html?v=${version}&title=${title}`, {}, "navigate");
    assert.equal(await result.text(), "cached-player");
  }
  assert.deepEqual(h.reads, [`./player/player.html?v=${version}`, `./player/player.html?v=${version}`]);
  assert.equal(h.requests.length, 0);
  assert.equal(h.background.length, 0);
});

test("service worker static cache read/write failures preserve online script responses", async () => {
  for (const fail of ["open", "read", "write"]) {
    const h = serviceWorkerCacheHarness({ fail, response: new Response("void 0;", {
      headers: { "Content-Type": "application/javascript" }
    }) });
    const response = await h.request("https://app.test/client.js?v=neutral");
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "void 0;");
    await h.drain();
    assert.equal(h.requests.length, 1);
  }
});

test("service worker external cache hits return immediately and hold one background refresh", async () => {
  const h = serviceWorkerCacheHarness({ cached: new Response("cached-image"), fail: "write" });
  const result = await h.request("https://cdn.test/neutral.webp");
  assert.equal(await result.text(), "cached-image");
  await h.drain();
  assert.equal(h.requests.length, 1);
  assert.equal(h.writes.length, 1);
  assert.ok(h.background.length > 0);
});

test("service worker cache writes never store partial or wildcard-Vary responses", async () => {
  for (const response of [new Response("neutral-range", { status: 206 }),
    new Response("neutral-vary", { headers: { Vary: "*" } }),
    new Response("neutral-vary", { headers: { Vary: "Accept-Encoding, *" } })]) {
    const h = serviceWorkerCacheHarness({ response });
    const result = await h.request("https://cdn.test/neutral.js");
    assert.equal(result.status, response.status);
    await result.text();
    await h.drain();
    assert.equal(h.writes.length, 0);
    assert.equal(h.requests.length, 1);
  }
});

test("service worker external cache failures do not replay a successful network response", async () => {
  for (const fail of ["open", "read", "write"]) {
    const h = serviceWorkerCacheHarness({ fail });
    const response = await h.request("https://cdn.test/neutral.webp");
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "neutral-image");
    await h.drain();
    assert.equal(h.requests.length, 1);
  }
});

test("service worker forwards source and episode API requests once without touching Cache Storage", async () => {
  for (const path of ["/api/source?url=https%3A%2F%2Fmedia.test%2Fneutral.m3u8", "/api/animeav1/sources?id=neutral"]) {
    const h = serviceWorkerCacheHarness({ fail: "open" });
    const request = new Request("https://app.test" + path, { headers: { Range: "bytes=0-1023" } });
    const response = await h.request(request.url, { headers: request.headers });
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].headers.get("range"), "bytes=0-1023");
    assert.equal(h.writes.length, 0);
    assert.equal(h.background.length, 0);
  }
});

test("service worker media Range passthrough preserves the partial body and response headers", async () => {
  const h = serviceWorkerCacheHarness({ fail: "open", response: new Response("range", {
    status: 206, headers: { "Content-Type": "video/mp4", "Content-Range": "bytes 0-4/10", "Accept-Ranges": "bytes" }
  }) });
  const result = await h.request("https://app.test/api/source?url=https%3A%2F%2Fmedia.test%2Fneutral.mp4", {
    headers: { Range: "bytes=0-4" }
  });
  assert.equal(result.status, 206);
  assert.equal(result.headers.get("content-range"), "bytes 0-4/10");
  assert.equal(result.headers.get("accept-ranges"), "bytes");
  assert.equal(await result.text(), "range");
  assert.equal(h.requests[0].headers.get("range"), "bytes=0-4");
  assert.equal(h.requests.length, 1);
  assert.equal(h.writes.length, 0);
  assert.equal(h.reads.length, 0);
  assert.equal(h.background.length, 0);
});

function metadataHarness(fetchImpl) {
  let now = 100000;
  const calls = [];
  const context = vm.createContext({
    URL,
    Date: class extends Date { static now() { return now; } },
    API_TIMEOUT_MS: 5000,
    location: { origin: "https://app.test", href: "https://app.test/anime/example" },
    fetchWithTimeout: async (...args) => { calls.push(args); return fetchImpl(...args); }
  });
  vm.runInContext(section(utils, "const metadataJsonCache =", "async function fetchWithRetry("), context);
  return { context, calls, advance: ms => { now += ms; } };
}

const metadataResponse = (body, control = "public, max-age=30") => new Response(JSON.stringify(body), {
  headers: { "cache-control": control }
});

test("100 metadata consumers share one HTTP request and receive independent objects", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const h = metadataHarness(() => gate);
  const consumers = Array.from({ length: 100 }, () => h.context.fetchMetadataJson("/api/anilist/media?id=21", 8000));
  assert.equal(h.calls.length, 1);
  release(metadataResponse({ ok: true, media: { id: 21, title: "One Piece" } }));
  const data = await Promise.all(consumers);
  data[0].media.title = "Changed by one consumer";
  assert.equal(data[1].media.title, "One Piece");
  assert.equal((await h.context.fetchMetadataJson("/api/anilist/media?id=21")).media.title, "One Piece");
  assert.equal(h.calls.length, 1);
  assert.equal(vm.runInContext("metadataJsonInflight.size", h.context), 0);
});

test("metadata reuse honors browser max-age, CDN age, no-store and explicit refresh", async () => {
  const h = metadataHarness(() => new Response('{"data":[1]}', {
    headers: { "cache-control": "public, max-age=30, s-maxage=86400", age: "20" }
  }));
  await h.context.fetchMetadataJson("/api/jikan/full?id=1");
  h.advance(9999);
  await h.context.fetchMetadataJson("/api/jikan/full?id=1");
  assert.equal(h.calls.length, 1);
  h.advance(1);
  await h.context.fetchMetadataJson("/api/jikan/full?id=1");
  assert.equal(h.calls.length, 2);
  await h.context.fetchMetadataJson("/api/jikan/full?id=1", 10000, { refresh: true });
  assert.equal(h.calls.length, 3);

  const uncached = metadataHarness(() => metadataResponse({ data: [] }, "no-store, max-age=0"));
  await uncached.context.fetchMetadataJson("/api/jikan/full?id=1");
  await uncached.context.fetchMetadataJson("/api/jikan/full?id=1");
  assert.equal(uncached.calls.length, 2);
});

test("metadata keys merge parameter order but never languages, formats, or expected episodes", async () => {
  const h = metadataHarness(() => metadataResponse({ data: [] }));
  await h.context.fetchMetadataJson("/api/tmdb/search?q=Example&year=2026");
  await h.context.fetchMetadataJson("/api/tmdb/search?year=2026&q=Example");
  assert.equal(h.calls.length, 1);
  await h.context.fetchMetadataJson("/api/tmdb/search?q=Example&year=2026&type=movie");
  await h.context.fetchMetadataJson("/api/tmdb/search?q=Example&year=2026&language=es");
  await h.context.fetchMetadataJson("/api/jikan/episodes?id=1&episode=12");
  await h.context.fetchMetadataJson("/api/jikan/episodes?id=1&episode=13");
  assert.equal(h.calls.length, 5);
  await assert.rejects(h.context.fetchMetadataJson("/api/source?url=video"));
  await assert.rejects(h.context.fetchMetadataJson("/api/language/preferences"));
  await assert.rejects(h.context.fetchMetadataJson("https://elsewhere.test/api/anilist/media?id=21"));
  assert.equal(h.calls.length, 5);
});

test("metadata rate-limit cooldown honors Retry-After and permits recovery", async () => {
  let limited = true;
  const h = metadataHarness(() => limited
    ? new Response("limited", { status: 429, headers: { "retry-after": "15" } })
    : metadataResponse({ ok: true, media: { id: 21 } }));
  await assert.rejects(h.context.fetchMetadataJson("/api/anilist/media?id=21"), { status: 429 });
  await assert.rejects(h.context.fetchMetadataJson("/api/anilist/media?id=21", 8000, { refresh: true }), { status: 429 });
  assert.equal(h.calls.length, 1);
  h.advance(15000);
  limited = false;
  assert.equal((await h.context.fetchMetadataJson("/api/anilist/media?id=21")).media.id, 21);
  assert.equal(h.calls.length, 2);
});

test("gateway backoff is limited to the failed metadata URL and expires even after forced reads", async () => {
  const url = "/api/tmdb/season?id=7&season=2";
  for (const [status, retry] of [[502, "10"], [503, new Date(110000).toUTCString()], [504, "10"]]) {
    let down = true;
    const h = metadataHarness(key => down && key === url
      ? new Response(null, { status, headers: { "retry-after": retry } })
      : metadataResponse({ ok: true }));
    await assert.rejects(h.context.fetchMetadataJson(url), { status });
    down = false;
    h.advance(9999);
    await assert.rejects(h.context.fetchMetadataJson("/api/tmdb/season?season=2&id=7", 8000, { refresh: true }), { status });
    assert.equal(h.calls.length, 1);
    assert.equal((await h.context.fetchMetadataJson("/api/tmdb/tv?id=7")).ok, true);
    h.advance(1);
    assert.equal((await h.context.fetchMetadataJson(url)).ok, true);
    assert.equal(h.calls.length, 3);
  }
});

test("failed metadata is not pinned and the cache has a bounded entry count", async () => {
  let failed = true;
  const h = metadataHarness(() => failed
    ? new Response("outage", { status: 503 })
    : metadataResponse({ ok: true, media: { id: 21 } }));
  await assert.rejects(h.context.fetchMetadataJson("/api/anilist/media?id=21"), { status: 503 });
  failed = false;
  await h.context.fetchMetadataJson("/api/anilist/media?id=21");
  assert.equal(h.calls.length, 2);
  for (let id = 1; id <= 150; id++) await h.context.fetchMetadataJson(`/api/anilist/media?id=${id}`);
  assert.equal(vm.runInContext("metadataJsonCache.size", h.context), 128);
});

test("a Jikan outage skips other titles without discarding healthy cached metadata", async () => {
  let down = false;
  const h = metadataHarness(() => metadataResponse(down
    ? { ok: false, unavailable: true, retryAfterMs: 60000, data: null }
    : { ok: true, data: { title: "Cached" } }, "public, max-age=300"));
  await h.context.fetchMetadataJson("/api/jikan/full?id=1");
  down = true;
  await h.context.fetchMetadataJson("/api/jikan/full?id=2");
  const cooldown = await h.context.fetchMetadataJson("/api/jikan/episodes?id=3", 8000, { refresh: true });
  assert.equal(cooldown.unavailable, true);
  assert.equal(cooldown.notFound, undefined);
  assert.equal(cooldown.data.length, 0);
  assert.equal((await h.context.fetchMetadataJson("/api/jikan/full?id=1")).data.title, "Cached");
  await h.context.fetchMetadataJson("/api/anilist/media?id=21");
  assert.equal(h.calls.length, 3);
  h.advance(60000);
  down = false;
  assert.equal((await h.context.fetchMetadataJson("/api/jikan/full?id=3")).data.title, "Cached");
  assert.equal(h.calls.length, 4);
});

test("our own server restarting pauses Jikan briefly, a limit or a timeout for a minute", async () => {
  for (const [status, headers, pause] of [[502, {}, 10000], [503, {}, 10000], [429, {}, 60000], [429, { "retry-after": "90" }, 90000]]) {
    let down = true;
    const h = metadataHarness(() => down ? new Response("down", { status, headers }) : metadataResponse({ data: { title: "Recovered" } }));
    await assert.rejects(h.context.fetchMetadataJson("/api/jikan/full?id=1"), { status });
    down = false;
    h.advance(pause - 1);
    assert.equal((await h.context.fetchMetadataJson("/api/jikan/full?id=2")).reason, "cooldown", `${status} ${pause}`);
    h.advance(1);
    assert.equal((await h.context.fetchMetadataJson("/api/jikan/full?id=2")).data.title, "Recovered");
  }
});

test("a Jikan client timeout stops cross-title requests but recovers after backoff", async () => {
  let down = true;
  const h = metadataHarness(() => {
    if (down) throw new Error("network timeout");
    return metadataResponse({ data: { title: "Recovered" } });
  });
  await assert.rejects(h.context.fetchMetadataJson("/api/jikan/full?id=1"));
  assert.equal((await h.context.fetchMetadataJson("/api/jikan/full?id=2")).unavailable, true);
  assert.equal(h.calls.length, 1);
  h.advance(60000);
  down = false;
  assert.equal((await h.context.fetchMetadataJson("/api/jikan/full?id=2")).data.title, "Recovered");
  assert.equal(h.calls.length, 2);
});

function relayHarness(fetchImpl) {
  let now = 100000;
  const calls = [];
  const c = vm.createContext({
    URL, URLSearchParams, AbortController, Buffer, Readable, ReadableStream, pipeline,
    Response, setTimeout, clearTimeout,
    Date: class extends Date { static now() { return now; } },
    sourceFailureCache: new Map(), SOURCE_FAILURE_CACHE_MAX: 200, SOURCE_FAILURE_TTL_MS: 15000,
    sourcePlaylistCache: new Map(), sourcePlaylistInflight: new Map(),
    SOURCE_PLAYLIST_MEMORY_TTL_MS: 15000, SOURCE_PLAYLIST_CACHE_MAX: 100,
    SECURITY_HEADERS: {}, SOURCE_REFRESH_CACHE_HEADERS: { "Cache-Control": "private, no-store" },
    UNDERHENTAI_HEADERS: { "User-Agent": "test" },
    isLuluStreamHost: embeds.isLuluStreamHost,
    sanitizeCastCodecs: () => "", mediaCorsHeaders: () => ({ "Access-Control-Allow-Origin": "*" }),
    rewriteM3u8Playlist: text => text, log: () => {},
    sendJson: (response, body, status, headers) => {
      response.writeHead(status, headers);
      response.end(JSON.stringify(body));
    },
    fetchWithTimeout: async (...args) => { calls.push(args); return fetchImpl(...args); },
    fetch: async (...args) => { calls.push(args); return fetchImpl(...args); }
  });
  vm.runInContext(section(server, "function coalesceInflight(", "function anilistCoalesce("), c);
  vm.runInContext(section(server, "function sourcePlaylistIsVod(", "function compactCatalogPayload("), c);
  const request = () => Object.assign(new EventEmitter(), { method: "GET", headers: { "user-agent": "test" } });
  const response = () => {
    const chunks = [];
    const writable = new Writable({ write(chunk, _encoding, next) { chunks.push(Buffer.from(chunk)); next(); } });
    writable.writeHead = (status, headers) => Object.assign(writable, { status, headers, headersSent: true });
    writable.text = () => Buffer.concat(chunks).toString();
    return writable;
  };
  return { c, calls, request, response, advance: ms => { now += ms; } };
}

test("failed media URLs keep genuine errors but stop repeat upstream transfers and permit fallback/recovery", async () => {
  let down = true;
  const h = relayHarness(url => {
    if (down && url.includes("failed")) throw new Error("upstream timeout");
    return new Response("\x00\x00\x00\x0cftypisom", { headers: { "content-type": "video/mp4" } });
  });
  const failed = new URL("https://app.test/api/source?url=https://media.test/failed.mp4");
  for (let i = 0; i < 3; i++) {
    const req = h.request();
    const res = h.response();
    await h.c.handleSourceProxy(req, failed, res);
    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.text()).unavailable, true);
    assert.equal(res.headers["Retry-After"], "15");
    assert.equal(req.listenerCount("aborted"), 0);
    assert.equal(res.listenerCount("close"), 0);
  }
  assert.equal(h.calls.length, 1);
  const fallback = h.response();
  await h.c.handleSourceProxy(h.request(), new URL("https://app.test/api/source?url=https://media.test/fallback.mp4"), fallback);
  assert.equal(fallback.status, 200);
  assert.equal(fallback.text(), "\x00\x00\x00\x0cftypisom");
  h.advance(15000);
  down = false;
  const recovered = h.response();
  await h.c.handleSourceProxy(h.request(), failed, recovered);
  assert.equal(recovered.status, 200);
  assert.equal(h.calls.length, 3);
  assert.equal(h.c.sourceFailureCache.size, 0);
});

test("a transient first segment failure recovers on the same player range request within its deadline", async () => {
  const h = relayHarness((_url, options, timeoutMs) => {
    assert.equal(options.headers.Range, "bytes=32-35");
    if (h.calls.length === 1) {
      h.advance(400);
      return new Response(null, { status: 502 });
    }
    assert.equal(timeoutMs, 11600);
    return new Response("abcd", { status: 206, headers: {
      "content-type": "video/mp4", "content-range": "bytes 32-35/64"
    } });
  });
  const req = h.request();
  req.headers.range = "bytes=32-35";
  const res = h.response();
  await h.c.handleSourceProxy(req, new URL("https://app.test/api/source?url=https://media.test/segment.m4s"), res);
  assert.equal(res.status, 206);
  assert.equal(res.text(), "abcd");
  assert.equal(h.calls.length, 2);
  assert.equal(h.c.sourceFailureCache.size, 0);
});

test("concurrent playlist readers share a single recovery from an early socket reset", async () => {
  let calls = 0;
  const h = playlistHarness(() => {
    if (++calls === 1) throw Object.assign(new Error("socket closed"), { cause: { code: "ECONNRESET" } });
    return new Response("#EXTM3U\n#EXTINF:2,\na.ts\n#EXT-X-ENDLIST");
  });
  const read = () => h.context.fetchCoalescedSourcePlaylist("https://media.test/v.m3u8", {}, "playlist");
  const results = await Promise.all([read(), read(), read()]);
  assert.ok((await Promise.all(results.map(response => response.text()))).every(body => body.includes("a.ts")));
  assert.equal(calls, 2);
});

test("media recovery respects upstream backoff, cancellation, and one retry per host during an outage", async () => {
  const h = relayHarness(() => {});
  const signal = new AbortController().signal;
  let calls = 0;
  const read = async (path, status, headers, requestSignal = signal) => h.c.fetchMediaWithRecovery(
    "https://media.test/" + path, requestSignal, async () => { calls++; return new Response(null, { status, headers }); }
  );
  for (const status of [403, 404, 429]) await read("a", status);
  await read("b", 503, { "retry-after": "30" });
  await read("c", 502, {}, AbortSignal.abort());
  assert.equal(calls, 5);
  await Promise.all([read("a", 502), read("b", 503), read("c", 504)]);
  assert.equal(calls, 9);
  h.advance(10000);
  await read("d", 503);
  assert.equal(calls, 11);
});

test("media cooldowns isolate referers, honor Retry-After, and remain bounded", () => {
  const h = relayHarness(() => { throw new Error("unused"); });
  h.c.recordSourceFailure("url:first-ref", { status: 429, retryAfterMs: 90000 });
  h.advance(10000);
  assert.equal(h.c.sourceFailureFor("url:first-ref").retryAfterMs, 80000);
  assert.equal(h.c.sourceFailureFor("url:other-ref"), null);
  h.c.recordSourceFailure("url:first-ref", { status: 429, retryAfterMs: 90000 });
  assert.equal(h.c.sourceFailureFor("url:first-ref").retryAfterMs, 80000);
  h.c.recordSourceFailure("not-found", { status: 404 });
  assert.equal(h.c.sourceFailureFor("not-found"), null);
  for (let i = 0; i < 250; i++) h.c.recordSourceFailure(`fixture-${i}`, { status: 503 });
  assert.equal(h.c.sourceFailureCache.size, 200);
});

test("progressive relay rejects the 48-byte startup and continuation HTML responses and malformed ranges", async () => {
  const html = "<html>expired</html>".padEnd(48);
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(36)]);
  for (const [range, status, type, cr, body] of [
    ["bytes=0-131071", 200, "text/html", "", html],
    ["bytes=13008896-", 200, "text/html", "", html],
    ["bytes=1048576-1048623", 206, "video/mp4", "bytes 1048576-1048623/2000000", html],
    ["bytes=0-47", 206, "video/mp4", "bytes 0-47/100", Buffer.alloc(48)],
    ["bytes=0-47", 206, "video/mp4", "bytes 1-48/100", mp4],
    ["bytes=0-47", 206, "video/mp4", "bytes 0-47/47", mp4],
    ["bytes=0-47", 206, "video/mp4", "bytes 0-47/100", mp4.subarray(0, 42)],
    ["bytes=0-47", 206, "video/mp4", "garbage", mp4],
    ["bytes=0-47", 206, "video/mp4", "bytes 0-47/100", Buffer.from("0000ftypisom".padEnd(48))],
    ["bytes=1048576-1048623", 206, "video/mp4", "bytes 1048576-1048623/2000000", "<p>Access denied</p>".padEnd(48)],
    ["bytes=0-47", 206, "video/mp4", "bytes 0-47/100", Buffer.concat([mp4, mp4])],
    ["bytes=1-47", 200, "video/mp4", "", mp4]
  ]) {
    const h = relayHarness(() => new Response(body, { status, headers: { "content-type": type, ...(cr ? { "content-range": cr } : {}) } }));
    const req = h.request(), res = h.response();
    req.headers.range = range;
    await h.c.handleSourceProxy(req, new URL("https://app.test/api/source?url=https://media.test/movie.mp4"), res);
    assert.equal(res.status, 502, range);
    assert.ok(h.calls.length <= 2);
    assert.match(res.headers["Cache-Control"], /no-store/);
    assert.doesNotMatch(res.text(), /expired/);
  }
  for (const full of [true, false]) {
    let n = 0;
    const h = relayHarness(() => ++n === 1 ? new Response(html, { headers: { "content-type": "text/html" } })
      : new Response(mp4, { status: full ? 200 : 206, headers: {
        "content-type": "video/mp4", "content-length": "48", ...(full ? {} : { "content-range": "bytes 0-47/48" })
      } }));
    const req = h.request(), res = h.response();
    req.headers.range = full ? "bytes=0-" : "bytes=0-47";
    await h.c.handleSourceProxy(req, new URL("https://app.test/api/source?url=https://media.test/movie.mp4"), res);
    assert.equal(res.status, full ? 200 : 206);
    assert.equal(n, 2);
    assert.equal(res.text(), mp4.toString());
    assert.equal(h.c.sourceFailureCache.size, 0);
    assert.match(res.headers["X-Zenkai-Media"], /200:html/);
  }
});

test("a 48-byte provider error is correlated through the relay and gateway without a cache read or write", async () => {
  for (const offset of [0, 13008896]) {
    const url = new URL("https://fixture.test/api/source?url=https://media.test/secret.mp4");
    const h = relayHarness(() => new Response("<html>expired</html>".padEnd(48), {
      headers: { "content-type": "text/html", "content-length": "48", "cf-cache-status": "HIT" }
    }));
    const cache = { match: assert.fail, put: assert.fail };
    const request = new Request(url, { headers: { Range: "bytes=" + offset + "-", "x-zenkai-media-id": "untrusted" } });
    const response = await handleGateway(request, { BACKEND_ORIGIN: "https://container-backend.invalid" }, {}, {
      containerMedia: true, cache,
      fetchImpl: async (_url, options) => {
        const req = h.request(), res = h.response();
        req.headers = Object.fromEntries(options.headers);
        await h.c.handleSourceProxy(req, url, res);
        assert.equal(h.calls.length, 2);
        assert.equal(h.calls[0][1].headers.Range, h.calls[1][1].headers.Range);
        assert.equal(h.calls[0][1].headers["x-zenkai-media-id"], undefined);
        return new Response(res.text(), { status: res.status, headers: res.headers });
      }
    });
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("x-zenkai-media-relay"), "correlated");
    assert.match(response.headers.get("x-zenkai-media-id"), /^[a-f0-9-]{36}$/);
    assert.equal(response.headers.get("x-zenkai-media"), "200:html:48:hit,200:html:48:hit");
    assert.equal(response.headers.get("x-zenkai-gateway-cache"), "BYPASS");
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.doesNotMatch(await response.text(), /expired|secret/);
  }
});

test("media HEAD probes preserve Cast content length and never consume the movie", async () => {
  let cancelled = false;
  const h = relayHarness((_url, options) => {
    assert.equal(options.headers.Range, "bytes=0-0");
    return {
      ok: true, status: 206,
      headers: new Headers({ "content-type": "video/mp4", "content-range": "bytes 0-0/123456", "content-length": "1" }),
      body: { cancel: async () => { cancelled = true; } }
    };
  });
  const req = h.request();
  req.method = "HEAD";
  const res = h.response();
  await h.c.handleSourceProxy(req, new URL("https://app.test/api/source?url=https://media.test/fixture.mp4"), res);
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-length"], "123456");
  assert.equal(cancelled, true);
  assert.equal(res.text(), "");
});

test("leaving an episode cancels its transfer without penalizing the source", async () => {
  let signal;
  let cancelled = false;
  const h = relayHarness((_url, options) => {
    signal = options.signal;
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from("\x00\x00\x00\x0cftypisom".padEnd(64))); },
      cancel() { cancelled = true; }
    }), { headers: { "content-type": "video/mp4" } });
  });
  const req = h.request();
  const res = h.response();
  const firstChunk = new Promise(resolve => res.once("pipe", stream => stream.once("data", resolve)));
  const pending = h.c.handleSourceProxy(req, new URL("https://app.test/api/source?url=https://media.test/fixture.mp4"), res);
  await firstChunk;
  res.destroy();
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(cancelled, true);
  assert.equal(h.c.sourceFailureCache.size, 0);
  assert.equal(req.listenerCount("aborted"), 0);
});

test("a broken upstream body is contained and briefly suppresses only that media URL", async () => {
  let controller;
  const h = relayHarness(() => new Response(new ReadableStream({
    start(value) { controller = value; value.enqueue(Buffer.from("\x00\x00\x00\x0cftypisom".padEnd(64))); }
  }), { headers: { "content-type": "video/mp4" } }));
  const url = new URL("https://app.test/api/source?url=https://media.test/broken.mp4");
  const req = h.request();
  const res = h.response();
  const firstChunk = new Promise(resolve => res.once("pipe", stream => stream.once("data", resolve)));
  const pending = h.c.handleSourceProxy(req, url, res);
  await firstChunk;
  controller.error(new Error("upstream connection reset"));
  await pending;
  assert.equal(res.destroyed, true);
  assert.equal(h.c.sourceFailureCache.size, 1);
  assert.equal(req.listenerCount("aborted"), 0);
  const retry = h.response();
  await h.c.handleSourceProxy(h.request(), url, retry);
  assert.equal(retry.status, 502);
  assert.equal(h.calls.length, 1);
});

function embedHarness(fetchImpl) {
  const h = relayHarness(fetchImpl);
  Object.assign(h.c, {
    resolveEmbedCache: new Map(), resolveEmbedInflight: new Map(),
    RESOLVE_EMBED_CACHE_TTL_MS: 45000, RESOLVE_EMBED_CACHE_HEADERS: { "Cache-Control": "public, max-age=45" },
    GENERIC_CRAWL_HEADERS: {}, HOSTED_RUNTIME: true,
    upnShareVideoId: () => "", extractEmbedPageRedirect: () => "",
    extractStreamFromEmbed: () => ({ url: "https://media.test/fixture.mp4", type: "mp4" }),
    resolvedEmbedPlaybackUrl: url => url
  });
  vm.runInContext(section(server, "async function handleResolveEmbed(", "function animeAv1RelativeReleaseAt("), h.c);
  return h;
}

test("a quick gateway failure gets one shared resolver retry inside the original lookup deadline", async () => {
  const h = embedHarness((_url, options, timeoutMs) => {
    assert.equal(options.headers.Referer, "https://embed.test/");
    if (h.calls.length === 1) {
      assert.equal(timeoutMs, 8000);
      h.advance(300);
      return new Response(null, {status:502});
    }
    assert.equal(timeoutMs, 7700);
    return new Response("fixture");
  });
  const url = new URL("https://app.test/api/resolve?url=https://embed.test/fixture");
  const responses = [h.response(), h.response()];
  await Promise.all(responses.map(r => h.c.handleResolveEmbed(url, r)));
  assert.ok(responses.every(r => r.status === 200 && JSON.parse(r.text()).ok));
  assert.equal(h.calls.length, 2);
});

test("failed embed resolution backs off without hiding errors or blocking independent fallbacks", async () => {
  let down = true;
  const h = embedHarness(url => {
    if (down && url.includes("failed")) throw new Error("upstream timeout");
    return new Response("embed fixture");
  });
  const failed = new URL("https://app.test/api/resolve?url=https://embed.test/failed");
  for (let i = 0; i < 3; i++) {
    const res = h.response();
    await h.c.handleResolveEmbed(failed, res);
    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.text()).notFound, undefined);
    assert.equal(res.headers["Retry-After"], "15");
    assert.match(res.headers["Cache-Control"], /no-store/);
  }
  assert.equal(h.calls.length, 1);
  const fallback = h.response();
  await h.c.handleResolveEmbed(new URL("https://app.test/api/resolve?url=https://embed.test/fallback"), fallback);
  assert.equal(fallback.status, 200);
  assert.equal(JSON.parse(fallback.text()).ok, true);
  h.advance(15000);
  down = false;
  const recovered = h.response();
  await h.c.handleResolveEmbed(failed, recovered);
  assert.equal(recovered.status, 200);
  assert.equal(h.calls.length, 3);
  assert.equal(h.c.sourceFailureCache.size, 0);
});

test("a removed embed remains a scoped missing result, not an upstream outage", async () => {
  const h = embedHarness(() => new Response("gone", { status: 404 }));
  const url = new URL("https://app.test/api/resolve?url=https://embed.test/removed");
  for (let i = 0; i < 2; i++) {
    const res = h.response();
    await h.c.handleResolveEmbed(url, res);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text()).notFound, true);
  }
  assert.equal(h.calls.length, 1);
  assert.equal(h.c.sourceFailureCache.size, 0);
});

test("client retries stop immediately on 429 and never sleep after the final attempt", async () => {
  let calls = 0;
  let sleeps = 0;
  let status = 429;
  const context = vm.createContext({
    fetchWithTimeout: async () => { calls++; return new Response("failed", { status }); },
    wait: async () => { sleeps++; }
  });
  vm.runInContext(section(utils, "async function fetchWithRetry(", "function wait("), context);
  await assert.rejects(context.fetchWithRetry("https://api.test/metadata", {}, 3), { status: 429 });
  assert.equal(calls, 1);
  assert.equal(sleeps, 0);
  status = 503;
  await assert.rejects(context.fetchWithRetry("https://api.test/metadata", {}, 1), { status: 503 });
  assert.equal(calls, 2);
  assert.equal(sleeps, 0);
});

function imageHarness(fetchImpl) {
  const calls = [];
  const context = vm.createContext({
    URL, Buffer, AbortSignal,
    IMAGE_PROXY_ALLOWED_HOSTS: new Set(["image.tmdb.org", "static.underhentai.net"]),
    IMAGE_PROXY_MAX_BYTES: 5 * 1024 * 1024,
    IMAGE_PROXY_MAX_WIDTH: 3840,
    IMAGE_PROXY_MAX_HEIGHT: 3840,
    IMAGE_PROXY_DEFAULT_WIDTH: 360,
    IMAGE_PROXY_WEBP_QUALITY: 70,
    SECURITY_HEADERS: {},
    imageProxyInflight: new Map(),
    imageOriginInflight: new Map(),
    imageRetryAfter: new Map(),
    getImageProcessor: () => null,
    fetch: async (...args) => { calls.push(args); return fetchImpl(...args); },
    sendJson: (response, body, status) => Object.assign(response, { body, status })
  });
  vm.runInContext(section(server, "function coalesceInflight(", "function parseRetryAfterMs("), context);
  vm.runInContext(section(server, "async function handleImageProxy(", "function handleServerInfo("), context);
  return { context, calls };
}

const imageResponse = () => ({
  writeHead(status, headers) { this.status = status; this.headers = headers; },
  end(body) { this.body = body; }
});

test("100 simultaneous image cache misses share one upstream body without retaining buffers", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const h = imageHarness(() => gate);
  const url = new URL("https://app.test/api/image?src=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Foriginal%2Fexample.jpg&w=1920&q=92");
  const responses = Array.from({ length: 100 }, imageResponse);
  const pending = responses.map(response => h.context.handleImageProxy(url, response));
  await new Promise(setImmediate);
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0][1].signal instanceof AbortSignal);
  release(new Response(Buffer.from("image fixture"), { headers: { "content-type": "image/jpeg" } }));
  await Promise.all(pending);
  assert.equal(responses.every(response => response.status === 200 && response.body.toString() === "image fixture"), true);
  assert.match(responses[0].headers["Cache-Control"], /immutable/);
  assert.equal(h.context.imageProxyInflight.size, 0);
});

test("different transforms share the original download and blocked hosts never reach the upstream", async () => {
  const h = imageHarness(() => new Response("image", { headers: { "content-type": "image/jpeg" } }));
  const image = "https://app.test/api/image?src=https%3A%2F%2Fstatic.underhentai.net%2Fexample.jpg";
  await Promise.all([
    h.context.handleImageProxy(new URL(`${image}&w=200&q=90`), imageResponse()),
    h.context.handleImageProxy(new URL(`${image}&w=400&q=90&h=600&fit=cover`), imageResponse())
  ]);
  assert.equal(h.calls.length, 1);
  const blocked = imageResponse();
  await h.context.handleImageProxy(new URL("https://app.test/api/image?src=http%3A%2F%2F127.0.0.1%2Fsecret"), blocked);
  assert.equal(blocked.status, 403);
  assert.equal(h.calls.length, 1);
});

test("image relay retries a transient gateway failure once per host and respects Retry-After", async () => {
  let n = 0;
  const h = imageHarness(() => ++n === 2 ? new Response("fixture", { headers: { "content-type": "image/png" } })
    : new Response(null, {status: 502}));
  const url = new URL("https://app.test/api/image?src=https://image.tmdb.org/t/p/original/example.jpg");
  const first = imageResponse();
  await h.context.handleImageProxy(url, first);
  assert.equal(first.status, 200);
  const second = imageResponse();
  await h.context.handleImageProxy(url, second);
  assert.equal(second.status, 502);
  assert.equal(n, 3);
  const busy = imageHarness(() => new Response(null, {status: 503, headers: {"retry-after": "60"}}));
  await busy.context.handleImageProxy(url, imageResponse());
  assert.equal(busy.calls.length, 1);
});

test("unmatchable native artwork title advances to the next source and missing input remains invalid", async () => {
  const ctx = vm.createContext({
    normalizeAdultSourceTitle: s => /[a-z]/i.test(s) ? s : "",
    sendJson: (res, body, status = 200) => Object.assign(res, {body, status}),
    findHanimeArtwork: () => { throw Error("unexpected lookup"); }
  });
  vm.runInContext(section(server, "async function handleHanimeArtwork(", "function readVeoHentaiDetails("), ctx);
  const result = {};
  const url = new URL("https://app.test/api/adult/hanime/artwork?title=青空");
  await ctx.handleHanimeArtwork(url, result);
  assert.equal(result.status, 200);
  assert.equal(result.body.artwork, null);
  url.searchParams.delete("title");
  await ctx.handleHanimeArtwork(url, result);
  assert.equal(result.status, 400);
});

function playbackCooldownHarness(extra = {}) {
  let now = 1000000;
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    Map, URL, Response, Promise,
    ...extra
  });
  vm.runInContext(section(server, "function coalesceInflight(", "async function fetchAniListJson("), context);
  return { context, advance: ms => { now += ms; } };
}

test("source-provider cooldowns honor Retry-After without extending on cache hits", () => {
  const h = playbackCooldownHarness();
  const limited = h.context.upstreamHttpError("fixture", new Response("limited", {
    status: 429, headers: { "retry-after": "120" }
  }));
  assert.equal(h.context.recordPlaybackProviderFailure("animeneon", limited), 120000);
  h.advance(10000);
  const cooldown = h.context.playbackProviderCooldownError("animeneon");
  assert.equal(cooldown.status, 429);
  assert.equal(h.context.recordPlaybackProviderFailure("animeneon", cooldown), 110000);
  h.advance(110000);
  assert.equal(h.context.playbackProviderCooldownError("animeneon"), null);
  assert.equal(h.context.recordPlaybackProviderFailure("jkanime", { status: 404 }), 0);
  assert.equal(h.context.playbackProviderCooldownError("jkanime"), null);
});

test("AnimeNeon blocking stops search and episode requests across titles until recovery", async () => {
  let calls = 0;
  let blocked = true;
  const h = playbackCooldownHarness({
    animeNeonSearchCache: new Map(), animeNeonSearchInflight: new Map(),
    animeNeonSourceCache: new Map(), animeNeonSourceInflight: new Map(),
    ANIMENEON_SEARCH_CACHE_TTL_MS: 60000, ANIMENEON_SEARCH_MISS_TTL_MS: 1000,
    ANIMENEON_SOURCE_CACHE_TTL_MS: 60000, ANIMENEON_SOURCE_MISS_TTL_MS: 1000,
    ANIMENEON_BASE: "https://provider.test", ANIMENEON_HEADERS: {}, HOSTED_RUNTIME: true,
    normalizeTitle: value => String(value).toLowerCase(),
    setAnimeNeonCache: (map, key, value) => map.set(key, value),
    animeNeonDataNode: value => value,
    fetchWithTimeout: async () => {
      calls++;
      return blocked
        ? new Response("blocked", { status: 403 })
        : new Response(JSON.stringify({ animes: [{ title: "Fixture" }] }));
    }
  });
  vm.runInContext(section(server, "async function fetchAnimeNeonSearch(", "function animeNeonMultiserverEntries("), h.context);
  vm.runInContext(section(server, "async function fetchAnimeNeonEpisode(", "async function handleAnimeNeonHealth("), h.context);
  await assert.rejects(h.context.fetchAnimeNeonSearch("Fixture", "Sub"), { status: 403 });
  await assert.rejects(h.context.fetchAnimeNeonSearch("Another title", "Lat", true), { status: 403 });
  await assert.rejects(h.context.fetchAnimeNeonEpisode({ slug: "fixture", nanoid: "id" }, 2, true), { status: 403 });
  assert.equal(calls, 1);
  blocked = false;
  h.advance(60000);
  assert.equal((await h.context.fetchAnimeNeonSearch("Fixture", "Sub"))[0].title, "Fixture");
  assert.equal(calls, 2);
});

test("AnimeNeon episode blocking is not cached as a missing episode", async () => {
  const h = playbackCooldownHarness({
    animeNeonSourceCache: new Map(), animeNeonSourceInflight: new Map(),
    ANIMENEON_SOURCE_CACHE_TTL_MS: 60000, ANIMENEON_SOURCE_MISS_TTL_MS: 1000,
    ANIMENEON_BASE: "https://provider.test", ANIMENEON_HEADERS: {}, HOSTED_RUNTIME: true,
    setAnimeNeonCache: (map, key, value) => map.set(key, value),
    fetchWithTimeout: async () => new Response("blocked", { status: 403 })
  });
  vm.runInContext(section(server, "async function fetchAnimeNeonEpisode(", "async function handleAnimeNeonHealth("), h.context);
  await assert.rejects(h.context.fetchAnimeNeonEpisode({ slug: "fixture", nanoid: "id" }, 2), { status: 403 });
  assert.equal(h.context.animeNeonSourceCache.size, 0);
});

test("JKAnime outages preserve errors and suppress redundant upstream calls", async () => {
  let calls = 0;
  let blocked = true;
  const h = playbackCooldownHarness({
    jkAnimeSourceCache: new Map(), jkAnimeSourceInflight: new Map(),
    JKANIME_CACHE_TTL_MS: 60000, JKANIME_MISS_CACHE_TTL_MS: 1000,
    REGULAR_SOURCE_SUCCESS_CACHE_HEADERS: { "Cache-Control": "public" },
    REGULAR_SOURCE_MISS_CACHE_HEADERS: { "Cache-Control": "public" },
    SOURCE_REFRESH_CACHE_HEADERS: { "Cache-Control": "private, no-store" },
    cleanJKAnimeSlug: value => value,
    sendJson: (response, body, status, headers) => Object.assign(response, { body, status, headers }),
    fetchJKAnimeEpisodeSourcesDirect: async () => {
      calls++;
      if (blocked) throw Object.assign(new Error("JKAnime episode HTTP 403"), { status: 403 });
      return { ok: true, sources: [{ url: "https://media.test/fixture.mp4" }] };
    }
  });
  vm.runInContext(section(server, "async function handleJKAnimeSources(", "async function fetchJKAnimeEpisodeSourcesDirect("), h.context);
  const responses = [{}, {}];
  await h.context.handleJKAnimeSources(new URL("https://app.test/api/jkanime/sources?slug=fixture&episode=1"), responses[0]);
  await h.context.handleJKAnimeSources(new URL("https://app.test/api/jkanime/sources?slug=fixture&episode=2&refresh=1"), responses[1]);
  assert.equal(calls, 1);
  assert.equal(responses.every(response => response.status === 503 && response.body.upstreamStatus === 403), true);
  assert.equal(responses[0].headers["Retry-After"], "60");
  assert.match(responses[0].headers["Cache-Control"], /no-store/);
  blocked = false;
  h.advance(60000);
  const recovered = {};
  await h.context.handleJKAnimeSources(new URL("https://app.test/api/jkanime/sources?slug=fixture&episode=2"), recovered);
  assert.equal(calls, 2);
  assert.equal(recovered.status, 200);
});

function clientPlaybackCooldownHarness(fetchImpl) {
  let now = 1000000;
  const calls = [];
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    URL, Map, Promise, Response,
    location: { origin: "https://app.test" },
    _animeNeonEpisodeSourceCache: new Map(), _animeNeonEpisodeSourceInflight: new Map(),
    ANIMENEON_CLIENT_CACHE_TTL_MS: 600000, ANIMENEON_CLIENT_MISS_TTL_MS: 60000,
    ANIMENEON_CLIENT_STALE_TTL_MS: 15000, animeNeonSourceRequestSequence: 0,
    ANIMENEON_SOURCE_TIMEOUT_MS: 8500, JKANIME_SOURCE_TIMEOUT_MS: 6500,
    _jkAnimeEpisodeSourceCache: new Map(), _jkAnimeEpisodeSourceInflight: new Map(),
    preferredWatchLanguageForEpisode: () => "sub",
    getCanonicalEpisodeNumber: episode => episode.number,
    animeNeonSearchCandidates: show => [show.title], normalizeTitle: value => value.toLowerCase(),
    readEpisodeSourcePayloadCache: (map, key) => map.get(key) || null,
    writeEpisodeSourcePayloadCache: (map, key, value) => { map.set(key, value); return value; },
    fetchWithTimeout: async (...args) => { calls.push(args); return fetchImpl(...args); }
  });
  vm.runInContext(section(client, "const episodeSourceMissUntil =", "function readEpisodeSourcePayloadCache("), context);
  vm.runInContext(section(client, "const playbackProviderRetryAt =", "function animeNeonSearchCandidates("), context);
  vm.runInContext(section(client, "function animeNeonEpisodeSourceCacheKey(", "async function attachAnimeNeonSources("), context);
  vm.runInContext(section(client, "function fetchJKAnimeEpisodeSourcePayload(", "async function attachJKAnimeSources("), context);
  return { context, calls, advance: ms => { now += ms; } };
}

test("episode changes during an outage avoid additional Vercel source requests", async () => {
  let blocked = true;
  const h = clientPlaybackCooldownHarness(() => blocked
    ? new Response("outage", { status: 502, headers: { "retry-after": "60" } })
    : new Response(JSON.stringify({ ok: true, sources: [{ url: "https://media.test/fixture.mp4" }] })));
  await assert.rejects(h.context.fetchAnimeNeonEpisodeSources({ title: "Fixture" }, { number: 1 }));
  for (let number = 2; number <= 100; number++) {
    assert.equal(await h.context.fetchAnimeNeonEpisodeSources({ title: "Fixture" }, { number }, { forceRefresh: true }), null);
  }
  assert.equal(h.calls.length, 1);
  blocked = false;
  h.advance(60000);
  assert.equal((await h.context.fetchAnimeNeonEpisodeSources({ title: "Fixture" }, { number: 2 })).ok, true);
  assert.equal(h.calls.length, 2);
});

test("JKAnime cooldown retains cached success, isolates 404s, and expires", async () => {
  let status = 404;
  const h = clientPlaybackCooldownHarness(() => new Response("failed", {
    status, headers: { "retry-after": "30" }
  }));
  await h.context.fetchJKAnimeEpisodeSourcePayload("fixture", 1);
  assert.equal(h.context.playbackProviderIsCoolingDown("jkanime"), false);
  status = 503;
  await h.context.fetchJKAnimeEpisodeSourcePayload("fixture", 2);
  const good = { ok: true, sources: [{ url: "https://media.test/fixture.mp4" }] };
  h.context._jkAnimeEpisodeSourceCache.set("fixture:3", good);
  assert.equal(await h.context.fetchJKAnimeEpisodeSourcePayload("fixture", 3, { forceRefresh: true }), good);
  await h.context.fetchJKAnimeEpisodeSourcePayload("fixture", 4, { forceRefresh: true });
  assert.equal(h.calls.length, 2);
  h.advance(30000);
  await h.context.fetchJKAnimeEpisodeSourcePayload("fixture", 4);
  assert.equal(h.calls.length, 3);
});

test("a reload respects a provider cooldown and keeps other providers available", () => {
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key),
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key)
  };
  const first = clientPlaybackCooldownHarness(() => null);
  first.context.sessionStorage = storage;
  first.context.deferPlaybackProviderOnFailure("animeneon", new Response(null, { status: 502 }));
  first.context.deferPlaybackProviderOnFailure("animeyt", new Response(null, { status: 404 }));
  const reload = clientPlaybackCooldownHarness(() => null);
  reload.context.sessionStorage = storage;
  assert.equal(reload.context.playbackProviderIsCoolingDown("animeneon"), true);
  assert.equal(reload.context.playbackProviderIsCoolingDown("animeyt"), false);
  reload.advance(15000);
  assert.equal(reload.context.playbackProviderIsCoolingDown("animeneon"), false);
});

test("client source cooldown understands HTTP-date Retry-After", () => {
  const h = clientPlaybackCooldownHarness(() => null);
  const date = new Date(1120000).toUTCString();
  h.context.deferPlaybackProviderOnFailure("animeneon", new Response("limited", {
    status: 429, headers: { "retry-after": date }
  }));
  h.advance(119999);
  assert.equal(h.context.playbackProviderIsCoolingDown("animeneon"), true);
  h.advance(1);
  assert.equal(h.context.playbackProviderIsCoolingDown("animeneon"), false);
});

test("catalog gzip is negotiated, coalesced, and preserves every JSON field", async () => {
  let compressions = 0;
  const payload = { ok: true, items: [{ title: "Fixture", sourceEpisodeIds: [1, 2], franchiseSeasons: [{ title: "Season 2" }] }] };
  const context = vm.createContext({
    crypto: nodeCrypto, Buffer, Map, WeakMap, Promise,
    SECURITY_HEADERS: {}, corsHeaders: () => ({}),
    CATALOG_RESPONSE_CACHE_HEADERS: { "Cache-Control": "public, s-maxage=600", Vary: "Accept-Encoding" },
    catalogResponseCache: { payload },
    gzip: (...args) => { compressions++; gzip(...args); }
  });
  vm.runInContext(section(server, "const catalogGzipCache =", "async function handleCatalog("), context);
  vm.runInContext(section(server, "function sendJson(", "function sendCorsPreflight("), context);
  const request = { headers: { "accept-encoding": "br, gzip, deflate" } };
  const responses = Array.from({ length: 100 }, imageResponse);
  await Promise.all(responses.map(response => context.sendCatalogJson(response, payload, request)));
  assert.equal(compressions, 1);
  for (const response of responses) {
    assert.equal(response.headers["Content-Encoding"], "gzip");
    assert.equal(Number(response.headers["Content-Length"]), response.body.length);
    assert.deepEqual(JSON.parse(gunzipSync(response.body)), payload);
    assert.equal(gunzipSync(response.body).toString(), context.catalogJson(payload), "one title per line, so the page can read it in slices");
  }
  const cached = imageResponse();
  await context.sendCatalogJson(cached, { ...payload, cached: true }, request);
  assert.equal(compressions, 2);
  assert.equal(JSON.parse(gunzipSync(cached.body)).cached, true);
  const plain = imageResponse();
  await context.sendCatalogJson(plain, payload, { headers: { "accept-encoding": "gzip;q=0, *;q=1" } });
  assert.equal(plain.headers["Content-Encoding"], undefined);
  assert.deepEqual(JSON.parse(plain.body), payload);
  assert.equal(String(plain.body), context.catalogJson(payload));
  assert.equal(context.acceptsCatalogGzip({ headers: { "accept-encoding": "*;q=0" } }), false);
  assert.equal(context.acceptsCatalogGzip({ headers: { "accept-encoding": "gzip;q=0.5" } }), true);

  const etag = responses[0].headers.ETag;
  assert.match(etag, /^W\/"[\w-]+"$/);
  assert.equal(cached.headers.ETag, etag, "the cached flag is not content");
  const unchanged = imageResponse();
  await context.sendCatalogJson(unchanged, payload, { headers: { ...request.headers, "if-none-match": etag } });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body.length, 0);
  const recheck = (extra) => context.catalogEtag({ items: [{ ...payload.items[0], ...extra }] });
  assert.equal(recheck({ sourceInventoryCheckedAt: "2026-12-27T00:00:00Z" }), etag, "a recheck that found nothing keeps the tag");
  assert.notEqual(recheck({ sourceEpisodeIds: [1, 2, 3] }), etag, "a new episode changes it");
});

test("reading the same feed later keeps the catalog tag; a new episode or release day changes it", () => {
  let now = Date.UTC(2026, 11, 27, 15);
  const c = vm.createContext({
    crypto: nodeCrypto, Map, Set, WeakMap,
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } },
    decodeHtmlEntities: String, cleanAnimeAv1Slug: String, animeAv1SlugOf: (item) => item.animeAv1Slug
  });
  vm.runInContext(section(server, "function animeAv1RelativeReleaseAt(", "async function fetchAnimeAv1LatestEpisodes("), c);
  vm.runInContext(section(server, "function applyAnimeAv1LatestInventory(", "function enrichLatestCatalogItemFromArtwork("), c);
  vm.runInContext(section(server, "const catalogGzipCache =", "async function handleCatalog("), c);
  const rebuild = (episode, age = "3 horas") => {
    const items = c.applyAnimeAv1LatestInventory([{ animeAv1Slug: "fixture", sourceEpisodeIds: [1, 2] }], c.parseAnimeAv1Latest(
      `<article><a href="/media/fixture/${episode}"><span class="sr-only">Ver Fixture ${episode}</span></a><span>hace ${age}</span></article>`));
    return { tag: c.catalogEtag({ items }), released: items[0].lastEpisodeAt };
  };
  const first = rebuild(2);
  assert.equal(first.released, "2026-12-27T12:00:00.000Z");
  now += 10 * 60000;
  const again = rebuild(2);
  assert.notEqual(again.released, first.released, "the same label reads as a later time");
  assert.equal(again.tag, first.tag);
  assert.notEqual(rebuild(3).tag, first.tag);
  assert.notEqual(rebuild(2, "2 días").tag, first.tag);
});

test("concurrent cold callers recover once when the health endpoint reports startup", async () => {
  let checks = 0;
  const h = startupHarness(url => url === "/api/health" && ++checks === 1
    ? new Response(null, { status: 503, headers: { "x-zenkai-backend-state": "starting", "Retry-After": "0" } })
    : readyResponse(), { cold: true });
  const responses = await Promise.all(["/api/first", "/api/second"].map(url => h.context.fetchWithTimeout(url)));
  assert.deepEqual(responses.map(r => r.status), [200, 200]);
  assert.deepEqual(h.calls.map(c => c.url), ["/api/health", "/api/health", "/api/first", "/api/second"]);
  assert.equal(h.timers.size, 0);
});

test("an older AnimeAV1 lookup cannot replace a working recovery with an expired URL or miss", async () => {
  for (const stale of [null, { ok: false, sources: [] }, { ok: true, sources: ["expired"] }]) {
    const pending = [];
    const c = vm.createContext({
      ANIMEAV1_SOURCE_TIMEOUT_MS: 6500,
      _animeAv1EpisodeSourceCache: new Map(), _animeAv1EpisodeSourceInflight: new Map(),
      fetchWithTimeout: () => new Promise((resolve, reject) => pending.push({ resolve, reject }))
    });
    vm.runInContext(section(client, "const EPISODE_SOURCE_PAYLOAD_TTL_MS", "async function buildAnimeAv1CastCandidate("), c);
    const get = options => c.fetchAnimeAv1EpisodeSourcePayload("fixture", 7, options);
    const ordinary = get();
    const fresh = get({ forceRefresh: true });
    const joined = get();
    assert.equal(pending.length, 2);
    const good = { ok: true, sources: ["replacement"] };
    pending[1].resolve({ ok: true, json: async () => good });
    assert.equal(await fresh, good);
    assert.equal(await joined, good);
    if (stale) pending[0].resolve({ status: stale.ok ? 200 : 404, json: async () => stale });
    else pending[0].reject(new Error("transient failure"));
    assert.equal(await ordinary, good);
    assert.equal(await get(), good);
  }
});

test("a late provider miss cannot overwrite refreshed AnimeAV1 sources at the origin", async () => {
  const pending = [];
  const c = vm.createContext({
    URL, animeAv1SourceCache: new Map(), animeAv1SourceInflight: new Map(),
    cleanAnimeAv1Slug: s => s, cleanAnimeAv1EpisodeId: s => s,
    ANIMEAV1_CACHE_TTL_MS: 10000, ANIMEAV1_MISS_CACHE_TTL_MS: 1000,
    SOURCE_REFRESH_CACHE_HEADERS: {}, ANIMEAV1_SOURCE_SUCCESS_CACHE_HEADERS: {},
    fetchAnimeAv1EpisodeSourcesDirect: () => new Promise((resolve, reject) => pending.push({resolve, reject})),
    sendJson: (response, data, status) => Object.assign(response, { data, status })
  });
  vm.runInContext(section(server, "async function handleAnimeAv1Sources(", "async function getAnimeAv1SlugCatalog("), c);
  async function request(force = false) {
    const response = {};
    await c.handleAnimeAv1Sources(new URL("https://fixture.test/?slug=fixture&episode=7" + (force ? "&refresh=1" : "")), response);
    return response;
  }
  const ordinary = request(), fresh = request(true), joined = request();
  assert.equal(pending.length, 2);
  const good = { ok: true, sources: ["replacement"] };
  pending[1].resolve(good);
  assert.equal((await fresh).data, good);
  assert.equal((await joined).data, good);
  pending[0].reject(new Error("HTTP 404"));
  assert.equal((await ordinary).status, 200);
  assert.equal((await request()).data, good);
  assert.equal(pending.length, 2);
});

test("complete public UPN continuation is consumed once by its owner and never when private", async () => {
  for (const policy of ["public, max-age=15", "private, max-age=15", "no-store"]) {
    const owner = {};
    const context = vm.createContext({
      Date, URL, TextDecoder, AbortController, Headers, Response, navigator: {},
      state: { activeShow: {}, activeEpisode: { episode: {} } },
      document: { getElementById: () => ({ contentWindow: owner }) },
      location: { origin: "https://app.test", href: "https://app.test/" },
      window: { setTimeout: (fn, t) => setTimeout(fn, t).unref(), clearTimeout },
      FALLBACK_PROBE_TIMEOUT_MS: 1500,
      proxiedStreamUrl: u => "/api/source?url=" + encodeURIComponent(u),
      originalStreamUrlFromProxy: u => u,
      fetchWithTimeout: async (url, init) => {
        if (url.includes("show.m3u8")) return new Response("#EXTM3U\n#EXTINF:4,\nhttps://cdn.test/seg-1.woff2\n#EXTINF:4,\nhttps://cdn.test/seg-2.woff2\n#EXT-X-ENDLIST");
        assert.equal(init.headers.Range, undefined);
        const data = new Uint8Array(81920);
        data[0] = 0x47;
        return new Response(data, { headers: { "Content-Type": "video/mp2t", "Cache-Control": policy } });
      }
    });
    vm.runInContext(section(client, "function manifestChildUrl(", "function persistVerifiedFallbackSource("), context);
    assert.equal(await context.probeHlsManifest("https://cdn.test/show.m3u8", "https://animeav1.uns.bio", 0,
      { cacheMode: "default", timeoutMs: 1500 }), true);
    for (const i of [1,2]) {
      const url = "https://app.test" + context.proxiedStreamUrl("https://cdn.test/seg-" + i + ".woff2");
      assert.equal(context.takeVerifiedVodFragment({}, url), null);
      assert.equal(context.takeVerifiedVodFragment(owner, url)?.byteLength, policy.startsWith("public") ? 81920 : undefined);
      assert.equal(context.takeVerifiedVodFragment(owner, url), null);
    }
  }
});

test("metadata lookups give way unless a title is open or the visitor is searching", async () => {
  const h = metadataHarness(async () => Response.json({ ok: true }));
  const priority = async (path) => { await h.context.fetchMetadataJson(path); return h.calls.at(-1)[1].priority; };
  h.context.state = { activeShow: null };
  assert.equal(await priority("/api/anilist/media?id=1"), "low");
  assert.equal(await priority("/api/tmdb/season?id=1&season=1"), "low");
  assert.equal(await priority("/api/anilist/search?q=fixture"), undefined, "someone is typing");
  h.context.state = { activeShow: { id: "open" } };
  assert.equal(await priority("/api/anilist/media?id=2"), undefined, "the open title waits for this");
});
