# v1059 MSE recovery: engineering report

December 17, 2026. Worktree `AnimeTV-v1036-playback-validation`, branch `codex/v1036-playback-validation`, base HEAD `765877f0` (v1058, NO-GO). Uncommitted. Production v1049 untouched. Nothing pushed or deployed.

The investigation that led here is in `docs/v1059-decoded-frame-study.md`.

## Recommendation: HOLD (local GO, hosted verification outstanding)

Both v1058 mandatory failures pass locally on this candidate, with the 0.5 s threshold unchanged and no assertion changed. It is not a release candidate yet, for three reasons:

1. It is verified only against local fixtures in local Chrome. Staging (real archive.org through the deployed relay, real episodes, the start matrix) has not been run.
2. MSE changes how every resumed same-origin progressive start loads, not only recovery. That is a broader change than the failure it fixes, and it carries a measured cold-resume cost (below).
3. Hosted Android WebView and a real TV device were not exercised. "Android" below means the Android asset copy in desktop Chrome with mobile emulation.

Next step: deploy to staging only, then rerun the targeted series and the start matrix there.

## Root cause (short)

After a `src` swap with a non-zero start, Chrome begins its pipeline at 0. It presents the first decoded sample (PTS 0) during preroll while its default-position seek is still pending, often before `loadedmetadata` reaches JavaScript. No page-level ordering can prevent it; three ordering variants were tried and ruled out. Details: study doc sections 2–3.

## Fix

Resumed progressive MP4 on the same origin now plays through Media Source Extensions. Only keyframe-aligned fragments at or after the target are appended, so the element never holds a sample at time 0 that it could present.

- `player/mp4-remux.js` (new, 398 lines): parses the progressive `moov` sample tables (`stts`, `ctts`, `stss`, `stsz`, `stsc`, `stco`/`co64`, `elst`). It builds an fMP4 init segment and per-piece `moof`+`mdat` fragments from byte ranges, and plans pieces at keyframes or every 2 s. Accepts H.264 (avc1/avc3) plus AAC only. It rejects fragmented, truncated or non-MP4 input with `RemuxError`.
- `player/mse-session.js` (new, 331 lines): the MediaSource session.
  - **Reads:** strict closed-range reads. Each read must be a 206 with the exact length and content range, a non-HTML MIME type, identity encoding, and a consistent size and ETag.
  - **Buffering:** 30 s buffered ahead and 60 s kept behind, with eviction and `QuotaExceededError` recovery.
  - **Seeks:** a seek aborts the read in flight and re-plans from that seek's keyframe.
  - **Read sizes:** the first read after a seek always reaches the piece holding the target. Reads stay at or under 1 MiB until 4 s are buffered, then 4 MiB, matching the relay.
  - **Before any media is appended:** any failure (layout, codec, head read) falls back to the unchanged native load.
  - **After media is appended:** a provider failure becomes fatal. It trims buffered media past the playhead and reports a stall, so the existing failover resumes at the failure point.
- `player/player.js`: `progressiveMseEligible()` decides when MSE applies:
  - start > 0;
  - same origin;
  - not HLS;
  - the relay's upstream must not be `.m3u8`, `.webm`, `.mkv` or `.ts`;
  - `?mse=0` disables it.

  If it applies, both the initial resume (`zenkai-mse` customType) and the relay retry in `installDirectMediaRecovery` use MSE; otherwise they load natively exactly as before. `reloadVideoAtPosition` re-plans the session instead of calling `load()`.
- Versioning: asset version 1059 everywhere plus `CACHE_NAME`. The two new scripts are precached and loaded before `player.js`. 30 Android mirror files are byte-identical.

Not covered (stays native, with the existing behaviour): cross-origin direct starts (archive.org direct), HLS, non-MP4 containers, non-H.264/AAC codecs, already-fragmented MP4, and starts at 0.

## Results (local Chrome, generated neutral fixtures)

| Gate | v1058 | v1059 candidate |
| --- | --- | --- |
| Failed backward seek, `measure-backward-recovery.mjs 10` | 4/10 (V0 control); raw first frame PTS 0 | **10/10**, raw first frame exactly 120.000 every trial (twice, before and after the final change) |
| Backward recovery time (visible), median / max | 5110 ms | 5085 / 5108 ms |
| Relay bytes per backward trial, median | 7.91 MB | 2.84 MB |
| Repeated provider failure, `RECOVERY_CASE=mp4-chain`, web | 0/10 (v1058 report) | **5/5** on the final code; 10/10 across two series |
| Same, Android assets + mobile emulation | 0/10 (v1058 report) | **5/5** on the final code; 10/10 across two series |
| Chain resume error, first handoff | — | 0.000001 s (all 20 runs) |
| Chain resume error, second handoff | — | at most 0.076 s (20 runs) |

Cold resumed start, paired and alternating, 10 pairs, `measure-mse-resume.mjs` (600 s fixture at 2.5 Mbit/s; 50 Mbit/s with 40 ms first byte):

