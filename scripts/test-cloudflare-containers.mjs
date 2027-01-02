import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync, gunzipSync } from "node:zlib";
import { ContainerBackend, CONTAINER_PORT, INACTIVITY_TIMEOUT_MS, INTERNAL_ORIGIN, containerEnvironment } from "../ops/cloudflare/container-runtime.mjs";
import { handleGateway } from "../ops/cloudflare/gateway.mjs";
import { BACKEND_FILES, contextDirectory, prepareContainerContext, root, verifyContainerContext } from "./prepare-cloudflare-containers.mjs";
import networkPolicy from "../ops/cloudflare/container-network.cjs";
import { smokeContainer } from "./smoke-cloudflare-container.mjs";
import { STAGING_BRANCH, validateStagingDeployment } from "./cloudflare-staging-deploy-policy.mjs";
import { waitForHostedStaging } from "./check-cloudflare-hosted-readiness.mjs";

const health = () => Response.json({ ok: true, app: "ZenkaiTV", api: "ready" });
function fakeContainer(handler = () => Response.json({ ok: true })) {
  const state = { starts: 0, probes: 0, calls: 0, options: null, idle: [] };
  const container = {
    running: false,
    start(options) { this.running = true; state.starts++; state.options = options; },
    async setInactivityTimeout(ms) { state.idle.push(ms); },
    getTcpPort(port) {
      assert.equal(port, CONTAINER_PORT);
      return { async fetch(input, options) {
        const request = input instanceof Request ? input : new Request(input, options);
        if (new URL(request.url).pathname === "/api/health") { state.probes++; return health(); }
        state.calls++;
        return handler(request);
      } };
    }
  };
  return { container, state };
}
const env = { BACKEND_ORIGIN: INTERNAL_ORIGIN, ASSETS: { fetch: () => new Response("unchanged frontend") } };
function gateway(path, options, fetchImpl) {
  return handleGateway(new Request("https://container-staging.example" + path, options), env, {},
    { containerMedia: true, fetchImpl, cache: null });
}

for (const users of [10, 25, 50, 100]) {
  test(`${users} concurrent cold callers share one startup and one readiness probe`, async () => {
    const { container, state } = fakeContainer();
    const backend = new ContainerBackend(container, {});
    const responses = await Promise.all(Array.from({ length: users }, (_, n) =>
      backend.fetch(new Request(INTERNAL_ORIGIN + "/api/test?n=" + n))));
    assert.ok(responses.every(response => response.ok));
    assert.equal(state.starts, 1);
    assert.equal(state.probes, 1);
    assert.equal(state.calls, users);
    assert.deepEqual(state.idle, [INACTIVITY_TIMEOUT_MS]);
    await backend.fetch(new Request(INTERNAL_ORIGIN + "/api/test"));
    assert.equal(state.probes, 1);
    container.running = false;
    await backend.fetch(new Request(INTERNAL_ORIGIN + "/api/test"));
    assert.equal(state.starts, 2);
    assert.equal(state.probes, 2);
  });
}

test("a failed container launch retains its longer retry interval", async () => {
  const { container, state } = fakeContainer();
  container.start = () => { throw new Error("Placement unavailable"); };
  const result = await new ContainerBackend(container, {}).fetch(new Request(INTERNAL_ORIGIN + "/api/health"));
  assert.equal(result.status, 503);
  assert.equal(result.headers.get("retry-after"), "10");
  assert.equal(state.calls, 0);
});

test("three interrupted idle-timeout setups preserve startup attribution and allow recovery", async () => {
  const { container, state } = fakeContainer();
  const backend = new ContainerBackend(container, {});
  const check = () => backend.fetch(new Request(INTERNAL_ORIGIN + "/api/health"));
  const configure = container.setInactivityTimeout;
  container.setInactivityTimeout = async ms => {
    assert.equal(ms, INACTIVITY_TIMEOUT_MS);
    container.running = false;
    throw new Error("private setup error");
  };
  for (let i = 1; i <= 3; i++) {
    const [a, b] = await Promise.all([check(), check()]);
    assert.equal(state.starts, i);
    assert.equal(a.status, 503);
    assert.equal(a.headers.get("retry-after"), "10");
    assert.equal(a.headers.get("x-zenkai-backend-state"), "starting");
    const raw = a.headers.get("x-zenkai-startup");
    assert.equal(raw, b.headers.get("x-zenkai-startup"));
    assert.doesNotMatch(raw, /private setup error/);
    const trace = JSON.parse(raw);
    assert.equal(trace.phase, "setting-idle-timeout");
    assert.equal(trace.launch, "accepted");
    assert.equal(trace.runningAfter, false);
    assert.equal(trace.probes, 0);
    assert.equal(state.probes + state.calls, 0);
  }
  container.running = true;
  container.setInactivityTimeout = configure;
  assert.equal((await check()).status, 200);
  assert.deepEqual(state.idle, [INACTIVITY_TIMEOUT_MS]);
  assert.equal(state.starts, 3);
  assert.equal(backend.ready, true);
  assert.equal((await backend.fetch(new Request(INTERNAL_ORIGIN + "/api/test"))).status, 200);
  assert.equal(state.calls, 1);
});

