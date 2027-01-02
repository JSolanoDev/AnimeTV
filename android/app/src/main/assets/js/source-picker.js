// Choosing a server for an episode.
// Part of client.js: same global scope, loaded before it, and only declarations.

function getCleanHostName(label, providerName) {
  if (!label) return "Server";
  let clean = label;
  if (providerName && clean.toLowerCase().startsWith(providerName.toLowerCase())) {
    clean = clean.substring(providerName.length).replace(/^[\s\-#:]+/, "");
  }
  return clean || "Server";
}

function detectResolution(source) {
  const text = ((source.label || "") + " " + (source.videoUrl || "") + " " + (source.externalUrl || "")).toLowerCase();
  if (text.includes("4k") || text.includes("2160p")) return "4K";
  if (text.includes("1080")) return "1080p";
  if (text.includes("720")) return "720p";
  if (text.includes("480")) return "480p";
  if (source.type === "direct") return "1080p";
  return "Auto";
}

function sourceFilterKey(value) {
  return String(value || "unknown")
    .trim()
    .toLowerCase()
    .replace(/&amp;/g, "&")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "unknown";
}

function scheduleHomeRailExpansion() {
  if (state.homeCardLimit >= HOME_CARD_LIMIT) return;
  if (state.homeRailExpansionScheduled) return;
  state.homeRailExpansionScheduled = true;
  const expand = () => {
    if (state.homeCardLimit >= HOME_CARD_LIMIT) return;
    state.homeRailExpansionScheduled = false;
    state.homeCardLimit = HOME_CARD_LIMIT;
    if (state.route === "home") {
      render();
      warmVisibleShowMetadata(buildLatestEpisodesList(HOME_INITIAL_CARD_LIMIT), HOME_INITIAL_CARD_LIMIT);
    }
  };
  // On a TV the rest of the row comes when the remote rests, not in the press that gets there.
  const expandWhenFree = () => (typeof onTv === "function" && onTv() ? tvQuiet().then(expand) : expand());
  const rail = latestGrid;
  if (!rail) {
    state.homeRailExpansionScheduled = false;
    return;
  }
  const expandNearRail = () => {
    if (state.homeCardLimit >= HOME_CARD_LIMIT) return;
    const rect = rail.getBoundingClientRect();
    if (rect.top > window.innerHeight + 260) return;
    window.removeEventListener("scroll", expandNearRail);
    // Not inside the first scroll, which would stutter: when the page has a free moment.
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(expandWhenFree, { timeout: 1200 });
    else window.setTimeout(expand, 200);
  };
  window.addEventListener("scroll", expandNearRail, { passive: true });
  rail.addEventListener("pointerenter", expand, { once: true, passive: true });
  rail.addEventListener("focusin", expandWhenFree, { once: true });
  rail.addEventListener("scroll", expandWhenFree, { once: true, passive: true });
}

function setupDeferredHomeAddons() {
  if (!addonSections || state.externalSourcesRequested) return;
  const request = () => {
    if (state.externalSourcesRequested) return;
    scheduleExternalSourcesLoad({ force: true });
  };
  if (!("IntersectionObserver" in window)) {
    window.setTimeout(request, 12000);
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    request();
  }, { rootMargin: "120px 0px" });
  observer.observe(addonSections);
}

function sourceFilterOption(value, label) {
  const selected = state.sourcePickerFilter === value ? " selected" : "";
  return `<option value="${escapeHtml(value)}"${selected}>${escapeHtml(label)}</option>`;
}

function sourceRowMatchesFilter(row, filterValue) {
  const value = String(filterValue || "all");
  if (value === "all") return true;
  if (value.startsWith("preferred:")) {
    return Boolean(row.getAttribute("data-player-source"))
      && row.getAttribute("data-source-preferred-key") === value;
  }
  if (value.startsWith("provider:")) {
    return row.getAttribute("data-source-provider-key") === value.slice("provider:".length);
  }
  if (value.startsWith("type:")) {
    const typeKey = value.slice("type:".length);
    return Boolean(row.getAttribute("data-player-source"))
      && row.getAttribute("data-source-type-key") === typeKey;
  }
  return true;
}

function applySourcePickerFilter(root, rawValue = "preferred:best-servers", select = null) {
  if (!root) return;
  let value = String(rawValue || "all");
  const pickerSelect = select || root.querySelector(".source-filter-select");
  if (pickerSelect && !Array.from(pickerSelect.options).some((option) => option.value === value)) {
    value = "all";
  }
  state.sourcePickerFilter = value;
  if (pickerSelect) pickerSelect.value = value;

  let visibleCount = 0;
  root.querySelectorAll(".source-picker-option").forEach((row) => {
    const matches = sourceRowMatchesFilter(row, value);
    row.classList.toggle("is-source-filter-hidden", !matches);
    row.classList.toggle("focusable", matches && row.classList.contains("source-picker-option-found"));
    if (!matches) row.classList.remove("is-tv-focused");
    else visibleCount += 1;
  });

  const active = document.activeElement;
  if (active?.classList?.contains("source-picker-option") && active.classList.contains("is-source-filter-hidden")) {
    const firstVisible = root.querySelector(".source-picker-option-found.focusable:not(.is-source-filter-hidden)");
    if (firstVisible) firstVisible.focus({ preventScroll: true });
    else pickerSelect?.focus({ preventScroll: true });
  }

  const empty = root.querySelector(".source-picker-empty");
  if (empty) empty.hidden = visibleCount > 0;
  refreshFocusables();
}

// Renders the source picker inline inside the #episodeList side-panel so the
// user sees sources right where the episode list was, without entering cinema mode.
// The video-frame backdrop is untouched (shows artwork). Clicking a source plays
// just like before. The back-arrow restores the episode list.
function renderSourcePickerInSidePanel() {
  if (!episodeList) return;
  const episode = state.activeEpisode?.episode || {};
  const allSources = pickableServers(episode);
  const serverChecks = episode.serverChecks || {};
  const isPending = Boolean(episode.sourceOptionsPending);
  const show = state.activeShow;
  const episodeNumber = getCanonicalEpisodeNumber(episode, 1);
  const { seasonNumber } = selectedSeasonIdentity(show || {}, state.activeEpisode);
  const epMeta = episodeMetadataForNumber(show || {}, episodeNumber, seasonNumber);
  const episodeTitle = epMeta?.title
    ? cleanEpisodeTitle(epMeta.title, episodeNumber)
    : episodeEntryTitle(episode, Math.max(0, episodeNumber - 1));
  const epLabel = state.activeEpisode
    ? `S${state.activeEpisode.season?.season || state.activeEpisode.seasonIndex + 1}E${episodeNumber} ${episodeTitle}`
    : "";

  const claimedIds = new Set();

  const pickerServerDefinitions = getSourcePickerServerDefinitions(show, episode, allSources);

  const readyAt = episode.serverReadyAt || {};
  const orderedServers = pickerServerDefinitions
    .map((def, knownIndex) => {
      const matching = allSources.filter(def.match);
      const hasSources = matching.length > 0;
      const status = serverChecks[def.key];
      const stateRank = hasSources ? 0 : (isPending && status === undefined ? 1 : 2);
      const bestPref = hasSources ? Math.min(...matching.map(sourcePreferenceScore)) : 99;
      return { def, knownIndex, stateRank, bestPref, ready: readyAt[def.key] || Infinity };
    })
    .sort((a, b) =>
      a.stateRank - b.stateRank || a.bestPref - b.bestPref || a.ready - b.ready || a.knownIndex - b.knownIndex
    )
    .map(o => o.def);

  // A server in the same words and shape as a season or an episode: its name, what is
  // known about it, and whether it is the one playing. Nothing is claimed that was not read.
  const plainRows = !(typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show));
  const serverName = (label) => String(label || "").replace(/\s+Backup$/i, "");
  const buildServerRow = (source, providerName) => {
    const host = getCleanHostName(source.label || "", serverName(providerName)).replace(/\s*\b\d{3,4}p\b/i, "").trim() || "Server";
    const failed = episode._failedSourceIds?.has(source.id);
    const current = !failed && episode.selectedSourceId === source.id;
    const quality = /(2160|1440|1080|720|480)p?\b/.exec(`${source.label || ""} ${source.quality || ""}`)?.[1];
    const facts = failed ? [playerWords("Did not respond", "No respondió")] : [
      host !== "Server" && normalizeTitle(host) !== normalizeTitle(providerName) ? host : "",
      quality ? `${quality}p` : "",
      source.type === "direct" ? playerWords("Direct video", "Vídeo directo") : playerWords("Web player", "Reproductor web"),
      source.adWalled ? playerWords("May have ads", "Puede tener anuncios") : ""
    ].filter(Boolean);
    return `
      <button class="source-picker-option source-picker-option-found server-row focusable ${current ? "is-selected" : ""}"
        data-player-source="${escapeHtml(source.id)}"
        data-source-provider="${escapeHtml(providerName)}"
        data-source-provider-key="${escapeHtml(sourceFilterKey(providerName))}"
        data-source-type="${escapeHtml(source.type || "")}"
        data-source-type-key="${escapeHtml(sourceFilterKey(source.type || ""))}"
        data-source-preferred-key="${escapeHtml(sourcePreferredFilterValue(source))}"
        ${current ? 'aria-current="true"' : ""} type="button">
        <svg class="server-row-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>
        <span class="server-row-words"><strong>${escapeHtml(serverName(providerName))}</strong><small>${facts.map(escapeHtml).join(" · ")}</small></span>
        ${current ? '<svg class="season-card-now" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' : ""}
      </button>`;
  };
  const silentServers = [];

  const buildOptionRow = (source, providerName) => {
    if (plainRows) return buildServerRow(source, providerName);
    const cleanHost = getCleanHostName(source.label || providerName || "Server", providerName);
    const streamTitle = `${getShowTitle(show)} S${state.activeEpisode?.season?.season || 1}E${episodeNumber} ${cleanHost}`;
    const res = detectResolution(source);
    const peers = source.type === "direct" ? "999+" : "450";
    const sizeStr = source.type === "direct" ? "HLS Stream" : "Web Embed";
    const adsStr = episode._failedSourceIds?.has(source.id) ? "Did not respond"
      : source.verifiedPlayable ? "Verified ad-free" : source.adWalled ? "May have ads" : "Ad-free";
    return `
      <button class="source-picker-option source-picker-option-found focusable"
        data-player-source="${escapeHtml(source.id)}"
        data-source-provider="${escapeHtml(providerName)}"
        data-source-provider-key="${escapeHtml(sourceFilterKey(providerName))}"
        data-source-type="${escapeHtml(source.type || "")}"
        data-source-type-key="${escapeHtml(sourceFilterKey(source.type || ""))}"
        data-source-preferred-key="${escapeHtml(sourcePreferredFilterValue(source))}"
        type="button">
        <div class="source-picker-left">
          <span class="source-provider-title">${escapeHtml(providerName)}</span>
          <span class="source-type-subtitle">${source.type === "direct" ? "Direct" : "Embed"}</span>
        </div>
        <div class="source-picker-right">
          <div class="source-filename">${escapeHtml(streamTitle)}</div>
          <div class="source-meta">
            <span class="source-meta-item"><span class="meta-icon">📺</span> ${res}</span>
            <span class="source-meta-item"><span class="meta-icon">👤</span> ${peers}</span>
            <span class="source-meta-item"><span class="meta-icon">💾</span> ${sizeStr}</span>
            <span class="source-meta-item"><span class="meta-icon">⚙️</span> ${adsStr}</span>
          </div>
        </div>
      </button>
    `;
  };

  const serverCards = orderedServers.map((def) => {
    const matchingSources = allSources.filter(def.match);
    matchingSources.forEach((s) => claimedIds.add(s.id));
    const status = serverChecks[def.key];
    if (matchingSources.length > 0) {
      return matchingSources.map((source) => buildOptionRow(source, def.label)).join("");
    }
    if (plainRows && !(isPending && status === undefined)) {
      silentServers.push(serverName(def.label));
      return "";
    }
    if (plainRows) {
      return `
        <div class="source-picker-option source-picker-option-checking server-row" data-source-provider="${escapeHtml(def.label)}" data-source-provider-key="${escapeHtml(sourceFilterKey(def.label))}" data-source-type="" data-source-type-key="">
          <span class="source-picker-spinner" aria-hidden="true"></span>
          <span class="server-row-words"><strong>${escapeHtml(serverName(def.label))}</strong><small>${playerWords("Checking…", "Comprobando…")}</small></span>
        </div>`;
    }
    if (isPending && status === undefined) {
      return `
        <div class="source-picker-option source-picker-option-checking" data-source-provider="${escapeHtml(def.label)}" data-source-provider-key="${escapeHtml(sourceFilterKey(def.label))}" data-source-type="" data-source-type-key="">
          <div class="source-picker-left">
            <span class="source-provider-title">${escapeHtml(def.label)}</span>
            <span class="source-type-subtitle">${pageWord("Checking…")}</span>
          </div>
          <div class="source-picker-right">
            <div class="source-filename">${escapeHtml(def.desc)}</div>
            <div class="source-meta">
              <span class="source-meta-item"><span class="source-picker-spinner"></span> Please wait...</span>
            </div>
          </div>
        </div>
      `;
    }
    return `
      <div class="source-picker-option source-picker-option-unavail" data-source-provider="${escapeHtml(def.label)}" data-source-provider-key="${escapeHtml(sourceFilterKey(def.label))}" data-source-type="" data-source-type-key="">
        <div class="source-picker-left">
          <span class="source-provider-title">${escapeHtml(def.label)}</span>
          <span class="source-type-subtitle">N/A</span>
        </div>
        <div class="source-picker-right">
          <div class="source-filename">${escapeHtml(def.desc)}</div>
          <div class="source-meta">
            <span class="source-meta-item"><span class="meta-icon">—</span> Not available</span>
          </div>
        </div>
      </div>
    `;
  }).join("");

  const extraCards = allSources
    .filter((s) => !claimedIds.has(s.id))
    .map((source) => buildOptionRow(source, source.label || "Addons"))
    .join("");

  // Build the "filter sources" dropdown (by server or by stream type). The
  // option rows already carry data-source-provider / data-source-type, so the
  // change handler below just shows/hides them.
  const uniqueProviders = new Set();
  const uniqueTypes = new Set();
  allSources.forEach((s) => {
    const def = pickerServerDefinitions.find((d) => d.match(s));
    uniqueProviders.add(def ? def.label : (s.label || "Addons"));
    if (s.type) uniqueTypes.add(s.type);
  });
  pickerServerDefinitions.forEach((def) => {
    if (isPending && serverChecks[def.key] === undefined) uniqueProviders.add(def.label);
  });
  let filterSelectHtml = "";
  const primaryFilterOptions = episode._playbackFallbackPromptActive
    ? []
    : getPrimarySourceFilterOptions(show);
  if ((allSources.length > 0 || isPending) && (uniqueProviders.size > 1 || uniqueTypes.size > 1 || primaryFilterOptions.length > 0)) {
    let optionsHtml = sourceFilterOption("all", plainRows ? playerWords("All servers", "Todos") : "All sources");
    optionsHtml += primaryFilterOptions
      .map((option) => sourceFilterOption(option.value, option.label))
      .join("");
    if (uniqueProviders.size > 1) {
      optionsHtml += Array.from(uniqueProviders).sort()
        .map((p) => sourceFilterOption(`provider:${sourceFilterKey(p)}`, p)).join("");
    }
    if (uniqueTypes.size > 1) {
      optionsHtml += Array.from(uniqueTypes).sort().map((t) => {
        const label = t === "direct" ? playerWords("Direct video", "Vídeo directo") : t === "resolver" ? "Resolver" : playerWords("Web player", "Reproductor web");
        return sourceFilterOption(`type:${sourceFilterKey(t)}`, label);
      }).join("");
    }
    filterSelectHtml = `<select class="source-filter-select side-source-filter focusable language-select" aria-label="${playerWords("Filter servers", "Filtrar servidores")}">${optionsHtml}</select>`;
  }

  // ── External adult episode gallery (rendered into #adultGalleryPanel) ──────
  const galleryPanel = document.getElementById("adultGalleryPanel");
  const isAdultShow = typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show);
  const screenshots = Array.isArray(episode.screenshots) ? episode.screenshots.filter(Boolean).slice(0, 6) : [];
  const hasGallery = isAdultShow && screenshots.length > 0;
  const galleryKey = hasGallery
    ? `${show?.id || "adult"}:${state.activeEpisode?.seasonIndex || 0}:${episodeNumber}`
    : "";
  if (hasGallery && state.adultGalleryKey !== galleryKey) {
    state.adultGalleryKey = galleryKey;
    state.adultGalleryHidden = false;
  }
  if (!hasGallery) {
    state.adultGalleryKey = "";
    state.adultGalleryHidden = false;
  }
  const positionAdultGallery = () => {
    if (!galleryPanel || galleryPanel.hidden) return;
    const side = document.querySelector(".watch-side");
    if (!side || !galleryPanel.offsetParent) return;
    const sR = side.getBoundingClientRect();
    const pR = galleryPanel.offsetParent.getBoundingClientRect();
    const sideLeft = sR.left - pR.left;
    const w = Math.min(Math.max(sideLeft * 0.44, 360), 680);
    galleryPanel.style.width = w + "px";
    galleryPanel.style.left = (sideLeft - w) + "px";
    // Correction pass: position:absolute `left` is relative to the panel's
    // padding box, which differs from getBoundingClientRect by the panel's
    // border/padding. Measure the real overlap and nudge so the gallery's right
    // edge sits flush against the source picker — never covering the back button.
    const gap = side.getBoundingClientRect().left - galleryPanel.getBoundingClientRect().right;
    galleryPanel.style.left = (sideLeft - w + gap) + "px";
  };

  if (galleryPanel) {
    if (hasGallery) {
      galleryPanel.innerHTML = `
        <div class="agp-header">
          <span class="agp-label">${escapeHtml(getShowTitle(show))}</span>
          <span class="agp-count">Episode ${episodeNumber}</span>
        </div>
        <div class="agp-grid" role="list" aria-label="Episode preview images">
          ${screenshots.map((src, i) => `
            <button class="agp-thumb focusable" type="button"
              data-gallery-index="${i}"
              aria-label="Preview image ${i + 1} of ${screenshots.length}">
              <img referrerpolicy="no-referrer" src="${escapeHtml(src)}" alt="" loading="eager" decoding="async">
              <span class="agp-thumb-num">${i + 1}</span>
            </button>
          `).join("")}
        </div>
      `;
      galleryPanel.hidden = Boolean(state.adultGalleryHidden);
      requestAnimationFrame(positionAdultGallery);
    } else {
      hideAdultGalleryPanel();
    }
  }
  const galleryToggleHtml = hasGallery
    ? `<button class="side-source-gallery-toggle focusable ${state.adultGalleryHidden ? "" : "is-on"}" type="button" data-toggle-adult-gallery aria-pressed="${state.adultGalleryHidden ? "false" : "true"}">${state.adultGalleryHidden ? "Show preview" : "Hide preview"}</button>`
    : "";

  episodeList.hidden = false;
  episodeList.innerHTML = `
    <div class="side-source-picker ${isAdultShow ? "is-adult-source-picker" : "is-server-list"}">
      <div class="side-source-picker-topbar">
        <button class="side-source-picker-back focusable" type="button" aria-label="${playerWords("Back to episodes", "Volver a los episodios")}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6"></polyline>
          </svg>
        </button>
        ${isAdultShow ? `<strong class="side-source-picker-title">${escapeHtml(epLabel || currentEpisodeLabel())}</strong>`
          : `<span class="server-list-title"><strong class="side-source-picker-title">${playerWords("Servers", "Servidores")}</strong><small>E${episodeNumber}${episodeTitle ? ` · ${escapeHtml(episodeTitle)}` : ""}</small></span>`}
        ${galleryToggleHtml}
        ${filterSelectHtml}
      </div>
      <div class="side-source-picker-body">
      <div class="source-picker-options side-source-picker-list">
        ${serverCards}
        ${extraCards}
        ${!plainRows || allSources.length || isPending
          ? `<div class="source-picker-empty" hidden>${playerWords("No servers match this filter.", "Ningún servidor coincide con este filtro.")}</div>`
          : `<p class="server-list-empty">${playerWords("No server has this episode right now.", "Ahora mismo ningún servidor tiene este episodio.")}</p>`}
        ${silentServers.length ? `<p class="server-list-silent">${playerWords("Not available", "No disponibles")}: ${silentServers.map(escapeHtml).join(", ")}</p>` : ""}
      </div>
    </div>
  </div>
  `;

  // Back = return the side panel to the episode list and hide gallery.
  episodeList.querySelector(".side-source-picker-back")?.addEventListener("click", () => {
    hideAdultGalleryPanel();
    if (state.activeShow) renderEpisodeList(state.activeShow);
    else showEpisodeListTab();
    refreshFocusables();
  });
  episodeList.querySelector("[data-toggle-adult-gallery]")?.addEventListener("click", () => {
    if (!hasGallery || !galleryPanel) return;
    state.adultGalleryHidden = !state.adultGalleryHidden;
    galleryPanel.hidden = state.adultGalleryHidden;
    const toggle = episodeList.querySelector("[data-toggle-adult-gallery]");
    if (toggle) {
      toggle.textContent = state.adultGalleryHidden ? "Show preview" : "Hide preview";
      toggle.classList.toggle("is-on", !state.adultGalleryHidden);
      toggle.setAttribute("aria-pressed", state.adultGalleryHidden ? "false" : "true");
    }
    if (!state.adultGalleryHidden) requestAnimationFrame(positionAdultGallery);
    refreshFocusables();
  });

  // Filter sources by server or stream type — show/hide the option rows.
  const sideFilter = episodeList.querySelector(".side-source-filter");
  if (sideFilter) {
    applySourcePickerFilter(episodeList, state.sourcePickerFilter, sideFilter);
    // A filter that hides every server there is leaves nothing to press.
    if (!isAdultShow && allSources.length
        && !episodeList.querySelector(".source-picker-option-found:not(.is-source-filter-hidden)")) {
      applySourcePickerFilter(episodeList, "all", sideFilter);
    }
    sideFilter.addEventListener("change", (e) => applySourcePickerFilter(episodeList, e.target.value, sideFilter));
    sideFilter.addEventListener("input", (e) => applySourcePickerFilter(episodeList, e.target.value, sideFilter));
  }

  // Wire source selection
  wireSourceButtonWarmups(episodeList, state.activeEpisode?.episode);
  // Fire and forget: the label arrives a moment after the list, and its absence
  // never blocks choosing a server.
  annotateSourcePickerCodecs(episodeList);
  episodeList.querySelectorAll("[data-player-source]").forEach((button) => {
    button.addEventListener("click", () => {
      const selectedEpisode = state.activeEpisode?.episode;
      if (!selectedEpisode) return;
      if (playViewerServer(button.dataset.playerSource)) return;
      warmEpisodeSourceById(selectedEpisode, button.dataset.playerSource, { timeoutMs: 1600 });
      selectEpisodePlaybackSource(selectedEpisode, button.dataset.playerSource);
      state.preferredSource = selectedEpisode.selectedSourceId;
      hideAdultGalleryPanel();
      playActiveShow({ allowSourceLookup: false });
    });
  });

  // Wire gallery thumbnails in external panel → lightbox
  if (hasGallery && galleryPanel) {
    galleryPanel.querySelectorAll(".agp-thumb").forEach((thumb) => {
      thumb.addEventListener("click", () => {
        openPictureViewer(
          screenshots.map((src) => ({ src, label: `${getShowTitle(show)} · ${playerWords("Episode", "Episodio")} ${episodeNumber}` })),
          Number(thumb.dataset.galleryIndex),
          (index) => galleryPanel.querySelectorAll(".agp-thumb")[index]?.focus({ preventScroll: true })
        );
      });
      thumb.addEventListener("focus", () => {
        document.documentElement.scrollLeft = 0;
        document.body.scrollLeft = 0;
      });
    });
  }

  // Legacy: also wire any ep-gallery-thumb that may still be in episode list
  if (!hasGallery) {
    episodeList.querySelectorAll(".ep-gallery-thumb").forEach(() => {});
  }

  refreshFocusables();
}

