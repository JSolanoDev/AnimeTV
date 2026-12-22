// Opaque check that adult sources get the same player features. Numbers only: no
// titles, no screenshots, no frame contents.
//   PLAYWRIGHT_MODULE=... CHECK_ORIGIN=... N=6 node scripts/check-adult-player-features.mjs
import path from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href);
const origin = process.env.CHECK_ORIGIN || "http://localhost:4173";
const count = Number(process.env.N || 6);
const catalog = await (await fetch(`${origin}/api/adult/underhentai/catalog`)).json().catch(() => null);
const items = (catalog?.items || []).filter((item) => !item.safetyExcluded);
if (!items.length) { console.log("no adult catalogue here"); process.exit(1); }
const browser = await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"] });
async function one(k, previews = true) {
  const row = { n: k + 1, previews };
  let context;
  try {
    const slug = items[Math.floor((k + 0.5) * items.length / count)].slug;
    const answer = await (await fetch(`${origin}/api/adult/underhentai/stream?slug=${encodeURIComponent(slug)}&episode=1&release=0`, { signal: AbortSignal.timeout(45000) })).json();
    const options = answer.sourceOptions || [];
    const direct = options.find((option) => option.type === "direct");
    row.provider = direct?.label || `external only (${options.map((option) => option.type).join() || "none"})`;
    if (direct) {
      context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      if (!previews) await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "connection", { get: () => ({ saveData: true, addEventListener() {} }) }));
      const page = await context.newPage();
      const why = [];
      page.on("console", (message) => { const hit = /preview frame unavailable (.{0,90})/.exec(message.text()); if (hit) why.push(hit[1]); });
      const type = /m3u8|mpegurl/i.test(direct.videoUrl + (direct.mimeType || "")) ? "m3u8" : "mp4";
      await page.goto(`${origin}/player/player.html?${new URLSearchParams({ src: direct.videoUrl, type })}`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.querySelector("video")?.currentTime > 2, null, { timeout: 35000 });
      await page.mouse.move(600, 300); await page.waitForTimeout(3500);
      const bar = await page.locator(".art-control-progress").boundingBox();
      await page.evaluate(() => { window.__n = { image: 0, empty: 0 }; setInterval(() => { const c = document.querySelector(".ztv-timeline-preview"); if (c && !c.hidden) window.__n[c.classList.contains("has-image") ? "image" : "empty"] += 1; }, 20); window.__s = 0; document.addEventListener("seeking", () => { window.__s += 1; }, true); });
      await page.mouse.move(bar.x + bar.width * 0.1, bar.y + 2); await page.mouse.down();
      for (let i = 0; i <= 100; i += 1) { await page.mouse.move(bar.x + bar.width * (0.1 + 0.7 * i / 100), bar.y + 2); await page.waitForTimeout(20); }
      const during = await page.evaluate(() => window.__s);
      await page.mouse.up();
      const released = Date.now();
      const landed = await page.waitForFunction(() => { const v = document.querySelector("video"); return !v.seeking && v.readyState > 2 && v.currentTime / v.duration > 0.75; }, null, { timeout: 20000, polling: 50 }).then(() => Date.now() - released, () => "not in 20 s");
      Object.assign(row, { type }, await page.evaluate(() => { const d = window.__ZENKAI_PREVIEW_DEBUG__(), n = window.__n; return { pictureShown: `${Math.round(100 * n.image / Math.max(1, n.image + n.empty))}%`, pictures: d.made + d.warmed, failed: d.failed, off: d.off, KB: Math.round(d.bytes / 1024), castButton: document.querySelectorAll(".art-control-chromecast.is-cast-available google-cast-launcher").length }; }), { seeksWhileDragging: during, seekMs: landed, why: [...new Set(why)].join(" / ") });
    }
  } catch (error) { row.error = String(error.message).split("\n")[0].slice(0, 120); }
  await context?.close();
  console.log(JSON.stringify(row));
}
for (let k = 0; k < count; k += 1) {
  // COMPARE=1 plays each title with and without pictures, alternating which goes
  // first, so a slow spell at the host does not count against either.
  for (const previews of process.env.COMPARE ? [k % 2 === 0, k % 2 !== 0] : [true]) await one(k, previews);
}
await browser.close();
