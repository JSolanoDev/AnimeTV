# v1059 MSE recovery: engineering report

December 18, 2026. Branch `codex/v1036-playback-validation`. First commit `83460427` (pushed). The local-gate fixes below are in a follow-up commit (asset version 1060), `ce9767e1`. Production v1049 untouched.

The follow-up uses a new asset generation, 1060, because the 1059 assets were already pushed to the staging branch and modified assets must not reuse a generation.

The investigation that led here is in `docs/v1059-decoded-frame-study.md`.

## Status

All mandatory local gates pass on the final code (table below). Staging was not deployed. An early staging promotion of `83460427` was pushed by mistake before the gate list arrived. Its workflow run (50185581509) was cancelled during asset preparation. Its deploy and readiness steps were skipped, so staging still serves v1057. The staging branch ref points at that promotion commit. It was not rewound, because that needs a force-push.

Recommendation: **GO for isolated staging only**, using the exact gated commit. Then repeat the previously failed hosted scenarios. Start the 470-start matrix only after those pass. This is not a production recommendation.

## Root cause (short)

After a `src` swap with a non-zero start, Chrome begins its pipeline at 0. It presents the first decoded sample (PTS 0) during preroll while its default-position seek is still pending, often before `loadedmetadata` reaches JavaScript. No page-level ordering can prevent it; three ordering variants were tried and ruled out. Details: study doc sections 2–3.

## Fix

A resumed progressive MP4 on the same origin, and the relay recovery retry, play through Media Source Extensions. Only keyframe-aligned fragments at or after the target are appended, so the element never holds a time-zero sample it could present.

- **`player/mp4-remux.js`:** parses the progressive `moov` sample tables (`stts`, `ctts`, `stss`, `stsz`, `stsc`, `stco`/`co64`, `elst`). It builds an fMP4 init segment and per-piece `moof`+`mdat` fragments, with pieces at keyframes or every 2 s. It accepts H.264 (avc1/avc3) plus AAC only, and rejects fragmented, truncated or non-MP4 input.
- **`player/mse-session.js`**, the MediaSource session:
  - **Reads:** media reads are closed ranges. Each must be a 206 with the exact range and length, a non-HTML MIME type, identity encoding, and a consistent size and ETag. A transient failure gets one retry, which requests only the bytes still missing.
  - **Head read through the relay:** an open-ended `bytes=0-`, the same request native Chrome sends, so the relay can apply its verified archive continuation. A response of 2 MiB or less is read whole. For a longer one, MSE reads the first 1 MiB and cancels the rest, as native Chrome does. Direct (non-relay) URLs keep a closed 1 MiB head read.
  - **Read sizes:** the first read after a seek always reaches the piece holding the target. Reads stay at or under 1 MiB until 10 s are buffered, then 4 MiB, the relay's chunk size.
  - **Read-ahead:** 30 s while playing, 10 s while paused (native Chrome stops reading when paused).
  - **Memory:** at most 120 s buffered in total; ranges farthest from the playhead are evicted first, and the playing range keeps 60 s behind. `QuotaExceededError` frees played media and retries.
  - **Reuse instead of re-reading** (gate 6): received and validated bytes, including the prefix of a read a seek cancelled, are kept in a 16 MB span cache. Built fragments are kept in an 8 MB LRU cache. A piece already in memory is appended at once, and network reads start at the first piece that isn't. Native Chrome gets the same effect from its media cache.
  - **Seeks:** a seek cancels the read in flight. Whole pieces it already received are salvaged into the cache. Reads never transfer in parallel.
  - **Before the first append:** any failure (layout, codec, head read) falls back to the unchanged native load.
  - **After media is appended:** a provider failure is fatal. Media buffered past the playhead is trimmed and a stall is reported, so the existing failover resumes at the playback position.
- **`player/player.js`:** MSE applies only when all of these hold (gate 7):
  - start > 0;
  - same origin;
  - not HLS;
  - the relay's upstream is not `.m3u8`, `.webm`, `.mkv` or `.ts`;
  - MSE is supported.

  Ordinary starts at 0, cross-origin sources, HLS and other containers stay native, as before. `?mse=0` disables MSE (gate 8). `reloadVideoAtPosition` re-plans the session instead of calling `load()`.
