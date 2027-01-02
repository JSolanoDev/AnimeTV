// The television's own way around the app. The catalog, the sources and the pages are the
// ones the web has; what changes on a TV is how the remote moves and how the page follows.
//
// A viewer thinks in rows: left and right stay in the row, up and down change row, and a
// row that was left halfway is found again where it was. The row in use is always brought
// to the same height of the screen, so the eyes do not have to look for it.
//
// Loaded before client.js. Everything it reads from there is looked up when it runs.
const TV_ROWS = ".poster-grid, .trailer-grid, .release-grid, .page-shelf-row, .carousel-indicators, .hero-actions, .ep-row, .watch-actions, .settings-line, .library-letter-row, .release-filter-row, .releases-status-tabs, .schedule-list";
const TV_SKIP = ".rail-arrow, .carousel-stage, .carousel-dot, .sidebar-toggle, .search-box input, .watch-summary";
const TV_BAR = ".topbar";
// Beside a shelf's heading. Reached past the end of the shelf, so that going down the page
// is one press for each shelf and not two.
const TV_ASIDE = ".shelf-more, .clear-continue-btn";
// Home is a stack of these. The ones out of sight are not drawn at all (content-visibility),
// so asking where their cards are would make the TV draw them: only the one in use and the
// next are ever looked at.
const TV_SHELVES = ".hero, main > .content-band, .home-rails > *";
const tvPlaces = new WeakMap(); // row → what was last focused in it
let tvScrolledAt = 0;
let tvLeavingAt = -Infinity;
let tvKeyAt = -Infinity;
const tvSeen = new Map(); // screen → where the focus was last in it, in page coordinates

// Resolves once the remote has been still for a moment. Someone who never stops still gets
// the whole catalog, a little at a time.
async function tvQuiet() {
  const asked = performance.now();
  while (performance.now() - tvKeyAt < 500 && performance.now() - asked < 1500) await wait(120);
  await yieldToPage();
}

function onTv() {
  return document.documentElement.classList.contains("tv");
}

function tvItems() {
  const menu = document.querySelector(".tv-menu");
  if (menu) return [...menu.querySelectorAll("button")];
  return getFocusableItems().filter((element) => !element.matches(TV_SKIP));
}

function tvRowOf(element) {
  return element.closest(TV_ROWS);
}

// What can be reached from a box in one direction. `boxes` are { element, box } with the
// boxes read in one go, so that looking for the next place costs a single layout.
function tvNext(from, direction, boxes, width = window.innerWidth) {
  const r = from.box;
  const middle = (r.left + r.right) / 2;
  if (direction === "left" || direction === "right") {
    let best = null;
    let nearest = Infinity;
    for (const item of boxes) {
      const b = item.box;
      const shared = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
      if (shared < Math.min(r.height, b.height) * 0.4) continue;
      const along = direction === "right" ? b.left - r.right : r.left - b.right;
      if (along < -4) continue;
      const score = along + Math.abs((b.top + b.bottom) / 2 - (r.top + r.bottom) / 2) * 0.2;
      if (score < nearest) { nearest = score; best = item; }
    }
    return best;
  }
  // The closest row first, then whatever in it is closest sideways.
  const ahead = [];
  let edge = Infinity;
  for (const item of boxes) {
    const b = item.box;
    if (b.right <= 0 || b.left >= width) continue; // further along a row: not on screen
    const along = direction === "down" ? b.top - r.bottom : r.top - b.bottom;
    if (along < -4) continue;
    ahead.push({ item, along });
    if (along < edge) edge = along;
  }
  let best = null;
  let nearest = Infinity;
  for (const { item, along } of ahead) {
    if (along > edge + 28) continue;
    const b = item.box;
    const score = Math.max(0, b.left - middle, middle - b.right) + Math.abs((b.left + b.right) / 2 - middle) * 0.1;
    if (score < nearest) { nearest = score; best = item; }
  }
  return best;
}

