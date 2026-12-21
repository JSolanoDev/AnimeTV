// Manual browser check for the v1068 player upgrade, run against the local dev
// server (node animetv-local.js). It replaces Google's cast_sender.js with
// scripts/fixtures/fake-cast-sender.js, so the REAL player code drives a modelled
// receiver: connect, controls, tracks, next-episode handoff, bounded recovery,
// disconnect, plus the timeline preview with and without thumbnail metadata.
// Media is a neutral ffmpeg test pattern. It proves the player's logic and UI;
// it cannot prove what a physical Chromecast does (see the TV checklist).
//
//   PLAYWRIGHT_MODULE=... CHECK_ORIGIN=http://localhost:4173 \
//   CHECK_FIXTURES=.cache/v1068-fixtures node scripts/browser-check-player-cast.mjs out-dir
import fs from "node:fs";
import path from "node:path";

const { chromium } = await import("file:///" + process.env.PLAYWRIGHT_MODULE.replace(/^\/+/, ""));
const origin = process.env.CHECK_ORIGIN || "http://localhost:4173";
const fixtures = process.env.CHECK_FIXTURES || ".cache/v1068-fixtures";
// Not localhost: the player rightly refuses to cast a URL a TV cannot reach.
const MEDIA_HOST = "https://media.fixture.test";
const outDir = process.argv[2] || ".cache/v1068-check";
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const playerUrl = (episode, extra = "") => `/player/player.html?src=${encodeURIComponent(`${MEDIA_HOST}/ep.mp4`)}&type=mp4`
  + `&title=${encodeURIComponent("Neutral Fixture")}&episode=${encodeURIComponent(`Episode ${episode}`)}&episodeKey=ep${episode}&hasNext=1${extra}`;

// A stand-in for the app page: hosts the player frame, records what it reports,
// and answers "complete" by opening the next episode in a fresh frame - the
// same thing client.js does through playAdjacentEpisode().
const hostHtml = `<!doctype html><html><body style="margin:0;background:#000">
<iframe id="f" src="${playerUrl(1)}" style="width:1280px;height:720px;border:0" allow="autoplay; fullscreen"></iframe>
<script>
  window.reports = [];
  addEventListener("message", (event) => {
    let data; try { data = JSON.parse(event.data); } catch { return; }
    if (!data || !data.vcmd) return;
    window.reports.push({ cmd: data.vcmd, val: data.val, at: Date.now() });
    if (data.vcmd === "complete" || data.vcmd === "next") {
      const frame = document.getElementById("f");
      if (!frame.src.includes("episodeKey=ep2")) setTimeout(() => { frame.src = ${JSON.stringify(playerUrl(2))}; }, 300);
    }
  });
</script></body></html>`;

// Byte ranges, as a real CDN serves them: without them Chrome cannot seek a
// progressive file at all and every seek snaps back to zero.
function serveFixture(route, file, type) {
  const body = fs.readFileSync(file);
  const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || "");
  const headers = { "access-control-allow-origin": "*", "accept-ranges": "bytes" };
  if (!range) return route.fulfill({ status: 200, contentType: type, headers, body });
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
  return route.fulfill({ status: 206, contentType: type, headers: { ...headers, "content-range": `bytes ${start}-${end}/${body.length}` }, body: body.subarray(start, end + 1) });
}

const browser = await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
const context = await browser.newContext({ viewport: { width: 1300, height: 760 } });
await context.route("https://www.gstatic.com/cv/js/sender/v1/cast_sender.js*", (route) =>
  route.fulfill({ contentType: "text/javascript", body: fs.readFileSync("scripts/fixtures/fake-cast-sender.js", "utf8") }));
for (const pattern of [`${origin}/__fixture/**`, `${MEDIA_HOST}/**`]) await context.route(pattern, (route) => {
  const name = path.basename(new URL(route.request().url()).pathname);
  const type = { "ep.mp4": "video/mp4", "sprite.jpg": "image/jpeg", "thumbs.vtt": "text/vtt" }[name] || "application/octet-stream";
  serveFixture(route, path.join(fixtures, name), type);
});
await context.route(`${origin}/__cast-host.html`, (route) => route.fulfill({ contentType: "text/html", body: hostHtml }));

const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
const castLines = [];
page.on("console", (message) => { if (/\[Cast\]|ZenkaiPlayer/.test(message.text())) castLines.push(message.text().slice(0, 200)); });
page.on("console", (message) => { if (message.type() === "error" && !/favicon|ERR_|404/.test(message.text())) pageErrors.push(message.text().slice(0, 160)); });
await page.goto(`${origin}/__cast-host.html`);
const frame = () => page.frames().find((candidate) => candidate.url().includes("/player/player.html"));
const inFrame = (fn, arg) => frame().evaluate(fn, arg);
const waitFor = async (fn, arg, timeout = 20000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try { if (await inFrame(fn, arg)) return true; } catch { /* frame swapping */ }
    await sleep(200);
  }
  return false;
};
const panelState = () => inFrame(() => document.querySelector(".ztv-cast-panel [data-cast=state]")?.textContent || "");

