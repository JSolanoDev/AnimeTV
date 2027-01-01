// Episode rows in real Chrome: pictures and names must fade in, never jump.
//   PLAYWRIGHT_MODULE=... CHECK_ORIGIN=http://localhost:4173 node scripts/browser-check-episode-rows.mjs out-dir
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href);
const origin = process.env.CHECK_ORIGIN || "http://localhost:4173";
const outDir = process.argv[2] || ".cache/v1080-check";
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${detail})` : ""}`); };
// Without the graphics driver: its first picture can take a whole second, and the
// tiles that wait for their stills are over by then.
const launch = () => chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
const browser = await launch();

async function open(slug, { season = 0, down = false, inside = browser, options = {} } = {}) {
  const context = await inside.newContext({ viewport: { width: 1600, height: 900 }, serviceWorkers: "block", ...options });
  const page = await context.newPage();
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(error.message));
  await page.route(/api\/tmdb\/season/, async (route) => {
    if (season < 0) return route.abort();
    await sleep(season);
    return route.continue().catch(() => {});
  });
  page.down = down;
  await page.route(/api\/(tmdb|jikan|anilist\/media)/, (route) => page.down ? route.fulfill({ status: 502, body: "" }) : route.fallback());
  await page.addInitScript(() => {
    window.__frames = [];
    const look = () => {
      const row = document.querySelectorAll("#epRows .ep-row")[1];
      if (row) {
        const thumb = row.querySelector(".ep-thumb"), img = thumb.querySelector(".ep-thumb-img");
        window.__frames.push({
          at: performance.now(),
          title: row.querySelector(".ep-row-title").textContent,
          waiting: thumb.classList.contains("is-awaiting"), fallback: thumb.classList.contains("is-fallback"),
          opacity: img ? Number(getComputedStyle(img).opacity) : null, ghost: Boolean(thumb.querySelector(".ep-thumb-ghost"))
        });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.goto(`${origin}${slug ? `/anime/${slug}` : "/"}`, { waitUntil: "domcontentloaded" });
  return page;
}
const settled = (page) => page.waitForFunction(() => { const f = window.__frames.at(-1); return f && !f.waiting && f.opacity > 0.8 && !f.ghost; }, null, { timeout: 25000 }).then(() => true, () => false);

async function named() {
  const page = await open("hotel-inhumans-2nd-season", { season: 700 });
  const done = await settled(page); await sleep(1500);
  const frames = await page.evaluate(() => window.__frames);
  // The wait is bounded at 4 s: past it, a slow server's viewer gets the fallback.
  const early = frames.find((f) => f.fallback);
  const waited = early ? early.at - frames[0].at : null;
  check("rows wait on a quiet tile, not on a repeated picture", frames.some((f) => f.waiting) && (!early || waited > 3700), early ? `slow server: fallback after ${Math.round(waited)} ms` : "stills came first");
  check("the still and the real name arrive", done && /^2\. (?!Episode)/.test(frames.at(-1).title), frames.at(-1).title);
  const shown = frames.filter((f) => f.opacity != null);
  check("the still fades in", shown.some((f) => f.opacity > 0.05 && f.opacity < 0.95));
  const first = shown.findIndex((f) => !f.fallback && f.opacity > 0.95);
  check("once shown it never blinks", first >= 0 && shown.slice(first).every((f) => f.opacity > 0.9));
  await page.waitForFunction(() => !document.querySelector("#epRows .ep-thumb.img-ready > .ep-thumb-ghost"), null, { timeout: 12000 }).catch(() => {});
  // Rows out of view have not asked for their picture yet and keep their quiet tile.
  // A redraw keeps the very same picture elements and the focused row.
  const kept = await page.evaluate(() => {
    const row = document.querySelectorAll("#epRows .ep-row")[2]; row.focus();
    const before = [...document.querySelectorAll("#epRows .ep-thumb-img")];
    renderEpisodeList(state.activeShow, { hydrateExtras: false });
    const after = [...document.querySelectorAll("#epRows .ep-thumb-img")];
    return { same: before.length > 0 && before.every((img, i) => img === after[i]), focus: document.activeElement === document.querySelectorAll("#epRows .ep-row")[2], extra: document.querySelectorAll("#epRows .is-new-text, #epRows .ep-thumb.img-ready > .ep-thumb-ghost").length };
  });
  check("a redraw keeps the pictures and the focus", kept.same && kept.focus && kept.extra === 0, JSON.stringify(kept));
  await page.screenshot({ path: `${outDir}/named.png` });
  check("no page errors", !page.problems.length, page.problems[0] || "");
  await page.context().close();
}
async function nameless() {
  const page = await open("tank-chair");
  const done = await settled(page);
  const title = await page.evaluate(() => window.__frames.at(-1).title);
  check("a series without episode names says the number once", done && title === "Episode 2", title);
  await page.screenshot({ path: `${outDir}/nameless.png` });
  await page.context().close();
}
async function failing() {
  const page = await open("hotel-inhumans-2nd-season", { season: -1 });
  const done = await settled(page);
  const last = await page.evaluate(() => window.__frames.at(-1));
  const pictures = await page.evaluate(() => [...document.querySelectorAll("#epRows .ep-thumb-img")].map((img) => img.currentSrc || img.src));
  check("if the stills never come, no two episodes wear the same picture", done && pictures.length > 1 && new Set(pictures).size === pictures.length, JSON.stringify(last));
  await page.context().close();
}
async function recovered() {
  // Its home page draws the whole catalog, which would cost the other pages frames.
  const own = await launch();
  const page = await open("", { down: true, inside: own });
  const find = () => typeof openShow === "function" && state.catalogTier === "full" && state.shows.find((show) => getShowSlug(show) === "hotel-inhumans-2nd-season");
  await page.waitForFunction(find, null, { timeout: 30000 });
  // Opened at episode 12. The viewer scrolls up, and a remote stands on the
  // season button.
  await page.evaluate((find) => openShow(eval(find)().id, { seasonNumber: 1, episodeNumber: 12, playIntent: false }), `(${find})`);
  await page.waitForSelector("#epRows .ep-row.is-selected");
  await sleep(1500);
  const opened = await page.evaluate(() => { const list = document.querySelector("#epRows").getBoundingClientRect(), row = document.querySelector("#epRows .is-selected").getBoundingClientRect(); return row.top >= list.top - 1 && row.bottom <= list.bottom + 1; });
  check("the list opens at the selected episode", opened);
  const place = () => page.evaluate(() => ({ scroll: Math.round(document.querySelector("#epRows").scrollTop),
    focus: document.activeElement.hasAttribute("data-season-toggle"), name: document.querySelectorAll("#epRows .ep-row-title")[1].textContent }));
  await page.locator("#epRows").hover();
  await page.mouse.wheel(0, -200);
  await sleep(400);
  await page.evaluate(() => document.querySelector("[data-season-toggle]").focus({ preventScroll: true }));
  const before = await place();
  page.down = false;
  const back = await page.waitForFunction(() => !/^Episode/.test(document.querySelectorAll("#epRows .ep-row-title")[1].textContent), null, { timeout: 25000 }).then(() => true, () => false);
  await sleep(1500);
  const after = await place();
  check("after a failure of our server the names come back by themselves", /^Episode 2$/.test(before.name) && back, `${before.name} -> ${after.name}`);
  check("they come back without moving the viewer", before.scroll > 50 && Math.abs(after.scroll - before.scroll) < 5 && after.focus, JSON.stringify([before, after]));
  await page.evaluate(() => { window.__rows = document.querySelector("#epRows"); });
  await sleep(12000);
  check("and the list is then left alone", await page.evaluate(() => window.__rows.isConnected));
  await own.close();
}
async function phone() {
  const page = await open("black-clover-2nd-season", { season: 400, options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } });
  await page.evaluate(() => document.body.classList.add("reduce-motion"));
  check("phone, reduced motion: pictures appear and nothing is left behind", await settled(page));
  await page.locator("#epRows").scrollIntoViewIfNeeded().catch(() => {});
  await page.screenshot({ path: `${outDir}/phone.png` });
  await page.context().close();
}
await Promise.all([named(), nameless(), failing(), phone(), recovered()]);
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
