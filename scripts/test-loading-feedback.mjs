import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const client = readFileSync(new URL("../client.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
function section(start, end) {
  const from = client.indexOf(start);
  const to = client.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from);
  return client.slice(from, to);
}

test("an episode press survives list refreshes and leaving the detail cancels the deferred render", () => {
  const show = {};
  const row = { isConnected: true };
  const state = { activeShow: show, activeOpenToken: 1 };
  let active = true;
  const timers = new Map();
  let id = 0;
  const rendered = [];
  const c = vm.createContext({
    state, episodeList: { querySelector: () => active ? row : null },
    window: {
      setTimeout: callback => { timers.set(++id, callback); return id; },
      clearTimeout: handle => timers.delete(handle)
    },
    rendered
  });
  vm.runInContext(section("let deferredEpisodeListRender =", "  const restoreSeasonMenu =") + "rendered.push(options); }", c);
  const flush = () => {
    const pending = [...timers.values()];
    timers.clear();
    pending.forEach(run => run());
  };
  c.renderEpisodeList(show, { revision: 1 });
  c.renderEpisodeList(show, { revision: 2 });
  assert.equal(timers.size, 1);
  assert.equal(rendered.length, 0);
  flush();
  assert.equal(rendered.length, 0);
  active = false;
  flush();
  assert.deepEqual(rendered, [{ revision: 2 }]);
  active = true;
  c.renderEpisodeList(show, { revision: 3 });
  state.activeOpenToken++;
  active = false;
  flush();
  assert.equal(rendered.length, 1);
});

function seasonMenuHarness(anchor = { top: 600, bottom: 640, left: 280, width: 160 }) {
  const listeners = new Map();
  const windowListeners = new Map();
  const document = {
    documentElement: { clientWidth: 1280 }, activeElement: null,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name); }
  };
  const item = (label) => ({ label, focus(options) { document.activeElement = this; this.focusOptions = options; }, scrollIntoView() {} });
  const items = [item("Season 1"), item("Season 2")];
  const selector = { append(element) { element.parentElement = this; }, contains: (element) => element === button || element === menu };
  const buttonEvents = new Map();
  const button = {
    ...item("selector"), parentElement: selector, attrs: {},
    getBoundingClientRect: () => anchor,
    setAttribute(name, value) { this.attrs[name] = value; },
    addEventListener: (name, callback) => buttonEvents.set(name, callback)
  };
  const menu = {
    hidden: true, style: {}, offsetWidth: 230, scrollHeight: 340, parentElement: selector,
    contains: (element) => element === menu || items.includes(element),
    querySelector: (query) => query === ".is-selected" ? items[1] : items[0],
    querySelectorAll: () => items,
    addEventListener() {}
  };
  const overlay = { append(element) { element.parentElement = this; } };
  const c = vm.createContext({ document, overlay, refreshFocusables() {}, window: {
    innerHeight: 720,
    addEventListener: (name, callback) => windowListeners.set(name, callback),
    removeEventListener: (name, callback) => { if (windowListeners.get(name) === callback) windowListeners.delete(name); },
    clearTimeout() {}, setTimeout() {}
  } });
  vm.runInContext(section("let activeSeasonMenuClose =", "function renderEpisodeList("), c);
  const close = c.bindSeasonMenu(button, menu);
  const click = () => buttonEvents.get("click")({ stopPropagation() {} });
  return { c, document, button, menu, items, selector, overlay, listeners, windowListeners, click, close };
}

test("season menu opens above its trigger and remains inside phone/tablet/desktop viewports", () => {
  const { c } = seasonMenuHarness();
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [768, 1024], [1024, 768], [1280, 720], [1920, 1080]]) {
    const anchor = { left: width - 160, width: 150, top: height - 100, bottom: height - 60 };
    const box = c.seasonMenuPlacement(anchor, { width, height }, { width: 240, height: 342 });
    assert.equal(box.opensAbove, true);
    assert.ok(box.top >= 8 && box.left >= 8);
    assert.ok(box.left + box.width <= width - 8);
    assert.ok(box.top + box.height < anchor.top);
  }
});

test("season menu uses available height above desktop header and falls below only at the screen edge", () => {
  const { c } = seasonMenuHarness();
  const desktop = c.seasonMenuPlacement({ top: 158, bottom: 198, left: 1000, width: 160 }, { width: 1280, height: 720 }, { width: 240, height: 342 });
  assert.equal(desktop.opensAbove, true);
  assert.equal(desktop.top, 8);
  assert.equal(desktop.height, 144);
  const edge = c.seasonMenuPlacement({ top: 12, bottom: 52, left: 0, width: 140 }, { width: 320, height: 568 }, { width: 400, height: 342 });
  assert.equal(edge.opensAbove, false);
  assert.equal(edge.top, 58);
  assert.equal(edge.width, 304);
});

test("season menu escapes sidebar clipping and focuses the selected season without page scrolling", () => {
  const h = seasonMenuHarness();
  h.click();
  assert.equal(h.menu.parentElement, h.overlay);
  assert.equal(h.document.activeElement, h.items[1]);
  assert.equal(h.items[1].focusOptions.preventScroll, true);
  assert.equal(h.button.attrs["aria-expanded"], "true");
  assert.equal(h.menu.style.top, "252px");
  h.close();
  assert.equal(h.menu.hidden, true);
  assert.equal(h.menu.parentElement, h.selector);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.windowListeners.size, 0);
});

test("season menu Escape stays in details; arrow/Home/End navigation reaches every option", () => {
  const h = seasonMenuHarness();
  h.click();
  const event = (key) => ({ key, target: h.document.activeElement, preventDefault() {}, stopPropagation() { this.stopped = true; } });
  for (const [key, expected] of [["Home", 0], ["ArrowDown", 1], ["ArrowUp", 0], ["End", 1]]) {
    const e = event(key);
    h.listeners.get("keydown")(e);
    assert.equal(h.document.activeElement, h.items[expected]);
    assert.equal(e.stopped, true);
  }
  const escape = event("Escape");
  h.listeners.get("keydown")(escape);
  assert.equal(escape.stopped, true);
  assert.equal(h.document.activeElement, h.button);
  assert.equal(h.menu.hidden, true);
});

test("season menu ignores its own scrolling/clicks and cleans up on outside click, resize or rerender", () => {
  for (const reason of ["outside", "resize", "render", "scroll", "fullscreen"]) {
    const h = seasonMenuHarness();
    h.click();
    h.listeners.get("pointerdown")({ target: h.items[0] });
    h.listeners.get("scroll")({ target: h.menu });
    assert.equal(h.menu.hidden, false);
    if (reason === "outside") h.listeners.get("pointerdown")({ target: {} });
    if (reason === "resize") h.windowListeners.get("resize")();
    if (reason === "render") h.c.dismissSeasonMenu();
    if (reason === "scroll") h.listeners.get("scroll")({ target: {} });
    if (reason === "fullscreen") h.listeners.get("fullscreenchange")();
    assert.equal(h.menu.hidden, true, reason);
    assert.equal(h.listeners.size, 0, reason);
    assert.equal(h.windowListeners.size, 0, reason);
  }
  assert.match(section("function renderEpisodeList(", "const isAdultSourceShow ="), /dismissSeasonMenu\(\)/);
  assert.match(section("function renderEpisodeList(", "const isAdultSourceShow ="), /dataset\.showKey === getShowKey\(show\)/);
  assert.match(client, /if \(restoreSeasonMenu && seasonMenu\) seasonBtn\.click\(\)/);
  assert.match(section("function closeShow(", "function handleWatchBack("), /dismissSeasonMenu\(\)/);
});

function historyRouteHarness(active = true) {
  const calls = [];
  const show = { id: "show-1" };
  const c = vm.createContext({
    state: { activeShow: active ? show : null, pendingDeepLinkShowId: "pending-show", pendingDeepLinkTarget: { playIntent: true } },
    overlay: { hidden: !active },
    appRouter: () => ({ replace: () => assert.fail("history navigation must not replace the destination") }),
    updateRouteMeta: () => {},
    closeShow: (options) => calls.push({ action: "close", ...options }),
    setRoute: (route, options) => calls.push({ action: "route", route, ...options }),
    applyDiscoveryRoute: () => {},
    ensureNotFoundSection: () => {},
    showAuthModal: () => {},
    findShowBySlugOrId: () => show,
    openShow: (id, target) => calls.push({ action: "open", id, ...target })
  });
  vm.runInContext(section("function handleCleanRoute(", "function getStableShowHue("), c);
  return { c, calls };
}

test("browser/phone Back closes details immediately on every non-detail destination", () => {
  for (const name of ["home", "schedule", "library", "not-found", "login"]) {
    const { c, calls } = historyRouteHarness();
    c.handleCleanRoute({ name, appRoute: name, path: "/" });
    assert.deepEqual(calls[0], { action: "close", skipHistory: true, immediate: true }, name);
    assert.equal(c.state.pendingDeepLinkShowId, null);
    assert.equal(c.state.pendingDeepLinkTarget, null);
    assert.equal(calls.find((call) => call.action === "route").skipHistory, true);
  }
});

test("initial Home routing cancels pending deep links without unnecessary close work", () => {
  const { c, calls } = historyRouteHarness(false);
  c.handleCleanRoute({ name: "home", appRoute: "home" });
  assert.equal(calls.some((call) => call.action === "close"), false);
  assert.equal(c.state.pendingDeepLinkShowId, null);
});

test("Forward and direct detail/watch routes still open their target without changing history", () => {
  for (const name of ["anime", "anime-seasons", "anime-season", "anime-episode", "watch"]) {
    const { c, calls } = historyRouteHarness();
    c.handleCleanRoute({ name, params: { animeId: "show-1" }, target: { playIntent: name === "watch", episodeNumber: 2 } });
    assert.equal(calls.some((call) => call.action === "close"), false);
    assert.deepEqual(calls.find((call) => call.action === "open"), {
      action: "open", id: "show-1", playIntent: name === "watch", episodeNumber: 2, skipHistory: true
    });
  }
});

function closeShowHarness() {
  const classes = (initial = []) => {
    const values = new Set(initial);
    return { add: (name) => values.add(name), remove: (name) => values.delete(name), contains: (name) => values.has(name) };
  };
  const calls = [];
  const timers = [];
  const c = vm.createContext({
    state: { activeShow: { id: "show-1" }, activeOpenToken: "opening-show", activeEpisode: {}, activeEpisodeUrl: "video.mp4", playIntent: true, route: "home" },
    overlay: { hidden: false, classList: classes() },
    episodeList: { hidden: false, innerHTML: "episode rows" },
    document: { body: { classList: classes(["has-embedded-player", "watch-detail-open"]) }, querySelector: () => null },
    location: { pathname: "/watch/show-1/s1-e2" },
    appRouter: () => ({ replace: (path) => calls.push(["replace", path]) }),
    routePathFor: () => "/",
    updateRouteMeta: () => {},
    clearMegaPreparation: () => calls.push(["cancel-preparation"]),
    stopActivePlayback: () => calls.push(["stop"]),
    _latestEpisodeRowsObserver: { disconnect: () => calls.push(["disconnect"]) },
    setPlayerCinemaOpen: () => {},
    setWatchDetailLoading: () => {},
    hideAdultGalleryPanel: () => {},
    dismissSeasonMenu: () => calls.push(["dismiss-season-menu"]),
    refreshFocusables: () => {},
    renderCarousel: () => {},
    resumeVisibleMetadataWarm: () => {},
    setTimeout: (callback) => timers.push(callback)
  });
  vm.runInContext(section("function closeShow(", "function handleWatchBack("), c);
  return { c, calls, timers };
}

test("history close stops playback, unlocks the page, and invalidates pending detail work", () => {
  const { c, calls, timers } = closeShowHarness();
  c.closeShow({ skipHistory: true, immediate: true });
  assert.equal(c.overlay.hidden, true);
  assert.equal(c.state.activeShow, null);
  assert.equal(c.state.activeEpisode, null);
  assert.equal(c.state.activeEpisodeUrl, "");
  assert.equal(calls.filter(([action]) => action === "cancel-preparation").length, 1);
  assert.equal(c.state.playIntent, false);
  assert.notEqual(c.state.activeOpenToken, "opening-show");
  assert.equal(c.document.body.classList.contains("watch-detail-open"), false);
  assert.equal(c.document.body.classList.contains("has-embedded-player"), false);
  assert.equal(c.overlay.classList.contains("is-closing"), false);
  assert.equal(timers.length, 0);
  assert.equal(calls.filter(([action]) => action === "stop").length, 1);
  assert.equal(calls.some(([action]) => action === "replace"), false);
});