check("player boots and plays the fixture locally", await waitFor(() => {
  const video = document.querySelector("video");
  return video && video.currentTime > 2;
}));
check("Chromium's own remote-playback route is disabled (one TV entry)", await inFrame(() => document.querySelector("video")?.disableRemotePlayback === true));
const localBefore = await inFrame(() => document.querySelector("video").currentTime);

// ── Connect
await frame().click(".art-control-chromecast", { force: true });
check("TV confirms playback and the controller says so", await waitFor(() =>
  /^Playing on Living Room TV$/.test(document.querySelector(".ztv-cast-panel [data-cast=state]")?.textContent || "")), await panelState());
const loadLog = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load"));
// The local copy keeps playing while the ladder prepares, so compare with
// where it was at the moment the TV was asked to load.
check("the TV starts where this device was", loadLog.length === 1 && loadLog[0][1].localAt > localBefore && Math.abs(loadLog[0][1].currentTime - loadLog[0][1].localAt) < 0.5,
  `local at load ${loadLog[0]?.[1].localAt?.toFixed(1)}s, TV ${loadLog[0]?.[1].currentTime.toFixed(1)}s`);
check("the local copy is paused while casting", await inFrame(() => document.querySelector("video").paused));
check("the separate Stop control is visible once playback is confirmed", await inFrame(() => document.querySelector(".art-control-chromecast-stop")?.classList.contains("is-visible")));
await sleep(1200);
const timeReports = await page.evaluate(() => window.reports.filter((report) => report.cmd === "time" && report.val?.casting));
check("progress reported to the app follows the TV clock", timeReports.length > 0 && timeReports.at(-1).val.position > localBefore,
  `${timeReports.length} casting status reports, last ${timeReports.at(-1)?.val.position?.toFixed(1)}s`);
check("while casting, only TV-relevant local controls remain", await inFrame(() => {
  const hidden = (selector) => { const node = document.querySelector(selector); return !node || getComputedStyle(node).display === "none"; };
  const end = document.querySelector('.ztv-cast-panel [data-cast-act="end"]');
  return hidden(".art-control-progress") && hidden(".art-control-time") && hidden(".art-mask")
    && !hidden(".art-control-chromecast") && !end.disabled && getComputedStyle(end).opacity === "1";
}));
const covering = await inFrame(() => [...document.querySelectorAll(".ztv-cast-panel button:not([hidden]), .ztv-cast-panel select:not([hidden]), .ztv-cast-panel input")]
  .filter((node) => node.offsetParent)
  .map((node) => { const box = node.getBoundingClientRect(); const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return node.contains(top) ? null : `${node.dataset.castAct || node.dataset.cast} covered by ${top?.className || top?.tagName}`; })
  .filter(Boolean));
check("nothing covers the controller's controls", covering.length === 0, covering.join(", "));
if (process.env.CHECK_DEBUG) console.log(await inFrame(() => { const b = document.querySelector('.ztv-cast-panel [data-cast-act="back"]'); const s = getComputedStyle(b); return JSON.stringify({ color: s.color, opacity: s.opacity, filter: s.filter, panelOpacity: getComputedStyle(document.querySelector(".ztv-cast-panel")).opacity }); }));
await page.screenshot({ path: `${outDir}/cast-expanded.png` });

