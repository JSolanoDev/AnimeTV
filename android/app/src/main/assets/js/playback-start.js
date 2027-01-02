// Starting a source, changing server, and the next episode.
// Part of client.js: same global scope, loaded before it, and only declarations.

function mountedEpisodePlayback(show, episode) {
  if (!show || !episode || typeof document === "undefined") return null;
  const frame = document.querySelector("#videoFrame");
  if (!frame?.dataset?.playbackKey) return null;
  const key = playbackSelectionKey(show, { ...(state.activeEpisode || {}), episode });
  if (frame.dataset.playbackKey !== key || key !== playbackSelectionKey()) return null;
  if (frame.dataset.playbackLanguage !== preferredWatchLanguageForEpisode(show, episode)) return null;

  const sourceId = frame.dataset.playbackSourceId;
  if (!sourceId || episode._failedSourceIds?.has(sourceId)) return null;
  if (episode.selectedSourceId && episode.selectedSourceId !== "auto" && episode.selectedSourceId !== sourceId) return null;
  const element = frame.querySelector("#animePlayerFrame, #animePlayer");
  const player = element?._zenkaiPlayerController || element;
  if (!player || player.error || player.playbackFailed) return null;
  // Catalog enrichment can rebuild sourceOptions while the mounted URL still works.
  const source = getEpisodePlaybackSources(episode).find((candidate) => candidate.id === sourceId)
    || (player._mountedPlaybackSource?.id === sourceId ? player._mountedPlaybackSource : null);
  return source ? { player, source } : null;
}

// ── Server picked by the viewer ─────────────────────────────────────────────
// Regular shows only. They play the first server that proves real media, and that
// order used to win over whatever the viewer had just pressed. The pick is kept
// apart from episode.selectedSourceId, which the automatic order writes too: it
// goes first until that server fails, and other episodes do not inherit it.
// The 18+ side already plays the selected source as it is and gets none of this.
function canPickServer(show = state.activeShow) {
  return Boolean(show) && !(typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show));
}

// A provider's ad page never plays on a regular show, so it is not offered. A
// server that failed is: pressing it checks that one again.
function pickableServers(episode) {
  return canPickServer()
    ? getEpisodePlaybackSources(episode).filter(isAdFreeFallbackCandidate)
    : getSourcePickerPlaybackSources(episode);
}

// An id ends in a hash of the server's address, and a provider that is asked again
// can answer with new addresses. Up to that last part it is the same server.
function findServer(sources, id) {
  const name = (value) => String(value).replace(/-n?\d+$/, "");
  const renewed = sources.filter((source) => name(source.id) === name(id));
  return sources.find((source) => source.id === id) || (renewed.length === 1 ? renewed[0] : null);
}

// The pick for the episode on screen, as its list has it now: null when there is none
// for this language, undefined when it is not listed any more. A rebuilt episode gets
// its servers again provider by provider: the search is given a moment to reach it.
async function viewerPickedSource(show, episode, lookupKey) {
  const picked = viewerServers.get(playbackSelectionKey());
  if (!picked || episode._failedSourceIds?.has(picked.id)
      || picked.language !== preferredWatchLanguageForEpisode(show, episode)) return null;
  const listed = () => findServer(getEpisodePlaybackSources(episode), picked.id);
  const searching = () => pendingSourceLookups.has(lookupKey) || sourceOptionsBackgroundLookups.has(lookupKey)
    || Boolean(episode._playbackFailureFallbackPromise) || episode._providerPlaybackRefreshPromises?.size > 0;
  const until = Date.now() + VIEWER_SERVER_LIST_MS;
  while (!listed() && searching() && Date.now() < until) await wait(100);
  const source = listed() || undefined;
  if (source) picked.id = source.id;
  return source;
}

async function checkViewerServer(episode, source, { timeoutMs = RELIABLE_PLAYBACK_HANDOFF_VERIFY_MS, softFailure = false } = {}) {
  const until = Date.now() + timeoutMs;
  const check = async (candidate, soft) => {
    const key = playbackSourceHealthKey(candidate);
    // The automatic order can be checking it right now, with less time than this.
    await playbackSourceHealthCache.get(key)?.promise;
    // The viewer asked for this one: an earlier miss must not answer for it, nor a
    // page's earlier hit, which is the address that has just failed.
    const known = playbackSourceHealthCache.get(key);
    if (known && !known.promise && (!known.ok || candidate !== source)) playbackSourceHealthCache.delete(key);
    return verifyReliablePlaybackCandidate(episode, candidate, {
      timeoutMs: Math.max(1, until - Date.now()), prefetchSegment: true, softFailure: soft
    });
  };
  try {
    return await check(source, softFailure || Boolean(source.foundIn))
      || (source.foundIn ? await check(source.foundIn, softFailure) : null);
  } catch {
    return null;
  }
}

function playerOnScreen() {
  return document.querySelector("#videoFrame #animePlayerFrame")?._zenkaiPlayerController || null;
}

// The TV has the episode: replacing the player would take the session with it.
function playerIsCasting() {
  try {
    return Boolean(document.querySelector("#videoFrame #animePlayerFrame")?.contentDocument?.querySelector(".ztv-is-casting"));
  } catch {
    return false;
  }
}

// What the "Server" row of the player's own menu offers.
// The app of the TV has the video in a player of its own, and says which server it has.
function viewerServerMenu(episode = state.activeEpisode?.episode, appSource = null) {
  const current = String(appSource ? appSource.id : document.querySelector("#videoFrame")?.dataset.playbackSourceId || "");
  const offered = pickableServers(episode);
  const playing = offered.find((source) => source.id === current) || appSource || playerOnScreen()?._mountedPlaybackSource;
  if (playing && !offered.includes(playing)) offered.unshift(playing);
  // The same video can be there twice: as a provider's page and as the address found in it.
  const media = (source) => originalStreamUrlFromProxy(sourceDirectUrl(source)) || source.externalUrl || source.id;
  const seen = new Set(playing ? [media(playing), playing.id] : []);
  const names = new Map();
  return {
    current,
    checking: viewerServerRequest?.sourceId || "",
    servers: offered
      .filter((source) => {
        const keys = [media(source), source.id];
        const repeated = keys.some((key) => seen.has(key));
        keys.forEach((key) => seen.add(key));
        return source === playing || !repeated;
      })
      .map((source) => {
        // Its page may carry ads; what plays here is only the video found in it.
        const label = String(source.label || "Server").replace(/\s*\(ads\)\s*$/i, "");
        const repeat = (names.get(label) || 0) + 1;
        names.set(label, repeat);
        return { id: source.id, label: repeat > 1 ? `${label} ${repeat}` : label };
      })
  };
}

// What the viewer was watching, where and how, for the player that replaces this one.
function playbackHandoff(show, episode, player) {
  return {
    show,
    sourceId: player._mountedPlaybackSource?.id,
    position: Number(player.currentTime) || player._startsAt || getResumePosition(episode),
    volume: player.volume,
    muted: player.muted,
    rate: player.playbackRate,
    subtitles: player.subtitleVisibility
  };
}

async function startViewerServer(show, episode, sourceId, handoff) {
  episode._failedSourceIds?.delete(sourceId);
  viewerServers.set(playbackSelectionKey(), {
    id: sourceId,
    language: preferredWatchLanguageForEpisode(show, episode),
    replaced: handoff?.sourceId
  });
  stopActivePlayback();
  if (handoff) activeRecoveryPositions.set(episode, handoff);
  try {
    await playActiveShow({ allowSourceLookup: false, restart: true });
  } finally {
    if (handoff && activeRecoveryPositions.get(episode) === handoff) activeRecoveryPositions.delete(episode);
    redrawSideSources(episode);
  }
}

// The list under the player keeps what it was drawn with: renewed servers, and which
// one failed, only show once it is drawn again. A recovery draws it when it is over,
// because until then the list goes without its filter.
function redrawSideSources(episode) {
  if (state.activeEpisode?.episode !== episode || episode._playbackFallbackPromptActive
    || !episodeList?.querySelector(".side-source-picker")) return;
  const place = episodeList.querySelector(".side-source-picker-list")?.scrollTop || 0;
  const controls = () => [...episodeList.querySelectorAll("button, select")];
  const focused = controls().indexOf(document.activeElement);
  const focusedId = focused >= 0 && document.activeElement.dataset.playerSource;
  renderSourcePickerInSidePanel();
  // A server by its name, whatever its new place and address; the others keep theirs.
  const rows = controls().map((node) => ({ id: node.dataset.playerSource || "", node }));
  (focusedId ? findServer(rows, focusedId) : rows[focused])?.node.focus({ preventScroll: true });
  if (place) episodeList.querySelector(".side-source-picker-list").scrollTop = place;
}

// A server pressed in one of the page's own lists, where no video is in view:
// playback starts again at once. Returns false on the 18+ side.
function playViewerServer(sourceId) {
  const show = state.activeShow;
  const episode = state.activeEpisode?.episode;
  if (!episode || !sourceId || !canPickServer(show)) return false;
  const mounted = mountedEpisodePlayback(show, episode);
  if (mounted?.source.id !== sourceId && playerIsCasting()) {
    showToast(playerWords("Stop casting to change the server.", "Deja de transmitir para cambiar de servidor."));
    return true;
  }
  state.playIntent = true;
  viewerServerRequest = null;
  // Pressed while the one before is still being started or replaced: what the viewer
  // was watching is waiting for that one.
  const waiting = activeRecoveryPositions.get(episode);
  const started = mounted?.source.id === sourceId
    ? playActiveShow()
    : startViewerServer(show, episode, sourceId, mounted
      ? playbackHandoff(show, episode, mounted.player)
      : waiting && { ...waiting, paused: false });
  Promise.resolve(started).catch(() => {});
  return true;
}

