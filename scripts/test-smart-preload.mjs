// Unit checks for js/smart-preload.js: what may start, what gets cancelled, what
// a Play click keeps, and how hits, waste and percentiles are counted.
import { createRequire } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
const { SmartPreload } = createRequire(import.meta.url)("../js/smart-preload.js");
const settle = () => new Promise((done) => setTimeout(done, 0));

function rig(over = {}) {
  const s = { t: 0, busy: false, enabled: true, connection: undefined, ...over };
  const m = SmartPreload.create({ now: () => s.t, enabled: () => s.enabled, busy: () => s.busy, connection: () => s.connection });
  const jobs = {};
  const task = (key, priority = 1) => ({ key, priority, run: (scope) => new Promise((resolve) => {
    jobs[key] = { ...scope, resolve, runs: (jobs[key]?.runs || 0) + 1 };
    scope.signal.addEventListener("abort", () => resolve(false));
  }) });
  return { s, m, jobs, task };
}

test("flag: on for staging, off elsewhere, query wins and sticks for the tab", () => {
  const map = new Map();
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  const staging = "zenkaitv-container-staging.juankisantiago.workers.dev";
  assert.equal(SmartPreload.flag({ hostname: staging }), true);
  assert.equal(SmartPreload.flag({ hostname: "zenkaitv.com" }), false);
  assert.equal(SmartPreload.flag({ hostname: "zenkaitv.com", search: "?preload=1", storage }), true);
  assert.equal(SmartPreload.flag({ hostname: "zenkaitv.com", storage }), true);
  assert.equal(SmartPreload.flag({ hostname: staging, search: "?preload=0", storage }), false);
});

test("network levels", () => {
  assert.equal(SmartPreload.networkLevel(undefined), 2);
  assert.equal(SmartPreload.networkLevel({ effectiveType: "4g", downlink: 10 }), 2);
  assert.equal(SmartPreload.networkLevel({ effectiveType: "4g", downlink: 1 }), 1);
  assert.equal(SmartPreload.networkLevel({ effectiveType: "3g", downlink: 5 }), 1);
  assert.equal(SmartPreload.networkLevel({ effectiveType: "4g", saveData: true }), 0);
});

test("the newest stream intent replaces the running one; only one ever runs", async () => {
  const { m, jobs, task } = rig();
  m.request("stream", task("a")); await settle();
  m.request("stream", task("b")); m.request("stream", task("c"));
  assert.equal(jobs.a.signal.aborted, true);
  await settle();
  assert.equal(jobs.b, undefined);
  assert.equal(jobs.c.runs, 1);
  assert.equal(m.report().cancelled, 1);
});

test("a guess never displaces the viewer's own pointer", async () => {
  const { m, jobs, task } = rig();
  m.request("stream", task("hovered", 1)); await settle();
  assert.equal(m.request("stream", task("guess", 0)), false);
  assert.equal(jobs.hovered.signal.aborted, false);
});

test("same episode twice is one preparation, running or ready", async () => {
  const { m, jobs, task } = rig();
  m.request("stream", task("a")); await settle();
  m.request("stream", task("a"));
  jobs.a.resolve(true); await settle();
  m.request("stream", task("a")); await settle();
  assert.equal(jobs.a.runs, 1);
  assert.equal(m.report().deduped, 2);
});

test("Play keeps its own preparation and cancels any other", async () => {
  const one = rig();
  one.m.request("stream", one.task("a")); await settle();
  one.m.playStarted("a");
  one.m.cancelAll();
  assert.equal(one.jobs.a.signal.aborted, false);
  const two = rig();
  two.m.request("stream", two.task("a")); two.m.request("detail", two.task("show")); await settle();
  two.m.playStarted("b"); await settle();
  assert.equal(two.jobs.a.signal.aborted, true);
  assert.equal(two.jobs.show.signal.aborted, true);
  assert.equal(two.m.report().misses, 1);
});

test("hit, waste, expiry and first-frame accounting", async () => {
  const { s, m, jobs, task } = rig();
  m.request("stream", task("a")); await settle();
  jobs.a.addBytes(1000); jobs.a.resolve(true); await settle();
  m.playStarted("a"); s.t += 300; m.playPresented("a"); m.playPresented("a");
  m.request("stream", task("b")); await settle();
  jobs.b.addBytes(500); jobs.b.resolve(true); await settle();
  assert.equal(m.report().pendingBytes, 500);
  s.t += 81000;
  m.playStarted("b"); s.t += 900; m.playPresented("other"); m.playPresented("b");
  const r = m.report();
  assert.deepEqual([r.hits, r.misses, r.usedBytes, r.wastedBytes, r.pendingBytes, r.hitRate], [1, 1, 1000, 500, 0, 0.5]);
  assert.deepEqual([r.firstFrameHitMs, r.firstFrameMissMs], [{ n: 1, p50: 300, p95: 300 }, { n: 1, p50: 900, p95: 900 }]);
});

test("an abandoned start records no latency", () => {
  const { s, m } = rig();
  m.playStarted("a"); m.playEnded(); s.t += 5000; m.playPresented("a");
  assert.equal(m.report().firstFrameMissMs.n, 0);
});

test("nothing starts while playing, disabled, on 2G; 3G gets details only", async () => {
  for (const over of [{ busy: true }, { enabled: false }, { connection: { effectiveType: "2g" } }]) {
    const { m, task } = rig(over);
    assert.equal(m.request("detail", task("d")), false);
    assert.equal(m.request("stream", task("s")), false);
  }
  const { m, task } = rig({ connection: { effectiveType: "3g" } });
  assert.equal(m.request("detail", task("d")), true);
  assert.equal(m.request("stream", task("s")), false);
});

test("playback starting between a cancel and its successor blocks the successor", async () => {
  const { s, m, jobs, task } = rig();
  m.request("stream", task("a")); await settle();
  m.request("stream", task("b")); s.busy = true; await settle();
  assert.equal(jobs.b, undefined);
});

test("rate limit, slow-source pause and waste ceiling", async () => {
  const a = rig();
  for (let i = 0; i < 12; i += 1) { a.m.request("stream", a.task(`k${i}`)); await settle(); a.jobs[`k${i}`]?.resolve(true); await settle(); }
  assert.equal(a.m.report().streamStarted, 8);
  a.s.t += 60001;
  assert.equal(a.m.request("stream", a.task("later")), true);

  const b = rig();
  b.m.request("stream", b.task("slow")); await settle(); b.s.t += 7000; b.jobs.slow.resolve(true); await settle();
  assert.equal(b.m.request("stream", b.task("next")), false);
  b.s.t += 60001;
  assert.equal(b.m.request("stream", b.task("next")), true);

  const c = rig();
  c.m.request("stream", c.task("big")); await settle(); c.jobs.big.addBytes(31 * 1024 * 1024); c.jobs.big.resolve(false); await settle();
  assert.equal(c.m.request("stream", c.task("next")), false);
});

test("a throwing task frees its lane", async () => {
  const { m, jobs, task } = rig();
  m.request("stream", { key: "bad", run: () => { throw new Error("x"); } }); await settle();
  m.request("stream", task("ok")); await settle();
  assert.equal(jobs.ok.runs, 1);
  assert.equal(m.report().streamFailed, 1);
});
