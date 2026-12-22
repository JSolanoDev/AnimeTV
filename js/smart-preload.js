// Predictive preloading: decides WHAT may be prepared ahead of a click and WHEN
// to give it up. It never fetches anything itself - client.js hands it the same
// functions a real open/Play uses, so prepared work is always reusable work.
//
// Rules it enforces:
//   - one detail task and one stream at a time; the newest intent wins
//   - nothing speculative while an episode is playing or the tab is hidden
//   - nothing on data-saver/2G, no streams on 3G or after a slow preparation
//   - a rate limit and a ceiling on unused bytes, so browsing cannot run up
//     server work or a viewer's data
//   - a prepared stream expires before its verified source would
//
// Enabled on staging, off elsewhere. ?preload=1 / ?preload=0 overrides per tab.
const SMART_PRELOAD_STAGING_HOST = "zenkaitv-container-staging.juankisantiago.workers.dev";

const SmartPreload = (() => {
  const CARD_DWELL_MS = 160;
  const ROW_DWELL_MS = 180;
  const OPEN_DWELL_MS = 1200;
  const DETAIL_TTL_MS = 5 * 60 * 1000;
  // Verified sources are trusted for 90 s; stop counting on one before that.
  const STREAM_TTL_MS = 80 * 1000;
  const SLOW_STREAM_MS = 6000;
  const SLOW_PAUSE_MS = 60 * 1000;
  const MAX_WASTED_BYTES = 30 * 1024 * 1024;
  const RATE = { detail: 20, stream: 8 };
  const RATE_WINDOW_MS = 60 * 1000;
  const SAMPLE_LIMIT = 200;

  function flag(env = {}) {
    let choice = null;
    try { choice = new URLSearchParams(env.search || "").get("preload"); } catch { /* malformed query */ }
    try {
      if (choice === "1" || choice === "0") env.storage?.setItem("zenkaitv-smart-preload", choice);
      else choice = env.storage?.getItem("zenkaitv-smart-preload");
    } catch { /* storage is optional */ }
    if (choice === "1") return true;
    if (choice === "0") return false;
    return env.hostname === SMART_PRELOAD_STAGING_HOST;
  }

  // 0 nothing, 1 details and artwork, 2 streams as well.
  function networkLevel(connection) {
    if (!connection) return 2;
    if (connection.saveData || /^(slow-)?2g$/.test(connection.effectiveType || "")) return 0;
    if (connection.effectiveType === "3g" || (connection.downlink > 0 && connection.downlink < 1.5)) return 1;
    return 2;
  }

  function percentile(values, p) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return Math.round(sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]);
  }

  function create(env) {
    const now = env.now || (() => performance.now());
    const lanes = { detail: null, stream: null };
    const queued = { detail: null, stream: null };
    const ready = { detail: new Map(), stream: new Map() };
    const starts = { detail: [], stream: [] };
    const count = { detailStarted: 0, streamStarted: 0, streamReady: 0, streamFailed: 0, cancelled: 0, deduped: 0, blocked: 0,
      hits: 0, joined: 0, misses: 0, usedBytes: 0, wastedBytes: 0 };
    const samples = { open: [], firstFrameHit: [], firstFrameMiss: [], prepare: [] };
    let slowUntil = 0;
    let play = null;

    const sample = (name, value) => {
      if (!Number.isFinite(value) || value < 0) return;
      samples[name].push(value);
      if (samples[name].length > SAMPLE_LIMIT) samples[name].shift();
    };

    function expire() {
      for (const lane of ["detail", "stream"]) for (const [key, item] of ready[lane]) {
        if (now() < item.expires) continue;
        ready[lane].delete(key);
        count.wastedBytes += item.bytes;
      }
    }

    function allowed(lane) {
      expire();
      if (!env.enabled() || env.busy()) return false;
      const level = networkLevel(env.connection?.());
      if (level < (lane === "stream" ? 2 : 1)) return false;
      if (lane === "stream" && (now() < slowUntil || count.wastedBytes >= MAX_WASTED_BYTES)) return false;
      starts[lane] = starts[lane].filter((at) => now() - at < RATE_WINDOW_MS);
      return starts[lane].length < RATE[lane];
    }

    function start(lane, task) {
      const controller = new AbortController();
      const job = { ...task, controller, startedAt: now(), claimed: false, bytes: 0 };
      lanes[lane] = job;
      starts[lane].push(job.startedAt);
      count[`${lane}Started`] += 1;
      job.promise = Promise.resolve()
        .then(() => task.run({ signal: controller.signal, addBytes: (n) => { job.bytes += Number(n) || 0; } }))
        .catch(() => null)
        .then((result) => {
          const took = now() - job.startedAt;
          if (lanes[lane] === job) lanes[lane] = null;
          if (lane === "stream") {
            if (took > SLOW_STREAM_MS && !controller.signal.aborted) slowUntil = now() + SLOW_PAUSE_MS;
            if (job.claimed) count.usedBytes += job.bytes;
            else if (controller.signal.aborted || !result) count.wastedBytes += job.bytes;
            if (!controller.signal.aborted) {
              count[result ? "streamReady" : "streamFailed"] += 1;
              if (result) sample("prepare", took);
            }
          }
          if (result && !job.claimed && !controller.signal.aborted) {
            ready[lane].set(job.key, { bytes: job.bytes, expires: now() + (lane === "stream" ? STREAM_TTL_MS : DETAIL_TTL_MS) });
          }
          const next = queued[lane];
          queued[lane] = null;
          if (next && allowed(lane)) start(lane, next);
          return result;
        });
      return job.promise;
    }

    function request(lane, task) {
      const running = lanes[lane];
      if (ready[lane].get(task.key)?.expires > now() || running?.key === task.key) {
        queued[lane] = null;
        count.deduped += 1;
        return false;
      }
      if (!allowed(lane)) { count.blocked += 1; return false; }
      if (!running) { start(lane, task); return true; }
      // The viewer's own pointer outranks a guess made on their behalf.
      if ((task.priority || 0) < (running.priority || 0)) return false;
      queued[lane] = task;
      if (!running.claimed && !running.controller.signal.aborted) {
        count.cancelled += 1;
        running.controller.abort();
      }
      return true;
    }

    function cancel(lane) {
      queued[lane] = null;
      const running = lanes[lane];
      if (!running || running.claimed || running.controller.signal.aborted) return;
      count.cancelled += 1;
      running.controller.abort();
    }

    // The viewer committed to this episode. Its preparation now belongs to Play
    // and must finish; every other guess stops so it cannot compete with it.
    function claim(key) {
      queued.stream = null;
      cancel("detail");
      const running = lanes.stream;
      if (running?.key === key) { if (!running.controller.signal.aborted) running.claimed = true; }
      else cancel("stream");
    }

    // `verified` covers work prepared outside this manager: the player readies
    // its own next episode, and that start is just as warm.
    function playStarted(key, verified = false) {
      if (play?.key === key && !play.done) return;
      claim(key);
      expire();
      const prepared = ready.stream.get(key);
      const joined = lanes.stream?.key === key && lanes.stream.claimed;
      if (prepared || verified) {
        count.hits += 1;
        count.usedBytes += prepared?.bytes || 0;
        ready.stream.delete(key);
      } else if (joined) count.joined += 1;
      else count.misses += 1;
      play = { key, at: now(), hit: Boolean(prepared || verified), done: false };
    }

    function playPresented(key) {
      if (!play || play.done || play.key !== key) return;
      play.done = true;
      sample(play.hit ? "firstFrameHit" : "firstFrameMiss", now() - play.at);
    }

    // A failed or abandoned start is not a latency sample.
    function playEnded() { if (play) play.done = true; }

    function report() {
      expire();
      const plays = count.hits + count.joined + count.misses;
      const spread = (values) => ({ n: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95) });
      return {
        enabled: env.enabled(), ...count, plays,
        hitRate: plays ? Number((count.hits / plays).toFixed(3)) : null,
        pendingBytes: [...ready.stream.values()].reduce((sum, item) => sum + item.bytes, 0),
        openMs: spread(samples.open), prepareMs: spread(samples.prepare),
        firstFrameHitMs: spread(samples.firstFrameHit), firstFrameMissMs: spread(samples.firstFrameMiss)
      };
    }

    return { request, cancel, claim, playStarted, playPresented, playEnded, report, opened: (ms) => sample("open", ms),
      cancelAll: () => { cancel("detail"); cancel("stream"); } };
  }

  return { create, flag, networkLevel, percentile, CARD_DWELL_MS, ROW_DWELL_MS, OPEN_DWELL_MS };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { SmartPreload };
