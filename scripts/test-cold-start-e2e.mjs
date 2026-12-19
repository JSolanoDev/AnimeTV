import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ContainerBackend } from "../ops/cloudflare/container-runtime.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE
    ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href
    : "playwright"
);

const distDir = resolve("dist");
let fixtureVideo;

let containerState = null;
let backend = null;

function resetColdContainer({ markedResponses, failFirstLaunch = false, failLaunches = failFirstLaunch ? 1 : 0 }) {
  containerState = {
    running: false,
    bootAt: Infinity,
    failLaunches,
    starts: 0,
    healthProbes: 0,
    providerCalls: [],
    health503s: 0
  };
  const fakeContainer = {
    get running() { return containerState.running; },
    start() {
      containerState.starts++;
      if (containerState.starts <= containerState.failLaunches) {
        throw new Error("Simulated container launch transient failure");
      }
      containerState.running = true;
    },
    async setInactivityTimeout() {},
    getTcpPort() {
      return {
        async fetch(request) {
          const url = new URL(typeof request === "string" ? request : request.url);
          if (url.pathname === "/api/health") {
            containerState.healthProbes++;
            if (containerState.health503s < markedResponses) {
              return new Response(null, { status: 503 });
            }
            containerState.bootAt = Math.min(Date.now(), containerState.bootAt);
            return Response.json({ ok: true, app: "ZenkaiTV", api: "ready" });
          }
          if (url.pathname === "/api/animeav1/sources") {
            containerState.providerCalls.push(Date.now());
            return Response.json({ ok: true, sources: [{ id: "animeav1-1", type: "direct", videoUrl: "/api/source?fixture=1" }] });
          }
          if (url.pathname === "/api/source" && url.searchParams.get("fixture") === "1") {
            const range = request.headers.get("range")?.match(/^bytes=(\d+)-(\d*)$/);
            const start = Number(range?.[1] || 0);
            const end = Math.min(Number(range?.[2] || fixtureVideo.length - 1), fixtureVideo.length - 1);
            if (start > end) return new Response(null, { status: 416 });
            const headers = { "Content-Type": "video/webm", "Content-Length": String(end - start + 1), "Accept-Ranges": "bytes" };
            if (range) headers["Content-Range"] = `bytes ${start}-${end}/${fixtureVideo.length}`;
            return new Response(fixtureVideo.subarray(start, end + 1), { status: range ? 206 : 200, headers });
          }
          if (["/api/anilist/media", "/api/skip-times"].includes(url.pathname)) return Response.json({ ok: true });
          return new Response(null, { status: 404 });
        }
      };
    }
  };
  // Advance the fixture on emitted startup responses. The real browser honors
  // Retry-After and the production controller probes the simulated container.
  backend = new ContainerBackend(fakeContainer, {}, { readinessTimeoutMs: 80, probeDelayMs: 15 });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname.startsWith("/api/")) {
    try {
      const response = await backend.fetch(new Request(url.href, { method: req.method, headers: req.headers }));
      if (url.pathname === "/api/health" && response.status === 503 && response.headers.get("x-zenkai-backend-state") === "starting") {
        containerState.health503s++;
      }
      const headers = Object.fromEntries(response.headers.entries());
      res.writeHead(response.status, headers);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: error.message }));
    }
    return;
  }
  if (url.pathname === "/cold-fixture") {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end('<!doctype html><script src="/js/constants.js"></script><script src="/js/utils.js"></script><body></body>');
  }
  if (["/js/constants.js", "/js/utils.js"].includes(url.pathname)) {
    res.writeHead(200, { "Content-Type": "application/javascript" });
    return res.end(readFileSync(resolve(distDir, "." + url.pathname)));
  }
  res.writeHead(404);
  res.end();
});

await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: "chrome" });

