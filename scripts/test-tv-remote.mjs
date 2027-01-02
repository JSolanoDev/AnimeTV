// The remote of a TV: where each arrow goes, what Back closes, and which names are shown whole.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";

const code = readFileSync(new URL("../js/tv.js", import.meta.url), "utf8");
const part = (name) => {
  const start = code.search(new RegExp(`^function ${name}\\(`, "m"));
  assert.ok(start >= 0, `js/tv.js has ${name}`);
  return code.slice(start, code.indexOf("\n}", start) + 2);
};
const load = (names, globals = {}) => vm.runInNewContext(`${names.map(part).join("\n")}\n({${names.join(",")}})`, globals);
const box = (id, left, top, width = 100, height = 100) =>
  ({ id, box: { left, top, width, height, right: left + width, bottom: top + height } });

test("an arrow goes to the nearest thing in that direction", () => {
  const { tvNext } = load(["tvNext"]);
  const at = box("at", 200, 100);
  const all = [box("left", 80, 100), box("right", 320, 100), box("far right", 440, 100), box("below", 200, 220), box("two below", 200, 340), box("out of sight", 1400, 220)];
  const next = (direction) => tvNext(at, direction, all, 960)?.id;
  assert.equal(next("left"), "left");
  assert.equal(next("right"), "right");
  assert.equal(next("down"), "below");
  assert.equal(next("up"), undefined);
});

test("down takes the closest row, even when it only has something further to the side", () => {
  const { tvNext } = load(["tvNext"]);
  const from = box("from", 600, 100);
  assert.equal(tvNext(from, "down", [box("aside", 48, 220), box("under", 600, 500)], 960).id, "aside");
});

test("the name bar is for titles that do not fit, and never under a panel", () => {
  const overlay = { hidden: true };
  const { cutName } = load(["cutName"], { overlay });
  const card = (scrollHeight) => ({ querySelector: (selector) => selector.startsWith(".show-title")
    ? { scrollHeight, clientHeight: 40, scrollWidth: 100, clientWidth: 100, textContent: " A very long name " }
    : { textContent: "TV \n 2026" } });
  assert.equal(cutName(card(40)), null);
  assert.deepEqual({ ...cutName(card(60)) }, { name: "A very long name", note: "TV 2026" });
  overlay.hidden = false;
  assert.equal(cutName(card(60)), null);
});

test("Back closes an open list first, then the seasons, and only then the page", () => {
  const calls = [];
  const list = { nextSibling: "next", parentNode: { insertBefore: (node, place) => calls.push(["back in", node === list, place]) }, remove: () => calls.push(["out"]) };
  const seasons = { click: () => calls.push(["seasons"]) };
  let open = list;
  let grid = true;
  const overlay = { hidden: false };
  const document = { querySelector: (selector) => selector === "select:open" ? open
    : selector.includes("season-card-grid") ? grid
      : selector.includes("data-season-toggle") ? seasons : null };
  const { closeTvLayer } = load(["closeTvLayer"], { document, overlay, CSS: { supports: () => true }, focusElement: () => calls.push(["focus"]) });
  assert.equal(closeTvLayer(), true);
  assert.deepEqual(calls, [["out"], ["back in", true, "next"], ["focus"]]);
  calls.length = 0;
  open = null;
  assert.equal(closeTvLayer(), true);
  assert.deepEqual(calls, [["seasons"], ["focus"]]);
  grid = null;
  assert.equal(closeTvLayer(), false);
});

test("OK opens a card of Continue Watching when it is let go, and its panel when it is held", () => {
  const heard = {};
  const calls = [];
  let timer = null;
  const card = { isConnected: true, click: () => calls.push("open"), closest: () => card };
  const { watchHeldOk } = load(["watchHeldOk"], {
    window: { addEventListener: (type, run) => (heard[type] ||= []).push(run) },
    document: { activeElement: card, querySelector: () => null, querySelectorAll: () => [] },
    openContinueMenu: () => calls.push("panel"),
    setTimeout: (run) => { timer = run; return 1; },
    clearTimeout: () => { timer = null; }
  });
  watchHeldOk();
  const press = (type, repeat = false) => heard[type].forEach((run) => run({ key: "Enter", repeat, preventDefault() {}, stopImmediatePropagation() {} }));
  press("keydown");
  press("keyup");
  assert.deepEqual(calls, ["open"]);
  press("keydown");
  press("keydown", true);
  timer();
  press("keyup");
  assert.deepEqual(calls, ["open", "panel"]);
});