// ── Controls
const tvBefore = await inFrame(() => window.__fakeCast.time);
await page.keyboard.press("ArrowRight");
await sleep(150);
const seekLog = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "seek").at(-1));
check("+10 s from the keyboard / TV remote seeks the TV", seekLog && Math.abs(seekLog[1] - (tvBefore + 10)) < 1.2, `TV ${tvBefore?.toFixed(1)} -> ${seekLog?.[1]?.toFixed(1)}`);
check("keyboard seek shows the timeline card with a timestamp", await inFrame(() => {
  const card = document.querySelector(".ztv-timeline-preview");
  return card && !card.hidden && /^\d+:\d\d$/.test(card.querySelector(".ztv-timeline-time").textContent);
}));
await page.screenshot({ path: `${outDir}/cast-keyboard-seek-preview.png` });
await frame().click(".ztv-cast-panel .ztv-cast-main");
check("pause on TV", await waitFor(() => /^Paused on/.test(document.querySelector(".ztv-cast-panel [data-cast=state]")?.textContent || "")));
await frame().click(".ztv-cast-panel .ztv-cast-main");
check("resume on TV", await waitFor(() => /^Playing on/.test(document.querySelector(".ztv-cast-panel [data-cast=state]")?.textContent || "")));
await frame().click('.ztv-cast-panel [data-cast-act="back"]');
check("-10 s button seeks the TV", await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "seek").length >= 2));
await frame().click('.ztv-cast-panel [data-cast-act="mute"]');
check("mute toggles on the TV", await waitFor(() => window.__fakeCastLog.some((entry) => entry[0] === "mute" && entry[1] === true)));
await frame().evaluate(() => { const range = document.querySelector(".ztv-cast-volume-range"); range.value = "40"; range.dispatchEvent(new Event("change")); });
check("volume changes on the TV", await waitFor(() => window.__fakeCastLog.some((entry) => entry[0] === "volume" && Math.abs(entry[1] - 0.4) < 0.01)));
check("audio track picker lists the receiver's tracks", await inFrame(() => {
  const select = document.querySelector('.ztv-cast-panel [data-cast="audio"]');
  return select && !select.hidden && select.options.length === 2;
}));
await frame().selectOption('.ztv-cast-panel [data-cast="audio"]', "901");
check("switching audio edits the TV's active tracks", await waitFor(() => window.__fakeCastLog.some((entry) => entry[0] === "tracks" && entry[1].includes(901))));
await frame().click('.ztv-cast-panel [data-cast-act="toggle"]');
check("collapse to the mini controller", await inFrame(() => document.querySelector(".ztv-cast-panel").classList.contains("is-collapsed")));
await page.screenshot({ path: `${outDir}/cast-mini.png` });
await frame().click('.ztv-cast-panel [data-cast-act="toggle"]');

// ── Next-episode autoplay across frames
await inFrame(() => window.__fakeCast.finish());
check("the app is told the episode completed", await (async () => {
  for (let i = 0; i < 30; i++) { if (await page.evaluate(() => window.reports.some((report) => report.cmd === "complete"))) return true; await sleep(200); }
  return false;
})());
await sleep(800);
check("the next episode's frame continues on the TV", await waitFor(() =>
  location.search.includes("episodeKey=ep2") && /^Playing on/.test(document.querySelector(".ztv-cast-panel [data-cast=state]")?.textContent || ""), undefined, 25000), await panelState().catch(() => "?"));
const handoffLoad = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").at(-1));
check("episode 2 starts from the beginning on the TV", handoffLoad && handoffLoad[1].currentTime < 1, `start ${handoffLoad?.[1].currentTime}`);
check("episode 2's local copy stays paused", await inFrame(() => document.querySelector("video")?.paused));