- **Versioning:** asset version 1060 (first commit: 1059) plus `CACHE_NAME`. Both new scripts are precached, and the 30 Android mirror files are byte-identical.

## Gate results (local Chrome, generated neutral fixtures)

All 39 steps of one sequential queue ran on the final code, with no code change during or after the run (`.cache/v1060-gates/summary.txt`, every step exit 0).

| # | Gate | Result |
| --- | --- | --- |
| 1 | Linux CI (check, tests, release tests, lint, build+verify) and Docker container validation | `83460427`: CI and container check passed. `ce9767e1`: CI (run 50285771755) and container check (run 50285771740) passed. Locally on the final code: the CI lint command, `npm run check`, `npm test`, `build:verify`, the Android mirror comparison and the 8 related unit suites pass |
| 2 | 30-minute normal and degraded playback (`RECOVERY_FULL`) | All profiles (AnimeNeon, AnimeYT, TioAnime, AnimeAV1), AnimeNeon normal delivery, and AnimeNeon with dropped connections: every run reached 1819.9 s with 30/30 seeks, largest seek error 0.067 s, no errors, and longest frame gap 0.43–0.81 s |
| 3 | Remaining recovery regressions | 22 standard cases: web and Android assets pass. Fault cases mp4-start/30/60/90/chain: web and Android assets pass, largest recovery position error 0.267 s (web) and 0.200 s (Android). Resume series (10 targets, plus an audio variant): pass. Backward seek over 9 file layouts and fault modes (including the interrupted head read): 9/9 |
| 3a | Failed backward seek, 10 trials (v1058: 4/10, raw PTS 0) | **10/10**. Raw first frame exactly 120.000; recovery median 5131 ms, max 5178; 2.84 MB relay per trial (v1058 control 7.91 MB) |
| 3b | Repeated provider failure, mp4-chain (v1058: 0/10) | **10/10** on the final code (5 web, 5 Android assets); largest position error 0.267 s |
| 4 | Subtitles, AniSkip, audio, quality, Cast | See below |
| 5 | Cleanup, cancellation, bounded memory | Over a 240 s run at 8×: at most 122 s buffered and 99.5 s behind. Leaving the player closes every read. A provider switch closes the old session's reads within 1.5 s and issues none afterwards |
| 6 | Repeated seeks and provider switches | 10 waited seeks plus a 5-seek burst: every first frame within 0.5 s of its target, and no parallel transfers. Re-fetched bytes 0 (native 1.51–1.64 MB); total 18.27 MB (native 19.99–20.25 MB). Web and Android assets |
| 7 | MSE scope | Start at 0: native. Resumed same-origin MP4: MSE. Cross-origin: native. Non-MP4 upstream: native |
| 8 | `?mse=0` | Resumes natively |
| 9 | Unrelated document changes | `docs/playback-reliability-progress.md` (pre-existing edit) and `scripts/v1059-study/` left uncommitted |

### Gate 4 in detail

- **Subtitles:** a VTT cue renders through ArtPlayer on an MSE resume (tested).
- **AniSkip:** the skip button appears inside the intro under MSE. Clicking it seeks past the intro, and the first frame after the skip is at the segment end (tested).
- **Quality switching:** exists only for HLS levels (`hlsLevels`). MSE never handles HLS, so this path is unchanged (by code inspection and the scope tests).
- **Audio switching:** the player has no audio-track switching for progressive MP4; the parent's `audiolang` command is not handled by the player. HLS audio is unchanged. For multi-track MP4, the remuxer plays the first enabled audio track, which is Chrome's native default. That selection is covered by the remux unit tests' 2-audio-track fixture.
- **Chromecast:** Cast loads the `castSrc` parameter (`castMediaUrl()`), never `video.src`, and no player code reads `video.src` or `currentSrc`. So the `blob:` URL never reaches a receiver. This is verified by inspection only: no Cast receiver was available.

### Cold resume cost

Paired, alternating, 10 pairs; local throttle of 50 Mbit/s with 40 ms to first byte.

