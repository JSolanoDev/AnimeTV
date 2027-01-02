# Handoff (Claude <-> ChatGPT/Codex)

Read this first; update it before stopping. Rules live in AGENTS.md.

## v1217 · Only the code a page uses, one language at a time, and a strict list of what may run

- Code per page: `js/detail-artwork.js`, `player-page.js`, `playback.js` and `playback-start.js` are written in index.html as inert tags (`data-title-part`). `window.ZenkaiTitleParts()` loads them in order: at once on /anime, /watch and TV, otherwise on the first touch or key, or once the page is at rest. `openShow` waits for it. Code of the other parts must not call them while loading, and asks `typeof fn === "function"` first. `js/tv.js` is only written on TV.
- Languages: what index.html says itself is translated by `translatePage()` with `PAGE_WORDS_ES` (js/translations.js); single words with `pageWord()`. New text goes there, in `playerWords` or in `t()`.
- Security: script-src has no 'unsafe-inline'. Inline scripts go by hash and the CDN by exact file. `scripts/update-csp.mjs` writes the rule in vercel.json, gateway.mjs and animetv-server.js (the version bump runs it) and `scripts/test-csp.mjs` guards it. No onclick="" or onerror="" in markup: image failures are heard in one place, near the end of client.js. The nonce is only for the script Cloudflare injects: gateway.mjs adds a new one to each page it answers (/anime, /watch). Static pages have none, so there that script is refused (one line in the console, nothing else).

## v1215 · A TV that keeps up with the remote

- Movement (js/tv.js): arrows are walked one by one at a steady pace (`moveTvFocus`, `stepTv`), rows and page follow a spring (`glideOnTv`), and a frame of its own (`.tv-ring`) stays still while the row slides under it. The browser's focus waits until the remote rests (`restOnTv`): focusing costs 10-20 ms on a 2026 Hisense. Real presses are never dropped; OK walks the ones still waiting first (`endTvSteps`).
- Banner on TV: the picture on screen and its neighbours are layers painted beforehand (`readyTvPicture`, `showTvPicture`); changing title costs the GPU nothing. Worst frame 167 → 50 ms, no dark moment.
- Title page on TV: no blurred copy behind, no masks, no fade of the whole page. Blurring took up to 0.7 s per change. Resting on a card for 350 ms prepares its page (`warmTvTitle`): picture, episode names and stills. OK to a whole page: 2-3 s → about 0.5 s. `smallPicture` measures pictures without stopping the page.
- Everywhere: `bakedChainFor` picks the related rows before asking which catalog they belong to, and `_buildShowsByAniListId` keeps its map while the list and its ids are the same. The full catalog is merged and the Home shelves are written in steps before the swap (`mergeShowsInSteps`, `prepareDiscoverRails`).
- Start of the TV app: the app keeps its logo over the page until `ZenkaiNative.ready()` (`openTvScreen`); after 10 s it goes by itself. Older apps have no such call and behave as before.
- Measure on the set with a screen recording, not only with requestAnimationFrame, which also stops when the GPU is behind.

## v1214 · What the new player of the TV app needs, and a Continue Watching made for the remote

- The app 1.4 has its own player controls (Media3 1.9.5). Its source is a copy next to this repository, `AnimeTV-tv-app/android`, not yet in git. It talks to the page: the page opens an episode with `ZenkaiNative.playEpisode(json)` (`nativeEpisode` in client.js) and adds what it learns later with `episodeInfo(json)`. The app calls `ZenkaiPlayNext`, `ZenkaiReplaceSource` (a server failed), `ZenkaiServers` / `ZenkaiPickServer` (the server panel; the video goes on while the other one is checked) and `ZenkaiEpisodes` / `ZenkaiPlayEpisode` (the episode list over the picture, the same data as the web player's). Apps before 1.4 keep using `playTracked`.
- TV: cards of Continue Watching have no cross, no play button and no "Clear". Holding OK opens a panel (`openContinueMenu` in js/tv.js) with continue, from the start, details and remove.
- TV: opening a season or a range of episodes focuses its first episode (`goToFirstEpisode`). The on-screen Back, the season arrows and the "seen" marks of the rows are not shown there.
- Security: `renderEmbeddedAniPubPlayer` only frames pages of other sites (`isForeignPage`), and `withAnime1vApiKey` only adds the key for our own origin.

## v1213 · A page per anime for search engines, client.js in parts, and a TV layout

- `client.js` went from 30,055 to about 10,660 lines. 19 parts live in `js/` (mirrored in android), marked in client.js with `// @part`. They only declare; what must run once is in one block near the end of client.js. Tests read the whole app with `scripts/lib/app-source.mjs`; `scripts/check-app-parts.mjs` (in `npm run check`) guards the rule. This is for upkeep, not speed.
- `/anime/<slug>` and `/watch/<slug>/<episode>` leave the Worker with their own title, description, picture, canonical and JSON-LD (`ops/cloudflare/anime-page.mjs`). The facts are built into `seo/*.json` by `scripts/build-anime-pages.mjs` (4,425 pages, also added to the built sitemap). Anything unknown gets the plain app. `js/routes.js` writes the same title and canonical once the app runs.
- `_headers` groups `/seo/*` and `/js/*.js`, 56 rules out of 100.
- TV: everything that only a TV does is in `js/tv.js` and the last block of `styles.css`. The app on the set loads this web page, so it all arrives by publishing. Top menu, arrows by distance (`tvNext`), Back by layers (`closeTvLayer`), one row at a time, white focus without growing (growing cost 0.52 s of painting against 0.30), the whole name at the bottom when a card cuts it, nothing that moves by itself. Heavy catalog work waits for the remote to be still (`yieldToViewer`, `tvQuiet`).
- TV, measured on a Hisense with Android 12: worst frame on Home 783 → 83-150 ms, usual frame 17 ms. Measure with requestAnimationFrame, not with CDP tracing, which adds a 400 ms frame by itself. The logo waits for the hero and the first row (ceiling 4 s).
- TV, video: the title page prepares the likely episode at once (`smartPreload` is on for TVs, only that lane), and a check reads 64 KB instead of whole segments, because the app's own player asks for the video again. OK to picture: 7.3 s → 0.7-2 s.
- The app's Back arrives as an untrusted Escape on `document`, and the app closes if nobody calls preventDefault. An open select closes only by taking it out of the page and back.
- Releases: posters are cut less (`POSTER_CROP_LIMIT`), and the month stays stuck only while its own days are on screen.

## v1212 · Home opens lighter
- Hero and detail trailers wait for the first sign of a viewer (pointer, key, wheel, touch) or 8 s after `load`. YouTube's player cost about 7 MB and doubled long-task time on a computer (local, CPU x4: 2549 → 1215 ms). `someoneThere` in js/video-previews.js, covered by scripts/test-video-previews.mjs.
- Trailer shelf: `srcset` with YouTube's 640px WebP; the checked JPEG remains as the fallback. `imageDeliveryUrl` remembers its answers. Selected episode range has enough contrast (4.15 → 4.87).

## v1211 · The enhanced picture is seen, and has two levels

- In v1209 and v1210 the canvas was drawn BEHIND the video (Artplayer gives `.art-video` z-index 10): nothing changed on screen. Check this kind of thing with the pixels of a screenshot, on and off, not with the canvas size or the frame count.
- Natural (Upscale Denoise x2 VL) or Intense (Restore CNN M first, then the same, and more sharpening). Saved as natural / strong, with "-light" when the machine needed the small network (two slow counts in a row). On screen, sharper lines than the browser's: natural 6-13 %, intense 26-54 %. Two Restores in a row deform shapes.

## v1210 · The enhanced picture says what it does

- The options show the size it is drawing (`enhanceSize`) and a row to hold down that shows the video as it came (`holdToCompare`). The notice is said again when the size changes, as in full screen.

## v1209 · One options panel, enhanced picture, no repeated cards

- Player options: one panel (`.ztv-sheet`) for every screen. Artplayer's own settings are off (`setting: false`); the gear is `ztv-more`. Wide: floats over the bar by its button (`placeSheet`). Upright phone: rises over the whole page from a shadow root in the parent (`pageForSheet`), so its styles must keep "ztv-sheet" in the selector and not depend on `#player`.
- Cinema mode is gone (button, T key, `playerView`). `is-cinema` / `setPlayerCinema` stay: they are the normal player overlay.
- `player/enhance.js`: Anime4K v4 (Upscale Denoise x2 VL; Upscale x2 M for a slow machine, kept as "light") plus deband and a little sharpening, on WebGPU, drawn on a canvas over the video. Fetched only when turned on; off by default, never on phones or TV. Chosen by distance to the original over 12 real frames compressed again with H.264: 540p to 1080p, browser 33.5 dB, Restore + x2 M 33.2, x2 M 36.6, this one 37.1. At the size of the source it gains almost nothing (41.8 to 42.1). Measured on an RTX 3060 Ti only.
- Sound (`SOUND_MODES`): clear voices and night mode with Web Audio. Connecting a video is for good, and one from another site without CORS would go silent: `soundIsOpen` is asked first, and it waits for the audio context to run. Not on Safari or a TV.
- Continue Watching groups by the show an entry resolves to (`watchedWorkId`), and entries saved under a dead id move to the catalog row (`adoptMovedWatchEntries`): premieres opened from the calendar are `premiere-<anilistId>` until the catalog has them. Only with the full catalog and a single matching row.
- Servers measured at 0.97-1.60 Mbps for 1080p; the default is already among the best.

## v1208 · HTML reader and lighter opening

- cheerio is gone (10 npm audit warnings, and a hostile nested page hung it for 19 s). `lib/html.cjs` is a small reader with the same calls, on parse5 and css-select. `undici` is now a direct dependency: the container's network guard needs it. Node 20.19 or newer.
- Opening a show: answers that depend on the title are worked out once, not per episode (`usesContinuousGlobalEpisodeMap`, `jojoEntryScope`, `comparableImageUrl`, `episodeAirDateLabel`). In a list of 1100 episodes anything inside the loop counts.
- While details arrive, the list is redrawn only if it changed, and a slow phone waits longer between redraws (`redrawCost`). The rows read `drawn.seasons`, so a list left as it was still plays the newest episode data.

## v1207 · Season names, second pass

- "The Final-Boss" (joined by a hyphen) is not a final season. Test names with the real title from the catalog, not an invented one.
- Season numbers over 100 in artwork-map.json are years or ids: dropped on load and no longer written by resolve-from-offline-db.
- A started episode shows only what is left ("23 min left"); with the date it was cut off.

## v1206 · Opening, names, safety and the TV remote

- Opening a show freezes the page under it (`freezePage`); the browser's Back keeps the scroll (`keepScroll`). `posterColumns` in index.html sets --cols before the first paint.
- Names: "the Final Boss" is not a final season; a closing X, years, decimals and numbers over 20 are not seasons (js/season-normalization.js, js/anilist-metadata.js).
- Maintenance routes (`OWNER_ONLY_ROUTES`, gateway `isOwnerOnlyPath`) answer 404 to everybody but this computer. Before, /api/apply-update let any visitor overwrite server files. The local server only serves public files. CDN libraries carry integrity hashes: changing a version means changing its hash.
- CSP keeps 'unsafe-inline' on purpose: Cloudflare injects its own changing inline script.
- Cast: while the TV plays, the player is its remote (`mountCastRemote`, `syncCastRemote`). A reload rejoins its own episode through media.customData. Checked with scripts/browser-check-player-cast.mjs (simulated TV), not on a real one.
- Don't run npm ci while a local server is on (sharp's DLL is locked); use npm install.

## v1205 · Smoothness and the phone banner

- `.thumb-art` and `.release-poster` use content-visibility: auto. Before, 108 shimmers ran out of sight and every style pass was ~2.5x slower.
- fitScreens() measures the last Home row without its own trim; on desktop it changed that margin forever. Root font size is cached in rootFontSize().
- Rails are measured together and changed afterwards. Shelf pictures are worked out only for titles that reach a shelf. The Library starts with 32 cards on phones, 56 elsewhere.
- Nav tabs answer in the next frame (`is-going`), then the page renders. Phones no longer settle on a screen after scrolling.
- Phone banner: picture from side to side, shade only downwards, swipe to change title.
- Known: on a desktop load the banner still moves once, when --cols is set (already so in v1204).

## v1204 · Desktop carousel and catalog polish

Above 760px the carousel keeps all eight 16:9 thumbnails, including in short desktop windows. Smaller screens keep bars. The desktop strip reserves space for the sound control. Includes the changes below.

Spacing: fitScreens() no longer spreads the free height of a window as gaps. mostAir() is the limit, 0 on phones and 16px above 760px.

## v1203 - Poster contrast

Removed the shared poster gradient and the adult rail overrides. Keep contrast on the badges and weekly numerals. The loading shimmer still uses its own pseudo-element.

## v1202 · Adult library and releases

- The adult calendar opens on the full year. It shares the Library filter button, active count, motion preferences and remote Back behavior. The regular calendar keeps its tabs.
- Changing catalogs clears the filter controls, search answer and backdrop. Adult queries stay local. Catalog artwork lookups still use title metadata.
- Web and Android assets match. Checked desktop and mobile layouts in Chrome with fixtures, including catalog failure and retry. No live playback or physical TV test.

