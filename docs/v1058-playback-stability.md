# v1058 metadata-aware recovery and playback stability

December 14, 2026 | **NO-GO** | Development branch only

Retain production v1049. The relay recovered a forced failed backward seek on the same player in all ten trials. Eight trials still submitted an off-target initial frame. No rollout or staging deployment was attempted.

## Identity and scope

- Baseline `abdfb78d7188ef45c9fd73e3205c35f4aca63268` with the v1057 evidence commit `73abfc59204692960900799cb31d80395b3e59da`. The latter adds instrumentation and a server comment without changing runtime logic.
- Candidate `f38fac80fabc59e3f1edd7930853445b1d5799cd`. The first two long controls and initial mobile chain began before the final direct-source error handler change. Their synthetic relay provider does not install that Archive-only handler. These controls exercised the candidate server and preview logic. Subsequent repeated backward and chain suites used the final runtime.
- Only FFmpeg-generated neutral MP4s were played. Browser tests used Chrome with local web or Android assets, including a mobile viewport. No native device claim, hosted traffic comparison, or independent FX E9 file verification. No production traffic, Cloudflare deployments, capacity, idle policy, readiness, security, JKAnime defaults or recurring resource changes.
- [Request, timing and frame evidence](v1058-qualification.jsonl) records separate attempts. Multiple isolated browser processes ran concurrently. Timings include local scheduling and have no standing as Cloudflare latency measurements.

## Metadata boundary and delivery

The [v1057 sample table analysis](v1057-range-delivery.md) placed the end of ftyp plus moov at 1,074,308 bytes. A 1 MiB initial range ends 25,732 bytes short. The player could return after four seconds to a failed direct reader even with relay progress. This timer decision was reproducible with a *different* metadata size. A large reported buffer alone says nothing definitive about available samples or decoder progress.

The relay inspects only top-level headers already in the validated prefix. It stops at mdat, unsupported boundaries and invalid box sizes. On an eligible open-ended initial Archive MP4 request with a strong ETag, a front moov ending between 1 and 2 MiB can extend the response exactly through the metadata. One If-Match suffix is allowed. It shares the same transfer allowance if the initial connection breaks. The complete ordinary prefix is streamed before the planned suffix, without a full metadata buffer or cross-request cache. A planned suffix is not a failed-source retry. Unexpected failures still respect host cooldown. The size, total, offsets, ETag, MIME, encoding, body count and cancellation checks remain in force. Larger or unrecognized layouts retain ordinary range behavior.

| Control | Metadata end, exclusive | Observed behavior |
| --- | ---: | --- |
| Small front | 14,232 | Already inside first range. No planned extension. |
| Large front | 1,066,928 | Requested exactly 18,352 extra bytes. On interruption at byte 262,144 the same single request finished the remaining 804,784 bytes. |
| Tail | 5,984,907 | No walk through mdat. A separate tail range matched the generated file. |

The corrected HTTP response simulation passed 20/20 expectations. Three baseline truncations and the changed-tag continuation were rejected as expected. All accepted reads matched the expected SHA-256. The first fixture run advertised a tail range beyond EOF, yielding five 502 assertion failures. Both versions correctly rejected the malformed ranges. The corrected fixture clamps the upper bound to EOF. See `layouts` and `layouts2` for both runs.

Initial metadata completion cannot control every subsequent browser request. The ten backward trials all requested a media range following moov. Some reads overlapped subsequent seeks. Eight local experiments adding 0, 16, 128 or 4096 bytes after moov still generated follow-up reads. Eight more capping the next read to 16–256 KiB sometimes triggered additional requests. No experimental padding or second-read caps shipped. The exact suffix did not include extra media bytes. Zero unnecessary end-to-end transfer duplication is unproven.

## Ownership and deadlines

A seek generation cancels stale seek checks. A single active relay operation owns metadata restore, progress observation and expiry. New seek commands retarget that operation. Native media seeks own cancellation of superseded range reads. The deadline is still eight seconds with the pre-existing narrowly scoped presentation grace. Recent progress at four seconds can retain the relay inside the same budget. A hard direct error prevents returning to that resource. Relay reconnect is single-use and independent of the generic playback counters. An exhausted native error is passed to the existing source fallback instead of allowing a second library reload loop.

The owner is released on advancing on-position frames. Startup, stall and scheduled recovery are canceled on transfer, and a play generation invalidates stale autoplay rejections. The preview stays covered until a non-seeking frame matches both the intended time and current clock within 0.5 seconds. Initial progressive resume defers autoplay on browsers with frame callbacks. The expiry path cannot reveal an unverified preview. Frame time and callback visibility remain separate assertions.

