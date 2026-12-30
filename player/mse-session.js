// Plays a progressive MP4 through Media Source Extensions, starting at a
// keyframe-aligned fragment for the requested position. Used for MEGA shares at any position, or when a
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
  const KEEP_SECONDS = 120;                  // total buffered media kept across all ranges
  const CACHE_BYTES = 8 * 1024 * 1024;      // built fragments kept for seeks back
  const SPAN_BYTES = 16 * 1024 * 1024;      // validated received bytes, partial reads included (like the native media cache)
  const MAX_PIECES_PER_GROUP = 16;
  const MAX_OPENING_PIECES = 24;            // finer fragments for the first ten seconds
  const COLD_OPENING_BYTES = 10.5 * HEAD_BYTES;
  const COLD_HEADER_BYTES = HEAD_BYTES / 4;
  const START_SECONDS = 10;                 // keep reads small until this much is buffered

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
    async function read(start, end, signal, sink) {
      const open = end == null;
      const response = await fetch(url, { headers: { Range: `bytes=${start}-${open ? "" : end}` }, signal, cache: "no-store", credentials: "same-origin" });
      const type = response.headers.get("content-type") || "";
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") || "");
      const length = response.headers.get("content-length");
      const tag = response.headers.get("etag");
      const bad = reason => { void response.body?.cancel().catch(() => {}); return new SessionError(reason, reason === "changed"); };
      if (response.status !== 206) throw bad("status-" + response.status);
      if (/html/i.test(type) || (type && !/^(?:(?:video|audio)\/|application\/(?:octet-stream|mp4)\b)/i.test(type))) throw bad("mime");
      if (!/^(identity)?$/i.test(response.headers.get("content-encoding") || "")) throw bad("encoding");
      // A server may clamp the end to EOF, never anything else. An open-ended
      // read takes the relay's own bound when it is at most two head reads;
      // from anything longer only the head is read and the rest cancelled, as
      // native Chrome does.
      const last = !range ? -1 : open ? +range[2] : Math.min(end, +range[3] - 1);
      if (!range || +range[1] !== start || +range[2] !== last || last < start || last >= +range[3]) throw bad("range");
      if (total !== null && +range[3] !== total) throw bad("changed");
      if (etag && tag && tag !== etag) throw bad("changed");
      if (length !== null && +length !== last - start + 1) throw bad("length");
      total = +range[3];
      etag ||= tag;
      const size = last - start + 1;
      const out = new Uint8Array(open && size > 2 * HEAD_BYTES ? HEAD_BYTES : size);
      const body = response.body.getReader();
      let at = 0;
      if (sink) { sink.s = start; sink.out = out; sink.at = 0; }
      for (;;) {
        const { done, value } = await body.read();
        if (done) break;
        const room = out.length - at;
        if (value.length > room && out.length === size) { void body.cancel().catch(() => {}); throw new SessionError("overflow", false); }
        const take = Math.min(room, value.length);
        out.set(value.subarray(0, take), at);
        at += take;
        if (sink) sink.at = at;
        onBytes(value.length);
        if (at === out.length && out.length < size) { void body.cancel().catch(() => {}); break; }
      }
      if (at !== out.length) throw new SessionError("short", false);
      return out;
    }
    // One retry for transient failures; content changes and aborts are final.
    // A cut-off body resumes after the bytes already received, as the relay
    // does for open-ended reads: the suffix is checked against the same
    // total and ETag, and received bytes are never fetched twice.
    async function readRetry(start, end, signal, sink) {
      const part = sink || {};
      try { return await read(start, end, signal, part); } catch (error) {
        if (signal.aborted || error?.fatal) throw error;
        await new Promise(done => setTimeout(done, 400));
        if (signal.aborted) throw error;
        const have = error?.reason !== "overflow" && part.out && part.s === start ? part.at : 0;
        if (!have) return read(start, end, signal, sink);
        const prefix = part.out.subarray(0, have), rest = {};
        try {
          const tail = await read(start + have, end ?? start + part.out.length - 1, signal, rest);
          const out = new Uint8Array(have + tail.length);
          out.set(prefix); out.set(tail, have);
          return out;
        } catch (failure) {
          if (rest.out && rest.at > 0) {
            const merged = new Uint8Array(have + rest.out.length);
            merged.set(prefix); merged.set(rest.out.subarray(0, rest.at), have);
            part.s = start; part.out = merged; part.at = have + rest.at;
          }
          throw failure;
        }
      }
    }
    return { read: readRetry, get total() { return total; } };
  }

  // Share a single bounded transfer for the opening. Let the
  // index parser and remuxer consume each requested prefix as it arrives.
  function openingWindow(transfer, size, signal) {
    const bytes = new Uint8Array(size);
    let available = 0, failure = null;
    const readers = new Set();
    const notify = () => { for (const update of readers) update(); };
    let started = Date.now();
    transfer(0, size - 1, signal, {
      target: bytes,
      progress(n) {
        // Don't charge the entire connection setup to the sustained rate.
        // Keep part of the first chunk's time and bound the correction.
        if (!available) started += Math.min(1200, (Date.now() - started) * 0.55);
        available = n;
        notify();
      }
    }).then(() => {
      if (available !== size) failure = new SessionError("short");
      notify();
    }, error => { failure = error; notify(); });
    function copy(start, out, cancel, report) {
      let copied = 0;
      return new Promise((resolve, reject) => {
        function update() {
          const n = Math.min(out.length, available - start);
          if (!cancel.aborted && n > copied) {
            out.set(bytes.subarray(start + copied, start + n), copied);
            copied = n;
            report?.(n, started, available);
          }
          if (copied < out.length && !failure && !cancel.aborted) return;
          readers.delete(update);
          cancel.removeEventListener("abort", update);
          if (cancel.aborted) reject(new SessionError("aborted"));
          else if (copied < out.length) reject(failure);
          else resolve(out);
        }
        readers.add(update);
        cancel.addEventListener("abort", update, { once: true });
        update();
      });
    }
    return { copy, size, get failed() { return Boolean(failure); } };
  }

  // Use the public share directly in the browser. The file handle and link
  // stay in this frame, outside player URLs, telemetry and the media relay.
  function megaReader(link, onBytes, primeBytes = 0) {
    let pending, total, file;
    async function open() {
      if (!/^https:\/\/mega\.nz\/embed\/[A-Za-z0-9_-]{8}#[A-Za-z0-9_-]{43}$/.test(link)) {
        throw new SessionError("invalid-link");
      }
      if (!root.mega?.File) {
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "https://cdn.jsdelivr.net/npm/megajs@1.3.10/dist/main.browser-umd.js";
          script.crossOrigin = "anonymous";
          script.integrity = "sha384-llDu8qfyuqbEdb9RM8PJjPuwpreOeGxBt4X8PlVVI+9lAUXJiMdH7mhTQUHWqU4v";
          script.referrerPolicy = "no-referrer";
          script.onload = resolve;
          script.onerror = () => reject(new SessionError("share-library"));
          document.head.appendChild(script);
        });
      }
      file = root.mega.File.fromURL(link.replace("/embed/", "/file/"));
      await file.loadAttributes();
      if (file.directory || !Number.isSafeInteger(file.size) || file.size <= 0) throw new SessionError("invalid-file");
      total = file.size;
    }
    async function transfer(start, end, signal, sink) {
      if (signal.aborted) throw new SessionError("aborted");
      end = Math.min(end, total - 1);
      const size = end - start + 1;
      if (start < 0 || size < 1 || size > 32 * 1024 * 1024) throw new SessionError("range");
      return new Promise((resolve, reject) => {
        // Stream into the assembled range so a large opening need not be copied.
        const bytes = sink?.target || new Uint8Array(size);
        let offset = 0, done = false;
        const coldHead = !start && size === COLD_OPENING_BYTES;
        const continuation = start === COLD_OPENING_BYTES && sink?.continuation;
        const stream = file.download({
          // The single-connection browser reader leaves an unhandled rejection
          // when a seek cancels an in-flight read. Chunk mode handles errors.
          start, end, forceHttps: true, maxConnections: size > 8 * HEAD_BYTES ? 6 : 4,
          // Smaller chunks at both ends of the opening handoff limit the
          // wait for a single slow request. Keep regular and seek reads large.
          ...(coldHead || continuation ? {
            initialChunkSize: coldHead ? COLD_HEADER_BYTES : HEAD_BYTES,
            chunkSizeIncrement: HEAD_BYTES / 2,
            maxChunkSize: 1.25 * HEAD_BYTES
          } : { initialChunkSize: 2 * HEAD_BYTES }),
          handleRetries: (_attempt, error, finish) => finish(error)
        });
        const finish = reason => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          if (reason) {
            reject(new SessionError(reason));
            stream.destroy();
          } else resolve(bytes);
        };
        const abort = () => finish("aborted");
        // Abort an idle transfer. A large group can take longer on a slow
        // connection even as the player consumes its complete fragments.
        let timer;
        const arm = () => {
          clearTimeout(timer);
          timer = setTimeout(() => finish("share-timeout"), 24000);
        };
        arm();
        signal.addEventListener("abort", abort, { once: true });
        stream.on("error", () => finish("share-unavailable"));
        stream.on("data", chunk => {
          if (done) return;
          if (offset + chunk.length > size) return finish("overflow");
          arm();
          bytes.set(chunk, offset);
          offset += chunk.length;
          onBytes(chunk.length);
          sink?.progress?.(offset);
        });
        stream.on("end", () => finish(offset === size ? "" : "short"));
      });
    }
    let opening;
    async function read(start, end, signal, sink) {
      await (pending ||= open());
      if (signal.aborted) throw new SessionError("aborted");
      if (primeBytes && !start && file.size >= 32 * HEAD_BYTES) {
        opening = openingWindow(transfer, primeBytes, signal);
        primeBytes = 0;
      }
      if (opening?.failed) opening = null;
      if (!opening || start >= opening.size) return transfer(start, end, signal, sink);
      const size = Math.min(end + 1, file.size) - start;
      if (start < 0 || size < 1 || size > 32 * HEAD_BYTES) throw new SessionError("range");
      const out = sink?.target || new Uint8Array(size);
      const cut = Math.min(opening.size - start, size);
      const lead = opening;
      let prefix = 0, tail = 0;
      const head = lead.copy(start, out.subarray(0, cut), signal, (n, started, available) => {
        prefix = n;
        sink?.progress?.(n === cut ? n + tail : n, started, available);
      });
      if (cut === size) return head;
      // A second request may finish out of order. Never report disjoint
      // bytes to the parser, even if the second half arrives first.
      const rest = transfer(start + cut, end, signal, {
        target: out.subarray(cut), continuation: true,
        progress(n) {
          tail = n;
          if (prefix === cut) sink?.progress?.(cut + n);
        }
      });
      await Promise.all([head, rest]);
      if (opening === lead) opening = null;
      return out;
    }
    return {
      read, get total() { return total; },
      observe(fn) { onBytes = fn; },
      release() { opening = null; }
    };
  }

  // Opt-in, one episode in RAM only. The player takes ownership of the
  // same reader and can consume it before the opening has finished loading.
  function prepareMega(link) {
    const controller = new AbortController();
    const io = megaReader(link, () => {}, 28 * HEAD_BYTES);
    let taken = false;
    const cancel = () => { controller.abort(); io.release(); };
    io.read(0, 65535, controller.signal).catch(cancel);
    return {
      cancel,
      take(requested, signal, onBytes) {
        if (taken || requested !== link || controller.signal.aborted || signal.aborted) return null;
        taken = true;
        signal.addEventListener("abort", cancel, { once: true });
        io.observe(onBytes);
        return io;
      }
    };
  }

  // Start once the bytes still in flight should arrive before each piece
  // is needed. Allow for variation in throughput and chunk delivery jitter.
  function openingReady(plan, available, transferred, elapsedMs) {
    if (!transferred || available < plan[0].end) return false;
    const rate = transferred * 1000 / Math.max(1, elapsedMs);
    return plan.every(({ end, time }) => end <= available
      || (end - available) * 1.25 / rate + 0.42 < time);
  }

  // A short, independently decodable group around +10 can be loaded in
  // parallel with the opening. Only split at keyframes with adjacent bytes.
  function firstSkipGroup(movie, pieces) {
    const from = pieces.findIndex(p => p.sync && p.pts >= 8 && p.pts <= 10.1);
    if (from <= 0) return null;
    const to = pieces.findIndex((p, i) => i > from && p.sync && p.pts >= 14);
    if (to < 0 || to > MAX_OPENING_PIECES || pieces[to].pts > 22) return null;
    const spans = R.spans(movie, pieces, from, to);
    if (spans.length !== 1) return null;
    const [start, end] = spans[0];
    if (start < 1536 * 1024 || end - start > HEAD_BYTES) return null;
    const before = R.spans(movie, pieces, 0, from);
    if (before.length !== 1 || before[0][1] !== start || end - before[0][0] > 30 * HEAD_BYTES) return null;
    return { from, to, start, end };
  }

  async function loadMovie(io, signal) {
    const head = await io.head(signal);
    const total = io.total;
    let where = R.locateMoov(head, total);
    for (let hops = 0; where && where.next !== undefined; hops++) {
      if (hops > 8 || where.next >= total) return null;
      const at = where.next;
      where = R.locateMoov(await io.read(at, Math.min(total, at + (io.metadataBytes || 65536)) - 1, signal), total, at);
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
    const stats = { requests: 0, bytes: 0, appended: 0, evicted: 0, cached: 0, firstPiece: null };
    let destroyed = false, buffer = null, movie = null, pieces = null, cursor = 0, sequence = 1;
    let generation = 0, firstAfterSeek = true, wanted = 0, inflight = null, wake = null, initialised = false;
    let jump = null;
    const listeners = [];
    // LRU of built fragments by piece index, so a keyframe restart inside a
    // range fetched earlier does not read those bytes again.
    const cache = new Map();
    let cacheSize = 0;
    const remember = (k, bytes) => {
      if (cache.has(k)) return;
      cache.set(k, bytes); cacheSize += bytes.byteLength;
      while (cacheSize > CACHE_BYTES) { const [key, v] = cache.entries().next().value; cache.delete(key); cacheSize -= v.byteLength; }
    };
    const recall = k => { const v = cache.get(k); if (v) { cache.delete(k); cache.set(k, v); } return v; };
    // A piece already built, or whose bytes all sit in received spans, is
    // appended at once instead of waiting behind a network read.
    const readSpans = (offset, size) => {
      for (const x of spans) if (offset >= x.s && offset + size <= x.e) return x.bytes.subarray(offset - x.s, offset - x.s + size);
      throw new SessionError("plan");
    };
    const fromMemory = k => {
      const kept = recall(k);
      if (kept) return kept;
      try { const built = R.buildFragment(movie, pieces[k], sequence++, readSpans); remember(k, built); return built; } catch { return null; }
    };
    const on = (target, name, fn) => { target.addEventListener(name, fn); listeners.push(() => target.removeEventListener(name, fn)); };
    const onBytes = n => { stats.bytes += n; options.onProgress?.(n); };
    const prepared = options.megaLink && root.frameElement?._zenkaiMegaStart;
    if (prepared) {
      delete root.frameElement._zenkaiMegaStart;
      if (options.target) prepared.cancel();
    }
    const io = options.megaLink
      ? prepared?.take?.(options.megaLink, controller.signal, onBytes)
        || megaReader(options.megaLink, onBytes, !options.target ? COLD_OPENING_BYTES : 0)
      : reader(url, onBytes);
    // The relay bounds an open-ended first read and continues it once, on the
    // server, if the upstream connection breaks: the same request native sends.
    const relay = (() => { try { return new root.URL(url, root.location.href).pathname === "/api/source"; } catch { return false; } })();
    if (options.megaLink) io.metadataBytes = 1536 * 1024;
    const originalRead = io.read;
    // Bytes already received and validated (including the prefix of a read a
    // seek cancelled) are served from memory; only the missing suffix is read.
    const spans = [];
    let spanSize = 0;
    const keep = (at, bytes) => {
      // A large opening would evict the +10 group and then itself.
      if (!bytes.length || bytes.length > SPAN_BYTES) return;
      spans.push({ s: at, e: at + bytes.length, bytes });
      spanSize += bytes.length;
      while (spanSize > SPAN_BYTES) spanSize -= spans.shift().bytes.length;
    };
    io.read = async (a, b, signal, sink) => {
      const out = new Uint8Array(b - a + 1);
      let at = a;
      for (let x; at <= b && (x = spans.find(y => y.s <= at && at < y.e));) {
        const n = Math.min(x.e, b + 1) - at;
        out.set(x.bytes.subarray(at - x.s, at - x.s + n), at - a);
        at += n;
      }
      const report = n => { if (sink) { sink.s = a; sink.out = out; sink.at = n; } };
      report(at - a);
      if (at > b) return out;
      stats.requests++;
      const inner = {};
      if (sink?.progress) {
        inner.target = out.subarray(at - a);
        inner.progress = (offset, since, transferred = offset) => {
          report(at - a + offset);
          sink.progress(out, sink.at, transferred, since);
        };
      }
      try {
        const got = await originalRead(at, b, signal, inner);
        // The reader clamps only at EOF; a short tail means the file ends here.
        if (got !== inner.target) out.set(got, at - a);
        keep(at, got);
        report(at - a + got.length);
        return got.length === b - at + 1 ? out : out.subarray(0, at - a + got.length);
      } catch (error) {
        if (inner.out && inner.at > 0) { out.set(inner.out.subarray(0, inner.at), at - a); keep(at, inner.out.slice(0, inner.at)); report(at - a + inner.at); }
        throw error;
      }
    };

    io.head = async signal => {
      if (options.megaLink && !options.target) return io.read(0, COLD_HEADER_BYTES - 1, signal);
      if (!relay) return io.read(0, (io.metadataBytes || HEAD_BYTES) - 1, signal);
      stats.requests++;
      const inner = {};
      try { const got = await originalRead(0, null, signal, inner); keep(0, got); return got; } catch (error) {
        if (inner.out && inner.at > 0) keep(0, inner.out.slice(0, inner.at));
        throw error;
      }
    };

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
        // The separately buffered +10 group must not cancel the opening
        // transfer. The original range is also the immediate rewind target.
        if (inflight?.opening && jump?.primed && time < pieces[jump.to].pts) return;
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

    // Keep at most KEEP_SECONDS buffered in total. Ranges farthest from the
    // playhead go first, so a seek back to a recently watched range finds it
    // still buffered; the playing range only loses what is BEHIND_SECONDS back.
    async function evict() {
      const now = video.currentTime, b = video.buffered;
      let total = 0;
      const ranges = [];
      for (let i = 0; i < b.length; i++) {
        const s = b.start(i), e = b.end(i);
        total += e - s;
        ranges.push({ s, e, d: now < s ? s - now : now > e ? now - e : 0 });
      }
      if (total <= KEEP_SECONDS) return;
      ranges.sort((x, y) => y.d - x.d);
      for (const r of ranges) {
        if (total <= KEEP_SECONDS || destroyed) break;
        const to = r.d === 0 ? Math.min(r.e, now - BEHIND_SECONDS) : r.e;
        if (to <= r.s) continue;
        await remove(r.s, to);
        total -= to - r.s;
      }
    }

    function aheadOf(time) {
      const range = rangeAt(time);
      return range ? range.end - time : 0;
    }

    // Keep the whole pieces a cancelled read already received, as the native
    // media cache would, so seeking back does not fetch them again.
    function salvage(from, to, data, sink) {
      const spans = data.slice();
      if (sink.out && sink.at > 0) spans.push({ s: sink.s, e: sink.s + sink.at, bytes: sink.out.subarray(0, sink.at) });
      const read = (offset, size) => {
        const span = spans.find(x => offset >= x.s && offset + size <= x.e);
        if (!span) throw new SessionError("plan");
        return span.bytes.subarray(offset - span.s, offset - span.s + size);
      };
      for (let k = from; k < to; k++) {
        try { remember(k, R.buildFragment(movie, pieces[k], sequence++, read)); } catch { break; }
      }
    }

    async function pump() {
      while (!destroyed) {
        if (cursor >= pieces.length) {
          if (media.readyState === "open" && !buffer.updating) { try { media.endOfStream(); } catch {} }
          await sleep(1000);
          continue;
        }
        // While paused read only a short way ahead, as the native element does.
        // Keep the next ten-second step and some playback headroom even
        // while paused, without extending the rolling playback buffer.
        const pausedAhead = options.megaLink ? 15 : START_SECONDS;
        const ahead = video.paused && !video.seeking ? pausedAhead : AHEAD_SECONDS;
        if (!video.seeking && aheadOf(video.currentTime) > ahead) { await sleep(1000); continue; }
        const opening = options.megaLink && firstAfterSeek && cursor === 0 && wanted === 0;
        if (jump && cursor === jump.from) {
          const mine = generation;
          await jump.done;
          if (destroyed || mine !== generation) continue;
          const buffered = jump.primed && rangeAt(pieces[jump.from].pts + 0.1);
          if (buffered && buffered.end >= pieces[jump.to].pts - 0.25) cursor = jump.to;
          // The skip bytes may have arrived after the first append and
          // been evicted before the opening finished. Reuse the held copy.
          else if (jump.bytes && !spans.some(span => span.bytes === jump.bytes)) {
            keep(jump.start, jump.bytes);
          }
          jump = null;
          continue;
        }
        const kept = !opening && fromMemory(cursor);
        if (kept) {
          const mine = generation, k = cursor;
          await evict();
          if (destroyed || mine !== generation) continue;
          await append(kept);
          stats.appended++; stats.cached++;
          if (stats.firstPiece === null) stats.firstPiece = pieces[k].pts;
          if (mine === generation) cursor = k + 1;
          continue;
        }
        // Read ahead across the opening bitrate burst. Seeks stay small.
        let limit = FIRST_GROUP_BYTES;
        if (opening) limit = 30 * 1024 * 1024;
        else if (!firstAfterSeek && options.megaLink) limit = 8 * 1024 * 1024;
        else if (!firstAfterSeek && aheadOf(video.currentTime) >= START_SECONDS) limit = GROUP_BYTES;
        let to = cursor + 1, ranges = R.spans(movie, pieces, cursor, to);
        while (to < pieces.length && to - cursor < (opening ? MAX_OPENING_PIECES : MAX_PIECES_PER_GROUP)) {
          // Include inexpensive pieces following the burst so a slow next
          // request has more time to arrive. The byte cap still applies.
          if (opening && (to === jump?.from || pieces[to].time >= 22)) break;
          const wider = R.spans(movie, pieces, cursor, to + 1);
          if (cache.has(to) || fromMemory(to)) break; // appended from memory next
          const required = firstAfterSeek && pieces[to].pts <= wanted + 0.001;
          if (!required && wider.reduce((n, [s, e]) => n + e - s, 0) > limit) break;
          ranges = wider; to++;
        }
        const mine = generation, from = cursor;
        const group = new AbortController();
        const stop = () => group.abort();
        controller.signal.addEventListener("abort", stop, { once: true });
        inflight = { from, generation: mine, abort: group, opening };
        const data = [], sink = {};
        let next = from;
        const appendThrough = async (until, spans) => {
          const read = (offset, size) => {
            const span = spans.find(x => offset >= x.s && offset + size <= x.e);
            if (!span) throw new SessionError("plan");
            return span.bytes.subarray(offset - span.s, offset - span.s + size);
          };
          // Queue this before the first keyframe, while the buffer is idle.
          // The first frame shown still belongs to the requested start time.
          if (opening && next === 0 && jump?.bytes && !jump.primed && mine === generation) {
            const { start, bytes } = jump;
            const readJump = (offset, size) => bytes.subarray(offset - start, offset - start + size);
            for (let k = jump.from; k < jump.to; k++) {
              if (destroyed || mine !== generation) return;
              await append(R.buildFragment(movie, pieces[k], sequence++, readJump));
              stats.appended++;
            }
            jump.primed = true;
            jump.bytes = null;
          }
          while (next < until && !destroyed && mine === generation) {
            await evict();
            if (destroyed || mine !== generation) return;
            if (stats.firstPiece === null) stats.firstPiece = pieces[next].pts;
            const fragment = R.buildFragment(movie, pieces[next], sequence++, read);
            remember(next, fragment);
            await append(fragment);
            stats.appended++;
            if (mine === generation) cursor = ++next;
          }
        };
        // Only stream a contiguous prefix. A split layout still waits for
        // every required audio and video range. Serialize SourceBuffer writes.
        let writes = Promise.resolve(), writeError;
        if (options.megaLink && (opening || !firstAfterSeek) && ranges.length === 1 && to > from + 1) {
          const base = ranges[0][0];
          const plan = pieces.slice(from, to).map((piece, i) => ({
            end: R.spans(movie, pieces, from + i, from + i + 1).at(-1)[1] - base,
            time: piece.time
          }));
          const started = Date.now();
          let ready = 0;
          sink.progress = (bytes, available, transferred, since) => {
            if (opening && !ready && !openingReady(plan, available, transferred, Date.now() - (since || started))) return;
            const previous = ready;
            while (ready < plan.length && plan[ready].end <= available) ready++;
            if (previous === ready) return;
            const until = from + ready;
            writes = writes.then(() => {
              if (!writeError) return appendThrough(until, [{ s: base, e: base + available, bytes }]);
            }).catch(error => { writeError = error; group.abort(); });
          };
        }
        try {
          for (const [s, e] of ranges) data.push({ s, e, bytes: await io.read(s, e - 1, group.signal, sink) });
          await writes;
          if (writeError) throw writeError;
        } catch (error) {
          await writes;
          if (destroyed) return;
          if (mine !== generation) { salvage(from, to, data, sink); continue; }
          if (writeError) throw writeError;
          throw error instanceof SessionError ? error : new SessionError("network");
        } finally {
          inflight = null;
          controller.signal.removeEventListener("abort", stop);
        }
        if (destroyed) return;
        if (mine !== generation) continue;
        await appendThrough(to, data);
        if (opening) io.release?.();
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
      pieces = R.plan(movie, !!options.megaLink && !options.target);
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
      if (options.megaLink && !wanted) {
        jump = firstSkipGroup(movie, pieces);
        if (jump) {
          const group = jump;
          group.done = io.read(group.start, group.end - 1, controller.signal)
            .then(bytes => { group.bytes = bytes; }, () => { /* normal sequential read retries it */ });
        }
      }
      on(video, "seeking", () => retarget(video.currentTime));
      on(video, "timeupdate", nudge);
      on(video, "playing", nudge);
    on(video, "play", nudge);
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

  root.ZenkaiMseSession = { start, supported, prepareMega };
})(window);
