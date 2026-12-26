// Timeline preview checks in real Chrome with neutral colour-block media:
// red 0-20 s, green 20-40, blue 40-60, yellow 60-80. Proves that previews show
// the pointed moment, for MP4 and HLS, by mouse and touch but not by arrow keys, that the
// playing video is never sought, and that previews yield to playback.
//   PLAYWRIGHT_MODULE=... CHECK_ORIGIN=http://localhost:4173 \
//   CHECK_FIXTURES=.cache/v1072-fixtures node scripts/browser-check-timeline.mjs out-dir
// Fixtures (ffmpeg): concat four 20 s lavfi color sources (640x360, 24 fps) with a
// sine track into blocks.mp4 (libx264 -g 96 -movflags +faststart); remux with
// -c copy to blocks-tail.mp4 and to ts.m3u8 (-f hls -hls_time 8 -hls_playlist_type
// vod); aes.m3u8 the same with -hls_key_info_file; encode av1.m3u8 with libaom-av1 -g 96 and -hls_segment_type fmp4.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href);
const origin = process.env.CHECK_ORIGIN || "http://localhost:4173";
const fixtures = process.env.CHECK_FIXTURES || ".cache/v1072-fixtures";
const metadata = process.env.CHECK_METADATA || ".cache/v1068-fixtures";
const outDir = process.argv[2] || ".cache/v1072-check";
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failed = 0, passed = 0;
const check = (name, ok, detail = "") => { ok ? passed += 1 : failed += 1; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${detail})` : ""}`); };
const browser = await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
const TYPES = { ".mp4": "video/mp4", ".m4s": "video/mp4", ".ts": "video/mp2t", ".m3u8": "application/vnd.apple.mpegurl", ".vtt": "text/vtt", ".jpg": "image/jpeg", ".key": "application/octet-stream" };
const COLOURS = { red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], yellow: [255, 255, 0] };

async function open(file, { context: options = {}, ranges = true, init, query = "" } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, serviceWorkers: "block", ...options });
  // Chrome's own estimate drops to 3g while several pages load at once.
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "connection", { configurable: true, get: () => ({ saveData: false, effectiveType: "4g", downlink: 10, addEventListener() {} }) }));
  if (init) await context.addInitScript(init);
  await context.addInitScript(() => {
    window.__seeks = 0;
    document.addEventListener("seeking", () => { window.__seeks += 1; }, true);
  });
  const media = [];
  await context.route(`${origin}/__fixture/**`, async (route) => {
    const name = path.basename(new URL(route.request().url()).pathname);
    const dir = fs.existsSync(path.join(fixtures, name)) ? fixtures : metadata;
    const body = fs.readFileSync(path.join(dir, name));
    const contentType = TYPES[path.extname(name)];
    const range = ranges && /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || "");
    media.push({ name, range: route.request().headers().range || "", at: Date.now() });
    if (!range) return route.fulfill({ status: 200, contentType, headers: ranges ? { "accept-ranges": "bytes" } : {}, body });
    const end = Math.min(range[2] ? Number(range[2]) : body.length - 1, body.length - 1);
    return route.fulfill({ status: 206, contentType, headers: { "accept-ranges": "bytes", "content-range": `bytes ${range[1]}-${end}/${body.length}` }, body: body.subarray(Number(range[1]), end + 1) });
  });
  const page = await context.newPage();
  page.problems = [];
  page.media = media;
  page.on("pageerror", (error) => page.problems.push(error.message));
  const type = file.endsWith(".m3u8") ? "m3u8" : "mp4";
  await page.goto(`${origin}/player/player.html?src=${encodeURIComponent(`${origin}/__fixture/${file}`)}&type=${type}&title=Neutral&episode=Fixture${query}`);
  await page.waitForFunction(() => document.querySelector("video")?.currentTime > 1, null, { timeout: 25000 });
  await page.evaluate(() => document.querySelector(".art-video-player").classList.add("art-control-show"));
  page.bar = await page.locator(".art-control-progress").boundingBox();
  return page;
}
const debug = (page) => page.evaluate(() => window.__ZENKAI_PREVIEW_DEBUG__());
const pointAt = (page, seconds) => page.mouse.move(page.bar.x + page.bar.width * (seconds / 80), page.bar.y + page.bar.height / 2);
// The exact frame, not the nearest one shown while it is read.
const settled = (page) => page.waitForFunction(() => !window.__ZENKAI_PREVIEW_DEBUG__().busy, null, { timeout: 8000, polling: 50 }).catch(() => {});
async function colourShown(page, timeout = 6000) {
  const shown = await page.waitForFunction(() => document.querySelector(".ztv-timeline-preview.has-image:not([hidden])"), null, { timeout }).then(() => true, () => false);
  if (!shown) return "no image";
  return page.evaluate(async (colours) => {
    const url = /url\("([^"]+)"\)/.exec(getComputedStyle(document.querySelector(".ztv-timeline-thumb")).backgroundImage)[1];
    const image = new Image(); image.src = url; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
    const pen = canvas.getContext("2d"); pen.drawImage(image, 0, 0, 1, 1);
    const [r, g, b] = pen.getImageData(0, 0, 1, 1).data;
    return Object.entries(colours).map(([name, c]) => [name, Math.hypot(r - c[0], g - c[1], b - c[2])]).sort((x, y) => x[1] - y[1])[0][0];
  }, COLOURS);
}