test("an old animated close cannot erase a show reopened by Forward", () => {
  const { c, timers } = closeShowHarness();
  c.closeShow();
  assert.equal(c.overlay.hidden, false, "normal button close keeps its existing animation");
  assert.notEqual(c.state.activeOpenToken, "opening-show");
  c.state.activeOpenToken = "reopened-show";
  c.state.activeShow = { id: "show-2" };
  c.overlay.classList.remove("is-closing");
  timers[0]();
  assert.equal(c.overlay.hidden, false);
  assert.equal(c.state.activeShow.id, "show-2");
  assert.match(section("async function openShow(", "function selectedEpisodeMatchesTarget("), /overlay\.hidden = false;\s*overlay\.classList\.remove\("is-closing"\)/);
});

test("Back can immediately finish a close already animating without rewriting history", () => {
  const { c, calls, timers } = closeShowHarness();
  c.closeShow();
  c.closeShow({ skipHistory: true, immediate: true });
  assert.equal(c.overlay.hidden, true);
  assert.equal(c.state.activeShow, null);
  assert.equal(calls.filter(([action]) => action === "replace").length, 1);
  c.state.activeOpenToken = "reopened-show";
  c.state.activeShow = { id: "show-2" };
  c.overlay.hidden = false;
  timers[0]();
  assert.equal(c.overlay.hidden, false);
  assert.equal(c.state.activeShow.id, "show-2");
});

test("title card highlights follow hover or explicit keyboard/TV focus, not restored browser focus", () => {
  const from = styles.indexOf(".show-card:is(:hover, .is-tv-focused) {");
  const to = styles.indexOf(".show-card:active {", from);
  assert.ok(from >= 0 && to > from);
  const highlightRules = styles.slice(from, to);
  assert.doesNotMatch(highlightRules, /:focus-visible|:focus-within/);
  assert.match(highlightRules, /\.show-card\.is-tv-focused \.thumb-art/);
  assert.match(highlightRules, /\.show-card:hover \.thumb-art/);
});

test("moving the pointer clears title focus without losing keyboard or remote navigation", () => {
  const classes = new Set(["focusable"]);
  const card = {
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name)
    }
  };
  const listeners = new Map();
  const c = vm.createContext({
    lastInputWasPointer: false,
    document: {
      querySelectorAll: () => classes.has("is-tv-focused") ? [card] : [],
      addEventListener: (name, handler) => listeners.set(name, handler)
    }
  });
  vm.runInContext(section("function refreshFocusables()", "// Focus an element for D-pad/remote use"), c);
  vm.runInContext(section('document.addEventListener("focusin", (event) => {', 'document.querySelectorAll("[data-route]")'), c);
  listeners.get("focusin")({ target: card });
  assert.equal(classes.has("is-tv-focused"), true);
  listeners.get("pointermove")();
  assert.equal(classes.has("is-tv-focused"), false);
  listeners.get("focusin")({ target: card });
  assert.equal(classes.has("is-tv-focused"), false, "restoring focus after a mouse click must not select the title");
  vm.runInContext("lastInputWasPointer = false", c);
  listeners.get("focusin")({ target: card });
  assert.equal(classes.has("is-tv-focused"), true, "keyboard/TV focus remains visible");
  listeners.get("pointerdown")();
  assert.equal(classes.has("is-tv-focused"), false);
});

test("title highlights stop transitioning immediately after the pointer leaves", () => {
  const from = styles.indexOf("/* Hover can ease in;");
  const to = styles.indexOf(".watch-overlay {", from);
  assert.ok(from >= 0 && to > from);
  const exitRules = styles.slice(from, to);
  assert.match(exitRules, /\.show-card:not\(:hover\):not\(\.is-tv-focused\)::after/);
  assert.match(exitRules, /\.thumb-art, \.thumb-poster, \.show-title, \.show-meta, \.episode-pill, \.continue-play/);
  assert.match(exitRules, /\.release-card:not\(:hover\):not\(\.is-tv-focused\)/);
  assert.match(exitRules, /transition-duration: 0s/);
  assert.match(exitRules, /transition-delay: 0s/);
  assert.match(styles, /\.continue-card:is\(:hover, \.is-tv-focused\) \.continue-play/);
  assert.match(styles, /\.release-card:is\(:hover, \.is-tv-focused\) \.release-open/);
});

test("install recommendation uses the native PWA event without API work", () => {
  const feature = section(
    "let deferredInstallPrompt",
    'if ("serviceWorker" in navigator)'
  );
  assert.match(html, /id="installRecommendation"/);
  assert.match(html, /id="installRecommendationAction"/);
  assert.match(html, /id="installRecommendationNever"/);
  assert.match(styles, /body:not\(\[data-route="home"\]\) \.install-recommendation/);
  assert.match(feature, /beforeinstallprompt/);
  assert.doesNotMatch(feature, /event\.preventDefault\(\)/);
  assert.match(feature, /appinstalled/);
  assert.match(feature, /window\.ZenkaiNative/);
  assert.match(feature, /!isAppInstallationComplete\(\)/);
  assert.match(feature, /display-mode: standalone/);
  assert.match(client, /data-install-app/);
  assert.match(feature, /deferredInstallPrompt = event/);
  assert.doesNotMatch(feature, /\bfetch\s*\(/);
});

test("leave the browser install promotion available on every route and retain the Settings action", () => {
  const handlers = new Map();
  const node = { dataset: {}, addEventListener() {}, setAttribute() {} };
  const state = { route: "home" };
  const location = { pathname: "/" };
  let overlay = false;
  let scheduled = 0;
  const c = vm.createContext({ state, location, document: { getElementById: () => node, body: { matches: () => overlay } },
    window: { addEventListener: (name, cb) => handlers.set(name, cb) },
    renderSettings() {}, updateInstallRecommendationCopy() {}, isIosSafariInstallCandidate: () => false,
    canOfferInstallRecommendation: () => true, scheduleInstallRecommendation: () => { scheduled++; } });
  vm.runInContext("let deferredInstallPrompt;" + section("function installRecommendationHomeVisible()", "function showInstallRecommendation(")
    + section("function setupInstallRecommendation()", 'if ("serviceWorker" in navigator)'), c);
  const offer = (expected) => {
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    handlers.get("beforeinstallprompt")(event);
    assert.equal(prevented, expected);
    assert.equal(vm.runInContext("deferredInstallPrompt", c), event);
  };
  offer(false);
  location.pathname = "/watch/sample/s1-e2";
  offer(false);
  location.pathname = "/";
  overlay = true;
  offer(false);
  overlay = false;
  state.route = "settings";
  offer(false);
  assert.equal(scheduled, 0);
});

test("install recommendation supports temporary dismissal and persistent opt-out", () => {
  const pureHelpers = section(
    "const INSTALL_RECOMMENDATION_DISABLED_KEY",
    "function updateInstallRecommendationCopy()"
  );
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, String(value))
  };
  const c = vm.createContext({
    window: { matchMedia: () => ({ matches: false }), navigator: {} },
    navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
    localStorage: storage,
    isAndroidTV: () => false
  });
  vm.runInContext(pureHelpers, c);
  assert.equal(c.canOfferInstallRecommendation(), true);
  vm.runInContext("installRecommendationDismissedForPage = true", c);
  assert.equal(c.canOfferInstallRecommendation(), false);
  vm.runInContext("installRecommendationDismissedForPage = false", c);
  assert.equal(c.canOfferInstallRecommendation(), true);
  c.permanentlyDisableInstallRecommendation(storage);
  assert.equal(c.canOfferInstallRecommendation(), false);
  vm.runInContext("installRecommendationDismissedForPage = false", c);
  assert.equal(c.canOfferInstallRecommendation(), false);
  assert.equal(values.get("zenkaitv-install-recommendation-disabled-v1"), "1");
});

test("returning Home leaves Continue Watching to the main render", () => {
  const sections = ["continueWatching", "continueWatchingAdult", "latest"].map((id) => {
    const classes = new Set();
    const attributes = {};
    return {
      id,
      classes,
      attributes,
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
        contains: (name) => classes.has(name)
      },
      setAttribute: (name, value) => { attributes[name] = value; }
    };
  });
  let renders = 0;
  const c = vm.createContext({
    state: { route: "home" },
    document: { querySelectorAll: (selector) => selector === "[data-section]" ? sections : [] },
    searchInputTop: null, searchInputLibrary: null, addonSections: null,
    renderContinueWatching: () => { renders += 1; }
  });
  vm.runInContext(section("function syncRouteVisibility()", "function scrollToRoute("), c);
  c.syncRouteVisibility();
  assert.equal(renders, 0);
  c.state.route = "library";
  c.syncRouteVisibility();
  assert.equal(sections[0].attributes["aria-hidden"], "true");
  assert.equal(sections[1].attributes["aria-hidden"], "true");
});

test("Latest Episodes cards target the feed episode, not the catalog episode count", () => {
  const c = vm.createContext({
    parseEpisodeNumber: (value) => Number.isFinite(Number(value)) ? Number(value) : null,
    extractSeasonNumber: () => 1,
    cardEpisodeNumber: (show) => show.sourceEpisodeCount
  });
  vm.runInContext(section("function getCardTarget(", "function cardMeta("), c);
  const target = c.getCardTarget({ _av1Episode: 7, canonicalSeasonNumber: 3, sourceEpisodeCount: 12 });
  assert.equal(target.seasonNumber, 3);
  assert.equal(target.episodeNumber, 7);
});

test("Latest Episodes click opens its selected episode without autoplay", () => {
  const listeners = new Map();
  const opened = [];
  const c = vm.createContext({
    document: { addEventListener: (name, callback) => listeners.set(name, callback) },
    episodeList: null,
    state: { pendingLatestEpisodeReveal: null },
    openShow: (id, target) => opened.push({ id, target }),
    preloadOpenShow: () => {}
  });
  vm.runInContext(section("let _openButtonsDelegated = false;", "function openCarouselShow()"), c);
  c.wireOpenButtons();
  const click = (latest) => {
    const button = {
      dataset: { openShow: "show-1", openSeason: "2", openEpisode: "11", openProviderSlug: "show-1", openProviderEpisode: "11" },
      closest: (selector) => selector === "#latestGrid" && latest ? {} : null
    };
    listeners.get("click")({ target: { closest: () => button }, preventDefault: () => {} });
    return opened.at(-1).target;
  };
  const latest = click(true);
  assert.equal(latest.revealLatestEpisode, true);
  assert.equal(latest.playIntent, false);
  assert.equal(latest.episodeNumber, "11");
  assert.equal(latest.providerEpisodeId, "11");
  assert.equal(click(false).revealLatestEpisode, false);
});

test("latest episode reveal scrolls only the compact detail panel", () => {
  const scrolls = [];
  const overlay = { scrollTop: 175 };
  const panel = {
    scrollTop: 200,
    clientHeight: 1000,
    closest: (selector) => selector === ".watch-overlay" ? overlay : null,
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTo: (options) => scrolls.push(options)
  };
  const selectedRow = {
    closest: (selector) => selector === ".watch-panel" ? panel : null,
    getBoundingClientRect: () => ({ top: 800, height: 80 }),
    scrollIntoView: () => assert.fail("must not scroll both compact ancestors")
  };
  const rows = { querySelector: () => selectedRow };
  const c = vm.createContext({
    state: { pendingLatestEpisodeReveal: "open-1", activeOpenToken: "open-1", playIntent: false },
    episodeList: { querySelector: () => rows },
    getComputedStyle: (node) => ({ overflowY: node === panel ? "auto" : "visible" })
  });
  vm.runInContext(section("let _latestEpisodeRowsObserver = null;", "function observeLatestEpisodeRows()"), c);
  c.revealLatestSelectedEpisode();
  assert.equal(overlay.scrollTop, 0);
  assert.equal(scrolls.length, 1);
  assert.equal(scrolls[0].top, 540);
  assert.equal(scrolls[0].behavior, "instant");
});