// A server pressed in the player's menu. The video on screen goes on while the new
// one is checked and is only replaced once that one has proved real media, so a
// dead server costs the viewer nothing.
async function switchViewerServer(sourceId) {
  const episode = state.activeEpisode?.episode;
  const player = playerOnScreen();
  if (!episode || !player || !canPickServer()) return;
  const source = findServer(pickableServers(episode), sourceId);
  if (source) sourceId = source.id;
  if (viewerServerRequest?.sourceId === sourceId) return;
  viewerServerRequest = null;
  const { current, servers } = viewerServerMenu(episode);
  if (sourceId === current || !source) {
    player.syncServers(sourceId === current ? "" : "That server is no longer available.");
    return;
  }

  const target = () => `${playbackSelectionKey()}|${preferredWatchLanguageForEpisode(state.activeShow, state.activeEpisode?.episode)}`;
  const request = { sourceId, target: target(), handoff: playbackHandoff(state.activeShow, episode, player), playing: !player.paused };
  viewerServerRequest = request;
  // Pressing another server, stopping, or another episode or language ends it.
  const wanted = () => viewerServerRequest === request && state.playIntent && request.target === target();
  const verified = await checkViewerServer(episode, source, { softFailure: true });
  const casting = playerIsCasting();
  // The automatic backup can have put this very server on meanwhile.
  const alreadyOn = () => Boolean(playerOnScreen())
    && document.querySelector("#videoFrame").dataset.playbackSourceId === sourceId;
  const replace = () => Boolean(verified) && !casting && wanted() && !alreadyOn();
  // Removing a fullscreen frame before the browser has left fullscreen can strand
  // mobile Chrome on a blank surface (see exitPlayerToSources).
  if (replace() && !(typeof playerKeepsFullscreen === "function" && playerKeepsFullscreen())) await exitApiFullscreenQuietly();
  if (viewerServerRequest !== request) return;
  const change = replace();
  viewerServerRequest = null;

  const onScreen = playerOnScreen();
  if (!change) {
    const name = servers.find((server) => server.id === sourceId)?.label || "That server";
    onScreen?.syncServers(!verified ? `${name} did not respond. This one keeps playing.`
      : casting ? "Stop casting to change the server." : "");
    return;
  }
  const show = state.activeShow;
  const live = state.activeEpisode.episode;
  await startViewerServer(show, live, sourceId, onScreen
    // Paused during the check: the viewer has gone, and the new one waits as well.
    ? { ...playbackHandoff(show, live, onScreen), paused: onScreen === player && request.playing && onScreen.paused }
    // The old server broke meanwhile: from where it stopped, with the settings it had.
    : { ...request.handoff, show, position: getResumePosition(live) || request.handoff.position });
}

function warmEpisodePlaybackIntent(show, episode, seasonNumber = 1, options = {}) {
  prefetchPlayerShell();
  if (!show || !episode) return Promise.resolve(null);
  const mounted = mountedEpisodePlayback(show, episode);
  if (mounted) return Promise.resolve(mounted.source);
  if (typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) {
    warmTopEpisodeSources(episode, 1);
    return Promise.resolve(getSelectedEpisodeSource(episode));
  }
  const eagerBackups = Boolean(options.eagerBackups);
  const promiseKey = eagerBackups ? "_playbackIntentEagerPromise" : "_playbackIntentWarmPromise";
  if (episode[promiseKey]) return episode[promiseKey];

  // Speculative callers may cancel between provider stages. Play never passes
  // a signal, so nothing here can stop a real start.
  const scope = { signal: options.signal, onBytes: options.onBytes, owner: options.owner };
  const stopped = () => Boolean(options.signal?.aborted);

  const warm = Promise.resolve()
    .then(async () => {
      if (!eagerBackups && shouldPreferHlsLookup(show, episode)) {
        if (!getEpisodePlaybackSources(episode).some((source) => isAnimeAv1Source(source) && isFastPreferredPlaybackSource(source))) {
          await attachAnimeAv1Sources(show, episode);
        }
        const primary = await prepareReliablePlaybackSource(show, episode, {
          ...scope,
          primaryOnly: true,
          timeoutMs: Math.max(900, Number(options.timeoutMs) || RELIABLE_PLAYBACK_PRIMARY_PROBE_MS),
          prefetchSegment: Boolean(options.prefetchSegment)
        });
        if (primary) return primary;
        if (stopped()) return null;
      }
      if (eagerBackups) {
        return prepareReliablePlaybackSource(show, episode, {
          eagerBackups: true,
          softFailures: true,
          seasonNumber,
          timeoutMs: Math.max(900, Number(options.timeoutMs) || RELIABLE_PLAYBACK_FAST_TARGET_MS),
          primaryProbeMs: Math.max(350, Number(options.primaryProbeMs) || RELIABLE_PLAYBACK_FAST_PRIMARY_MS),
          prefetchSegment: Boolean(options.prefetchSegment)
        });
      }
      if (typeof animeYTTarget === "function" && animeYTTarget(show, episode)) {
        const pending = attachAnimeYTSources(show, episode);
        await Promise.race([pending, wait(eagerBackups ? SOURCE_EAGER_FALLBACK_DELAY_MS : 2500)]);
        if (getEpisodePlaybackSources(episode).some((source) => isAnimeYTSource(source) && !hasRecentlyFailedPlaybackFamily(source))) {
          const primary = await prepareReliablePlaybackSource(show, episode, {
            ...scope,
            primaryOnly: true, timeoutMs: 1500, softFailures: true,
            prefetchSegment: Boolean(options.prefetchSegment)
          });
          if (primary) return primary;
        }
      }
      if (stopped()) return null;
      const language = preferredWatchLanguageForEpisode(show, episode);
      if (shouldPreferUpnShareLookup(show, episode) && isScraperEnabled("animeav1")) {
        await attachAnimeAv1Sources(show, episode);
        if (getEpisodePlaybackSources(episode).some((source) => (
          isAnimeAv1Source(source) && isFastPreferredPlaybackSource(source)
        ))) {
          warmTopEpisodeSources(episode, 1);
          return prepareReliablePlaybackSource(show, episode, {
            ...scope,
            primaryOnly: true,
            timeoutMs: Math.max(900, Number(options.timeoutMs) || RELIABLE_PLAYBACK_PRIMARY_PROBE_MS),
            prefetchSegment: Boolean(options.prefetchSegment)
          });
        }
      }
      let hasPrimary = getEpisodePlaybackSources(episode).some((source) => (
        isAnimeNeonSource(source)
        && (!source.languageVersion || source.languageVersion === language)
      ));
      if (!hasPrimary && isScraperEnabled("animeneon")) {
        await attachAnimeNeonSources(show, episode);
        hasPrimary = getEpisodePlaybackSources(episode).some(isAnimeNeonSource);
      }
      if (!hasPrimary && isScraperEnabled("animeav1")) {
        await attachAnimeAv1Sources(show, episode);
      }
      if (stopped()) return null;
      warmTopEpisodeSources(episode, 1);
      return prepareReliablePlaybackSource(show, episode, {
        ...scope,
        primaryOnly: true,
        timeoutMs: Math.max(900, Number(options.timeoutMs) || RELIABLE_PLAYBACK_PRIMARY_PROBE_MS),
        prefetchSegment: Boolean(options.prefetchSegment)
      });
    })
    .catch(() => null)
    .finally(() => {
      episode[promiseKey] = null;
    });
  episode[promiseKey] = warm;
  return warm;
}

function setupAdjacentEpisodeWarmup(player, show, episode, playbackContext) {
  if (!player || !show || !episode || !playbackContext) return;
  player._disposeAdjacentWarmup?.();
  let disposed = false;
  let warmupTimer = 0;
  let metadataPromise = null;
  let primaryVerificationStarted = false;
  let fallbackVerificationStarted = false;

  const adjacentTarget = () => {
    if (disposed || !isPlaybackAttemptCurrent(playbackContext, show, episode)) return null;
    const target = getEpisodeNavigationTargets().next;
    if (!target) return null;
    const seasons = getDetailSeasons(show);
    const season = seasons[target.seasonIndex];
    const nextEpisode = season?.episodes?.[target.episodeIndex];
    return season && nextEpisode ? { ...target, season, episode: nextEpisode } : null;
  };

  const warmMetadata = () => {
    if (metadataPromise) return metadataPromise;
    const target = adjacentTarget();
    if (!target) return Promise.resolve(null);
    const isAdultShow = typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show);
    const warmAlternative = () => Promise.resolve(typeof animeYTTarget === "function" && animeYTTarget(show, target.episode)
          ? attachAnimeYTSources(show, target.episode).then(() => {
              if (!getEpisodePlaybackSources(target.episode).some(isAnimeYTSource)) return attachAnimeNeonSources(show, target.episode);
              return target.episode;
            })
          : attachAnimeNeonSources(show, target.episode));
    metadataPromise = isAdultShow
      ? Promise.resolve(target.episode)
      : (shouldPreferHlsLookup(show, target.episode)
          ? attachAnimeAv1Sources(show, target.episode).then(() => {
              if (!adjacentTarget()) return null;
              if (getEpisodePlaybackSources(target.episode).some((source) => isAnimeAv1Source(source) && isFastPreferredPlaybackSource(source))) return target.episode;
              return warmAlternative();
            })
          : warmAlternative())
          .then(() => {
            if (!adjacentTarget()) return null;
            if (
              !getEpisodePlaybackSources(target.episode).some(source => isAnimeNeonSource(source) || (typeof isAnimeYTSource === "function" && isAnimeYTSource(source)))
              && isScraperEnabled("animeav1")
            ) {
              return attachAnimeAv1Sources(show, target.episode);
            }
            return target.episode;
          })
          .then(() => target.episode)
          .catch(() => null);
    return metadataPromise;
  };

  const verifyPrimary = () => {
    if (primaryVerificationStarted) return;
    const target = adjacentTarget();
    if (!target) return;
    const targetKey = playbackSelectionKey(show, {
      season: target.season,
      episode: target.episode,
      seasonIndex: target.seasonIndex,
      episodeIndex: target.episodeIndex
    });
    primaryVerificationStarted = true;
    Promise.resolve(warmMetadata())
      .then(() => {
        const currentTarget = adjacentTarget();
        const currentTargetKey = currentTarget
          ? playbackSelectionKey(show, {
              season: currentTarget.season,
              episode: currentTarget.episode,
              seasonIndex: currentTarget.seasonIndex,
              episodeIndex: currentTarget.episodeIndex
            })
          : "";
        if (!currentTarget || currentTargetKey !== targetKey || !hasWarmupHeadroom()) {
          primaryVerificationStarted = false;
          return null;
        }
        const { seasonNumber } = selectedSeasonIdentity(
          show,
          {
            season: target.season,
            episode: target.episode,
            seasonIndex: target.seasonIndex,
            episodeIndex: target.episodeIndex
          },
          target.seasonIndex
        );
        return warmEpisodePlaybackIntent(show, target.episode, seasonNumber, {
          timeoutMs: 8000,
          prefetchSegment: true
        }).then((source) => {
          if (!source) verifyNearTransition();
          return source;
        });
      })
      .catch(() => null);
  };

  const verifyNearTransition = () => {
    if (!hasWarmupHeadroom()) return;
    verifyPrimary();
    if (fallbackVerificationStarted) return;
    const target = adjacentTarget();
    if (!target) return;
    fallbackVerificationStarted = true;
    Promise.resolve(warmMetadata())
      .then(() => {
        if (adjacentTarget()?.episode !== target.episode || !hasWarmupHeadroom()) {
          fallbackVerificationStarted = false;
          return null;
        }
        return prepareReliablePlaybackSource(show, target.episode, { timeoutMs: 4500 });
      })
      .catch(() => null);
  };

  const hasWarmupHeadroom = () => {
    if (disposed || !isPlaybackAttemptCurrent(playbackContext, show, episode)) return false;
    const connection = navigator.connection;
    if (connection?.saveData || /^(slow-)?2g$/.test(connection?.effectiveType || "")) return false;
    const position = Number(player.currentTime || 0);
    let bufferedEnd = Number(player.bufferedEnd || 0);
    for (let i = 0; i < (player.buffered?.length || 0); i += 1) {
      if (player.buffered.start(i) <= position && player.buffered.end(i) >= position) {
        bufferedEnd = player.buffered.end(i);
        break;
      }
    }
    return bufferedEnd - position >= 12;
  };

  const onCanPlay = () => {
    warmupTimer = window.setTimeout(() => {
      if (!adjacentTarget()) return;
      warmMetadata();
      if (hasWarmupHeadroom()) verifyPrimary();
    }, 350);
  };

  const onTimeUpdate = () => {
    const duration = Number(player.duration || 0);
    const position = Number(player.currentTime || 0);
    if (!hasWarmupHeadroom()) return;
    verifyPrimary();
    if (duration > 0 && position > 0 && (duration - position <= 120 || position / duration >= 0.85)) {
      verifyNearTransition();
    }
  };
  player.addEventListener("canplay", onCanPlay, { once: true });
  player.addEventListener("timeupdate", onTimeUpdate);
  player._disposeAdjacentWarmup = () => {
    disposed = true;
    window.clearTimeout(warmupTimer);
    player.removeEventListener("canplay", onCanPlay);
    player.removeEventListener("timeupdate", onTimeUpdate);
  };
}

