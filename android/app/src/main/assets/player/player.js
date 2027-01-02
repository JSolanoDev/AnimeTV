(function () {
  "use strict";
  // Same ?v= as this script, so the preview worker is never a stale copy.
  const PLAYER_ASSET_QUERY = (() => { try { return new URL(document.currentScript.src).search; } catch (error) { return ""; } })();

  if (window.Artplayer) window.Artplayer.LOG_VERSION = false;

  const params = new URLSearchParams(window.location.search);
  const sourceUrl = firstParam("src", "url", "videoUrl", "file");
  const megaLink = sourceUrl === "mega-video.mp4" && window.frameElement?._zenkaiMegaLink;
  const castSourceUrl = firstParam("castSrc") || sourceUrl;
  const title = firstParam("title", "name") || "ZenkaiTV Video";
  const episode = firstParam("episode", "ep") || "";
  const poster = firstParam("poster", "thumb") || "";
  const series = firstParam("series") || "";
  const subtitle = firstParam("subtitle", "sub") || "";
  const tracks = parseTracks(params.get("tracks"));
  const savedPosition = Number(params.get("start"));
  const startAt = Number.isFinite(savedPosition) && savedPosition > 0 ? savedPosition : 0;
  const fit = String(params.get("fit") || params.get("scale") || "contain").toLowerCase();
  const forceSubtitles = params.get("forceSubtitles") === "1";
  let hasNextEpisode = params.get("hasNext") === "1";
  // Valid sources for this episode, current one included. Anything above 1 means a
  // real alternative exists to switch to.
  const episodeSourceCount = Math.max(0, Number(params.get("sources") || 0));
  // Skip segments arrive per episode as "start,end" in seconds, decimals allowed.
  // Generic on purpose: adding "recap" later means adding one entry to SEGMENT_DEFS
  // and one param, nothing else. episodeKey stamps which episode they belong to so a
  // late postMessage for the PREVIOUS episode cannot apply to this one.
  const SEGMENT_DEFS = [
    { key: "intro", label: params.get("ui") === "es" ? "Saltar opening" : "Skip Opening" },
    { key: "outro", label: params.get("ui") === "es" ? "Saltar ending" : "Skip Ending" }
  ];
  let segments = parseSegmentsFromParams(params);
  let segmentsEpisodeKey = String(params.get("episodeKey") || params.get("episode") || "");
  let activeSegmentKey = null;
  let skipLayer = null;
  // "Next episode" card: a countdown over the last seconds that can be refused.
  const UP_NEXT_SECONDS = 15;
  let autoNext = true;
  let upNext = null;
  let upNextDismissed = false;
  const SPANISH = params.get("ui") === "es";
  const tr = (english, spanish) => (SPANISH ? spanish : english);
  let skipButton = null;
  const isEmbeddedPlayer = window.parent && window.parent !== window;
  // This episode's servers, as the page last sent them. See receiveServers().
  let serverMenu = null;
  let drawnServerMenu = "";
  let art = null;
  const playerCleanups = [];
  let hls = null;
  let statusTimer = null;
  let startupTimer = null;
  let stallTimer = null;
  let recoveryTimer = null;
  let recoveryReloadCleanup = null;
  let retryDirectMedia = null;
  let pendingPreview = null;
  let playGeneration = 0;
  let retargetRecovery = null;
  // While a relay reconnect owns the position, the element still reports the
  // time it failed at; relative seeks are measured from the reconnect target.
  let pendingRelayTarget = null;
  let checkDirectFrames = null;
  // Progressive MP4 that must start past zero plays through MSE with only
  // keyframe-aligned fragments, so Chrome never presents a time-zero frame
  // (docs/v1059-decoded-frame-study.md). ?mse=0 restores native loading.
  const MSE_PROGRESSIVE = params.get("mse") !== "0";
  let mseSession = null;
  let hlsRecoveryTimer = null;
  let recoveryCount = 0;
  let networkRecoveryCount = 0;
  let mediaRecoveryCount = 0;
  const sourceIsHls = streamType(sourceUrl, params.get("type")) === "m3u8";
  const sourceNeedsSlowManifestGrace = /(?:animeav1\.uns\.bio|premilkyway\.com|aurorapathcreative\.(?:space|shop))/i.test(sourceUrl);
  const HLS_MANIFEST_LOADING_TIMEOUT_MS = sourceNeedsSlowManifestGrace ? 9000 : 4500;
  // Sources are byte-checked before mounting. Keep a modest allowance for slow
  // networks, but do not leave viewers staring at a dead server for 8-12s before
  // the already-prepared fallback can take over.
  const PLAYBACK_STARTUP_DEADLINE_MS = sourceIsHls ? 6500 : 5000;
  // MEGA opens the public share and reads MP4 metadata before buffering.
  const MEGA_STARTUP_DEADLINE_MS = 30000;
  const PLAYBACK_STALL_DEADLINE_MS = sourceIsHls ? 7000 : 5500;
  const MEDIA_STALL_TIMEOUT_MS = megaLink ? 10000 : PLAYBACK_STALL_DEADLINE_MS;
  const PLAYBACK_REBUFFER_WINDOW_MS = 45 * 1000;
  const PLAYBACK_REBUFFER_EVENT_LIMIT = 3;
  const PLAYBACK_REBUFFER_TOTAL_MS = 6000;
  let playbackHasStarted = false;
  let playbackFailureReported = false;
  let seekRecoveryUntil = 0;
  let lastProgressPosition = -1;
  let healthLastPosition = -1;
  let healthLastProgressAt = 0;
  let rebufferStartedAt = 0;
  let rebufferHistory = [];
  let artworkFrameCaptured = false;
  // Streams report their renditions once, in HLS MANIFEST_PARSED. The phone
  // options sheet is built from this list, so an empty array means "this stream
  // has no selectable quality" - never a fabricated ladder.
  let hlsLevels = [];
  let sheet = null;
  let syncChromeForDevice = () => {};

  const elements = {
    player: document.getElementById("player"),
    back: document.getElementById("backButton"),
    home: document.getElementById("homeButton"),
    retry: document.getElementById("retryButton"),
    report: document.getElementById("reportButton"),
    loading: document.getElementById("loadingState"),
    error: document.getElementById("errorState"),
    errorTitle: document.getElementById("errorTitle"),
    errorMessage: document.getElementById("errorMessage"),
    title: document.getElementById("playerTitle"),
    episode: document.getElementById("episodeLabel"),
    backdrop: document.getElementById("playerBackdrop"),
    chromeToggle: document.getElementById("chromeToggle"),
    floatingLabel: document.getElementById("floatingLabel")
  };

  document.title = `${title}${episode ? ` - ${episode}` : ""} - ZenkaiTV`;
  elements.title.textContent = title;
  elements.episode.textContent = episode || "ZenkaiTV";
  if (poster) {
    elements.backdrop.style.backgroundImage = `url("${cssUrl(poster)}")`;
  }
  if (fit === "cover" || fit === "1") document.body.classList.add("fit-cover");
  if (fit === "fill" || fit === "2") document.body.classList.add("fit-fill");

  elements.back.addEventListener("click", goBack);
  // Inside the app the page around it has the list of servers.
  elements.home.addEventListener("click", () => {
    if (isEmbeddedPlayer) goBack();
    else window.location.href = "/";
  });
  elements.home.textContent = isEmbeddedPlayer ? tr("Back", "Volver") : tr("Home", "Inicio");
  elements.retry.textContent = tr("Retry", "Reintentar");
  if (elements.report) {
    elements.report.textContent = tr("Report this problem", "Informar de este fallo");
    elements.report.addEventListener("click", () => send("report"));
  }
  elements.back.setAttribute("aria-label", tr("Go back", "Volver"));
  elements.loading.querySelector("strong").textContent = tr("Getting the video ready", "Preparando el vídeo");
  elements.loading.dataset.changing = tr("Trying another server", "Probando otro servidor");
  wireChromeToggle();
  elements.retry.addEventListener("click", () => {
    hideError();
    initPlayer();
  });

  window.addEventListener("message", onParentCommand);
  // Known before the first frame, so the title bar does not flash by.
  try {
    if (window.parent !== window && window.parent.document.body.classList.contains("player-window")) showView({ windowed: true });
  } catch (error) { /* another origin: the page will say */ }
  window.addEventListener("keydown", onKeydown, true);
  document.addEventListener("visibilitychange", onPlaybackVisibilityChange);
  window.addEventListener("beforeunload", () => {
    window.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("visibilitychange", onPlaybackVisibilityChange);
    destroyPlayer();
  });

  if (!sourceUrl) {
    showError("No video source", "This player did not receive a playable video URL.");
    send("error", "missing-source");
    return;
  }

  waitForLibraries().then(initPlayer).catch((error) => {
    console.error("[ZenkaiPlayer] Libraries failed to load", error);
    showError("Player failed to load", "ArtPlayer or hls.js could not be loaded. Check your connection and retry.");
    send("error", "library-load-failed");
  });

  // ── Collapsible title bar ───────────────────────────────────────────────
  // The bar is worth having when you arrive and in the way once you are
  // watching, so it collapses on demand and the choice is remembered. Storage
  // is wrapped because private windows and blocked site data make it throw.
  const CHROME_HIDDEN_KEY = "ztv:player-chrome-hidden";

  // "Season 3 Episode 10" -> "S3 · E10". The parent sends the long form for the
  // title bar; the floating strip has room for neither it nor a second line.
  function shortEpisodeLabel() {
    const seasonEpisode = episode.match(/(?:season|temporada)\s*(\d+)[^\d]*episod(?:e|io)\s*(\d+)/i);
    if (seasonEpisode) return `S${seasonEpisode[1]} · E${seasonEpisode[2]}`;
    const episodeOnly = episode.match(/episod(?:e|io)\s*(\d+)/i);
    return episodeOnly ? `E${episodeOnly[1]}` : "";
  }

  function wireChromeToggle() {
    const { chromeToggle, floatingLabel } = elements;
    if (!chromeToggle) return;

    const episodeSlot = document.getElementById("floatingEpisode");
    const titleSlot = document.getElementById("floatingTitle");
    if (episodeSlot) episodeSlot.textContent = shortEpisodeLabel();
    if (titleSlot) titleSlot.textContent = title === "ZenkaiTV Video" ? "" : title;

    let isHidden = true;
    const apply = (hidden, persist) => {
      isHidden = hidden;
      document.body.classList.toggle("ztv-chrome-hidden", hidden);
      chromeToggle.setAttribute("aria-expanded", hidden ? "false" : "true");
      chromeToggle.setAttribute("aria-label", hidden ? "Show the title bar" : "Hide the title bar");
      if (floatingLabel) floatingLabel.hidden = !hidden;
      if (!persist) return;
      try { localStorage.setItem(CHROME_HIDDEN_KEY, hidden ? "1" : "0"); }
      catch (error) { /* storage unavailable - the toggle still works this session */ }
    };

    // Desktop opens with the full bar - there is room for the title
    // and the wordmark, so that is the better first impression. Only an explicit
    // collapse is remembered.
    let stored = false;
    try { stored = localStorage.getItem(CHROME_HIDDEN_KEY) === "1"; }
    catch (error) { stored = false; }

    // A phone gets the compact strip instead: there is no room for the full bar,
    // and the controls lock sits in the top-right corner, so the toggle would
    // land on top of it. The control goes away there and the bar stays
    // collapsed - back and the compact label already cover what it was for. The
    // stored preference is left untouched, so a desktop-sized window still opens
    // the bar if that is what was chosen there.
    const phone = window.matchMedia ? window.matchMedia("(max-width: 760px)") : null;
    const applyForDevice = () => {
      // Once Artplayer exists, its mobile marker is authoritative and survives
      // rotation. Keep the width query as the pre-construction fallback so a
      // portrait phone starts compact before the player libraries are ready.
      const onPhone = isPhonePlayer() || Boolean(phone?.matches);
      chromeToggle.hidden = onPhone;
      apply(onPhone ? true : stored, false);
    };
    syncChromeForDevice = applyForDevice;
    applyForDevice();
    if (phone?.addEventListener) phone.addEventListener("change", applyForDevice);
    else if (phone?.addListener) phone.addListener(applyForDevice);
    // The media-query change event does not always arrive when the viewport is
    // resized programmatically, and rotating a phone to landscape crosses this
    // breakpoint. resize is cheap here and covers both.
    window.addEventListener("resize", applyForDevice);

    // One button, both directions - it never moves, so the same press point
    // opens and closes the bar.
    chromeToggle.addEventListener("click", () => {
      stored = !isHidden;
      apply(stored, true);
    });
  }

  // ── Where the picture ends ───────────────────────────────────────────────
  // object-fit: contain leaves bars whenever the stream and the window do not have
  // the same shape. The contained rect cannot be expressed in CSS, so it is computed
  // here: the light around the picture and the phone layout are placed with it.
  function syncPictureInsets() {
    const root = document.documentElement;
    const video = art?.video;
    const box = video?.getBoundingClientRect();
    // cover/fill leave no bars, so there is nothing to inset by.
    const contained = !document.body.classList.contains("fit-cover")
      && !document.body.classList.contains("fit-fill");
    if (!video || !box?.width || !box?.height || !video.videoWidth || !video.videoHeight || !contained) {
      root.style.setProperty("--ztv-pillar", "0px");
      root.style.setProperty("--ztv-letter", "0px");
      return;
    }
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    const pillar = Math.max(0, Math.round((box.width - video.videoWidth * scale) / 2));
    const letter = Math.max(0, Math.round((box.height - video.videoHeight * scale) / 2));
    root.style.setProperty("--ztv-pillar", `${pillar}px`);
    root.style.setProperty("--ztv-letter", `${letter}px`);
  }

  function watchPictureInsets() {
    const player = art?.template?.$player;
    if (!player) return;
    syncPictureInsets();
    // The bars move whenever the box changes shape - resize, rotate, fullscreen,
    // or the stream switching to a rendition with a different ratio.
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(syncPictureInsets);
      observer.observe(player);
      playerCleanups.push(() => observer.disconnect());
    } else {
      window.addEventListener("resize", syncPictureInsets);
      playerCleanups.push(() => window.removeEventListener("resize", syncPictureInsets));
    }
    art.on("video:loadedmetadata", syncPictureInsets);
    art.on("video:resize", syncPictureInsets);
  }

  // ── Light around the picture ─────────────────────────────────────────────
  // In a window the bars beside the picture take its own colours, soft and dim, the
  // way a lit room would. Full screen stays black, like a cinema. It costs a 32x18
  // drawing a few times a second, and nothing at all when there are no bars.
  const AMBIENT_KEY = "ztv-ambient-light";
  let drawAmbient = null;
  function ambientEnabled() {
    try { return localStorage.getItem(AMBIENT_KEY) !== "off"; } catch (error) { return true; }
  }
  function setAmbientEnabled(on) {
    try { localStorage.setItem(AMBIENT_KEY, on ? "on" : "off"); } catch (error) { /* Only for this visit. */ }
    drawAmbient?.();
  }
  function startAmbientLight() {
    const player = art?.template?.$player;
    const canvas = document.createElement("canvas");
    const pen = canvas.getContext?.("2d", { alpha: false });
    if (!player || !pen) return;
    canvas.width = 32;
    canvas.height = 18;
    canvas.className = "ztv-ambient";
    canvas.setAttribute("aria-hidden", "true");
    player.prepend(canvas);
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let lit = false;
    const barSize = (name) => parseFloat(document.documentElement.style.getPropertyValue(name)) || 0;
    drawAmbient = () => {
      const video = art?.video;
      const wanted = Boolean(video && video.readyState >= 2 && ambientEnabled() && !still?.matches
        && !document.fullscreenElement && !art.fullscreen
        && Math.max(barSize("--ztv-pillar"), barSize("--ztv-letter")) >= 12);
      if (wanted) {
        try {
          // Each drawing only tints the one before it, so a cut fades instead of flashing.
          pen.globalAlpha = lit ? 0.16 : 1;
          pen.filter = "blur(1.5px)";
          pen.drawImage(video, 0, 0, canvas.width, canvas.height);
        } catch (error) { /* No picture to take colours from. */ }
      }
      lit = wanted;
      player.classList.toggle("has-ambient", wanted);
    };
    const timer = setInterval(() => {
      if (!document.hidden && (!art?.video?.paused || !lit)) drawAmbient?.();
    }, 120);
    playerCleanups.push(() => { clearInterval(timer); drawAmbient = null; canvas.remove(); });
  }

  // ── A sharper picture ─────────────────────────────────────────────────────
  // The servers send 1080p with little data. Asked for in the options, the graphics
  // card cleans what the compression left and redraws the picture at the size of the screen, up to 4K
  // (enhance.js, fetched then). It is a canvas over the video: whatever goes wrong, it
  // goes and the video is there. Not offered on a phone or a TV, which could not.
  const ENHANCE_KEY = "ztv-enhance-picture";
  let enhancer = null;
  let enhanceTurn = 0;
  let enhanceSize = "";   // what it draws now, said in the options
  // "natural" stays closest to the original; "strong" draws the lines again, more
  // marked. Saved with "-light" when this machine has shown it needs the smaller network.
  function savedEnhance() {
    let saved = "";
    try { saved = localStorage.getItem(ENHANCE_KEY) || ""; } catch (error) { /* Off. */ }
    return { level: /^strong/.test(saved) ? "strong" : /^(?:on|light|natural)/.test(saved) ? "natural" : "off", light: /light$/.test(saved) };
  }
  function enhanceLevel() { return savedEnhance().level; }
  function enhanceWanted() { return enhanceLevel() !== "off"; }
  function canEnhance() {
    return Boolean(navigator.gpu && window.HTMLVideoElement?.prototype.requestVideoFrameCallback)
      && !compactPlayer() && !document.documentElement.classList.contains("ztv-tv");
  }
  function setEnhance(level) {
    // The same one pressed again gives the large network another chance.
    if (level === enhanceLevel() && (level === "off" || (enhancer && !savedEnhance().light))) return;
    try { localStorage.setItem(ENHANCE_KEY, level); } catch (error) { /* Only for this visit. */ }
    stopEnhancer();
    if (level !== "off") startEnhancer(true);
  }
  function stopEnhancer() {
    enhanceTurn += 1;
    enhancer?.stop();
    enhancer = null;
    enhanceSize = "";
    refreshOptionsSheet();
  }

  // Held down, the video shows as it came; let go, the enhanced picture is back. The
  // release is heard from the whole page: the row may be drawn again meanwhile.
  function holdToCompare(row) {
    const page = row.ownerDocument;
    const ends = ["pointerup", "pointercancel", "keyup"];
    const release = () => {
      ends.forEach((name) => page.removeEventListener(name, release, true));
      window.removeEventListener("blur", release);
      if (enhancer) enhancer.canvas.style.visibility = "";
      row.classList.remove("is-held");
    };
    const hold = (event) => {
      if (!enhancer || event.repeat || (event.type === "keydown" && !["Enter", " "].includes(event.key))) return;
      enhancer.canvas.style.visibility = "hidden";
      row.classList.add("is-held");
      ends.forEach((name) => page.addEventListener(name, release, true));
      window.addEventListener("blur", release);
    };
    row.addEventListener("pointerdown", hold);
    row.addEventListener("keydown", hold);
    row.addEventListener("contextmenu", (event) => event.preventDefault());
  }

  function loadEnhancer() {
    if (window.ZtvEnhance) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = document.querySelector('meta[name="ztv-enhance-script"]').content;
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error("unavailable")); };
      document.head.appendChild(script);
    });
  }

  async function startEnhancer(asked = false) {
    const video = art?.video;
    if (enhancer || !video || !canEnhance()) return;
    const turn = ++enhanceTurn;
    const saved = savedEnhance();
    const say = (text) => { if (art?.video === video) art.notice.show = text; };
    const ended = (reason) => {
      if (turn !== enhanceTurn) return;
      enhancer = null;
      enhanceSize = "";
      if (reason === "slow") {
        // Remembered, or every episode would start with the same stutter.
        try { localStorage.setItem(ENHANCE_KEY, "off"); } catch (error) { /* Only for this visit. */ }
        say(tr("This computer cannot keep up with the enhanced picture, so it is off.", "Este equipo no puede con la imagen mejorada: se ha apagado."));
      } else if (asked) say(tr("The picture cannot be enhanced with this video.", "Con este video no se puede mejorar la imagen."));
      refreshOptionsSheet();
    };
    try {
      await loadEnhancer();
      if (turn !== enhanceTurn) return;
      let telling = 0;
      const started = await window.ZtvEnhance.start({
        video,
        light: saved.light,
        strong: saved.level === "strong",
        onLight: () => { try { localStorage.setItem(ENHANCE_KEY, `${saved.level}-light`); } catch (error) { /* Only for this visit. */ } },
        onStop: ended,
        onSize: (width, height) => {
          // Said when it is turned on and when it changes, as in full screen: once the
          // size has settled, not at every step of a window being dragged.
          const tell = asked || enhanceSize;
          enhanceSize = `${width} × ${height}`;
          clearTimeout(telling);
          telling = setTimeout(() => {
            if (turn !== enhanceTurn || !enhanceSize) return;
            if (tell) say(tr(`Enhanced picture: ${enhanceSize}`, `Imagen mejorada: ${enhanceSize}`));
            refreshOptionsSheet();
          }, 250);
        }
      });
      if (turn !== enhanceTurn) { started.stop(); return; }
      enhancer = started;
      video.after(started.canvas);
      followVideo(video, started);
    } catch (error) { ended("unavailable"); }
  }

  // The canvas is always exactly where the video is, with its shape and its mirror.
  function followVideo(video, { canvas, refresh }) {
    const host = art.template.$player;
    let queued = 0;
    const place = () => {
      queued = 0;
      const look = getComputedStyle(video);
      Object.assign(canvas.style, {
        left: `${video.offsetLeft}px`, top: `${video.offsetTop}px`,
        width: `${video.offsetWidth}px`, height: `${video.offsetHeight}px`,
        objectFit: look.objectFit, transform: look.transform, padding: look.padding
      });
      // In its own small window, or on the TV, the video shows itself.
      canvas.hidden = document.pictureInPictureElement === video || host.classList.contains("ztv-is-casting");
      if (video.paused) refresh();
    };
    const soon = () => { queued ||= requestAnimationFrame(place); };
    const looks = new MutationObserver(soon);
    looks.observe(video, { attributes: true, attributeFilter: ["style", "class"] });
    looks.observe(host, { attributes: true });
    looks.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const sizes = new ResizeObserver(soon);
    sizes.observe(video);
    ["enterpictureinpicture", "leavepictureinpicture", "loadedmetadata"].forEach((name) => video.addEventListener(name, soon));
    const gone = new MutationObserver(() => {
      if (canvas.isConnected) return;
      [looks, sizes, gone].forEach((watcher) => watcher.disconnect());
      ["enterpictureinpicture", "leavepictureinpicture", "loadedmetadata"].forEach((name) => video.removeEventListener(name, soon));
      cancelAnimationFrame(queued);
    });
    gone.observe(host, { childList: true });
    place();
  }

  // It waits for the video to be running: starting must not be slower for it.
  function wireEnhancer() {
    playerCleanups.push(stopEnhancer);
    if (!enhanceWanted()) return;
    const begin = () => { if (art?.video?.currentTime > 0 && !enhancer) { art.off("video:progress", begin); art.off("video:playing", begin); startEnhancer(); } };
    art.on("video:playing", begin);
    art.on("video:progress", begin);
  }

  // ── Clearer voices and night sound ────────────────────────────────────────
  // What the big players call voice boost and stable volume, made here with the
  // browser's own audio tools: the voice band is raised, the bass under it lowered,
  // and the distance between a whisper and an explosion made smaller. The numbers were
  // set measuring real episodes. Nothing is connected until it is asked for.
  const SOUND_KEY = "ztv-sound-mode";
  const SOUND_MODES = {
    voices: { bass: [180, -4], voice: 5, squeeze: [-32, 18, 3.5, 0.005, 0.25], level: -4 },
    night: { bass: [120, -6], voice: 2, squeeze: [-45, 12, 8, 0.003, 0.4], level: -5 }
  };
  let sound = null;
  function soundMode() {
    try { const mode = localStorage.getItem(SOUND_KEY); return SOUND_MODES[mode] ? mode : "normal"; } catch (error) { return "normal"; }
  }
  // Safari plays HLS outside the reach of these tools, and a TV has its own.
  function canShapeSound() {
    const agent = navigator.userAgent;
    return Boolean(window.AudioContext) && !(/AppleWebKit/.test(agent) && !/Chrome|Chromium/.test(agent))
      && !document.documentElement.classList.contains("ztv-tv") && !isCasting();
  }
  // A video from another site that does not allow it would go silent for good once
  // connected. Its picture is refused by the same rule, so that is asked first.
  function soundIsOpen(video) {
    if (!(video?.readyState >= 2)) return false;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const pen = canvas.getContext("2d");
      pen.drawImage(video, 0, 0, 1, 1);
      pen.getImageData(0, 0, 1, 1);
      return true;
    } catch (error) { return false; }
  }

  function buildSound(context, mode) {
    const { bass, voice, squeeze, level } = SOUND_MODES[mode];
    const filter = (type, frequency, gain) => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = frequency;
      node.Q.value = 0.7;
      node.gain.value = gain;
      return node;
    };
    const compressor = (...values) => {
      const node = context.createDynamicsCompressor();
      ["threshold", "knee", "ratio", "attack", "release"].forEach((name, i) => { node[name].value = values[i]; });
      return node;
    };
    const gain = context.createGain();
    gain.gain.value = 10 ** (level / 20);
    const nodes = [filter("lowshelf", ...bass), filter("peaking", 2500, voice), compressor(...squeeze), gain, compressor(-3, 0, 20, 0.001, 0.1)];
    nodes.reduce((from, to) => from.connect(to));
    return nodes;
  }

  function connectSound() {
    const { context, source, before, after } = sound;
    const mode = soundMode();
    if (sound.mode === mode) return;
    sound.mode = mode;
    source.disconnect();
    before.disconnect();
    sound.nodes.at(-1)?.disconnect();
    sound.nodes = mode === "normal" ? [] : buildSound(context, mode);
    if (!sound.nodes.length) { source.connect(context.destination); return; }
    source.connect(before);
    before.connect(sound.nodes[0]);
    sound.nodes.at(-1).connect(after);
  }

  // The viewer's volume comes before all this, and low it would leave nothing to even
  // out: it is undone on the way in and put back on the way out.
  function followVolume() {
    if (!sound?.source) return;
    const volume = Math.max(0.05, art?.video?.volume ?? 1);
    sound.before.gain.value = 1 / volume;
    sound.after.gain.value = volume;
  }

  function startSound(asked = false) {
    const video = art?.video;
    if (sound?.source) { connectSound(); return; }
    if (sound || soundMode() === "normal" || !canShapeSound()) return;
    if (!soundIsOpen(video)) {
      if (asked) art.notice.show = tr("This server does not allow changing the sound.", "Este servidor no permite cambiar el sonido.");
      return;
    }
    let context;
    try { context = new AudioContext(); } catch (error) { return; }
    const mine = sound = { context, source: null, nodes: [], mode: "" };
    // A browser may keep it asleep until the page is touched, and a video connected to
    // it then would be silent: it is connected only once it runs.
    const wake = () => {
      if (sound !== mine) return;
      if (context.state !== "running") { context.resume().catch(() => {}); return; }
      if (mine.source || art?.video !== video || !soundIsOpen(video)) return;
      mine.source = context.createMediaElementSource(video);
      mine.before = context.createGain();
      mine.after = context.createGain();
      mine.after.connect(context.destination);
      followVolume();
      connectSound();
    };
    context.onstatechange = wake;
    const touches = ["pointerup", "keydown"];
    touches.forEach((name) => document.addEventListener(name, wake, true));
    video.addEventListener("playing", wake);
    video.addEventListener("volumechange", followVolume);
    mine.stop = () => {
      touches.forEach((name) => document.removeEventListener(name, wake, true));
      video.removeEventListener("playing", wake);
      video.removeEventListener("volumechange", followVolume);
      context.onstatechange = null;
      context.close().catch(() => {});
    };
    wake();
  }

  function setSoundMode(mode) {
    try { localStorage.setItem(SOUND_KEY, mode); } catch (error) { /* Only for this visit. */ }
    startSound(true);
  }

  function wireSound() {
    playerCleanups.push(() => { sound?.stop(); sound = null; });
    if (soundMode() === "normal") return;
    const begin = () => { if (art?.video?.readyState >= 2) { art.off("video:playing", begin); startSound(); } };
    art.on("video:playing", begin);
  }

  function firstParam(...keys) {
    for (const key of keys) {
      const value = params.get(key);
      if (value) return value;
    }
    return "";
  }

  function waitForLibraries() {
    // ArtPlayer is a preceding deferred script. Only HLS needs the extra decoder.
    if (!window.Artplayer) return Promise.reject(new Error("ArtPlayer unavailable"));
    if (!sourceIsHls || window.Hls) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const timer = setTimeout(() => reject(new Error("HLS timeout")), 10000);
      script.onload = script.onerror = () => {
        clearTimeout(timer);
        if (window.Hls) resolve();
        else reject(new Error("HLS unavailable"));
      };
      const library = document.querySelector('meta[name="ztv-hls-script"]');
      script.src = library.content;
      if (library.dataset?.integrity) {
        script.integrity = library.dataset.integrity;
        script.crossOrigin = "anonymous";
      }
      document.head.appendChild(script);
    });
  }

  function playerIcons() {
    const icon = body => '<svg class="ztv-glyph" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>';
    const play = icon('<path fill="currentColor" stroke="none" d="M6 4.9a1.7 1.7 0 0 1 2.6-1.45l12 7.1a1.68 1.68 0 0 1 0 2.9l-12 7.1A1.7 1.7 0 0 1 6 19.1Z"/>');
    const speaker = '<path fill="currentColor" stroke-width="1.3" d="M2.5 9h4L12 4.5v15L6.5 15h-4Z"/>';
    return {
      state: play, play,
      loading: '<svg class="ztv-ring" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="20"/><circle cx="24" cy="24" r="20" pathLength="100"/></svg>',
      pause: icon('<path stroke-width="4.3" d="M7.5 5.5v13m9-13v13"/>'),
      volume: icon(speaker + '<path d="M15.5 8a5.8 5.8 0 0 1 0 8M18.5 5a10 10 0 0 1 0 14"/>'),
      volumeClose: icon(speaker + '<path d="m16 9 6 6m0-6-6 6"/>'),
      pip: icon('<rect x="2" y="4" width="20" height="16" rx="3"/><rect x="11" y="11" width="8" height="6" rx="1" fill="currentColor" stroke="none"/>'),
      fullscreenOn: icon('<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>'),
      fullscreenOff: icon('<path d="M9 4v5H4m16 0h-5V4M4 15h5v5m6 0v-5h5"/>'),
      setting: icon('<path d="M9.5 4.8 10.2 2h3.6l.7 2.8 2.4 1.4 2.8-.8 1.8 3.2-2.1 2v2.8l2.1 2-1.8 3.2-2.8-.8-2.4 1.4-.7 2.8h-3.6l-.7-2.8-2.4-1.4-2.8.8-1.8-3.2 2.1-2v-2.8l-2.1-2 1.8-3.2 2.8.8Z"/><circle cx="12" cy="12" r="3.4"/>'),
      arrowRight: icon('<path d="m10 6 6 6-6 6"/>'),
      playbackRate: icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
      aspectRatio: icon('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 11V9h3m6 6h3v-2"/>')
    };
  }

  function seekIcon(forward) {
    const transform = forward ? 'translate(28 0) scale(-1 1)' : '';
    return '<svg class="ztv-glyph ztv-skip-icon" viewBox="0 0 28 28" aria-hidden="true">'
      + '<path transform="' + transform + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M13 1.8 9.4 5l3.6 3.2M10 5.1A10.4 10.4 0 1 1 4 12"/>'
      + '<path fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" d="m9.1 14 1.8-1.5v6m5.6-6.1c-2.7 0-2.7 6.2 0 6.2s2.7-6.2 0-6.2Z"/></svg>';
  }

  // On compact screens the transport belongs under the thumbs, separate from
  // the timeline. Use the same seek, casting and recovery paths as the bar.
  function mountTouchTransport() {
    const root = art.template.$player;
    const transport = document.createElement("div");
    transport.className = "ztv-transport";
    transport.setAttribute("role", "group");
    transport.setAttribute("aria-label", tr("Playback", "Reproducción"));
    const icons = playerIcons();
    const button = (label, html, press) => {
      const el = document.createElement("button");
      el.type = "button";
      el.setAttribute("aria-label", label);
      el.innerHTML = html;
      el.addEventListener("click", event => {
        event.stopPropagation();
        press();
        showPlayerControls();
      });
      transport.appendChild(el);
      return el;
    };
    button(tr("Rewind 10 seconds", "Retroceder 10 segundos"), seekIcon(false), () => seekBy(-10));
    const center = button(tr("Play", "Reproducir"), icons.play, () => {
      if (art.video.paused) art.video.play().catch(() => showPlayerControls());
      else art.video.pause();
    });
    center.className = "ztv-transport-play";
    button(tr("Forward 10 seconds", "Avanzar 10 segundos"), seekIcon(true), () => seekBy(10));
    root.appendChild(transport);
    const update = () => {
      const paused = art.video.paused;
      const label = paused ? tr("Play", "Reproducir") : tr("Pause", "Pausar");
      center.setAttribute("aria-label", label);
      center.innerHTML = paused ? icons.play : icons.pause;
      root.querySelector(".art-control-playAndPause")?.setAttribute("aria-label", label);
    };
    art.on("video:play", update);
    art.on("video:pause", update);
    update();
    const rate = root.querySelector(".ztv-rate");
    const syncRate = () => {
      if (rate) rate.textContent = (art.video.playbackRate || 1) + "×";
    };
    art.on("video:ratechange", syncRate);
    syncRate();
  }

  function initPlayer() {
    destroyPlayer();
    hideError();
    showLoading();
    recoveryCount = 0;
    networkRecoveryCount = 0;
    mediaRecoveryCount = 0;
    playbackHasStarted = false;
    playbackFailureReported = false;
    seekRecoveryUntil = 0;
    lastProgressPosition = -1;
    healthLastPosition = -1;
    healthLastProgressAt = 0;
    rebufferStartedAt = 0;
    rebufferHistory = [];
    armStartupWatchdog();

    const mseResume = megaLink || (startAt > 0 && progressiveMseEligible(sourceUrl));
    const type = mseResume ? "zenkai-mse" : streamType(sourceUrl, params.get("type"));
    const subtitleConfig = buildSubtitleConfig();
    const playerOptions = {
      container: elements.player,
      url: sourceUrl,
      type,
      title,
      poster,
      theme: "#8f6bff",
      lang: SPANISH ? "es" : "en",
      i18n: { [SPANISH ? "es" : "en"]: controlTexts() },
      icons: playerIcons(),
      volume: 0.8,
      autoplay: sourceIsHls || !startAt || !HTMLVideoElement.prototype.requestVideoFrameCallback,
      preload: "auto",
      muted: false,
      pip: true,
      autoSize: false,
      autoMini: false,
      screenshot: false,
      // The gear is a control of our own (ztv-more): one panel for every screen.
      setting: false,
      loop: false,
      flip: true,
      playbackRate: true,
      aspectRatio: true,
      fullscreen: true,
      // Web fullscreen ("fill screen") removed: it only stretches the video inside
      // the page, which on this layout looks almost identical to real fullscreen
      // and confused the two buttons sitting next to each other. Chromecast takes
      // its place on the right of the control bar.
      fullscreenWeb: false,
      hotkey: true,
      mutex: true,
      playsInline: true,
      // Chromium owns Chromecast through the control below. Enabling ArtPlayer's
      // native remote-playback control there exposes a second device route and can
      // make the same receiver appear twice. Keep AirPlay only where it is native.
      airplay: /\bSafari\//i.test(navigator.userAgent)
        && !/\b(?:Chrome|CriOS|Edg|OPR|Android)\b/i.test(navigator.userAgent),
      lock: true,
      fastForward: true,
      autoOrientation: true,
      customType: {
        m3u8(video, url) {
          loadHls(video, url);
        },
        "zenkai-mse"(video, url) {
          if (art && art.video !== video) return;
          if (!startProgressiveMse(video, url, startAt, { megaLink })) {
            if (megaLink) return reportPlaybackStall("share-unsupported", 0);
            video.src = url;
            primeProgressivePosition(video, startAt);
          }
        }
      }
    };
    playerOptions.controls = [
      {
        name: "rewind-10",
        position: "left",
        index: 12,
        html: seekIcon(false),
        tooltip: tr("Rewind 10 seconds", "Retroceder 10 segundos"),
        click: (_component, event) => {
          event.stopPropagation();
          seekBy(-10);
        }
      },
      {
        name: "forward-10",
        position: "left",
        index: 14,
        html: seekIcon(true),
        tooltip: tr("Forward 10 seconds", "Avanzar 10 segundos"),
        click: (_component, event) => {
          event.stopPropagation();
          seekBy(10);
        }
      }
    ];
    if (hasNextEpisode || isEmbeddedPlayer) {
      playerOptions.controls.push({
        name: "next-episode",
        position: "left",
        index: 16,
        html: '<svg class="ztv-glyph" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 5.8a1.4 1.4 0 0 1 2.2-1.15l10 6.2a1.35 1.35 0 0 1 0 2.3l-10 6.2A1.4 1.4 0 0 1 4 18.2Z"/><path stroke="currentColor" stroke-width="2.6" stroke-linecap="round" d="M19 5.5v13"/></svg>',
        tooltip: tr("Next episode", "Siguiente episodio"),
        click: (_component, event) => {
          event.stopPropagation();
          requestNextEpisode();
        }
      });
    }
    playerOptions.controls.push({
      name: "ztv-signature", position: "right", index: 1,
      html: '<img class="ztv-signature" src="/logo-wordmark-480.webp" alt="ZenkaiTV">'
    });
    playerOptions.controls.push({
      name: "ztv-episodes", position: "right", index: 16,
      html: SHELF_ICONS.episodes,
      tooltip: tr("Episodes", "Episodios"),
      click: (_component, event) => {
        event.stopPropagation();
        toggleShelf();
      }
    });
    playerOptions.controls.push({
      name: "ztv-rate", position: "right", index: 18,
      html: '<span class="ztv-rate">1×</span>',
      tooltip: tr("Playback speed", "Velocidad"),
      click: (control, event) => {
        event.stopPropagation();
        if (optionsSheetOpen() && sheet.shortcut) closeOptionsSheet();
        else openOptionsSheet("speed");
      }
    });
    // The gear, on every screen: it opens the options (openOptionsSheet).
    playerOptions.controls.push({
      name: "ztv-more",
      position: "right",
      index: 35,
      html: playerOptions.icons.setting,
      tooltip: tr("Options", "Opciones"),
      click: (_component, event) => {
        event.stopPropagation();
        toggleOptionsSheet();
      }
    });
    if (subtitleConfig) playerOptions.subtitle = subtitleConfig;

    // How long the control bar lingers after the last interaction. ArtPlayer's
    // default is 3000ms, which is what made the volume feel slow to go away -
    // the panel itself is hover-driven and fades in 200ms, so the wait was
    // always the bar it sits in. Measured: opacity held at 1 until ~2700ms.
    // 1800ms is noticeably quicker while still leaving time to move between
    // controls. Static, so it must be set before the instance is constructed.
    window.Artplayer.CONTROL_HIDE_TIME = 1800;

    // Development logging. The lifecycle chatter is localhost-only; real failures
  // always reach console.error, because a silently swallowed Cast error is what
  // made this impossible to diagnose in the first place.
  // Cast tracing. Localhost always, and on the real site when it is asked for -
  // ?castdebug=1 on the page, or localStorage ztv:cast-debug=1, which survives the
  // navigations a Cast test involves. This gate is why the v683 instrumentation
  // produced no evidence on the one device that could produce it: every
  // RemotePlayer listener and every media-session sample ran on zenkaitv.com and
  // printed nothing, so the real-device test came back with nothing to read.
  const CAST_DEV = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname)
    || params.get("castdebug") === "1"
    || (() => { try { return localStorage.getItem("ztv:cast-debug") === "1"; } catch (error) { return false; } })();
  const CAST_SDK = "https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1";
  let castInitState = "idle";
  let castInitStarted = false;
  let castReceiverAppId = "";
  // Media-load telemetry, surfaced through snapshot() so a failure can be read
  // out of DevTools instead of being reconstructed from console scrollback.
  let castLoadCalled = false;
  let castLoadResult = "not-called";
  let castLoadError = null;
  let castLastUrlType = "";
  let castLastContentType = "";
  // HLS packaging, and the Cast fields derived from it. Set only on real evidence.
  let castHlsPackaging = "";
  let castHlsSegmentFormat = "";
  let castHlsVideoSegmentFormat = "";
  // Receiver-side truth, filled in by the RemotePlayer listeners below.
  let remotePlayer = null;
  let remoteController = null;
  let lastReceiverIdleReason = null;
  let lastReceiverMediaError = null;
  let mediaSessionSeenAt = null;
  // Codec compatibility for the CURRENTLY SELECTED source. We never substitute a
  // different provider - if the chosen one cannot be decoded by the receiver we
  // say so and leave the choice to the viewer.
  let castDetectedCodec = "";
  let castCodecMethod = "";
  let castCodecResult = "not-run";
  let castBlockedForCodec = false;
  const castCodecCache = new Map();

  // A Cast load that the receiver ACCEPTS can still never play. On the Hisense
  // 65U8K the Default Media Receiver took an AV1 fMP4/CMAF ladder, resolved
  // loadMedia() successfully, and then sat on its loading screen indefinitely -
  // no error, no state change, nothing for the sender to react to. Treating the
  // resolved promise as success is what left the TV stuck forever, so every
  // attempt is now watched against a deadline and abandoned if it never reaches
  // real playback.
  //
  // 15s is deliberately generous: a cold manifest + init segment + first media
  // segment measures 2-4s in the browser, so this leaves roughly 4x headroom for
  // a TV on wifi while still being a wait somebody will actually sit through. A
  // receiver that reports IDLE/ERROR is abandoned at once rather than waiting the
  // clock out.
  const CAST_PLAYBACK_DEADLINE_MS = 15000;
  const CAST_AV1_FALLBACK_DEADLINE_MS = 6500;
  const CAST_PLAYBACK_PROGRESS_SECONDS = 0.15;
  const CAST_PLAYBACK_CONFIRM_SECONDS = 3;
  const CAST_PLAYBACK_STALL_GRACE_MS = 3200;
  // The parent frame owns the source list. If it does not answer in this long we
  // cast the source we were opened with and nothing else, which is exactly the
  // old behaviour - the ladder is an enhancement, never a prerequisite.
  const CAST_CANDIDATE_REPLY_MS = 7000;
  // Bumped per attempt. Every async watcher captures it and bails the moment it
  // no longer matches, so a late callback from an abandoned attempt can never
  // resolve, abort or report on behalf of the current one.
  let castAttemptSeq = 0;
  let castAttempts = [];
  let castCandidatesCache = null;
  let castLadderRunning = false;
  let castSessionStopping = false;
  let castPlaybackConfirmed = false;

  function castLog(...parts) {
    if (CAST_DEV) console.log("[Cast]", ...parts);
  }

  // Enum values are read back OFF the live SDK rather than hardcoded, so these
  // names always match whatever framework version gstatic actually served.
  function enumName(namespace, value) {
    try {
      for (const [key, candidate] of Object.entries(namespace || {})) {
        if (candidate === value) return key;
      }
    } catch (error) { /* fall through */ }
    return String(value);
  }

  function castContext() {
    try { return window.cast?.framework?.CastContext?.getInstance?.() || null; }
    catch (error) { return null; }
  }

  function castStateNow() {
    const ctx = castContext();
    if (!ctx) return "NO_SDK";
    try { return enumName(window.cast.framework.CastState, ctx.getCastState()); }
    catch (error) { return "UNKNOWN"; }
  }

  function sessionStateNow() {
    const ctx = castContext();
    if (!ctx) return "NO_SDK";
    try { return enumName(window.cast.framework.SessionState, ctx.getSessionState()); }
    catch (error) { return "UNKNOWN"; }
  }

  castHooks = {
    state(event) {
      const name = enumName(window.cast.framework.CastState, event.castState);
      castLog("state:", name);
      syncCastControl(name);
    },
    session(event) {
      const name = enumName(window.cast.framework.SessionState, event.sessionState);
      castLog("session:", name);
      if (name === "SESSION_STARTED" || name === "SESSION_RESUMED") {
        castSessionStopping = false;
        initRemotePlayer();
        window.setTimeout(() => {
          captureReceiverStatus();
          syncCastControl(castStateNow());
          if (castHandoffPending) continueCastHandoff();
          // The launcher only opens the session; what plays on it is ours. A
          // session that was merely rejoined keeps whatever the TV is showing.
          else if (name === "SESSION_STARTED") void loadCastMedia();
          else adoptCastMedia();
        }, 0);
      } else if (name === "SESSION_ENDING") {
        castSessionStopping = true;
      } else if (name === "SESSION_ENDED") {
        // Cancel any in-flight media watcher without disconnecting a newer
        // session that may already be starting.
        const wasPlaying = castPlaybackConfirmed;
        castSessionStopping = false;
        castPlaybackConfirmed = false;
        castAttemptSeq++;
        castLadderRunning = false;
        lastReceiverIdleReason = null;
        lastReceiverMediaError = null;
        mediaSessionSeenAt = null;
        syncCastControl(castStateNow());
        keepPositionAfterCast(wasPlaying);
      }
    }
  };

  // Loaded ONCE, and __onGCastApiAvailable is defined BEFORE the script tag is
  // added - that is the contract the sender SDK documents, and doing it the other
  // way round (which the plugin did, on click) means the callback can be missed
  // entirely and nothing ever knows whether a receiver exists.
  function initCastFramework() {
    if (!window.isSecureContext || !window.chrome || /\b(?:Firefox|OPR)\//i.test(navigator.userAgent)) {
      castInitState = "unsupported-browser";
      castLog("unsupported browser or insecure context - not loading the SDK");
      return;
    }

    const configureContext = () => {
      if (!window.cast?.framework) {
        castInitState = "framework-missing";
        console.error("[Cast] cast.framework missing despite loadCastFramework=1");
        return;
      }
      castLog("framework available");
      castLog("initialization starting");
      try {
        castReceiverAppId = window.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID;
        const ctx = window.cast.framework.CastContext.getInstance();
        // setOptions and framework listeners are document singletons. initPlayer()
        // can run again after Retry/source recovery; registering them each time is
        // what produced duplicate receiver entries in Chrome's chooser.
        if (!window.__ZENKAI_CAST_CONTEXT_CONFIGURED__) {
          ctx.setOptions({
            receiverApplicationId: castReceiverAppId,
            autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED
          });
          // Registered once per document, but initPlayer() can run again: the hooks
          // always belong to the player that is on screen.
          ctx.addEventListener(window.cast.framework.CastContextEventType.CAST_STATE_CHANGED, (event) => castHooks?.state(event));
          ctx.addEventListener(window.cast.framework.CastContextEventType.SESSION_STATE_CHANGED, (event) => castHooks?.session(event));
          window.__ZENKAI_CAST_CONTEXT_CONFIGURED__ = true;
        }
        initRemotePlayer();
        castInitState = "ready";
        castLog("initialization complete", { receiverApplicationId: castReceiverAppId, castState: castStateNow() });
        syncCastControl(castStateNow());
        syncCastView();
        // A frame opened for the next episode while the TV was playing: an
        // already-joined session can take it straight away.
        continueCastHandoff();
      } catch (error) {
        castInitState = "init-failed";
        console.error("[Cast] initialization failed", error);
      }
    };

    if (window.cast?.framework && window.chrome?.cast?.media) {
      castInitStarted = true;
      configureContext();
      return;
    }
    if (castInitStarted) return;
    castInitStarted = true;
    castInitState = "loading-sdk";

    const existingScript = document.querySelector("script[data-zenkai-cast-sdk]");
    if (existingScript) {
      existingScript.addEventListener("load", () => configureContext(), { once: true });
      return;
    }

    window.__onGCastApiAvailable = (available, reason) => {
      castLog("SDK callback received", { available, reason });
      if (!available) {
        castInitState = "sdk-unavailable";
        console.error("[Cast] SDK reported unavailable", { reason });
        return;
      }
      configureContext();
    };
    const script = document.createElement("script");
    script.src = CAST_SDK;
    script.async = true;
    script.dataset.zenkaiCastSdk = "1";
    script.onerror = () => {
      castInitState = "sdk-load-error";
      console.error("[Cast] failed to load", CAST_SDK, "- check CSP script-src allows www.gstatic.com");
    };
    document.head.appendChild(script);
  }

  // The button stays in the bar wherever the browser can cast, also while no TV
  // answers: one that comes and goes reads as missing. player.css overrides the
  // launcher's own hiding.
  function syncCastControl(stateName) {
    const control = art?.template?.$player?.querySelector?.(".art-control-chromecast");
    if (!control) return;
    control.classList.toggle("is-cast-available", Boolean(stateName) && stateName !== "NO_SDK");
  }

  // <google-cast-launcher> opens Chrome's own Cast dialog: device list, playback
  // controls and Stop all live there. This runs just before it handles a click.
  function onCastLauncherClick(event) {
    if (castStateNow() === "NO_DEVICES_AVAILABLE" && art) {
      art.notice.show = tr("No TV found yet. Check that it is on and on the same Wi-Fi as this device.", "No encuentro ninguna tele. Mira que esté encendida y en la misma wifi que este dispositivo.");
    }
    // Resolve the ladder and inspect the selected manifest while the dialog is
    // open, so choosing a TV is not followed by seconds of a blank screen.
    void Promise.allSettled([
      requestCastCandidates(),
      detectCastVideoCodec(castMediaUrl(), castContentType())
    ]);
    // Rejoined a session that is showing something else: the first press puts
    // THIS episode on the TV. After that the launcher is entirely Chrome's.
    if (castSession() && !castPlaybackConfirmed && !castLadderRunning && !castLoadCalled) {
      event.stopPropagation();
      event.preventDefault();
      castLog("reusing current session");
      void loadCastMedia();
    }
  }

  function mountCastLauncher(control) {
    const launcher = document.createElement("google-cast-launcher");
    launcher.tabIndex = 0;
    launcher.setAttribute("role", "button");
    launcher.setAttribute("aria-label", tr("Cast to a device", "Enviar a la tele"));
    control.addEventListener("click", onCastLauncherClick, { capture: true });
    launcher.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      launcher.click();
    });
    control.append(launcher);
  }

  // Stage 3. A failure here is about the MEDIA, never about discovery.
  // What the receiver is being asked to fetch. Extension alone is unreliable here
  // (our proxy path has none), so the declared stream type wins when we have it.
  function classifyCastUrl(url, typeHint = "") {
    if (!url) return "NONE";
    if (/^blob:/i.test(url)) return "BLOB";
    if (/^data:/i.test(url)) return "DATA";
    if (/^file:/i.test(url)) return "FILE";
    try {
      const parsed = new URL(url);
      // A Chromecast is a SEPARATE DEVICE. It resolves these against itself, not
      // against this machine, so they can never work no matter how correct the
      // rest of the request is.
      if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?)$/i.test(parsed.hostname)) return "LOCAL";
    } catch (error) { return "OTHER"; }
    if (/mpegurl/i.test(typeHint) || streamType(url, typeHint) === "m3u8") return "HLS";
    let probe = url;
    try {
      probe = new URL(url, window.location.origin).searchParams.get("url") || url;
    } catch (error) { /* use the candidate URL */ }
    const clean = probe.split("?")[0].split("#")[0].toLowerCase();
    if (clean.endsWith(".m3u8")) return "HLS";
    if (clean.endsWith(".mpd")) return "DASH";
    if (clean.endsWith(".mp4") || clean.endsWith(".m4v")) return "MP4";
    return "OTHER";
  }

  // The upstream the proxy is fronting, when there is one.
  function castUpstreamUrl() {
    try { return new URL(castSourceUrl, window.location.origin).searchParams.get("url") || ""; }
    catch (error) { return ""; }
  }

  // Host only - never the full URL, which can carry signed parameters.
  function castSourceLabel() {
    try {
      const upstream = castUpstreamUrl();
      if (upstream) return new URL(upstream).host + " (via /api/source)";
      return new URL(castMediaUrl()).host;
    } catch (error) { return "unknown"; }
  }

  // fourCC names in an fMP4 init segment. Video only - mp4a/ec-3 are audio and
  // must not decide the verdict.
  function codecFromFourCC(bytes) {
    let ascii = "";
    const limit = Math.min(bytes.length, 32768);
    for (let i = 0; i < limit; i++) {
      const b = bytes[i];
      ascii += (b > 31 && b < 127) ? String.fromCharCode(b) : ".";
    }
    if (ascii.includes("av01")) return "AV1";
    if (ascii.includes("hvc1") || ascii.includes("hev1")) return "HEVC";
    if (ascii.includes("avc1") || ascii.includes("avc3")) return "H.264";
    if (ascii.includes("vp09")) return "VP9";
    return "";
  }

  function av1CodecStringFromBytes(bytes) {
    const limit = Math.min(bytes.length - 6, 32768);
    for (let i = 0; i < limit; i++) {
      if (bytes[i] !== 0x61 || bytes[i + 1] !== 0x76 || bytes[i + 2] !== 0x31 || bytes[i + 3] !== 0x43) continue;
      // ISO/IEC 14496-15 AV1CodecConfigurationRecord: marker/version, then
      // profile+level, then tier+bit-depth flags. The short RFC 6381 spelling is
      // enough for a Cast HLS master playlist and avoids guessing the decoder.
      const profileAndLevel = bytes[i + 5];
      const tierAndDepth = bytes[i + 6];
      const profile = (profileAndLevel >> 5) & 0x07;
      const level = profileAndLevel & 0x1f;
      const tier = (tierAndDepth & 0x80) ? "H" : "M";
      const bitDepth = (tierAndDepth & 0x20) ? 12 : ((tierAndDepth & 0x40) ? 10 : 8);
      return `av01.${profile}.${String(level).padStart(2, "0")}${tier}.${String(bitDepth).padStart(2, "0")}`;
    }
    return "";
  }

  function codecFromCodecsAttribute(value) {
    const v = String(value || "").toLowerCase();
    if (v.includes("av01")) return "AV1";
    if (v.includes("hvc1") || v.includes("hev1")) return "HEVC";
    if (v.includes("avc1") || v.includes("avc3")) return "H.264";
    if (v.includes("vp09")) return "VP9";
    return "";
  }

  // Audio is reported, never acted on. It is here so a failed cast can say what
  // the receiver was asked to decode on both tracks instead of only the video.
  function audioCodecFrom(text) {
    const v = String(text || "").toLowerCase();
    if (v.includes("mp4a")) return "AAC";
    if (v.includes("ec-3") || v.includes("ec3")) return "E-AC3";
    if (v.includes("ac-3") || v.includes("ac3")) return "AC3";
    if (v.includes("opus")) return "Opus";
    if (v.includes("fLaC") || v.includes("flac")) return "FLAC";
    return "";
  }

  // Every probe below runs BEFORE loadMedia, while the TV already sits on the
  // launched receiver screen. An unbounded fetch here is indistinguishable from a
  // stuck cast: the loading screen stays up and loadMedia is never even called.
  // So all of them are bounded, and a slow probe degrades to "UNKNOWN" rather
  // than to a hang.
  const CAST_PROBE_TIMEOUT_MS = 6000;
  function castFetch(url, init) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CAST_PROBE_TIMEOUT_MS);
    // The source proxy gives immutable segments and VOD manifests bounded cache
    // lifetimes. Let the sender warm those responses for the receiver instead of
    // forcing an identical second origin request immediately afterwards.
    return fetch(url, { cache: "default", ...init, signal: controller.signal })
      .finally(() => window.clearTimeout(timer));
  }

  async function detectHlsPackaging(text, url) {
    if (/#EXT-X-MAP/.test(text)) return { packaging: "FMP4", how: "EXT-X-MAP present" };
    const segLine = text.split("\n").find((l) => l.trim() && !l.startsWith("#"));
    if (!segLine) return { packaging: "UNKNOWN", how: "no segment lines" };
    let probe = segLine.trim();
    try {
      const abs = new URL(probe, url);
      probe = abs.searchParams.get("url") || abs.pathname;
    } catch (error) { /* use the raw line */ }
    const clean = String(probe).split("?")[0].split("#")[0].toLowerCase();
    if (clean.endsWith(".ts")) return { packaging: "MPEG2_TS", how: ".ts segment extension" };
    if (clean.endsWith(".m4s") || clean.endsWith(".mp4")) return { packaging: "FMP4", how: "fMP4 segment extension" };
    // The AnimeAV1 CDN names segments .html, so extension proves nothing - look.
    try {
      const segRes = await castFetch(new URL(segLine.trim(), url).href);
      if (!segRes.ok) return { packaging: "UNKNOWN", how: `segment HTTP ${segRes.status}` };
      const head = new Uint8Array((await segRes.arrayBuffer()).slice(0, 16));
      if (head[0] === 0x47) return { packaging: "MPEG2_TS", how: "0x47 TS sync byte" };
      const box = String.fromCharCode(head[4], head[5], head[6], head[7]);
      if (box === "styp" || box === "ftyp") return { packaging: "FMP4", how: `ISO-BMFF ${box} box` };
      return { packaging: "UNKNOWN", how: "segment head matched nothing" };
    } catch (error) {
      return { packaging: "UNKNOWN", how: "segment probe failed" };
    }
  }

  // Reads the media itself rather than trusting the provider name. Cheapest
  // reliable evidence first: a master playlist states CODECS outright, and an
  // fMP4 rendition names it in an init segment that is a couple of KB - far less
  // than pulling a 3MB media segment.
  async function detectCastVideoCodec(url, typeHint = "") {
    const key = `${segmentsEpisodeKey}|${typeHint}|${url}`;
    const cached = castCodecCache.get(key);
    if (cached) return cached;
    const out = {
      codec: "UNKNOWN", method: "not determined",
      codecString: "",
      audioCodec: "UNKNOWN",
      packaging: "UNKNOWN", packagingHow: "not determined",
      // A receiver treats a playlist with no ENDLIST and no PLAYLIST-TYPE as live.
      hasEndlist: null, playlistType: null
    };
    try {
      // A direct MP4 has no HLS manifest to inspect. Fetching it as text would
      // pull the whole episode through the Vercel proxy before Cast even starts.
      // The receiver can inspect the MP4 container itself, so leave it unknown.
      const declaredHls = /mpegurl/i.test(typeHint)
        || streamType(url, typeHint) === "m3u8"
        || castContentTypeFor(url, typeHint) === "application/x-mpegurl";
      if (!declaredHls) {
        out.method = "direct media; receiver inspects container";
        castCodecCache.set(key, out);
        return out;
      }
      const res = await castFetch(url);
      if (!res.ok) {
        out.method = `manifest HTTP ${res.status}`;
        return out;   // transient, not cached
      }
      const text = await res.text();
      const streamInf = text.match(/#EXT-X-STREAM-INF:[^\n]*/);
      if (streamInf) {
        const declared = (streamInf[0].match(/CODECS="([^"]+)"/i) || [])[1];
        const codec = codecFromCodecsAttribute(declared);
        if (codec) {
          out.codec = codec;
          out.codecString = declared || "";
          out.audioCodec = audioCodecFrom(declared) || "UNKNOWN";
          out.method = "HLS EXT-X-STREAM-INF CODECS";
          // FOLLOW the variant. Returning UNKNOWN here - which is what v683 did -
          // meant that for any ladder whose master playlist declares CODECS, the
          // fMP4 description was never attached at all: the whole point of that
          // change was skipped on exactly the streams most likely to need it, and
          // the receiver went back to parsing CMAF as MPEG-TS. One extra request
          // buys a real answer instead of a guess.
          const variantUri = (text.match(/#EXT-X-STREAM-INF:[^\n]*\n([^#\n][^\n]*)/) || [])[1];
          if (variantUri) {
            try {
              const variantUrl = new URL(variantUri.trim(), url).href;
              const variantRes = await castFetch(variantUrl);
              if (variantRes.ok) {
                const variantText = await variantRes.text();
                const pack = await detectHlsPackaging(variantText, variantUrl);
                out.packaging = pack.packaging;
                out.packagingHow = `variant: ${pack.how}`;
                // The master carries neither, so read them off the rendition that
                // will actually be played.
                out.hasEndlist = /#EXT-X-ENDLIST/.test(variantText);
                out.playlistType = (variantText.match(/#EXT-X-PLAYLIST-TYPE:(\w+)/) || [])[1] || "(none)";
              } else {
                out.packagingHow = `variant HTTP ${variantRes.status}`;
              }
            } catch (error) {
              out.packagingHow = "variant probe failed";
            }
          } else {
            out.packagingHow = "master playlist declared no variant URI";
          }
          castCodecCache.set(key, out);
          return out;
        }
      }
      const pack = await detectHlsPackaging(text, url);
      out.packaging = pack.packaging;
      out.packagingHow = pack.how;
      out.hasEndlist = /#EXT-X-ENDLIST/.test(text);
      out.playlistType = (text.match(/#EXT-X-PLAYLIST-TYPE:(\w+)/) || [])[1] || "(none)";
      const mapUri = (text.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/) || [])[1];
      if (mapUri) {
        const initRes = await castFetch(new URL(mapUri, url).href);
        if (!initRes.ok) {
          out.method = `init segment HTTP ${initRes.status}`;
          return out;   // transient, not cached
        }
        const initBytes = new Uint8Array(await initRes.arrayBuffer());
        const codec = codecFromFourCC(initBytes);
        // Same bytes, no extra request: the init segment names both tracks.
        let initAscii = "";
        for (let i = 0; i < Math.min(initBytes.length, 32768); i++) {
          const b = initBytes[i];
          initAscii += (b > 31 && b < 127) ? String.fromCharCode(b) : ".";
        }
        out.audioCodec = audioCodecFrom(initAscii) || "UNKNOWN";
        out.codec = codec || "UNKNOWN";
        out.codecString = codec === "AV1" ? av1CodecStringFromBytes(initBytes) : "";
        out.method = codec ? "HLS EXT-X-MAP init segment" : "init segment carried no known fourCC";
        castCodecCache.set(key, out);
        return out;
      }
      out.method = "no CODECS attribute and no EXT-X-MAP";
      castCodecCache.set(key, out);
      return out;
    } catch (error) {
      out.method = "detection failed: " + String(error?.message ?? error).slice(0, 60);
      return out;
    }
  }

  // Receiver-side truth. Without this the only thing we could see was that the
  // media session vanished; these events say WHY.
  function initRemotePlayer() {
    if (remotePlayer || !window.cast?.framework?.RemotePlayer) return;
    try {
      remotePlayer = new window.cast.framework.RemotePlayer();
      remoteController = new window.cast.framework.RemotePlayerController(remotePlayer);
      const E = window.cast.framework.RemotePlayerEventType;
      const report = (name) => () => {
        castLog("remote player", {
          event: name,
          isConnected: remotePlayer.isConnected,
          isMediaLoaded: remotePlayer.isMediaLoaded,
          playerState: remotePlayer.playerState,
          currentTime: remotePlayer.currentTime,
          duration: remotePlayer.duration
        });
        if (remotePlayer.isMediaLoaded && !mediaSessionSeenAt) mediaSessionSeenAt = "remote player reported loaded";
        captureReceiverStatus();
      };
      // High-frequency changes only refresh progress; they are not logged.
      const follow = () => {
        noteRemoteProgress();
        syncCastView();
        if (castPlaybackConfirmed) syncSkipSegments(Number(remotePlayer.currentTime) || 0);
      };
      for (const key of ["CURRENT_TIME_CHANGED", "IS_PAUSED_CHANGED", "VOLUME_LEVEL_CHANGED", "IS_MUTED_CHANGED"]) {
        if (E?.[key]) remoteController.addEventListener(E[key], follow);
      }
      for (const [key, name] of [["IS_CONNECTED_CHANGED", "IS_CONNECTED_CHANGED"], ["IS_MEDIA_LOADED_CHANGED", "IS_MEDIA_LOADED_CHANGED"], ["PLAYER_STATE_CHANGED", "PLAYER_STATE_CHANGED"], ["MEDIA_INFO_CHANGED", "MEDIA_INFO_CHANGED"], ["DURATION_CHANGED", "DURATION_CHANGED"]]) {
        if (E?.[key]) remoteController.addEventListener(E[key], report(name));
      }
      castLog("remote player instrumented");
    } catch (error) {
      console.warn("[Cast] RemotePlayer instrumentation failed", error);
    }
  }

  // idleReason is the receiver saying why it stopped - ERROR here would mean it
  // took the media and then could not play it.
  function captureReceiverStatus() {
    const media = castMedia();
    if (!media) {
      if (remotePlayer && !remotePlayer.isMediaLoaded) {
        castPlaybackConfirmed = false;
        syncCastView();
      }
      return;
    }
    if (!mediaSessionSeenAt) mediaSessionSeenAt = new Date().toISOString();
    if (media.idleReason) lastReceiverIdleReason = String(media.idleReason);
    // Previously declared, surfaced in snapshot() and never written, so a hard
    // receiver-side failure still reported lastReceiverMediaError: null.
    const reportedError = media.customData?.error || media.error || null;
    if (reportedError) {
      lastReceiverMediaError = {
        code: reportedError.code ?? null,
        detailedErrorCode: reportedError.detailedErrorCode ?? null,
        reason: reportedError.reason ?? null
      };
    }
    const status = media.playerState ? String(media.playerState) : null;
    if (status) castLog("receiver playerState", status, "idleReason", media.idleReason ?? null);
    if (status && enumName(window.chrome?.cast?.media?.PlayerState, status) === "IDLE") {
      const idle = enumName(window.chrome?.cast?.media?.IdleReason, media.idleReason || "");
      const wasPlaying = castPlaybackConfirmed;
      castPlaybackConfirmed = false;
      // Only media that was confirmed playing counts: the ladder handles its own
      // failed attempts and abandons them itself.
      if (wasPlaying && !castLadderRunning && idle === "FINISHED") handleCastFinished();
      else if (wasPlaying && !castLadderRunning && idle === "ERROR") scheduleCastRecovery("receiver error");
      // Stopped from Chrome's own controls while the session stays open.
      else if (wasPlaying && !castLadderRunning && idle === "CANCELLED") keepPositionAfterCast(true);
    }
    syncCastView();
  }

  // Diagnostic only - getMediaSession() does not necessarily appear synchronously,
  // so look again at intervals instead of concluding from one reading.
  function observeMediaSession(tag) {
    const at = [0, 250, 1000, 3000, 5000];
    for (const ms of at) {
      setTimeout(() => {
        const media = castMedia();
        captureReceiverStatus();
        castLog(`mediaSession @${ms}ms (${tag})`, {
          hasMediaSession: Boolean(media),
          playerState: media?.playerState ?? null,
          idleReason: media?.idleReason ?? null,
          remoteIsMediaLoaded: remotePlayer?.isMediaLoaded ?? null,
          remotePlayerState: remotePlayer?.playerState ?? null,
          remoteDuration: remotePlayer?.duration ?? null
        });
      }, ms);
    }
  }

  // Host only, never the query string - these URLs carry signed upstream targets
  // and referer hints that must not reach a console log or a bug report.
  function hostOnly(url) {
    try {
      const parsed = new URL(String(url || ""), window.location.origin);
      const inner = parsed.searchParams.get("url");
      if (inner) {
        try { return `${new URL(inner).hostname} (via ${parsed.pathname})`; }
        catch (error) { return parsed.hostname + parsed.pathname; }
      }
      return parsed.hostname;
    } catch (error) {
      return "(unparseable)";
    }
  }


  // Describes the media to the receiver. hlsSegmentFormat is the AUDIO segment
  // format and hlsVideoSegmentFormat the VIDEO one - they are two different fields
  // for two different tracks. Enum values are read off the live SDK so a build
  // that lacks them describes nothing rather than smuggling in string literals
  // the receiver may reject.
  function buildCastLoadRequest(candidate, detection) {
    let contentUrl = candidate.url;
    // AnimeAV1 serves a media playlist directly. Cast defaults an HLS stream
    // with no master CODECS attribute to H.264, even when its fMP4 init segment
    // actually declares AV1. Ask our proxy for a one-variant Cast-only master so
    // the receiver initializes the decoder that matches the media.
    if (detection.codec === "AV1" && detection.codecString && candidate.contentType === "application/x-mpegurl") {
      try {
        const parsed = new URL(candidate.url, window.location.origin);
        if (parsed.origin === window.location.origin && parsed.pathname === "/api/source") {
          const codecs = `${detection.codecString},mp4a.40.2`;
          parsed.searchParams.set("castCodecs", codecs);
          contentUrl = parsed.href;
        }
      } catch (error) { /* cast the original URL */ }
    }
    const media = new window.chrome.cast.media.MediaInfo(contentUrl, candidate.contentType);
    const SegFmt = window.chrome?.cast?.media?.HlsSegmentFormat;
    const VidFmt = window.chrome?.cast?.media?.HlsVideoSegmentFormat;
    const StreamType = window.chrome?.cast?.media?.StreamType;
    if (StreamType?.BUFFERED) media.streamType = StreamType.BUFFERED;
    castHlsSegmentFormat = "";
    castHlsVideoSegmentFormat = "";
    if (detection.packaging === "FMP4") {
      if (SegFmt?.FMP4) {
        media.hlsSegmentFormat = SegFmt.FMP4;
        castHlsSegmentFormat = String(SegFmt.FMP4);
      }
      if (VidFmt?.FMP4) {
        media.hlsVideoSegmentFormat = VidFmt.FMP4;
        castHlsVideoSegmentFormat = String(VidFmt.FMP4);
      }
    } else if (detection.packaging === "MPEG2_TS") {
      if (SegFmt?.TS) {
        media.hlsSegmentFormat = SegFmt.TS;
        castHlsSegmentFormat = String(SegFmt.TS);
      }
      if (VidFmt?.MPEG2_TS) {
        media.hlsVideoSegmentFormat = VidFmt.MPEG2_TS;
        castHlsVideoSegmentFormat = String(VidFmt.MPEG2_TS);
      }
    }
    try {
      const meta = new window.chrome.cast.media.GenericMediaMetadata();
      const words = castWords();
      meta.title = words.title;
      if (words.detail) meta.subtitle = words.detail;
      // The TV fetches the picture itself, so the address has to be complete.
      if (poster) meta.images = [new window.chrome.cast.Image(new URL(poster, window.location.origin).href)];
      media.metadata = meta;
      // Lets a reloaded page recognise its own episode on the TV.
      media.customData = { zenkaiEpisode: castEpisodeIdentity() };
    } catch (error) {
      console.warn("[Cast] metadata skipped", error);
    }
    let activeTrackIds = [];
    try {
      const text = castTextTracks();
      if (text.tracks.length) {
        media.tracks = text.tracks;
        activeTrackIds = text.active;
      }
    } catch (error) {
      console.warn("[Cast] subtitles skipped", error);
    }
    const request = new window.chrome.cast.media.LoadRequest(media);
    // A recovery or next-episode handoff names its own start; otherwise the TV
    // picks up where this device is.
    const at = castResumeAt != null ? Number(castResumeAt) : Number(art?.video?.currentTime || 0);
    request.currentTime = Number.isFinite(at) && at > 1 ? at : 0;
    if (activeTrackIds.length) request.activeTrackIds = activeTrackIds;
    request.autoplay = true;
    return request;
  }

  // Ask the parent for every source this episode could be cast from. The player
  // frame is opened with ONE src, so without this there is nothing to fall back
  // to. The parent answers from the same list the source picker renders, which is
  // what keeps the adult-source rules intact: a source that could not be picked
  // by hand cannot be reached by casting either.
  function requestCastCandidates() {
    if (castCandidatesCache) return Promise.resolve(castCandidatesCache);
    if (window.parent === window) return Promise.resolve([]);
    return new Promise((resolve) => {
      let done = false;
      const finish = (list) => {
        if (done) return;
        done = true;
        castCandidatesResolve = null;
        castCandidatesCache = Array.isArray(list) ? list : [];
        resolve(castCandidatesCache);
      };
      castCandidatesResolve = finish;
      window.setTimeout(() => finish([]), CAST_CANDIDATE_REPLY_MS);
      try {
        window.parent.postMessage(JSON.stringify({ vcmd: "castCandidates" }), "*");
      } catch (error) {
        finish([]);
      }
    });
  }

  // The ordered list of things to try. The source the viewer actually chose is
  // always first - casting must not silently play a different server than the one
  // on screen - and the rest only exist to rescue a stuck attempt.
  async function castCandidateLadder() {
    const own = {
      label: castSourceLabel() || "selected source",
      url: castMediaUrl(),
      contentType: castContentType()
    };
    const fromParent = await requestCastCandidates();
    // Identity is the UPSTREAM stream, not the proxy URL that wraps it. The frame
    // was opened with one spelling of /api/source?url=... and the parent builds
    // candidates with another (parameter order, a refererHost that is present on
    // one and not the other), so comparing whole URLs let the SAME stream enter
    // the ladder twice - and the duplicate would burn a second full deadline on a
    // source that had already failed.
    const identity = (value) => {
      try {
        const parsed = new URL(String(value || ""), window.location.origin);
        return parsed.searchParams.get("url") || parsed.href;
      } catch (error) {
        return String(value || "");
      }
    };
    const seen = new Set([identity(own.url)]);
    const ladder = [own];
    for (const entry of fromParent) {
      let absolute = "";
      try { absolute = new URL(String(entry?.url || ""), window.location.origin).href; }
      catch (error) { continue; }
      const id = identity(absolute);
      if (!absolute || seen.has(id)) continue;
      seen.add(id);
      ladder.push({
        label: String(entry.label || "alternate source"),
        url: absolute,
        contentType: castContentTypeFor(absolute, entry.type)
      });
    }
    return ladder;
  }

  // Watches what the RECEIVER is doing, which is the only thing that says whether
  // the cast worked. Polled rather than event-driven on purpose: the media session
  // does not exist yet when loadMedia() resolves, so there is nothing to attach an
  // update listener to at the one moment we need to start watching.
  function watchCastPlayback(deadlineMs, token, requestedStartTime = 0) {
    return new Promise((resolve) => {
      const PlayerState = window.chrome?.cast?.media?.PlayerState || {};
      const IdleReason = window.chrome?.cast?.media?.IdleReason || {};
      const startedAt = Date.now();
      // A media session can read IDLE for a moment right after loadMedia resolves,
      // before the receiver has moved on. Failing on that would abandon casts that
      // were about to work, so IDLE only counts once this much has passed - except
      // for idleReason ERROR, which is never transient.
      const IDLE_GRACE_MS = 2000;
      let timer = null;
      let lastState = "";
      const baselineTime = Math.max(0, Number(requestedStartTime) || 0);
      let lastTime = baselineTime;
      let lastProgressAt = 0;
      let pausedSince = 0;
      const CAST_PAUSED_START_MS = 2400;
      const stop = (outcome, detail) => {
        window.clearInterval(timer);
        resolve({ outcome, detail, waitedMs: Date.now() - startedAt, lastState, lastTime });
      };
      timer = window.setInterval(() => {
        if (token !== castAttemptSeq) return stop("superseded", "a newer attempt took over");
        const media = castMedia();
        const rawState = media?.playerState || remotePlayer?.playerState || "";
        const state = rawState ? enumName(PlayerState, rawState) : "";
        const idle = media?.idleReason ? enumName(IdleReason, media.idleReason) : "";
        if (state) lastState = state;
        if (idle) lastReceiverIdleReason = idle;
        const mediaTime = Number(media?.currentTime || 0);
        const remoteTime = Number(remotePlayer?.currentTime || 0);
        const now = Math.max(Number.isFinite(mediaTime) ? mediaTime : 0, Number.isFinite(remoteTime) ? remoteTime : 0);
        const sampledAt = Date.now();
        if (now > lastTime + 0.04) {
          lastTime = now;
          lastProgressAt = sampledAt;
        }
        const clockAdvanced = lastTime >= baselineTime + CAST_PLAYBACK_PROGRESS_SECONDS;
        const playbackActive = state === "PLAYING" || state === "BUFFERING";
        // A one-second AV1 burst is not a successful cast. Both tested receivers
        // can briefly decode the first fragment and then freeze, while continuing
        // to claim PLAYING. Keep the ladder alive until several seconds of media
        // have actually advanced so that failure can fall through to H.264.
        if (playbackActive && lastTime >= baselineTime + CAST_PLAYBACK_CONFIRM_SECONDS) {
          return stop("playing", `receiver advanced ${CAST_PLAYBACK_CONFIRM_SECONDS}s`);
        }
        // A receiver that is PAUSED past zero has decoded and rendered frames, so
        // the media is good even though it is not running right now.
        if (state === "PAUSED" && clockAdvanced) {
          return stop("playing", "receiver reported PAUSED past 0s");
        }
        // Paused on the remote before the clock had moved. The episode is loaded
        // and waiting, so moving on to another source would be wrong.
        pausedSince = state === "PAUSED" && Number(remotePlayer?.duration) > 0 ? pausedSince || sampledAt : 0;
        if (pausedSince && sampledAt - pausedSince >= CAST_PAUSED_START_MS) {
          return stop("playing", "receiver loaded the episode and was paused");
        }
        if (playbackActive && clockAdvanced && lastProgressAt
          && sampledAt - lastProgressAt >= CAST_PLAYBACK_STALL_GRACE_MS) {
          return stop("stalled", `receiver clock stopped at ${lastTime.toFixed(2)}s`);
        }
        // IDLE after a load means the receiver is not going to play this. ERROR is
        // never transient, so act on it at once; the other reasons only count once
        // the grace has passed, so a momentary IDLE right after the load does not
        // abandon an attempt that was about to succeed.
        if (state === "IDLE") {
          if (idle === "ERROR") return stop("error", "receiver went IDLE with idleReason ERROR");
          if (Date.now() - startedAt >= IDLE_GRACE_MS) {
            return stop("error", `receiver went IDLE with idleReason ${idle || "(none reported)"}`);
          }
        }
        if (Date.now() - startedAt >= deadlineMs) {
          return stop("timeout", lastState
            ? `receiver stuck in ${lastState} for ${Math.round(deadlineMs / 1000)}s`
            : `receiver never reported a playback state within ${Math.round(deadlineMs / 1000)}s`);
        }
      }, 400);
    });
  }

  // Leaves the SESSION connected - only the media is dropped, so the next rung of
  // the ladder does not have to reconnect to the TV.
  function abortCastAttempt() {
    const media = castMedia();
    if (!media) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      window.setTimeout(done, 2000);
      try {
        media.stop(new window.chrome.cast.media.StopRequest(), done, done);
      } catch (error) {
        done();
      }
    });
  }

  // One attempt, one candidate, no retries. Returns what the receiver did.
  async function attemptCast(session, candidate, token, hasFallback = false) {
    const kind = classifyCastUrl(candidate.url, candidate.contentType);
    if (kind === "NONE" || kind === "BLOB" || kind === "DATA" || kind === "FILE" || kind === "LOCAL") {
      return { outcome: "refused", detail: `url is ${kind}`, kind };
    }
    const detection = await detectCastVideoCodec(candidate.url, candidate.contentType);
    let request;
    try {
      request = buildCastLoadRequest(candidate, detection);
    } catch (error) {
      return { outcome: "build-threw", detail: String(error?.message ?? error), kind, detection };
    }
    castLog("attempt", {
      candidate: candidate.label,
      host: hostOnly(candidate.url),
      contentType: candidate.contentType,
      codec: detection.codec,
      container: detection.packaging,
      containerEvidence: detection.packagingHow,
      hasEndlist: detection.hasEndlist,
      playlistType: detection.playlistType,
      hlsSegmentFormat: castHlsSegmentFormat || "(not set)",
      hlsVideoSegmentFormat: castHlsVideoSegmentFormat || "(not set)"
    });
    let loaded;
    try {
      initRemotePlayer();
      await session.loadMedia(request);
      observeMediaSession(candidate.label);
      loaded = true;
    } catch (error) {
      return {
        outcome: "rejected",
        detail: String(error?.message ?? error?.code ?? error),
        code: error?.code ?? null,
        kind,
        detection
      };
    }
    if (token !== castAttemptSeq) return { outcome: "superseded", detail: "a newer attempt took over", kind, detection };
    // Accepted. Now find out whether it actually plays.
    const deadlineMs = detection.codec === "AV1" && hasFallback
      ? Math.min(CAST_PLAYBACK_DEADLINE_MS, CAST_AV1_FALLBACK_DEADLINE_MS)
      : CAST_PLAYBACK_DEADLINE_MS;
    const watched = await watchCastPlayback(deadlineMs, token, request.currentTime);
    return { ...watched, loaded, kind, detection, deadlineMs };
  }

  // ── Cast controller ─────────────────────────────────────────────────────
  // What the viewer sees and drives while the episode plays on the TV. All of it
  // reads the RECEIVER's state (RemotePlayer / media session), never the paused
  // local <video>, and every action goes through the same Cast calls the
  // keyboard path already uses, so there is one source of truth for the TV.
  const CAST_HANDOFF_KEY = "zenkai-cast-handoff";
  const CAST_HANDOFF_TTL_MS = 120000;
  const CAST_HANDOFF_SESSION_WAIT_MS = 8000;
  const CAST_RECEIVER_MEMORY_KEY = "zenkai-cast-receivers-v1";
  const CAST_RECEIVER_MEMORY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  // H.264 is the one codec every Cast receiver decodes. Only the optional codecs
  // are learned per receiver, so a flaky network can never teach the player to
  // skip the stream every TV can play.
  const CAST_LEARNED_CODECS = new Set(["AV1", "HEVC", "VP9"]);
  const CAST_RECOVERY_LIMIT = 2;
  const CAST_RECOVERY_WINDOW_MS = 300000;
  const CAST_STATUS_INTERVAL_MS = 1000;
  let castResumeAt = null;
  let castLastRemoteTime = 0;
  let castLastRemoteDuration = 0;
  let castRecoveries = [];
  let castRecoveryTimer = 0;
  let castFinishedHandled = false;
  let castMode = "";
  let castStatusSentAt = 0;
  let castStatusPaused = false;
  let castHandoffPending = false;
  let castHandoffMutedLocal = false;
  // Set once the TV has confirmed playback, consumed when the session ends.
  // Kept apart from castPlaybackConfirmed, which receiver events can clear a
  // moment before SESSION_ENDED arrives.
  let castPositionOwed = false;

  function safeStorage(kind) {
    try { return window[kind] || null; } catch (error) { return null; }
  }

  // Identifies the receiver only for this browser's own memory of what it could
  // decode. Never logged and never sent anywhere.
  function castReceiverKey() {
    try {
      const device = castSession()?.getCastDevice?.();
      return String(device?.deviceId || device?.friendlyName || "");
    } catch (error) {
      return "";
    }
  }

  function castReceiverName() {
    try { return String(castSession()?.getCastDevice?.()?.friendlyName || "").trim() || "your TV"; }
    catch (error) { return "your TV"; }
  }

  function readReceiverMemory() {
    try {
      const parsed = JSON.parse(safeStorage("localStorage")?.getItem?.(CAST_RECEIVER_MEMORY_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
      return {};
    }
  }

  // The Cast sender SDK exposes no codec query, so the receiver's capability is
  // learned from what it actually did: a codec counts as unsupported on THIS
  // receiver only after it failed twice and never played.
  function rememberReceiverCodec(codec, worked) {
    const key = castReceiverKey();
    if (!key || !CAST_LEARNED_CODECS.has(codec)) return;
    const now = Date.now();
    const all = readReceiverMemory();
    const entry = all[key] && typeof all[key] === "object" ? all[key] : {};
    const previous = entry[codec] || { ok: 0, fail: 0 };
    entry[codec] = worked
      ? { ok: (previous.ok || 0) + 1, fail: 0, at: now }
      : { ok: previous.ok || 0, fail: (previous.fail || 0) + 1, at: now };
    all[key] = entry;
    for (const receiver of Object.keys(all)) {
      for (const name of Object.keys(all[receiver] || {})) {
        if (!(now - Number(all[receiver][name]?.at || 0) < CAST_RECEIVER_MEMORY_TTL_MS)) delete all[receiver][name];
      }
      if (!Object.keys(all[receiver] || {}).length) delete all[receiver];
    }
    try { safeStorage("localStorage")?.setItem?.(CAST_RECEIVER_MEMORY_KEY, JSON.stringify(all)); } catch (error) { /* storage is optional */ }
  }

  function receiverRejectsCodec(codec) {
    if (!CAST_LEARNED_CODECS.has(codec)) return false;
    const entry = readReceiverMemory()[castReceiverKey()]?.[codec];
    return Boolean(entry && !entry.ok && entry.fail >= 2 && Date.now() - Number(entry.at || 0) < CAST_RECEIVER_MEMORY_TTL_MS);
  }

  function countsAsCodecEvidence(outcome) {
    return ["playing", "stalled", "error", "timeout", "rejected"].includes(outcome);
  }

  // A next-episode handoff survives the player frame being replaced: the new
  // frame finds it, joins the same origin-scoped session and loads its episode.
  function writeCastHandoff() {
    try {
      safeStorage("sessionStorage")?.setItem?.(CAST_HANDOFF_KEY, JSON.stringify({ from: segmentsEpisodeKey, at: Date.now() }));
    } catch (error) { /* storage is optional */ }
  }

  function takeCastHandoff() {
    const storage = safeStorage("sessionStorage");
    try {
      const raw = storage?.getItem?.(CAST_HANDOFF_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !(Date.now() - Number(parsed.at || 0) < CAST_HANDOFF_TTL_MS)) {
        storage.removeItem?.(CAST_HANDOFF_KEY);
        return null;
      }
      // The frame that wrote it must not pick it up again.
      if (String(parsed.from) === String(segmentsEpisodeKey)) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function clearCastHandoff() {
    try { safeStorage("sessionStorage")?.removeItem?.(CAST_HANDOFF_KEY); } catch (error) { /* optional */ }
  }

  // Called as soon as this frame exists: silence the local copy before it can
  // play over the TV, then wait briefly for the session to be joined.
  function prepareCastHandoff() {
    if (!takeCastHandoff()) return;
    castHandoffPending = true;
    castMode = "handoff";
    try {
      if (art?.video && !art.video.muted) {
        art.video.muted = true;
        castHandoffMutedLocal = true;
      }
      art?.video?.pause?.();
    } catch (error) { /* video not ready yet */ }
    syncCastView();
    window.setTimeout(() => {
      if (!castHandoffPending) return;
      // No session came back: this device plays the episode itself.
      castHandoffPending = false;
      castMode = "";
      clearCastHandoff();
      restoreHandoffAudio();
      syncCastView();
    }, CAST_HANDOFF_SESSION_WAIT_MS);
  }

  function restoreHandoffAudio() {
    if (!castHandoffMutedLocal) return;
    castHandoffMutedLocal = false;
    try { if (art?.video) art.video.muted = false; } catch (error) { /* gone */ }
  }

  function continueCastHandoff() {
    if (!castHandoffPending || !castSession() || castLadderRunning || castPlaybackConfirmed) return;
    castHandoffPending = false;
    clearCastHandoff();
    castResumeAt = 0;
    castLog("continuing the cast with the next episode");
    loadCastMedia().finally(() => {
      if (!castPlaybackConfirmed) restoreHandoffAudio();
    });
  }

  function noteRemoteProgress() {
    if (!castPlaybackConfirmed || !remotePlayer?.isMediaLoaded) return;
    const time = Number(remotePlayer.currentTime);
    const duration = Number(remotePlayer.duration);
    if (Number.isFinite(time) && time >= 0) castLastRemoteTime = time;
    if (Number.isFinite(duration) && duration > 0) castLastRemoteDuration = duration;
    const now = Date.now();
    // A pause or resume is reported at once: nothing else follows a pause.
    const paused = Boolean(remotePlayer.isPaused);
    if (paused !== castStatusPaused || now - castStatusSentAt >= CAST_STATUS_INTERVAL_MS) {
      castStatusSentAt = now;
      castStatusPaused = paused;
      send("time", getStatus());
    }
  }

  // The receiver finished the episode. The parent treats "complete" exactly as a
  // local `ended`: it records the episode as watched and opens the next one,
  // whose frame then picks the handoff up and keeps the TV going.
  function handleCastFinished() {
    if (castFinishedHandled) return;
    castFinishedHandled = true;
    castPositionOwed = false;
    const duration = castLastRemoteDuration || Number(remotePlayer?.duration) || 0;
    if (duration > 0) castLastRemoteTime = duration;
    castMode = "finished";
    if (hasNextEpisode) writeCastHandoff();
    syncCastView();
    send("time", getStatus());
    send("complete", getStatus());
  }

  // Bounded: a receiver that keeps dropping the stream gets two fresh loads from
  // where it stopped within five minutes, then a clear message instead of a loop.
  function scheduleCastRecovery(reason) {
    if (castRecoveryTimer || castLadderRunning || castSessionStopping || !castSession()) return;
    const now = Date.now();
    castRecoveries = castRecoveries.filter((at) => now - at < CAST_RECOVERY_WINDOW_MS);
    if (castRecoveries.length >= CAST_RECOVERY_LIMIT) {
      castMode = "error";
      if (art) art.notice.show = tr("The TV keeps dropping this stream. Try another source, or stop casting to keep watching here.", "La tele corta este vídeo una y otra vez. Prueba otro servidor o deja de transmitir para verlo aquí.");
      syncCastView();
      return;
    }
    castRecoveries.push(now);
    castMode = "recovering";
    castResumeAt = castLastRemoteTime > 1 ? castLastRemoteTime : null;
    castLog("receiver dropped the media - reloading", { reason, attempt: castRecoveries.length });
    syncCastView();
    castRecoveryTimer = window.setTimeout(() => {
      castRecoveryTimer = 0;
      if (!castSession()) return;
      loadCastMedia();
    }, 1500);
  }

  // Called once the session is gone. The TV's position becomes this device's
  // position, paused, so leaving the TV never loses the viewer's place.
  function keepPositionAfterCast(wasPlaying) {
    window.clearTimeout(castRecoveryTimer);
    castRecoveryTimer = 0;
    const owed = wasPlaying || castPositionOwed;
    castPositionOwed = false;
    const at = castLastRemoteTime;
    castMode = "";
    syncCastView();
    const video = art?.video;
    castLog("session ended", { positionOwed: owed, tvPosition: Math.round(at), localReady: video?.readyState ?? null });
    if (!owed || !(at > 1) || !video) return;
    try {
      video.pause();
      // A frame that never played locally (a next-episode handoff) may not have
      // metadata yet; the position is applied as soon as it does.
      if (video.readyState >= 1) seekTo(at);
      else video.addEventListener("loadedmetadata", () => seekTo(at), { once: true });
      if (art) art.notice.show = tr(`Continue here from ${formatClock(at)}`, `Sigue aquí desde ${formatClock(at)}`);
      send("time", getStatus());
    } catch (error) {
      console.warn("[Cast] could not restore the local position", error);
    }
  }

  function formatClock(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  }

  // What the TV and the remote below both call this episode.
  function castWords() {
    const name = series || title || "ZenkaiTV";
    const detail = [episode, title].filter((text, index, all) => text && text !== name && all.indexOf(text) === index);
    return { title: name, detail: detail.join(" · ") };
  }

  function castEpisodeIdentity() {
    return `${series}|${segmentsEpisodeKey}`.slice(0, 200);
  }

  // A reload joins the session that is already running. When the TV is showing
  // THIS episode the page becomes its remote again; anything else is left alone.
  function adoptCastMedia(tries = 4) {
    if (castPlaybackConfirmed || castLadderRunning || castHandoffPending || !castSession()) return;
    const media = castMedia();
    const state = media?.playerState ? enumName(window.chrome?.cast?.media?.PlayerState, media.playerState) : "";
    if (!["PLAYING", "PAUSED", "BUFFERING"].includes(state)) {
      if (tries > 0) window.setTimeout(() => adoptCastMedia(tries - 1), 700);
      return;
    }
    if (!segmentsEpisodeKey || media.media?.customData?.zenkaiEpisode !== castEpisodeIdentity()) return;
    castLog("this episode is already on the TV - taking its controls");
    castLoadCalled = true;
    castLoadResult = "playing";
    castPlaybackConfirmed = true;
    castPositionOwed = true;
    castMode = "";
    try { art?.video?.pause?.(); } catch (error) { /* not ready yet */ }
    noteRemoteProgress();
    syncCastView();
  }

  // ── Remote ──────────────────────────────────────────────────────────────
  // While the TV plays, this player IS the remote: one screen in place of the
  // picture, never a card on top of it. It reads only the receiver's state, so
  // the TV's own remote, Chrome's dialog and this screen always agree.
  let remote = null;
  let remoteSeekUntil = 0;
  let remoteSeekTarget = 0;
  let remoteVolumeTimer = 0;
  let remoteTracksKey = "";

  function remoteButton(name, label, icon, onPress) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `ztv-remote-${name}`;
    button.setAttribute("aria-label", label);
    button.innerHTML = icon;
    button.addEventListener("click", onPress);
    return button;
  }

  function remoteRange(name, label) {
    const range = document.createElement("input");
    range.type = "range";
    range.className = `ztv-remote-${name}`;
    range.min = "0";
    range.setAttribute("aria-label", label);
    return range;
  }

  function remoteSelect(label, kind) {
    const wrap = document.createElement("label");
    wrap.className = "ztv-remote-choice";
    wrap.hidden = true;
    const text = document.createElement("span");
    text.textContent = label;
    const select = document.createElement("select");
    select.addEventListener("change", () => chooseCastTrack(kind, Number(select.value)));
    wrap.append(text, select);
    return { wrap, select };
  }

  function mountCastRemote() {
    const root = art?.template?.$player;
    if (!root) return null;
    const icons = playerIcons();
    const box = document.createElement("section");
    box.className = "ztv-remote";
    box.setAttribute("aria-label", tr("TV remote", "Mando de la tele"));
    if (poster) box.style.setProperty("--remote-art", `url("${cssUrl(poster)}")`);
    // Clicks here are for the TV; the player underneath would take them as play.
    for (const type of ["click", "dblclick", "pointerdown", "touchstart"]) box.addEventListener(type, (event) => event.stopPropagation());
    const where = document.createElement("p");
    where.className = "ztv-remote-where";
    const name = document.createElement("h2");
    const detail = document.createElement("p");
    detail.className = "ztv-remote-detail";
    const state = document.createElement("p");
    state.className = "ztv-remote-state";
    state.setAttribute("aria-live", "polite");
    const words = castWords();
    name.textContent = words.title;
    detail.textContent = words.detail;

    const now = document.createElement("span");
    const total = document.createElement("span");
    const seek = remoteRange("seek", tr("Position on the TV", "Minuto en la tele"));
    seek.step = "1";
    seek.addEventListener("input", () => {
      remoteSeekUntil = Date.now() + 60000;
      now.textContent = formatClock(seek.value);
      paintRange(seek);
    });
    seek.addEventListener("change", () => {
      remoteSeekTarget = Number(seek.value);
      remoteSeekUntil = Date.now() + 4000;
      castSeek(remoteSeekTarget);
    });
    const line = document.createElement("div");
    line.className = "ztv-remote-line";
    line.append(now, seek, total);

    const play = remoteButton("play", "", icons.play, () => toggleCastPlayback());
    const next = remoteButton("next", tr("Next episode", "Siguiente episodio"), CUE_NEXT, () => requestNextEpisode());
    const keys = document.createElement("div");
    keys.className = "ztv-remote-keys";
    keys.append(
      remoteButton("step", tr("Back 10 seconds", "Atrás 10 segundos"), seekIcon(false), () => seekBy(-10)),
      play,
      remoteButton("step", tr("Forward 10 seconds", "Adelante 10 segundos"), seekIcon(true), () => seekBy(10)),
      next
    );

    const mute = remoteButton("mute", tr("Mute", "Silenciar"), icons.volume, () => toggleCastMute());
    const volume = remoteRange("volume", tr("TV volume", "Volumen de la tele"));
    volume.max = "100";
    volume.addEventListener("input", () => { paintRange(volume); setCastVolume(Number(volume.value) / 100); });
    const sound = document.createElement("div");
    sound.className = "ztv-remote-sound";
    sound.append(mute, volume);
    const subtitles = remoteSelect(tr("Subtitles", "Subtítulos"), "TEXT");
    const audio = remoteSelect(tr("Audio", "Audio"), "AUDIO");
    const end = remoteButton("end", "", "", () => {
      try { castContext()?.endCurrentSession?.(true); } catch (error) { console.warn("[Cast] could not stop", error); }
    });
    end.removeAttribute("aria-label");
    end.textContent = tr("Stop casting", "Dejar de transmitir");
    const more = document.createElement("div");
    more.className = "ztv-remote-more";
    more.append(sound, subtitles.wrap, audio.wrap, end);

    box.append(where, name, detail, state, line, keys, more);
    root.appendChild(box);
    return { box, where, state, now, total, seek, play, next, mute, volume, sound, subtitles, audio };
  }

  const CUE_NEXT = '<svg class="ztv-glyph" aria-hidden="true" viewBox="0 0 24 24"><path fill="currentColor" d="M5 5.2a1 1 0 0 1 1.55-.83l9.2 6.1a1.8 1.8 0 0 1 0 3l-9.2 6.1A1 1 0 0 1 5 18.8Z"/><rect fill="currentColor" x="17.6" y="4.6" width="2.4" height="14.8" rx="1"/></svg>';

  function paintRange(range) {
    const max = Number(range.max) || 1;
    range.style.setProperty("--done", `${Math.max(0, Math.min(100, Number(range.value) / max * 100))}%`);
  }

  function castStateWords() {
    if (castMode === "recovering") return tr("Reconnecting to the TV", "Reconectando con la tele");
    if (castMode === "finished") return tr("Episode finished", "Episodio terminado");
    if (!castPlaybackConfirmed) return tr("Getting the TV ready", "Preparando la tele");
    const state = enumName(window.chrome?.cast?.media?.PlayerState, remotePlayer?.playerState || "");
    if (state === "BUFFERING") return tr("Loading on the TV", "Cargando en la tele");
    return remotePlayer?.isPaused ? tr("Paused", "En pausa") : tr("Playing on the TV", "Reproduciendo en la tele");
  }

  function syncCastRemote(active) {
    if (!active) { if (remote) remote.box.hidden = true; return; }
    remote ||= mountCastRemote();
    if (!remote) return;
    const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    remote.box.hidden = false;
    const live = castPlaybackConfirmed && Boolean(remotePlayer?.isMediaLoaded);
    remote.box.classList.toggle("is-waiting", !live && castMode !== "finished");
    const device = castReceiverName();
    put(remote.where, device === "your TV" ? tr("On your TV", "En tu tele") : tr(`On ${device}`, `En ${device}`));
    put(remote.state, castStateWords());
    const duration = live ? Number(remotePlayer.duration) || 0 : castLastRemoteDuration;
    const time = live ? Number(remotePlayer.currentTime) || 0 : castLastRemoteTime;
    remote.seek.disabled = !live || !(duration > 0);
    // After a seek the TV still reports the old minute for a moment.
    if (remoteSeekUntil && Date.now() < remoteSeekUntil && Math.abs(time - remoteSeekTarget) < 3) remoteSeekUntil = 0;
    if (Date.now() >= remoteSeekUntil) {
      remote.seek.max = String(Math.max(1, Math.floor(duration)));
      remote.seek.value = String(Math.floor(time));
      put(remote.now, formatClock(time));
      paintRange(remote.seek);
    }
    remote.seek.setAttribute("aria-valuetext", formatClock(Number(remote.seek.value)));
    put(remote.total, duration > 0 ? formatClock(duration) : "--:--");
    const paused = Boolean(remotePlayer?.isPaused);
    if (remote.paused !== paused) {
      remote.paused = paused;
      remote.play.innerHTML = paused ? playerIcons().play : playerIcons().pause;
      remote.play.setAttribute("aria-label", paused ? tr("Play", "Reproducir") : tr("Pause", "Pausar"));
    }
    remote.play.disabled = !live;
    remote.next.hidden = !hasNextEpisode;
    remote.sound.hidden = remotePlayer?.canControlVolume === false;
    const level = remotePlayer?.isMuted ? 0 : Number(remotePlayer?.volumeLevel ?? 1);
    if (!remoteVolumeTimer && document.activeElement !== remote.volume || remotePlayer?.isMuted) {
      remote.volume.value = String(Math.round(level * 100));
      paintRange(remote.volume);
    }
    const silent = !(level > 0);
    if (remote.silent !== silent) {
      remote.silent = silent;
      remote.mute.innerHTML = silent ? playerIcons().volumeClose : playerIcons().volume;
      remote.mute.setAttribute("aria-label", silent ? tr("Sound on", "Activar sonido") : tr("Mute", "Silenciar"));
    }
    syncCastTracks();
  }

  // Lists what the receiver says it has: our subtitles plus any audio it found.
  function syncCastTracks() {
    const media = castMedia();
    const list = castPlaybackConfirmed ? media?.media?.tracks || [] : [];
    const active = media?.activeTrackIds || [];
    const key = JSON.stringify([list.map((track) => [track.trackId, track.type, track.name, track.language]), active]);
    if (key === remoteTracksKey) return;
    remoteTracksKey = key;
    const Types = window.chrome?.cast?.media?.TrackType || {};
    const fill = ({ wrap, select }, type, none) => {
      const found = list.filter((track) => enumName(Types, track.type) === type);
      wrap.hidden = found.length < (none ? 1 : 2);
      if (wrap.hidden) return;
      const option = (value, text) => {
        const node = document.createElement("option");
        node.value = String(value);
        node.textContent = text;
        node.selected = active.includes(value);
        return node;
      };
      select.replaceChildren(...(none ? [option(-1, none)] : []),
        ...found.map((track, index) => option(track.trackId, track.name || track.language || `${index + 1}`)));
    };
    fill(remote.subtitles, "TEXT", tr("Off", "Sin subtítulos"));
    fill(remote.audio, "AUDIO", "");
  }

  function chooseCastTrack(kind, trackId) {
    const media = castMedia();
    const Request = window.chrome?.cast?.media?.EditTracksInfoRequest;
    if (!media || !Request) return;
    const Types = window.chrome.cast.media.TrackType || {};
    const same = new Set((media.media?.tracks || []).filter((track) => enumName(Types, track.type) === kind).map((track) => track.trackId));
    const ids = (media.activeTrackIds || []).filter((id) => !same.has(id));
    if (trackId >= 0) ids.push(trackId);
    media.editTracksInfo(new Request(ids), () => syncCastView(), (error) => {
      console.warn("[Cast] track change failed", error);
      if (art) art.notice.show = tr("The TV could not change that", "La tele no ha podido cambiarlo");
      remoteTracksKey = "";
      syncCastView();
    });
  }

  function toggleCastPlayback() {
    if (!castPlaybackConfirmed || !remotePlayer?.isMediaLoaded || !remoteController) return false;
    remoteController.playOrPause();
    return true;
  }

  function toggleCastMute() {
    if (!remotePlayer?.isConnected || !remoteController) return false;
    remoteController.muteOrUnmute();
    return true;
  }

  // Dragging sends many values; the TV gets about eight a second and the last one.
  function setCastVolume(level) {
    if (!remotePlayer?.isConnected || !remoteController || remotePlayer.canControlVolume === false) return false;
    const wanted = Math.max(0, Math.min(1, level));
    window.clearTimeout(remoteVolumeTimer);
    remoteVolumeTimer = window.setTimeout(() => {
      remoteVolumeTimer = 0;
      if (!remotePlayer?.isConnected) return;
      if (remotePlayer.isMuted && wanted > 0) remoteController.muteOrUnmute();
      remotePlayer.volumeLevel = wanted;
      remoteController.setVolumeLevel();
    }, 120);
    return true;
  }

  // While the TV has the episode, the local copy is paused: the remote takes the
  // place of the controls that would only drive that copy. On an error they come
  // back, so the viewer can keep watching here.
  function syncCastView() {
    const active = castMode === "handoff" || (Boolean(castSession())
      && (castLadderRunning || castPlaybackConfirmed || castMode === "recovering" || castMode === "finished"));
    art?.template?.$player?.classList?.toggle?.("ztv-is-casting", active);
    if (typeof syncCastRemote === "function") syncCastRemote(active);
  }

  // Subtitles the local player can show are offered to the receiver too, when
  // they are WebVTT at an absolute http(s) address the TV can fetch itself.
  function castTextTracks() {
    const Track = window.chrome?.cast?.media?.Track;
    const TrackType = window.chrome?.cast?.media?.TrackType;
    if (!Track || !TrackType?.TEXT) return { tracks: [], active: [] };
    const tracksOut = [];
    const active = [];
    const selected = subtitle || findPreferredTrack()?.url || "";
    const showing = Boolean(art?.subtitle?.show) || forceSubtitles;
    tracks.forEach((entry, index) => {
      let url = "";
      try { url = new URL(String(entry.url || ""), window.location.origin).href; } catch (error) { return; }
      if (!/^https?:/i.test(url) || !/\.vtt(?:$|[?#\s])|format=vtt|text\/vtt/i.test(`${url} ${entry.type || ""}`)) return;
      const track = new Track(index + 1, TrackType.TEXT);
      track.trackContentId = url;
      track.trackContentType = "text/vtt";
      track.subtype = window.chrome?.cast?.media?.TextTrackType?.SUBTITLES || "SUBTITLES";
      track.name = String(entry.label || entry.language || `Subtitles ${index + 1}`);
      if (entry.language) track.language = String(entry.language);
      tracksOut.push(track);
      if (showing && selected && String(entry.url) === String(selected)) active.push(track.trackId);
    });
    return { tracks: tracksOut, active };
  }

  castBridge = {
    remoteStatus(video) {
      if (!castPlaybackConfirmed && castMode !== "finished") return null;
      const live = Boolean(remotePlayer?.isMediaLoaded);
      return {
        position: (live && Number(remotePlayer.currentTime)) || castLastRemoteTime,
        duration: (live && Number(remotePlayer.duration)) || castLastRemoteDuration || playableDuration(video),
        buffer: 0,
        paused: live ? Boolean(remotePlayer.isPaused) : true,
        muted: Boolean(remotePlayer?.isMuted),
        volume: Number(remotePlayer?.volumeLevel ?? video.volume),
        rate: 1,
        casting: true
      };
    },
    playPause: toggleCastPlayback,
    mute: toggleCastMute,
    volumeBy: (step) => setCastVolume((remotePlayer?.isMuted ? 0 : Number(remotePlayer?.volumeLevel ?? 1)) + step),
    beforeNextEpisode() {
      if (castPlaybackConfirmed && castSession()) writeCastHandoff();
    }
  };

  async function loadCastMedia() {
    const session = castSession();
    castPlaybackConfirmed = false;
    syncCastView();
    castLoadCalled = false;
    castLoadResult = "not-called";
    castLoadError = null;
    castBlockedForCodec = false;
    castCodecResult = "not-run";
    castFinishedHandled = false;
    if (castMode !== "recovering") castMode = "";
    if (!session) {
      castLoadResult = "no-session";
      console.error("[Cast] loadMedia skipped - no current session after connect");
      return;
    }
    // One ladder at a time. Without this, a second trigger (reconnect, episode
    // change) would race the first and both would fight over the same session.
    if (castLadderRunning) {
      castLog("ladder already running - ignoring duplicate trigger");
      return;
    }
    castLadderRunning = true;
    castAttempts = [];
    const token = ++castAttemptSeq;
    try {
      if (art) art.notice.show = tr("Preparing TV playback...", "Preparando la tele...");
      const ladder = await castCandidateLadder();
      if (art) art.notice.show = tr("Starting on your TV...", "Empezando en tu tele...");
      for (let index = 0; index < ladder.length; index++) {
        if (token !== castAttemptSeq) return;
        const candidate = ladder[index];
        castLastUrlType = classifyCastUrl(candidate.url, candidate.contentType);
        castLastContentType = candidate.contentType;
        castLoadCalled = true;
        castLoadResult = "pending";
        syncCastView();
        if (index < ladder.length - 1) {
          const known = await detectCastVideoCodec(candidate.url, candidate.contentType);
          if (token !== castAttemptSeq) return;
          if (receiverRejectsCodec(known.codec)) {
            castAttempts.push({
              rung: index + 1, of: ladder.length, episode: episode || "(none)", candidate: candidate.label,
              host: hostOnly(candidate.url), codec: known.codec, outcome: "skipped",
              detail: `this receiver failed ${known.codec} before and never played it`, fallbackAttempted: index > 0
            });
            castLog("skipping a codec this receiver could not play before", { codec: known.codec, candidate: candidate.label });
            continue;
          }
        }
        const result = await attemptCast(session, candidate, token, index < ladder.length - 1);
        if (token !== castAttemptSeq) return;
        if (countsAsCodecEvidence(result.outcome)) rememberReceiverCodec(result.detection?.codec, result.outcome === "playing");
        castAttempts.push({
          rung: index + 1,
          of: ladder.length,
          episode: episode || "(none)",
          candidate: candidate.label,
          host: hostOnly(candidate.url),
          contentType: candidate.contentType,
          manifestType: result.detection?.method || "not-detected",
          codec: result.detection?.codec || "not-detected",
          audioCodec: result.detection?.audioCodec || "not-detected",
          container: result.detection?.packaging || "not-detected",
          containerEvidence: result.detection?.packagingHow || "not-detected",
          hasEndlist: result.detection?.hasEndlist ?? null,
          playlistType: result.detection?.playlistType ?? null,
          hlsSegmentFormat: castHlsSegmentFormat || "(not set)",
          hlsVideoSegmentFormat: castHlsVideoSegmentFormat || "(not set)",
          loadMediaResult: result.loaded ? "resolved" : result.outcome,
          outcome: result.outcome,
          detail: result.detail,
          waitedMs: result.waitedMs ?? null,
          deadlineMs: result.deadlineMs ?? CAST_PLAYBACK_DEADLINE_MS,
          receiverState: result.lastState || null,
          receiverTime: result.lastTime ?? null,
          idleReason: lastReceiverIdleReason,
          castErrorCode: result.code ?? null,
          receiverMediaError: lastReceiverMediaError,
          fallbackAttempted: index > 0
        });
        if (result.outcome === "playing") {
          castLoadResult = "playing";
          castPlaybackConfirmed = true;
          castPositionOwed = true;
          castResumeAt = null;
          castMode = "";
          castLastRemoteTime = Number(result.lastTime) || castLastRemoteTime;
          restoreHandoffAudio();
          syncCastView();
          castLog("playing on the receiver", { candidate: candidate.label, waitedMs: result.waitedMs });
          if (art) art.notice.show = "";
          try { art?.video?.pause?.(); } catch (error) { /* already stopped */ }
          return;
        }
        if (result.outcome === "superseded") return;
        castLoadResult = result.outcome;
        castLoadError = result.detail;
        console.error("[Cast] attempt did not reach playback", JSON.stringify({
          candidate: candidate.label,
          host: hostOnly(candidate.url),
          contentType: candidate.contentType,
          codec: result.detection?.codec || "not-detected",
          container: result.detection?.packaging || "not-detected",
          outcome: result.outcome,
          detail: result.detail,
          receiverState: result.lastState || null,
          idleReason: lastReceiverIdleReason,
          remaining: ladder.length - index - 1
        }));
        // Drop the dead media before the next rung so the receiver is not left
        // holding a stream it could not play.
        await abortCastAttempt();
        if (token !== castAttemptSeq) return;
        if (index < ladder.length - 1 && art) {
          art.notice.show = tr("That source did not start - trying another", "Ese servidor no ha arrancado en la tele. Probando otro");
        }
      }
      // Every rung failed. Say so plainly rather than leaving the TV spinning.
      castResumeAt = null;
      castMode = "error";
      if (art) {
        art.notice.show = ladder.length > 1
          ? tr("None of this episode\u2019s sources would play on your TV.", "Ningún servidor de este episodio funciona en tu tele.")
          : tr("Your TV could not play this source, and this episode has no other.", "Tu tele no puede con este servidor y este episodio no tiene otro.");
      }
      console.error("[Cast] every candidate failed", JSON.stringify({ attempts: castAttempts }));
    } finally {
      castLadderRunning = false;
      syncCastView();
    }
  }

  // Inspectable from DevTools. Deliberately carries no URLs, tokens or headers.
  // NOTE: this is the PLAYER FRAME's window. In the app the player runs inside
  // #animePlayerFrame, and DevTools evaluates against the top frame by default, so
  // reading window.__ZENKAI_CAST_DEBUG__ there finds nothing. client.js installs a
  // bridge on the top window that delegates here.
  window.__ZENKAI_CAST_DEBUG__ = {
    frame: "player",
    get sdkAvailable() { return Boolean(window.chrome?.cast); },
    get frameworkAvailable() { return Boolean(window.cast?.framework); },
    get initState() { return castInitState; },
    get receiverApplicationId() { return castReceiverAppId; },
    get castState() { return castStateNow(); },
    get sessionState() { return sessionStateNow(); },
    // Runs the same detection loadCastMedia uses, without needing a receiver.
    async detectCodec() {
      const url = castMediaUrl();
      const contentType = castContentType();
      const result = await detectCastVideoCodec(url, contentType);
      const SegFmt = window.chrome?.cast?.media?.HlsSegmentFormat;
      const VidFmt = window.chrome?.cast?.media?.HlsVideoSegmentFormat;
      const isFmp4 = result.packaging === "FMP4";
      const isMpegTs = result.packaging === "MPEG2_TS";
      const segmentFormat = isFmp4 ? SegFmt?.FMP4 : (isMpegTs ? SegFmt?.TS : null);
      const videoSegmentFormat = isFmp4 ? VidFmt?.FMP4 : (isMpegTs ? VidFmt?.MPEG2_TS : null);
      return {
        detectedVideoCodec: result.codec,
        codecDetectionMethod: result.method,
        hlsPackaging: result.packaging,
        hlsPackagingEvidence: result.packagingHow,
        wouldSetHlsSegmentFormat: segmentFormat ? String(segmentFormat) : "(not set)",
        wouldSetHlsVideoSegmentFormat: videoSegmentFormat ? String(videoSegmentFormat) : "(not set)",
        sourceHost: castSourceLabel(),
        urlClassification: classifyCastUrl(url, contentType)
      };
    },
    snapshot() {
      const ctx = castContext();
      return {
        sdkLoaded: Boolean(window.chrome?.cast),
        frameworkNamespace: Boolean(window.cast?.framework),
        contextInitialized: Boolean(ctx),
        initState: castInitState,
        receiverApplicationId: castReceiverAppId,
        castState: castStateNow(),
        sessionState: sessionStateNow(),
        hasCurrentSession: Boolean(castSession()),
        hasMediaSession: Boolean(castMedia()),
        loadMediaCalled: castLoadCalled,
        lastMediaLoadResult: castLoadResult,
        lastMediaLoadError: castLoadError,
        // One row per candidate tried, with what the RECEIVER did about it. This
        // is the thing to copy out of a real-device test.
        attempts: castAttempts,
        activeEpisode: episode || "(none)",
        activeSourceName: castSourceLabel(),
        // Both are derived from the one sourceUrl this player was opened with, so
        // they are equal by construction - which is the guarantee, not a coincidence.
        castSourceName: castSourceLabel(),
        sameSourceForCast: true,
        detectedVideoCodec: castDetectedCodec || "not-detected",
        codecDetectionMethod: castCodecMethod || "not-run",
        codecDetectionResult: castCodecResult,
        castBlockedForCodec,
        mediaUrlType: castLastUrlType || classifyCastUrl(castMediaUrl(), castContentType()),
        contentType: castLastContentType || castContentType(),
        hlsPackaging: castHlsPackaging || "not-detected",
        hlsSegmentFormat: castHlsSegmentFormat || "(not set)",
        hlsVideoSegmentFormat: castHlsVideoSegmentFormat || "(not set)",
        remoteIsConnected: remotePlayer ? remotePlayer.isConnected : null,
        remoteIsMediaLoaded: remotePlayer ? remotePlayer.isMediaLoaded : null,
        remotePlayerState: remotePlayer ? remotePlayer.playerState : null,
        remoteCurrentTime: remotePlayer ? remotePlayer.currentTime : null,
        remoteDuration: remotePlayer ? remotePlayer.duration : null,
        lastReceiverIdleReason,
        lastReceiverMediaError,
        mediaSessionSeenAt,
        secureContext: window.isSecureContext,
        host: window.location.hostname
      };
    }
  };

  // ── Chromecast ───────────────────────────────────────────────────────────
    // Registered only where it can actually work. The Google Cast sender SDK is
    // Chromium-only and needs a secure context, so on Firefox/Safari or over plain
    // http the button would be permanently dead - better not to draw it at all.
    // NOTE: localhost IS a secure context, so development is not excluded here.
    //
    // No `url` is passed on purpose: the plugin falls back to art.option.url, which
    // ArtPlayer keeps current across switchUrl(), so casting follows the episode,
    // server and quality the viewer is actually on rather than whatever happened to
    // load first.
    const castSupported = !megaLink && window.isSecureContext
      && Boolean(window.chrome)
      && !/\b(?:Firefox|OPR)\//i.test(navigator.userAgent);
    if (castSupported) {
      // Google's official launcher, mounted in the player's own control bar.
      playerOptions.controls = playerOptions.controls || [];
      playerOptions.controls.push({
        name: "chromecast",
        position: "right",
        index: 14,
        html: "",
        mounted: mountCastLauncher,
        // The launcher has already handled it; keep the player from also
        // treating it as a tap on the picture.
        click: (_component, event) => event.stopPropagation()
      });
    }

    art = new window.Artplayer(playerOptions);
    usePageFullscreen();
    // Chromium also offers its own Remote Playback route for every <video>.
    // Next to the Cast SDK session that listed the same TV twice in Chrome's
    // picker, and the second entry bypassed the source ladder. Safari has no
    // window.chrome, so castSupported is false there and AirPlay is untouched.
    if (castSupported && art.video && "disableRemotePlayback" in art.video) {
      art.video.disableRemotePlayback = true;
    }
    wireArtEvents();
    wireVolumePanelLinger();
    attachChromeToPlayer();
    mountTouchTransport();
    // A landscape phone is wider than the pre-player 760px fallback. Re-run
    // after Artplayer has added .art-mobile so it still gets the compact label
    // and never receives the desktop header toggle.
    syncChromeForDevice();
    followControlVisibility();
    wireTapToSeek();
    wireTapToHideControls();
    wireTimelinePreview();
    wireClock();
    watchPictureInsets();
    startAmbientLight();
    wireEnhancer();
    wireSound();
    syncNextEpisodeControl();
    mountSkipLayer();
    mountUpNext();
    wireServerMenu();
    keepSheetInPlace();
    // Up front, not on click: the SDK has to be loaded and the context configured
    // before anything can know whether a receiver exists.
    if (castSupported) prepareCastHandoff();
    if (!megaLink && castSupported) {
      // Let the video start before downloading Cast. Support paused sessions too.
      const video = art.video;
      const startCast = () => {
        cancel();
        if (art?.video === video) initCastFramework();
      };
      const timer = setTimeout(startCast, 1500);
      const cancel = () => {
        clearTimeout(timer);
        video.removeEventListener("playing", startCast);
      };
      video.addEventListener("playing", startCast, { once: true });
      playerCleanups.push(cancel);
    }
    console.log("[Cast] debug helper installed", window.location.href);
  }

  // ── Watching on a phone ─────────────────────────────────────────────────
  // Portrait keeps the compact host-page player and its episode browser.
  // Landscape uses the host's viewport cinema layout; native fullscreen remains
  // an explicit control. Picture taps only reveal or dismiss the control layer.
  function isPhonePlayer() {
    // Artplayer's own device detection, set once at construction - it survives
    // rotation, where a width media query would not.
    return Boolean(art?.template?.$player?.classList.contains("art-mobile"));
  }

  // The player is a fixed 16:9 iframe, so its own orientation media query is
  // always landscape even while the phone holding it is upright. Read the
  // same-origin host viewport when available and fall back to this window for
  // direct player links or cross-origin embeds.
  function getPlayerHostWindow() {
    try {
      if (window.parent && window.parent !== window) {
        void window.parent.document;
        return window.parent;
      }
    } catch (error) { /* Cross-origin parent: use the player viewport. */ }
    return window;
  }

  function showPlayerControls() {
    try {
      if (art?.controls) art.controls.show = true;
    } catch (error) { /* Player may be leaving the page. */ }
  }

  // screen.orientation.lock() only works while something is actually fullscreen,
  // and iOS Safari has no implementation at all - it either rejects or is
  // missing. Artplayer's autoOrientation covers that case by rotating its own
  // container instead, so a failure here is not worth reporting.
  function lockLandscape() {
    const orientation = window.screen && window.screen.orientation;
    if (!orientation || typeof orientation.lock !== "function") return;
    try {
      const locking = orientation.lock("landscape");
      if (locking && typeof locking.catch === "function") locking.catch(() => {});
    } catch (error) { /* unsupported on this browser */ }
  }

  function unlockOrientation() {
    const orientation = window.screen && window.screen.orientation;
    if (!orientation || typeof orientation.unlock !== "function") return;
    try { orientation.unlock(); } catch (error) { /* unsupported on this browser */ }
  }

  // The topbar and the two corner buttons are siblings of the player in the page.
  // Artplayer requests fullscreen on its own $player element, and a fullscreen
  // element renders only its own subtree - so in fullscreen the whole chrome
  // disappeared. Moving it inside $player keeps it on screen there. The picture
  // inset vars it anchors to are set on documentElement, so nothing about the
  // positioning changes.
  function attachChromeToPlayer() {
    const player = art?.template?.$player;
    if (!player) return;
    ["#playerTopbar", "#backButton", "#chromeToggle", "#floatingLabel", "#loadingState", "#errorState"].forEach((selector) => {
      const node = document.querySelector(selector);
      if (node && node.parentElement !== player) player.appendChild(node);
    });
  }

  // Follow the control bar exactly, so the chrome fades with the progress bar on
  // pointer idle and comes back on the next move. Artplayer owns that timing;
  // mirroring its event means the two can never drift apart.
  function followControlVisibility() {
    if (!art) return;
    const apply = (visible) => {
      document.body.classList.toggle("ztv-controls-hidden", !visible);
    };
    apply(Boolean(art.controls && art.controls.show));
    art.on("control", apply);
  }

  function wireTapToHideControls() {
    const player = art?.template?.$player;
    if (!player) return;

    // The document's own event, not Artplayer's: this fires however fullscreen
    // was entered - the fullscreen button or the system back gesture
    // leaving it - so the lock and the release can never drift apart.
    const onFullscreenChange = () => {
      if (!isPhonePlayer()) return;
      if (isFullscreen()) {
        lockLandscape();
        showPlayerControls();
      }
      else unlockOrientation();
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange);
    art.on("fullscreen", onFullscreenChange);

    art.on("pause", () => {
      if (isPhonePlayer()) showPlayerControls();
    });

    // Rotation swaps the host between the compact portrait flow and fixed
    // landscape cinema through CSS. Reveal the controls after that layout change
    // without making a Fullscreen API request from an untrusted event.
    let orientationChromeTimer = 0;
    const onPlaybackOrientationChange = () => {
      window.clearTimeout(orientationChromeTimer);
      orientationChromeTimer = window.setTimeout(() => {
        showPlayerControls();
      }, 120);
    };
    const hostWindow = getPlayerHostWindow();
    hostWindow.addEventListener("orientationchange", onPlaybackOrientationChange);
    let hostOrientationQuery = null;
    try {
      hostOrientationQuery = hostWindow.matchMedia("(orientation: portrait)");
      if (hostOrientationQuery.addEventListener) {
        hostOrientationQuery.addEventListener("change", onPlaybackOrientationChange);
      } else if (hostOrientationQuery.addListener) {
        hostOrientationQuery.addListener(onPlaybackOrientationChange);
      }
    } catch (error) { /* Legacy WebViews still emit orientationchange. */ }
    const screenOrientation = window.screen?.orientation;
    if (screenOrientation?.addEventListener) {
      screenOrientation.addEventListener("change", onPlaybackOrientationChange);
    }
    const cleanupOrientation = () => {
      window.clearTimeout(orientationChromeTimer);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", onFullscreenChange);
      hostWindow.removeEventListener("orientationchange", onPlaybackOrientationChange);
      if (hostOrientationQuery?.removeEventListener) {
        hostOrientationQuery.removeEventListener("change", onPlaybackOrientationChange);
      } else if (hostOrientationQuery?.removeListener) {
        hostOrientationQuery.removeListener(onPlaybackOrientationChange);
      }
      screenOrientation?.removeEventListener?.("change", onPlaybackOrientationChange);
      window.removeEventListener("pagehide", cleanupOrientation);
    };
    window.addEventListener("pagehide", cleanupOrientation, { once: true });
    playerCleanups.push(cleanupOrientation);

    // Captured on pointerdown because Artplayer's own click handler runs first
    // and may have already re-shown the bar by the time the click listener fires.
    // Without this, a tap meant to REVEAL the controls would hide them again.
    let wasVisible = false;
    let tapTimer = 0;
    playerCleanups.push(() => window.clearTimeout(tapTimer));
    player.addEventListener("pointerdown", () => {
      wasVisible = Boolean(art && art.controls && art.controls.show);
    }, true);

    player.addEventListener("click", (event) => {
      const target = event.target;
      // A tap on the bar, the settings popover or the options sheet is the user
      // *using* the controls - only taps on the picture itself count here.
      if (target && target.closest && target.closest(".art-bottom, .art-contextmenus, .art-layers, .ztv-sheet, .ztv-shelf, .ztv-transport, .ztv-corner-button")) return;

      if (!wasVisible) return;
      // Deferred: Artplayer shows the controls from its own click handler, so
      // hiding synchronously here would just be undone.
      window.clearTimeout(tapTimer);
      tapTimer = window.setTimeout(() => {
        try { art.controls.show = false; } catch (error) { /* player torn down */ }
      }, 0);
    }, true);
  }

  // Long enough to move the pointer from the button onto the panel, short enough
  // that the panel is gone the moment you are done with it. The volume rail used
  // to sit for 4.2s, which read as the panel being stuck.
  const PANEL_LINGER_MS = 1000;

  // Both the volume rail and the settings popover behave the same way: stay open
  // while the pointer is on the button or the panel, close shortly after it
  // leaves either.
  // openOnHover distinguishes the two: the volume rail is a hover affordance and
  // should appear when the pointer reaches it, while the settings popover only
  // ever opens from a deliberate click. Hovering settings must not open it - it
  // may only hold open something the click already opened.
  function wirePanelLinger({ parts, open, close, openOnHover = true }) {
    const nodes = parts.filter(Boolean);
    if (!nodes.length) return;
    let timer = 0;
    let inside = 0;
    const cancelClose = () => { window.clearTimeout(timer); timer = 0; };
    playerCleanups.push(cancelClose);
    const enter = () => { cancelClose(); if (openOnHover) open(); };
    const closeLater = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { timer = 0; if (!inside) close(); }, PANEL_LINGER_MS);
    };
    nodes.forEach((node) => {
      node.addEventListener("pointerenter", () => { inside += 1; enter(); });
      node.addEventListener("pointerdown", cancelClose);
      node.addEventListener("focusin", () => { inside += 1; enter(); });
      node.addEventListener("pointerleave", () => { inside = Math.max(0, inside - 1); closeLater(); });
      node.addEventListener("focusout", () => { inside = Math.max(0, inside - 1); closeLater(); });
    });
  }

  function wireVolumePanelLinger() {
    const control = elements.player.querySelector(".art-control-volume");
    if (control) {
      wirePanelLinger({
        parts: [control],
        open: () => control.classList.add("is-volume-open"),
        close: () => control.classList.remove("is-volume-open")
      });
      mountVolumeSlider(control);
    }
  }

  // ── Full screen from one episode to the next ────────────────────────────
  // This frame is replaced with every episode and every server, and full screen
  // belonged to it, so it ended each time. Where the page around it has a place of
  // its own for the player, that place fills the screen instead and stays there. An
  // iPhone only lets the video itself do it: there nothing changes.
  function pageScreen() {
    try {
      const host = window.parent !== window ? window.frameElement?.closest("#videoFrame") : null;
      const page = host?.ownerDocument;
      const enter = host?.requestFullscreen || host?.webkitRequestFullscreen;
      const leave = page?.exitFullscreen || page?.webkitExitFullscreen;
      if (!enter || !leave || !(page.fullscreenEnabled || page.webkitFullscreenEnabled)) return null;
      return {
        page,
        isFull: () => (page.fullscreenElement || page.webkitFullscreenElement) === host,
        set: (on) => Promise.resolve(on ? enter.call(host) : leave.call(page))
      };
    } catch (error) { return null; }
  }

  function isFullscreen() {
    return Boolean(art?.fullscreen || document.fullscreenElement || document.webkitFullscreenElement);
  }

  function usePageFullscreen() {
    const screen = pageScreen();
    if (!screen) return;
    const instance = art;
    const own = {
      configurable: true,
      get: screen.isFull,
      set(on) {
        if (Boolean(on) === screen.isFull()) return;
        screen.set(Boolean(on)).catch((error) => instance.emit("fullscreenError", error));
      }
    };
    // Artplayer adds its own once it knows the video; this one goes back over it.
    Object.defineProperty(instance, "fullscreen", own);
    instance.on("video:loadedmetadata", () => Object.defineProperty(instance, "fullscreen", own));
    const sync = () => {
      const full = screen.isFull();
      instance.template.$player.classList.toggle("art-fullscreen", full);
      instance.emit("fullscreen", full);
      instance.emit("resize");
      if (!full) return;
      if (isPhonePlayer()) lockLandscape();
    };
    ["fullscreenchange", "webkitfullscreenchange"].forEach((name) => {
      screen.page.addEventListener(name, sync);
      playerCleanups.push(() => screen.page.removeEventListener(name, sync));
    });
    // The episode before this one was already in full screen.
    if (screen.isFull()) sync();
  }

  // ── The episodes, over the picture ──────────────────────────────────────
  // The season on a shelf that rises from the bottom while the video goes on: the
  // one playing in the middle, the rest to its sides, and the other seasons one
  // press away. The page knows the episodes (playerEpisodeMenu in client.js) and
  // starts the one that is chosen. Offered only where its own list is out of sight.
  const SHELF_ICONS = {
    episodes: '<svg class="ztv-glyph ztv-line-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="2.500" y="9.500" width="14.500" height="10.500" rx="2"/><path d="M6 6.250h12A2.750 2.750 0 0 1 20.750 9v8.500"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9.500 6 6 6-6"/></svg>',
    left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.500 6-6 6 6 6"/></svg>',
    right: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.500 6 6 6-6 6"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
    tick: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg>'
  };
  let shelf = null;

  function make(tag, className = "", text = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    if (tag === "button") node.type = "button";
    return node;
  }

  function shelfOpen() {
    return Boolean(shelf && shelf.root.classList.contains("is-open"));
  }

  function canShowShelf() {
    const flags = document.documentElement.classList;
    return Boolean(art?.template?.$player) && flags.contains("ztv-has-episodes") && !flags.contains("ztv-list-beside");
  }

  function mountShelf() {
    if (shelf?.root.isConnected) return shelf;
    const host = art?.template?.$player;
    if (!host) return null;
    const root = make("div", "ztv-shelf");
    root.inert = true;
    root.innerHTML = '<div class="ztv-shelf-scrim"></div>'
      + '<section class="ztv-shelf-panel" role="dialog">'
      + '<header class="ztv-shelf-head">'
      + `<button class="ztv-shelf-pick is-season" type="button" aria-haspopup="true" aria-expanded="false"><span></span>${SHELF_ICONS.down}</button>`
      + `<button class="ztv-shelf-pick is-range" type="button" aria-haspopup="true" aria-expanded="false"><span></span>${SHELF_ICONS.down}</button>`
      + `<button class="ztv-shelf-step" type="button" data-step="-1">${SHELF_ICONS.left}</button>`
      + `<button class="ztv-shelf-step" type="button" data-step="1">${SHELF_ICONS.right}</button>`
      + `<button class="ztv-shelf-close" type="button">${SHELF_ICONS.close}</button>`
      + '</header><div class="ztv-shelf-row"></div><div class="ztv-shelf-menu" hidden></div></section>';
    const find = (selector) => root.querySelector(selector);
    shelf = {
      root, panel: find(".ztv-shelf-panel"), row: find(".ztv-shelf-row"), menu: find(".ztv-shelf-menu"),
      season: find(".is-season"), range: find(".is-range"), steps: [...root.querySelectorAll(".ztv-shelf-step")],
      data: null, wait: 0
    };
    shelf.panel.setAttribute("aria-label", tr("Episodes", "Episodios"));
    shelf.steps[0].setAttribute("aria-label", tr("Earlier episodes", "Episodios anteriores"));
    shelf.steps[1].setAttribute("aria-label", tr("Later episodes", "Episodios siguientes"));
    find(".ztv-shelf-close").setAttribute("aria-label", tr("Close", "Cerrar"));
    // A press in here never reaches the picture behind it.
    root.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!event.target.closest(".ztv-shelf-menu, .ztv-shelf-pick")) closeShelfMenu();
    });
    root.addEventListener("dblclick", (event) => event.stopPropagation());
    find(".ztv-shelf-scrim").addEventListener("click", () => closeShelf());
    find(".ztv-shelf-close").addEventListener("click", () => closeShelf());
    shelf.season.addEventListener("click", () => openShelfMenu("season"));
    shelf.range.addEventListener("click", () => openShelfMenu("range"));
    shelf.steps.forEach((button) => button.addEventListener("click", () => turnShelf(Number(button.dataset.step))));
    shelf.row.addEventListener("scroll", syncShelfSteps, { passive: true });
    shelf.row.addEventListener("wheel", wheelShelf, { passive: false });
    const syncMotion = () => root.classList.toggle("is-paused", Boolean(art?.video?.paused));
    art.on("play", syncMotion);
    art.on("pause", syncMotion);
    syncMotion();
    host.appendChild(root);
    return shelf;
  }

  function toggleShelf() {
    if (shelfOpen()) closeShelf();
    else openShelf();
  }

  function openShelf() {
    if (!canShowShelf() || !mountShelf()) return;
    closeOptionsSheet({ silent: true });
    shelf.root.inert = false;
    shelf.root.classList.add("is-open");
    art.template.$player.classList.add("has-shelf");
    shelfControl()?.setAttribute("aria-expanded", "true");
    // Always where the viewer is, whatever was looked at the last time.
    shelf.data = null;
    shelf.row.replaceChildren();
    askForEpisodes();
    // The keys come here even when the page around had them.
    window.focus();
    shelf.row.tabIndex = -1;
    shelf.row.focus({ preventScroll: true });
  }

  function closeShelf({ silent = false } = {}) {
    if (!shelfOpen()) return;
    clearTimeout(shelf.wait);
    closeShelfMenu();
    if (shelf.root.contains(document.activeElement)) document.activeElement.blur();
    shelf.root.classList.remove("is-open");
    shelf.root.inert = true;
    art?.template?.$player?.classList.remove("has-shelf");
    const control = shelfControl();
    control?.setAttribute("aria-expanded", "false");
    if (silent) return;
    showPlayerControls();
    // The bar was hidden until now: it can take the focus once it begins to show.
    let tries = 20;
    const giveBack = () => {
      if (shelfOpen() || !control?.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
      control.focus({ preventScroll: true });
      if (document.activeElement !== control && --tries) requestAnimationFrame(giveBack);
    };
    requestAnimationFrame(giveBack);
  }

  function shelfControl() {
    return art?.template?.$player?.querySelector(".art-control-ztv-episodes") || null;
  }

  function askForEpisodes(wanted = {}) {
    clearTimeout(shelf.wait);
    // It usually comes at once. Empty places only show when it does not.
    shelf.wait = setTimeout(() => {
      shelf.row.replaceChildren(...Array.from({ length: 6 }, () => {
        const place = make("div", "ztv-ep is-waiting");
        place.append(make("span", "ztv-ep-picture"));
        return place;
      }));
    }, 160);
    send("episodes", wanted);
  }

  function receiveEpisodes(data) {
    if (!shelfOpen()) return;
    if (!data?.items?.length) {
      if (!shelf.data) closeShelf();
      return;
    }
    const same = shelf.data && shelf.data.season === data.season && shelf.data.range === data.range;
    // Pictures that came late, for a season the viewer has already left.
    if (data.update && !same) return;
    clearTimeout(shelf.wait);
    shelf.data = data;
    const several = data.seasons.length > 1;
    const chosen = data.seasons.find((entry) => entry.id === data.season);
    shelf.season.querySelector("span").replaceChildren(...seasonLines(chosen));
    shelf.season.title = [chosen?.main, chosen?.name].filter(Boolean).join(": ");
    shelf.season.classList.toggle("is-only", !several);
    shelf.season.disabled = !several;
    shelf.range.hidden = data.ranges.length < 2;
    shelf.range.querySelector("span").textContent = data.ranges[data.range] || "";
    const before = same ? [...shelf.row.children] : [];
    const cards = data.items.map((item, i) => {
      const facts = JSON.stringify(item);
      if (before[i]?.dataset.facts === facts) return before[i];
      const card = episodeCard(item, data);
      card.dataset.facts = facts;
      return card;
    });
    const held = before.indexOf(document.activeElement);
    if (!same || cards.some((card, i) => card !== before[i])) {
      const place = shelf.row.scrollLeft;
      shelf.row.replaceChildren(...cards);
      if (same) shelf.row.scrollLeft = place;
    }
    if (same) {
      if (held >= 0) cards[held]?.focus({ preventScroll: true });
      syncShelfSteps();
      return;
    }
    const at = Math.max(0, data.items.findIndex((item) => item.index === data.playing));
    placeShelf(at, true);
    // Ready to choose with the keys, also after changing season.
    (cards[at]?.disabled ? shelf.row : cards[at])?.focus({ preventScroll: true });
    syncShelfSteps();
  }

  // "Season 4 Part 2" whole, and its own name, often very long, smaller beside it.
  function seasonLines(season) {
    return [make("b", "", season?.main || ""), ...(season?.name ? [make("small", "", season.name)] : [])];
  }

  function episodeCard(item, data) {
    const playing = item.index === data.playing;
    const card = make("button", "ztv-ep");
    card.classList.toggle("is-playing", playing);
    card.classList.toggle("is-watched", item.watched && !playing);
    card.disabled = item.locked;
    if (playing) card.setAttribute("aria-current", "true");
    const picture = make("span", "ztv-ep-picture");
    picture.append(make("span", "ztv-ep-number", String(item.number)));
    if (data.backdrop) picture.style.setProperty("--series-picture", `url("${cssUrl(data.backdrop)}")`);
    const sources = [...(item.pictures || [])];
    if (sources.length) {
      const image = make("img");
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("load", () => image.classList.add("is-in"));
      image.addEventListener("error", () => {
        const next = sources.shift();
        if (next) image.src = next;
        else image.remove();
      });
      image.src = sources.shift();
      picture.append(image);
    }
    if (playing) {
      const now = make("span", "ztv-ep-now");
      const bars = make("i");
      bars.append(make("i"), make("i"), make("i"));
      now.append(bars, tr("Playing", "Viendo"));
      picture.append(now);
    } else if (item.watched) {
      const seen = make("span", "ztv-ep-seen");
      seen.innerHTML = SHELF_ICONS.tick;
      seen.setAttribute("role", "img");
      seen.setAttribute("aria-label", tr("Watched", "Visto"));
      picture.append(seen);
    }
    if (item.progress > 0) {
      const bar = make("span", "ztv-ep-bar");
      bar.style.setProperty("--done", `${item.progress}%`);
      picture.append(bar);
    }
    const title = make("strong", "ztv-ep-title", item.title);
    title.title = item.title;
    const meta = make("small", "ztv-ep-meta");
    if (item.isNew) meta.append(make("b", "", tr("New", "Nuevo")), item.meta ? " · " : "");
    meta.append(item.meta || "");
    card.append(picture, title, meta);
    card.addEventListener("click", () => chooseEpisode(item, card));
    return card;
  }

  function chooseEpisode(item, card) {
    if (item.index === shelf.data.playing) { closeShelf(); return; }
    if (shelf.root.classList.contains("is-changing")) return;
    shelf.root.classList.add("is-changing");
    card.classList.add("is-chosen");
    send("episode", { season: shelf.data.season, index: item.index, number: item.number });
    // The page replaces this player. If it could not, the shelf is free again.
    const timer = setTimeout(() => {
      shelf?.root.classList.remove("is-changing");
      card.classList.remove("is-chosen");
    }, 8000);
    playerCleanups.push(() => clearTimeout(timer));
  }

  // Cards always come whole: a move is a number of cards, never of pixels.
  function shelfMeasure() {
    const first = shelf.row.firstElementChild;
    const second = first?.nextElementSibling;
    const step = second ? second.offsetLeft - first.offsetLeft : first?.offsetWidth || 1;
    return { step, fit: Math.max(1, Math.round(shelf.row.clientWidth / step)) };
  }

  function placeShelf(index, now = false) {
    const { step, fit } = shelfMeasure();
    const left = Math.max(0, index - Math.floor((fit - 1) / 2)) * step;
    // A jump across the season is a cut: gliding past eighty cards only makes one wait.
    const far = Math.abs(left - shelf.row.scrollLeft) > step * fit * 2;
    const calm = now || far || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    shelf.row.scrollTo({ left, behavior: calm ? "instant" : "smooth" });
  }

  function turnShelf(direction) {
    const { step, fit } = shelfMeasure();
    const from = Math.round(shelf.row.scrollLeft / step);
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    shelf.row.scrollTo({ left: Math.max(0, from + direction * fit) * step, behavior: calm ? "instant" : "smooth" });
  }

  function syncShelfSteps() {
    const { scrollLeft, clientWidth, scrollWidth } = shelf.row;
    const fits = scrollWidth - clientWidth < 4;
    shelf.steps.forEach((button) => { button.hidden = fits; });
    shelf.steps[0].disabled = scrollLeft < 4;
    shelf.steps[1].disabled = scrollLeft > scrollWidth - clientWidth - 4;
  }

  let wheelRest = 0;
  let wheelAim = null;
  function wheelShelf(event) {
    if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    wheelRest += event.deltaMode ? event.deltaY * 40 : event.deltaY;
    const cards = Math.trunc(wheelRest / 50);
    if (!cards) return;
    wheelRest -= cards * 50;
    const { step } = shelfMeasure();
    const most = Math.round((shelf.row.scrollWidth - shelf.row.clientWidth) / step);
    // A fast wheel adds to where it was already going.
    const from = wheelAim && Date.now() - wheelAim.at < 400 ? wheelAim.index : Math.round(shelf.row.scrollLeft / step);
    wheelAim = { index: Math.max(0, Math.min(most, from + cards)), at: Date.now() };
    shelf.row.scrollTo({ left: wheelAim.index * step, behavior: "smooth" });
  }

  function openShelfMenu(kind) {
    if (!shelf.menu.hidden && shelf.menu.dataset.kind === kind) { closeShelfMenu(true); return; }
    const { data } = shelf;
    const button = shelf[kind];
    const choices = kind === "season" ? data.seasons : data.ranges.map((main, id) => ({ id, main }));
    const chosen = kind === "season" ? data.season : data.range;
    closeShelfMenu();
    shelf.menu.dataset.kind = kind;
    shelf.menu.setAttribute("role", "menu");
    shelf.menu.replaceChildren(...choices.map(({ id, main, name }) => {
      const row = make("button");
      const words = make("span");
      words.append(...seasonLines({ main, name }));
      row.append(words);
      if (name) row.title = name;
      row.setAttribute("role", "menuitemradio");
      row.setAttribute("aria-checked", String(id === chosen));
      if (id === chosen) row.insertAdjacentHTML("beforeend", SHELF_ICONS.tick);
      row.addEventListener("click", () => {
        closeShelfMenu(true);
        if (id !== chosen) askForEpisodes(kind === "season" ? { season: id } : { season: data.season, range: id });
      });
      return row;
    }));
    shelf.menu.style.left = `${button.offsetLeft}px`;
    shelf.menu.hidden = false;
    fitShelfMenu();
    button.setAttribute("aria-expanded", "true");
    const row = shelf.menu.querySelector('[aria-checked="true"]');
    row?.focus({ preventScroll: true });
    if (row) shelf.menu.scrollTop = row.offsetTop - (shelf.menu.clientHeight - row.offsetHeight) / 2;
  }

  // Over its button when there is room, over the cards on a low screen, and always as
  // tall as a number of whole lines.
  function fitShelfMenu() {
    const { menu, panel, root } = shelf;
    menu.style.maxHeight = "";
    const above = panel.offsetTop - 16;
    menu.classList.toggle("is-low", above < 240);
    const room = Math.min(above < 240 ? root.clientHeight - 24 : above, 440);
    const edges = menu.offsetHeight - menu.clientHeight;
    const last = [...menu.children].filter((row) => row.offsetTop + row.offsetHeight + edges <= room).pop();
    if (last) menu.style.maxHeight = `${last.offsetTop + last.offsetHeight + edges}px`;
  }

  function closeShelfMenu(back = false) {
    if (!shelf || shelf.menu.hidden) return;
    const button = shelf[shelf.menu.dataset.kind];
    shelf.menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (back) button.focus({ preventScroll: true });
  }

  // Arrows, for a keyboard and for a remote. True when the key was for the shelf.
  function shelfKey(key) {
    const active = document.activeElement;
    const inMenu = !shelf.menu.hidden;
    if (key === "Escape" || key === "Backspace") {
      if (inMenu) closeShelfMenu(true);
      else closeShelf();
      return true;
    }
    if (key === "e") { closeShelf(); return true; }
    const go = (nodes, from, to) => {
      const node = nodes[Math.max(0, Math.min(nodes.length - 1, to))];
      if (!node || node === nodes[from]) return;
      node.focus({ preventScroll: true });
    };
    const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 };
    if (inMenu) {
      if (!(key in moves) && key !== "Home" && key !== "End") return false;
      const rows = [...shelf.menu.children];
      const at = rows.indexOf(active);
      go(rows, at, key === "Home" ? 0 : key === "End" ? rows.length - 1 : at + moves[key]);
      document.activeElement.scrollIntoView?.({ block: "nearest" });
      return true;
    }
    if (!(key in moves) && !["Home", "End", "PageUp", "PageDown"].includes(key)) return false;
    const cards = [...shelf.row.querySelectorAll("button:not(:disabled)")];
    const head = [...shelf.panel.querySelectorAll(".ztv-shelf-head button")].filter((node) => !node.disabled && !node.hidden);
    const inHead = head.indexOf(active);
    if (inHead >= 0 && key !== "ArrowDown") {
      if (key === "ArrowLeft" || key === "ArrowRight") go(head, inHead, inHead + moves[key]);
      return true;
    }
    if (key === "ArrowUp") {
      shelf.last = active;
      head[0]?.focus({ preventScroll: true });
      return true;
    }
    const at = cards.indexOf(active);
    if (at < 0) {
      const home = cards.includes(shelf.last) ? shelf.last
        : shelf.row.querySelector(".is-playing") || cards[Math.round(shelf.row.scrollLeft / shelfMeasure().step)] || cards[0];
      home?.focus({ preventScroll: true });
      if (home) placeShelf([...shelf.row.children].indexOf(home));
      return true;
    }
    if (key === "ArrowDown") return true;
    const { fit } = shelfMeasure();
    const to = key === "Home" ? 0 : key === "End" ? cards.length - 1
      : key === "PageUp" ? at - fit : key === "PageDown" ? at + fit : at + moves[key];
    go(cards, at, to);
    placeShelf([...shelf.row.children].indexOf(document.activeElement));
    return true;
  }

  // ── Phone options sheet ─────────────────────────────────────────────────
  // A bottom sheet behind the "..." control, holding the secondary controls that
  // the <=760px rules take off the bar. Two levels: a root list showing each
  // setting and its current value, and a detail list of choices for one setting.
  //
  // Every entry is derived from what this stream and this browser actually
  // support - renditions come from the parsed HLS manifest, PiP from feature
  // detection. A capability that is absent produces no row rather than a dead one.
  //
  // No subtitle entry on purpose: nothing in the app ever populates the player's
  // `tracks` parameter, so the menu could only ever have rendered "Off". The
  // player still displays a subtitle when one is passed (adult sources force
  // Spanish); there is just no picker for something with nothing to pick.

  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const ASPECTS = [
    { id: "default", label: "Original" },
    { id: "4:3", label: "4:3" },
    { id: "16:9", label: "16:9" }
  ];

  function pipSupported() {
    const video = art?.video;
    return Boolean(
      video &&
      document.pictureInPictureEnabled &&
      !video.disablePictureInPicture &&
      typeof video.requestPictureInPicture === "function"
    );
  }

  // webFullscreenIsDistinct() lived here. Web fullscreen is disabled outright now,
  // so nothing consults it. Worth knowing if it is ever reinstated: it existed for
  // iOS Safari, which cannot fullscreen a container and falls back to the native
  // video shell - that is the one platform where "fill screen" did something real
  // fullscreen could not.

  function levelLabel(level) {
    if (level && Number(level.height) > 0) return `${level.height}p`;
    if (level && Number(level.bitrate) > 0) return `${Math.round(level.bitrate / 1000)} kbps`;
    return "Unknown";
  }

  function qualityOptions() {
    if (hlsLevels.length < 2) return [];
    const ordered = hlsLevels
      .slice()
      .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));
    return [{ id: -1, label: "Auto", detail: autoQualityDetail() }].concat(
      ordered.map((level) => ({ id: level.index, label: levelLabel(level) }))
    );
  }

  function autoQualityDetail() {
    if (!hls || !hls.autoLevelEnabled) return "";
    const active = hlsLevels.find((level) => level.index === hls.currentLevel);
    return active ? levelLabel(active) : "";
  }

  function currentQualityId() {
    if (!hls) return -1;
    // manualLevel is the rendition the user pinned and updates synchronously.
    // currentLevel is whatever is playing right now and lags a switch by a
    // segment or two - reading it made the row still say "1080p" immediately
    // after picking 720p. -1 means nothing is pinned, i.e. Auto.
    const manual = Number(hls.manualLevel);
    return Number.isFinite(manual) && manual >= 0 ? manual : -1;
  }

  async function togglePip() {
    const video = art?.video;
    if (!video || !pipSupported()) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch (error) {
      // Denied by policy or interrupted by a source switch. Nothing is broken,
      // and a console error here would fire on every unsupported browser.
    }
  }

  // ── Servers ─────────────────────────────────────────────────────────────
  // The page knows this episode's servers, checks the one that is pressed and
  // replaces this player once it has answered. Here they are only listed, in the
  // options. A page that sends no list (the 18+ side, a direct player link) gets
  // no row.
  function wireServerMenu() {
    drawnServerMenu = "";
    syncServerRow();
  }

  function askForServers() {
    // Other servers are still being looked up while this one plays.
    if (serverMenu) send("servers");
  }

  function receiveServers(value) {
    serverMenu = {
      current: String(value?.current || ""),
      checking: String(value?.checking || ""),
      servers: (Array.isArray(value?.servers) ? value.servers : []).filter((server) => server?.id && server.label)
    };
    if (value?.notice && art) art.notice.show = String(value.notice);
    syncServerRow();
  }

  function serverMenuValue() {
    if (serverMenu.checking) return "Checking...";
    return serverMenu.servers.find((server) => server.id === serverMenu.current)?.label || "";
  }

  function chooseServer(id) {
    const server = serverMenu.servers.find((entry) => entry.id === id);
    closeOptionsSheet();
    if (!server || (id === serverMenu.current && !serverMenu.checking)) return;
    // The TV has the episode: replacing this player would take the session with it.
    if (art.template.$player.classList.contains("ztv-is-casting")) {
      art.notice.show = tr("Stop casting to change the server.", "Deja de transmitir para cambiar de servidor.");
      return;
    }
    serverMenu.checking = id === serverMenu.current ? "" : id;
    if (serverMenu.checking) art.notice.show = `Checking ${server.label}...`;
    send("server", id);
  }

  function syncServerRow() {
    if (!art) return;
    const wanted = serverMenu?.servers.length > 1 ? JSON.stringify(serverMenu) : "";
    if (wanted === drawnServerMenu) return;
    drawnServerMenu = wanted;
    refreshOptionsSheet();
    art.template.$player.classList.toggle("ztv-has-servers", Boolean(wanted));
  }

  const row = (body) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + "</svg>";
  const SHEET_ICONS = {
    episodes: row('<rect x="2.500" y="9.500" width="14.500" height="10.500" rx="2"/><path d="M6 6.250h12A2.750 2.750 0 0 1 20.750 9v8.500"/>'),
    quality: row('<path d="M4 7h9m5 0h2M4 17h2m5 0h9"/><circle cx="15.500" cy="7" r="2.300"/><circle cx="8.500" cy="17" r="2.300"/>'),
    server: row('<rect x="3.500" y="4.500" width="17" height="6.200" rx="1.800"/><rect x="3.500" y="13.300" width="17" height="6.200" rx="1.800"/><path d="M7.500 7.600h.01M7.500 16.400h.01"/>'),
    enhance: row('<path d="m10.500 4 1.700 4.800L17 10.500l-4.800 1.700L10.500 17l-1.700-4.800L4 10.500l4.800-1.700ZM18 15.500l.8 2.200 2.200.8-2.200.8-.8 2.200-.8-2.200-2.200-.8 2.200-.8Z"/>'),
    sound: row('<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10.500v3"/>'),
    compare: row('<rect x="3" y="5" width="18" height="14" rx="2.500"/><path d="M12 3v18"/><path d="M12 5h6.500A2.500 2.500 0 0 1 21 7.500v9a2.500 2.500 0 0 1-2.500 2.500H12Z" fill="currentColor" stroke="none"/>'),
    speed: row('<path d="M5.200 18.500a9 9 0 1 1 13.600 0"/><path d="m12 13.500 3.600-4.200"/>'),
    aspect: row('<rect x="2.500" y="5" width="19" height="14" rx="2.500"/><path d="M6.500 11V9h2.500m8.500 4v2H15"/>'),
    flip: row('<path d="M12 4v16M8.500 7 3 17h5.500ZM15.500 7 21 17h-5.500Z"/>'),
    ambient: row('<rect x="7" y="8" width="10" height="8" rx="1.500"/><path d="M3.500 7v10M20.500 7v10M8 4.500h8M8 19.500h8"/>'),
    pip: row('<rect x="2.500" y="4.500" width="19" height="15" rx="2.500"/><rect x="12" y="11.500" width="6.500" height="5" rx="1" fill="currentColor" stroke="none"/>')
  };

  // A phone, or a player too narrow for a panel of its own over the bar.
  function compactPlayer() {
    return isPhonePlayer() || Boolean(window.matchMedia?.("(max-width: 760px)").matches);
  }

  function sheetMenus() {
    const menus = [];

    if (hlsLevels.length > 1) {
      menus.push({
        id: "quality",
        label: tr("Quality", "Calidad"),
        options: qualityOptions(),
        current: () => currentQualityId(),
        apply: (id) => { if (hls) hls.currentLevel = Number(id); }
      });
    } else if (hlsLevels.length === 1 && Number(hlsLevels[0].height) > 0) {
      // One rendition: state it, don't build a selector with a single choice.
      menus.push({ id: "quality", label: tr("Quality", "Calidad"), info: levelLabel(hlsLevels[0]) });
    }

    // High up: a phone held upright shows two rows of this sheet at a time.
    if (serverMenu?.servers.length > 1) {
      menus.push({
        id: "server",
        label: tr("Server", "Servidor"),
        info: serverMenu.checking ? "Checking..." : "",
        options: serverMenu.servers,
        current: () => serverMenu.current,
        apply: chooseServer
      });
    }

    if (canEnhance()) {
      menus.push({
        id: "enhance",
        label: tr("Enhance picture", "Mejorar imagen"),
        info: enhanceSize && `${enhanceLevel() === "strong" ? tr("Intense", "Intenso") : "Natural"} · ${enhanceSize}`,
        options: [
          { id: "off", label: tr("Off", "No") },
          { id: "natural", label: "Natural", detail: tr("closest to the original", "fiel al original") },
          { id: "strong", label: tr("Intense", "Intenso"), detail: tr("stronger lines", "líneas más marcadas") }
        ],
        current: enhanceLevel,
        apply: setEnhance
      });
      if (enhanceSize) menus.push({ id: "compare", label: tr("Hold to compare", "Mantén para comparar"), info: "Original", hold: holdToCompare });
    }

    if (canShapeSound()) {
      const open = !(art?.video?.readyState >= 2) || soundIsOpen(art.video);
      menus.push({
        id: "sound",
        label: tr("Sound", "Sonido"),
        ...(open ? {
          options: [
            { id: "normal", label: "Normal" },
            { id: "voices", label: tr("Clear voices", "Voces claras") },
            { id: "night", label: tr("Night mode", "Modo noche") }
          ],
          current: soundMode,
          apply: setSoundMode
        } : { info: tr("Not on this server", "No en este servidor") })
      });
    }

    menus.push({
      id: "speed",
      label: tr("Playback speed", "Velocidad"),
      options: SPEEDS.map((rate) => ({ id: String(rate), label: rate === 1 ? "Normal (1x)" : `${rate}x` })),
      current: () => String(art?.playbackRate ?? 1),
      apply: (id) => { if (art) art.playbackRate = Number(id); }
    });

    menus.push({
      id: "aspect",
      label: tr("Aspect ratio", "Formato de imagen"),
      options: ASPECTS,
      current: () => String(art?.aspectRatio || "default"),
      apply: (id) => { if (art) art.aspectRatio = id; }
    });

    if (!compactPlayer()) {
      menus.push({
        id: "flip",
        label: tr("Mirror", "Espejo"),
        options: [
          { id: "normal", label: tr("Off", "No") },
          { id: "horizontal", label: tr("Horizontal", "Horizontal") },
          { id: "vertical", label: tr("Vertical", "Vertical") }
        ],
        current: () => String(art?.flip || "normal"),
        apply: (id) => { if (art) art.flip = id; }
      });
      menus.push({
        id: "ambient",
        label: tr("Ambient light", "Luz ambiental"),
        isOn: ambientEnabled,
        toggle: () => setAmbientEnabled(!ambientEnabled())
      });
    }

    if (pipSupported()) {
      menus.push({
        id: "pip",
        label: tr("Picture-in-picture", "Imagen en imagen"),
        action: () => { togglePip(); closeOptionsSheet(); }
      });
    }

    if (canShowShelf()) {
      menus.unshift({
        id: "episodes",
        label: tr("Episodes", "Episodios"),
        action: () => { closeOptionsSheet({ silent: true }); openShelf(); }
      });
    }

    // "Fill screen" (web fullscreen) is gone - see fullscreenWeb in playerOptions.

    return menus;
  }

  function ensureOptionsSheet() {
    if (sheet) return sheet;
    const host = art?.template?.$player;
    if (!host) return null;

    const root = document.createElement("div");
    root.className = "ztv-sheet";
    root.hidden = true;
    root.innerHTML = [
      '<div class="ztv-sheet-scrim" data-sheet-close></div>',
      '<div class="ztv-sheet-panel" role="dialog" aria-modal="true" aria-label="' + tr("Player options", "Opciones del reproductor") + '" tabindex="-1">',
      '  <div class="ztv-sheet-grip" aria-hidden="true"></div>',
      '  <div class="ztv-sheet-head">',
      '    <button class="ztv-sheet-back" type="button" hidden aria-label="' + tr("Back to options", "Volver a las opciones") + '">',
      '      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 6-6 6 6 6"></path></svg>',
      '    </button>',
      '    <h2 class="ztv-sheet-title"></h2>',
      '    <button class="ztv-sheet-close" type="button" aria-label="' + tr("Close options", "Cerrar las opciones") + '">',
      '      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"></path></svg>',
      '    </button>',
      '  </div>',
      '  <div class="ztv-sheet-body"></div>',
      '</div>'
    ].join("");

    // Contained: a tap inside the sheet must never reach the tap-to-hide handler
    // or Artplayer's play/pause toggle on the picture behind it.
    root.addEventListener("click", (event) => {
      event.stopPropagation();
      if (event.target.closest("[data-sheet-close]")) closeOptionsSheet();
    });
    root.addEventListener("keydown", moveInSheet);

    sheet = {
      root,
      panel: root.querySelector(".ztv-sheet-panel"),
      back: root.querySelector(".ztv-sheet-back"),
      title: root.querySelector(".ztv-sheet-title"),
      body: root.querySelector(".ztv-sheet-body"),
      view: "root"
    };
    sheet.back.addEventListener("click", backToSheetRoot);
    root.querySelector(".ztv-sheet-close").addEventListener("click", () => closeOptionsSheet());
    host.appendChild(root);
    dragSheetAway(sheet);
    return sheet;
  }

  // Up and down walk the rows, as on a TV remote.
  function moveInSheet(event) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    const stops = [...sheet.root.querySelectorAll("button")].filter((button) => button.offsetParent);
    const at = stops.indexOf(sheet.root.getRootNode().activeElement);
    event.preventDefault();
    event.stopPropagation();
    stops[at < 0 ? 0 : Math.max(0, Math.min(stops.length - 1, at + step))]?.focus();
  }

  // On a phone the sheet follows the finger from its top, and goes if it is let go low.
  function dragSheetAway({ root, panel }) {
    let from = null, moved = 0, at = 0;
    panel.addEventListener("pointerdown", (event) => {
      if (root.classList.contains("is-floating") || !event.target.closest(".ztv-sheet-grip, .ztv-sheet-head") || event.target.closest("button")) return;
      from = event.clientY; moved = 0; at = event.timeStamp;
      panel.setPointerCapture?.(event.pointerId);
    });
    panel.addEventListener("pointermove", (event) => {
      if (from === null) return;
      moved = Math.max(0, event.clientY - from);
      panel.style.transition = "none";
      panel.style.transform = `translateY(${moved}px)`;
    });
    const drop = (event) => {
      if (from === null) return;
      const fast = moved > 24 && moved / Math.max(1, event.timeStamp - at) > 0.5;
      from = null;
      panel.style.transition = "";
      panel.style.transform = "";
      if (fast || moved > panel.offsetHeight / 3) closeOptionsSheet();
    };
    panel.addEventListener("pointerup", drop);
    panel.addEventListener("pointercancel", drop);
  }

  // One level gives way to the next: the panel grows or shrinks to its size while
  // the rows come in from the side they are on.
  function changeSheetLevel(side, draw) {
    const before = sheet.panel.offsetHeight;
    draw();
    if (!sheet.panel.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const timing = { duration: 240, easing: "cubic-bezier(.2, 0, 0, 1)" };
    sheet.panel.animate([{ height: `${before}px` }, { height: `${sheet.panel.offsetHeight}px` }], timing);
    sheet.body.animate([{ opacity: 0, transform: `translateX(${side * 28}px)` }, { opacity: 1, transform: "none" }], timing);
  }

  function backToSheetRoot() {
    const from = sheet.view;
    changeSheetLevel(-1, renderSheetRoot);
    sheet.body.querySelector(`[data-menu="${from}"]`)?.focus({ preventScroll: true });
  }

  function sheetRow({ id, label, value, chevron, checked, isOn, onClick, disabled }) {
    const row = document.createElement(onClick ? "button" : "div");
    row.className = "ztv-sheet-row" + (checked ? " is-checked" : "") + (disabled ? " is-static" : "");
    if (onClick) {
      row.type = "button";
      row.addEventListener("click", onClick);
      if (checked !== undefined) row.setAttribute("aria-checked", String(Boolean(checked)));
    }
    if (id) row.dataset.menu = id;
    if (SHEET_ICONS[id]) {
      const icon = document.createElement("span");
      icon.className = "ztv-sheet-row-icon";
      icon.innerHTML = SHEET_ICONS[id];
      row.appendChild(icon);
    }
    const text = document.createElement("span");
    text.className = "ztv-sheet-row-label";
    text.textContent = label;
    row.appendChild(text);
    if (value) {
      const meta = document.createElement("span");
      meta.className = "ztv-sheet-row-value";
      meta.textContent = value;
      row.appendChild(meta);
    }
    if (isOn !== undefined) {
      row.setAttribute("role", "switch");
      row.setAttribute("aria-checked", String(isOn));
      const knob = document.createElement("span");
      knob.className = "ztv-sheet-switch";
      row.appendChild(knob);
    } else if (checked) {
      const tick = document.createElement("span");
      tick.className = "ztv-sheet-tick";
      tick.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 13 4 4 10-10"></path></svg>';
      row.appendChild(tick);
    } else if (chevron) {
      const arrow = document.createElement("span");
      arrow.className = "ztv-sheet-chevron";
      arrow.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 6 6 6-6 6"></path></svg>';
      row.appendChild(arrow);
    }
    return row;
  }

  function renderSheetRoot() {
    if (!sheet) return;
    sheet.view = "root";
    sheet.back.hidden = true;
    sheet.root.classList.add("is-root");
    sheet.title.textContent = tr("Options", "Opciones");
    sheet.body.replaceChildren();
    sheet.body.setAttribute("role", "list");

    sheetMenus().forEach((menu) => {
      if (menu.options) {
        const current = menu.options.find((option) => String(option.id) === String(menu.current()));
        sheet.body.appendChild(sheetRow({
          id: menu.id,
          label: menu.label,
          value: menu.info || (current ? current.label : ""),
          chevron: true,
          onClick: () => changeSheetLevel(1, () => renderSheetDetail(menu.id))
        }));
        return;
      }
      if (menu.toggle) {
        const knob = sheetRow({
          id: menu.id,
          label: menu.label,
          value: menu.info,
          isOn: menu.isOn(),
          onClick: () => { menu.toggle(); knob.setAttribute("aria-checked", String(menu.isOn())); }
        });
        sheet.body.appendChild(knob);
        return;
      }
      if (menu.hold) {
        const held = sheetRow({ id: menu.id, label: menu.label, value: menu.info, onClick: () => {} });
        menu.hold(held);
        sheet.body.appendChild(held);
        return;
      }
      if (menu.action) {
        const info = typeof menu.info === "function" ? menu.info() : menu.info;
        sheet.body.appendChild(sheetRow({ id: menu.id, label: menu.label, value: info || "", onClick: menu.action }));
        return;
      }
      sheet.body.appendChild(sheetRow({ id: menu.id, label: menu.label, value: menu.info, disabled: true }));
    });
  }

  function renderSheetDetail(menuId) {
    if (!sheet) return;
    const menu = sheetMenus().find((entry) => entry.id === menuId);
    if (!menu || !menu.options) { renderSheetRoot(); return; }
    // The list of servers is drawn again while it is open, when a check ends.
    const again = menuId === "server" && sheet.view === menuId;
    const place = again ? sheet.body.scrollTop : 0;
    const focused = again ? [...sheet.body.children].indexOf(document.activeElement) : -1;
    sheet.view = menuId;
    sheet.root.classList.remove("is-root");
    sheet.back.hidden = Boolean(sheet.shortcut);
    sheet.title.textContent = menu.label;
    sheet.body.replaceChildren();

    const selected = String(menu.current());
    menu.options.forEach((option) => {
      const isCurrent = String(option.id) === selected;
      sheet.body.appendChild(sheetRow({
        label: option.detail ? `${option.label} (${option.detail})` : option.label,
        checked: isCurrent,
        onClick: () => {
          menu.apply(option.id);
          if (sheet.shortcut) closeOptionsSheet();
          else backToSheetRoot();
        }
      }));
    });
    if (again) {
      sheet.body.children[focused]?.focus({ preventScroll: true });
      sheet.body.scrollTop = place;
      return;
    }
    // What is chosen now, in the middle of the list if the list is longer than the panel.
    const chosen = sheet.body.querySelector(".is-checked") || sheet.body.firstElementChild;
    chosen?.focus({ preventScroll: true });
    if (chosen) sheet.body.scrollTop = chosen.offsetTop - sheet.body.offsetTop - (sheet.body.clientHeight - chosen.offsetHeight) / 2;
  }

  // On a wide player the options float over the bar, by the button that opened them,
  // and grow out of it: the picture stays clear and the bar stays in reach. On a
  // phone they rise from the bottom, over the bar.
  let sheetLeaving = 0;
  let sheetPage = null;

  // An upright phone has the picture at the top, too low for a list: there the sheet
  // rises over the whole page that holds this player. Its styles go with it, in a
  // shadow root, so neither side can change the other.
  function pageForSheet() {
    try {
      if (!compactPlayer() || window.innerHeight > 460 || isFullscreen() || pageScreen()?.isFull()) return null;
      const page = window.parent !== window ? window.parent.document : null;
      if (!page?.body?.attachShadow || window.parent.innerHeight < window.innerHeight * 1.5) return null;
      const place = page.createElement("div");
      place.style.cssText = "position:fixed;inset:0;z-index:2147483000";
      const inside = place.attachShadow({ mode: "open" });
      const style = page.createElement("style");
      const wanted = (rules) => [...rules].map((rule) => rule.cssRules && rule.media
        ? `@media ${rule.media.mediaText}{${wanted(rule.cssRules)}}`
        : rule.selectorText?.includes("ztv-sheet") ? rule.cssText : "").join("");
      style.textContent = [...document.styleSheets].map((list) => { try { return wanted(list.cssRules); } catch (error) { return ""; } }).join("");
      inside.appendChild(style);
      page.body.appendChild(place);
      return place;
    } catch (error) { return null; } // the page is of another origin
  }

  function leavePageSheet() {
    sheetPage?.remove();
    sheetPage = null;
  }
  window.addEventListener("pagehide", leavePageSheet);

  function openOptionsSheet(shortcut = "") {
    const instance = ensureOptionsSheet();
    if (!instance) return;
    const { root, panel } = instance;
    window.clearTimeout(sheetLeaving);
    leavePageSheet();
    sheetPage = pageForSheet();
    (sheetPage?.shadowRoot || art.template.$player).appendChild(root);
    sheetControl()?.setAttribute("aria-expanded", "false");
    renderSheetRoot();
    instance.shortcut = shortcut === "speed" ? "speed" : "";
    const floating = !compactPlayer();
    root.classList.remove("is-open");
    root.classList.toggle("is-speed", Boolean(instance.shortcut));
    root.classList.toggle("is-floating", floating);
    root.hidden = false;
    art.template.$player.classList.add("has-options");
    sheetControl()?.setAttribute("aria-expanded", "true");
    if (instance.shortcut) renderSheetDetail("speed");
    else askForServers();
    try { art.controls.show = floating || Boolean(sheetPage); } catch (error) {}
    if (floating) placeSheet();
    else ["margin", "maxHeight", "transformOrigin"].forEach((name) => { panel.style[name] = ""; });
    void panel.offsetHeight; // its first place, so that it moves from there
    root.classList.add("is-open");
    if (instance.shortcut) instance.body.querySelector(".is-checked")?.focus({ preventScroll: true });
    else panel.focus({ preventScroll: true });
  }

  function placeSheet() {
    const { panel, root } = sheet;
    const box = art.template.$player.getBoundingClientRect();
    const line = art.template.$player.querySelector(".art-progress")?.getBoundingClientRect();
    const button = sheetControl()?.getBoundingClientRect();
    const edge = Math.max(12, line ? box.right - line.right : 12);
    const below = Math.max(64, line ? box.bottom - line.top + 10 : 96);
    const width = panel.offsetWidth;
    const middle = button?.width ? box.right - (button.left + button.width / 2) : edge + width / 2;
    const right = Math.max(edge, Math.min(box.width - edge - width, middle - width / 2));
    panel.style.margin = `0 ${right}px ${below}px 0`;
    panel.style.maxHeight = `${Math.max(150, box.height - below - 14)}px`;
    panel.style.transformOrigin = `${width - (middle - right)}px 100%`;
    root.style.setProperty("--sheet-bar", `${below - 10}px`);
  }

  // The bar does not go to sleep under the panel, and the panel follows the player.
  function keepSheetInPlace() {
    const host = art.template.$player;
    art.on("control", (shown) => {
      if (!shown && optionsSheetOpen() && sheet.root.classList.contains("is-floating")) art.controls.show = true;
    });
    const follow = () => {
      if (!optionsSheetOpen()) return;
      if (sheetPage || sheet.root.classList.contains("is-floating") === compactPlayer()) closeOptionsSheet({ silent: true });
      else if (!compactPlayer()) placeSheet();
    };
    window.addEventListener("resize", follow);
    playerCleanups.push(() => window.removeEventListener("resize", follow));
    // Another button of the bar: the panel goes and the button does its work.
    const aside = (event) => {
      if (optionsSheetOpen() && !event.target.closest?.(".ztv-sheet, .art-control-ztv-more, .art-control-ztv-rate")) closeOptionsSheet({ silent: true });
    };
    host.addEventListener("pointerdown", aside, true);
    playerCleanups.push(() => host.removeEventListener("pointerdown", aside, true));
  }

  // The button the options belong to.
  function sheetControl() {
    return art?.template?.$player?.querySelector(sheet?.shortcut ? ".art-control-ztv-rate" : ".art-control-ztv-more") || null;
  }

  function closeOptionsSheet(options = {}) {
    if (!optionsSheetOpen()) return;
    const { root } = sheet;
    const control = sheetControl();
    root.classList.remove("is-open");
    window.clearTimeout(sheetLeaving);
    sheetLeaving = window.setTimeout(() => { root.hidden = true; leavePageSheet(); }, 260);
    art?.template?.$player?.classList.remove("has-options");
    sheet.shortcut = "";
    control?.setAttribute("aria-expanded", "false");
    if (options.silent) return;
    try { art.controls.show = true; } catch (error) {}
    // The bar has to be back on screen before the trigger can take focus.
    control?.focus();
  }

  function toggleOptionsSheet() {
    if (optionsSheetOpen() && !sheet.shortcut) closeOptionsSheet();
    else openOptionsSheet();
  }

  function optionsSheetOpen() {
    return Boolean(sheet?.root.classList.contains("is-open"));
  }

  // Renditions arrive after the sheet may already be on screen (MANIFEST_PARSED
  // fires late on a slow manifest), so re-render rather than showing a stale list.
  function refreshOptionsSheet() {
    if (!optionsSheetOpen()) return;
    if (sheet.view === "root") {
      // Whoever moves with the keys stays on the same row.
      const focused = sheet.root.getRootNode().activeElement?.dataset?.menu;
      renderSheetRoot();
      if (focused) sheet.body.querySelector(`[data-menu="${focused}"]`)?.focus({ preventScroll: true });
    } else renderSheetDetail(sheet.view);
  }
  // Archive MP4s can return a valid 206 and still lose Chrome's demuxer
  // on a second seek. Use the same validated file through the bounded relay
  // once, without tearing down the iframe or starting another provider race.
  function installDirectMediaRecovery(video) {
    let relay, direct;
    try {
      direct = new URL(sourceUrl);
      relay = new URL(castSourceUrl, location.origin);
      if (direct.protocol !== "https:" || !/(^|\.)archive\.org$/i.test(direct.hostname)
        || !/\.mp4$/i.test(direct.pathname) || direct.search || direct.hash || direct.port
        || direct.username || direct.password || relay.origin !== location.origin
        || relay.pathname !== "/api/source" || relay.searchParams.get("url") !== direct.href) return;
    } catch { return; }
    let used = false, retried = false, restore, deadline, seekDeadline, metadataDeadline;
    let frameId, priorPts, lastAdvance = Date.now(), nudged = false, awaitingRelay = false;
    const canObserve = typeof video.requestVideoFrameCallback === "function";
    const resetClock = () => { priorPts = undefined; lastAdvance = Date.now(); };
    let relaySeekedAt = null, owner = null, disposed = false, seekGeneration = 0;
    const cancelSeekCheck = () => { ++seekGeneration; clearTimeout(seekDeadline); };
    const progress = () => {
      if (owner && video.readyState === 0 && !video.error) owner.progressAt = Date.now();
    };
    video.addEventListener("progress", progress);
    retargetRecovery = target => {
      if (!owner || disposed || art?.video !== video || !Number.isFinite(target)) return false;
      owner.target = Math.max(0, target);
      if (pendingPreview) pendingPreview.target = owner.target;
      resetClock();
      cancelSeekCheck();
      if (video.readyState > 0) return false;
      primeProgressivePosition(video, owner.target);
      return true;
    };
    const finishSeek = () => {
      cancelSeekCheck();
      if (awaitingRelay) relaySeekedAt = Date.now();
    };
    const cleanup = () => {
      cancelSeekCheck();
      awaitingRelay = false;
      owner = null;
      clearTimeout(metadataDeadline);
      clearTimeout(deadline);
      if (restore) video.removeEventListener("loadedmetadata", restore);
      video.removeEventListener("playing", cleanup);
    };
    // A playing event can precede a usable frame. Require increasing PTS on
    // this video after each seek, including the relay's metadata restore.
    const presented = (_, frame) => {
      if (disposed || art?.video !== video || playbackFailureReported) return;
      if (!video.seeking && !video.paused && Number.isFinite(frame.mediaTime)
        && (!owner || (video.readyState >= 2 && Math.abs(frame.mediaTime - video.currentTime) < 0.5
          && (priorPts !== undefined || Math.abs(frame.mediaTime - owner.target) < 0.5)))) {
        if (frame.mediaTime > priorPts) {
          lastAdvance = Date.now();
          if (awaitingRelay) cleanup();
        }
        priorPts = frame.mediaTime;
      }
      frameId = video.requestVideoFrameCallback(presented);
    };
    const retry = (event, secondAttempt = false, pending = null) => {
      if (disposed || (secondAttempt ? !used || retried || awaitingRelay : used) || art?.video !== video || playbackFailureReported || isCasting()
        || (event && ![2, 3, 4].includes(video.error?.code))) return false;
      used = true;
      retried = secondAttempt;
      // Only try direct again if the relay never supplied metadata. After
      // successful relay playback reconnect there, since the original range
      // reader already failed and returning to it can reproduce code 9.
      const backToDirect = Boolean(pending);
      cancelSeekCheck();
      const target = pending?.target ?? (video.seeking || video.currentTime > 0 ? video.currentTime : Math.max(0, lastProgressPosition, startAt));
      const rate = pending?.rate ?? video.playbackRate;
      const op = owner = { target, progressAt: -Infinity, failedDirect: Boolean(event || video.error) };
      const owns = () => owner === op && !disposed && art?.video === video && !playbackFailureReported;
      ++playGeneration;
      event?.stopImmediatePropagation();
      cancelScheduledRecovery();
      clearStartupWatchdog();
      clearStallWatchdog();
      showLoading();
      send("recover", { reason: backToDirect ? "relay-direct" : retried ? "relay-reconnect" : "direct-relay", ...getStatus() });
      restore = () => {
        if (!owns() || video.error) return;
        video.playbackRate = rate;
        if (op.target > 0 && op.target < playableDuration(video)) {
          armSeekRecoveryGrace();
          if (!video.seeking || Math.abs(video.currentTime - op.target) > 0.01) video.currentTime = op.target;
        }
        startPlayback(video);
      };
      video.addEventListener("loadedmetadata", restore, { once: true });
      resetClock();
      awaitingRelay = true;
      relaySeekedAt = null;
      if (!canObserve) video.addEventListener("playing", cleanup, { once: true });
      const expire = () => {
        if (owner !== op) return;
        cleanup();
        if (art?.video === video && !video.error && !playbackFailureReported && !video.ended
          && !document.hidden && !isCasting() && (!video.paused || video.readyState < 1 || pendingPreview)) {
          playbackFailureReported = true;
          send("error", "direct-relay-timeout");
        }
      };
      deadline = setTimeout(() => {
        // A completed seek can race the deadline by less than one frame.
        // Keep the network deadline. Only a ready, newly landed relay gets
        // one short presentation window to prove two advancing frames.
        if (owner !== op) return;
        const elapsed = relaySeekedAt === null ? Infinity : Date.now() - relaySeekedAt;
        if (canObserve && !pending && awaitingRelay && elapsed >= 0 && elapsed < 200
          && art?.video === video && video.isConnected && !video.error && !video.ended
          && !video.seeking && !video.paused && !document.hidden && !isCasting()
          && !playbackFailureReported && video.readyState >= 3 && Math.abs(video.currentTime - op.target) < 0.5) {
          deadline = setTimeout(expire, 200 - elapsed);
          return;
        }
        expire();
      }, pending?.remaining ?? 8000);
      // A relay can fail before loadedmetadata, leaving a reset clock and no
      // running status loop. Reserve the remainder of the same 8s deadline
      // for the already playing direct resource, retaining the original seek.
      if (canObserve && !retried && playbackHasStarted && target > 0) {
        const expires = Date.now() + 8000;
        const checkMetadata = () => {
          const now = Date.now(), remaining = expires - now;
          if (remaining <= 0 || !owns() || video.readyState !== 0 || video.error
            || !video.isConnected || isCasting() || document.hidden || op.failedDirect) return;
          // Progress is a liveness hint only. Never reset the absolute deadline.
          if (now - op.progressAt < 1500) {
            if (remaining > 1500) metadataDeadline = setTimeout(checkMetadata, 1000);
            return;
          }
          cleanup();
          retry(null, true, { target: op.target, rate, remaining });
        };
        metadataDeadline = setTimeout(checkMetadata, 4000);
      }
      video.dataset.directRecovery = backToDirect ? "returned" : "relay";
      if (canObserve && video.style) protectResumePreview(video, target, false);
      stopProgressiveMse(video);
      if (backToDirect || !startProgressiveMse(video, relay.href, target, { onProgress: () => { if (owner === op) op.progressAt = Date.now(); } })) {
        video.src = backToDirect ? direct.href : relay.href;
        primeProgressivePosition(video, target);
      }
      return true;
    };
    // Chrome may leave a range seek pending after 206 with no decoder
    // error. Only intervene while that exact foreground seek is still stuck.
    const checkSeek = () => {
      relaySeekedAt = null;
      cancelSeekCheck();
      resetClock();
      if (owner) {
        // A native seek aborts obsolete range I/O. Adopt the newest target
        // without restarting the transfer budget or arming another watchdog.
        if (video.readyState >= 1 && video.seeking) owner.target = video.currentTime;
        return;
      }
      if ((used && !canObserve) || !playbackHasStarted || video.paused || document.hidden) return;
      const target = video.currentTime;
      const generation = seekGeneration;
      seekDeadline = setTimeout(() => {
        if (disposed || generation !== seekGeneration || !video.isConnected || video.paused || video.ended || !video.seeking || document.hidden
          || Math.abs(video.currentTime - target) > 0.1) return;
        if (art?.video !== video || isCasting()) return;
        if (!used) retry();
        else if (!awaitingRelay) reportPlaybackStall("relay-seek", 8000);
      }, used ? 8000 : 2500);
    };
    video.addEventListener("seeking", checkSeek);
    video.addEventListener("seeked", finishSeek);
    // Capture first so the library cannot start its independent retry loop.
    const onMediaError = event => {
      if (disposed || art?.video !== video || ![2, 3, 4].includes(video.error?.code) || isCasting()) return;
      if (retry(event)) return;
      event.stopImmediatePropagation();
      cleanup();
      clearStartupWatchdog();
      reportPlaybackStall("relay-media", 0);
    };
    video.addEventListener("error", onMediaError, true);
    if (canObserve) {
      frameId = video.requestVideoFrameCallback(presented);
      video.addEventListener("pause", resetClock);
      video.addEventListener("play", resetClock);
      document.addEventListener("visibilitychange", resetClock);
      checkDirectFrames = current => {
        if (disposed || art?.video !== video) return false;
        if (owner && current === video) return true;
        if (current !== video || !video.isConnected || video.paused || video.ended || video.error
          || document.hidden || video.seeking || isCasting() || playbackFailureReported) {
          resetClock();
          return false;
        }
        if (awaitingRelay) return true;
        const stalled = Date.now() - lastAdvance;
        if (stalled < 3000) return false;
        // Progressive TimeRanges can be byte-based estimates. HAVE_CURRENT_DATA
        // with no next frame on a slow relay is not proof of decoder failure.
        // Reconnect once to the validated relay with the original target.
        if (used && !retried && video.readyState <= 2 && retry(null, true)) return true;
        // Flush a wedged decoder once in place, only in a contiguous buffer.
        // No new player, URL, reload or extra fragment probe.
        if (!nudged && bufferedAhead(video) > 2 && video.readyState >= 3) {
          nudged = true;
          resetClock();
          cancelScheduledRecovery();
          clearStallWatchdog();
          send("recover", { reason: "frame-resync", ...getStatus() });
          video.currentTime += 0.05;
          return true;
        }
        if (stalled < PLAYBACK_STALL_DEADLINE_MS) return false;
        if (!retry()) reportPlaybackStall("frame-watchdog", stalled);
        return true;
      };
    }
    video.dataset.directRecovery = "armed";
    retryDirectMedia = retry;
    playerCleanups.push(() => {
      disposed = true;
      cleanup();
      video.removeEventListener("progress", progress);
      video.removeEventListener("seeking", checkSeek);
      video.removeEventListener("seeked", finishSeek);
      video.removeEventListener("error", onMediaError, true);
      if (canObserve) {
        video.cancelVideoFrameCallback(frameId);
        video.removeEventListener("pause", resetClock);
        video.removeEventListener("play", resetClock);
        document.removeEventListener("visibilitychange", resetClock);
        checkDirectFrames = null;
      }
      retryDirectMedia = null;
      retargetRecovery = null;
    });
  }

  // A relay progressive source has no direct reader to fall back to. One
  // transient upstream failure (a 502 on one range) ends the element with a
  // network error, the page then excludes the media, and the library's own
  // retry reloads from time zero. Reconnect the same relay once at the playback
  // position (through MSE where eligible), at most once per 30 s of playback.
  // After an upstream failure the relay holds a short per-media cooldown and
  // answers 502 with Retry-After. A one-byte probe waits that out (within
  // RELAY_COOLDOWN_BUDGET_MS) before reattaching, so the reconnect is not spent
  // inside the cooldown. A longer cooldown (403/429) or a failure that persists
  // is reported to the page as before, so failover is not delayed for it.
  const RELAY_COOLDOWN_BUDGET_MS = 20000;
  const RELAY_PROBES = 4;
  function installRelayReconnect(video) {
    if (sourceIsHls || retryDirectMedia) return;
    let relay;
    try { relay = new URL(sourceUrl, location.origin); } catch { return; }
    if (relay.origin !== location.origin || relay.pathname !== "/api/source") return;
    let disposed = false, pending = null, lastAt = -Infinity, deadline = 0;
    const settle = () => {
      clearTimeout(deadline);
      deadline = 0;
      pending?.controller.abort();
      pending = null;
    };
    const live = op => pending === op && !disposed && art?.video === video;
    // A seek while the reconnect is pending belongs to it: the element is in an
    // error state, so a seek applied there would be lost when the relay is
    // reattached. Keep only the latest target; the cooldown, the probe budget
    // and the once-per-30 s limit are not reset by it.
    const retarget = target => {
      const op = pending;
      if (!op || !live(op) || !Number.isFinite(target)) return false;
      op.target = Math.max(0, target);
      if (pendingPreview) pendingPreview.target = op.target;
      if (!op.attached) return true;
      if (video.readyState > 0) return false;
      primeProgressivePosition(video, op.target);
      return true;
    };
    const giveUp = (op, elapsed) => {
      settle();
      if (art?.video === video && !document.hidden && !isCasting()) reportPlaybackStall("relay-reconnect", elapsed);
    };
    // Resolves true once the relay serves the media again, false when the
    // cooldown exceeds the budget, the relay keeps failing, or the op ended.
    const relayReady = async op => {
      const began = Date.now();
      for (let probe = 1; probe <= RELAY_PROBES; probe++) {
        let wait = 1000;
        try {
          const response = await fetch(relay.href, { headers: { Range: "bytes=0-0" }, cache: "no-store",
            credentials: "same-origin", signal: op.controller.signal });
          if (response.status === 206 || response.status === 200) {
            response.body?.cancel().catch(() => {});
            return live(op);
          }
          const header = Number(response.headers.get("retry-after"));
          let body = null;
          try { body = await response.json(); } catch { /* no JSON body */ }
          const hinted = Number.isFinite(header) && header > 0 ? header * 1000 : Number(body?.retryAfterMs) || 0;
          if (![502, 503, 504].includes(response.status)) return false;
          if (hinted > 0) wait = hinted + 250;
        } catch {
          if (op.controller.signal.aborted) return false;
        }
        if (!live(op) || probe === RELAY_PROBES || Date.now() - began + wait > RELAY_COOLDOWN_BUDGET_MS) return false;
        await new Promise(resolve => { op.timer = setTimeout(resolve, wait); });
        if (!live(op)) return false;
      }
      return false;
    };
    const reattach = op => {
      op.attached = true;
      video.addEventListener("loadedmetadata", () => {
        if (pending !== op || art?.video !== video) return;
        video.playbackRate = op.rate;
        armSeekRecoveryGrace();
        // A resume preview starts playback once a frame at the target is shown.
        if (!pendingPreview) startPlayback(video);
      }, { once: true });
      deadline = setTimeout(() => {
        if (pending !== op || disposed) return;
        if (!video.error && video.currentTime > op.target + 0.2) settle();
        else giveUp(op, 12000);
      }, 12000);
      if (video.style) protectResumePreview(video, op.target);
      stopProgressiveMse(video);
      if (!startProgressiveMse(video, relay.href, op.target)) {
        video.src = relay.href;
        primeProgressivePosition(video, op.target);
      }
    };
    // Capture first so the library cannot start its independent retry loop.
    const onMediaError = event => {
      if (disposed || pending || art?.video !== video || video.error?.code !== 2 || !playbackHasStarted
        || playbackFailureReported || isCasting()) return;
      const target = Math.max(0, Number(video.currentTime) || 0, lastProgressPosition);
      if (target < lastAt + 30) return;
      event.stopImmediatePropagation();
      lastAt = target;
      const op = pending = { target, rate: video.playbackRate, controller: new AbortController(), timer: 0 };
      op.controller.signal.addEventListener("abort", () => clearTimeout(op.timer));
      const began = Date.now();
      cancelScheduledRecovery();
      clearStartupWatchdog();
      clearStallWatchdog();
      showLoading();
      send("recover", { reason: "relay-reconnect", ...getStatus() });
      relayReady(op).then(ready => {
        if (!live(op)) return;
        if (ready) reattach(op);
        else giveUp(op, Date.now() - began);
      });
    };
    const progressed = () => {
      if (pending && !video.error && video.currentTime > pending.target + 0.2) settle();
    };
    video.addEventListener("error", onMediaError, true);
    video.addEventListener("timeupdate", progressed);
    const ownedTarget = () => (pending && live(pending) ? pending.target : null);
    retargetRecovery = retarget;
    pendingRelayTarget = ownedTarget;
    playerCleanups.push(() => {
      disposed = true;
      settle();
      if (retargetRecovery === retarget) retargetRecovery = null;
      if (pendingRelayTarget === ownedTarget) pendingRelayTarget = null;
      video.removeEventListener("error", onMediaError, true);
      video.removeEventListener("timeupdate", progressed);
    });
  }

  // Set the default start position before the demuxer presents frame zero.
  // loadedmetadata still validates the target against the replacement duration.
  function primeProgressivePosition(video, target) {
    if (target > 0 && video.readyState === 0) {
      try { video.currentTime = target; } catch { /* metadata fallback below */ }
    }
  }

  function progressiveMseEligible(url) {
    if (!MSE_PROGRESSIVE || sourceIsHls || !window.ZenkaiMseSession?.supported()) return false;
    try {
      const resolved = new URL(url, location.origin);
      if (resolved.origin !== location.origin) return false;
      // The relay names its upstream; anything other than MP4 stays native.
      const inner = resolved.pathname === "/api/source" ? new URL(resolved.searchParams.get("url") || "") : resolved;
      return !/\.(?:m3u8|webm|mkv|ts)$/i.test(inner.pathname) && !/m3u8|mpegurl|hls/i.test(params.get("type") || "");
    } catch { return false; }
  }

  function stopProgressiveMse(video) {
    if (mseSession && mseSession.video === video) mseSession.destroy();
    if (mseSession && !mseSession.active) mseSession = null;
  }

  // Returns false when MSE cannot be used, so the caller loads natively.
  function startProgressiveMse(video, url, target, { onProgress, megaLink } = {}) {
    if (megaLink && !window.ZenkaiMseSession?.supported()) return false;
    if (!megaLink && (!(target > 0) || !progressiveMseEligible(url))) return false;
    stopProgressiveMse(video);
    const owns = () => mseSession === session && art?.video === video && !playbackFailureReported;
    const session = window.ZenkaiMseSession.start({
      video,
      url: new URL(url, location.origin).href,
      megaLink,
      target,
      onProgress,
      onUnsupported(reason) {
        if (!owns()) return;
        mseSession = null;
        if (megaLink) return reportPlaybackStall("share-unsupported", 0);
        video.dataset.mse = "native";
        send("recover", { reason: "mse-native:" + String(reason).slice(0, 60), ...getStatus() });
        video.src = url;
        primeProgressivePosition(video, target);
      },
      onFatal(reason) {
        if (!owns()) return;
        mseSession = null;
        reportPlaybackStall("mse-" + reason, 0);
      }
    });
    if (!session) return false;
    mseSession = session;
    video.dataset.mse = "active";
    primeProgressivePosition(video, target);
    playerCleanups.push(() => stopProgressiveMse(video));
    return true;
  }

  function protectResumePreview(video, target = startAt, deferredPlay = true) {
    pendingPreview?.discard();
    if (sourceIsHls || target <= 0 || !video.requestVideoFrameCallback) return;
    const opacity = video.style.opacity;
    let ticket, timeout, submitted;
    video.style.opacity = "0";
    const guard = pendingPreview = { discard, target };
    const owns = () => pendingPreview === guard && art?.video === video && !playbackFailureReported;
    function discard() {
      if (pendingPreview !== guard) return;
      pendingPreview = null;
      clearTimeout(timeout);
      video.cancelVideoFrameCallback(ticket);
      video.removeEventListener("seeking", adopt);
      video.removeEventListener("seeked", verify);
      video.style.opacity = opacity;
    }
    function adopt() {
      if (owns() && video.readyState >= 1 && video.seeking && Math.abs(video.currentTime - guard.target) > 0.01) {
        guard.target = video.currentTime;
        submitted = undefined;
      }
    }
    function verify() {
      if (!owns() || video.error || video.seeking || video.readyState < 2 || !Number.isFinite(submitted)) return;
      const wanted = guard.target < playableDuration(video) ? guard.target : 0;
      if (Math.abs(submitted - wanted) >= 0.5 || Math.abs(submitted - video.currentTime) >= 0.5) return;
      discard();
      hideLoading();
      if (deferredPlay && !guard.paused) startPlayback(video);
    }
    const next = (_, frame) => {
      if (!owns()) return;
      if (frame.width) submitted = frame.mediaTime;
      verify();
      if (owns()) ticket = video.requestVideoFrameCallback(next);
    };
    video.addEventListener("seeking", adopt);
    video.addEventListener("seeked", verify);
    // Never expose an unverified preview on expiry. The relay has its own
    // absolute deadline, so only initial resume needs a separate failover.
    if (deferredPlay) timeout = setTimeout(() => {
      if (owns() && !video.error && !document.hidden && !isCasting()) reportPlaybackStall("resume-frame", 8000);
    }, 8000);
    ticket = video.requestVideoFrameCallback(next);
    playerCleanups.push(discard);
  }

  function wireArtEvents() {
    if (!art) return;
    const video = art.video;
    if (video) {
      video.preload = "auto";
      protectResumePreview(video);
      if (!sourceIsHls) primeProgressivePosition(video, startAt);
      installDirectMediaRecovery(video);
      installRelayReconnect(video);
    }

    art.on("ready", () => {
      makeCustomControlsAccessible();
      syncNextEpisodeControl();
      send("ready", getStatus());
      send("loadedmetadata", getStatus());
      armStartupWatchdog();
      if (forceSubtitles && art.subtitle) {
        try { art.subtitle.show = true; } catch (error) {}
      }
    });

    let initialMetadata = true;
    art.on("video:loadedmetadata", () => {
      if (initialMetadata && !hls && startAt > 0 && !["relay", "returned"].includes(video.dataset.directRecovery)) {
        const target = startAt < playableDuration(video) ? startAt : 0;
        armSeekRecoveryGrace();
        if (!video.seeking || Math.abs(video.currentTime - target) > 0.01) video.currentTime = target;
      }
      initialMetadata = false;
      send("loadedmetadata", getStatus());
      reportResolution();
    });
    art.on("video:durationchange", () => {
      send("durationchange", getStatus());
    });
    art.on("video:progress", () => {
      send("progress", getStatus());
    });
    art.on("video:loadeddata", () => {
      hideLoading();
      send("loadeddata", getStatus());
      reportResolution();
    });
    art.on("video:canplay", () => {
      clearStartupWatchdog();
      cancelScheduledRecovery();
      seekRecoveryUntil = 0;
      hideLoading();
      send("canplay", getStatus());
      reportResolution();
    });
    art.on("video:canplaythrough", () => {
      clearStartupWatchdog();
      hideLoading();
      send("canplaythrough", getStatus());
    });
    art.on("video:playing", () => {
      playbackHasStarted = true;
      hideError();
      finishRebufferObservation(video);
      clearStartupWatchdog();
      cancelScheduledRecovery();
      seekRecoveryUntil = 0;
      hideLoading();
      send("playing", getStatus());
      send("play", getStatus());
      startStatusLoop();
    });
    // The icon in the middle already says it: no label in the corner as well.
    ["play", "pause"].forEach((name) => art.on(name, () => requestAnimationFrame(() => { if (art?.notice) art.notice.show = ""; })));
    art.on("video:pause", () => {
      clearStallWatchdog();
      cancelRebufferObservation();
      send("pause", getStatus());
      stopStatusLoop();
    });
    art.on("video:waiting", () => {
      if (bufferedEnd(video) - (video.currentTime || 0) < 0.35) showLoading();
      send("waiting", getStatus());
      beginRebufferObservation();
      scheduleRecovery("waiting");
      armStallWatchdog("waiting");
    });
    art.on("video:stalled", () => {
      send("stalled", getStatus());
      beginRebufferObservation();
      scheduleRecovery("stalled");
      armStallWatchdog("stalled");
    });
    art.on("video:seeked", () => {
      cancelScheduledRecovery();
      clearStallWatchdog();
      cancelRebufferObservation();
      syncSkipSegments(video.currentTime || 0);
    });
    art.on("video:loadedmetadata", () => {
      // duration is known now, so segments past the end can be dropped.
      validateSegmentsAgainstDuration(video.duration);
      syncSkipSegments(video.currentTime || 0);
    });
    art.on("video:seeking", () => {
      armSeekRecoveryGrace();
    });
    art.on("video:ended", () => {
      cancelRebufferObservation();
      // Without its countdown the next episode waits for the viewer.
      const stay = hasNextEpisode && (upNextDismissed || !autoNext);
      if (upNext) upNext.card.hidden = true;
      send("complete", { ...getStatus(), stay });
      stopStatusLoop();
    });
    art.on("video:timeupdate", () => {
      const position = video.currentTime || 0;
      if (video.seeking || Date.now() < seekRecoveryUntil || recoveryReloadCleanup || position < lastProgressPosition) {
        lastProgressPosition = position;
      } else if (position > lastProgressPosition + 0.2) {
        clearStallWatchdog();
        finishRebufferObservation(video);
        recoveryCount = 0;
        networkRecoveryCount = 0;
        mediaRecoveryCount = 0;
        lastProgressPosition = position;
      }
      captureArtworkFrame(video);
      syncSkipSegments(position);
      if (typeof syncUpNext === "function") syncUpNext(position);
      send("time", getStatus());
    });
    art.on("video:ratechange", () => send("time", getStatus()));
    art.on("video:volumechange", () => {
      send("volume", getStatus());
    });
    art.on("error", (error) => {
      if (art?.video !== video || playbackFailureReported) return;
      if (retryDirectMedia?.()) return;
      console.error("[ZenkaiPlayer] ArtPlayer error", error);
      clearStartupWatchdog();
      showError("Video failed to load", "This stream could not be played. Try another source or retry this episode.");
      send("error", "playback-error");
    });

    if (!pendingPreview) startPlayback(video);
  }

  // Autoplay policy is why playback used to sit there until you clicked it.
  // Chrome gates AUDIBLE autoplay behind its Media Engagement Index, Firefox
  // blocks it outright by default, and Safari wants prior engagement - so
  // play() rejects with NotAllowedError on a first visit. The old handlers just
  // called hideLoading(), which removed the spinner and left a decoded, silent
  // first frame on screen with nothing to say it was stuck. Muted playback is
  // permitted everywhere, so retry muted and hand the sound back on the first
  // real interaction. The native-video path in client.js already does this.
  let unmuteArmed = false;

  function armUnmuteOnGesture(video) {
    if (unmuteArmed) return;
    unmuteArmed = true;
    let resumeTimer = 0;
    const cleanup = () => {
      document.removeEventListener("pointerdown", unmute);
      document.removeEventListener("keydown", unmute);
      clearTimeout(resumeTimer);
      unmuteArmed = false;
    };
    const unmute = (event) => {
      cleanup();
      if (art?.video !== video) return;
      if (!video.muted) return;
      video.muted = false;
      if (art?.notice) art.notice.show = "";
      // A pointerdown on the video is also the ArtPlayer play/pause toggle, so it
      // would pause the very video the viewer just asked to hear. We have a user
      // gesture now, so resume on the next tick and let the click mean what it
      // plainly meant: start this properly, with sound.
      if (event.type === "pointerdown" && !video.paused) {
        resumeTimer = setTimeout(() => {
          if (art?.video === video && video.paused) video.play?.().catch(() => {});
        }, 0);
      }
      send("volume", getStatus());
    };
    document.addEventListener("pointerdown", unmute, { once: true });
    document.addEventListener("keydown", unmute, { once: true });
    playerCleanups.push(cleanup);
  }

  function startPlayback(video) {
    const generation = ++playGeneration;
    const attempt = video?.play?.();
    if (!attempt || typeof attempt.catch !== "function") return;
    attempt.catch((error) => {
      if (art?.video !== video || generation !== playGeneration) return;
      // Only autoplay blocking is worth retrying. An AbortError means a seek or a
      // source swap interrupted us and something else has already taken over.
      if (error?.name === "AbortError") return;
      if (error?.name !== "NotAllowedError" || video.muted) {
        hideLoading();
        send("pause", getStatus());
        return;
      }
      video.muted = true;
      const retry = video.play?.();
      if (!retry || typeof retry.then !== "function") return;
      retry.then(() => {
        if (art?.video !== video || generation !== playGeneration) return;
        if (art?.notice) art.notice.show = "Muted to start - tap or press a key for sound";
        armUnmuteOnGesture(video);
        send("volume", getStatus());
      }).catch(() => {
        if (art?.video !== video || generation !== playGeneration) return;
        video.muted = false;
        hideLoading();
        send("pause", getStatus());
      });
    });
  }

  // Use the normal hls.js loader for every miss, including byte ranges.
  function verifiedFragmentLoader() {
    const Loader = window.Hls.DefaultConfig?.loader;
    if (!Loader || parent === window) return {};
    class VerifiedLoader extends Loader {
      load(context, config, callbacks) {
        let data, absolute;
        const playlist = ["manifest", "level"].includes(context.type) && context.responseType === "text";
        if ((playlist || context.responseType === "arraybuffer") && !context.rangeEnd && !context.rangeStart) {
          try {
            absolute = new URL(context.url, location.href).href;
            data = parent.takeVerifiedVodFragment?.(window, absolute, playlist);
          }
          catch { /* A cross-origin player has no handoff. */ }
        }
        if (!data) return super.load(context, config, callbacks);
        this.context = context;
        const stats = this.stats;
        stats.loading.start = performance.now();
        queueMicrotask(() => {
          if (!this.context || stats.aborted) return;
          stats.loading.first = stats.loading.end = performance.now();
          stats.total = stats.loaded = playlist ? data.length : data.byteLength;
          stats.chunkCount = 1;
          callbacks.onSuccess({ url: absolute, data, code: 200 }, stats, context, null);
        });
      }
    }
    return { fLoader: VerifiedLoader, pLoader: VerifiedLoader };
  }

  // Playback's own downloads double as preview pictures, at no cost to the host.
  function fragmentLoaders() {
    const loaders = verifiedFragmentLoader();
    const Loader = loaders.fLoader || window.Hls.DefaultConfig?.loader;
    if (!Loader) return loaders;
    class KeepingLoader extends Loader {
      load(context, config, callbacks) {
        const onSuccess = callbacks.onSuccess;
        super.load(context, config, { ...callbacks, onSuccess: (response, ...rest) => {
          // hls.js hands the bytes to its own worker next, so copy first.
          try { keepPlayedPiece(context.frag, response?.data); } catch (error) { /* Pictures never get in the way of playback. */ }
          onSuccess(response, ...rest);
        } });
      }
    }
    return { ...loaders, fLoader: KeepingLoader };
  }

  // Some masters point directly at a single WebVTT file for each language.
  // hls.js expects a playlist there and treats the VTT header as a fatal error.
  // Hand those captions to Artplayer without changing the video or audio ladder.
  function directVttTracks(url, renditions) {
    if (!/^https:\/\/octopusmanifest\.org\//i.test(url) || !Array.isArray(renditions)) return [];
    return renditions.filter(track => /^https:\/\/octopusmanifest\.org\/[a-z0-9_.%/-]+\.vtt$/i.test(track.url))
      .map(track => ({ url: track.url, label: track.name || track.lang, language: track.lang }));
  }

  function loadHls(video, url) {
    destroyHls();
    if (!window.Hls || !window.Hls.isSupported()) {
      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = url;
        return;
      }
      showError("HLS is not supported", "This browser cannot play HLS streams and hls.js is not available.");
      send("error", "hls-not-supported");
      return;
    }
    const isAnimeAv1UpnStream = /animeav1\.uns\.bio/i.test(decodeURIComponent(String(url || "")));
    hls = new window.Hls({
      ...fragmentLoaders(),
      enableWorker: true,
      // These catalog streams are on-demand episodes. Normal buffering is more
      // reliable than low-latency live tuning when a segment arrives slowly.
      lowLatencyMode: false,
      startFragPrefetch: true,
      startPosition: startAt || -1,
      backBufferLength: 60,
      // Keep a larger forward cushion for inconsistent third-party VOD hosts,
      // while conservative ABR prevents a brief bandwidth spike from selecting
      // a rendition the connection cannot sustain.
      maxBufferLength: 90,
      maxMaxBufferLength: 180,
      maxBufferSize: 96 * 1000 * 1000,
      maxBufferHole: 0.5,
      capLevelToPlayerSize: false,
      abrBandWidthFactor: 0.75,
      abrBandWidthUpFactor: 0.5,
      abrEwmaDefaultEstimate: 500000,
      maxStarvationDelay: 2,
      maxLoadingDelay: 2,
      manifestLoadingTimeOut: HLS_MANIFEST_LOADING_TIMEOUT_MS,
      // A failed manifest cannot play anything. Start the automatic fallback
      // promptly instead of spending four Function calls on the same dead URL.
      manifestLoadingMaxRetry: 0,
      manifestLoadingRetryDelay: 600,
      levelLoadingTimeOut: 10000,
      levelLoadingMaxRetry: 2,
      levelLoadingRetryDelay: 600,
      fragLoadingTimeOut: isAnimeAv1UpnStream ? 8000 : 12000,
      // A UPN fragment that stalls does not recover by issuing the same request
      // repeatedly. Let the parent switch to its already-verified backup. Other
      // providers retain one retry for an ordinary transient network failure.
      fragLoadingMaxRetry: isAnimeAv1UpnStream ? 0 : 1,
      fragLoadingRetryDelay: 600
    });
    if (startAt > 0) {
      // A replacement VOD can be shorter than its saved viewing position.
      hls.once(window.Hls.Events.LEVEL_LOADED, (_, { details }) => {
        if (!details.live && details.totalduration > 0 && startAt >= details.totalduration) hls.startLoad(0);
      });
    }
    hls.on(window.Hls.Events.MANIFEST_PARSED, (_, data) => {
      const captions = directVttTracks(url, data?.subtitleTracks);
      if (captions.length) {
        hls.subtitleTrack = -1;
        if (!subtitle && !tracks.length && art?.subtitle?.switch) {
          tracks.push(...captions);
          const choice = buildSubtitleConfig();
          if (choice) {
            const instance = art;
            choice.escape = true;
            Promise.resolve().then(() => instance.subtitle.switch(choice.url, choice)).then(() => {
              if (instance !== art) return;
              instance.option.subtitle = choice;
              instance.subtitle.show = true;
            }).catch(() => { /* A missing caption must not stop video playback. */ });
          }
        }
      }
      const levels = (data?.levels || []).map((level, index) => ({
        index,
        height: level.height,
        width: level.width,
        bitrate: level.bitrate
      }));
      hlsLevels = levels;
      refreshOptionsSheet();
      send("qualities", levels);
      reportResolution();
      // Keeps the "Auto (1080p)" hint honest while ABR moves between renditions.
      // Only re-renders when the sheet is actually open.
      hls.on(window.Hls.Events.LEVEL_SWITCHED, refreshOptionsSheet);
      armStartupWatchdog();
      startPlayback(video);
    });
    hls.on(window.Hls.Events.ERROR, (_, data) => {
      const responseCode = Number(data?.response?.code || data?.response?.status || 0);
      const manifestDetails = String(data?.details || "");
      const manifestUnavailable = /manifest/i.test(manifestDetails)
        && (
          responseCode >= 400
          || /(?:error|timeout)/i.test(manifestDetails)
        );
      if (manifestUnavailable) {
        console.error(`[ZenkaiPlayer] HLS manifest unavailable (${responseCode || manifestDetails})`);
        clearStartupWatchdog();
        try { hls.stopLoad(); } catch (error) {}
        showError("Source unavailable", "This server is not responding. Choose another available source.");
        send("error", "manifest-upstream-unavailable");
        return;
      }
      if (!data?.fatal) return;
      console.error("[ZenkaiPlayer] HLS fatal error", JSON.stringify({
        type: data.type,
        details: data.details,
        reason: data.reason,
        error: data.error?.message || String(data.error || ""),
        response: data.response ? {
          code: data.response.code,
          text: data.response.text,
          url: data.response.url
        } : null
      }));
      if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
        networkRecoveryCount += 1;
        if (!isAnimeAv1UpnStream && networkRecoveryCount <= 1) {
          scheduleHlsReload(video, "network", networkRecoveryCount);
          return;
        }
        clearStartupWatchdog();
        showError("Network is too slow", "The stream kept timing out. Retry this source or choose another server.");
        send("error", "hls-network-fatal");
        return;
      }
      if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
        mediaRecoveryCount += 1;
        if (mediaRecoveryCount > 2) {
          clearStartupWatchdog();
          showError("Stream could not recover", "The video stream is not responding correctly. Try another source.");
          send("error", "hls-media-fatal");
          return;
        }
        try {
          hls.recoverMediaError();
          const playAttempt = video.play?.();
          if (playAttempt && typeof playAttempt.catch === "function") playAttempt.catch(() => {});
        } catch (error) {
          scheduleHlsReload(video, "media", mediaRecoveryCount);
        }
        return;
      }
      clearStartupWatchdog();
      showError("HLS stream failed", "The HLS stream could not be loaded. Try another source.");
      send("error", "hls-fatal");
    });
    hls.once(window.Hls.Events.MEDIA_ATTACHED, () => hls.loadSource(url));
    hls.attachMedia(video);
  }

  function scheduleHlsReload(video, reason, attempt) {
    if (hlsRecoveryTimer) return;
    const activeHls = hls;
    showLoading();
    hlsRecoveryTimer = setTimeout(() => {
      hlsRecoveryTimer = null;
      if (!activeHls || activeHls !== hls || !video || elements.error.hidden === false) return;
      try {
        activeHls.stopLoad();
        activeHls.startLoad(video.currentTime || -1);
        const playAttempt = video.play?.();
        if (playAttempt && typeof playAttempt.catch === "function") playAttempt.catch(() => {});
        send("recover", { reason, count: attempt, ...getStatus() });
      } catch (error) {
        console.warn("[ZenkaiPlayer] HLS reload failed", error);
      }
    }, Math.min(250 * Math.max(1, attempt), 1000));
  }

  function streamType(url, hint) {
    const normalizedHint = String(hint || "").toLowerCase();
    if (normalizedHint === "m3u8" || normalizedHint === "hls") return "m3u8";
    const clean = String(url || "").split("?")[0].split("#")[0].toLowerCase();
    if (clean.endsWith(".m3u8")) return "m3u8";
    if (clean.endsWith(".webm")) return "webm";
    if (clean.endsWith(".mp4") || clean.endsWith(".m4v")) return "mp4";
    return "";
  }

  function buildSubtitleConfig() {
    const selected = subtitle || findPreferredTrack()?.url || "";
    if (!selected) return null;
    const type = selected.split("?")[0].toLowerCase().endsWith(".ass") ? "ass" : "vtt";
    return {
      url: selected,
      type,
      encoding: "utf-8",
      escape: false,
      style: {
        color: "#fff",
        fontSize: "22px",
        fontWeight: "800",
        textShadow: "0 2px 8px rgba(0,0,0,.9)"
      }
    };
  }

  function findPreferredTrack() {
    if (!tracks.length) return null;
    const preference = String(params.get("subtitles") || "").toLowerCase();
    const spanish = tracks.find((track) => /spanish|español|es\b|spa/i.test(`${track.label || ""} ${track.language || ""}`));
    if (forceSubtitles && spanish) return spanish;
    if (preference) {
      const found = tracks.find((track) => `${track.label || ""} ${track.language || ""}`.toLowerCase().includes(preference));
      if (found) return found;
    }
    return spanish || tracks[0] || null;
  }

  function parseTracks(value) {
    if (!value) return [];
    try {
      const decoded = decodeURIComponent(value);
      const parsed = JSON.parse(decoded);
      return Array.isArray(parsed) ? parsed.filter((track) => track && track.url) : [];
    } catch (error) {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.filter((track) => track && track.url) : [];
      } catch (innerError) {
        return [];
      }
    }
  }

  function getStatus() {
    const video = art?.video;
    if (!video) return {};
    // While the TV plays, ITS clock is the viewer's progress: saving the paused
    // local position would rewind "continue watching" to where casting began.
    const remote = castBridge?.remoteStatus?.(video);
    if (remote) return remote;
    return {
      position: video.currentTime || 0,
      duration: playableDuration(video),
      buffer: bufferedEnd(video),
      paused: video.paused,
      muted: video.muted,
      volume: video.volume,
      rate: video.playbackRate,
      subtitles: art?.option?.subtitle?.url ? art.subtitle?.show : undefined
    };
  }

  function playableDuration(video) {
    const duration = Number(video?.duration);
    if (Number.isFinite(duration) && duration > 0) return duration;
    try {
      const end = video?.seekable?.length
        ? Number(video.seekable.end(video.seekable.length - 1))
        : 0;
      return Number.isFinite(end) && end > 0 ? end : 0;
    } catch (error) {
      return 0;
    }
  }

  function bufferedEnd(video) {
    try {
      if (!video?.buffered?.length) return 0;
      const position = Number(video.currentTime || 0);
      // A seek can leave disjoint ranges. Bytes farther ahead do not mean the
      // current position is buffered, and must not trigger speculative warmup.
      for (let i = 0; i < video.buffered.length; i += 1) {
        if (video.buffered.start(i) <= position && video.buffered.end(i) >= position) {
          return video.buffered.end(i);
        }
      }
      return position;
    } catch (error) {
      return 0;
    }
  }

  function bufferedAhead(video) {
    return Math.max(0, bufferedEnd(video) - (video?.currentTime || 0));
  }

  function resetPlaybackHealth(video) {
    healthLastPosition = Number(video?.currentTime || 0);
    healthLastProgressAt = Date.now();
  }

  function onPlaybackVisibilityChange() {
    clearStallWatchdog();
    cancelRebufferObservation();
    resetPlaybackHealth(art?.video);
  }

  function monitorPlaybackHealth(video) {
    if (checkDirectFrames?.(video)) return;
    if (!playbackHasStarted || !video || video.paused || video.ended || video.error) {
      resetPlaybackHealth(video);
      return;
    }
    if (document.hidden || video.seeking || Date.now() < seekRecoveryUntil) {
      resetPlaybackHealth(video);
      return;
    }

    const position = Number(video.currentTime || 0);
    if (healthLastPosition < 0 || position > healthLastPosition + 0.2 || position < healthLastPosition) {
      healthLastPosition = position;
      healthLastProgressAt = Date.now();
      finishRebufferObservation(video);
      return;
    }

    const stalledFor = Date.now() - healthLastProgressAt;
    if (stalledFor < MEDIA_STALL_TIMEOUT_MS) return;
    reportPlaybackStall("progress-watchdog", stalledFor);
  }

  function beginRebufferObservation() {
    const video = art?.video;
    if (!playbackHasStarted || !video || video.paused || video.ended || video.seeking) return;
    if (Date.now() < seekRecoveryUntil || rebufferStartedAt) return;
    rebufferStartedAt = Date.now();
  }

  function finishRebufferObservation(video) {
    if (!rebufferStartedAt) return;
    const now = Date.now();
    const duration = now - rebufferStartedAt;
    rebufferStartedAt = 0;
    if (!video || video.paused || video.ended || video.seeking || now < seekRecoveryUntil || duration < 700) return;

    rebufferHistory = rebufferHistory.filter((entry) => now - entry.endedAt <= PLAYBACK_REBUFFER_WINDOW_MS);
    rebufferHistory.push({ duration, endedAt: now });
    const total = rebufferHistory.reduce((sum, entry) => sum + entry.duration, 0);
    if (rebufferHistory.length >= PLAYBACK_REBUFFER_EVENT_LIMIT && total >= PLAYBACK_REBUFFER_TOTAL_MS) {
      reportPlaybackStall("repeated-buffering", total);
    }
  }

  function cancelRebufferObservation() {
    rebufferStartedAt = 0;
  }

  function startStatusLoop() {
    stopStatusLoop();
    resetPlaybackHealth(art?.video);
    statusTimer = setInterval(() => {
      monitorPlaybackHealth(art?.video);
      send("time", getStatus());
    }, 1000);
  }

  function stopStatusLoop() {
    if (statusTimer) clearInterval(statusTimer);
    statusTimer = null;
  }

  function reportResolution() {
    const video = art?.video;
    if (!video?.videoWidth || !video?.videoHeight) return;
    send("resolution", `${video.videoWidth}x${video.videoHeight}`);
  }

  // The page says where the video is: in its frame, with the title and the
  // episodes around it, or over the whole window with a bar of its own.
  function showView(view) {
    const root = document.documentElement;
    root.classList.toggle("ztv-in-page", Boolean(view?.windowed));
    root.classList.toggle("ztv-has-episodes", Boolean(view?.episodes));
    root.classList.toggle("ztv-list-beside", Boolean(view?.list));
    root.classList.toggle("ztv-tv", Boolean(view?.tv));
    if (elements.report) elements.report.hidden = !view?.report;
    // The list of the page is in sight again.
    if (shelfOpen() && !canShowShelf()) closeShelf({ silent: true });
  }

  function onParentCommand(event) {
    // Orders come from the page that holds this player, never from another frame.
    if (event.source && event.source !== window.parent) return;
    let data = event.data;
    try {
      if (typeof data === "string") data = JSON.parse(data);
    } catch (error) {
      return;
    }
    if (!data?.vcmd) return;
    const command = data.vcmd;
    const value = data.val;
    if (command === "hasNext") {
      hasNextEpisode = Boolean(value);
      syncNextEpisodeControl();
      return;
    }
    if (command === "view") {
      showView(value);
      return;
    }
    if (command === "autoNext") {
      autoNext = Boolean(value);
      return;
    }
    if (command === "segments") {
      applySegments(value);
      return;
    }
    if (command === "servers") {
      receiveServers(value);
      return;
    }
    if (command === "episodes") {
      receiveEpisodes(value);
      return;
    }
    // The parent answering castCandidateLadder()'s request. Nothing else in the
    // player reads it, and a reply that never arrives just leaves the ladder with
    // the one source this frame was opened with.
    if (command === "castCandidates") {
      if (typeof castCandidatesResolve === "function") castCandidatesResolve(Array.isArray(value) ? value : []);
      return;
    }
    if (!art?.video) return;
    const video = art.video;
    if (command === "play") startPlayback(video);
    if (command === "pause") {
      if (pendingPreview) pendingPreview.paused = true;
      video.pause?.();
    }
    if (command === "seek") {
      armSeekRecoveryGrace();
      const target = Math.max(0, Number(value) || 0);
      if (!retargetRecovery?.(target)) art.seek = target;
    }
    if (command === "subtitleVisibility" && !forceSubtitles && art?.option?.subtitle?.url && art.subtitle) {
      art.subtitle.show = Boolean(value);
    }
    if (command === "key") { runKey(value?.key, Boolean(value?.shift), Boolean(value?.repeat)); return; }
    if (command === "speed") video.playbackRate = Number(value) || 1;
    if (command === "volume") video.volume = Math.max(0, Math.min(1, Number(value) || 0));
    if (command === "muted") video.muted = Boolean(value);
    if (command === "scale") {
      document.body.classList.toggle("fit-cover", Number(value) === 1);
      document.body.classList.toggle("fit-fill", Number(value) === 2);
    }
    if (command === "toggleFullscreen") {
      art.fullscreen = !art.fullscreen;
    }
  }

  function onKeydown(event) {
    if (event.defaultPrevented || isEditableTarget(event.target)) return;
    // Escape backs out one level at a time: a choice list returns to the root
    // list, the root list closes the sheet. Only then does Escape fall through
    // to whatever the page would normally do with it.
    if (event.key === "Escape" && optionsSheetOpen()) {
      event.preventDefault();
      event.stopPropagation();
      if (sheet.shortcut || sheet.view === "root") closeOptionsSheet();
      else backToSheetRoot();
      return;
    }
    if (shelfOpen() && !event.altKey && !event.ctrlKey && !event.metaKey && shelfKey(event.key.length === 1 ? event.key.toLowerCase() : event.key)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!art?.video || optionsSheetOpen() || event.altKey || event.ctrlKey || event.metaKey) return;
    // Space and Enter belong to the button that has the focus; the slider keeps its arrows.
    const onButton = Boolean(event.target?.closest?.("button, [role=button]"));
    const onSlider = event.target?.type === "range";
    if (event.key === " " && onButton) return;
    if (onSlider && /^(Arrow|Home|End|Page)/.test(event.key)) return;
    if (!runKey(event.key, event.shiftKey, event.repeat)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  // Every shortcut, from this frame or sent by the page around it. True if it was one.
  // The same keys as the players people already know; Settings lists them.
  function runKey(name, shift = false, repeat = false) {
    if (!art?.video) return false;
    const video = art.video;
    const key = String(name).length === 1 ? String(name).toLowerCase() : String(name);
    // With the episodes open only what belongs to the picture goes on working.
    if (shelfOpen()) {
      if (shelfKey(key)) return true;
      if (!["k", "m", "f"].includes(key)) return false;
    }
    if (!shift && !repeat && canShowShelf()
      && (key === "e" || (key === "ArrowDown" && document.documentElement.classList.contains("ztv-tv")))) {
      openShelf();
      return true;
    }
    if (key === "ArrowRight" || key === "ArrowLeft") { seekBy(key === "ArrowRight" ? 10 : -10); return true; }
    if (key === "ArrowUp" || key === "ArrowDown") {
      if (isCasting()) return Boolean(castBridge?.volumeBy?.(key === "ArrowUp" ? 0.05 : -0.05));
      changeVolume(key === "ArrowUp" ? 0.05 : -0.05);
      return true;
    }
    if (key === "<" || key === ">") {
      if (isCasting()) return false;
      stepSpeed(key === ">" ? 1 : -1);
      return true;
    }
    // Shift guards the two that leave the episode.
    if (key === "n" || key === "p") {
      if (!shift || repeat) return false;
      if (key === "n") requestNextEpisode();
      else send("previous", getStatus());
      return true;
    }
    if (shift) return false;
    if (key === "j" || key === "l") { seekBy(key === "l" ? 10 : -10); return true; }
    if (/^[0-9]$/.test(key) || key === "Home") {
      const duration = timelineDuration();
      if (!(duration > 0)) return false;
      jumpTo(key === "Home" ? 0 : duration * Number(key) / 10);
      return true;
    }
    if ((key === "," || key === ".") && video.paused && !isCasting()) {
      video.currentTime = Math.max(0, video.currentTime + (key === "." ? 1 : -1) / 24);
      return true;
    }
    if (repeat) return false;
    if (key === " " || key === "k") {
      if (isCasting()) return Boolean(castBridge?.playPause?.());
      if (video.paused) video.play().catch(() => showPlayerControls());
      else video.pause();
      showPlayerControls();
      return true;
    }

    if (key === "f") { art.fullscreen = !art.fullscreen; return true; }
    if (key === "m") { if (isCasting()) return Boolean(castBridge?.mute?.()); toggleMute(); return true; }
    if (key === "s" && segmentAt(isCasting() ? currentPlaybackTime() : video.currentTime)) { skipSegment(); return true; }
    if (key === "c" && art.option?.subtitle?.url && !forceSubtitles) {
      art.subtitle.show = !art.subtitle.show;
      showCue(CUE_ICONS.captions, art.subtitle.show ? tr("Subtitles on", "Subtítulos activados") : tr("Subtitles off", "Subtítulos desactivados"));
      return true;
    }
    return false;
  }

  // ── Volume ──────────────────────────────────────────────────────────────
  function setVolume(value) {
    const next = Math.max(0, Math.min(1, Math.round(value * 100) / 100));
    art.volume = next;
    art.muted = next === 0;
    art.notice.show = "";
  }

  function changeVolume(step) {
    setVolume((art.muted ? 0 : art.volume) + step);
    cueVolume();
  }

  function toggleMute() {
    // Coming back from a volume of zero has to be heard.
    if (art.muted && !(art.volume > 0)) art.volume = 0.3;
    art.muted = !art.muted;
    art.notice.show = "";
    cueVolume();
  }

  function cueVolume() {
    const level = art.muted ? 0 : art.volume;
    showCue(level ? playerIcons().volume : playerIcons().volumeClose, `${Math.round(level * 100)}%`, level);
  }

  // One line that opens beside its button, on the way of the pointer and off the
  // picture. A native slider: dragging, the keyboard and screen readers come with it.
  function mountVolumeSlider(control) {
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.className = "ztv-volume";
    slider.setAttribute("aria-label", tr("Volume", "Volumen"));
    const sync = () => {
      const level = Math.round((art?.muted ? 0 : Number(art?.volume) || 0) * 100);
      slider.value = String(level);
      slider.style.setProperty("--level", `${level}%`);
      slider.setAttribute("aria-valuetext", `${level}%`);
    };
    slider.addEventListener("input", () => { setVolume(Number(slider.value) / 100); sync(); });
    ["click", "pointerdown", "mousedown"].forEach((type) => slider.addEventListener(type, (event) => event.stopPropagation()));
    // After the mouse, the arrows go back to moving the video.
    slider.addEventListener("pointerup", () => slider.blur());
    control.addEventListener("wheel", (event) => {
      event.preventDefault();
      changeVolume(event.deltaY < 0 ? 0.05 : -0.05);
    }, { passive: false });
    control.append(slider);
    art.on("video:volumechange", sync);
    sync();
  }

  const SPEED_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  function stepSpeed(direction) {
    const now = Number(art.video.playbackRate) || 1;
    const next = direction > 0 ? SPEED_STEPS.find((rate) => rate > now + 0.01) : SPEED_STEPS.filter((rate) => rate < now - 0.01).pop();
    if (next) art.video.playbackRate = next;
    showCue(CUE_ICONS.speed, `${next || now}×`);
  }

  // ── What a key just did ─────────────────────────────────────────────────
  // Small, at the top, inside the player so that it is there in full screen too.
  const CUE_ICONS = {
    speed: '<svg class="ztv-glyph" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4.6 18a9 9 0 1 1 14.8 0M12 14l4-5"/></svg>',
    captions: '<svg class="ztv-glyph" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM7 12h5M15 12h2M7 15.5h2M12 15.5h5"/></svg>'
  };
  let cue = null;
  function showCue(icon, text, level = null) {
    const root = art?.template?.$player;
    if (!root) return;
    if (!cue || !root.contains(cue)) {
      cue = document.createElement("div");
      cue.className = "ztv-cue";
      cue.setAttribute("role", "status");
      cue.innerHTML = "<i></i><b></b><span></span>";
      root.appendChild(cue);
    }
    cue.children[0].innerHTML = icon;
    cue.children[1].hidden = level === null;
    cue.children[1].style.setProperty("--level", `${Math.round((level || 0) * 100)}%`);
    cue.children[2].textContent = text;
    cue.classList.add("is-visible");
    clearTimeout(cue.timer);
    const shown = cue;
    cue.timer = setTimeout(() => shown.classList.remove("is-visible"), 900);
  }

  function isEditableTarget(target) {
    if (!target) return false;
    const tag = String(target.tagName || "").toLowerCase();
    return (tag === "input" && target.type !== "range") || tag === "textarea" || tag === "select" || target.isContentEditable;
  }

  function seekBy(delta) {
    const video = art?.video;
    if (!video) return;
    const length = isCasting() ? timelineDuration() : Number(video.duration);
    const duration = Number.isFinite(length) && length > 0 ? length : Infinity;
    // Measured from whichever end is authoritative, so +/-10 stays +/-10 on the TV.
    const position = currentPlaybackTime();
    const nextTime = Math.max(0, Math.min(duration, position + delta));
    if (nextTime === position) return;
    jumpTo(nextTime, delta);
  }

  // Every jump that is not a drag: ten seconds, a tenth of the episode or its start.
  function jumpTo(nextTime, delta = 0) {
    // Pictures are for the pointer only: arrow keys and the 10 s buttons move the
    // bar and the clock, and put away a card the mouse left open.
    showPlayerControls();
    if (!timelineDragging) hideTimelinePreview();
    if (isCasting()) {
      castSeek(nextTime);
      if (delta) showSeekCue(delta);
      return;
    }
    try {
      armSeekRecoveryGrace();
      if (!retargetRecovery?.(nextTime)) art.seek = nextTime;
      art.notice.show = ""; // the bar, the clock and the cue already say it
      hideLoading();
      if (delta) showSeekCue(delta);
      send("seek", getStatus());
    } catch (error) {
      console.warn("[ZenkaiPlayer] Seek failed", error);
    }
  }

  // ── Timeline preview ────────────────────────────────────────────────────
  // First choice is metadata a source already publishes: a WebVTT
  // thumbnail track (?thumbnails=<url>) whose cues point at images with
  // #xywh= regions, or one sprite sheet described by ?sprite=<url>&spriteCols=
  // &spriteRows=&spriteInterval=&spriteWidth=&spriteHeight=. Without either,
  // preview-worker.js decodes one keyframe near the pointed time (see "Preview
  // frames" below). Failing that, the card is the timestamp alone. The active
  // video is never sought and nothing is rendered on a server.
  const TIMELINE_VTT_MAX_BYTES = 512 * 1024;
  const TIMELINE_VTT_TIMEOUT_MS = 4000;
  const TIMELINE_CARD_WIDTH = 176;
  const timelinePreviewSpec = parseTimelinePreviewSpec(params);
  const timelineSheets = new Map();
  let timelineCues = null;
  let timelineLoad = null;
  let timelineCard = null;
  let timelineHideTimer = 0;
  let timelineDragging = false;
  let timelineScrub = null;
  let timelineFrame = 0;
  let timelinePending = null;

  function timelineUrl(value, base) {
    // An absent parameter must stay absent, not resolve to this page's own URL.
    const raw = String(value || "").trim();
    if (!raw) return "";
    try {
      const url = new URL(raw, base || window.location.href);
      return /^https?:$/.test(url.protocol) ? url.href : "";
    } catch (error) {
      return "";
    }
  }

  function parseTimelinePreviewSpec(search) {
    const vtt = timelineUrl(search.get("thumbnails"));
    if (vtt) return { kind: "vtt", url: vtt };
    const sheet = timelineUrl(search.get("sprite"));
    const numbers = ["spriteCols", "spriteRows", "spriteInterval", "spriteWidth", "spriteHeight"].map((key) => Number(search.get(key)));
    const [cols, rows, interval, width, height] = numbers;
    if (sheet && numbers.every((value) => Number.isFinite(value) && value > 0) && Number.isInteger(cols) && Number.isInteger(rows)) {
      return { kind: "sprite", url: sheet, cols, rows, interval, width, height };
    }
    return null;
  }

  function parseVttTimestamp(value) {
    const match = String(value || "").trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
    if (!match) return NaN;
    const [, h = "0", m, s, ms = "0"] = match;
    return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, "0")) / 1000;
  }

  // WebVTT thumbnail tracks: every cue's payload is an image URL, optionally
  // followed by #xywh=x,y,w,h for one tile of a sprite sheet.
  function parseThumbnailVtt(text, baseUrl) {
    const cues = [];
    const blocks = String(text || "").replace(/\r\n?/g, "\n").split(/\n{2,}/);
    for (const block of blocks) {
      const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
      const timing = lines.findIndex((line) => line.includes("-->"));
      if (timing < 0 || !lines[timing + 1]) continue;
      const [from, to] = lines[timing].split("-->").map((part) => part.trim().split(/\s+/)[0]);
      const start = parseVttTimestamp(from);
      const end = parseVttTimestamp(to);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      const [target, fragment = ""] = lines[timing + 1].split("#");
      const url = timelineUrl(target, baseUrl);
      if (!url) continue;
      const box = fragment.match(/^xywh=(\d+),(\d+),(\d+),(\d+)$/);
      cues.push(box
        ? { start, end, url, x: Number(box[1]), y: Number(box[2]), w: Number(box[3]), h: Number(box[4]) }
        : { start, end, url, x: 0, y: 0, w: 0, h: 0 });
    }
    return cues.sort((a, b) => a.start - b.start);
  }

  function spriteCueAt(spec, time) {
    const index = Math.floor(Math.max(0, time) / spec.interval);
    if (index >= spec.cols * spec.rows) return null;
    return {
      url: spec.url,
      x: (index % spec.cols) * spec.width,
      y: Math.floor(index / spec.cols) * spec.height,
      w: spec.width,
      h: spec.height
    };
  }

  function timelineCueAt(time) {
    if (!timelinePreviewSpec) return null;
    if (timelinePreviewSpec.kind === "sprite") return spriteCueAt(timelinePreviewSpec, time);
    if (!timelineCues) return null;
    let low = 0;
    let high = timelineCues.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const cue = timelineCues[mid];
      if (time < cue.start) high = mid - 1;
      else if (time >= cue.end) low = mid + 1;
      else return cue;
    }
    return null;
  }

  // One small text file, fetched the first time the viewer previews. A broken
  // or oversized track simply leaves the timestamp-only card in place.
  function loadTimelineMetadata() {
    if (!timelinePreviewSpec || timelinePreviewSpec.kind !== "vtt" || timelineLoad) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), TIMELINE_VTT_TIMEOUT_MS);
    timelineLoad = fetch(timelinePreviewSpec.url, { signal: controller.signal, credentials: "omit" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`thumbnail track HTTP ${response.status}`);
        const text = await response.text();
        if (text.length > TIMELINE_VTT_MAX_BYTES || !/^\uFEFF?WEBVTT/.test(text)) throw new Error("not a WebVTT thumbnail track");
        timelineCues = parseThumbnailVtt(text, timelinePreviewSpec.url);
        if (timelinePending) renderTimelinePreview();
      })
      .catch((error) => {
        timelineCues = [];
        console.warn("[ZenkaiPlayer] timeline thumbnails unavailable; showing timestamps only", error?.message || error);
      })
      .finally(() => window.clearTimeout(timer));
  }

  // Sheets are ordinary images, decoded once and reused for every tile.
  function timelineSheet(url) {
    let sheet = timelineSheets.get(url);
    if (sheet) return sheet;
    sheet = { ready: false, failed: false, width: 0, height: 0 };
    timelineSheets.set(url, sheet);
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      sheet.ready = true;
      sheet.width = image.naturalWidth;
      sheet.height = image.naturalHeight;
      if (timelinePending) renderTimelinePreview();
    };
    image.onerror = () => { sheet.failed = true; };
    image.src = url;
    return sheet;
  }

  function timelineProgressElement() {
    return art?.template?.$player?.querySelector?.(".art-control-progress") || null;
  }

  // ── Preview frames
  // The time the viewer points at comes first. Evenly spaced frames are filled in
  // behind it - a few once the viewer reaches for the player, closer together once
  // they use the timeline - so a near one can always be shown at once while the
  // exact one is read.
  // Playback always comes first: nothing is read while the episode is starting,
  // seeking or short of buffer, or on a slow or data-saving connection.
  // Frames are kept in memory only, so no trace of what was watched is stored.
  const FRAME_DWELL_MS = 50;
  const FRAME_RETRY_MS = 350;
  const FRAME_MIN_BUFFER_SECONDS = 10;
  const FRAME_CACHE_LIMIT = 120;
  const FRAME_BUDGET_BYTES = 32 * 1024 * 1024;
  const FRAME_MAX_FAILURES = 3;
  const FRAME_MAX_JOBS = 4;
  const FRAME_SLOW_MS = 1500;
  const FRAME_GRID = 16;
  const FRAME_FINE_GRID = 48;
  // Preparing ahead waits for more buffer than a frame being pointed at.
  const FRAME_WARM_BUFFER_SECONDS = 20;
  // A transport stream has no index, so each picture costs a large read, and the
  // hosts that serve them throttle bursts - which would slow the next seek. Those
  // get a few spaced reads; the rest comes from what playback downloads anyway.
  const TS_GRID_FRAMES = 6;
  const TS_GRID_GAP_MS = 1500;
  const TS_DWELL_MS = 300;
  const PIECE_BYTES = 384 * 1024;
  const PIECE_LIMIT = 24;
  const playedPieces = new Map();
  const playedKeys = new Map();
  let tsReadAt = 0;
  let tsReads = 0;
  const timelineFrames = new Map();
  const timelineFrameStats = { made: 0, warmed: 0, failed: 0, bytes: 0, lastMs: 0, off: "" };
  let frameWorker = null;
  const frameJobs = new Map();
  let framesWanted = 0;
  let frameFailedAt = 0;
  // Drops to one read at a time once a host proves slow.
  let frameLanes = FRAME_MAX_JOBS;
  let frameGridTimer = 0;
  let frameTimer = 0;
  let frameQueuedAt = 0;
  let frameQueuedKey = "";
  let frameFailures = 0;
  let frameJobSeq = 0;

  const isTransportStream = (spec) => spec?.kind === "hls" && !spec.initUrl;

  function keepPlayedPiece(frag, data) {
    if (!(data instanceof ArrayBuffer) || !frag?.url || frag.type !== "main" || frag.sn === "initSegment" || frag.initSegment || frag.byteRange?.length) return;
    if (timelinePreviewSpec || typeof window.VideoDecoder !== "function" || playedPieces.has(frag.url)) return;
    const lock = frag.decryptdata;
    if (lock?.uri && lock.key?.length === 16) playedKeys.set(timelineUrl(lock.uri), new Uint8Array(lock.key));
    playedPieces.set(frag.url, { frag, bytes: new Uint8Array(data.slice(0, PIECE_BYTES)) });
    if (playedPieces.size > PIECE_LIMIT) playedPieces.delete(playedPieces.keys().next().value);
    if (framesWanted) fillFrameGrid();
  }

  // Pictures waiting in what playback has already downloaded.
  function nextPlayedFrame() {
    for (const [url, { frag }] of playedPieces) {
      const time = frag.start + 0.1;
      const wanted = timelineFrameSpec(time);
      if (wanted?.spec.url !== url || timelineFrames.has(wanted.key)) playedPieces.delete(url);
      else if (!frameBusy(wanted.key)) return { time, wanted };
    }
    return null;
  }

  // Chrome's speed estimate often reads low on a good connection, so a low number
  // alone does not turn pictures off: they are read one at a time, and only while
  // the episode itself proves the connection by staying well ahead.
  const slowEstimate = () => Number(navigator.connection?.downlink || 10) < 1.5;

  function framesAvailable() {
    if (timelineFrameStats.off) return false;
    const connection = navigator.connection;
    if (typeof window.Worker !== "function" || typeof window.VideoDecoder !== "function") timelineFrameStats.off = "unsupported browser";
    else if (timelineFrameStats.bytes >= FRAME_BUDGET_BYTES) timelineFrameStats.off = "budget used";
    else if (frameFailures >= FRAME_MAX_FAILURES) timelineFrameStats.off = "source not readable";
    // The connection can improve, so this one is not remembered.
    else return !(connection?.saveData || /(^|-)[23]g$/.test(connection?.effectiveType || ""));
    return false;
  }

  function playbackCanSpare(video, seconds = FRAME_MIN_BUFFER_SECONDS) {
    // A source that just failed is being left alone until the player reconnects.
    if (video?.error || pendingRelayTarget?.() != null) return false;
    if (!video || !playbackHasStarted || video.seeking || video.readyState < 3 || document.hidden || isCasting()) return false;
    if (video.paused) return true;
    const now = video.currentTime;
    const left = Number.isFinite(video.duration) ? video.duration - now - 1 : Infinity;
    for (let i = 0; i < video.buffered.length; i += 1) {
      if (video.buffered.start(i) <= now + 0.1 && video.buffered.end(i) > now) {
        return video.buffered.end(i) - now >= Math.min(seconds, left);
      }
    }
    return false;
  }

  // The media address and keyframe slot for a time, or null when this source
  // cannot provide one (live, DRM, native HLS, no playlist yet).
  function timelineFrameSpec(time) {
    if (hls) {
      const levels = hls.levels || [];
      const details = levels[hls.currentLevel]?.details || levels.find((level) => level.details)?.details;
      if (!details || details.live) return null;
      let low = 0;
      let high = details.fragments.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (details.fragments[mid].start <= time) low = mid; else high = mid - 1;
      }
      const frag = details.fragments[low];
      if (!frag?.url) return null;
      const init = frag.initSegment;
      // Plain AES-128 transport streams use the key this player already plays
      // with. Any other encryption gets the timestamp alone.
      const lock = frag.decryptdata?.method && frag.decryptdata.method !== "NONE" ? frag.decryptdata : null;
      if (lock ? lock.method !== "AES-128" || !lock.uri || lock.iv?.length !== 16 || init || frag.byteRange?.length : frag.encrypted) return null;
      return {
        key: `h${Math.round(frag.start)}`,
        spec: {
          kind: "hls", url: frag.url, start: frag.byteRange?.length ? frag.byteRangeStartOffset : 0,
          initUrl: init?.url || "",
          keyUrl: lock ? timelineUrl(lock.uri) : "",
          keyData: lock ? playedKeys.get(timelineUrl(lock.uri)) || null : null,
          iv: lock ? new Uint8Array(lock.iv) : null,
          initStart: init?.byteRange?.length ? init.byteRangeStartOffset : 0,
          initSize: init?.byteRange?.length ? init.byteRangeEndOffset - init.byteRangeStartOffset : 0
        }
      };
    }
    if (sourceIsHls || megaLink) return null;
    // The same address playback was given, or its same-origin relay when that
    // host would not let a page read its bytes.
    const url = [sourceUrl, castSourceUrl].map((value) => timelineUrl(value)).find((value) => value.startsWith(window.location.origin + "/")) || timelineUrl(sourceUrl);
    if (!url) return null;
    const step = Math.min(15, Math.max(4, timelineDuration() / 150));
    const slot = Math.floor(time / step);
    return { key: `m${slot}`, spec: { kind: "mp4", url, time: slot * step } };
  }

  function timelineFrameCue(time) {
    const wanted = timelineFrameSpec(time);
    if (!wanted) return { wanted: null, cue: null };
    const frame = timelineFrames.get(wanted.key);
    if (frame) {
      timelineFrames.delete(wanted.key);
      timelineFrames.set(wanted.key, frame);
    }
    return { wanted, cue: frame ? { url: frame.url, x: 0, y: 0, w: 0, h: 0 } : null };
  }

  // The closest picture already decoded.
  function nearestTimelineFrame(time) {
    let best = null;
    let distance = Infinity;
    for (const frame of timelineFrames.values()) {
      const away = Math.abs(frame.time - time);
      if (away < distance && timelineSheets.get(frame.url)?.ready) { best = frame; distance = away; }
    }
    return best && { url: best.url, x: 0, y: 0, w: 0, h: 0 };
  }

  const frameBusy = (key) => [...frameJobs.values()].some((job) => job.key === key);

  // The next evenly spaced frame still missing. The coarse grid goes in the order
  // that best halves what is covered; the fine one starts around the pointer.
  function nextGridFrame() {
    const duration = timelineDuration();
    if (!duration) return null;
    const missing = (count) => {
      const slots = [];
      for (let i = 0; i < count; i += 1) {
        const time = (i + 0.5) * duration / count;
        const wanted = timelineFrameSpec(time);
        if (wanted && !timelineFrames.has(wanted.key) && !frameBusy(wanted.key)) slots.push({ i, time, wanted });
      }
      return slots;
    };
    const reversed = ({ i }) => ((i & 1) << 3) | ((i & 2) << 1) | ((i & 4) >> 1) | ((i & 8) >> 3);
    const coarse = missing(FRAME_GRID).sort((a, b) => reversed(a) - reversed(b))[0];
    if (coarse || framesWanted < 2 || slowEstimate() || isTransportStream(timelineFrameSpec(0)?.spec)) return coarse || null;
    const near = timelinePending?.time ?? currentPlaybackTime();
    return missing(FRAME_FINE_GRID).sort((a, b) => Math.abs(a.time - near) - Math.abs(b.time - near))[0] || null;
  }

  // 1: the viewer reached for the player. 2: they are using the timeline. Never
  // from the episode starting by itself.
  function wantTimelineFrames(level) {
    if (timelinePreviewSpec || framesWanted >= level) return;
    framesWanted = level;
    fillFrameGrid();
  }

  function fillFrameGrid() {
    window.clearTimeout(frameGridTimer);
    if (!framesWanted || timelineFrameStats.off) return;
    const played = frameJobs.size < 2 && !art?.video?.seeking && nextPlayedFrame();
    if (played) {
      if (startFrameJob(played.wanted, played.time, true)) fillFrameGrid();
      return;
    }
    if (navigator.connection?.type === "cellular") return;
    // The connection can improve, so ask again rather than give up.
    if (!framesAvailable()) {
      if (!timelineFrameStats.off) frameGridTimer = window.setTimeout(fillFrameGrid, 3000);
      return;
    }
    // With a single lane, the picture being pointed at goes first.
    if (slowEstimate() && frameTimer) { frameGridTimer = window.setTimeout(fillFrameGrid, 500); return; }
    // One slot always stays free for the time being pointed at.
    if (frameJobs.size >= (slowEstimate() ? 1 : Math.max(1, frameLanes - (timelinePending ? 1 : 0)))) return;
    // Not started yet: look again rather than lose the request.
    const next = nextGridFrame();
    if (!next && timelineDuration() && playbackHasStarted) return;
    if (!next || Date.now() - frameFailedAt < 2000 || !playbackCanSpare(art?.video, FRAME_WARM_BUFFER_SECONDS)) { frameGridTimer = window.setTimeout(fillFrameGrid, 1000); return; }
    if (isTransportStream(next.wanted.spec)) {
      if (tsReads >= TS_GRID_FRAMES || frameJobs.size) return;
      const wait = tsReadAt + TS_GRID_GAP_MS - Date.now();
      if (wait > 0 || timelineDragging) { frameGridTimer = window.setTimeout(fillFrameGrid, Math.max(wait, 500)); return; }
      tsReadAt = Date.now();
      tsReads += 1;
    }
    if (startFrameJob(next.wanted, next.time, true)) fillFrameGrid();
  }

  // Waits for the pointer to settle on one slot, so sweeping along the bar does
  // not read a frame for every slot it crosses. A slow drag still gets one.
  function queueTimelineFrame(key, delay = FRAME_DWELL_MS, settle = false) {
    const now = Date.now();
    if (frameTimer) {
      if (key === frameQueuedKey || (!settle && now - frameQueuedAt > FRAME_RETRY_MS)) return;
    } else frameQueuedAt = now;
    frameQueuedKey = key;
    window.clearTimeout(frameTimer);
    frameTimer = window.setTimeout(pumpTimelineFrame, delay);
  }

  function pumpTimelineFrame() {
    frameTimer = 0;
    if (!timelinePending || timelineFrameStats.off) return;
    const { wanted, cue } = timelineFrameCue(timelinePending.time);
    if (!wanted || cue || frameBusy(wanted.key) || frameJobs.size >= (slowEstimate() ? 1 : Math.max(2, frameLanes))) return;
    if (!playedPieces.has(wanted.spec.url)) {
      if (!framesAvailable()) return;
      if (!playbackCanSpare(art?.video, slowEstimate() ? FRAME_WARM_BUFFER_SECONDS : FRAME_MIN_BUFFER_SECONDS)) { queueTimelineFrame(wanted.key, FRAME_RETRY_MS); return; }
    }
    startFrameJob(wanted, timelinePending.time, false);
  }

  function startFrameJob(wanted, time, warm) {
    if (!frameWorker) {
      try {
        frameWorker = new Worker(`/player/preview-worker.js${PLAYER_ASSET_QUERY}`);
      } catch (error) {
        timelineFrameStats.off = "worker blocked";
        return false;
      }
      frameWorker.onmessage = (event) => finishTimelineFrame(event.data || {});
      frameWorker.onerror = (event) => {
        event.preventDefault?.();
        timelineFrameStats.off = "worker failed";
        dropTimelineFrames(false);
        if (timelinePending) renderTimelinePreview();
      };
      playerCleanups.push(() => dropTimelineFrames(true));
    }
    const id = (frameJobSeq += 1);
    frameJobs.set(id, { key: wanted.key, time, warm, at: performance.now() });
    // Android TV boxes often have one hardware decoder, and the episode has it.
    const softwareOnly = /Android/i.test(navigator.userAgent) && !/Mobile/i.test(navigator.userAgent);
    const piece = playedPieces.get(wanted.spec.url);
    if (piece) playedPieces.delete(wanted.spec.url);
    frameJobs.get(id).local = Boolean(piece);
    frameWorker.postMessage({ id, spec: { ...wanted.spec, piece: piece?.bytes || null }, softwareOnly });
    return true;
  }

  function finishTimelineFrame(result) {
    const job = frameJobs.get(result.id);
    if (!job) return;
    frameJobs.delete(result.id);
    if (!job.local && performance.now() - job.at > FRAME_SLOW_MS) frameLanes = 1;
    timelineFrameStats.bytes += Number(result.bytes) || 0;
    if (result.blob) {
      frameFailures = 0;
      timelineFrameStats[job.warm ? "warmed" : "made"] += 1;
      timelineFrameStats.lastMs = Math.round(performance.now() - job.at);
      const url = URL.createObjectURL(result.blob);
      timelineFrames.set(job.key, { url, time: job.time });
      timelineSheet(url); // decode now, so showing it is instant
      if (timelineFrames.size > FRAME_CACHE_LIMIT) {
        const [oldest, { url }] = timelineFrames.entries().next().value;
        timelineFrames.delete(oldest);
        timelineSheets.delete(url);
        URL.revokeObjectURL(url);
      }
    } else {
      timelineFrameStats.failed += 1;
      // Several reads run at once, so one network blip counts once. Running out
      // of time says the host is slow, not that it cannot be read.
      if (job.local) { /* Only this piece; the source is fine. */ }
      else if (/abort/i.test(result.error || "")) frameLanes = 1;
      else if (result.permanent) frameFailures = FRAME_MAX_FAILURES;
      else if (Date.now() - frameFailedAt > 1000) frameFailures += 1;
      if (!job.local) frameFailedAt = Date.now();
      console.warn("[ZenkaiPlayer] preview frame unavailable", result.error);
    }
    if (timelinePending) renderTimelinePreview();
    fillFrameGrid();
  }

  // A seek needs every byte the connection can give.
  function yieldTimelineFrames() {
    if (!frameJobs.size) return;
    frameWorker?.postMessage({ cancel: true });
    frameJobs.clear();
    window.clearTimeout(frameGridTimer);
    frameGridTimer = window.setTimeout(fillFrameGrid, 1500);
  }

  function dropTimelineFrames(forget) {
    window.clearTimeout(frameTimer);
    frameTimer = 0;
    window.clearTimeout(frameGridTimer);
    frameWorker?.terminate();
    frameWorker = null;
    frameJobs.clear();
    if (!forget) return;
    for (const { url } of timelineFrames.values()) { timelineSheets.delete(url); URL.revokeObjectURL(url); }
    timelineFrames.clear();
    playedPieces.clear();
    playedKeys.clear();
    tsReads = 0;
    framesWanted = 0;
    frameLanes = FRAME_MAX_JOBS;
    frameFailures = 0;
    timelineFrameStats.off = "";
  }

  // Counters only, for DevTools and the browser checks.
  window.__ZENKAI_PREVIEW_DEBUG__ = () => ({ ...timelineFrameStats, cached: timelineFrames.size, busy: frameJobs.size > 0 });

  function ensureTimelineCard() {
    const root = art?.template?.$player;
    if (!root) return null;
    if (timelineCard?.isConnected) return timelineCard;
    timelineCard = document.createElement("div");
    timelineCard.className = "ztv-timeline-preview";
    timelineCard.setAttribute("aria-hidden", "true");
    timelineCard.innerHTML = '<div class="ztv-timeline-thumb"></div><span class="ztv-timeline-time"></span>';
    timelineCard.hidden = true;
    root.appendChild(timelineCard);
    return timelineCard;
  }

  function timelineDuration() {
    const duration = Number(getStatus()?.duration);
    return Number.isFinite(duration) && duration > 0 ? duration : 0;
  }

  function showTimelinePreview(time) {
    const duration = timelineDuration();
    if (!duration) return;
    timelinePending = { time: Math.max(0, Math.min(duration, Number(time) || 0)), duration };
    loadTimelineMetadata();
    wantTimelineFrames(2);
    if (!timelineFrame) {
      timelineFrame = window.requestAnimationFrame(() => {
        timelineFrame = 0;
        renderTimelinePreview();
      });
    }
    window.clearTimeout(timelineHideTimer);
  }

  function hideTimelinePreview() {
    window.clearTimeout(timelineHideTimer);
    timelinePending = null;
    if (timelineCard) timelineCard.hidden = true;
    art?.template?.$player?.classList?.remove?.("ztv-timeline-active");
  }

  function renderTimelinePreview() {
    const pending = timelinePending;
    const card = ensureTimelineCard();
    const progress = timelineProgressElement();
    if (!pending || !card || !progress) return;
    const root = art.template.$player;
    const bar = progress.getBoundingClientRect();
    const frame = root.getBoundingClientRect();
    if (!bar.width) return;
    let cue = timelineCueAt(pending.time);
    let waiting = false;
    // A published track that is still loading gets its chance first.
    if (!cue && !(timelinePreviewSpec?.kind === "vtt" && !timelineCues)) {
      const frameCue = timelineFrameCue(pending.time);
      cue = frameCue.cue;
      waiting = !cue && Boolean(frameCue.wanted) && framesAvailable();
      if (waiting && !frameBusy(frameCue.wanted.key)) {
        const settle = isTransportStream(frameCue.wanted.spec) && !playedPieces.has(frameCue.wanted.spec.url);
        queueTimelineFrame(frameCue.wanted.key, settle ? TS_DWELL_MS : FRAME_DWELL_MS, settle);
      }
      // Meanwhile the nearest picture, instead of an empty box.
      if (!cue || !timelineSheet(cue.url).ready) cue = nearestTimelineFrame(pending.time) || cue;
    }
    const sheet = cue ? timelineSheet(cue.url) : null;
    const thumb = card.firstElementChild;
    const hasImage = Boolean(cue && sheet?.ready && !sheet.failed);
    card.classList.toggle("has-image", hasImage);
    if (hasImage) {
      const tileWidth = cue.w || sheet.width;
      const tileHeight = cue.h || sheet.height;
      const scale = TIMELINE_CARD_WIDTH / tileWidth;
      thumb.style.backgroundImage = `url("${cue.url.replace(/["\\]/g, "\\$&")}")`;
      thumb.style.backgroundSize = `${sheet.width * scale}px ${sheet.height * scale}px`;
      thumb.style.backgroundPosition = `${-cue.x * scale}px ${-cue.y * scale}px`;
      thumb.style.aspectRatio = `${tileWidth} / ${tileHeight}`;
    } else {
      thumb.style.backgroundImage = "";
      thumb.style.aspectRatio = "";
    }
    card.lastElementChild.textContent = formatPreviewClock(pending.time, pending.duration);
    card.hidden = false;
    root.classList.add("ztv-timeline-active");
    const cardWidth = card.offsetWidth || (hasImage ? TIMELINE_CARD_WIDTH : 64);
    const fraction = pending.time / pending.duration;
    const center = bar.left - frame.left + fraction * bar.width;
    const left = Math.max(8, Math.min(frame.width - cardWidth - 8, center - cardWidth / 2));
    card.style.left = `${Math.round(left)}px`;
    card.style.bottom = `${Math.round(frame.bottom - bar.top + 10)}px`;
  }

  function formatPreviewClock(seconds, duration) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, "0");
    return h || duration >= 3600 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  }

  // Mouse hover, touch scrubbing and pen all arrive as pointer events on the
  // progress bar. Keyboard and TV-remote seeks show no card (see seekBy).
  function wireTimelinePreview() {
    const progress = timelineProgressElement();
    if (!progress || progress.dataset.timelinePreview === "1") return;
    progress.dataset.timelinePreview = "1";
    const timeAt = (event) => {
      const rect = progress.getBoundingClientRect();
      if (!rect.width) return null;
      const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      return fraction * timelineDuration();
    };
    progress.addEventListener("pointermove", (event) => {
      const time = timeAt(event);
      if (time != null) showTimelinePreview(time);
    });
    // Dragging moves the picture and the clock; the video is sought once, on
    // release. Artplayer would seek it on every move, which throws the buffer away
    // again and again and leaves nothing to make pictures with.
    const strip = progress.closest(".art-progress") || progress;
    const scrubTo = (time) => {
      if (time == null) return;
      timelineScrub = time;
      art.emit("setBar", "played", time / (timelineDuration() || 1));
      showPlayerControls();
      showTimelinePreview(time);
    };
    const startScrub = (time) => {
      timelineDragging = true;
      scrubTo(time);
    };
    art.on("video:seeking", yieldTimelineFrames);
    art.on("video:waiting", yieldTimelineFrames);
    art.on("video:error", yieldTimelineFrames);
    // Playback goes on meanwhile and would pull the handle back.
    art.on("video:timeupdate", () => {
      if (timelineScrub != null) art.emit("setBar", "played", timelineScrub / (timelineDuration() || 1));
    });
    strip.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      startScrub(timeAt(event));
    }, { capture: true });
    // The release already did it. Artplayer learns the player has focus by click.
    strip.addEventListener("click", (event) => {
      event.stopPropagation();
      art.isFocus = true;
    }, { capture: true });
    // A short grace, so brushing the edge of the bar does not drop the picture.
    progress.addEventListener("pointerleave", (event) => {
      if (timelineDragging || event.pointerType === "touch") return;
      window.clearTimeout(timelineHideTimer);
      timelineHideTimer = window.setTimeout(hideTimelinePreview, 220);
    });
    // Heading for the controls is the cue to have pictures ready.
    const root = art.template.$player;
    root.addEventListener("pointermove", (event) => {
      const box = root.getBoundingClientRect();
      wantTimelineFrames(event.clientY > box.bottom - Math.min(160, box.height * 0.3) ? 2 : 1);
    }, { passive: true });
    root.addEventListener("touchstart", () => wantTimelineFrames(1), { passive: true });
    window.addEventListener("pointermove", (event) => {
      if (timelineDragging && event.pointerType !== "touch") scrubTo(timeAt(event));
    }, { passive: true });
    // Touch drives the preview directly: Chrome cancels a touch's pointer
    // events as soon as it decides the gesture might pan.
    const touchTime = (event) => {
      const touch = event.touches?.[0] || event.changedTouches?.[0];
      return touch ? timeAt(touch) : null;
    };
    strip.addEventListener("touchstart", (event) => {
      if (event.touches.length !== 1) return;
      event.stopPropagation();
      wantTimelineFrames(2);
      startScrub(touchTime(event));
    }, { passive: true, capture: true });
    strip.addEventListener("touchmove", (event) => {
      event.stopPropagation();
      if (timelineDragging) scrubTo(touchTime(event));
    }, { passive: true, capture: true });
    const release = (commit) => {
      if (!timelineDragging) return;
      const target = timelineScrub;
      timelineDragging = false;
      timelineScrub = null;
      if (commit && target != null) {
        armSeekRecoveryGrace();
        if (!retargetRecovery?.(target)) art.seek = target;
        send("seek", getStatus());
      }
      window.clearTimeout(timelineHideTimer);
      timelineHideTimer = window.setTimeout(hideTimelinePreview, 500);
    };
    window.addEventListener("pointerup", (event) => { if (event.pointerType !== "touch") release(true); });
    window.addEventListener("pointercancel", (event) => { if (event.pointerType !== "touch") release(false); });
    window.addEventListener("touchend", () => release(true), { passive: true });
    window.addEventListener("touchcancel", () => release(false), { passive: true });
    window.addEventListener("blur", () => release(false));
  }

  // On the side it goes to, adding up while the presses go on: 10, 20, 30 s.
  let seekCue = null;
  function showSeekCue(delta) {
    const root = art?.template?.$player;
    if (!root) return;
    if (!seekCue || !root.contains(seekCue.node)) {
      const node = document.createElement("div");
      node.className = "ztv-seek-cue";
      node.setAttribute("role", "status");
      node.innerHTML = '<svg viewBox="0 0 60 24" aria-hidden="true"><path d="m8 4 8 8-8 8M26 4l8 8-8 8M44 4l8 8-8 8"/></svg><span></span>';
      root.appendChild(node);
      seekCue = { node, total: 0, forward: true, until: 0, timer: 0 };
    }
    const now = Date.now();
    const forward = delta > 0;
    seekCue.total = now < seekCue.until && seekCue.forward === forward ? seekCue.total + Math.abs(delta) : Math.abs(delta);
    seekCue.forward = forward;
    seekCue.until = now + 900;
    seekCue.node.lastChild.textContent = tr(`${seekCue.total} seconds`, `${seekCue.total} segundos`);
    seekCue.node.className = `ztv-seek-cue is-visible ${forward ? "is-forward" : "is-back"}`;
    const arrows = seekCue.node.firstChild;
    arrows.replaceWith(arrows.cloneNode(true)); // the chevrons run again on every press
    clearTimeout(seekCue.timer);
    seekCue.timer = setTimeout(() => seekCue.node.classList.remove("is-visible"), 700);
  }

  // Two quick taps on a side move ten seconds, and each further tap ten more. The
  // middle keeps what it did. Before the other tap listeners, so they never see these.
  function wireTapToSeek() {
    const player = art?.template?.$player;
    if (!player) return;
    let last = { side: 0, at: 0, running: false };
    player.addEventListener("click", (event) => {
      if (event.pointerType ? event.pointerType !== "touch" : !isPhonePlayer()) return;
      if (art?.isLock || event.target?.closest?.("button, .art-bottom, .art-contextmenus, .art-layers, .ztv-sheet, .ztv-shelf, .ztv-transport, .ztv-up-next, .ztv-error")) return;
      const box = player.getBoundingClientRect();
      const across = (event.clientX - box.left) / box.width;
      const side = across < 0.35 ? -1 : across > 0.65 ? 1 : 0;
      const now = Date.now();
      const running = Boolean(side) && last.side === side && now - last.at < (last.running ? 700 : 300);
      last = { side, at: now, running };
      if (!running) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      seekBy(side * 10);
    }, true);
  }

  // The clock tells what is left when it is pressed, and remembers it.
  const CLOCK_KEY = "ztv-clock-left";
  function wireClock() {
    const clock = elements.player.querySelector(".art-control-time");
    if (!clock) return;
    let left = false;
    try { left = localStorage.getItem(CLOCK_KEY) === "1"; } catch (error) { /* Shows the usual clock. */ }
    // Written the way the player writes it, so nothing changes width.
    const spell = window.Artplayer?.utils?.secondToTime || formatPreviewClock;
    const usual = (now, duration) => `${spell(now)} / ${spell(duration)}`;
    const paint = () => {
      const duration = timelineDuration();
      if (!left || !(duration > 0)) return;
      clock.textContent = `-${usual(Math.max(0, duration - currentPlaybackTime()), duration)}`;
    };
    ["video:timeupdate", "video:seeking", "video:loadedmetadata", "video:progress", "video:durationchange"].forEach((name) => art.on(name, paint));
    // The bar and the clock go to the new place at once, not when its picture arrives.
    art.on("video:seeking", () => {
      const duration = timelineDuration();
      if (!(duration > 0) || timelineDragging || isCasting()) return;
      const now = currentPlaybackTime();
      art.emit("setBar", "played", Math.min(1, now / duration));
      if (!left) clock.textContent = usual(now, duration);
    });
    const press = () => {
      left = !left;
      try { localStorage.setItem(CLOCK_KEY, left ? "1" : "0"); } catch (error) { /* Only for this visit. */ }
      if (left) paint();
      else clock.textContent = usual(currentPlaybackTime(), timelineDuration() || 0);
    };
    clock.addEventListener("click", (event) => { event.stopPropagation(); press(); });
    makeControlAccessible("time", press);
    clock.setAttribute("aria-label", tr("Time. Press to see what is left", "Tiempo. Pulsa para ver lo que queda"));
    paint();
  }

  function armStartupWatchdog() {
    clearStartupWatchdog();
    startupTimer = setTimeout(() => {
      startupTimer = null;
      const video = art?.video;
      if (!video || elements.error.hidden === false) return;
      if (video.readyState >= 2 || bufferedAhead(video) > 0.5) {
        hideLoading();
        return;
      }
      if (retryDirectMedia?.()) return;
      cancelScheduledRecovery();
      showError("Stream is taking too long", "The server is buffering too slowly. Trying another verified source.");
      send("error", "startup-timeout");
    }, megaLink ? MEGA_STARTUP_DEADLINE_MS : PLAYBACK_STARTUP_DEADLINE_MS);
  }

  function clearStartupWatchdog() {
    if (startupTimer) clearTimeout(startupTimer);
    startupTimer = null;
  }

  function armStallWatchdog(reason) {
    // Slow HLS providers can emit waiting/stalled while their master, rendition,
    // init fragment, and first media fragment are still arriving. The startup
    // watchdog owns that phase; the shorter stall deadline begins after a frame
    // has actually played.
    if (!playbackHasStarted) return;
    if (stallTimer) return;
    const startedAt = Date.now();
    const startedPosition = Number(art?.video?.currentTime || 0);
    const check = () => {
      stallTimer = null;
      const video = art?.video;
      if (!video || video.paused || video.ended || elements.error.hidden === false) return;
      if (document.hidden) return;
      const seekGraceRemaining = seekRecoveryUntil - Date.now();
      if (seekGraceRemaining > 0) {
        stallTimer = setTimeout(check, seekGraceRemaining + 100);
        return;
      }
      const progressed = Number(video.currentTime || 0) - startedPosition > 0.35;
      if (progressed) return;
      if (!checkDirectFrames?.(video)) reportPlaybackStall(reason, Date.now() - startedAt);
    };
    stallTimer = setTimeout(check, MEDIA_STALL_TIMEOUT_MS);
  }

  function reportPlaybackStall(reason, elapsed) {
    if (playbackFailureReported || elements.error.hidden === false) return;
    playbackFailureReported = true;
    clearStallWatchdog();
    cancelScheduledRecovery();
    showError("Stream stopped responding", "This server cannot sustain smooth playback. Trying another verified source.");
    send("error", `playback-stalled:${reason}:${Math.max(0, Number(elapsed) || 0)}`);
  }

  function clearStallWatchdog() {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = null;
  }

  function scheduleRecovery(reason) {
    const video = art?.video;
    // waiting is normal before the first frame. Reloading here discards a
    // healthy cold transfer before the startup watchdog has assessed it.
    if (!playbackHasStarted && startupTimer) return;
    // The direct archive path has its own one-shot relay and frame watchdog.
    if (checkDirectFrames) return;
    if (!video || video.paused || video.ended || document.hidden || recoveryTimer || bufferedAhead(video) > 2) return;
    const seekGraceRemaining = seekRecoveryUntil - Date.now();
    if (seekGraceRemaining > 0) {
      recoveryTimer = setTimeout(() => {
        recoveryTimer = null;
        if (art?.video !== video) return;
        scheduleRecovery("seek-timeout");
      }, seekGraceRemaining + 100);
      return;
    }
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      const currentVideo = art?.video;
      if (currentVideo !== video || video.paused || video.ended || document.hidden
        || bufferedAhead(video) > 2 || elements.error.hidden === false) return;
      if (!currentVideo.paused && currentVideo.readyState >= 3) return;
      // hls.js owns in-flight segment requests. Its network recovery and the
      // independent stall watchdog still handle a genuinely stopped stream.
      if (hls?.loadingEnabled) {
        const fragments = hls.inFlightFragments;
        if (fragments?.main?.state === "FRAG_LOADING" || fragments?.audio?.state === "FRAG_LOADING") return;
      }
      recoveryCount += 1;
      send("recover", { reason, count: recoveryCount, ...getStatus() });
      if (hls) {
        try { hls.startLoad(currentVideo.currentTime || -1); } catch (error) {}
      } else if (currentVideo.readyState < 2 && recoveryCount <= 2) {
        reloadVideoAtPosition(currentVideo);
      }
      const playAttempt = currentVideo.play?.();
      if (playAttempt && typeof playAttempt.catch === "function") playAttempt.catch(() => {});
    }, 1200);
  }

  function reloadVideoAtPosition(video) {
    if (mseSession?.video === video && mseSession.active) {
      mseSession.restart();
      return;
    }
    recoveryReloadCleanup?.();
    const position = Math.max(0, Number(video.currentTime) || 0);
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", restore);
      if (recoveryReloadCleanup === cleanup) recoveryReloadCleanup = null;
    };
    const restore = () => {
      cleanup();
      if (art?.video !== video || video.error || elements.error.hidden === false) return;
      // load() resets currentTime. Restore the seek only after the new resource
      // has metadata, while retaining the same URL and browser request headers.
      try { video.currentTime = Math.min(position, playableDuration(video) || position); } catch (error) {}
    };
    recoveryReloadCleanup = cleanup;
    playerCleanups.push(cleanup);
    video.addEventListener("loadedmetadata", restore, { once: true });
    try { video.load(); } catch (error) { cleanup(); }
  }

  function armSeekRecoveryGrace() {
    recoveryReloadCleanup?.();
    lastProgressPosition = Number(art?.video?.currentTime || 0);
    seekRecoveryUntil = Date.now() + 8000;
    cancelRebufferObservation();
    resetPlaybackHealth(art?.video);
    cancelScheduledRecovery();
  }

  function cancelScheduledRecovery() {
    if (recoveryTimer) clearTimeout(recoveryTimer);
    recoveryTimer = null;
  }

  function captureArtworkFrame(video) {
    if (artworkFrameCaptured || !isEmbeddedPlayer || !video || Number(video.currentTime || 0) < 8) return;
    if (!video.videoWidth || !video.videoHeight) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 270;
      const context = canvas.getContext("2d");
      if (!context) return;
      const sourceRatio = video.videoWidth / video.videoHeight;
      const targetRatio = canvas.width / canvas.height;
      let sx = 0;
      let sy = 0;
      let sw = video.videoWidth;
      let sh = video.videoHeight;
      if (sourceRatio > targetRatio) {
        sw = video.videoHeight * targetRatio;
        sx = (video.videoWidth - sw) / 2;
      } else if (sourceRatio < targetRatio) {
        sh = video.videoWidth / targetRatio;
        sy = (video.videoHeight - sh) / 2;
      }
      context.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
      if (!dataUrl.startsWith("data:image/jpeg;base64,") || dataUrl.length > 220000) return;
      artworkFrameCaptured = true;
      send("artworkFrame", { dataUrl, width: canvas.width, height: canvas.height });
    } catch {
      // A cross-origin stream may play normally while intentionally blocking canvas reads.
    }
  }

  // ── Skip segments ───────────────────────────────────────────────────────
  // One generic mechanism, not two parallel ones: every entry in SEGMENT_DEFS
  // gets the same validation, the same visibility rule and the same button.

  function parseSegmentPair(raw) {
    if (raw == null) return null;
    let start;
    let end;
    if (typeof raw === "object") {
      start = Number(raw.start);
      end = Number(raw.end);
    } else {
      const parts = String(raw).split(",");
      if (parts.length !== 2) return null;
      start = Number(parts[0]);
      end = Number(parts[1]);
    }
    // Bad metadata is ignored, never thrown - a broken timestamp must not cost
    // the viewer the episode.
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    if (start < 0 || end <= start) return null;
    return { start, end };
  }

  function parseSegmentsFromParams(search) {
    const out = {};
    for (const def of SEGMENT_DEFS) {
      const seg = parseSegmentPair(search.get(def.key));
      if (seg) out[def.key] = seg;
    }
    return out;
  }

  function validateSegmentsAgainstDuration(duration) {
    const dur = Number(duration);
    if (!Number.isFinite(dur) || dur <= 0) return;
    for (const def of SEGMENT_DEFS) {
      const seg = segments[def.key];
      if (!seg) continue;
      // A segment that starts past the end of the video is meaningless. One that
      // merely runs long is clamped, so a slightly generous outro still works.
      if (seg.start >= dur) { delete segments[def.key]; continue; }
      if (seg.end > dur) seg.end = dur;
      if (seg.end <= seg.start) delete segments[def.key];
    }
  }

  // Replaces every segment at once. Called on a source switch or an episode
  // change, so anything left over from the previous episode is cleared even when
  // the new payload is empty or malformed.
  function applySegments(payload) {
    const next = payload && typeof payload === "object" ? payload : {};
    const key = String(next.episodeKey ?? segmentsEpisodeKey);
    // A response for an episode the viewer has already left must not apply. The
    // parent stamps the key it asked for; if it disagrees with ours, drop it.
    if (next.episodeKey != null && key !== segmentsEpisodeKey) return;
    segments = {};
    for (const def of SEGMENT_DEFS) {
      const seg = parseSegmentPair(next[def.key]);
      if (seg) segments[def.key] = seg;
    }
    validateSegmentsAgainstDuration(art?.video?.duration);
    // undefined, not null: null is a REAL state (no active segment), so resetting
    // to it makes the next sync compare null === null and early-return, leaving a
    // button on screen that belongs to segments we just threw away. undefined can
    // never equal a computed key, so the next sync always repaints.
    activeSegmentKey = undefined;
    syncSkipSegments(art?.video?.currentTime || 0);
  }

  function mountSkipLayer() {
    const root = art?.template?.$player;
    if (!root || skipLayer) return;
    skipLayer = document.createElement("div");
    skipLayer.className = "ztv-skip-layer";
    skipButton = document.createElement("button");
    skipButton.type = "button";
    skipButton.className = "ztv-skip-btn focusable";
    skipButton.addEventListener("click", onSkipClick);
    skipLayer.appendChild(skipButton);
    // Inside the player element, so it comes along into fullscreen for free.
    root.appendChild(skipLayer);
    syncSkipSegments(art?.video?.currentTime || 0);
  }

  function segmentAt(position) {
    for (const def of SEGMENT_DEFS) {
      const seg = segments[def.key];
      if (!seg) continue;
      // Half-open on purpose: at exactly seg.end the segment is over, which is
      // also what makes the button disappear the moment we seek there.
      if (position >= seg.start && position < seg.end) return { key: def.key, label: def.label, seg };
    }
    return null;
  }

  // Cheap enough to run on every timeupdate: a couple of numeric comparisons, and
  // it only touches the DOM when the active segment actually changes.
  function syncSkipSegments(position) {
    if (!skipLayer) return;
    const hit = segmentAt(Number(position) || 0);
    const key = hit ? hit.key : null;
    if (key === activeSegmentKey) return;
    activeSegmentKey = key;
    if (!hit) {
      skipLayer.classList.remove("is-visible");
      skipButton.removeAttribute("data-segment");
      return;
    }
    skipButton.textContent = hit.label;
    skipButton.setAttribute("aria-label", hit.label);
    skipButton.dataset.segment = hit.key;
    skipLayer.classList.add("is-visible");
  }

  function onSkipClick(event) {
    event.preventDefault();
    event.stopPropagation();
    skipSegment();
  }

  function skipSegment() {
    const onTv = isCasting();
    const hit = segmentAt(onTv ? currentPlaybackTime() : art?.video?.currentTime || 0);
    if (!hit || !art?.video) return;
    // Routed, not direct: while casting this has to move the RECEIVER, otherwise
    // the TV keeps playing the opening while the local element jumps ahead.
    // A hair past the boundary, clamped to the duration: seeking to exactly end can
    // land at 590.7499 for a 590.75 boundary, which is still inside the segment, so
    // the button flickers straight back. 50ms is imperceptible and lands us out.
    const duration = onTv ? timelineDuration() : Number(art?.video?.duration);
    const past = hit.seg.end + 0.05;
    seekTo(Number.isFinite(duration) && duration > 0 ? Math.min(past, duration) : past);
    // Hide immediately rather than waiting for the next timeupdate.
    activeSegmentKey = null;
    skipLayer.classList.remove("is-visible");
    // The local copy stays paused while the TV plays, or both would sound.
    if (!onTv && art.video.paused) art.video.play?.().catch(() => {});
  }

  function mountUpNext() {
    const root = art?.template?.$player;
    if (!root) return;
    const card = document.createElement("div");
    card.className = "ztv-up-next";
    card.hidden = true;
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", tr("Next episode", "Siguiente episodio"));
    const text = document.createElement("p");
    const play = document.createElement("button");
    play.type = "button";
    play.className = "ztv-up-next-play";
    play.innerHTML = '<span class="ztv-up-next-fill" aria-hidden="true"></span><span class="ztv-up-next-label"></span>';
    play.querySelector(".ztv-up-next-label").textContent = tr("Play now", "Ver ahora");
    play.addEventListener("click", (event) => { event.stopPropagation(); requestNextEpisode(); });
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "ztv-up-next-cancel";
    cancel.textContent = tr("Cancel", "Cancelar");
    cancel.addEventListener("click", (event) => {
      event.stopPropagation();
      upNextDismissed = true;
      syncUpNext(art?.video?.currentTime || 0);
    });
    card.append(text, play, cancel);
    root.appendChild(card);
    upNext = { card, text, play, cancel, left: -1 };
  }

  // Runs on every timeupdate, and touches the page once a second at most.
  function syncUpNext(position) {
    if (!upNext) return;
    const duration = Number(art?.video?.duration);
    const left = duration - position;
    if (left > UP_NEXT_SECONDS * 2) upNextDismissed = false;
    const visible = hasNextEpisode && !upNextDismissed && !isCasting()
      && duration > 120 && left > 0 && left <= UP_NEXT_SECONDS;
    if (upNext.card.hidden === visible) {
      upNext.card.hidden = !visible;
      art?.template?.$player?.classList.toggle("ztv-has-up-next", visible);
    }
    if (!visible) { upNext.left = -1; return; }
    const seconds = Math.ceil(left);
    if (seconds === upNext.left) return;
    upNext.left = seconds;
    upNext.text.textContent = autoNext
      ? tr(`Next episode in ${seconds}`, `Siguiente episodio en ${seconds}`)
      : tr("Next episode", "Siguiente episodio");
    upNext.card.style.setProperty("--up-next", autoNext ? String(1 - (left - 1) / UP_NEXT_SECONDS) : "0");
  }

  // ── Chromecast ──────────────────────────────────────────────────────────
  // A receiver is a separate device on the network: it fetches the media itself,
  // so it needs an absolute URL, an honest content type, and a start position.
  // The plugin supplied none of the three.

  // art.option.url is the RELATIVE proxy path ("/api/source?url=..."). A receiver
  // has no base to resolve that against, so the load could never even be tried.
  function castMediaUrl() {
    try {
      return new URL(castSourceUrl, window.location.origin).href;
    } catch (error) {
      return "";
    }
  }

  // Set by the Cast ladder (which lives inside initPlayer) and read by
  // onParentCommand (which does not), so it has to be declared out here where both
  // can see it. Declared inside initPlayer it was invisible to the message handler,
  // and because the handler tests it with typeof - which does not throw for an
  // undeclared name - the parent's reply would have been dropped in silence and the
  // ladder would have quietly had nothing but its own source, for ever.
  let castCandidatesResolve = null;

  // Same reason as castCandidatesResolve: getStatus() and requestNextEpisode()
  // live out here, the Cast controller's state lives inside initPlayer().
  let castBridge = null;
  let castHooks = null;

  // Content type for an ARBITRARY url, so every rung of the Cast ladder is
  // described from its own address rather than from the one source this frame
  // happens to have been opened with.
  //
  // Lives out here, next to castContentType(), and NOT with the rest of the Cast
  // code: that whole block is nested inside initPlayer(), so it can reach outwards
  // to this, while castContentType() - which is out here - could never have
  // reached inwards to it. Getting that backwards made every snapshot() throw.
  function castContentTypeFor(url, typeHint) {
    if (streamType(url, typeHint) === "m3u8") return "application/x-mpegurl";
    let probe = String(url || "");
    try {
      const inner = new URL(url, window.location.origin).searchParams.get("url");
      if (inner) probe = inner;
    } catch (error) { /* not a parseable proxy url - fall through */ }
    const clean = probe.split("?")[0].split("#")[0].toLowerCase();
    if (clean.endsWith(".m3u8")) return "application/x-mpegurl";
    if (clean.endsWith(".mpd")) return "application/dash+xml";
    if (clean.endsWith(".webm")) return "video/webm";
    if (clean.endsWith(".mkv")) return "video/x-matroska";
    if (clean.endsWith(".mov")) return "video/quicktime";
    return "video/mp4";
  }

  // The plugin guesses the type from the last dot-separated token of the URL. For
  // "/api/source?url=...&refererHost=player.zilla-networks.com" that token is
  // "com", so every stream was announced as application/octet-stream and the
  // Default Media Receiver refused it. Resolve from the type hint first, then from
  // the UPSTREAM url inside the proxy query - the proxy path has no extension.
  function castContentType() {
    return castContentTypeFor(sourceUrl, params.get("type"));
  }

  function castSession() {
    try {
      return window.cast?.framework?.CastContext?.getInstance?.()?.getCurrentSession?.() || null;
    } catch (error) {
      return null;
    }
  }

  function castMedia() {
    try { return castSession()?.getMediaSession?.() || null; } catch (error) { return null; }
  }

  function isCasting() {
    return Boolean(castMedia());
  }

  function castSeek(seconds) {
    const media = castMedia();
    if (!media || !window.chrome?.cast?.media?.SeekRequest) return false;
    try {
      const request = new window.chrome.cast.media.SeekRequest();
      request.currentTime = Math.max(0, Number(seconds) || 0);
      media.seek(request, () => {}, (error) => {
        console.warn("[ZenkaiPlayer] Cast seek failed", error);
      });
      return true;
    } catch (error) {
      console.warn("[ZenkaiPlayer] Cast seek threw", error);
      return false;
    }
  }

  // Whichever end is actually playing is the one that knows the time.
  function currentPlaybackTime() {
    const media = castMedia();
    if (media && typeof media.getEstimatedTime === "function") {
      const remote = Number(media.getEstimatedTime());
      if (Number.isFinite(remote)) return remote;
    }
    const owned = pendingRelayTarget?.();
    if (Number.isFinite(owned)) return owned;
    return Number(art?.video?.currentTime || 0);
  }

  // One seek for the whole player. Rewind/forward, Skip Opening and Skip Ending
  // all go through here, so none of them can move the local video while the TV
  // carries on at the old position.
  function seekTo(seconds) {
    const target = Math.max(0, Number(seconds) || 0);
    if (castSeek(target)) return "remote";
    if (art?.video && !retargetRecovery?.(target)) art.video.currentTime = target;
    return "local";
  }

  function send(command, value) {
    // Outbound status and inbound commands share one { vcmd } envelope, and
    // onParentCommand listens on this window. When the player is opened as a
    // TOP-LEVEL page rather than in an iframe (openPlayer uses location.assign),
    // window.parent IS window - so every status message we sent came straight
    // back to us as a command. "play" echoed into a play/pause feedback loop
    // that ran thousands of times a second. Only ever talk to a real parent.
    if (!window.parent || window.parent === window) return;
    try {
      window.parent.postMessage(JSON.stringify({ vcmd: command, val: value }), "*");
    } catch (error) {}
  }

  let errorTimer = 0;
  const PLAYER_TEXT_ES = {
    "No video source": "No hay vídeo", "This player did not receive a playable video URL.": "No ha llegado ningún vídeo que se pueda reproducir.",
    "Player failed to load": "El reproductor no ha cargado", "ArtPlayer or hls.js could not be loaded. Check your connection and retry.": "Revisa tu conexión y vuelve a intentarlo.",
    "Video failed to load": "No se puede reproducir", "This stream could not be played. Try another source or retry this episode.": "Este servidor no responde bien. Prueba otro o vuelve a intentarlo.",
    "HLS is not supported": "Formato no compatible", "This browser cannot play HLS streams and hls.js is not available.": "Este navegador no puede reproducir este vídeo.",
    "Source unavailable": "Servidor no disponible", "This server is not responding. Choose another available source.": "Este servidor no responde. Elige otro.",
    "Network is too slow": "La conexión va muy lenta", "The stream kept timing out. Retry this source or choose another server.": "El vídeo no llega a tiempo. Vuelve a intentarlo o elige otro servidor.",
    "Stream could not recover": "El vídeo se ha interrumpido", "The video stream is not responding correctly. Try another source.": "Este servidor no responde bien. Prueba otro.",
    "HLS stream failed": "No se puede reproducir", "The HLS stream could not be loaded. Try another source.": "El vídeo no ha cargado. Prueba otro servidor.",
    "Stream is taking too long": "El vídeo tarda demasiado", "The server is buffering too slowly. Trying another verified source.": "Este servidor va muy lento. Probando otro.",
    "Stream stopped responding": "El vídeo se ha detenido", "This server cannot sustain smooth playback. Trying another verified source.": "Este servidor no mantiene el ritmo. Probando otro."
  };
  function playerText(text) {
    return SPANISH ? PLAYER_TEXT_ES[text] || text : text;
  }

  // The words of the controls. "Show Setting" and "PIP Mode" are the library's own.
  function controlTexts() {
    const words = {
      "Play": ["Play", "Reproducir"], "Pause": ["Pause", "Pausar"], "Mute": ["Mute", "Silenciar"], "Volume": ["Volume", "Volumen"],
      "Show Setting": ["Settings", "Ajustes"], "Hide Setting": ["Close settings", "Cerrar ajustes"],
      "PIP Mode": ["Picture in picture", "Imagen en imagen"], "Exit PIP Mode": ["Exit picture in picture", "Salir de imagen en imagen"],
      "Fullscreen": ["Full screen", "Pantalla completa"], "Exit Fullscreen": ["Exit full screen", "Salir de pantalla completa"],
      "Play Speed": ["Speed", "Velocidad"], "Aspect Ratio": ["Picture size", "Tamaño de imagen"], "Video Flip": ["Flip picture", "Voltear imagen"],
      "Normal": ["Normal", "Normal"], "Default": ["Original", "Original"], "Horizontal": ["Horizontal", "Horizontal"], "Vertical": ["Vertical", "Vertical"],
      "Reconnect": ["Reconnecting", "Reconectando"], "Video Load Failed": ["The video did not load", "El vídeo no ha cargado"],
      "PIP Not Supported": ["Picture in picture is not available", "Imagen en imagen no disponible"],
      "Fullscreen Not Supported": ["Full screen is not available", "Pantalla completa no disponible"]
    };
    return Object.fromEntries(Object.entries(words).map(([key, [en, es]]) => [key, SPANISH ? es : en]));
  }

  function showLoading() {
    elements.loading.hidden = false;
  }

  function hideLoading() {
    if (pendingPreview) return;
    elements.loading.hidden = true;
    // There is a picture: the artwork gives way to it.
    art?.template?.$player?.classList.add("ztv-has-picture");
  }

  function showError(errorTitle, message) {
    elements.loading.hidden = true;
    elements.errorTitle.textContent = playerText(errorTitle);
    elements.errorMessage.textContent = playerText(message);
    elements.error.hidden = false;
    // The page around it changes to the next server by itself. Its viewer is told so,
    // and only meets the error when nothing came of it.
    clearTimeout(errorTimer);
    document.body.classList.toggle("ztv-changing-source", isEmbeddedPlayer);
    errorTimer = setTimeout(() => {
      document.body.classList.remove("ztv-changing-source");
      document.body.classList.add("ztv-error-shown");
    }, isEmbeddedPlayer ? 4000 : 0);
  }

  function hideError() {
    clearTimeout(errorTimer);
    document.body.classList.remove("ztv-changing-source", "ztv-error-shown");
    elements.error.hidden = true;
  }

  function goBack() {
    if (window.parent && window.parent !== window) {
      send("back", getStatus());
      return;
    }
    if (window.history.length > 1) {
      window.history.back();
    } else {
      window.location.href = "/";
    }
  }

  function makeCustomControlsAccessible() {
    // Artplayer renders controls as <div>, so each custom one needs the button
    // role, a tab stop and Enter/Space by hand. "ztv-more" belongs here too, or
    // it is unreachable by keyboard and closeOptionsSheet cannot return focus.
    ["rewind-10", "forward-10", "next-episode", "ztv-more", "ztv-rate", "ztv-episodes"].forEach((name) => makeControlAccessible(name));
    const volume = elements.player.querySelector(".art-control-volume");
    volume?.setAttribute("role", "group");
    volume?.setAttribute("aria-label", tr("Volume", "Volumen"));
  }

  function makeControlAccessible(name, press) {
    const control = elements.player.querySelector(`.art-control-${name}`);
    if (!control || control.dataset.keyboardReady === "1") return;
    control.dataset.keyboardReady = "1";
    control.setAttribute("role", "button");
    control.setAttribute("tabindex", "0");
    if (name === "ztv-rate") {
      control.setAttribute("aria-haspopup", "dialog");
      control.setAttribute("aria-expanded", "false");
      control.setAttribute("aria-label", tr("Playback speed", "Velocidad"));
    }
    if (name === "ztv-episodes") {
      control.setAttribute("aria-haspopup", "dialog");
      control.setAttribute("aria-expanded", "false");
      control.setAttribute("aria-label", tr("Episodes (E)", "Episodios (E)"));
    }
    if (name === "ztv-more") {
      control.setAttribute("aria-haspopup", "dialog");
      control.setAttribute("aria-expanded", "false");
      control.setAttribute("aria-label", tr("Options", "Opciones"));
    }
    control.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      if (press) press();
      else control.click();
    });
  }

  function syncNextEpisodeControl() {
    const control = elements.player.querySelector(".art-control-next-episode");
    if (!control) return;
    control.classList.toggle("is-disabled", !hasNextEpisode);
    control.setAttribute("aria-disabled", hasNextEpisode ? "false" : "true");
    control.setAttribute("aria-label", hasNextEpisode ? tr("Next episode", "Siguiente episodio") : tr("No next episode", "No hay más episodios"));
  }

  function requestNextEpisode() {
    if (!hasNextEpisode) return;
    castBridge?.beforeNextEpisode?.();
    send("next", getStatus());
  }

  function destroyHls() {
    if (!hls) return;
    try { hls.destroy(); } catch (error) {}
    hls = null;
  }

  function destroyPlayer() {
    ++playGeneration;
    for (const cleanup of playerCleanups.splice(0)) {
      try { cleanup(); } catch (error) { /* Continue releasing the other resources. */ }
    }
    stopStatusLoop();
    clearStartupWatchdog();
    clearStallWatchdog();
    cancelScheduledRecovery();
    if (hlsRecoveryTimer) clearTimeout(hlsRecoveryTimer);
    hlsRecoveryTimer = null;
    // The sheet lives inside Artplayer's own container, so art.destroy() takes
    // the DOM with it. Drop our handle and the stream-specific menu data too, or
    // a retry would rebuild the menu from the previous stream's renditions.
    closeOptionsSheet({ silent: true });
    sheet = null;
    closeShelf({ silent: true });
    shelf = null;
    hlsLevels = [];
    // Never leave the device pinned sideways because a source switch tore the
    // player down while it was fullscreen.
    // The next episode is on its way in the same full screen: it stays as it is.
    if (!pageScreen()?.isFull()) unlockOrientation();
    destroyHls();
    if (!art) return;
    // These controls belong to the page, not the disposable Artplayer tree.
    const page = document.querySelector(".ztv-player-page");
    if (page) {
      ["#playerTopbar", "#backButton", "#chromeToggle", "#floatingLabel", "#loadingState", "#errorState"].forEach((selector) => {
        const node = document.querySelector(selector);
        if (node && node.parentElement !== page) page.appendChild(node);
      });
    }
    try { art.destroy(false); } catch (error) {}
    art = null;
  }

  function cssUrl(value) {
    return String(value).replace(/["\\\n\r]/g, "");
  }
})();