// A page that draws itself again takes the focused card with it. Its place is still known.
function tvLostFocus(items) {
  const tvLast = tvSeen.get(tvScreen());
  if (!tvLast) return null;
  let best = null;
  let nearest = 90;
  for (const element of items) {
    const box = element.getBoundingClientRect();
    if (!box.width) continue;
    const away = Math.abs(box.left - tvLast.left) + Math.abs(box.top + window.scrollY - tvLast.top);
    if (away < nearest) { nearest = away; best = element; }
  }
  return best;
}

function tvScreen() {
  return `${state.route}:${overlay.hidden ? "" : state.activeShow?.id}`;
}

function nearShelves(element, direction) {
  const shelf = element.closest(TV_SHELVES);
  if (!shelf || state.route !== "home" || !overlay.hidden) return null;
  if (direction === "left" || direction === "right") return [shelf];
  const shelves = [...document.querySelectorAll(TV_SHELVES)].filter((other) => other.offsetHeight && other.querySelector(".focusable"));
  const at = shelves.indexOf(shelf);
  return direction === "down" ? shelves.slice(at, at + 2) : shelves.slice(Math.max(0, at - 1), at + 1);
}

// Coming to a row of tabs from above or below, the one in use is the one wanted.
function chosenTab(target, from) {
  const tabs = [...(target.parentElement?.children || [])];
  if (tabs.length < 2 || tabs.includes(from)) return null;
  const name = ["aria-pressed", "aria-selected"].find((attribute) => tabs.every((tab) => tab.hasAttribute(attribute)));
  const chosen = name ? tabs.filter((tab) => tab.getAttribute(name) === "true") : [];
  if (!name && tabs.every((tab) => tab.classList[0] === target.classList[0])) chosen.push(...tabs.filter((tab) => tab.classList.contains("is-selected")));
  return chosen.length === 1 && chosen[0].matches(".focusable:not([disabled])") ? chosen[0] : null;
}

function moveTvFocus(direction) {
  if (direction === "left" && closeTvMenu()) return;
  const items = tvItems();
  if (!items.length) return;
  const focused = document.activeElement;
  // Past the ends of Play and Details, the banner turns to another title.
  if (focused?.closest?.(".hero-actions") && (direction === "left" || direction === "right")
    && focused.id === (direction === "right" ? "carouselDetails" : "carouselOpen")) {
    moveCarousel(direction === "right" ? 1 : -1);
    return;
  }
  const active = items.includes(focused) ? focused : tvLostFocus(items) || focused;
  if (!items.includes(active)) {
    const back = typeof active?.closest === "function" && active.closest(".today-carousel");
    focusElement((back && items.find((element) => element.id === "carouselOpen")) || initialFocusTarget(items));
    return;
  }
  const sideways = direction === "left" || direction === "right";
  const inBar = (element) => Boolean(element.closest(TV_BAR));
  const fromBar = inBar(active);
  const near = fromBar ? null : nearShelves(active, direction);
  // The page of a title has two halves, and up and down stay in the one in use.
  const side = active.closest(".watch-side");
  const boxes = [];
  for (const element of items) {
    if (!sideways && !overlay.hidden && element.closest(".watch-side") !== side) continue;
    if (near && !near.some((shelf) => shelf.contains(element))) continue;
    if (element === active || inBar(element) !== (fromBar && sideways)) continue;
    if (!sideways && element.matches(TV_ASIDE)) continue;
    const box = element.getBoundingClientRect();
    if (box.width || box.height) boxes.push({ element, box });
  }
  const row = tvRowOf(active);
  if (row) tvPlaces.set(row, active);
  const next = tvNext({ box: active.getBoundingClientRect() }, direction, boxes);
  let target = next?.element;
  if (target && !sideways) {
    const other = tvRowOf(target);
    const last = other && other !== row && tvPlaces.get(other);
    if (last?.isConnected && items.includes(last)) target = last;
    else target = chosenTab(target, active) || target;
  }
  if (!target && side && direction === "left") {
    target = initialFocusTarget(items.filter((element) => !element.closest(".watch-side") && !inBar(element)));
  }
  if (!side && direction === "right" && !overlay.hidden && (!target || target.closest(".watch-side"))) {
    // To the episodes: where it was, the one in use, or the first that can be seen.
    const there = boxes.filter((item) => item.element.closest(".watch-side") && item.box.top > 0 && item.box.bottom < window.innerHeight).map((item) => item.element);
    const rows = there.filter((element) => element.closest(".ep-row"));
    target = rows.find((element) => tvPlaces.get(tvRowOf(element)) === element) || rows.find((element) => element.closest(".is-selected, .is-current, [aria-current]")) || rows[0] || there[0] || target;
  }
  if (!target && direction === "up" && !fromBar) {
    target = items.find((element) => inBar(element) && element.classList.contains("is-active")) || items.find(inBar);
  }
  const shelf = active.closest("section, .page-shelf, .home-rail, .home-rails > *");
  if (!target && direction === "right" && row && shelf) {
    target = items.find((element) => element.matches(TV_ASIDE) && shelf.contains(element));
  } else if (active.matches(TV_ASIDE) && shelf && direction !== "right" && direction !== "up") {
    const last = items.filter((element) => element !== active && shelf.contains(element) && tvRowOf(element));
    target = last.find((element) => tvPlaces.get(tvRowOf(element)) === element) || last[0] || target;
  }
  if (!target) return;
  focusElement(target);
}

