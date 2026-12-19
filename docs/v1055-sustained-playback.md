# ZenkaiTV v1055 staging qualification • December 13, 2026

**Blocked. Keep production on v1049.** The ordinary warm and verified cold matrices passed playback and latency gates. Cache-disabled warm P95 exceeded two seconds. Two AnimeYT relay sessions stopped during post-seek observation. Isolated AnimeNeon could not recover after HTML replaced media. The five-minute idle policy, single-instance limit, readiness controller, provider cooldowns and production routes were left in place. No production traffic was generated for this qualification, and no production deployment, keep-alive or recurring resource was added. Ordinary staging runtime, requests and media transfer are billable.

## Build identity

| Build | Development and validation | Staging |
| --- | --- | --- |
| First | `7f09f2f8bb00d7a57d99425f908a2569b79ec79c` • [CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/49077272560) • [Docker](https://github.com/JSolanoDev/AnimeTV/actions/runs/49077272533) | [685f44b9b4ad101c2eb46bdd4269c4c8bcd6df56](https://github.com/JSolanoDev/AnimeTV/actions/runs/49077602014) • Worker `d0cbaad3-c455-4cfd-aeaa-8f3beabba59d` • application 11 • `sha256:9e6c1896dcee2e4b8d8ad3456cc98dc9cf9ae0e40be4e35bb947af0fc33f2198` |
| Measured final | `5a90d5f684654daab287b91abd0ea7d4f2dac825` • [Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/49129873565) • [Docker](https://github.com/JSolanoDev/AnimeTV/actions/runs/49129873581) | [ba4135f4b20ae6713a929760daa68066c2464973](https://github.com/JSolanoDev/AnimeTV/actions/runs/49130225130) • Worker `c53368db-3f63-49f8-9c38-30cd6554b6c1` • application 12 • `sha256:5c938a214ec7ba70ff6a03a40e24e0ed3998b7b8b5e4f6714f9cafbaf839c258` |

The staging branch uses the identical tested tree `b77eafeb42d0348e08a8cc090b08c4686ad0216a`. Both releases passed dry runs and Docker integration. The final Worker `zenkaitv-container-staging` and container application `zenkai-backend-staging` had 100% of staging traffic before and after qualification. Every running cold-trial instance reported the final image. The first inactive snapshot retained the old digest until launch. Diagnostic-only commit `c7599d634955103a2a5e7d9ed9a00c27bbf820f1` adds the controlled Neon continuation test. It changes no hosted code. The earlier v1054 staging tree is `db6bbf77d5ca034997e9d610b110b4b21e219223`. The historical control is the v1049 frontend observed in the [v1054 comparison](v1054-media-reliability.md), with routine catalog changes. We did not independently recheck production in this staging-only exercise.

All six staging GETs returned 200 and matched the local build before and after testing. HTML line endings were normalized to LF. JavaScript matched byte for byte.

| Resource | SHA-256 |
| --- | --- |
| / | `b5fa089dd7993b97c470517934c8649c270828ad914cf91f08268362083284a2` |
| client.js | `a90ff83baf19b5553f2b63f4a7452e6483d4b82cd5e05e4fede065eedcc5e501` |
| js/utils.js | `66e539923dad7f372608f80a75065d574012a3d6865e84e81dc2d07bdac5e1dd` |
| service-worker.js | `16349b9b3615e230fe512e4dcf057893ef31fa6fa32dea4eb73d43082135ab1f` |
| player/player.html | `6f71e5f8527cf948eef6075f32a4df7e6b52f7481555bc41e531f9b0987451d5` |
| player/player.js | `e4feb8bca4c8fad12cced8284cbbdaa751ebf112fd12c6c2e0503d1eaeac3e26` |

## Playback gates

Times are seconds from click to presented frame. Medians average the middle two observations, P95 uses nearest rank. A missing startup ranks as infinity for the all-attempt percentile. The maximum for the incomplete row covers finite observations.

| Cohort | Frames | Decoded seeks | Median | P95 | Maximum | Within 2 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Archived v1049 warm | 210/210 | 420/420 | 1.261 | 2.782 | 6.303 | 187 (89.0%) |
| Archived v1054 warm | 210/210 | 420/420 | 1.222 | 2.131 | 4.438 | 198 (94.3%) |
| First v1055 normal | 210/210 | 420/420 | 0.945 | 1.413 | 2.108 | 209 (99.5%) |
| First v1055 disabled | 209/210 | 418/420 | 1.454 | 2.586 | 7.449 | 191 (91.0%) |
| **Final v1055 normal** | **210/210** | **420/420** | **0.998** | **1.539** | 2.847 | 208 (99.0%) |
| Final v1055 disabled | 210/210 | 420/420 | 1.461 | **2.380** | 7.694 | 176 (83.8%) |
| Archived v1054 cold | 50/50 | 100/100 | 3.908 | 5.734 | 7.120 | 0 |
| **Final v1055 cold** | **50/50** | **100/100** | **3.880** | **5.481** | 5.746 | 0 |

Each build ran three rounds of 70 matched pairs in fresh Chrome contexts on the same isolated staging deployment. Each pair alternated the normal arm and the CDP cache-disabled arm with service workers blocked. Round offsets were 0, 23 and 46 modulo 70. All 420 final warm rows had uptime ≥5 s and no marked startup. Each trial needed actual frame advancement and both forward and backward decoded seeks. Normal P95 by round was 1.692, 1.402 and 1.539 s. Disabled P95 was 3.346, 2.402 and 1.907 s. No failed pair was removed. The 70 slots repeat three primary episodes and ten other cases. Pair order can warm shared provider or gateway state. The historical rows are matched by case and round, measured at different times under different network conditions. Neither the historical change nor the between-arm difference isolates a code-only effect.

The final 50 cold starts ran from 15:54:26 through 22:10:18 UTC. The first preceded warm testing. Each required a fresh inactive-to-running transition on the same instance, distinct controller and edge request identifiers, backend acknowledgement, low uptime and successful readiness. Trial 33 was the last saved before resuming with trial 34. No forced shutdowns. All 50 first health requests returned 200. There were no marked starting responses or readiness retries. 37 reported zero seconds uptime. Controller median was 1.596 s. Navigation-to-ready median was **2.124 s**, missing the 2.000 s goal by 124 ms (v1054 2.141 s), P95 3.252 s, max 3.516 s. Navigation-to-frame median was 6.212 s, P95 7.572 s. The earlier build's single cold trial (ready 1.814 s, frame 2.953 s, two seeks) is excluded from these 50.

## Where time went

Median / P95 in milliseconds. Provider is the first lookup's header time. Playlist gateway duration is nested inside browser playlist time. Fragment transfer covers headers to completion of the matching network body. Presentation covers fragment buffered to presented frame. Decoder processing may overlap that interval. These measurements overlap and should not be summed.

| Phase | v1049 | v1054 | v1055 | v1055 disabled |
| --- | ---: | ---: | ---: | ---: |
| Provider | 77 / 710 | 138 / 402 | 130 / 357 | 167 / 541 |
| Playlist gateway | 460 / 584 | 369 / 436 | 296 / 365 | 316 / 716 |
| Playlist total | 489 / 625 | 457 / 560 | 350 / 455 | 368 / 798 |
| Fragment headers | 105 / 302 | 162 / 225 | 151 / 203 | 292 / 737 |
| Fragment transfer | 100 / 581 | 110 / 346 | 95 / 281 | 198 / 693 |
| Decode processing | 55 / 66 | 53 / 65 | 49 / 58 | 48 / 59 |
| Presentation | 129 / 151 | 124 / 144 | 115 / 136 | 114 / 140 |

The disabled arm had much longer network tails despite similar decode and presentation. One sustained Nia start took 11.892 s after a health request was aborted. Its first provider request started 10.203 s after click. FX's 7.027 s start included a 5.190 s AnimeAV1 lookup. These are outside the warm matrix, and both remain in the evidence.

## Recovery and transfer findings

The HLS verification and player paths used separate requests. The first build passed complete validated media through a one-use handoff. Its cache-disabled tests still repeated 207 playlist and 207 small MP4 requests. The local full-200 assertion exposed a relative playlist lookup against an absolute key. The corrected loader resolves against the player URL, checks the active iframe, episode and show, and takes a matching entry once. The short-lived buffer is limited to six entries for at most ten seconds within remaining freshness. Range requests stay on the network. Private, expired and no-store content cannot use the handoff. The backend bounds eligible complete public VOD playlist reuse at 60 seconds within reported remaining freshness. Signed query URLs and masters retain the shorter cap.

The audit matched fragment identifiers and body lengths to Resource Timing entries showing network transfer. It used the larger page or service-worker count to avoid double-counting the same request. **480/480** observable final HLS starts had one initial full transfer (420 warm, 50 cold, 10 sustained). No repeated full initial media, playlist or small MP4 transfers were detected. The wider check compares same-ID, same-size full transfers, with small MP4 under 16 KiB as an init proxy. Different signed URLs, hidden cross-origin traffic and partial continuation checks cannot establish byte identity. Eight long runs lacked a measurable initial HLS fragment and are excluded from this denominator. No invalid response was observed passing the validator. Across 488 final rows there were zero unhandled page errors. Five cache-disabled trials cooled AnimeYT after actual 502s following readiness. No unexplained cooldowns were found.

The first build's disabled round 2 index 19 missed the 12 s player frame deadline. The backend was ready. AnimeYT's 154 ms lookup led AnimeAV1 by 12 ms. A 64 KiB MP4 probe succeeded and the direct path gave way to a relay 206. No frame arrived in time. A bounded 40 ms opportunity for an already pending same-episode HLS lookup now precedes selection of an Archive MP4. It makes no request, respects the language check after the wait and skips retries. All six final paired observations of that index started. One underlying Archive timing failure cannot be ruled out.

For AnimeYT the earlier FX traces reproduced a valid-looking 206 at byte 9,928,704, Chrome pipeline code 9 and iframe destruction during the backward seek. A second path on Tempal left the seek pending until the eight-second stall watchdog fired. A 206 alone does not establish decodability. The correction allows one same-video relay attempt for an eligible public Archive MP4 after an error, startup deadline or 2.5 seconds of an unchanged unresolved foreground seek. The source must match the same-origin relay target. Completed seeks, disposal and stale owner checks cancel recovery. Failure can still escalate to the existing provider ladder. The successful seeks below demonstrate a partial fix. The later stall with buffered media on FX still requires investigation.

The controller restores position, speed, volume, mute and applicable subtitle visibility and rejects stale frame messages. Repeated metadata events previously reset volume. Restoration now runs once at initial handshake. Subtitle language selection across heterogeneous providers and native Android playback were not independently validated.

### Follow-up on all six v1054 incomplete cases

| Prior failure | Final result |
| --- | --- |
| Delayed primary (slow) | HLS won, frame 9.657 s, 120 s and both seeks passed. |
| AnimeYT FX backward seek | Seek decoded in place. Post-recovery playback stalled at 125.607 s. Failed. |
| Opt-in JKAnime | Provider 503 in 146 ms, no frame. Remains off by default. |
| Rejected continuation | Original replay chose HLS in 9.730 s, zero fault injections. A separate forced progressive trial exercised a rejection and completed two minutes and both seeks after failover. |
| Second slow primary | HLS won, frame 9.854 s, 120 s and both seeks passed. |
| Cache-on delayed primary | HLS won, frame 9.607 s, 120 s and both seeks passed. |

The three slow HLS successes do not demonstrate that the upstream HTML problem disappeared. In the isolated Neon trial the relay saw two dynamic HTML 200s at offset 21,430,272 and another on the 128 KiB recheck. In the primary-failure trial two dynamic HTML 200s appeared at 21,397,504. The gateway bypassed cache and returned 502 on all three requests. The fault arrived upstream of the relay. The evidence cannot separate the provider from its intermediary or establish the length of these particular responses. The original 48-byte regression remains covered by synthetic tests.

### All long runs

Twelve of 18 exited without a recorded failure. One of the twelve missed its intended injection. The six interruptions remain failures even when the backup worked. No replacement frame was substituted for the original observation.

| Trial | Start in seconds | Outcome |
| --- | ---: | --- |
| normal0, normal1, normal2 | 11.892, 7.027, 1.381 | Nia E2, FX E9, Tetsuryou E7. Each advanced 120 s and decoded both seeks. |
| neon | 4.121 | Isolated FX failed after 101.465 s. HTML rejected. No backup frame in 25 s. |
| fallback | 11.011 | Simulated primary 503. Neon interrupted at 104.137 s. AnimeYT resumed at 104.104 s, reached 224.141 s and decoded both seeks. |
| slow, slow2, cached | 9.657, 9.854, 9.607 | All completed on HLS with the primary delayed by 8.46 s. |
| mobile | 1.266 | Mobile-sized Chrome, 120 s and both seeks. |
| av1 | 1.225 | Isolated AnimeAV1 passed 120 s and both seeks. |
| yt | 4.227 | Isolated AnimeYT FX passed 120 s and both seeks. Code 9 triggered the relay on backward seek. Recovery observation lost its context after 17.346 s. |
| tio | 7.531 | Isolated TioAnime passed 120 s and both seeks. |
| jk | Missing | Explicit single-provider diagnostic failed before first frame. |
| recovery | 9.730 | Both seeks passed. No progressive rejection exercised. |
| yt2 | 4.833 | AnimeYT Tetsuryou resumed at 120.042 s for a 120.071 s target. Advanced another 120 s and decoded two more seeks. |
| ytfault | 5.168 | Forced decoder event. Original seeks passed. Relay stalled at 210.458 s with buffered end 310.223 s. Recovery context lost at 104.036 s of observation. |
| tempal | 6.831 | Isolated AnimeYT cache-disabled Tempal E1 advanced 120 s and decoded both seeks. |
| neoncontinuation | 8.993 | Isolated harness blocked YT discovery and delayed HLS. Injected a 502 at offset 9,043,968. Neon interrupted at 36.069 s. AnimeAV1 resumed at 36.042 s, reached 156.042 s and decoded both seeks. |

### Local and diagnostic history

- Final local check, release tests, Node suites (837 passed, 17 skipped), Cloudflare configuration suites, static build and verification, Android mirrors and lint passed. Chrome completed 22 standard fixture scenarios, including the concurrent two-player check, cancellation, late results, readiness, adult-mode neutral fixtures, partial validation and legitimate complete 200. Mobile Chrome with Android assets resumed at 60.467 s after 60.385 s. No emulator or physical device result is claimed.
- With extended testing, invalid 200 HTML at startup and at 30, 60 and 90 s led to two-minute backup observations and decoded forward and backward seeks. Last recorded to first replacement clocks were 30.550 → 30.667, 60.294 → 60.333 and 90.864 → 90.933 s. Two consecutive failures recovered at 30.548 → 30.600 and 196.282 → 196.333 s with at least 120 s on each backup. Rate 1.25, volume 0.37, mute and episode assertions passed. Position errors on measured successful final handoffs stayed below 0.5 s.
- Earlier chain testing incorrectly compared the second transition with the first timestamp. Its last-to-first clocks were 56.062 → 56.133 s. The corrected test measures both transitions separately. An earlier 60 s run exposed a reset to volume 0.10. The first playlist reuse assertion counted two requests. All three failed checks are retained in this history. The original one-segment check was also rerun after correcting where it executed.
- Prequalification FX baseline, trace2 and the early frontend overlay lost the player on seek. The separate trace failed startup. The debug and second overlay passed. The forced overlay recovered within 0.077 s but did not predict sustained hosted reliability. The first Tempal replay lost its player and reported 9.989 s drift using the prior forward position. The actual backward-seek event at 120.057 s and backup at 120.037 s show approximately 0.020 s drift. The harness now records seeking events. The unmodified raw row retains the old calculation. The repeat overlay started in 10.622 s and passed both seeks.

## Evidence and next decision

- [Final and historical timings](v1055-timings.csv) include archived control rows, development diagnostics and every final trial. [Final playback](v1055-staging-playback.csv) has all 488 final outcomes. [Cold evidence](v1055-staging-cold-trials.csv) includes the 50 lifecycle transitions. [First build timings](v1055-first-timings.csv) and [first build outcomes](v1055-first-playback.csv) include all 421 earlier matrix observations.
- [Transfer counts](v1055-transfers.csv), [provider requests](v1055-providers.csv), [diagnostic ranges](v1055-ranges.csv) and [lifecycle events](v1055-events.csv) contain no media URLs or credentials. In these files v1055a identifies the first build. Times are UTC. Durations are milliseconds unless explicitly positions in seconds. Duplicate events can reflect two observers. Empty fields are unmeasured. Only the two staging arms ran as live pairs.
- To reproduce, target the staging Worker only with scripts/benchmark-playback.mjs, rotate BENCH_INDEX through the 70 cases in the order above, set BENCH_DISABLE_CACHE=1 only in the second arm and store separate JSONL per arm and round. Use BENCH_OBSERVE_SECONDS=120 for long observations. BENCH_PROVIDER=animeyt with BENCH_SEEK_FAULT=1 exercises the controlled backward seek. BENCH_NEON_CONTINUATION=1 requires BENCH_SLOW_PRIMARY=1 and BENCH_REJECT_CONTINUATION=1. Sample inactive and running instances around each independent cold row before recording via scripts/sample-staging-cold-starts.mjs. Do not reuse completed trial files for a different build.
- Keep this build on staging. Investigate FX relay decode progress and discontinuities around the seek with browser frame and decoder traces, test alternate verified sources after Neon HTML, then address disabled-cache header and body delays. Repeat the entire qualification on a corrected build. Production requires separate approval even after all gates pass.
