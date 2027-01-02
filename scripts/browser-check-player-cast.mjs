// Manual browser check for casting in the player, run against the local dev
// server (node animetv-local.js). It replaces Google's cast_sender.js with
// scripts/fixtures/fake-cast-sender.js, so the REAL player code drives a modelled
// receiver: the official launcher, no custom panel, next-episode handoff, bounded
// recovery and disconnect. Timeline previews: browser-check-timeline.mjs.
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
  + `&title=${encodeURIComponent("Neutral Fixture")}&episode=${encodeURIComponent(`Episode ${episode}`)}&episodeKey=ep${episode}&hasNext=1&series=${encodeURIComponent("Neutral Series")}&intro=30,42`
  + `&tracks=${encodeURIComponent(encodeURIComponent(JSON.stringify([{ url: `${MEDIA_HOST}/es.vtt`, label: "Español", language: "es" }])))}${extra}`;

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
  if (name.endsWith(".vtt")) return route.fulfill({ contentType: "text/vtt", headers: { "access-control-allow-origin": "*" }, body: "WEBVTT\n\n00:01.000 --> 00:30.000\nHola\n" });
  const type = { "ep.mp4": "video/mp4" }[name] || "application/octet-stream";
  serveFixture(route, path.join(fixtures, name), type);
});
await context.route(`${origin}/__cast-host.html`, (route) => route.fulfill({ contentType: "text/html", body: hostHtml }));

const page = await context.newPage();
page.setDefaultTimeout(6000);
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
const casting = () => document.querySelector(".art-video-player")?.classList.contains("ztv-is-casting");
// The player confirms a cast after three seconds of moving TV clock.
const CONFIRM_MS = 4500;
const playingOnTv = () => window.__fakeCast?.state === "PLAYING" && document.querySelector(".art-video-player")?.classList.contains("ztv-is-casting");
const notice = () => inFrame(() => document.querySelector(".art-notice-inner")?.textContent || "");
const LAUNCHER = ".art-control-chromecast google-cast-launcher";

check("player boots and plays the fixture locally", await waitFor(() => {
  const video = document.querySelector("video");
  return video && video.currentTime > 2;
}));
check("Chromium's own remote-playback route is disabled (one TV entry)", await inFrame(() => document.querySelector("video")?.disableRemotePlayback === true));
const localBefore = await inFrame(() => document.querySelector("video").currentTime);

// ── Connect
check("the bar has Google's launcher and no other cast control", await inFrame(() =>
  document.querySelectorAll(".art-control-chromecast google-cast-launcher").length === 1
  && !document.querySelector(".ztv-cast-panel, .art-control-chromecast-stop, .art-icon-cast")));
check("the launcher is visible and not covered", await inFrame((selector) => {
  document.querySelector(".art-video-player").classList.add("art-control-show");
  const node = document.querySelector(selector); const box = node.getBoundingClientRect();
  return box.width > 15 && node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
}, LAUNCHER));
await page.screenshot({ path: `${outDir}/cast-launcher.png` });
await frame().focus(LAUNCHER);
await page.keyboard.press("Enter");
check("Enter on the launcher (keyboard / remote) starts casting", await waitFor(playingOnTv));
await sleep(CONFIRM_MS);
const loadLog = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load"));
// The local copy keeps playing while the ladder prepares, so compare with
// where it was at the moment the TV was asked to load.
check("the TV starts where this device was", loadLog.length === 1 && loadLog[0][1].localAt > localBefore && Math.abs(loadLog[0][1].currentTime - loadLog[0][1].localAt) < 0.5,
  `local at load ${loadLog[0]?.[1].localAt?.toFixed(1)}s, TV ${loadLog[0]?.[1].currentTime.toFixed(1)}s`);
check("the local copy is paused while casting", await inFrame(() => document.querySelector("video").paused));
await sleep(1200);
const timeReports = await page.evaluate(() => window.reports.filter((report) => report.cmd === "time" && report.val?.casting));
check("progress reported to the app follows the TV clock", timeReports.length > 0 && timeReports.at(-1).val.position > localBefore,
  `${timeReports.length} casting status reports, last ${timeReports.at(-1)?.val.position?.toFixed(1)}s`);
check("while casting, local-only controls are hidden and the launcher stays", await inFrame(() => {
  const hidden = (selector) => { const node = document.querySelector(selector); return !node || getComputedStyle(node).display === "none"; };
  return hidden(".art-control-progress") && hidden(".art-control-time") && hidden(".art-mask") && !hidden(".art-control-chromecast") && hidden(".art-control-forward-10");
}));
await page.screenshot({ path: `${outDir}/cast-playing.png` });

