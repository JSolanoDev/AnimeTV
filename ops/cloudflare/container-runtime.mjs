export const CONTAINER_PORT = 8080;
export const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000;
export const INTERNAL_ORIGIN = "https://container-backend.invalid";
const ENV_KEYS = ["TMDB_API_KEY", "TMDB_V3_API_KEY", "TMDB_READ_ACCESS_TOKEN", "TMDB_API_READ_ACCESS_TOKEN", "TMDB_V4_TOKEN",
  "SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEY",
  "ANIME1V_API", "ANIME1V_API_KEY", "TIOANIME_API", "CONSUMET_API", "CONSUMET_PROVIDER",
  "RAPIDAPI_ANIME_KEY", "RAPIDAPI_ANIME_HOST", "RAPIDAPI_ANIME_BASE", "X_RAPIDAPI_KEY", "X_RAPIDAPI_HOST"];

export function containerEnvironment(env) {
  const values = { NODE_ENV: "production", PORT: String(CONTAINER_PORT), HOST: "0.0.0.0",
    ZENKAI_HOSTED_RUNTIME: "1", ANIME1V_AUTO_START: "false",
    CORS_ORIGINS: "https://zenkaitv-container-staging.juankisantiago.workers.dev" };
  for (const key of ENV_KEYS) {
    if (typeof env[key] === "string" && env[key].trim()) {
      if (env[key].includes("\0")) throw new Error("Invalid container configuration");
      values[key] = env[key];
    }
  }
  for (const key of ["SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEY"]) {
    if (!values[key]) continue;
    const value = values[key];
    let publicKey = value.startsWith("sb_publishable_");
    if (!publicKey && value.split(".").length === 3) {
      try {
        const payload = value.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        publicKey = JSON.parse(atob(payload)).role === "anon";
      } catch { /* Reject an unrecognized key rather than exposing it via /api/config. */ }
    }
    if (!publicKey) throw new Error("Only public Supabase keys may reach the browser configuration");
  }
  return values;
}