| | first visible frame p50 / p95 | raw frame within 0.5 s | bytes p50 at close |
| --- | --- | --- | --- |
| native (`?mse=0`) | 486 / 585 ms | 10/10 | 1.84 MB |
| MSE (final) | 625 / 861 ms | 10/10 | 2.36 MB |

MSE adds about 140 ms at the median, and about 280 ms at p95, to a cold resume. Most of it is waiting for the whole 1 MiB head read before the `moov` can be parsed; native Chrome parses as it streams. Native did not show the time-zero race on cold starts here. MSE buys the guarantee at that latency cost.

## Fixes made while running the gates

Each was found by a failing gate, and the gate was rerun afterwards:

- **Eviction (gate 6):** a forward seek dropped everything more than 60 s behind the playhead, including ranges the user returns to. Replaced with the 120 s distance-ordered budget.
- **Re-reading (gate 6):** keyframe restarts and seek-cancelled reads re-fetched bytes already received; fixed with the span and fragment caches. Paused read-ahead was capped at 10 s, because MSE kept reading 30 s ahead while paused and transferred more than native.
- **First frame behind a suffix (gate 3b):** once the head bytes were cached, the first media read started after them. The pump waited for the whole read before appending, so the target frame waited on read-ahead. Pieces already in memory are now appended first. Without this, mp4-chain failed deterministically.
- **Interrupted head read (gate 3, backward layouts):** two layouts showed a raw first frame at 0. MSE's closed 1 MiB head read got no relay continuation when the archive read was cut off, so MSE fell back to native, which then hit the time-zero defect. A traced run showed Chrome failing such a fetch at the headers (`ERR_CONTENT_LENGTH_MISMATCH`) with zero bytes delivered, so retrying only the missing suffix was not enough on its own. The relay head read is now open-ended, like native, and gets the relay's verified continuation.
- **Unbounded head response (gates 3 and 3b):** the open-ended head read first rejected responses over 2 MiB. A relay returns the whole file for `bytes=0-` when the upstream isn't a direct `.mp4`, and so does the test harness. MSE fell back to native, and the extended, resume and chain cases failed. MSE now reads the first 1 MiB of such a response and cancels the rest. The full queue was then rerun from the start.

### 30-minute comparison with v1058

On the same machine, the v1058 baseline failed the all-profile 30-minute run: TioAnime and AnimeAV1 stopped decoding at about 52.6 s while `currentTime` kept advancing, and AnimeYT and AnimeNeon completed only 2 seeks with about 4 s frame gaps. That is pre-existing behaviour on native playback, not caused by MSE. v1060 passes all four profiles with 30 seeks each.

## Test-harness changes (no existing assertion changed)

- `test-playback-recovery-browser.mjs`: the fault model paced only open-ended reads to the playback position. MSE issues closed media ranges, so pacing now applies to every ranged read. Fault position and assertions are unchanged.
- `test-animeyt-provider.mjs` and `test-player-recovery.mjs`: VM sandboxes declare the new globals. `measure-backward-recovery.mjs` serves the new player scripts.
- **New tests:**
  - `test-mp4-remux.mjs` (node:test with FFmpeg);
  - `test-mse-session-browser.mjs` (6 cases);
  - `test-mse-player-browser.mjs` (11 cases on the built player; `--android` for the asset copy).

  The new player test's transfer rule was tightened while being written. Re-fetched bytes are bounded by one 64 KiB in-flight server write per cancelled read, because a cancel can drop bytes already sent. Total transfer must not exceed native.

## Risks and limits

- **Scope:** every resumed same-origin progressive MP4 start changes path, not only recovery, with the cold-resume cost above.
- **Outage behaviour:** with 10–30 s buffered, MSE keeps playing buffered media after a provider starts failing. In mp4-chain it fails over about 3.4 s later than native did, at the right position. Real outages may see a longer delay before failover.
- **JS memory:** up to 24 MB of caches per session, on top of at most 120 s of SourceBuffer media. Not measured on TV hardware.
- **Codecs:** H.264 plus AAC only; everything else falls back to native before playback.
- **CI:** the remux and browser tests need FFmpeg and Chrome. They are not in CI, which skips the remux tests.

