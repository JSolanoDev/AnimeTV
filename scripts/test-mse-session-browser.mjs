// Chrome test for player/mse-session.js with generated neutral test patterns.
// Needs FFmpeg (FFMPEG_PATH) and Playwright with Chrome (PLAYWRIGHT_MODULE).
// Run: node scripts/test-mse-session-browser.mjs
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const dir = mkdtempSync(join(tmpdir(), "zenkai-mse-"));
const ff = args => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", ...args], { cwd: dir });
// 24 fps pattern with the frame number drawn as 13 binary cells, for manual
// inspection. Assertions here use requestVideoFrameCallback mediaTime only.
const cells = Array.from({ length: 13 }, (_, i) => `drawbox=x=${4 + i * 12}:y=4:w=10:h=10:color=white:t=fill:enable='mod(floor(n/${2 ** i}),2)'`);
ff(["-y", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=24:duration=90", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=90",
  "-vf", ["drawbox=x=0:y=0:w=160:h=18:color=black:t=fill", ...cells].join(","),
  "-c:v", "libx264", "-preset", "veryfast", "-g", "96", "-bf", "2", "-x264-params", "scenecut=0", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", "main.mp4"]);
ff(["-y", "-i", "main.mp4", "-c", "copy", "-movflags", "+frag_keyframe+empty_moov", "frag.mp4"]);
const files = { "/main.mp4": readFileSync(join(dir, "main.mp4")), "/frag.mp4": readFileSync(join(dir, "frag.mp4")) };
const remux = readFileSync(new URL("../player/mp4-remux.js", import.meta.url));
const session = readFileSync(new URL("../player/mse-session.js", import.meta.url));

let failAfter = Infinity;
const reads = [];
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (path === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><video muted playsinline></video>"); }
  if (path === "/r.js" || path === "/s.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(path === "/r.js" ? remux : session); }
  const data = files[path];
  const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
  if (!data || !m) { res.writeHead(416); return res.end(); }
  const from = +m[1], to = Math.min(+m[2], data.length - 1);
  reads.push([path, from, to]);
  if (from >= failAfter) { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>gone</html>"); }
  res.writeHead(206, { "content-type": "video/mp4", "content-length": to - from + 1, "content-range": `bytes ${from}-${to}/${data.length}`, etag: '"fixture"' });
  res.end(data.subarray(from, to + 1));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: "chrome" });
const results = [];
const check = async (name, fn) => {
  const page = await browser.newPage();
  await page.goto(origin + "/");
  await page.addScriptTag({ url: "/r.js" });
  await page.addScriptTag({ url: "/s.js" });
  try { await fn(page); results.push([name, "PASS"]); }
  catch (error) { results.push([name, "FAIL " + error.message.split("\n")[0]]); process.exitCode = 1; }
  finally { await page.close(); }
};

// Starts a session at `target`, then seeks through `seeks`, reporting the first
// presented frame after each move.
const scenario = (page, file, target, seeks = [], options = {}) => page.evaluate(async ({ file, target, seeks, options }) => {
  const v = document.querySelector("video");
  const out = { events: [], frames: [] };
  const firstFrame = (wanted) => new Promise((done, fail) => {
    const t = setTimeout(() => fail(Error("no frame for " + wanted)), 15000);
    let first;
    const next = (_, f) => {
      first ??= f.mediaTime;
      if (!v.seeking && Math.abs(f.mediaTime - wanted) < 0.5) { clearTimeout(t); return done({ wanted, first, at: f.mediaTime }); }
      v.requestVideoFrameCallback(next);
    };
    v.requestVideoFrameCallback(next);
  });
  const s = window.ZenkaiMseSession.start({ video: v, url: file, target,
    onFatal: r => out.events.push("fatal:" + r), onUnsupported: r => out.events.push("unsupported:" + r) });
  v.currentTime = target;
  if (options.expectEvent) {
    await new Promise(done => { const i = setInterval(() => { if (out.events.length) { clearInterval(i); done(); } }, 50); setTimeout(() => { clearInterval(i); done(); }, 15000); });
    out.active = s.active;
    return out;
  }
  const first = firstFrame(target);
  await v.play();
  out.frames.push(await first);
  for (const t of seeks) {
    const p = firstFrame(t);
    v.currentTime = t;
    out.frames.push(await p);
  }
  if (options.toEnd) {
    v.playbackRate = 16;
    await new Promise((done, fail) => { v.addEventListener("ended", done, { once: true }); setTimeout(() => fail(Error("did not end")), 20000); });
    out.ended = v.ended;
    out.readyState = s.active;
  }
  out.stats = { ...s.stats };
  out.buffered = Array.from({ length: v.buffered.length }, (_, i) => [v.buffered.start(i), v.buffered.end(i)]);
  s.destroy();
  return out;
}, { file, target, seeks, options });

await check("resume and seeks present only target frames", async page => {
  const r = await scenario(page, "/main.mp4", 41.3, [75.2, 12.6, 44.0, 0.5]);
  for (const f of r.frames) assert.ok(Math.abs(f.first - f.wanted) < 0.5, `raw ${f.first} for ${f.wanted}`);
  assert.deepEqual(r.events, []);
});
await check("plays through to the end", async page => {
  const r = await scenario(page, "/main.mp4", 70, [], { toEnd: true });
  assert.equal(r.ended, true);
  assert.deepEqual(r.events, []);
});
reads.length = 0;
await check("reads stay bounded and start at the target keyframe", async page => {
  const r = await scenario(page, "/main.mp4", 60);
  const media = reads.filter(([p, s]) => p === "/main.mp4" && s >= 1048576);
  const size = files["/main.mp4"].length;
  assert.ok(media.every(([, s, e]) => e - s + 1 <= 4 * 1024 * 1024), "read size");
  // The first media read after metadata begins near 60 s worth of bytes, not at 0.
  assert.ok(media.length && media[0][1] > size * 0.5, "first media read is target-aligned");
  assert.ok(r.stats.firstPiece <= 60 && r.stats.firstPiece > 55);
});
await check("an HTML response mid-stream is fatal", async page => {
  failAfter = Math.floor(files["/main.mp4"].length * 0.5);
  const r = await scenario(page, "/main.mp4", 50, [], { expectEvent: true });
  failAfter = Infinity;
  assert.equal(r.events.length, 1);
  assert.match(r.events[0], /^fatal:(?:status-200|mime)$/);
  assert.equal(r.active, false);
});
await check("a failing first read falls back to native instead of failing over", async page => {
  failAfter = 0;
  const r = await scenario(page, "/main.mp4", 30, [], { expectEvent: true });
  failAfter = Infinity;
  assert.equal(r.events.length, 1);
  assert.match(r.events[0], /^unsupported:head /);
});
await check("an already fragmented source falls back to native", async page => {
  const r = await scenario(page, "/frag.mp4", 20, [], { expectEvent: true });
  assert.equal(r.events.length, 1);
  assert.match(r.events[0], /^unsupported:/);
});

await browser.close();
server.close();
rmSync(dir, { recursive: true, force: true });
for (const [name, outcome] of results) console.log(outcome.padEnd(6), name);
assert.ok(results.length === 6);