test("only disconnected TMDB detail reads recover through the fixed public origin", async () => {
  const down = () => Response.json({ ok: false }, { status: 502, headers: { "X-Zenkai-TMDB": "disconnected" } });
  const { container } = fakeContainer(req => req.url.includes("upstream")
    ? new Response(null, { status: 502 }) : down());
  const calls = [];
  const backend = new ContainerBackend(container, { TMDB_READ_ACCESS_TOKEN: "fixture" }, {
    metadataFetch: async (target, init) => {
      calls.push(target);
      assert.deepEqual(init.headers, { Accept: "application/json", Authorization: "Bearer fixture" });
      assert.equal(init.redirect, "error");
      await new Promise(resolve => setTimeout(resolve, 10));
      return Response.json(target.includes("/season/") ? { season_number: 2, episodes: [
        { episode_number: 4, name: "Episode Four", extra: "omitted" }
      ] } : { id: 42, name: "Series", seasons: [], extra: "omitted" });
    }
  });
  const get = (path, method = "GET") => backend.fetch(new Request(INTERNAL_ORIGIN + path,
    { method, headers: { Cookie: "session=fixture", Authorization: "Bearer client" } }));
  const results = await Promise.all(Array.from({ length: 6 }, () =>
    get("/api/tmdb/tv?id=42&lang=es&url=https://example.test&api_key=client")));
  for (const response of results) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-zenkai-metadata"), "recovered");
    const data = await response.json();
    assert.equal(data.show.name, "Series");
    assert.equal(data.show.extra, undefined);
  }
  const season = await get("/api/tmdb/season?id=42&season=2");
  assert.deepEqual((await season.json()).season.episodes, [{ episode_number: 4, name: "Episode Four" }]);
  for (const path of ["/api/tmdb/tv?id=42&upstream=1", "/api/tmdb/tv?id=bad", "/api/tmdb/season?id=42",
    "/api/source?id=42", "/api/tmdb/search?id=42"]) assert.equal((await get(path)).status, 502);
  assert.equal((await get("/api/tmdb/tv?id=42", "POST")).status, 502);
  assert.deepEqual(calls, ["https://api.themoviedb.org/3/tv/42?language=es-ES",
    "https://api.themoviedb.org/3/tv/42/season/2?language=en-US"]);
  assert.equal(backend.tmdbPending.size, 0);
});

test("a mismatched, rate limited or unavailable TMDB fallback preserves the original error", async () => {
  for (const reply of [() => Response.json({ id: 999, seasons: [] }), () => new Response(null, { status: 429 }),
    () => { throw Error("fixture"); }]) {
    const { container } = fakeContainer(() => Response.json({ ok: false }, { status: 502,
      headers: { "X-Zenkai-TMDB": "disconnected", "Retry-After": "10" } }));
    const backend = new ContainerBackend(container, { TMDB_API_KEY: "fixture" }, { metadataFetch: reply });
    const response = await backend.fetch(new Request(INTERNAL_ORIGIN + "/api/tmdb/tv?id=42"));
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("retry-after"), "10");
    assert.deepEqual(await response.json(), { ok: false });
    assert.equal(backend.tmdbPending.size, 0);
  }
});

test("an early interrupted metadata GET can recover once on a new container call", async () => {
  for (const path of ["/api/anilist/media?id=42", "/api/tmdb/tv?id=7", "/api/tmdb/season?id=7&season=2"]) {
    const calls = [];
    const result = await gateway(path, {}, async (url, init) => {
      calls.push({ url, signal: init.signal });
      if (calls.length === 1) throw new Error("connection interrupted");
      return Response.json({ ok: true });
    });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ok: true });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, calls[1].url);
    assert.equal(calls[0].signal, calls[1].signal);
  }
});

