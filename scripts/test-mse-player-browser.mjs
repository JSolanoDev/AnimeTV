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
// like a relay whose upstream briefly fails mid-stream. With `cooldownMs`, a
// hit also starts a cooldown like the relay's per-media failure cache: every
// request for that media then gets a 502 with Retry-After until it ends
// (counted in `cooled`). `retryAfter` (string, or null to omit) and `bodyHint`
// (any value, or undefined to omit) override the hints the relay would send.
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
      const name = inner.pathname.slice(1);
      const faulted = fault && (!fault.only || fault.only === name);
      const coolMs = faulted && fault.coolUntil ? fault.coolUntil - Date.now() : 0;
      if (coolMs > 0) {
        fault.cooled.push({ name, from, range: req.headers.range || "", at: Date.now() });
        const headers = { "content-type": "application/json", "cache-control": "no-store" };
        const retryAfter = "retryAfter" in fault ? fault.retryAfter : String(Math.ceil(coolMs / 1000));
        if (retryAfter !== null) headers["retry-after"] = retryAfter;
        const body = { ok: false, unavailable: true };
        const hint = "bodyHint" in fault ? fault.bodyHint : coolMs;
        if (hint !== undefined) body.retryAfterMs = hint;
        res.writeHead(502, headers);
        return res.end(JSON.stringify(body));
      }
      if (faulted && fault.left > 0 && from >= fault.from) {
        fault.left--; fault.hits.push({ from, at: Date.now() });
        if (fault.cooldownMs) fault.coolUntil = Date.now() + fault.cooldownMs;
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
async function relayFault(page, left, start = 0, from = 6 * 1024 * 1024, cooldownMs = 0, hints = {}) {
  await page.goto(origin + "/host.html");
  const frameEl = page.locator("#f");
  await frameEl.evaluate((f, src) => { f.src = src; }, playerUrl(relay("a.mp4"), start));
  const frame = await (await frameEl.elementHandle()).contentFrame();
  await ready(frame, start);
  fault = { from, left, hits: [], cooldownMs, coolUntil: 0, cooled: [], only: "a.mp4", ...hints };
  await frame.evaluate(() => {
    const v = document.querySelector("video");
    window.log = { frames: [], errors: [], loads: [] };
    addEventListener("error", e => { if (e.target === v) log.errors.push([performance.now(), v.currentTime, v.error?.code]); }, true);
    const tick = (_, f) => { log.frames.push([performance.now(), f.mediaTime]); v.requestVideoFrameCallback(tick); };
    let armed = 0;
    const arm = () => { const id = ++armed; v.requestVideoFrameCallback((n, f) => { if (id === armed) tick(n, f); }); };
    v.addEventListener("loadstart", () => { log.loads.push(performance.now()); arm(); }); arm();
    v.muted = true; v.volume = 0.37; v.playbackRate = 4; v.play().catch(() => {});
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
  // Frames from the reconnect's reload, not ones Chrome presents as the error fires.
  const { frames, loads } = await frame.evaluate(() => window.log);
  const reload = loads.find(t => t > errAt);
  assert.ok(reload, "no reload after the failure");
  const after = frames.filter(([t]) => t > reload);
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
await check("relay cooldown after a failure: waited out, then resumed at the position", async page => {
  const frame = await relayFault(page, 1, 0, 6 * 1024 * 1024, 4000);
  await frame.waitForFunction(() => window.log.errors.length > 0, null, { timeout: 30000 });
  const [errAt, errPos] = await frame.evaluate(() => window.log.errors[0]);
  await frame.waitForFunction(p => (document.querySelector("video")?.currentTime || 0) > p + 15, errPos, { timeout: 40000 });
  // Frames from the reconnect's reload, not ones Chrome presents as the error fires.
  const { frames, loads } = await frame.evaluate(() => window.log);
  const reload = loads.find(t => t > errAt);
  assert.ok(reload, "no reload after the failure");
  const after = frames.filter(([t]) => t > reload);
  const msgs = await parentMessages(page);
  if (process.env.MSE_TRACE) console.log("trace", JSON.stringify({ errors: await frame.evaluate(() => window.log.errors),
    after: after.slice(0, 8), msgs, hits: fault.hits, cooled: fault.cooled, reads: ledger.map(r => [r.from, r.sent, r.at]) }));
  assert.equal(fault.hits.length, 1, "fault not exercised");
  assert.ok(fault.cooled.length >= 1, "reconnect never met the cooldown");
  // Only the one-byte probe may meet the cooldown: no media read is spent in it.
  assert.ok(fault.cooled.every(r => r.range === "bytes=0-0"), "media read inside the cooldown " + JSON.stringify(fault.cooled));
  assert.ok(fault.cooled.length <= 2, "probes " + fault.cooled.length);
  assert.ok(after.length > 0, "no frame after the failure");
  assert.ok(Math.abs(after[0][1] - errPos) < 0.5, `first frame after reconnect ${after[0][1]} vs failure at ${errPos}`);
  assert.deepEqual(msgs.filter(([c]) => c === "error"), [], "error reported to the page");
  assert.equal(msgs.filter(([c, r]) => c === "recover" && r === "relay-reconnect").length, 1, "reconnects");
  assert.deepEqual((await frame.evaluate(() => window.log.errors)).length, 1, "further media errors");
  // The cooldown (4 s from the failed read) must have been waited out, not raced.
  assert.ok(after[0][0] - errAt > 2500, "resumed after " + Math.round(after[0][0] - errAt) + " ms");
  console.log("cooldown", JSON.stringify({ failedAt: +errPos.toFixed(3), firstAfter: after[0][1], gapMs: Math.round(after[0][0] - errAt), probes: fault.cooled.length }));
});
await check("relay cooldown longer than the budget: reported to the page without waiting", async page => {
  const frame = await relayFault(page, 1, 0, 6 * 1024 * 1024, 60000);
  await frame.waitForFunction(() => window.log.errors.length > 0, null, { timeout: 30000 });
  const errAt = Date.now();
  await page.waitForFunction(() => window.msgs.some(m => m.vcmd === "error"), null, { timeout: 10000 });
  const reportedMs = Date.now() - errAt;
  const msgs = await parentMessages(page);
  assert.equal(msgs.filter(([c, r]) => c === "recover" && r === "relay-reconnect").length, 1, "reconnects");
  assert.equal(fault.cooled.length, 1, "probes " + fault.cooled.length);
  assert.ok(reportedMs < 3000, "reported after " + reportedMs + " ms");
  console.log("long cooldown", JSON.stringify({ reportedMs, error: msgs.find(([c]) => c === "error") }));
});
// Waits for the relay failure, then for playback at least 15 s past `resumeAt`
// (the failure point unless a seek moved it). Measures the first frame from the
// reconnect's reload and checks the cooldown was not spent on media reads.
async function cooldownRecovery(page, frame, { budgetMs = 20000, during, resumeAt } = {}) {
  await frame.waitForFunction(() => window.log.errors.length > 0, null, { timeout: 30000 });
  const [errAt, errPos] = await frame.evaluate(() => window.log.errors[0]);
  const hitAt = fault.hits[0]?.at;
  const target = during ? await during(errPos) : errPos;
  await frame.waitForFunction(p => (document.querySelector("video")?.currentTime || 0) > p + 15, target, { timeout: 60000 });
  const { frames, loads } = await frame.evaluate(() => window.log);
  const reload = loads.find(t => t > errAt);
  assert.ok(reload, "no reload after the failure");
  const after = frames.filter(([t]) => t > reload);
  const msgs = await parentMessages(page);
  const settings = await frame.evaluate(() => { const v = document.querySelector("video"); return { rate: v.playbackRate, volume: v.volume, muted: v.muted }; });
  if (process.env.MSE_TRACE) console.log("trace", JSON.stringify({ errPos, target, after: after.slice(0, 4), msgs: msgs.filter(([c]) => !["time", "progress"].includes(c)),
    hits: fault.hits, cooled: fault.cooled, reads: ledger.map(r => [r.name, r.from, r.sent, r.at]) }));
  assert.equal(fault.hits.length, 1, "fault not exercised");
  assert.ok(fault.cooled.every(r => r.range === "bytes=0-0"), "media read inside the cooldown " + JSON.stringify(fault.cooled));
  assert.ok(fault.cooled.length <= 4, "probes " + fault.cooled.length);
  assert.ok(after.length > 0, "no frame after the reload");
  assert.ok(Math.abs(after[0][1] - target) < 0.5, `first frame after reconnect ${after[0][1]} vs target ${target}`);
  const recoveredMs = Math.round(after[0][0] - errAt);
  assert.ok(recoveredMs < budgetMs, "recovered after " + recoveredMs + " ms");
  assert.deepEqual(msgs.filter(([c]) => c === "error"), [], "error reported to the page");
  assert.equal(msgs.filter(([c, r]) => c === "recover" && r === "relay-reconnect").length, 1, "reconnects");
  assert.equal((await frame.evaluate(() => window.log.errors)).length, 1, "further media errors");
  assert.deepEqual(settings, { rate: 4, volume: 0.37, muted: true }, "playback settings");
  return { errPos: +errPos.toFixed(3), target: +target.toFixed(3), first: after[0][1], recoveredMs,
    sinceFailedReadMs: hitAt ? Math.round(Date.now() - hitAt) : null, probes: fault.cooled.length };
}
await check("relay cooldown of 15 s (the relay's own TTL): resumed at the position within the 20 s budget", async page => {
  const frame = await relayFault(page, 1, 0, 6 * 1024 * 1024, 15000);
  const r = await cooldownRecovery(page, frame);
  assert.ok(r.recoveredMs > 13000, "cooldown not waited out: " + r.recoveredMs + " ms");
  console.log("cooldown 15s", JSON.stringify(r));
});
// Retry-After hints the player cannot use fall back to 1 s probing, bounded by
// the probe count; hints beyond the budget are reported without waiting.
for (const [label, hints, cooldownMs, expect] of [
  ["malformed header", { retryAfter: "soon", bodyHint: undefined }, 2500, "resume"],
  ["negative header", { retryAfter: "-3", bodyHint: undefined }, 2500, "resume"],
  ["HTTP-date header", { retryAfter: "Wed, 21 Oct 2015 07:28:00 GMT", bodyHint: undefined }, 2500, "resume"],
  ["missing header and body hint", { retryAfter: null, bodyHint: undefined }, 2500, "resume"],
  ["body hint only", { retryAfter: null }, 2500, "resume"],
  ["malformed header and body hint", { retryAfter: "x", bodyHint: "later" }, 2500, "resume"],
  ["excessive header", { retryAfter: "99999", bodyHint: undefined }, 60000, "report"],
  ["excessive body hint", { retryAfter: null, bodyHint: 1e12 }, 60000, "report"],
  ["overflowing header", { retryAfter: "1e400", bodyHint: undefined }, 60000, "report"],
  ["missing hints on a long cooldown", { retryAfter: null, bodyHint: undefined }, 60000, "report"],
]) {
  await check(`relay cooldown with ${label}: ${expect === "resume" ? "resumed, bounded probes" : "reported, bounded probes"}`, async page => {
    const frame = await relayFault(page, 1, 0, 6 * 1024 * 1024, cooldownMs, hints);
    if (expect === "resume") {
      console.log("hint", label, JSON.stringify(await cooldownRecovery(page, frame)));
      return;
    }
    await frame.waitForFunction(() => window.log.errors.length > 0, null, { timeout: 30000 });
    const errAt = Date.now();
    await page.waitForFunction(() => window.msgs.some(m => m.vcmd === "error"), null, { timeout: 25000 });
    const reportedMs = Date.now() - errAt;
    const msgs = await parentMessages(page);
    assert.equal(msgs.filter(([c, r]) => c === "recover" && r === "relay-reconnect").length, 1, "reconnects");
    assert.ok(fault.cooled.length >= 1 && fault.cooled.length <= 4, "probes " + fault.cooled.length);
    assert.ok(fault.cooled.every(r => r.range === "bytes=0-0"), "media read inside the cooldown");
    assert.ok(reportedMs < 20000, "reported after " + reportedMs + " ms");
    await wait(2500);
    const probes = fault.cooled.length;
    await wait(3000);
    assert.equal(fault.cooled.length, probes, "probing continued after the report");
    console.log("hint", label, JSON.stringify({ reportedMs, probes, error: msgs.find(([c]) => c === "error") }));
  });
}
// A seek during the cooldown wait moves the reconnect target to the latest
// requested position without restarting the cooldown wait or adding probes.
const parentSeek = (page, t) => page.evaluate(t => document.getElementById("f").contentWindow.postMessage(JSON.stringify({ vcmd: "seek", val: t }), "*"), t);
const keySeek = frame => frame.evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })));
for (const [label, act] of [
  ["rapid parent seek commands", async (page, frame, errPos) => {
    for (const d of [20, 5, 60, 30]) { await parentSeek(page, errPos + d); await wait(60); }
    return errPos + 30;
  }],
  ["rapid keyboard seeks", async (page, frame, errPos) => {
    for (let i = 0; i < 3; i++) { await keySeek(frame); await wait(60); }
    return errPos + 30;
  }],
  ["parent seek command", (page, frame, errPos) => page.evaluate(t => document.getElementById("f").contentWindow.postMessage(JSON.stringify({ vcmd: "seek", val: t }), "*"), errPos + 40).then(() => errPos + 40)],
  ["keyboard seek", (page, frame, errPos) => frame.evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }))).then(() => errPos + 10)],
]) {
  await check(`relay cooldown, ${label} during the wait: resumed at the new position`, async page => {
    const frame = await relayFault(page, 1, 0, 6 * 1024 * 1024, 6000);
    const r = await cooldownRecovery(page, frame, { during: async errPos => {
      for (let i = 0; i < 100 && !fault.cooled.length; i++) await wait(50);
      assert.ok(fault.cooled.length, "no probe during the cooldown");
      return act(page, frame, errPos);
    } });
    assert.ok(r.probes <= 2, "cooldown wait restarted: probes " + r.probes);
    assert.ok(r.recoveredMs < 6000 + 4000, "cooldown wait restarted: recovered after " + r.recoveredMs + " ms");
    console.log("seek in wait", label, JSON.stringify(r));
  });
}
// Leaving the source during the cooldown wait ends the reconnect: no probe or
// read for the old media afterwards, and nothing reported for it.
for (const [label, act] of [
  ["episode change", async (page, frameEl) => { await frameEl.evaluate((f, src) => { f.src = src; }, playerUrl(relay("b.mp4"), 0)); return "b"; }],
  ["manual provider switch", async (page, frameEl) => { await frameEl.evaluate((f, src) => { f.src = src; }, playerUrl(origin + "/media/c.mp4", 0)); return "c"; }],
  ["player closed", async (page, frameEl) => { await frameEl.evaluate(f => f.remove()); return null; }],
]) {
  await check(`relay cooldown, ${label} during the wait: reconnect cancelled, no stale requests`, async page => {
    const frame = await relayFault(page, 1, 0, 6 * 1024 * 1024, 15000);
    await frame.waitForFunction(() => window.log.errors.length > 0, null, { timeout: 30000 });
    for (let i = 0; i < 100 && !fault.cooled.length; i++) await wait(50);
    assert.ok(fault.cooled.length, "no probe during the cooldown");
    const frameEl = page.locator("#f");
    const leftAt = Date.now();
    const next = await act(page, frameEl);
    if (next) {
      const replacement = await (await page.locator("#f").elementHandle()).contentFrame();
      await ready(replacement, 0);
    }
    await wait(Math.max(0, fault.coolUntil - Date.now()) + 6000);
    const stale = [...fault.cooled.filter(r => r.at > leftAt + 100), ...ledger.filter(r => r.name === "a.mp4" && r.at > leftAt + 100)];
    assert.deepEqual(stale, [], "requests for the old media after leaving it");
    const errors = (await parentMessages(page)).filter(([c]) => c === "error");
    assert.deepEqual(errors, [], "error reported for the old media");
    console.log("cancel", label, JSON.stringify({ probesBefore: fault.cooled.length, next }));
  });
}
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

// Closing Chrome can hang on Windows once every case is done.
await Promise.race([browser.close(), wait(5000)]);
for (const s of sockets) s.destroy();
server.close();
rmSync(dir, { recursive: true, force: true });
for (const [name, outcome] of results) console.log(outcome.padEnd(6), name);
process.exit(process.exitCode || 0);