test("player Back reveals episodes without scrolling the fixed overlay", () => {
  const scrolls = [];
  const overlay = { scrollTop: 140 };
  const panel = {
    scrollTop: 120,
    getBoundingClientRect: () => ({ top: 20 }),
    closest: (selector) => selector === ".watch-overlay" ? overlay : null,
    scrollTo: (options) => scrolls.push(options)
  };
  const side = {
    getBoundingClientRect: () => ({ top: 520 }),
    closest: (selector) => selector === ".watch-panel" ? panel : null,
    scrollTo: () => assert.fail("the panel is the compact layout scroller")
  };
  const c = vm.createContext({
    episodeList: { closest: (selector) => selector === ".watch-side" ? side : null },
    getComputedStyle: (node) => ({ overflowY: node === panel ? "auto" : "visible" })
  });
  vm.runInContext(section("function revealEpisodeBrowserPanel()", "function showEpisodeListTab("), c);
  c.revealEpisodeBrowserPanel();

  assert.equal(overlay.scrollTop, 0);
  assert.equal(scrolls.length, 1);
  assert.equal(scrolls[0].top, 620);
  assert.equal(scrolls[0].behavior, "auto");
});

test("on a phone, player Back goes on to the episode that was playing", () => {
  const revealedAt = (row) => {
    const scrolls = [];
    const panel = {
      scrollTop: 120, closest: () => null,
      getBoundingClientRect: () => ({ top: 20, bottom: 820 }), scrollTo: ({ top }) => scrolls.push(top)
    };
    const side = { getBoundingClientRect: () => ({ top: 520 }), closest: () => panel };
    const selected = row && { getBoundingClientRect: () => row };
    const c = vm.createContext({
      episodeList: { closest: () => side, querySelector: (selector) => selector === ".ep-row.is-selected" ? selected : null },
      getComputedStyle: () => ({ overflowY: "auto" })
    });
    vm.runInContext(section("function revealEpisodeBrowserPanel()", "function showEpisodeListTab("), c);
    c.revealEpisodeBrowserPanel();
    return scrolls;
  };
  assert.deepEqual(revealedAt(null), [620], "the server list has no episode rows");
  assert.deepEqual(revealedAt({ bottom: 1200, height: 75 }), [620], "already in view below the heading");
  assert.deepEqual(revealedAt({ bottom: 1900, height: 75 }), [1275], "further down: at the bottom edge, with the next one");
});

test("leaving the player ends the wish to play, so a server found later does not open it again", async () => {
  const played = [];
  const episode = { id: "e1", videoUrl: "" };
  const c = vm.createContext({
    state: { activeOpenToken: "open-1", activeShow: null, activeEpisode: { episode }, playIntent: true },
    document: { querySelector: () => ({ querySelector: () => null }), body: { classList: { remove: () => {} } } },
    setPlayerCinemaOpen: () => {}, exitApiFullscreenQuietly: async () => {}, debugPromotion: () => {},
    getEpisodeUrl: (item) => item.videoUrl, playActiveShow: async () => { played.push("opened"); }
  });
  vm.runInContext([
    section("let playerExitToEpisodesPromise = null;", "let hlsScriptPromise = null;"),
    section("function promoteResolvedEpisodeSource(", "function getSelectedEpisodeSource(")
  ].join("\n"), c);
  episode.videoUrl = "video.mp4";
  assert.equal(c.promoteResolvedEpisodeSource(episode), true, "while the viewer waits, the video opens");
  const leaving = c.exitPlayerToSources();
  assert.equal(c.promoteResolvedEpisodeSource(episode), false);
  await leaving;
  assert.equal(c.promoteResolvedEpisodeSource(episode), false);
  assert.deepEqual(played, ["opened"]);
});

test("a retry that the viewer leaves neither plays nor shows its error over the list", async () => {
  let answer;
  const calls = [];
  const episode = { id: "e1" };
  const show = { id: "s1" };
  const button = { addEventListener: (_type, press) => { button.press = press; } };
  const c = vm.createContext({
    state: { activeShow: show, activeEpisode: { episode }, playIntent: false }, show, episode, options: {},
    frame: { querySelector: (selector) => selector === "[data-retry-episode]" ? button : null },
    REGULAR_SOURCE_PROVIDER_KEYS: [], playbackSourceHealthCache: new Map(), getEpisodePlaybackSources: () => [],
    resetRegularEpisodeSourceResolution: () => {}, renderPlayerPopupMessage: () => {},
    attachPlaybackFailureFallbacks: () => new Promise((found, failed) => { answer = { found, failed }; }),
    playActiveShow: () => calls.push("plays"), renderPlaybackError: () => calls.push("error")
  });
  vm.runInContext(section('  frame.querySelector("[data-retry-episode]")?.addEventListener("click", () => {\n    if (options.readinessFailure) {', '  frame.querySelector("[data-player-exit]")'), c);
  for (const [end, expected] of [["found", "plays"], ["failed", "error"]]) {
    button.press();
    answer[end]();
    await new Promise(setImmediate);
    assert.deepEqual(calls.splice(0), [expected], end);
    button.press();
    c.state.playIntent = false; // player Back
    answer[end]();
    await new Promise(setImmediate);
    assert.deepEqual(calls.splice(0), [], `${end}, after the viewer left`);
  }
});

test("with the player pinned on top, the selected episode is shown below it", () => {
  // The panel reaches from 20 to 820 and the player covers it down to 240.
  const page = (position = "sticky") => {
    const scrolls = [], classes = new Set();
    const panel = { scrollTop: 500, getBoundingClientRect: () => ({ top: 20, bottom: 820 }), scrollTo: ({ top }) => scrolls.push(top) };
    const player = { closest: () => panel, getBoundingClientRect: () => ({ top: 20, bottom: 240 }) };
    const row = { dataset: { seasonIndex: "0", episodeIndex: "12" }, offsetTop: 1000, offsetHeight: 80, closest: () => null, scrollIntoView: () => assert.fail("would move the fixed overlay too") };
    const c = vm.createContext({
      state: { activeOpenToken: "open-1", pendingLatestEpisodeReveal: null, playIntent: true },
      episodeList: { querySelector: () => row, closest: () => ({ scrollTop: 0, clientHeight: 2000 }) },
      document: { querySelector: (selector) => selector === "#videoFrame" ? player : null, body: { classList: { contains: (name) => classes.has(name), toggle: (name, on) => on ? classes.add(name) : classes.delete(name) } } },
      getComputedStyle: (node) => ({ position: node === player ? position : "static", overflowY: "visible" })
    });
    vm.runInContext([
      section("function pinnedPlayer()", "let _latestEpisodeRowsObserver = null;"),
      section("function revealSelectedEpisode()", "function observeLatestEpisodeRows()"),
      section("function setPlayerCinemaOpen(", "// True when the Fullscreen API")
    ].join("\n"), c);
    return { c, moved: () => vm.runInContext("episodeListMovedFor = selectedEpisodeRowKey()", c), revealed(top) {
      scrolls.length = 0;
      row.getBoundingClientRect = () => ({ top, bottom: top + 80, height: 80 });
      c.revealSelectedEpisode();
      return scrolls;
    } };
  };
  const phone = page();
  assert.deepEqual(phone.revealed(144), [154], "behind the player: to the middle of what is free");
  assert.deepEqual(phone.revealed(780), [790], "below the edge as well");
  assert.deepEqual(phone.revealed(240), [], "in view it stays put");
  phone.c.setPlayerCinemaOpen(true);
  phone.moved();
  assert.deepEqual(phone.revealed(144), [], "the viewer moved the list");
  phone.c.setPlayerCinemaOpen(true);
  assert.deepEqual(phone.revealed(144), [], "the next video is no new page");
  phone.c.setPlayerCinemaOpen(false);
  phone.c.setPlayerCinemaOpen(true);
  assert.deepEqual(phone.revealed(144), [154], "a player that opens moves every row");

  // Wide screens have the list beside the player, and an error stands above the rows.
  for (const position of ["absolute", "relative"]) {
    const other = page(position);
    assert.deepEqual(other.revealed(144), [], position);
    other.moved();
    other.c.setPlayerCinemaOpen(true);
    assert.notEqual(vm.runInContext("episodeListMovedFor", other.c), "", "the viewer's place is kept");
  }
});

test("the visible watch Back button exits playback before closing the anime", () => {
  let exits = 0;
  let closes = 0;
  const c = vm.createContext({
    document: {
      body: { classList: { contains: (name) => name === "player-cinema-open" } },
      querySelector: () => null
    },
    exitPlayerToSources: () => { exits += 1; },
    closeShow: () => { closes += 1; }
  });
  vm.runInContext(section("function handleWatchBack()", "function hideAdultGalleryPanel("), c);
  c.handleWatchBack();
  assert.equal(exits, 1);
  assert.equal(closes, 0);
});

test("fullscreen toggle stays usable on touch browsers and void-returning WebKit", async () => {
  const toasts = [];
  let entered = 0;
  let exited = 0;
  const document = {
    fullscreenElement: null,
    webkitFullscreenElement: null,
    webkitExitFullscreen: () => { exited += 1; }
  };
  const window = {
    innerWidth: 390,
    innerHeight: 844,
    outerWidth: 390,
    outerHeight: 844,
    matchMedia: (query) => ({ matches: query === "(pointer: coarse)" })
  };
  const c = vm.createContext({
    document,
    window,
    navigator: { maxTouchPoints: 5 },
    screen: { width: 390, height: 844 },
    showToast: (message) => toasts.push(message)
  });
  vm.runInContext(section("function isApiFullscreen()", "function getCleanHostName("), c);

  assert.equal(c.isBrowserNativeFullscreen(), false);
  await c.toggleNativeFullscreen({ webkitRequestFullscreen: () => { entered += 1; } });
  assert.equal(entered, 1);
  assert.deepEqual(toasts, []);

  document.webkitFullscreenElement = {};
  await c.toggleNativeFullscreen();
  assert.equal(exited, 1);
  assert.deepEqual(toasts, []);
});

test("Continue Watching sanitizes only the visible saved entries", () => {
  const map = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [String(index), {
    episodeKey: String(index), lastWatchedAt: index, progress: 20
  }]));
  let sanitized = 0;
  const c = vm.createContext({
    getWatchMap: () => map,
    reconcileWatchMapSeasons: () => false,
    persistWatchMap: () => {},
    isResumableWatchEntry: () => true,
    sanitizeWatchEntry: () => { sanitized += 1; }
  });
  vm.runInContext(section("function getContinueWatchingList(", "let _cwTimer"), c);
  const items = c.getContinueWatchingList(20);
  assert.equal(items.length, 20);
  assert.equal(items[0].episodeKey, "999");
  assert.equal(sanitized, 20);
});

test("indexed saved-entry matching preserves row, canonical ID, and title precedence", () => {
  const shows = [
    { id: "row-a", anilistId: 10, malId: 20, title: "First" },
    { id: "row-b", anilistId: 11, malId: 21, title: "Second" },
    { id: "row-c", anilistId: 10, malId: 22, title: "First" }
  ];
  const c = vm.createContext({
    state: { shows },
    normalizeTitle: (value) => String(value).toLowerCase(),
    getShowTitle: (show) => show.title
  });
  vm.runInContext(section("function buildWatchShowLookup(", "function resumeFromContinue("), c);
  const lookup = c.buildWatchShowLookup(shows);
  for (const entry of [
    { showId: "row-b", anilistId: 10 },
    { showId: "stale", anilistId: 10 },
    { showId: "stale", malId: 21 },
    { showId: "20" },
    { showId: "stale", title: "First" }
  ]) {
    assert.equal(c.findShowForWatchEntry(entry, lookup), c.findShowForWatchEntry(entry));
  }
});

