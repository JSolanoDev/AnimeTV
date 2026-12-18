// Chrome checks of the built player (dist/) with MSE: scope and ?mse=0, subtitles,
// skip segments, repeated seeks without duplicate transfers, provider switches
// without stale sessions, cancellation, and bounded buffering. Generated neutral
// fixtures only. Needs `npm run build`, FFmpeg (FFMPEG_PATH) and Playwright Chrome.
// Run: node scripts/test-mse-player-browser.mjs [--android]
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, extname, sep } from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const android = process.argv.includes("--android");
const root = resolve(android ? "android/app/src/main/assets" : "dist");
const dir = mkdtempSync(join(tmpdir(), "zenkai-mse-player-"));
execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y",
  "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=240", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=240",
  "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "2500k", "-g", "96", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "episode.mp4"], { cwd: dir });
const data = readFileSync(join(dir, "episode.mp4"));
const vtt = "WEBVTT\n\n00:00:55.000 --> 00:01:20.000\nZTV-CUE-ONE\n";
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };

let ledger = [];
let open = 0, maxOpen = 0;
// Relay fault: reads starting at or past `from` get a 502 while `left` > 0,
// like a relay whose upstream briefly fails mid-stream.
let fault = null;
const sockets = new Set();
function serveRange(req, res, name) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "bytes=0-");
  const from = +m[1];
  const to = Math.min(data.length - 1, m[2] ? +m[2] : from + (from ? 4 : 1) * 1024 * 1024 - 1);
  const row = { name, from, to, sent: 0, done: false, closed: false, at: Date.now() };
  row.overlapped = ledger.filter(r => !r.closed).map(r => ({ from: r.from, sentAfter: r.sent, row: r }));
  ledger.push(row);
  open++; maxOpen = Math.max(maxOpen, open);
  res.on("close", () => { open--; row.closed = true; row.closedAt = Date.now(); });
  res.writeHead(206, { "content-type": "video/mp4", "content-length": to - from + 1, "accept-ranges": "bytes",
    "content-range": `bytes ${from}-${to}/${data.length}`, etag: '"episode"', "cache-control": "no-store", "access-control-allow-origin": "*" });
  (async () => {
    for (let at = from; at <= to && !res.destroyed;) {
      const n = Math.min(65536, to - at + 1);
      await wait(8); // about 8 MB/s
      if (res.destroyed) break;
      if (!res.write(data.subarray(at, at + n))) await once(res, "drain").catch(() => {});
      at += n; row.sent += n;
    }
    row.done = row.sent === to - from + 1;
    res.end();
  })();
}
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/api/source") {
      const inner = new URL(url.searchParams.get("url"));
      const from = +(/^bytes=(\d+)-/.exec(req.headers.range || "")?.[1] || 0);
      if (fault && fault.left > 0 && from >= fault.from) {
        fault.left--; fault.hits.push({ from, at: Date.now() });
        res.writeHead(502, { "content-type": "application/json", "cache-control": "no-store" });
        return res.end('{"error":"upstream unavailable"}');
      }
      return serveRange(req, res, inner.pathname.slice(1));
    }
    if (url.pathname.startsWith("/media/")) return serveRange(req, res, "cross" + url.pathname);
    if (url.pathname === "/subs.vtt") { res.writeHead(200, { "content-type": "text/vtt" }); return res.end(vtt); }
    if (url.pathname === "/host.html") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><iframe id=f allow=autoplay style='width:640px;height:360px'></iframe>"
      + "<script>window.msgs=[];addEventListener('message',e=>{try{msgs.push(JSON.parse(e.data))}catch{}})</script>"); }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }); return res.end("{}"); }
    const path = resolve(root, "." + url.pathname);
    if (!path.startsWith(root + sep)) throw Error("path");
    res.writeHead(200, { "content-type": mime[extname(path)] || "application/octet-stream" });
    res.end(readFileSync(path));
  } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
});
server.on("connection", s => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
const relay = name => "/api/source?url=" + encodeURIComponent(`https://media.fixture.invalid/${name}`);
const playerUrl = (src, start, extra = {}) => origin + "/player/player.html?" + new URLSearchParams({ src, start: String(start), type: "file", ...extra });

const browser = await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
const results = [];
async function check(name, fn) {
  if (process.env.MSE_ONLY && !name.includes(process.env.MSE_ONLY)) return;
  ledger = []; maxOpen = 0; fault = null;
  const ctx = await browser.newContext({ serviceWorkers: "block", ...(android ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } : {}) });
  await ctx.addInitScript(() => {
    window.firstRaw = null;
    document.addEventListener("loadstart", e => {
      const v = e.target;
      if (!(v instanceof HTMLVideoElement) || v.__watched) return;
      v.__watched = true;
      v.requestVideoFrameCallback((_, f) => { window.firstRaw ??= f.mediaTime; });
    }, true);
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try { await fn(page, ctx); assert.deepEqual(errors, []); results.push([name, "PASS"]); }
  catch (error) { results.push([name, "FAIL " + error.message.split("\n")[0].slice(0, 200)]); process.exitCode = 1; }
  finally { await ctx.close(); }
}
const ready = (frame, target) => frame.waitForFunction(t => {
  const v = document.querySelector("video");
  return v && !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - t) < 3 && window.firstRaw !== null;
}, target, { timeout: 20000 });
const state = frame => frame.evaluate(() => {
  const v = document.querySelector("video");
  return { mse: v?.dataset.mse || "off", blob: String(v?.src || "").startsWith("blob:"), raw: window.firstRaw, time: v?.currentTime };
});
// Seek and resolve with the first frame presented after the seek completes.
const seekTo = (frame, t) => frame.evaluate(t => new Promise((done, fail) => {
  const v = document.querySelector("video");
  const timer = setTimeout(() => fail(Error("no frame after seek to " + t)), 15000);
  v.addEventListener("seeked", () => v.requestVideoFrameCallback((_, f) => { clearTimeout(timer); done(f.mediaTime); }), { once: true });
  v.currentTime = t;
  v.play().catch(() => {});
}), t);
const overlapBytes = rows => {
  let overlap = 0;
  const done = rows.filter(r => r.from >= 1048576 && r.sent > 0).map(r => [r.from, r.from + r.sent]);
  for (let i = 0; i < done.length; i++) for (let j = 0; j < i; j++) {
    const s = Math.max(done[i][0], done[j][0]), e = Math.min(done[i][1], done[j][1]);
    if (e > s) overlap += e - s;
  }
  return overlap;
};

await check("scope: ordinary start at 0 stays native", async page => {
  await page.goto(playerUrl(relay("a.mp4"), 0));
  await ready(page, 0);
  const s = await state(page);
  assert.equal(s.mse, "off"); assert.equal(s.blob, false);
});
await check("scope: resumed same-origin MP4 uses MSE", async page => {
  await page.goto(playerUrl(relay("a.mp4"), 61.3));
  await ready(page, 61.3);
  const s = await state(page);
  assert.equal(s.mse, "active"); assert.equal(s.blob, true);
  assert.ok(Math.abs(s.raw - 61.3) < 0.5, "raw " + s.raw);
});
await check("scope: ?mse=0 resumes natively", async page => {
  await page.goto(playerUrl(relay("a.mp4"), 61.3, { mse: "0" }));
  await ready(page, 61.3);
  const s = await state(page);
  assert.equal(s.mse, "off"); assert.equal(s.blob, false);
});
await check("scope: cross-origin resume stays native", async page => {
  await page.goto(playerUrl(`http://localhost:${port}/media/a.mp4`, 61.3));
  await ready(page, 61.3);
  const s = await state(page);
  assert.equal(s.mse, "off"); assert.equal(s.blob, false);
});
await check("scope: non-MP4 upstream stays native", async page => {
  await page.goto(playerUrl(relay("a.webm"), 61.3));
  await page.waitForFunction(() => document.querySelector("video")?.src, null, { timeout: 15000 });
  await wait(1500);
  const s = await state(page);
  assert.equal(s.mse, "off"); assert.equal(s.blob, false);
});
await check("subtitles render on an MSE resume", async page => {
  await page.goto(playerUrl(relay("a.mp4"), 61.3, { subtitle: "/subs.vtt" }));
  await ready(page, 61.3);
  assert.equal((await state(page)).mse, "active");
  await page.evaluate(() => document.querySelector("video").play().catch(() => {}));
  await page.waitForFunction(() => /ZTV-CUE-ONE/.test(document.querySelector(".art-subtitle")?.textContent || ""), null, { timeout: 10000 });
});
await check("skip segment button seeks past the intro under MSE", async page => {
  await page.goto(playerUrl(relay("a.mp4"), 61.3, { intro: "61,140" }));
  await ready(page, 61.3);
  assert.equal((await state(page)).mse, "active");
  await page.evaluate(() => document.querySelector("video").play().catch(() => {}));
  const button = page.locator(".ztv-skip-btn");
  await button.waitFor({ state: "visible", timeout: 10000 });
  const frame = page.evaluate(() => new Promise(done => {
    const v = document.querySelector("video");
    v.addEventListener("seeked", () => v.requestVideoFrameCallback((_, f) => done(f.mediaTime)), { once: true });
  }));
  await button.click();
  const first = await frame;
  assert.ok(first >= 139.5 && first < 141, "first frame after skip " + first);
});
const seekRuns = {};
for (const mode of ["native", "mse"]) await check(`repeated seeks (${mode}): exact frames, no parallel transfers`, async page => {
  await page.goto(playerUrl(relay("a.mp4"), 30, mode === "native" ? { mse: "0" } : {}));
  await ready(page, 30);
  assert.equal((await state(page)).mse, mode === "native" ? "off" : "active");
  const targets = [120.4, 35.2, 200.7, 121.0, 90.3, 31.0, 215.5, 150.2, 60.6, 201.9];
  for (const t of targets) {
    const first = await seekTo(page, t);
    assert.ok(Math.abs(first - t) < 0.5, `first frame ${first} for ${t}`);
  }
  // Seeks issued back to back, without waiting for frames, must cancel cleanly.
  await page.evaluate(async () => {
    const v = document.querySelector("video");
    for (const t of [180, 20, 100, 230, 45]) { v.currentTime = t; await new Promise(r => setTimeout(r, 60)); }
  });
  const last = await seekTo(page, 110.5);
  assert.ok(Math.abs(last - 110.5) < 0.5, "after burst " + last);
  // Compare at rest: pause and wait until neither loader is still reading ahead.
  await page.evaluate(() => document.querySelector("video").pause());
  for (let quiet = 0, seen = -1; quiet < 3;) {
    await wait(1000);
    const now = ledger.reduce((n, r) => n + r.sent, 0);
    quiet = now === seen && open === 0 ? quiet + 1 : 0;
    seen = now;
  }
  const media = ledger.filter(r => r.from >= 1048576);
  // A read cancelled by a seek can still be closing when the next one starts.
  // Count overlaps where the older read kept transferring after the new one began.
  const parallel = media.flatMap(r => r.overlapped.filter(o => o.row.from >= 1048576 && o.row.sent > o.sentAfter + 65536 * 2)
    .map(o => ({ newer: r.from, older: o.from, extra: o.row.sent - o.sentAfter })));
  console.log("overlaps", mode, JSON.stringify({ maxOpen, parallel: parallel.length }));
  if (mode === "mse") assert.deepEqual(parallel, [], "media reads transferring in parallel");
  const overlap = overlapBytes(media);
  seekRuns[mode] = { overlap, sent: media.reduce((n, r) => n + r.sent, 0) };
  console.log("seeks", mode, JSON.stringify({ reads: media.length, sent: media.reduce((n, r) => n + r.sent, 0), aborted: media.filter(r => !r.done).length, overlap, maxOpen }));
  if (process.env.MSE_TRACE) console.log("reads", JSON.stringify(media.map(r => [r.from, r.to, r.sent, r.done ? 1 : 0, r.at - media[0].at])));
  if (mode === "mse") {
    assert.equal(await page.evaluate(() => window.__zenkaiMse?.active), true);
    // Re-fetched bytes (after eviction, a cancelled read, or a keyframe restart)
    // must not exceed what native loading re-fetches for the same seek series.
    // Only bytes in flight when a seek cancels a read (at most one 64 KiB server
    // write each) may be sent twice; everything received is reused from memory.
    const cancelled = media.filter(r => !r.done).length;
    assert.ok(overlap <= cancelled * 65536, `re-fetched ${overlap} B over ${cancelled} cancelled reads (native ${seekRuns.native.overlap} B)`);
    assert.ok(overlap <= seekRuns.native.overlap, `re-fetched ${overlap} B vs native ${seekRuns.native.overlap} B`);
    assert.ok(seekRuns.mse.sent <= seekRuns.native.sent, `transferred ${seekRuns.mse.sent} B vs native ${seekRuns.native.sent} B`);
  }
});
await check("provider switch: old session cancelled, no stale reads", async page => {
  await page.goto(origin + "/host.html");
  const frameEl = page.locator("#f");
  await frameEl.evaluate((f, src) => { f.src = src; }, playerUrl(relay("a.mp4"), 61.3));
  let frame = await (await frameEl.elementHandle()).contentFrame();
  await ready(frame, 61.3);
  assert.equal((await state(frame)).mse, "active");
  await frame.evaluate(() => document.querySelector("video").play().catch(() => {}));
  await wait(800);
  const switchedAt = Date.now();
  await frameEl.evaluate((f, src) => { f.src = src; }, playerUrl(relay("b.mp4"), 61.3));
  await wait(500);
  frame = await (await frameEl.elementHandle()).contentFrame();
  await ready(frame, 61.3);
  const s = await state(frame);
  assert.equal(s.mse, "active");
  assert.ok(Math.abs(s.raw - 61.3) < 0.5, "raw " + s.raw);
  await wait(2000);
  const old = ledger.filter(r => r.name === "a.mp4");
  assert.equal(old.filter(r => r.at > switchedAt + 50).length, 0, "reads for the old source after the switch");
  assert.ok(old.every(r => r.closed && r.closedAt - switchedAt < 1500), "old reads still open after the switch");
  assert.ok(maxOpen <= 2, "concurrent reads " + maxOpen);
});
// Relay failure mid-stream on the only source. Start at 0 (native), play fast,
// and fail reads past 6 MiB. Records presented frames and the media error
// (window capture runs before any listener on the video).
async function relayFault(page, left, start = 0, from = 6 * 1024 * 1024) {
  await page.goto(origin + "/host.html");
  const frameEl = page.locator("#f");
  await frameEl.evaluate((f, src) => { f.src = src; }, playerUrl(relay("a.mp4"), start));
  const frame = await (await frameEl.elementHandle()).contentFrame();
  await ready(frame, start);
  fault = { from, left, hits: [] };
  await frame.evaluate(() => {
    const v = document.querySelector("video");
    window.log = { frames: [], errors: [] };
    addEventListener("error", e => { if (e.target === v) log.errors.push([performance.now(), v.currentTime, v.error?.code]); }, true);
    const tick = (_, f) => { log.frames.push([performance.now(), f.mediaTime]); v.requestVideoFrameCallback(tick); };
    let armed = 0;
    const arm = () => { const id = ++armed; v.requestVideoFrameCallback((n, f) => { if (id === armed) tick(n, f); }); };
    v.addEventListener("loadstart", arm); arm();
    v.muted = true; v.playbackRate = 4; v.play().catch(() => {});
  });
  return frame;
}
const parentMessages = page => page.evaluate(() => window.msgs.map(m => [m.vcmd, typeof m.val === "string" ? m.val : m.val?.reason]));
await check("relay failure mid-stream: one reconnect at the position, no error to the page", async page => {
  const frame = await relayFault(page, 1);
  await frame.waitForFunction(() => window.log.errors.length > 0, null, { timeout: 30000 });
  const [errAt, errPos] = await frame.evaluate(() => window.log.errors[0]);
  // Playback must continue at least 15 s past the failure point.
  await frame.waitForFunction(p => (document.querySelector("video")?.currentTime || 0) > p + 15, errPos, { timeout: 30000 });
  const frames = await frame.evaluate(() => window.log.frames);
  const after = frames.filter(([t]) => t > errAt);
  if (process.env.MSE_TRACE) console.log("trace", JSON.stringify({ errors: await frame.evaluate(() => window.log.errors),
    after: after.slice(0, 8), msgs: await parentMessages(page), hits: fault.hits, reads: ledger.map(r => [r.from, r.sent, r.at]) }));
  assert.ok(after.length > 0, "no frame after the failure");
  assert.ok(Math.abs(after[0][1] - errPos) < 0.5, `first frame after reconnect ${after[0][1]} vs failure at ${errPos}`);
  const msgs = await parentMessages(page);
  assert.deepEqual(msgs.filter(([c]) => c === "error"), [], "error reported to the page");
  assert.equal(msgs.filter(([c, r]) => c === "recover" && r === "relay-reconnect").length, 1, "reconnects " + JSON.stringify(msgs.filter(([c]) => c === "recover")));
  assert.equal(fault.hits.length, 1);
  console.log("reconnect", JSON.stringify({ failedAt: +errPos.toFixed(3), firstAfter: after[0][1], gapMs: Math.round(after[0][0] - errAt) }));
});
await check("relay failure that persists: reported to the page after one reconnect", async page => {
  const frame = await relayFault(page, Infinity);
  await page.waitForFunction(() => window.msgs.some(m => m.vcmd === "error"), null, { timeout: 40000 });
  const msgs = await parentMessages(page);
  assert.equal(msgs.filter(([c, r]) => c === "recover" && r === "relay-reconnect").length, 1, "reconnects");
  assert.equal((await frame.evaluate(() => window.log.errors.length)) >= 1, true);
  console.log("persistent", JSON.stringify({ hits: fault.hits.length, error: msgs.find(([c]) => c === "error") }));
});
await check("relay failure during an MSE resume: absorbed by the session's retry", async page => {
  const frame = await relayFault(page, 1, 61.3, 24 * 1024 * 1024);
  assert.equal((await state(frame)).mse, "active");
  await frame.waitForFunction(() => (document.querySelector("video")?.currentTime || 0) > 110, null, { timeout: 40000 });
  const msgs = await parentMessages(page);
  assert.equal(fault.hits.length, 1, "fault not exercised");
  assert.deepEqual(msgs.filter(([c]) => c === "error"), [], "error reported to the page");
  assert.equal(msgs.filter(([c, r]) => c === "recover" && r === "relay-reconnect").length, 0);
  assert.deepEqual(await frame.evaluate(() => window.log.errors), []);
});
await check("buffering stays bounded over a long run and the session closes", async page => {
  await page.goto(playerUrl(relay("a.mp4"), 2));
  await ready(page, 2);
  assert.equal((await state(page)).mse, "active");
  const spans = await page.evaluate(() => new Promise((done, fail) => {
    const v = document.querySelector("video");
    const out = [];
    v.muted = true; v.playbackRate = 8; v.play().catch(fail);
    const timer = setInterval(() => {
      let total = 0;
      for (let i = 0; i < v.buffered.length; i++) total += v.buffered.end(i) - v.buffered.start(i);
      out.push({ t: v.currentTime, total, start: v.buffered.length ? v.buffered.start(0) : 0 });
      if (v.ended || v.currentTime > 230) { clearInterval(timer); done(out); }
    }, 250);
    setTimeout(() => { clearInterval(timer); fail(Error("run did not finish")); }, 60000);
  }));
  const max = Math.max(...spans.map(s => s.total));
  const behind = Math.max(...spans.map(s => s.t - s.start));
  console.log("buffer", JSON.stringify({ samples: spans.length, maxBufferedSeconds: +max.toFixed(1), maxBehindSeconds: +behind.toFixed(1) }));
  // 30 s ahead + 60 s behind, evicted once 90 s behind, plus one 4 MiB group of pieces.
  assert.ok(max < 150, "buffered seconds " + max);
  assert.ok(behind < 120, "kept behind " + behind);
  await page.goto("about:blank");
  await wait(1000);
  assert.equal(open, 0, "reads left open after leaving the player");
});

await browser.close();
for (const s of sockets) s.destroy();
server.close();
rmSync(dir, { recursive: true, force: true });
for (const [name, outcome] of results) console.log(outcome.padEnd(6), name);