// ── Remote
const remoteText = () => inFrame(() => document.querySelector(".ztv-remote:not([hidden])")?.innerText || "");
check("the picture gives way to a remote that names the TV, the series and the episode", /Living Room TV[\s\S]*Neutral Series[\s\S]*Episode 1/.test(await remoteText()), (await remoteText()).replace(/\s+/g, " ").slice(0, 120));
check("every button of the remote shows its drawing, play in the middle", await inFrame(() => {
  const drawn = [...document.querySelectorAll(".ztv-remote-keys button:not([hidden]) svg")].every((svg) => { const path = svg.querySelector("path"); const style = getComputedStyle(path); return svg.getBoundingClientRect().width > 15 && (style.fill !== "none" || style.stroke !== "none"); });
  const play = document.querySelector(".ztv-remote-play").getBoundingClientRect();
  return drawn && Math.abs(play.left + play.width / 2 - innerWidth / 2) < 2;
}));
check("the TV gets the series as its title", await inFrame(() => { const m = window.cast.framework.CastContext.getInstance().getCurrentSession().getMediaSession().media.metadata; return m.title === "Neutral Series" && /Episode 1/.test(m.subtitle); }));
const press = (selector) => frame().click(selector);
await press(".ztv-remote-play");
await sleep(150);
check("pause on the remote pauses the TV and says so", await inFrame(() => window.__fakeCast.state === "PAUSED") && /Paused/.test(await remoteText()));
await page.keyboard.press("k");
await sleep(150);
check("K resumes the TV, never the local copy", await inFrame(() => window.__fakeCast.state === "PLAYING" && document.querySelector("video").paused));
await inFrame(() => { const bar = document.querySelector(".ztv-remote-seek"); bar.value = "32"; bar.dispatchEvent(new Event("input")); bar.dispatchEvent(new Event("change")); });
await sleep(700);
check("the bar moves the TV", Math.abs(await inFrame(() => window.__fakeCast.time) - 32) < 2);
check("skip opening appears for the TV's minute", await waitFor(() => document.querySelector(".ztv-skip-layer.is-visible")));
await page.mouse.move(600, 640);
await sleep(300);
await page.screenshot({ path: `${outDir}/cast-remote.png` });
await press(".ztv-skip-btn");
await sleep(400);
check("skip opening moves the TV and leaves the local copy paused", await inFrame(() => window.__fakeCast.time >= 42 && document.querySelector("video").paused));
await inFrame(() => { const bar = document.querySelector(".ztv-remote-volume"); bar.value = "30"; bar.dispatchEvent(new Event("input")); });
await sleep(400);
check("the volume bar sets the TV's volume", await inFrame(() => window.__fakeCastLog.some((entry) => entry[0] === "volume" && entry[1] === 0.3)));
await press(".ztv-remote-mute");
check("mute reaches the TV", await inFrame(() => window.__fakeCastLog.some((entry) => entry[0] === "mute" && entry[1] === true)));
await press(".ztv-remote-mute");
await frame().selectOption(".ztv-remote-choice select", "1");
check("subtitles can be turned on for the TV", await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "tracks").at(-1)?.[1].includes(1)));
for (const [name, width, height] of [["phone", 375, 230], ["tall", 375, 760]]) {
  await page.evaluate(([w, h]) => { const f = document.getElementById("f"); f.style.width = w + "px"; f.style.height = h + "px"; }, [width, height]);
  await sleep(400);
  check(`the remote fits at ${width}x${height}`, await inFrame(() => { const box = document.querySelector(".ztv-remote"); const all = [...box.children].filter((n) => getComputedStyle(n).display !== "none").map((n) => n.getBoundingClientRect()); return all.every((r) => r.top >= 0 && r.bottom <= innerHeight - 40 && r.left >= 0 && r.right <= innerWidth) && all.at(-1).bottom <= [...document.querySelectorAll(".art-controls .art-control")].filter((n) => n.getBoundingClientRect().height).reduce((top, n) => Math.min(top, n.getBoundingClientRect().top), innerHeight) + 1; }));
  await (await page.$("#f")).screenshot({ path: `${outDir}/cast-remote-${name}.png` });
}
await page.evaluate(() => { const f = document.getElementById("f"); f.style.width = "1280px"; f.style.height = "720px"; });
await inFrame(() => document.activeElement?.blur());
await sleep(200);

// ── Reload while the TV plays
await frame().goto(frame().url());
check("after a reload the page is the TV's remote again, without loading it twice", await waitFor(() =>
  document.querySelector(".ztv-remote:not([hidden])") && !document.querySelector(".ztv-remote.is-waiting") && window.__fakeCast?.state === "PLAYING" && document.querySelector("video")?.paused)
  && await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").length === 0));

// ── Controls
const tvBefore = await inFrame(() => window.__fakeCast.time);
await page.keyboard.press("ArrowRight");
await sleep(150);
const seekLog = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "seek").at(-1));
check("+10 s from the keyboard / TV remote seeks the TV", seekLog && Math.abs(seekLog[1] - (tvBefore + 10)) < 1.2, `TV ${tvBefore?.toFixed(1)} -> ${seekLog?.[1]?.toFixed(1)}`);
await inFrame(() => window.__fakeCast.nativePlayPause());
check("pausing from Chrome's controls reaches the app", await (async () => { await sleep(1500); await inFrame(() => window.__fakeCast.nativePlayPause()); return page.evaluate(() => window.reports.some((r) => r.val?.casting && r.val.paused)); })());
const dialogs = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "nativeDialog").length);
await frame().click(LAUNCHER, { force: true });
check("the launcher opens Chrome's dialog while connected, without reloading", await inFrame((n) => window.__fakeCastLog.filter((e) => e[0] === "nativeDialog").length === n + 1 && window.__fakeCastLog.filter((e) => e[0] === "load").length === 0, dialogs));

