// From pressing Play to a source that works.
// Part of client.js: same global scope, loaded before it, and only declarations.

async function recoverTimedOutEpisodeLookup(show, episode, context) {
  const timedOutAt = episode?._animeAv1LookupTimeoutAt;
  if (!timedOutAt || Date.now() - timedOutAt > 30000 || !state.playIntent
      || !isPlaybackAttemptCurrent(context, show, episode) || !isScraperEnabled("animeav1")
      || preferredWatchLanguageForEpisode(show, episode) !== "sub"
      || !claimEpisodeProviderRefresh(episode, "animeav1")) return null;

  episode._animeAv1LookupTimeoutAt = 0;
  // The first request may have populated the server cache after the browser
  // timed out. Reuse that entry and the normal in-flight lookup on this click.
  await attachAnimeAv1Sources(show, episode, { priority: "high", recoverTimeout: true });
  if (!state.playIntent || !isPlaybackAttemptCurrent(context, show, episode)) return null;
  return prepareReliablePlaybackSource(show, episode, {
    primaryOnly: true, prefetchSegment: true,
    timeoutMs: RELIABLE_PLAYBACK_PRIMARY_PROBE_MS, primaryProbeMs: RELIABLE_PLAYBACK_PRIMARY_PROBE_MS
  });
}

function playActiveShow(options = {}) {
  const key = playbackSelectionKey(state.activeShow, state.activeEpisode);
  if (!options.restart && activePlaybackRun?.key === key) {
    return activePlaybackRun.promise;
  }
  if (!options.restart) {
    const mounted = mountedEpisodePlayback(state.activeShow, state.activeEpisode?.episode);
    if (mounted) {
      // Repeated Play calls must not discard the stream and its buffered media.
      return mounted.player.paused ? Promise.resolve(mounted.player.play()) : Promise.resolve();
    }
  }

  const context = {
    attempt: ++activePlaybackAttemptSequence,
    key,
    show: state.activeShow,
    episode: state.activeEpisode?.episode || null
  };
  const promise = runActivePlaybackAttempt(options, context).catch((error) => {
    if (!isPlaybackAttemptCurrent(context)) return;
    console.warn("Playback initialization failed:", error?.name || "Error");
    debugPromotion(`playback initialization failed: ${String(error?.message || "").replace(/https?:\/\/\S+/gi, "[URL]")}`);
    const frame = document.querySelector("#videoFrame");
    if (frame) renderPlaybackError(frame, context.episode, {
      readinessFailure: error?.message === "Backend temporarily unavailable",
      title: "Could not start playback",
      message: "Retry this episode or try another source."
    });
  });
  activePlaybackRun = { key: context.key, attempt: context.attempt, promise };
  const clear = () => {
    if (activePlaybackRun?.attempt === context.attempt) activePlaybackRun = null;
  };
  promise.then(clear, clear);
  return promise;
}

