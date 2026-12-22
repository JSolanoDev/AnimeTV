// Navigation and playback-start latency with and without predictive preloading.
// Real pages, real providers, real Chrome. Numbers only: no URLs or pixels are kept.
//   MEASURE_ORIGIN=... PLAYWRIGHT_MODULE=... node scripts/measure-smart-preload.mjs out.jsonl off,on
import fs from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href);
const origin = process.env.MEASURE_ORIGIN || "https://zenkaitv-container-staging.juankisantiago.workers.dev";
const [out, arms = "off,on"] = process.argv.slice(2);
const titles = Number(process.env.MEASURE_TITLES || 6);
const dwell = Number(process.env.MEASURE_DWELL_MS || 3000);
const mobile = process.env.MEASURE_MOBILE === "1";
const network = { "4g": [9e6, 60], "3g": [1.6e6, 150] }[process.env.MEASURE_NETWORK];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const browser = await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
await fetch(`${origin}/api/health`).catch(() => {});

async function trial(arm, index) {
  // Throttling a page does not reach its service worker, which would then fetch
  // everything at full speed; slow-network trials run without one.
  const context = await browser.newContext({
    ...(network ? { serviceWorkers: "block" } : {}),
    ...(mobile ? { isMobile: true, hasTouch: true, viewport: { width: 393, height: 852 } } : { viewport: { width: 1440, height: 900 } })
  });
  if (network) await context.addInitScript(([effectiveType, downlink]) => {
    Object.defineProperty(Navigator.prototype, "connection", { get: () => ({ effectiveType, downlink, saveData: false, addEventListener() {} }) });
  }, [process.env.MEASURE_NETWORK, network[0] / 1e6]);
  const page = await context.newPage();
  const row = { arm, index, mobile, network: process.env.MEASURE_NETWORK || "none", dwell };
  try {
    if (network) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", { offline: false, downloadThroughput: network[0] / 8, uploadThroughput: network[0] / 16, latency: network[1] });
    }
    let bytes = 0;
    page.on("response", async (response) => { if (new URL(response.url()).pathname === "/api/source") bytes += Number(response.headers()["content-length"]) || 0; });
    await page.goto(`${origin}/?preload=${arm === "on" ? 1 : 0}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction((n) => document.querySelectorAll("#latestGrid [data-open-show]").length > n, index, { timeout: 45000 });
    await sleep(6000);
    const card = page.locator("#latestGrid [data-open-show]").nth(index);
    await card.scrollIntoViewIfNeeded();
    row.show = await card.getAttribute("data-open-show");
    if (!mobile) { await card.hover(); await sleep(Number(process.env.MEASURE_CARD_DWELL_MS || 700)); }
    await page.evaluate(() => {
      window.__m = {};
      document.addEventListener("click", () => { window.__m.click ??= performance.now(); }, { capture: true });
      const tick = () => {
        const m = window.__m;
        if (m.click) {
          const now = performance.now(), overlay = document.querySelector("#watchOverlay");
          if (!overlay?.hidden) {
            m.shell ??= now;
            if (document.querySelectorAll("#episodeList:not([hidden]) [data-episode-index]").length) m.episodes ??= now;
            const art = /url\("([^"]+)"\)/.exec(getComputedStyle(document.querySelector("#watchBackdrop")).backgroundImage)?.[1];
            if (art && performance.getEntriesByName(art).some((entry) => entry.responseEnd)) m.art ??= now;
            if (m.episodes && !overlay.classList.contains("is-hydrating-details")) m.ready ??= now;
          }
        }
        requestAnimationFrame(tick);
      };
      tick();
    });
    if (mobile) await card.tap(); else await card.click();
    await page.waitForFunction(() => window.__m.ready, null, { timeout: 40000 }).catch(() => {});
    row.nav = await page.evaluate(() => { const m = window.__m, d = (v) => v ? Math.round(v - m.click) : null; return { shell: d(m.shell), episodes: d(m.episodes), ready: d(m.ready), art: d(m.art) }; });
    // Default: the first row, which the page did not guess when a card advertises
    // its newest episode. MEASURE_PICK=selected plays the episode the page selected.
    const pickIndex = process.env.MEASURE_PICK === "selected" ? await page.evaluate(() => {
      const list = [...document.querySelectorAll("#episodeList [data-episode-index]:not([disabled])")];
      const selected = state.activeEpisode;
      return Math.max(0, list.findIndex((row) => Number(row.dataset.episodeIndex) === selected?.episodeIndex && Number(row.dataset.seasonIndex) === selected?.seasonIndex));
    }) : 0;
    const pick = page.locator("#episodeList [data-episode-index]:not([disabled])").nth(pickIndex);
    await pick.waitFor({ timeout: 10000 });
    await page.waitForFunction(() => window.__m.art, null, { timeout: 6000 }).catch(() => {});
    row.nav.art = await page.evaluate(() => window.__m.art ? Math.round(window.__m.art - window.__m.click) : null);
    row.bytesBeforeIntent = bytes;
    // Late metadata scrolls the list; a viewer points again when the row moves away.
    for (let waited = 0; waited < dwell; waited += 500) {
      if (!mobile && !(await pick.evaluate((node) => node.matches(":hover")))) await pick.hover();
      await sleep(500);
    }
    row.bytesBeforePlay = bytes;
    await page.evaluate(() => {
      const p = window.__p = {};
      document.addEventListener("click", () => { p.click ??= performance.now(); }, { capture: true });
      const tick = () => {
        const frame = document.querySelector("#animePlayerFrame");
        if (p.click && frame) {
          p.mounted ??= performance.now();
          try {
            const video = frame.contentDocument?.querySelector("video");
            if (video) p.video ??= performance.now();
            if (video && !video.__seen) { video.__seen = true; video.requestVideoFrameCallback(() => { p.frame ??= performance.now(); }); }
          } catch { /* not ready */ }
        }
        if (!p.frame) setTimeout(tick, 8);
      };
      tick();
    });
    if (mobile) await pick.tap(); else await pick.click();
    await page.waitForFunction(() => window.__p.frame, null, { timeout: 45000 }).catch(() => {});
    row.play = await page.evaluate(() => { const p = window.__p, d = (v) => v ? Math.round(v - p.click) : null; return { mounted: d(p.mounted), video: d(p.video), firstFrame: d(p.frame) }; });
    row.metrics = await page.evaluate(() => window.SmartPreload?.report?.() || null);
  } catch (error) { row.error = String(error.message).split("\n")[0].slice(0, 160); }
  await context.close();
  fs.appendFileSync(out, JSON.stringify(row) + "\n");
  console.log(arm, index, row.show, JSON.stringify(row.nav), JSON.stringify(row.play), row.bytesBeforePlay, row.error || "");
  return row;
}
const rows = [];
const list = arms.split(",");
for (let i = 0; i < titles; i++) for (const arm of i % 2 ? [...list].reverse() : list) rows.push(await trial(arm, i));
await browser.close();
const q = (values, p) => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null; };
for (const arm of list) {
  const mine = rows.filter((r) => r.arm === arm);
  const line = { arm, n: mine.length, played: mine.filter((r) => r.play?.firstFrame).length };
  for (const [k, get] of Object.entries({ shell: (r) => r.nav?.shell, episodes: (r) => r.nav?.episodes, ready: (r) => r.nav?.ready, art: (r) => r.nav?.art, mounted: (r) => r.play?.mounted, firstFrame: (r) => r.play?.firstFrame })) {
    const values = mine.map(get); line[k] = [q(values, 0.5), q(values, 0.95)];
  }
  console.log(JSON.stringify(line));
}
