// Behaviour checks for predictive preloading against a running origin with real
// providers: intent types, rapid switching, wrong guesses, and proof that it
// stays out of the way of playback, seeking, data saver and the kill switch.
//   PLAYWRIGHT_MODULE=... CHECK_ORIGIN=http://localhost:4173 node scripts/browser-check-smart-preload.mjs
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href);
const origin = process.env.CHECK_ORIGIN || "http://localhost:4173";
const slug = process.env.CHECK_SLUG || "doumo-suki-na-hito-ni-horegusuri-wo-irai-sareta-majo-desu";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${detail})` : ""}`); };
const browser = await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
const rows = "#episodeList [data-episode-index]:not([disabled])";
const report = (page) => page.evaluate(() => window.SmartPreload.report());
async function open(options = {}, path = `/anime/${slug}?preload=1`, init) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(error.message.slice(0, 120)));
  await page.goto(origin + path, { waitUntil: "domcontentloaded" });
  return page;
}
const playing = (page) => page.waitForFunction(() => document.querySelector("#animePlayerFrame")?.contentDocument?.querySelector("video")?.currentTime > 0.5, null, { timeout: 40000 }).then(() => true, () => false);
const video = (page, fn, arg) => page.evaluate(([code, value]) => new Function("v", "x", `return (${code})(v, x)`)(document.querySelector("#animePlayerFrame").contentDocument.querySelector("video"), value), [fn.toString(), arg]);

async function switching() {
  // The service worker would answer before the slow-media route below sees it.
  const page = await open({ serviceWorkers: "block" });
  await page.waitForSelector(rows, { timeout: 40000 });
  // Let the page's own guess finish, so only the pointer can start anything.
  await page.waitForFunction(() => window.SmartPreload.report().streamReady > 0, null, { timeout: 15000 });
  const before = (await report(page)).streamStarted;
  const list = page.locator(rows);
  // Raw moves: locator.hover() pauses on each row longer than the dwell does.
  const boxes = await Promise.all([0, 1, 2, 3].map((i) => list.nth(i).boundingBox()));
  for (const i of [0, 1, 2, 3, 2, 1]) { await page.mouse.move(boxes[i].x + 40, boxes[i].y + 20); await sleep(60); }
  await page.mouse.move(5, 5);
  await sleep(400);
  const swept = await report(page);
  check("sweeping the pointer across rows prepares none of them", swept.streamStarted === before, `${swept.streamStarted - before} started`);
  // Slow media, so each preparation is certainly still running at the next move.
  await page.context().route("**/api/source?*", async (route) => { await sleep(1500); await route.continue().catch(() => {}); });
  for (const i of [1, 2, 3]) { await list.nth(i).hover(); await sleep(400); }
  const burst = await report(page);
  check("moving on cancels the earlier preparation", burst.cancelled >= 2, `${burst.streamStarted} started, ${burst.cancelled} cancelled`);
  await page.context().unrouteAll({ behavior: "ignoreErrors" });
  // Click a row that was never prepared: the wrong guess must not win.
  await list.nth(0).click();
  check("clicking a different episode plays", await playing(page));
  const kicker = await page.evaluate(() => new URL(document.querySelector("#animePlayerFrame").src).searchParams.get("episode"));
  check("and it is the clicked episode", /\b1\b/.test(kicker || ""), kicker);
  const during = await report(page);
  await list.nth(2).hover().catch(() => {});
  await sleep(1500);
  check("nothing speculative starts while playing", (await report(page)).streamStarted === during.streamStarted);
  await video(page, (v) => { v.currentTime = 120; });
  await page.waitForFunction(() => { const v = document.querySelector("#animePlayerFrame").contentDocument.querySelector("video"); return v.currentTime > 120.5 && !v.seeking; }, null, { timeout: 25000 }).catch(() => {});
  const forward = await video(page, (v) => v.currentTime);
  await video(page, (v) => { v.currentTime = 30; });
  const back = await page.waitForFunction(() => { const v = document.querySelector("#animePlayerFrame").contentDocument.querySelector("video"); return v.currentTime > 30.5 && v.currentTime < 60 && !v.seeking; }, null, { timeout: 25000 }).then(() => true, () => false);
  check("forward and backward seeks keep playing", forward > 120 && back, `forward ${forward.toFixed(1)}s`);
  check("no page errors", !page.problems.length, page.problems[0] || "");
  await page.context().close();
}