function adultReleaseMenu(episode, current) {
  let release = 0;
  const servers = [];
  for (const source of getEpisodePlaybackSources(episode)) {
    if (source.type !== "resolver") continue;
    const type = source.streamResolver?.type;
    if (type === "underhentai") servers.push({ id: source.id, label: "UnderHentai · MEGA " + (++release) });
    if (type === "veohentai") servers.push({ id: source.id, label: source.label || "VeoHentai" });
    if (type === "hentaiocean") servers.push({ id: source.id, label: "Hentai Ocean · Backup" });
  }
  return { current, servers: servers.filter(s => s.id === current || !episode._failedSourceIds?.has(s.id)) };
}

async function switchAdultRelease(show, episode, player, sourceId, adultPlayback = null) {
  const current = player._mountedPlaybackSource?.id;
  const directRetry = adultPlayback?.retryMedia ? { episode, id: sourceId, choice: adultPlayback } : null;
  const megaFallback = !directRetry && adultPlayback?.mega && (current === sourceId || adultPlayback.retryMega)
    ? { episode, id: sourceId, link: adultPlayback.mega } : null;
  if (state.activeShow !== show || state.activeEpisode?.episode !== episode || (current === sourceId && !megaFallback && !directRetry)
      || !adultReleaseMenu(episode, current).servers.some(server => server.id === sourceId)) return;
  const handoff = playbackHandoff(show, episode, player);
  stopActivePlayback();
  selectEpisodePlaybackSource(episode, sourceId);
  activeRecoveryPositions.set(episode, handoff);
  try {
    await playActiveShow({ restart: true, allowSourceLookup: false, preferMega: true, megaFallback, directRetry });
  } finally {
    if (activeRecoveryPositions.get(episode) === handoff) activeRecoveryPositions.delete(episode);
  }
}