test("artwork stays on one selected high-quality file through metadata refreshes", () => {
  const failed = new Set();
  const c = vm.createContext({
    isArtworkLowQuality: () => false,
    ImageResolver: { isImageFailed: url => failed.has(url) }
  });
  vm.runInContext(section("const stableArtworkChoices =", "function getCardPosterCandidates"), c);
  const choose = (show, urls, role = "poster") => c.stableArtworkCandidates(show, urls, role)[0];
  assert.equal(choose({ id: "show-s1" }, ["hq-original", "backup"]), "hq-original");
  assert.equal(choose({ id: "show-s1", tmdbId: 10 }, ["different-poster"]), "hq-original");
  assert.equal(choose({ id: "show-s2" }, ["season-two"]), "season-two");
  assert.equal(choose({ id: "show-s1" }, ["wide-hq"], "backdrop"), "wide-hq");
  failed.add("hq-original");
  assert.equal(choose({ id: "show-s1" }, ["hq-original", "backup"]), "backup");
  assert.equal(choose({ id: "bootstrap-one", anilistId: 1 }, ["canonical-art"]), "canonical-art");
  assert.equal(choose({ id: "provider-one", anilistId: 1 }, ["different-art"]), "canonical-art");
});

test("a decoded old hero cannot reveal or save over a new slide", async () => {
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  const start = render.indexOf("const revealBackdrop = () =>");
  const end = render.indexOf("carouselBackdropImage.onload =", start);
  let finish;
  let current = "slide-one";
  let countdowns = 0;
  const events = [];
  const c = vm.createContext({
    art: "https://cdn.example/slide-one.jpg", deliveredArt: "slide-one", show: { id: "one" }, hasLandscapeBanner: true,
    carouselBackdropImage: { dataset: {}, classList: { toggle: () => {} }, naturalWidth: 1920, getAttribute: () => current, decode: () => new Promise(resolve => { finish = resolve; }) },
    artworkDimensionsAreUseful: () => true,
    isAdultCatalogShow: () => false,
    applyCarouselArtworkLayout: () => {},
    carouselStage: { classList: { remove: () => events.push("reveal") } },
    clearCarouselBlurPlaceholder: () => events.push("clear"),
    signalAppLoader: () => events.push("signal"), writeHeroMemo: () => events.push("save"), getShowTitle: () => "One",
    carouselPictureShown: () => { countdowns += 1; },
    isCinematicProxyUrl: () => true, directCinematicArtworkUrl: () => "", noteCinematicProxyTrouble() {}, noteCinematicProxyLoaded() {}, watchCinematicProxyStall: () => () => {}
  });
  vm.runInContext(render.slice(start, end) + "revealBackdrop();", c);
  current = "slide-two";
  finish();
  await Promise.resolve();
  assert.deepEqual(events, []);
  vm.runInContext("revealBackdrop();", c);
  assert.deepEqual(events, []);
  current = "slide-one";
  vm.runInContext("revealBackdrop();", c);
  finish();
  await Promise.resolve();
  assert.deepEqual(events, ["reveal", "clear", "signal", "save"]);
  assert.equal(countdowns, 1, "only the picture on screen starts its slide's countdown");
});

test("same-slide metadata refreshes retain the pending blurred preview", () => {
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  const start = render.indexOf("if (_carouselPreviewShowId !==");
  const end = render.indexOf("const hiResArt =", start);
  assert.ok(start > 0 && end > start);
  let resets = 0;
  const c = vm.createContext({ show: { id: "one" }, _carouselPreviewShowId: "one", artworkShowIdentity: show => show.id, resetCarouselBlurPlaceholder: () => resets++ });
  vm.runInContext(render.slice(start, end), c);
  assert.equal(resets, 0);
  c.show = { id: "two" };
  vm.runInContext(render.slice(start, end), c);
  assert.equal(resets, 1);
});

function scheduler() {
  let now = 0;
  let id = 0;
  const timers = new Map();
  const frames = [];
  const idle = [];
  return {
    window: {
      setTimeout(fn, delay = 0) { timers.set(++id, { fn, at: now + delay }); return id; },
      clearTimeout(key) { timers.delete(key); },
      requestAnimationFrame(fn) { frames.push(fn); },
      requestIdleCallback(fn) { idle.push(fn); }
    },
    performance: { now: () => now },
    frame() { frames.splice(0).forEach(fn => fn()); },
    idle() { idle.splice(0).forEach(fn => fn()); },
    async advance(ms) {
      now += ms;
      for (const [key, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(key);
        timer.fn();
      }
      await Promise.resolve();
      await Promise.resolve();
    }
  };
}

function modeHarness(cached = false) {
  const clock = scheduler();
  const events = [];
  let enabled = true;
  let finish;
  const load = new Promise(resolve => { finish = resolve; });
  const c = vm.createContext({
    ...clock,
    state: { isLoadingCatalog: false, shows: cached ? [{ isAdult: true, adultSource: "Fixture" }] : [] },
    console: { warn() {} },
    AdultMode: { isEnabled: () => enabled, isSourceContent: item => Boolean(item.isAdult && item.adultSource) },
    clearMegaPreparation() {},
    resetCatalogModeControls: () => events.push("reset"),
    syncAdultModeChrome: () => events.push("theme"),
    refreshCatalogStatus: () => events.push("status"),
    renderNow: () => events.push("paint"),
    render: () => events.push("refresh"),
    loadAdultCatalog: () => { events.push("load"); return load; }
  });
  vm.runInContext(section("let catalogModeChangeGeneration =", "// Restore the saved 18+ mode"), c);
  return { c, clock, events, finish, disable: () => { enabled = false; c.handleCatalogModeChange(false); } };
}

test("mode switches paint cached cards before any catalog refresh starts", async () => {
  const h = modeHarness(true);
  h.c.handleCatalogModeChange(true);
  assert.deepEqual(h.events, ["reset", "theme", "status", "paint"]);
  assert.equal(h.c.state.isLoadingCatalog, false);
  h.clock.frame();
  assert.equal(h.events.includes("load"), false);
  await h.clock.advance(0);
  assert.equal(h.events.at(-1), "load");
  h.finish();
  await h.clock.advance(0);
  assert.equal(h.events.at(-1), "refresh");
});

test("a cold mode switch renders loading placeholders immediately", async () => {
  const h = modeHarness();
  h.c.handleCatalogModeChange(true);
  assert.equal(h.c.state.isLoadingCatalog, true);
  assert.equal(h.events.at(-1), "paint");
  h.clock.frame();
  await h.clock.advance(0);
  h.finish();
  await h.clock.advance(0);
  assert.equal(h.c.state.isLoadingCatalog, false);
});

test("switching back cancels a queued mode refresh", async () => {
  const h = modeHarness(true);
  h.c.handleCatalogModeChange(true);
  h.disable();
  h.clock.frame();
  await h.clock.advance(0);
  assert.equal(h.events.includes("load"), false);
});

test("an old refresh cannot repaint the newly selected mode", async () => {
  const h = modeHarness(true);
  h.c.handleCatalogModeChange(true);
  h.clock.frame();
  await h.clock.advance(0);
  h.disable();
  const count = h.events.length;
  h.finish();
  await h.clock.advance(0);
  assert.equal(h.events.length, count);
});

function libraryHarness() {
  const clock = scheduler();
  const classes = new Set();
  const c = vm.createContext({
    ...clock,
    state: { route: "library", libraryQuerySig: "regular", libraryVisibleLimit: 84 },
    LIBRARY_RENDER_STEP: 28,
    libraryGrid: { dataset: { hasMore: "true", totalCards: "140", visibleCards: "84" },
      scrollWidth: 1400, clientWidth: 1000, scrollLeft: 400,
      setAttribute(key, value) { this[key] = value; } },
    libraryAutoLoader: { hidden: true, classList: { add: key => classes.add(key), remove: key => classes.delete(key) } },
    libraryAutoLoaderStatus: { textContent: "" },
    renderNow: () => {}
  });
  c.window.addEventListener = () => {};
  vm.runInContext(section("let libraryAutoLoadObserver =", "function observeLibraryScrollSentinel("), c);
  return { c, clock, classes };
}

test("library feedback paints before appending and never delays the next batch", async () => {
  const { c, clock, classes } = libraryHarness();
  c.requestNextLibraryBatch();
  assert.equal(c.libraryAutoLoader.hidden, false);
  assert.equal(c.libraryAutoLoaderStatus.textContent, "Loading titles");
  assert.equal(c.libraryGrid["aria-busy"], "true");
  assert.equal(c.state.libraryVisibleLimit, 84);
  c.requestNextLibraryBatch();
  clock.frame();
  clock.idle();
  assert.equal(c.state.libraryVisibleLimit, 112);
  assert.equal(c.libraryGrid["aria-busy"], "false");
  assert.equal(c.libraryAutoLoaderStatus.textContent, "Titles ready");
  assert.equal(classes.has("is-complete"), true);
  await clock.advance(449);
  assert.equal(c.libraryAutoLoader.hidden, false);
  c.setLibraryAutoLoadPending(false);
  await clock.advance(1);
  assert.equal(c.libraryAutoLoader.hidden, true);
});

test("changing filters cancels stale queued batches and their indicator", () => {
  const { c, clock } = libraryHarness();
  c.requestNextLibraryBatch();
  clock.frame();
  c.cancelLibraryAutoLoad();
  c.state.libraryQuerySig = "new-filter";
  clock.idle();
  assert.equal(c.state.libraryVisibleLimit, 84);
  assert.equal(c.libraryAutoLoader.hidden, true);
  assert.equal(c.libraryGrid["aria-busy"], "false");
});

test("scrolling still requests a batch when the intersection callback fired too early", () => {
  const { c, clock } = libraryHarness();
  let intersect;
  let scroll;
  const Observer = class {
    constructor(callback) { intersect = callback; }
    observe() {}
  };
  c.IntersectionObserver = Observer;
  c.window.IntersectionObserver = Observer;
  c.libraryGrid.addEventListener = (type, listener) => { if (type === "scroll") scroll = listener; };
  c.libraryGrid.scrollWidth = 3000;
  c.libraryGrid.scrollLeft = 0;
  vm.runInContext(section("function observeLibraryScrollSentinel(", "function ensureLibraryScrollSentinel("), c);
  c.observeLibraryScrollSentinel({});
  intersect([{ isIntersecting: true }]);
  assert.equal(c.libraryAutoLoader.hidden, true);
  assert.equal(typeof scroll, "function");
  c.libraryGrid.scrollLeft = 1900;
  scroll();
  clock.frame();
  assert.equal(c.libraryAutoLoader.hidden, false);
  clock.frame();
  clock.idle();
  assert.equal(c.state.libraryVisibleLimit, 112);
});

test("phone page scrolling loads every library batch even without IntersectionObserver", () => {
  for (const mode of ["regular", "adult"]) {
    const { c, clock } = libraryHarness();
    const listeners = new Map();
    c.state.libraryQuerySig = mode;
    c.libraryGrid.scrollWidth = c.libraryGrid.clientWidth;
    c.libraryGrid.getBoundingClientRect = () => ({ bottom: 900 });
    c.window.innerHeight = 800;
    c.document = { documentElement: { clientHeight: 800 } };
    c.libraryGrid.addEventListener = () => {};
    c.window.addEventListener = (type, listener) => listeners.set(type, listener);
    c.libraryGrid.dataset.totalCards = "1252";
    let renders = 0;
    c.renderNow = () => {
      renders++;
      c.libraryGrid.dataset.visibleCards = String(c.state.libraryVisibleLimit);
      c.libraryGrid.dataset.hasMore = c.state.libraryVisibleLimit < 1252 ? "true" : "false";
    };
    vm.runInContext(section("function observeLibraryScrollSentinel(", "function ensureLibraryScrollSentinel("), c);
    c.observeLibraryScrollSentinel({});
    assert.equal(typeof listeners.get("scroll"), "function");
    while (c.state.libraryVisibleLimit < 1252) {
      listeners.get("scroll")();
      clock.frame(); clock.frame(); clock.idle();
    }
    assert.equal(c.state.libraryVisibleLimit, 1252);
    assert.equal(renders, Math.ceil((1252 - 84) / c.LIBRARY_RENDER_STEP));
    listeners.get("scroll")(); clock.frame();
    assert.equal(c.libraryGrid["aria-busy"], "false");
  }
});

test("resizing rebinds the existing library sentinel when the scrolling axis changes", () => {
  const { c } = libraryHarness();
  const roots = [];
  const listeners = new Map();
  let disconnects = 0;
  const Observer = class {
    constructor(callback, options) { roots.push(options.root); }
    observe() {}
    disconnect() { disconnects++; }
  };
  c.IntersectionObserver = Observer;
  c.window.IntersectionObserver = Observer;
  c.libraryGrid.addEventListener = () => {};
  c.window.addEventListener = (type, listener) => listeners.set(type, listener);
  vm.runInContext(section("function observeLibraryScrollSentinel(", "function ensureLibraryScrollSentinel("), c);
  vm.runInContext("libraryScrollSentinel = {}", c);
  c.observeLibraryScrollSentinel({});
  assert.equal(roots[0], c.libraryGrid);
  c.libraryGrid.scrollWidth = c.libraryGrid.clientWidth;
  listeners.get("resize")();
  assert.equal(roots[1], null);
  assert.equal(disconnects, 1);
  assert.equal(listeners.size, 2, "only one shared page-scroll and resize listener");
});

test("the last batch finishes with no extra requests", async () => {
  const { c, clock } = libraryHarness();
  c.libraryGrid.dataset.visibleCards = "130";
  c.renderNow = () => { c.libraryGrid.dataset.hasMore = "false"; };
  c.requestNextLibraryBatch();
  clock.frame();
  clock.idle();
  assert.equal(c.state.libraryVisibleLimit, 140);
  await clock.advance(450);
  c.requestNextLibraryBatch();
  assert.equal(c.libraryAutoLoader.hidden, true);
});

test("loading feedback respects the app's reduced-motion preference", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /body\.reduce-motion \.library-auto-loader-track > span\s*\{[^}]*animation: none/);
});