async function format(label, file) {
  const page = await open(file);
  const seeks = await page.evaluate(() => window.__seeks);
  const seen = [];
  for (const [seconds, want] of [[70, "yellow"], [50, "blue"], [30, "green"], [10, "red"]]) {
    await pointAt(page, seconds);
    await sleep(250);
    await settled(page);
    await sleep(60);
    const got = await colourShown(page);
    seen.push(got === want ? "ok" : `${seconds}s ${got}`);
  }
  const stats = await debug(page);
  check(`${label}: four hovered moments show their own frames`, seen.every((x) => x === "ok"), `${seen.join(", ")}; ${stats.made} made, ${stats.warmed} prepared, ${Math.round(stats.bytes / 1024)} KB, last ${stats.lastMs} ms`);
  const card = await page.evaluate(() => { const box = document.querySelector(".ztv-timeline-thumb").getBoundingClientRect(); return { ratio: box.width / box.height, time: document.querySelector(".ztv-timeline-time").textContent, playing: !document.querySelector("video").paused }; });
  check(`${label}: 16:9 card with its timestamp`, Math.abs(card.ratio - 16 / 9) < 0.05 && /^0:(09|1[01])$/.test(card.time), JSON.stringify(card));
  check(`${label}: the card is not dimmed by the control bar`, await page.evaluate(() => Number(getComputedStyle(document.querySelector(".ztv-timeline-preview")).zIndex) > Number(getComputedStyle(document.querySelector(".art-bottom")).zIndex)));
  check(`${label}: the playing video was never sought or paused`, await page.evaluate(() => window.__seeks) === seeks && card.playing);
  await pointAt(page, 70); await sleep(300);
  check(`${label}: a second look reads nothing`, (await debug(page)).made === stats.made && await colourShown(page) === "yellow");
  await page.screenshot({ path: `${outDir}/${label.replace(/\W+/g, "-")}.png` });
  check(`${label}: no page errors`, !page.problems.length, page.problems[0] || "");
  await page.context().close();
}

async function sweep() {
  const page = await open("blocks.mp4");
  for (let s = 2; s <= 78; s += 2) { await pointAt(page, s); await sleep(12); }
  await sleep(800);
  const stats = await debug(page);
  check("sweeping the whole bar reads only a few frames", stats.made + stats.failed <= 4 && stats.warmed <= 64, `${stats.made} made, ${stats.warmed} prepared`);
  await settled(page); await sleep(60);
  check("and ends on the right one", await colourShown(page) === "yellow");
  await page.context().close();
}