test("metadata recovery respects real responses, cancellation, load limits and other routes", async () => {
  const tv = "/api/tmdb/tv?id=7";
  const fail = () => { throw Error("offline"); };
  for (const [path, options, reply, expected, count] of [
    [tv, {}, fail, 502, 2],
    [tv, {}, () => Response.json({}, { status: 502 }), 502, 1],
    [tv, {}, () => Response.json({}, { status: 429 }), 429, 1],
    [tv, {}, () => { throw Object.assign(Error("busy"), { overloaded: true }); }, 502, 1],
    [tv, { signal: AbortSignal.abort() }, fail, 504, 1],
    [tv, { method: "POST" }, fail, 502, 1],
    [tv, { headers: { Authorization: "Bearer fixture" } }, fail, 502, 1],
    ["/api/animeyt/sources", {}, fail, 502, 1],
    ["/api/source", {}, fail, 502, 1]
  ]) {
    let calls = 0;
    const result = await gateway(path, options, async () => { calls++; return reply(); });
    assert.equal(result.status, expected);
    assert.equal(calls, count);
  }
});

test("only an interrupted container health GET produces a retryable gateway marker", async () => {
  const disconnected = async () => { throw Error("private transport detail"); };
  const result = await gateway("/api/health", {}, disconnected);
  assert.equal(result.status, 503);
  assert.equal(result.headers.get("retry-after"), "10");
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(result.headers.get("x-zenkai-backend-state"), "starting");
  assert.equal(JSON.parse(result.headers.get("x-zenkai-startup")).phase, "controller-unreachable");
  assert.doesNotMatch(await result.text(), /private transport/);
  for (const response of [
    await gateway("/api/health", {}, () => new Response(null, { status: 502 })),
    await gateway("/api/health", { method: "POST" }, disconnected),
    await gateway("/api/animeav1/sources", {}, disconnected),
    await handleGateway(new Request("https://staging.example/api/health"), env, {}, { fetchImpl: disconnected, cache: null })
  ]) {
    assert.equal(response.status, 502);
    assert.equal(response.headers.has("x-zenkai-backend-state"), false);
  }
  const aborted = await gateway("/api/health", { signal: AbortSignal.abort() }, disconnected);
  assert.equal(aborted.status, 504);
  assert.equal(aborted.headers.has("x-zenkai-backend-state"), false);
});

test("one cancelled caller does not cancel another caller's startup", async () => {
  const { container, state } = fakeContainer();
  const original = container.getTcpPort;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  container.getTcpPort = (port) => ({ async fetch(request, options) {
    if (String(request).includes("/api/health")) await gate;
    return original.call(container, port).fetch(request, options);
  } });
  const backend = new ContainerBackend(container, {});
  const cancelled = new AbortController();
  const first = backend.fetch(new Request(INTERNAL_ORIGIN + "/api/first", { signal: cancelled.signal }));
  const rejected = assert.rejects(first, { name: "AbortError" });
  const second = backend.fetch(new Request(INTERNAL_ORIGIN + "/api/second"));
  cancelled.abort();
  await rejected;
  release();
  assert.equal((await second).status, 200);
  assert.equal(state.starts, 1);
  assert.equal(state.calls, 1);
});

test("already cancelled requests and non-API paths never start a container", async () => {
  const { container, state } = fakeContainer();
  const backend = new ContainerBackend(container, {});
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(backend.fetch(new Request(INTERNAL_ORIGIN + "/api/test", { signal: controller.signal })), { name: "AbortError" });
  assert.equal((await backend.fetch(new Request(INTERNAL_ORIGIN + "/.env"))).status, 404);
  assert.equal(state.starts, 0);
});

test("slow or failed startup is bounded and does not attempt episode or source requests", async () => {
  const { container, state } = fakeContainer();
  container.getTcpPort = () => ({ fetch: (_request, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("timeout", "AbortError")), { once: true });
  }) });
  const backend = new ContainerBackend(container, {}, { readinessTimeoutMs: 20, probeDelayMs: 1 });
  const result = await backend.fetch(new Request(INTERNAL_ORIGIN + "/api/source?url=opaque"));
  assert.equal(result.status, 503);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(state.calls, 0);
  assert.equal(state.starts, 1);
  container.getTcpPort = fakeContainer().container.getTcpPort;
  assert.equal((await backend.fetch(new Request(INTERNAL_ORIGIN + "/api/test"))).status, 200);
  assert.equal(state.starts, 1);
});