try {
  // Encode a small neutral clip locally. Each cold context must download and
  // present a frame after its source lookup succeeds.
  const setup = await browser.newPage();
  fixtureVideo = Buffer.from(await setup.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    document.body.append(canvas);
    const ctx = canvas.getContext("2d");
    const stream = canvas.captureStream(0);
    const [track] = stream.getVideoTracks();
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
    const chunks = [];
    recorder.ondataavailable = e => chunks.push(e.data);
    const done = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start(100);
    let i = 0;
    const deadline = performance.now() + 5000;
    while (!chunks.some(chunk => chunk.size > 150) && performance.now() < deadline) {
      ctx.fillStyle = i % 2 ? "navy" : "gray";
      ctx.fillRect(0, 0, 64, 64);
      track.requestFrame();
      i++;
      await new Promise(requestAnimationFrame);
    }
    recorder.stop();
    await done;
    stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  }));
  assert.equal(fixtureVideo.subarray(0, 4).toString("hex"), "1a45dfa3", "recorder produced a WebM container");
  await setup.close();
  const scenarios = [
    // 8 cold starts with 1 marked 503 starting response (Retry-After: 1)
    ...Array.from({ length: 8 }, () => ({ markedResponses: 1 })),
    // 8 cold starts with 2 marked 503 starting responses (Retry-After: 10 then 1)
    ...Array.from({ length: 8 }, () => ({ markedResponses: 2, failFirstLaunch: true })),
    // 8 cold starts with 3 marked 503 starting responses (Retry-After: 1 repeated)
    ...Array.from({ length: 8 }, () => ({ markedResponses: 3 }))
  ];

  const durations = [];
  for (let i = 0; i < scenarios.length; i++) {
    const scenario = scenarios[i];
    resetColdContainer(scenario);
    assert.equal(containerState.running, false, "Container must be cold before attempt");
    assert.equal(backend.ready, false, "Backend must not be ready before attempt");

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const started = performance.now();
    await page.goto(`${origin}/cold-fixture`, { waitUntil: "domcontentloaded" });

    // Fire 5 concurrent reads while the container is cold.
    const results = await page.evaluate(async () => {
      const urls = [
        "/api/animeav1/sources?episode=1",
        "/api/animeav1/sources?episode=2",
        "/api/anilist/media?id=1",
        "/api/skip-times?id=1",
        "/api/animeav1/sources?episode=3"
      ];
      const responses = await Promise.all(urls.map(u => fetchWithTimeout(u)));
      const payload = await responses[0].json();
      const video = document.createElement("video");
      video.muted = true;
      document.body.append(video);
      const frame = new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error("No decoded fixture frame")), 5000);
        video.requestVideoFrameCallback((_, info) => {
          clearTimeout(deadline);
          if (info.presentedFrames > 0 && info.width > 0) resolve();
          else reject(new Error("Empty fixture frame"));
        });
      });
      video.src = payload.sources[0].videoUrl;
      await Promise.all([video.play(), frame]);
      video.pause();
      return responses.map(r => r.status);
    });

    const elapsedMs = Math.round(performance.now() - started);
    durations.push(elapsedMs);
    assert.deepEqual(results, [200, 200, 200, 200, 200], `Attempt ${i} failed: ${results}`);
    assert.equal(containerState.health503s, scenario.markedResponses);
    assert.equal(containerState.providerCalls.length, 3, `Attempt ${i} concurrent provider calls should not duplicate or be cooled down`);
    assert.ok(containerState.providerCalls.every(t => t >= containerState.bootAt));
    await ctx.close();
  }

  durations.sort((a, b) => a - b);
  console.log("DONE", {
    coldStartsTested: scenarios.length,
    passed: durations.length,
    minMs: durations[0],
    medianMs: durations[Math.floor(durations.length / 2)],
    maxMs: durations[durations.length - 1]
  });

  // Reproduce the exact 4-consecutive-503 (Retry-After: 10) staging sequence:
  // 1) Recovery on the 5th check (~40s) followed by decoded WebM frame presentation.
  // 2) Clean terminal failure when 503s exceed the 50s shared startup window.
  for (const [label, markedResponses, failLaunches, shouldRecover] of [
    ["four-503-recover-on-5th", 4, 4, true],
    ["exhausted-50s-window", 20, Infinity, false]
  ]) {
    resetColdContainer({ markedResponses, failLaunches });
    assert.equal(containerState.running, false);
    assert.equal(backend.ready, false);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${origin}/cold-fixture`, { waitUntil: "domcontentloaded" });
    const outcome = await page.evaluate(async (expectOk) => {
      const urls = ["/api/animeav1/sources?episode=1", "/api/animeav1/sources?episode=2", "/api/anilist/media?id=1"];
      if (!expectOk) {
        try {
          await Promise.all(urls.map(u => fetchWithTimeout(u)));
          return { ok: true };
        } catch (err) {
          return { ok: false, message: err.message };
        }
      }
      const responses = await Promise.all(urls.map(u => fetchWithTimeout(u)));
      const payload = await responses[0].json();
      const video = document.createElement("video");
      video.muted = true;
      document.body.append(video);
      const frame = new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error("No decoded fixture frame")), 5000);
        video.requestVideoFrameCallback((_, info) => {
          clearTimeout(deadline);
          if (info.presentedFrames > 0 && info.width > 0) resolve();
          else reject(new Error("Empty fixture frame"));
        });
      });
      video.src = payload.sources[0].videoUrl;
      await Promise.all([video.play(), frame]);
      video.pause();
      return { ok: true, statuses: responses.map(r => r.status) };
    }, shouldRecover);
    if (shouldRecover) {
      assert.deepEqual(outcome, { ok: true, statuses: [200, 200, 200] }, label);
      assert.equal(containerState.health503s, 4, label);
      assert.equal(containerState.providerCalls.length, 2, label);
    } else {
      assert.equal(outcome.ok, false, label);
      assert.match(outcome.message, /Backend temporarily unavailable/, label);
      assert.equal(containerState.health503s, 5, label);
      assert.equal(containerState.providerCalls.length, 0, label);
    }
    console.log("READINESS_REGRESSION", label, outcome);
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
