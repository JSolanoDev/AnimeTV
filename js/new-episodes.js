// New episodes arrive by themselves. While the page is in view a small, cached list is
// asked for every few minutes; what is new in it walks into the Latest Episodes row, into
// the open anime's list and, for what the viewer follows, into a short notice.
//
// Nothing moves under the viewer: with the pointer on the row, or the row scrolled, the
// news waits behind a button. A row out of sight waits until it is seen. Nothing at all
// is asked for while a video plays.
//
// Loaded before client.js. Everything it reads from there is looked up when it runs.
const NewEpisodes = (() => {
  const CHECK_MS = 5 * 60 * 1000;
  const NEW_FOR_MS = 24 * 60 * 60 * 1000;
  const POSTER_WAIT_MS = 1500;
  const MOVE = { duration: 560, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" };

  const marks = new Map(); // provider slug -> { episode, at, seen }
  let timer = 0;
  let checkedAt = Date.now();
  let held = null; // the row as it is on screen, while news waits for it
  let notices = [];
  let pointerOnRow = false; // a mouse's; a finger leaves no pointer behind

  const say = (english, spanish) => (state.appLanguage === "es" ? spanish : english);
  const adult = () => typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const calm = () => document.body.classList.contains("reduce-motion")
    || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const grid = () => document.querySelector("#latestGrid");
  const slugOf = (show = {}) => String(show._av1Slug || animeAv1ProviderSlugForShow(show) || "").toLowerCase();
  const shownEpisode = (item) => animeAv1LatestEpisodeIdentity(item)?.displayEpisode || 0;

  /* ── Asking ── */

  function watchingVideo() {
    return document.body.matches(".player-cinema-open, .has-embedded-player");
  }

  function schedule() {
    window.clearTimeout(timer);
    timer = 0;
    if (document.visibilityState === "hidden" || location.protocol === "file:") return;
    const last = Math.max(Number(state.av1LatestAt || 0), checkedAt);
    timer = window.setTimeout(check, Math.max(1500, CHECK_MS - (Date.now() - last)));
  }

  async function check() {
    timer = 0;
    // The moment the video closes, closed() asks for what was missed.
    if (document.visibilityState === "hidden" || watchingVideo()) return;
    checkedAt = Date.now();
    try {
      if (!adult()) await loadAnimeAv1Latest(true);
    } finally {
      schedule();
    }
  }

  /* ── What is new ── */

  // A release is new when its episode went up, or when its title was not in the list and
  // stands above one that was: a title coming back at the foot of the list is an old one.
  function arrivalsIn(items = [], previous = []) {
    const before = new Map(previous.map((item) => [String(item.slug).toLowerCase(), Number(item.episode)]));
    let lastKnown = -1;
    items.forEach((item, index) => { if (before.get(String(item.slug).toLowerCase()) === Number(item.episode)) lastKnown = index; });
    return items.filter((item, index) => {
      const slug = String(item.slug).toLowerCase();
      const episode = shownEpisode(item);
      if (!episode || marks.get(slug)?.episode >= episode) return false;
      return before.has(slug) ? Number(item.episode) > before.get(slug) : index < lastKnown || lastKnown < 0;
    });
  }

  function newEpisodeOf(show) {
    const mark = marks.size ? marks.get(slugOf(show)) : null;
    return mark && Date.now() - mark.at < NEW_FOR_MS ? mark.episode : 0;
  }

  // For a card: lit until the anime is opened.
  function isNewOnCard(show) {
    const episode = newEpisodeOf(show);
    return episode > 0 && !marks.get(slugOf(show)).seen && cardEpisodeNumber(show) === episode;
  }

  function opened(show) {
    const mark = marks.size ? marks.get(slugOf(show)) : null;
    if (mark) mark.seen = true;
  }

  function findShow(item) {
    const slug = String(item.slug).toLowerCase();
    return buildAnimeAv1ReleaseCards(HOME_CARD_LIMIT, { applyUiFilters: false }).find((card) => slugOf(card) === slug) || null;
  }

  function follows(show) {
    if (isFavoriteShow(show)) return true;
    const ids = new Set([getAnimeTrackId(show), show.id].filter(Boolean).map(String));
    return Object.values(getWatchMap()).some((entry) => entry && !entry.dismissed
      && (ids.has(String(entry.animeId)) || ids.has(String(entry.showId))));
  }

  /* ── Receiving ── the list and the catalog already have the news; this shows it. */

  function receive(arrivals) {
    const at = Date.now();
    arrivals.forEach((item) => marks.set(String(item.slug).toLowerCase(), { episode: shownEpisode(item), at, seen: false }));
    _continueItems = null;
    invalidateScheduleData();
    const row = grid();
    if (row?.querySelector(".show-card:not(.skeleton-card)")) {
      held = { view: rowView(), count: (held?.count || 0) + arrivals.length, busy: false };
    }
    notices.push(...arrivals);
  }

  // Runs once the app has redrawn with the news.
  function show() {
    showInOpenAnime();
    showRow();
    showNotice();
  }

  function rowView() {
    return [state.search, state.filter, state.appLanguage, adult()].join("|");
  }

  // True while the row must stay as it is. Another search, language or catalog is the
  // viewer asking for a different row, and that never waits.
  function holdsRow() {
    if (!held) return false;
    if (held.view === rowView()) {
      queueMicrotask(showRow);
      return true;
    }
    held = null;
    syncButton(false);
    return false;
  }

  function rowInView(row) {
    const box = row.getBoundingClientRect();
    return box.height > 0 && box.top < window.innerHeight * 0.85 && box.bottom > box.height * 0.4;
  }

  function rowInUse(row) {
    return row.scrollLeft > 8 || (pointerOnRow && row.matches(":hover"))
      || Boolean(document.querySelector(".card-preview.is-open"));
  }

  async function showRow() {
    const row = grid();
    const turn = held;
    if (!turn || turn.busy || !row) return;
    if (state.route !== "home" || !overlay.hidden || document.visibilityState === "hidden" || !rowInView(row)) return;
    if (rowInUse(row)) {
      syncButton(true);
      return;
    }
    turn.busy = true;
    const list = latestRowList();
    await postersReady(list.filter(isNewOnCard));
    if (held !== turn) return;
    turn.busy = false;
    // The pointer may have come in while the covers were loading.
    if (rowInUse(row)) {
      syncButton(true);
      return;
    }
    held = null;
    syncButton(false);
    paintRow(row, list);
    announce(list.filter(isNewOnCard));
  }

  // A card that walks in with an empty picture is no arrival.
  function postersReady(shows) {
    const loads = shows.slice(0, 12).map((entry) => new Promise((done) => {
      const holder = document.createElement("template");
      holder.innerHTML = cardTemplate(entry, 0);
      const source = holder.content.querySelector("img.thumb-poster");
      if (!source) return done();
      const picture = new Image();
      picture.referrerPolicy = "no-referrer";
      picture.onload = picture.onerror = done;
      picture.sizes = source.sizes;
      picture.srcset = source.srcset;
      picture.src = source.getAttribute("src");
    }));
    return Promise.race([Promise.all(loads), new Promise((done) => window.setTimeout(done, POSTER_WAIT_MS))]);
  }

  function paintRow(row, list) {
    const before = new Map([...row.children].map((card) => [card, card.offsetLeft]));
    renderCards(row, list, { keep: true });
    wireOpenButtons();
    refreshFocusables();
    // A row that snaps follows the card it was resting on; the news is before it.
    row.scrollLeft = 0;
    if (row.animate) {
      const still = calm();
      const seen = row.clientWidth * 1.5;
      let step = 0;
      for (const card of row.children) {
        if (card.offsetLeft > seen) break;
        if (before.has(card)) {
          const from = before.get(card) - card.offsetLeft;
          if (from && !still) card.animate([{ transform: `translateX(${from}px)` }, { transform: "none" }], MOVE);
        } else if (still) {
          card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
        } else {
          const delay = 140 + Math.min(step++, 6) * 70;
          card.animate([{ opacity: 0, transform: "scale(0.92)" }, { opacity: 1, transform: "none" }], { ...MOVE, delay });
          if (card.querySelector(".episode-pill.is-new")) light(card.querySelector(".thumb-art"), delay + 260);
        }
      }
    }
    // On a TV the focused card keeps its focus, and must still be on screen.
    const focused = document.activeElement;
    if (row.contains(focused) && focused.offsetLeft + focused.offsetWidth > row.scrollLeft + row.clientWidth) {
      focused.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  // One pass of light over the picture, as a screen that has just been lit.
  function light(picture, delay = 0) {
    if (!picture || calm()) return;
    const beam = document.createElement("span");
    beam.className = "arrival-light";
    beam.setAttribute("aria-hidden", "true");
    beam.style.animationDelay = `${delay}ms`;
    beam.addEventListener("animationend", () => beam.remove());
    picture.append(beam);
  }

  function announce(shows) {
    if (!shows.length) return;
    let status = document.querySelector("#newEpisodesStatus");
    if (!status) {
      status = document.createElement("div");
      status.id = "newEpisodesStatus";
      status.className = "sr-only";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      document.body.append(status);
    }
    const first = `${getShowTitle(shows[0])}, ${say("episode", "episodio")} ${cardEpisodeNumber(shows[0])}`;
    window.setTimeout(() => {
      status.textContent = shows.length === 1 ? `${say("New episode", "Episodio nuevo")}: ${first}` : countWords(shows.length);
    }, 60);
  }

  const countWords = (count) => (count === 1 ? say("1 new episode", "1 episodio nuevo") : say(`${count} new episodes`, `${count} episodios nuevos`));

  // Stands by the title of the row while the row is in use.
  function syncButton(wanted) {
    const heading = document.querySelector("#latest .section-heading");
    let button = heading?.querySelector(".new-episodes-button");
    if (!wanted || !held) {
      if (button) {
        button.remove();
        refreshFocusables();
      }
      return;
    }
    if (!heading) return;
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "new-episodes-button focusable";
      button.addEventListener("click", bringRow);
      heading.append(button);
      refreshFocusables();
    }
    const words = countWords(held.count);
    if (button.textContent !== words) button.textContent = words;
  }

  function bringRow() {
    const row = grid();
    if (!row) return;
    if (document.activeElement?.classList.contains("new-episodes-button")) row.querySelector(".show-card")?.focus({ preventScroll: true });
    if (row.scrollLeft > 8) row.scrollTo({ left: 0, behavior: calm() ? "instant" : "smooth" });
    else showRow();
  }

  /* ── The open anime ── */

  function showInOpenAnime() {
    const open = state.activeShow;
    if (!open || overlay.hidden || watchingVideo()) return;
    const item = notices.find((entry) => String(entry.slug).toLowerCase() === slugOf(open));
    if (!item || episodeList?.querySelector(".side-source-picker")) return;
    // The page may hold an older copy of the title than the catalog does.
    applyAnimeAv1LatestEpisodeToShow(open, item, state.av1LatestAt || Date.now());
    opened(open);
    renderEpisodeList(open);
    const row = episodeList?.querySelector(".ep-new")?.closest(".ep-row");
    if (!row?.animate) return;
    const box = row.getBoundingClientRect();
    const list = row.closest("#epRows").getBoundingClientRect();
    const middle = (box.top + box.bottom) / 2;
    if (middle > Math.max(0, list.top) && middle < Math.min(window.innerHeight, list.bottom)) {
      notices = notices.filter((entry) => entry !== item);
      row.animate(calm() ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 0, transform: "translateY(0.9rem)" }, { opacity: 1, transform: "none" }], MOVE);
      light(row.querySelector(".ep-thumb"), 320);
    }
  }

  // For the line under the title of an episode.
  function isNewInList(open, season, seasons, number) {
    return Number(number) === newEpisodeOf(open) && season === seasons[seasons.length - 1];
  }

  /* ── The notice ── only for what the viewer follows, and only where the row is not seen. */

  function showNotice() {
    if (!notices.length || watchingVideo() || document.visibilityState === "hidden") return;
    const row = grid();
    const seesRow = state.route === "home" && overlay.hidden && row && rowInView(row);
    const waiting = notices;
    notices = [];
    if (seesRow) return;
    const open = !overlay.hidden && state.activeShow ? slugOf(state.activeShow) : "";
    const followed = waiting.map(findShow).filter((entry) => entry && (slugOf(entry) === open || follows(entry)));
    if (!followed.length) return;
    const play = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M7 4.500v15l12.500-7.500z"/></svg>';
    if (followed.length > 1) {
      showToast(say(`${followed.length} new episodes of your anime`, `${followed.length} episodios nuevos de tus animes`), 9000, {
        label: say("See", "Ver"),
        icon: "",
        quiet: true,
        run: goToRow
      });
      return;
    }
    const [show_] = followed;
    const target = getCardTarget(show_);
    showToast(getShowTitle(show_), 9000, {
      label: say("Watch", "Ver"),
      icon: play,
      quiet: true,
      kicker: `${say("New episode", "Episodio nuevo")} \u00b7 ${target.episodeNumber}`,
      picture: imageDeliveryUrl(getCardPosterCandidates(show_)[0] || "", 200, 80),
      run: () => openShow(show_.id, { ...target, revealLatestEpisode: true, playIntent: true })
    });
  }

  // Home, at the first of its screens where the whole row is in view.
  function goToRow() {
    if (!overlay.hidden) closeShow({ immediate: true });
    if (state.route !== "home") setRoute("home");
    window.setTimeout(() => {
      const row = grid();
      if (!row) return;
      const bottom = row.getBoundingClientRect().bottom + window.scrollY;
      const top = screenStops().find((stop) => bottom - stop <= window.innerHeight) ?? 0;
      if (Math.abs(top - window.scrollY) > 2) window.scrollTo({ top, behavior: calm() ? "instant" : "smooth" });
    }, 450);
  }

  /* ── When the viewer is ready ── */

  // A card's preview has closed; the pointer may still be on its card.
  function previewClosed() {
    if (held) window.setTimeout(showRow, 200);
  }

  // The page of an anime, or its video, has just closed.
  function closed() {
    schedule();
    showRow();
    showNotice();
  }

  function start() {
    const row = grid();
    row?.addEventListener("pointermove", (event) => { pointerOnRow = event.pointerType === "mouse"; }, { passive: true });
    row?.addEventListener("pointerleave", () => {
      pointerOnRow = false;
      window.setTimeout(showRow, 120);
    });
    let resting = 0;
    row?.addEventListener("scroll", () => {
      if (!held) return;
      window.clearTimeout(resting);
      resting = window.setTimeout(showRow, 140);
    }, { passive: true });
    if (row && typeof IntersectionObserver === "function") new IntersectionObserver(showRow, { threshold: [0.4, 0.8] }).observe(row);
    document.addEventListener("visibilitychange", () => {
      schedule();
      if (document.visibilityState !== "hidden") show();
    });
    window.addEventListener("pageshow", schedule);
    window.addEventListener("online", schedule);
    window.addEventListener("pagehide", () => { window.clearTimeout(timer); timer = 0; });
    schedule();
  }

  return { arrivalsIn, receive, show, holdsRow, isNewOnCard, isNewInList, opened, previewClosed, closed, start, check };
})();
