// A stand-in for Google's cast_sender.js, for browser tests only. It models one
// receiver ("Living Room TV") closely enough to drive the real player code:
// session start/resume/end, a media session whose clock advances while PLAYING,
// seek, pause, volume, mute, text/audio tracks, and test hooks to finish or
// fail the media. A session survives frame replacement through sessionStorage,
// like the origin-scoped auto-join of the real SDK. Never shipped to users.
(function () {
  "use strict";
  const KEY = "fake-cast-session";
  const listeners = { context: {}, remote: [] };
  const PlayerState = { IDLE: "IDLE", PLAYING: "PLAYING", PAUSED: "PAUSED", BUFFERING: "BUFFERING" };
  const IdleReason = { CANCELLED: "CANCELLED", INTERRUPTED: "INTERRUPTED", FINISHED: "FINISHED", ERROR: "ERROR" };
  const log = (window.__fakeCastLog = window.__fakeCastLog || []);
  let session = null;
  let castState = "NOT_CONNECTED";
  let sessionState = "NO_SESSION";

  function emitContext(type, payload) {
    for (const fn of listeners.context[type] || []) fn(payload);
  }

  function emitRemote() {
    for (const entry of listeners.remote) entry.fn({ type: entry.type });
  }

  function createMedia(request) {
    const duration = Number(window.__fakeCastDuration || 600);
    const tracks = [...(request.media.tracks || []), { trackId: 900, type: "AUDIO", name: "Japanese", language: "ja" }, { trackId: 901, type: "AUDIO", name: "Spanish", language: "es" }];
    const media = {
      media: { contentId: request.media.contentId, duration, tracks, metadata: request.media.metadata, customData: request.media.customData },
      playerState: PlayerState.BUFFERING,
      idleReason: null,
      currentTime: Number(request.currentTime || 0),
      activeTrackIds: [...(request.activeTrackIds || []), 900],
      volume: { level: 1, muted: false },
      getEstimatedTime() { return this.currentTime; },
      seek(req, ok) { log.push(["seek", req.currentTime]); this.currentTime = req.currentTime; ok && ok(); sync(); },
      stop(_req, ok) { log.push(["stop"]); this.playerState = PlayerState.IDLE; this.idleReason = IdleReason.CANCELLED; ok && ok(); sync(); },
      editTracksInfo(req, ok) { log.push(["tracks", req.activeTrackIds]); this.activeTrackIds = req.activeTrackIds; ok && ok(); sync(); }
    };
    log.push(["load", { localAt: document.querySelector("video")?.currentTime ?? null, currentTime: media.currentTime, tracks: (request.media.tracks || []).length, active: request.activeTrackIds || [] }]);
    setTimeout(() => { if (media.playerState === PlayerState.BUFFERING) { media.playerState = PlayerState.PLAYING; sync(); } }, 300);
    return media;
  }

  // What is on the TV outlives the page that put it there.
  const MEDIA_KEY = "fake-cast-media";
  addEventListener("pagehide", () => {
    const media = session?.media;
    if (media) sessionStorage.setItem(MEDIA_KEY, JSON.stringify({ media: media.media, at: media.currentTime, state: media.playerState }));
    else sessionStorage.removeItem(MEDIA_KEY);
  });
  function restoreMedia() {
    const saved = JSON.parse(sessionStorage.getItem(MEDIA_KEY) || "null");
    if (!saved) return null;
    const media = createMedia({ media: saved.media, currentTime: saved.at });
    log.pop();
    Object.assign(media, { playerState: saved.state });
    return media;
  }

  setInterval(() => {
    const media = session?.media;
    if (!media || media.playerState !== PlayerState.PLAYING) return;
    media.currentTime = Math.min(media.media.duration, media.currentTime + 0.25 * (window.__fakeCastSpeed || 1));
    sync();
  }, 250);

  function startSession(resumed) {
    session = {
      media: null,
      getCastDevice: () => ({ friendlyName: "Living Room TV", deviceId: "fake-receiver-1" }),
      getMediaSession: () => session?.media || null,
      loadMedia(request) {
        if (window.__fakeCastRejectCodec && /castCodecs/.test(request.media.contentId)) {
          return Promise.reject(Object.assign(new Error("unsupported"), { code: "load_failed" }));
        }
        this.media = createMedia(request);
        sync();
        return Promise.resolve();
      }
    };
    if (resumed) session.media = restoreMedia();
    sessionStorage.setItem(KEY, "1");
    castState = "CONNECTED";
    sessionState = resumed ? "SESSION_RESUMED" : "SESSION_STARTED";
    emitContext("caststatechanged", { castState });
    emitContext("sessionstatechanged", { sessionState });
  }

  function endSession() {
    sessionState = "SESSION_ENDING";
    emitContext("sessionstatechanged", { sessionState });
    session = null;
    sessionStorage.removeItem(KEY);
    sessionStorage.removeItem(MEDIA_KEY);
    castState = "NOT_CONNECTED";
    sessionState = "SESSION_ENDED";
    emitContext("caststatechanged", { castState });
    emitContext("sessionstatechanged", { sessionState });
    sync();
  }

  const remotePlayer = {};
  function sync() {
    const media = session?.media;
    Object.assign(remotePlayer, {
      isConnected: Boolean(session),
      isMediaLoaded: Boolean(media && media.playerState !== PlayerState.IDLE),
      playerState: media?.playerState || null,
      currentTime: media?.currentTime || 0,
      duration: media?.media.duration || 0,
      isPaused: media?.playerState === PlayerState.PAUSED,
      volumeLevel: media?.volume.level ?? 1,
      isMuted: media?.volume.muted ?? false
    });
    emitRemote();
  }

  window.chrome = window.chrome || {};
  window.chrome.cast = {
    AutoJoinPolicy: { ORIGIN_SCOPED: "origin_scoped" },
    Image: class { constructor(url) { this.url = url; } },
    media: {
      DEFAULT_MEDIA_RECEIVER_APP_ID: "CC1AD845",
      PlayerState, IdleReason,
      TrackType: { TEXT: "TEXT", AUDIO: "AUDIO", VIDEO: "VIDEO" },
      TextTrackType: { SUBTITLES: "SUBTITLES" },
      HlsSegmentFormat: { FMP4: "fmp4", TS: "ts" },
      HlsVideoSegmentFormat: { FMP4: "fmp4", MPEG2_TS: "mpeg2_ts" },
      StreamType: { BUFFERED: "BUFFERED" },
      MediaInfo: class { constructor(contentId, contentType) { this.contentId = contentId; this.contentType = contentType; } },
      LoadRequest: class { constructor(media) { this.media = media; } },
      StopRequest: class {},
      SeekRequest: class {},
      GenericMediaMetadata: class {},
      Track: class { constructor(trackId, type) { this.trackId = trackId; this.type = type; } },
      EditTracksInfoRequest: class { constructor(ids) { this.activeTrackIds = ids; } }
    }
  };
  const context = {
    setOptions(options) { log.push(["setOptions", options.receiverApplicationId]); },
    addEventListener(type, fn) { (listeners.context[type] = listeners.context[type] || []).push(fn); },
    getCastState: () => castState,
    getSessionState: () => sessionState,
    getCurrentSession: () => session,
    requestSession() { log.push(["requestSession"]); startSession(false); return Promise.resolve(); },
    endCurrentSession(stopCasting) { log.push(["endSession", stopCasting]); endSession(); }
  };
  window.cast = {
    framework: {
      CastContext: { getInstance: () => context },
      CastContextEventType: { CAST_STATE_CHANGED: "caststatechanged", SESSION_STATE_CHANGED: "sessionstatechanged" },
      CastState: { NO_DEVICES_AVAILABLE: "NO_DEVICES_AVAILABLE", NOT_CONNECTED: "NOT_CONNECTED", CONNECTING: "CONNECTING", CONNECTED: "CONNECTED" },
      SessionState: { NO_SESSION: "NO_SESSION", SESSION_STARTING: "SESSION_STARTING", SESSION_STARTED: "SESSION_STARTED", SESSION_START_FAILED: "SESSION_START_FAILED", SESSION_ENDING: "SESSION_ENDING", SESSION_ENDED: "SESSION_ENDED", SESSION_RESUMED: "SESSION_RESUMED" },
      RemotePlayer: function () { sync(); return remotePlayer; },
      RemotePlayerController: function () {
        return {
          addEventListener(type, fn) { listeners.remote.push({ type, fn }); },
          playOrPause() {
            const media = session?.media; if (!media) return;
            media.playerState = media.playerState === PlayerState.PAUSED ? PlayerState.PLAYING : PlayerState.PAUSED;
            log.push(["playOrPause", media.playerState]); sync();
          },
          muteOrUnmute() { const media = session?.media; if (!media) return; media.volume.muted = !media.volume.muted; log.push(["mute", media.volume.muted]); sync(); },
          setVolumeLevel() { const media = session?.media; if (!media) return; media.volume.level = remotePlayer.volumeLevel; log.push(["volume", remotePlayer.volumeLevel]); sync(); },
          seek() { const media = session?.media; if (media) media.currentTime = remotePlayer.currentTime; sync(); }
        };
      },
      RemotePlayerEventType: Object.fromEntries(["IS_CONNECTED_CHANGED", "IS_MEDIA_LOADED_CHANGED", "PLAYER_STATE_CHANGED", "MEDIA_INFO_CHANGED", "DURATION_CHANGED", "CURRENT_TIME_CHANGED", "IS_PAUSED_CHANGED", "VOLUME_LEVEL_CHANGED", "IS_MUTED_CHANGED"].map((name) => [name, name]))
    }
  };

  // Google's launcher, reduced to its contract: a click opens Chrome's dialog.
  // Without a session that is the device list; with one it is the native
  // controls, driven below through __fakeCast.native*.
  if (!customElements.get("google-cast-launcher")) customElements.define("google-cast-launcher", class extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot) return;
      this.attachShadow({ mode: "open" }).innerHTML = '<svg viewBox="0 0 24 24" width="100%" height="100%"><path fill="currentColor" d="M3 3h18v18H3z"/></svg>';
      this.addEventListener("click", () => {
        if (session) log.push(["nativeDialog"]);
        else context.requestSession();
      });
    }
  });

  window.__fakeCast = {
    nativeStop() { endSession(); },
    nativePlayPause() { const media = session?.media; if (!media) return; media.playerState = media.playerState === PlayerState.PAUSED ? PlayerState.PLAYING : PlayerState.PAUSED; sync(); },
    finish() { const media = session?.media; if (!media) return; media.currentTime = media.media.duration; media.playerState = PlayerState.IDLE; media.idleReason = IdleReason.FINISHED; sync(); },
    error() { const media = session?.media; if (!media) return; media.playerState = PlayerState.IDLE; media.idleReason = IdleReason.ERROR; sync(); },
    drop() { endSession(); },
    get time() { return session?.media?.currentTime ?? null; },
    get state() { return session?.media?.playerState ?? null; }
  };

  setTimeout(() => {
    window.__onGCastApiAvailable?.(true);
    emitContext("caststatechanged", { castState });
    // Origin-scoped auto-join: a frame opened while a session exists joins it.
    if (sessionStorage.getItem(KEY) === "1") setTimeout(() => startSession(true), 400);
  }, 50);
})();