function keepTvScreen() {
  const searching = document.body.classList.contains("tv-searching");
  if (!overlay.hidden || !document.activeElement?.isConnected) showTvName(null);
  if (searching && state.route !== "library") closeTvSearch();
  const clock = document.querySelector(".tv-clock");
  const now = new Date().toLocaleTimeString(state.appLanguage === "es" ? "es" : "en", { hour: "numeric", minute: "2-digit" });
  if (clock && clock.textContent !== now) clock.textContent = now;
}

// ── Holding OK ──
// What can be done with a title without opening it, in the panel the player also has.
let tvMenuOpener = null;

function openTvMenu(title, detail, choices, opener) {
  closeTvMenu();
  tvMenuOpener = opener;
  const menu = document.createElement("div");
  menu.className = "tv-menu";
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", title);
  menu.innerHTML = `<p>${escapeHtml(title)}</p><span>${escapeHtml(detail)}</span>${choices.map(([name]) => `<button type="button" class="focusable">${escapeHtml(name)}</button>`).join("")}`;
  menu.querySelectorAll("button").forEach((button, i) => button.addEventListener("click", () => {
    closeTvMenu();
    choices[i][1]();
  }));
  document.body.append(menu);
  focusElement(menu.querySelector("button"));
}

function closeTvMenu() {
  const menu = document.querySelector(".tv-menu");
  if (!menu) return false;
  menu.remove();
  if (tvMenuOpener?.isConnected) focusElement(tvMenuOpener);
  return true;
}

function openContinueMenu(card) {
  const { continueKey: key, showId } = card.dataset;
  const entry = getWatchMap()[key];
  const show = findShowForWatchEntry(entry || { showId });
  const row = [...card.closest(".poster-grid").querySelectorAll(".continue-open")];
  const at = row.indexOf(card);
  const choices = [[playerWords("Continue", "Continuar"), () => card.click()]];
  if (entry && Number(entry.lastPosition) > 8) choices.push([playerWords("Play from the start", "Ver desde el principio"), () => playContinueFromStart(showId, key)]);
  if (show) choices.push([playerWords("Episodes and details", "Episodios y ficha"), () => openShow(show.id)]);
  choices.push([playerWords("Remove from this row", "Quitar de esta fila"), () => {
    removeFromContinue(key);
    const left = document.querySelectorAll("#continueGrid .continue-open");
    const next = left[Math.min(at, left.length - 1)] || document.querySelector("#latestGrid .show-card");
    if (next) focusElement(next);
  }]);
  openTvMenu(card.querySelector(".continue-card-title")?.title || "", card.querySelector(".continue-card-sub > span")?.textContent || "", choices, card);
}