test("failed source delivery is never retried by the container controller", async () => {
  const { container, state } = fakeContainer(() => { throw new Error("source outage"); });
  const backend = new ContainerBackend(container, {});
  await assert.rejects(backend.fetch(new Request(INTERNAL_ORIGIN + "/api/source?url=opaque")), /source outage/);
  assert.equal(state.calls, 1);
});

test("the startup deadline includes idle configuration and exposes only a local startup marker", async () => {
  const { container, state } = fakeContainer();
  container.setInactivityTimeout = () => new Promise(() => {});
  const backend = new ContainerBackend(container, {}, { readinessTimeoutMs: 20 });
  const result = await backend.fetch(new Request(INTERNAL_ORIGIN + "/api/test"));
  assert.equal(result.status, 503);
  assert.equal(result.headers.get("x-zenkai-backend-state"), "starting");
  assert.equal(result.headers.get("retry-after"), "1");
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(state.calls, 0);
});

test("a container started during the running check is probed before forwarding exactly once", async () => {
  const { container, state } = fakeContainer();
  container.start = () => { container.running = true; throw new Error("Container already running"); };
  const backend = new ContainerBackend(container, {});
  assert.equal((await backend.fetch(new Request(INTERNAL_ORIGIN + "/api/test"))).status, 200);
  assert.equal(state.probes, 1);
  assert.equal(state.calls, 1);
});

test("provider 503 responses are never marked as backend startup or retried", async () => {
  const { container, state } = fakeContainer(() => Response.json({ ok: false, source: "neutral-provider" }, { status: 503 }));
  const result = await new ContainerBackend(container, {}).fetch(new Request(INTERNAL_ORIGIN + "/api/test"));
  assert.equal(result.status, 503);
  assert.equal(result.headers.get("x-zenkai-backend-state"), null);
  assert.equal(state.calls, 1);
});

test("a stalled readiness body is bounded before any source handler runs", async () => {
  const { container, state } = fakeContainer();
  container.getTcpPort = () => ({ fetch: async () => ({ ok: true, json: () => new Promise(() => {}) }) });
  const backend = new ContainerBackend(container, {}, { readinessTimeoutMs: 20 });
  const result = await backend.fetch(new Request(INTERNAL_ORIGIN + "/api/test"));
  assert.equal(result.status, 503);
  assert.equal(state.calls, 0);
});