async function runActivePlaybackAttempt(options = {}, playbackContext) {
  const allowSourceLookup = options.allowSourceLookup !== false;
  const show = state.activeShow;
  const frame = document.querySelector("#videoFrame");
  if (!show || !frame) return;
  // Deep watch links have no preceding hover intent. Warm the one-shot player
  // assets while source discovery/verification runs, not after it finishes.
  prefetchPlayerShell();
  if (
    state.playIntent
    && !(typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show))
  ) {
    await ensureWatchLanguageChoice(show);
    if (state.activeShow !== show || activePlaybackRun?.attempt !== playbackContext.attempt) return;
  }
  if (!state.activeEpisode) {
    const seasons = getDetailSeasons(show);
    const seasonIndex = Math.max(0, Math.min(state.activeSeasonIndex || 0, seasons.length - 1));
    const season = seasons[seasonIndex] || seasons[0];
    const episodeIndex = (season?.episodes || []).findIndex((episode) => !episode.locked);
    const resolvedEpisodeIndex = episodeIndex >= 0 ? episodeIndex : 0;
    if (season?.episodes?.[resolvedEpisodeIndex]) {
      state.activeSeasonIndex = seasonIndex;
      state.activeDetailTab = "episodes";
      state.activeEpisode = {
        season,
        episode: season.episodes[resolvedEpisodeIndex],
        seasonIndex,
        episodeIndex: resolvedEpisodeIndex
      };
      state.activeEpisodeUrl = getEpisodeUrl(state.activeEpisode.episode);
      renderEpisodeList(show);
    }
  }
  const activeEpisode = state.activeEpisode?.episode;
  playbackContext.show = show;
  playbackContext.episode = activeEpisode;
  playbackContext.key = playbackSelectionKey(show, state.activeEpisode);
  if (activePlaybackRun?.attempt === playbackContext.attempt) {
    activePlaybackRun.key = playbackContext.key;
  }
  if (activeEpisode && state.playIntent && typeof smartPreload !== "undefined") {
    smartPreload?.playStarted(playbackContext.key, getEpisodePlaybackSources(activeEpisode).some(hasFreshVerifiedPlaybackSource));
  }
  const { seasonNumber } = selectedSeasonIdentity(show, state.activeEpisode);
  if (activeEpisode && typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) {
    await attachPlaybackSourceOptions(show, activeEpisode, seasonNumber);
    if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
  }
  const activeLookupKey = activeEpisode ? playbackLookupKey(show, activeEpisode, seasonNumber) : "";
  let lookupPromise = activeLookupKey ? pendingSourceLookups.get(activeLookupKey) : null;
  let waitedForLookup = false;
  // A playable source already chosen/available? Then the background server sweep
  // must NOT re-render the player when it finishes — re-rendering reloads the
  // iframe and resets playback, which is why a video used to need a 2nd click.
  const alreadyPlayable = Boolean(
    activeEpisode
    && (getSelectedEpisodeSource(activeEpisode)
        || getEpisodePlaybackSources(activeEpisode).length
        || getPlayableUrl(show))
  );
  if (activeEpisode) {
    // Clean, minimal loading state (no "- loading" / "Opening the episode…" tags).
    renderPlayerPopupMessage(frame, currentEpisodeLabel(), "");
  }
  await ensureBackendReady();
  if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
  if (
    allowSourceLookup
    && activeEpisode
    && (
      activeEpisode.sourceOptionsChecked !== activeLookupKey
      || !activeEpisode.playbackSourceLookupComplete
    )
  ) {
    // Keep playback in this call. If we have nothing playable yet, wait below
    // for the source sweep before showing any final error state.
    lookupPromise = schedulePlaybackSourceOptions(show, activeEpisode, seasonNumber, { autoReplay: false });
    renderEpisodeList(show);
  }

  // The server the viewer picked goes first. The automatic order below only runs
  // when that one does not answer.
  let pickedSource = null;
  if (activeEpisode && state.playIntent && viewerServers.has(playbackContext.key)) {
    const wanted = await viewerPickedSource(show, activeEpisode, activeLookupKey);
    pickedSource = wanted ? await checkViewerServer(activeEpisode, wanted) : null;
    if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
    if (!pickedSource) {
      viewerServers.delete(playbackContext.key);
      if (wanted !== null) showToast(playerWords(`That server ${wanted ? "did not respond" : "is no longer available"}. Trying the others.`, `Ese servidor ${wanted ? "no respondió" : "ya no está disponible"}. Probando los demás.`));
    }
  }

  // Discovery and verification share provider promises. Start both on Play so a
  // source arriving during discovery can be checked without another serial wait.
  const reliablePreparation = !pickedSource
    && activeEpisode
    && state.playIntent
    && !(typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show))
    ? prepareReliablePlaybackSource(show, activeEpisode, {
        eagerBackups: true,
        softFailures: true,
        timeoutMs: RELIABLE_PLAYBACK_FAST_TARGET_MS,
        primaryProbeMs: RELIABLE_PLAYBACK_FAST_PRIMARY_MS,
        pendingDiscovery: lookupPromise || sourceOptionsBackgroundLookups.get(activeLookupKey),
        seasonNumber,
        prefetchSegment: true,
        excludedMedia: options.excludedMedia
      })
    : null;

  if (
    activeEpisode
    && lookupPromise
    && !alreadyPlayable
    && !getSelectedEpisodeSource(activeEpisode)
    && !getPlayableUrl(show)
    && !reliablePreparation
  ) {
    renderPlayerPopupMessage(
      frame,
      "Checking servers...",
      "Finding every available playback source for this episode."
    );
    await playbackLookupWithTimeout("Playback source quick pass", lookupPromise, 1200);
    if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
    waitedForLookup = true;
    renderEpisodeList(show);
  }

  let source;
  if (
    activeEpisode
    && state.playIntent
    && !(typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show))
  ) {
    let reliableSource = await reliablePreparation;
    if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
    const currentEpisode = state.activeEpisode?.episode;
    const stillSelected = currentEpisode === activeEpisode
      || Boolean(currentEpisode?.id && activeEpisode.id && currentEpisode.id === activeEpisode.id);
    if (!stillSelected || state.activeShow !== show) return;
    if (pickedSource) {
      // An older automatic check can finish meanwhile and select its own winner.
      selectEpisodePlaybackSource(activeEpisode, pickedSource.id);
      reliableSource = pickedSource;
    }
    if (!reliableSource) {
      // Verify available media while the remaining providers finish. The
      // verifier already waits for late arrivals within its own deadline.
      renderPlayerPopupMessage(
        frame,
        "Checking backup servers...",
        "The first server did not respond. Testing the fastest available backup."
      );
      const fallbackLookup = attachPlaybackFailureFallbacks(show, activeEpisode);
      reliableSource = await prepareReliablePlaybackSource(show, activeEpisode, {
        timeoutMs: RELIABLE_PLAYBACK_HANDOFF_VERIFY_MS,
        prefetchSegment: true,
        pendingDiscovery: sourceOptionsBackgroundLookups.get(activeLookupKey) || lookupPromise || fallbackLookup
      });
      if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
    }
    if (!reliableSource && activeEpisode._animeAv1LookupTimeoutAt) {
      reliableSource = await recoverTimedOutEpisodeLookup(show, activeEpisode, playbackContext);
      if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
    }
    if (!reliableSource) {
      renderPlaybackError(frame, activeEpisode, {
        title: "Playback source unavailable",
        message: "No verified source responded for this episode. Retry to check your enabled providers."
      });
      return;
    }
    // Discovery can replace the picker list while verification is settling.
    // Mount the media and source metadata from the same successful check.
    source = reliableSource;
    // The episode's own address is that of the first server a provider named. Left there
    // when that one did not answer, it would stand in the list as a nameless server in
    // its place. An address that came with the show itself stays: nothing else has it.
    if (source.videoUrl && activeEpisode.sourceOptions?.some((option) => option.videoUrl
        && originalStreamUrlFromProxy(option.videoUrl) === originalStreamUrlFromProxy(activeEpisode.videoUrl)
        && KNOWN_SOURCE_SERVERS.some((server) => server.match(option)))) {
      activeEpisode.videoUrl = source.videoUrl;
    }
  } else {
    source = getSelectedEpisodeSource(activeEpisode);
  }

  let url = "";
  if (!source || source.type === "direct") {
    url = source?.videoUrl || getPlayableUrl(show);
  }

  const resolver = source?.streamResolver || activeEpisode?.streamResolver;
  const retryResolverId = source?.id;
  const retry = options.directRetry;
  if (retry && retry.episode === activeEpisode && retry.id === source?.id && retry.choice.media) {
    renderDirectVideoPlayer(frame, retry.choice.media, activeEpisode, playbackContext, source, "", retry.choice);
    return;
  }
  const fallback = options.megaFallback;
  if (fallback && fallback.episode === activeEpisode && fallback.id === source?.id
      && resolver?.type === "underhentai" && isUnderHentaiPlayerUrl(fallback.link)) {
    renderDirectVideoPlayer(frame, "mega-video.mp4", activeEpisode, playbackContext, source, fallback.link);
    return;
  }
  if (!url && resolver) {
    activeEpisode.streamResolver = resolver;
    // Warm connections during resolution, without requesting a file or sending its link.
    if (resolver.type === "underhentai") {
      preconnectStreamOrigin("https://g.api.mega.co.nz");
      preconnectStreamOrigin("https://cdn.jsdelivr.net");
    }
    renderPlayerPopupMessage(
      frame,
      `Loading ${source?.label || "episode"}...`,
      `Checking ${activeEpisode.server || "the addon"} for a direct stream or external playback option.`
    );
    url = await resolveEpisodeStream(activeEpisode, options.preferMega === true);
    if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
    source = getSelectedEpisodeSource(activeEpisode);
  }

  if (!url && ["underhentai", "hentaiocean", "veohentai"].includes(source?.streamResolver?.type) && underHentaiPlayers.has(activeEpisode)) {
    const choices = underHentaiPlayers.get(activeEpisode);
    underHentaiPlayers.delete(activeEpisode);
    if (choices.media && !(options.preferMega && choices.mega)) {
      renderDirectVideoPlayer(frame, choices.media, activeEpisode, playbackContext, source, "", choices);
    } else {
      renderDirectVideoPlayer(frame, "mega-video.mp4", activeEpisode, playbackContext, source, choices.mega);
    }
    return;
  }

  // Adult releases already try their alternate resolvers in resolveEpisodeStream.
  // Do not repeat the last failed request in the late regular-provider lookup.
  if (!url && (resolver?.type === "veohentai" || resolver?.type === "underhentai" || resolver?.type === "hentaiocean")
      && !source?.externalUrl && !isExternalIframeEpisode(activeEpisode)) {
    renderPlaybackError(frame, activeEpisode, {
      retryResolverId,
      title: "Episode temporarily unavailable",
      message: "None of the available servers responded. Please try again later."
    });
    return;
  }

  const embedUrl = (source?.type === "iframe" && source.externalUrl) || (isExternalIframeEpisode(activeEpisode) ? activeEpisode.externalUrl : "");
  if (!url && embedUrl) {
    if (source?.streamResolver?.type === "veohentai") {
      renderEmbeddedAniPubPlayer(show, embedUrl);
      return;
    }
    // MEGA embeds can show a play button that only opens another window.
    // The local player reads this release in ranges using its public share link.
    if (isUnderHentaiPlayerUrl(embedUrl) && resolver?.type === "underhentai") {
      activeEpisode.externalUrl = "";
      activeEpisode.externalType = "";
      renderDirectVideoPlayer(frame, "mega-video.mp4", activeEpisode, playbackContext, source, embedUrl);
      return;
    }
    renderPlayerPopupMessage(
      frame,
      currentEpisodeLabel(),
      "Checking server-side resolver to load in custom player..."
    );
    // Pass the origin site (e.g. jkanime.net) as referer so embed hosts that
    // whitelist specific referrers allow the server-side fetch to succeed.
    const embedSiteReferer = source?.siteUrl
      ? (() => { try { const u = new URL(source.siteUrl); return u.origin + "/"; } catch { return ""; } })()
      : "";
    const resolved = await attemptResolveEmbed(embedUrl, embedSiteReferer);
    if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
    if (resolved && resolved.url) {
      url = resolved.url;
      source = { ...(source || {}), type: "direct", videoUrl: url, referer: resolved.referer || source?.referer || "" };
      if (activeEpisode) {
        activeEpisode.videoUrl = url;
      }
    } else {
      renderEmbeddedAniPubPlayer(show, embedUrl);
      return;
    }
  }

  if (!url && activeEpisode && activeEpisode.sourceOptionsPending) {
    renderPlayerPopupMessage(
      frame,
      "Checking servers...",
      "Finding every available playback source for this episode."
    );
    return;
  }

  if (!url) {
    if (activeEpisode && !waitedForLookup) {
      renderPlayerPopupMessage(
        frame,
        "Checking servers...",
        "Finding every available playback source for this episode."
      );
      await wait(1400);
      if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
      source = getSelectedEpisodeSource(activeEpisode);
      if (!source || source.type === "direct") {
        url = source?.videoUrl || getPlayableUrl(show);
      }
      const lateResolver = source?.streamResolver || activeEpisode?.streamResolver;
      if (!url && lateResolver) {
        activeEpisode.streamResolver = lateResolver;
        url = await resolveEpisodeStream(activeEpisode);
        if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;
      }
    }
  }
  if (!url) {
    const selected = state.activeEpisode;
    const label = selected
      ? currentEpisodeLabel(selected)
      : getShowTitle(show) || "Selected episode";
    renderPlayerPopupMessage(
      frame,
      label,
      isEpisodeUnavailable(activeEpisode) ? episodeAvailabilityText(activeEpisode) : playerWords("No server has this episode yet. Try again in a moment.", "Ningún servidor tiene aún este episodio. Vuelve a intentarlo en un momento."),
      ""
    );
    frame.querySelector(".episode-video-empty")?.insertAdjacentHTML(
      "beforeend",
      `<button class="external-play-button focusable" type="button" data-retry-episode>Retry Episode</button>`
    );
    frame.querySelector("[data-retry-episode]")?.addEventListener("click", () => playActiveShow());
    refreshFocusables();
    return;
  }

  if (!isPlaybackAttemptCurrent(playbackContext, show, activeEpisode)) return;

  // Android TV: route every source through the native ExoPlayer. The phone APK
  // exposes the same bridge for compatibility, but must stay in the shared web
  // player so portrait playback can keep the episode browser below the video.
  // Direct streams play immediately on TV; embed hosts are resolved by the
  // player's in-app WebView stream-sniffer.
  if (window.ZenkaiNative && isAndroidTV() && typeof window.ZenkaiNative.play === "function") {
    const title = currentEpisodeTitle() || getShowTitle(show) || "";
    // Build the watch-tracking context so the native player can resume from the
    // saved position and report progress back into localStorage.
    const ae = state.activeEpisode || {};
    const { seasonNumber: seasonNum } = selectedSeasonIdentity(show, ae);
    const epNum = getCanonicalEpisodeNumber(ae.episode, ae.episodeIndex + 1);
    const epKey = buildWatchKey(show, seasonNum, epNum);
    const startMs = (getResumePosition(ae.episode) || 0) * 1000;
    _nativePlayContext = {
      show, season: seasonNum, episode: epNum, key: epKey,
      episodeTitle: currentEpisodeTitle(ae) || ae.episode?.title || "",
      thumb: episodeThumb(ae.episode || {}, ae.season || {}, show),
      entry: ae.episode, source, url, open: true
    };
    const complete = typeof window.ZenkaiNative.playEpisode === "function"; // app 1.4 and newer
    const open = (address, type, referer) => window.ZenkaiNative.playEpisode(JSON.stringify(nativeEpisode(_nativePlayContext, address, type, referer, startMs)));
    const tracked = typeof window.ZenkaiNative.playTracked === "function";
    if (isEmbedUrl(url)) {
      const host = (url.match(/^https?:\/\/([^/]+)/) || [])[1] || "";
      const ref = host ? `https://${host}/` : "";
      if (complete) open(url, "embed", ref);
      else if (tracked) window.ZenkaiNative.playTracked(url, title, "embed", "{}", ref, startMs, epKey);
      else window.ZenkaiNative.play(url, title, "embed", "{}", ref);
    } else {
      const abs = new URL(proxiedStreamUrl(url), location.origin).href;
      const type = streamTypeFromUrl(abs) || streamTypeFromUrl(url) || "auto";
      // What goes through our own relay has been seen to be video: no need to look for it in a page.
      if (complete) open(abs, type === "auto" && /\/api\/source\?/.test(abs) ? "file" : type, "");
      else if (tracked) window.ZenkaiNative.playTracked(abs, title, type, "{}", "", startMs, epKey);
      else window.ZenkaiNative.play(abs, title, type, "{}", "");
    }
    if (typeof onTv !== "function" || !onTv()) showToast("Opening native player…"); // on a TV it covers the screen at once
    return;
  }

  if (isEmbedUrl(url)) {
    renderExternalPlaybackOption(show, url);
  } else {
    renderDirectVideoPlayer(frame, url, activeEpisode, playbackContext, source);
  }
}

function isExternalIframeEpisode(episode) {
  return Boolean(episode?.externalUrl && (episode.externalType || "iframe") === "iframe");
}

async function attemptResolveEmbed(embedUrl, siteReferer = "", timeoutMs = 7000) {
  if (!embedUrl) return null;
  const deadlineAt = Date.now() + timeoutMs;
  try {
    const api = new URL("/api/resolve", location.origin);
    api.searchParams.set("url", embedUrl);
    if (siteReferer) api.searchParams.set("referer", siteReferer);
    const response = await fetchWithTimeout(api.toString(), {}, timeoutMs);
    if (!response.ok) return null;
    const payload = JSON.parse(await readPlaybackProbeText(response, deadlineAt));
    if (payload && payload.ok && payload.url) {
      return {
        url: payload.url,
        referer: payload.referer,
        mediaReferer: payload.mediaReferer,
        type: payload.type
      };
    }
  } catch (error) {
    if (error?.name !== "AbortError") console.warn("Embed resolution failed:", error);
  }
  return null;
}

function fallbackSourceIdentity(source = {}) {
  return [
    source.id,
    source.label,
    source.provider,
    source.videoUrl,
    source.externalUrl,
    source.streamResolver?.type,
    source.streamResolver?.endpoint
  ].filter(Boolean).join(" ");
}

