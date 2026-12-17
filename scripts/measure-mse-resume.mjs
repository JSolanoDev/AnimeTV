// Paired local benchmark: resumed progressive start (start > 0) through the
// player with MSE (default) and natively (?mse=0), alternating, same fixture,
// same throttled same-origin delivery. Local scheduling only; not a hosted
// latency measurement. Needs `npm run build`, FFmpeg and Playwright Chrome.
// Run: node scripts/measure-mse-resume.mjs [pairs=10] [--mobile]
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, extname, sep } from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const pairs = Number(process.argv[2] || 10);
const mobile = process.argv.includes("--mobile");
const root = resolve(mobile ? "android/app/src/main/assets" : "dist");
const dir = mkdtempSync(join(tmpdir(), "zenkai-resume-"));
// 1080p-like bitrate on a small frame keeps the fixture cheap to encode.
execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y",
  "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=600", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=600",
  "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "2500k", "-g", "120", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "episode.mp4"], { cwd: dir });
const data = readFileSync(join(dir, "episode.mp4"));
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };
let ledger = [];
const BYTES_PER_SECOND = 6 * 1024 * 1024; // ~50 Mbit/s, 40 ms first-byte latency
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/api/source") {
      const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "bytes=0-");
      const from = +m[1];
      // Same bounding as the relay for open-ended reads.
      const to = Math.min(data.length - 1, m[2] ? +m[2] : from + (from ? 4 : 1) * 1024 * 1024 - 1);
      const row = { from, to, sent: 0, at: Math.round(performance.now()) };
      ledger.push(row);
      await wait(40);
      res.writeHead(206, { "content-type": "video/mp4", "content-length": to - from + 1, "accept-ranges": "bytes",
        "content-range": `bytes ${from}-${to}/${data.length}`, etag: '"episode"', "cache-control": "no-store" });
      const began = performance.now();
      for (let at = from; at <= to && !res.destroyed;) {
        const n = Math.min(65536, to - at + 1);
        const due = (at - from + n) / BYTES_PER_SECOND * 1000 - (performance.now() - began);
        if (due > 0) await wait(due);
        if (!res.write(data.subarray(at, at + n))) await once(res, "drain");
        at += n; row.sent += n;
      }
      return res.end();
    }
    if (url.pathname.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }); return res.end("{}"); }
    const path = resolve(root, "." + url.pathname);
    if (!path.startsWith(root + sep)) throw Error("path");
    res.writeHead(200, { "content-type": mime[extname(path)] || "application/octet-stream" });
    res.end(readFileSync(path));
  } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: "chrome" });
const rows = [];
const targets = [61.3, 247.9, 133.05, 412.6, 538.2, 95.7, 305.4, 22.1, 471.8, 189.9];
try {
  for (let i = 0; i < pairs; i++) {
    const target = targets[i % targets.length];
    for (const mode of i % 2 ? ["native", "mse"] : ["mse", "native"]) {
      ledger = [];
      const ctx = await browser.newContext({ serviceWorkers: "block", ...(mobile ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } : {}) });
      await ctx.route(/cdn\.jsdelivr\.net/, route => route.continue());
      await ctx.addInitScript(() => {
        window.firstRaw = null; window.visible = null;
        document.addEventListener("loadstart", e => {
          const v = e.target;
          if (!(v instanceof HTMLVideoElement) || v.__watched) return;
          v.__watched = true;
          const next = (_, f) => {
            window.firstRaw ??= { pts: f.mediaTime, at: performance.now() };
            if (Number(getComputedStyle(v).opacity) > 0 && !v.seeking) { window.visible = { pts: f.mediaTime, at: performance.now() }; return; }
            v.requestVideoFrameCallback(next);
          };
          v.requestVideoFrameCallback(next);
        }, true);
      });
      const page = await ctx.newPage();
      const params = new URLSearchParams({ src: "/api/source?url=" + encodeURIComponent("https://media.fixture.invalid/episode.mp4"), start: target, type: "file" });
      if (mode === "native") params.set("mse", "0");
      const row = { i, mode, target, mobile };
      try {
        await page.goto(origin + "/player/player.html?" + params, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => window.visible, null, { timeout: 20000 });
        Object.assign(row, await page.evaluate(() => ({ raw: window.firstRaw.pts, visible: window.visible.pts, ms: Math.round(window.visible.at),
          mse: document.querySelector("video")?.dataset.mse || "off" })));
      } catch (error) { row.failure = error.message.split("\n")[0].slice(0, 120); }
      if (process.env.MSE_TRACE) row.trace = ledger.map(r => [r.from, r.to, r.at - ledger[0].at]);
      row.bytes = ledger.reduce((n, r) => n + r.sent, 0);
      row.reads = ledger.length;
      rows.push(row);
      console.log(JSON.stringify(row));
      await ctx.close();
    }
  }
} finally { await browser.close(); server.close(); rmSync(dir, { recursive: true, force: true }); }
const q = (list, p) => { const s = list.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
for (const mode of ["mse", "native"]) {
  const r = rows.filter(x => x.mode === mode);
  const ok = r.filter(x => !x.failure);
  const rawPass = ok.filter(x => Math.abs(x.raw - x.target) < 0.5).length;
  console.log(`SUMMARY ${mode.padEnd(6)} n=${r.length} failures=${r.length - ok.length} rawPass=${rawPass}/${r.length} ` +
    `visibleMs p50=${q(ok.map(x => x.ms), 0.5)} p95=${q(ok.map(x => x.ms), 0.95)} max=${q(ok.map(x => x.ms), 1)} ` +
    `bytes p50=${q(r.map(x => x.bytes), 0.5)} reads p50=${q(r.map(x => x.reads), 0.5)}`);
}