function waitForCaller(promise, signal) {
  if (signal.aborted) return Promise.reject(new DOMException("Request cancelled", "AbortError"));
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(new DOMException("Request cancelled", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

// The container and the Worker use different outbound connections. On a
// connection failure only, ask the same TMDB origin for a public detail
// record. Build the request from numeric IDs, never from a forwarded URL.
async function recoverTmdbDetail(env, path, read, pause) {
  const token = env.TMDB_READ_ACCESS_TOKEN || env.TMDB_API_READ_ACCESS_TOKEN || env.TMDB_V4_TOKEN;
  const key = env.TMDB_API_KEY || env.TMDB_V3_API_KEY;
  if (!token && !key) return null;
  const target = new URL("https://api.themoviedb.org/3" + path);
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  else target.searchParams.set("api_key", key);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const result = await read(target.href, { headers, signal: controller.signal, redirect: "error" });
    if (!result.ok) {
      if (result.status === 429) {
        const retry = result.headers.get("retry-after");
        const ms = Number(retry) * 1000 || Date.parse(retry) - Date.now();
        pause(Number.isFinite(ms) && ms > 0 ? ms : 30000);
      }
      await result.body?.cancel();
      return null;
    }
    const data = await result.json();
    const [, id, season] = target.pathname.match(/^\/3\/tv\/(\d+)(?:\/season\/(\d+))?$/);
    // Match the public fields of the Node handlers. Do not relay the raw
    // upstream response or any of its headers.
    if (season !== undefined) {
      if (data.season_number !== Number(season) || !Array.isArray(data.episodes) || !data.episodes.length) return null;
      const { season_number, name, poster_path, air_date } = data;
      const episodes = data.episodes.map(({ episode_number, name, overview, still_path, air_date }) =>
        ({ episode_number, name, overview, still_path, air_date }));
      return { season: { season_number, name, poster_path, air_date, episodes } };
    }
    if (data.id !== Number(id) || !Array.isArray(data.seasons)) return null;
    const { name, original_name, overview = "", first_air_date, poster_path, backdrop_path,
      number_of_seasons, number_of_episodes, genres = [] } = data;
    const seasons = data.seasons.map(({ season_number, name, poster_path, air_date, episode_count }) =>
      ({ season_number, name, poster_path, air_date, episode_count }));
    return { show: { id: data.id, name, original_name, overview, first_air_date, poster_path,
      backdrop_path, number_of_seasons, number_of_episodes, genres, seasons } };
  } finally {
    clearTimeout(timer);
  }
}

export class ContainerBackend {
  constructor(container, env, { readinessTimeoutMs = 20000, probeDelayMs = 200, metadataFetch = fetch } = {}) {
    this.container = container;
    this.env = env;
    this.metadataFetch = metadataFetch;
    this.tmdbPending = new Map();
    this.tmdbRetryAt = 0;
    this.readinessTimeoutMs = readinessTimeoutMs;
    this.probeDelayMs = probeDelayMs;
    this.ready = false;
    this.idleConfigured = false;
    this.startup = null;
  }

  async recoverMetadata(url, request, upstream) {
    const id = url.searchParams.get("id");
    const season = url.searchParams.get("season");
    const isSeason = url.pathname === "/api/tmdb/season";
    if (request.method !== "GET" || request.signal.aborted || (!isSeason && url.pathname !== "/api/tmdb/tv")
      || !/^[1-9]\d{0,9}$/.test(id) || (isSeason && !/^\d{1,5}$/.test(season))) return upstream;
    const lang = !isSeason && url.searchParams.get("lang") === "es" ? "es-ES" : "en-US";
    const path = "/tv/" + id + (isSeason ? "/season/" + season : "") + "?language=" + lang;
    let pending = this.tmdbPending.get(path);
    if (!pending) {
      if (this.tmdbPending.size >= 8 || this.tmdbRetryAt > Date.now()) return upstream;
      pending = recoverTmdbDetail(this.env, path, this.metadataFetch, ms => {
        this.tmdbRetryAt = Math.max(this.tmdbRetryAt, Date.now() + ms);
      })
        .catch(() => null).finally(() => this.tmdbPending.delete(path));
      this.tmdbPending.set(path, pending);
    }
    const payload = await waitForCaller(pending, request.signal);
    if (!payload) return upstream;
    void upstream.body?.cancel().catch(() => {});
    return Response.json({ ok: true, configured: true, ...payload }, { headers: {
      "Cache-Control": "public, max-age=300, s-maxage=300", "Vary": "Accept-Encoding",
      "X-Zenkai-Metadata": "recovered"
    } });
  }

  ensureReady() {
    if (this.ready && this.container?.running) return Promise.resolve();
    if (this.startup) return this.startup;
    this.ready = false;
    const trace = { id: crypto.randomUUID(), runningBefore: Boolean(this.container?.running),
      launch: "already-running", phase: "initializing", probes: 0, status: null };
    this.trace = trace;
    this.startup = this.startAndProbe(trace).then(() => { this.ready = true; })
      .finally(() => { this.startup = null; });
    return this.startup;
  }

  async startAndProbe(trace) {
    if (!this.container) { trace.phase = "binding-unavailable"; throw new Error("Container unavailable"); }
    const startedAt = Date.now();
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), this.readinessTimeoutMs);
    try {
      if (!this.container.running) {
        this.idleConfigured = false;
        trace.phase = "configuration";
        const options = { enableInternet: true, env: containerEnvironment(this.env) };
        trace.phase = "launch";
        trace.launch = "attempted";
        try { this.container.start(options); trace.launch = "accepted"; }
        catch (error) {
          // A lifecycle transition may start the instance after the running check.
          if (error.name !== "Error" || !this.container.running) { trace.launch = "rejected"; throw error; }
          trace.launch = "concurrent-start";
        }
      }
      // Reattached instances share the startup deadline. Retry an interrupted
      // idle configuration on the next check, even if the process is running.
      if (!this.idleConfigured) {
        trace.phase = "setting-idle-timeout";
        await waitForCaller(this.container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS), controller.signal);
        this.idleConfigured = true;
      }
      trace.phase = "opening-port";
      const port = this.container.getTcpPort(CONTAINER_PORT);
      while (!controller.signal.aborted) {
        if (!this.container.running) { trace.phase = "stopped-during-start"; throw new Error("Container stopped during startup"); }
        trace.phase = "probing";
        trace.probes++;
        try {
          const response = await waitForCaller(port.fetch("http://container/api/health", {
            signal: controller.signal, headers: { "X-Zenkai-Startup-Id": trace.id }
          }), controller.signal);
          trace.status = response.status;
          trace.backendAcknowledged = response.headers.get("x-zenkai-startup-id") === trace.id;
          if (response.ok) {
            const health = await waitForCaller(response.json(), controller.signal);
            if (health.ok === true && health.app === "ZenkaiTV" && health.api === "ready") { trace.phase = "ready"; return; }
          } else await response.body?.cancel();
        } catch { /* Probe the local listening port only, never replay a provider request. */ }
        if (!controller.signal.aborted) await new Promise((resolve) => setTimeout(resolve, this.probeDelayMs));
      }
      throw new Error("Container startup timed out");
    } catch (error) {
      if (controller.signal.aborted) throw new DOMException("Container startup timed out", "TimeoutError");
      throw error;
    } finally {
      clearTimeout(deadline);
      trace.elapsedMs = Date.now() - startedAt;
      trace.runningAfter = Boolean(this.container.running);
      trace.timedOut = controller.signal.aborted;
    }
  }

  async fetch(request) {
    request.signal.throwIfAborted();
    const url = new URL(request.url);
    if (url.pathname !== "/api" && !url.pathname.startsWith("/api/")) {
      return new Response(null, { status: 404 });
    }
    const readiness = this.ensureReady();
    const trace = this.startup ? this.trace : null;
    const isHealth = url.pathname === "/api/health";
    const diagnosticHeaders = () => isHealth && trace ? { "X-Zenkai-Startup": JSON.stringify(trace) } : {};
    try { await waitForCaller(readiness, request.signal); }
    catch (error) {
      if (error.name === "AbortError") throw error;
      // A running instance that used its full readiness window can accept
      // another shared port check. Keep the longer backoff for launch failures.
      const retryAfter = error.name === "TimeoutError" && this.container?.running ? "1" : "10";
      return Response.json({ ok: false, error: "Backend startup temporarily unavailable" },
        { status: 503, headers: { ...diagnosticHeaders(), "Cache-Control": "no-store", "Retry-After": retryAfter, "X-Zenkai-Backend-State": "starting" } });
    }
    request.signal.throwIfAborted();
    url.protocol = "http:";
    url.host = "container";
    // A failed playback request is never replayed here; the existing player owns fallback selection.
    try {
      const upstream = await this.container.getTcpPort(CONTAINER_PORT).fetch(new Request(url.href, request));
      if (upstream.status === 502 && upstream.headers.get("x-zenkai-tmdb") === "disconnected") {
        return this.recoverMetadata(url, request, upstream);
      }
      if (!isHealth) return upstream;
      if (!upstream.ok) this.ready = false;
      if (upstream.status === 503) {
        await upstream.body?.cancel();
        return this.healthInterrupted("application-unready", upstream.status);
      }
      const response = new Response(upstream.body, upstream);
      for (const [name, value] of Object.entries(diagnosticHeaders())) response.headers.set(name, value);
      return response;
    }
    catch (error) {
      this.ready = false;
      if (isHealth && !request.signal.aborted) return this.healthInterrupted("port-unreachable", null);
      throw error;
    }
  }

  healthInterrupted(phase, status) {
    return Response.json({ ok: false, error: "Backend temporarily unavailable" }, { status: 503, headers: {
      "Cache-Control": "no-store", "Retry-After": "1", "X-Zenkai-Backend-State": "starting",
      "X-Zenkai-Startup": JSON.stringify({ phase, status, runningAfter: Boolean(this.container?.running) })
    } });
  }
}