function renderDirectVideoPlayer(frame, url, episode, playbackContext = null,
  selectedSource = getSelectedEpisodeSource(episode), megaLink = "", adultPlayback = null) {
  const streamType = streamTypeFromUrl(url);
  // The player is about to request an HLS manifest itself. A parallel no-store
  // probe cannot be reused and doubles /api/source work. A source that just
  // passed the live availability check needs only a warm connection here; the
  // iframe should own the first playback request.
  if (!megaLink && !adultPlayback) warmPlayableStream(url, {
    timeoutMs: 2000,
    preconnectOnly: streamType === "hls" || hasFreshVerifiedPlaybackSource(selectedSource)
  });
  const skipShow = state.activeShow;
  const skipShowKey = String(skipShow?.id || getShowKey(skipShow || {}));
  const skipEpisodeKey = episodeSkipKey(episode);
  const tracks = normalizeSubtitleTracks(episode);
  const preferences = getLanguagePreferences();
  const preferredTrack = tracks.find((track) => normalizeLanguagePreference(track.language || track.label) === preferences.subtitles);
  const spanishTrack = preferences.subtitles === "spanish-translated"
    ? null
    : preferredTrack || tracks.find((track) => isSpanishLanguage(track.language || track.label));
  const useApkPlayer = Boolean(megaLink || adultPlayback) || state.uiPreferences.playerEngine !== "native";
  const fit = state.uiPreferences.playerFit || "contain";
  const useNativeControls = !useApkPlayer && state.uiPreferences.playerInterface === "native";

  frame.innerHTML = `
    <div class="video-player-shell vidstream-player fit-${escapeHtml(fit)} ${useApkPlayer ? "is-artplayer-frame" : useNativeControls ? "is-iframe" : ""}" data-stream-type="${escapeHtml(streamType || "direct")}">
      <div class="vid-player-stage">
        ${useApkPlayer
          ? `<iframe id="animePlayerFrame" class="apk-video-frame" src="${escapeHtml(buildApkPlayerUrl(url, true, episode, selectedSource))}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" ${legacyIframeFullscreenAttribute()} referrerpolicy="no-referrer" title="ZenkaiTV video player"></iframe>`
          : `<video id="animePlayer" ${useNativeControls ? "controls" : ""} autoplay playsinline x-webkit-airplay="allow" crossorigin="anonymous">
              ${spanishTrack ? `<track kind="subtitles" srclang="es" label="Español" src="${escapeHtml(spanishTrack.url)}" default>` : ""}
            </video>`}
        ${useApkPlayer ? playerWaitLayer("is-over") + renderVidstreamTopbar(currentEpisodeLabel(), "", true) : `
          ${playerWaitLayer("vid-loader")}
          ${renderVidstreamTopbar(currentEpisodeLabel())}
          <div class="translated-caption" id="translatedCaption" hidden></div>
          <div class="subtitle-status" id="subtitleStatus">${streamType ? streamType.toUpperCase() : "Direct"} stream · Spanish subtitles preferred</div>
          ${useNativeControls ? "" : renderVidstreamControls()}
        `}
      </div>
      ${useApkPlayer ? "" : renderPlayerEpisodeActions(url)}
    </div>
    ${useApkPlayer ? renderPlayerEpisodeActions(url, { sourcesToggle: true }) : ""}
  `;
  frame.dataset.playbackKey = playbackContext?.key || playbackSelectionKey();
  frame.dataset.playbackSourceId = String(selectedSource?.id || "");
  frame.dataset.playbackLanguage = preferredWatchLanguageForEpisode(skipShow, episode);
  const shell = frame.querySelector(".vidstream-player");
  setPlayerCinema(shell, true);
  const iframe = frame.querySelector("#animePlayerFrame");
  if (megaLink) {
    iframe._zenkaiMegaLink = megaLink;
    if (megaPreparation?.link === megaLink && megaPreparation.show === skipShow) {
      iframe._zenkaiMegaStart = megaPreparation.reader;
      megaPreparation.reader = null;
    }
  }
  clearMegaPreparation();
  const handoff = activeRecoveryPositions.get(episode);
  const recoverySettings = handoff?.show === skipShow ? handoff : null;
  const player = useApkPlayer
    ? createApkPlayerController(iframe, {
        recovery: recoverySettings,
        skipSegments: () => episodeSkipSegmentsPayload(skipShow, episode),
        onBack: exitPlayerToSources,
        hasNext: () => Boolean(getEpisodeNavigationTargets().next),
        onNext: () => {
          if (!playAdjacentEpisode("next")) showToast(t("lastEpisode"));
        },
        onPrevious: () => {
          if (!playAdjacentEpisode("previous")) showToast(t("firstEpisode"));
        },
        ...(megaLink || adultPlayback ? {
          servers: () => {
            const menu = adultReleaseMenu(episode, selectedSource?.id);
            if (!adultPlayback) return menu;
            if (!adultPlayback.mega) menu.servers = menu.servers.filter(s => s.id !== menu.current);
            const ocean = adultPlayback.provider === "Hentai Ocean";
            if (ocean) menu.servers = menu.servers.filter(server => server.label !== "Hentai Ocean · Backup");
            menu.current = "adult-direct";
            const label = ["VeoHentai", "HentaiLA"].includes(adultPlayback.provider) ? adultPlayback.provider :
              ocean ? "Hentai Ocean" : "UnderHentai · " + adultPlayback.provider;
            menu.servers.unshift({ id: menu.current, label });
            return menu;
          },
          onServer: (sourceId) => { switchAdultRelease(skipShow, episode, player, sourceId, adultPlayback).catch(() => {}); }
        } : canPickServer(skipShow) ? {
          servers: () => viewerServerMenu(),
          onServer: (sourceId) => { switchViewerServer(sourceId).catch(() => {}); },
          onEpisodes: (wanted) => sendPlayerEpisodes(document.querySelector("#animePlayerFrame"), wanted),
          onEpisode: playPlayerEpisode,
          onReport: reportPlayerProblem
        } : {}),
        onResolution: (resolution) => {
          const status = document.querySelector("#subtitleStatus");
          if (status && resolution && state.uiPreferences.metadataDetail) {
            status.textContent = `${streamType ? streamType.toUpperCase() : "Direct"} stream · ${resolution}`;
          }
        },
        onArtworkFrame: (frameData) => {
          const { seasonNumber } = selectedSeasonIdentity(state.activeShow || {}, state.activeEpisode);
          saveCapturedEpisodeFrame(state.activeShow || {}, seasonNumber, episode, frameData?.dataUrl || "");
        }
      })
      : frame.querySelector("#animePlayer");

  if (useApkPlayer) {
    // Opening an episode can beat the one small /api/skip-times request. Deliver
    // the result to the already-mounted iframe as well as encoding cached values
    // in its URL, so the buttons work on the first click without delaying video.
    Promise.resolve(warmSkipTimes(skipShow, episode)).then(() => {
      const activeShowKey = String(state.activeShow?.id || getShowKey(state.activeShow || {}));
      if (activeShowKey !== skipShowKey || episodeSkipKey(state.activeEpisode?.episode) !== skipEpisodeKey) return;
      const liveFrame = frame.querySelector("#animePlayerFrame");
      postApkPlayerCommand(liveFrame, "segments", episodeSkipSegmentsPayload(skipShow, episode));
    }).catch(() => {});
  }
  if (iframe && player?.isApkPlayer) iframe._zenkaiPlayerController = player;
  if (player) player._mountedPlaybackSource = selectedSource;
  if (useApkPlayer && typeof liftPlayerWait === "function") liftPlayerWait(frame, player);
  // Apply the saved default volume (factory default is 10% so it's not jarring)
  if (player && !useApkPlayer) {
    const savedVol = Number(state.uiPreferences.defaultVolume ?? 0.1);
    player.volume = Math.min(1, Math.max(0, Number.isFinite(savedVol) ? savedVol : 0.1));
  }
  if (!useApkPlayer) {
    setupVideoSource(player, url).then(() => {
      const attempt = player?.play?.();
      if (attempt && typeof attempt.catch === "function") {
        attempt.catch(() => {
          if (!player) return;
          const startMutedAutoplay = () => {
            if (!player || !player.paused) return;
            player.muted = true;
            player.play().then(() => {
              const unmute = () => {
                player.muted = false;
                document.removeEventListener("pointerdown", unmute);
                document.removeEventListener("keydown", unmute);
              };
              document.addEventListener("pointerdown", unmute, { once: true });
              document.addEventListener("keydown", unmute, { once: true });
            }).catch(() => {
              frame.querySelector(".vid-loader")?.setAttribute("hidden", "");
              showToast(playerWords("Press play to start this episode.", "Pulsa reproducir para empezar el episodio."));
            });
          };

          if (player.readyState >= 2) {
            startMutedAutoplay();
          } else {
            const onCanPlay = () => {
              player.removeEventListener("canplay", onCanPlay);
              startMutedAutoplay();
            };
            player.addEventListener("canplay", onCanPlay);
          }
        });
      }
    }).catch((error) => {
      console.error("[VideoPlayer] Video source setup failed", { url, error });
    });
  }
  let recoveringPlayback = false;
  let lastPlaybackPosition = 0;
  player?.addEventListener("playing", () => {
    if (recoveringPlayback) return;
    if (playbackContext && !isPlaybackAttemptCurrent(playbackContext, skipShow, episode)) return;
    if (typeof smartPreload !== "undefined") smartPreload?.playPresented(playbackContext?.key);
    const activeSource = markPlaybackSourceVerified(
      episode,
      selectedSource || getSelectedEpisodeSource(episode)
    );
    if (activeSource) recordPlaybackFamilyHealth(activeSource, true);
  });
  player?.addEventListener("error", async () => {
    if (recoveringPlayback) return;
    if (playbackContext && !isPlaybackAttemptCurrent(playbackContext, skipShow, episode)) return;
    const activeEpisode = state.activeEpisode?.episode;
    const sameEpisode = activeEpisode === episode
      || Boolean(activeEpisode?.id && episode.id && activeEpisode.id === episode.id);
    const activeSource = getSelectedEpisodeSource(episode);
    if (!sameEpisode || (selectedSource?.id && activeSource?.id && selectedSource.id !== activeSource.id)) return;

    console.error("[VideoPlayer] Direct video playback failed", { streamType, episodeNumber: episode.number });

    if (episode._playbackFallbackPromptActive) return;

    // If the provider's direct delivery fails (for example an HLS CORS error),
    // keep this exact release and use its original player once, without a refetch.
    if (adultPlayback?.veoEmbed && !adultPlayback.nextDirect && activeSource?.streamResolver?.type === "veohentai") {
      recoveringPlayback = true;
      stopActivePlayback();
      episode.externalUrl = adultPlayback.veoEmbed;
      episode.externalType = "iframe";
      renderEmbeddedAniPubPlayer(skipShow, episode.externalUrl);
      return;
    }

    // Exhaust the other verified direct answers before using any MEGA link.
    if (adultPlayback?.nextDirect && activeSource) {
      recoveringPlayback = true;
      const next = await adultPlayback.nextDirect();
      if (playbackContext && !isPlaybackAttemptCurrent(playbackContext, skipShow, episode)) return;
      if (next) {
        await switchAdultRelease(skipShow, episode, player, next.id || activeSource.id,
          { ...next, retryMedia: Boolean(next.media), retryMega: !next.media });
        return;
      }
      recoveringPlayback = false;
    }
    if (adultPlayback?.mega && activeSource) {
      recoveringPlayback = true;
      await switchAdultRelease(skipShow, episode, player, activeSource.id, adultPlayback);
      return;
    }
    // Mark current source as failed
    if (activeSource) {
      episode._failedSourceIds = episode._failedSourceIds || new Set();
      episode._failedSourceIds.add(activeSource.id);
      playbackSourceHealthCache.delete(playbackSourceHealthKey(activeSource));
      recordPlaybackFamilyHealth(activeSource, false);
    }

    const isAdultShow = Boolean(
      typeof AdultMode !== "undefined"
      && AdultMode.isAdultContent(state.activeShow)
    );
    if (!isAdultShow) {
      recoveringPlayback = true;
      // A picked server that breaks does not go first again. The one it replaced was
      // playing a moment ago: the short way back, before a search that starts over.
      const pickKey = playbackSelectionKey();
      const brokenPick = viewerServers.get(pickKey);
      viewerServers.delete(pickKey);
      // What proved it a moment ago no longer counts when the viewer presses it again.
      episode.sourceOptions?.forEach((source) => { if (source.id === activeSource?.id) source.verifiedAt = 0; });
      const replacedSource = brokenPick?.replaced && brokenPick.id === activeSource?.id
        ? getEpisodePlaybackSources(episode).find((source) => (
          source.id === brokenPick.replaced && !episode._failedSourceIds.has(source.id)))
        : null;
      // A refresh can reissue the same failed progressive media under a new ID.
      // Keep exclusions local to this automatic handoff chain, never persist them.
      const excludedMedia = new Set(recoverySettings?.excludedMedia);
      const failedUrl = activeSource && sourceDirectUrl(activeSource);
      if (failedUrl) excludedMedia.add(failedUrl);
      const recovery = { show: skipShow, excludedMedia, position: Number(player.currentTime) || lastPlaybackPosition,
        volume: player.volume, muted: player.muted, rate: player.playbackRate, subtitles: player.subtitleVisibility,
        paused: recoverySettings?.paused && player.paused };
      // From now on: a server pressed in the list meanwhile takes it over.
      activeRecoveryPositions.set(episode, recovery);
      const settle = () => {
        if (activeRecoveryPositions.get(episode) === recovery) activeRecoveryPositions.delete(episode);
        episode._playbackFallbackPromptActive = false;
        redrawSideSources(episode);
      };
      episode._playbackFallbackPromptActive = true;
      try { saveWatchProgress(player, episode, { force: true }); }
      catch { console.warn("[VideoPlayer] Could not save the recovery resume point"); }
      if (_activeProgressPlayer?.player === player) _activeProgressPlayer = null;
      try {
        player?._disposeAdjacentWarmup?.();
        if (useApkPlayer) {
          player?.destroy?.();
          if (iframe) iframe._zenkaiPlayerController = null;
        } else if (player) {
          if (player._playerComponentInstance) player._playerComponentInstance.destroy();
          else player._animeTvHls?.destroy?.();
          player.pause();
          player.removeAttribute("src");
          player.load();
        }
      } catch { console.warn("[VideoPlayer] Failed player cleanup was incomplete"); }
      renderPlayerPopupMessage(
        frame,
        "Checking backup sources...",
        "The selected server is not responding. Preparing other available sources."
      );
      renderPlayerPopupMessage(
        frame,
        "Verifying an ad-free backup...",
        "Testing direct media sources and switching automatically."
      );

      const wayBack = replacedSource
        && await checkViewerServer(episode, replacedSource, { timeoutMs: 2800, softFailure: true });
      const verifiedFallback = wayBack || await findRuntimePlaybackFallback(skipShow, episode, activeSource, {
        excludedMedia,
        isCurrent: () => (!playbackContext || isPlaybackAttemptCurrent(playbackContext, skipShow, episode))
          && state.activeShow === skipShow
          && (state.activeEpisode?.episode === episode
            || Boolean(episode.id && state.activeEpisode?.episode?.id === episode.id))
      });

      if (playbackContext && !isPlaybackAttemptCurrent(playbackContext, skipShow, episode)) {
        settle();
        return;
      }

      const activeEpisode = state.activeEpisode?.episode;
      const stillActive = activeEpisode === episode
        || Boolean(activeEpisode?.id && episode.id && activeEpisode.id === episode.id);
      if (!stillActive) {
        settle();
        return;
      }

      if (verifiedFallback) {
        selectEpisodePlaybackSource(episode, verifiedFallback.id);
        episode._playbackFallbackPromptActive = false;
        if (wayBack) viewerServers.set(pickKey, { id: wayBack.id, language: brokenPick.language });
        showToast(wayBack ? "That server stopped responding. Back to the previous one."
          : "The current server is unavailable. Playing a verified backup.");
        // A media error can fire before the original playback promise releases
        // activePlaybackRun. Force a new attempt so automatic recovery cannot
        // silently reuse that completed run and wait for a second user click.
        // A disrupted video can lose its clock before the error arrives.
        // Keep this handoff local to the same episode and backup attempt.
        activeRecoveryPositions.set(episode, recovery);
        try {
          await playActiveShow({ allowSourceLookup: false, restart: true });
        } finally {
          settle();
        }
        return;
      }

      settle();
      episode._playbackFallbackPromptActive = false;
      renderPlaybackError(frame, episode, {
        title: "Playback source unavailable",
        message: "The current server did not respond and no verified ad-free backup is available for this episode. You can retry after a provider recovers."
      });
      return;
    }

    // Find if there is another source we haven't tried yet
    const allSources = getEpisodePlaybackSources(episode);
    const nextSource = allSources.find(s => !episode._failedSourceIds?.has(s.id));
    
    if (nextSource) {
      console.log(`[VideoPlayer] Source ${activeSource?.id || "unknown"} failed. Trying next source: ${nextSource.id} (${nextSource.label})`);
      showToast(playerWords(`This server failed. Trying ${nextSource.label}.`, `Este servidor falló. Probando ${nextSource.label}.`));
      episode.selectedSourceId = nextSource.id;
      if (megaLink || adultPlayback) playActiveShow({ restart: true, allowSourceLookup: false, preferMega: Boolean(megaLink) });
      else {
        state.preferredSource = nextSource.id;
        playActiveShow();
      }
      return;
    }
    
    if (isExternalIframeEpisode(episode)) {
      renderEmbeddedAniPubPlayer(state.activeShow || { title: "AniPub" }, episode.externalUrl);
      return;
    }
    renderPlaybackError(frame, episode);
  });
  const resumeAt = getResumePosition(episode);
  // An HLS player reports second 0 until it plays. Up to then its place is the one it
  // was told to start at, for the server that follows it and for what is saved.
  lastPlaybackPosition = resumeAt;
  if (player && canPickServer(skipShow)) player._startsAt = resumeAt;
  // The embedded player receives its resume point in the URL.
  if (player && !useApkPlayer && resumeAt) {
    player.addEventListener("loadedmetadata", () => {
      if (recoverySettings) {
        player.volume = recoverySettings.volume;
        player.muted = recoverySettings.muted;
        player.playbackRate = recoverySettings.rate;
      }
      if (resumeAt < (player.duration || resumeAt + 1) - 5) player.currentTime = resumeAt;
    }, { once: true });
  }
  // Progress is saved ~every 10s while playing (self-throttled), and forced on
  // pause / exit / completion so the resume point is never lost.
  player?.addEventListener("timeupdate", () => {
    if (recoveringPlayback) return;
    if (player.currentTime > 0 && Number.isFinite(player.currentTime)) {
      lastPlaybackPosition = player.currentTime;
      if (player._startsAt) player._startsAt = 0;
    }
    saveWatchProgress(player, episode);
    if (!useApkPlayer) captureNativeEpisodeFrame(player, episode);
  });
  player?.addEventListener("pause", () => {
    if (!recoveringPlayback) saveWatchProgress(player, episode, { force: true });
  });
  if (player) _activeProgressPlayer = { player, episode };
  setupAdjacentEpisodeWarmup(player, skipShow, episode, playbackContext);
  player?.addEventListener("ended", () => {
    if (recoveringPlayback) return;
    saveWatchProgress(player, episode, { force: true, completed: true });
    // The viewer said no to the next one, here or in Settings.
    if (player.stayAfterEnd || state.uiPreferences.autoplayNext === false) return;
    if (!playAdjacentEpisode("next")) showToast(t("lastEpisode"));
  }, { once: true });
  setupSpanishSubtitles(episode, tracks, player);
  if (!useApkPlayer) wireVidstreamControls(frame, player, episode, url, tracks);
  wirePlayerChrome(frame);
  refreshFocusables();
}