async function zone() {
  const page = await open("blocks.mp4");
  await page.mouse.move(600, 300); await sleep(500);
  page.bar = await page.locator(".art-control-progress").boundingBox();
  await pointAt(page, 50); await colourShown(page);
  const lost = [];
  for (let dy = -13; dy <= page.bar.height + 3; dy += 2) {
    await page.mouse.move(page.bar.x + page.bar.width * 0.6 + (dy & 1), page.bar.y + dy); await sleep(260);
    if (await page.evaluate(() => document.querySelector(".ztv-timeline-preview").hidden || !document.querySelector(".ztv-timeline-preview").classList.contains("has-image"))) lost.push(dy);
  }
  check("the picture stays anywhere around the line", !lost.length, lost.join());
  check("there is only one time label", await page.evaluate(() => getComputedStyle(document.querySelector(".art-progress-tip")).display === "none"));
  await page.mouse.move(600, 200); await sleep(400);
  check("and it goes away when the pointer leaves", await page.evaluate(() => document.querySelector(".ztv-timeline-preview").hidden));
  await page.mouse.click(page.bar.x + page.bar.width * 0.6, page.bar.y - 10); await sleep(500);
  const at = await page.evaluate(() => document.querySelector("video").currentTime);
  check("a click there seeks to that time", Math.abs(at - 48) < 3, at.toFixed(1));
  const covered = await page.evaluate(() => [...document.querySelectorAll(".art-controls .art-control")].filter((node) => { const box = node.getBoundingClientRect(); return box.width && !node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + 4)); }).length);
  check("the wider zone does not cover the buttons", covered === 0, covered);
  await page.context().close();
}

async function drag() {
  const page = await open("av1.m3u8");
  await page.mouse.move(600, page.bar.y - 60); await sleep(900);
  const before = await page.evaluate(() => window.__seeks);
  await pointAt(page, 10); await page.mouse.down();
  const empty = [];
  for (let s = 10; s <= 70; s += 1) {
    await pointAt(page, s); await sleep(20);
    if (await page.evaluate(() => { const c = document.querySelector(".ztv-timeline-preview"); return c.hidden || !c.classList.contains("has-image"); })) empty.push(s);
  }
  check("dragging never shows an empty picture", !empty.length, empty.join());
  const mid = await page.evaluate(() => ({ seeks: window.__seeks, t: document.querySelector("video").currentTime, playing: !document.querySelector("video").paused }));
  check("the video plays on untouched during the drag", mid.seeks === before && mid.playing && mid.t < 20, JSON.stringify(mid));
  await page.mouse.up(); await sleep(700);
  const end = await page.evaluate(() => ({ seeks: window.__seeks, t: document.querySelector("video").currentTime }));
  check("letting go seeks exactly once, to that time", end.seeks === before + 1 && Math.abs(end.t - 70) < 3, JSON.stringify(end));
  await pointAt(page, 30); await page.mouse.down(); await page.mouse.move(page.bar.x + page.bar.width * 0.25, 250, { steps: 5 }); await page.mouse.up(); await sleep(700);
  const off = await page.evaluate(() => document.querySelector("video").currentTime);
  check("letting go away from the bar works too", Math.abs(off - 20) < 3, off.toFixed(1));
  await page.keyboard.press("ArrowRight"); await sleep(500);
  check("keys still work after using the timeline", await page.evaluate(() => document.querySelector("video").currentTime) > off + 8);
  await page.context().close();
}

async function instant() {
  const page = await open("av1.m3u8");
  await page.mouse.move(600, page.bar.y - 60); await sleep(200); await page.mouse.move(610, page.bar.y - 60);
  await page.waitForFunction(() => { const s = window.__ZENKAI_PREVIEW_DEBUG__(); return s.warmed > 3 && !s.busy; }, null, { timeout: 8000 }).catch(() => {});
  page.bar = await page.locator(".art-control-progress").boundingBox();
  const times = [];
  for (const s of [70, 12, 48, 25]) {
    const from = Date.now(); await pointAt(page, s);
    await page.waitForFunction((want) => { const c = document.querySelector(".ztv-timeline-preview"); return c.classList.contains("has-image") && !c.hidden && c.textContent.includes(want); }, s >= 60 ? "1:" : ":" + String(s - 1).slice(0, 1), { timeout: 5000, polling: 10 }).catch(() => {});
    times.push(Date.now() - from);
  }
  check("once the pointer nears the timeline, pictures appear at once", Math.max(...times) < 150, times.join("/") + " ms");
  await page.context().close();
}

