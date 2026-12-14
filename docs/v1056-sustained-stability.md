# ZenkaiTV v1056 staging qualification • December 13, 2026

**Blocked by reproduced sustained playback failures. Hold production on v1049.** The latest tested staging runtime is `7b245da` (container 16). Four of eight targeted hosted trials recorded a failure, including one successful automatic recovery after the original observation failed. The FX E9 forced and unforced seeks both landed and later stalled again near 185 seconds. The progressive handoff gate also failed locally. See the final results and evidence links below.

No changes to production routes, capacity, five-minute idle sleep, readiness, security policy, provider cooldowns or JKAnime defaults. No scheduled traffic or new infrastructure. Existing staging incurs ordinary runtime and transfer costs. No production probes.

## Build and controls

- Baseline runtime `5a90d5f684654daab287b91abd0ea7d4f2dac825`, development checkout `d671015a13a2efc513a2ec49d22a6e2f4942a866`. Initial staging Worker `c53368db-3f63-49f8-9c38-30cd6554b6c1`, container version 12.
- First candidate `109af746d407828fa60ad3685d124554ca6deffc` passed [Linux](https://github.com/JSolanoDev/AnimeTV/actions/runs/49173766210) and [Docker](https://github.com/JSolanoDev/AnimeTV/actions/runs/49173766355).
- Corrected candidate `e0022215f8ee9b33639b9fc9684ea0d20fd46319` passed [Linux](https://github.com/JSolanoDev/AnimeTV/actions/runs/49173966586) and [Docker](https://github.com/JSolanoDev/AnimeTV/actions/runs/49173966551). [Staging workflow](https://github.com/JSolanoDev/AnimeTV/actions/runs/49174458757) for `3862b686d3b0529715d666102cbf7ab05cc237ae` uses the same tree `39dec7ae68f3af1fca5a5314a4609395ac52a5ee`.

## FX E9 investigation

The unforced baseline presented both seeks after 120 seconds despite two canceled byte requests. [Chromium assigns code 9 to a pipeline read error](https://raw.githubusercontent.com/chromium/chromium/main/media/base/pipeline_status.h) and code 3 to decode failure. The initial replay did not reproduce code 9. A subsequent hosted run captured it on a direct range read after relay starvation. The controlled backward-seek test injects a media element error with code 3. It leaves real byte delivery, timing, watchdogs and frame presentation intact.

The baseline switched to relay at 120.081 s. Both seeks decoded. At 201.769 and 202.442 it waited and restarted. At 203.343 the last frame PTS was 203.328 and a single contiguous range covered 91.8–298.71 s by the last poll. The same attached video remained in HAVE_CURRENT_DATA and NETWORK_LOADING. Presented frames stayed at 4,867, total frames at 2,029 since reload and dropped frames at one. A range starting at byte 30,900,224 remained outstanding until the 5.5 s stall watchdog replaced the frame. Recovery observation failed after 92.848 s. No stale owner or explicit decoder error was observed at this stall. These observations favor insufficient ready samples in the read pipeline. Progressive TimeRanges alone cannot establish future decodability or assign the fault to a specific upstream hop. The sampled MP4 sync table showed samples 1,31,…,4471 from the existing 64 KiB probe. No evidence of a missing sync sample at this resolution. Exact byte-to-PTS mapping was unavailable.

The new watchdog compares increasing presented PTS on the current video. For a stopped buffered decoder with future data it permits one 50 ms in-place resync. The first iterations allowed a return to the original direct MP4 on relay starvation. Build 15 and later reconnect to the validated relay once after a stall and reserve direct return for missing metadata. Neither transition resets its budget. Hidden pages, casting, stale owners and completed playback are guarded. The relay must show frame progression on supported browsers. An auto-refresh cannot retry the identical failed direct URL under a new source ID in the same handoff chain. A fresh URL still undergoes the existing verification. Explicit retries start separately.

## Request-level analysis

[All 210 v1055 disabled-cache critical paths](v1056-baseline-critical-path.csv) use milliseconds, zero-based indices, offsets from click for playlistAt and continuationEnd, and body bytes for bytes. A blank connection field means no separate connect measurement. The historical phase P95s were 541 ms lookup, 798 ms total playlist, 737 ms fragment headers and 693 ms transfer. These overlap or come from different attempts.

| Round / index | Frame ms | Individual critical path |
| --- | ---: | --- |
| 1 / 0 | 7694 | Lookup 3180, playlist headers 1584 including 1484 in gateway, 1 ms child gap, fragment headers 1091 and body 1404, then 9 ms to player document. |
| 2 / 16 | 5588 | First fragment arrived around 3775 ms. The parallel partial check finished at 5175 ms with 2854 ms of gateway time. Its tail accounts for almost all of the 1410 ms gap to player creation. |
| 3 / 13 | 5242 | Lookup 2045, playlist headers 189, fragment headers 1580 including 1518 in gateway, 913 ms transfer for only 394875 bytes. |
| 2 / 3 | 2420 | 4520018 bytes, 714 ms fragment headers and 689 ms body. Player attach and presentation took another 179 and 290 ms. |

The median playlist-to-child gap was 1 ms. 209 playlist requests recorded a new connection with median 34 ms. None of the first fragment records carried a separate connect measurement, consistent with reuse. Gateway timing includes backend and upstream waits. The traces cannot separate those two. Of 34 starts over two seconds, 14 had a continuation finishing over 10 ms later than the first transfer. Keep both validation probes concurrent. For mirrors already requiring a complete no-Range continuation, the player can now consume the second validated public response once within the original freshness, owner, memory and expiry limits. Partial, stale and private results remain ineligible. This saves a possible repeat transfer and does not establish a startup latency gain.

## Local validation and retained attempts

The first two development builds passed local syntax and regression checks, release tests, Cloudflare tests, lint and 57 verified static files in each output. The corrected build reported 914 passing Node test entries across the local commands. The first local attempt had stale test fixtures missing the new recovery state and a signature assertion. Those tests now include the state and check the new exclusion parameter. A runner interruption cut off another test invocation. Web and mobile-sized Chrome using Android assets passed all 22 standard scenarios on the first build. Android assets were synchronized again with the metadata fix. A temporary Android TV instrumentation build compiled offline. One software emulator remained offline and the second exited without an online device. The host reported the emulator hypervisor driver absent. Native decoding is unverified.

Early full-duration attempts 1 and 2 each timed out in all four profiles because test interception also blocked the pinned player libraries. The harness now permits their existing script CDN while fulfilling the synthetic direct video locally. Attempt 3, extended run 2 and the first overlay were interrupted without completed results during the runner reset. In extended run 1 the startup case passed and the 30-second recovery completed, but gap instrumentation returned an empty array and failed the assertion. The replacement observer now tracks the video from the parent.

Overlay 2 started in 6574 ms, decoded forward and lost the player on backward seek. The relay returned no metadata or body before the 8 s deadline. The corrected build reserves the remaining time after 4 s without metadata to retry direct playback with the saved target and rate. A deterministic test verifies the remaining deadline and cleanup. Overlay 3 started in 10045 ms after the startup watchdog already selected the relay, sustained 120 s and failed the forced-seek precondition. Neither seek was exercised. No overlay counts as hosted qualification.

## Hosted iterations and failure ledger

The numbered development builds below only targeted the existing isolated Worker `zenkaitv-container-staging`. Each staging commit had the same tree as the corresponding development commit. Each hosted release served all six matching assets (HTML normalized to LF). Each active instance digest was checked after startup. An inactive snapshot during rollout can still point to the preceding image.

| Development | Staging | Worker at 100% | Container version and SHA-256 |
| --- | --- | --- | --- |
| e002221 | 3862b68 | 635a722b-4fa7-436c-8551-caad2ff5ef1c | 13 • f082921137f323d85cc5693363b69d415319a89e5572f00991b560e0ac6eeed4 |
| [c0840e2953a93b9bd10b6d9a1964d0e166c8f853](https://github.com/JSolanoDev/AnimeTV/commit/c0840e2953a93b9bd10b6d9a1964d0e166c8f853) | [a10c4dfb638ab09eae7236fd3cbc60c0dd4548b4](https://github.com/JSolanoDev/AnimeTV/actions/runs/49175280526) | 25c7a90c-ba1e-46a4-b321-93849256e449 | 14 • 1a4eb7563c3c398b73d350f153578aa0b09f243af1198700fe625215cf913f9c |
| [1d74403e8ff1fe947a2e4c988d95694e86866682](https://github.com/JSolanoDev/AnimeTV/commit/1d74403e8ff1fe947a2e4c988d95694e86866682) | [e231c62f75cf35762a3259c3c20cc757e10b13df](https://github.com/JSolanoDev/AnimeTV/actions/runs/49208995651) | a1b88124-c1c8-44c1-98ec-3f3914b9d335 | 15 • f8cf17b4c069ecf7f35e8dfb004ad0f4c150ac26815c8c8f0d513434bf127ddf |

Build c0840e2 passed [Linux](https://github.com/JSolanoDev/AnimeTV/actions/runs/49174905234) and [Docker](https://github.com/JSolanoDev/AnimeTV/actions/runs/49174905225). Build 15 runtime tree `07bed205e1092ee8fe69069509fdb98adc9f7624` passed [Linux](https://github.com/JSolanoDev/AnimeTV/actions/runs/49208600001) and [Docker integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/49208599980). Staging dry runs preceded deployment. Build 15 asset checks show HTTP status, SHA-256 and match against dist.

```text
index.html 200 ede533fc107fb6f7c13a3dc64d95ed236c9bbf7cf70628f93a77096e61d348eb true
client.js 200 e44abd44db9b26dd56d985a061bc5f618f5d6e160e16d3c29d86fe9e758a118c true
js/utils.js 200 66e539923dad7f372608f80a75065d574012a3d6865e84e81dc2d07bdac5e1dd true
service-worker.js 200 3eb8a8f7b84df98b6824a40ecda25c5ff88dfd35f9a88f8f3df6aba4591c8d48 true
player/player.html 200 3969375040bc0d8901c775dd5a0a85940455160997ec2d1399009c6339512bc4 true
player/player.js 200 ea3780197c28b21574aa2c6e15df1e30752c4266003fc07e93dae01765e2d91c true
```

- On e002221 the isolated forced FX case timed out on direct startup, used the relay and reached 120 s, leaving no fresh direct-to-relay fault to inject. Retain the failed precondition and zero seeks. The harness never counts this as a pass.
- On c0840e2 the forced FX session recovered to 120.078 s from a 120.081 s target after a 3.300 s interruption. During the next 120 s observation it stalled at 150.979 s. The relay delivered 964612 bytes over 18.4 s on its last request. On returning to direct, a 206 at offset 18841600 delivered only 14337 bytes before failure. Chrome reported pipeline code 9 and media error 2. The context was lost after 37.656 s. This supports a read failure despite successful response headers. It does not identify the precise failing network hop.
- On c0840e2 isolated Neon failed before first frame. One correlated verification request returned two upstream HTML responses with HTTP 200 and the relay rejected them with 502. TioAnime FX returned 404 with no first frame. These were isolated-source failures. Unforced AnimeYT, AnimeAV1, mobile Chrome and the controlled primary outage all sustained and sought both ways. The Neon continuation rejection interrupted the first observation at 35.054 s. A metadata refresh ran and a verified AnimeAV1 replacement advanced from 35.042 to 155.042 s in 120.511 s and decoded both seeks. Absolute error was 0.012 s. No measured interruption duration was available on that handoff. Elapsed observation time is not viewer interruption.
- Build 15 reserves direct return for a missing relay metadata response. After real playback on a starved relay it reconnects there once, retaining player ownership and the target instead of returning to the previously failing direct range reader. The build 15 local overlay started at 5861 ms, recovered from 120.062 to 120.037 s after 3215 ms, sustained 120.082 s, then decoded both seeks. No second reconnect was needed in that run.

## First frame and long playback

We generated neutral H.264 fixtures with FFmpeg. Provider names on local runs describe player paths, not upstream availability. Full cases run 1820 s at normal speed with 15 forward/backward pairs and check presented frames through ended. Full4 (109af74) and full5 (c0840e2) completed the AnimeYT and AnimeNeon profiles with all seeks. Both HLS profiles failed in each concurrent batch. Two lost their frames in full4, and two timed out at PTS 0.821333 in full5. An isolated AnimeAV1 profile (HLS6) reached 1819.955 s, 27321 frames and all 30 seeks. The reason for the concurrent failures remains unconfirmed.

The extended3 run passed startup, 30 and 60 s faults, then failed at 90 s. On c0840e2 an isolated 90 s retry passed but ext4 failed again with PTS zero before 91 s. The mobile chain4 and chain5 cases saw the second resume submit PTS zero before recovering to approximately 196 s. The additional start fragment, metadata-only autoplay delay and poster experiments failed respectively 3, 5 and 5 of ten raw first-frame probes. They were not shipped. The build 15 preview guard keeps the loading surface over seek preroll. A first guard trial still recorded 3 raw misses. The instrumented repeat recorded 6 raw misses in ten, including five zero-PTS previews while seeking at opacity zero and one 0.533 s overshoot. Nine of ten first visible samples were within 0.5 s. The raw-frame gate remains failed. On chain6 the second callback reached PTS zero before playback resumed at 196.067. Neither the visibility check nor later success overrides a raw failure.

## Historical comparison

Source data are the [v1055 qualification](v1055-sustained-playback.md) and its archived controls. Times in seconds. No production calls were needed.

| Runtime | Normal warm median / P95 | Disabled warm median / P95 | Cold median / P95 |
| --- | --- | --- | --- |
| v1049 | 1.261 / 2.782 | unavailable | unavailable |
| v1054 | 1.222 / 2.131 | unavailable | 3.908 / 5.734 |
| v1055 final | 0.998 / 1.539 | 1.461 / 2.380 | 3.880 / 5.481 |
| v1056 | gated | gated | gated |

Targeted failures blocked the expensive qualification matrix. Zero of 210 normal and 210 disabled warm trials, 50 verified cold starts and 940 matrix seeks were run. Warm median ≤1.200, both warm P95s ≤2.000 and cold median/P95 ≤4.000/6.000 remain unverified. There is no comparable v1056 performance distribution. Provider-isolation and injected-failure samples cannot substitute for the release matrix.

## Build 15 follow-up

The 22 regular desktop and 22 mobile-sized Android-asset cases completed. In mobile chain7 the first decoded PTS was 0 during seek at opacity zero. Relative to the previous 30.667 s frame, the first nontransparent sample was 30.800 s after 1.903 s. The second replacement resumed exactly at 195.933 s after 1.855 s. The first raw frame violates the position gate. Opacity is a proxy for visibility, not a screen capture.

Hosted FX E9 reached its first frame in 6.990 s. The injected backward seek began at 120.082 s. The first relay frame at 120.078 s followed a 6.564 s frame gap. The seek completed with readyState 4 at 7976 ms relative to the switch, only 27 ms before the timeout. Without two confirmed increasing PTS, the timer triggered a replacement. Retain the failed seek even though recovery advanced to 240.115 s and passed both subsequent seeks. The reported gap ends on the relay preview. No separate gap measurement covers the subsequent replacement.

The isolated AnimeNeon test reached its first frame in 4.823 s. At offset 4620288, two HTTP 200 HTML responses were rejected with 502. A media read error occurred at 11.885 s despite a reported buffer ending at 26.58 s. Isolated recovery was incomplete after 25.015 s. This is a real upstream failure under isolation. It does not establish how automatic selection performs.

With eight injected primary 503s, upstream Neon also returned HTML twice. Playback on Neon was interrupted at 39.750 s. AnimeYT presented 39.748 to 159.785 s and passed both seeks. In the separate delayed-primary case the real HTML arrived before the synthetic continuation fault could be injected (zero injected). Neon metadata refresh and AnimeAV1 recovered from 12.711 to 12.792 s, sustained through 132.792 s and passed both seeks. Both original observation errors remain in the ledger. The old frame observer lost the replacement across those document changes. The newer harness also samples from the surviving parent.

The unforced AnimeYT run reproduced code 9. Byte offset 9928704 delivered only 14338 bytes on the direct path. The first switch to relay resumed at 120.037 s, 0.015 s from target after a 3.322 s gap. A second interruption at 167.334 s lasted 5.896 s. The relay reconnected on the same video with no position loss. Playback reached 240.157 s with both initial and both subsequent seeks decoded. The 126.744 s observation includes the second stall, so it does not prove 120 continuous seconds after the last interruption.

Extended7 recovered from 30 and 60 s faults, then failed after the 90 s fault. The raw PTS was zero while seeking at opacity zero. At 1846 ms the first nontransparent frame matched 90.867 s exactly. We retained the raw failure.

## Relay deadline correction

Development [7b245da861ec59ad6aa3f8c595ea5ed3f4478cdb](https://github.com/JSolanoDev/AnimeTV/commit/7b245da861ec59ad6aa3f8c595ea5ed3f4478cdb) passed [Linux](https://github.com/JSolanoDev/AnimeTV/actions/runs/49210846409) and [Docker](https://github.com/JSolanoDev/AnimeTV/actions/runs/49210846367), 914 local Node test entries, lint, 57 static file checks in each output, and the standard web and mobile Android-asset scenarios. The new deadline test reproduces the 27 ms race. Only an active relay already at the target with future data and a recently completed seek gets the remainder of 200 ms from that seek to prove two advancing frames. This adds no network retry. A frozen frame still expires, a wrong target and a starved read get no grace, and an obsolete owner cannot signal failure.

Chain8 failed the second handoff. First interruption 1987 ms, position error 0.200 s. Second interruption 1770 ms to a hidden frame at zero and 1798 ms to a nontransparent frame at the previous PTS of 196.000 s. This is a separate progressive source-replacement path from the relay timing fix.

Extended8 passed initial, 30 and 60 s faults. At 90 s it completed the follow-up playback, settings and episode checks but failed the raw 0-to-90.867 s handoff. The nontransparent frame landed at 90.867 s after 1872 ms. As in extended7, the batch stopped before the chained case. The separate mobile chain is reported independently. The long recovery fixtures check 0.37 volume, mute, 1.25x speed and episode ID. A separate controller regression covers subtitles on, off and unspecified, repeated metadata and obsolete message owners. This checks commands, not visible subtitle rendering on an actual device.

[Staging run 49211978725](https://github.com/JSolanoDev/AnimeTV/actions/runs/49211978725) passed local-equivalent CI, Docker smoke, dry runs, integration and deployed staging commit `285aac7ca5c57cc2a72b7d85868bc8d23c909af8`, tree `7b2ae83883d053872fdea9dd47ebf6462734530f`. The isolated Worker served `619b499b-2c9c-497a-b0b6-1598ee9b6187` at 100%. Container version 16 had 100% traffic and a running instance on `sha256:3f65ab23ac8c39850f48c5b4f8e05cdf278dbdc6ab46b9b39751d9379eb24460`. All six assets matched local dist with HTTP 200. Only player/player.js changed relative to the table above, to `265eb5b18ffde80e2b956658e39c872c9102d04efff21eeaf9e09957f9ab2099`. The parent observation and controller test changes in the report commit affect the harness only.

Build 15 also sustained two minutes with both seeks on AnimeAV1 (1.431 s start), TioAnime on the alternate reference E7 (13.100 s) and mobile-sized Chrome (1.540 s). E7 is a distinct test case and does not reverse the earlier FX 404.

## Evidence files

- [Request waterfall](v1056-baseline-critical-path.csv) covers every archived v1055 disabled-cache sample.
- [Targeted trials](v1056-targeted.jsonl) include all completed benchmark rows. Baseline is v1055. Overlay rows use local assets against staging. Hosted pre is version 13, unqualified host names are 14, host-final is 15 and host-next is 16. The filename records the intended run at launch, even if later superseded. Tests with request interception are diagnostics only.
- [Fixture records](v1056-fixtures.jsonl) include failed probes and partial logs. A null exit indicates no recorded exit, never a pass. Frame samples, settings checks and durations use neutral generated media. A blank result from a stopped batch conveys no coverage for the remaining cases.

Frame sample arrays record epoch ms, document time origin, event, currentTime, frame PTS, last frame epoch ms, observed count, total video frames, dropped frames, containing buffer start/end (-1 for a gap), ready state, network state, seeking and connected. Events 0–9 mean frame sample, loadstart, seeking, seeked, error, waiting, playing, emptied, stalled and periodic. Provider arrays contain path, HTTP status, start, header duration, end, repeat and refresh. Media arrays contain trial-local ID, status, range, content range, attempt summary, relay, type, gateway ms, start, header duration and end. Gaps measure time between frame callbacks, separately from media-time position error. The parent probe samples new video owners every 50 ms. Missing observer data are unknown. Browser events and transfer counters can be incomplete on document teardown. No request secrets, media URLs or raw media are included.

## Sustained results and remaining failures

Full 1820 s fixtures on the build 15 runtime were rerun in independent Chrome processes, staggered by five seconds. They overlapped each other and other diagnostics. Each ended on its original provider, with 30 decoded seeks and no page error. These are controlled profile results, not 30 minutes of uninterrupted service from the corresponding third party.

| Profile | Presented callbacks | Largest gap ms | Elapsed s |
| --- | ---: | ---: | ---: |
| AnimeYT | 27318 | 616.0 | 1820.879 |
| AnimeNeon | 27313 | 992.7 | 1820.939 |
| AnimeAV1 | 27304 | 1143.6 | 1820.872 |
| TioAnime | 27318 | 365.0 | 1820.996 |

The earlier isolated TioAnime run (tio6) also completed all 30 seeks with 27312 callbacks. The earlier concurrent HLS failures remain unresolved, even though all four later processes completed.

### Hosted version 16

- FX E9 forced seek. First frame 16.262 s. Both original seeks decoded. The first 3.544 s interruption ended at 120.037 s, 0.014 s from target. After another stall the single allowed relay reconnect resumed at 167.209 s, without a position change, after 5.786 s. At 184.648 s the picture stalled again at PTS 184.601. A connected active video had readyState 2 and networkState 2 with a reported 164.816–260.687 s buffer, 437 total frames since reload and zero dropped. The last 4 MiB range at offset 27426816 received headers after 965 ms. Only 768004 bytes arrived in 18.460 s (about 41.6 kB/s), including 546820 by the start of the stall. The preceding 4 MiB took 5.244 s. The byte stream was still moving. After 5.5 s without playback the watchdog escalated, and the original frame was detached. No 120 s recovery pass. This is strong evidence of variable delivery and a shortage of usable samples despite TimeRanges, not proof of a broken codec. The same-owner data and zero drops provide no evidence for a stale player or dropped render frames. No per-hop trace isolates the upstream, gateway or client network. Adding a third reload would repeat the same transfer without establishing recovery.
- Isolated Neon. First frame 5.315 s, upstream HTTP 200 HTML twice, code 9 and failure at 59.590 s. No replacement advance within the recovery window.
- Consecutive failures. Eight simulated primary 503s and a real Neon HTML rejection interrupted observation after the 11.094 s start. The parent measured 2.377 s between nontransparent callbacks at PTS 11.845 and 11.845 s. The separately sampled recovery clock was 11.887 versus 11.872 s (0.015 s error). AnimeYT advanced through 131.923 s over 120.086 s and decoded both follow-up seeks. Retain the original observation error alongside the successful recovery.
- Delayed primary with AnimeYT withheld. Neon verification encountered upstream HTML. AnimeAV1 started in 9.438 s and passed observation and both seeks. The planned continuation rejection count was zero because the primary won. This run does not qualify the injected continuation scenario.
- FX E9 unforced. First frame 2.184 s. The direct range at 9928704 delivered 30722 bytes and Chrome reported code 9. Both seeks landed, with a 3.215 s interruption and 0.024 s resume error. A single reconnect resumed at the same PTS of 138.972 s after 5.083 s. A second stall at 184.910 s, with reported buffer end 259.929 s, triggered fallback after 5.508 s. The last range at 27394048 delivered 882692 bytes over 25.819 s. No 120 s relay pass. Only lifecycle and parent samples were available for this run, not the per-frame decoder array. The forced and unforced final stalls clustered near the same media point and byte offsets. A controlled comparison of sample offsets and read deadlines against a known-good copy is needed before attributing this to a particular encoding or network hop.
- AnimeAV1 1.251 s, TioAnime E7 6.733 s and mobile-sized Chrome with AnimeAV1 1.201 s. All three completed 120 s observation and decoded both seeks.
- Final local AnimeYT profile completed 1820.997 s, 27315 presented callbacks, 30/30 decoded seeks, largest frame gap 647.8 ms and no page error. This exercises normal decoded progression on authorized neutral media. It cannot reproduce sustained bandwidth drops on remote archives.

### Gate decision

Four of eight targeted hosted version 16 sessions had an original failure. Of those, one completed automatic recovery and both follow-up seeks, two failed sustained relay recovery, and one was isolated to Neon. The successful delayed-primary session did not reach the synthetic continuation injection. These cases deliberately include faults and cannot estimate viewer failure rates. No page errors or active cooldowns were recorded at capture across the eight runs. Cooldown snapshots cannot exclude transient states. The four version 16 media requests with HTML in upstream diagnostics all returned 502. No invalid media was observed entering playback. Keep JKAnime off.

Of three version 16 first fragments with explicit byte coverage, all three had exactly one full transfer. Of 75 additional measured non-Range HTTP 200 resource IDs none had repeated equal-size bodies. Use the maximum count from the document or service worker per trial, ID and body size, requiring transfer size above 300 bytes. The test avoids counting the two observers twice. It cannot prove no duplication on paths without sizes. Progressive reconnects did reread initial data including the first MiB, so the global zero-unnecessary-transfer gate remains unverified. There are 30 retained benchmark rows and 35 fixture log groups across builds, including stopped batches and exploratory probes.

Do not promote. The next targeted check is a matched byte-offset replay of the two stalls near 185 s with a complete sample table, gateway body timing and a verified alternate available when the relay exhausts its single reconnect. Retain the raw PTS gate and isolate zero-frame preroll with controlled MP4 encodings. Recheck the Neon continuation fault when the actual source reaches the injection point. Re-run all targeted checks, then the unchanged matrices only if targeted gates pass. No performance exception or production change is authorized.