## Hosted staging (v1060)

`ce9767e1` was promoted with an identical tree as staging commit `038a3c92` (parents `4548de34` and `ce9767e1`, normal push). Deploy run 50286277131 passed every step, including hosted readiness. The served page references only `?v=1060`. Eight assets (index, client, utils, service worker, player HTML and JS, `mse-session.js`, `mp4-remux.js`) matched the local build. Production v1049 was not touched.

Case 1 (index 1, episode 9), Chrome, sequential. Every attempt is kept in `.cache/v1060-hosted/` (local only).

| Scenario | v1057 | v1060 attempt 1 | v1060 attempt 2 |
| --- | --- | --- | --- |
| AnimeYT, forced backward-seek fault, 120 s | Fail (relay check) | **Fail.** `/api/animeyt/sources` never answered; no media requested; no first frame within 12 s | Pass. Fault armed; recovery 0.027 s from position; gap 2555 ms; played to 240 s |
| AnimeYT, unforced, 120 s | Fail (lost player) | Pass. 0.020 s; gap 2965 ms | not rerun |
| AnimeNeon only, 120 s | Fail (59.6 s) | **Fail.** Native start at 0. A relay 502 at byte 8814592 made the media fail at 34.4 s; the replacement made no media request within 25 s | Pass. Both seeks, no gaps |
| AnimeYT, region to 195 s, unforced | Fail (lost player) | Pass. 0.036 s; gap 3066 ms; played to 315 s | not rerun |
| AnimeYT, region to 195 s, forced fault | Fail | Pass. 0.039 s; gap 2340 ms; played to 315 s | not rerun |

Neither failure reached the MSE path: one never got a source, and the other failed during native playback from 0. The AnimeNeon replacement making no request for 25 s is an unexplained recovery stall and is not counted as passed. The hosted targeted gate is therefore **not cleanly passed** (5 of 7 attempts), and the 470-start matrix was not started.

## Relay reconnect (v1061)

The AnimeNeon stall from hosted attempt 1 was reproduced locally and fixed.

**Root cause.** A relay progressive source (served through `/api/source`, not HLS and not the archive.org direct-to-relay path) had no in-place retry. One 502 on a single range made the element fail with a network error (code 2). The player reported `playback-error` to the page at once. The page excluded the media URL and, with one provider isolated, had no fallback. ArtPlayer's own retry then reloaded the same URL from time 0, which presented a frame at PTS 0. That matches the hosted trace: media error at 34.4 s and no useful replacement request within 25 s.

**Reproduction.** A new case in `scripts/test-mse-player-browser.mjs` makes the local relay return one 502 from byte 6 MiB. On the v1060 code it failed with "first frame after reconnect 0 vs failure at 7.106726". The trace showed error code 2 at 7.0 s, a page `error` (`playback-error`), then frames from 0.

**Fix (`player/player.js`, `installRelayReconnect`).** On a code-2 error for a same-origin `/api/source` source after playback has started, a capture-phase listener stops the event before the library's retry. It reconnects the same relay once at the playback position, through MSE where eligible (native `src` plus position priming otherwise). There is a 12 s deadline and at most one reconnect per 30 s of playback. A failure that persists is still reported to the page, so provider failover for dead sources is not delayed. HLS and the archive.org path keep their own recovery. Casting and paused previews are excluded.

New Chrome checks (web and Android asset copies, both pass):

| Case | Result |
| --- | --- |
| One 502 mid-stream | Failure at 7.118 s; first frame after it 7.083 s; gap 635 ms; one reconnect; no page error; played 15 s past the failure |
| 502 that persists | Page receives `playback-stalled:mse-status-502:0` after exactly one reconnect |
| One 502 during an MSE resume at 61.3 s | Absorbed by the session's suffix retry; no reconnect, no page error, reached 110 s |

The full 39-step local gate queue was rerun on the v1061 code in one sequential pass (`.cache/v1061-gates/`, local only). Every step exited 0 and the mirror diff was empty. Highlights: backward seek 10/10 (raw frame 120.000), extended fault cases within 0.067 s of position, chain runs 10/10, and the three 30-minute runs reached 1819.9 s with 30/30 seeks and no errors (AnimeNeon drop: longest gap 674 ms).