## v1201 · Ya lo vi, filters and dropdowns (NOT published)

- "Ya lo vi": button on every title (marks the season on screen, with Undo) and a check on every episode (key W). Made in AnimeTV-app-polish and joined here.
- Library filters always start hidden; the button shows how many are on. This and the dropdown design exist only in this folder, not in AnimeTV-app-polish.
- Every <select> uses `appearance: base-select` where the browser has it, and the native list elsewhere. The minifier drops `@starting-style`: use keyframes. Enter opens a focused dropdown; an open one keeps its own keys.
- merge.mjs also joins two additions at the end of the same file.

## v1200 · app-polish joined with the published version

Everything from AnimeTV-app-polish (v1200: episodes inside the full screen player, What is new, Feedback, poster recovery, season headings) on top of v1190. Kept from v1190, because app-polish never had them: adult charts, HentaiLA sources, direct WebVTT captions and the 44px touch targets of the player.

ZenkaiTV Deploy has "Unir otra versión" (tools/deploy/merge.mjs). It brings another worktree in as pending changes, including uncommitted ones, and only reads that folder. When both sides changed the same lines differently it changes nothing and names the files. It remembers what it took, so the next union from that folder only brings what is new.

## Release app and public docs (no site change)

- `ZenkaiTV-Deploy.exe` starts `tools/deploy/server.mjs`, a local window over `engine.mjs`. It commits, rebases, mirrors Android, bumps the version, runs the gates, pushes to main and follows `cloudflare-production.yml`. Anything that fails before the push is undone. Tests: `npm run test:deploy` (throwaway repos, fake GitHub and site).
- The `.exe` is only a launcher: rebuild it only when `launcher/Launcher.cs` changes. Not yet run on a real Windows machine.
- README, changelog, deployment guide, issue forms and banner rewritten for the current app. README pictures come from `install/`, so refreshing those refreshes the README.
- `deploy-vercel.*` still targets the old Vercel project; production is Cloudflare.

## v1190 · Local home parity

Integrated the v1189 app-polish preview on port 4310, including NewEpisodes, video previews, and the original responsive fit, logo, title and card styles. Both catalogs use the local home sizing. Keep the separate adult charts, source matches, v16 catalog cache and v1185 player fixes. The app-polish worktree remains independent.

## v1185 · Direct WebVTT captions

Handle standalone .vtt language tracks with Artplayer on matched HLS releases. Leaving hls.js to request these as playlists caused a fatal parsing error. On a sample, both standard and VP9 reached readyState 4 with the Spanish caption loaded. No playlist or video rewriting.

## v1184 · Web release

Integrated the app-polish changes up to v1183, the newer catalog artwork and the Android asset mirror. Home now shares the same dark palette, poster breakpoints, typography and navigation across modes. In adult mode the weekly and all-time charts come from VeoHentai, with one card per series and links to the ranked episodes. A failed chart request can be retried. The 18+ confirmation remains in place.

The public HLS lookup is restricted to 240 episode matches. The provider may change availability. The existing embedded option remains available where supplied. Another 58 series were linked to their matching catalog entries. Keep the adult catalog cache at v16 or higher. Player error strings and timer must be ready before the initial missing-source check.

## Historical V3 notes (v1172)
## V3 (v1172, local only, not committed or deployed)

Same look as the v1108 polish round (top bar on wide screens, purple accent, category rows on Home), which is also still uncommitted.

- **Video previews** (`js/video-previews.js`): official AniList trailers, muted, on the hero, the detail page and on card hover, plus a Trailers row. YouTube no-cookie embeds driven by postMessage. Videos whose owner forbids embedding (errors 100/101/150) are remembered and skipped. Off in adult mode, with reduced motion, and through Settings > Video previews. Trailer lookups: a failed request is never stored as "no trailer"; "none" expires after 7 days.
- **Player**: violet accent, Spanish text (`ui=es`), keys M / F / Shift+N / Shift+P, and a "Next episode" card for the last 15 s. `autoNext` goes in from the app; `complete` comes back with `stay` when the viewer cancelled.
- **Settings**: six sections, all in English and Spanish, side navigation on desktop. `renderSettings` skips identical markup, so background catalog updates no longer steal focus. Ctrl+K, / and Ctrl+, now work.
- **Continue Watching**: one card per anime (`continueWatchingItems`, memoized), the next episode after a finished one, time left, remove with Undo. Removing keeps episodes watched through a local `dismissed` flag that is not synced. `--continue-height` in index.html is the row's measured height: update it with the card.
- **Whole pictures**: `fitArtworkToFrame` shows artwork whole over a blurred copy when filling the frame would cut more than 7.5%. The hero keeps 16:9 against the right edge; on phones it sits above the text. Posters used as detail backdrops (`is-poster-fit`) still fill the screen on purpose.
- **Logo and opening screen**: the mark is inline SVG; both wordmark files were redrawn with that mark. The splash rules live in index.html and again at the end of styles.css: change both.
- **Font**: the CSS asks for Inter, but no Inter file has ever shipped, so each system shows its own font. Bundling it needs the owner's approval for the download.
- **Season 9003**: the sort position of an unnumbered "Final Season" (9000) leaked into the next season's number. Fixed in `season-normalization.js`.
- **One poster size for every page** (`fitColumns` in client.js, sets `--cols` and `.short-names`): the fewest columns that let two whole rows (three on an upright tablet, two columns on a phone) into the window. It depends on the window alone. Its rem constants mirror the V3 row rules in styles.css: change both.
- **One screen at a time** (`fitScreens`, called on resize and by a ResizeObserver): `fitHomeScreens` packs the Home rows, `fitListScreens` the rows of Library/Favorites/Schedule/Releases, `fitAboutScreens` the text of Settings > About. Stops carry `.is-screen-start`; `settleScreen` waits until the page rests, then finishes a short scroll at the next stop and a long or fast one at the nearest. CSS `scroll-snap-type:y` is deliberately not used: `proximity` pulls each wheel step back in Chrome. The last screen borrows rows from the one before, so no row stands alone.
- **Names of sections**: `#listTitle` shows the page, month or day under the top bar once its heading is gone (`--list-title` is the room kept for it). Settings up to 980px keeps its tabs there instead.
- **Room left over** (`placePageShelf`, `#pageShelf`): the space a list's first screen leaves is filled with a row of wide pictures (top rated, recently saved / more like your favorites, coming up next), as large as fits. It goes above a list that continues and below one that fits whole. Too little room becomes even air between the controls (inline `translate`).
- **Library filters** are open by default when a whole row still fits under them (`fitLibraryFilters`); the viewer's own choice is kept in `anime-tv-library-filters`. Toggling fits and animates in one frame: do not go back to changing `display` and waiting for the observer, it flashes.
- **Controls over pictures are solid** (`--control`, `--control-edge`); search box and filters share surface, height and type, and the search box never changes shape.
- **Page picture** spans the full width and fades by stepped masks; an overlay narrower than the page shows as a vertical line.
- **Long names**: `splitCardTitle` (js/utils.js) moves season and part to the details line; names take two lines, three on the focused card.
- **Releases** for both sides: `/api/anilist/releases?year=` and `/api/anilist/upcoming` share one 6 h cache. AniList was chosen because Jikan timed out and AnimeSchedule needs a token.
- **Colours**: violet = selected and actions, crimson = adult only, neutral for the rest.
- **Footer**: the original slim one, on Home and in Settings > About.
- Not verified: a real TV, phone or the Android build; signed-in sync of removals; real stream playback; ESLint (not installed).

## v1106 VeoHentai episode delivery

- When the episode player explicitly publishes a video source, pass the original HLS playlist or highest labeled MP4/WebM rendition to ZenkaiTV. Keep any original frame as the same-episode fallback. No extra media probe or transcoding.
- Iframe-only episodes still require the provider. Both HentaiPlayer and NHPlayer /v/ embeds appeared in the live catalog. Six sampled exclusive episodes provided only frames. Native support was exercised with fixtures, not a provider-supplied playback API.
- Share concurrent episode lookups and briefly cache stable iframe addresses only. Keep the app and Android assets synchronized.

## v1105 ZenkaiTV player and adult source selection

- Adult playback now prefers the built-in player. UnderHentai and matching Ocean releases precede the VeoHentai iframe. Explicit server selection still works. The iframe remains available for exclusive releases and recovery.
- Prepare only the selected episode's resolver on its detail page. Ocean returns verified MP4s, with compatible H.264 preferred and AV1 available on failure. The existing Fast Start preference still gates early MEGA transfer.
- Updated controls, progress bar, portrait spacing and options. Only HLS loads its decoder in the player. Cast initializes after playback starts or after 1.5 seconds for paused sessions.
- Web and Android assets mirrored. Tested with neutral MP4 and HLS in Chrome. The timing sample excludes upstream provider latency.

## v1104 Adult series on the home page

The hero and Latest Episodes share the same list of series, ranked by the newest available release from UnderHentai and VeoHentai. The episode badge and playback target follow that release. Details and history use the original catalog entry. An explicitly numbered special cut can appear as an alternate source in that episode.

The VeoHentai refresh stores current /media/ poster and backdrop references per episode. The regular refresh keeps past artwork and updates the latest listing. Use node scripts/refresh-veohentai.mjs --full to refresh all listing pages. Legacy /wp-content/uploads/ images stay excluded. Shared series retain their existing covers and alternate providers. The normal catalog is unchanged.

## v1103 Adult Latest Episodes

Adult Mode now builds the home rail from episode dates rather than the order of series in the library. VeoHentai uses publication times from the recent listing and retains them across refreshes. UnderHentai uses available release calendar entries plus newly observed episode numbers from detail refreshes. New mirrors do not count as new episodes. Cards are keyed by merged series ID and episode number, and open the corresponding chapter. The regular home rail, library and hero keep their existing ordering.

## Daily VeoHentai catalog refresh

The Refresh VeoHentai catalog workflow runs at 06:52 UTC on main, independently of the UnderHentai timer. It uses the same parser as the six-hour runtime refresh and publishes only changed title and episode data for web and Android. Failures leave the previous snapshot intact. The production workflow picks up a successful catalog update from main.

## v1102 VeoHentai in Adult Mode (December 30)

The dedicated VeoHentai catalog starts from the bundled directory and episode indexes. It refreshes in memory every six hours and keeps the last inventory if the provider is unavailable. Only titles and episode references are imported. The composite adapter preserves matched show IDs, groups episodes by number, and makes the provider's HentaiPlayer iframe the first option for matching episodes. A failed embed lookup falls back to the existing adult providers. The iframe has a server switch when alternatives exist. Playback was not tested at the owner's request.

## v1101 Episode-wide direct playback selection (December 30)

Automatic UnderHentai playback checks each distinct same-origin release of the selected slug and episode alongside the adapter's matched Ocean episode. The resolver gets eight seconds at most, shortened to 2.2 seconds after the first MEGA backup responds. Manual release selection stays scoped to the requested release.

Resolver preparation only collects options. On Play, the browser races small range requests for approved direct media and verifies an MP4 box or HLS header with a 2.8 second per-request limit. It keeps later verified answers in response order for playback recovery before opening MEGA. These timings measure startup availability, not sustained network speed. The existing opt-in MEGA Fast Start preference is unchanged.

Tests cover scope, duplicate releases, failed lookups, cancellation, fast HTML error pages, late direct answers and backup identity. No new external player, domain or catalog was enabled.

## v1100 Direct playback before MEGA (December 30)

Keep UnderHentai as the catalog and episode identity. Current clients request preferDirect=1 alongside streamorigin=direct. The server checks the existing direct providers for this release alongside the two preferred hosts. A verified ad-free StreamOrigin result still wins. When the live page provides players, removed legacy mirrors do not delay a working MEGA result. Older clients retain their previous order.

When the adapter already matched an Ocean episode and UnderHentai returns MEGA, the app prefers that matched direct MP4 if ready within 1.9 seconds. A direct playback failure can retry the original MEGA release without another lookup. The external Ocean frame is excluded from this flow. No new external player or domain was enabled.

The live UnderHentai sample offered only MEGA and StreamOrigin players. Old LuluStream, ZoPlayer and KrakenFiles links tested did not verify. Treat them as conditional candidates, not as measured coverage. Local browser tests exercised a matched direct MP4, simulated media failure and automatic MEGA recovery.

## v1099 In-app playback (December 30)

Current clients request streamorigin=direct. The resolver probes StreamOrigin alongside MEGA and only offers a matching file explicitly marked ad_free with an HTTPS MP4 or HLS URL on streamorigin.cc or its subdomains. It reads bounded public metadata without running the provider's scripts. Unknown formats and ad-enabled or missing URLs fall through to MEGA. The legacy streamorigin=1 response remains for older clients.

The app no longer presents the external watch link. A direct playback error retries the same release on MEGA and the existing Hentai Ocean backup remains available where matched. Keep the adult sandbox intact. The reported release has no suitable ad-free StreamOrigin URL. Local browser checks used a neutral direct MP4 fixture for the success path, a failed fixture for automatic MEGA recovery, and real MEGA playback timing for the reported release. No live ad-free StreamOrigin asset was available to verify.

## v1098 StreamOrigin choice (December 30)

