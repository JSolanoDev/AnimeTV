// Run sequentially with a local Playwright installation and Chrome.
import fs from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href : "playwright");
const mandatory = [["kyouran-reijou-nia-liston", 2], ["fx-senshi-kurumi-chan", 9], ["tetsuryou-meet-with-tetsudou-musume", 7]];
const additional = ["dragon-ball-super-beerus", "hotel-inhumans-2nd-season", "kanata-kara", "tank-chair", "tempal-item-no-chikara", "ao-ashi-season-2", "ao-no-hako-season-2", "kyoufu-collector", "ranma-2024-3rd-season", "ojisan-wa-kawaii-mono-ga-osuki"];
const cases = [];
for (let round = 0; round < 20; round++) {
  cases.push(...mandatory);
  if (round < additional.length) cases.push([additional[round], 1]);
}
const file = process.argv[2];
if (!file) throw new Error("Supply a JSONL results file for this release");
const completed = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const [index, [slug, ep]] of cases.entries()) {
    if (completed.some(r => r.index === index && r.slug === slug && r.ep === ep)) continue;
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const row = { index, slug, ep, utc: new Date().toISOString(), readiness: [], providers: [], media: [], errors: 0, seeks: [], playback: false };
    if (process.env.BENCH_DIST) {
      // Replace the changed client scripts in this context. All upstream calls, response
      // statuses, media bytes, CSP and player scripts come from the live site.
      const cdp = await ctx.newCDPSession(page);
      const files = new Map(["/client.js", "/js/utils.js"].map(path => [path, fs.readFileSync(resolve(process.env.BENCH_DIST, "." + path)).toString("base64")]));
      row.candidateFiles = [];
      await cdp.send("Fetch.enable", { patterns: [...files.keys()].map(path => ({ urlPattern: "https://zenkaitv.com" + path + "*", requestStage: "Response" })) });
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
    await page.addInitScript(() => {
      if (window === top && location.origin === "https://zenkaitv.com") localStorage.setItem("zenkaitv-watch-language-v1", "sub");
      if (window === top) {
        document.addEventListener("click", event => {
          if (event.target.closest?.("[data-episode-index]")) window.playbackClick = performance.timeOrigin + performance.now();
        }, true);
      } else {
        const observed = new WeakSet();
        const observeVideo = v => {
          if (!(v instanceof HTMLVideoElement) || observed.has(v)) return;
          observed.add(v);
          v.requestVideoFrameCallback((now, frame) => {
            if (frame.presentedFrames && !window.renderedAt) window.renderedAt = performance.timeOrigin + now;
          });
        };
        document.addEventListener("loadeddata", event => observeVideo(event.target), true);
        new MutationObserver(() => document.querySelectorAll("video").forEach(observeVideo))
          .observe(document, { childList: true, subtree: true });
        window.stalls = 0;
        document.addEventListener("waiting", e => { if (window.renderedAt && !e.target.seeking) window.stalls++; }, true);
      }
    });
    page.on("pageerror", () => row.errors++);
    page.on("response", res => {
      const req = res.request(), url = new URL(res.url());
      if (url.origin !== "https://zenkaitv.com") return;
      const path = url.pathname, t = req.timing(), h = res.headers();
      const measurement = { path, status: res.status(), start: t.startTime, headersMs: Math.round(t.responseStart), dnsMs: t.domainLookupEnd < 0 ? null : t.domainLookupEnd - t.domainLookupStart, connectMs: t.connectEnd < 0 ? null : t.connectEnd - t.connectStart };
      if (path === "/api/health") {
        const health = { ...measurement, starting: h["x-zenkai-backend-state"] === "starting" };
        row.readiness.push(health);
        if (res.ok()) void res.json().then(body => { health.uptimeSeconds = body.uptimeSeconds; }).catch(() => {});
      }
      if (/^\/api\/[^/]+\/sources$/.test(path)) {
        const signature = url.href;
        row.providers.push({ ...measurement, repeat: seen.has(signature), refresh: url.searchParams.has("refresh") });
        seen.add(signature);
      }
      if (path === "/api/source" && row.media.length < 24) row.media.push({ ...measurement, type: h["content-type"]?.split(";")[0], redirect: !!req.redirectedFrom() });
    });
    try {
      await page.goto("https://zenkaitv.com/anime/" + slug, { waitUntil: "domcontentloaded", timeout: 30000 });
      const tab = page.locator('#episodeList [data-detail-tab="episodes"]');
      await tab.waitFor({ timeout: 22000 });
      if (await tab.getAttribute("aria-selected") !== "true") await tab.click();
      const entry = page.locator('#episodeList [data-season-index="0"][data-episode-index="' + (ep - 1) + '"]').first();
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
      row.startupWaitsAfterFrame = metrics.stalls;
      row.selected = await page.evaluate(() => {
        const source = getSelectedEpisodeSource(state.activeEpisode.episode);
        const identity = [source?.id, source?.provider, source?.label].join(" ").toLowerCase();
        return ["animeav1", "animeyt", "animeneon", "tioanime", "jkanime"].find(name => identity.includes(name)) || "unattributed";
      });
      row.validationMs = await page.evaluate(() => window.validation);
      const observation = await video.evaluate(v => new Promise(resolveObservation => {
        const start = performance.now(), position = v.currentTime, before = window.stalls;
        let ticket;
        const finish = advanced => {
          clearTimeout(timer);
          v.cancelVideoFrameCallback(ticket);
          resolveObservation({ ms: Math.round(performance.now() - start), advanced, waits: window.stalls - before });
        };
        const timer = setTimeout(() => finish(false), 6000);
        const next = (_, f) => {
          if (f.mediaTime - position >= 2) finish(true);
          else ticket = v.requestVideoFrameCallback(next);
        };
        ticket = v.requestVideoFrameCallback(next);
      }));
      row.observation = observation;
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
        if (!landed) break;
      }
      await video.evaluate(v => v.pause());
    } catch (e) { row.failure = phase + "/" + e.name; }
    finally { await ctx.close(); }
    row.click = click;
    fs.appendFileSync(file, JSON.stringify(row) + "\n");
    console.log(index + 1, slug, ep, row.firstFrameMs ?? row.failure, row.seeks.join("/"));
  }
} finally { await browser.close(); }