## Controlled failed backward seeks

Chrome first decoded a forward seek to 195 seconds, then made a backward seek to 120 seconds into an unbuffered region. New direct reads returned 502. The real HTTP loopback relay supplied the large front metadata over about five seconds. The baseline gave up after 819,200 bytes, returned to direct and repeatedly failed until the 12-second test timeout. The initial candidate diagnostic recovered in 5,092 ms but failed its raw-frame assertion.

Ten subsequent attempts alternated desktop and mobile-sized Android assets. All ten retained the same element, reported a single failed direct read, switched to relay, preserved mute, 0.37 volume and 1.25× speed, then decoded 130 and 120 seconds. No page errors were recorded. Time to two on-target frames with positive opacity ranged from 5,070 to 5,156 ms, median 5,104 ms. Maximum first visible error was 0.134 s rounded up. **Only 2/10 passed the complete gate**. Eight first raw callbacks reported PTS zero. The nine additional layout/delivery combinations recovered visibly and completed both seeks, with only one passing the raw gate.

## Submitted frames and presentation

A paused Chrome run targeting 195.99 s reported metadata at 59 ms, seeking at 61 ms, four decoder frames counted at 70 ms and the first submitted PTS at zero while opacity was zero. Seek completion came at 99 ms, the first positive-opacity sample at 195.933333 s at 100 ms, and play at 102 ms. This shows a submitted pre-seek frame even before autoplay. Decoder counters do not identify the PTS of every internal preroll frame. The callback and computed opacity are a visibility proxy, not a physical display capture.

The original ten-target probe failed the raw gate five times. Disabling library autoplay alone, media start fragments, waiting for seek completion, combinations with metadata preload and a poster did not eliminate zero submissions. The candidate ten-target probes had five raw failures in the first run, six with detailed frame counters and one with an added silent AAC track. All 30 visible samples met the gate. These are small diagnostic runs. Timing and scheduling differed between probes. No assertion excludes hidden callbacks.

## Regression checks and reproduction

[Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/49381236956) and [Docker integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/49381236924) passed for the candidate without deploying. Windows local checks reported 945 passed test entries and 17 platform-specific skips. These are entries across commands and can overlap. Both build outputs verified 57 hashes. The web and Android asset mirrors passed the consistency check. Existing regular artwork fallback warnings remain. Lint passed for edited code. The ordinary browser run recorded 22 presentation results and a canceled launch without mounting a player.

Early focused tests exposed a fake video delivering decoded frames in HAVE_NOTHING. The test now models metadata and ready states before those callbacks and retains all original assertions. The first combined run also exposed two isolated VM fixtures missing the play generation counter. Initializing the counter restored both tests. A new case verifies stale play rejections on a reused element. All 31 AnimeYT and 24 range unit cases passed, including stale timers, disposal, rapid retargeting, one reconnect, deadline expiry with continuing progress, canceled continuations, weak validators, invalid ranges, HTML and truncation.

The web single-failure controls at startup, 30, 60 and 90 seconds passed. For the three midstream faults the last-to-first callback gaps were 1907, 1884 and 1872 ms. The initial and positive-opacity frame errors were at most 0.067 seconds. Tests required 120 s of progression on the replacement followed by decoded seeks. An early mobile chain diagnostic before the ten attempts failed on its second raw frame at PTS zero. The following positive-opacity sample matched the previous PTS exactly.

For reproduction use this runtime checkout with the baseline commit available, FFmpeg with libx264, Playwright and Chrome. Run `npm run build` before the browser tests. Set `PLAYWRIGHT_MODULE` and `FFMPEG_PATH` if needed. The browser loads the existing player libraries. Test media always stays local.

| Command | Coverage |
| --- | --- |
| `node --test scripts/test-animeyt-provider.mjs scripts/test-range-delivery.mjs scripts/test-episode-pipeline.mjs` | Ownership, provider behavior, byte validation and cancellation |
| `node scripts/measure-mp4-layout.mjs` | Generated MP4s, both server versions, exact expected bytes |
| `node scripts/measure-backward-recovery.mjs 10 --baseline` | Direct failure and moving metadata on the same player |
| `node scripts/measure-backward-recovery.mjs 0 --layouts` | Nine layout and delivery combinations |
| `node scripts/test-playback-recovery-browser.mjs` | Standard cases or one configuration from the list below |

Use fresh processes for these configurations.