function isAdFreeFallbackCandidate(source = {}) {
  if (/\bmega\b|mega\.nz|\bmediafire\b|mediafire\.com/i.test(fallbackSourceIdentity(source))) return false;
  const directUrl = sourceDirectUrl(source);
  const hasResolver = Boolean(source.streamResolver?.endpoint || source.type === "resolver");
  const hasEmbed = Boolean(source.externalUrl && source.type === "iframe");
  if (!directUrl && !hasResolver && !hasEmbed) return false;
  if (isProductionIpBoundPlaybackSource(source)) return false;
  // VOE and Streamtape pages are never mounted. /api/resolve extracts their
  // direct media, which still has to pass the health policy below.
  if (isDirectMediaResolverCandidate(source)) return true;
  // A catalog mirror may use a newly added host. It is eligible only for direct
  // resolution and byte verification; its provider iframe is never mounted.
  if (source.type === "iframe" && /^https?:\/\//i.test(source.externalUrl || "")
    && (isAnimeAv1Source(source) || isTioAnimeSource(source))) return true;
  if (directUrl) return source.adWalled !== true;
  const providerRank = embedProviderRank(fallbackSourceIdentity(source));
  if (source.adWalled === true || providerRank === 2) return false;
  if (hasResolver) return true;
  return hasEmbed && providerRank === 0;
}

function verifiedFallbackPreference(source = {}) {
  const identity = fallbackSourceIdentity(source).toLowerCase();
  let preference = 10 + sourcePreferenceScore(source);
  // HLS gets the first attempt, not an exemption from the complete-fragment
  // check. Host failures still demote it below the existing adaptive backups.
  if (source.type === "direct" && isHlsSource(source)) preference = -8;
  else if (typeof isAnimeYTSource === "function" && isAnimeYTSource(source)) preference = -6;
  else if (identity.includes("upnshare") || identity.includes("animeav1.uns.bio")) preference = -4;
  else if (identity.includes("voe")) preference = 0;
  else if (source.type === "direct" && streamTypeFromUrl(sourceDirectUrl(source)) === "hls") preference = 1;
  else if (identity.includes("streamwish") || identity.includes("sfastwish")) preference = 2;
  else if (identity.includes("vidhide")) preference = 3;
  else if (identity.includes("streamtape")) preference = 4;
  else if (identity.includes("yourupload") || identity.includes("youupload")) preference = 6;
  else if (identity.includes("mp4upload")) preference = 7;
  else if (source.type === "direct" && sourceDirectUrl(source)) preference = 8;
  else if (identity.includes("okru") || identity.includes("ok.ru")) preference = 9;
  return preference + playbackFamilyHealthAdjustment(source);
}

function fallbackReferer(source = {}) {
  if (source.referer) return source.referer;
  try {
    return source.siteUrl ? `${new URL(source.siteUrl).origin}/` : "";
  } catch {
    return "";
  }
}

const FALLBACK_RESOLVE_TIMEOUT_MS = 4500;
const FALLBACK_PROBE_TIMEOUT_MS = 4000;
// A failed AnimeAV1 episode commonly exposes three dead HLS mirrors before a
// healthy progressive backup. Race one additional provider family so the first
// source handed to the player is the first one that proves real media bytes.
const FALLBACK_RACE_LIMIT = 4;
// A cold portable HLS fallback can need a provider lookup, an embed resolution,
// and two complete fragment reads. Keep the browser waiting for that already-
// running proof; this does not extend any Vercel Function or add a retry.
const RELIABLE_PLAYBACK_TOTAL_BUDGET_MS = 14000;
const RELIABLE_PLAYBACK_PRIMARY_PROBE_MS = 5000;
const RELIABLE_PLAYBACK_FAST_TARGET_MS = 3000;
const RELIABLE_PLAYBACK_FAST_PRIMARY_MS = 850;
const RELIABLE_PLAYBACK_BACKUP_DELAY_MS = 450;
const RELIABLE_PLAYBACK_HANDOFF_WAIT_MS = 3200;
const RELIABLE_PLAYBACK_HANDOFF_VERIFY_MS = 10000;
const VIEWER_SERVER_LIST_MS = 3000;
const RELIABLE_PLAYBACK_REFRESH_RECOVERY_MS = 5000;
const PLAYBACK_SOURCE_HEALTH_OK_TTL_MS = 90 * 1000;
const PLAYBACK_SOURCE_HEALTH_FAIL_TTL_MS = 15 * 1000;
const PLAYBACK_FAMILY_HEALTH_OK_TTL_MS = 3 * 60 * 1000;
const PLAYBACK_FAMILY_HEALTH_FAIL_TTL_MS = 90 * 1000;
const playbackSourceHealthCache = new Map();
const playbackFamilyHealthCache = new Map();

function fallbackCandidateFamily(source = {}) {
  const identity = fallbackSourceIdentity(source).toLowerCase();
  if (identity.includes("upnshare") || identity.includes("animeav1.uns.bio")) return "upnshare";
  for (const provider of ["yourupload", "youupload", "mp4upload", "okru", "ok.ru", "voe", "streamwish", "vidhide", "streamtape"]) {
    if (identity.includes(provider)) return provider.replace(".", "");
  }

  for (const candidateUrl of [sourceDirectUrl(source), source.externalUrl, source.streamResolver?.endpoint]) {
    if (!candidateUrl) continue;
    try {
      const originalUrl = originalStreamUrlFromProxy(candidateUrl);
      const parsed = new URL(originalUrl, location.origin);
      const nestedUrl = parsed.searchParams.get("url");
      if (nestedUrl) return new URL(nestedUrl, location.origin).hostname.toLowerCase();
      if (parsed.hostname && parsed.hostname !== location.hostname) return parsed.hostname.toLowerCase();
    } catch {
      // The provider label below is still enough to avoid duplicate checks.
    }
  }

  return String(source.provider || source.label || source.type || source.id || "fallback").toLowerCase();
}

function recordPlaybackFamilyHealth(source = {}, ok) {
  const family = fallbackCandidateFamily(source);
  if (!family) return;
  playbackFamilyHealthCache.set(family, {
    ok: Boolean(ok),
    expiresAt: Date.now() + (ok ? PLAYBACK_FAMILY_HEALTH_OK_TTL_MS : PLAYBACK_FAMILY_HEALTH_FAIL_TTL_MS)
  });
}

function playbackFamilyHealth(source = {}) {
  const family = fallbackCandidateFamily(source);
  const cached = family ? playbackFamilyHealthCache.get(family) : null;
  if (!cached) return null;
  if (Date.now() >= cached.expiresAt) {
    playbackFamilyHealthCache.delete(family);
    return null;
  }
  return cached.ok;
}

function playbackFamilyHealthAdjustment(source = {}) {
  const health = playbackFamilyHealth(source);
  if (health === false) return 100;
  if (health === true) return -2;
  return 0;
}

function hasRecentlyFailedPlaybackFamily(source = {}) {
  return playbackFamilyHealth(source) === false;
}