The UnderHentai resolver for current clients recognizes only the approved HTTPS player shape in the #sto tab and checks it alongside MEGA. StreamOrigin is listed first, MEGA second and Hentai Ocean as backup where the episode has a match. If StreamOrigin is missing or fails the availability check, a working MEGA link still opens directly.

StreamOrigin sent sandboxed frames to an error page in browser checks. Keep the adult sandbox in place. The first choice opens the matching original watch page in a separate tab on a viewer click. The link uses a validated numeric watch ID and episode, and sends no referrer. Framing headers and HTTP success alone cannot verify video playback on another site.

MEGA stays in the local player. The optional Fast Start setting can still prepare one MEGA opening. Keep updates to the cache versions, server and client mirrored in Android.

## v1097 MEGA cold reads and ten-second playback (December 30)

A cold MEGA player preloads its existing integrity-pinned SDK in parallel with the iframe scripts. The opening starts with a 256 KiB header. Smaller chunks cover the opening and its continuation, with extra time allowed for transfer jitter before playback. The 10.5 MiB initial window, connection limit and Fast Start preference are unchanged.

A late +10 second group could be evicted by the much larger opening before reaching the playhead. Oversized reads now bypass the span cache. If a normal eviction removes a late group, the player restores the existing bytes instead of fetching that section again. The episode pipeline tests cover both cases and assert that only cold MEGA frames preload the pinned library.

## v1096 MEGA startup with Fast Start off (December 30)

On Play a cold MEGA opening uses a 512 KiB first chunk and five 2 MiB chunks for large files. This lets the player locate a tail index earlier. The startup estimate includes all received opening bytes and discounts part of the initial connection delay, capped at 1.2 seconds. The parser still requires contiguous media and predicts deadlines for subsequent fragments.

MEGA starts from zero use one-second fragments for the first ten seconds with the original sync boundaries. Resume and ordinary MP4 sessions keep the standard fragment lengths. The Fast Start preference and its transfer limit are unchanged. No extra pre-Play video requests were added.

Use the neutral packet and decode tests in scripts/test-mp4-remux.mjs and check a front-index and a tail-index source separately. Include sustained playback and both ten-second controls in timing checks. The transfer rate varies enough that a five-second start is not guaranteed.

## v1095 MEGA startup (December 30)

On Play the MEGA reader can use one 16 MiB opening transfer for both index parsing and playback. It forwards contiguous bytes as they arrive while fetching the remaining range in parallel. On eligible detail pages the client can look up the selected episode's same-origin resolver result ahead of time.

Settings → Player → MEGA Fast Start is off by default in 18+ mode. Opting in allows one eligible opening of up to 28 MiB in memory for up to 60 seconds before Play. This uses transfer quota. Skip advance buffering for resume positions, Data Saver and slow connections marked 2G. Close, hiding the tab, switching modes or changing titles cancels unused preparation. Playback can take over an in-progress read for the same link.

Measure preparation and click-to-play separately. With nine seconds of lead time, isolated Chrome and Edge player checks reached playback in about 0.6 and 2.4 seconds respectively on two different links. Cold starts still depend on the transfer rate and the first decodable group.

## v1094 Ten-second controls (December 29)

MEGA MP4s with a small independently decodable group around ten seconds now load that group alongside the opening. The split requires adjacent ranges and two keyframe boundaries. It is capped at 1 MiB and excluded from the main range. An immediate forward step followed by rewind can use both buffered sections while the intervening data continues to arrive. Other layouts retain the adaptive path. Paused MEGA sessions keep 15 seconds ahead when available.

The Chrome and Edge checks use the actual player buttons, including repeated clicks. Measure time to a decoded frame at the intended position and check continuous playback across the split. A jump beyond buffered data still requires a network read.

## v1093 Adaptive MEGA startup (December 29)

The MEGA reader now probes up to 1.5 MiB at a time for MP4 metadata, including a possible index at the end of the file. A contiguous opening read can deliver complete fragments while later chunks are still transferring. Playback waits until the measured rate should cover each remaining fragment deadline with a margin. Split audio and video ranges still wait for all bytes. The initial read can span about 22 seconds (30 MiB target, up to six chunk requests in flight). This also covers the low-bitrate section after a large opening. Steady playback appends complete fragments as they arrive. Seek and resume reads stay small.

Check both early seeking and sustained playback. The MEGA tests cover slow and fast deliveries, partial pieces and a cached prefix. Startup depends on the particular file, the connection and provider response times. Keep the original server order and recovery path.

## v1092 High-bitrate MEGA startup (December 29)

The two reported MP4s use roughly 24 to 28 MB in their first ten seconds. One fragment at a time could drain the buffer and trigger repeated failover. For MEGA at time zero, group about eight seconds up to a 24 MiB target, then use 8 MiB groups and four chunk connections. Keep the small first read for seeks and resumes. Allow up to 30 seconds for startup and 10 seconds for a playback stall on these shares. Ordinary direct and HLS deadlines stay unchanged. Test sustained playback through the opening as well as forward and backward seeking.

## v1091 In-app MEGA playback (December 29)

Some valid MEGA embeds display a Play button that tries to open a popup. The existing adult sandbox continues to block popups. For the validated UnderHentai MEGA tab, pass the share to the same-origin player through the frame element. Keep it out of player URLs, logs and the media relay. The player loads integrity-pinned MEGAjs on demand and feeds bounded ranges to the existing MP4 remuxer and Media Source Extensions. This path also handles a start at zero and uses the app player regardless of the native engine preference. Cast and timeline thumbnails cannot use this source.

UnderHentai is still first. The player's server menu can switch releases, with Hentai Ocean as backup where available. Unsupported formats and unavailable shares go through normal player error recovery. Chrome and Edge checks used playback time and seeking with the reported episode's resolver choices in a neutral test page. The failure test blocked MEGA requests and confirmed the backup selection, probing the backup separately for a video range response. No changes to catalog entries or artwork.

## v1087 choosing a server by hand (December 28, LOCAL COMMIT ONLY: not pushed, not on staging, not in production; includes v1086)

Owner's request: "Arréglalo", for the first item v1086 had "seen on the way". Only on the branch; the 18+ side was not to change.

**What was wrong.** On a regular show `prepareReliablePlaybackSource` returns the first server that proves real media, also right after the viewer pressed another one, so the same server started again. The list was hard to reach as well: v755 (`df3d90a9`, September 8) removed the "Servers" button, and the error screen's "Try another source" left out every server that had failed, which by then is all of them, so the button was missing or opened an empty list.

1. **The pick goes first.** `viewerServers` keeps it by `playbackSelectionKey()`, with its language, because enrichment replaces the episode objects. `runActivePlaybackAttempt` checks that server before the automatic order and skips the order when it answers. It holds until that server fails or the language changes, also after going to the next episode and back. Other episodes do not inherit it and nothing is stored.
2. **"Server" in the player's own menu** (gear on wide players, "⋮" sheet on phones; only with two or more servers). The page knows the servers, the player only lists them: messages `servers` and `server`, `viewerServerMenu`, `switchViewerServer`. The video goes on while the pressed server is checked (10 s at most) and is replaced from the same second, with volume and speed kept; if it does not answer, a message says so and nothing else changes. Casting blocks a change. Full screen is left first, as for the next episode. Paused during the check, the new player waits paused; a video that was paused before the press starts. By keyboard the gear opens the options sheet as a small panel beside it, because the rows of Artplayer's popover take no focus. An open menu keeps its level and place when the row changes.
3. **The way back.** A picked server can answer the check and still not start (MP4Upload often does: the player gives a server 5 s). The usual search refreshes that provider and so throws away its whole list, including the server that was playing a moment ago; with real servers this sometimes ended on "Playback source unavailable". Now the pick remembers which server it replaced, and that one is checked first (2.8 s at most) and goes on from the same second. The controller also keeps the viewer's volume, speed, mute and subtitles until the new player is ready to take them over; before, a backup that never started lost them, on the automatic way too. What broke loses its 90 s proof, so pressing it again really checks it.
4. **The page's own lists** (`playViewerServer`): a press starts that server at once. Failed servers stay in the list as "Did not respond", because a press checks them again. A filter that would hide every server falls back to "all". On phones the list stays under the player: it is drawn again after a start and after a renewed lookup (`redrawSideSources`), in place and with the keyboard focus where it was. During a recovery it waits until that is over, because until then the list goes without its filter. A second quick press, or one while a broken server is being replaced, takes over the place and settings of the first, but not a pause that was meant for it.
5. **Servers that are looked up again.** Ids end in a hash of the address, so a provider that is asked again gives the same server a new id: `findServer` compares up to that part. An address found in a server's page runs out; `foundIn` keeps the page, which is asked for a new one. `checkViewerServer` first waits for a check that is already running. The page is really asked: a good result remembered for it (90 s) would be the address that has just failed. When the episode's own `videoUrl` is one of a listed provider's servers it follows the server that plays: left at a dead first server, it stood in the list as a nameless "AnimeAV1" in that one's place. A show's own address (custom catalogue, "My Library") stays, and with it its place in the list and the way back.
6. **The saved place** (regular shows). An HLS player reports second 0 until it plays, so leaving, or a failure, before it started saved 0 over the viewer's place. **Live v1083 still does this.** `player._startsAt` holds the place it was told to start at until the first second plays.
7. **Not changed:** what plays when nothing was picked, the ad-page rule (`isAdFreeFallbackCandidate`: such servers are neither mounted nor offered) and the 18+ side (`canPickServer`), which gets no row, no messages and its old lists.

**Real servers** (local site, regular titles, December 28): the site's own HLS server is what starts by itself. From the menu, Voe took over from the same second in 4-5 s in 4 of 5 tries and YourUpload in 2.6 s in its only one. MP4Upload is slow: in about half the tries it gives up after 5 s and the previous server goes on. UPNShare (404 "no longer available"), Byse (no video found in its page) and StreamTape (one try) did not answer: a message within about 2 s, and the video goes on.

Checks: `npm run check` parts and every test group (24 of 24, 1,050 Node tests), build, lint, mirror and versions. New `scripts/test-server-choice.mjs` (45) and `scripts/browser-check-server-choice.mjs` (163 in real Chrome with made-up servers; `1/3`, `2/3`, `3/3` run side by side in half a minute). Episode rows, episode list, timeline (61). Every planted fault is noticed (105 in Node, 11 in Chrome, 43 older ones). 18+ side against v1086: 25 records of what it draws, calls and asks at two sizes, also with its servers there from the start and a slow first one, and 192 situations, nothing different. Real catalog against v1086: 67 lists, nothing different. Two independent reviews with a second reader each, everything they confirmed is fixed. Under heavy load the comparison and the Chrome check can report false differences (a slow first server is overtaken by the second one): run them alone before believing one.

Lighthouse on the build here: desktop 94-95, phone 95 (four runs each); Accessibility, Best Practices and SEO 100 on both. The page grows by about 3 KB compressed, player included. Google's own score only exists after a release.

 Not checked: a real phone or TV, Safari, Firefox, the Android app beyond opening a title.

`browser-check-episode-list.mjs` failed about one run in four since v1086, on v1086 as well: only its preparation changed (one more key press when the focus stands on the season button), not what it demands.

Seen on the way, the same in live v1083, not touched:
- Keyboard or remote: "up" pressed quickly in the episode list sometimes stops at the "Season" button for one press. While the list still scrolls, the focused row lies under that button and `moveFocus` finds it nearer than the next row.
- `browser-check-episode-rows.mjs`: "the still fades in" fails now and then, on v1086 as well (it samples a short fade on a real title).
- A finished episode whose length is not a whole number opens again at its last second and jumps to the next one.
- Wide screens: after starting from the keyboard the focus stays on the covered episode row, so Space does not pause.
- A direct address with a signature that ran out, from a provider without a page of its own, just "did not respond": asking the provider again while a video plays would reset the list that is in use.
- MP4Upload sends AV1: the player's MSE session gives up on it after about 2 s, and the plain start that follows only has the rest of the 5 s (`PLAYBACK_STARTUP_DEADLINE_MS`).
- `refreshFailedPlaybackProviders` throws away every server of the provider that failed, also the ones that play; and its final `else` sends `"animeyt"` to `attachTioAnimeSources`.

**Still to do before production:** the owner's decision on the 18+ side, then staging (server choice, episode rows, list, timeline, playback) and the owner's explicit OK. Rollback point: main `27d65148` (v1083).

## v1086 names, episode list, catalog swap (December 28, LOCAL COMMIT ONLY: not pushed, not on staging, not in production)

Owner's request: "Termina los arreglos sin publicar o tocar la parte de 18". It fixes what the reviews found in v1084 and v1085; neither has been released. Live is v1083.