async function findRuntimePlaybackFallback(show, episode, activeSource, options = {}) {
  let finished = false;
  let deadline;
  const isCurrent = () => !finished && (!options.isCurrent || options.isCurrent());
  const recover = async () => {
    if (!isCurrent()) return null;
    // Keep the existing source ladder and verification; bound the entire chain,
    // including shared lookups/backend readiness that can outlive a step timeout.
    const fallbackLookup = Promise.resolve(attachPlaybackFailureFallbacks(show, episode, {
      refreshProviderKeys: playbackRecoveryProviderKeys(episode, activeSource)
    })).catch(() => null);
    const firstCandidateReady = Promise.resolve(episode._playbackFailureFastPromise || fallbackLookup).catch(() => null);
    const verification = { timeoutMs: 2800, excludedMedia: options.excludedMedia };
    let verified = await prepareReliablePlaybackSource(show, episode, verification);
    if (!isCurrent()) return null;
    if (!verified && !episode.playbackFailureFallbacksComplete) {
      await Promise.race([firstCandidateReady, wait(650)]);
      if (!isCurrent()) return null;
      verified = await prepareReliablePlaybackSource(show, episode, verification);
      if (!isCurrent()) return null;
    }
    if (!verified && !episode.playbackFailureFallbacksComplete) {
      await fallbackLookup;
      if (!isCurrent()) return null;
      verified = await findVerifiedAdFreeFallbackSource(episode, options.excludedMedia);
    }
    return isCurrent() && verified && !options.excludedMedia?.has(sourceDirectUrl(verified)) ? verified : null;
  };
  try {
    return await Promise.race([
      Promise.resolve().then(recover),
      new Promise((resolve) => {
        deadline = window.setTimeout(() => { finished = true; resolve(null); }, 15000);
      })
    ]);
  } catch {
    return null;
  } finally {
    finished = true;
    window.clearTimeout(deadline);
  }
}

// Full-screen playback-error overlay. The source action leaves cinema mode and
// opens the chooser in the visible episode side panel; Retry stays in place.
function renderPlaybackError(frame, episode, options = {}) {
  const title = playerWords(options.title || "This episode is not playing", "No se puede reproducir");
  const message = playerWords(options.message || "None of its servers is responding right now. Choose another one or try again.",
    "Ninguno de sus servidores responde ahora mismo. Elige otro o vuelve a intentarlo.");
  const sources = pickableServers(episode);
  const actionLabel = options.actionLabel || playerWords("Choose a server", "Elegir servidor");
  frame.innerHTML = `
    <div class="video-player-shell vidstream-player is-error">
      <div class="vid-player-stage">
        <div class="vid-error-overlay" role="alert">
          <div class="vid-error-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="2.5" y="4.5" width="19" height="13" rx="2.5"/><path d="M8 21h8M12 8v3.6M12 14.2v.1"/></svg></div>
          <strong class="vid-error-title">${escapeHtml(title)}</strong>
          <p class="vid-error-message">${escapeHtml(message)}</p>
          <div class="vid-error-actions">
            ${sources.length
              ? `<button class="external-play-button focusable" type="button" data-try-another>${escapeHtml(actionLabel)}</button>`
              : ""}
            <button class="vid-error-retry focusable" type="button" data-retry-episode>${playerWords("Try again", "Reintentar")}</button>
          </div>
        </div>
        ${renderVidstreamTopbar(currentEpisodeLabel())}
      </div>
      ${renderPlayerEpisodeActions("")}
    </div>
  `;
  const shell = frame.querySelector(".vidstream-player");
  setPlayerCinema(shell, true);
  // On phones it stands above the rows and is not pinned: show it.
  frame.closest?.(".watch-panel")?.scrollTo?.({ top: 0, behavior: "instant" });
  frame.querySelector("[data-try-another]")?.addEventListener("click", showSourcePickerPanel);
  frame.querySelector("[data-retry-episode]")?.addEventListener("click", () => {
    if (options.readinessFailure) {
      backendUnavailableUntil = 0;
      playActiveShow();
      return;
    }
    if (episode._failedSourceIds) episode._failedSourceIds.clear();
    for (const source of getEpisodePlaybackSources(episode)) {
      playbackSourceHealthCache.delete(playbackSourceHealthKey(source));
    }
    episode._playbackFallbackPromptActive = false;
    const show = state.activeShow;
    const isAdultShow = Boolean(typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show));
    if (!show || isAdultShow) {
      if (isAdultShow && options.retryResolverId) episode.selectedSourceId = options.retryResolverId;
      playActiveShow();
      return;
    }
    resetRegularEpisodeSourceResolution(show, episode);
    state.playIntent = true; // until the viewer leaves the player
    renderPlayerPopupMessage(
      frame,
      "Refreshing episode sources...",
      "Checking the current provider and verified backups again."
    );
    Promise.resolve(attachPlaybackFailureFallbacks(show, episode, {
      refreshProviderKeys: REGULAR_SOURCE_PROVIDER_KEYS
    })).then(() => {
      if (!state.playIntent || state.activeShow !== show || state.activeEpisode?.episode !== episode) return;
      return playActiveShow({ allowSourceLookup: false });
    }).catch(() => {
      if (!state.playIntent || state.activeShow !== show || state.activeEpisode?.episode !== episode) return;
      renderPlaybackError(frame, episode);
    });
  });
  frame.querySelector("[data-player-exit]")?.addEventListener("click", exitPlayerToSources);
  wirePlayerChrome(frame);
  refreshFocusables();
}

function playEpisodeByPosition(seasonIndex, episodeIndex) {
  const seasons = getDetailSeasons(state.activeShow || {});
  const season = seasons[seasonIndex];
  const episode = season?.episodes?.[episodeIndex];
  if (!season || !episode) return false;
  const wasCinema = document.body.classList.contains("player-cinema-open");
  stopActivePlayback();
  state.playIntent = true;                 // explicit: the user picked this episode
  state.activeSeasonIndex = seasonIndex;
  state.activeDetailTab = "episodes";
  state.activeEpisode = { season, episode, seasonIndex, episodeIndex };
  state.activeEpisodeUrl = getEpisodeUrl(episode);
  setEpisodeChunkIndex(state.activeShow, season, seasonIndex, Math.floor(episodeIndex / 100));
  if (episode._failedSourceIds) {
    episode._failedSourceIds.clear();
  }
  const { seasonNumber, seasonPart } = selectedSeasonIdentity(state.activeShow || {}, state.activeEpisode, seasonIndex);
  const episodeNumber = getCanonicalEpisodeNumber(episode, episodeIndex + 1);
  // replace, not navigate: the show already owns one history entry. Pushing
  // one per episode meant Back had to walk through every episode the viewer
  // had clicked before it would leave the show. The URL still updates, so
  // deep links and refresh are unaffected.
  appRouter()?.replace?.(episodePathForShow(state.activeShow, seasonNumber, episodeNumber, seasonPart), { silent: true });
  state.currentRouteInfo = appRouter()?.parsePath?.(location.pathname) || state.currentRouteInfo;
  updateRouteMeta(state.currentRouteInfo || {}, state.activeShow, { seasonNumber, episodeNumber });
  renderEpisodeList(state.activeShow);
  Promise.resolve(playActiveShow()).then(() => {
    if (wasCinema) {
      const shell = document.querySelector(".vidstream-player");
      if (shell) setPlayerCinema(shell, true);
    }
  });
  return true;
}

function playAdjacentEpisode(direction = "next") {
  const target = getEpisodeNavigationTargets()[direction];
  if (!target) return false;
  if (target.relatedShowId) {
    openShow(target.relatedShowId, { ...target, playIntent: true });
    return true;
  }
  return playEpisodeByPosition(target.seasonIndex, target.episodeIndex);
}

async function setupSpanishSubtitles(episode, tracks = [], media = null) {
  const status = document.querySelector("#subtitleStatus");
  const video = media || document.querySelector("#animePlayer");
  const caption = document.querySelector("#translatedCaption");
  if (!video || !caption || !status) return;
  const preferences = getLanguagePreferences();
  if (video.textTracks) {
    Array.from(video.textTracks || []).forEach((track) => {
      const language = normalizeLanguagePreference(track.language || track.label);
      track.mode = preferences.subtitles !== "none" && language === preferences.subtitles ? "showing" : "disabled";
    });
  }
  caption.hidden = true;
  caption.textContent = "";
  if (preferences.subtitles === "none") {
    status.textContent = "Subtitles off";
    return;
  }
  if (!tracks.length) {
    status.textContent = "No subtitle track connected";
    return;
  }

  const spanishTrack = tracks.find((track) => isSpanishLanguage(track.language || track.label));
  if (spanishTrack && preferences.subtitles !== "spanish-translated" && !video.isApkPlayer) {
    status.textContent = "Spanish subtitles available";
    return;
  }

  if (!state.uiPreferences.subtitleTranslation && preferences.subtitles === "spanish-translated") {
    status.textContent = "Subtitle translation disabled in Settings";
    return;
  }

  if (video._spanishSubListener) {
    video.removeEventListener("timeupdate", video._spanishSubListener);
    video._spanishSubListener = null;
  }

  const sourceTrack = tracks.find((track) => normalizeLanguagePreference(track.language || track.label) === "english") || tracks[0];
  status.textContent = `Translating ${languageName(sourceTrack.language) || "available"} subtitles to Spanish...`;
  try {
    const sourceText = await fetchSubtitleText(sourceTrack.url);
    const cues = parseSubtitleCues(sourceText);
    if (!cues.length) {
      status.textContent = "Subtitle file could not be read";
      return;
    }
    status.textContent = "Spanish live translation enabled";
    const translatedCueCache = new Map();
    const inFlightTranslations = new Set();
    
    const listener = async () => {
      const cue = cues.find((item) => video.currentTime >= item.start && video.currentTime <= item.end);
      if (!cue) {
        caption.hidden = true;
        caption.textContent = "";
        return;
      }
      caption.hidden = false;
      if (translatedCueCache.has(cue.key)) {
        caption.textContent = translatedCueCache.get(cue.key);
        return;
      }
      if (inFlightTranslations.has(cue.key)) {
        caption.textContent = cue.text;
        return;
      }
      inFlightTranslations.add(cue.key);
      caption.textContent = cue.text;
      try {
        const translated = await translateSubtitleLine(cue.text, sourceTrack.language || "en");
        translatedCueCache.set(cue.key, translated || cue.text);
        if (video.currentTime >= cue.start && video.currentTime <= cue.end) {
          caption.textContent = translated || cue.text;
        }
      } catch (err) {
        console.warn("Translation failed:", err);
      } finally {
        inFlightTranslations.delete(cue.key);
      }
    };
    
    video._spanishSubListener = listener;
    video.addEventListener("timeupdate", listener);
  } catch (error) {
    status.textContent = "Subtitle translation unavailable";
  }
}

