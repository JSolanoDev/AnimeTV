// Choosing a server by hand, in real Chrome with real (neutral) video: the chosen server plays from where the
// viewer was, a dead one costs nothing, and the automatic order only comes back when the choice does not answer.
// One neutral title. The app's own files come from the server and the two player libraries (Artplayer, hls.js) from
// jsdelivr; every other request is answered here.
//   PLAYWRIGHT_MODULE=... CHECK_ORIGIN=http://localhost:4173 CHECK_FIXTURES=.cache/v1072-fixtures node scripts/browser-check-server-choice.mjs [case,case | 1/2]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const playwright = await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href);
const chromium = playwright.chromium || playwright.default.chromium;
const origin = new URL(process.env.CHECK_ORIGIN || "http://localhost:4173").origin;
const fixtures = process.env.CHECK_FIXTURES || ".cache/v1072-fixtures";
const film = fs.readFileSync(path.join(fixtures, "blocks.mp4")), playlist = fs.readFileSync(path.join(fixtures, "ts.m3u8"), "utf8"); // 80 s of plain colours, twice
const share = /^(\d+)\/(\d+)$/.exec(process.argv[2] || ""); // 1/2 and 2/2: halves that can run at the same time
const only = process.argv[2] && !share ? process.argv[2].split(",") : null;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const list = (n, make) => Array.from({ length: n }, (_, i) => make(i + 1));
const picture = Buffer.from("R0lGODlhAQABAIAAADNEVQAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
const phone = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
let failed = 0, passed = 0;
const check = (name, ok, detail = "") => { if (ok) passed += 1; else failed += 1; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === "" ? "" : `  (${detail})`}`); };
const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu", "--autoplay-policy=no-user-gesture-required"] });
const title = { id: "neutral-show", anilistId: 777, malId: 5, tmdbId: 42, animeAv1Slug: "neutral-show", title: "Neutral Show", romajiTitle: "Neutral Show", description: "Neutral fixture.",
  poster: "/logo-round-192.webp", image: "/logo-round-192.webp", banner: "/hero-backdrop-placeholder.webp", genres: ["Drama"], status: "FINISHED", type: "TV", format: "TV", year: 2020, aired: "2020-01-01", score: 70,
  source: "AnimeAV1", totalEpisodes: 12, anilistEpisodeCount: 12, episode: 12, episodes: [], seasons: [], seasonNumber: 1, sourceEpisodeIds: list(12, (n) => n), sourceEpisodeCount: 12,
  sourcePlayableEpisodeCount: 12, sourceInventoryChecked: true, sourceInventoryPartial: false, providerEpisodeOffset: 0, duration: 25, countryOfOrigin: "JP" };
const three = [["Alpha"], ["Beta"], ["Gamma"]];

// servers: [name, "file" (or nothing), "embed" or "hls"]. page.broken holds the names that answer 502, page.slow those whose next answer (all, with
// page.slowForNow) takes that many ms, page.stuck those that answer a check but never the player. page.noList: the provider's list is gone,
// page.listAfter: it takes that many ms. page.sign goes into the addresses of the list and page.turn into those found in a server's page, which stop working once page.turn moves on.
async function open(servers, { size = [1280, 800], touch = false, saved = 0, own = false } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, serviceWorkers: "block", ...(touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: phone } : {}) });
  const page = await context.newPage();
  Object.assign(page, { problems: [], servers, broken: new Set(), slow: new Map(), stuck: new Set(), listAfter: 0, sign: "", turn: 1 });
  page.on("pageerror", (error) => page.problems.push(error.message));
  await context.route("**/*", (route) => {
    const request = route.request(), url = new URL(request.url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const answer = async () => {
      if (request.resourceType() === "image" && (url.origin !== origin || url.pathname === "/api/image")) return route.fulfill({ status: 200, contentType: "image/gif", body: picture });
      if (url.origin !== origin) return /jsdelivr/.test(url.hostname) ? route.continue() : route.abort();
      if (url.pathname === "/service-worker.js") return route.abort();
      if (url.pathname === "/homepage-bootstrap.json" || url.pathname === "/api/catalog") return json({ ok: true, source: "Fixture", count: 1, items: [own ? { ...title, episodes: list(12, (n) => ({ number: n, episode: n, title: `Episode ${n}`, videoUrl: `/api/source?url=${encodeURIComponent(`https://media.test/e${n}-Own.mp4`)}`, server: "My Library" })) } : title] });
      if (url.pathname === "/api/health") return json({ ok: true, app: "ZenkaiTV", api: "ready" });
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname === "/api/animeav1/sources") {
        if (page.listAfter) await sleep(page.listAfter);
        if (page.noList) return json({ ok: false }, 502);
        const e = url.searchParams.get("episode"), through = (address) => page.plain ? address : `/api/source?url=${encodeURIComponent(address)}`;
        return json({ ok: true, provider: "animeav1", episodeUrl: `https://animeav1.com/media/neutral-show/${e}`, castSources: [], sources: page.servers.map(([name, kind], i) => {
          const file = `e${e}-${name}`;
          return { id: `animeav1-${e}-${i}`, label: name, provider: name, server: name, ...(kind === "embed" ? { type: "iframe", externalUrl: `https://embed.test/${file}` }
            : kind === "hls" ? { type: "hls", mimeType: "application/vnd.apple.mpegurl", container: "m3u8", videoUrl: through(`https://media.test/${file}.m3u8${page.sign}`) }
              : { type: "direct", mimeType: "video/mp4", container: "mp4", videoUrl: through(`https://media.test/${file}.mp4${page.sign}`) }) };
        }) });
      }
      if (url.pathname === "/api/resolve") return json({ ok: true, url: `https://media.test/${(url.searchParams.get("url") || "").split("/").pop()}.mp4?turn=${page.turn}`, type: "mp4" });
      if (url.pathname === "/api/source") {
        const address = url.searchParams.get("url") || "", name = address.split("/").pop().replace(/\.(mp4|m3u8|ts).*$/, "").replace(/-ts\d$/, "");
        const part = /-(ts\d)\.ts$/.exec(address)?.[1], toPlayer = Boolean(request.frame()?.parentFrame());
        if (address.includes("?turn=") && !address.endsWith(`=${page.turn}`)) return json({ ok: false }, 403);
        if (page.slow.has(name)) { const ms = page.slow.get(name); if (!page.slowForNow) page.slow.delete(name); await sleep(ms); }
        if (page.broken.has(name)) return json({ ok: false }, 502);
        if (part || address.includes(".m3u8")) {
          if (page.stuck.has(name) && toPlayer && part) return undefined;
          return part ? route.fulfill({ status: 200, contentType: "video/mp2t", body: fs.readFileSync(path.join(fixtures, `${part}.ts`)) })
            : route.fulfill({ status: 200, contentType: "application/vnd.apple.mpegurl", body: playlist.replace(/^(ts\d)\.ts$/gm, (_, n) => `/api/source?url=${encodeURIComponent(`https://media.test/${name}-${n}.ts`)}`) });
        }
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range || "");
        if (page.stuck.has(name) && !range?.[2]) return undefined; // the player asks for all of it, a check for a piece
        if (!range) return route.fulfill({ status: 200, contentType: "video/mp4", headers: { "accept-ranges": "bytes" }, body: film });
        const from = Number(range[1]), to = Math.min(range[2] ? Number(range[2]) : film.length - 1, film.length - 1);
        return route.fulfill({ status: 206, contentType: "video/mp4", headers: { "accept-ranges": "bytes", "content-range": `bytes ${from}-${to}/${film.length}` }, body: film.subarray(from, to + 1) });
      }
      return json({ ok: false }, 404);
    };
    return answer().catch(() => {}); // the page is gone
  });
  await page.addInitScript(() => { window.__toasts = []; document.addEventListener("DOMContentLoaded", () => { const keep = window.showToast; if (keep) window.showToast = (text, ...rest) => { window.__toasts.push(String(text)); return keep(text, ...rest); }; }); });
  await page.goto(`${origin}/anime/neutral-show`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#epRows .ep-row", { timeout: 25000 });
  await page.evaluate(() => new Promise((done) => { let last = performance.now(); new MutationObserver(() => { last = performance.now(); }).observe(document.querySelector("#episodeList"), { subtree: true, childList: true }); const timer = setInterval(() => { if (performance.now() - last > 700) { clearInterval(timer); done(); } }, 50); }));
  if (saved) await page.evaluate((at) => { const map = getWatchMap(), key = getWatchKey(state.activeShow, getDetailSeasons(state.activeShow)[0].episodes[4]); map[key] = { episodeKey: key, showId: "neutral-show", season: 1, episode: 5, lastPosition: at, position: at, duration: 80, progress: at / 0.8, updatedAt: Date.now() }; persistWatchMap(); }, saved);
  return page;
}