// OK on release, or the panel if it was held. Kept away from the button itself, which would
// act again with each repetition of the key.
function watchHeldOk() {
  let card = null;
  let timer = 0;
  const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") { clearTimeout(timer); card = null; return; }
    if (event.repeat && !card) { if (document.querySelector(".tv-menu")) stop(event); return; }
    const pressed = event.repeat ? card : document.activeElement?.closest?.(".continue-open");
    if (!pressed) return;
    stop(event);
    if (event.repeat) return;
    card = pressed;
    timer = setTimeout(() => { const held = card; card = null; if (held?.isConnected) openContinueMenu(held); }, 550);
  }, true);
  window.addEventListener("keyup", (event) => {
    if (event.key !== "Enter" || !card) return;
    clearTimeout(timer);
    const pressed = card;
    card = null;
    stop(event);
    pressed.click();
  }, true);
  // The menu key of the remotes that have one.
  window.addEventListener("keydown", (event) => {
    const pressed = event.key === "ContextMenu" && document.activeElement?.closest?.(".continue-open");
    if (pressed) { stop(event); openContinueMenu(pressed); }
  }, true);
  for (const section of document.querySelectorAll("#continueWatching, #continueWatchingAdult")) {
    const hint = document.createElement("span");
    hint.className = "tv-hint";
    hint.textContent = playerWords("Hold OK for more options", "Mant\u00e9n OK para m\u00e1s opciones");
    section.querySelector(".section-heading")?.append(hint);
  }
}

// A season or a hundred episodes was opened: what comes next is choosing one of them, so the
// remote is already on the first. Another season can take a moment to arrive.
function goToFirstEpisode(event) {
  if (!event.target.closest?.("[data-season-card], [data-chunk-index]")) return;
  const key = tvKeyAt;
  for (const delay of [0, 80, 200, 400, 800, 1500]) {
    setTimeout(() => {
      const first = document.querySelector("#epRows .ep-row");
      if (!first || overlay.hidden || state.playIntent || tvKeyAt !== key || document.activeElement === first) return;
      first.closest("#epRows").scrollTop = 0;
      focusElement(first);
    }, delay);
  }
}

// Put the focus back by itself when the page drew itself again under it.
function keepTvFocus() {
  keepTvScreen();
  if (document.hidden || (document.activeElement && document.activeElement !== document.body)) return;
  const back = tvLostFocus(tvItems());
  if (!back) return;
  back.focus({ preventScroll: true });
  setTvFocus(back);
}

// The logo stays until the first row has its pictures, so that nothing is seen arriving.
// client.js takes it away after four seconds whatever happens.
function watchFirstShelf() {
  const pictures = [...latestGrid.querySelectorAll(".show-card img")].slice(0, 7);
  if (pictures.length > 5 && pictures.every((picture) => picture.complete)) signalAppLoader("shelf");
  else if (!_appLoaderHidden) setTimeout(watchFirstShelf, 80);
}

// A TV app always has something selected, from the moment it opens.
function startTvFocus(attempt = 0) {
  if (!attempt) {
    prepareTv();
    watchFirstShelf();
    setInterval(keepTvFocus, 350);
  }
  const items = tvItems();
  const target = items.find((element) => element.id === "carouselOpen" && element.checkVisibility()) || (attempt > 8 && initialFocusTarget(items));
  if (document.activeElement && document.activeElement !== document.body) return;
  if (target) focusElement(target);
  else if (attempt < 20) setTimeout(() => startTvFocus(attempt + 1), 250);
}