test("the gateway preserves startup markers but never marks provider outages or caches either error", async () => {
  for (const startup of [true, false]) {
    const { container, state } = fakeContainer(() => Response.json({ ok: false }, {
      status: 503, headers: { "Cache-Control": "no-store" }
    }));
    if (startup) container.start = () => { throw new Error("Neutral startup failure"); };
    const backend = new ContainerBackend(container, {});
    let forwards = 0;
    const response = await gateway("/api/animeav1/sources?episode=1", {}, (url, options) => {
      forwards++;
      return backend.fetch(new Request(url, options));
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("x-zenkai-backend-state"), startup ? "starting" : null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-zenkai-gateway-cache"), "BYPASS");
    assert.equal(forwards, 1);
    assert.equal(state.calls, startup ? 0 : 1);
    assert.equal((await response.json()).ok, false);
  }
});

test("a warm health failure invalidates readiness and the next check re-probes", async () => {
  for (const failure of ["application-unready", "port-unreachable"]) {
    const { container, state } = fakeContainer();
    const backend = new ContainerBackend(container, {});
    const request = () => new Request(INTERNAL_ORIGIN + "/api/health");
    assert.equal((await backend.fetch(request())).status, 200);
    const port = container.getTcpPort;
    container.getTcpPort = () => ({ async fetch() {
      if (failure === "port-unreachable") throw new Error("disconnected");
      return new Response(null, { status: 503 });
    } });
    const response = await backend.fetch(request());
    assert.equal(response.headers.get("x-zenkai-backend-state"), "starting");
    assert.equal(JSON.parse(response.headers.get("x-zenkai-startup")).phase, failure);
    assert.equal(backend.ready, false);
    container.getTcpPort = port;
    assert.equal((await backend.fetch(request())).status, 200);
    assert.equal(state.starts, 1);
    assert.equal(backend.ready, true);
  }
});

test("only explicitly allowed runtime secrets are passed and public config rejects privileged Supabase keys", () => {
  const values = containerEnvironment({ TMDB_READ_ACCESS_TOKEN: "test-token", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
    SUPABASE_SERVICE_ROLE_KEY: "never-copy", VERCEL_TOKEN: "never-copy", HOME: "never-copy", PORT: "9999" });
  assert.equal(values.TMDB_READ_ACCESS_TOKEN, "test-token");
  assert.equal(values.PORT, "8080");
  assert.equal(values.ZENKAI_HOSTED_RUNTIME, "1");
  assert.equal(values.SUPABASE_SERVICE_ROLE_KEY, undefined);
  assert.equal(values.VERCEL_TOKEN, undefined);
  const jwt = (role) => "test." + Buffer.from(JSON.stringify({ role })).toString("base64url") + ".test";
  assert.equal(containerEnvironment({ SUPABASE_ANON_KEY: jwt("anon") }).SUPABASE_ANON_KEY, jwt("anon"));
  assert.throws(() => containerEnvironment({ SUPABASE_ANON_KEY: jwt("service_role") }), /public Supabase/);
  assert.throws(() => containerEnvironment({ SUPABASE_PUBLISHABLE_KEY: "sb_secret_test" }), /public Supabase/);
});

test("container gateway streams neutral MP4 ranges without redirecting, retrying, or caching playback", async () => {
  let calls = 0;
  const response = await gateway("/api/source?url=https%3A%2F%2Fmedia.example%2Fneutral.mp4", { headers: { Range: "bytes=0-3" } }, (_url, options) => {
    calls++;
    assert.equal(options.headers.get("range"), "bytes=0-3");
    return new Response(new Uint8Array([0, 1, 2, 3]), { status: 206, headers: {
      "Content-Type": "video/mp4", "Content-Range": "bytes 0-3/100", "Accept-Ranges": "bytes", "Cache-Control": "no-store"
    } });
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("location"), null);
  assert.equal(response.headers.get("content-range"), "bytes 0-3/100");
  assert.equal(response.headers.get("x-zenkai-gateway-cache"), "BYPASS");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0, 1, 2, 3]);
  assert.equal(calls, 1);
});

test("HLS manifests, HEAD, OPTIONS and compressed JSON keep their existing wire format", async () => {
  const manifest = "#EXTM3U\n#EXTINF:4,\n/api/source?url=opaque-segment\n";
  const hls = await gateway("/api/source?url=opaque-manifest", {}, () => new Response(manifest, { headers: { "Content-Type": "application/vnd.apple.mpegurl" } }));
  assert.equal(await hls.text(), manifest);
  const head = await gateway("/api/source?url=opaque", { method: "HEAD" }, () => new Response(null, { headers: { "Content-Type": "video/mp4", "Content-Length": "1234" } }));
  assert.equal(head.headers.get("content-length"), "1234");
  assert.equal(await head.text(), "");
  const preflight = await gateway("/api/source", { method: "OPTIONS" }, () => { throw new Error("must not fetch"); });
  assert.equal(preflight.status, 204);
  const compressed = gzipSync('{"ok":true}');
  const json = await gateway("/api/test", {}, () => new Response(compressed, { headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" } }));
  assert.equal(gunzipSync(Buffer.from(await json.arrayBuffer())).toString(), '{"ok":true}');
});

test("stream cancellation aborts the original backend request after response headers arrive", async () => {
  let signal;
  let cancelled = false;
  const response = await gateway("/api/source?url=opaque", {}, (_url, options) => {
    signal = options.signal;
    return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { "Content-Type": "video/mp4" } });
  });
  await response.body.cancel();
  assert.equal(signal.aborted, true);
  assert.equal(cancelled, true);
});

test("container mode still protects production hosts, scanner paths and unexpected media routes", async () => {
  const never = () => { throw new Error("must not fetch"); };
  assert.equal((await gateway("/.env", {}, never)).status, 404);
  assert.equal((await gateway("/api/source", { method: "POST" }, never)).status, 405);
  assert.equal((await handleGateway(new Request("https://zenkaitv.com/api/health"), env, {}, { containerMedia: true, fetchImpl: never })).status, 503);
  const blocked = await gateway("/api/test", {}, () => new Response("opaque", { headers: { "Content-Type": "video/mp4" } }));
  assert.equal(blocked.status, 502);
  assert.equal(await (await gateway("/anime/neutral", {}, never)).text(), "unchanged frontend");
});

test("build context copies only required files and detects stale, injected and altered inputs", () => {
  const files = prepareContainerContext();
  assert.ok(files["package-lock.json"]);
  assert.equal(Object.keys(files).length, BACKEND_FILES.length + 3);
  assert.ok(!Object.keys(files).some((name) => /\.env|\.vercel|\.git|settings|ssh/.test(name)));
  verifyContainerContext();
  writeFileSync(join(contextDirectory, "unexpected-token.txt"), "synthetic-only");
  assert.throws(verifyContainerContext, /Unexpected container input/);
  unlinkSync(join(contextDirectory, "unexpected-token.txt"));
  const entry = join(contextDirectory, "container-entry.cjs");
  const original = readFileSync(entry);
  writeFileSync(entry, "// altered fixture\n");
  assert.throws(verifyContainerContext, /Stale or modified/);
  writeFileSync(entry, original);
  verifyContainerContext();
});

test("sanitized Node entry starts with hosted safeguards and handles neutral API requests", { timeout: 15000 }, async () => {
  prepareContainerContext();
  const child = spawn(process.execPath, [join(contextDirectory, "container-entry.cjs")], {
    cwd: contextDirectory, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      NODE_PATH: join(root, "node_modules"), HOST: "127.0.0.1", PORT: "0", ANIME1V_AUTO_START: "false" }
  });
  const exited = once(child, "exit");
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Node entry did not start")), 10000);
      child.once("error", reject);
      child.once("exit", () => { clearTimeout(timer); reject(new Error("Node entry exited early")); });
      child.stdout.on("data", (data) => {
        const match = data.toString().match(/ready on port (\d+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
    });
    const origin = "http://127.0.0.1:" + port;
    const healthResponse = await fetch(origin + "/api/health");
    assert.equal(healthResponse.headers.get("strict-transport-security")?.startsWith("max-age="), true);
    const payload = await healthResponse.json();
    assert.equal(payload.app, "ZenkaiTV");
    assert.equal(payload.cache.persistentCacheDir, "temporary runtime cache");
    assert.equal(payload.dailyRefresh.status, "waiting");
    const config = await (await fetch(origin + "/api/config")).json();
    assert.equal(config.configured, false);
    assert.equal(config.supabaseKey, "");
    const blocked = await fetch(origin + "/api/source?url=" + encodeURIComponent(origin + "/api/health"));
    assert.equal(blocked.status, 502);
    assert.equal((await blocked.json()).ok, false);
    assert.equal((await fetch(origin + "/.env")).status, 404);
  } finally {
    child.kill();
    await exited;
  }
});

test("container-only network policy blocks private, reserved and mapped addresses", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "192.168.0.169", "169.254.169.254", "100.64.1.1",
    "0.0.0.0", "224.0.0.1", "240.0.0.1", "198.18.0.1", "::1", "::ffff:127.0.0.1", "fc00::1",
    "fe80::1", "2001:db8::1", "2002:7f00:1::1", "64:ff9b::7f00:1"]) assert.equal(networkPolicy.isPublicAddress(address), false, address);
  for (const address of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"]) {
    assert.equal(networkPolicy.isPublicAddress(address), true, address);
  }
});

