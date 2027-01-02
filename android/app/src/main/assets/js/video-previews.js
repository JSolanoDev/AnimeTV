// Official trailers as moving previews: the Home hero, the detail page, a card the
// pointer rests on, and a shelf of trailers. Only YouTube's own embedded player is
// used, muted until the viewer asks for sound, and one preview exists at a time.
// Artwork stays underneath, so a trailer that is missing, blocked or slow simply
// leaves the picture that was already there.
//
// Loaded before client.js. Everything it reads from there is looked up when it runs.
const VideoPreviews = (() => {
  const ORIGIN = "https://www.youtube-nocookie.com";
  const BLOCKED_KEY = "zenkaitv-trailer-blocked:v1";
  const START_TIMEOUT_MS = 13000;
  const MAX_PLAY_MS = { hero: 45000, detail: 180000, card: 60000 };
  const START_DELAY_MS = { hero: 700, detail: 700, card: 0 };
  const CARD_DWELL_MS = 650;
  // YouTube's player is about 7 MB and doubles the work of opening the app. It waits for
  // the first sign of a viewer, or for this long once everything else has loaded.
  const NOBODY_YET_MS = 8000;
  const SOUND_ICON = '<svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5Z"/><path class="sound-on" d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/><path class="sound-off" d="m16 9.5 5 5m0-5-5 5"/></svg>';

  let active = null;      // { key, kind, host, phase, frame, timers }
  let finishedKey = "";   // what has just played is not started again in place
  let heroVisible = true;
  let someoneThere = false;
  let muted = true;
  let card = null;
  let cardTimer = 0;
  let shelfKey = "";
  let blocked = readBlocked();

  function readBlocked() {
    try { return new Set(JSON.parse(localStorage.getItem(BLOCKED_KEY) || "[]")); } catch { return new Set(); }
  }

  function block(id) {
    blocked.add(String(id));
    try { localStorage.setItem(BLOCKED_KEY, JSON.stringify([...blocked].slice(-300))); } catch { /* storage may be full */ }
  }

  function adult() {
    return typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  }

  // Moving pictures cost data and attention: respect every signal against them.
  function allowed() {
    const connection = navigator.connection || {};
    return state.uiPreferences.videoPreviews !== false
      && state.uiPreferences.motion !== false
      && !adult()
      && !document.hidden
      && !connection.saveData
      && !/(^|-)[23]g$/.test(connection.effectiveType || "")
      && !(Number(navigator.deviceMemory) > 0 && navigator.deviceMemory <= 2)
      && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function playable(trailer) {
    return Boolean(trailer?.id) && trailer.site === "youtube" && !blocked.has(String(trailer.id));
  }

  async function trailerFor(show) {
    const id = show?.anilistId;
    if (!id) return null;
    if (_readTrailerCache(id) === undefined) await fetchAniListTrailers([id]);
    return _readTrailerCache(id) || null;
  }

  function command(preview, func, args = []) {
    preview?.frame?.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args }), ORIGIN);
  }

  function stop() {
    if (!active) return;
    const preview = active;
    active = null;
    preview.timers.forEach((timer) => { clearTimeout(timer); clearInterval(timer); });
    preview.host?.classList.remove("is-previewing");
    preview.sound?.remove();
    const layer = preview.layer;
    if (!layer) return;
    layer.classList.remove("is-playing");
    // The picture fades back in over a player that is already silent.
    command(preview, "pauseVideo");
    setTimeout(() => layer.remove(), 420);
  }

  function finish(played = false) {
    const preview = active;
    if (!preview) return;
    finishedKey = preview.key;
    stop();
    if (preview.kind === "hero" && played && state.route === "home" && overlay.hidden
      && state.uiPreferences.autoplayHero) moveCarousel(1);
  }

  function setMuted(next) {
    muted = next;
    command(active, muted ? "mute" : "unMute");
    if (!muted) command(active, "setVolume", [60]);
    paintSound();
  }

  function paintSound() {
    const button = active?.sound;
    if (!button) return;
    button.classList.toggle("is-muted", muted);
    button.setAttribute("aria-label", t(muted ? "previewUnmute" : "previewMute"));
    button.setAttribute("aria-pressed", String(!muted));
  }

  function mount(preview, trailer) {
    const layer = document.createElement("div");
    layer.className = `video-preview video-preview-${preview.kind}`;
    layer.setAttribute("aria-hidden", "true");
    const frame = document.createElement("iframe");
    const query = new URLSearchParams({
      autoplay: "1", mute: "1", controls: "0", playsinline: "1", rel: "0", disablekb: "1",
      fs: "0", iv_load_policy: "3", enablejsapi: "1", origin: location.origin
    });
    frame.src = `${ORIGIN}/embed/${encodeURIComponent(trailer.id)}?${query}`;
    frame.title = "Trailer";
    frame.tabIndex = -1;
    frame.allow = "autoplay; encrypted-media";
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    layer.appendChild(frame);
    preview.frame = frame;
    preview.layer = layer;
    preview.trailerId = trailer.id;
    preview.phase = "loading";
    preview.mount.appendChild(layer);
    const listen = setInterval(() => {
      if (preview.heard) { clearInterval(listen); return; }
      frame.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), ORIGIN);
    }, 250);
    preview.timers.push(listen, setTimeout(() => {
      if (active === preview && preview.phase !== "playing") finish(false);
    }, START_TIMEOUT_MS));
  }

  function shown(preview) {
    if (preview.phase === "playing") return;
    preview.phase = "playing";
    preview.timers.push(setTimeout(() => {
      if (active === preview) finish(true);
    }, MAX_PLAY_MS[preview.kind]));
    preview.layer.classList.add("is-playing");
    preview.host.classList.add("is-previewing");
    const sound = document.createElement("button");
    sound.type = "button";
    sound.className = `preview-sound${preview.kind === "card" ? "" : " focusable"}`;
    sound.innerHTML = SOUND_ICON;
    if (preview.kind === "card") sound.tabIndex = -1;
    sound.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setMuted(!muted);
    });
    preview.sound = sound;
    preview.soundHost.appendChild(sound);
    paintSound();
    if (!muted) setMuted(false);
    if (preview.kind !== "card") refreshFocusables();
  }

  window.addEventListener("message", (event) => {
    const preview = active;
    if (!preview?.frame || event.origin !== ORIGIN || event.source !== preview.frame.contentWindow) return;
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    preview.heard = true;
    if (data.event === "onError") {
      // 100/101/150: removed, or its owner does not allow it outside YouTube.
      if ([100, 101, 150].includes(Number(data.info))) block(preview.trailerId);
      finish(false);
      return;
    }
    const info = data.info;
    const playerState = data.event === "onStateChange" ? Number(info) : Number(info?.playerState);
    if (playerState === 1) preview.started = true;
    if (playerState === 0) { finish(true); return; }
    // YouTube draws its title and a pause sign over the first seconds. The artwork
    // stays in front until they have gone.
    if (preview.started && Number(info?.currentTime) > 5) shown(preview);
  });

  function begin({ key, kind, show, host, mountIn, soundHost }) {
    stop();
    const preview = { key, kind, host, mount: mountIn, soundHost, phase: "waiting", timers: [] };
    active = preview;
    const lookup = trailerFor(show).catch(() => null);
    preview.timers.push(setTimeout(async () => {
      const trailer = await lookup;
      if (active !== preview) return;
      if (!playable(trailer)) { finish(false); return; }
      mount(preview, trailer);
    }, START_DELAY_MS[kind]));
  }

  function wanted() {
    if (!someoneThere || !allowed() || document.querySelector(".trailer-modal")) return null;
    if (!overlay.hidden) {
      const show = state.activeShow;
      const body = document.body.classList;
      if (!show || state.playIntent || window.innerWidth <= 860 || overlay.classList.contains("is-closing")
        || body.contains("player-cinema-open") || body.contains("has-embedded-player")) return null;
      const mountIn = document.querySelector("#watchPreview");
      return { key: `detail:${show.anilistId || show.id}`, kind: "detail", show, host: overlay, mountIn, soundHost: document.querySelector(".watch-actions") || overlay };
    }
    const show = _carouselPaintedShow;
    if (state.route !== "home" || !heroVisible || !show || window.innerWidth <= 760
      || carouselStage.classList.contains("is-loading")) return null;
    return { key: `hero:${show.anilistId || show.id}`, kind: "hero", show, host: carouselStage, mountIn: document.querySelector("#heroPreview"), soundHost: carouselStage };
  }

  // Called from every place that can change what is on screen; cheap when nothing did.
  function sync() {
    if (active?.kind === "card") return;
    const next = wanted();
    if (!next) { finishedKey = ""; stop(); return; }
    if (active?.key === next.key || finishedKey === next.key) return;
    finishedKey = "";
    begin(next);
  }

  // ── Card preview ───────────────────────────────────────────────────────────
  // For a mouse only. Keyboard, remote and touch go straight to the detail page,
  // which offers the same actions, so this panel stays out of the focus order.
  function closeCard() {
    clearTimeout(cardTimer);
    cardTimer = 0;
    if (!card) return;
    const panel = card;
    card = null;
    if (active?.kind === "card") stop();
    panel.classList.remove("is-open");
    setTimeout(() => panel.remove(), 160);
    if (typeof NewEpisodes !== "undefined") NewEpisodes.previewClosed();
    sync();
  }

  function openCard(anchor) {
    const show = findShowForCard(anchor.dataset.openShow);
    if (!show || !anchor.isConnected || !overlay.hidden) return;
    closeCard();
    const box = anchor.querySelector(".thumb-art").getBoundingClientRect();
    const width = Math.min(352, Math.max(300, box.width * 1.75));
    const panel = document.createElement("div");
    panel.className = "card-preview";
    panel.setAttribute("aria-hidden", "true");
    const poster = anchor.querySelector(".thumb-poster")?.currentSrc || "";
    const wide = carouselResolvedBackdropArtwork(show) || poster;
    const genres = [...new Set(showGenres(show))].slice(0, 3).map((genre) => genre.charAt(0).toUpperCase() + genre.slice(1));
    const facts = [show.score ? `${show.score}%` : "", showYear(show) || "", cardEpisodeLabel(show)].filter(Boolean);
    panel.innerHTML = `
      <div class="card-preview-media">
        ${wide ? `<img src="${escapeHtml(wide)}" alt="" referrerpolicy="no-referrer" decoding="async">` : ""}
        <strong>${escapeHtml(getShowTitle(show))}</strong>
      </div>
      <div class="card-preview-body">
        <div class="card-preview-actions">
          <button type="button" tabindex="-1" class="card-preview-play" data-preview-action="play"><span class="play-icon"></span>${escapeHtml(t("play"))}</button>
          <button type="button" tabindex="-1" class="card-preview-icon${isFavoriteShow(show) ? " is-on" : ""}" data-preview-action="favorite" title="${escapeHtml(t("favorite"))}"><svg class="nav-ico" viewBox="0 0 24 24"><path d="M12 20.5S3.5 15.6 3.5 9.3A4.8 4.8 0 0 1 12 6.3a4.8 4.8 0 0 1 8.5 3c0 6.3-8.5 11.2-8.5 11.2Z"/></svg></button>
          <button type="button" tabindex="-1" class="card-preview-icon" data-preview-action="details" title="${escapeHtml(t("details"))}"><svg class="nav-ico" viewBox="0 0 24 24"><path d="m6 9.5 6 6 6-6"/></svg></button>
        </div>
        <p class="card-preview-facts">${facts.map((fact) => `<span>${escapeHtml(fact)}</span>`).join("")}</p>
        <p class="card-preview-genres">${escapeHtml(genres.join(" · "))}</p>
      </div>`;
    panel.style.width = `${width}px`;
    const left = Math.max(12, Math.min(window.innerWidth - width - 20, box.left + box.width / 2 - width / 2));
    const height = width * 0.5625 + 128;
    const top = Math.max(76, Math.min(window.innerHeight - height - 12, box.top + box.height / 2 - height / 2));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.transformOrigin = `${box.left + box.width / 2 - left}px ${box.top + box.height / 2 - top}px`;
    panel.addEventListener("pointerleave", closeCard);
    panel.addEventListener("click", (event) => {
      const action = event.target.closest("[data-preview-action]")?.dataset.previewAction || "details";
      if (action === "favorite") {
        setFavorite(show);
        event.target.closest("button").classList.toggle("is-on", isFavoriteShow(show));
        return;
      }
      closeCard();
      const target = getCardTarget(show);
      openShow(show.id, { seasonNumber: target.seasonNumber, episodeNumber: target.episodeNumber, playIntent: action === "play", showRef: show });
    });
    document.body.appendChild(panel);
    card = panel;
    requestAnimationFrame(() => panel.classList.add("is-open"));
    begin({ key: `card:${show.id}`, kind: "card", show, host: panel, mountIn: panel.querySelector(".card-preview-media"), soundHost: panel.querySelector(".card-preview-media") });
  }

  function findShowForCard(id) {
    const wanted = String(id || "");
    return state.shows.find((show) => String(show.id) === wanted) || state.av1Shows?.get?.(wanted) || null;
  }

  function wireCards() {
    const mouse = window.matchMedia("(hover: hover) and (pointer: fine)");
    document.addEventListener("pointerover", (event) => {
      if (event.pointerType !== "mouse" || !mouse.matches || window.innerWidth < 1025 || card) return;
      const anchor = event.target.closest?.(".show-card");
      clearTimeout(cardTimer);
      if (!anchor || anchor.closest("#continueGrid, #continueGridAdult") || !allowed()) return;
      cardTimer = setTimeout(() => openCard(anchor), CARD_DWELL_MS);
    }, { passive: true });
    document.addEventListener("pointerdown", (event) => { if (!card?.contains(event.target)) closeCard(); }, { passive: true });
    window.addEventListener("scroll", closeCard, { passive: true, capture: true });
    window.addEventListener("keydown", closeCard);
  }

  // ── Trailer shelf: anime that are still to come ─────────────────────────────
  let upcoming = null;
  let upcomingRetryAt = 0;

  async function loadUpcoming() {
    if (upcoming || Date.now() < upcomingRetryAt) return upcoming || [];
    upcomingRetryAt = Date.now() + 60000;
    const response = await fetch("/api/anilist/upcoming");
    const payload = response.ok ? await response.json() : null;
    if (payload?.media?.length) {
      upcoming = payload.media.map((item) => ({
        ...item,
        anilistId: item.id,
        title: item.title?.english || item.title?.romaji || "",
        englishTitle: item.title?.english || "",
        romajiTitle: item.title?.romaji || ""
      }));
    }
    return upcoming || [];
  }

  // Say no more than what is known: a day, a month, a season or only a year.
  function premiereLabel({ startDate = {}, season = "", seasonYear = 0 }) {
    const { year, month, day } = startDate;
    const spanish = state.appLanguage === "es";
    if (month) {
      return new Intl.DateTimeFormat(spanish ? "es" : "en", day
        ? { day: "numeric", month: "short", year: "numeric" }
        : { month: "long", year: "numeric" }).format(new Date(year, month - 1, day || 1));
    }
    const seasons = { WINTER: ["Winter", "Invierno"], SPRING: ["Spring", "Primavera"], SUMMER: ["Summer", "Verano"], FALL: ["Fall", "Otoño"] };
    const name = seasonYear === year && seasons[season]?.[spanish ? 1 : 0];
    return name ? `${name} ${year}` : String(year);
  }

  async function renderShelf() {
    const host = document.querySelector("#trailerRail");
    if (!host) return;
    if (adult()) { host.replaceChildren(); shelfKey = ""; return; }
    const shows = await loadUpcoming();
    if (adult()) return;
    const items = shows.filter((show) => playable(show.trailer)).slice(0, 16);
    const key = `${state.appLanguage}:${items.map((show) => getShowTitle(show)).join("|")}`;
    if (key === shelfKey) return;
    shelfKey = key;
    if (items.length < 4) { host.replaceChildren(); return; }
    const title = escapeHtml(t("comingSoon"));
    host.innerHTML = `
      <section class="content-band discover-band" aria-label="${title}">
        <div class="section-heading"><h2>${title}</h2><button class="shelf-more focusable" type="button" data-open-releases aria-label="${escapeHtml(t("seeAll"))}: ${title}">${escapeHtml(t("seeAll"))}</button></div>
        <div class="rail-shell">
          <button class="rail-arrow rail-arrow-left focusable" data-scroll-rail="trailerGrid" data-scroll-dir="-1" aria-label="${pageWord("Scroll trailers left")}">‹</button>
          <div class="trailer-grid" id="trailerGrid">${items.map((show) => {
            const name = escapeHtml(getShowTitle(show));
            const date = escapeHtml(premiereLabel(show));
            const label = splitCardTitle(getShowTitle(show), state.appLanguage);
            const detail = label.season || (show.genres?.length ? genreLabel(show.genres[0]) : "");
            return `
            <button class="trailer-card focusable" type="button" data-trailer="${escapeHtml(show.trailer.id)}" title="${name}" aria-label="${escapeHtml(t("trailer"))}: ${name}, ${date}">
              <span class="trailer-card-art"><img ${trailerPicture(show)} alt="" width="1280" height="720" loading="lazy" decoding="async" referrerpolicy="no-referrer"><span class="trailer-card-play" aria-hidden="true"></span></span>
              <span class="show-title">${escapeHtml(label.name)}</span>
              <span class="show-meta"><b>${date}</b>${detail ? ` · ${escapeHtml(detail)}` : ""}</span>
            </button>`;
          }).join("")}</div>
          <button class="rail-arrow rail-arrow-right focusable" data-scroll-rail="trailerGrid" data-scroll-dir="1" aria-label="${pageWord("Scroll trailers right")}">›</button>
        </div>
      </section>`;
    // A few videos have no WebP: fall back to the JPEG the server checked.
    host.querySelectorAll(".trailer-card-art img[srcset]").forEach((image) =>
      image.addEventListener("error", () => image.removeAttribute("srcset"), { once: true }));
    host.querySelector("[data-open-releases]").addEventListener("click", () => setRoute("releases"));
    host.querySelectorAll("[data-trailer]").forEach((button, index) => {
      button.addEventListener("click", () => {
        const show = items[index];
        const known = state.shows.find((entry) => String(entry.anilistId || "") === String(show.anilistId)) || null;
        openTrailerModal(show.trailer.id, "youtube", trailerWatchUrl(show.trailer), known, {
          title: getShowTitle(show),
          meta: [premiereLabel(show), ...(show.genres || []).slice(0, 3).map(genreLabel)].join(" · ")
        });
      });
    });
    wireRailButtons();
    refreshFocusables();
  }

  function genreLabel(genre) {
    const label = t(String(genre).toLowerCase());
    return label === String(genre).toLowerCase() ? genre : label;
  }

  function waitForViewer() {
    const signs = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"];
    const arrived = () => {
      if (someoneThere) return;
      someoneThere = true;
      signs.forEach((name) => window.removeEventListener(name, arrived, true));
      sync();
    };
    signs.forEach((name) => window.addEventListener(name, arrived, { passive: true, capture: true }));
    const later = () => setTimeout(arrived, NOBODY_YET_MS);
    if (document.readyState === "complete") later();
    else window.addEventListener("load", later, { once: true });
  }

  // The 1280px picture of a trailer weighs up to 400 KB and its card is a quarter of that
  // wide: let the browser take the 640px one unless the screen really needs the other.
  function trailerPicture(show) {
    const large = escapeHtml(show.trailerImage);
    if (!/\/maxresdefault\.jpg$/.test(show.trailerImage)) return `src="${large}"`;
    const webp = `https://i.ytimg.com/vi_webp/${encodeURIComponent(show.trailer.id)}`;
    return `src="${large}" srcset="${webp}/sddefault.webp 640w, ${webp}/maxresdefault.webp 1280w" sizes="(max-width: 760px) 68vw, 24vw"`;
  }

  function init() {
    wireCards();
    waitForViewer();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("resize", sync, { passive: true });
    if (typeof IntersectionObserver === "function") {
      new IntersectionObserver((entries) => {
        heroVisible = entries[entries.length - 1].intersectionRatio >= 0.45;
        sync();
      }, { threshold: [0, 0.45, 0.6] }).observe(carouselStage);
    }
    sync();
  }

  return {
    init, sync, finish, renderShelf, closeCard, block,
    isBlocked: (id) => blocked.has(String(id)),
    // The hero does not move on while its trailer is being fetched or played.
    holdsHero: () => active?.kind === "hero" && active.phase !== "waiting"
  };
})();