- `RECOVERY_RESUMES=1` records raw and first positive-opacity samples, decoder counts, dropped frames, event order, callback and compositor timestamps. Add `RECOVERY_RESUME_AUDIO=1` to include a silent AAC track.
- `RECOVERY_CASE=mp4-start`, `mp4-30`, `mp4-60`, `mp4-90` or `mp4-chain` injects HTML responses. The chain requires the second failed provider and a third source. Five web and five Android-asset attempts use separate processes. Android attempts set `RECOVERY_ANDROID=1` and `RECOVERY_MOBILE=1`.
- `RECOVERY_FULL=1`, `RECOVERY_PROFILE=AnimeNeon` and `RECOVERY_DELIVERY=normal` or `drop` use 1820 seconds of generated H.264/AAC. The profile is a local player label. The dropped connection is throttled to a nominal 38,000 bytes/s at offset 27,426,816.

### Reading the evidence

- `layouts` is the initial malformed fixture run. `layouts2` is the corrected comparison. `back` includes the v1057 replay and first candidate diagnostic. `back10` and `backlayouts` are the candidate batches. Missing pass with an explicit failure counts as failed.
- `prefix` and `cap` are separate local transport experiments on the large file with normal delivery. They never contributed to release passes. Each records the extra bytes or the experimental limit and actual read spans.
- `baseline`, `paused` (library autoplay off, explicit play still on), `frag`, `hold`, `holdfrag`, `premeta`, `premetafrag`, `poster` and `guard` are exploratory resume tests. `resumes`, `trace` and `audio` are candidate runs. The result and visible arrays contain PTS, current time, seeking, ready state and opacity. Event times are page-relative milliseconds. Detailed submitted rows include presentation time, expected display time, the five sample fields, decoded count, dropped count and presented count.
- `standard`, `faultstart`, `fault30`, `fault60`, `ninety`, `chain`, `series0-*` (web), `series1-*` (Android assets), `normal` and `drop` retain the browser outcomes, gaps and full-run transfer samples. A nonzero exit remains a failure even after a successful visible recovery.

## Ten consecutive two-provider failures

**0/10 complete passes.** After a fault at 30 s and another at 195 s, all five web and five mobile-sized Android-asset runs reached the third provider. The first handoff submitted approximately 30.667 s. Every second handoff submitted zero while seeking at zero opacity. Every measured visible handoff landed within 0.067 s. The harness completed the required observation and decoded seeks before evaluating both raw errors. No page errors were reported. Both gaps are measured from the previous player's last observed callback.

| Handoff | Median raw gap | First positive-opacity gap, min / median / max |
| --- | ---: | ---: |
| First failure | 1909.5 ms | 1852 / 1909.5 / 1925 ms |
| Second failure | 1816 ms | 1793 / 1847 / 1874 ms |

The tight position match does not mean uninterrupted playback. The visible gaps include approximately 1.8–1.9 s of interruption. The hidden sample is a reproducible submission failure under the unchanged gate, even with an accurate visible successor.

## Full-duration controls

Both generated episodes reached the end on the original player and primary source. All 60 decoded seeks met the 0.5 s gate. No unhandled page errors were recorded. Callback gaps include deliberate seeks.

| Mode | Elapsed s | Presented callbacks | Largest gap ms | Decoded seeks | Maximum seek error s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal | 1820.834 | 27314 | 995.8 | 30/30 | 0.000 |
| Throttled | 1820.815 | 27311 | 1062.2 | 30/30 | 0.067 |

In the throttled run request 9 began at 26,214,400 and stopped after 1,425,216 bytes in 6,129 ms. Request 10 used If-Match and began at 27,639,616, the first unsent byte. It completed the remaining 2,769,088 bytes in 1,315 ms. Together the reads covered exactly 4,194,304 bytes without a repeated prefix. The measured checksum comparisons are the separate layout controls. The long tests measured transfer spans and decoded output, without a whole-episode hash comparison.

## Decision and next experiment

**NO-GO.** The same-player recovery and sustained controls passed their functional checks. The strict raw-position requirements failed in both series. All attempts remain in the 368-record evidence file. The count includes individual transfer records and diagnostic runs.

No hosted retests, 210 normal-cache starts, 210 cache-disabled starts, 50 verified cold starts or 940 matrix seeks were performed. The release still requires 10 consecutive passes in each targeted series, followed by the previously failing hosted cases and all qualification gates. Warm median must be at most 1.200 s and both warm P95s at most 2.000 s. Cold median and P95 must be at most 4.000 and 6.000 s. No hosted performance, duplicate-transfer or cooldown clearance is claimed.

The next investigation should isolate the native demuxer’s initial sample selection on the second handoff. Compare a generated progressive input with an equivalent keyframe-aligned fragmented input, recording every raw callback before and after seeking. Verify both position and byte transfer costs before considering any transport change. Keep the visibility guard and the unchanged raw assertion throughout. Production requires separate approval even after qualification.