test("only the owner's configured local helpers may be reached on this machine", async () => {
  const connect = networkPolicy.createPublicConnector({ allowed: ["localhost:3001"],
    lookup(_hostname, _options, callback) { callback(null, [{ address: "127.0.0.1", family: 4 }]); },
    connectorFactory(options) { return (target, callback) => options.lookup
      ? options.lookup(target.hostname, { all: true }, callback) : callback(null, "direct"); } });
  const ask = (hostname, port) => new Promise((resolve, reject) => connect({ hostname, port, protocol: "http:" }, (error, result) => error ? reject(error) : resolve(result)));
  assert.equal(await ask("localhost", "3001"), "direct");
  await assert.rejects(ask("localhost", "4173"), { code: "ZENKAI_PRIVATE_ADDRESS" });
  await assert.rejects(ask("127.0.0.1", "3001"), { code: "ZENKAI_PRIVATE_ADDRESS" });
});

test("outbound sockets use exactly the validated DNS result and reject mixed public/private answers", async () => {
  let answers = [{ address: "1.1.1.1", family: 4 }];
  let lookups = 0;
  let connections = 0;
  const connect = networkPolicy.createPublicConnector({
    lookup(_hostname, options, callback) { lookups++; assert.equal(options.all, true); callback(null, answers); },
    connectorFactory(options) { return (target, callback) => {
      connections++;
      options.lookup(target.hostname, { all: true }, callback);
    }; }
  });
  const request = (hostname) => new Promise((resolve, reject) => connect({ hostname }, (error, result) => error ? reject(error) : resolve(result)));
  assert.deepEqual(await request("media.example"), answers);
  assert.equal(lookups, 1);
  await assert.rejects(request("127.0.0.1"), { code: "ZENKAI_PRIVATE_ADDRESS" });
  assert.equal(connections, 1);
  answers = [{ address: "1.1.1.1", family: 4 }, { address: "10.0.0.1", family: 4 }];
  await assert.rejects(request("redirect.example"), { code: "ZENKAI_PRIVATE_ADDRESS" });
  assert.equal(lookups, 2);
});

