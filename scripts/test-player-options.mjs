// The player's options and the enhanced picture.
// Run: node --test scripts/test-player-options.mjs
import { readAppSource } from "./lib/app-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const player = read("player/player.js"), html = read("player/player.html"), css = read("player/player.css"), enhance = read("player/enhance.js");
const section = (from, to) => {
  const start = player.indexOf(from), end = player.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `missing section ${from}`);
  return player.slice(start, end);
};

test("the enhanced picture is off until it is asked for, and only then fetched", () => {
  assert.match(html, /<meta name="ztv-enhance-script" content="\/player\/enhance\.js\?v=\d+">/);
  assert.doesNotMatch(html, /<script[^>]+enhance\.js/);
  const stored = {};
  const c = vm.createContext({ localStorage: { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } },
    navigator: { gpu: {} }, window: { HTMLVideoElement: { prototype: { requestVideoFrameCallback() {} } } },
    compactPlayer: () => c.phone, phone: false, tv: false, document: { documentElement: { classList: { contains: () => c.tv } } } });
  vm.runInContext(section("  const ENHANCE_KEY", "  function setEnhance("), c);
  assert.equal(c.enhanceWanted(), false);
  assert.equal(c.canEnhance(), true);
  c.phone = true; assert.equal(c.canEnhance(), false, "not on a phone");
  c.phone = false; c.tv = true; assert.equal(c.canEnhance(), false, "not on a TV");
  c.tv = false; c.navigator.gpu = undefined; assert.equal(c.canEnhance(), false, "not without the graphics card");
  for (const [saved, level, light] of [["on", "natural", false], ["light", "natural", true], ["natural", "natural", false], ["strong", "strong", false], ["strong-light", "strong", true], ["off", "off", false], ["other", "off", false]]) {
    stored["ztv-enhance-picture"] = saved;
    assert.deepEqual({ ...c.savedEnhance() }, { level, light }, saved);
  }
});

test("the enhanced picture is over the video, not behind it", () => {
  assert.match(css, /\.ztv-enhanced \{[^}]*z-index: 10;/);
});

test("its script only defines how to start, and keeps the licence of what it uses", () => {
  const window = {};
  vm.runInNewContext(enhance, { window });
  assert.equal(typeof window.ZtvEnhance.start, "function");
  assert.match(enhance, /Copyright \(c\) 2019-2021 bloc97/);
  assert.match(enhance, /Permission is hereby granted/);
});

test("without a graphics card, starting fails and touches nothing", async () => {
  const window = {};
  vm.runInNewContext(enhance, { window, navigator: { userAgent: "", gpu: { requestAdapter: async () => null } } });
  await assert.rejects(window.ZtvEnhance.start({ video: {} }), /no-gpu/);
});

test("the options go with their styles to the page that holds the player", () => {
  const block = css.slice(css.indexOf("/* ── The options ──"), css.indexOf("/* Phones always use the compact episode"));
  assert.ok(block.length > 2000);
  assert.doesNotMatch(block, /#player/, "a rule of the player's page would be lost there");
  for (const rule of block.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(?:^|\})\s*([^@{}]+)\{/g)) assert.match(rule[1], /ztv-sheet/);
});

test("cinema mode is gone", () => {
  assert.doesNotMatch(player, /Cinema mode|ztv-can-cinema|"ztv-view"/);
  assert.doesNotMatch(readAppSource(), /"Cinema mode"|togglePlayerView|playerView/);
});