// Which server's video is in the player, and how it plays. `same`: still the player marked by keep().
const now = (page) => page.evaluate(() => { const frame = document.querySelector("#videoFrame"), inside = frame.querySelector("iframe"), video = inside?.contentDocument?.querySelector("video");
  const src = inside ? decodeURIComponent(decodeURIComponent(new URL(inside.src).searchParams.get("src") || "")) : "";
  return { server: (/\/e(\d+)-([A-Za-z0-9]+)\.(?:mp4|m3u8)/.exec(src) || []).slice(1).join(":"), at: video ? Math.round(video.currentTime * 10) / 10 : -1, playing: Boolean(video && !video.paused && video.readyState > 2), volume: video ? Math.round(video.volume * 100) / 100 : -1, rate: video?.playbackRate ?? -1,
    error: frame.querySelector(".vid-error-title")?.textContent || "", settled: (state.activeEpisode?.episode?.selectedSourceId || "") === frame.dataset.playbackSourceId, same: Boolean(inside && inside === window.__kept) }; });
const plays = (page, server, after = 0.3, ms = 20000) => page.waitForFunction(([server, after]) => { const inside = document.querySelector("#videoFrame iframe"); if (!inside) return false; const src = decodeURIComponent(decodeURIComponent(new URL(inside.src).searchParams.get("src") || "")); const video = inside.contentDocument?.querySelector("video"); return new RegExp(`/e${server.replace(":", "-")}\\.(?:mp4|m3u8)`).test(src) && video && video.currentTime > after && !video.paused; }, [server, after], { timeout: ms }).then(() => true, () => false);
const keep = (page) => page.evaluate(() => { window.__kept = document.querySelector("#videoFrame iframe"); });
const told = (page, text, ms = 12000) => page.waitForFunction((text) => document.querySelector("#videoFrame iframe")?.contentDocument?.querySelector(".art-notice-show .art-notice-inner")?.textContent.includes(text), text, { timeout: ms, polling: 50 }).then(() => true, () => false);
const toasts = (page) => page.evaluate(() => window.__toasts.join(" | "));
const start = async (page, n) => { const row = page.locator(`#epRows [data-episode-index="${n - 1}"]`); await row.scrollIntoViewIfNeeded(); await row.click(); };
// The player's own menu.
const inside = (page) => page.frameLocator("#videoFrame iframe");
const gear = async (page) => { await inside(page).locator(".art-video-player").hover({ position: { x: 300, y: 300 } }); if (!await inside(page).locator(".art-settings").isVisible()) await inside(page).locator(".art-control-setting").click(); await inside(page).locator(".art-settings").waitFor({ timeout: 5000 }); };
const row = (page) => inside(page).locator('.art-setting-item[data-name="ztv-server"]');
const value = async (page) => { await gear(page); const text = await row(page).locator(".art-setting-item-right-tooltip").innerText({ timeout: 5000 }).catch(() => "(no row)"); await inside(page).locator(".art-control-setting").click(); return text; };
const press = async (page, name) => { await gear(page); await row(page).click({ timeout: 5000 }); await inside(page).locator(".art-setting-panel.art-current .art-setting-item", { hasText: name }).last().click({ timeout: 5000 }); };
const fromPlayer = async (page, command, data) => { const frame = await (await page.$("#videoFrame iframe")).contentFrame(); await frame.evaluate(([command, data]) => window.parent.postMessage(JSON.stringify({ vcmd: command, val: data }), "*"), [command, data]); };
// A server's proof stays good for 90 seconds. From here on this one has to be checked again, which takes that many ms.
const stale = (page, name, ms = 0) => { if (ms) page.slow.set(`e5-${name}`, ms); return page.evaluate((name) => { playbackSourceHealthCache.clear(); state.activeEpisode.episode.sourceOptions.forEach((source) => { if (source.label.includes(name)) source.verifiedAt = 0; }); }, name); };
const chosen = (page) => page.evaluate(() => [...viewerServers.values()].map((pick) => getEpisodePlaybackSources(state.activeEpisode.episode).find((source) => source.id === pick.id)?.label || pick.id).join(", "));
const idOf = (page, name) => page.evaluate((name) => getEpisodePlaybackSources(state.activeEpisode.episode).find((source) => source.label.includes(name))?.id, name);
// The page's own list.
const openList = async (page) => { await page.evaluate(() => showSourcePickerPanel()); await page.waitForSelector(".side-source-picker [data-player-source]", { state: "attached", timeout: 10000 }); await sleep(200); };
const pick = async (page, name) => { const id = await page.evaluate((name) => [...document.querySelectorAll(".side-source-picker [data-player-source]")].map((b) => b.dataset.playerSource).find((id) => id.includes(`-${name.toLowerCase()}-`)), name); await page.locator(`.side-source-picker [data-player-source="${id}"]`).click({ timeout: 5000 }); };
const louder = async (page) => { await inside(page).locator("video").evaluate((video) => { video.volume = 0.42; video.playbackRate = 1.25; }); await sleep(1300); };
const asSet = (state) => state.volume === 0.42 && state.rate === 1.25;
const near = (before, after, late = 6) => after.at >= before.at - 1.5 && after.at < before.at + late;
const saved = (page) => page.evaluate(() => getWatchMap()[getWatchKey(state.activeShow, getDetailSeasons(state.activeShow)[0].episodes[4])]?.lastPosition ?? null);
const tv = (page, on) => inside(page).locator(".art-video-player").evaluate((node, on) => node.classList.toggle("ztv-is-casting", on), on);
const errorScreen = (page) => page.waitForSelector(".vid-error-title", { timeout: 30000 });
const toldBelow = (page, text) => page.waitForFunction((text) => window.__toasts.some((entry) => entry.includes(text)), text, { timeout: 12000 }).then(() => true, () => false);
// Every server is dead and the viewer is back at the list; then they all answer again.
const deadThenList = async (page) => { ["Alpha", "Beta", "Gamma"].forEach((name) => page.broken.add(`e5-${name}`)); await start(page, 5); await errorScreen(page); await page.locator("[data-try-another]").click(); await page.waitForSelector(".side-source-picker"); await sleep(300); };
const rows = (page) => page.evaluate(() => [...document.querySelectorAll(".side-source-picker .source-picker-option-found")].map((node) => ({ id: node.dataset.playerSource, text: node.innerText.replace(/\s+/g, " ") })));
// A check of this server that ends well, but not before that many ms.
const checksSlowly = (page, ms) => page.evaluate((ms) => { const check = window.checkViewerServer; window.checkViewerServer = async (...all) => { const found = await check(...all); await wait(ms); return found; }; }, ms);
const focused = (page) => inside(page).locator("body").evaluate(() => { const at = document.activeElement; return `${at.className} ${(at.innerText || "").replace(/\s+/g, " ").trim()}`; });
const tabTo = async (page, what) => { for (let i = 0; i < 14; i += 1) { await page.mouse.move(400 + i * 4, 300); await page.keyboard.press("Tab"); if (what.test(await focused(page))) return true; } return false; };