## Hosted staging (v1061)

`8dbc16d9` passed CI (50329510547) and the container check (50329510509). It was promoted with an identical tree as staging commit `b82ec991` (parents `038a3c92` and `8dbc16d9`, normal push). Deploy run 50330148442 passed every step. Health is ready, the page references only `?v=1061`, and the same eight assets match the local build. Production v1049 was not touched.

Case 1, Chrome, sequential, nine runs. The harness exits 0 even when a run fails, so each row was judged from its JSON, not its exit code (`.cache/v1061-hosted/`, local only).

| Run | Result |
| --- | --- |
| AnimeYT, forced seek fault, 120 s (3 runs) | Pass ×3. Recovery 0.008, 0.023 and 0.005 s from position |
| AnimeYT, unforced, 120 s | Pass |
| AnimeYT, region to 195 s, unforced | Pass. 0.006 s |
| AnimeYT, region to 195 s, forced fault | Pass. 0.039 s |
| AnimeNeon only, 120 s (3 runs) | Pass, **Fail**, Pass |

**The AnimeNeon failure.** At 105.5 s the upstream rejected range 21397504 (relay 502 after its own quick internal retry). The new reconnect fired once, as designed. Its requests got immediate 502s (116 ms) because the relay then holds a **15 s failure cooldown** for that media target (`SOURCE_FAILURE_TTL_MS`, with `Retry-After`). MSE's head read and the native fallback both failed inside that window, so the player reported the failure. With one provider isolated and the failed URL excluded, the page correctly found no backup. The harness saw no replacement frame within 25 s.

So v1061 fixes the instant failure on a one-off range error, but it cannot survive an upstream failure that trips the relay cooldown. Riding one out in place means waiting about 14 s for the cooldown. That would still fail this harness, whose observation needs 120 s of media within 124 s. Shortening the cooldown would loosen a load protection. Neither was done without a decision. The 470-start matrix was not started.

## Waiting out the relay cooldown (v1062)

Decision (product owner): wait out the relay's failure cooldown in the player rather than shorten the cooldown.

Before reattaching, the reconnect now sends a one-byte probe (`Range: bytes=0-0`) to the same relay URL:

- **Probe answers 206 or 200:** reattach at the position as in v1061.
- **Probe answers 502/503/504 with `Retry-After` (or `retryAfterMs` in the JSON body):** wait that long plus 250 ms, then probe again.
- **Network error:** wait 1 s, then probe again.
- **Limits:** at most 4 probes, all within a 20 s budget (`RELAY_COOLDOWN_BUDGET_MS`). The relay's 15 s cooldown fits. A 403/429 cooldown (60 s) does not, so the failure is reported to the page immediately and failover is not delayed for it.
- **When it ends:** the 12 s progress deadline now starts at the reattach. The op is cancelled on player cleanup.

No media read is spent inside the cooldown, so the relay's protection is unchanged. The cost is up to about 15 s of loading before playback continues at the same position. A viewer with other providers now waits up to that long before failover instead of getting an immediate handoff.

The local relay fixture can now simulate the cooldown: after a fault, every request gets a 502 with `Retry-After` until it ends. Two new checks, run three times each:

| Case | Result |
| --- | --- |
| 4 s cooldown after a failure | One probe met the cooldown; no media read inside it; resumed 4.7 s later within 0.035 s of the failure point; no page error |
| 60 s cooldown | One probe; reported to the page 2–3 ms after the media error (`playback-stalled:relay-reconnect`) |

The two reconnect checks now measure the first frame after the reconnect's reload (`loadstart`), not after the error event. Chrome can present a frame already in flight as the error fires, which made one run report a 3 ms gap. This makes the checks stricter. The cooldown check also requires the resume to come at least 2.5 s after the error, so a raced reattach fails.

Limit: the hosted benchmark's observation needs 120 s of media within 124 s of wall clock. A run where the upstream fails long enough to trip the cooldown will still fail that phase, even though playback now continues at the position.