// A sound desk that only remembers what is plugged where.
function soundDesk({ state = "running", closedPicture = false, saved = "voices" } = {}) {
  const made = [], notices = [], stored = { "ztv-sound-mode": saved };
  const node = (kind) => { const it = { kind, to: [], connect: (next) => { it.to.push(next); return next; }, disconnect: () => { it.to = []; } };
    for (const name of ["gain", "frequency", "Q", "threshold", "knee", "ratio", "attack", "release"]) it[name] = { value: 0 }; made.push(it); return it; };
  const listeners = {};
  const video = { readyState: 4, volume: 1, addEventListener: (name, run) => { listeners[name] = run; }, removeEventListener() {} };
  class AudioContext { constructor() { this.state = state; this.destination = node("out"); c.context = this; }
    resume() { c.asked = true; return Promise.resolve(); } close() { return Promise.resolve(); }
    createMediaElementSource() { return node("source"); } createGain() { return node("gain"); } createBiquadFilter() { return node("filter"); } createDynamicsCompressor() { return node("compressor"); } }
  const c = vm.createContext({ AudioContext, navigator: { userAgent: "Chrome AppleWebKit" }, localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } },
    document: { documentElement: { classList: { contains: () => false } }, addEventListener: (name, run) => { listeners[name] = run; }, removeEventListener() {},
      createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData() { if (closedPicture) throw new Error("SecurityError"); } }) }) },
    art: { video, notice: { set show(text) { notices.push(text); } } }, isCasting: () => false, tr: (text) => text, playerCleanups: [] });
  c.window = c;
  vm.runInContext(section("  const SOUND_KEY", "  function firstParam("), c);
  const path = () => { let at = made.find((it) => it.kind === "source"); const names = []; while (at) { names.push(at.kind); at = at.to[0]; } return names.join(" "); };
  return { c, made, notices, listeners, video, path };
}

test("sound: nothing is connected until it is asked for", () => {
  const desk = soundDesk({ saved: null });
  desk.c.startSound();
  assert.equal(desk.made.length, 0);
});

test("sound: a mode goes through its tools, and Normal goes straight", () => {
  const desk = soundDesk();
  desk.c.startSound();
  assert.equal(desk.path(), "source gain filter filter compressor gain compressor gain out");
  desk.c.setSoundMode("normal"); assert.equal(desk.path(), "source out");
  desk.c.setSoundMode("night"); assert.equal(desk.path(), "source gain filter filter compressor gain compressor gain out");
  assert.equal(desk.made.filter((it) => it.kind === "source").length, 1, "a video can be connected only once");
});

test("sound: a video that would go silent is never connected", () => {
  const closed = soundDesk({ closedPicture: true });
  closed.c.startSound(true);
  assert.equal(closed.made.length, 0);
  assert.match(closed.notices.join(), /does not allow/);
  const asleep = soundDesk({ state: "suspended" });
  asleep.c.startSound();
  assert.equal(asleep.path(), "", "not while the browser keeps the sound asleep");
  asleep.c.context.state = "running"; asleep.c.context.onstatechange();
  assert.match(asleep.path(), /^source .* out$/);
});

test("sound: the volume of the viewer is undone on the way in and put back", () => {
  const desk = soundDesk();
  desk.c.startSound();
  desk.video.volume = 0.25; desk.listeners.volumechange();
  const gains = desk.made.filter((it) => it.kind === "gain").map((it) => it.gain.value);
  assert.ok(gains.includes(4) && gains.includes(0.25), gains.join());
});

test("compare: the video shows as it came only while the row is held", () => {
  const heard = {}, on = {}, style = {};
  const c = vm.createContext({ window: { addEventListener() {}, removeEventListener() {} } });
  vm.runInContext(`let enhancer = null; ${section("  function holdToCompare(", "  function loadEnhancer(")}; this.turnOn = (it) => { enhancer = it; }; this.compare = holdToCompare;`, c);
  const row = { classList: { add() {}, remove() {} }, addEventListener: (name, run) => { on[name] = run; },
    ownerDocument: { addEventListener: (name, run) => { heard[name] = run; }, removeEventListener: (name) => { delete heard[name]; } } };
  c.compare(row);
  on.pointerdown({ type: "pointerdown" }); assert.equal(heard.pointerup, undefined, "nothing to compare while it is off");
  c.turnOn({ canvas: { style } });
  on.keydown({ type: "keydown", key: "ArrowDown" }); assert.equal(style.visibility, undefined);
  for (const [down, up] of [[{ type: "pointerdown" }, "pointerup"], [{ type: "keydown", key: "Enter" }, "keyup"]]) {
    on[down.type](down); assert.equal(style.visibility, "hidden");
    heard[up](); assert.equal(style.visibility, ""); assert.deepEqual(Object.keys(heard), []);
  }
});