// Called when the ✕ button is clicked — exits cinema mode and shows the
// source picker so the user can choose a different server without any
// broken player content in the way.
function renderSourcePickerIn(frame) {
  const episode = state.activeEpisode?.episode || {};
  const allSources = getSourcePickerPlaybackSources(episode);
  const serverChecks = episode.serverChecks || {};
  const isPending = Boolean(episode.sourceOptionsPending);
  const show = state.activeShow;
  const episodeNumber = getCanonicalEpisodeNumber(episode, 1);
  const { seasonNumber } = selectedSeasonIdentity(show || {}, state.activeEpisode);
  const epMeta = episodeMetadataForNumber(show || {}, episodeNumber, seasonNumber);
  const episodeTitle = epMeta?.title
    ? cleanEpisodeTitle(epMeta.title, episodeNumber)
    : episodeEntryTitle(episode, Math.max(0, episodeNumber - 1));
  const epLabel = state.activeEpisode
    ? `S${state.activeEpisode.season?.season || state.activeEpisode.seasonIndex + 1}E${episodeNumber} ${episodeTitle}`
    : "";

  // Track which source IDs are covered by known server definitions
  const claimedIds = new Set();

  // Order server slots dynamically: ready servers first (earliest-ready on top),
  // then still-checking, then unavailable. Ties keep the KNOWN order (scrapers
  // before AniPub). This makes whichever of TioAnime/AnimeAV1 resolves first
  // appear at the very top.
  const readyAt = episode.serverReadyAt || {};
  const pickerServerDefinitions = getSourcePickerServerDefinitions(show, episode, allSources);
  const orderedServers = pickerServerDefinitions
    .map((def, knownIndex) => {
      const matching = allSources.filter(def.match);
      const hasSources = matching.length > 0;
      const status = serverChecks[def.key];
      const stateRank = hasSources ? 0 : (isPending && status === undefined ? 1 : 2);
      // Best (lowest) preference score among this server's sources — lets a server
      // holding an AnimeAV1-HLS / Mega / MP4Upload (tier 0) float to the top card.
      const bestPref = hasSources
        ? Math.min(...matching.map(sourcePreferenceScore))
        : 99;
      return { def, knownIndex, stateRank, bestPref, ready: readyAt[def.key] || Infinity };
    })
    .sort((a, b) =>
      a.stateRank - b.stateRank ||
      a.bestPref - b.bestPref ||
      a.ready - b.ready ||
      a.knownIndex - b.knownIndex
    )
    .map(o => o.def);

  // Build a card for each known server (in readiness order)
  const serverCards = orderedServers.map((def) => {
    const matchingSources = allSources.filter(def.match);
    matchingSources.forEach((s) => claimedIds.add(s.id));

    const status = serverChecks[def.key]; // "found" | "notfound" | undefined

    if (matchingSources.length > 0) {
      // ── Found: one clickable button per matching source option ──────────
      return matchingSources.map((source) => {
        const providerName = def.label;
        const cleanHost = getCleanHostName(source.label || def.label || "Server", providerName);
        const streamTitle = `${getShowTitle(show)} S${state.activeEpisode?.season?.season || 1}E${episodeNumber} ${cleanHost}`;
        const res = detectResolution(source);
        const peers = source.type === "direct" ? "999+" : "450";
        const sizeStr = source.type === "direct" ? "HLS Stream" : "Web Embed";
        const adsStr = source.verifiedPlayable ? "Verified ad-free" : source.adWalled ? "May have ads" : "Ad-free";

        return `
          <button class="source-picker-option source-picker-option-found focusable" 
            data-player-source="${escapeHtml(source.id)}" 
            data-source-provider="${escapeHtml(providerName)}" 
            data-source-provider-key="${escapeHtml(sourceFilterKey(providerName))}" 
            data-source-type="${escapeHtml(source.type || "")}" 
            data-source-type-key="${escapeHtml(sourceFilterKey(source.type || ""))}" 
            data-source-preferred-key="${escapeHtml(sourcePreferredFilterValue(source))}" 
            type="button">
            <div class="source-picker-left">
              <span class="source-provider-title">${escapeHtml(providerName)}</span>
              <span class="source-type-subtitle">${source.type === "direct" ? "Direct" : "Embed"}</span>
            </div>
            <div class="source-picker-right">
              <div class="source-filename">${escapeHtml(streamTitle)}</div>
              <div class="source-meta">
                <span class="source-meta-item"><span class="meta-icon">📺</span> ${res}</span>
                <span class="source-meta-item"><span class="meta-icon">👤</span> ${peers}</span>
                <span class="source-meta-item"><span class="meta-icon">💾</span> ${sizeStr}</span>
                <span class="source-meta-item"><span class="meta-icon">⚙️</span> ${adsStr}</span>
              </div>
            </div>
          </button>
        `;
      }).join("");
    }

    if (isPending && status === undefined) {
      // ── Still checking ────────────────────────────────────────────────
      return `
        <div class="source-picker-option source-picker-option-checking" data-source-provider="${escapeHtml(def.label)}" data-source-provider-key="${escapeHtml(sourceFilterKey(def.label))}" data-source-type="" data-source-type-key="">
          <div class="source-picker-left">
            <span class="source-provider-title">${escapeHtml(def.label)}</span>
            <span class="source-type-subtitle">${pageWord("Checking…")}</span>
          </div>
          <div class="source-picker-right">
            <div class="source-filename">${escapeHtml(def.desc)}</div>
            <div class="source-meta">
              <span class="source-meta-item"><span class="source-picker-spinner"></span> Please wait...</span>
            </div>
          </div>
        </div>
      `;
    }

    // ── Not available ─────────────────────────────────────────────────
    return `
      <div class="source-picker-option source-picker-option-unavail" data-source-provider="${escapeHtml(def.label)}" data-source-provider-key="${escapeHtml(sourceFilterKey(def.label))}" data-source-type="" data-source-type-key="">
        <div class="source-picker-left">
          <span class="source-provider-title">${escapeHtml(def.label)}</span>
          <span class="source-type-subtitle">N/A</span>
        </div>
        <div class="source-picker-right">
          <div class="source-filename">${escapeHtml(def.desc)}</div>
          <div class="source-meta">
            <span class="source-meta-item"><span class="meta-icon">—</span> Not available</span>
          </div>
        </div>
      </div>
    `;
  }).join("");

  // Extra sources from addons that don't belong to a known server
  const extraCards = allSources
    .filter((s) => !claimedIds.has(s.id))
    .map((source) => {
      const providerName = source.label || "Addons";
      const cleanHost = getCleanHostName(source.label || "Server", providerName);
      const streamTitle = `${getShowTitle(show)} S${state.activeEpisode?.season?.season || 1}E${episodeNumber} ${cleanHost}`;
      const res = detectResolution(source);
      const peers = source.type === "direct" ? "999+" : "450";
      const sizeStr = source.type === "direct" ? "HLS Stream" : "Web Embed";
      const adsStr = source.verifiedPlayable ? "Verified ad-free" : source.adWalled ? "May have ads" : "Ad-free";

      return `
        <button class="source-picker-option source-picker-option-found focusable" 
          data-player-source="${escapeHtml(source.id)}" 
          data-source-provider="${escapeHtml(providerName)}" 
          data-source-provider-key="${escapeHtml(sourceFilterKey(providerName))}" 
          data-source-type="${escapeHtml(source.type || "")}" 
          data-source-type-key="${escapeHtml(sourceFilterKey(source.type || ""))}" 
          data-source-preferred-key="${escapeHtml(sourcePreferredFilterValue(source))}" 
          type="button">
          <div class="source-picker-left">
            <span class="source-provider-title">${escapeHtml(providerName)}</span>
            <span class="source-type-subtitle">${source.type === "direct" ? "Direct" : "Embed"}</span>
          </div>
          <div class="source-picker-right">
            <div class="source-filename">${escapeHtml(streamTitle)}</div>
            <div class="source-meta">
              <span class="source-meta-item"><span class="meta-icon">📺</span> ${res}</span>
              <span class="source-meta-item"><span class="meta-icon">👤</span> ${peers}</span>
              <span class="source-meta-item"><span class="meta-icon">💾</span> ${sizeStr}</span>
              <span class="source-meta-item"><span class="meta-icon">⚙️</span> ${adsStr}</span>
            </div>
          </div>
        </button>
      `;
    }).join("");

  const foundCount = allSources.length;

  // Extract unique providers and connection formats for the dropdown filter
  const uniqueProviders = new Set();
  const uniqueTypes = new Set();

  allSources.forEach((s) => {
    const def = pickerServerDefinitions.find((d) => d.match(s));
    const provider = def ? def.label : (s.label || "Addons");
    uniqueProviders.add(provider);
    if (s.type) {
      uniqueTypes.add(s.type);
    }
  });

  // Include checking servers in unique providers so they don't disappear if someone filters
  pickerServerDefinitions.forEach((def) => {
    const status = serverChecks[def.key];
    if (isPending && status === undefined) {
      uniqueProviders.add(def.label);
    }
  });

  let filterSelectHtml = "";
  const primaryFilterOptions = episode._playbackFallbackPromptActive
    ? []
    : getPrimarySourceFilterOptions(show);
  if (foundCount > 0 || isPending) {
    let optionsHtml = sourceFilterOption("all", "All sources");
    optionsHtml += primaryFilterOptions
      .map((option) => sourceFilterOption(option.value, option.label))
      .join("");

    // Add providers group/options
    if (uniqueProviders.size > 1) {
      optionsHtml += Array.from(uniqueProviders)
        .sort()
        .map((p) => sourceFilterOption(`provider:${sourceFilterKey(p)}`, p))
        .join("");
    }

    // Add types group/options
    if (uniqueTypes.size > 1) {
      optionsHtml += Array.from(uniqueTypes)
        .sort()
        .map((t) => {
          const label = t === "direct" ? "Direct video" : t === "resolver" ? "Resolver" : "Embedded player";
          return sourceFilterOption(`type:${sourceFilterKey(t)}`, label);
        })
        .join("");
    }

    // Only render filter dropdown if there's actually more than 1 filterable group/option!
    if (uniqueProviders.size > 1 || uniqueTypes.size > 1 || primaryFilterOptions.length > 0) {
      filterSelectHtml = `
        <select class="source-filter-select focusable language-select" aria-label="Filter sources">
          ${optionsHtml}
        </select>
      `;
    }
  }

  frame.innerHTML = `
    <div class="source-picker-shell vidstream-player is-source-picker">
      <div class="vid-player-stage">
        <div class="source-picker">
          <div class="source-picker-options">
            ${serverCards}
            ${extraCards}
            <div class="source-picker-empty" hidden>No sources match this filter.</div>
          </div>
        </div>
        <div class="vid-topbar source-picker-topbar">
          <button class="vid-icon-button focusable source-picker-back" type="button" data-player-exit aria-label="Go back">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="width: 1.25rem; height: 1.25rem;">
              <polyline points="15 18 9 12 15 6"></polyline>
            </svg>
          </button>
          <strong class="source-picker-title">${escapeHtml(epLabel || currentEpisodeLabel())}</strong>
          ${filterSelectHtml}
        </div>
      </div>
      ${renderPlayerEpisodeActions("")}
    </div>
  `;
  const shell = frame.querySelector(".vidstream-player");
  // The source picker renders INLINE in the watch-side panel (the same right
  // column that holds the episode list) — not as a full-screen takeover. Only
  // the actual video player goes cinema/full-screen.
  setPlayerCinema(shell, false);
  frame.querySelector("[data-player-exit]")?.addEventListener("click", exitPlayerToSources);
  frame.querySelector("[data-player-back]")?.addEventListener("click", () => showEpisodeListTab());
  wirePlayerChrome(frame);

  // Wire up filter select change handling
  const select = frame.querySelector(".source-filter-select");
  if (select) {
    applySourcePickerFilter(frame, state.sourcePickerFilter, select);
    select.addEventListener("change", (e) => applySourcePickerFilter(frame, e.target.value, select));
    select.addEventListener("input", (e) => applySourcePickerFilter(frame, e.target.value, select));
  }

  refreshFocusables();
}