1. **Names.** A lookup refused because our own server restarts pauses Jikan for 10 s, not 60 (readiness errors carry status 503). Only a title that lacks nothing but Jikan waits for that pause (`_showExtrasOnlyPaused`). `scheduleOpenLookupRetry` keeps one timer and brings it forward when another lookup fails; no try is spent while our own server is known to be away. Half an answer is used but not cached for a day. A retry that changes nothing does not redraw (`onlyIfChanged`).
2. **List.** The selected episode is brought into view once per selection, in the box that really scrolls (`#epRows` on wide screens, the panel on narrow ones). `episodeListMovedFor` remembers for which episode the viewer moved the list; it is forgotten when another episode is selected, the player closes or the viewer returns to the Episodes tab. Late redraws keep the list, the hundred-buttons, the season cards and the focused button where they are, also when the full catalog gives the open season another number (8 of the first 95 titles; `focusPlace`).
3. **Phones and upright tablets.** With the player open the whole panel scrolls and the rows pass under the player, which is pinned (`pinnedPlayer`). `revealSelectedEpisode` shows the selected row below it; opening a player forgets where the viewer had moved the list, because every row moves. Closing the player shows the episode that was playing and the next one. An error stands above the rows and is not pinned, so it is scrolled into view. On upright tablets (761-860 px) the list could not be swiped while a video was open: `.ep-rows` was a scroll box of its own without anything to scroll, and `overscroll-behavior: contain` held the gesture back.
4. **Player Back** ends `state.playIntent`, and "Retry episode" checks it when its search is over. Before, also live: a server found after Back opened the player again by itself, and pressing the same episode again opened another one, because the player opened under the finger and moved the rows between press and click.
5. **Home.** `prepareRegularCatalog` merges and indexes the full catalog on the side; the swap and `renderNow()` follow without a pause, because a card drawn from the old list had nothing to open (v1085 lost 2 of 16 presses, now 0). The same behind an open title: one that is closing still counts as open for 200 ms, and on a slow device a card pressed right after was lost. The ready title index is handed over instead of being built twice. Longest pause with a title open, processor slowed 4x: live 654 ms, v1085 163 ms, v1086 147 ms. With the 18+ mode on, the install runs exactly as in v1085.
6. **Banner.** The seven seconds also start for the picture remembered from the last visit, and a picture remembered by the 18+ side no longer opens the regular home.

| Lighthouse on this PC, minified and compressed like production | live v1083 | v1085 | v1086 |
| --- | --- | --- | --- |
| Desktop | 87 | 95, 95, 95 | 94, 95, 95 |
| Desktop, processor slowed 2.5x | not measured again | 93-95 | 92-95 |
| Phone profile | not measured again | 92-94 | 93-94 |

Checks: all gates and `test:build` (1,005 Node tests), lint, `browser-check-episode-list.mjs` (new, 71/71; 23 of them fail on v1085), episode rows 13/13, timeline 61/61, the regular catalog compared with v1085 on 4,482 titles (0 different), 45 planted faults all noticed. Not checked: a real phone or TV, Safari, Firefox, the Android app, Google's own score.

Seen on the way, the same in live v1083, not touched:
- Another server chosen by hand while a verified one plays starts the same server again. Fixed in v1087, above.
- Keyboard or remote focus on a home card is lost when the full catalog lands, and OK then does nothing.
- A phone turned sideways and back with the player open: the playing episode is out of view until the next redraw.

**Still to do before production:** the owner's decision above, then staging (episode rows, list, timeline, playback) and the owner's explicit OK. Rollback point: main `27d65148` (v1083).

## v1085 desktop PageSpeed score to 90+ (December 28, ON STAGING, NOT IN PRODUCTION; includes v1084)

Owner's request: "Can you improve the desktop score to 90 at least?" Google's desktop runs on live v1083: **90** (fast machine, sleeping server) and **78** (slow machine). Commit `347bf840`; the fixes from its review are v1086, above.

| Lighthouse, same PC, same conditions, December 28 | live v1083 | staging v1085 |
| --- | --- | --- |
| Desktop | 85 | 94, 94 |
| Desktop, processor slowed 2.5x | 73 | 93 |
| Desktop, banner picture 5 s late | 77 | 92 |
| Desktop, sleeping server | not measured | 92 |
| Phone profile | 71 | 85, 87 |
| Speed Index / blocked time, slowed desktop | 5.6 s / 297 ms | 1.2 s / 110 ms |

What changed:
1. `setDefaultLanguage` never read the reply of `/api/language/preferences`, so that request stayed open for good and Lighthouse always recorded to its 35-45 s limit, slide changes included. It is read now.
2. A banner slide's 7 s start when its picture appears (`carouselPictureShown`). A missing picture holds a slide one extra turn at most. The banner starts moving once the full catalog is in or has failed, 30 s at most, because the catalog puts it back on slide one. A press on the banner or `autoplayHero` off still stop it for good.
3. The automatic catalog request lets the first banner picture go first (5 s at most); any input still starts it at once. Card warm-ups and `/api/anilist/airing` are low priority; an open title and searches are not.
4. Work over all 4,483 titles: merged once instead of twice, no second catalog for the duplicate check (`catalogHasDuplicates`), one pattern instead of twenty in `AdultMode.isAdultContent`, which runs last in `latestEpisodeReleases`; the catalog is installed in steps (merge, index, draw: `renderCatalogInSteps`).
5. `/api/catalog` is sent one title per line (`catalogJson`, still plain JSON) and `splitCatalogText` leaves the lines to the existing 12 ms slices. Any other JSON is parsed whole.

Verified on the real catalog, old code against new: 13,448 adult verdicts, merged rows, identity keys, title index, title keys and 67 latest-episode lists, 0 different; 6,000 random mixes with clashing ids, 0 different.

**Measuring traps on this PC:** (a) Chrome's first window swap takes exactly 1 s in the graphics driver, so every local Lighthouse "observed" time is a second late: launch it with `--disable-gpu`. (b) ESET hands Chrome the files unpacked, so transfer sizes and LCP are too high; Google's are lower. (c) Google's score moves with its machine: compare several runs.

Not done, only if a sleeping server ever needs it: keep catalog rows in memory while files and feed are unchanged, a prebuilt catalog in the image, or a stale copy from the gateway while it refreshes.

## v1084 episode names come back after a failed lookup (December 27, ON STAGING, NOT IN PRODUCTION)

Commit `93ccb973`, staging `a2439dca`. A failed TMDB/AniList lookup is no longer recorded as done: it is retried while the title stays open (after 3, 6, 10, 15, 20 and 30 s, then it stops), at once when the title is reopened, and is never cached. A starting server was already waited for; what was not covered is a lookup that fails outright. All gates pass, 11 new tests in `test-season-recovery.mjs`, episode rows 9/9 and timeline 61/61 locally. On staging, lookups failing for 5 s and 15 s gave names after 5.8 s and 21.9 s.

Reviewed; what the reviews found is fixed in v1086, above.

## v1083 smaller, revalidated catalog; close-page crash (December 27, IN PRODUCTION; includes v1082)

Released on the owner's authorization ("Publish v1082 when the review is done"): main `27d65148`, deploy run 52190855100, CI 52190855106. Rollback point: main `193c9f63` (v1081). Live files identical to the tested build (Cloudflare adds its own script to HTML pages). Live checks: timeline 61/61, episode rows 9/9 once the container was warm, two titles play, adult home loads (numbers only), no page errors, catalog 2.34 MB with ETag and 304.