// ── Next-episode autoplay across frames
await inFrame(() => window.__fakeCast.finish());
check("the app is told the episode completed", await (async () => {
  for (let i = 0; i < 30; i++) { if (await page.evaluate(() => window.reports.some((report) => report.cmd === "complete"))) return true; await sleep(200); }
  return false;
})());
await sleep(800);
check("the next episode's frame continues on the TV", await waitFor(() =>
  location.search.includes("episodeKey=ep2") && window.__fakeCast?.state === "PLAYING" && document.querySelector(".art-video-player")?.classList.contains("ztv-is-casting"), undefined, 25000));
const handoffLoad = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").at(-1));
check("episode 2 starts from the beginning on the TV", handoffLoad && handoffLoad[1].currentTime < 1, `start ${handoffLoad?.[1].currentTime}`);
check("episode 2's local copy stays paused", await inFrame(() => document.querySelector("video")?.paused));

// ── Bounded recovery
await sleep(CONFIRM_MS);
const beforeError = await inFrame(() => window.__fakeCast.time);
await inFrame(() => window.__fakeCast.error());
check("a receiver error reloads the episode on the TV", await waitFor(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").length >= 2 && window.__fakeCast.state === "PLAYING"));
const recoveryLoad = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").at(-1));
check("the reload resumes where the TV stopped", Math.abs(recoveryLoad[1].currentTime - beforeError) < 2, `stopped ${beforeError?.toFixed(1)}, resumed ${recoveryLoad[1].currentTime.toFixed(1)}`);
await sleep(CONFIRM_MS);
await inFrame(() => window.__fakeCast.error());
await waitFor(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").length >= 3 && window.__fakeCast.state === "PLAYING");
await sleep(CONFIRM_MS);
await inFrame(() => window.__fakeCast.error());
check("a third error within five minutes stops retrying, explains, and gives local controls back", await waitFor(() =>
  /keeps dropping/.test(document.querySelector(".art-notice-inner")?.textContent || "") && !document.querySelector(".art-video-player").classList.contains("ztv-is-casting")), await notice());
const loadsAfterLimit = await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").length);
await sleep(3000);
check("no further reloads after the limit", (await inFrame(() => window.__fakeCastLog.filter((entry) => entry[0] === "load").length)) === loadsAfterLimit);
await page.screenshot({ path: `${outDir}/cast-error.png` });

// ── Disconnect keeps the place (fresh load so playback is confirmed again)
await inFrame(() => { window.__fakeCastSpeed = 1; });
await inFrame(() => window.__fakeCast.nativeStop());
check("Chrome's Stop ends the session from the error state", await waitFor(() => !window.cast.framework.CastContext.getInstance().getCurrentSession()));

// Reconnect, play, then stop: the local player continues from the TV's place.
await frame().click(LAUNCHER, { force: true });
await waitFor(() => window.__fakeCast.state === "PLAYING");
await sleep(5000);
const tvAtStop = await inFrame(() => window.__fakeCast.time);
await inFrame(() => window.__fakeCast.nativeStop());
await sleep(600);
const localAfter = await inFrame(() => ({ time: document.querySelector("video").currentTime, paused: document.querySelector("video").paused }));
if (process.env.CHECK_DEBUG) console.log(castLines.slice(-25).join("\n"));
check("stopping the cast keeps the TV's position here, paused", localAfter.paused && Math.abs(localAfter.time - tvAtStop) < 1.5, `TV ${tvAtStop?.toFixed(1)} -> local ${localAfter.time.toFixed(1)}`);
check("local controls return when the session ends", await inFrame(() => !document.querySelector(".art-video-player").classList.contains("ztv-is-casting")));
await inFrame(() => sessionStorage.setItem("fake-cast-session", "1"));
await page.reload();
check("rejoining a session leaves the TV alone", await waitFor(() => window.cast?.framework.CastContext.getInstance().getCurrentSession()) && (await sleep(1500), await inFrame(() => window.__fakeCastLog.filter((e) => e[0] === "load").length)) === 0);
await frame().click(LAUNCHER, { force: true });
check("the first press then puts this episode on the TV", await waitFor(() => window.__fakeCastLog.filter((e) => e[0] === "load").length === 1 && window.__fakeCast.state === "PLAYING"));

check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
fs.writeFileSync(`${outDir}/results.json`, JSON.stringify(results, null, 2));
// Closing Chrome can hang on Windows; the results are already in.
await Promise.race([browser.close(), new Promise((resolve) => setTimeout(resolve, 5000))]);
const failed = results.filter((result) => !result.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