test("release posters share the cached-image ready and fallback lifecycle", () => {
  const client = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const releases = readFileSync(new URL("../js/adult-releases.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(client, /class="schedule-thumb-img release-poster-img"/);
  assert.match(client, /\.thumb-poster, \.ep-thumb-img, \.release-poster-img/);
  assert.match(client, /syncCompletedArtwork\(scheduleList\)/);
  assert.match(releases, /class="release-poster-img"/);
  assert.match(releases, /data-image-fallbacks=/);
  assert.doesNotMatch(releases, /data-fallback=/);
  assert.match(releases, /let cardIndex = 0;[\s\S]*card\(entry, cardIndex\+\+, shows\)/);
  assert.match(releases, /view\.context\.syncArtwork\?\.\(result\)/);
  assert.match(css, /\.release-poster img\.img-ready\s*\{[^}]*opacity: 1/);
});

test("schedule posters paint without a ready class or hover while other surfaces retain their reveal", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const rule = css.match(/#schedule \.schedule-thumb-img\s*\{([^}]*)\}/)?.[1];
  assert.ok(rule, "visibility must be scoped to regular schedule posters");
  assert.match(rule, /opacity: 1;/);
  assert.match(rule, /transition: transform 220ms ease;/);
  assert.doesNotMatch(rule, /transition:[^;]*opacity|!important/);
  assert.match(css, /\.release-poster img\s*\{[^}]*opacity: 0;/,
    "other release surfaces keep their existing loading feedback");
  assert.match(css, /\.release-poster img\.img-ready\s*\{[^}]*opacity: 1;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*#schedule \.schedule-thumb-img, \.release-poster img, \.release-open \{ transition: none;/);
});

function scheduleImageLifecycleHarness() {
  const failed = new Set();
  const listeners = new Map();
  let placeholders = 0;
  let assignments = 0;
  class FixtureImage {
    constructor(classes, urls) {
      const names = new Set(classes);
      this.classList = { contains: name => names.has(name), add: name => names.add(name), remove: name => names.delete(name) };
      this.dataset = { imageFallbacks: encodeURIComponent(JSON.stringify(urls)), imageFallbackIndex: "0" };
      this._src = urls[0];
      this.style = {};
      this.isConnected = true;
      this.complete = true;
      this.naturalWidth = 0;
    }
    get src() { return this._src; }
    set src(url) { this._src = url; this.complete = false; assignments++; }
    removeAttribute() {}
    closest() { return null; }
  }
  const c = vm.createContext({
    HTMLImageElement: FixtureImage,
    document: { addEventListener: (name, listener) => listeners.set(name, listener) },
    ImageResolver: { markImageFailed: url => failed.add(url), isImageFailed: url => failed.has(url) },
    artworkRoleForImage: () => "",
    isArtworkLowQuality: () => false,
    applyArtworkPlaceholder: () => { placeholders++; },
    fetch: () => assert.fail("poster recovery must not request metadata")
  });
  vm.runInContext(section("function advanceArtworkCandidate(", "function markCurrentArtworkCandidateLowQuality("), c);
  vm.runInContext(section("function handleArtworkImageError(", "function moveCarousel("), c);
  return { c, failed, listeners, FixtureImage, placeholders: () => placeholders, assignments: () => assignments };
}

test("cached failed schedule posters recover once and ignore stale queued errors", () => {
  const h = scheduleImageLifecycleHarness();
  const img = new h.FixtureImage(["schedule-thumb-img", "release-poster-img"], ["https://cdn.example/failed.jpg", "https://cdn.example/working.jpg"]);
  h.c.syncCompletedArtwork({ querySelectorAll: () => [img] });
  assert.equal(img.src, "https://cdn.example/working.jpg");
  assert.equal(h.assignments(), 1);
  assert.ok(h.failed.has("https://cdn.example/failed.jpg"));
  h.listeners.get("error")({ target: img });
  h.c.syncCompletedArtwork({ querySelectorAll: () => [img] });
  assert.equal(h.assignments(), 1, "a queued error for the old URL must not exhaust the backup");
  assert.equal(h.placeholders(), 0);
  img.complete = true;
  img.naturalWidth = 500;
  h.listeners.get("load")({ target: img });
  h.listeners.get("error")({ target: img });
  assert.ok(img.classList.contains("img-ready"));
  assert.equal(h.failed.has(img.src), false);
  assert.equal(h.placeholders(), 0);
});

test("exhausted schedule posters settle without repeated recovery or detached-image work", () => {
  const h = scheduleImageLifecycleHarness();
  const img = new h.FixtureImage(["schedule-thumb-img", "release-poster-img"], ["https://cdn.example/failed.jpg"]);
  h.c.syncCompletedArtwork({ querySelectorAll: () => [img] });
  assert.equal(h.placeholders(), 1);
  h.c.syncCompletedArtwork({ querySelectorAll: () => [img] });
  h.listeners.get("error")({ target: img });
  assert.equal(h.placeholders(), 1);
  assert.equal(h.assignments(), 0);
  const detached = new h.FixtureImage(["schedule-thumb-img", "release-poster-img"], ["https://cdn.example/detached.jpg"]);
  detached.isConnected = false;
  h.c.syncCompletedArtwork({ querySelectorAll: () => [detached] });
  assert.equal(h.failed.has(detached.src), false);
  assert.equal(h.placeholders(), 1);
});

test("cached healthy posters and other image surfaces retain their existing lifecycle", () => {
  const h = scheduleImageLifecycleHarness();
  const schedule = new h.FixtureImage(["schedule-thumb-img", "release-poster-img"], ["https://cdn.example/ready.jpg"]);
  schedule.naturalWidth = 500;
  const other = new h.FixtureImage(["release-poster-img"], ["https://cdn.example/other.jpg"]);
  h.c.syncCompletedArtwork({ querySelectorAll: () => [schedule, other] });
  assert.ok(schedule.classList.contains("img-ready"));
  assert.equal(h.failed.size, 0, "cached-error recovery is confined to schedule posters");
  h.listeners.get("error")({ target: other });
  assert.ok(h.failed.has(other.src), "existing delegated errors still handle other surfaces");
  assert.equal(h.placeholders(), 1);
});

test("carousel loading conceals incomplete artwork without hiding ready selectors", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(html, /class="carousel-wait" aria-hidden="true"/);
  assert.match(css, /\.carousel-wait\s*\{[^}]*box-sizing: border-box;/);
  assert.match(css, /\.carousel-stage:is\(\.is-loading, \.is-backdrop-loading\) \.carousel-wait\s*\{[^}]*visibility: visible;[^}]*opacity: 1;/);
  assert.doesNotMatch(css, /\.carousel-stage\.is-backdrop-loading \.carousel-indicators\s*\{[^}]*visibility: hidden;/);
  assert.doesNotMatch(css, /animation:\s*carousel-dot-fade/);
  assert.match(css, /body\.reduce-motion \.carousel-wait-track\s*\{[^}]*animation: none !important;/);
  assert.match(css, /\.carousel-wait-mark\s*\{[^}]*display: none;/);
  assert.match(css, /\.carousel-wait-track\s*\{[^}]*position: absolute;[^}]*bottom: 0;[^}]*width: 100%;/);
});

function indicatorHydrationHarness() {
  const pending = new Map();
  const calls = [];
  let renders = 0;
  const c = vm.createContext({
    _carouselIndicatorHydrationQueued: false,
    _carouselIndicatorImagesReady: false,
    _carouselIndicatorHydrationGeneration: 0,
    state: { route: "home" },
    carouselIndicatorArtwork: (show) => show.art,
    carouselIndicatorDeliveredUrl: (url) => url,
    isAdultCatalogShow: (show) => Boolean(show.adult),
    preloadArtworkImage: (url, width, quality, priority) => {
      calls.push({ url, width, quality, priority });
      return new Promise((resolve) => pending.set(url, resolve));
    },
    renderCarousel: () => { renders += 1; }
  });
  vm.runInContext(section("function scheduleCarouselIndicatorHydration(", "function simpleCarouselText("), c);
  return { c, pending, calls, renders: () => renders };
}

test("one slow thumbnail cannot delay ready carousel thumbnails", async () => {
  const h = indicatorHydrationHarness();
  h.c.scheduleCarouselIndicatorHydration([{ art: "ready.jpg" }, { art: "slow.jpg" }, { art: "ready.jpg" }]);
  assert.equal(h.calls.length, 2, "identical artwork is deduplicated and starts synchronously");
  h.c.scheduleCarouselIndicatorHydration([{ art: "ready.jpg" }]);
  assert.equal(h.calls.length, 2, "rerender does not start another preload batch");
  h.pending.get("ready.jpg")(true);
  await Promise.resolve();
  assert.equal(h.c._carouselIndicatorImagesReady, true);
  assert.equal(h.renders(), 1);
  h.pending.get("slow.jpg")(false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.renders(), 1, "the remaining images do not trigger a render burst");
  assert.ok(h.calls.every((call) => call.width === 180 && call.quality === 72 && !call.priority));
});

test("stale thumbnail batches cannot reveal a different catalog mode", async () => {
  const h = indicatorHydrationHarness();
  h.c.scheduleCarouselIndicatorHydration([{ art: "old.jpg" }]);
  h.c._carouselIndicatorHydrationGeneration += 1;
  h.c._carouselIndicatorHydrationQueued = false;
  h.c.scheduleCarouselIndicatorHydration([{ art: "current.jpg" }]);
  h.pending.get("old.jpg")(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.c._carouselIndicatorImagesReady, false);
  assert.equal(h.c._carouselIndicatorHydrationQueued, true);
  assert.equal(h.renders(), 0);
  h.pending.get("current.jpg")(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.renders(), 1);
});

test("failed artwork still leaves carousel navigation available", async () => {
  const h = indicatorHydrationHarness();
  h.c.scheduleCarouselIndicatorHydration([{ art: "missing.jpg" }]);
  h.pending.get("missing.jpg")(false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.c._carouselIndicatorImagesReady, true);
  assert.equal(h.renders(), 1);
});