// Measure, move the page and only then mark the element: in any other order the TV works
// out the styles of the page two or three times for one press of the remote.
function focusOnTv(element) {
  if (element.closest(".tv-menu")) { element.focus({ preventScroll: true }); setTvFocus(element); return; }
  const name = cutName(element);
  revealOnTv(element);
  showTvName(name);
  try { element.focus({ preventScroll: true }); } catch { element.focus(); }
  setTvFocus(element);
}

// A card has room for two lines. When its name needs more, the whole of it is read along
// the bottom of the screen, and the cards stay as they are.
function cutName(card) {
  if (!overlay.hidden) return null;
  const title = card.querySelector(".show-title, h3, .continue-card-title");
  if (!title || (title.scrollHeight <= title.clientHeight + 2 && title.scrollWidth <= title.clientWidth + 2)) return null;
  return { name: title.textContent.trim(), note: card.querySelector(".show-meta, time")?.textContent.trim().replace(/\s+/g, " ") || "" };
}

function showTvName(cut) {
  const bar = document.querySelector(".tv-name");
  if (!bar) return;
  bar.classList.toggle("is-shown", Boolean(cut));
  if (!cut) return;
  bar.firstElementChild.textContent = cut.name;
  bar.lastElementChild.textContent = cut.note;
}

// Bring what has the focus where the viewer is already looking. A key held down repeats
// faster than a glide can finish, so then the page simply keeps up.
function shelfOnTv(element) {
  return element.closest(".release-month-group, .rail-shell, .page-shelf")?.closest("section, .page-shelf, .home-rail") || null;
}

function revealOnTv(element) {
  const now = performance.now();
  const place = element.getBoundingClientRect();
  tvSeen.set(tvScreen(), { left: place.left, top: place.top + window.scrollY });
  if (tvSeen.size > 40) tvSeen.delete(tvSeen.keys().next().value);
  const behavior = now - tvScrolledAt < 180 || state.uiPreferences.motion === false ? "instant" : "smooth";
  tvScrolledAt = now;
  const heading = shelfOnTv(element)?.getBoundingClientRect();
  const rail = element.closest(".poster-grid, .trailer-grid, .page-shelf-row, .carousel-indicators, .library-letter-row, .episode-chunks, .detail-tabs, .settings-rail");
  if (rail && rail.scrollWidth > rail.clientWidth + 4) {
    const a = place;
    const b = rail.getBoundingClientRect();
    const left = rail.scrollLeft + a.left - b.left - Math.min(b.width * 0.28, a.width);
    rail.scrollTo({ left: Math.max(0, left), behavior });
  }
  if (element.closest(TV_BAR)) {
    window.scrollTo({ top: 0, behavior });
    return;
  }
  if (!overlay.hidden) {
    element.scrollIntoView({ block: "nearest", inline: "nearest", behavior });
    return;
  }
  if (element.closest(".hero")) {
    window.scrollTo({ top: 0, behavior });
    return;
  }
  // A shelf shows its heading too; in a grid, the row stands where a shelf would.
  const box = place;
  const top = heading && box.top - heading.top < window.innerHeight * 0.3 ? heading.top : box.top - 56;
  const target = Math.max(0, Math.round(window.scrollY + top - (heading && element.closest(".release-month-group") ? 74 : 84)));
  // The first controls of a page belong with its title.
  window.scrollTo({ top: box.bottom + window.scrollY < window.innerHeight - 40 ? 0 : target, behavior });
}

