// The hero trailer is YouTube's whole player (about 7 MB). It must not be asked for
// until somebody is in front of the screen, and it must still come when they are.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../js/video-previews.js", import.meta.url), "utf8");

function open() {
  const listeners = new Map();
  const timers = [];
  const asked = [];
  const listen = (name, run) => listeners.set(name, [...(listeners.get(name) || []), run]);
  const window = {
    innerWidth: 1400,
    addEventListener: listen,
    removeEventListener: (name, run) => listeners.set(name, (listeners.get(name) || []).filter((item) => item !== run)),
    matchMedia: () => ({ matches: false })
  };
  const show = { id: "a", anilistId: 7 };
  const context = vm.createContext({
    window, navigator: {}, URLSearchParams, Set, Map, JSON,
    document: {
      hidden: false, readyState: "loading", addEventListener() {}, querySelector: () => null,
      body: { classList: { contains: () => false } }
    },
    localStorage: { getItem: () => null, setItem() {} },
    state: { route: "home", uiPreferences: {} },
    overlay: { hidden: true },
    carouselStage: { classList: { contains: () => false, remove() {} } },
    _carouselPaintedShow: show,
    _readTrailerCache: (id) => { asked.push(id); return null; },
    setTimeout: (run, ms) => { timers.push({ run, ms }); return timers.length; },
    clearTimeout() {}, clearInterval() {}, setInterval: () => 0
  });
  vm.runInContext(`${source}\nVideoPreviews.init();`, context);
  const fire = (name) => (listeners.get(name) || []).slice().forEach((run) => run({}));
  return { asked, timers, fire };
}

test("the hero trailer is not asked for while nobody has shown up", () => {
  const page = open();
  page.fire("resize");
  assert.deepEqual(page.asked, []);
});

for (const sign of ["pointermove", "keydown", "touchstart", "wheel", "pointerdown"]) {
  test(`${sign} brings the trailer`, () => {
    const page = open();
    page.fire(sign);
    assert.ok(page.asked.includes(7));
  });
}

test("somebody who only watches gets it too, some seconds after everything has loaded", () => {
  const page = open();
  page.fire("load");
  const wait = page.timers.find((timer) => timer.ms >= 5000);
  assert.ok(wait, "a timer starts when the page has loaded");
  wait.run();
  assert.ok(page.asked.includes(7));
});
