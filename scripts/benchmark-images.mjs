// Image-loading benchmark for the home page, a detail round trip and scrolling.
// Usage: node scripts/benchmark-images.mjs <out.jsonl>
// Env: IMG_ORIGIN (default https://zenkaitv.com), IMG_RUNS (default 3),
//      IMG_PROFILES (desktop,mobile,tv), IMG_MODES (normal,disabled), PLAYWRIGHT_MODULE.
// Records request metadata only (URL host/path class, bytes, timing); never image content.
import fs from "node:fs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? "file:///" + process.env.PLAYWRIGHT_MODULE.replace(/^\/+/, "") : "playwright");
// IMG_ORIGINS=a,b interleaves origins per sample so both see the same catalog moment.
const origins = (process.env.IMG_ORIGINS || process.env.IMG_ORIGIN || "https://zenkaitv.com").split(",");
let origin = origins[0];
const out = process.argv[2];
if (!out) throw new Error("Supply an output JSONL file");
const runs = Number(process.env.IMG_RUNS || 3);
const PROFILES = {
  desktop: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  mobile: { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36" },
  // 1080p Android TV WebView: 960x540 CSS pixels at 2x.
  tv: { viewport: { width: 960, height: 540 }, deviceScaleFactor: 2,
    userAgent: "Mozilla/5.0 (Linux; Android 12; BRAVIA 4K VH2 Build/STT1.211025.001.Z4; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36" }
};
const profiles = (process.env.IMG_PROFILES || "desktop,mobile,tv").split(",");
const modes = (process.env.IMG_MODES || "normal,disabled").split(",");
const sleep = ms => new Promise(r => setTimeout(r, ms));

function classify(url) {
  try {
    const u = new URL(url);
    if (u.origin === origin && u.pathname === "/api/image") return "proxy";
    if (u.origin === origin) return "same-origin";
    return "direct:" + u.hostname;
  } catch { return "other"; }
}
function imageKey(url) {
  try {
    const u = new URL(url);
    if (u.pathname === "/api/image") return "proxy:" + u.searchParams.get("src") + "|w=" + u.searchParams.get("w") + "|h=" + u.searchParams.get("h");
    return u.origin + u.pathname + u.search;
  } catch { return url; }
}
function sourceKey(url) {
  // The same underlying artwork regardless of requested size.
  try {
    const u = new URL(url);
    const src = u.pathname === "/api/image" ? new URL(u.searchParams.get("src")) : u;
    return src.hostname + src.pathname.replace(/^\/t\/p\/[^/]+/, "/t/p/*");
  } catch { return url; }
}

async function tracker(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const reqs = new Map();
  const t0 = { v: 0 };
  cdp.on("Network.requestWillBeSent", e => {
    if (e.type !== "Image") return;
    reqs.set(e.requestId, { url: e.request.url, start: e.timestamp, phase: t0.phase, loadStart: t0.at });
  });
  cdp.on("Network.responseReceived", e => {
    const r = reqs.get(e.requestId); if (!r) return;
    r.status = e.response.status; r.mime = e.response.mimeType;
    r.cache = e.response.fromServiceWorker ? "sw" : e.response.fromDiskCache ? "disk" : e.response.fromPrefetchCache ? "prefetch" : "network";
    r.gateway = e.response.headers["x-zenkai-gateway-cache"] || e.response.headers["X-Zenkai-Gateway-Cache"] || "";
  });
  cdp.on("Network.loadingFinished", e => { const r = reqs.get(e.requestId); if (r) { r.bytes = e.encodedDataLength; r.end = e.timestamp; } });
  cdp.on("Network.loadingFailed", e => { const r = reqs.get(e.requestId); if (r) { r.failed = e.errorText; r.end = e.timestamp; } });
  return { cdp, reqs, t0 };
}

function summarize(list, windowSec) {
  const done = list.filter(r => r.end);
  const net = done.filter(r => r.cache === "network" && !r.failed);
  const keys = new Map();
  for (const r of done) keys.set(imageKey(r.url), (keys.get(imageKey(r.url)) || 0) + 1);
  const srcSizes = new Map();
  for (const r of done) { const k = sourceKey(r.url); srcSizes.set(k, (srcSizes.get(k) || new Set()).add(imageKey(r.url))); }
  const byClass = {};
  for (const r of net) { const c = classify(r.url).startsWith("direct:") ? "direct" : classify(r.url); byClass[c] = (byClass[c] || 0) + (r.bytes || 0); }
  return {
    requests: done.length, network: net.length, bytes: net.reduce((s, r) => s + (r.bytes || 0), 0),
    fromCache: done.length - net.length, failed: done.filter(r => r.failed).length,
    duplicateRequests: [...keys.values()].reduce((s, n) => s + n - 1, 0),
    multiSizeSources: [...srcSizes.values()].filter(s => s.size > 1).length,
    proxyRequests: net.filter(r => classify(r.url) === "proxy").length,
    proxyGatewayMiss: net.filter(r => classify(r.url) === "proxy" && r.gateway !== "HIT").length,
    bytesByClass: byClass,
    webp: net.filter(r => /webp|avif/.test(r.mime || "")).length,
    bytesFirst3s: net.filter(r => r.loadStart != null && r.start - r.loadStart <= 3).reduce((s, r) => s + (r.bytes || 0), 0)
  };
}

// In-page observer: hero image state, visible thumbnail completeness, oversize ratio, blank events.
const OBSERVER = () => {
  const s = window.__imgBench = { heroChanges: [], heroFinalAt: 0, thumbsDoneAt: 0, samples: 0 };
  const start = performance.now();
  let lastHero = "";
  const visibleImgs = () => [...document.images].filter(img => {
    if (img.id === "carouselBackdropImage") return false;
    const r = img.getBoundingClientRect();
    if (r.width < 24 || r.height < 24 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    const cs = getComputedStyle(img);
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
  });
  s.visibleState = () => {
    const imgs = visibleImgs();
    const loaded = imgs.filter(i => i.complete && i.naturalWidth > 0);
    return { visible: imgs.length, loaded: loaded.length,
      oversize: loaded.map(i => i.naturalWidth / Math.max(1, i.getBoundingClientRect().width * devicePixelRatio)) };
  };
  const tick = () => {
    const hero = document.querySelector("#carouselBackdropImage");
    const src = hero?.currentSrc || hero?.src || "";
    const title = document.querySelector("#carouselTitle")?.textContent || "";
    if (src !== lastHero) {
      // A different artwork for the same title before the first slide rotates is a visible swap.
      const prev = s.heroChanges.at(-1);
      s.heroChanges.push({ t: Math.round(performance.now() - start), placeholder: /placeholder/.test(src), title });
      if (prev && !prev.placeholder && !/placeholder/.test(src) && prev.title === title) s.sameTitleSwaps = (s.sameTitleSwaps || 0) + 1;
      lastHero = src;
    }
    if (hero && src && !/placeholder/.test(src) && hero.complete && hero.naturalWidth > 0 && !s.heroFinalAt) {
      // First real (non-placeholder) hero artwork fully loaded. Later slide rotation is not counted.
      s.heroFinalAt = Math.round(performance.now() - start);
      s.heroNatural = hero.naturalWidth; s.heroRendered = Math.round(hero.getBoundingClientRect().width * devicePixelRatio);
    }
    const v = s.visibleState();
    s.samples++;
    if (v.visible && v.loaded === v.visible && !s.thumbsDoneAt) s.thumbsDoneAt = Math.round(performance.now() - start);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

async function measureLoad(page, tr, phase) {
  tr.t0.phase = phase;
  tr.t0.at = null;
  tr.cdp.once?.("Network.requestWillBeSent", e => { tr.t0.at = e.timestamp; });
  await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.evaluate(OBSERVER);
  await sleep(10000);
  const st = await page.evaluate(() => {
    const s = window.__imgBench; const v = s.visibleState();
    return { heroMs: s.heroFinalAt || null, heroChanges: s.heroChanges.length, sameTitleSwaps: s.sameTitleSwaps || 0, heroNatural: s.heroNatural, heroRendered: s.heroRendered,
      thumbsMs: s.thumbsDoneAt || null, visible: v.visible, loaded: v.loaded,
      oversizeMedian: v.oversize.sort((a, b) => a - b)[Math.floor(v.oversize.length / 2)] ?? null,
      oversizeMax: v.oversize.length ? Math.max(...v.oversize) : null,
      decodedImages: document.images.length };
  });
  return st;
}

async function blankDuringScroll(page) {
  const blanks = [];
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, Math.round((await page.evaluate(() => innerHeight)) * 0.9));
    await sleep(350);
    blanks.push(await page.evaluate(() => { const v = window.__imgBench.visibleState(); return v.visible - v.loaded; }));
  }
  await sleep(1500);
  const settled = await page.evaluate(() => { const v = window.__imgBench.visibleState(); return v.visible - v.loaded; });
  return { blankAfter350ms: blanks, blankAfterSettle: settled };
}

async function detailRoundTrip(page, tr) {
  const link = await page.$('a[href*="#anime/"], a[href*="/anime/"]');
  if (!link) return { error: "no card link" };
  const href = await link.getAttribute("href");
  await page.evaluate(() => window.scrollTo(0, 0));
  tr.t0.phase = "detail";
  const t = Date.now();
  await link.click();
  await sleep(6000);
  tr.t0.phase = "back";
  await page.goBack();
  const tb = Date.now();
  let backVisibleMs = null;
  for (let i = 0; i < 80; i++) {
    const v = await page.evaluate(() => window.__imgBench?.visibleState?.());
    if (v && v.visible && v.loaded === v.visible) { backVisibleMs = Date.now() - tb; break; }
    await sleep(50);
  }
  await sleep(3000);
  return { detailOpenedMs: Date.now() - t, backVisibleMs, href };
}

// A fresh browser per sample: contexts in one browser process can share cached
// image bytes, which made "first visit" samples look already cached.
for (let run = 0; run < runs; run++) for (const profile of profiles) for (const mode of modes) for (const sampleOrigin of origins) {
  origin = sampleOrigin;
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const ctx = await browser.newContext({ ...PROFILES[profile], ...(mode === "disabled" ? { serviceWorkers: "block" } : {}) });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
    const tr = await tracker(page);
    if (mode === "disabled") await tr.cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    const row = { utc: new Date().toISOString(), origin, run, profile, mode };
    try {
      if (mode === "normal") {
        // First visit populates HTTP + service worker caches; the measured load is the repeat visit.
        row.first = await measureLoad(page, tr, "first");
        row.firstNet = summarize([...tr.reqs.values()].filter(r => r.phase === "first"));
      }
      row.load = await measureLoad(page, tr, "load");
      row.net = summarize([...tr.reqs.values()].filter(r => r.phase === "load"));
      row.scroll = await blankDuringScroll(page);
      row.netScroll = summarize([...tr.reqs.values()].filter(r => r.phase === "load"));
      row.nav = await detailRoundTrip(page, tr);
      row.netDetail = summarize([...tr.reqs.values()].filter(r => r.phase === "detail"));
      row.netBack = summarize([...tr.reqs.values()].filter(r => r.phase === "back"));
    } catch (e) { row.failure = String(e.message).split("\n")[0].slice(0, 200); }
    row.pageErrors = errors;
    fs.appendFileSync(out, JSON.stringify(row) + "\n");
    console.log(profile, mode, run, "hero", row.load?.heroMs, "thumbs", row.load?.thumbsMs, "bytes", row.net?.bytes, "req", row.net?.requests,
      "dup", row.net?.duplicateRequests, "back", row.nav?.backVisibleMs, row.failure || "");
    await ctx.close();
  } finally { await browser.close(); }
}
