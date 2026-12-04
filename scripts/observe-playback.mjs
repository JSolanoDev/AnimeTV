// Injected by the benchmark into the player frame only. No production hooks.
export function observePlayer() {
  if (window === top || window.playbackTrace) return;
  const trace = window.playbackTrace = { playerDocument: performance.timeOrigin };
  const at = () => performance.timeOrigin + performance.now();
  const mark = name => { trace[name] ??= at(); };
  const buffered = video => {
    if (!video || trace.bufferedAt) return;
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= video.currentTime && video.currentTime < video.buffered.end(i)) {
        mark("bufferedAt");
        return;
      }
    }
  };
  const videos = new WeakSet();
  function watchVideo(video) {
    if (!(video instanceof HTMLVideoElement)) return;
    buffered(video);
    if (videos.has(video)) return;
    videos.add(video);
    video.requestVideoFrameCallback?.((now, frame) => {
      if (!frame.width || !frame.presentedFrames) return;
      window.renderedAt ??= performance.timeOrigin + now;
      trace.presentationAt = performance.timeOrigin + frame.presentationTime;
      trace.decodeProcessingMs = Number.isFinite(frame.processingDuration) ? frame.processingDuration * 1000 : null;
      buffered(video);
    });
  }
  for (const name of ["loadstart", "loadedmetadata", "loadeddata", "canplay", "progress", "playing"]) {
    document.addEventListener(name, event => watchVideo(event.target), true);
  }
  window.stalls = 0;
  document.addEventListener("waiting", e => { if (window.renderedAt && !e.target.seeking) window.stalls++; }, true);

  // Subscribe before the library attaches to its first video. Forward the
  // original receiver, arguments and return value without delaying attachment.
  function instrumentHls(Hls) {
    if (!Hls?.prototype.attachMedia) return;
    const attach = Hls.prototype.attachMedia;
    Hls.prototype.attachMedia = function (...args) {
      const events = Hls.Events;
      mark("attachAt");
      watchVideo(args[0]?.media || args[0]);
      this.once(events.MANIFEST_PARSED, () => mark("manifestParsedAt"));
      let firstFrag;
      const captureFragment = (name, data) => {
        const frag = data.frag;
        if (!frag || frag.type !== "main" || !Number.isFinite(frag.sn)) return;
        if (firstFrag && (firstFrag.sn !== frag.sn || firstFrag.level !== frag.level)) return;
        firstFrag = frag;
        mark(name);
        if (name === "fragmentLoadedAt") {
          const stats = data.part?.stats || frag.stats;
          trace.fragment = { url: frag.url, bytes: stats?.loaded ?? null };
          for (const [key, value] of Object.entries(stats?.loading || {})) {
            if (["start", "first", "end"].includes(key) && value > 0) trace.fragment[key] = performance.timeOrigin + value;
          }
        }
      };
      this.on(events.FRAG_LOADED, (_, data) => captureFragment("fragmentLoadedAt", data));
      this.on(events.FRAG_BUFFERED, (_, data) => {
        captureFragment("fragmentBufferedAt", data);
        buffered(this.media);
      });
      this.on(events.BUFFER_APPENDED, (_, data) => {
        if (data.type !== "audio") buffered(this.media);
      });
      return attach.apply(this, args);
    };
  }
  // UMD publishes its constructor when its script runs, including cache hits.
  if (window.Hls) instrumentHls(window.Hls);
  else Object.defineProperty(window, "Hls", { configurable: true, set(value) {
    Object.defineProperty(window, "Hls", { configurable: true, writable: true, enumerable: true, value });
    instrumentHls(value);
  } });
}

// Resource names are joined in process memory, then replaced with per-run IDs.
// TAO-restricted entries still expose responseEnd, but hide headers and sizes.
export function readResourceTimings() {
  return performance.getEntriesByType("resource").filter(e => {
    const uri = new URL(e.name);
    return uri.pathname === "/api/source" || /\.(m3u8|m4s|ts|mp4)$/i.test(uri.pathname);
  }).slice(0, 60).map(e => {
    const exposed = new URL(e.name).origin === location.origin || e.responseStart > 0;
    return { url: e.name, start: performance.timeOrigin + e.startTime,
      headers: e.responseStart ? performance.timeOrigin + e.responseStart : null,
      end: e.responseEnd ? performance.timeOrigin + e.responseEnd : null,
      transferBytes: exposed ? e.transferSize : null, bodyBytes: exposed ? e.encodedBodySize : null,
      timingRestricted: !exposed };
  });
}
