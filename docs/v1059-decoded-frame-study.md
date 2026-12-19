# v1059 decoded-frame study: timestamp-zero submission on recovery

December 17, 2026 | **NO-GO (unchanged)** | Investigation only, no runtime change

Production remains v1049. Candidate v1058 (`765877f0`) is unchanged. This study reproduces the raw-frame failure and isolates its cause. It also evaluates the keyframe-aligned MSE alternative. No player, relay or server code was modified. Nothing was deployed, pushed or committed.

## Summary

- **Reproduced.** On v1058 the failed-backward-seek series gave 4/10 complete passes on this machine, with 6 raw first frames at PTS 0. A separate 4-trial run gave 1/4. The v1058 report had 2/10.
- **Cause.** After the relay `src` swap, Chrome starts its media pipeline at time 0. While probing stream info, the demuxer has already read the first sample after `moov`. Chrome decodes and presents it as the "first frame" while the default-position seek to the target is pending. The race is internal to Chrome. In failing trials the decoded-frame count was often already 1 when `loadedmetadata` reached JavaScript, and `seeking` was already true.
- **Page-level levers ruled out in the real player.** Deferring `play()` until `seeked`, `preload="metadata"` and a poster gave 1/10, 4/10 and 4/10 passes against 4/10 for the control. None reduced PTS-0 submissions.
- **Not caused by** the media layout, the 5-second relay latency or element reuse. The isolated probe passed 15/15 on the exact large-moov fixture, including delayed burst delivery. In the minimal page the same race appears with a lower probability (about 1 in 8 to 1 in 5).
- **Keyframe-aligned MSE avoids it by construction.** When only the GOP containing the target is appended, no sample at time 0 exists to present. Across the generated profiles, MSE-near passed every raw, visible and pixel check once codecs were declared per track. It transferred 0.11–0.37 MB instead of 4.3–4.9 MB, and its first on-target frame was visible sooner.
- **Consequence.** Progressive MP4 cannot meet the unchanged 0.5 s raw-frame gate reliably on Chrome by player-side ordering alone. Meeting it requires a recovery path that feeds Chrome only target-aligned media (MSE with a progressive-to-fragmented remux), or acceptance of the limitation. That decision is pending.

## Environment

- Windows 11, Chrome stable via Playwright 1.64 (`channel: "chrome"`), Node 24.16.
- FFmpeg 9.0.2 essentials build (libx264), from the cached `imageio_ffmpeg` tools folder in `.cache/v1052-media-tools`.
- Local generated test patterns only. No hosted traffic or provider requests.
- `npm run build` was run before browser tests so `dist/` matched HEAD.

## 1. Reproduction on v1058

`node scripts/measure-backward-recovery.mjs 4` (fresh build, unchanged harness):

| Trial | Viewport | Result | Raw first PTS | First visible PTS | Recovery ms |
| --- | --- | --- | ---: | ---: | ---: |
| 1 | web | FAIL raw position | 0 | 120.067 | 5151 |
| 2 | mobile | PASS | 120 | 120.067 | 5188 |
| 3 | web | FAIL raw position | 0 | 120.067 | 5135 |
| 4 | mobile | FAIL raw position | 0 | 120.067 | 5153 |

The 10-trial control (`player-V0`, identical source served unminified) passed 4/10. These counts and the v1058 report's 2/10 are consistent with a timing race rather than a deterministic defect.

## 2. Instrumented sequence

`scripts/v1059-study/diag-backward.mjs` is the v1058 harness plus an init script. The script logs every `src`/`currentTime` assignment, `play`/`pause`/`load` call (with caller), media event and video-frame callback. A representative failing web trial, times in ms:

```
969.4  set currentTime=120            (harness backward seek)
972.5  error                          (direct read 502)
973.0  set src=/api/source?...        retry() in onMediaError
973.5  set currentTime=120 @ readyState 0   primeProgressivePosition()
975.5  loadstart
6055.3 loadedmetadata  readyState 1, seeking=true, currentTime=120, decoded=0
6056.1 play()                          restore() -> startPlayback()
6059.2 FRAME mediaTime=0 presentedFrames=1 readyState=1 seeking=true opacity=0
6067.7 seeked
6072.3 FRAME mediaTime=120
6116.7 FRAME mediaTime=120.067 opacity=1
```