// ── Bounded recovery
await sleep(1500);
const beforeError = await inFrame(() => window.__fakeCast.time);
await inFrame(() => window.__fakeCast.error());
check("a receiver error reloads the episode on the TV", await waitFor(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").length >= 2 && /^Playing on/.test(document.querySelector(".ztv-cast-panel [data-cast=state]")?.textContent || "")));
const recoveryLoad = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").at(-1));
check("the reload resumes where the TV stopped", Math.abs(recoveryLoad[1].currentTime - beforeError) < 2, `stopped ${beforeError?.toFixed(1)}, resumed ${recoveryLoad[1].currentTime.toFixed(1)}`);
await inFrame(() => window.__fakeCast.error());
await waitFor(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").length >= 3 && /^Playing on/.test(document.querySelector(".ztv-cast-panel [data-cast=state]")?.textContent || ""));
await inFrame(() => window.__fakeCast.error());
check("a third error within five minutes stops retrying and explains", await waitFor(() =>
  document.querySelector(".ztv-cast-panel")?.dataset.mode === "error" && /keeps dropping/.test(document.querySelector(".ztv-cast-panel [data-cast=message]")?.textContent || "")));
const loadsAfterLimit = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").length);
await sleep(3000);
check("no further reloads after the limit", (await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").length)) === loadsAfterLimit);
await page.screenshot({ path: `${outDir}/cast-error.png` });

// ── Disconnect keeps the place (fresh load so playback is confirmed again)
await inFrame(() => { window.__fakeCastSpeed = 1; });
await frame().click('.ztv-cast-panel [data-cast-act="end"]');
check("Disconnect TV ends the session from the error state", await waitFor(() => !window.cast.framework.CastContext.getInstance().getCurrentSession() && document.querySelector(".ztv-cast-panel")?.hidden));

// Reconnect, play, then stop: the local player continues from the TV's place.
await frame().click(".art-control-chromecast", { force: true });
await waitFor(() => /^Playing on/.test(document.querySelector(".ztv-cast-panel [data-cast=state]")?.textContent || ""));
await sleep(2000);
const tvAtStop = await inFrame(() => window.__fakeCast.time);
await frame().click('.ztv-cast-panel [data-cast-act="end"]');
await sleep(600);
const localAfter = await inFrame(() => ({ time: document.querySelector("video").currentTime, paused: document.querySelector("video").paused }));
if (process.env.CHECK_DEBUG) console.log(castLines.slice(-25).join("\n"));
check("stopping the cast keeps the TV's position here, paused", localAfter.paused && Math.abs(localAfter.time - tvAtStop) < 1.5, `TV ${tvAtStop?.toFixed(1)} -> local ${localAfter.time.toFixed(1)}`);
check("the controller disappears when the session ends", await inFrame(() => document.querySelector(".ztv-cast-panel")?.hidden));

// ── Timeline preview with metadata, by mouse
const preview = await context.newPage();
preview.on("pageerror", (error) => pageErrors.push(error.message));
await preview.goto(`${origin}${playerUrl(3, `&thumbnails=${encodeURIComponent("/__fixture/thumbs.vtt")}`)}`);
await preview.waitForFunction(() => document.querySelector("video")?.currentTime > 1, null, { timeout: 20000 });
const bar = await preview.locator(".art-control-progress").boundingBox();
await preview.mouse.move(bar.x + bar.width * 0.5, bar.y + bar.height / 2);
await sleep(200);
await preview.mouse.move(bar.x + bar.width * 0.52, bar.y + bar.height / 2);
const hovered = await preview.waitForFunction(() => document.querySelector(".ztv-timeline-preview.has-image:not([hidden])"), null, { timeout: 5000 }).then(() => true, () => false);
check("WebVTT thumbnails show a 16:9 frame from the sprite on hover", hovered);
const card = await preview.evaluate(() => {
  const thumb = document.querySelector(".ztv-timeline-thumb");
  const box = thumb.getBoundingClientRect();
  return { ratio: box.width / box.height, time: document.querySelector(".ztv-timeline-time").textContent, position: getComputedStyle(thumb).backgroundPosition, video: document.querySelector("video").currentTime };
});
check("preview card is 16:9 with a timestamp near the middle of a 40 s video", Math.abs(card.ratio - 16 / 9) < 0.05 && /^0:2\d$/.test(card.time), JSON.stringify(card));
await preview.screenshot({ path: `${outDir}/preview-thumbnail.png` });
const videoBefore = await preview.evaluate(() => document.querySelector("video").currentTime);
await preview.mouse.move(bar.x + bar.width * 0.9, bar.y + bar.height / 2);
await sleep(300);
const videoAfter = await preview.evaluate(() => document.querySelector("video").currentTime);
check("hovering never seeks the active video", videoAfter >= videoBefore && videoAfter - videoBefore < 1, `${videoBefore.toFixed(2)} -> ${videoAfter.toFixed(2)}`);

// Timestamp-only fallback: no metadata, and a touch drag.
const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
await touch.route(`${MEDIA_HOST}/**`, (route) => serveFixture(route, path.join(fixtures, "ep.mp4"), "video/mp4"));
const phone = await touch.newPage();
const phoneRequests = [];
phone.on("request", (request) => phoneRequests.push(request.url()));
await phone.goto(`${origin}${playerUrl(4)}`);
await phone.waitForFunction(() => document.querySelector("video")?.readyState >= 1, null, { timeout: 20000 });
await phone.evaluate(() => document.querySelector(".art-video-player")?.classList.add("art-control-show"));
const phoneBar = await phone.locator(".art-control-progress").boundingBox();
const cdp = await touch.newCDPSession(phone);
const point = (x) => [{ x, y: phoneBar.y + phoneBar.height / 2 }];
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(phoneBar.x + phoneBar.width * 0.2) });
await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(phoneBar.x + phoneBar.width * 0.6) });
await sleep(150);
const fallback = await phone.evaluate(() => {
  const preview = document.querySelector(".ztv-timeline-preview");
  return { shown: preview && !preview.hidden, image: preview?.classList.contains("has-image"), time: preview?.querySelector(".ztv-timeline-time")?.textContent };
});
check("without metadata a touch scrub shows the timestamp only", fallback.shown && !fallback.image && /^\d+:\d\d$/.test(fallback.time), JSON.stringify(fallback));
await phone.screenshot({ path: `${outDir}/preview-timestamp-touch.png` });
const loadedCount = phoneRequests.filter((url) => /player\.html/.test(url)).length;
check("without metadata, previewing requests nothing", loadedCount === 1 && !phoneRequests.some((url) => /\.vtt(\?|$)/.test(url)), `player.html requested ${loadedCount}x`);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
fs.writeFileSync(`${outDir}/results.json`, JSON.stringify(results, null, 2));
await browser.close();
const failed = results.filter((result) => !result.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