test("the first validated detail background paints without an extra fade or image request", () => {
  const art = "https://image.tmdb.org/t/p/original/neutral.jpg";
  const classes = new Set(["is-blur-hold"]);
  const painted = [];
  const committed = [];
  const c = vm.createContext({
    isPosterFallback: () => false,
    highResSources: new Set([art]),
    wideSources: new Set([art]),
    cinematicBackdropUrl: (url) => url,
    // Fixture URLs stand in for the canonical transcode; no CDN stand-in exists.
    isCinematicProxyUrl: () => true, directCinematicArtworkUrl: () => "", noteCinematicProxyTrouble() {}, noteCinematicProxyLoaded() {}, watchCinematicProxyStall: () => () => {},
    backdrop: { dataset: { backdropKey: "current" }, classList: { contains: (name) => classes.has(name) } },
    document: { body: { classList: { contains: () => false } } },
    overlay: { hidden: false }, key: "current", adultShow: false, show: { _tmdbResolved: true },
    Image: class { constructor() { throw new Error("first paint must not request a second image"); } },
    setBackdropArt: (...args) => painted.push(args),
    commitBackdropMeta: (url) => committed.push(url)
  });
  vm.runInContext(section("  const paint = (url) => {", "  let art = getWatchBackdropArtwork(show, season);") + "this.paint = paint;", c);
  c.paint(art);
  assert.equal(painted.length, 1);
  assert.equal(committed[0], art);
  assert.match(client, /const wantFade[^;]*&& canTransitionVisibleDetail/s, "existing visible season art still transitions safely");
});

test("moving over catalogue cards leaves requests to the selected title", () => {
  const handlers = new Map();
  const opened = [];
  const ctx = vm.createContext({
    document: { addEventListener: (name, callback) => handlers.set(name, callback) },
    episodeList: null, openShow: (id, target) => opened.push([id, target.playIntent])
  });
  vm.runInContext(section("let _openButtonsDelegated", "function openCarouselShow("), ctx);
  ctx.wireOpenButtons();
  const button = { dataset: {openShow: "selected"}, closest: selector => selector === "[data-open-show]" ? button : null };
  for (const type of ["pointerover", "pointerdown", "focusin"]) assert.equal(handlers.has(type), false);
  handlers.get("click")({target: button, ctrlKey: true});
  handlers.get("click")({target: button, preventDefault() {}});
  assert.deepEqual(opened, [["selected", false]]);
});

test("the anime detail view has visible, reduced-motion-safe hydration feedback", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(html, /id="watchDetailProgress"[^>]*role="status"[^>]*hidden/);
  assert.match(css, /\.watch-detail-progress > span:first-child[\s\S]*?watch-detail-progress-slide/);
  assert.match(css, /\.watch-overlay\.is-hydrating-details \.watch-summary:empty::after/);
  assert.match(css, /body\.reduce-motion \.watch-detail-progress[\s\S]*?animation: none/);
});