async function touch() {
  const page = await open("av1.m3u8", { context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
  const cdp = await page.context().newCDPSession(page);
  const at = (s) => [{ x: page.bar.x + page.bar.width * (s / 80), y: page.bar.y + page.bar.height / 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(15) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(50) });
  await colourShown(page); await settled(page); await sleep(60);
  const got = await colourShown(page);
  check("phone: dragging the bar shows the frame under the finger", got === "blue", got);
  const fits = await page.evaluate(() => { const box = document.querySelector(".ztv-timeline-preview").getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.top >= 0; });
  check("phone: the card stays on screen", fits);
  await page.screenshot({ path: `${outDir}/phone.png` });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(700);
  const landed = await page.evaluate(() => document.querySelector("video").currentTime);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(15) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(60) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(900);
  const flick = await page.evaluate(() => document.querySelector("video")?.currentTime ?? -1);
  check("phone: a quick flick seeks instead of leaving the player", Math.abs(flick - 60) < 3, flick.toFixed(1));
  check("phone: lifting the finger seeks to that time", Math.abs(landed - 50) < 3, landed.toFixed(1));
  await page.context().close();
}

async function remote() {
  const page = await open("av1.m3u8", { context: { viewport: { width: 1920, height: 1080 }, userAgent: "Mozilla/5.0 (Linux; Android 12; SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36" } });
  await page.mouse.move(5, 5);
  await page.evaluate(() => {
    window.__cardShown = 0;
    const look = () => { const c = document.querySelector(".ztv-timeline-preview"); if (c && !c.hidden) window.__cardShown += 1; requestAnimationFrame(look); };
    look();
  });
  for (let i = 0; i < 3; i += 1) { await page.keyboard.press("ArrowRight"); await sleep(120); }
  await sleep(1500);
  const quiet = await page.evaluate(() => ({ shown: window.__cardShown, made: window.__ZENKAI_PREVIEW_DEBUG__().made }));
  check("TV remote / arrow keys: no picture card, and none is read", quiet.shown === 0 && quiet.made === 0, JSON.stringify(quiet));
  const at = await page.evaluate(() => document.querySelector("video").currentTime);
  check("TV remote: the seek itself still lands", at > 29 && at < 40, at.toFixed(1));
  await pointAt(page, 70);
  const hover = await colourShown(page);
  check("the mouse still shows pictures after the arrow keys", hover !== "no image", hover);
  await page.keyboard.press("ArrowRight"); await sleep(150);
  check("an arrow key puts away a card the mouse left open", await page.evaluate(() => document.querySelector(".ztv-timeline-preview").hidden));
  // The controls are up: nothing they bring may shade the picture.
  const shade = await page.evaluate(() => [".art-bottom", ".ztv-player-topbar"].map((q) => { const c = getComputedStyle(document.querySelector(q)); return `${c.backgroundImage} ${c.backgroundColor}`; }));
  check("the controls do not darken the picture", shade.every((x) => x === "none rgba(0, 0, 0, 0)"), shade.join(" | "));
  await page.context().close();
}

async function published() {
  const page = await open("blocks.mp4", { query: `&thumbnails=${encodeURIComponent("/__fixture/thumbs.vtt")}` });
  await pointAt(page, 10);
  const shown = await page.waitForFunction(() => document.querySelector(".ztv-timeline-preview.has-image:not([hidden])"), null, { timeout: 5000 }).then(() => true, () => false);
  const stats = await debug(page);
  check("a published thumbnail track is used first, with no frame extraction", shown && stats.made === 0 && page.media.some((m) => m.name === "sprite.jpg"));
  await page.context().close();
}

async function yields() {
  const cases = [
    ["data saver", { init: () => Object.defineProperty(Navigator.prototype, "connection", { get: () => ({ saveData: true, effectiveType: "4g", downlink: 10, addEventListener() {} }) }) }],
    ["3G", { init: () => Object.defineProperty(Navigator.prototype, "connection", { get: () => ({ saveData: false, effectiveType: "3g", downlink: 1.2, addEventListener() {} }) }) }],
    ["a short playback buffer", { init: () => { const real = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "buffered"); Object.defineProperty(HTMLMediaElement.prototype, "buffered", { get() { const r = real.get.call(this); if (!window.__starve) return r; const now = this.currentTime; return { length: 1, start: () => Math.max(0, now - 1), end: () => now + 4 }; } }); } }]
  ];
  await Promise.all(cases.map(async ([name, options]) => {
    const page = await open("blocks.mp4", options);
    await page.evaluate(() => { window.__starve = true; });
    await pointAt(page, 70); await sleep(1500);
    const stats = await debug(page);
    const card = await page.evaluate(() => ({ image: document.querySelector(".ztv-timeline-preview").classList.contains("has-image"), time: document.querySelector(".ztv-timeline-time").textContent }));
    check(`${name}: timestamp only, nothing read`, stats.bytes === 0 && !stats.busy && !card.image && /^1:(09|10)$/.test(card.time), JSON.stringify(card));
    if (name.startsWith("a short")) {
      await page.evaluate(() => { window.__starve = false; });
      check("and the frame arrives once the buffer recovers", await colourShown(page) === "yellow");
    }
    await page.context().close();
  }));
}

// Chrome's estimate can read low while the episode loads far faster than it plays.
async function lowEstimate() {
  const page = await open("blocks.mp4", { init: () => Object.defineProperty(Navigator.prototype, "connection", { get: () => ({ saveData: false, effectiveType: "4g", downlink: 1.2, addEventListener() {} }) }) });
  await page.evaluate(() => { const post = Worker.prototype.postMessage; window.__busiest = 0; let open = 0; const seen = new WeakSet(); Worker.prototype.postMessage = function (m, ...rest) { if (!seen.has(this)) { seen.add(this); this.addEventListener("message", () => { open -= 1; }); } if (m?.id) { open += 1; setTimeout(() => { window.__busiest = Math.max(window.__busiest, open); }); } return post.call(this, m, ...rest); }; });
  await pointAt(page, 70);
  await page.waitForFunction(() => window.__ZENKAI_PREVIEW_DEBUG__().made > 0, null, { timeout: 2500, polling: 50 }).catch(() => {});
  await sleep(100);
  check("a low speed estimate with a healthy buffer still shows the frame", await colourShown(page) === "yellow");
  await sleep(1500);
  const busiest = await page.evaluate(() => window.__busiest);
  check("and reads one picture at a time", busiest === 1, busiest);
  await page.context().close();
}

async function unreadable() {
  const page = await open("blocks-tail.mp4", { ranges: false });
  await pointAt(page, 70); await sleep(1500);
  const stats = await debug(page);
  const card = await page.evaluate(() => { const node = document.querySelector(".ztv-timeline-preview"); return { hidden: node.hidden, cls: node.className, time: node.querySelector(".ztv-timeline-time").textContent }; });
  check("a host without byte ranges falls back to the timestamp", stats.made === 0 && !card.hidden && !/has-image|is-loading/.test(card.cls) && Boolean(card.time), `${stats.off || "retrying"}, ${Math.round(stats.bytes / 1024)} KB`);
  check("and playback is unaffected", await page.evaluate(() => { const v = document.querySelector("video"); return !v.paused && !v.error; }));
  await page.context().close();
}

const guard = (name, run) => run().catch((error) => check(`${name} completed`, false, String(error.message).split("\n")[0]));
await Promise.all([guard("mp4", () => format("MP4", "blocks.mp4")), guard("mp4 tail", () => format("MP4 with its index at the end", "blocks-tail.mp4")), guard("ts", () => format("HLS MPEG-TS", "ts.m3u8")), guard("aes", () => format("HLS AES-128", "aes.m3u8")), guard("av1", () => format("HLS AV1", "av1.m3u8"))]);
await Promise.all([guard("touch", touch), guard("remote", remote), guard("published", published)]);
await guard("sweep", sweep);
await Promise.all([guard("zone", zone), guard("instant", instant), guard("drag", drag)]);
await Promise.all([guard("yields", yields), guard("low estimate", lowEstimate), guard("unreadable", unreadable)]);
await browser.close();
console.log(`${passed}/${passed + failed} passed`);
process.exitCode = failed ? 1 : 0;