## Seeks during the cooldown wait (v1063)

The v1062 cooldown suite found that a seek made while the reconnect waited out the cooldown was lost. This happened on web and Android, for single and rapid seeks from the parent and the keyboard: the player resumed at the failure point. Cause: only the direct-media recovery installed `retargetRecovery`, so on relay sources the seek reached the errored element and `reattach` used the stale target.

Fix: while a reconnect is pending, it owns `retargetRecovery`. It keeps only the latest target and primes it if the reattach has already begun. `currentPlaybackTime()` reports the pending target, so +/-10 s keyboard steps accumulate. The cooldown, the 20 s budget, the 4-probe limit and the once-per-30 s limit are unchanged. Stale callbacks are still guarded by op identity, and both hooks are released on dispose.

`scripts/test-mse-player-browser.mjs` now has 34 checks (web and Android, 34/34 each). No existing assertion was removed. The new checks cover:

- a 15 s cooldown (the relay's own TTL) resumed at the position within the 20 s budget;
- 10 Retry-After variants: malformed, negative, HTTP-date, body-only, excessive, overflowing and missing. They either resume or are reported, with bounded probes and no rapid retry;
- rapid and single parent and keyboard seeks during the wait, which resume at the new position;
- episode change, provider switch and player close during the wait, which cancel the reconnect with no stale requests;
- settings (rate, volume, muted) preserved.

### v1063 local qualification (47/47 steps passed, `.cache/v1063-gates/`)

- Units, npm test, check, lint, build verify and the Android mirror.
- Layout, backward recovery (10) and the resume bench.
- The MSE session and player suites (web and Android).
- Standard and extended recovery (web and Android), resumes and resumes-audio.
- 10 consecutive mp4-chain runs on web and 5 on Android.
- 30-minute runs: all four profiles in one Chrome, AnimeNeon normal and drop, and AnimeAV1, TioAnime and AnimeYT each alone. Every run completed with no errors and every seek decoded at its target. Max decoded-frame gaps: 0.18 to 0.47 s in the four-profile run, and up to 0.73 s in the single-profile runs (AnimeNeon normal 0.73, drop 0.71, TioAnime 0.72, AnimeYT 0.43, AnimeAV1 0.23).

### HLS full-all failures on v1062 and v1061

The four-profile 30-minute run failed on v1062 (twice) and on v1061 (once). In each case, both HLS players' decoders froze at the same moment in a single headless Chrome. All segments had been delivered (200 in under 15 ms), about 90 s was buffered, and the MP4 players in the same Chrome were unaffected. Each HLS profile passes alone and in pairs in separate processes on both builds. Classified as pre-existing browser resource contention in the test configuration, not a product regression. Every failed attempt is preserved in `.cache/v1062-hls/` (see `CLASSIFICATION.md`). On v1063, the four-profile run passed.

## Not done

- Hosted retest of v1063, a clean pass of the hosted targeted scenarios, and the 470-start matrix.
- Real Android WebView, TV hardware, Safari/iOS (where `supported()` falls back to native), and a real Cast receiver.

## Reproduction

```
FFMPEG_PATH=<ffmpeg> PLAYWRIGHT_MODULE=<playwright/index.mjs>
npm run build
node scripts/measure-backward-recovery.mjs 10
RECOVERY_EXTENDED=1 node scripts/test-playback-recovery-browser.mjs        # + RECOVERY_ANDROID=1 RECOVERY_MOBILE=1
node scripts/test-playback-recovery-browser.mjs                              # 22 standard cases
RECOVERY_RESUMES=1 node scripts/test-playback-recovery-browser.mjs
RECOVERY_FULL=1 node scripts/test-playback-recovery-browser.mjs              # 30-minute, all profiles
RECOVERY_FULL=1 RECOVERY_PROFILE=AnimeNeon RECOVERY_DELIVERY=drop node scripts/test-playback-recovery-browser.mjs
node scripts/test-mse-player-browser.mjs                                     # --android for the asset copy
node scripts/test-mse-session-browser.mjs
node scripts/measure-mse-resume.mjs 10
node --test scripts/test-mp4-remux.mjs
```