test("opening a season or a hundred episodes leaves the remote on the first one, unless it has moved", () => {
  const list = { scrollTop: 900 };
  const first = { closest: () => list };
  const focused = [];
  const waiting = [];
  const globals = { document: { querySelector: () => first, activeElement: null }, overlay: { hidden: false }, state: {}, tvKeyAt: 1,
    setTimeout: (run) => waiting.push(run), focusElement: (element) => focused.push(element) };
  const { goToFirstEpisode } = load(["goToFirstEpisode"], globals);
  goToFirstEpisode({ target: { closest: () => null } });
  assert.equal(waiting.length, 0);
  goToFirstEpisode({ target: { closest: () => ({}) } });
  waiting[0]();
  assert.deepEqual(focused, [first]);
  assert.equal(list.scrollTop, 0);
  globals.tvKeyAt = 2;
  waiting[1]();
  assert.equal(focused.length, 1);
});

test("the app's player gets its servers by name, and a dead one leaves the video alone", async () => {
  const client = readFileSync(new URL("../client.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const piece = (from, to) => client.slice(client.indexOf(from), client.indexOf(to, client.indexOf(from)) + to.length);
  const told = [];
  const started = [];
  const sources = [{ id: "a", label: "AnimeAV1 - HLS" }, { id: "b", label: "AnimeNeon Sub Espanol - voe" }];
  const entry = {};
  const context = vm.createContext({
    window: { ZenkaiNative: { episodeInfo: (json) => told.push(JSON.parse(json)) } },
    _nativePlayContext: { key: "k", show: {}, entry, source: sources[0] }, _nativeTrouble: { broken: new Set(["b url"]) },
    canPickServer: () => true, viewerServerMenu: () => ({ current: "a", servers: sources }), pickableServers: () => sources,
    findServer: (all, id) => all.find((source) => source.id === id), sourceDirectUrl: (source) => `${source.id} url`,
    checkViewerServer: async (_, source) => source.alive ? source : null,
    startViewerServer: async (_show, _entry, id) => { started.push(id); }
  });
  vm.runInContext(`${piece("function nativeServers(", "\n}")}\n${piece("window.ZenkaiPickServer =", "\n};")}\nthis.nativeServers = nativeServers`, context);
  const { servers } = context.nativeServers(context._nativePlayContext);
  assert.deepEqual(servers.map(({ name, from }) => `${name} / ${from}`), ["HLS / AnimeAV1", "Voe / AnimeNeon Sub Espa\u00f1ol"]);
  await context.window.ZenkaiPickServer("k", "b");
  assert.deepEqual(told.at(-1), { episodeKey: "k", deadServer: "b" });
  assert.deepEqual(started, []);
  sources[1].alive = true;
  await context.window.ZenkaiPickServer("k", "b");
  assert.deepEqual(started, ["b"]);
  assert.equal(context._nativeTrouble.broken.size, 0);
});

test("every press is walked, a held key stops where it is let go, and OK waits for neither", () => {
  const walked = [];
  let now = 0;
  const timers = [];
  const window = { event: null };
  const c = vm.createContext({ window, performance: { now: () => now }, takeTvStep: (direction) => walked.push(direction), restOnTv: () => walked.push("rest"),
    setTimeout: (run, delay) => { timers.push({ run, at: now + delay }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].run = () => {}; } });
  vm.runInContext(`const TV_PACE = { left: 90, right: 90, up: 135, down: 135 }; const tvSteps = []; let tvSteppedAt = -Infinity; let tvStepTimer = 0;
    ${["moveTvFocus", "stepTv", "endTvSteps"].map(part).join("\n")}\nthis.move = moveTvFocus; this.end = endTvSteps;`, c);
  const pass = (ms) => { now += ms; for (const timer of timers.splice(0)) if (timer.at <= now) timer.run(); else timers.push(timer); };
  for (const direction of ["down", "down", "right", "up"]) c.move(direction);
  for (let i = 0; i < 40; i += 1) pass(20);
  assert.deepEqual(walked, ["down", "down", "right", "up"]);
  walked.length = 0;
  c.move("right"); c.move("right"); c.move("right");
  c.end(true);
  assert.deepEqual(walked, ["right", "right", "right", "rest"], "OK opens what the presses lead to");
  walked.length = 0;
  now += 500;
  window.event = { repeat: true };
  for (let i = 0; i < 6; i += 1) c.move("left");
  assert.equal(walked.length, 1, "a held key never runs ahead of the screen");
  c.end(true);
  assert.deepEqual(walked, ["left", "rest"]);
});
