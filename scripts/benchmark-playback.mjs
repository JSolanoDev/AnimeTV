// Run sequentially with a local Playwright installation and Chrome.
import fs from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { observePlayer, readResourceTimings } from "./observe-playback.mjs";

const origin = new URL(process.env.BENCH_ORIGIN || "https://zenkaitv.com").origin;
const provider = process.env.BENCH_PROVIDER;
const providers = ["animeav1", "animeyt", "animeneon", "tioanime", "jkanime"];
if (provider && !providers.includes(provider)) throw new Error("Unknown benchmark provider");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href : "playwright");
const mandatory = [["kyouran-reijou-nia-liston", 2], ["fx-senshi-kurumi-chan", 9], ["tetsuryou-meet-with-tetsudou-musume", 7]];
const additional = ["dragon-ball-super-beerus", "hotel-inhumans-2nd-season", "kanata-kara", "tank-chair", "tempal-item-no-chikara", "ao-ashi-season-2", "ao-no-hako-season-2", "kyoufu-collector", "ranma-2024-3rd-season", "ojisan-wa-kawaii-mono-ga-osuki"];
const cases = [];
for (let round = 0; round < 20; round++) {
  cases.push(...mandatory);
  if (round < additional.length) cases.push([additional[round], 1]);
}
const observeSeconds = Number(process.env.BENCH_OBSERVE_SECONDS || 2);
if (!Number.isFinite(observeSeconds) || observeSeconds < 2 || observeSeconds > 360) throw new Error("Observation must be between 2 and 360 seconds");
const failPrimary = process.env.BENCH_FAIL_PRIMARY === "1";
const slowPrimary = process.env.BENCH_SLOW_PRIMARY === "1";
const cachedDelay = process.env.BENCH_CACHED_DELAY === "1";
if (cachedDelay && (!slowPrimary || process.env.BENCH_REJECT_CONTINUATION === "1" || process.env.BENCH_DIST)) {
  throw new Error("Cache-on diagnostics require slow-primary staging without route interception");
}
const mobile = process.env.BENCH_MOBILE === "1";
// Optional diagnostic. Only a slow-primary staging context can inject a
// rejected continuation. Never convert an interrupted observation into a pass.
const rejectContinuation = process.env.BENCH_REJECT_CONTINUATION === "1";
if (rejectContinuation && (!slowPrimary || observeSeconds < 60)) throw new Error("Use sustained slow-primary staging");
if (failPrimary && slowPrimary) throw new Error("Select only one primary-provider fault");
if ((failPrimary || slowPrimary) && origin !== "https://zenkaitv-container-staging.juankisantiago.workers.dev") {
  throw new Error("Controlled provider failure requires isolated staging");
}
const file = process.argv[2];
if (!file) throw new Error("Supply a JSONL results file for this release");
const completed = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const [index, [slug, ep]] of cases.entries()) {
    if (process.env.BENCH_INDEX !== undefined && index !== Number(process.env.BENCH_INDEX)) continue;
    if (process.env.BENCH_TITLE && slug !== process.env.BENCH_TITLE) continue;
    if (index >= Number(process.env.BENCH_LIMIT || cases.length)) break;
    if (completed.some(r => r.index === index && r.slug === slug && r.ep === ep)) continue;
    const ctx = await browser.newContext({
      ...(failPrimary || (slowPrimary && !cachedDelay) ? { serviceWorkers: "block" } : {}),
      ...(mobile ? { isMobile: true, hasTouch: true, viewport: { width: 393, height: 852 } } : {})
    });
    const page = await ctx.newPage();
    const row = { index, slug, ep, utc: new Date().toISOString(), origin, isolatedProvider: provider || null, readiness: [], providers: [], media: [], errors: 0, seeks: [], playback: false };
    if (failPrimary) {
      row.injectedPrimaryFailures = 0;
      await ctx.route(origin + "/api/animeav1/sources?*", route => {
        row.injectedPrimaryFailures++;
        return route.fulfill({ status: 503, headers: { "content-type": "application/json", "retry-after": "10" },
          body: JSON.stringify({ ok: false, unavailable: true }) });
      });
    }
    if (mobile) row.mobileViewport = true;
    if (cachedDelay) {
      // Route interception disables HTTP caching. Delay delivery of the
      // primary response in this test page only, leaving all media untouched.
      row.cacheOnDelay = true;
      await page.addInitScript(() => {
        if (window !== top) return;
        const nativeFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input, location.href);
          if (url.origin !== location.origin || url.pathname !== "/api/animeav1/sources") return nativeFetch(input, init);
          const started = performance.now();
          const res = await nativeFetch(input, init);
          await new Promise(done => setTimeout(done, Math.max(0, 8460 - (performance.now() - started))));
          (init?.signal ?? input?.signal)?.throwIfAborted();
          return res;
        };
      });
    } else if (slowPrimary) {
      row.delayedPrimary = [];
      await ctx.route(origin + "/api/animeav1/sources?*", async route => {
        const started = performance.now();
        const response = await route.fetch({ maxRetries: 0 });
        await new Promise(resolveDelay => setTimeout(resolveDelay, Math.max(0, 8460 - (performance.now() - started))));
        row.delayedPrimary.push({ status: response.status(), elapsedMs: Math.round(performance.now() - started) });
        try { await route.fulfill({ response }); } finally { await response.dispose(); }
      });
    }
    if (rejectContinuation) {
      row.injectedRejections = 0;
      await ctx.route(origin + "/api/source?*", route => {
        const offset = Number(/^bytes=(\d+)-$/.exec(route.request().headers().range || "")?.[1]);
        if (!(offset >= 8814592 && offset < 20000000) || row.injectedRejections >= 2) return route.continue();
        row.injectedRejections++;
        return route.fulfill({ status: 502, headers: { "cache-control": "no-store" }, body: "" });
      });
    }
    if (process.env.BENCH_DIST) {
      // Replace the changed client scripts in this context. All upstream calls, response
      // statuses, media bytes, CSP and player scripts come from the live site.
      const cdp = await ctx.newCDPSession(page);
      const files = new Map(["/client.js", "/js/utils.js"].map(path => [path, fs.readFileSync(resolve(process.env.BENCH_DIST, "." + path)).toString("base64")]));
      row.candidateFiles = [];
      await cdp.send("Fetch.enable", { patterns: [...files.keys()].map(path => ({ urlPattern: origin + path + "*", requestStage: "Response" })) });
      cdp.on("Fetch.requestPaused", async ev => {
        try {
          if (ev.responseStatusCode === 200) {
            const headers = ev.responseHeaders.filter(h => !/^(?:content-length|content-encoding|etag|last-modified|transfer-encoding|digest|content-md5)$/i.test(h.name));
            const path = new URL(ev.request.url).pathname;
            await cdp.send("Fetch.fulfillRequest", {requestId: ev.requestId, responseCode: 200, responseHeaders: headers, body: files.get(path)});
            row.candidateFiles.push(path);
          } else await cdp.send("Fetch.continueRequest", {requestId: ev.requestId});
        } catch { /* The context may close before a late request completes. */ }
      });
    }
    let click, phase = "detail";
    const seen = new Set();
    const identities = new Map();
    const idFor = url => {
      if (!identities.has(url)) identities.set(url, identities.size + 1);
      return identities.get(url);
    };
    const measurements = new WeakMap();
    await ctx.addInitScript(observePlayer);
    await page.addInitScript(({ origin, provider, providers }) => {
      if (window !== top || location.origin !== origin) return;
      localStorage.setItem("zenkaitv-watch-language-v1", "sub");
      if (provider) localStorage.setItem("zenkaitv-scrapers", JSON.stringify(Object.fromEntries(providers.map(p => [p, p === provider]))));
      document.addEventListener("click", event => {
        if (event.target.closest?.("[data-episode-index]")) window.playbackClick = performance.timeOrigin + performance.now();
      }, true);
    }, { origin, provider, providers });
    page.on("requestfinished", req => {
      const item = measurements.get(req);
      const end = req.timing().responseEnd;
      if (item && end >= 0) item.end = req.timing().startTime + end;
    });
    row.failedRequests = [];
    page.on("requestfailed", req => {
      const url = new URL(req.url());
      if (url.origin !== origin || !/^\/api\/(?:health$|source$|[^/]+\/sources$)/.test(url.pathname)) return;
      if (row.failedRequests.length < 64) row.failedRequests.push({ path: url.pathname, reason: req.failure()?.errorText, at: Date.now() });
    });
    page.on("pageerror", () => row.errors++);
    page.on("response", res => {
      const req = res.request(), url = new URL(res.url());
      if (url.origin !== origin) return;
      const path = url.pathname, t = req.timing(), h = res.headers();
      const measurement = { path, starting: h["x-zenkai-backend-state"] === "starting", status: res.status(), start: t.startTime, headersMs: Math.round(t.responseStart), dnsMs: t.domainLookupEnd < 0 ? null : t.domainLookupEnd - t.domainLookupStart, connectMs: t.connectEnd < 0 ? null : t.connectEnd - t.connectStart };
      measurements.set(req, measurement);
      if (path === "/api/health") {
        // Correlate a failed readiness check with the specific Cloudflare request.
        const health = { ...measurement, retryAfter: h["retry-after"] ?? null, ray: h["cf-ray"] ?? null };
        if (h["x-zenkai-startup"]) {
          try { health.container = JSON.parse(h["x-zenkai-startup"]); } catch { /* Older deployments omit this trace. */ }
        }
        health.backendCorrelation = h["x-zenkai-readiness-id"] || null;
        row.readiness.push(health);
        measurements.set(req, health);
        if (res.ok()) void res.json().then(body => { health.uptimeSeconds = body.uptimeSeconds; }).catch(() => {});
      }
      if (/^\/api\/[^/]+\/sources$/.test(path)) {
        const signature = url.href;
        row.providers.push({ ...measurement, repeat: seen.has(signature), refresh: url.searchParams.has("refresh") });
        measurements.set(req, row.providers.at(-1));
        seen.add(signature);
      }
      if (path === "/api/source" && row.media.length < (observeSeconds > 10 ? 128 : 32)) {
        const item = { ...measurement, id: idFor(req.url()), range: req.headers().range || null, contentRange: h["content-range"] || null,
          length: /^\d{1,12}$/.test(h["content-length"]) ? Number(h["content-length"]) : null,
          mediaId: /^[a-f0-9-]{36}$/.test(h["x-zenkai-media-id"]) ? h["x-zenkai-media-id"] : null,
          relay: ["correlated", "gateway-html", "untraced"].includes(h["x-zenkai-media-relay"]) ? h["x-zenkai-media-relay"] : null,
          attempts: /^[0-9a-z,:-]{1,100}$/.test(h["x-zenkai-media"]) ? h["x-zenkai-media"] : null,
          gatewayCache: h["x-zenkai-gateway-cache"] === "BYPASS" ? "bypass" : null,
          cache: /^(HIT|MISS|DYNAMIC|BYPASS)$/.test(h["cf-cache-status"]) ? h["cf-cache-status"] : null,
          worker: res.fromServiceWorker(),
          gatewayMs: Number(h["server-timing"]?.match(/(?:^|, ?)[ ]*gateway;dur=([0-9.]+)/)?.[1]) || null,
          upn: url.searchParams.get("refererHost") === "animeav1.uns.bio", type: h["content-type"]?.split(";")[0], redirect: !!req.redirectedFrom() };
        row.media.push(item);
        measurements.set(req, item);
      }
    });
    try {
      const detail = await page.goto(origin + "/anime/" + slug, { waitUntil: "domcontentloaded", timeout: 30000 });
      const t = detail?.request().timing();
      row.document = t ? { start: t.startTime, headersMs: t.responseStart, status: detail.status() } : null;
      const tab = page.locator('#episodeList [data-detail-tab="episodes"]');
      const entry = page.locator('#episodeList [data-season-index="0"][data-episode-index="' + (ep - 1) + '"]').first();
      await tab.waitFor({ state: "attached", timeout: 22000 });
      // On compact screens the Episodes tab is hidden when its rows are already visible.
      if (!await entry.isVisible() && await tab.isVisible() && await tab.getAttribute("aria-selected") !== "true") {
        await tab.click();
      }
      await entry.waitFor({ timeout: 22000 });
      await page.evaluate(() => {
        window.validation = [];
        const verify = window.inspectPlaybackSourceHealth;
        window.inspectPlaybackSourceHealth = async function(source, ...args) {
          const start = performance.now();
          try { return await verify.call(this, source, ...args); }
          finally { window.validation.push(Math.round(performance.now() - start)); }
        };
      });
      phase = "click";
      await entry.click({ timeout: 15000 });
      click = await page.evaluate(() => window.playbackClick);
      phase = "first frame";
      const iframe = page.frameLocator("#animePlayerFrame");
      const video = iframe.locator("video").first();
      await video.waitFor({ state: "attached", timeout: 65000 });
      const metrics = await video.evaluate(async v => {
        if (!window.renderedAt) await new Promise((resolveFrame, reject) => {
          const deadline = setTimeout(() => reject(new Error("No presented frame")), 12000);
          v.requestVideoFrameCallback(now => {
            clearTimeout(deadline);
            window.renderedAt ||= performance.timeOrigin + now;
            resolveFrame();
          });
        });
        return { frame: window.renderedAt, stalls: window.stalls, width: v.videoWidth };
      });
      if (!Number.isFinite(click) || metrics.frame < click || !metrics.width) throw new Error("Invalid frame clock");
      row.firstFrameMs = Math.round(metrics.frame - click);
      row.playback = metrics.width > 0;
      phase = "post-frame";
      row.startupWaitsAfterFrame = metrics.stalls;
      row.selected = await page.evaluate(() => {
        const source = getSelectedEpisodeSource(state.activeEpisode.episode);
        const identity = [source?.id, source?.provider, source?.label].join(" ").toLowerCase();
        return ["animeav1", "animeyt", "animeneon", "tioanime", "jkanime"].find(name => identity.includes(name)) || "unattributed";
      });
      row.validationMs = await page.evaluate(() => window.validation);
      phase = "observation";
      if (observeSeconds > 10) {
        await page.evaluate(() => {
          const v = document.querySelector("#animePlayerFrame")?.contentDocument?.querySelector("video");
          v?.addEventListener("timeupdate", () => {
            if (v.currentTime > 0) window.lastObservedPosition = v.currentTime;
          });
        });
      }
      const observation = await video.evaluate((v, seconds) => new Promise(resolveObservation => {
        const start = performance.now(), position = v.currentTime, before = window.stalls;
        let ticket;
        const finish = advanced => {
          clearTimeout(timer);
          v.cancelVideoFrameCallback(ticket);
          resolveObservation({ ms: Math.round(performance.now() - start), advanced, waits: window.stalls - before });
        };
        const timer = setTimeout(() => finish(false), seconds * 1000 + 4000);
        const next = (_, f) => {
          if (f.mediaTime - position >= seconds) finish(true);
          else ticket = v.requestVideoFrameCallback(next);
        };
        ticket = v.requestVideoFrameCallback(next);
      }), observeSeconds);
      row.observation = observation;
      if (!observation.advanced) throw new Error("Observation did not advance");
      phase = "seek";
      for (const key of ["ArrowRight", "ArrowLeft"]) {
        const landed = await video.evaluate(async (v, key) => {
          const target = Math.max(0, v.currentTime + (key === "ArrowRight" ? 10 : -10));
          return new Promise(resolveSeek => {
            let callback;
            const timeout = setTimeout(() => { v.cancelVideoFrameCallback(callback); resolveSeek(false); }, 10000);
            const next = (_, f) => {
              if (!v.seeking && Math.abs(f.mediaTime - target) < 1.5) { clearTimeout(timeout); resolveSeek(true); }
              else callback = v.requestVideoFrameCallback(next);
            };
            window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
            callback = v.requestVideoFrameCallback(next);
          });
        }, key);
        row.seeks.push(landed);
        if (!landed) throw new Error("Seek did not present a frame");
      }
      await video.evaluate(v => v.pause());
    } catch (e) {
      row.failure = phase + "/" + e.name;
      const message = String(e.message);
      if (message.includes("No presented frame")) row.failureDetail = "frame-deadline";
      else if (message.includes("Invalid frame clock")) row.failureDetail = "invalid-frame-measurement";
      else if (/detached|context was destroyed/i.test(message)) row.failureDetail = "player-context-replaced";
      row.playerAtFailure = await page.evaluate(() => ({
        frames: document.querySelectorAll("#animePlayerFrame").length,
        canRetry: Boolean(document.querySelector("#videoFrame [data-retry-episode]")),
        backendState: window.zenkaiLastReadiness?.state || null
      })).catch(() => null);
      if (observeSeconds > 10 && ["observation", "seek"].includes(phase) && row.failureDetail === "player-context-replaced") {
        const began = Date.now();
        const prior = await page.evaluate(() => window.lastObservedPosition ?? null).catch(() => null);
        row.recovery = { prior, advanced: false };
        try {
          const replacement = page.frameLocator("#animePlayerFrame").locator("video").first();
          const result = await replacement.evaluate(v => new Promise(resolve => {
            let first = null;
            const timer = setTimeout(() => resolve({ first, advanced: false }), 18000);
            const next = (_, frame) => {
              first ??= frame.mediaTime;
              if (frame.mediaTime - first < 5) return v.requestVideoFrameCallback(next);
              clearTimeout(timer);
              resolve({ first, last: frame.mediaTime, advanced: true });
            };
            v.requestVideoFrameCallback(next);
          }), undefined, { timeout: 25000 });
          Object.assign(row.recovery, result);
          row.recovery.provider = await page.evaluate(names => {
            const src = getSelectedEpisodeSource(state.activeEpisode.episode);
            const id = [src?.id, src?.provider, src?.label].join(" ").toLowerCase();
            return names.find(name => id.includes(name)) || "unattributed";
          }, providers);
        } catch { row.recovery.incomplete = true; }
        row.recovery.elapsedMs = Date.now() - began;
      }
    }
    finally {
      row.resources = [];
      row.playerPaths = page.frames().filter(f => f !== page.mainFrame() && f.url().startsWith(origin + "/")).map(f => new URL(f.url()).pathname);
      try {
        row.browserReadiness = await page.evaluate(() => window.zenkaiLastReadiness || null);
        row.coolingProviders = await page.evaluate(names =>
          typeof playbackProviderIsCoolingDown === "function" ? names.filter(name => playbackProviderIsCoolingDown(name)) : null, providers);
        row.workerResources = [];
        for (const worker of ctx.serviceWorkers()) {
          if (new URL(worker.url()).origin !== origin) continue;
          for (const { url, ...entry } of await worker.evaluate(readResourceTimings)) {
            row.workerResources.push({ ...entry, id: idFor(url) });
          }
        }
        for (const frame of page.frames()) {
          const isPlayer = new URL(frame.url()).pathname.startsWith("/player/");
          if (!isPlayer && frame !== page.mainFrame()) continue;
          const entries = await frame.evaluate(readResourceTimings);
          for (const { url, ...entry } of entries) row.resources.push({ ...entry, id: idFor(url), player: isPlayer });
          if (isPlayer) {
            row.pipeline = await frame.evaluate(() => window.playbackTrace || null);
            if (row.pipeline?.fragment) {
              const { url, ...stats } = row.pipeline.fragment;
              row.pipeline.fragment = { ...stats, id: url ? idFor(new URL(url, origin).href) : null };
            }
          }
        }
      } catch { row.traceIncomplete = true; }
      if (slowPrimary && !cachedDelay) await ctx.unrouteAll({ behavior: "wait" });
      await ctx.close();
    }
    row.click = click;
    fs.appendFileSync(file, JSON.stringify(row) + "\n");
    console.log(index + 1, slug, ep, row.firstFrameMs ?? row.failure, row.seeks.join("/"));
  }
} finally { await browser.close(); }