test("staging config and CLI restrict deployments and cannot change DNS or enable unbounded containers", () => {
  const config = JSON.parse(readFileSync(join(root, "wrangler.container-staging.json"), "utf8"));
  assert.equal(config.containers.length, 1);
  assert.equal(config.containers[0].max_instances, 1);
  assert.equal(config.containers[0].scheduling_policy, "default");
  assert.ok(config.compatibility_flags.includes("enable_request_signal"));
  assert.equal(config.routes, undefined);
  assert.equal(config.triggers, undefined);
  assert.equal(config.vars, undefined);
  const cli = readFileSync(join(root, "scripts/cloudflare-containers-cli.mjs"), "utf8");
  assert.match(cli, /"--dry-run"/);
  assert.match(cli, /validateStagingDeployment/);
  assert.doesNotMatch(cli, /"deploy-production"/);
  assert.equal(JSON.parse(readFileSync(join(root, "wrangler.staging.json"), "utf8")).vars.BACKEND_ORIGIN, "https://zenkaitv.com");
  const workflow = readFileSync(join(root, ".github/workflows/cloudflare-container-check.yml"), "utf8");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /push:\s+branches: \["cloudflare-validation\/\*\*", "codex\/network-service-worker-audit", "codex\/console-reliability-v1021", "codex\/episode-startup-v1022", "codex\/seek-startup-reliability-v1023", "codex\/artwork-stall-reliability-v1024", "codex\/security-performance-nov4", "codex\/provider-analytics-reliability", "codex\/animeneon-reliability-v1033", "codex\/playback-catalog-startup", "codex\/v1036-playback-validation"\]/);
  assert.doesNotMatch(workflow, /secrets\.|contents: write|schedule:|deploy:staging|branches: \[main\]/);
});

test("the approved review branches run CI without triggering hosted publishing", () => {
  const check = readFileSync(join(root, ".github/workflows/cloudflare-container-check.yml"), "utf8");
  const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /push:\s+branches: \[main, "codex\/network-service-worker-audit", "codex\/console-reliability-v1021", "codex\/episode-startup-v1022", "codex\/seek-startup-reliability-v1023", "codex\/artwork-stall-reliability-v1024", "codex\/security-performance-nov4", "codex\/provider-analytics-reliability", "codex\/animeneon-reliability-v1033", "codex\/playback-catalog-startup", "codex\/v1036-playback-validation"\]/);
  assert.match(ci, /npm exec --yes --package=eslint@8 -- eslint/);
  assert.doesNotMatch(ci, /npm i --no-save eslint/);
  assert.doesNotMatch(ci, /npm run adult:setup/);
  for (const step of ["test:releases", "test:cloudflare:production", "cloudflare:production:dry-run", "cloudflare:containers:integration"]) {
    assert.ok(check.includes(step));
  }
  assert.doesNotMatch(check, /secrets\.|contents: write|production:deploy|deploy:staging|CLOUDFLARE_APPROVE_/);
  const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
  assert.deepEqual(vercel.git.deploymentEnabled, {
    "codex/network-service-worker-audit": false,
    "codex/console-reliability-v1021": false,
    "codex/episode-startup-v1022": false,
    "codex/seek-startup-reliability-v1023": false,
    "codex/artwork-stall-reliability-v1024": false,
    "codex/security-performance-nov4": false,
    "codex/provider-analytics-reliability": false,
    "codex/animeneon-reliability-v1033": false,
    "codex/playback-catalog-startup": false,
    "codex/v1036-playback-validation": false
  });
  for (const name of ["cloudflare-production.yml", "cloudflare-container-staging.yml"]) {
    const workflow = readFileSync(join(root, ".github/workflows", name), "utf8");
    assert.doesNotMatch(workflow, /network-service-worker-audit|console-reliability-v1021|episode-startup-v1022|seek-startup-reliability-v1023|artwork-stall-reliability-v1024|security-performance-nov4|provider-analytics-reliability|animeneon-reliability-v1033|playback-catalog-startup|v1036-playback-validation|Verify Cloudflare container/);
  }
});

