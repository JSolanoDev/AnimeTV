// How much of a real sweep or drag along the timeline shows no picture.
// Numbers only. PLAYWRIGHT_MODULE=... CHECK_ORIGIN=... node scripts/measure-timeline-gaps.mjs slug...
import path from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href);
const origin = process.env.CHECK_ORIGIN || "http://localhost:4173";
const browser = await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
for (const slug of process.argv.slice(2)) for (const mode of ["sweep", "drag"]) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/anime/${slug}`, { waitUntil: "domcontentloaded" });
    const row = page.locator("#episodeList [data-episode-index]:not([disabled])").first();
    await row.waitFor({ timeout: 25000 }); await row.click();
    await page.waitForFunction(() => document.querySelector("#animePlayerFrame")?.contentDocument?.querySelector("video")?.currentTime > 3, null, { timeout: 30000 });
    await page.mouse.move(600, 300); await page.waitForTimeout(600);
    const bar = await page.evaluate(() => { const a = document.querySelector("#animePlayerFrame"), q = a.getBoundingClientRect(), e = a.contentDocument.querySelector(".art-control-progress").getBoundingClientRect(); return { x: q.left + e.left, y: q.top + e.top + e.height / 2, w: e.width }; });
    await page.evaluate(() => {
      const d = document.querySelector("#animePlayerFrame").contentDocument;
      window.__gap = []; let last = "";
      window.__gapTimer = setInterval(() => {
        const c = d.querySelector(".ztv-timeline-preview");
        if (!c || c.hidden) { window.__gap.push("hidden"); return; }
        window.__gap.push(c.classList.contains("has-image") ? "image" : c.classList.contains("is-loading") ? "black" : "time only");
        const now = d.querySelector(".ztv-timeline-thumb").style.backgroundImage;
        if (now && now !== last) { last = now; window.__changes = (window.__changes || 0) + 1; }
      }, 10);
    });
    // The hand comes down from the picture, like a real one.
    await page.mouse.move(bar.x + bar.w * 0.1, bar.y - 100, { steps: 8 });
    await page.mouse.move(bar.x + bar.w * 0.1, bar.y, { steps: 8 });
    if (mode === "drag") await page.mouse.down();
    for (let i = 0; i <= 150; i += 1) { await page.mouse.move(bar.x + bar.w * (0.1 + 0.8 * i / 150), bar.y); await page.waitForTimeout(20); }
    const r = await page.evaluate(() => { clearInterval(window.__gapTimer); const n = {}; for (const s of window.__gap) n[s] = (n[s] || 0) + 10; const w = document.querySelector("#animePlayerFrame").contentWindow; return { ms: n, changes: window.__changes || 0, dbg: w.__ZENKAI_PREVIEW_DEBUG__() }; });
    if (mode === "drag") await page.mouse.up();
    console.log(slug.slice(0, 28).padEnd(29), mode.padEnd(6), JSON.stringify(r.ms), `pictures ${r.changes}`, `made ${r.dbg.made}+${r.dbg.warmed} failed ${r.dbg.failed} ${Math.round(r.dbg.bytes / 1024)} KB`);
  } catch (error) { console.log(slug, mode, "ERR", String(error.message).split("\n")[0]); }
  await context.close();
}
await browser.close();
