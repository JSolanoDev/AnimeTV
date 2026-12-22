// Run against a local static build, using a neutral ffmpeg test pattern.
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join, extname, sep } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { deliveryFixture } from "./range-delivery-fixture.mjs";
import { ContainerBackend } from "../ops/cloudflare/container-runtime.mjs";
import { handleGateway } from "../ops/cloudflare/gateway.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href : "playwright");
const media = mkdtempSync(join(tmpdir(), "zenkai-neutral-"));
const dist = resolve(process.env.RECOVERY_ANDROID === "1" ? "android/app/src/main/assets" : "dist");
const delay = ms => new Promise(done => setTimeout(done, ms));
const mime = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css",
  ".mp4": "video/mp4", ".ts": "video/mp2t", ".m3u8": "application/vnd.apple.mpegurl" };
let scenario = "", restore = false;
const fragments = [];
const faultCases = ["mp4-start", "mp4-30", "mp4-60", "mp4-90", "mp4-chain"];
let faultAt = 0, livePosition = 0, invalidReads = 0;
const full = process.env.RECOVERY_FULL === "1";
const deliveryMode = process.env.RECOVERY_DELIVERY;
let delivery;
if (deliveryMode) {
  assert.ok(full && process.env.RECOVERY_PROFILE === "AnimeNeon");
  assert.ok(["normal", "baseline", "drop"].includes(deliveryMode));
}
const resumes = process.env.RECOVERY_RESUMES === "1";
const resumeAudio = resumes && process.env.RECOVERY_RESUME_AUDIO === "1";
const extended = process.env.RECOVERY_EXTENDED === "1" || faultCases.includes(process.env.RECOVERY_CASE);
// Exercise the live browser, controller and player using only a neutral local video.
function readinessFixture(kind) {
  let launches = 0, marked = 0, callers = 0;
  let bothArrived;
  const parallelGate = new Promise(resolve => { bothArrived = resolve; });
  const container = {
    running: false,
    start() {
      launches++;
      if (["ready-four-launch-failures", "ready-near-deadline"].includes(kind) && launches <= 4) throw Error("fixture launch failed");
      this.running = true;
    },
    async setInactivityTimeout() {},
    getTcpPort() {
      return { fetch: async input => {
        if (kind === "ready-stale" && typeof input !== "string" && !marked) return new Response(null, { status: 503 });
        if (typeof input === "string") {
          if (kind === "ready-concurrent") await parallelGate;
          if (kind === "ready-crash" && launches === 1) { container.running = false; throw Error("fixture port closed"); }
          if (kind === "ready-port-delay" && marked < 2) return new Response(null, { status: 503 });
        }
        return Response.json({ ok: true, app: "ZenkaiTV", api: "ready" });
      } };
    }
  };
  const backend = new ContainerBackend(container, {}, { readinessTimeoutMs: kind === "ready-concurrent" ? 10000 : 100, probeDelayMs: 10 });
  return async (url, headers) => {
    if (kind === "ready-controller" && callers++ === 0) {
      return handleGateway(new Request(url, { headers }), { BACKEND_ORIGIN: "https://container-backend.invalid" }, {}, {
        containerMedia: true, cache: null, fetchImpl: async () => { throw Error("fixture connection failed"); }
      });
    }
    if (kind === "ready-concurrent" && ++callers === 2) bothArrived();
    if (kind === "ready-near-deadline" && marked === 4) await delay(8200);
    if (kind === "ready-switch" && marked === 0) {
      marked++;
      return new Response(null, { status: 503, headers: { "x-zenkai-backend-state": "starting", "retry-after": "1" } });
    }
    if (!restore && kind === "ready-retry-ui") return new Response(null, {
      status: 503, headers: { "x-zenkai-backend-state": "starting", "retry-after": "60" }
    });
    const response = await backend.fetch(new Request(url, { headers }));
    if (response.status === 503) marked++;
    if (kind === "ready-concurrent") assert.equal(launches, 1);
    return response;
  };
}
let fixtureHealth;
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/health" && fixtureHealth) {
      const response = await fixtureHealth(url, req.headers);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      return res.end(Buffer.from(await response.arrayBuffer()));
    }
    if (url.pathname === "/api/source") {
      const upstream = new URL(url.searchParams.get("url"));
      const [, provider, name] = upstream.pathname.split("/");
      if (!/^(?:test\.m3u8|test\.mp4|s\d+\.ts)$/.test(name)) throw Error("Unknown fixture");
      if (delivery && name === "test.mp4") {
        try { await delivery.serve(req, res); } catch { res.destroy(); }
        return;
      }
      let data = readFileSync(join(media, name));
      if (name.endsWith(".m3u8")) {
        data = Buffer.from(data.toString().replace(/^s\d+\.ts$/gm,
          file => "/api/source?url=" + encodeURIComponent(new URL(file, upstream).href)));
      }
      const headers = { "Content-Type": mime[extname(name)], "Accept-Ranges": "bytes" };
      if (name.endsWith(".ts") || name.endsWith(".m3u8")) headers["Cache-Control"] = "public, max-age=60";
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
      const first = Number(range?.[1] || 0);
      const last = Math.min(Number(range?.[2] || data.length - 1), data.length - 1);
      const fault = !restore && (provider === "primary" || (scenario === "mp4-chain" && provider === "backup"));
      if (fault && scenario.startsWith("mp4-") && name === "test.mp4") {
        // Pace actual Chrome continuation requests. Inject after the requested
        // decoded position, never on a wall-clock timer or a synthetic seek.
        const threshold = provider === "backup" ? 195 : faultAt;
        const open = range && !range[2];
        // Pace every ranged read the same way, open-ended (native) or closed
        // (MSE), so neither delivery can buffer past the provider failure point.
        if (range && faultAt) {
          while (!res.destroyed && livePosition < threshold && first > (livePosition + 4) * data.length / 410) await delay(100);
          if (res.destroyed) return;
        }
        if (livePosition >= threshold) {
          invalidReads++;
          res.writeHead(200, { "Content-Length": 48, "Content-Type": "text/html", "Cache-Control": "no-store" });
          return res.end("<html>media unavailable</html>".padEnd(48));
        }
        if (open) {
          const end = Math.min(last, first + 131071);
          res.writeHead(206, { ...headers, "Content-Length": end - first + 1,
            "Content-Range": "bytes " + first + "-" + end + "/" + data.length });
          return res.end(data.subarray(first, end + 1));
        }
      }
      if (fault && scenario === "late-primary-abort") {
        if (name === "test.m3u8") await delay(989);
        if (name === "s0.ts") { await delay(1450); return res.destroy(); }
        if (name === "s1.ts") await delay(1181);
      }
      if (name.endsWith(".ts") || name.endsWith(".m3u8")) fragments.push({ provider, name, range: req.headers.range || null });
      if (fault && name === "s0.ts" && ["cancel", "switch", "abort-primary"].includes(scenario)) {
        await delay(400);
        if (scenario === "abort-primary") return res.destroy();
      }
      if (fault && scenario === "first-fails" && name === "s0.ts" ||
          !restore && scenario === "all-fail" && name !== "test.m3u8") {
        res.writeHead(404); return res.end();
      }
      if (range && !(fault && scenario === "full-200" && name === "s1.ts")) {
        const offset = fault && scenario === "wrong-range" && name === "s1.ts" ? 1 : 0;
        headers["Content-Range"] = "bytes " + (first + offset) + "-" + (last + offset) + "/" + data.length;
        data = data.subarray(first, last + 1);
        if (fault && scenario === "truncated" && name === "s1.ts") data = data.subarray(1);
        res.writeHead(206, { ...headers, "Content-Length": data.length }); return res.end(data);
      }
      res.writeHead(200, { ...headers, "Content-Length": data.length }); return res.end(data);
    }
    if (url.pathname.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, results: [], sources: [] }));
    }
    const path = resolve(dist, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
    if (!path.startsWith(dist + sep)) throw Error("Unknown path");
    const data = readFileSync(path);
    res.writeHead(200, { "Content-Type": mime[extname(path)] || "application/octet-stream" }); res.end(data);
  } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
});
let browser;
try {
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const ff = args => execFileSync(ffmpeg, ["-loglevel", "error", ...args], { cwd: media });
  if (deliveryMode) {
    const file = join(media, "control.mp4");
    ff(["-f", "lavfi", "-i", "testsrc2=size=160x90:rate=15", "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
      "-c:a", "aac", "-t", "1820", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "1160k", "-minrate", "1160k",
      "-maxrate", "1160k", "-bufsize", "2320k", "-x264-params", "nal-hrd=cbr", "-g", "30", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "control.mp4"]);
    delivery = deliveryFixture(file, deliveryMode, r => console.log(JSON.stringify({ deliveryMode, ...r })));
  } else {
  ff(["-f", "lavfi", "-i", "testsrc2=size=160x90:rate=15", ...(full || resumeAudio ? ["-f","lavfi","-i","anullsrc=channel_layout=stereo:sample_rate=48000","-c:a","aac"] : []),
    "-t", full ? "1820" : extended || resumes ? "410" : "32", "-c:v", "libx264",
    "-preset", "ultrafast", ...(full ? ["-crf","33"] : []), "-g", "30", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "test.mp4"]);
  ff(["-i", "test.mp4", "-c", "copy", "-hls_time", "2", "-hls_list_size", "0", "-hls_segment_filename", "s%d.ts", "test.m3u8"]);
  }
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ channel: "chrome" });
  if (resumes) {
    const ctx = await browser.newContext({ serviceWorkers: "block" });
    const page = await ctx.newPage();
    const times = [];
    await page.addInitScript(() => {
      window.timeline = [];
      for (const event of ["loadstart","loadedmetadata","play","playing","seeking","seeked","loadeddata","canplay"]) {
        document.addEventListener(event, ({target:v}) => {
          if (v instanceof HTMLVideoElement) window.timeline.push([event, Math.round(performance.now()), v.currentTime, v.readyState, v.seeking, v.paused, v.autoplay,
            v.webkitDecodedFrameCount, v.getVideoPlaybackQuality().droppedVideoFrames]);
        }, true);
      }
      document.addEventListener("loadstart", e => {
        if (!(e.target instanceof HTMLVideoElement)) return;
        const v = e.target;
        const sample = (_, f) => {
          const data = [f.mediaTime, v.currentTime, v.seeking, v.readyState, Number(getComputedStyle(v).opacity)];
          window.timeline.push(["submitted", Math.round(performance.now()), f.presentationTime, f.expectedDisplayTime, ...data,
            v.webkitDecodedFrameCount, v.getVideoPlaybackQuality().droppedVideoFrames, f.presentedFrames]);
          window.firstFrame ??= data;
          if (data[4] > 0) window.firstVisible = data;
          else v.requestVideoFrameCallback(sample);
        };
        v.requestVideoFrameCallback(sample);
      }, true);
    });
    for (const target of [196,91,30.73,195.99,120.08,91,196,30.75,195.93,90.93]) {
      const src = "/api/source?url=" + encodeURIComponent("https://media.fixture.invalid/third/test.mp4");
      await page.goto(origin + "/player/player.html?" + new URLSearchParams({ src, start: target, type: "file" }), {waitUntil:"domcontentloaded"});
      await page.waitForFunction(() => window.firstVisible, null, { timeout: 12000 });
      const [result, visible, timeline] = await page.evaluate(() => [window.firstFrame, window.firstVisible, window.timeline]);
      console.log(JSON.stringify({ target, result, visible, timeline }));
      times.push(Math.abs(target - result[0]), Math.abs(target - visible[0]));
    }
    await ctx.close();
    assert.ok(times.every(t => t < 0.5));
  }
  for (scenario of resumes ? [] : full ? ["episode"] : extended ? faultCases : ["slow", "slow-cold", "late-primary-abort", "first-fails", "wrong-range", "full-200", "truncated",
    "abort-primary", "switch", "cancel", "all-fail", "adult-detail", "adult-mobile",
    "ready-controller", "ready-four-launch-failures", "ready-crash", "ready-port-delay", "ready-retry-ui", "ready-near-deadline", "ready-switch", "ready-stale", "ready-concurrent"]) {
    if (process.env.RECOVERY_CASE && process.env.RECOVERY_CASE !== scenario) continue;
    livePosition = invalidReads = 0;
    faultAt = scenario === "mp4-chain" ? 30 : Number(/^mp4-(\d+)$/.exec(scenario)?.[1]) || 0;
    fixtureHealth = scenario.startsWith("ready-") ? readinessFixture(scenario) : null;
    restore = false;
    fragments.length = 0;
    const runCase = async (profile = "") => {
      const ctx = await browser.newContext({ serviceWorkers: "block",
        ...(scenario === "adult-mobile" || process.env.RECOVERY_MOBILE === "1" ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } : {}) });
      if (full) {
        await ctx.route("**/*", async route => {
          const req = route.request();
          if (req.url().startsWith(origin + "/") || (req.resourceType() === "script"
            && req.url().startsWith("https://cdn.jsdelivr.net/npm/"))) return route.continue();
          if (req.url() !== "https://archive.org/primary/test.mp4") return route.abort();
          // Synthetic direct MP4, including normal byte ranges. No remote media.
          const data = readFileSync(join(media, "test.mp4"));
          const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers().range || "");
          const start = Number(range?.[1] || 0), end = Math.min(Number(range?.[2] || data.length - 1), data.length - 1);
          return route.fulfill({ status: range ? 206 : 200, contentType: "video/mp4", headers: {
            "accept-ranges": "bytes", ...(range ? { "content-range": "bytes " + start + "-" + end + "/" + data.length } : {})
          }, body: data.subarray(start, end + 1) });
        });
      }
      if (extended) await ctx.addInitScript(() => {
        if (window !== top) return;
        const watched = new WeakSet();
        let last, pending;
        window.handoffs = [];
        setInterval(() => {
          const v = document.querySelector("#animePlayerFrame")?.contentDocument?.querySelector("video");
          if (!v || watched.has(v)) return;
          watched.add(v);
          const frame = (_, f) => {
            if (!v.isConnected || v !== document.querySelector("#animePlayerFrame")?.contentDocument?.querySelector("video")) return;
            const now = Date.now();
            if (last && last.v !== v) {
              const gap = { interruptionMs: now - last.at, previous: last.pts,
                first: f.mediaTime, positionError: Math.abs(f.mediaTime - last.pts),
                opacity: Number(getComputedStyle(v).opacity), seeking: v.seeking };
              window.handoffs.push(gap);
              pending = { gap, at: last.at };
            }
            if (pending && Number(getComputedStyle(v).opacity) > 0) {
              pending.gap.visibleMs = now - pending.at;
              pending.gap.visiblePts = f.mediaTime;
              pending.gap.visibleError = Math.abs(f.mediaTime - pending.gap.previous);
              pending = null;
            }
            last = { v, at: now, pts: f.mediaTime };
            window.presentedAt = now;
            v.requestVideoFrameCallback(frame);
          };
          v.requestVideoFrameCallback(frame);
        }, 25);
      });
      const page = await ctx.newPage();
      if (scenario === "full-200") await ctx.route("**/api/source?*", route => route.continue());
      const errors = [];
      page.on("pageerror", err => errors.push(err.name));
      try {
        await page.goto(origin, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => typeof playActiveShow === "function");
        await page.evaluate(async ([kind, profile]) => {
          window.addEventListener("message", event => {
            if (event.source !== document.querySelector("#animePlayerFrame")?.contentWindow) return;
            try {
              const m = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
              if (m?.vcmd === "time" && m.val?.position > 0) window.lastClock = m.val.position;
              if (m?.vcmd === "error") window.lastFailedClock = window.lastClock;
            } catch { /* Ignore unrelated messages. */ }
          });
          const show = { id: "fixture-show", title: "Neutral fixture", episodes: [] };
          const episode = { id: "fixture-2", episode: 2, season: 1, title: "Fixture", sourceOptions: [] };
          show.episodes = [episode];
          const season = { season: 1, episodes: [episode] };
          show.seasons = [season];
          state.activeShow = show;
          state.activeEpisode = { season, episode, seasonIndex: 0, episodeIndex: 0 };
          state.playIntent = true;
          // No persisted watch position may rescue the active handoff in this case.
          if (kind === "mp4-60") window.saveWatchProgress = () => {};
          state.watchLanguageChoice = "sub";
          // Replace external discovery only. Selection, probes, frame creation,
          // error UI and retry are the release implementation.
          const waitMs = ms => new Promise(done => setTimeout(done, ms));
          let readiness = null, primary = null, backup = null;
          if (!kind.startsWith("ready-")) window.ensureBackendReady = () => readiness ||= waitMs(kind === "slow-cold" ? 800 : 0);
          const makeSource = (provider, file) => ({
            id: provider, label: provider === "backup" ? "AnimeYT" : "AnimeAV1",
            provider: provider === "backup" ? "AnimeYT" : "AnimeAV1", type: "direct", videoUrl: "/api/source?url=" +
              encodeURIComponent("https://media.fixture.invalid/" + provider + "/" + file)
          });
          const slow = kind.startsWith("slow") || kind === "late-primary-abort";
          const startedAt = performance.now();
          window.schedulePlaybackSourceOptions = () => primary ||= waitMs(slow ? 8460 : 10).then(() => {
            const source = makeSource("primary", kind.startsWith("mp4-") || ["AnimeNeon","AnimeYT"].includes(profile) ? "test.mp4" : "test.m3u8");
            if (profile) source.label = source.provider = profile;
            if (profile === "AnimeYT") source.videoUrl = "/api/source?url=" + encodeURIComponent("https://archive.org/primary/test.mp4");
            episode.sourceOptions.push(source);
          });
          window.attachPlaybackFailureFallbacks = (_show, ep, opts) => {
            if (opts?.refreshProviderKeys?.length > 1) backup = null;
            const backupDelay = kind === "late-primary-abort" ? Math.max(0, 9373 - (performance.now() - startedAt)) : slow ? 9600 : 700;
            return backup ||= waitMs(backupDelay).then(() => {
              if (!ep.sourceOptions.some(s => s.id === "backup")) ep.sourceOptions.push(makeSource("backup", "test.mp4"));
              if (kind === "mp4-chain" && ep._failedSourceIds?.has("backup") && !ep.sourceOptions.some(s => s.id === "third")) {
                ep.sourceOptions.push({ ...makeSource("third", "test.mp4"), provider: "AnimeNeon", label: "AnimeNeon" });
              }
            });
          };
          window.refreshFailedPlaybackProviders = () => Promise.resolve();
          window.fixtureNext = () => {
            stopActivePlayback();
            const next = { id: "fixture-3", episode: 3, season: 1, title: "Next fixture", sourceOptions: [makeSource("next", "test.mp4")] };
            state.activeEpisode = { season, episode: next, seasonIndex: 0, episodeIndex: 1 };
            state.playIntent = true;
            void playActiveShow({ allowSourceLookup: false });
          };
          if (kind.startsWith("adult-")) {
            Object.assign(show, { isAdult: true, adultSource: "underhentai", adultId: "fixture" });
            const selected = { ...makeSource("primary", "test.mp4"), label: "UnderHentai", provider: "underhentai" };
            episode.sourceOptions = [selected];
            window.fixtureLookups = 0;
            AdultSourceRegistry.get().getDetails = async () => {
              window.fixtureLookups++;
              await waitMs(100);
              return { episodes: [episode], seasons: [season] };
            };
            window.hydrateAdultCinematicArtwork = async () => show;
          }
          document.querySelector("#videoFrame").style.display = "block";
          if (kind.startsWith("adult-")) await Promise.all([hydrateAdultShowDetails(show), hydrateAdultShowDetails(show)]);
          void playActiveShow();
        }, [scenario, profile]);
        if (scenario === "ready-switch") {
          await page.waitForFunction(() => window.zenkaiLastReadiness?.attempts.length === 1);
          await page.evaluate(() => window.fixtureNext());
        }
        if (scenario === "switch" || scenario === "cancel") {
          for (let i = 0; !fragments.some(f => f.name === "s0.ts") && i < 200; i++) await delay(50);
          assert.ok(fragments.some(f => f.name === "s0.ts"), "cancellation must occur during fragment verification");
          if (scenario === "cancel") {
            await page.evaluate(() => { stopActivePlayback(); state.playIntent = false; });
            await delay(1500);
            assert.equal(await page.locator("#animePlayerFrame").count(), 0);
            assert.deepEqual(errors, []);
            console.log(scenario, "cancelled without mounting");
            return;
          }
          await page.evaluate(() => window.fixtureNext());
        }
        if (scenario === "all-fail" || scenario === "ready-retry-ui") {
          const retry = page.locator("#videoFrame [data-retry-episode]");
          await retry.waitFor({ state: "attached", timeout: 35000 });
          assert.match(await page.locator("#videoFrame").innerText(), /source unavailable|could not start playback/i);
          restore = true;
          await retry.evaluate(el => el.click());
        }
        const video = page.frameLocator("#animePlayerFrame").locator("video").first();
        await video.waitFor({ state: "attached", timeout: scenario.startsWith("ready-") ? 65000 : 35000 });
        if (full) {
          const result = await video.evaluate(async (v, name) => {
            v.muted = true;
            await v.play();
            if (name === "AnimeYT" && v.dataset.directRecovery !== "armed") throw Error("Missing direct playback");
            const start = performance.now(), seeks = [];
            let due = 120, target, last = start, pts = -1, count = 0, maxGap = 0;
            return new Promise((done, reject) => {
              const timer = setInterval(() => {
                if (performance.now() - last > 8000 || performance.now() - start > 1900000) {
                  clearInterval(timer);
                  reject(Error("Decoded frame timeout " + JSON.stringify({ name, pts, current: v.currentTime,
                    paused: v.paused, hidden: document.hidden, ready: v.readyState, seeking: v.seeking,
                    count, target, code: v.error?.code, frames: v.getVideoPlaybackQuality().totalVideoFrames })));
                }
              }, 500);
              v.addEventListener("ended", () => {
                clearInterval(timer);
                done({ count, maxGap, pts, seeks, ms: performance.now() - start });
              }, { once: true });
              const next = (now, frame) => {
                if (!v.seeking && frame.width && frame.mediaTime !== pts) {
                  maxGap = Math.max(maxGap, now - last);
                  pts = frame.mediaTime; last = now; count++;
                  if (target != null && Math.abs(pts - target) < 0.5) {
                    seeks.push([target, pts]);
                    if (seeks.length % 2) { target -= 10; v.currentTime = target; }
                    else { target = null; due += 120; }
                  } else if (target == null && pts >= due && due <= 1800) {
                    target = pts + 10; v.currentTime = target;
                  }
                }
                v.requestVideoFrameCallback(next);
              };
              v.requestVideoFrameCallback(next);
            });
          }, profile);
          console.log(JSON.stringify({ profile, ...result, errors }));
          assert.ok(result.ms >= 1800000 && result.pts >= 1819 && result.count >= 18000);
          if (delivery) assert.equal(delivery.injected(), deliveryMode !== "normal");
          assert.equal(result.seeks.length, 30);
          assert.deepEqual(errors, []);
          assert.equal(await page.locator("#videoFrame").getAttribute("data-playback-source-id"), "primary");
          return;
        }
        if (scenario.startsWith("mp4-")) {
          if (faultAt) {
            assert.equal(await page.locator("#videoFrame").getAttribute("data-playback-source-id"), "primary");
            await video.evaluate(v => { v.muted = true; return v.play(); });
            await page.waitForFunction(() =>
              document.querySelector("#animePlayerFrame").contentDocument.querySelector("video")?.volume === 0.1);
            await video.evaluate(v => { v.muted = true; v.volume = 0.37; v.playbackRate = 1.25; });
            const until = Date.now() + (faultAt + 20) * 1000;
            while (livePosition < faultAt && Date.now() < until) {
              livePosition = await video.evaluate(v => v.currentTime);
              await delay(150);
            }
            assert.ok(livePosition >= faultAt, "primary must advance before injection");
            assert.ok(await page.evaluate(() => window.presentedAt > 0), "missing initial frame clock");
          }
          await page.waitForFunction(() => document.querySelector("#videoFrame").dataset.playbackSourceId === "backup",
            null, { timeout: 45000 });
          if (scenario === "mp4-chain") {
            await video.waitFor({ state: "attached" });
            const resumed = await video.evaluate(v => new Promise(done => v.requestVideoFrameCallback((_, f) => done(f.mediaTime))));
            const prior = await page.evaluate(() => window.lastFailedClock);
            assert.ok(Math.abs(resumed - prior) < 0.5);
            console.log("first replacement", prior, resumed);
            const began = Date.now();
            const until = began + 160000;
            while (livePosition < 195 && Date.now() < until) {
              livePosition = await video.evaluate(v => v.currentTime);
              await delay(100);
            }
            assert.ok(livePosition >= 195 && Date.now() - began >= 120000);
            await page.waitForFunction(() => document.querySelector("#videoFrame").dataset.playbackSourceId === "third",
              null, { timeout: 45000 });
          }
          assert.ok(invalidReads > 0, "must exercise the HTML fault");
          await video.waitFor({ state: "attached" });
        }
        const samples = await video.evaluate(async (v, extendedCase) => {
          if (!extendedCase || extendedCase === "mp4-start") v.muted = true;
          await v.play();
          const frame = target => new Promise((done, reject) => {
            const timeout = setTimeout(() => reject(Error("Missing presented frame at " + target)), 7000);
            const check = (_, f) => {
              if (!v.seeking && f.width && (target === null || Math.abs(f.mediaTime - target) < 1)) {
                clearTimeout(timeout); done(f.mediaTime);
              } else v.requestVideoFrameCallback(check);
            };
            v.requestVideoFrameCallback(check);
          });
          const samples = [await frame(null)];
          if (extendedCase) {
            const began = performance.now();
            const prior = parent.lastFailedClock;
            if (extendedCase !== "mp4-start" && (!Number.isFinite(prior) || Math.abs(samples[0] - prior) >= 0.5)) {
              throw Error("Lost handoff " + prior + " to " + samples[0]);
            }
            if (extendedCase !== "mp4-start" && (v.volume !== 0.37 || v.playbackRate !== 1.25 || !v.muted)) throw Error("Playback settings changed " + [v.volume,v.playbackRate,v.muted]);
            if (parent.document.querySelector("#videoFrame").dataset.playbackSourceId === "primary") throw Error("Stale source");
            await new Promise((done, reject) => {
              const timeout = setTimeout(() => reject(Error("Recovery did not sustain playback")), 140000);
              const check = (_, f) => {
                if (performance.now() - began >= 120000 && f.mediaTime - samples[0] >= 120 && f.width) {
                  clearTimeout(timeout); done();
                } else v.requestVideoFrameCallback(check);
              };
              v.requestVideoFrameCallback(check);
            });
            const forward = v.currentTime + 10;
            v.currentTime = forward;
            samples.push(await frame(forward));
            v.currentTime = forward - 10;
            samples.push(await frame(forward - 10));
          }
          for (const target of [12, 2]) { v.currentTime = target; samples.push(await frame(target)); }
          v.pause(); return samples;
        }, scenario.startsWith("mp4-") ? scenario : "");
        if (faultAt) {
          console.log(scenario, "injected", livePosition, "reads", invalidReads, "last", await page.evaluate(() => window.lastFailedClock), "resumed", samples[0]);
          assert.equal(await page.evaluate(() => state.activeEpisode.episode.id), "fixture-2");
          const gaps = await page.evaluate(() => window.handoffs);
          console.log(JSON.stringify({ scenario, gaps }));
          assert.equal(gaps.length, scenario === "mp4-chain" ? 2 : 1);
          assert.ok(gaps.every(g => g.positionError < 0.5));
          assert.ok(gaps.every(g => g.visibleError < 0.5));
          const finalFault = scenario === "mp4-chain" ? 195 : faultAt;
          assert.ok(samples[0] >= finalFault - 3 && samples[0] < finalFault + 18, "resume position lost");
        }
        const selected = await page.locator("#videoFrame").getAttribute("data-playback-source-id");
        const expected = scenario === "mp4-chain" ? "third" : ["switch", "ready-switch"].includes(scenario) ? "next" :
          scenario.startsWith("mp4-") || ["late-primary-abort", "abort-primary", "wrong-range", "truncated", "first-fails", "all-fail"].includes(scenario) ? "backup" : "primary";
        assert.equal(selected, expected);
        if (scenario.startsWith("ready-")) {
          const trace = await page.evaluate(() => window.zenkaiLastReadiness);
          assert.equal(trace.state, "ready");
          const expectedChecks = { "ready-controller": 2, "ready-four-launch-failures": 5, "ready-port-delay": 3, "ready-crash": 2, "ready-retry-ui": 1, "ready-near-deadline": 5, "ready-switch": 2, "ready-stale": 2, "ready-concurrent": 1 };
          assert.equal(trace.attempts.length, expectedChecks[scenario]);
        }
        if (scenario.startsWith("adult-")) assert.equal(await page.evaluate(() => window.fixtureLookups), 1);
        if (scenario === "full-200" || scenario === "slow") {
          const first = fragments.filter(f => f.name === "s0.ts" && f.provider === "primary" && !f.range);
          assert.equal(first.length, 1, "verified first segment downloaded twice");
          assert.equal(fragments.filter(f => f.provider === "primary" && f.name === "test.m3u8").length, 1,
            "verified VOD playlist downloaded twice");
        }
        assert.deepEqual(errors, []);
        console.log(scenario, selected, "presented frames", samples);
      } catch (error) {
        const diagnostic = await page.evaluate(() => ({
          message: document.querySelector("#videoFrame")?.innerText?.slice(0, 250),
          ids: state.activeEpisode?.episode?.sourceOptions?.map(s => s.id),
          verified: state.activeEpisode?.episode?._verifiedFallbackSourceIds,
          selected: document.querySelector("#videoFrame")?.dataset.playbackSourceId,
          failures: [...(state.activeEpisode?.episode?._failedSourceIds || [])]
        })).catch(() => ({}));
        console.error(scenario, profile, error.name, error.message.replace(/https?:\S+/g, "[URL]").slice(0, 350),
          { errors, fragments: fragments.slice(-4), diagnostic });
        throw error;
      } finally { await ctx.close(); }
    };
    if (full) {
      const profiles = ["AnimeYT","AnimeNeon","AnimeAV1","TioAnime"];
      const only = process.env.RECOVERY_PROFILE;
      if (only) assert.ok(profiles.includes(only));
      const attempts = await Promise.allSettled((only ? [only] : profiles).map(runCase));
      for (const a of attempts) if (a.status === "rejected") console.error(a.reason);
      assert.ok(attempts.every(a => a.status === "fulfilled"));
    } else if (scenario === "ready-concurrent") await Promise.all([runCase(), runCase()]);
    else await runCase();
  }
} finally {
  // Closing Chrome can hang on Windows once every case is done.
  await Promise.race([browser?.close(), delay(5000)]);
  server.close();
  server.closeAllConnections?.();
  rmSync(media, { recursive: true, force: true });
}
process.exit(process.exitCode || 0);
