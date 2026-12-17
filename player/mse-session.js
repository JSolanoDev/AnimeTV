// Plays a progressive MP4 through Media Source Extensions, starting at a
// keyframe-aligned fragment for the requested position. Used only when a
// progressive source must start at a non-zero time (relay recovery, resume
// and provider failover), so Chrome never has a time-zero sample to present.
//
// Classic script. Requires window.ZenkaiMp4Remux. Exposes window.ZenkaiMseSession.
(function (root) {
  "use strict";

  const R = root.ZenkaiMp4Remux;
  const HEAD_BYTES = 1024 * 1024;           // same first read size as the relay
  const GROUP_BYTES = 4 * 1024 * 1024;      // same steady read size as the relay
  const FIRST_GROUP_BYTES = 1024 * 1024;    // small first read after a seek
  const AHEAD_SECONDS = 30;
  const BEHIND_SECONDS = 60;
  const MAX_PIECES_PER_GROUP = 16;
  const START_SECONDS = 4;                  // keep reads small until this much is buffered

  class SessionError extends Error {
    constructor(reason, fatal = true) { super(reason); this.name = "SessionError"; this.reason = reason; this.fatal = fatal; }
  }

  function supported() {
    return Boolean(R && root.MediaSource && typeof root.MediaSource.isTypeSupported === "function"
      && root.URL && typeof root.URL.createObjectURL === "function" && typeof root.fetch === "function");
  }

  // Strict range reader, mirroring the relay's own validation on the client.
  function reader(url, onBytes) {
    let total = null, etag = null;
    async function read(start, end, signal) {
      const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal, cache: "no-store", credentials: "same-origin" });
      const type = response.headers.get("content-type") || "";
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") || "");
      const length = response.headers.get("content-length");
      const tag = response.headers.get("etag");
      const bad = reason => { void response.body?.cancel().catch(() => {}); return new SessionError(reason, reason === "changed"); };
      if (response.status !== 206) throw bad("status-" + response.status);
      if (/html/i.test(type) || (type && !/^(?:(?:video|audio)\/|application\/(?:octet-stream|mp4)\b)/i.test(type))) throw bad("mime");
      if (!/^(identity)?$/i.test(response.headers.get("content-encoding") || "")) throw bad("encoding");
      // A server may clamp the end to EOF, never anything else.
      const last = range ? Math.min(end, +range[3] - 1) : -1;
      if (!range || +range[1] !== start || +range[2] !== last || last < start) throw bad("range");
      if (total !== null && +range[3] !== total) throw bad("changed");
      if (etag && tag && tag !== etag) throw bad("changed");
      if (length !== null && +length !== last - start + 1) throw bad("length");
      total = +range[3];
      etag ||= tag;
      const out = new Uint8Array(last - start + 1);
      const body = response.body.getReader();
      let at = 0;
      for (;;) {
        const { done, value } = await body.read();
        if (done) break;
        if (at + value.length > out.length) { void body.cancel().catch(() => {}); throw new SessionError("overflow", false); }
        out.set(value, at);
        at += value.length;
        onBytes(value.length);
      }
      if (at !== out.length) throw new SessionError("short", false);
      return out;
    }
    // One retry for transient failures; content changes and aborts are final.
    async function readRetry(start, end, signal) {
      try { return await read(start, end, signal); } catch (error) {
        if (signal.aborted || error?.fatal) throw error;
        await new Promise(done => setTimeout(done, 400));
        if (signal.aborted) throw error;
        return read(start, end, signal);
      }
    }
    return { read: readRetry, get total() { return total; } };
  }

  async function loadMovie(io, signal) {
    const head = await io.read(0, HEAD_BYTES - 1, signal);
    const total = io.total;
    let where = R.locateMoov(head, total);
    for (let hops = 0; where && where.next !== undefined; hops++) {
      if (hops > 8 || where.next >= total) return null;
      const at = where.next;
      where = R.locateMoov(await io.read(at, Math.min(total, at + 65536) - 1, signal), total, at);
    }
    if (!where || where.end - where.at > 32 * 1024 * 1024) return null;
    let moov;
    if (where.end <= head.length) moov = head.subarray(where.at, where.end);
    else if (where.at < head.length) {
      moov = new Uint8Array(where.end - where.at);
      moov.set(head.subarray(where.at));
      moov.set(await io.read(head.length, where.end - 1, signal), head.length - where.at);
    } else moov = await io.read(where.at, where.end - 1, signal);
    return R.parseMoov(moov);
  }

  // options: { video, url, target, onProgress(bytes), onFatal(reason), onUnsupported(reason) }
  function start(options) {
    if (!supported()) return null;
    const { video, url } = options;
    const controller = new AbortController();
    const media = new root.MediaSource();
    const objectUrl = root.URL.createObjectURL(media);
    const stats = { requests: 0, bytes: 0, appended: 0, evicted: 0, firstPiece: null };
    let destroyed = false, buffer = null, movie = null, pieces = null, cursor = 0, sequence = 1;
    let generation = 0, firstAfterSeek = true, wanted = 0, inflight = null, wake = null, initialised = false;
    const listeners = [];
    const on = (target, name, fn) => { target.addEventListener(name, fn); listeners.push(() => target.removeEventListener(name, fn)); };
    const io = reader(url, n => { stats.bytes += n; options.onProgress?.(n); });
    const originalRead = io.read;
    io.read = (a, b, signal) => { stats.requests++; return originalRead(a, b, signal); };

    const session = {
      video, url, stats,
      get active() { return !destroyed; },
      get initialised() { return initialised; },
      destroy, restart
    };

    const nudge = () => { const w = wake; wake = null; w?.(); };
    const sleep = ms => new Promise(done => { const t = setTimeout(() => { wake = null; done(); }, ms); wake = () => { clearTimeout(t); done(); }; });

    function fatal(reason) {
      if (destroyed) return;
      // The provider failed: stop consuming at the reported position, as a
      // starved native element would, so the next source resumes exactly here.
      try {
        if (buffer && media.readyState === "open") {
          if (buffer.updating) buffer.abort();
          const from = video.currentTime + 0.1;
          if (video.buffered.length && video.buffered.end(video.buffered.length - 1) > from) buffer.remove(from, Infinity);
        }
      } catch {}
      destroy();
      options.onFatal?.(reason);
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      controller.abort();
      nudge();
      listeners.splice(0).forEach(off => off());
      try { root.URL.revokeObjectURL(objectUrl); } catch {}
      if (root.__zenkaiMse === session) root.__zenkaiMse = null;
    }

    // Re-plan from the current position (used instead of video.load()).
    function restart() {
      if (destroyed || !pieces) return;
      retarget(video.currentTime, true);
    }

    function rangeAt(time) {
      const b = video.buffered;
      for (let i = 0; i < b.length; i++) if (b.start(i) <= time + 0.1 && time < b.end(i) - 0.1) return { start: b.start(i), end: b.end(i) };
      return null;
    }

    function retarget(time, force = false) {
      if (!pieces) return;
      const range = force ? null : rangeAt(time);
      let next;
      if (range) {
        // Inside data already appended. Continue from the frontier when this
        // range is the one being extended, otherwise from that range's last
        // keyframe so decoding stays continuous after the gap.
        const frontier = cursor < pieces.length ? pieces[cursor].time : Infinity;
        if (Math.abs(range.end - frontier) < 1 || cursor >= pieces.length && range.end >= movie.duration - 0.5) return;
        next = R.pieceFor(pieces, Math.max(0, range.end - 0.05));
      } else next = R.pieceFor(pieces, time);
      if (next === cursor) { nudge(); return; }
      inflight?.abort.abort();
      cursor = next;
      wanted = time;
      generation++;
      firstAfterSeek = true;
      nudge();
    }

    async function append(bytes) {
      for (let attempt = 0; ; attempt++) {
        if (destroyed) return;
        try {
          await new Promise((done, reject) => {
            const ok = () => { clear(); done(); };
            const err = () => { clear(); reject(new SessionError("append")); };
            const clear = () => { buffer.removeEventListener("updateend", ok); buffer.removeEventListener("error", err); };
            buffer.addEventListener("updateend", ok);
            buffer.addEventListener("error", err);
            // QuotaExceededError is thrown synchronously: detach before rethrowing.
            try { buffer.appendBuffer(bytes); } catch (error) { clear(); throw error; }
          });
          return;
        } catch (error) {
          if (error?.name !== "QuotaExceededError" || attempt > 3) throw error instanceof SessionError ? error : new SessionError("append");
          // Free what has already been played, then try again.
          const keep = Math.max(0, video.currentTime - (attempt ? 5 : 20));
          if (video.buffered.length && video.buffered.start(0) < keep) await remove(0, keep);
          else await sleep(1000);
        }
      }
    }

    function remove(from, to) {
      return new Promise(done => {
        if (destroyed || to <= from) return done();
        const end = () => { buffer.removeEventListener("updateend", end); stats.evicted++; done(); };
        buffer.addEventListener("updateend", end);
        try { buffer.remove(from, to); } catch { buffer.removeEventListener("updateend", end); done(); }
      });
    }

    function aheadOf(time) {
      const range = rangeAt(time);
      return range ? range.end - time : 0;
    }

    async function pump() {
      while (!destroyed) {
        if (cursor >= pieces.length) {
          if (media.readyState === "open" && !buffer.updating) { try { media.endOfStream(); } catch {} }
          await sleep(1000);
          continue;
        }
        if (!video.seeking && aheadOf(video.currentTime) > AHEAD_SECONDS) { await sleep(1000); continue; }
        // Group pieces into one read, bounded by bytes so request counts match
        // the native relay chunking. The first read after a seek stays small.
        // Until a few seconds are buffered reads stay small, and the first read
        // after a seek always reaches the piece holding the requested time, so the
        // target frame never waits behind a full-size read.
        const limit = firstAfterSeek || aheadOf(video.currentTime) < START_SECONDS ? FIRST_GROUP_BYTES : GROUP_BYTES;
        let to = cursor + 1, ranges = R.spans(movie, pieces, cursor, to);
        while (to < pieces.length && to - cursor < MAX_PIECES_PER_GROUP) {
          const wider = R.spans(movie, pieces, cursor, to + 1);
          const required = firstAfterSeek && pieces[to].pts <= wanted + 0.001;
          if (!required && wider.reduce((n, [s, e]) => n + e - s, 0) > limit) break;
          ranges = wider; to++;
        }
        const mine = generation, from = cursor;
        const group = new AbortController();
        const stop = () => group.abort();
        controller.signal.addEventListener("abort", stop, { once: true });
        inflight = { from, generation: mine, abort: group };
        let data;
        try {
          data = [];
          for (const [s, e] of ranges) data.push({ s, e, bytes: await io.read(s, e - 1, group.signal) });
        } catch (error) {
          inflight = null;
          controller.signal.removeEventListener("abort", stop);
          if (destroyed) return;
          if (mine !== generation) continue; // a seek cancelled this read
          throw error instanceof SessionError ? error : new SessionError("network");
        }
        inflight = null;
        controller.signal.removeEventListener("abort", stop);
        if (destroyed) return;
        if (mine !== generation) continue; // superseded by a seek while reading
        if (stats.firstPiece === null) stats.firstPiece = pieces[from].pts;
        const read = (offset, size) => {
          const span = data.find(x => offset >= x.s && offset + size <= x.e);
          if (!span) throw new SessionError("plan");
          return span.bytes.subarray(offset - span.s, offset - span.s + size);
        };
        for (let k = from; k < to; k++) {
          if (destroyed || mine !== generation) break;
          if (video.buffered.length && video.buffered.start(0) < video.currentTime - BEHIND_SECONDS - 30) {
            await remove(0, video.currentTime - BEHIND_SECONDS);
          }
          await append(R.buildFragment(movie, pieces[k], sequence++, read));
          stats.appended++;
          if (mine === generation) cursor = k + 1;
        }
        if (mine === generation) firstAfterSeek = false;
      }
    }

    async function run() {
      const opened = new Promise(done => media.addEventListener("sourceopen", done, { once: true }));
      let parsed;
      try {
        parsed = await loadMovie(io, controller.signal);
      } catch (error) {
        if (destroyed) return;
        // Anything before the init segment (unexpected layout, a playlist, an
        // error page, a slow host) falls back to the unchanged native load.
        return unsupported(error?.name === "RemuxError" ? error.message : "head " + (error?.reason || error?.name || "error"));
      }
      if (destroyed) return;
      if (!parsed) return unsupported("layout");
      if (!root.MediaSource.isTypeSupported(parsed.mime)) return unsupported("codec " + parsed.mime);
      await opened;
      if (destroyed) return;
      movie = parsed;
      pieces = R.plan(movie);
      try {
        buffer = media.addSourceBuffer(movie.mime);
        buffer.mode = "segments";
        await append(R.buildInit(movie));
        if (Number.isFinite(movie.duration) && movie.duration > 0 && !buffer.updating) media.duration = movie.duration;
      } catch (error) {
        if (destroyed) return;
        return unsupported("init " + (error?.message || ""));
      }
      initialised = true;
      try { root.URL.revokeObjectURL(objectUrl); } catch {}
      // The element reports the requested default start position before metadata.
      wanted = video.currentTime > 0 ? video.currentTime : Math.max(0, options.target || 0);
      cursor = R.pieceFor(pieces, wanted);
      on(video, "seeking", () => retarget(video.currentTime));
      on(video, "timeupdate", nudge);
      on(video, "playing", nudge);
      try { await pump(); } catch (error) {
        if (!destroyed) fatal(error?.reason || "append");
      }
    }

    function unsupported(reason) {
      if (destroyed) return;
      // Only before any media is appended: the caller swaps to the native URL.
      destroy();
      options.onUnsupported?.(reason);
    }

    root.__zenkaiMse = session;
    video.src = objectUrl;
    void run();
    return session;
  }

  root.ZenkaiMseSession = { start, supported };
})(window);