test("the adult phone gallery uses the watch panel scroller and compact tabs", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const tabs = css.match(/\.watch-overlay \.watch-side #episodeList\.is-adult-detail \.detail-tabs\.detail-tabs-2\s*\{[^}]+\}/g)?.at(-1) || "";
  assert.match(tabs, /margin:\s*0\.35rem 0\.25rem 0\.7rem/);
  assert.match(tabs, /background:\s*#171a2b/);
  assert.match(tabs, /backdrop-filter:\s*none/);
  assert.doesNotMatch(tabs, /margin:\s*0\s+-/);
  assert.match(css, /#episodeList\.is-adult-detail \.adult-detail-gallery\s*\{[^}]*overflow:\s*visible;[^}]*overscroll-behavior:\s*auto;[^}]*touch-action:\s*pan-y;/);
  assert.match(css, /#episodeList\.is-adult-detail \.adult-detail-gallery-group,[\s\S]*?#episodeList\.is-adult-detail \.adult-detail-gallery-thumb\s*\{[^}]*overflow:\s*clip;/);
});

// The splash coordinator, run against a fake clock that starts at time origin.
function splashHarness({ route = "home", pathname = "/" } = {}) {
  const clock = scheduler();
  const loader = {
    hidden: 0,
    removed: 0,
    classList: { add(name) { if (name === "is-hidden") loader.hidden += 1; } },
    remove() { loader.removed += 1; }
  };
  const c = vm.createContext({
    ...clock,
    appLoader: loader,
    document: { body: { dataset: { route } } },
    location: { pathname }
  });
  vm.runInContext(
    section("const APP_LOADER_MIN_MS", "const latestGrid")
      + section("function hideAppLoader()", "function setWatchDetailLoading("),
    c
  );
  return { c, clock, loader };
}

test("the splash holds for the hero on home, between a floor and a hard ceiling", async () => {
  // Nothing ever ready: it stays up, then the ceiling takes it down regardless.
  const stuck = splashHarness();
  stuck.c.maybeHideAppLoader();
  await stuck.clock.advance(3990);
  assert.equal(stuck.loader.hidden, 0);
  await stuck.clock.advance(10);
  assert.equal(stuck.loader.hidden, 1);

  // Ready early: held to the floor rather than flashed away.
  const early = splashHarness();
  await early.clock.advance(300);
  early.c.signalAppLoader("hero");
  await early.clock.advance(690);
  assert.equal(early.loader.hidden, 0);
  await early.clock.advance(10);
  assert.equal(early.loader.hidden, 1);

  // Past the floor a catalogue alone is not enough on home; the hero is.
  const late = splashHarness();
  await late.clock.advance(1500);
  late.c.signalAppLoader("catalog");
  assert.equal(late.loader.hidden, 0);
  late.c.signalAppLoader("hero");
  assert.equal(late.loader.hidden, 1);

  // Idempotent: later signals and the backstop never run the hide twice.
  late.c.signalAppLoader("hero");
  late.c.hideAppLoader();
  await late.clock.advance(5000);
  assert.equal(late.loader.hidden, 1);
  assert.equal(late.loader.removed, 1);
});

test("routes without a hero lift the splash on the first catalogue, deep links included", async () => {
  for (const [route, pathname] of [["schedule", "/schedule"], ["home", "/anime/example-show"]]) {
    const h = splashHarness({ route, pathname });
    await h.clock.advance(1200);
    h.c.signalAppLoader("catalog");
    assert.equal(h.loader.hidden, 1, `${pathname} must not wait on the carousel`);
  }
  // The Android app's asset fallback loads .../index.html, which is the home page.
  for (const pathname of ["/index.html", "/android_asset/index.html"]) {
    const h = splashHarness({ pathname });
    await h.clock.advance(1200);
    h.c.signalAppLoader("catalog");
    assert.equal(h.loader.hidden, 0, `${pathname} is home, so it waits for the hero`);
    h.c.signalAppLoader("hero");
    assert.equal(h.loader.hidden, 1);
  }
});

test("startup no longer drops the splash before there is anything to show", () => {
  const load = section("async function loadAnimeSources(", "function scheduleLazyAddonCatalogLoad(");
  assert.doesNotMatch(load, /\bhideAppLoader\(\)/);
  assert.match(load, /maybeHideAppLoader\(\)/);
  assert.doesNotMatch(client, /setTimeout\(hideAppLoader, 850\)/);
  assert.match(client, /window\.setTimeout\(hideAppLoader, APP_LOADER_MAX_MS\);/);
  assert.match(section("function replaceRegularCatalog(", "function regularCatalogSnapshot("), /signalAppLoader\("catalog"\)/);
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  assert.match(render, /const reveal = \(\) => \{[\s\S]*?clearCarouselBlurPlaceholder\(\);[\s\S]*?signalAppLoader\("hero"\);/);
  assert.match(render, /else if \(art && carouselBackdropImage\.dataset\.decodedSrc === deliveredArt\) \{[\s\S]*?signalAppLoader\("hero"\);/);
});

test("a catalog repaint cannot reveal a completed image before decode commits it", () => {
  const restore = section("(function restoreHeroBackdrop() {", "// The splash used to");
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  const preview = section("function showCarouselBlurPlaceholder(", "function renderCarousel()");

  assert.match(restore, /dataset\.decodedSrc = memo\.src;[\s\S]*?classList\.remove\("is-backdrop-loading"\)/);
  assert.match(render, /dataset\.decodedSrc = deliveredArt;[\s\S]*?classList\.remove\("is-backdrop-loading"\)/);
  assert.doesNotMatch(render, /carouselBackdropImage\.complete && carouselBackdropImage\.naturalWidth > 0/);
  assert.match(render, /else if \(art && carouselBackdropImage\.dataset\.decodedSrc === deliveredArt\)/);
  assert.match(render, /else if \(art && !memoStillBetter\) \{[\s\S]*?classList\.add\("is-backdrop-loading"\)/);
  assert.match(preview, /dataset\.decodedSrc === deliveredArt/);
  assert.doesNotMatch(preview, /carouselBackdropImage\.complete/);
});

// The carousel blur-preview helpers, with a fake stage, image and Image().
function blurHarness() {
  const clock = scheduler();
  const classes = new Set();
  const previews = [];
  const signals = [];
  const img = { dataset: {}, src: "", complete: false, naturalWidth: 0, getAttribute(name) { return name === "src" ? this.src : null; } };
  const c = vm.createContext({
    ...clock,
    carouselStage: { classList: { add: (n) => classes.add(n), remove: (n) => classes.delete(n), contains: (n) => classes.has(n) } },
    carouselBackdropBlur: { style: { backgroundImage: "" } },
    carouselBackdropImage: img,
    URL,
    imageDeliveryUrl: (url, width, quality) => `/api/image?src=${encodeURIComponent(url)}&w=${width}&q=${quality}`,
    signalAppLoader: (name) => signals.push(name),
    Image: class { constructor() { previews.push(this); } }
  });
  const decl = client.match(/const CAROUSEL_BLUR_WIDTH = \d+;\s*const CAROUSEL_BLUR_QUALITY = \d+;\s*let _carouselBlurToken = 0;/);
  assert.ok(decl, "blur preview constants are declared together");
  vm.runInContext(decl[0] + section("function cinematicArtworkSourceUrl(", "function cinematicBackdropUrl(")
    + section("function carouselBlurSourceUrl(", "function renderCarousel()"), c);
  return { c, clock, classes, previews, signals, img, blur: c.carouselBackdropBlur };
}

test("the carousel shows a small blurred preview only while its full image loads", async () => {
  const art = "https://cdn.example/hero.jpg";
  const delivered = "/api/image?src=hero&w=1920&q=92";
  const h = blurHarness();
  h.img.src = delivered;
  h.classes.add("is-backdrop-loading");
  h.c.showCarouselBlurPlaceholder(art, delivered);
  assert.equal(h.previews.length, 1);
  const width = Number(new URLSearchParams(h.previews[0].src.split("?")[1]).get("w"));
  assert.ok(width > 0 && width <= 342, "the preview is a small file, never the full-resolution one");
  assert.equal(h.classes.has("has-blur-placeholder"), false, "nothing shows until the preview has loaded");
  h.previews[0].onload();
  assert.equal(h.classes.has("has-blur-placeholder"), true);
  assert.ok(h.blur.style.backgroundImage.includes(h.previews[0].src));
  assert.deepEqual(h.signals, ["hero"]);

  // The full image is revealed: the preview goes once the wait surface has
  // faded, and its image is then released.
  h.classes.delete("is-backdrop-loading");
  h.c.clearCarouselBlurPlaceholder();
  assert.equal(h.classes.has("has-blur-placeholder"), true);
  await h.clock.advance(200);
  assert.equal(h.classes.has("has-blur-placeholder"), false);
  assert.notEqual(h.blur.style.backgroundImage, "");
  await h.clock.advance(420);
  assert.equal(h.blur.style.backgroundImage, "");
});

test("artwork lookup never substitutes a different provider image before the final backdrop", () => {
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  const lookupWait = render.slice(
    render.indexOf("} else if (!art && !heroMemoActive) {"),
    render.indexOf("if (art) {", render.indexOf("} else if (!art && !heroMemoActive) {"))
  );
  assert.doesNotMatch(lookupWait, /carouselArtworkOrPoster\(show\)/);
  assert.doesNotMatch(lookupWait, /showCarouselBlurPlaceholder\(/);
  assert.match(lookupWait, /carouselBackdropImage\.src = emptyBackdrop/);
});

test("regular carousel never admits unverified fallback artwork; adult behavior is preserved", () => {
  const c = vm.createContext({
    state: { catalogTier: "full" },
    URL,
    isAdultCatalogShow: show => Boolean(show.adult),
    carouselShowIsReady: show => Boolean(show.carouselArtwork && show.confirmedNextAiringAt),
    hqImage: value => value,
    preloadedArtworkDimensions: new Map(),
    cinematicBackdropUrl: value => value,
    // Fixture URLs stand in for the canonical transcode; no CDN stand-in exists.
    isCinematicProxyUrl: () => true, directCinematicArtworkUrl: () => "", noteCinematicProxyTrouble() {}, noteCinematicProxyLoaded() {}, watchCinematicProxyStall: () => () => {},
    isArtworkLowQuality: () => false,
    pickImage: values => values.find(Boolean) || "",
    stableArtworkCandidates: (_show, values) => values,
    carouselArtworkOrPoster: show => show.highQualityBackground || show.banner || show.image || ""
  });
  vm.runInContext(section("function cinematicArtworkSourceUrl(", "function cinematicBackdropUrl(")
    + section("function adultCarouselDimensionsAreHD(", "function carouselResolvedBackdropArtwork(")
    + section("function carouselResolvedBackdropArtwork(", "const CAROUSEL_PROVISIONAL_HOLD_MS"), c);

  const sourceBanner = "https://source.example/soft-banner.jpg";
  const tmdbBackdrop = "https://image.tmdb.org/t/p/original/final.jpg";
  assert.equal(c.carouselResolvedBackdropArtwork({ highQualityBackground: sourceBanner }), "");
  assert.equal(c.carouselResolvedBackdropArtwork({
    highQualityBackground: sourceBanner,
    _carouselResolveTried: true,
    _carouselResolvePending: true
  }), "", "a rerender during the lookup must not expose the source banner");
  assert.equal(c.carouselResolvedBackdropArtwork({
    highQualityBackground: sourceBanner,
    _carouselResolveTried: true,
    _carouselResolvePending: false
  }), "", "a settled no-match must wait for high-quality artwork");
  c.state.catalogTier = "cache";
  assert.equal(c.carouselResolvedBackdropArtwork({
    highQualityBackground: sourceBanner,
    _tmdbResolved: true,
    _carouselResolveTried: true,
    _carouselResolvePending: false
  }), "", "a provisional catalog cannot promote provider art to a sharp final image");
  c.state.catalogTier = "full";
  assert.equal(c.carouselResolvedBackdropArtwork({
    highQualityBackground: sourceBanner,
    tmdbBackdrop,
    carouselArtwork: { url: tmdbBackdrop },
    confirmedNextAiringAt: Date.now() + 3600000
  }), tmdbBackdrop);
  assert.equal(c.carouselResolvedBackdropArtwork({
    adult: true,
    highQualityBackground: sourceBanner
  }), sourceBanner, "adult source-curated backdrops remain canonical");
});

test("a late or stale carousel preview never flashes over the real image", async () => {
  const art = "https://cdn.example/hero.jpg";
  const delivered = "/api/image?src=hero&w=1920&q=92";
  const next = "/api/image?src=next&w=1920&q=92";

  // A complete response which is still decoding must retain the blurred layer.
  const decoding = blurHarness();
  decoding.img.src = delivered;
  decoding.img.complete = true;
  decoding.img.naturalWidth = 1920;
  decoding.classes.add("is-backdrop-loading");
  decoding.c.showCarouselBlurPlaceholder(art, delivered);
  decoding.previews[0].onload();
  assert.equal(decoding.classes.has("has-blur-placeholder"), true);

  // Lands after the full image already decoded and was committed.
  const late = blurHarness();
  late.img.src = delivered;
  late.classes.add("is-backdrop-loading");
  late.c.showCarouselBlurPlaceholder(art, delivered);
  late.img.complete = true;
  late.img.naturalWidth = 1920;
  late.img.dataset.decodedSrc = delivered;
  late.previews[0].onload();
  assert.equal(late.classes.has("has-blur-placeholder"), false);

  // Lands after the carousel moved to another slide.
  const moved = blurHarness();
  moved.img.src = delivered;
  moved.classes.add("is-backdrop-loading");
  moved.c.showCarouselBlurPlaceholder(art, delivered);
  moved.img.src = next;
  moved.c.showCarouselBlurPlaceholder("https://cdn.example/next.jpg", next);
  moved.previews[0].onload();
  assert.equal(moved.classes.has("has-blur-placeholder"), false);
  assert.equal(moved.blur.style.backgroundImage, "");
  moved.previews[1].onload();
  assert.equal(moved.classes.has("has-blur-placeholder"), true);
  assert.match(moved.blur.style.backgroundImage, /next/);

  // A clear still pending from the previous slide must not wipe the next one's preview.
  const again = blurHarness();
  again.img.src = delivered;
  again.classes.add("is-backdrop-loading");
  again.c.showCarouselBlurPlaceholder(art, delivered);
  again.previews[0].onload();
  again.classes.delete("is-backdrop-loading");
  again.c.clearCarouselBlurPlaceholder();
  again.img.src = next;
  again.classes.add("is-backdrop-loading");
  again.c.showCarouselBlurPlaceholder("https://cdn.example/next.jpg", next);
  again.previews[1].onload();
  await again.clock.advance(1000);
  assert.equal(again.classes.has("has-blur-placeholder"), true);
  assert.match(again.blur.style.backgroundImage, /next/);

  // No preview at all when it would be the very file already being fetched.
  const same = blurHarness();
  const sameArt = "https://cdn.example/a.jpg";
  same.c.showCarouselBlurPlaceholder(sameArt, same.c.carouselBlurSourceUrl(sameArt));
  assert.equal(same.previews.length, 0);
});

test("the carousel blur layer sits under the sharp image, is inert, and never uses the full file", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(html, /id="carouselBackdrop"><\/div>\s*<div class="carousel-backdrop-blur" id="carouselBackdropBlur" aria-hidden="true"><\/div>\s*<img class="carousel-backdrop-image"/);
  assert.match(css, /\.carousel-backdrop-blur\s*\{[^}]*opacity: 0;[^}]*visibility: hidden;[^}]*pointer-events: none;/);
  assert.match(css, /\.carousel-stage\.has-blur-placeholder \.carousel-backdrop-blur\s*\{[^}]*opacity: 1;[^}]*visibility: visible;/);
  assert.match(css, /\.carousel-stage\.has-blur-placeholder \.carousel-wait\s*\{[^}]*background: transparent;/);
  assert.match(css, /body\.reduce-motion \.carousel-backdrop-blur\s*\{[^}]*transition: none !important;/);
  assert.doesNotMatch(section("function carouselBlurSourceUrl(", "function renderCarousel()"), /cinematicBackdropUrl/);
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  assert.match(render, /carouselBackdropImage\.src = deliveredArt;[\s\S]*?showCarouselBlurPlaceholder\(art, deliveredArt\);/);
  assert.doesNotMatch(render, /showCarouselBlurPlaceholder\(pendingArt/);
});

test("manual carousel selection warms only the intended final-art preview and hero", () => {
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  const indicators = section("function carouselIndicatorArtwork(", "function simpleCarouselText(");
  assert.match(render, /const hiResArt = carouselResolvedBackdropArtwork\(show\);/);
  assert.match(indicators, /return getCardPosterCandidates\(show\)\[0\] \|\| carouselArtworkOrPoster\(show\);/);
  assert.match(indicators, /const delivered = imageDeliveryUrl\(art, 180, 72\);/);
  assert.match(indicators, /: carouselIndicatorDeliveredUrl\(art\);/);
  assert.match(indicators, /preloadArtworkImage\(url, 180, 72, false, carouselIndicatorDeliveredUrl\(url\)\)/);
  assert.match(indicators, /pointerenter[\s\S]*?focus[\s\S]*?pointerdown/);
  assert.match(indicators, /warmCarouselIndicatorTarget\(targetShow, true\);[\s\S]*?state\.carouselIndex/);
  assert.match(indicators, /const art = carouselResolvedBackdropArtwork\(show\);[\s\S]*?preloadArtworkImage\(art, CAROUSEL_BLUR_WIDTH, CAROUSEL_BLUR_QUALITY, true\);[\s\S]*?preloadCinematicBackdrop\(art, true\);/);
});

test("cached latest-feed artwork stays provisional until the full catalog settles", () => {
  const load = section("async function loadAnimeSources()", "function scheduleLazyAddonCatalogLoad(");
  const apply = section("function applyServerCatalog(", "function scheduleDeferredServerCatalogRefresh(");
  const deferred = section("function scheduleDeferredServerCatalogRefresh(", "async function loadAnimeSources()");
  const render = section("function renderCarousel()", "let _carouselDotsHtml");

  assert.match(load, /replaceRegularCatalog\(cachedCatalog, "cache"\)/);
  assert.match(apply, /upgradesProvisionalArtwork[\s\S]*?_carouselPaintedId = null/);
  assert.match(deferred, /state\.catalogTier = "fallback";[\s\S]*?_carouselPaintedId = null;[\s\S]*?renderCarousel\(\)/);
  assert.match(render, /const catalogArtworkPending = !isAdultCatalogShow\(show\)[\s\S]*?\["none", "bootstrap", "cache"\]/);
  assert.match(render, /const art = hiResArt;/);
  assert.doesNotMatch(render, /hiResArt \|\| \(resolving/);
});

test("changing slide drops the previous slide's preview at once, even when no new one follows", async () => {
  const art = "https://cdn.example/hero.jpg";
  const delivered = "/api/image?src=hero&w=1920&q=92";

  // The next slide is still resolving its artwork: renderCarousel resets on the change.
  const resolving = blurHarness();
  resolving.img.src = delivered;
  resolving.classes.add("is-backdrop-loading");
  resolving.c.showCarouselBlurPlaceholder(art, delivered);
  resolving.previews[0].onload();
  assert.equal(resolving.classes.has("has-blur-placeholder"), true);
  resolving.c.resetCarouselBlurPlaceholder();
  assert.equal(resolving.classes.has("has-blur-placeholder"), false, "no fade hold: this is another anime");
  resolving.previews[0].onload();
  assert.equal(resolving.classes.has("has-blur-placeholder"), false, "a late load of the old preview cannot bring it back");
  await resolving.clock.advance(420);
  assert.equal(resolving.blur.style.backgroundImage, "");

  // The next slide's preview would be its own delivered file, so none is loaded.
  const skipped = blurHarness();
  skipped.img.src = delivered;
  skipped.classes.add("is-backdrop-loading");
  skipped.c.showCarouselBlurPlaceholder(art, delivered);
  skipped.previews[0].onload();
  const same = skipped.c.carouselBlurSourceUrl("https://cdn.example/b.jpg");
  skipped.img.src = same;
  skipped.c.showCarouselBlurPlaceholder("https://cdn.example/b.jpg", same);
  assert.equal(skipped.previews.length, 1);
  assert.equal(skipped.classes.has("has-blur-placeholder"), false);

  // Releasing the old image never wipes a new preview that landed first.
  const quick = blurHarness();
  quick.img.src = delivered;
  quick.classes.add("is-backdrop-loading");
  quick.c.showCarouselBlurPlaceholder(art, delivered);
  quick.previews[0].onload();
  const next = "/api/image?src=next&w=1920&q=92";
  quick.img.src = next;
  quick.c.showCarouselBlurPlaceholder("https://cdn.example/next.jpg", next);
  await quick.clock.advance(100);
  quick.previews[1].onload();
  await quick.clock.advance(1000);
  assert.equal(quick.classes.has("has-blur-placeholder"), true);
  assert.match(quick.blur.style.backgroundImage, /next/);

  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  assert.match(render, /if \(_carouselPreviewShowId !== artworkShowIdentity\(show\)\) \{[\s\S]*?resetCarouselBlurPlaceholder\(\);/);
  // An emptied line-up shows the loading skeleton, never an old slide's preview.
  assert.match(render, /if \(!items\.length\) \{[\s\S]*?resetCarouselBlurPlaceholder\(\);[\s\S]*?return;/);
});

test("a restored hero stays blurred until its exact full image has decoded", () => {
  const restore = section("(function restoreHeroBackdrop() {", "// The splash used to");
  const memoRead = section("function readHeroMemo()", "function writeHeroMemo(");
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  assert.match(client, /const HERO_MEMO_SCHEMA = 5;/);
  assert.match(memoRead, /typeof memo\.art !== "string"/);
  assert.match(memoRead, /proxiedArt[\s\S]*?new URL\(proxiedArt\)\.href !== new URL\(cinematicArtworkSourceUrl\(memo\.art\)\)\.href/);
  assert.match(restore, /carouselStage\.classList\.add\("is-backdrop-loading"\);[\s\S]*?carouselBackdropImage\.src = memo\.src;[\s\S]*?showCarouselBlurPlaceholder\(memo\.art, memo\.src\);/);
  assert.match(restore, /carouselBackdropImage\.decode\(\)\.then\(reveal\)\.catch\(reveal\)/);
  assert.match(restore, /classList\.remove\("is-backdrop-loading"\);[\s\S]*?clearCarouselBlurPlaceholder\(\);[\s\S]*?signalAppLoader\("hero"\);/);
  assert.match(render, /writeHeroMemo\(\{[\s\S]*?\bart,[\s\S]*?src: deliveredArt/);
  assert.doesNotMatch(restore, /if \(heroMemoActive\) signalAppLoader/);
});

test("new and restored heroes contain missing-HD fallbacks without permanent blur", () => {
  const restore = section("(function restoreHeroBackdrop() {", "// The splash used to");
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  for (const path of [restore, render]) {
    assert.match(path, /applyCarouselArtworkLayout\(carouselBackdropImage\);[\s\S]*?dataset\.decodedSrc[\s\S]*?classList\.remove\("is-backdrop-loading"\)/);
  }
  assert.match(styles, /\.carousel-backdrop-image\.is-contained-art\s*\{[^}]*object-fit: contain;/);
  assert.doesNotMatch(styles, /\.carousel-backdrop-image\.is-soft-art\s*\{/);
  const layout = section("function applyCarouselArtworkLayout(", "function renderCarousel()");
  assert.match(layout, /classList\.toggle\("is-contained-art", !artworkDimensionsAreUseful\(img, "carousel"\)\)/);
  assert.doesNotMatch(layout, /\bfetch\s*\(/);
  assert.doesNotMatch(section("function cinematicArtworkSourceUrl(", "function cinematicBackdropUrl("), /\bfetch\s*\(/);
});

test("hero memo rejects old thumbnail inputs without disturbing valid originals", () => {
  let value;
  let clears = 0;
  const c = vm.createContext({ URL, Date, HERO_MEMO_KEY: "hero", HERO_MEMO_SCHEMA: 5,
    verifiedCarouselArtwork: (proof, url) => proof?.url === url ? url : "",
    confirmedCarouselAiringInstant: show => show.confirmedNextAiringAt || 0,
    HERO_MEMO_TTL_MS: 10000, location: { origin: "https://zenkaitv.com" },
    localStorage: { getItem: () => value, removeItem: () => { clears++; } } });
  vm.runInContext(section("function clearHeroMemo()", "function writeHeroMemo(")
    + section("function cinematicArtworkSourceUrl(", "function cinematicBackdropUrl("), c);
  const art = "https://image.tmdb.org/t/p/original/final.jpg";
  const memo = { schema: 5, ts: Date.now(), art, carouselArtwork: { url: art }, confirmedNextAiringAt: Date.now() + 3600000,
    src: `/api/image?src=${encodeURIComponent(art)}&w=1920&q=92` };
  value = JSON.stringify(memo);
  assert.equal(c.readHeroMemo().art, art);
  memo.art = art.replace("/original/", "/w780/");
  memo.src = `/api/image?src=${encodeURIComponent(memo.art)}&w=1920&q=92`;
  value = JSON.stringify(memo);
  assert.equal(c.readHeroMemo(), null);
  assert.equal(clears, 1);
});

test("strip thumbnails are device-sized and the preload requests the same URL as the <img>", () => {
  const helper = section("function carouselIndicatorDeliveredUrl(", "function carouselIndicatorImageUrl(");
  const urlFor = (dpr, rem = 16) => {
    const c = vm.createContext({
      window: { devicePixelRatio: dpr },
      document: { documentElement: {} },
      getComputedStyle: () => ({ fontSize: rem + "px" }),
      imageDeliveryUrl: (url) => url.replace("/t/p/original/", "/t/p/w342/")
    });
    vm.runInContext(helper, c);
    return c.carouselIndicatorDeliveredUrl("https://image.tmdb.org/t/p/original/neutral.jpg");
  };
  assert.equal(urlFor(1), "https://image.tmdb.org/t/p/w185/neutral.jpg", "1x desktop: 116px strip fits w185");
  assert.equal(urlFor(2), "https://image.tmdb.org/t/p/w342/neutral.jpg", "2x TV keeps w342");
  assert.equal(urlFor(3), "https://image.tmdb.org/t/p/w342/neutral.jpg", "3x mobile keeps w342");
  assert.equal(urlFor(1, 26), "https://image.tmdb.org/t/p/w342/neutral.jpg", "a larger rem that needs more than 185px keeps w342");
  const c = vm.createContext({ window: { devicePixelRatio: 1 }, document: { documentElement: {} },
    getComputedStyle: () => ({ fontSize: "16px" }), imageDeliveryUrl: (url) => "https://cdn.myanimelist.net/x.jpg" });
  vm.runInContext(helper, c);
  assert.equal(c.carouselIndicatorDeliveredUrl("x"), "https://cdn.myanimelist.net/x.jpg", "non-TMDB artwork is untouched");
  const indicators = section("function carouselIndicatorImageUrl(", "function simpleCarouselText(");
  assert.match(indicators, /preloadArtworkImage\(url, 180, 72, false, carouselIndicatorDeliveredUrl\(url\)\)/);
  assert.match(indicators, /: carouselIndicatorDeliveredUrl\(art\);/);
});

test("the pre-rendered schedule does not fetch posters eagerly while another route is on screen", () => {
  const template = section("function scheduleCardTemplate(", "function renderSchedule()");
  assert.match(template, /const onScreen = state\.route === "schedule";/);
  assert.match(template, /loading="\$\{onScreen && index < 12 \? "eager" : "lazy"\}"/);
  assert.match(template, /fetchpriority="\$\{onScreen && index < 6 \? "high" : "auto"\}"/);
});

test("the next slide's backdrop waits for the visible hero, bounded by four seconds", () => {
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  assert.match(render, /if \(_carouselPaintedId !== paintedId\) return;/);
  assert.match(render, /carouselBackdropImage\.addEventListener\("load", resolve, \{ once: true \}\);/);
  assert.match(render, /new Promise\(\(resolve\) => window\.setTimeout\(resolve, 4000\)\)/);
});

function proxyFallbackHarness({ healthy = false } = {}) {
  const timers = [];
  const warnings = [];
  const c = vm.createContext({
    Date: { now: () => c.__now },
    __now: 1000,
    URL,
    console: { warn: (m) => warnings.push(m) },
    backendReadyAt: healthy ? 900 : 0,
    window: {
      setTimeout: (fn, ms) => { timers.push({ fn, at: c.__now + ms }); return timers.length; },
      clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; }
    },
    CINEMATIC_BACKDROP_WIDTH: 1920,
    imageDeliveryUrl: (url, w, q) => `/api/image?src=${encodeURIComponent(url)}&w=${w}&q=${q}`,
    HELL_MODE_WATCH_BACKDROP: "hell"
  });
  vm.runInContext("const CINEMATIC_BACKDROP_QUALITY = 85;\n" + section("function cinematicArtworkSourceUrl(", "// Builds a responsive srcset"), c);
  const advance = (ms) => { c.__now += ms; for (const t of timers) if (t.fn && t.at <= c.__now) { const fn = t.fn; t.fn = null; fn(); } };
  return { c, advance, warnings };
}

test("cinematic art keeps the transcode normally and switches to the CDN file while the proxy is in trouble", () => {
  const h = proxyFallbackHarness();
  const art = "https://image.tmdb.org/t/p/original/neutral.jpg";
  assert.match(h.c.cinematicBackdropUrl(art), /^\/api\/image\?src=.*&w=1920&q=85$/);
  h.c.noteCinematicProxyTrouble("failed");
  assert.equal(h.c.cinematicBackdropUrl(art), "https://image.tmdb.org/t/p/w1280/neutral.jpg");
  assert.equal(h.c.cinematicBackdropUrl("https://cdn.example.test/neutral.jpg").startsWith("/api/image?"), true,
    "art without a CDN stand-in keeps the proxy");
  h.advance(5 * 60 * 1000 + 1);
  assert.match(h.c.cinematicBackdropUrl(art), /^\/api\/image\?/, "the switch expires");
  assert.equal(h.warnings.length, 1);
});

test("a stalled transcode switches early only when the backend is not known to be healthy", () => {
  const url = "/api/image?src=x&w=1920&q=85";
  for (const [healthy, earlyExpected] of [[false, true], [true, false]]) {
    const h = proxyFallbackHarness({ healthy });
    let stalls = 0;
    h.c.watchCinematicProxyStall(url, () => true, () => { stalls += 1; });
    h.advance(4500);
    assert.equal(stalls, earlyExpected ? 1 : 0);
    h.advance(7500);
    assert.equal(stalls, 1, "the hard deadline always fires exactly once");
  }
  const h = proxyFallbackHarness();
  let stalls = 0;
  const cancel = h.c.watchCinematicProxyStall(url, () => true, () => { stalls += 1; });
  cancel();
  h.advance(20000);
  assert.equal(stalls, 0, "a loaded image cancels the watcher");
  h.c.watchCinematicProxyStall("https://image.tmdb.org/t/p/w1280/x.jpg", () => true, () => { stalls += 1; });
  h.advance(20000);
  assert.equal(stalls, 0, "CDN URLs are never watched");
});

test("the hard stall deadline spans rotating slides and resets only on a delivered transcode", () => {
  const h = proxyFallbackHarness({ healthy: true });
  let stalls = 0;
  let slide = 1;
  h.c.watchCinematicProxyStall("/api/image?src=a&w=1920&q=85", () => slide === 1, () => { stalls += 1; });
  h.advance(7000);
  slide = 2;
  h.c.watchCinematicProxyStall("/api/image?src=b&w=1920&q=85", () => slide === 2, () => { stalls += 1; });
  h.advance(5000);
  assert.equal(stalls, 1, "12s after the first unanswered request, not 12s after the latest slide");
  const healthy = proxyFallbackHarness({ healthy: true });
  let later = 0;
  healthy.c.watchCinematicProxyStall("/api/image?src=a&w=1920&q=85", () => false, () => {});
  healthy.advance(7000);
  healthy.c.noteCinematicProxyLoaded("/api/image?src=a&w=1920&q=85");
  healthy.c.watchCinematicProxyStall("/api/image?src=b&w=1920&q=85", () => true, () => { later += 1; });
  healthy.advance(11000);
  assert.equal(later, 0, "a delivered transcode restarts the clock");
  healthy.advance(1000);
  assert.equal(later, 1);
});

test("a failed or stalled hero transcode repaints the same art instead of rejecting it", () => {
  const render = section("function renderCarousel()", "let _carouselDotsHtml");
  assert.match(render, /if \(isCinematicProxyUrl\(deliveredArt\) && directCinematicArtworkUrl\(cinematicArtworkSourceUrl\(art\)\)\) \{\s*noteCinematicProxyTrouble\("failed"\);\s*\} else if \(isAdultCatalogShow\(show\)\) markArtworkLowQuality\(art, "adult-carousel"\);/);
  assert.match(render, /watchCinematicProxyStall\(deliveredArt,/);
  assert.match(render, /noteCinematicProxyLoaded\(deliveredArt\);/);
  assert.match(render, /if \(isCinematicProxyUrl\(deliveredArt\)\) writeHeroMemo\(/);
  const watch = section("function applyWatchBackdrop(", "function compactMetadataLine(");
  assert.match(watch, /if \(proxyFallback\) \{\s*noteCinematicProxyTrouble\("failed"\);\s*backdrop\.dataset\.backdropUrl = "";\s*applyWatchBackdrop\(show, season\);\s*return;\s*\}/);
});