| PageSpeed Insights (Google's machines, one run each) | v1081, 2:51 PM | v1083, 5:06 PM |
| --- | --- | --- |
| Desktop performance / blocked time / page size | 60 / 1,020 ms / 8.4 MB | 78 / 280 ms / 5.1 MB |
| Phone performance / blocked time / page size | 88 / 420 ms / 7.7 MB | 90 / 390 ms / 6.2 MB |

Accessibility, Best Practices and SEO were and are 100. Speed Index holds the rest down: the rotating hero counts as "still loading". The catalog (2.3 MB) is the largest download left.

**Names bug, older than v1082:** fixed in v1084 and v1086 (see above), not in production yet.

**Check trap:** `browser-check-episode-rows.mjs` counts the 4 s wait from the first drawn frame, and a freshly started Chrome draws none for ~750 ms. On a container that has just restarted, "rows wait on a quiet tile" can therefore fail at ~3.25 s. Rerun warm.

- Crash `Cannot convert a Symbol value to a string` in `renderEpisodeList`: closing a detail page set `activeOpenToken` to a Symbol, and a redraw queued by the catalog arriving put it in a string. It is a string now.
- `/api/catalog`: chain synopses are cut to the same 320-character preview as the rows, except for seasons that have no row of their own (nothing else can supply theirs). 3.0 -> 2.5 MB compressed.
- `/api/catalog` has a content ETag (`catalogEtag`, ignores `sourceInventoryCheckedAt` and the time of day in `lastEpisodeAt`, which is worked out from labels like "hace 3 horas" and moved at every rebuild). The gateway answers a matching If-None-Match with 304 from its shared copy; only tags in our own format qualify, other validators stay private.
- The `main-catalog` localStorage copy of the full catalog is gone: ~21 MB never fitted the 5 MB quota.
- `formatAiringClock`/`formatAiringWeekday` build their Intl formatter once per time zone (`airingFormatter`).
- The other console lines in the owner's report come from browser extensions (contentscript.js, Grammarly, "message channel closed").

### Lighthouse work in v1082
- **Layout shift with a watch history** (0.075 desktop, 0.166 phone -> 0.007, 0.013): the inline script in `index.html` sets `data-continue` when a resumable entry exists, and critical CSS holds the Continue Watching row's exact height (`--continue-height`) until `renderContinueWatching()` decides.
- **Home posters 2,243 -> 1,166 KB at 1350x940:** cards offer TMDB `w185` beside `w342`/`w500`, with `sizes` following the grid bands. Chrome picks a higher-density candidate that is already in its memory cache, even one only *named* by a lazy hidden image, so the hidden Schedule (w500) made it fetch large copies; the Schedule is now drawn only on its own route.
- **Long task when the catalog lands** (~360 -> ~100 ms here): `fetchLocalMetadataCatalog` prepares rows in 12 ms slices with `scheduler.yield` (single pass where unsupported).
- **Idle CPU** (270 -> 0 ms per second here): the logo glow animated `box-shadow` every frame of the visit. It is now an opacity layer on `.brand::before`; the hero wait rail and the hidden splash no longer animate unseen.
- `/.well-known/*` with no real file answers 404 instead of the home page (`run_worker_first` in all three wrangler files).
- Left alone on purpose: CSP nonces/Trusted Types (inline handlers), splitting the global JS/CSS, own Brotli for the catalog (the edge already sends zstd), Cloudflare's challenge-script deprecations.

### Independent review of v1082, fixed in v1083
- Fixed, caused by v1082: the ETag changed at every 10-minute rebuild (on the real feed, 754 of 864 rebuilds with no new episode; now 0), times kept the old zone after travelling, `w185` is offered on 1x screens only (older Chromium would settle for it on dense ones), up to 32 px of extra space under Continue Watching with a small browser font at 761-1024 px.
- Fixed, older: warming the first home cards also downloaded their season and episode pictures (`refresh: false` now; opening the title still warms them), the hero kept changing and downloading in a background tab, unused preconnects to AniList and jsDelivr (now one to image.tmdb.org, plus a jsDelivr dns-prefetch for the player).
- Fixed, older: a title opened while another copy of it was being looked up (a release card is a copy of its catalog row) kept "Episode 1, 2..." and one repeated picture until a reload. Only the first copy got the TMDB answer, yet both were marked `_tmdbResolved`; `hydrateTmdbImages` now hands the same match to the second one, with no extra request.
- Not changed: the small blurred copy of each hero slide looked unused, but on a device 6 times slower it is on screen for ~200 ms. On Settings, `adultHighlightPulse`, `footer-line-flow` and `footer-aurora` repaint for as long as the page is open (~10% CPU on the owner's PC); stopping them changes the look, so the owner decides.
- Known limit: a container that has just woken builds its first catalog before it has read the release feed, so that one has another tag and is downloaded in full.

## v1081 episode rows fade in; nameless episodes (December 25, in production until v1083)

Owner request (TANK CHAIR has no episode names). The series itself has none: TMDB, MAL, Kitsu and the official site only number the episodes, so none are invented; rows now read "Episode 4" instead of "4. Episode 4", and a real name appears by itself if TMDB adds one. Rows used to be rebuilt on every metadata redraw, jumping poster -> backdrop -> still. Now, in `renderEpisodeList`: rows with only a fallback picture wait on a quiet tile for up to 4 s (`episodeArtworkPending`), `carryEpisodeRows` keeps unchanged `<img>` elements across redraws and fades changed ones over the old picture. Slow staging exposed two older bugs, fixed in `js/image-resolver.js`: a season answer that arrived while the full catalog replaced the bootstrap row was thrown away for good (no names, no stills), and the season was requested after the show and then a second time; it is now asked for in parallel on the open page and reused. Check: `scripts/browser-check-episode-rows.mjs` (on a container still waking after a deploy, the named-title checks can fail: they stop at the fallback; rerun warm). Released on the owner's authorization ("Publica v1081"): main `0fa38515`, deploy run 51899250676, CI 51899250556. Rollback point: main `85c491a3` (v1079).

## v1079 no darkening with the controls, no pictures on arrow keys (December 25, in production until v1081)

Owner request. `.art-bottom` covers the whole video, so its gradient dimmed the entire picture whenever the controls showed (white 255 dropped to 85-183); it and the title bar's gradient are gone, and icons, text and the bar carry a dark outline instead. Arrow keys, TV remote and the 10 s buttons still seek and move the bar, but show no preview card, close one the mouse left open, and read no pictures. Mouse and touch previews unchanged. Released on the owner's authorization ("Publish v1079"): main `85c491a3`, deploy run 51876516103, CI 51876516156. Rollback point: main `2c2d358e` (v1078).

## v1078 background artwork repair (December 23, in production until v1079)

Released on the owner's authorization ("Si publica"): main `e4247120`, deploy run 51295685806, CI 51295685810. Rollback point: main `8af89079` (v1077). Files identical to staging; all four backgrounds checked live.

Causes: Oji-san wa Kawaii Mono's saved TMDB background was only 1351x760 and got enlarged; Black Clover's was deleted at TMDB (403), so the 1900x400 AniList banner was stretched. `scripts/repair-backgrounds.mjs` replaces a background only when it is deleted or under 1440 px wide, with the one TMDB lists today for the same id and name, measured at 1920x1080 or more. The scheduled artwork job (hourly cron; GitHub really runs it every 4-5 h; no run with this step yet at release) runs it on a rotating slice of titles released in the last 14 days, and it writes nothing when all is well. Changed: Oji-san (3840x2160), Black Clover seasons 1 and 2 (1920x1080). Hotel Inhumans and Shinja Zero are untouched. v1078 also stops the detail page dropping good art while the image proxy is cold: the direct TMDB file was probed with CORS after a non-CORS preview had cached it, Chrome blocked it, and the art was marked broken. About 430 older titles still have ~1280x720 originals; left alone on purpose. The data files are single-line JSON: on a merge conflict take main's and rerun the script with `--ids`.

## v1077 timeline pictures despite a low speed estimate (December 22, in production until v1078)

Released on the owner's authorization ("Publica v1077"): main `8af89079`, deploy run 51246486011. Rollback point: main `d806741f` (v1076). Files identical to staging; live timeline 58/58.

Owner report: timeline pictures not working (device and title not given). Live v1076 showed pictures on 5 regular and 5 adult titles on desktop, and as an emulated phone. One cause of no pictures at all was reproduced: `navigator.connection.downlink` under 1.5, which Chrome often misreports, switched every read off. Now a low number alone means one read at a time, coarse grid only, with 20 s of buffer. 2G/3G and Data Saver still show the time only.

## v1076 no black pictures, one seek per drag, adult side (December 21, in production until v1077)

Released on the owner's authorization ("Deploy v1076"): main `3ffbe02f`, deploy run 50984767292. Rollback point: main `a7e6d4bf` (v1072). Files identical to staging. Live: timeline 56/56, Cast 26/26 (modelled receiver), no black time on two real titles, adult titles show pictures throughout. The v1073 changes below are included.

**TV listed twice on the owner's Android phone (open):** Chrome for Android draws that list from the phone's own routes and takes only a receiver id from the page. Production makes one `PresentationRequest` for one receiver (`CC1AD845`), and Remote Playback is off, so no page-side cause was found and nothing was changed. Next: compare with Google's own sample page in Chrome on that phone.

Owner feedback: one output only, pictures must change while moving and never be black; the adult side needs the same player.

- **Dragging:** Artplayer sought the video on every mouse move, which emptied the buffer and stopped the pictures. Our capture listeners on `.art-progress` now move only the card and the handle; the video is sought once, on release (`scrubTo` / `release`). A cancelled drag seeks nowhere.
- **Never black:** the empty `is-loading` box is gone. The nearest picture is shown at any distance and replaced by the exact one. Before the first picture there is only the time.
- **Earlier and denser:** 16 pictures once the viewer reaches for the player (20 s of buffer needed), 48 once on the timeline, up to 4 reads at once. One at a time after a slow answer. A seek or a stall cancels every read (`yieldTimelineFrames`).
- **Phone:** a quick flick on the timeline triggered Chrome's swipe-back and left the player. That is also in production v1072. Fixed with `touch-action` / `overscroll-behavior`.
- **Adult side:** same player page, but its hosts serve MPEG-TS, mostly AES-128, which got no pictures. The worker now decrypts standard AES-128 with the playlist's own key (no DRM), and finds picture ends in the stream, not by PES packet, which cut the last bytes off with that encoder.
- **Garbled first bytes (v1075):** one host encrypts segments with an IV that does not match the playlist, corrupting their first 16 bytes. The worker finds the programme map by its table id instead of through the PAT. v1074 made 1-2 pictures there; v1075 makes 15.
- **Recovery (v1076):** no picture is read while a failed source is being waited out (`pendingRelayTarget`). The MSE suite caught v1074/v1075 doing that after a key press.
- **Throttling hosts:** they allow a burst of about 20 requests, then slow down, so picture reads delayed the next seek. Pictures now come from the pieces playback downloads anyway (`KeepingLoader`, `keepPlayedPiece`), plus at most 6 spaced reads for TS.
- **Checks:** `browser-check-timeline.mjs` (56; new fixture `aes.m3u8`), `check-adult-player-features.mjs` (new; numbers only, `COMPARE=1`), `measure-timeline-gaps.mjs` (new).
- **Test trap:** `test-playback-recovery-browser` and `test-mse-player-browser` test `dist/`, which was still v1065 until this release. Both also hung closing Chrome after the last case; they now exit. Run `npm run vercel-build` first, then restore `homepage-bootstrap.json`.
- **Not verified:** a physical Android TV, Safari.

## v1073 timeline and Cast button fixes (December 21, in production with v1076)

Owner feedback on production v1072: pictures slow, "two bars" so the picture gets lost, no Cast button.

- **Two bars:** Artplayer reacts to a 21px strip and drew its own time label there; our card only answered the 6px line. The line's hit area now covers the strip (hover, picture and click agree), Artplayer's label is off, and leaving has a 220 ms grace.
- **Slow pictures:** when the pointer nears the timeline, up to 16 evenly spaced frames are prepared (not at episode start, not on cellular), the nearest is shown at once and replaced by the exact one. Reads stop as soon as the keyframe has arrived. Two jobs at most.
- **Cast button:** Google's launcher hides itself with no TV, and its first icon has an unstyled class, so it was black on black. The button now stays wherever the browser can cast, is white, and explains when no TV is found.
- **Checks:** `scripts/browser-check-cast-button.mjs` (new, real Google SDK), `scripts/browser-check-timeline.mjs` (43 checks).

## v1072 native Cast controls + timeline frames (December 21, IN PRODUCTION)

Released on the owner's authorization: main `a7e6d4bf`, deploy run 50966048022, Worker `23add707`. Rollback point: main `17c4f423` (v1067). Live checks: Cast 26/26 (modelled receiver), timeline 37/37, 16/16 frames on four real titles, assets identical to staging. The first health call after the deploy failed while the backend container started. v1072 replaces the v1068 Cast panel and metadata-only previews described below.

- **Cast:** the bar holds Google's `<google-cast-launcher>`. Device list, controls and Stop are Chrome's own dialog. The custom panel, mini bar and Stop button are gone. The compatibility ladder, receiver codec memory, bounded recovery and next-episode handoff are unchanged.
  - A session the viewer starts loads the episode. A rejoined session is left alone until the first press on the launcher.
  - While casting, local progress, time, volume and the centre play button are hidden; they return on an error or when the session ends.
  - `test-cast-ladder.mjs` 0, 16g, 16k, 16l and 16n-16p described the removed UI and were rewritten for the launcher.
- **Timeline frames:** published WebVTT/sprite metadata first, then frames already made (memory only), then `player/preview-worker.js`: one keyframe by byte range, decoded with WebCodecs, JPEG 240 px wide. MP4 (H.264), HLS fMP4 (AV1, H.264, HEVC, VP9 where the browser decodes them) and HLS TS (H.264).
  - Limits: one at a time, 90 ms dwell, 32 MB per episode, stops after 3 failures. Nothing while starting, seeking, casting, hidden or under 10 s of buffer, nor on data saver, 2G/3G or under 1.5 Mbps.
  - Timestamp only: Safari native HLS, encrypted or live streams, browsers without WebCodecs, hosts without byte ranges.
- **Preload fix:** the page's own guess was dropped when the episode was still `locked` (no source yet) 1.2 s after opening. It now retries while locked; so do pointed-at rows. Local client on staging's API: 20/20 prepared, before that 3 of 8 missed.
- **Checks:** `scripts/browser-check-timeline.mjs` (new), `scripts/browser-check-player-cast.mjs` (rewritten), `scripts/browser-check-smart-preload.mjs`.
- **Staging evidence:** deploy run 50964096866 (first attempt hit a Cloudflare registry 503; the rerun passed). Preload 21/21, Cast 26/26 with a modelled receiver, timeline 37/37. Four real titles: 16/16 frames in 0.4-1.4 s, about 195 KB each, none failed.
- **Owner confirmed (December 21):** casting works on their real TV with staging v1072.
- **Not verified:** a physical Android TV, Safari.

## v1069-v1071 predictive preloading (December 21, code in production, switched OFF there)

`js/smart-preload.js` decides, `client.js` (`wireSmartPreload`) runs. On only for the staging host; `?preload=1` / `?preload=0` overrides per tab; `window.SmartPreload.report()` shows counters. One stream at a time, cancelled on a newer intent, 80 s expiry, 30 MB unused ceiling, nothing while playing. Staging v1071 first frame p50/p95: desktop 803/1743 to 226/298 ms, phone 1198/1919 to 248/291 ms. On 3G nothing is prepared and neither arm reached a first frame.

## v1068 player upgrade: Cast controller + timeline preview (December 21, superseded by v1072)

- **Duplicate TV:** Chrome's built-in "remote playback" route listed the TV a second time. It is disabled on the video element when the Cast SDK is present (`disableRemotePlayback`), so Chrome is unaffected elsewhere. Safari has no Cast SDK path, so native AirPlay is untouched.
- **Cast controller:**
  - An expanded card and a mini bar, with TV progress and duration, play/pause, ±10 s, a seek bar, mute and volume, text and audio tracks (when the receiver reports them), and Stop/Disconnect.
  - While casting, the local progress, time, volume and play overlay are hidden.
- **Episode flow:**
  - Next-episode autoplay survives the iframe swap through a sessionStorage handoff (120 s TTL). The new frame keeps its local copy muted and paused.
  - On disconnect the local player continues from the TV position, paused.
- **Failure handling:**
  - A receiver ERROR reloads at the TV position, at most twice per 5 minutes, then shows an explanation.
  - Per-receiver codec memory in localStorage, 30 days: AV1, HEVC or VP9 is skipped only after 2 failures with no success. H.264 is never learned.
- **Timeline preview:** a 16:9 purple card with a timestamp, shown for mouse, touch, keyboard and TV-remote seeks. It uses metadata only: `?thumbnails=<vtt>` or `?sprite=` params. With no metadata it shows the timestamp alone and makes no request. No video seeks, no downloads, no server work.
- **Tests:**
  - `scripts/test-player-timeline.mjs` (in `npm test`) found and fixed an empty param that resolved to the page URL.
  - `scripts/browser-check-player-cast.mjs` plus `scripts/fixtures/fake-cast-sender.js` give 36/36 browser checks with a modelled receiver.
  - All gates, lint and the MSE/recovery browser suites pass.
- **A/B against v1067 (local, 5 runs):** startup median 308 → 315 ms, seek error ≤ 0.009 → 0.000 s, media bytes identical, heap 4.4 → 4.5 MB. Gzip cost: player.js +11.7 KB, player.css +1.4 KB.
- **Not verified:** a physical Chromecast (real codec behaviour, track lists, session persistence across the frame swap on real hardware), the Android TV app, and Safari AirPlay. The owner has a TV checklist.

## v1067 HTTP-cache artwork repair (December 21, IN PRODUCTION, confirmed in owner's Chrome)

v1066 is in production (worker b3701d7d). In the owner's Chrome it evicted the cut-off Cache Storage entry, but the refetch was answered by Chrome's HTTP cache. That cache held the same cut-off 68 KB file from 04:33: `/api/image` is immutable for a year, and the transcode was chunked with no Content-Length. A forced reload fetch returns the whole 209 KB file.

Fix (`8cb51410`): an incomplete artwork download is retried once with `cache: "reload"`. Unit tests are in `scripts/test-service-worker-artwork.mjs`. Also reproduced in real Chrome with the real worker (`.cache/v1067-gates/httpcache-check.mjs`): v1066 stays broken, v1067 repairs it on the first controlled load.

Deployed: main `ccc43389`. In the owner's Chrome, read-only: v1067 loaded, the Dark Summoner background decodes at 2560x1440, the saved copy is the whole 209750 B, and the home hero and detail page both show art. Next: the player upgrade (now v1068, above), then the selective artwork repair.

## v1066 artwork-integrity fix (December 21, IN PRODUCTION)

v1065 is in production (worker e6fccd7c). The owner's Chrome still showed a blank Dark Summoner background. Inspected via Claude in Chrome: its `zenkaitv-images-v1` entry was a 68 KB WebP whose RIFF header declares a larger file. The transcode was cut off during the v1064 container restart. The SW stored it because it checked only status and type, and serves it before the network. "Clear cached images" does not clear Cache Storage.

Fix (`537e1c06`): the SW stores artwork only when the bytes are whole (Content-Length, RIFF size, JPEG FFD9, PNG IEND, GIF 3B). Cached `/api/image` entries are checked before use, and cut-off ones are evicted and refetched. The image cache is not renamed, so good art is kept. Test: `scripts/test-service-worker-artwork.mjs` (in `test:metadata`); it fails on the v1065 worker.

Evidence: a planted cut-off copy reproduces the blank page on production v1065 and is self-healed on local and staging v1066. All gates and lint pass. Staging AnimeAV1 playback PASS.

## v1065 background fix (December 21, IN PRODUCTION)

Owner report: the first carousel slide and the anime page showed blank backgrounds (Dark Summoner to Dekiteiru) after v1064.

Root cause:
- v1064 changed every hero URL (q=92 -> q=85), so returning visitors' cached copies no longer matched.
- Service-worker image fetches carry Cloudflare's `cf_clearance` cookie, and the gateway skipped its cache for any request with a cookie. Every background therefore needed the container. When it was cold or restarting, both pages stayed blank.
- A single proxy error also rejected that artwork for the whole session.

Fix (`4ee72865`):
- Gateway: `/api/image` is cookie-independent. It is cached and forwarded without cookies. Other paths are unchanged.
- Client: a proxy error, or a stall (4.5 s while the backend is not known healthy, 12 s regardless, measured across rotating slides), switches cinematic art to TMDB w1280 for 5 minutes on both pages. Artwork is no longer rejected for a proxy failure.

Evidence:
- All gates and lint pass.
- Browser checks locally and on staging: an image error recovers at once, a cold stall recovers in about 4.5 s, a healthy stall recovers in about 12 s, and the normal path is unchanged.
- With the service worker in control, production v1064 image fetches return BYPASS and staging v1065 returns HIT.
- Staging playback smoke: AnimeAV1 desktop and mobile both PASS.

Then resume the player upgrade. The plan is in this session: duplicate TV means the same TV is listed twice in Chrome's picker. Fix: `disableRemotePlayback` on Chromium only. The separate Stop control stays (test 16o). After that, the selective artwork repair.

## v1064 image-loading release (December 21, IN PRODUCTION)

Production runs v1064: main `e27e5fb1`, deploy run 50728442777, worker `86f221da-08cf-4d0f-841a-1bf4f6b0c06e`, client hash `6a60b104535ab22b`. The post-deploy image and playback smoke passed. Rollback: revert `90cf3c98` on main. Next: the player upgrade (timeline previews and Cast).

### Candidate notes

Status: the tested tree `82748b06` (code `90cf3c98` plus main data up to `1bed31bf`) is on staging as `2d04cb64`. Production remains on v1063. Later branch commits touch only docs and the benchmark script. Results are in `docs/v1064-image-assessment.md`. Under identical paired conditions, hero time fell 22-48% and cache-off image bytes fell 18-25% on the home page, 15-24% on the detail page and 30-69% on Back. There were 0 flickers, 0 blank thumbnails and 0 errors. AnimeNeon returns intermittent upstream 502s on both versions; that is not a regression. Rollout needs the owner's authorization: fast-forward main.

Scope: background and thumbnail loading only. No change to the playback engine, provider protections, safety exclusions or the gateway. Benchmark: `scripts/benchmark-images.mjs` (desktop 1920x1080, mobile 393x852 @3x, TV 960x540 @2x; normal and disabled cache; fresh browser per sample). Data in `.cache/img-bench/`.

Changes, each measured first:

1. The pre-rendered schedule no longer marks its first 12 posters eager or its first 6 high priority while another route is on screen. That was about 1 MB of hidden w500 posters at 1.4 s competing with the hero.
2. Carousel strip thumbnails are device-sized: w185 when it covers 7.2rem x DPR (1x desktop), otherwise w342. The preload and the `<img>` share one URL.
3. Hero WebP quality goes from 92 to 85: 30-38% fewer bytes, SSIM 0.979->0.976 and 0.982->0.976 against the TMDB originals.
4. The next slide's backdrop preload waits for the visible hero to load (at most 4 s) instead of sharing the connection with it.
5. `/api/animeav1/latest`, which is gateway-cached and decides the hero line-up, skips the `/api/health` wait (`optimisticRead`). A marked startup 503 still goes through the existing wait-and-retry path.

Rejected after measuring: normalizing the gateway image cache key by Accept-Encoding. Cloudflare already normalizes that header, and all variants HIT the same entry.

Tests: two harness stubs were added (`state`, `carouselIndicatorDeliveredUrl`). Two source-shape patterns in `test-loading-feedback.mjs` were updated to the new expressions, and three behavioural tests were added. No other assertion was changed.

- Queued next (owner request, December 21): ArtPlayer timeline thumbnail previews and Google Cast upgrades, including the duplicate TV entry in the Cast list and the separate stop-casting button. Cast already works. The owner has a TV for receiver testing.

## Adult playback check on production v1063 (December 21)

Opaque probe: the production player iframe opened directly with resolved sources; only timings, seeks and errors recorded; data in `.cache/v1063-adult/`.

- **Provider mix:** 23 of 24 sampled episodes resolve to LuluStream HLS relayed through `/api/source` (referer `lplaygo.com`); 1 is an iframe embed.
- **Results:** adult 8/8 and regular 8/8 passed, with all seeks decoding and 0 errors.
  - Adult first frame: median 1.92 s, max 2.71 s.
  - Regular first frame: median 1.23 s, max 1.46 s.
- **Why adult starts slower:**
  - The upstream segment host answers in about 200-300 ms, against about 100 ms for regular.
  - Every adult master playlist has exactly one variant, which costs an extra playlist round-trip (about 190 ms).
  - Adult segments are smaller (about 1.1 MB against 4.5 MB), so there are more requests (25 against 15).
- **Segment cache headers:** adult segments are sent `no-store` because `isReusableResolverVodSegment` only matches the VidHide and StreamWish referers. It costs nothing measurable: 0 refetches per session on both sides, and the production gateway reports BYPASS for regular segments too.
- **Recovery:** the v1061-v1063 relay reconnect skips HLS (`sourceIsHls`), so adult HLS and regular HLS recover the same way, through hls.js. KrakenFiles and HentaiPlayer MP4 go through the relay and get the reconnect.
- **Owner decision (December 21): leave adult playback as is; no v1064.** Declined change, for reference: when a LuluStream master has a single variant and no alternate renditions, hand the variant playlist to the player directly. This saves one round-trip of about 0.2 s.

## v1063 is live in production (December 20)

Released on the owner's authorization. main `27aded62` (v1063 plus catalog data only) was deployed by run 50580231747, Worker `f8a5d7a6`. Both hosts serve 25× `?v=1200`, client `c3fa6835…` (matches staging). Production smokes all passed: AnimeAV1, AnimeYT, AnimeNeon, and 2 warm starts at 1.3 and 1.7 s.

- Rollback: revert on main with a normal push to return to v1049, then check `?v=1200` and client `0450a7ae…`.
- Next: monitor replacement and playback-error rates, relay 502s and cold starts. Do not start v1064 without approval.
- Release docs are committed on the branch only (not main), to avoid a docs-only production redeploy.

## v1063: GO, awaiting deployment authorization (December 20)

The owner accepted the cache-disabled P95 miss (2.146 s) as minor. v1063 (`b1f3fc2d`, staging `983c2e79`) is the release candidate.

- Next: deploy only on the owner's explicit authorization, using the rollout and rollback steps in `docs/v1063-release-assessment.md`.
- Before deploying, take a fresh production snapshot, because catalog publishes redeploy production.
- Production stays on v1049 until then.

## v1063 release matrix: conditional GO, awaiting owner (December 20)

The owner chose option 1: forced-seek recovery is best-effort, and the matrix was run. Runtime was not modified. Staging v1063 matrix (`.cache/v1063-matrix/`): 470/470 starts and 940/940 seeks passed, with 0 page errors, 0 cooldowns and 0 duplicate transfers.

- Normal warm: median 1.009 s, P95 1.518 s.
- Cache-disabled warm: median 1.177 s, P95 **2.146 s**, which misses the 2.000 s gate by 0.146 s.
- Cold: median 3.968 s, P95 5.624 s, max 14.9 s.
- Cold proof was in-band (controller `runningBefore: false`) because there is no Cloudflare token here. 2 not-cold attempts were kept and not counted.
- A pre-matrix smoke run (`smoke.jsonl`) timed out on a waking container. It is recorded and was not investigated.

Recommendation in `docs/v1063-release-assessment.md`: conditional GO. Release needs the owner to accept the latency miss and to separately authorize deployment.

- Next: wait for the owner. Do not deploy, create v1064 or start optimization work without approval. Production stays on v1049.
- Still uncommitted: the assessment doc, this file and the matrix data (`.cache` is local). Never commit `docs/playback-reliability-progress.md` or `scripts/v1059-study/`.

## v1063 release assessment: NO-GO pending a policy decision (December 19)

Committed `b1f3fc2d`. CI and the container check passed. Staging is `983c2e79` (Worker `e61b32e8`). Production is untouched on v1049. Hosted AnimeYT forced seek fault: 5/13 passed. Failures track relay first-response time (passes 1.3-2.3 s; misses 3.6 s or more, against the fixed 8 s direct->relay deadline), and 3 runs failed at startup on relay 502s or no response. All other hosted scenarios 7/7. The 470-start matrix was NOT run (owner: stop if the retest fails). The rollback to v1049 was rehearsed on staging. Full report: `docs/v1063-release-assessment.md`. Owner decisions: no v1064, no deadline change and no new optimization without approval.

## v1063 seek ownership during the relay cooldown wait (December 18)

The v1062 scratch cooldown suite found a release-blocking defect on web and Android. A seek during the cooldown wait (from the parent or the keyboard, single or rapid) was lost: `retargetRecovery` was installed only by the direct-media recovery, so on relay sources the seek reached the errored element and `reattach` resumed at the stale target. Fix in `installRelayReconnect`: while a reconnect is pending it owns `retargetRecovery`, keeping only the latest target and leaving the cooldown, probe budget and 30 s limit unchanged. `currentPlaybackTime()` reports the pending target (`pendingRelayTarget`), so +/-10 keyboard seeks accumulate. Both are released on dispose. The scratch cases are folded into `scripts/test-mse-player-browser.mjs` (34 checks: 15 s cooldown, 10 Retry-After variants, 4 seek cases, episode change, provider switch, close). No existing assertion was removed. Web and Android pass 34/34. Asset version 1063. Gates: `.cache/v1063-gates/`.

HLS full-all failure (v1062 and v1061): classified as pre-existing browser resource contention when four players run in one headless Chrome. It is not a regression and not delivery. Single-profile and two-process 30-minute HLS runs pass on both builds. Evidence: `.cache/v1062-hls/CLASSIFICATION.md`.

## v1062 relay cooldown wait (December 18)

Product decision: when a relay reconnect meets the relay's per-media failure cooldown (`SOURCE_FAILURE_TTL_MS`, 15 s, 502 with `Retry-After`), the player waits it out instead of reporting. `installRelayReconnect` probes `bytes=0-0`, honours `Retry-After` within a 20 s budget (at most 4 probes), then reattaches at the position. A 403/429 cooldown (60 s) is still reported at once. Two new cooldown checks in `scripts/test-mse-player-browser.mjs`. The reconnect checks now measure frames from the reload, which is stricter. Asset version 1062. Report section: "Waiting out the relay cooldown (v1062)".

- Next: full local gates (`.cache/v1062-gates/`), commit, CI, promote to staging over `b82ec991`, and rerun the hosted scenarios. A hosted run whose upstream trips the cooldown still fails the bench's 124 s observation window by design.

## v1061 relay reconnect (December 18)

Same branch. Fixes the AnimeNeon hosted stall: a relay progressive source had no in-place retry, so one relay 502 ended playback, the page excluded the media, and ArtPlayer's own retry reloaded from time 0. `installRelayReconnect` in `player/player.js` (Android mirror identical) now reconnects the same relay once at the playback position (MSE where eligible), at most once per 30 s, with a 12 s deadline. A persistent failure is still reported to the page. Three new checks in `scripts/test-mse-player-browser.mjs` (one 502, persistent 502, 502 during an MSE resume) pass on web and Android copies. All 39 local gate steps pass on this code (`.cache/v1061-gates/`). Asset version 1061. Report section: "Relay reconnect (v1061)".

- Done: `8dbc16d9` passed CI and the container check, and is on isolated staging as `b82ec991` (run 50330148442; assets match; `?v=1200`). Hosted case 1: 8 of 9 runs pass. AnimeNeon failed once: an upstream range failure at 105.5 s tripped the relay's 15 s per-target failure cooldown (`SOURCE_FAILURE_TTL_MS`), so the one reconnect got immediate 502s. The harness exits 0 on failures; judge rows from the JSON.
- Next: decide how to handle an upstream failure that trips the relay cooldown (see report "Hosted staging (v1061)"). The 470-start matrix is not started.

## v1060 MSE recovery gate fixes (December 18)

Branch `codex/v1036-playback-validation`. The v1059 MSE commit `83460427` is pushed. This follow-up (asset version 1060) holds the fixes the local gates found. All 39 local gate steps pass on the final code in one sequential run: unit suites, check, lint, build-verify, mirror, layouts, backward seek 10/10, mp4-chain 10/10, extended and standard fault cases on web and Android assets, resumes, and three 30-minute runs. Commands and logs: `.cache/v1060-gates/run.sh` and `summary.txt` (local only). Report: `docs/v1059-mse-recovery.md`.

- `player/mse-session.js` changes: span and fragment caches, distance-ordered eviction, paused read-ahead cap, a retry that requests only the missing suffix, and an open-ended relay head read that reads 1 MiB and cancels when the relay returns the whole file.
- New `scripts/test-mse-player-browser.mjs` (11 Chrome checks on the built player; `--android` for the asset copy).
- Staging: an early promotion commit `4548de34` of `83460427` sits on `cloudflare-staging/container-staging-2026-10-09`. Its run was cancelled before deploy. The branch head is now `038a3c92` (v1060). Each later promotion is a commit whose parents are the current staging head and the gated candidate, with an identical tree, pushed normally (no force-push).
- Done: `ce9767e1` passed CI and the container check, and is deployed to isolated staging as `038a3c92` (run 50286277131; assets match; `?v=1200`).
- Hosted retests of the v1057 failures (case 1): 5 of 7 attempts pass. The forced-seek fault failed once because `/api/animeyt/sources` never answered, then passed. AnimeNeon only failed once: a relay 502 mid-stream during native playback from 0, and the replacement made no media request for 25 s. It then passed. Details: report section "Hosted staging (v1060)"; raw rows in `.cache/v1060-hosted/`.
- Next: find out why the AnimeNeon replacement stalls after a relay 502 (pre-existing; v1057 failed the same way). Get the hosted targeted scenarios to pass cleanly before the 470-start matrix. Production v1049 stays untouched.
- Left uncommitted on purpose: `docs/playback-reliability-progress.md` (pre-existing edit) and `scripts/v1059-study/`.
- A detached v1058 baseline worktree is in the session scratchpad (`v1058-base`); remove it with `git worktree remove` when done.

## v1059 MSE recovery candidate (December 17)

Same worktree and branch, base `765877f0`. Asset version 1059, all 30 Android mirrors in sync. Nothing committed, pushed or deployed; production stays v1049. Recommendation: **HOLD**, meaning local GO but staging verification is outstanding. Full report: `docs/v1059-mse-recovery.md`.

- New `player/mp4-remux.js` and `player/mse-session.js`. A resumed (start > 0) same-origin progressive MP4 and the relay retry play through MSE with keyframe-aligned fMP4 fragments only, so no PTS-0 sample exists to present. Native fallback applies for unsupported layouts or codecs and any failure before the first append. `?mse=0` disables MSE.
- Local Chrome: failed backward seek 10/10 (v1058: 4/10), raw first frame exactly 120. Repeated provider failure (mp4-chain) 10/10 web and 10/10 Android assets over two series (v1058: 0/10). Cold resume first frame p50 643 ms vs 465 ms native (+178 ms, head-read wait).
- Test harness: `test-playback-recovery-browser.mjs` now paces closed ranges like open ones, so the injected fault applies to MSE reads. No assertion changed. VM sandboxes declare the new globals.
- Next: staging only, then rerun backward-seek, mp4-chain and the start matrix against hosted archive.org; test real Android WebView/TV; run lint (ESLint not installed locally).

## v1059 decoded-frame study (December 17, investigation only)

Worktree `AnimeTV-v1036-playback-validation`, branch `codex/v1036-playback-validation`, HEAD `765877f0` (v1058, NO-GO). Production v1049 untouched. No runtime code changed, nothing committed, pushed or deployed.

- Reproduced the v1058 raw-frame failure locally: failed backward seek 4/10 and 1/4 complete passes, with raw first frame at PTS 0 and the visible frame at 120.067 s.
- Cause: after the relay `src` swap, Chrome starts its pipeline at 0. The demuxer has already read the first post-`moov` sample, and Chrome presents it during start preroll while its default-position seek is pending. Often the frame is already decoded before `loadedmetadata` reaches JS. The player's ordering (prime `currentTime` at readyState 0) is already correct.
- Ruled out in the real player: deferring play to `seeked` (1/10), `preload="metadata"` (4/10), plus poster (4/10), against a 4/10 control. Also ruled out: media layout, relay latency and element reuse. The isolated probe passed 15/15 on the same file.
- December 14 MSE study analysed: keyframe-aligned MSE ("mse-near") passed 57/57 raw, visible and pixel checks with roughly 10x fewer bytes. The 24 rejected MSE trials were codec-string errors in the probe.
- Open decision: build an MSE recovery path with client-side progressive-to-fMP4 remux (recommended to evaluate), server-side remux, or accept the limitation. Details, tables and reproduction: `docs/v1059-decoded-frame-study.md`. Diagnostic harnesses: `scripts/v1059-study/diag-*.mjs`, `gen-layout.mjs` (untracked). Local FFmpeg: `.cache/v1052-media-tools/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v9.0.2.exe`.
- `docs/playback-reliability-progress.md` carries a pre-existing uncommitted edit that splices one paragraph into another and looks accidental. Left untouched for review.

## Catalog backend startup v1035

Production v1034 (c048a7151ff92f2500c9d93ff414b9e7ca1923d4, Worker 2bb77773-7a43-43f6-a070-5d1cf6d5ce83) served the reviewed assets. During rollout both dedicated catalog requests returned 503 and an empty first visit failed to recover. A warm visit showed 24 placeholders followed by 24 matching releases. The v1033 rollback pair is Git 2b4a1e52c2e5cfd72497c153042a1a2abc951ecd and Worker 13149ba1-2282-4246-966a-4a1948f7ad2e.

Same-origin catalog adapters now wait for the existing shared, bounded health check before starting their own 15-second response/body deadline. A neutral regression test failed on v1034 and passed on v1035. In Chrome with delayed readiness, zero catalog requests preceded readiness, one request went to each feed, and the correct release replaced the placeholders without another click. Local regression, release tests, static checks, Android mirror and build verification passed.

## Playback startup and catalog switching v1034

The v1034 candidate on codex/playback-catalog-startup includes the catalog update from main at 2b4a1e52c2e5cfd72497c153042a1a2abc951ecd. This branch runs general CI and Linux/Docker validation. Production deployment requires separate approval.

- Speculative checks can warm a success. Play waits for outstanding discovery within the existing deadline and shares a retry on an explicit backend-starting response. The player preserves initial media transfers and active HLS fragment downloads.
- Adult Mode displays loading placeholders until its dedicated catalog is ready, with immediate display for cached dedicated records. Regular navigation avoids repeated catalog scans and label writes.
- Six alternating fresh Chrome sessions with 1.65 seconds of delay per MP4 request gave a median request-to-playing time of 4.098 s on v1033 and 1.695 s on v1034. Initial media requests fell from three to one in each respective run.
- On the final local build, One Piece 904 and Kyouran Reijou Nia Liston S1E2 decoded at 1080p on first open. Both advanced from 4:57 past 5:05 after a seek. Neutral MP4 and HLS decoding and seeking passed. An earlier Kyouran run timed out and optional upstream requests still returned errors. Full-episode continuity and catalog-wide live availability remain unverified.
- The delayed neutral catalog fixture displayed 24 placeholders and zero stale cards, followed by the expected release. Language switching passed and repeated filter-label writes were zero. Static inventory verified 60,676 episode mappings across 4,480 regular titles.
- npm test, check, lint, production build and hash verification passed. All 28 Android asset mirrors matched. 54 Cloudflare checks and 5 release tests passed. The Windows suite skipped 15 platform-specific tests. Docker CLI unavailable locally. Sanitized browser and timing results are in .cache.

## Current Task: AnimeNeon Reliability v1033
- User requested fixing the AnimeNeon502 without weakening security/playback. IsolatedAnimeTV-animeneon-reliability/codex/animeneon-reliability-v1033, base production71a2cc1/v1032. Current native regularOnePiece904/Sub probe200/5sources; historical502cause remains unproven. No production/config changes or new branch push.
- LOCAL targeted fix: malformed/mismatched/empty source data not cached as absence; stale successful source marked/no-store with15sclientgrace; forced lookup coalescing and sequence-safe cache/cleanup. Independent sources survive optional-mirror failure. Existing protections/provider selection/player/Cast/HLS/CSP preserved. Version1033/28mirrors synchronized.
-16newbehavior tests PASS (11initial RED failures); full npm test/check/lint/build/hash57-per-output/54Cloudflare contracts/5release tests PASS.15Windows/Linux-only skips; GitHubLinuxDocker pending separate CI-only approval. Exact branch no-deploy guards prepared.
- Minified Chrome fixture2requests for normal+2forced, fresh result wins/cleaned up. Owned isolated Chrome actuallocalOnePiece9041920x1080advancing,300->302.0165seek/noerror/oneiframe; paused/leftwatch.390pxnooverflow, proof screenshot reviewed. Inspector tool stalled, used existing cached Playwright without installing app dependencies; only owned temporary browser closed.2existinglocalCSPdiagnostics/no policy weakening;0pageexceptions/providerwarnings. No universal playback/hardware claim.
- Complete scope/evidence/limits and pairedv1032 rollback: docs/animeneon-reliability-v1033.md. Request CI-only push after preparing reviewed local commit; no v1033 production deployment approval. Older v1032 bullets below are historical.

## Historical: Provider Reliability and Analytics CSP (November4)
- User requested fixing JKAnime/TioAnime errors and analytics CSP warning without weakening security/playback. Isolated AnimeTV-provider-reliability, codex/provider-analytics-reliability, base production1207ed76661362e2a1c4350bc27142744c686126/v1031. Other WIP preserved.
- LIVE narrow analytics repair: existing Cloudflare RUM ruleset enabled=false, retained auto_install/lite/site history. Apex/www HTTPS200 without beacon injection; enforced CSP hash unchanged. No other production config/app deployment for this task.
- LOCAL v1032: classify genuine TioAnime absence vs upstream/parser failures, no-store Retry-After/cooldown, stale good fallback, bounded per-episode JK/Tio miss suppression/manual refresh, only promote usable Tio slug. Existing sources, security and player/Cast/HLS behavior preserved.28 mirrors synchronized.
-21 new regressions, full npm test/check/lint/build/hash verification,124 API/Cloudflare contracts and5 release tests PASS.15 Windows/Linux-only skips; no remote CI yet. Actual local OnePiece904 1080p decode and300->302.05seek PASS; bounded fixture confirms one request/provider then refresh recovery. No whole-catalog or hardware guarantee.
- External JK upstream403 and Tio missing-main-series404 remain true provider availability limits, never converted to fake success. Local default CSP Vercel script warning is pre-existing; fresh production apex/www show no analytics CSP error.
- Exact review-branch triggers/no-hosted-deploy guard prepared. No push/main promotion/new app deployment authorized or executed for this candidate. Request CI-only push after local review; then verify general+Linux/Docker before separate production approval. Full evidence/rollback/limits: docs/provider-analytics-reliability.md and private .cache/*.log / analytics-final.json. Preserve current v1031 Worker/backend pair.

## Historical: November4 Security and Performance
- Human approved committing/pushing this exact reviewed branch for CI-only validation. Verify remote SHA/tree and general plus Linux/Docker jobs. No main promotion, application deployment, new production configuration change or additional WAF edit authorized by this follow-up.
- User requested fixing the Cloudflare bot alert and safely optimizing the live page. New isolated AnimeTV-security-performance, codex/security-performance-nov4, fresh origin/main48556995b6daa03f930b126c26ad1517c67a08c6. Other checkouts/WIP/UI experiment preserved. No commit/push/app deployment.
- Confirmed Free Website zone, Bot Fight Mode already enabled. No plan/credential/capacity/CSP/security weakening. November2 total7506requests, not118% more overall traffic. Adaptive data: heavy TMDB search and nested.env probes returning SPA HTML200; no evidence of exposed env values. Bot-score and firewall-event analytics access limited; no raw clients/IPs/secrets gathered.
- LIVE one narrow WAF rule dc2aa99a8da04dbe8f0b72d5be59bc43 in ruleset2593c42988a042dea54e07e3a2f4b04b, enabled22:54:57UTC November4. Blocks/.env*/.git path probes on apex/www only; expression ops/cloudflare/private-file-rule.json. Existing policies retained. Readback and403 probes passed; homepage/anime/health200. Rollback only rule.enabled=false; no app rollback needed.
- LOCAL candidate generation1031: nested private-file Worker-first patterns in three configs; explicit successful server yearFallbackApplied flag prevents redundant client TMDB no-year lookup. Old/error/stale APIs and movie/TV fallback preserved; no cache TTL, player, source, catalog or buffering changes.28 mirrors synchronized.
- Full npm test/check/lint/build/hash57-per-output PASS;54 Cloudflare contracts and10 new tests PASS;15 Linux-only skips. Actual minified browser empty-search case2->1lookups, same no-match state. Exact review-branch CI/no-deploy triggers and Vercel block prepared; no remote CI/push yet.
- Live cache-enabled Chrome: warm LCP365ms/CLS0.03/TTFB115ms (single lab sample);390px mobile no overflow/missing visible images. OnePiece904 decoded8.16s/200frames, then+20s seek advanced29.12->31.12 with readyState4/no error, paused/left watch. Real Chrome neutral4-byte MP4206/HLS200 valid1077bytes. Native Python1010 blocked before/after rule; do not disable browser integrity to fix a synthetic limitation.
- Current live app isv1024; new optimization NOT LIVE. Report docs/nov4-security-performance-audit.md; sanitized logs/evidence .cache/nov4-*. No new performance/whole-catalog/TV/Cast guarantee. Known beacon CSP block remains; expired monitor not restarted.
- Before publication, require approval, exact review-branch push/general+LinuxDocker CI, fresh-main reconciliation and current paired Worker/container rollback. Keep older UI/v1025/v1026 experiments separate. Temporary owned browser fixture and QA tabs closed after verification; no production services restarted.

## Local v1024 Artwork and Runtime Recovery (Historical)
- October 14, 2026, America/Denver. Human approved committing/pushing this expanded v1024 candidate for CI only, with exact-branch CI triggers and hosted-deploy guards. Work is isolated in AnimeTV-artwork-stall-reliability, branch codex/artwork-stall-reliability-v1024, based on reviewed v1023 0c2a05a11d07d79d353fe76a9abb6104fedace4a. Fresh main 6fddc953f37e862beffb1df42601f47a69061829 has catalog-only updates since f803e66; merge these into the review branch without altering main or the reviewed runtime blobs. No production deployment or live configuration change is authorized. Latest public readback is HTTPS 200/Cloudflare/v1022.
- v1023 CI-only branch push already completed: remote exact SHA/tree matched; general CI 38479010509 and Linux/Docker 38479010381 passed. Main was not changed. Those results do not certify v1024. Legacy Vercel account-blocked checks remain separate; do not claim every external status is green.
- Fixed backdrop/banner role precedence, stale season/title image callbacks, exact-identity Nia 1919x1080 original, overridden thumbnail fades, fallback readiness reset and visible decode placeholder with a transform-only reduced-motion-aware loading track. No extra low-resolution preview, full-catalog crawl or image API added.
- Runtime media-error fallback keeps the existing verified source ladder but has one 15s deadline/rejection handling. Save resume before destroying the old UI; dispose its resources; guard late progress/ended/duplicate errors and obsolete recovery completion. This bounds recovery UI, not provider availability or every possible startup/retry path.
- Eleven new focused regressions, full npm check/tests, release tests, isolated ESLint, production build/hash verification and 54 Cloudflare contracts pass. All 28 main Android mirrors are identical on v1024. Backend, CSP, analytics, HLS settings/library, Cast, Supabase, providers, Cloudflare and native TV WIP untouched. Details: docs/v1024-artwork-stall-reliability.md and private .cache logs.
- Production Nia episode 2 advanced continuously through 384.49s during a 390s canary (26 samples, readyState 4, frames 266 -> 9233), then stopped. The intermittent reported stall did not reproduce. Local 1080p playback/seeks/fullscreen and a deliberately hung recovery test preserve resume and end in Retry/source controls. Do not claim universal playback or whole-catalog HD.
- Nia HD original measured 1919x1080 in raw and minified previews. One local image-proxy fetch transiently failed/502 and used its correct same-show fallback; a single confirmation later returned 200. Existing failure guards were preserved. Screenshots inspected inline; export denied by connector policy, with no path workaround.
- Real-clock build passed; only generated bootstrap drift was three expired animeytScheduleAt fields. A second unchanged-generator build using the base commit clock excludes that unrelated output change and passes all 57 output hashes per target. No clock override in app/CI/production. Future real-time CI can regenerate expired schedule fields.
- Raw preview http://127.0.0.1:4199, owned Node PID 54528, loopback only, daily refresh delayed 24h in process environment. Built test preview on 4200 stopped after verification (owned PID 12244); all owned browser tabs closed with emulation reset. Final minified HTTP client hash matches public/client.js; simulated hung recovery reached error controls at 15016ms and retained resume101, with no replay on a late result. Keep older 4197 v1023 preview and separate TV worktree untouched. No required foreground shell work remains running.
- CI-only approval received. Exact branch now added only to general CI/no-deploy container check and blocked in Vercel Git deployment settings, with matching regression guards; publishing workflows untouched. Verify reviewed runtime hashes, stage only scoped files, commit and merge current main catalog changes into this branch, then push without force and verify remote SHA/tree/full Linux/Docker CI. Exact final candidate and CI results go in .cache/v1024-ci-validation.md. Production approval remains separate. Preserve paired v1022 runtime/container rollback and older evidence. Old 24h monitor is expired/deleted, never restart/backfill it.
- Older release/task sections below are historical and do not override this status.

## Current Task: Local v1023 Seek Reliability
- October 13, 2026, America/Denver. Human requested faster loading, intermittent seek-failure investigation and APK emulation; no specific failing episode is known. New worktree AnimeTV-seek-reliability, branch codex/seek-startup-reliability-v1023, base current main f803e66a4dded65f640abdf82e94b64c4802cd1c. Main differs from deployed cb418427ed52d9303ca9e5ddd7f2fb5bbd7303e8 only by catalog data. Human approved CI-only branch preparation/push, exact CI triggers and Vercel branch deploy block. No main promotion, production deployment or live configuration changes authorized.
- Confirmed with failing-then-passing executable regression tests: MP4 recovery load() discarded the seek position; queued recovery could resume paused/ended/hidden video or act on a replacement; seek/load discontinuities reset retry budgets without real progress. Narrow player-only fix retains latest position after metadata and guards recovery identity/intent. URLs, source selection/admission, HLS configuration, Chromecast, Supabase, CSP, backend and Cloudflare config unchanged. Generic recovery guards also apply to HLS without changing its startLoad path or buffering.
- Required v1023 version refs/cache generation and all 28 main Android web mirrors synchronized. Added scripts/test-player-recovery.mjs to normal pipeline tests. Native TV WIP stays separate in ../AnimeTV-network-audit; its final emulator suite passes 7/7 and separate regular decoding canary passes, with earlier transient/harness failures documented.
- Local checks, full regression, isolated ESLint 8.57.1, production build/hash verification and 54 Cloudflare contracts pass. No GitHub/Linux/Docker CI run for this new unpushed candidate yet. Sanitized detailed evidence: .cache/v1023-validation.md.
- Preview raw app remains at http://127.0.0.1:4197, Node PID 12924, loopback-only with process-local daily refresh start delayed 24 hours. Built-assets test preview on 4198 passed exact minified player hash/playback/seek/fullscreen checks and was stopped (owned PID 20728); ignored .cache/built-preview.cjs reuses original routing/security headers. No environment/config file edits. Owned test pages closed and their viewport overrides reset.
- Cache-enabled browser checks: desktop/mobile artwork/layout, one player, decoded regular One Piece 904, large forward/backward seeks. Seek failure fault cases are deterministic tests, not proof of the unknown intermittent provider cause. Warm local assets report zero transfer in sampled ResourceTiming; no production speedup percentage or universal reliability claim.
- Production remains the previously deployed v1022; exact validation and rollback evidence live in ../AnimeTV-episode-startup/.cache/v1022-production-validation.md. v1023 would roll back to that runtime/container pair, not only its Worker UUID. Do not publish a dirty tree or include older TV WIP.
- The old read-only monitor expired and was deleted. Do not restart or backfill it. Completion summary already delivered and private .cache/v1020-monitor-state.json retained in the TV tree.

## Current Task: v1022 Candidate
- Human requested episode-startup/website/Cloudflare optimization. Work is isolated in AnimeTV-episode-startup on codex/episode-startup-v1022, based on current main e746d05606dfa77193e09b6a12fd07cb3b8bef03. Remote main still matched before CI preparation. Human approved CI-only branch push and exact-branch validation/hosted-deploy guards; no main promotion or production deployment/configuration change is authorized.
- One runtime change: warmPlayableStream cancels its unused response body after headers. Callers only warm connections; Range-ignoring origins otherwise keep sending media. Existing one-byte Range, no-store/credentials policy, URL coalescing, source verification/selection, HLS buffering, player/Cast, Supabase and CSP remain unchanged.
- Required v1022 version refs/cache generation synchronized; all 28 main Android mirrors match. Do not mix this with the separate uncommitted TV reliability candidate in AnimeTV-network-audit.
- Four new warmup tests reproduced the v1021 failure and now pass, included in test:pipeline. Five bounded neutral local pairs wrote 640 KiB baseline versus 32 KiB candidate per warmup (95% reduction in origin writes for this fixture, NOT episode startup or Cloudflare billable-byte improvement). Real Chrome independently confirmed one chunk and closed connection.
- npm check/full tests/isolated ESLint/build/build:verify pass. Cloudflare contracts 54/54 and pinned Wrangler/workerd cache runtime fixture pass. Initial benchmark buffer/timer assumptions and the bare-Node workerd invocation were harness issues repaired before final verification.
- Production warm homepage trace: LCP 176ms/CLS 0.03, one lab sample. One Piece 904 baseline decoded/advanced at 1080p with one iframe. Source lookup took about 4.7s/6.9s and continuous-series artwork requested 25 TMDB seasons. Neither provider behavior nor long-series identity mapping was changed; precise click-to-first-frame improvement is not measured.
- Local v1022 desktop/mobile home image/overflow checks pass. Neutral mobile MP4 and desktop HLS decode/advance without media errors; active SW preserves four-byte Range 206 and HLS rewrite. All test playback stopped/owned test tabs closed. Screenshot inspected inline; export to this new worktree was denied, and no path workaround was used.
- Preview http://127.0.0.1:4196/, background Node PID 48620, bound only to loopback. Startup daily refresh delayed 24h for this preview; this is process-local, not a production config change. Owned warmup fixture PID 63940 was stopped. Shared ignored node_modules junction reuses unchanged existing dependencies; no package-lock edits.
- docs/v1022-stream-warmup-efficiency.md records scope, evidence, limits, commands and rollback. Exact v1022 branch added only to general CI/no-deploy Linux check, with matching Vercel preview block and regression assertions. Publishing workflows unchanged. Linux/Docker GitHub CI and hosted v1022 validation remain outstanding; production publishing requires separate approval and latest-main recheck. Production stays on approved v1021; existing v1020 rollback retained. Exact candidate SHA and CI readback will be saved in .cache/v1022-ci-validation.md after the approved push.
- Older release notes below are historical, not a new deployment instruction.

## Current Release
- Codex, October 11, 2026 (America/Denver): preparing v1021; CI-only branch push approved, no production/configuration/monitoring changes.
- Checkout AnimeTV-network-audit, branch codex/console-reliability-v1021, based on current main/v1020 6ccf149ca559f1e68f44d137edffc63a7681deed.
- Two runtime fixes: carousel preload gets canonical href before insertion; player/embed/trailer use modern fullscreen policy with legacy boolean fallback when needed.
- Required v1021 asset/cache version bumps; all 28 Android mirrors byte-identical. No HLS/Cast/source/Supabase/cache-policy/CSP changes.
- Approved CI-only guards: exact branch triggers general CI/no-deploy Linux check; matching Vercel branch block. Publishing workflows/live settings unchanged.
- Full local checks/tests/release-calendar/lint/build/54 Cloudflare contracts pass. Exact final SHA/remote CI evidence goes in .cache/v1021-ci-validation.md after pushing.
- Docs: docs/v1021-console-warning-fixes.md and docs/v1021-production-readiness.md cover scope, validation, checklist and rollback.
- Desktop 1440x900 and mobile 390x844/844x390: carousel art/preload valid, fullscreen enter/exit, decoded 1080p 904 -> 905 and seek pass locally.
- Native fullscreen flags unavailable through DOM wrapper; physical phones, Android APKs, old browser hardware and Chromecast not certified.
- Loopback preview http://127.0.0.1:4195/, background Node PID 39048. Stop streams before closing owned tabs; reset viewport overrides.
- Build-only bootstrap delta excluded through unchanged generator at prior baseline clock; CI still uses real time.

## Production / Rollback
- Keep v1020 live: Git 6ccf149ca559f1e68f44d137edffc63a7681deed; Worker 67501211-4f8c-4fa0-bc46-70d754927707 at 100%.
- Deployment 86a117e6-3da7-4543-b3fe-8186541ce3c2; container a03e7b17-8464-4ab7-80ef-c00efc02efa8, version 29, max 1.
- v1020 image digest 08b4e8af9a2b29128c95a95f2d807f47235289d617cff4596a2bf9d23ba3ef78; exact registry reference in readiness doc.
- Live SW hash 11d6e9fa4b3532d2e33183250a05d78b377c4e20d29822adc1bba62360b80385; .cache/v1020-production-validation.md retains baseline evidence.
- Older v1019 rollback retained. Worker rollback does NOT revert container configuration; no rollback authorized now.
- Read-only monitor monitor-zenkaitv-v1200-for-24-hours unchanged; ends October 13 UTC 04:08 (October 12 22:08 MDT).
- Analytics enforced-CSP block/report-only noise and existing provider faults belong to separate releases; do not hide them.
- No main push, publishing dispatch, purge, DNS/security/credential/billing change without explicit new approval.

## Gotchas
- Primary AnimeTV checkout contains unrelated WIP; never reset it or mix it into this release.
- Deployment uploads working tree: verify exact SHA/tree/cleanliness before any future authorized publish.
- Preserve disabled Supabase, all security/media/source contracts, one basic container and five-minute idle sleep.
- Chrome DevTools stalled previously; in-app browser works. No TLS bypass or signed-media URL/token logging.
- Isolated ESLint avoids dependency edits. No package-lock.json/deploy-vercel.ps1 commits without scoped exception.
