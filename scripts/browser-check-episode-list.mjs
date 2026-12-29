// The episode list in real Chrome: the selected episode stays in view, the viewer's own place is kept,
// and names that failed come back by themselves. Real mouse and keys, one neutral title; only the app's
// own files come from the server, every other request is answered here.
//   PLAYWRIGHT_MODULE=... CHECK_ORIGIN=http://localhost:4173 node scripts/browser-check-episode-list.mjs
import path from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href);
const origin = new URL(process.env.CHECK_ORIGIN || "http://localhost:4173").origin;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const list = (n, make) => Array.from({ length: n }, (_, i) => make(i + 1));
const picture = Buffer.from("R0lGODlhAQABAIAAADNEVQAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
const clip = Buffer.from("AAAAGGZ0eXBpc29tAAAAAGlzb21pc28y", "base64"); // enough of a video for the player to open
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`); };
const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });

const title = (count, extra) => ({
  id: "neutral-show", anilistId: 777, malId: 5, tmdbId: 42, animeAv1Slug: "neutral-show", title: "Neutral Show", romajiTitle: "Neutral Show", description: "Neutral fixture.",
  poster: "/logo-round-192.webp", image: "/logo-round-192.webp", banner: "/hero-backdrop-placeholder.webp", genres: ["Drama"], status: "FINISHED", type: "TV", format: "TV", year: 2020, aired: "2020-01-01", score: 70,
  source: "AnimeAV1", totalEpisodes: count, anilistEpisodeCount: count, episode: count, episodes: [], seasons: [], seasonNumber: 1, sourceEpisodeIds: list(count, (n) => n), sourceEpisodeCount: count,
  sourcePlayableEpisodeCount: count, sourceInventoryChecked: true, sourceInventoryPartial: false, providerEpisodeOffset: 0, duration: 25, countryOfOrigin: "JP", ...extra
});
const answers = (n) => ({
  "/api/tmdb/tv": { ok: true, configured: true, show: { id: 42, name: "Neutral Show", number_of_episodes: n, seasons: [{ season_number: 1, name: "Season 1", episode_count: n, air_date: "2020-01-01" }] } },
  "/api/tmdb/season": { ok: true, configured: true, season: { episodes: list(n, (e) => ({ episode_number: e, name: `Neutral Title ${e}`, air_date: "2020-01-01", still_path: `/s${e}.jpg` })) } },
  "/api/tmdb/search": { ok: true, configured: true, results: [] },
  "/api/anilist/media": { media: { id: 777, idMal: 5, bannerImage: "", streamingEpisodes: [], title: { romaji: "Neutral Show" }, format: "TV", episodes: n } },
  "/api/jikan/episodes": { ok: true, data: list(n, (e) => ({ episode: e, title: `Neutral Title ${e}` })) }
});
// `down(path)`: this lookup fails now. `servers`: every episode has a video ("slow": it takes a while to find).
// `late`: the full catalog comes after `late.wait` and knows `late.extra` about the title.
async function open(count, { size = [1600, 900], touch = false, servers = false, fromCard = false, extra, late, down = () => false } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, serviceWorkers: "block", ...(touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage(), known = answers(count), items = [title(count, extra)];
  page.problems = []; page.servers = servers;
  page.on("pageerror", (error) => page.problems.push(error.message));
  await context.route("**/*", (route) => {
    const request = route.request(), url = new URL(request.url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const answer = async () => {
      if (request.resourceType() === "image" && (url.origin !== origin || url.pathname === "/api/image")) return route.fulfill({ status: 200, contentType: "image/gif", body: picture });
      if (url.origin !== origin || url.pathname === "/service-worker.js") return route.abort();
      if (url.pathname === "/api/catalog" && late) return late.wait.then(() => json({ ok: true, source: "Fixture", count: 1, items: [title(count, { ...extra, ...late.extra })] }));
      if (url.pathname === "/homepage-bootstrap.json" || url.pathname === "/api/catalog") return json({ ok: true, source: "Fixture", count: 1, items });
      if (url.pathname === "/api/health") return json({ ok: true, app: "ZenkaiTV", api: "ready" });
      if (url.pathname === "/api/animeav1/latest") return json({ ok: true, source: "Fixture", count: 1, items: [{ slug: "neutral-show", episode: count, title: "Neutral Show", image: "/logo-round-192.webp", coverImageLarge: "/logo-round-192.webp",
        releasedAt: new Date(Date.now() - 3600000).toISOString(), anilistId: 777, malId: 5, description: "Neutral fixture.", genres: ["Drama"], year: 2020, score: 70, countryOfOrigin: "JP", canonicalSeasonNumber: 1, providerEpisodeOffset: 0 }] });
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (down(url.pathname)) return json({}, 502);
      if (page.servers && url.pathname === "/api/source") return route.fulfill({ status: 206, contentType: "video/mp4", headers: { "accept-ranges": "bytes", "content-range": `bytes 0-${clip.length - 1}/${clip.length}` }, body: clip });
      if (page.servers && url.pathname === "/api/animeav1/sources") return sleep(page.servers === "slow" ? 1500 : 0).then(() => json({ ok: true, provider: "animeav1", castSources: [],
        sources: [{ id: "animeav1-1", label: "AnimeAV1", provider: "AnimeAV1", server: "AnimeAV1", type: "direct", mimeType: "video/mp4", container: "mp4", videoUrl: `/api/source?url=${encodeURIComponent(`https://media.test/${url.searchParams.get("episode")}.mp4`)}` }] }));
      return known[url.pathname] ? json(known[url.pathname]) : json({ ok: false }, 404);
    };
    return answer().catch(() => {}); // the page is gone
  });
  await page.goto(`${origin}${fromCard ? "/" : "/anime/neutral-show"}`, { waitUntil: "domcontentloaded" });
  if (fromCard) {
    await page.waitForFunction((tier) => state.catalogTier === tier && document.querySelector("#latestGrid [data-open-show]") && !document.querySelector("#appLoader"), late ? "bootstrap" : "full", { timeout: 25000 });
    await page.locator("#latestGrid [data-open-show]").first().click();
  }
  await page.waitForSelector("#epRows .ep-row", { timeout: 25000 });
  return page;
}
const named = (page) => page.waitForFunction(() => /Neutral Title/.test(document.querySelector("#epRows .ep-row-title")?.textContent || ""), null, { timeout: 25000 });
// Nothing has moved for a while, and something may still have been about to.
const still = (page, quiet = 900) => page.evaluate((quiet) => new Promise((done) => {
  const places = () => ["#epRows", ".watch-side", ".watch-panel", ".watch-overlay"].map((name) => Math.round(document.querySelector(name)?.scrollTop || 0)).join();
  let last = places(), since = performance.now(); const start = since;
  const timer = setInterval(() => { const now = places(); if (now !== last) { last = now; since = performance.now(); } if (performance.now() - since > quiet || performance.now() - start > 6000) { clearInterval(timer); done(); } }, 50);
}), quiet);
// What the viewer sees: the selected episode (0 = none), whether its row is fully in view, where the list stands.
const see = (page) => page.evaluate(() => {
  const box = document.querySelector("#epRows"), row = box?.querySelector(".ep-row.is-selected"), focused = document.activeElement?.closest?.("#epRows .ep-row");
  const own = box && ["auto", "scroll"].includes(getComputedStyle(box).overflowY), b = own ? box.getBoundingClientRect() : { top: 0, bottom: innerHeight }, r = row?.getBoundingClientRect();
  const player = document.querySelector("#videoFrame"), cover = getComputedStyle(player).position === "sticky" ? player.getBoundingClientRect().bottom : 0;
  return { selected: row ? Number(row.dataset.episodeIndex) + 1 : 0, visible: Boolean(r?.height && r.top >= Math.max(b.top, cover) - 3 && r.bottom <= Math.min(b.bottom, innerHeight) + 3),
    place: Math.round((box?.scrollTop || 0) + document.querySelector(".watch-panel").scrollTop), pinned: cover > 0, focused: focused ? Number(focused.dataset.episodeIndex) + 1 : 0, player: Boolean(document.querySelector("#videoFrame [data-player-exit]")) };
});
const expect = async (page, name, wanted) => { await still(page); const seen = await see(page); check(name, Object.entries(wanted).every(([key, value]) => seen[key] === value), JSON.stringify(seen)); return seen; };
const focus = (page, selector) => page.evaluate((s) => document.querySelector(s).focus({ preventScroll: true }), selector);
const keys = async (page, key, times) => { for (let i = 0; i < times; i += 1) { await page.keyboard.press(key); await sleep(110); } };
const wheel = async (page, by) => { const box = await page.locator("#epRows").boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + Math.min(200, box.height / 2)); await page.mouse.wheel(0, by); await still(page); };
const episode = async (page, n) => { const row = page.locator(`#epRows [data-episode-index="${n - 1}"]`); await row.scrollIntoViewIfNeeded(); await still(page, 300); await row.click(); await page.waitForSelector("#videoFrame [data-player-exit]", { timeout: 15000 }); };
const exit = (page) => page.locator("#videoFrame [data-player-exit]").click();
const done = async (page, name) => { check(`${name}: no page errors`, !page.problems.length, page.problems[0]); await page.context().close(); };

const play = (size, count, how) => async () => {
  const name = `${size.join("x")}, ${how}`, page = await open(count, { size });
  await named(page); await still(page);
  if (how === "keys") { await focus(page, "#epRows .ep-row"); await keys(page, "ArrowDown", 11); await still(page); } else await wheel(page, 900);
  const moved = await see(page);
  check(`${name}: the list was moved down`, moved.place > 100 && !moved.selected, JSON.stringify(moved));
  if (how === "keys") { await focus(page, "#fakePlay"); await page.keyboard.press("Enter"); } else await page.locator("#fakePlay").click();
  await page.waitForSelector("#videoFrame [data-player-exit]", { timeout: 15000 });
  await expect(page, `${name}: Play shows the episode it starts`, { selected: 1, visible: true, player: true });
  await exit(page);
  await expect(page, `${name}: and so does the closed player`, { selected: 1, visible: true, player: false });
  await done(page, name);
};
const fromCard = (count, away, back, name) => async () => {
  const page = await open(count, { fromCard: true });
  await named(page);
  await expect(page, `${name}: a Latest Episodes card shows its episode`, { selected: count, visible: true });
  await page.locator(away).click(); await still(page);
  await page.locator(back).click();
  await expect(page, `${name}: there and back shows it again`, { selected: count, visible: true });
  await done(page, name);
};
const neighbours = async () => {
  const page = await open(60, { size: [1280, 720] });
  await named(page); await episode(page, 12); await exit(page); await still(page);
  await wheel(page, 1800);
  await page.locator("#fakePlay").click(); await page.waitForSelector("#videoFrame [data-player-next]", { timeout: 15000 });
  await expect(page, "next and previous: the viewer's own place is left alone", { selected: 12, visible: false });
  await page.locator("#videoFrame [data-player-next]").click();
  await expect(page, "next and previous: the next episode is shown", { selected: 13, visible: true });
  await page.locator("#videoFrame [data-player-prev]").click();
  await expect(page, "next and previous: the previous one too", { selected: 12, visible: true });
  await done(page, "next and previous");
};
const tablet = async () => {
  const page = await open(24, { size: [820, 1180] });
  await named(page);
  for (const time of ["first", "second"]) {
    await episode(page, 20); await still(page); await exit(page);
    await expect(page, `portrait tablet: the ${time} time the player closes, its episode is shown`, { selected: 20, visible: true });
  }
  await done(page, "portrait tablet");
};
// Phones and upright tablets: with the player open the whole panel scrolls, and the rows pass under the
// pinned player. Real taps and swipes.
const upright = (name, size) => async () => {
  const page = await open(24, { size, touch: true, servers: true }), touch = await page.context().newCDPSession(page);
  const row = async (n) => { const at = page.locator(`#epRows [data-episode-index="${n - 1}"]`); await at.scrollIntoViewIfNeeded(); await still(page, 300); await at.tap(); };
  const playing = () => page.waitForSelector("#videoFrame iframe", { timeout: 15000 }), back = () => page.locator(".watch-overlay .close-button").first().tap();
  const redraws = async () => { for (let i = 0; i < 2; i += 1) { await page.evaluate(() => renderEpisodeList(state.activeShow, { hydrateExtras: false })); await still(page, 300); } };
  const swipe = async (by) => { const at = (type, y) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: size[0] / 2, y }] }); const from = size[1] * 0.6; await at("touchStart", from);
    for (let i = 1; i <= 8; i += 1) { await at("touchMove", from + by * i / 8); await sleep(16); } await sleep(80); await at("touchEnd"); await still(page, 400); };
  await named(page);
  await row(13); await playing();
  await expect(page, `${name}: the pressed episode is shown below the player`, { selected: 13, visible: true, pinned: true });
  await page.evaluate(() => { for (let i = 0; i < 6; i += 1) playAdjacentEpisode("next"); }); await playing();
  await expect(page, `${name}: and so is the next one`, { selected: 19, visible: true, pinned: true });
  await swipe(size[1] * 0.3); await swipe(size[1] * 0.3); await swipe(size[1] * 0.3);
  const own = await see(page);
  check(`${name}: a swipe takes it out of view`, own.selected === 19 && !own.visible, JSON.stringify(own));
  await redraws();
  await expect(page, `${name}: later redraws leave the viewer's place alone`, { place: own.place, pinned: true });
  await back();
  const closed = await expect(page, `${name}: the closed player shows its episode`, { selected: 19, visible: true, pinned: false });
  await redraws();
  await expect(page, `${name}: and later redraws keep that`, { place: closed.place });
  await row(19); await playing();
  await expect(page, `${name}: the same episode pressed again is shown too`, { selected: 19, visible: true, pinned: true });
  await back(); await still(page); page.servers = "slow"; await row(5); await sleep(500); await back(); await sleep(3000);
  await expect(page, `${name}: a player that is left while it loads stays closed`, { selected: 5, pinned: false, player: false });
  page.servers = false; await row(22);
  await page.waitForSelector(".vid-error-title", { timeout: 15000 }); await still(page);
  check(`${name}: an episode without servers says so in view`, await page.evaluate(() => { const at = document.querySelector(".vid-error-title").getBoundingClientRect(); return at.top >= 0 && at.bottom <= innerHeight; }));
  page.servers = "slow"; await page.locator("[data-retry-episode]").tap(); await sleep(500); await back(); await sleep(3000);
  await expect(page, `${name}: and so does one that is left during a retry`, { selected: 22, pinned: false, player: false });
  page.servers = false; await row(23); await page.locator("[data-retry-episode]").waitFor({ timeout: 15000 }); await page.evaluate(() => showSourcePickerPanel()); await page.waitForSelector(".side-source-picker", { timeout: 10000 }); await still(page);
  check(`${name}: the server list opens in view`, await page.evaluate(() => { const at = document.querySelector(".side-source-picker").getBoundingClientRect().top; return at >= 0 && at < innerHeight * 0.75; }));
  await done(page, name);
};
// A title is open when the full catalog comes in, and it is a third season there.
const renumbered = async () => {
  let land; const wait = new Promise((done) => { land = done; });
  const page = await open(24, { size: [1280, 720], fromCard: true, late: { wait, extra: { canonicalSeasonNumber: 3 } } });
  const season = () => page.evaluate(() => getDetailSeasons(state.activeShow)[state.activeSeasonIndex].season);
  await named(page); await still(page); await focus(page, '#epRows [data-episode-index="20"]'); await keys(page, "ArrowUp", 9);
  // Quick presses can stop at the season button above the list for one step (HANDOFF, v1087): the next one is an episode again.
  if (!(await see(page)).focused) await keys(page, "ArrowUp", 1);
  await still(page);
  const before = await see(page), first = await season(); land();
  await page.waitForFunction(() => state.catalogTier === "full", null, { timeout: 15000 });
  await expect(page, "full catalog under an open title: place and focused episode are kept", { place: before.place, focused: before.focused || 12 });
  check("full catalog under an open title: it did bring another season number", first === 1 && await season() === 3, `${first}, ${await season()}`);
  await page.keyboard.press("ArrowDown");
  await expect(page, "full catalog under an open title: the next key goes on from there", { focused: (before.focused || 12) + 1 });
  await done(page, "full catalog under an open title");
};
const servers = (how) => async () => {
  const page = await open(24);
  await named(page); await episode(page, 20); await still(page);
  await page.evaluate(() => showSourcePickerPanel());
  await page.waitForSelector(".side-source-picker", { timeout: 10000 });
  if (how === "Escape") await page.keyboard.press("Escape"); else await page.locator(".watch-overlay .close-button").first().click();
  await expect(page, `server list left with ${how}: the episode is shown`, { selected: 20, visible: true });
  check(`server list left with ${how}: the title stays open`, await page.evaluate(() => Boolean(state.activeShow)));
  await done(page, `server list, ${how}`);
};
// Every lookup fails at first; the page's own retry brings the names under a focused button.
const retried = (what) => async () => {
  const chunk = what === "hundreds", count = chunk ? 1100 : 12, episodes = (s) => list(12, (e) => ({ episode: e, season: s, title: `Episode ${e}`, needsResolve: true }));
  const seasons = list(14, (s) => ({ season: s, title: `Season ${s}`, episodes: episodes(s) }));
  let away = true;
  const page = await open(count, { size: [1280, 720], extra: chunk ? {} : { seasons, episodes: seasons[0].episodes }, down: (at) => away && /^\/api\/(tmdb|jikan|anilist)\//.test(at) });
  await still(page);
  if (chunk) { await focus(page, '[data-chunk-index="0"]'); await keys(page, "ArrowRight", 9); await page.keyboard.press("Enter"); }
  else { await focus(page, '[data-detail-tab="seasons"]'); await page.keyboard.press("Enter"); await still(page, 300); await keys(page, "ArrowDown", 5); }
  await still(page, 600);
  const rest = () => page.evaluate((s) => { const box = document.querySelector(s), a = document.activeElement; return { scrolled: Math.round(box.scrollLeft + box.scrollTop), focused: box.contains(a) ? a.dataset.chunkIndex || a.dataset.seasonCard : "" }; }, chunk ? ".ep-chunks-container" : ".season-card-grid");
  const before = await rest(), start = Date.now(); away = false;
  const came = await named(page).then(() => true, () => false);
  check(`${what}: names that failed come back by themselves`, came, `not after ${Date.now() - start} ms`);
  await still(page);
  const after = await rest();
  check(`${what}: the focused button and its place are kept`, before.scrolled > 0 && before.focused !== "" && after.focused === before.focused && Math.abs(after.scrolled - before.scrolled) < 3, JSON.stringify({ before, after }));
  await done(page, what);
};
const kept = (how) => async () => {
  const page = await open(24, { fromCard: how === "wheel" });
  await named(page); await still(page);
  if (how === "wheel") await wheel(page, -700);
  else { await page.evaluate(() => selectEpisodeByPosition(0, 1, false)); await still(page); await focus(page, '#epRows [data-episode-index="3"]'); await keys(page, "ArrowDown", 9); await still(page); }
  const before = await see(page);
  check(`moved by ${how}: the selected episode is out of view`, before.selected > 0 && !before.visible, JSON.stringify(before));
  for (let i = 0; i < 3; i += 1) { await page.evaluate(() => renderEpisodeList(state.activeShow, { hydrateExtras: false })); await still(page, 400); }
  await expect(page, `moved by ${how}: later redraws leave the list there`, { place: before.place, focused: before.focused });
  await done(page, `moved by ${how}`);
};
const cases = [
  play([1600, 900], 24, "mouse"), play([1366, 768], 12, "mouse"), play([1920, 1080], 24, "keys"), neighbours, tablet, upright("phone", [390, 844]), upright("tablet with a video", [820, 1180]), retried("hundreds"), retried("seasons"),
  fromCard(24, '[data-detail-tab="seasons"]', '[data-detail-tab="episodes"]', "Seasons tab"), fromCard(230, '[data-chunk-index="0"]', '[data-chunk-index="2"]', "another hundred"),
  servers("Back"), servers("Escape"), kept("wheel"), kept("keys"), renumbered
];
// Four at a time: more would only wait for each other.
await Promise.all(list(4, async () => { while (cases.length) { const run = cases.shift(); await run().catch((error) => check("a case ran to its end", false, error.message.split("\n")[0])); } }));
console.log(failed ? `${failed} failed` : "all passed");
await Promise.race([browser.close(), sleep(2000)]);
process.exit(failed ? 1 : 0);