const cases = {
  // ── The player's menu ──
  "from the menu": async (page, ok) => {
    await start(page, 5); ok("the first server starts by itself", await plays(page, "5:Alpha", 3), JSON.stringify(await now(page)));
    ok("the row names it", /Alpha/.test(await value(page)));
    await inside(page).locator("video").evaluate((video) => { video.volume = 0.42; video.playbackRate = 1.25; }); await sleep(1300);
    const before = await now(page); await press(page, "Beta");
    ok("the chosen server plays", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
    const after = await now(page); ok("from where the viewer was", after.at >= before.at - 1.5 && after.at < before.at + 6, `${before.at} -> ${after.at}`);
    await sleep(1200); const later = await now(page); ok("with the same volume and speed", later.volume === 0.42 && later.rate === 1.25, JSON.stringify(later));
    ok("the row names the new one", /Beta/.test(await value(page)), await value(page));
    await fromPlayer(page, "next"); ok("the next episode follows the automatic order again", await plays(page, "6:Alpha"), JSON.stringify(await now(page)));
    await page.evaluate(() => playAdjacentEpisode("previous")); ok("back on that episode the choice still stands", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
  },
  "while the chosen one is checked": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 2); await keep(page); await stale(page, "Beta", 3500); await press(page, "Beta"); ok("the viewer sees it", await told(page, "Checking"));
    await sleep(700); const during = await now(page); ok("the video goes on", during.same && during.playing && during.server === "5:Alpha", JSON.stringify(during)); ok("the row says so", /Checking/.test(await value(page)));
    ok("then it plays", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
  },
  "a dead one": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 2); await keep(page); page.broken.add("e5-Beta"); await stale(page, "Beta"); const before = await now(page); await press(page, "Beta");
    ok("the viewer is told", await told(page, "Beta did not respond")); await sleep(1200);
    const after = await now(page); ok("the video never stopped", after.same && after.playing && after.at > before.at, JSON.stringify(after)); ok("the row still names the one that plays", /Alpha/.test(await value(page)), await value(page));
    page.broken.clear(); await press(page, "Beta"); ok("it can be pressed again once it is back", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
  },
  "another one while the first is checked": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await stale(page, "Beta", 2500); await press(page, "Beta"); await sleep(200); await press(page, "Gamma"); ok("the last press counts", await plays(page, "5:Gamma"), JSON.stringify(await now(page)));
    await keep(page); await sleep(3500); const later = await now(page); ok("and the first does not come back", later.same && later.server === "5:Gamma" && later.settled, JSON.stringify(later));
  },
  "back to the one that plays": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await keep(page); await stale(page, "Beta", 2500); await press(page, "Beta"); await sleep(200); await press(page, "Alpha"); ok("the check is dropped", /Alpha/.test(await value(page)), await value(page));
    await sleep(3500); const later = await now(page); ok("and nothing changes", later.same && later.playing, JSON.stringify(later));
  },
  "the current one dies meanwhile": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 4); const before = await now(page); page.slowForNow = true; await stale(page, "Beta", 5000); await press(page, "Beta"); await sleep(200); await fromPlayer(page, "error", {});
    ok("a backup takes over", await plays(page, "5:Gamma", 0.3, 3400), JSON.stringify(await now(page))); page.slow.clear(); ok("then the chosen one", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
    const after = await now(page); ok("from where the viewer was", after.at >= before.at - 1.5 && after.at < before.at + 9, `${before.at} -> ${after.at}`);
  },
  "a chosen one that dies while it plays": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await press(page, "Beta"); await plays(page, "5:Beta", 1); const before = await now(page); page.broken.add("e5-Beta"); page.noList = true; await fromPlayer(page, "error", {});
    ok("the one before it plays again", await plays(page, "5:Alpha"), JSON.stringify(await now(page))); const after = await now(page); ok("from where the viewer was", after.at >= before.at - 1.5 && after.at < before.at + 4, `${before.at} -> ${after.at}`);
    ok("the viewer is told", /Back to the previous one/.test(await toasts(page)), await toasts(page)); ok("and the choice is over", !(await chosen(page)).includes("Beta"), await chosen(page));
  },
  "a chosen one that never starts": async (page, ok) => {
    page.stuck.add("e5-Beta"); await start(page, 5); await plays(page, "5:Alpha", 3); await inside(page).locator("video").evaluate((video) => { video.volume = 0.42; video.playbackRate = 1.25; }); await sleep(1300); page.noList = true;
    const before = await now(page); await press(page, "Beta"); await page.waitForFunction(() => window.__toasts.some((text) => /Back to the previous one/.test(text)), null, { timeout: 15000 }).catch(() => {}); ok("the viewer is told", /Back to the previous one/.test(await toasts(page)), await toasts(page));
    ok("the one before it plays again", await plays(page, "5:Alpha", 0.3, 5000), JSON.stringify(await now(page))); await sleep(1200); const after = await now(page); ok("from where the viewer was", after.at >= before.at - 1.5 && after.at < before.at + 7, `${before.at} -> ${after.at}`);
    ok("with the same volume and speed", after.volume === 0.42 && after.rate === 1.25, JSON.stringify(after)); ok("the row names it", /Alpha/.test(await value(page)), await value(page));
    page.stuck.clear(); await press(page, "Beta"); ok("and it can be pressed again", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
  },
  "leaving during the check": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await stale(page, "Beta", 2500); await press(page, "Beta"); await sleep(300); await page.evaluate(() => exitPlayerToSources()); await sleep(3800);
    ok("nothing starts afterwards", await page.evaluate(() => !document.querySelector("#videoFrame iframe") && viewerServerRequest === null), JSON.stringify(await now(page)));
  },
  "in full screen": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await inside(page).locator(".art-video-player").hover(); await inside(page).locator(".art-control-fullscreen").click(); await page.waitForFunction(() => document.fullscreenElement, null, { timeout: 5000 });
    await press(page, "Beta"); ok("it plays", await plays(page, "5:Beta"), JSON.stringify(await now(page))); ok("full screen was left first", await page.evaluate(() => !document.fullscreenElement));
  },
  "while casting": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await keep(page); await stale(page, "Beta", 2500); await press(page, "Beta"); await sleep(200); await tv(page, true); ok("a check that ends on the TV changes nothing", await told(page, "Stop casting to change the server.")); await sleep(500);
    ok("the player stays", (await now(page)).same); await sleep(2200); await gear(page).catch(() => {}); if (await row(page).isVisible().catch(() => false)) await press(page, "Gamma"); else await fromPlayer(page, "server", await idOf(page, "Gamma"));
    ok("nor does a press", await told(page, "Stop casting to change the server.")); await sleep(1500); ok("the player still stays", (await now(page)).same);
    await tv(page, false); await press(page, "Gamma"); ok("after casting it works", await plays(page, "5:Gamma"), JSON.stringify(await now(page)));
  },
  "before the video has started": async (page, ok) => {
    await start(page, 5); await page.waitForSelector("#videoFrame iframe", { timeout: 20000 }); await page.waitForFunction(() => document.querySelector("#videoFrame iframe")?.contentWindow?.Artplayer, null, { timeout: 10000 }).catch(() => {});
    await fromPlayer(page, "server", await idOf(page, "Beta")); ok("it plays", await plays(page, "5:Beta"), JSON.stringify(await now(page))); const at = (await now(page)).at; ok("from the place saved last time", at >= 39 && at < 48, String(at));
  },
  "the list": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await sleep(300); ok("one server: no row", await gear(page).then(() => row(page).count()) === 0); await inside(page).locator(".art-control-setting").click();
    await page.evaluate(() => { const episode = state.activeEpisode.episode, first = episode.sourceOptions.find((source) => /Alpha/.test(source.label)); const more = (id, label, name) => ({ ...first, id, label, videoUrl: `/api/source?url=${encodeURIComponent(`https://media.test/e5-${name}.mp4`)}` });
      episode.sourceOptions = [...episode.sourceOptions, more("animeav1-late", "AnimeAV1 - Voe (ads)", "Late"), more("animeav1-later", "AnimeAV1 - Voe", "Later"), more("animeav1-twin", "AnimeAV1 - Twin", "Alpha"), { id: "animeneon-sub-dsvplay-1", label: "AnimeNeon - dsvplay", provider: "AnimeNeon", language: first.language, type: "external", externalUrl: "https://dsvplay.com/e/1" }]; });
    await gear(page); await row(page).waitFor({ timeout: 4000 }).catch(() => {}); await row(page).click({ timeout: 4000 }).catch(() => {}); const names = (await inside(page).locator(".art-setting-panel.art-current .art-setting-item").allInnerTexts()).slice(1);
    ok("servers found later are there when the menu opens", names.length > 1, names.join(", ")); ok("no ad pages, no video twice, equal names told apart", names.join(", ") === "AnimeAV1 - Alpha, AnimeAV1 - Voe, AnimeAV1 - Voe 2", names.join(", "));
    await page.evaluate(() => postApkPlayerCommand(document.querySelector("#animePlayerFrame"), "servers", { current: "a", checking: "", servers: [{ id: "a", label: "Alpha" }, { id: "b", label: "<img src=x onerror=\"parent.__bad=1\">" }] })); await sleep(500);
    if (await row(page).isVisible()) await row(page).click(); ok("a name is only ever text", await page.evaluate(() => !window.__bad) && await inside(page).locator(".art-settings img").count() === 0 && (await inside(page).locator(".art-setting-panel.art-current").innerText()).includes("<img src=x"));
    await inside(page).locator("body").evaluate(() => document.querySelector("#retryButton, #retry, [data-retry]")?.click()); await sleep(1500); await plays(page, "5:Alpha"); ok("the row survives a restart inside the player", /Alpha/.test(await value(page)));
  },
  "on a phone": async (page, ok) => {
    const sheet = inside(page).locator(".ztv-sheet"), sheetRow = (text) => inside(page).locator(".ztv-sheet-row", { hasText: text }), more = inside(page).locator(".art-control-ztv-more"), film = inside(page).locator(".art-video-player");
    const openSheet = async () => { for (let i = 0; i < 4 && !await more.isVisible(); i += 1) { await film.tap({ position: { x: 200, y: 90 } }); await sleep(250); } await more.tap(); await sheet.waitFor({ timeout: 4000 }); };
    await start(page, 5); await plays(page, "5:Alpha", 1); await page.evaluate(() => { const episode = state.activeEpisode.episode, first = episode.sourceOptions[0]; const more = (name) => ({ ...first, id: `animeav1-${name.toLowerCase()}-1`, label: `AnimeAV1 - ${name}`, videoUrl: `/api/source?url=${encodeURIComponent(`https://media.test/e5-${name}.mp4`)}` }); episode.sourceOptions = [...episode.sourceOptions, more("Beta"), more("Gamma")]; });
    await openSheet(); await sheetRow("Server").waitFor({ timeout: 4000 }).catch(() => {}); const rows = await inside(page).locator(".ztv-sheet-row").allInnerTexts(); ok("servers found later are there when the sheet opens, first and in view", /^Server\s*AnimeAV1 - Alpha/.test(rows[0]), rows.join(" / "));
    await sheetRow("Server").tap(); await stale(page, "Beta", 3000); await sheetRow("Beta").tap(); await sleep(400); ok("a press closes the sheet", !await sheet.isVisible()); await openSheet(); ok("which says what is going on", /Checking/.test(await sheetRow("Server").innerText()), await sheetRow("Server").innerText());
    ok("it plays", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
  },
  "a list left open while a check ends": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await keep(page); page.broken.add("e5-Beta"); await stale(page, "Beta", 1800); await press(page, "Beta"); await gear(page); await row(page).click({ timeout: 5000 }); const names = () => inside(page).locator(".art-setting-panel.art-current").innerText();
    ok("it is open", /Gamma/.test(await names()), await names()); await told(page, "Beta did not respond"); await sleep(200); ok("it stays open", /Gamma/.test(await names()), await names());
    await inside(page).locator(".art-setting-panel.art-current .art-setting-item", { hasText: "Gamma" }).click({ timeout: 3000 }); ok("and the next press hits what it shows", await plays(page, "5:Gamma"), JSON.stringify(await now(page)));
  },
  "by keyboard on a wide player": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await page.locator("#videoFrame iframe").focus(); await inside(page).locator("body").evaluate(() => window.focus());
    ok("the gear can be reached", await tabTo(page, /art-control-setting/), await focused(page)); await page.keyboard.press("Enter"); await sleep(300); ok("the options open, and the picture stays clear", await inside(page).locator(".ztv-sheet-scrim").evaluate((node) => node.offsetParent !== null && getComputedStyle(node).backgroundColor === "rgba(0, 0, 0, 0)"));
    ok("the servers can be reached", await tabTo(page, /Server/), await focused(page)); await page.keyboard.press("Enter"); await sleep(200); await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); await sleep(300); ok("Escape goes back to the gear", /art-control-setting/.test(await focused(page)), await focused(page));
    await gear(page); await inside(page).locator(".art-control-setting").focus(); await page.keyboard.press("Enter"); await sleep(300); ok("a menu opened by mouse gives way", !await inside(page).locator(".art-settings").isVisible());
    await tabTo(page, /Server/); await page.keyboard.press("Enter"); await sleep(200); await tabTo(page, /Beta/); await page.keyboard.press("Enter"); ok("the chosen one plays", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
  },
  "paused during the check": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 3); await checksSlowly(page, 2000); await press(page, "Beta"); await sleep(400); await inside(page).locator("video").evaluate((video) => video.pause()); await sleep(200); const before = await now(page);
    await page.waitForFunction(() => decodeURIComponent(decodeURIComponent(document.querySelector("#videoFrame iframe")?.src || "")).includes("e5-Beta"), null, { timeout: 12000 }).catch(() => {}); await sleep(3000); const after = await now(page); ok("the chosen one waits too, where it was", after.server === "5:Beta" && !after.playing && Math.abs(after.at - before.at) < 1, JSON.stringify([before, after]));
    await inside(page).locator("video").evaluate((video) => video.play()); ok("and goes on when told to", await plays(page, "5:Beta", before.at + 0.5, 6000), JSON.stringify(await now(page)));
  },
  "paused before the press": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 2); await inside(page).locator("video").evaluate((video) => video.pause()); await sleep(200); await press(page, "Beta"); ok("the chosen one plays", await plays(page, "5:Beta", 2), JSON.stringify(await now(page)));
  },
  "one the automatic order is still checking": async (page, ok) => {
    page.slow.set("e5-Beta", 7000); await start(page, 5); await plays(page, "5:Alpha", 0.3); await fromPlayer(page, "server", await idOf(page, "Beta")); ok("it gets its full time", !await told(page, "did not respond", 5500)); ok("it plays", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
  },
  "one that has just broken": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await page.evaluate(() => { state.activeEpisode.episode._providerSourceRefreshedAt = { animeav1: Date.now() }; }); page.broken.add("e5-Alpha"); await fromPlayer(page, "error", {}); ok("a backup plays", await plays(page, "5:Beta", 0.5) || await plays(page, "5:Gamma", 0.5, 500), JSON.stringify(await now(page)));
    await keep(page); await press(page, "Alpha"); ok("it is checked, not taken at its word", await told(page, "Alpha did not respond")); ok("the backup stays", (await now(page)).same);
  },
  "an address that ran out while it played": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await press(page, "Voe"); await plays(page, "5:Voe", 1); page.turn = 2; await fromPlayer(page, "error", {}); await plays(page, "5:Alpha", 1);
    await press(page, "Voe"); ok("the page gives a new one, not the one it gave before", await plays(page, "5:Voe", 1, 12000), `${JSON.stringify(await now(page))} ${await toasts(page)}`);
  },
  "an address of the show's own": async (page, ok) => {
    const listed = () => page.evaluate(() => viewerServerMenu().servers.map((server) => server.label).join(", ")); await start(page, 5); await plays(page, "5:Alpha", 1); await press(page, "My Library"); ok("it can be chosen", await plays(page, "5:Own", 1), `${JSON.stringify(await now(page))} ${await listed()}`); await sleep(600); const before = await listed();
    await fromPlayer(page, "server", await idOf(page, "Beta")); ok("the chosen one plays", await plays(page, "5:Beta", 1), JSON.stringify(await now(page))); ok("the list keeps the show's own", /My Library/.test(before) && await listed() === before, `${before} -> ${await listed()}`);
    page.broken.add("e5-Beta"); page.noList = true; await fromPlayer(page, "error", {}); ok("and there is a way back to it", await plays(page, "5:Own", 1, 12000), `${JSON.stringify(await now(page))} ${await toasts(page)}`);
  },
  "an address found in a page that ran out": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await press(page, "Voe"); await plays(page, "5:Voe", 1); await press(page, "Alpha"); await plays(page, "5:Alpha", 1); page.turn = 2; await stale(page, "Voe");
    await press(page, "Voe"); ok("the page is asked for a new one", await plays(page, "5:Voe", 1, 12000), `${JSON.stringify(await now(page))} ${await told(page, "did not respond", 100)}`);
  },
  "the first server was dead": async (page, ok) => {
    page.plain = true; page.broken.add("e5-Alpha"); await start(page, 5); await page.waitForFunction(() => document.querySelector("#videoFrame iframe")?.contentDocument?.querySelector("video")?.currentTime > 1, null, { timeout: 20000 }); page.broken.clear(); await stale(page, "Alpha");
    await gear(page); await row(page).click({ timeout: 5000 }); const names = (await inside(page).locator(".art-setting-panel.art-current .art-setting-item").allInnerTexts()).slice(1).map((name) => name.trim()).sort(); ok("the menu has its name", names.join(", ") === "AnimeAV1 - Alpha, AnimeAV1 - Beta, AnimeAV1 - Gamma", names.join(", "));
    await inside(page).locator(".art-setting-panel.art-current .art-setting-item", { hasText: /Alpha|AnimeAV1$/ }).last().click(); ok("and plays it through the relay, as it was checked", await plays(page, "5:Alpha") && /\/api\/source/.test(await page.evaluate(() => new URL(document.querySelector("#videoFrame iframe").src).searchParams.get("src"))), JSON.stringify(await now(page)));
  },
  // hls.js reports second 0 until it plays.
  "HLS servers": async (page, ok) => {
    await start(page, 5); ok("the first one plays", await plays(page, "5:Alpha", 3)); await louder(page); const before = await now(page); await press(page, "Beta"); ok("the chosen one plays", await plays(page, "5:Beta"), JSON.stringify(await now(page))); await sleep(1200); const after = await now(page); ok("from where the viewer was, as it was set", near(before, after) && asSet(after), `${before.at} -> ${JSON.stringify(after)}`);
    page.stuck.add("e5-Gamma"); page.noList = true; await press(page, "Gamma"); ok("one that never starts gives way", await toldBelow(page, "Back to the previous one")); ok("to the one before it", await plays(page, "5:Beta", 0.2, 12000), JSON.stringify(await now(page))); await sleep(1200); const back = await now(page); ok("from the same second, as it was set", near(after, back, 9) && asSet(back), `${after.at} -> ${JSON.stringify(back)}`);
  },
  "left before it starts": async (page, ok) => {
    page.stuck.add("e5-Alpha"); await start(page, 5); await page.waitForSelector("#videoFrame iframe", { timeout: 15000 }); await sleep(1500); await page.evaluate(() => exitPlayerToSources()); await sleep(500); ok("the saved place is kept", await saved(page) === 40, String(await saved(page)));
    page.stuck.clear(); await start(page, 5); await plays(page, "5:Alpha", 0); const at = (await now(page)).at; ok("and it starts there", at >= 39 && at < 48, String(at));
  },
  "every start fails": async (page, ok) => {
    page.stuck.add("e5-Alpha"); await start(page, 5); await page.waitForSelector("#videoFrame iframe", { timeout: 15000 }); page.noList = true; page.broken.add("e5-Beta"); await stale(page, "Beta"); await errorScreen(page); ok("the saved place is kept", await saved(page) === 40, String(await saved(page)));
  },
  "messages in a narrow window": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); page.broken.add("e5-Beta"); await stale(page, "Beta"); await fromPlayer(page, "server", await idOf(page, "Beta")); await told(page, "Beta did not respond"); const text = await inside(page).locator(".art-notice-inner").boundingBox(), back = await inside(page).locator("#backButton").boundingBox();
    ok("start beside the round back button", text.x >= back.x + back.width || text.y >= back.y + back.height, JSON.stringify([text, back]));
  },
  "the 18+ side": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1);
    // The same neutral episode, treated as one of that side from here on.
    const pressed = await page.evaluate(() => { window.__sent = []; const send = window.postApkPlayerCommand; window.postApkPlayerCommand = (frame, command, data) => { window.__sent.push(command); return send(frame, command, data); };
      AdultMode.isAdultContent = () => true; const episode = state.activeEpisode.episode, source = getSelectedEpisodeSource(episode); stopActivePlayback(); renderDirectVideoPlayer(document.querySelector("#videoFrame"), source.videoUrl, episode, null, source); return playViewerServer(source.id); });
    ok("its own lists keep their own way", pressed === false); await plays(page, "5:Alpha", 1); ok("its player is sent no list", await page.evaluate(() => window.__sent.includes("hasNext") && !window.__sent.includes("servers"))); ok("and has no row", await gear(page).then(() => sleep(400)).then(() => row(page).count()) === 0);
  },
  // ── The page's own list ──
  "from the error screen": async (page, ok) => {
    ["Alpha", "Beta", "Gamma"].forEach((name) => page.broken.add(`e5-${name}`)); await start(page, 5); await page.waitForSelector(".vid-error-title", { timeout: 30000 }); ok("the button is there", await page.locator("[data-try-another]").count() === 1);
    await page.locator("[data-try-another]").click(); await page.waitForSelector(".side-source-picker"); await sleep(300); const shown = await page.locator(".side-source-picker .source-picker-option-found:visible").allInnerTexts();
    ok("the list shows every server, and which ones failed", shown.length === 3 && shown.some((text) => /Did not respond/.test(text)), shown.join(" / ").replace(/\s+/g, " "));
    await pick(page, "Beta"); await page.waitForFunction(() => window.__toasts.some((text) => /did not respond/.test(text)), null, { timeout: 12000 }).catch(() => {}); ok("a dead choice is told", /That server did not respond/.test(await toasts(page)), await toasts(page));
    page.broken.clear(); await page.waitForSelector("[data-try-another]", { timeout: 30000 }); await page.locator("[data-try-another]").click(); await sleep(300); await pick(page, "Gamma"); ok("the chosen one plays", await plays(page, "5:Gamma"), JSON.stringify(await now(page)));
  },
  "from the list while a video plays": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 11); const before = await now(page); await openList(page); await pick(page, "Beta"); ok("the chosen server plays", await plays(page, "5:Beta"), JSON.stringify(await now(page)));
    const after = await now(page); ok("from where the viewer was", after.at >= before.at - 1.5 && after.at < before.at + 6, `${before.at} -> ${after.at}`); await keep(page); await openList(page); await pick(page, "Beta"); await sleep(1200); ok("pressing the one that plays changes nothing", (await now(page)).same);
  },
  "from the list while the first one loads": async (page, ok) => {
    page.slow.set("e5-Alpha", 1500); await start(page, 5); await sleep(700); await openList(page); await pick(page, "Gamma"); ok("the chosen server plays", await plays(page, "5:Gamma"), JSON.stringify(await now(page)));
    await keep(page); await sleep(3000); const later = await now(page); ok("and it stays", later.same && later.settled && later.server === "5:Gamma", JSON.stringify(later));
  },
  "a dead one from the list": async (page, ok) => {
    page.broken.add("e5-Beta"); await start(page, 5); await plays(page, "5:Alpha", 2); await openList(page); await pick(page, "Beta"); ok("another one plays", await plays(page, "5:Alpha"), JSON.stringify(await now(page))); ok("the viewer is told", /That server did not respond/.test(await toasts(page)), await toasts(page));
  },
  "pressed while Retry looks them up": async (page, ok) => {
    await deadThenList(page); await pick(page, "Beta"); await toldBelow(page, "did not respond"); await errorScreen(page); await sleep(300); page.broken.clear(); page.sign = "?sign=2"; page.listAfter = 1500; await page.evaluate(() => { window.__toasts.length = 0; });
    await page.locator("[data-retry-episode]").click(); await sleep(400); await pick(page, "Gamma"); ok("it plays, also under its new address", await plays(page, "5:Gamma"), `${JSON.stringify(await now(page))} ${await toasts(page)}`);
  },
  "after Retry": async (page, ok) => {
    await deadThenList(page); await pick(page, "Beta"); await toldBelow(page, "did not respond"); await errorScreen(page); await sleep(300); page.broken.clear(); page.sign = "?sign=2"; await page.locator("[data-retry-episode]").click(); await plays(page, "5:Alpha", 0.5); await sleep(800);
    const listed = await page.evaluate(() => getEpisodePlaybackSources(state.activeEpisode.episode).map((source) => source.id).sort().join()), drawn = await rows(page); ok("the list has what the episode has", drawn.map((entry) => entry.id).sort().join() === listed && !drawn.some((entry) => /Did not respond/.test(entry.text)), drawn.map((entry) => entry.text).join(" / ")); await pick(page, "Gamma"); ok("a press works", await plays(page, "5:Gamma"), JSON.stringify(await now(page)));
  },
  "pressed while a broken one is replaced": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 9); await louder(page); await openList(page); page.listAfter = 1800; page.broken.add("e5-Alpha"); const before = await now(page); await fromPlayer(page, "error", {}); await sleep(500); await pick(page, "Gamma"); ok("it plays", await plays(page, "5:Gamma", 0), `${JSON.stringify(await now(page))} ${await toasts(page)}`);
    await sleep(1300); const after = await now(page); ok("from where the viewer was, as it was set", near(before, after) && asSet(after), `${before.at} -> ${JSON.stringify(after)}`);
  },
  "two quick presses in the list": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 3); await louder(page); const before = await now(page); await openList(page); await stale(page, "Gamma", 2500); await stale(page, "Beta", 1200); await pick(page, "Beta"); await sleep(400); await pick(page, "Gamma"); ok("the last one plays", await plays(page, "5:Gamma", 0), JSON.stringify(await now(page)));
    await sleep(1300); const after = await now(page); ok("from where the viewer was, as it was set", near(before, after) && asSet(after), `${before.at} -> ${JSON.stringify(after)}`);
  },
  "pressed in the list after a pause during the check": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 2); await openList(page); await checksSlowly(page, 900); await fromPlayer(page, "server", await idOf(page, "Beta")); await sleep(250); await inside(page).locator("video").evaluate((video) => video.pause());
    page.stuck.add("e5-Beta"); await page.waitForFunction(() => document.querySelector("#videoFrame")?.dataset.playbackSourceId?.includes("beta"), null, { timeout: 12000 }); await fromPlayer(page, "error", {}); await sleep(300); await pick(page, "Gamma"); ok("it plays", await plays(page, "5:Gamma", 2.5), JSON.stringify(await now(page)));
  },
  "the keyboard in a list that is drawn again": async (page, ok) => {
    await deadThenList(page); page.broken.clear(); page.sign = "?sign=2"; const at = () => page.evaluate(() => { const node = document.activeElement; return node.dataset.playerSource?.replace(/-n?\d+$/, "") || node.className; });
    for (const [what, selector] of [["a server", '.side-source-picker [data-player-source*="beta"]'], ["the filter", ".side-source-filter"], ["the way back", ".side-source-picker-back"]]) {
      page.sign = `?sign=${what.length}`; await page.focus(selector); const before = await at(); const drawn = await page.evaluateHandle(() => document.querySelector(".side-source-picker")), ids = () => rows(page).then((all) => all.map((row) => row.id).join()), old = await ids();
      await page.evaluate(() => { const episode = state.activeEpisode.episode; episode.playbackFailureFallbacksComplete = false; episode._providerSourceRefreshedAt = null; return attachPlaybackFailureFallbacks(state.activeShow, episode, { refreshProviderKeys: REGULAR_SOURCE_PROVIDER_KEYS }); });
      ok(`stays on ${what}`, await at() === before && !await drawn.evaluate((node) => node.isConnected) && await ids() !== old, `${before} -> ${await at()} | ${old} -> ${await ids()}`);
    }
  },
  "the list while the playing one breaks": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await openList(page); page.listAfter = 1200; page.sign = "?sign=2";
    const at = () => page.evaluate(() => `${document.activeElement.tagName}.${document.activeElement.className}`), filters = () => page.locator(".side-source-filter").count(), ids = () => rows(page).then((all) => all.map((row) => row.id).join()), old = await ids();
    await page.focus(".side-source-filter"); const before = await at(); page.broken.add("e5-Alpha"); await fromPlayer(page, "error", {});
    ok("another one takes over", await plays(page, "5:Beta"), JSON.stringify(await now(page))); await sleep(700);
    ok("the list is up to date and keeps its filter and the focus on it", await ids() !== old && await filters() === 1 && await at() === before, `${await filters()} ${before} -> ${await at()} | ${old} -> ${await ids()}`);
    ["Beta", "Gamma"].forEach((name) => page.broken.add(`e5-${name}`)); await fromPlayer(page, "error", {}); await errorScreen(page); await sleep(500); ok("also when none is left", await filters() === 1 && await at() === before, `${await filters()} ${await at()}`);
  },
  "from the list while casting": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await openList(page); await keep(page); await tv(page, true); await pick(page, "Gamma"); await sleep(1200); ok("the player stays", (await now(page)).same, JSON.stringify(await now(page))); ok("the viewer is told", /Stop casting to change the server/.test(await toasts(page)), await toasts(page));
  },
  "the list below the player": async (page, ok) => {
    await deadThenList(page); page.broken.clear(); await pick(page, "Beta"); await plays(page, "5:Beta", 1); const drawn = await rows(page); ok("no longer calls the one that plays dead", !/Did not respond/.test(drawn.find((entry) => /Beta/.test(entry.text))?.text || "Did not respond"), drawn.map((entry) => entry.text).join(" / "));
  },
  "servers that have to be looked up first": async (page, ok) => {
    await start(page, 5); await plays(page, "5:Alpha", 1); await press(page, "Voe"); ok("the chosen server plays", await plays(page, "5:Voe"), JSON.stringify(await now(page))); await press(page, "Byse"); ok("and so does the next choice", await plays(page, "5:Byse"), JSON.stringify(await now(page)));
  }
};
const small = { size: [390, 844], touch: true };
const setUp = {
  "before the video has started": [three, { saved: 40 }], "the list": [[["Alpha"]]], "on a phone": [[["Alpha"]], small], "messages in a narrow window": [three, { size: [700, 900] }],
  "an address found in a page that ran out": [[["Alpha"], ["Voe", "embed"]]], "an address that ran out while it played": [[["Alpha"], ["Voe", "embed"]]], "an address of the show's own": [three, { own: true }],
  "pressed in the list after a pause during the check": [three, small], "the keyboard in a list that is drawn again": [three, small], "the list while the playing one breaks": [three, small], "HLS servers": [[["Alpha", "hls"], ["Beta", "hls"], ["Gamma", "hls"]]],
  "left before it starts": [[["Alpha", "hls"], ["Beta"]], { saved: 40 }], "every start fails": [[["Alpha", "hls"], ["Beta"]], { saved: 40 }],
  "pressed while Retry looks them up": [three, small], "after Retry": [three, small], "pressed while a broken one is replaced": [three, small], "two quick presses in the list": [three, small], "the list below the player": [three, small],
  "servers that have to be looked up first": [[["Alpha"], ["Voe", "embed"], ["Byse", "embed"]]]
};
const names = Object.keys(cases).filter((name, i) => share ? i % share[2] === share[1] - 1 : !only || only.some((part) => name.includes(part)));
const run = async (name) => {
  let page;
  try { page = await open(...(setUp[name] || [three])); await cases[name](page, (what, ok, detail) => check(`${name}: ${what}`, ok, detail)); check(`${name}: no page errors`, !page.problems.length, page.problems[0]); }
  catch (error) { check(name, false, error.message.split("\n")[0]); }
  await page?.context().close().catch(() => {});
};
// Eight pages at a time: each one decodes video.
await Promise.all(Array.from({ length: 8 }, async () => { while (names.length) await run(names.shift()); }));
console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL ${passed} PASS`);
await Promise.race([browser.close().catch(() => {}), sleep(2000)]);
process.exit(failed ? 1 : 0);