// Back closes the last thing that was opened and nothing else, and the focus goes to what
// opened it. The app sends Back to the document and not to the element with the focus, so
// a list cannot hear it by itself.
function closeTvLayer() {
  const list = CSS.supports("selector(:open)") && document.querySelector("select:open");
  if (list) {
    // The browser closes its list for a real key only. Out of the page and back, it is closed
    // with what was chosen before.
    const place = list.nextSibling;
    const parent = list.parentNode;
    list.remove();
    parent.insertBefore(list, place);
    focusElement(list);
    return true;
  }
  if (overlay.hidden) return false;
  const seasons = document.querySelector('#episodeList [data-season-toggle][aria-expanded="true"]');
  if (!seasons || !document.querySelector("#episodeList .season-card-grid")) return false;
  seasons.click();
  focusElement(document.querySelector("#episodeList [data-season-toggle]"));
  return true;
}

// The one way things arrive on a TV: the whole of it at once, without moving a card by
// itself, since each of them would be one more layer for the set to put together.
function arriveOnTv(element, from = { opacity: 0, transform: "translateY(10px)" }, duration = 200) {
  if (!element || !motionAllowed()) return;
  element.animate([from, { opacity: 1, transform: "none" }], { duration, easing: MOTION.arrive });
}

// The remote plays, pauses and winds a trailer, which has no buttons of its own here.
function steerTvTrailer(frame, player, event) {
  const ask = (func, ...args) => frame.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args }), "https://www.youtube-nocookie.com");
  if (/^(Enter| |MediaPlayPause|MediaPlay|MediaPause)$/.test(event.key)) {
    if (!event.repeat) ask(player.playerState === 2 ? "playVideo" : "pauseVideo");
  } else if (/^Arrow(Left|Right)$/.test(event.key)) {
    const to = Math.max(0, Number(player.currentTime || 0) + (event.key === "ArrowRight" ? 10 : -10));
    player.currentTime = to;
    ask("seekTo", to, true);
  } else if (!/^Arrow(Up|Down)$/.test(event.key)) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

// Back, before leaving a page: from far down, to its start. Says whether it did anything.
function tvBack() {
  if (closeTvMenu()) return true;
  if (!overlay.hidden) return false;
  if (document.body.classList.contains("tv-searching")) {
    // From the results to the letters, and from there out.
    const keys = document.querySelector(".tv-keys");
    if (!keys.contains(document.activeElement)) { focusElement(keys.querySelector("[data-tv-key]")); return true; }
    setRoute("home");
    return true;
  }
  const items = tvItems();
  const link = items.find((element) => element.closest(".topbar") && element.classList.contains("is-active"));
  if (!link || (window.scrollY < 40 && document.activeElement?.closest?.(TV_BAR))) {
    if (state.route === "home") {
      // One press too many should not close the app.
      if (performance.now() - tvLeavingAt < 3000) return false;
      tvLeavingAt = performance.now();
      showToast(playerWords("Press Back again to exit", "Pulsa Atrás otra vez para salir"), 3000);
      return true;
    }
    setRoute("home");
    return true;
  }
  focusElement(link);
  return true;
}

// Fields open the keyboard as soon as they are entered, and keep the arrows to themselves.
// On a TV they wait for OK, so that the remote can pass over them.
function lockTvField(field) {
  if (!field?.matches?.("input:not([type=checkbox], [type=radio], [type=range]), textarea") || field.dataset.tvLocked) return;
  field.dataset.tvLocked = "1";
  field.setAttribute("readonly", "readonly");
  field.addEventListener("blur", () => field.setAttribute("readonly", "readonly"));
}