async function keyboard() {
  const page = await open();
  await page.waitForSelector(rows, { timeout: 40000 });
  await page.locator(rows).nth(1).focus();
  const ready = await page.waitForFunction(() => window.SmartPreload.report().streamReady > 0, null, { timeout: 15000 }).then(() => true, () => false);
  check("keyboard / TV-remote focus prepares the episode", ready);
  await page.evaluate(() => renderEpisodeList(state.activeShow));
  check("a redraw keeps keyboard focus on the row", await page.evaluate(() => document.activeElement?.dataset.episodeIndex === "1"));
  await page.evaluate(() => {
    const take = window.takeVerifiedVodFragment;
    window.__handed = 0;
    window.takeVerifiedVodFragment = (...args) => { const data = take(...args); if (data?.byteLength > 65536) window.__handed += 1; return data; };
  });
  await page.keyboard.press("Enter");
  check("Enter plays it", await playing(page));
  const r = await report(page);
  check("the prepared stream was reused", r.hits === 1, `first frame ${r.firstFrameHitMs.p50} ms`);
  check("the player got the prepared segment instead of downloading it again", await page.evaluate(() => window.__handed) >= 1);
  await page.context().close();
}

async function touch() {
  const page = await open({ isMobile: true, hasTouch: true, viewport: { width: 393, height: 852 } });
  await page.waitForSelector(rows, { timeout: 40000 });
  const ready = await page.waitForFunction(() => window.SmartPreload.report().streamReady > 0, null, { timeout: 15000 }).then(() => true, () => false);
  check("phone: staying on the page prepares the likely episode", ready);
  await page.locator(rows).first().tap();
  check("phone: tap plays", await playing(page));
  const r = await report(page);
  check("phone: the prepared stream was reused", r.hits === 1, `first frame ${r.firstFrameHitMs.p50} ms`);
  await page.context().close();
}

async function history() {
  const page = await open();
  await page.waitForSelector(rows, { timeout: 40000 });
  const pick = await page.evaluate(() => {
    const show = state.activeShow, seasons = getDetailSeasons(show), season = seasons[0];
    state.activeEpisode = null;
    const { seasonNumber } = selectedSeasonIdentity(show, { season, episode: season.episodes[0], seasonIndex: 0, episodeIndex: 0 }, 0);
    getWatchMap()[buildWatchKey(show, seasonNumber, getCanonicalEpisodeNumber(season.episodes[1], 2))] = { watched: true, progress: 95 };
    return likelyEpisodeSelection(show, seasons).episodeIndex;
  });
  check("watch history: episode 2 watched means episode 3 is prepared", pick === 2, `index ${pick}`);
  await page.context().close();
}

// The list moves under a resting pointer; only the viewer's own movement counts.
async function restingPointer() {
  const page = await open();
  await page.waitForSelector(rows, { timeout: 40000 });
  await page.waitForFunction(() => window.SmartPreload.report().streamReady > 0, null, { timeout: 15000 });
  await sleep(1500);
  const box = await page.locator(rows).nth(1).boundingBox();
  await page.mouse.move(box.x + 40, box.y - 400 > 0 ? box.y - 400 : 2);
  const before = (await report(page)).streamStarted;
  await page.evaluate((y) => { document.querySelector("#episodeList").style.transform = `translateY(${y}px)`; }, (box.y - 400 > 0 ? box.y - 400 : 2) - box.y - 20);
  await sleep(1000);
  check("rows sliding under a resting pointer prepare nothing", (await report(page)).streamStarted === before);
  await page.evaluate(() => { document.querySelector("#episodeList").style.transform = ""; });
  await page.locator(rows).nth(1).hover();
  await page.evaluate(() => renderEpisodeList(state.activeShow));
  await sleep(700);
  check("a redraw does not lose the episode being pointed at", (await report(page)).streamStarted === before + 1);
  await page.context().close();
}

async function limits() {
  const saver = await open({}, `/anime/${slug}?preload=1`, () => Object.defineProperty(Navigator.prototype, "connection", { get: () => ({ saveData: true, effectiveType: "4g", downlink: 10 }) }));
  await saver.waitForSelector(rows, { timeout: 40000 });
  await saver.locator(rows).nth(1).hover();
  await sleep(2500);
  const s = await report(saver);
  check("data saver: nothing is prepared", s.streamStarted === 0 && s.detailStarted === 0);
  await saver.context().close();
}

async function killSwitch() {
  const page = await open({}, `/anime/${slug}?preload=0`);
  await page.waitForSelector(rows, { timeout: 40000 });
  await page.locator(rows).nth(1).hover();
  await sleep(2500);
  const r = await report(page);
  check("?preload=0 turns it off", !r.enabled && r.streamStarted === 0);
  await page.locator(rows).nth(1).click();
  check("and playback still works", await playing(page));
  await page.context().close();
}

const guard = (name, run) => run().catch((error) => check(`${name} completed`, false, String(error.message).split("\n")[0]));
// Alone: its pointer steps are shorter than the dwell only on an unloaded machine.
await guard("switching", switching);
await Promise.all([guard("keyboard", keyboard), guard("touch", touch)]);
await Promise.all([guard("history", history), guard("limits", limits), guard("resting pointer", restingPointer), guard("kill switch", killSwitch)]);
await browser.close();
process.exitCode = failed ? 1 : 0;