async function fetchSubtitleText(url) {
  const resolved = resolveSourceEndpoint(url);
  try {
    const response = await fetchWithTimeout(resolved, { cache: "force-cache" }, 5000);
    if (response.ok) return response.text();
  } catch (error) {
    if (location.protocol === "file:") throw error;
  }
  const proxyUrl = `${LOCAL_SOURCE_PROXY_ENDPOINT}?url=${encodeURIComponent(resolved)}`;
  const proxied = await fetchWithTimeout(proxyUrl, { cache: "force-cache" }, 8000);
  if (!proxied.ok) throw new Error("Subtitle unavailable");
  return proxied.text();
}

function parseSubtitleCues(text) {
  const blocks = String(text || "")
    .replace(/^WEBVTT[^\n]*\n+/i, "")
    .split(/\n\s*\n/g);
  return blocks.map((block, index) => {
    const lines = block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) return null;
    const [startRaw, endRaw] = lines[timingIndex].split("-->").map((part) => part.trim().split(/\s+/)[0]);
    const textLines = lines.slice(timingIndex + 1)
      .map((line) => line.replace(/<[^>]+>/g, ""))
      .filter(Boolean);
    return {
      key: `${index}-${startRaw}`,
      start: parseSubtitleTime(startRaw),
      end: parseSubtitleTime(endRaw),
      text: textLines.join(" ")
    };
  }).filter((cue) => cue && cue.text && Number.isFinite(cue.start) && Number.isFinite(cue.end));
}

function parseSubtitleTime(value) {
  const parts = String(value || "").replace(",", ".").split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return Number(value);
}

async function translateSubtitleLine(text, from = "en") {
  const cacheKey = `${SUBTITLE_TRANSLATION_CACHE_PREFIX}${simpleHash(`${from}:es:${text}`)}`;
  const cached = localStorage.getItem(cacheKey);
  if (cached) return cached;
  const response = await fetchWithTimeout(TRANSLATE_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, from: from || "en", to: "es" })
  }, 8000);
  if (!response.ok) return text;
  const payload = await response.json();
  const translated = payload.translatedText || text;
  localStorage.setItem(cacheKey, translated);
  return translated;
}

// isSpanishLanguage, languageName, simpleHash are defined in js/utils.js




async function resolveNextAdultEpisodeSource(episode, failedSourceId = "") {
  if (failedSourceId) {
    episode._failedSourceIds = episode._failedSourceIds || new Set();
    episode._failedSourceIds.add(failedSourceId);
  }
  const nextSource = getEpisodePlaybackSources(episode).find((source) => (
    !episode._failedSourceIds?.has(source.id)
    && (
      (source.type === "resolver" && source.streamResolver?.endpoint)
      || (source.type === "iframe" && source.externalUrl)
      || (source.type === "direct" && source.videoUrl && !isBlockedPlaybackUrl(source.videoUrl))
    )
  ));
  if (!nextSource) return "";
  episode.selectedSourceId = nextSource.id;
  if (nextSource.type === "resolver") {
    episode.streamResolver = nextSource.streamResolver;
    return resolveEpisodeStream(episode);
  }
  if (nextSource.type === "iframe") {
    episode.streamResolver = null;
    episode.externalUrl = nextSource.externalUrl;
    episode.externalType = nextSource.externalType || "iframe";
    episode.locked = false;
    return "";
  }
  episode.streamResolver = null;
  episode.videoUrl = nextSource.videoUrl;
  episode.locked = false;
  state.activeEpisodeUrl = nextSource.videoUrl;
  return nextSource.videoUrl;
}

// Keep just the selected episode's resolver response in memory. Only the
// optional Fast Start setting allows a video transfer before pressing Play.
let megaPreparation = null;
// Keep the validated choices local to the current episode, outside the catalog.
const underHentaiPlayers = new WeakMap();

function veoPlaybackChoice(payload) {
  const veoEmbed = /^https:\/\/(?:hentaiplayer|nhplayer)\.com\/v\/[a-zA-Z0-9_-]+(?:\/e)?\/?$/.test(payload?.externalUrl)
    ? payload.externalUrl : "";
  if (payload?.nativePlayer === true && payload.provider === "HentaiLA") {
    const allowed = url => typeof url === "string" && /^https:\/\/octopusmanifest\.org\/[a-zA-Z0-9_./%-]+\.m3u8$/i.test(url);
    if (allowed(payload.videoUrl)) {
      const standard = { media: payload.videoUrl, provider: "HentaiLA", veoEmbed };
      // Prefer the full adaptive VP9 ladder only on decoders that support it.
      // A codec failure falls back to the standard master from this same episode.
      if (allowed(payload.vp9) && typeof MediaSource !== "undefined"
          && MediaSource.isTypeSupported?.('video/mp4; codecs="vp09.00.10.08"')) {
        return { ...standard, media: payload.vp9, nextDirect: async () => standard };
      }
      return standard;
    }
    return veoEmbed ? { veoEmbed } : null;
  }
  if (payload?.nativePlayer === true && typeof payload.videoUrl === "string") {
    try {
      const url = new URL(payload.videoUrl);
      if (/^https:\/\/(?:veohentai|hentaiplayer|nhplayer)\.com$/.test(url.origin)
          && !url.username && !url.password && !url.hash && /\.(?:m3u8|mp4|webm)$/i.test(url.pathname)) {
        return { media: url.href, provider: "VeoHentai", veoEmbed };
      }
    } catch { /* A bad media URL should not prevent the original embed from opening. */ }
  }
  return veoEmbed ? { veoEmbed } : null;
}

function underHentaiPlayerRequest(endpoint) {
  const url = new URL(endpoint, location.href);
  if (url.origin !== location.origin || url.pathname !== "/api/adult/underhentai/stream") return endpoint;
  url.searchParams.set("streamorigin", "direct");
  url.searchParams.set("preferDirect", "1");
  return url.href;
}

function underHentaiPlayerChoices(payload) {
  const first = payload?.sourceOptions?.[0];
  const provider = first?.provider;
  if (!["StreamOrigin", "LuluStream", "ZoPlayer", "KrakenFiles", "HentaiPlayer", "Hentai Ocean"].includes(provider)) return null;
  const mega = payload.sourceOptions.find(option => isUnderHentaiPlayerUrl(option?.externalUrl))?.externalUrl || "";
  let media = "";
  if (first.type === "direct" && first.videoUrl && first.videoUrl === payload.videoUrl) {
    try {
      const url = new URL(first.videoUrl, location.origin);
      if (provider === "StreamOrigin") {
        if (first.adFree === true && url.protocol === "https:" && !url.port && !url.username && !url.password && !url.hash
            && /^(?:[a-z0-9-]+\.)*streamorigin\.cc$/.test(url.hostname) && /\.(mp4|m3u8)$/i.test(url.pathname)) media = url.href;
      } else if (first.videoUrl.startsWith("/api/source?") && url.origin === location.origin && url.pathname === "/api/source") {
        const target = new URL(url.searchParams.get("url"));
        const ref = url.searchParams.get("refererHost");
        const valid = {
          "Hentai Ocean": ref === "hentaiocean.com" && /^w[12]\.hentaiocean\.com$/.test(target.hostname)
            && /^\/video\/(?:h264\/)?[^/]+\.mp4$/i.test(target.pathname),
          KrakenFiles: ref === "krakenfiles.com" && /(^|\.)krakencloud\.net$/.test(target.hostname) && /^\/play\/video\//.test(target.pathname),
          ZoPlayer: ref === "gupload.xyz" && target.hostname === ref && /\.m3u8$/i.test(target.pathname),
          LuluStream: ["luluvdo.com", "lulustream.com", "lplaygo.com"].includes(ref) && /\.m3u8$/i.test(target.pathname),
          HentaiPlayer: ref === "hentaiplayer.com" && /\.(mp4|m3u8)$/i.test(target.pathname)
        };
        if (valid[provider] && target.protocol === "https:" && !target.port && !target.username && !target.password && !target.hash) {
          media = first.videoUrl;
        }
      }
    } catch { /* Use the matching MEGA release instead. */ }
  }
  return media || mega ? { provider, media, mega } : null;
}

// Only after Play. Read a small prefix rather than trusting a fast HTML
// error page or a signed URL that expired after the server checked it.
async function probeAdultMedia(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2800);
  let reader;
  try {
    const hls = streamTypeFromUrl(url) === "hls";
    const response = await fetch(url, {
      signal: controller.signal, cache: "no-store", redirect: "error",
      referrerPolicy: "no-referrer", headers: hls ? {} : { Range: "bytes=0-1023" }
    });
    if (!response.ok || !response.body) return false;
    reader = response.body.getReader();
    const prefix = new Uint8Array(16);
    let size = 0;
    while (size < prefix.length) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, prefix.length - size);
      prefix.set(part, size);
      size += part.length;
    }
    const text = new TextDecoder().decode(prefix);
    return hls ? text.trimStart().startsWith("#EXTM3U") : /^(ftyp|styp|moov|mdat|free)$/.test(String.fromCharCode(...prefix.slice(4, 8)));
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    reader?.cancel().catch(() => {});
  }
}