// What a television has and a page has not: a search made for a remote, the time, and the
// play key of the remote.
function prepareTv() {
  const bar = document.querySelector(".topbar .main-nav");
  const library = document.querySelector("#library");
  if (!bar || !library || document.querySelector(".tv-keys")) return;
  const search = document.createElement("button");
  search.type = "button";
  search.className = "nav-link focusable tv-search";
  search.setAttribute("aria-label", playerWords("Search", "Buscar"));
  search.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>';
  search.addEventListener("click", openTvSearch);
  bar.prepend(search);
  // Browse is the same page without the letters.
  bar.querySelector('[data-route="library"]')?.addEventListener("click", closeTvSearch);
  const clock = document.createElement("span");
  clock.className = "tv-clock";
  bar.append(clock);

  const name = document.createElement("p");
  name.className = "tv-name";
  name.setAttribute("aria-hidden", "true"); // the card itself already says it
  name.innerHTML = "<strong></strong><span></span>";
  document.body.append(name);

  const keys = document.createElement("div");
  keys.className = "tv-keys";
  const letters = [..."abcdefghijklmnopqrstuvwxyz1234567890"];
  const wide = [["space", playerWords("Space", "Espacio")], ["delete", playerWords("Delete", "Borrar")], ["clear", playerWords("Clear", "Limpiar")], ["system", playerWords("Voice or keyboard", "Voz o teclado")]];
  keys.innerHTML = `<p class="tv-query" aria-live="polite"></p><div class="tv-letters">${letters.map((key) => `<button type="button" class="focusable" data-tv-key="${key}">${key}</button>`).join("")}${wide.map(([key, label]) => `<button type="button" class="focusable is-wide" data-tv-key="${key}">${escapeHtml(label)}</button>`).join("")}</div>`;
  keys.addEventListener("click", (event) => {
    const key = event.target.closest("[data-tv-key]")?.dataset.tvKey;
    if (key) pressTvKey(key);
  });
  searchInputLibrary.addEventListener("input", showTvQuery);
  library.append(keys);

  // OK is felt at once, also when what it opens takes a moment.
  const release = () => document.querySelector(".is-pressed")?.classList.remove("is-pressed");
  window.addEventListener("keydown", (event) => {
    tvKeyAt = performance.now();
    if (event.key === "Enter" && !event.repeat) { release(); document.activeElement?.closest?.(".focusable")?.classList.add("is-pressed"); }
  }, true);
  window.addEventListener("keyup", release, true);
  window.addEventListener("blur", release);

  watchHeldOk();
  document.addEventListener("click", goToFirstEpisode);

  window.addEventListener("keydown", (event) => {
    if (!/^MediaPlay(Pause)?$/.test(event.key) || document.querySelector(".vidstream-player")) return;
    const play = overlay.hidden ? document.activeElement?.closest?.(".hero, .show-card") && document.activeElement : document.querySelector("#fakePlay");
    if (!play) return;
    event.preventDefault();
    (play.closest(".hero") ? document.querySelector("#carouselOpen") : play).click();
  });
}

function openTvSearch() {
  if (state.route !== "library") setRoute("library");
  document.body.classList.add("tv-searching");
  window.scrollTo(0, 0);
  showTvQuery();
  focusElement(document.querySelector(".tv-keys [data-tv-key]"));
}

function closeTvSearch() {
  if (!document.body.classList.contains("tv-searching")) return;
  document.body.classList.remove("tv-searching");
  if (searchInputLibrary.value) typeOnTv("");
}

function showTvQuery() {
  const place = document.querySelector(".tv-query");
  if (!place) return;
  place.textContent = searchInputLibrary.value || playerWords("Search anime", "Buscar anime");
  place.classList.toggle("is-empty", !searchInputLibrary.value);
}

// The letters show at once; the list, which takes longer to draw, when the viewer pauses.
function typeOnTv(text) {
  searchInputLibrary.value = text;
  showTvQuery();
  clearTimeout(typeOnTv.timer);
  typeOnTv.timer = setTimeout(() => searchInputLibrary.dispatchEvent(new Event("input", { bubbles: true })), 320);
}

function pressTvKey(key) {
  const text = searchInputLibrary.value;
  if (key === "system") {
    searchInputLibrary.removeAttribute("readonly");
    searchInputLibrary.focus();
  } else if (key === "delete") typeOnTv(text.slice(0, -1));
  else if (key === "clear") typeOnTv("");
  else if (key === "space") typeOnTv(text && !text.endsWith(" ") ? `${text} ` : text);
  else typeOnTv(text + key);
}