The player's ordering is already the one the HTML specification intends. The target is set as the default playback start position before any metadata, and Chrome has already begun seeking when `loadedmetadata` fires. The PTS-0 frame still arrives a few milliseconds later. In failing V3 trials the decoded count was already 1 at `loadedmetadata`, so the frame was decoded before any listener could run.

Across all 40 in-player trials, 8 of 9 trials with a decoded frame before metadata failed. Trials without one still failed 19 of 31 times. Frame 0 is decoded concurrently with metadata dispatch, whether or not the counter has updated by then.

## 3. Bisection

| Experiment | Script | Raw failures |
| --- | --- | ---: |
| Isolated probe, large-moov fixture, targets 120 and 195 | `diag-probe.mjs large.mp4` | 0/6 |
| Isolated probe, small-moov fixture | `diag-probe.mjs small.mp4` | 0/6 |
| Isolated probe, large fixture, 5 s delay then burst | `META_DELAY=5000 BURST=1` | 0/3 |
| Minimal page, fresh or reused element, several states | `diag-reuse.mjs` (no delay) | 0/24 |
| Minimal page, error-driven swap, 2 s metadata delay | `err`, `err-rate` | 1/10 |
| Minimal page, 5 s metadata delay | `reuse` / `reuse-rate` / `err-rate` / `err` | 1/8, 1/8, 1/8, 0/8 |
| Minimal page, 5 s delay, repeated | `reuse` | 2/10 |
| Minimal page, deferred play / +preload metadata / +poster / error+all | `+late`, `+meta`, `+poster` | 0/10 each |

The minimal page shows the same race at a lower rate. The levers that reached 0/10 there did not transfer to the real player:

| Real player variant (10 trials, alternating web/mobile) | Complete passes | Raw PTS 0 | Median recovery ms |
| --- | ---: | ---: | ---: |
| V0 control (v1058 source) | 4/10 | 6 | 5110 |
| V1 start playback only after `seeked` | 1/10 | 9 | 5163 |
| V2 V1 + `preload="metadata"` during swap | 4/10 | 6 | 5152 |
| V3 V2 + 1x1 poster | 4/10 | 6 | 5120 |

The variants were generated by targeted string replacement in `retry()` and served through `PLAYER_JS=` in the diagnostic harness. They are not committed.

## 4. Keyframe-aligned MSE comparison (December 14 data, analysed here)

The December 14 batches in `.cache/v1059-data` (`scripts/v1059-study/run.mjs`) compare four ways of delivering identical generated media (verified sample-for-sample with FFmpeg framehash) to a plain `<video>`:

- `native-mp4`: progressive MP4 as `src`
- `native-frag`: fragmented MP4 as `src`
- `mse-prefix`: MSE, all fragments from 0 to the target
- `mse-near`: MSE, init plus the fragments from the keyframe at or before the target

Profiles cover 1–5 s GOPs, 0–3 B-frames, 0–2 AAC tracks and edit lists, with desktop and mobile viewports and same-element handoff.

| Mode (all valid trials) | Raw / visible / pixel pass | Median time to visible on-target frame | Median bytes |
| --- | --- | ---: | ---: |
| native-mp4 | 49/49 | 97–177 ms | 4.26–4.52 MB |
| native-frag | 73/73 | 121–315 ms | 3.5–4.9 MB |
| mse-prefix | 41/41 | 815–1285 ms | 3.2–4.9 MB |
| mse-near | 57/57 | 52–134 ms (handoff 308–388) | 0.11–0.37 MB |