| | first visible frame p50 / p95 | raw frame within 0.5 s | bytes p50 at close | reads p50 |
| --- | --- | --- | --- | --- |
| native (`?mse=0`) | 465 / 605 ms | 10/10 | 1.70 MB | 2 |
| MSE, first build | 1220 / 1260 ms | 10/10 | 5.60 MB | 4 |
| MSE, final | **643 / 903 ms** | 10/10 | 2.36 MB | 3 |

The first MSE build waited behind a full 4 MiB read because its first 1 MiB group stopped before the target piece. A read trace showed this, and it is fixed. The remaining +178 ms median comes mostly from waiting for the whole 1 MiB head read before parsing `moov`, which native Chrome parses as it streams. Native did not show the time-zero race on cold starts in this benchmark. On cold resume, the benefit is the guarantee; the cost is latency.

## Tests

- `scripts/test-mp4-remux.mjs` (new, node:test, FFmpeg): covers plain, B-frame, long-GOP with 2 audio tracks, tail-`moov` and 10 s GOP layouts at 4 targets each. Remuxed packets (dts, pts, size, md5) must equal the source from the chosen keyframe, and must decode with `-xerror`. It also checks that fragmented, truncated and HTML input are rejected. Three injected mutations (drop `ctts`, shift `tfdt`, choose an earlier keyframe) each made it fail. It skips without FFmpeg.
- `scripts/test-mse-session-browser.mjs` (new, Chrome, 6 cases, all pass):
  - resume plus 4 seeks presents only target frames;
  - playback reaches `ended`;
  - reads are bounded and start at the target keyframe;
  - a mid-stream HTML response is fatal;
  - a failing first read falls back to native;
  - a fragmented source falls back to native.
- Unit suites: animeyt-provider, mp4-remux and player-recovery 48/48; range-delivery, episode-pipeline, player-url, static-build and cast-ladder 206/206. `npm test`, `npm run check`, `check-asset-versions` and `check-mirror-sync` all pass. `npm run build` succeeds, and `dist/player` contains both new scripts.
- Lint was not run: ESLint is not installed locally, and installing it needs a download.

### Test-harness changes (no assertion changed)

- `test-animeyt-provider.mjs`, `test-player-recovery.mjs`: VM sandboxes declare the new globals `MSE_PROGRESSIVE`/`mseSession`, so `player.js` loads in them.
- `measure-backward-recovery.mjs`: serves the two new player scripts, and swaps only `player.js` for the baseline variant.
- `test-playback-recovery-browser.mjs`: the fault model paced only open-ended range reads to `livePosition`. MSE issues closed ranges, so without pacing it could prefetch past the injected failure point and fail over far later than the provider failure it simulates. The first chain run timed out at that point. Pacing now applies to every ranged read. The fault, its position and all assertions are unchanged.

## Risks and limits

- **Scope:** every same-origin resumed progressive start changes path, not only recovery. If that is too broad, the narrower option is MSE for relay recovery only (the `installDirectMediaRecovery` swap). Initial resume would then stay native and keep the race.
- **Fatal path:** a mid-stream provider fault fails over immediately, even with up to 30 s buffered. Native behaves similarly once its buffer drains. Nothing here measures user-visible difference on real hosts.
- **Memory:** about 30 s ahead and 60 s behind of SourceBuffer data, with eviction. It has not been measured on low-memory TV devices.
- **Interactions:** with MSE, `video.src` is a `blob:` URL. No player code reads `video.src` or `currentSrc`, and Cast uses the `castSrc` parameter, so neither is affected by inspection. Subtitles, AniSkip segments and quality or audio-language switching under MSE were not exercised.
- **Codecs:** H.264 plus AAC only. Other codecs fall back to native before playback starts, with a `recover` message reason `mse-native:…`.
- **CI:** the remux tests skip in CI without FFmpeg.
- **Pre-existing:** the uncommitted edit in `docs/playback-reliability-progress.md` pre-dates this work and was left untouched.

## Not done

- Staging or production deployment, hosted archive.org, real episodes, and the 470-start matrix.
- The 30-minute `RECOVERY_FULL` runs and the remaining `RECOVERY_CASE` matrix (mp4-start/30/60/90, resumes). Only backward-seek and mp4-chain ran.
- Real Android WebView, TV hardware, Safari/iOS (MSE availability there differs; `supported()` falls back to native).
- Lint.
- No commit, push or deploy.

## Reproduction

```
FFMPEG_PATH=<ffmpeg> PLAYWRIGHT_MODULE=<playwright/index.mjs>
npm run build
node scripts/measure-backward-recovery.mjs 10
RECOVERY_CASE=mp4-chain node scripts/test-playback-recovery-browser.mjs
RECOVERY_CASE=mp4-chain RECOVERY_ANDROID=1 RECOVERY_MOBILE=1 node scripts/test-playback-recovery-browser.mjs
node scripts/measure-mse-resume.mjs 10          # MSE_TRACE=1 adds read timing
node scripts/test-mse-session-browser.mjs
node --test scripts/test-mp4-remux.mjs
```