// Race the episode's own releases, never adjacent episodes or a title search.
// The server checks direct media. Keep late answers for recovery, not a second lookup.
async function fetchUnderHentaiPlayback(endpoint, episode, signal, manual = false) {
  const primary = new URL(endpoint, location.href);
  const releases = new Map();
  const add = (value, id, ocean = false) => {
    if (!value) return;
    let url;
    try { url = new URL(value, location.href); } catch { return; }
    if (url.origin !== location.origin || url.username || url.password || url.hash) return;
    if (ocean) {
      if (url.pathname !== "/api/adult/hentaiocean/stream" || !url.searchParams.get("episode")) return;
    } else {
      if (url.pathname !== "/api/adult/underhentai/stream"
          || ["slug", "episode"].some(key => url.searchParams.get(key) !== primary.searchParams.get(key))) return;
      url = new URL(underHentaiPlayerRequest(url.href));
    }
    url.searchParams.sort();
    if (!releases.has(url.href)) releases.set(url.href, { id, ocean });
    else if (id) releases.get(url.href).id = id;
  };
  const oceanPrimary = primary.pathname === "/api/adult/hentaiocean/stream";
  add(endpoint, undefined, oceanPrimary);
  if (!manual) for (const source of episode.sourceOptions || []) {
    const resolver = source.streamResolver;
    if (episode._failedSourceIds?.has(source.id)) continue;
    if (resolver?.type === "underhentai" || resolver?.type === "hentaiocean") {
      add(resolver.endpoint, source.id, resolver.type === "hentaiocean");
    }
  }
  if (!releases.size || signal?.aborted) return null;
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const pending = new Set();
  const seen = new Set();
  const direct = [];
  let measuring = false;
  function enqueue(candidate) {
    if (!measuring) {
      direct.push(candidate);
      return;
    }
    const probe = probeAdultMedia(candidate.videoUrl).then(ok => {
      if (ok) direct.push(candidate);
    }).finally(() => pending.delete(probe));
    pending.add(probe);
  }
  let backup = null;
  let oceanEmbed = null;
  let timer = setTimeout(stop, 8000);
  for (const [url, release] of releases) {
    const task = fetch(url, { cache: "no-store", signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(payload => {
        if (!payload || controller.signal.aborted) return;
        if (release.ocean && (!payload.nativePlayer || payload.sourceOptions?.[0]?.provider !== "Hentai Ocean")) {
          // Retain the server's exact episode fallback when Ocean is the only provider.
          const slug = primary.searchParams.get("episode");
          if (oceanPrimary && /^[a-z0-9-]+$/.test(slug)
              && payload.externalUrl === "https://hentaiocean.com/embed/" + slug + "?la=1"
              && !episode.sourceOptions?.some(option => option.streamResolver?.type === "veohentai")) {
            oceanEmbed = { externalUrl: payload.externalUrl, externalType: "iframe" };
          }
          return;
        }
        const mega = !release.ocean && (isUnderHentaiPlayerUrl(payload.externalUrl) ? payload.externalUrl
          : payload.sourceOptions?.find(option => isUnderHentaiPlayerUrl(option?.externalUrl))?.externalUrl);
        if (mega && !backup) {
          backup = { link: mega, id: release.id, payload };
          // A dead mirror should not block a working backup for the full timeout.
          clearTimeout(timer);
          timer = setTimeout(stop, 2200);
        }
        const options = payload.sourceOptions || [];
        // The Ocean resolver already checked each MP4. Prefer hardware-friendly H.264
        // and keep compatible AV1 mirrors for recovery without an extra round trip.
        const candidates = release.ocean ? [...options].sort((a, b) =>
          Number(b.codec === "avc1") - Number(a.codec === "avc1")) : options;
        for (const option of candidates) {
          if (option.type !== "direct" || !option.videoUrl || seen.has(option.videoUrl)) continue;
          if (release.ocean && typeof browserSupportsDeclaredCodec === "function"
              && browserSupportsDeclaredCodec(option) === false) continue;
          const candidate = { ...payload, videoUrl: option.videoUrl, sourceOptions: [option] };
          if (!underHentaiPlayerChoices(candidate)?.media) continue;
          seen.add(option.videoUrl);
          enqueue({ ...candidate, releaseId: release.ocean ? undefined : release.id });
        }
      }).catch(() => {}).finally(() => {
        pending.delete(task);
        if (!pending.size) clearTimeout(timer);
      });
    pending.add(task);
  }

  async function next() {
    while (!direct.length && pending.size) await Promise.race(pending);
    if (signal?.aborted && !started) return null;
    const winner = direct.shift();
    if (!winner) {
      if (!backup) return oceanEmbed;
      if (!backup.payload.videoUrl) return { ...backup.payload, releaseId: backup.id };
      return { externalUrl: backup.link, releaseId: backup.id };
    }
    if (backup && winner.sourceOptions.length === 1) winner.sourceOptions.push({ externalUrl: backup.link });
    winner.nextDirect = async () => {
      const result = await next();
      if (!result) return null;
      const choice = underHentaiPlayerChoices(result);
      return choice?.media ? { ...choice, nextDirect: result.nextDirect, id: result.releaseId }
        : backup ? { mega: backup.link, id: backup.id } : null;
    };
    return winner;
  }
  let started = false;
  const result = await next();
  started = true;
  signal?.removeEventListener("abort", stop);
  if (result?.videoUrl && !oceanPrimary) {
    result.pickFastest = () => {
      measuring = true;
      for (const candidate of [result, ...direct.splice(0)]) enqueue(candidate);
      return next();
    };
  }
  return result;
}

let megaModulePromise;
function clearMegaPreparation() {
  const entry = megaPreparation;
  if (!entry) return;
  megaPreparation = null;
  clearTimeout(entry.timer);
  entry.controller.abort();
  entry.reader?.cancel();
}

function prepareSelectedMega(show, episode) {
  if (!episode || !show || state.activeShow !== show || state.playIntent || document.hidden
      || navigator.connection?.saveData || /^(slow-)?2g$/.test(navigator.connection?.effectiveType || "")
      || typeof AdultMode === "undefined" || !AdultMode.isEnabled() || !AdultMode.isAdultContent(show)) return;
  const resolver = getSelectedEpisodeSource(episode)?.streamResolver || episode.streamResolver;
  if (!["underhentai", "hentaiocean", "veohentai"].includes(resolver?.type) || !resolver.endpoint) return;
  let url;
  try { url = new URL(resolver.endpoint, location.href); } catch { return; }
  if (url.origin !== location.origin || url.pathname !== "/api/adult/" + resolver.type + "/stream") return;
  if (megaPreparation?.endpoint === url.href && megaPreparation.show === show) return;
  clearMegaPreparation();
  const entry = { endpoint: url.href, show, controller: new AbortController() };
  megaPreparation = entry;
  entry.timer = setTimeout(() => { if (megaPreparation === entry) clearMegaPreparation(); }, 60000);
  if (resolver.type === "veohentai") {
    // Resolve only the selected episode's public embed address. No third-party frame until Play.
    entry.payload = fetchWithTimeout(url.href, { cache: "default", signal: entry.controller.signal }, 9000)
      .then(response => response.ok ? response.json() : null).catch(() => null);
    return;
  }
  entry.payload = fetchUnderHentaiPlayback(entry.endpoint, episode, entry.controller.signal)
    .then(payload => (resolver.type === "hentaiocean" || isUnderHentaiPlayerUrl(payload?.externalUrl)
      || underHentaiPlayerChoices(payload)) ? payload : null)
    .catch(() => null);
  if (resolver.type !== "underhentai" || state.uiPreferences.megaFastStart !== true || getResumePosition(episode) > 0) return;
  entry.payload.then(async payload => {
    if (!payload || payload.videoUrl || megaPreparation !== entry || state.playIntent) return;
    const link = isUnderHentaiPlayerUrl(payload.externalUrl) ? payload.externalUrl : underHentaiPlayerChoices(payload)?.mega;
    if (!link) return;
    if (!window.ZenkaiMseSession) {
      megaModulePromise ||= loadExternalScript("/player/mse-session.js?v=1214")
        .catch(() => { megaModulePromise = null; });
      await megaModulePromise;
    }
    if (megaPreparation !== entry || state.playIntent || document.hidden || state.activeShow !== show
        || state.uiPreferences.megaFastStart !== true || !AdultMode.isEnabled() || navigator.connection?.saveData) return;
    entry.link = link;
    entry.reader = window.ZenkaiMseSession?.prepareMega(entry.link);
  }).catch(() => {});
}

async function selectedMegaPayload(endpoint) {
  const entry = megaPreparation;
  if (!entry) return null;
  if (entry.show !== state.activeShow || entry.endpoint !== new URL(endpoint, location.href).href) {
    clearMegaPreparation();
    return null;
  }
  const payload = await entry.payload;
  return entry === megaPreparation ? payload : null;
}

async function resolveEpisodeStream(episode, manual = false) {
  const endpoint = withAnime1vApiKey(episode?.streamResolver?.endpoint || "");
  if (!endpoint) return "";
  const resolverType = episode?.streamResolver?.type || "";
  if (resolverType === "veohentai" || resolverType === "underhentai" || resolverType === "hentaiocean") {
    underHentaiPlayers.delete(episode);
    episode.externalUrl = "";
    episode.externalType = "";
  }
  const selectedBeforeResolve = getSelectedEpisodeSource(episode);
  let resolverSourceId = selectedBeforeResolve?.type === "resolver" ? selectedBeforeResolve.id : (episode.selectedSourceId || "");
  try {
    let payload;
    if (resolverType === "veohentai") {
      payload = await selectedMegaPayload(endpoint);
      if (!payload) {
        const response = await fetchWithTimeout(endpoint, { cache: "default" }, 9000);
        payload = response.ok ? await response.json() : null;
      }
      const choice = veoPlaybackChoice(payload);
      if (!choice) return resolveNextAdultEpisodeSource(episode, resolverSourceId);
      episode.selectedSourceId = resolverSourceId;
      if (choice.media) {
        // The player owns the first media request. Do not proxy, probe or transcode.
        underHentaiPlayers.set(episode, choice);
      } else {
        episode.externalUrl = choice.veoEmbed;
        episode.externalType = "iframe";
      }
      episode.locked = false;
      return "";
    }
    const nativeRelease = resolverType === "underhentai" || resolverType === "hentaiocean";
    if (nativeRelease) {
      payload = (!manual && await selectedMegaPayload(endpoint)) || await fetchUnderHentaiPlayback(endpoint, episode, undefined, manual);
      if (!manual && payload?.pickFastest) payload = await payload.pickFastest();
      if (!payload) {
        // The automatic lookup already raced every matching native release.
        if (!manual) {
          episode._failedSourceIds ||= new Set();
          for (const option of episode.sourceOptions || []) {
            if (["underhentai", "hentaiocean"].includes(option.streamResolver?.type)) episode._failedSourceIds.add(option.id);
          }
        }
        return resolveNextAdultEpisodeSource(episode, resolverSourceId);
      }
      if (payload.releaseId) resolverSourceId = payload.releaseId;
    } else {
      const response = await fetch(endpoint, { cache: "no-store" });
      if (!response.ok) return "";
      payload = await response.json();
    }
    const candidateUrl = pickPlayableUrl(payload);
    let url = isBlockedPlaybackUrl(candidateUrl) ? "" : candidateUrl;
    const subtitles = normalizeSubtitleTracks(payload);
    if (subtitles.length) episode.subtitles = subtitles;
    if (payload.availableAudio?.length) episode.availableAudio = payload.availableAudio;
    if (payload.availableSubs?.length) episode.availableSubs = payload.availableSubs;
    if (payload.defaultAudio) episode.defaultAudio = payload.defaultAudio;
    if (payload.defaultSubs || payload.defaultSubtitles) episode.defaultSubs = payload.defaultSubs || payload.defaultSubtitles;
    if (payload.hasSpanishSubtitles !== undefined) episode.hasSpanishSubtitles = payload.hasSpanishSubtitles;
    if (payload.subtitleWarning) episode.subtitleWarning = payload.subtitleWarning;
    if (nativeRelease && payload.sourceOptions?.[0]?.provider) {
      const choices = underHentaiPlayerChoices(payload);
      if (!choices) return resolveNextAdultEpisodeSource(episode, resolverSourceId);
      if (resolverSourceId) episode.selectedSourceId = resolverSourceId;
      underHentaiPlayers.set(episode, { ...choices, nextDirect: payload.nextDirect });
      episode.locked = false;
      return "";
    }
    if (resolverType === "underhentai" && !url && isUnderHentaiPlayerUrl(payload.externalUrl)) {
      // Keep the release selected without adding a duplicate iframe option.
      if (resolverSourceId) episode.selectedSourceId = resolverSourceId;
      episode.externalUrl = payload.externalUrl;
      episode.externalType = "iframe";
      episode.locked = false;
      return "";
    }
    const resolvedPayloadSources = [
      ...(Array.isArray(payload.sourceOptions) ? payload.sourceOptions : []),
      ...(Array.isArray(payload.sources) ? payload.sources : []),
      ...(Array.isArray(payload.streams) ? payload.streams : []),
      ...(Array.isArray(payload.files) ? payload.files : [])
    ];
    const resolvedSources = normalizeEpisodeSourceOptions({
      ...episode,
      videoUrl: resolverType === "underhentai" ? "" : episode.videoUrl,
      sourceOptions: [
        ...(episode.sourceOptions || []),
        ...resolvedPayloadSources
      ]
    });
    if (resolvedSources.length) episode.sourceOptions = resolvedSources.filter((source) => !isBlockedPlaybackSource(source));
    if (!url && payload.externalUrl && !isBlockedPlaybackUrl(payload.externalUrl)) {
      episode.externalUrl = payload.externalUrl;
      episode.externalType = payload.externalType || "iframe";
      episode.locked = false;
      return "";
    }
    if (!url) {
      return resolverType === "underhentai"
        ? resolveNextAdultEpisodeSource(episode, resolverSourceId)
        : "";
    }
    if (resolverType === "underhentai") {
      const payloadSourceIds = new Set(resolvedPayloadSources.map((source) => source?.id).filter(Boolean));
      const failedSourceIds = episode._failedSourceIds || new Set();
      episode._failedSourceIds = failedSourceIds;
      if (resolverSourceId) failedSourceIds.add(resolverSourceId);
      const resolvedDirectSource = (episode.sourceOptions || []).find((source) => (
        payloadSourceIds.has(source.id)
        && source.type === "direct"
        && source.videoUrl
        && !failedSourceIds.has(source.id)
      ));
      if (!resolvedDirectSource) return resolveNextAdultEpisodeSource(episode, resolverSourceId);
      episode.selectedSourceId = resolvedDirectSource.id;
      episode.videoUrl = "";
      url = resolvedDirectSource.videoUrl;
    } else {
      episode.videoUrl = url;
    }
    episode.locked = false;
    state.activeEpisodeUrl = url;
    return url;
  } catch (error) {
    return resolverType === "underhentai" || resolverType === "hentaiocean" || resolverType === "veohentai"
      ? resolveNextAdultEpisodeSource(episode, resolverSourceId)
      : "";
  }
}

function isEmbedUrl(url) {
  // A resolver can return media on the same host that serves its embed pages.
  if (streamTypeFromUrl(url)) return false;
  return /youtube\.com\/embed|player\.vimeo\.com|\/embed(?:-video)?\/|animeav1\.com\/media\/|animeav1\.uns\.bio\/|lulu(?:vdo|stream)\.com\/(?:e|embed)\/|gupload\.xyz\/data\/e\//i.test(url);
}

function renderExternalPlaybackOption(show, externalUrl) {
  renderEmbeddedAniPubPlayer(show, externalUrl);
}

function isUnderHentaiPlayerUrl(value) {
  return /^https:\/\/mega\.nz\/embed\/[A-Za-z0-9_-]{8}#[A-Za-z0-9_-]{43}$/.test(value);
}

// An embed is a page of another site: never a script address, and never this site inside itself,
// which the sandbox would trust as its own.
function isForeignPage(value) {
  try {
    const url = new URL(value, location.href);
    return /^https?:$/.test(url.protocol) && url.origin !== location.origin;
  } catch {
    return false;
  }
}

function renderEmbeddedAniPubPlayer(show, externalUrl) {
  const frame = document.querySelector("#videoFrame");
  if (!isForeignPage(externalUrl) || isBlockedPlaybackUrl(externalUrl)) {
    renderPlaybackError(frame, state.activeEpisode?.episode || {}, {
      title: "Blocked playback source",
      message: "This host cannot be embedded. Choose another available source."
    });
    return;
  }
  const selected = state.activeEpisode;
  const episode = selected?.episode || {};
  const selectedSource = selected ? getSelectedEpisodeSource(episode) : null;
  const label = selected ? currentEpisodeLabel(selected) : getShowTitle(show);

  // Save an initial 1-second watch progress so this episode appears in Continue Watching instantly
  if (selected && episode) {
    const seasonObj = selected.season || {};
    const { seasonNumber } = selectedSeasonIdentity(show, selected);
    const episodeNumber = getCanonicalEpisodeNumber(episode, 1);
    const key = buildWatchKey(show, seasonNumber, episodeNumber);
    const map = getWatchMap();
    if (!map[key]) {
      recordWatchProgress({
        show,
        season: seasonNumber,
        episode: episodeNumber,
        positionSec: 1,
        durationSec: 1200,
        episodeTitle: episode.title || "",
        thumb: episodeThumb(episode, seasonObj, show),
        completed: false
      });
    }
  }
  const isAdultShow = show?.isAdult || show?.adult || false;
  const veo = isAdultShow && selectedSource?.streamResolver?.type === "veohentai";
  const backup = veo && adultReleaseMenu(episode, selectedSource.id).servers.find(s => s.id !== selectedSource.id);
  const backupButton = backup
    ? '<button type="button" class="focusable vid-icon-button" data-veo-backup title="Switch server" aria-label="Switch server">⇄</button>'
    : "";
  const nativeUnderPlayer = isAdultShow && isUnderHentaiPlayerUrl(externalUrl);
  const sandboxAttr = isAdultShow
    ? "allow-scripts allow-same-origin allow-forms allow-presentation"
    : "allow-scripts allow-same-origin allow-forms allow-presentation allow-popups allow-popups-to-escape-sandbox";

  frame.innerHTML = `
    <div class="embedded-player-container anipub-embedded vidstream-player is-iframe">
      <div class="vid-player-stage iframe-wrapper">
        <iframe
          id="anipubEmbeddedPlayer"
          class="embedded-iframe"
          src="${escapeHtml(externalUrl)}"
          frameborder="0"
          ${legacyIframeFullscreenAttribute()}
          allow="autoplay; fullscreen; picture-in-picture; encrypted-media; web-share"
          sandbox="${sandboxAttr}"
          referrerpolicy="no-referrer"
        ></iframe>
        <!-- The iframe stays sandboxed: we grant popups for regular shows so the embed host's
             player will actually run, but for adult shows we withhold them to block all redirects
             and popups entirely. -->
        ${renderVidstreamTopbar(label, backupButton)}
      </div>
      ${renderPlayerEpisodeActions("")}
    </div>
  `;

  const iframe = frame.querySelector("#anipubEmbeddedPlayer");
  const shell = frame.querySelector(".vidstream-player");

  document.body.classList.add("has-embedded-player");
  setPlayerCinema(shell, true);
  frame.querySelector("[data-player-exit]")?.addEventListener("click", exitPlayerToSources);
  frame.querySelector("[data-player-back]")?.addEventListener("click", () => showEpisodeListTab());

  frame.querySelector("[data-veo-backup]")?.addEventListener("click", () => {
    episode.externalUrl = "";
    episode.externalType = "";
    episode.streamResolver = null;
    selectEpisodePlaybackSource(episode, backup.id);
    playActiveShow({ restart: true, allowSourceLookup: false });
  });
  if (!veo && !nativeUnderPlayer) window.setTimeout(() => {
    const latest = getLanguagePreferences();
    applyAniPubPreferences(iframe, latest.audio, latest.subtitles);
  }, 1500);

  wirePlayerChrome(frame);
  refreshFocusables();
}

async function prepareIframeCast(frame) {
  const wrapper = frame?.querySelector(".iframe-wrapper");
  const iframe = frame?.querySelector("#anipubEmbeddedPlayer");
  if (!wrapper || !iframe) {
    showToast("Open the embedded player first, then use Cast.");
    return;
  }
  wrapper.querySelector(".iframe-cast-guide")?.remove();
  const guide = document.createElement("div");
  guide.className = "iframe-cast-guide";
  guide.innerHTML = `
    <div class="iframe-cast-icon" aria-hidden="true">▣</div>
    <div>
      <strong>Cast from this player</strong>
      <p>Use the Cast or fullscreen button inside the video controls when this server provides it.</p>
    </div>
    <button class="focusable" type="button" data-iframe-fullscreen>Fullscreen</button>
    <button class="focusable" type="button" data-iframe-guide-close>Done</button>
  `;
  wrapper.appendChild(guide);
  guide.querySelector("[data-iframe-fullscreen]")?.addEventListener("click", async () => {
    try {
      if (wrapper.requestFullscreen) await wrapper.requestFullscreen();
      showToast("Fullscreen ready. Use the player's Cast button if it appears.");
    } catch (error) {
      showToast("Fullscreen is blocked by this browser. Use the iframe controls directly.");
    }
  });
  guide.querySelector("[data-iframe-guide-close]")?.addEventListener("click", () => guide.remove());
  window.setTimeout(() => guide.remove(), 9000);
  refreshFocusables();
}

function applyAniPubPreferences(iframe, audioLang, subLang) {
  if (!iframe) return;

  try {
    const url = new URL(iframe.src);
    const audioCode = audioLang === "japanese" ? "ja" : audioLang === "spanish" ? "es" : "en";
    const subCode = subLang === "spanish" || subLang === "spanish-translated" ? "es" : subLang === "english" ? "en" : "";
    const audioParams = ["audio", "audio_lang", "lang", "language", "audio_track"];
    const subParams = ["sub", "subs", "subtitle", "subtitles", "sub_lang", "subtitle_lang"];

    audioParams.forEach((param) => {
      if (url.searchParams.has(param)) url.searchParams.set(param, audioCode);
    });

    subParams.forEach((param) => {
      if (subCode && url.searchParams.has(param)) url.searchParams.set(param, subCode);
      if (!subCode && url.searchParams.has(param)) url.searchParams.delete(param);
    });

    if (!audioParams.some((param) => url.searchParams.has(param))) {
      url.searchParams.set("audio_lang", audioCode);
    }
    if (subCode && !subParams.some((param) => url.searchParams.has(param))) {
      url.searchParams.set("sub_lang", subCode);
    }

    if (url.toString() !== iframe.src) iframe.src = url.toString();
  } catch (error) {
    // Some iframe URLs cannot be parsed or modified; the native player controls still work.
  }

  try {
    iframe.contentWindow?.postMessage({
      type: "setPreferences",
      audio: audioLang,
      subtitles: subLang
    }, "*");
  } catch (error) {
    // Cross-origin players may ignore preference messages.
  }
}