The 24 rejected MSE trials (8 mse-prefix, 16 mse-near) (`compare` long profile, `audio` long/video) were probe configuration errors. They declared one `mp4a` for a two-track file, or `mp4a` for a video-only file. Chrome reported "Audio stream codec aac doesn't match SourceBuffer codecs" and "Initialization segment misses expected aac track". With codecs derived per track (`multi`, `tracks` batches) the same media passed every trial. Any production MSE path must derive the codec string from the init segment, never assume it.

The isolated probe does not hit the race even with progressive MP4, so this table does not by itself prove MSE fixes the in-player failure. The structural argument is what matters. With `mse-near`, no sample before the target GOP is ever in the SourceBuffer, so Chrome's start preroll at 0 has nothing to decode. That still needs confirmation inside the real player before any qualification claim.

## 5. Options

1. **MSE recovery with client-side progressive-to-fragmented remux (recommended to evaluate next).** On a relay recovery with target > 0, parse the already-validated `moov` sample tables (stts, ctts, stss, stsc, stsz, stco/co64, elst). Build an init segment (`moov` + `mvex`, empty tables) and per-GOP `moof`/`mdat` from ranged relay reads starting at the keyframe at or before the target. Then append to a SourceBuffer. This touches only the recovery path, keeps the relay's validation rules, and reduces recovery bytes roughly tenfold. Costs: a new MP4 parser and muxer in `player/` (estimated 400–600 lines plus unit tests), a codec string from `avcC`/`esds`, B-frame and edit-list handling, a native-element fallback when parsing fails, and interaction checks with Cast (which uses `castSrc`), AniSkip, subtitles, seeks beyond appended data, and Android WebView MSE support. Behind a flag, it is reversible.
2. **Server-side remux in the container relay.** Same result without client parsing. It moves CPU and memory onto Cloudflare containers and changes relay semantics. Higher infrastructure cost and risk.
3. **Transport tricks** (withholding post-`moov` bytes). Rejected. Chrome's demuxer needs them to produce metadata, so this adds latency to every start and depends on undocumented internals.
4. **Accept the limitation.** Keep the unchanged raw gate failing and document a Chrome-internal preroll frame that is never visible. Release would stay NO-GO under the current criteria.

No option was implemented. Option 1 is a new playback path and needs a scoped decision.

## Reproduction

```
set FFMPEG_PATH=<path to ffmpeg with libx264>
set PLAYWRIGHT_MODULE=<path to playwright/index.mjs>
npm run build
node scripts/measure-backward-recovery.mjs 4
node scripts/v1059-study/gen-layout.mjs                 # writes .cache/v1059-diag/{small,large,tail}.mp4
node scripts/v1059-study/diag-probe.mjs .cache/v1059-diag/large.mp4 120,195 3
set META_DELAY=5000 && node scripts/v1059-study/diag-reuse.mjs .cache/v1059-diag/large.mp4 "reuse,reuse+late,reuse+meta+poster+late" 10
set PLAYER_JS=<variant player.js> && node scripts/v1059-study/diag-backward.mjs 10
```

Raw outputs are kept locally (git-ignored): `.cache/v1059-repro-back4.jsonl`, `.cache/v1059-diag/diag1.jsonl`, `.cache/v1059-diag/inplayer-V0..V3.jsonl`, the `player-V0..V3.js` variants, and the December 14 batches in `.cache/v1059-data/`.

## Not done

Status at the end of the study. The fix built afterwards (MSE recovery) and its results are in `docs/v1059-mse-recovery.md`.

- No fix implemented. Both targeted series remain failing: backward-seek raw 4/10 here, repeated provider failure 0/10 per v1058 (not re-run).
- The repeated-provider (second handoff) series was not re-run. Its PTS-0 signature matches this mechanism, but that is inferred, not separately measured.
- No regression suites were re-run, because no runtime code changed.
- No hosted, staging, 470-start matrix or production work.
- `docs/playback-reliability-progress.md` has an uncommitted edit that pre-dates this session. It splices one paragraph into another (the "staging instance transitioned…" sentence is cut and appended to the final paragraph). It looks accidental. It was left untouched for review.