function isProgressiveFallbackCandidate(source = {}) {
  const identity = fallbackSourceIdentity(source).toLowerCase();
  const directUrl = originalStreamUrlFromProxy(sourceDirectUrl(source)).toLowerCase();
  return /(?:mp4upload|yourupload|youupload)/i.test(identity)
    || /\.(?:mp4|m4v|webm|mov)(?:$|[?#])/i.test(directUrl);
}

function isLocalPlaybackRelay() {
  const hostname = String(location.hostname || "").toLowerCase();
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function pickFallbackRaceCandidates(candidates = [], limit = FALLBACK_RACE_LIMIT) {
  const selected = [];
  const deferred = [];
  const families = new Set();
  for (const source of candidates) {
    const family = fallbackCandidateFamily(source);
    if (families.has(family)) {
      deferred.push(source);
      continue;
    }
    families.add(family);
    selected.push(source);
    if (selected.length >= limit) break;
  }
  for (const source of deferred) {
    if (selected.length >= limit) break;
    selected.push(source);
  }

  // Some providers list several dead HLS/embed mirrors before a healthy MP4.
  // Keep the race bounded, but reserve one slot for a progressive source so a
  // working continuation-checked fallback cannot be hidden behind bad mirrors.
  if (limit > 1 && !selected.some(isProgressiveFallbackCandidate)) {
    const progressive = candidates.find(isProgressiveFallbackCandidate);
    if (progressive && !selected.includes(progressive)) {
      if (selected.length >= limit) selected[selected.length - 1] = progressive;
      else selected.push(progressive);
    }
  }
  return selected.slice(0, limit);
}

function firstSuccessfulFallback(tasks = []) {
  return new Promise((resolve) => {
    if (!tasks.length) {
      resolve(null);
      return;
    }
    let remaining = tasks.length;
    let resolved = false;
    const finishAttempt = (value = null) => {
      if (value && !resolved) {
        resolved = true;
        resolve(value);
        return;
      }
      remaining -= 1;
      if (!remaining && !resolved) resolve(null);
    };
    tasks.forEach((task) => Promise.resolve(task).then(finishAttempt, () => finishAttempt()));
  });
}

async function resolveFallbackCandidateToDirect(source = {}, options = {}) {
  const timeoutMs = Math.max(250, Number(options.timeoutMs) || FALLBACK_RESOLVE_TIMEOUT_MS);
  const deadlineAt = Date.now() + timeoutMs;
  const directUrl = sourceDirectUrl(source);
  if (directUrl && !isBlockedPlaybackUrl(directUrl)) {
    return { url: directUrl, referer: fallbackReferer(source), type: streamTypeFromUrl(directUrl) };
  }

  if (source.streamResolver?.endpoint || source.type === "resolver") {
    const endpoint = withAnime1vApiKey(source.streamResolver?.endpoint || "");
    if (!endpoint) return null;
    try {
      const response = await fetchWithTimeout(endpoint, { cache: "no-store" }, timeoutMs);
      if (!response.ok) return null;
      const payload = JSON.parse(await readPlaybackProbeText(response, deadlineAt));
      let url = pickPlayableUrl(payload);
      if (!url) {
        const payloadSources = [
          ...(Array.isArray(payload.sourceOptions) ? payload.sourceOptions : []),
          ...(Array.isArray(payload.sources) ? payload.sources : []),
          ...(Array.isArray(payload.streams) ? payload.streams : []),
          ...(Array.isArray(payload.files) ? payload.files : [])
        ];
        const direct = normalizeEpisodeSourceOptions({ sourceOptions: payloadSources })
          .find((candidate) => candidate.type === "direct" && candidate.videoUrl && !isBlockedPlaybackUrl(candidate.videoUrl));
        url = direct?.videoUrl || "";
      }
      if (url && !isBlockedPlaybackUrl(url)) {
        return {
          url,
          referer: payload.mediaReferer || payload.referer || fallbackReferer(source),
          type: payload.type || streamTypeFromUrl(url),
          payload
        };
      }
      if (payload.externalUrl && embedProviderRank(fallbackSourceIdentity(source)) === 0) {
        const remainingMs = deadlineAt - Date.now();
        return remainingMs > 0 ? attemptResolveEmbed(payload.externalUrl, fallbackReferer(source), remainingMs) : null;
      }
    } catch (error) {
      console.info("Ad-free fallback resolver did not respond.");
    }
    return null;
  }

  if (source.type === "iframe" && source.externalUrl) {
    return attemptResolveEmbed(source.externalUrl, fallbackReferer(source), timeoutMs);
  }
  return null;
}

function manifestChildUrl(value = "", parentUrl = "") {
  const child = String(value || "").trim();
  if (!child) return "";
  try {
    if (child.startsWith("/api/")) return new URL(child, location.origin).href;
    return new URL(child, originalStreamUrlFromProxy(parentUrl)).href;
  } catch {
    return "";
  }
}

// Share one retry across a selected HLS stream's manifest and fragments. A
// retry must fit inside the original check and respect the origin's backoff.
async function fetchPlaybackProbe(target, init, timeoutMs, retry) {
  const deadline = Date.now() + timeoutMs;
  const response = await fetchWithTimeout(target, init, timeoutMs);
  if (!retry || retry.used || ![502, 503, 504].includes(response.status)) return response;
  const header = response.headers.get("retry-after");
  const delay = header === null ? 200 : /^\d+$/.test(header)
    ? Number(header) * 1000 : Date.parse(header) - Date.now();
  if (!Number.isFinite(delay) || deadline - Date.now() - Math.max(0, delay) < 500) return response;
  retry.used = true;
  await response.body?.cancel().catch(() => {});
  if (delay > 0) await wait(delay);
  const remaining = deadline - Date.now();
  if (remaining < 250) return response;
  return fetchWithTimeout(target, init, remaining);
}

// A verified VOD playlist, initialization section and segment may each be
// handed to this episode's player once.
// Never persist signed URLs or bytes, or reuse a partial, live or private response.
const verifiedVodFragments = new Map();

function offerVerifiedVodFragment(entry) {
  if (!entry || entry.show !== state.activeShow) return;
  // A predictively prepared episode is not selected yet. Hold only one such
  // episode; takeVerifiedVodFragment still demands that it is the one playing.
  if (entry.prepared) dropPreparedVodFragments(entry.prepared);
  else if (entry.episode !== state.activeEpisode?.episode) return;
  const { key } = entry;
  verifiedVodFragments.delete(key);
  if (verifiedVodFragments.size >= 6) verifiedVodFragments.delete(verifiedVodFragments.keys().next().value);
  verifiedVodFragments.set(key, entry);
  window.setTimeout(() => {
    if (verifiedVodFragments.get(key) === entry) verifiedVodFragments.delete(key);
  }, entry.prepared ? Math.max(0, entry.expires - Date.now()) : 10000);
}

function dropPreparedVodFragments(except = null) {
  for (const [key, entry] of verifiedVodFragments) {
    if (entry.prepared && entry.prepared !== except) verifiedVodFragments.delete(key);
  }
}

function takeVerifiedVodFragment(owner, key, playlist = false) {
  const entry = verifiedVodFragments.get(key);
  if (!entry || !owner || document.getElementById("animePlayerFrame")?.contentWindow !== owner) return null;
  if (playlist !== Boolean(entry.manifest)) return null;
  verifiedVodFragments.delete(key);
  // Refreshed details rebuild episode objects between preparing and Play, so a
  // prepared entry carries its selection key instead of relying on identity.
  const sameEpisode = entry.prepared
    ? entry.prepared === playbackSelectionKey()
    : entry.episode === state.activeEpisode?.episode;
  if (entry.show !== state.activeShow || !sameEpisode || Date.now() >= entry.expires) return null;
  if (playlist) return entry.manifest;
  const data = new Uint8Array(entry.size);
  let offset = 0;
  for (const chunk of entry.chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  return data.buffer;
}

async function probeMediaBytes(url = "", referer = "", timeoutMs = FALLBACK_PROBE_TIMEOUT_MS, cacheMode = "no-store", options = {}) {
  const target = proxiedStreamUrl(url, referer);
  if (!target) return false;
  const startedAt = Date.now();
  const originalUrl = originalStreamUrlFromProxy(url);
  const requiresSustainedProbe = /(?:mp4upload|yourupload|youupload|streamtape)/i.test(originalUrl);
  let refererHost = "";
  try {
    refererHost = new URL(String(referer || "")).hostname.toLowerCase();
  } catch {
    refererHost = String(referer || "").replace(/^https?:\/\//i, "").split(/[\/?#]/)[0].toLowerCase();
  }
  let originalPath = "";
  try {
    originalPath = new URL(originalUrl, location.origin).pathname;
  } catch {
    originalPath = originalUrl.split(/[?#]/)[0];
  }
  // AnimeAV1's UPN mirror can serve the first byte range quickly and then hang
  // during real playback. Require the complete finite HLS fragment here so a
  // shallow range response cannot promote that mirror ahead of healthy backups.
  const isAnimeAv1VodSegment = refererHost === "animeav1.uns.bio"
    && /\/seg-[^/]+\.woff2$/i.test(originalPath);
  const cacheCompleteSegment = Boolean(options.cacheCompleteSegment || isAnimeAv1VodSegment)
    && !requiresSustainedProbe;
  const maxCachedSegmentBytes = 12 * 1024 * 1024;
  const readLimit = Math.min(options.maxBytes || maxCachedSegmentBytes, maxCachedSegmentBytes);
  const rangeStart = Math.max(0, Number(options.rangeStart) || 0);
  const rangeSize = requiresSustainedProbe ? 128 * 1024 : 64 * 1024;
  const rangeEnd = rangeStart + rangeSize - 1;
  let reader = null;
  let streamEnded = false;
  try {
    const requestHeaders = cacheCompleteSegment ? {} : { Range: `bytes=${rangeStart}-${rangeEnd}` };
    const response = await fetchPlaybackProbe(target, {
      cache: cacheMode,
      credentials: "omit",
      priority: options.priority || "auto",
      headers: requestHeaders,
      ...(options.signal ? { signal: options.signal } : {})
    }, timeoutMs, options.retry);
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    const contentRange = response.headers.get("content-range") || "";
    if (options.maxBytes && (Number(response.headers.get("content-length")) > options.maxBytes
      || /\bno-store\b/i.test(response.headers.get("cache-control") || ""))) {
      await response.body?.cancel().catch(() => {});
      return false;
    }
    const acceptedType = /^(?:video|audio)\//.test(contentType)
      || /^application\/(?:octet-stream|mp4)\b/.test(contentType);
    const mediaPath = /\.(?:mp4|m4v|webm|mov|ts|m4s|aac)$/i.test(originalPath) || isAnimeAv1VodSegment;
    const declared = response.headers.get("content-length");
    const length = declared === null ? null : Number(declared);
    const encoded = !/^(?:identity)?$/i.test(response.headers.get("content-encoding") || "");
    let valid = acceptedType || (!contentType && mediaPath);
    let expectedBytes = encoded ? null : length;
    if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(length))) valid = false;
    if (response.status === 206) {
      const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange);
      const start = Number(match?.[1]);
      const end = Number(match?.[2]);
      const total = match?.[3] === "*" ? null : Number(match?.[3]);
      expectedBytes = end - start + 1;
      valid &&= !encoded && Number.isSafeInteger(start) && Number.isSafeInteger(end)
        && start === rangeStart && end >= start && Number.isSafeInteger(expectedBytes)
        && (total === null ? !requiresSustainedProbe : (Number.isSafeInteger(total) && total > end))
        && (cacheCompleteSegment ? total === end + 1 : end === Math.min(rangeEnd, (total ?? Infinity) - 1))
        && (length === null || length === expectedBytes);
    } else {
      // A server may send the whole HLS segment despite the zero-based Range.
      // Consume that bounded representation to EOF. It cannot prove a progressive seek.
      valid &&= response.status === 200 && !contentRange && rangeStart === 0
        && (cacheCompleteSegment || options.allowFullSegment === true);
    }
    if (!valid || expectedBytes > readLimit || !response.body?.getReader) {
      response.body?.cancel().catch(() => {});
      return false;
    }

    reader = response.body.getReader();
    const bodyStartedAt = Date.now();
    const remainingMs = Math.max(0, timeoutMs - (Date.now() - startedAt));
    if (!remainingMs) return false;
    let receivedBytes = 0;
    const prefix = new Uint8Array(64);
    let prefixLength = 0;
    const policy = response.headers.get("cache-control") || "";
    const freshSeconds = Number(policy.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1]) - Number(response.headers.get("age") || 0);
    const collect = options.onVerified && cacheCompleteSegment && cacheMode === "default"
      && response.status === 200 && !response.redirected && !encoded
      && /\bpublic\b/i.test(policy) && !/no-store|no-cache|private/i.test(policy) && freshSeconds > 0
      && new URL(target, location.origin).origin === location.origin
      && new URL(target, location.origin).pathname === "/api/source";
    const chunks = [];
    const readBody = async () => {
      while (true) {
        const { done, value } = await reader.read();
        streamEnded = done;
        if (done) return receivedBytes > 0 && (expectedBytes === null || receivedBytes === expectedBytes);
        if (options.signal?.aborted) return false;
        if (!value?.byteLength) continue;
        options.onBytes?.(value.byteLength);
        if (prefixLength < prefix.length) {
          const part = value.subarray(0, prefix.length - prefixLength);
          prefix.set(part, prefixLength);
          prefixLength += part.length;
        }
        if (collect) chunks.push(value);
        receivedBytes += value.byteLength;
        if (receivedBytes > readLimit || (expectedBytes !== null && receivedBytes > expectedBytes)) return false;
      }
    };
    let timer;
    try {
      const complete = await Promise.race([
        readBody(),
        new Promise(resolve => { timer = window.setTimeout(() => resolve(false), remainingMs); })
      ]);
      if (!complete || (requiresSustainedProbe && receivedBytes < rangeSize)) return false;
    } finally {
      window.clearTimeout(timer);
    }
    const signature = String.fromCharCode(...prefix.subarray(0, prefixLength));
    if (/^(?:\xef\xbb\xbf)?\s*(?:<(?:!--|!doctype|\?xml|[a-z][\w-]*(?:\s|\/?>))|#EXTM3U|\{\s*"|\[\s*\{)/i.test(signature)) return false;
    if (requiresSustainedProbe && !rangeStart && !/^(?:ftyp|moov|mdat|free|wide|skip)$/.test(signature.slice(4, 8))
      && !(prefix[0] === 0x1a && prefix[1] === 0x45 && prefix[2] === 0xdf && prefix[3] === 0xa3)) return false;
    if (response.status === 200 && !cacheCompleteSegment) {
      // An ignored range is useful only as an entire identifiable HLS segment.
      // AES-128 HLS has no cleartext signature and must end on a block boundary.
      const isSegment = prefix[0] === 0x47 || /^(?:ID3|OggS)/.test(signature)
        || /^(?:ftyp|styp|moof|sidx|mdat|emsg|free)$/.test(signature.slice(4, 8))
        || (prefix[0] === 0xff && (prefix[1] & 0xf0) === 0xf0)
        || (prefix[0] === 0x0b && prefix[1] === 0x77);
      if (!isSegment && !(options.encryptedSegment && receivedBytes % 16 === 0)) return false;
    }
    if (collect && (options.encryptedSegment ? receivedBytes % 16 === 0 :
      prefix[0] === 0x47 || /^(?:ftyp|styp|moof|sidx|mdat|emsg|free)$/.test(signature.slice(4, 8)))) {
      options.onVerified({ chunks, size: receivedBytes, key: new URL(target, location.origin).href,
        expires: bodyStartedAt + Math.min(options.holdSeconds || 10, freshSeconds) * 1000 });
    }
    if (!requiresSustainedProbe) return true;
    // Startup latency is already bounded by timeoutMs. Measure sustained media
    // delivery from the first response body instead, so a short resolver/CDN
    // handshake cannot make an otherwise healthy stream look too slow.
    const bytesPerSecond = receivedBytes / Math.max(0.001, (Date.now() - bodyStartedAt) / 1000);
    return bytesPerSecond >= 96 * 1024;
  } catch {
    return false;
  } finally {
    if (!streamEnded) reader?.cancel().catch(() => {});
  }
}

function hlsManifestChildLine(manifest = "", startTime = 0) {
  return hlsManifestMediaLines(manifest, startTime, 1)[0] || "";
}

function hlsManifestMediaLines(manifest = "", startTime = 0, count = 2) {
  const lines = String(manifest || "").split(/\r?\n/).map((line) => line.trim());
  const firstUri = lines.find((line) => line && !line.startsWith("#")) || "";
  const targetTime = Math.max(0, Number(startTime) || 0);
  const wanted = Math.max(1, Number(count) || 1);
  if (!lines.some((line) => /^#EXTINF:/i.test(line))) return firstUri ? [firstUri] : [];

  let elapsed = 0;
  let pendingDuration = null;
  const media = [];
  for (const line of lines) {
    const durationMatch = line.match(/^#EXTINF:([\d.]+)/i);
    if (durationMatch) {
      pendingDuration = Math.max(0, Number(durationMatch[1]) || 0);
      continue;
    }
    if (!line || line.startsWith("#") || pendingDuration === null) continue;
    media.push({ uri: line, start: elapsed, duration: pendingDuration });
    elapsed += pendingDuration;
    pendingDuration = null;
  }
  if (!media.length) return firstUri ? [firstUri] : [];
  const targetIndex = media.findIndex((entry) => targetTime < entry.start + entry.duration);
  const startIndex = targetIndex >= 0 ? targetIndex : media.length - 1;
  return media.slice(startIndex, startIndex + wanted).map((entry) => entry.uri);
}

async function probeHlsManifest(url = "", referer = "", depth = 0, options = {}) {
  const target = proxiedStreamUrl(url, referer);
  if (!target || depth > 1) return false;
  const timeoutMs = Math.max(250, Number(options.timeoutMs) || FALLBACK_PROBE_TIMEOUT_MS);
  const deadlineAt = Number(options.deadlineAt) || (Date.now() + timeoutMs);
  const remainingMs = Math.max(0, deadlineAt - Date.now());
  if (remainingMs < 150) return false;
  try {
    const response = await fetchPlaybackProbe(target, {
      cache: options.cacheMode || "no-store",
      credentials: "omit",
      priority: options.prefetchSegment ? "high" : "auto",
      ...(options.signal ? { signal: options.signal } : {})
    }, Math.min(timeoutMs, remainingMs), options.retry);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return false;
    }
    const receivedAt = Date.now();
    const manifest = await readPlaybackProbeText(response, deadlineAt);
    if (!manifest.includes("#EXTM3U")) return false;
    const childLines = hlsManifestMediaLines(manifest, options.startTime, 2);
    const childLine = childLines[0] || "";
    const childUrl = manifestChildUrl(childLine, url);
    if (!childUrl) return false;
    if (options.manifestOnly) return true;
    const isMasterPlaylist = /^#EXT-X-STREAM-INF:/mi.test(manifest);
    // Streamwish and Vidhide commonly use an opaque, extensionless URL for the
    // variant playlist. The HLS tags are authoritative; requiring `.m3u8` here
    // misclassifies that playlist as a media fragment and rejects a good source.
    if (isMasterPlaylist || /\.m3u8(?:$|[?#])/i.test(originalStreamUrlFromProxy(childUrl))) {
      return probeHlsManifest(childUrl, referer, depth + 1, { ...options, deadlineAt });
    }
    const childTimeout = deadlineAt ? Math.max(0, deadlineAt - Date.now()) : timeoutMs;
    if (childTimeout < 150) return false;
    const mediaUrls = childLines
      .map((line) => manifestChildUrl(line, url))
      .filter((line, index, values) => line && values.indexOf(line) === index);
    // The player of the TV app asks for the video itself and cannot be handed what this page
    // loads: knowing that the first part answers is enough.
    if (typeof onTv === "function" && onTv() && window.ZenkaiNative) {
      return probeMediaBytes(mediaUrls[0], referer, Math.min(timeoutMs, childTimeout), "no-store", {
        allowFullSegment: true, encryptedSegment: /^#EXT-X-KEY:METHOD=AES-128[,\r\n]/m.test(manifest),
        retry: options.retry, priority: options.prefetchSegment ? "high" : "auto", signal: options.signal, onBytes: options.onBytes
      });
    }
    const owner = typeof state !== "undefined" && (options.owner || state.activeEpisode?.episode)
      && /^#EXT-X-ENDLIST\s*$/m.test(manifest) && !/^#EXT-X-BYTERANGE/m.test(manifest)
      ? (options.owner || { show: state.activeShow, episode: state.activeEpisode.episode }) : null;
    // Prepared bytes wait for a click, but never past their own cache lifetime
    // or the verified source they belong to.
    const holdSeconds = options.owner?.prepared ? 80 : 10;
    let handoff, continuation, initPart, validated = false;
    const probes = mediaUrls.map((mediaUrl, index) => probeMediaBytes(
      mediaUrl,
      referer,
      Math.min(timeoutMs, childTimeout),
      options.cacheMode || "no-store",
      // A complete first fragment validates the same no-Range request shape
      // used by hls.js and warms the cache for immediate frame 1. The second
      // remains a 64 KB continuation check except for AnimeAV1 UPN, whose
      // media policy in probeMediaBytes still verifies every full fragment.
      {
        cacheCompleteSegment: index === 0, allowFullSegment: true,
        // A no-Range continuation (UPN) can be a second complete fragment.
        // probeMediaBytes excludes partial, private and stale responses.
        onVerified: owner ? entry => {
          if (index === 0) handoff = { ...owner, ...entry };
          else continuation = { ...owner, ...entry };
        } : null,
        encryptedSegment: /^#EXT-X-KEY:METHOD=AES-128[,\r\n]/m.test(manifest),
        retry: options.retry, priority: options.prefetchSegment ? "high" : "auto",
        signal: options.signal, onBytes: options.onBytes, holdSeconds
      }
    ));
    // The decoder also needs the initialization section of fragmented MP4.
    // Let the player reuse that small file while the media checks are in flight.
    const connection = globalThis.navigator?.connection;
    if (options.prefetchSegment && options.cacheMode === "default" && /^#EXT-X-ENDLIST\s*$/m.test(manifest)
      && !connection?.saveData && !/^(slow-)?2g$/.test(connection?.effectiveType || "")) {
      const maps = manifest.match(/^#EXT-X-MAP:.*$/gm);
      const init = maps?.length === 1 && /^#EXT-X-MAP:URI="(\/api\/source\?[^"\r\n]+)"\s*$/.exec(maps[0]);
      if (init) {
        void probeMediaBytes(init[1], referer, Math.min(timeoutMs, childTimeout), "default", {
          cacheCompleteSegment: true, maxBytes: 256 * 1024, signal: options.signal, onBytes: options.onBytes, holdSeconds,
          onVerified: owner ? entry => {
            initPart = { ...owner, ...entry };
            if (validated) offerVerifiedVodFragment(initPart);
          } : null
        }).catch(() => {});
      }
    }
    const results = await Promise.all(probes);
    const valid = results.length > 0 && results.every(Boolean);
    if (valid && handoff) {
      validated = true;
      offerVerifiedVodFragment(handoff);
      if (continuation) offerVerifiedVodFragment(continuation);
      if (initPart) offerVerifiedVodFragment(initPart);
      const policy = response.headers.get("cache-control") || "";
      const seconds = Number(policy.match(/(?:^|,)\s*max-age=(\d+)\b/i)?.[1]) - Number(response.headers.get("age") || 0);
      const key = new URL(target, location.origin);
      if (response.status === 200 && !response.redirected && !response.headers.has("content-range")
        && key.origin === location.origin && key.pathname === "/api/source"
        && /\bpublic\b/i.test(policy) && !/private|no-cache|no-store/i.test(policy) && seconds > 0
        && /^#EXTM3U\s/.test(manifest) && /#EXT-X-ENDLIST\s*$/.test(manifest)
        && !/^#EXT-X-(?:KEY|SESSION-KEY|STREAM-INF):/mi.test(manifest)) {
        offerVerifiedVodFragment({ ...owner, key: key.href, manifest, expires: receivedAt + Math.min(seconds, holdSeconds) * 1000 });
      }
    }
    return valid;
  } catch {
    return false;
  }
}

async function probePlayableFallback(resolved = {}, options = {}) {
  const url = resolved.url || "";
  if (!url || isBlockedPlaybackUrl(url)) return false;
  const timeoutMs = Math.max(250, Number(options.timeoutMs) || FALLBACK_PROBE_TIMEOUT_MS);
  const type = String(resolved.type || streamTypeFromUrl(url)).toLowerCase();
  if (type === "hls" || type.includes("mpegurl") || streamTypeFromUrl(url) === "hls") {
    return probeHlsManifest(url, resolved.mediaReferer || resolved.referer || "", 0, {
      timeoutMs,
      deadlineAt: options.deadlineAt || (options.timeoutMs ? Date.now() + timeoutMs : 0),
      cacheMode: options.cacheMode || "no-store",
      manifestOnly: Boolean(options.manifestOnly),
      retry: options.prefetchSegment && !options.manifestOnly ? { used: false } : null,
      startTime: Math.max(0, Number(options.startTime) || 0),
      signal: options.signal, onBytes: options.onBytes, owner: options.owner,
      prefetchSegment: Boolean(options.prefetchSegment)
    });
  }
  const referer = resolved.mediaReferer || resolved.referer || "";
  const needsContinuationProof = /(?:mp4upload|yourupload|youupload|streamtape)/i.test(
    originalStreamUrlFromProxy(url)
  );
  const probeScope = { signal: options.signal, onBytes: options.onBytes };
  const firstProbe = probeMediaBytes(url, referer, timeoutMs, options.cacheMode || "no-store", probeScope);
  if (!needsContinuationProof) return firstProbe;
  const continuationProbe = probeMediaBytes(
    url,
    referer,
    timeoutMs,
    options.cacheMode || "no-store",
    { rangeStart: 1024 * 1024, ...probeScope }
  );
  const results = await Promise.all([firstProbe, continuationProbe]);
  return results.every(Boolean);
}

async function readPlaybackProbeText(response, deadlineAt, maxBytes = 512 * 1024) {
  const remainingMs = Math.max(0, deadlineAt - Date.now());
  if (!remainingMs) {
    response.body?.cancel().catch(() => {});
    throw new Error("Playback probe deadline exceeded");
  }
  const reader = response.body?.getReader();
  let timer = 0;
  try {
    const read = async () => {
      if (!reader) {
        const text = await response.text();
        if (text.length > maxBytes) throw new Error("Playback probe body too large");
        return text;
      }
      const decoder = new TextDecoder();
      let text = "";
      let bytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) return text + decoder.decode();
        bytes += value.byteLength;
        if (bytes > maxBytes) throw new Error("Playback probe body too large");
        text += decoder.decode(value, { stream: true });
      }
    };
    return await Promise.race([
      read(),
      new Promise((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("Playback probe deadline exceeded")), remainingMs);
      })
    ]);
  } finally {
    if (timer) window.clearTimeout(timer);
    // A timed-out body must not hold up the fallback race while it is cancelled.
    if (reader) reader.cancel().catch(() => {});
  }
}

function persistVerifiedFallbackSource(episode, source, resolved, options = {}) {
  const verifiedAt = Date.now();
  const verifiedPlayable = options.verified !== false;
  const referer = resolved.mediaReferer || resolved.referer || source.referer || "";
  // Verification probes the media through /api/source so the upstream receives
  // its required Referer and the browser gets same-origin CORS headers. Keep
  // that exact route for playback; handing ArtPlayer the raw upstream URL can
  // pass the probe and then fail immediately in the real player.
  const playbackUrl = proxiedStreamUrl(resolved.url, referer);
  const verified = {
    ...source,
    // An address found in a server's page runs out. The page gives a new one.
    foundIn: source.videoUrl ? source.foundIn : source,
    label: String(source.label || "").replace(/\s*\(ads\)\s*$/i, ""),
    type: "direct",
    videoUrl: playbackUrl,
    externalUrl: "",
    embedUrl: "",
    iframeUrl: "",
    embed: "",
    streamResolver: null,
    resolver: null,
    referer,
    adWalled: false,
    verifiedPlayable,
    verifiedAt: verifiedPlayable ? verifiedAt : 0
  };
  let replaced = false;
  episode.sourceOptions = (episode.sourceOptions || []).map((candidate) => {
    const candidateId = candidate.id || candidate.sourceId || candidate.originalSourceId || candidate.source;
    if (candidateId !== source.id) return candidate;
    replaced = true;
    return { ...candidate, ...verified };
  });
  if (!replaced) episode.sourceOptions.push(verified);
  episode.sourceOptions = normalizeEpisodeSourceOptions(episode);
  if (verifiedPlayable) {
    const verifiedIds = Array.isArray(episode._verifiedFallbackSourceIds)
      ? episode._verifiedFallbackSourceIds
      : [];
    if (!verifiedIds.includes(source.id)) verifiedIds.push(source.id);
    episode._verifiedFallbackSourceIds = verifiedIds;
    if (!episode._verifiedFallbackSourceId || episode._failedSourceIds?.has(episode._verifiedFallbackSourceId)) {
      episode._verifiedFallbackSourceId = source.id;
    }
  }
  return getEpisodePlaybackSources(episode).find((candidate) => candidate.id === source.id) || verified;
}

function markPlaybackSourceVerified(episode, source) {
  if (!episode || !source?.id) return source;
  const verifiedAt = Date.now();
  episode.sourceOptions = (episode.sourceOptions || []).map((candidate) => (
    candidate.id === source.id
      ? { ...candidate, verifiedPlayable: true, verifiedAt }
      : candidate
  ));
  const verifiedIds = Array.isArray(episode._verifiedFallbackSourceIds)
    ? episode._verifiedFallbackSourceIds
    : [];
  if (!verifiedIds.includes(source.id)) verifiedIds.push(source.id);
  episode._verifiedFallbackSourceIds = verifiedIds;
  episode._verifiedFallbackSourceId = source.id;
  return getEpisodePlaybackSources(episode).find((candidate) => candidate.id === source.id) || source;
}

function verifyFallbackCandidate(episode, source, options = {}) {
  const key = `${source.id || fallbackSourceIdentity(source)}:verified`;
  const inFlight = episode._fallbackVerificationPromises instanceof Map
    ? episode._fallbackVerificationPromises
    : new Map();
  episode._fallbackVerificationPromises = inFlight;
  if (inFlight.has(key)) return inFlight.get(key);

  const verification = (async () => {
    const resolved = await inspectPlaybackSourceHealth(source, {
      ...options,
      startTime: Math.max(0, Number(getResumePosition(episode)) || 0)
    });
    if (!resolved?.url) return null;
    if (resolved.payload) {
      const subtitles = normalizeSubtitleTracks(resolved.payload);
      if (subtitles.length) episode.subtitles = subtitles;
    }
    return persistVerifiedFallbackSource(episode, source, resolved, { verified: true });
  })().finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, verification);
  return verification;
}

async function findVerifiedAdFreeFallbackSource(episode = {}, excludedMedia) {
  const playbackSources = getEpisodePlaybackSources(episode)
    .filter(source => !excludedMedia?.has(sourceDirectUrl(source)));
  const preferredIds = [
    episode._verifiedFallbackSourceId,
    ...(Array.isArray(episode._verifiedFallbackSourceIds) ? episode._verifiedFallbackSourceIds : []),
    ...playbackSources.filter((source) => source.verifiedPlayable).map((source) => source.id)
  ].filter((id, index, ids) => id && ids.indexOf(id) === index);
  const existing = preferredIds
    .map((id) => playbackSources.find((source) => source.id === id))
    .find((source) => (
      source?.verifiedPlayable
      && Date.now() - Number(source.verifiedAt || 0) < 90000
      && !episode._failedSourceIds?.has(source.id)
    ));
  if (existing) episode._verifiedFallbackSourceId = existing.id;
  if (existing) return existing;
  if (episode._verifiedFallbackPromise) return episode._verifiedFallbackPromise;

  episode._verifiedFallbackSourceId = "";
  const verification = (async () => {
    const candidates = playbackSources
      .filter((source) => !episode._failedSourceIds?.has(source.id))
      .filter(isAdFreeFallbackCandidate)
      .sort((a, b) => verifiedFallbackPreference(a) - verifiedFallbackPreference(b));
    const raceCandidates = pickFallbackRaceCandidates(candidates);
    const firstIds = new Set(raceCandidates.map((source) => source.id));
    const queue = [...raceCandidates, ...candidates.filter((source) => !firstIds.has(source.id))];
    const deadlineAt = Date.now() + RELIABLE_PLAYBACK_TOTAL_BUDGET_MS;
    let finished = false;
    const worker = async () => {
      while (!finished && queue.length && deadlineAt - Date.now() >= 250) {
        const source = queue.shift();
        const verified = await verifyFallbackCandidate(episode, source, {
          timeoutMs: Math.min(RELIABLE_PLAYBACK_PRIMARY_PROBE_MS, deadlineAt - Date.now()),
          deadlineAt
        }).catch(() => null);
        if (verified) {
          finished = true;
          return verified;
        }
      }
      return null;
    };
    const verified = await firstSuccessfulFallback(raceCandidates.map(() => worker()));
    finished = true;
    return verified;
  })().finally(() => {
    episode._verifiedFallbackPromise = null;
  });
  episode._verifiedFallbackPromise = verification;
  return verification;
}

function playbackSourceHealthKey(source = {}) {
  // Provider labels can differ for the same media. Keep the complete URLs and
  // referer in the key, but do not probe identical resources twice for two IDs.
  return JSON.stringify([
    sourceDirectUrl(source),
    source.externalUrl,
    source.streamResolver?.endpoint,
    fallbackReferer(source)
  ]);
}

function playbackUrlExpiresAt(value) {
  if (!value || !/[?&](?:url|exp|expires)=/i.test(value)) return Infinity;
  try {
    let url = new URL(value, location.origin);
    if (url.origin === location.origin && url.pathname === "/api/source" && url.searchParams.has("url")) {
      url = new URL(url.searchParams.get("url"));
    }
    let deadline = Infinity;
    for (const [key, stamp] of url.searchParams) {
      if (!/^(?:exp|expires)$/i.test(key) || !/^\d{10}(?:\d{3})?$/.test(stamp)) continue;
      deadline = Math.min(deadline, Number(stamp) * (stamp.length === 10 ? 1000 : 1));
    }
    return deadline;
  } catch { return Infinity; }
}

function hasFreshVerifiedPlaybackSource(source = {}) {
  return Boolean(
    source?.verifiedPlayable
    && Date.now() < playbackUrlExpiresAt(source.videoUrl)
    && Date.now() - Number(source.verifiedAt || 0) < PLAYBACK_SOURCE_HEALTH_OK_TTL_MS
  );
}

function inspectPlaybackSourceHealth(source = {}, options = {}) {
  const key = playbackSourceHealthKey(source);
  if (!key) return Promise.resolve(null);
  const now = Date.now();
  const cacheFailures = options.cacheFailures !== false;
  const cached = playbackSourceHealthCache.get(key);
  if (cached?.promise) {
    // A full recovery check must not inherit the short timeout of a fast-target
    // probe. Reuse a successful result, but retry once with the caller's longer
    // budget when that soft probe merely ran out of time.
    if (cached.soft && cacheFailures) {
      return cached.promise.then((resolved) => (
        resolved || inspectPlaybackSourceHealth(source, options)
      ));
    }
    return cached.promise;
  }
  if (cached && now < cached.expiresAt) return Promise.resolve(cached.ok ? cached.resolved : null);
  if (cached) playbackSourceHealthCache.delete(key);

  const timeoutMs = Math.max(350, Number(options.timeoutMs) || RELIABLE_PLAYBACK_PRIMARY_PROBE_MS);
  const deadlineAt = now + timeoutMs;
  const verification = (async () => {
    const resolved = await resolveFallbackCandidateToDirect(source, { timeoutMs });
    const expiresAt = playbackUrlExpiresAt(resolved?.url);
    const remainingMs = Math.max(0, deadlineAt - Date.now());
    const playable = Boolean(
      resolved?.url
      && expiresAt > Date.now()
      && remainingMs >= 150
      && await probePlayableFallback(resolved, {
        timeoutMs: remainingMs,
        deadlineAt,
        // Let the browser and Vercel reuse a successful VOD-manifest check when
        // the player requests that same URL immediately afterward.
        cacheMode: "default",
        startTime: Math.max(0, Number(options.startTime) || 0),
        prefetchSegment: Boolean(options.prefetchSegment),
        signal: options.signal, onBytes: options.onBytes, owner: options.owner,
        // A master playlist alone is not proof of playback: some providers
        // publish one while its media fragments are already gone. Every HLS
        // candidate must prove consecutive media segments before selection.
        manifestOnly: false
      })
      && expiresAt > Date.now()
    );
    playbackSourceHealthCache.set(key, {
      ok: playable,
      resolved: playable ? resolved : null,
      expiresAt: playable
        ? Math.min(Date.now() + PLAYBACK_SOURCE_HEALTH_OK_TTL_MS, expiresAt)
        : Date.now() + (cacheFailures ? PLAYBACK_SOURCE_HEALTH_FAIL_TTL_MS : 0)
    });
    if (expiresAt > Date.now() && (playable || cacheFailures)) recordPlaybackFamilyHealth(source, playable);
    return playable ? resolved : null;
  })().catch(() => {
    playbackSourceHealthCache.set(key, {
      ok: false,
      resolved: null,
      expiresAt: Date.now() + (cacheFailures ? PLAYBACK_SOURCE_HEALTH_FAIL_TTL_MS : 0)
    });
    if (cacheFailures) recordPlaybackFamilyHealth(source, false);
    return null;
  });

  playbackSourceHealthCache.set(key, {
    promise: verification,
    expiresAt: deadlineAt,
    soft: !cacheFailures
  });
  return verification;
}

async function verifyReliablePlaybackCandidate(episode, source, options = {}) {
  if (!episode || !source || !isAdFreeFallbackCandidate(source)) return null;
  if (hasFreshVerifiedPlaybackSource(source)) return source;
  const resolved = await inspectPlaybackSourceHealth(source, {
    ...options,
    cacheFailures: options.softFailure !== true,
    startTime: Math.max(0, Number(getResumePosition(episode)) || 0)
  });
  if (!resolved?.url) {
    if (source.id && options.softFailure !== true) {
      episode._failedSourceIds = episode._failedSourceIds || new Set();
      episode._failedSourceIds.add(source.id);
    }
    return null;
  }
  return persistVerifiedFallbackSource(episode, source, resolved, { verified: true });
}

async function prepareReliablePlaybackSource(show, episode, options = {}) {
  if (!show || !episode) return null;
  const mounted = mountedEpisodePlayback(show, episode);
  if (mounted) return mounted.source;
  if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) {
    return getSelectedEpisodeSource(episode);
  }
  const primaryOnly = Boolean(options.primaryOnly);
  const promiseKey = primaryOnly
    ? "_reliablePrimaryWarmPromise"
    : "_reliablePlaybackSourcePromise";
  if (!primaryOnly && episode._reliablePlaybackSourcePromise) {
    return episode._reliablePlaybackSourcePromise;
  }
  if (primaryOnly && episode._reliablePrimaryWarmPromise) {
    return episode._reliablePrimaryWarmPromise;
  }

  const preparation = (async () => {
    if (typeof ensureBackendReady === "function") await ensureBackendReady();
    const selectVerifiedSource = (source) => {
      // A warm-up can finish after another verified source has already mounted.
      const mounted = mountedEpisodePlayback(show, episode);
      if (mounted) return mounted.source;
      selectEpisodePlaybackSource(episode, source.id);
      return source;
    };
    const startedAt = Date.now();
    const totalBudgetMs = Math.max(900, Number(options.timeoutMs) || RELIABLE_PLAYBACK_TOTAL_BUDGET_MS);
    let deadlineAt = startedAt + totalBudgetMs;
    // Speculative checks may warm a success. Only an actual Play attempt
    // should remember a failure against this episode or provider.
    const softFailures = primaryOnly || Boolean(options.softFailures);
    // A Play click with an empty source list already has a primary lookup in
    // flight. Give it the same head start as a known primary before a fan-out.
    let pendingDiscovery = options.pendingDiscovery;
    let initialDiscovery;
    if (options.eagerBackups && !getEpisodePlaybackSources(episode).length) {
      // Pointerdown can own the same preparation that Play is about to join.
      if (!pendingDiscovery && options.seasonNumber != null) {
        pendingDiscovery = schedulePlaybackSourceOptions(show, episode, options.seasonNumber, { eagerFallbacks: true });
      }
      if (pendingDiscovery) {
        if (options.seasonNumber != null && !episode._failedSourceIds?.size) {
          initialDiscovery = sourceOptionsBackgroundLookups.get(playbackLookupKey(show, episode, options.seasonNumber));
        }
        await Promise.race([
          Promise.resolve(pendingDiscovery).catch(() => null),
          wait(RELIABLE_PLAYBACK_BACKUP_DELAY_MS)
        ]);
      }
    }
    const previousSelection = getSelectedEpisodeSource(episode);
    const availableSources = getEpisodePlaybackSources(episode)
      .filter(source => !options.excludedMedia?.has(sourceDirectUrl(source)))
      .filter((source) => !episode._failedSourceIds?.has(source.id))
      .filter(isAdFreeFallbackCandidate);
    const healthySources = availableSources.filter((source) => !hasRecentlyFailedPlaybackFamily(source));
    const requestedLanguage = typeof preferredWatchLanguageForEpisode === "function"
      ? preferredWatchLanguageForEpisode(show, episode)
      : episode._animeNeonRequestedLanguage || "sub";
    const spanishSources = requestedLanguage === "spanish"
      ? healthySources.filter((source) => source.languageVersion === "spanish")
      : [];
    const selectedSource = spanishSources.find((source) => source.id === previousSelection?.id)
      || spanishSources[0] || previousSelection;
    const compareCandidates = (a, b) => (
      (requestedLanguage === "spanish"
        ? Number(b.languageVersion === "spanish") - Number(a.languageVersion === "spanish")
        : 0)
      || verifiedFallbackPreference(a) - verifiedFallbackPreference(b)
    );
    const reliableFirst = (spanishSources.length ? spanishSources : healthySources)
      .filter(isFastPreferredPlaybackSource)
      .sort(compareCandidates);
    const needsPortableBackupRace = !isLocalPlaybackRelay()
      && reliableFirst.some((source) => fallbackSourceIdentity(source).toLowerCase().includes("voe"));
    // Preserve a requested Spanish track, then prefer compatible HLS. A failed
    // playlist or fragment still enters the existing bounded backup ladder.
    const hlsPrimary = reliableFirst.filter((source) => (
      source.type === "direct"
      && typeof isHlsSource === "function" && isHlsSource(source)
      && browserSupportsDeclaredCodec(source) !== false
      && (requestedLanguage !== "spanish" || source.languageVersion === "spanish")
    ));
    const upnPrimary = reliableFirst.filter((source) => (
      /upnshare|animeav1\.uns\.bio/i.test(`${source.id || ""} ${source.label || ""} ${source.provider || ""} ${source.externalUrl || ""} ${source.videoUrl || ""}`)
      && (requestedLanguage !== "spanish" || source.languageVersion === "spanish")
    ));
    const animeYTPrimary = typeof isAnimeYTSource === "function" ? reliableFirst.filter(isAnimeYTSource) : [];
    const primaryCandidates = hlsPrimary.length ? hlsPrimary : animeYTPrimary.length ? animeYTPrimary : upnPrimary.length ? upnPrimary : reliableFirst.length
      ? (needsPortableBackupRace
          ? [...reliableFirst, ...healthySources].sort(compareCandidates)
          : reliableFirst)
      : [selectedSource].filter((source) => (
          source
          && isAdFreeFallbackCandidate(source)
          && !hasRecentlyFailedPlaybackFamily(source)
          // MP4Upload/YourUpload can answer a tiny range and still collapse a
          // few seconds into playback. During an eager race, give the parallel
          // provider sweep a chance to supply a preferred segmented/resolver
          // source first. Progressive media remains available in the full
          // candidate race when it is genuinely the only option.
          && (!options.eagerBackups || isFastPreferredPlaybackSource(source))
        ));
    const uniquePrimaryCandidates = primaryCandidates.filter((source, index, sources) => {
      const key = source.id || fallbackSourceIdentity(source);
      return sources.findIndex((candidate) => (
        (candidate.id || fallbackSourceIdentity(candidate)) === key
      )) === index;
    });
    const initialCandidates = primaryOnly
      ? uniquePrimaryCandidates.slice(0, 1)
      : pickFallbackRaceCandidates(uniquePrimaryCandidates);
    const alreadyVerified = initialCandidates.find(hasFreshVerifiedPlaybackSource);
    if (alreadyVerified) {
      return selectVerifiedSource(alreadyVerified);
    }

    let primaryFinished = false;
    let backupLookup = null;
    const startBackups = () => {
      if (backupLookup) return backupLookup;
      // A runtime failure sweep can refresh an expired provider URL. Prefer it
      // over an older intent-warmup promise so this Play sees the replacement
      // source instead of requiring a second click.
      backupLookup = episode._playbackFailureFallbackPromise
        || episode._eagerFallbackLookupPromise
        || initialDiscovery
        || attachPlaybackFailureFallbacks(show, episode, {
          // This path runs only after a real Play intent and a slow/failing
          // primary. Bypass a stale provider miss once so a transient scraper
          // timeout cannot hide a healthy episode mirror.
          refreshProviderKeys: playbackRecoveryProviderKeys(episode)
        });
      return backupLookup;
    };

    if (!primaryOnly && options.eagerBackups && !initialCandidates.length) startBackups();

    // A fast/cached primary wins without touching the other providers. If its
    // media check is slow, prepare backups concurrently instead of waiting for a
    // multi-second player failure first.
    if (!primaryOnly) {
      const backupDelayMs = Math.max(0, startedAt + RELIABLE_PLAYBACK_BACKUP_DELAY_MS - Date.now());
      void wait(backupDelayMs).then(() => {
        if (!primaryFinished) return startBackups();
        return null;
      }).catch(() => {});
    }

    const primaryTimeout = Math.min(
      Math.max(350, Number(options.primaryProbeMs) || RELIABLE_PLAYBACK_PRIMARY_PROBE_MS),
      Math.max(350, deadlineAt - Date.now())
    );
    // The head start controls when backups compete, not the lifetime of a media
    // check. Aborting at 850ms discarded healthy cold sources and repeated work.
    let primaryVerificationBudget = primaryTimeout;
    if (softFailures) {
      primaryVerificationBudget = options.eagerBackups ? RELIABLE_PLAYBACK_PRIMARY_PROBE_MS
        : Math.min(RELIABLE_PLAYBACK_PRIMARY_PROBE_MS, Math.max(primaryTimeout, deadlineAt - Date.now()));
    }
    // A head start expiring opens the backup race. The original check can
    // still finish first, including while a slower backup is reading media.
    let resolvePreferred;
    const preferredReady = new Promise(resolve => { resolvePreferred = resolve; });
    const publishPreferred = source => {
      if (source && (requestedLanguage !== "spanish" || source.languageVersion === "spanish")) {
        resolvePreferred(source);
      }
    };
    const primaryResult = initialCandidates.length
      ? await Promise.race([
          firstSuccessfulFallback(initialCandidates.map((source) => (
            verifyReliablePlaybackCandidate(episode, source, {
              timeoutMs: primaryVerificationBudget,
              softFailure: softFailures,
              signal: options.signal, onBytes: options.onBytes, owner: options.owner,
              prefetchSegment: Boolean(options.prefetchSegment)
            })
          ))).then((source) => {
            publishPreferred(source);
            return { completed: true, source };
          }),
          wait(primaryTimeout).then(() => ({ completed: false, source: null }))
        ])
      : { completed: true, source: null };
    const verifiedPrimary = primaryResult.source;
    primaryFinished = true;
    if (verifiedPrimary) {
      return selectVerifiedSource(verifiedPrimary);
    }

    let failedPrimaryRefresh = null;
    if (primaryResult.completed && !softFailures) {
      episode._failedSourceIds = episode._failedSourceIds || new Set();
      initialCandidates.forEach((source) => {
        if (source.id) episode._failedSourceIds.add(source.id);
      });
      const failedProviderKeys = [...new Set(initialCandidates
        .map((source) => regularSourceProviderKey(source))
        .filter(Boolean))];
      if (!primaryOnly && failedProviderKeys.length) {
        // The first source list can be valid while its signed media URL has
        // expired. Refresh only the provider that just failed, clear its stale
        // health result, and verify the replacement during this same Play.
        failedPrimaryRefresh = refreshFailedPlaybackProviders(show, episode, failedProviderKeys);
        deadlineAt = Math.max(deadlineAt, Date.now() + RELIABLE_PLAYBACK_REFRESH_RECOVERY_MS);
      }
    }

    // Intent warming is deliberately primary-only. It verifies the exact
    // episode the user is viewing or pointing at without waking every backup
    // provider. A real Play attempt still runs the full fallback ladder.
    if (primaryOnly) return null;

    startBackups();
    const discoveryWaitMs = Math.min(
      failedPrimaryRefresh ? 2200 : (initialCandidates.length ? 650 : 2800),
      Math.max(0, deadlineAt - Date.now())
    );
    const hasReadyBackup = () => getEpisodePlaybackSources(episode).some((source) => (
      !options.excludedMedia?.has(sourceDirectUrl(source)) &&
      !episode._failedSourceIds?.has(source.id)
      && isAdFreeFallbackCandidate(source)
      && isFastPreferredPlaybackSource(source)
      && (!primaryResult.completed || !initialCandidates.some((initial) => initial.id === source.id))
    ));
    if (discoveryWaitMs > 0 && !hasReadyBackup()) {
      const backupReady = failedPrimaryRefresh || episode._playbackFailureFastPromise || backupLookup;
      const signals = [backupReady, wait(discoveryWaitMs)];
      if (pendingDiscovery) {
        // Verify a preferred source as soon as normal discovery supplies one.
        // An empty lookup must still give the backup providers their window.
        signals.push(Promise.resolve(pendingDiscovery).then(
          () => hasReadyBackup() ? undefined : backupReady,
          () => backupReady
        ));
      }
      const discovery = Promise.race(signals).then(() => null);
      const winner = await Promise.race([discovery, preferredReady]);
      if (winner && !episode._failedSourceIds?.has(winner.id)) return selectVerifiedSource(winner);
    }

    let remainingMs = Math.max(0, deadlineAt - Date.now());
    let verifiedBackup = null;
    const attemptedBackupKeys = new Set();
    // A provider can renew the URL without changing the source's display ID.
    const candidateKey = source => JSON.stringify([
      source.id, source.videoUrl, source.externalUrl, source.streamResolver?.endpoint, source.referer
    ]);
    const collectCandidates = () => getEpisodePlaybackSources(episode)
      .filter(source => !options.excludedMedia?.has(sourceDirectUrl(source)))
      .filter((source) => (
        !primaryResult.completed
        || failedPrimaryRefresh
        || !initialCandidates.some((initial) => initial.id === source.id)
      ))
      .filter((source) => !episode._failedSourceIds?.has(source.id))
      .filter(isAdFreeFallbackCandidate)
      .filter((source) => !attemptedBackupKeys.has(candidateKey(source)))
      .sort(compareCandidates);
    const verifyRace = async (pool, budgetMs, preferred = false) => {
      const raceCandidates = pickFallbackRaceCandidates(pool);
      if (!raceCandidates.length || budgetMs < 250) return null;
      const queuedKeys = new Set(raceCandidates.map(candidateKey));
      const queue = pool.filter((source) => {
        const key = candidateKey(source);
        if (queuedKeys.has(key)) return false;
        queuedKeys.add(key);
        return true;
      });
      const raceDeadline = Date.now() + budgetMs;
      let finished = false;
      // Refill a failed slot instead of dropping every mirror past the first
      // batch. Concurrency never exceeds the existing provider-diverse race.
      const workers = raceCandidates.map(async (first) => {
        let source = first;
        while (source && !finished) {
          const remaining = raceDeadline - Date.now();
          if (remaining < 250) break;
          attemptedBackupKeys.add(candidateKey(source));
          // A source discovered late can outlive the fast pass. The next pass
          // joins the in-flight check without fetching its media a second time.
          const timeoutMs = options.softFailures ? RELIABLE_PLAYBACK_PRIMARY_PROBE_MS
            : queue.length ? Math.min(remaining, RELIABLE_PLAYBACK_PRIMARY_PROBE_MS) : remaining;
          const verified = await verifyReliablePlaybackCandidate(episode, source, {
            timeoutMs,
            softFailure: Boolean(options.softFailures),
            prefetchSegment: Boolean(options.prefetchSegment && preferred && source === raceCandidates[0])
          }).catch(() => null);
          if (verified) {
            finished = true;
            return verified;
          }
          source = finished ? null : queue.shift();
        }
        return null;
      });
      try {
        const checked = firstSuccessfulFallback(workers);
        if (preferred) checked.then(publishPreferred);
        return await Promise.race([
          checked,
          preferredReady.then(source => episode._failedSourceIds?.has(source.id) ? checked : source),
          wait(budgetMs).then(() => null)
        ]);
      } finally {
        finished = true;
      }
    };
    const hasSpanishCandidate = (sources) => requestedLanguage === "spanish"
      && sources.some((source) => source.languageVersion === "spanish" && !hasRecentlyFailedPlaybackFamily(source));
    const findVerifiedSource = () => {
      const eligible = getEpisodePlaybackSources(episode).filter((source) => (
        !options.excludedMedia?.has(sourceDirectUrl(source)) &&
        !episode._failedSourceIds?.has(source.id)
        && isAdFreeFallbackCandidate(source)
      ));
      const preferSpanish = hasSpanishCandidate(eligible);
      return eligible.find((source) => (
        (!preferSpanish || source.languageVersion === "spanish") && hasFreshVerifiedPlaybackSource(source)
      ));
    };
    let awaitingFirstMedia = !softFailures && !initialCandidates.length && Boolean(pendingDiscovery);
    const verifyAvailableCandidates = async () => {
      const candidates = collectCandidates();
      // Discovery can use nearly all of the handoff deadline. Give the first
      // actual media batch one probe window, shared by all arriving mirrors.
      if (awaitingFirstMedia && candidates.length) {
        awaitingFirstMedia = false;
        deadlineAt = Math.max(deadlineAt, Date.now() + RELIABLE_PLAYBACK_PRIMARY_PROBE_MS);
      }
      remainingMs = Math.max(0, deadlineAt - Date.now());
      const spanishCandidateAvailable = hasSpanishCandidate(candidates);
      const completedVerification = findVerifiedSource();
      if (completedVerification) return completedVerification;
      const preferredCandidates = candidates.filter((source) => (
        (spanishCandidateAvailable ? source.languageVersion === "spanish" : isFastPreferredPlaybackSource(source))
        && !hasRecentlyFailedPlaybackFamily(source)
      ));
      const deferredCandidates = candidates.filter((source) => !preferredCandidates.includes(source));
      let verified = null;

      if (preferredCandidates.length && remainingMs >= 250) {
        // A segmented/resolver source gets the first bounded window. Progressive
        // mirrors still run when every preferred source fails, but a quick range
        // response from Streamtape or MP4Upload no longer outranks proven HLS.
        // A cold backup must resolve its URL and prove two byte ranges.
        const backupReserveMs = softFailures ? 1800 : Math.min(RELIABLE_PLAYBACK_PRIMARY_PROBE_MS, remainingMs / 2);
        const preferredBudgetMs = deferredCandidates.length
          ? Math.min(remainingMs, Math.max(900, remainingMs - backupReserveMs))
          : remainingMs;
        verified = await verifyRace(preferredCandidates, preferredBudgetMs, true);
        remainingMs = Math.max(0, deadlineAt - Date.now());
      }
      if (!verified && deferredCandidates.length && remainingMs >= 250) {
        verified = await verifyRace(deferredCandidates, remainingMs);
      } else if (!verified && !preferredCandidates.length && candidates.length && remainingMs >= 250) {
        verified = await verifyRace(candidates, remainingMs);
      }
      return verified;
    };

    verifiedBackup = await verifyAvailableCandidates();

    // Provider requests mutate sourceOptions as they settle. If the first
    // snapshot found nothing usable, keep watching the already-running lookup
    // and verify each newly-arrived candidate during this same Play. This does
    // not start another API request; it only consumes the in-flight result.
    if (!verifiedBackup && backupLookup) {
      let backupComplete = false;
      // The normal source lookup and the backup sweep can finish independently.
      // Keep the final Play attempt open for both within its existing deadline.
      const completion = Promise.allSettled([backupLookup, pendingDiscovery])
        .then(() => { backupComplete = true; });
      const lateDiscoveryBudgetMs = typeof RELIABLE_PLAYBACK_HANDOFF_WAIT_MS === "number"
        ? RELIABLE_PLAYBACK_HANDOFF_WAIT_MS
        : 3200;
      const lateDiscoveryDeadline = pendingDiscovery ? deadlineAt
        : Math.min(deadlineAt, Date.now() + lateDiscoveryBudgetMs);
      while (!verifiedBackup && Date.now() + 250 <= lateDiscoveryDeadline) {
        const tickMs = Math.min(250, Math.max(0, lateDiscoveryDeadline - Date.now()));
        await Promise.race([completion, wait(tickMs)]);
        verifiedBackup = await verifyAvailableCandidates();
        if (backupComplete) {
          // Discovery can finish while verifyAvailableCandidates() is reading
          // another provider's fragments. Its snapshot predates that arrival.
          if (!verifiedBackup && collectCandidates().length) {
            if (!softFailures) deadlineAt = Math.max(deadlineAt, Date.now() + RELIABLE_PLAYBACK_PRIMARY_PROBE_MS);
            verifiedBackup = await verifyAvailableCandidates();
          }
          break;
        }
      }
    }

    // An overlapping primary check can succeed during the final backup probe,
    // even when there is no time left to launch another check.
    verifiedBackup ||= findVerifiedSource();
    if (verifiedBackup) {
      return selectVerifiedSource(verifiedBackup);
    }

    // Never hand a source that just failed its live media check to the player.
    // Retry clears this short-lived result and performs a fresh provider sweep.
    return null;
  })().finally(() => {
    episode[promiseKey] = null;
  });

  episode[promiseKey] = preparation;
  return preparation;
}
