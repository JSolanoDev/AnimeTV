// Choosing a server by hand on a regular show: the pick goes first, belongs to one
// episode and one language, and ends when that server fails. A dead one costs the
// viewer nothing, and the 18+ side keeps its own way. The functions are cut out of
// client.js and player/player.js, so this is the shipped code with neutral fixtures.
// In a real browser: scripts/browser-check-server-choice.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const client = readFileSync(new URL("../client.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const player = readFileSync(new URL("../player/player.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");

function section(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Missing source section ${start}`);
  return source.slice(from, to);
}

const direct = (id, more = {}) => ({ id, label: `Site - ${id}`, type: "direct", videoUrl: `/api/source?fixture=${id}`, ...more });
const plain = (value) => JSON.parse(JSON.stringify(value));

// The page: episode e5 plays from "alpha" unless a test says otherwise. `answers`
// is what checking a server gives; `log` is what the viewer would notice, in order.
function page({ sources = [direct("alpha"), direct("beta"), direct("gamma")], adult = false } = {}) {
  const log = [];
  const episode = { id: "e5", sourceOptions: sources };
  const show = { id: "neutral-show" };
  const frame = { dataset: { playbackSourceId: "alpha" } };
  const controller = { currentTime: 40, volume: 0.5, muted: false, playbackRate: 1.25, subtitleVisibility: true, paused: false,
    syncServers: (notice = "") => log.push(`list: ${notice}`), play: () => log.push("play") };
  const c = vm.createContext({ playerWords: (english) => english,
    log, episode, show, frame, controller, clock: 0, waits: 0, language: "sub", casting: false, answers: {}, options: [], mounted: null,
    onScreen: controller,
    state: { activeShow: show, activeEpisode: { episode }, playIntent: true },
    Date: { now: () => c.clock },
    wait: async (ms) => { c.clock += ms; c.waits += 1; c.whileWaiting?.(); },
    AdultMode: { isAdultContent: () => adult },
    getEpisodePlaybackSources: (ep) => ep.sourceOptions,
    getSourcePickerPlaybackSources: () => ["the 18+ side's own list"],
    isAdFreeFallbackCandidate: (source) => !source.adPage,
    sourceDirectUrl: (source) => source.videoUrl || "",
    originalStreamUrlFromProxy: (url) => url,
    viewerServers: new Map(), viewerServerRequest: null,
    pendingSourceLookups: new Map(), sourceOptionsBackgroundLookups: new Map(),
    VIEWER_SERVER_LIST_MS: 3000, RELIABLE_PLAYBACK_HANDOFF_VERIFY_MS: 10000,
    playbackSelectionKey: () => `neutral-show:${c.state.activeEpisode.episode.id}`,
    preferredWatchLanguageForEpisode: () => c.language,
    playbackSourceHealthCache: new Map(), playbackSourceHealthKey: (source) => source.page || source.id,
    verifyReliablePlaybackCandidate: async (ep, source, options) => {
      c.options.push(options);
      const answer = await c.answers[source.page || source.id];
      if (answer === "broken") throw new Error("neutral failure");
      return answer === false ? null : source;
    },
    activeRecoveryPositions: new WeakMap(), getResumePosition: () => 33,
    stopActivePlayback: () => { c.viewerServerRequest = null; log.push("stop"); },
    playActiveShow: async (options) => { const from = c.activeRecoveryPositions.get(c.state.activeEpisode.episode); c.handoff = from; log.push(options?.restart ? `start ${[...c.viewerServers.values()].at(-1)?.id}${from ? ` at ${from.position}` : ""}` : "resume"); },
    mountedEpisodePlayback: () => c.mounted,
    exitApiFullscreenQuietly: async () => { log.push("leave full screen"); },
    episodeList: null, showToast: (text) => log.push(`toast: ${text}`),
    document: { querySelector: (selector) => selector === "#videoFrame" ? frame
      : c.onScreen && { _zenkaiPlayerController: c.onScreen, contentDocument: { querySelector: () => c.casting ? {} : null } } }
  });
  vm.runInContext(section(client, "function canPickServer(", "function warmEpisodePlaybackIntent("), c);
  return c;
}

test("ad pages are never offered, a server that failed is", () => {
  const c = page({ sources: [direct("alpha"), direct("ads", { adPage: true }), direct("beta")] });
  c.episode._failedSourceIds = new Set(["beta"]);
  assert.deepEqual(plain(c.pickableServers(c.episode).map((source) => source.id)), ["alpha", "beta"]);
});

test("the player's list has each video once, tells equal names apart and always names what plays", () => {
  const c = page({ sources: [
    direct("alpha", { label: "Site - Main" }),
    { id: "alpha-page", label: "Site - Main page", type: "iframe", externalUrl: "https://embed.test/alpha" },
    direct("alpha-found", { label: "Site - Same video", videoUrl: "/api/source?fixture=alpha" }),
    direct("late", { label: "Site - Late (ads)" }), direct("later", { label: "Site - Late" })
  ] });
  assert.deepEqual(plain(c.viewerServerMenu()), { current: "alpha", checking: "", servers: [
    { id: "alpha", label: "Site - Main" }, { id: "alpha-page", label: "Site - Main page" }, { id: "late", label: "Site - Late" }, { id: "later", label: "Site - Late 2" }
  ] });
  // Enrichment can drop the entry of the server that is playing.
  c.episode.sourceOptions = [direct("beta")];
  c.controller._mountedPlaybackSource = direct("alpha", { label: "Site - Main" });
  assert.deepEqual(plain(c.viewerServerMenu().servers.map((server) => server.id)), ["alpha", "beta"]);
  // When the same video is there twice, the entry that plays is the one that stays.
  c.episode.sourceOptions = [direct("twin", { videoUrl: "/api/source?fixture=alpha" }), direct("alpha")];
  assert.deepEqual(plain(c.viewerServerMenu().servers.map((server) => server.id)), ["alpha"]);
  // A page and the address found in it can share one id: a press could only mean one of them.
  c.episode.sourceOptions = [direct("alpha"), direct("beta"), { id: "beta", label: "Site - Beta", type: "iframe", externalUrl: "https://embed.test/beta" }];
  assert.deepEqual(plain(c.viewerServerMenu().servers.map((server) => server.id)), ["alpha", "beta"]);
});

test("a pick stands for one episode and one language, until that server fails", async () => {
  const c = page();
  await c.startViewerServer(c.show, c.episode, "beta");
  assert.equal((await c.viewerPickedSource(c.show, c.episode, "lookup"))?.id, "beta");
  c.language = "spanish";
  assert.equal(await c.viewerPickedSource(c.show, c.episode, "lookup"), null, "another language");
  c.language = "sub";
  c.episode._failedSourceIds = new Set(["beta"]);
  assert.equal(await c.viewerPickedSource(c.show, c.episode, "lookup"), null, "it failed");
  const next = { id: "e6", sourceOptions: c.episode.sourceOptions };
  c.state.activeEpisode = { episode: next };
  assert.equal(await c.viewerPickedSource(c.show, next, "lookup"), null, "another episode");
  // Enrichment replaces the episode objects: the pick is not lost with them.
  const rebuilt = { id: "e5", sourceOptions: [direct("alpha"), direct("beta")] };
  c.state.activeEpisode = { episode: rebuilt };
  assert.equal((await c.viewerPickedSource(c.show, rebuilt, "lookup"))?.id, "beta");
  assert.equal(c.waits, 0);
});

test("a rebuilt list is given a moment to reach the pick, and only while it is being filled", async () => {
  const c = page({ sources: [direct("alpha")] });
  c.viewerServers.set("neutral-show:e5", { id: "beta", language: "sub" });
  assert.equal(await c.viewerPickedSource(c.show, c.episode, "lookup"), undefined);
  assert.equal(c.waits, 0, "nothing is looking: no wait");
  // The first lookup of an episode is kept in one place, a later one in the other.
  for (const lookups of [c.pendingSourceLookups, c.sourceOptionsBackgroundLookups]) {
    c.episode.sourceOptions = [direct("alpha")]; c.waits = 0; lookups.set("lookup", {});
    c.whileWaiting = () => { if (c.waits === 4) c.episode.sourceOptions = [direct("alpha"), direct("beta")]; };
    assert.equal((await c.viewerPickedSource(c.show, c.episode, "lookup"))?.id, "beta");
    assert.equal(c.waits, 4);
    if (lookups === c.pendingSourceLookups) lookups.clear();
  }
  c.episode.sourceOptions = [direct("alpha")]; c.whileWaiting = null; c.waits = 0;
  const from = c.clock;
  assert.equal(await c.viewerPickedSource(c.show, c.episode, "lookup"), undefined);
  assert.equal(c.clock - from, 3000, "never listed: three seconds at most");
  c.whileWaiting = () => { c.sourceOptionsBackgroundLookups.clear(); }; c.waits = 0;
  assert.equal(await c.viewerPickedSource(c.show, c.episode, "lookup"), undefined);
  assert.equal(c.waits, 1, "the search ended without it");
});

test("a pressed server is really checked: an old miss is dropped, a running check or a good result is kept", async () => {
  const c = page(), beta = c.episode.sourceOptions[1];
  const running = { promise: Promise.resolve() }, good = { ok: true };
  for (const [known, kept] of [[{ ok: false }, false], [running, true], [good, true]]) {
    c.playbackSourceHealthCache.set("beta", known);
    assert.equal((await c.checkViewerServer(c.episode, beta))?.id, "beta");
    assert.equal(c.playbackSourceHealthCache.has("beta"), kept);
  }
  c.answers.beta = "broken";
  assert.equal(await c.checkViewerServer(c.episode, beta, { softFailure: true }), null, "an error is a miss");
  assert.deepEqual(plain(c.options.at(-1)), { timeoutMs: 10000, prefetchSegment: true, softFailure: true });
});

test("a check that is already running is waited for, then the viewer's own gets the rest of its time", async () => {
  const c = page(), beta = c.episode.sourceOptions[1];
  let end; const running = { promise: new Promise((done) => { end = done; }) };
  c.playbackSourceHealthCache.set("beta", running);
  const checked = c.checkViewerServer(c.episode, beta); await null;
  assert.equal(c.options.length, 0, "the same server is not asked twice at once");
  c.clock += 4000; c.playbackSourceHealthCache.set("beta", { ok: false }); end();
  assert.equal((await checked)?.id, "beta");
  assert.equal(c.playbackSourceHealthCache.has("beta"), false, "the short check's miss does not answer for this one");
  assert.equal(c.options[0].timeoutMs, 6000);
});

test("an address found in a server's page that ran out: the page is asked again, once", async () => {
  const c = page(), beta = { ...direct("beta"), foundIn: { id: "beta", page: "beta page" } };
  c.answers.beta = false;
  assert.equal((await c.checkViewerServer(c.episode, beta))?.page, "beta page");
  assert.deepEqual(c.options.map((options) => options.softFailure), [true, false], "only the page's answer counts against the server");
  // A hit from before is the very address that has just failed.
  c.playbackSourceHealthCache.set("beta page", { ok: true }); await c.checkViewerServer(c.episode, beta);
  assert.equal(c.playbackSourceHealthCache.has("beta page"), false, "the page has to answer now");
  c.answers["beta page"] = false;
  assert.equal(await c.checkViewerServer(c.episode, beta), null);
  c.answers.beta = true; c.options.length = 0;
  assert.equal((await c.checkViewerServer(c.episode, beta))?.page, undefined);
  assert.equal(c.options.length, 1, "a good address needs no page");
  assert.match(section(client, "function persistVerifiedFallbackSource(", "let replaced"), /foundIn: source\.videoUrl \? source\.foundIn : source,/);
});

test("a provider that answers with new addresses still has the server that was picked", async () => {
  const c = page({ sources: [direct("site-alpha-111"), direct("site-beta-222"), direct("site-mirror-5"), direct("site-mirror-n6")] });
  const id = (value) => c.findServer(c.episode.sourceOptions, value)?.id;
  assert.deepEqual([id("site-beta-222"), id("site-beta-n999"), id("site-mirror-n6")], ["site-beta-222", "site-beta-222", "site-mirror-n6"]);
  assert.deepEqual([id("site-mirror-7"), id("site-gamma-1"), id("site-beta")], [undefined, undefined, "site-beta-222"], "two of that name: neither is a safe guess");
  c.viewerServers.set("neutral-show:e5", { id: "site-beta-n999", language: "sub" });
  assert.equal((await c.viewerPickedSource(c.show, c.episode, "lookup"))?.id, "site-beta-222");
  assert.equal(c.viewerServers.get("neutral-show:e5").id, "site-beta-222", "so the way back knows it");
  await c.switchViewerServer("site-beta-n999");
  assert.equal(c.log.at(-1), "start site-beta-222 at 40");
});

test("a server looked up again after a failure is waited for as well", async () => {
  for (const [busy, idle] of [
    [(ep) => { ep._playbackFailureFallbackPromise = {}; }, (ep) => { ep._playbackFailureFallbackPromise = null; }],
    [(ep) => { ep._providerPlaybackRefreshPromises = new Map([["site", {}]]); }, (ep) => { ep._providerPlaybackRefreshPromises.clear(); }]
  ]) {
    const c = page({ sources: [] }); busy(c.episode);
    c.viewerServers.set("neutral-show:e5", { id: "beta", language: "sub" });
    c.whileWaiting = () => { if (c.waits === 3) c.episode.sourceOptions = [direct("beta")]; };
    assert.equal((await c.viewerPickedSource(c.show, c.episode, "lookup"))?.id, "beta");
    idle(c.episode); c.episode.sourceOptions = []; c.waits = 0;
    assert.equal(await c.viewerPickedSource(c.show, c.episode, "lookup"), undefined); assert.equal(c.waits, 0);
  }
});

test("in the player: the video goes on during the check and is then replaced where it was", async () => {
  const c = page();
  let answer; c.answers.beta = new Promise((done) => { answer = done; });
  c.episode._failedSourceIds = new Set(["beta"]);
  const change = c.switchViewerServer("beta");
  assert.deepEqual(plain(c.log), [], "nothing stops while it is being checked");
  assert.equal(c.viewerServerMenu().checking, "beta");
  await c.switchViewerServer("beta");
  assert.equal(c.options.length, 1, "pressing it twice is one check");
  c.controller.currentTime = 44; // the viewer kept watching
  answer(true); await change;
  assert.deepEqual(plain(c.log), ["leave full screen", "stop", "start beta at 44"]);
  assert.deepEqual(plain(c.handoff), { show: { id: "neutral-show" }, position: 44, volume: 0.5, muted: false, rate: 1.25, subtitles: true, paused: false });
  assert.equal(c.episode._failedSourceIds.has("beta"), false);
  assert.equal(c.activeRecoveryPositions.has(c.episode), false, "the handoff is for this start only");
  assert.equal(c.viewerServerRequest, null);
});

test("in the player: a dead server changes nothing but a message", async () => {
  const c = page(); c.answers.beta = false;
  await c.switchViewerServer("beta");
  assert.deepEqual(plain(c.log), ["list: Site - beta did not respond. This one keeps playing."]);
  assert.equal(c.viewerServers.size, 0);
  assert.equal(c.options[0].softFailure, true, "it does not count against the server elsewhere");
  await c.switchViewerServer("unknown");
  assert.equal(c.log.at(-1), "list: That server is no longer available.");
});

test("in the player: the last press counts, and the one that plays takes the question back", async () => {
  const c = page();
  let answer; c.answers.beta = new Promise((done) => { answer = done; });
  const first = c.switchViewerServer("beta");
  await c.switchViewerServer("gamma");
  assert.equal(c.log.at(-1), "start gamma at 40");
  const settled = c.log.length;
  answer(true); await first;
  assert.equal(c.log.length, settled, "the earlier press must not come back");

  const d = page();
  d.answers.beta = new Promise((done) => { answer = done; });
  const dropped = d.switchViewerServer("beta");
  await d.switchViewerServer("alpha");
  assert.deepEqual(plain(d.log), ["list: "]); assert.equal(d.viewerServerRequest, null);
  answer(true); await dropped;
  assert.deepEqual(plain(d.log), ["list: "]);
});

test("in the player: nothing starts for a viewer who left, moved on or changed the language", async () => {
  for (const [what, leave] of Object.entries({
    left: (c) => { c.state.playIntent = false; c.onScreen = null; },
    "another episode": (c) => { c.state.activeEpisode = { episode: { id: "e6", sourceOptions: [] } }; },
    language: (c) => { c.language = "spanish"; },
    stopped: (c) => { c.stopActivePlayback(); }
  })) {
    const c = page();
    let answer; c.answers.beta = new Promise((done) => { answer = done; });
    const change = c.switchViewerServer("beta");
    leave(c); answer(true); await change;
    assert.ok(!c.log.some((entry) => /start|leave full screen/.test(entry)), `${what}: ${c.log}`);
    assert.equal(c.viewerServerRequest, null, what);
  }
});

test("in the player: casting is never interrupted", async () => {
  const c = page(); c.casting = true;
  await c.switchViewerServer("beta");
  assert.deepEqual(plain(c.log), ["list: Stop casting to change the server."]);
  assert.equal(c.viewerServers.size, 0);
});

test("in the player: the old server breaks during the check", async () => {
  // Still without a player: from where it stopped, with the settings it had.
  const c = page();
  let answer; c.answers.beta = new Promise((done) => { answer = done; });
  let change = c.switchViewerServer("beta");
  c.onScreen = null; answer(true); await change;
  assert.equal(c.log.at(-1), "start beta at 33"); assert.equal(c.handoff.rate, 1.25);
  // The automatic backup turned out to be the very server that was pressed.
  const d = page();
  d.answers.beta = new Promise((done) => { answer = done; });
  change = d.switchViewerServer("beta");
  d.frame.dataset.playbackSourceId = "beta"; answer(true); await change;
  assert.deepEqual(plain(d.log), ["list: "], "it plays already: not even full screen is left");
});

test("in the player: paused during the check, the new one waits too; paused before it, it plays", async () => {
  for (const [before, during, paused] of [[false, true, true], [true, true, false], [false, false, false]]) {
    const c = page(); c.controller.paused = before;
    let answer; c.answers.beta = new Promise((done) => { answer = done; });
    const change = c.switchViewerServer("beta");
    c.controller.paused = during; answer(true); await change;
    assert.equal(c.handoff.paused, paused, `paused before: ${before}, during: ${during}`);
  }
});

test("in the page's lists: a second press takes over what the first one was handed", async () => {
  const c = page(); c.mounted = { player: c.controller, source: direct("alpha") };
  let start; c.playActiveShow = () => new Promise((done) => { start = done; });
  c.playViewerServer("beta"); const first = c.activeRecoveryPositions.get(c.episode);
  assert.equal(first.position, 40); c.mounted = null;
  c.playViewerServer("gamma"); const second = c.activeRecoveryPositions.get(c.episode);
  assert.deepEqual(plain(second), { ...plain(first), paused: false }); assert.notEqual(second, first, "a copy: the end of the first start must not take it away");
  start(); await null; await null; await null;
  assert.equal(c.activeRecoveryPositions.has(c.episode), false);
  c.activeRecoveryPositions.set(c.episode, { ...first, paused: true });
  c.playViewerServer("alpha"); assert.equal(c.activeRecoveryPositions.get(c.episode).paused, false, "a pause belongs to the server it was meant for");
});

test("in the page's lists: while casting a press only explains itself", async () => {
  const c = page(); c.casting = true; c.mounted = { player: c.controller, source: direct("alpha") };
  assert.equal(c.playViewerServer("beta"), true); await null;
  assert.deepEqual(plain(c.log), ["toast: Stop casting to change the server."]); assert.equal(c.viewerServers.size, 0);
  c.playViewerServer("alpha"); await null; assert.equal(c.log.at(-1), "resume", "the one that plays just goes on");
});

test("the list under the player is drawn again after a start and after servers were renewed, in place", async () => {
  const c = page(); let drawn = 0, order = [["back"], ["filter"], ["alpha", "site-alpha-1"], ["beta", "site-beta-2"]];
  const list = { scrollTop: 70 }, nodes = () => order.map(([name, id]) => ({ dataset: id ? { playerSource: id } : {}, focus: () => { c.document.activeElement = name; } }));
  let controls = nodes();
  c.renderSourcePickerInSidePanel = () => { drawn += 1; list.scrollTop = 0; c.document.activeElement = null; controls = nodes(); };
  c.redrawSideSources(c.episode); assert.equal(drawn, 0, "no list, nothing to draw");
  c.episodeList = { querySelector: () => list, querySelectorAll: () => controls };
  c.document.activeElement = controls[3]; await c.startViewerServer(c.show, c.episode, "beta");
  assert.deepEqual([drawn, list.scrollTop, c.document.activeElement], [1, 70, "beta"]);
  // A new address gives a server a new id, and it can stand elsewhere.
  c.document.activeElement = controls[3]; order = [["back"], ["filter"], ["beta", "site-beta-n77"], ["alpha", "site-alpha-1"]];
  c.redrawSideSources(c.episode); assert.equal(c.document.activeElement, "beta");
  c.document.activeElement = controls[1]; c.redrawSideSources(c.episode); assert.equal(c.document.activeElement, "filter");
  c.document.activeElement = "elsewhere"; c.redrawSideSources(c.episode); assert.equal(c.document.activeElement, null, "focus outside the list is left alone");
  c.redrawSideSources({ id: "e6" }); assert.equal(drawn, 4, "another episode's list is left alone");
  c.episode._playbackFallbackPromptActive = true; c.redrawSideSources(c.episode); assert.equal(drawn, 4, "a recovery draws it when it is over");
  assert.match(section(client, "async function attachPlaybackFailureFallbacks(", "function playbackLookupKey("), /_playbackFailureFastPromise = null;\n    redrawSideSources\(episode\);/);
});

test("in the page's lists: the pressed server starts at once, the one that plays just goes on", async () => {
  const c = page();
  assert.equal(c.playViewerServer("beta"), true); await null;
  assert.deepEqual(plain(c.log), ["stop", "start beta"], "nothing on screen: the saved position applies");
  c.log.length = 0; c.mounted = { player: c.controller, source: direct("alpha") };
  c.playViewerServer("gamma"); await null;
  assert.deepEqual(plain(c.log), ["stop", "start gamma at 40"]);
  c.log.length = 0;
  c.playViewerServer("alpha"); await null;
  assert.deepEqual(plain(c.log), ["resume"]);
});

test("the 18+ side keeps its own way", async () => {
  const c = page({ adult: true });
  assert.equal(c.playViewerServer("beta"), false);
  await c.switchViewerServer("beta");
  assert.deepEqual(plain(c.pickableServers(c.episode)), ["the 18+ side's own list"]);
  assert.deepEqual(plain(c.log), []); assert.equal(c.viewerServers.size, 0); assert.equal(c.options.length, 0);
});

// ── Starting playback ──
function play(c, { picked = "", adult = false } = {}) {
  const mounts = [], toasts = [], popups = []; let automatic = 0;
  if (picked) c.viewerServers.set("neutral-show:e5", { id: picked, language: "sub" });
  Object.assign(c, {
    window: {}, activePlaybackRun: { attempt: 1 },
    prefetchPlayerShell() {}, ensureWatchLanguageChoice() {}, ensureBackendReady() {},
    AdultMode: { isAdultContent: () => adult }, attachPlaybackSourceOptions: async () => {},
    KNOWN_SOURCE_SERVERS: c.KNOWN_SOURCE_SERVERS || [], selectedSeasonIdentity: () => ({ seasonNumber: 1 }), playbackLookupKey: () => "lookup",
    getSelectedEpisodeSource: (ep) => ep.sourceOptions.find((source) => source.id === ep.selectedSourceId) || ep.sourceOptions[0] || null,
    getPlayableUrl: () => "", currentEpisodeLabel: () => "Episode 5", renderPlayerPopupMessage: (_frame, title) => popups.push(title),
    RELIABLE_PLAYBACK_FAST_TARGET_MS: 3000, RELIABLE_PLAYBACK_FAST_PRIMARY_MS: 850,
    prepareReliablePlaybackSource: async (_show, ep) => { automatic += 1; ep.selectedSourceId = "alpha"; return ep.sourceOptions[0]; },
    selectEpisodePlaybackSource: (ep, id) => { ep.selectedSourceId = id; },
    isPlaybackAttemptCurrent: (context) => context.attempt === 1 && c.state.activeEpisode.episode.id === "e5",
    isExternalIframeEpisode: () => false, isEmbedUrl: () => false, showToast: (text) => toasts.push(text),
    renderDirectVideoPlayer: (_frame, url, ep, _context, source) => mounts.push(`${source.id} ${url} ${ep.selectedSourceId || ""}`.trim())
  });
  vm.runInContext(section(client, "async function runActivePlaybackAttempt(", "function isExternalIframeEpisode("), c);
  return c.runActivePlaybackAttempt({ allowSourceLookup: false }, { attempt: 1 }).then(() => ({ mounts, toasts, popups, automatic }));
}

test("the picked server is the one that starts, without the automatic order", async () => {
  assert.deepEqual(await play(page(), { picked: "beta" }), { mounts: ["beta /api/source?fixture=beta beta"], toasts: [], popups: ["Episode 5"], automatic: 0 });
});

test("a picked server that does not answer: the viewer is told, the automatic order takes over and stays", async () => {
  const c = page(); c.answers.beta = false;
  const first = await play(c, { picked: "beta" });
  assert.deepEqual(first.mounts, ["alpha /api/source?fixture=alpha alpha"]);
  assert.deepEqual(first.toasts, ["That server did not respond. Trying the others."]);
  assert.equal(first.automatic, 1); assert.equal(c.viewerServers.size, 0);
  const again = await play(c);
  assert.deepEqual([again.toasts.length, again.automatic], [0, 1]);
});

test("a pick for another language is dropped without a word, one that is gone is told", async () => {
  for (const [gone, said] of [[(c) => { c.language = "spanish"; }, []], [(c) => { c.episode.sourceOptions = [direct("alpha")]; }, ["That server is no longer available. Trying the others."]]]) {
    const c = page(); gone(c);
    const result = await play(c, { picked: "beta" });
    assert.deepEqual([result.toasts, result.automatic, c.viewerServers.size], [said, 1, 0]);
  }
});

test("the episode's address follows the server that plays if a provider's server has it; the show's own stays", async () => {
  const known = [{ match: (source) => /^(alpha|beta)$/.test(source.id) }];
  for (const [address, sources, after] of [
    ["alpha", [direct("alpha"), direct("beta")], "beta"],
    ["own", [direct("alpha"), direct("beta")], "own"],
    ["own", [direct("library", { videoUrl: "/api/source?fixture=own" }), direct("beta")], "own"]
  ]) {
    const c = page({ sources }); c.KNOWN_SOURCE_SERVERS = known; c.episode.videoUrl = `/api/source?fixture=${address}`;
    assert.deepEqual((await play(c, { picked: "beta" })).mounts, ["beta /api/source?fixture=beta beta"]);
    assert.equal(c.episode.videoUrl, `/api/source?fixture=${after}`);
  }
  const none = page(); none.KNOWN_SOURCE_SERVERS = known; await play(none, { picked: "beta" }); assert.equal(none.episode.videoUrl, undefined, "none is made up");
  const adult = page(); adult.KNOWN_SOURCE_SERVERS = known; adult.episode.videoUrl = "/api/source?fixture=alpha"; adult.episode.selectedSourceId = "beta";
  await play(adult, { adult: true }); assert.equal(adult.episode.videoUrl, "/api/source?fixture=alpha");
});

test("moving on while the pick is checked starts nothing", async () => {
  const c = page();
  c.answers.beta = Promise.resolve().then(() => { c.state.activeEpisode = { episode: { id: "e6", sourceOptions: [] } }; return true; });
  const result = await play(c, { picked: "beta" });
  assert.deepEqual([result.mounts.length, result.toasts.length, result.automatic], [0, 0, 0]);
});

test("without a pick, and on the 18+ side, playback starts as before", async () => {
  assert.deepEqual(await play(page()), { mounts: ["alpha /api/source?fixture=alpha alpha"], toasts: [], popups: ["Episode 5"], automatic: 1 });
  const c = page(); c.episode.selectedSourceId = "gamma";
  assert.deepEqual(await play(c, { adult: true }), { mounts: ["gamma /api/source?fixture=gamma gamma"], toasts: [], popups: ["Episode 5"], automatic: 0 });
  assert.equal(c.options.length, 0);
});

test("stopping, for whatever reason, ends a check that is still running", () => {
  assert.match(section(client, "function stopActivePlayback() {", "teardownPlayerAutoHide();"), /viewerServerRequest = null;/);
});

// ── A server that breaks ──
// The page's own error handler, for a player that shows "beta" at second 52.
function breaks(c, { picked = "beta", replaced = "alpha", found = null, context = { attempt: 1 } } = {}) {
  const render = section(client, "function renderDirectVideoPlayer(", "async function findRuntimePlaybackFallback(");
  const from = render.indexOf('player?.addEventListener("error", async () => {');
  const events = [], beta = c.episode.sourceOptions.find((source) => source.id === "beta"); let onError;
  if (picked) c.viewerServers.set("neutral-show:e5", { id: picked, language: "sub", replaced });
  Object.assign(c, {
    player: { ...c.controller, currentTime: 52, addEventListener: (_name, fn) => { onError = fn; }, destroy: () => events.push("closed") },
    selectedSource: beta, getSelectedEpisodeSource: () => beta, iframe: {}, skipShow: c.show, recoverySettings: null, lastPlaybackPosition: 0,
    playbackContext: context, isPlaybackAttemptCurrent: () => c.state.activeEpisode.episode.id === "e5", streamType: "file", useApkPlayer: true,
    adultPlayback: c.adultPlayback || null, recoveringPlayback: false, _activeProgressPlayer: null, console: { error() {}, warn() {} },
    recordPlaybackFamilyHealth() {}, saveWatchProgress() {}, renderPlayerPopupMessage() {},
    findRuntimePlaybackFallback: async () => { events.push("search"); return found && c.episode.sourceOptions.find((source) => source.id === found); },
    selectEpisodePlaybackSource: (_episode, id) => events.push(`select ${id}`), showToast: (text) => events.push(text), renderPlaybackError: () => events.push("error screen")
  });
  vm.runInContext(render.slice(from, render.indexOf("  const resumeAt", from)), c);
  return onError().then(() => events);
}

test("an unavailable StreamOrigin URL retries the same release on MEGA once", async () => {
  const c = page();
  c.adultPlayback = { mega: "fixture" };
  const calls = [];
  c.switchAdultRelease = (show, episode, player, id, choice) => {
    assert.equal(show, c.show);
    assert.equal(episode, c.episode);
    assert.equal(player, c.player);
    calls.push([id, choice.mega]);
  };
  assert.deepEqual(await breaks(c), []);
  assert.deepEqual(calls, [["beta", "fixture"]]);
  assert.equal(c.recoveringPlayback, true);
});

test("a picked server that breaks: straight back to the one it replaced, where the viewer was", async () => {
  const c = page();
  assert.deepEqual(await breaks(c), ["closed", "select alpha", "That server stopped responding. Back to the previous one."]);
  assert.deepEqual(plain(c.log), ["start alpha at 52"]);
  assert.deepEqual([c.handoff.volume, c.handoff.rate, [...c.handoff.excludedMedia]], [0.5, 1.25, ["/api/source?fixture=beta"]]);
  assert.deepEqual(plain([...c.viewerServers.values()]), [{ id: "alpha", language: "sub" }], "a second failure searches as usual");
  assert.deepEqual([c.options.length, c.options[0].timeoutMs, c.options[0].softFailure], [1, 2800, true]);
});

test("the usual search runs when the replaced server does not answer either", async () => {
  const c = page(); c.answers.alpha = false;
  assert.deepEqual(await breaks(c, { found: "gamma" }), ["closed", "search", "select gamma", "The current server is unavailable. Playing a verified backup."]);
  assert.equal(c.viewerServers.size, 0);
  const none = page(); none.answers.alpha = false;
  assert.deepEqual(await breaks(none), ["closed", "search", "error screen"]);
});

test("there is no way back to a server that broke, that is gone, or that was never there", async () => {
  const failed = page(); failed.episode._failedSourceIds = new Set(["alpha"]);
  const gone = page({ sources: [direct("beta"), direct("gamma")] });
  for (const [c, how] of [[failed, {}], [gone, {}], [page(), { replaced: "" }], [page(), { picked: "gamma" }], [page(), { picked: "" }]]) {
    assert.deepEqual(await breaks(c, { found: "gamma", ...how }), ["closed", "search", "select gamma", "The current server is unavailable. Playing a verified backup."]);
    assert.deepEqual([c.options.length, c.viewerServers.size], [0, 0]);
  }
});

test("while a broken server is replaced, a press in the list gets what the viewer was watching; afterwards it is gone", async () => {
  const c = page({ sources: [direct("alpha"), direct("beta", { verifiedAt: 5 }), direct("gamma", { verifiedAt: 5 })] }); c.answers.alpha = false;
  let during; const done = breaks(c, { found: "" });
  during = c.activeRecoveryPositions.get(c.episode); await done;
  assert.deepEqual([during.position, during.rate], [52, 1.25]);
  assert.equal(c.activeRecoveryPositions.has(c.episode), false, "or a later start would jump there");
  assert.deepEqual(plain(c.episode.sourceOptions.map((source) => source.verifiedAt ?? null)), [null, 0, 5], "its proof no longer counts, the others' does");
  for (const context of [{ attempt: 1 }, null]) {
    const left = page(); left.answers.alpha = Promise.resolve().then(() => { left.state.activeEpisode = { episode: { id: "e6", sourceOptions: [] } }; return true; });
    assert.deepEqual(await breaks(left, { context }), ["closed"]); assert.equal(left.activeRecoveryPositions.has(left.episode), false);
  }
});

test("a player that never played does not lose the place", () => {
  const c = page(); c.controller.currentTime = 0; c.controller._startsAt = 615;
  assert.equal(c.playbackHandoff(c.show, c.episode, c.controller).position, 615);
  c.controller._startsAt = 0; assert.equal(c.playbackHandoff(c.show, c.episode, c.controller).position, 33);
  const saves = section(client, "function saveWatchProgress(", "\n}\n"), end = section(client, "  const resumeAt = getResumePosition(episode);\n  // ", "\n}\n");
  assert.match(saves, /if \(!opts\.completed && !video\.currentTime && video\._startsAt\) return;/);
  assert.match(end, /if \(player && canPickServer\(skipShow\)\) player\._startsAt = resumeAt;/, "the 18+ side saves as it did");
  assert.match(end, /if \(player\._startsAt\) player\._startsAt = 0;/);
});

test("leaving while the way back is checked starts nothing", async () => {
  const c = page();
  c.answers.alpha = Promise.resolve().then(() => { c.state.activeEpisode = { episode: { id: "e6", sourceOptions: [] } }; return true; });
  assert.deepEqual(await breaks(c), ["closed"]);
  assert.deepEqual([plain(c.log), c.viewerServers.size, c.episode._playbackFallbackPromptActive], [[], 0, false]);
});

test("the pick remembers which server it replaced, if one was on screen", async () => {
  const c = page(); c.controller._mountedPlaybackSource = direct("alpha");
  await c.switchViewerServer("beta");
  assert.deepEqual(plain([...c.viewerServers.values()]), [{ id: "beta", language: "sub", replaced: "alpha" }]);
  c.playViewerServer("gamma"); // from the error screen: nothing was playing
  assert.deepEqual(plain([...c.viewerServers.values()]), [{ id: "gamma", language: "sub" }]);
});

// ── Between the page and the player ──
function controllerOf(options) {
  const posted = [], listeners = {};
  const contentWindow = { postMessage: (message) => posted.push(JSON.parse(message)) };
  const c = vm.createContext({ playerWords: (english) => english,
    Event, window: { addEventListener: (name, fn) => { listeners[name] = fn; }, removeEventListener() {} },
    document: { querySelector: () => null, createDocumentFragment: () => new EventTarget() }, state: { uiPreferences: {} },
    postApkPlayerCommand: (frame, command, value) => frame.contentWindow.postMessage(JSON.stringify({ vcmd: command, val: value })),
    playerFitScaleValue: () => 0, getLanguagePreferences: () => ({}), getEpisodeNavigationTargets: () => ({})
  });
  vm.runInContext(section(client, "function createApkPlayerController(", "function postApkPlayerCommand("), c);
  const controller = c.createApkPlayerController({ contentWindow, addEventListener: (name, fn) => { listeners[`frame ${name}`] = fn; } }, options);
  const say = (command, value) => listeners.message({ source: contentWindow, origin: "", data: JSON.stringify({ vcmd: command, val: value }) });
  return { controller, say, load: () => listeners["frame load"](), servers: () => posted.filter((entry) => entry.vcmd === "servers").map((entry) => entry.val) };
}

test("the player gets its list when it loads and whenever it asks; a press goes to the page", () => {
  const pressed = [];
  const { controller, say, load, servers } = controllerOf({ servers: () => ({ current: "alpha", checking: "", servers: [] }), onServer: (id) => pressed.push(id) });
  load(); say("servers"); controller.syncServers("Neutral message");
  assert.deepEqual(servers().map((menu) => menu.notice), ["", "", "Neutral message"]);
  assert.equal(servers()[0].current, "alpha");
  say("server", "beta"); assert.deepEqual(pressed, ["beta"]);
  controller.destroy(); controller.syncServers();
  assert.equal(servers().length, 3, "a removed player is left alone");
});

test("how the viewer was watching survives a player that never got ready", () => {
  const own = { position: 3, volume: 0.8, rate: 1, muted: false, subtitles: false };
  const had = (controller) => [controller.volume, controller.playbackRate, controller.muted, controller.subtitleVisibility];
  const next = controllerOf({ recovery: { volume: 0.42, rate: 1.25, muted: true, subtitles: true } });
  next.say("volume", own);
  assert.deepEqual(had(next.controller), [0.42, 1.25, true, true], "the player's own defaults do not count yet");
  assert.equal(next.controller.currentTime, 3);
  next.say("loadedmetadata", own); next.say("volume", { ...own, volume: 0.1, rate: 2 });
  assert.deepEqual(had(next.controller), [0.1, 2, false, false], "from then on the viewer changes them there");
  const first = controllerOf({});
  first.say("volume", own);
  assert.deepEqual(had(first.controller), [0.8, 1, false, false]);
});

test("a player that may not change servers is never told about them", () => {
  const { say, load, servers } = controllerOf({});
  load(); say("servers"); say("server", "beta");
  assert.equal(servers().length, 0);
  const options = section(client, "function renderDirectVideoPlayer(", "async function findRuntimePlaybackFallback(");
  assert.match(options, /canPickServer\(skipShow\) \? \{\s*servers:/, "the 18+ side gets neither the list nor the press");
});

// ── The player's own menu ──
function menu() {
  const sent = [], rows = [], removed = [], shown = [], reachable = [], classes = new Set(), on = {};
  const c = vm.createContext({ playerWords: (english) => english,
    tr: (english) => english,
    sent, rows, removed, shown, reachable, classes, on, serverMenu: null, drawnServerMenu: "", sheet: 0,
    openOptionsSheet() {}, makeControlAccessible: (name, press) => { reachable.push(name); assert.equal(press, c.openOptionsSheet); },
    send: (command, value) => sent.push(value === undefined ? command : `${command} ${value}`),
    closeOptionsSheet() {}, refreshOptionsSheet() { c.sheet += 1; },
    document: { createElement: () => ({ set textContent(value) { this.innerHTML = String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); } }) },
    art: { notice: { show: "" }, on: (name, fn) => { on[name] = fn; },
      // As in Artplayer: a change of a row shows the first level again.
      setting: { show: false, active: [{ name: "first level" }], update: (row) => { rows.push(row); c.art.setting.active = [row]; c.art.template.$setting.scrollTop = 0; return row; },
        render: (level) => { shown.push(level); c.art.setting.active = level; }, remove: (name) => { removed.push(name); } },
      template: { $setting: { scrollTop: 0 }, $player: { classList: { contains: (name) => classes.has(name), toggle: (name, yes) => { if (yes) classes.add(name); else classes.delete(name); } } } } }
  });
  vm.runInContext(section(player, "  const SERVER_ICON = ", "  function sheetMenus() {"), c);
  return c;
}
const two = { current: "a", checking: "", servers: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] };

test("no list from the page, no row and no question", () => {
  const c = menu(); c.wireServerMenu(); c.on.setting(true);
  assert.deepEqual([c.rows.length, c.removed.length, c.sent.length], [0, 0, 0]);
});

test("the row comes with the second server, is redrawn only for a change and goes with it", () => {
  const c = menu(); c.wireServerMenu();
  c.receiveServers({ current: "a", servers: [{ id: "a", label: "Alpha" }] });
  assert.equal(c.rows.length, 0, "one server is no choice");
  c.receiveServers(two); c.receiveServers(two);
  assert.equal(c.rows.length, 1, "an equal list keeps an open menu where it is");
  assert.equal(c.rows[0].tooltip, "Alpha");
  assert.deepEqual(plain(c.rows[0].selector), [{ html: "Alpha", value: "a", default: true }, { html: "Beta", value: "b", default: false }]);
  assert.equal(c.classes.has("ztv-has-servers"), true);
  assert.equal(c.sheet, 1, "an open sheet is redrawn for a change only");
  assert.deepEqual(plain(c.reachable), ["setting"], "the gear answers to the keyboard once there is a choice");
  c.on.setting(true); c.on.setting(false);
  assert.deepEqual(plain(c.sent), ["servers"], "opening the menu asks for servers found since");
  c.receiveServers({}); assert.deepEqual(plain(c.removed), ["ztv-server"]); assert.equal(c.classes.has("ztv-has-servers"), false);
  // A restart inside the player builds a new Artplayer: the row is drawn again.
  c.receiveServers(two); c.wireServerMenu(); assert.equal(c.rows.length, 3);
});

test("a menu that is open further in stays there when the row changes", () => {
  const c = menu(); c.receiveServers(two);
  const [row] = c.rows, change = () => c.receiveServers({ ...two, checking: c.serverMenu.checking ? "" : "b" });
  change(); assert.equal(c.shown.length, 0, "closed: nothing to keep");
  c.art.setting.show = true; c.art.setting.active = [row]; change(); assert.equal(c.shown.length, 0, "on the first level: it is shown anyway");
  // Artplayer updates the row it has: its entries carry it as their parent.
  c.art.setting.update = (next) => { Object.assign(row, next); c.art.setting.active = [row]; c.art.template.$setting.scrollTop = 0; return row; };
  c.art.setting.active = [{ $parent: row }]; c.art.template.$setting.scrollTop = 48; change();
  assert.equal(c.shown.at(-1), row.selector, "in the list: the new list"); assert.equal(c.art.template.$setting.scrollTop, 48);
  const speeds = [{ $parent: { name: "playback-rate" } }]; c.art.setting.active = speeds; change();
  assert.equal(c.shown.at(-1), speeds, "elsewhere: where the viewer was");
});

test("a press shows the check and leaves the tick on what plays", () => {
  const c = menu(); c.receiveServers(two);
  const value = c.rows[0].onSelect({ value: "b" });
  assert.deepEqual(plain(c.sent), ["server b"]); assert.equal(value, "Checking..."); assert.equal(c.art.notice.show, "Checking Beta..."); assert.equal(c.art.setting.show, false);
  // Artplayer ticks the pressed name by itself: the row is drawn again.
  assert.equal(c.rows.length, 2); assert.equal(c.rows[1].selector.find((entry) => entry.default).value, "a");
  c.receiveServers({ ...two, notice: "Beta did not respond. This one keeps playing." });
  assert.equal(c.art.notice.show, "Beta did not respond. This one keeps playing."); assert.equal(c.rows.at(-1).tooltip, "Alpha");
});

test("pressing the one that plays asks nothing, except to take a check back", () => {
  const c = menu(); c.receiveServers(two);
  c.chooseServer("a"); c.chooseServer("gone"); assert.equal(c.sent.length, 0);
  c.chooseServer("b"); c.chooseServer("a");
  assert.deepEqual(plain(c.sent), ["server b", "server a"]); assert.equal(c.serverMenuValue(), "Alpha");
});

test("while casting a press only explains itself", () => {
  const c = menu(); c.receiveServers(two); c.classes.add("ztv-is-casting");
  c.chooseServer("b");
  assert.equal(c.sent.length, 0); assert.equal(c.art.notice.show, "Stop casting to change the server.");
});

test("a server's name is only ever text", () => {
  const c = menu(); c.receiveServers({ ...two, servers: [{ id: "a", label: "<img src=x onerror=1>" }, { id: "b", label: "B & C" }, { id: "", label: "no id" }, null, { id: "d" }] });
  assert.equal(c.rows[0].tooltip, "&lt;img src=x onerror=1&gt;");
  assert.deepEqual(plain(c.rows[0].selector.map((entry) => entry.html)), ["&lt;img src=x onerror=1&gt;", "B &amp; C"]);
});