test("hosted deployment requires explicit approval and the exact repository and staging branch", () => {
  const config = JSON.parse(readFileSync(join(root, "wrangler.container-staging.json"), "utf8"));
  const approved = { CI: "true", GITHUB_REPOSITORY: "JSolanoDev/AnimeTV", GITHUB_REF: "refs/heads/" + STAGING_BRANCH,
    CLOUDFLARE_APPROVE_STAGING_DEPLOY: "1", CLOUDFLARE_API_TOKEN: "neutral-fixture" };
  validateStagingDeployment(config, approved);
  for (const key of Object.keys(approved)) {
    assert.throws(() => validateStagingDeployment(config, { ...approved, [key]: "" }), /requires/);
  }
  assert.throws(() => validateStagingDeployment(config, { ...approved, GITHUB_REF: "refs/heads/main" }), /requires/);
  for (const mutation of [{ name: "zenkaitv-production" }, { routes: ["zenkaitv.com/*"] }, { triggers: { crons: ["* * * * *"] } },
    { containers: [{ ...config.containers[0], max_instances: 2 }] }]) {
    assert.throws(() => validateStagingDeployment({ ...config, ...mutation }, approved), /Refusing/);
  }
  const workflow = readFileSync(join(root, ".github/workflows/cloudflare-container-staging.yml"), "utf8");
  assert.match(workflow, /branches: \["cloudflare-staging\/container-staging-2026-10-09"\]/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /secrets\.CLOUDFLARE_STAGING_API_TOKEN/);
  assert.doesNotMatch(workflow, /schedule:|contents: write|branches: \[main\]/);
});

test("hosted readiness waits only for the staging health URL and bounds propagation failures", async () => {
  let time = 0;
  let calls = 0;
  const options = { now: () => time, wait: async (ms) => { time += ms; }, report: () => {},
    request: async (url, init) => {
      assert.equal(url, "https://zenkaitv-container-staging.juankisantiago.workers.dev/api/health");
      assert.equal(init.redirect, "manual");
      assert.equal(init.cache, "no-store");
      return ++calls < 3 ? new Response(null, { status: 404 }) : health();
    } };
  assert.deepEqual(await waitForHostedStaging(options), { attempts: 3, readinessMs: 30000 });
  await assert.rejects(waitForHostedStaging({ ...options, request: async () => new Response(null, { status: 403 }) }), /HTTP 403/);
  await assert.rejects(waitForHostedStaging({ ...options, request: async () => Response.json({ ok: true }) }), /unexpected health/);
  calls = 0;
  time = 0;
  await assert.rejects(waitForHostedStaging({ ...options, timeoutMs: 30000, request: async () => {
    calls++;
    throw new TypeError("network unavailable");
  } }), /bounded propagation window/);
  assert.equal(calls, 2);
  time = 0;
  calls = 0;
  await assert.rejects(waitForHostedStaging({ ...options, request: async () => {
    calls++;
    return new Response(null, { status: 503 });
  } }), /bounded propagation window/);
  assert.equal(calls, 8);
});

test("Docker smoke harness uses a loopback-only, resource-limited container without credentials and always stops it", async () => {
  const commands = [];
  const run = async (args) => {
    commands.push(args);
    return { stdout: args[0] === "inspect" ? '[{"HostIp":"127.0.0.1","HostPort":"12345"}]' : "" };
  };
  const request = async (url) => {
    if (url.includes("/api/source")) return Response.json({ ok: false }, { status: 502 });
    if (url.endsWith("/.env")) return new Response(null, { status: 404 });
    if (url.endsWith("/api/config")) return Response.json({ configured: false, supabaseKey: "" });
    return Response.json({ app: "ZenkaiTV", api: "ready", cache: { persistentCacheDir: "temporary runtime cache" }, dailyRefresh: { status: "waiting" } });
  };
  await smokeContainer({ run, request });
  assert.equal(commands[0][commands[0].indexOf("--publish") + 1], "127.0.0.1::8080");
  assert.ok(commands[0].includes("--read-only"));
  assert.ok(!commands[0].some((arg) => /env-file|SUPABASE|TOKEN|--volume/.test(arg)));
  assert.equal(commands.at(-1)[0], "stop");
  commands.length = 0;
  await assert.rejects(smokeContainer({ run, request: () => Response.json({}), sleep: async () => {} }), /Container API/);
  assert.equal(commands.at(-1)[0], "stop");
});
