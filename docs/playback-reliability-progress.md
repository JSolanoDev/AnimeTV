# Playback reliability validation

Production baseline is v1049, b8f167d. The original v1046 readiness and validation work is already in this release. The historical v1045 source revision is 7b00f95, preserved in main's history. No rollback or production change has been made during this investigation.

## Baseline measurement

70 fresh production Chrome contexts, one at a time. 20 attempts each for Nia E2, FX E9 and Tetsuryou E7, plus 10 other regular episodes. 70 rendered frames, 140 successful seeks, zero page exceptions. Nearest-rank median 2.290 s, P95 5.031 s, maximum 7.085 s. 27 of 70 within two seconds. No marked cold response during this sample. The first exploratory instrumentation run timed out despite media responses and is recorded separately as inconclusive. The previous deployment observed cold playback by 43.27 s without an exact first-frame timestamp.

## Local candidate v1050

- A source lookup that receives an explicit Worker startup marker joins the bounded shared readiness check. Its provider deadline restarts only for the single replay. Cancellation, ordinary provider failures and other API deadlines retain their behavior.
- The Worker permits a one-second retry only after a running container exhausts its full startup deadline. A launch failure keeps a ten-second backoff. One basic instance and five-minute idle sleep remain configured.
- Server initialization defers the image transformer and the AnimeYT HTML parser until first use. Seven fresh Node processes per revision on this machine measured median module load of 347 ms before and 59 ms after. This excludes platform provisioning.
- Verified source reuse honors explicit Unix expiry timestamps. Provider payload maps are limited to 256 entries each. JKAnime stays disabled by default, AnimeNeon stays enabled and existing tab-level cooldowns apply.
- Mock cold-start concurrency at 10, 25, 50 and 100 callers shared one launch and one probe per batch. Direct production measurements use one caller only. The browser regression runner records rendered frames, seeks and sanitized endpoint timings to the specified JSONL.

## Overlay comparison and cold-start fix

- Aggregated `.cache/v1050-preview.jsonl` (70 contexts, `v1050` client overlay against `v1049` production backend) vs `.cache/v1049-rendered.jsonl` (70 contexts):
  - `v1049`: 70/70 rendered frames, 140/140 seeks, 0 page errors, 0 cold responses; median 2.290 s, P95 5.031 s, max 7.085 s, 27/70 within 2 s.
  - `v1050` overlay: 68/70 rendered frames, 136/136 seeks on rendered attempts, 0 page errors, 2 cold-start `first frame/TimeoutError` failures (indices 0 and 68). Excluding failures: median 2.862 s, P95 6.043 s, max 17.755 s, 16/70 within 2 s. Including failures at the tail: median 2.871 s, P95 16.148 s, max `TimeoutError`.
- Root cause of the 2 cold-start failures: `ensureBackendReady()` in `js/utils.js` only retried `/api/health` once after a marked `503` `starting` response. Both cold attempts saw two consecutive marked `503` responses (~23–25 s total), tripped the 10 s `backendUnavailableUntil` cooldown, and blocked Play from ever sending a provider request.
- Fix: bounded `ensureBackendReady()` to up to 3 `starting` retries within a 50 s startup window (`js/utils.js` and `android/app/src/main/assets/js/utils.js`), added unit coverage in `scripts/test-api-cache-efficiency.mjs`, and rebuilt `dist/` and `public/`.
- Re-validated `v1050` overlay against `v1049` production backend in `.cache/v1050-preview-retryfix.jsonl` (70 contexts, warm container): 70/70 rendered frames, 140/140 seeks, 0 page errors, 0 cold responses; median 2.856 s, P95 5.052 s, max 16.361 s, 15/70 within 2 s.

## Antigravity handoff and release decision

Antigravity completed the Linux and Docker checks for cc23101. Its uncommitted timing experiment gave the primary source 2.2 seconds before a competing media check, up from 850 ms. All 70 episodes rendered and 140 seeks landed. Median first frame was 2.915 s, P95 5.122 s and maximum 8.160 s. Only 10 attempts met two seconds. The preceding sample reached two seconds 15 times with a shorter primary wait. Samples ran at different times. The candidate retains the earlier timings.

The shared readiness deadline now caps the final health probe at the time remaining in the 50-second budget. A virtual-clock regression exercises a final probe with six seconds left. The browser fixture exercises one, two and three marked startup responses with five concurrent reads in a fresh Chrome context. It requires a decoded neutral WebM frame and checks that provider work starts after readiness. These simulations exercise the browser helper and container controller. They do not measure Cloudflare provisioning or a full production player.

### Playback and provider evidence

Warm v1050 browser overlay with the retained timers, against the v1049 backend. Times below are seconds, using nearest-rank percentiles over 20 starts per title.

| Episode | Median | P95 | Maximum |
| --- | ---: | ---: | ---: |
| Nia Liston E2 | 3.336 | 5.052 | 16.361 |
| FX Senshi Kurumi-chan E9 | 2.107 | 4.681 | 9.525 |
| Tetsuryou E7 | 2.460 | 3.271 | 3.465 |

The complete 70-run sample includes ten additional episodes. All 70 selected AnimeAV1, recorded frames, advanced two seconds and passed both seeks. There were zero unhandled page errors and zero waiting events during 140.8 seconds of short observations. No lookup with the same full provider URL repeated within an attempt. Seventeen AnimeNeon lookups returned 200. AnimeYT returned nineteen 404s and three 502s. TioAnime returned six 404s and three 200s. JKAnime was disabled. Successful lookup counts alone cannot establish that those providers decoded video.

First video-response headers, including initialization fragments, arrived at median 1.145 s and P95 3.019 s after the click. FX's slowest recorded source lookup took 5.596 s to reach response headers, followed by a 2.098 s manifest response. These browser timings include network, the relay and upstream work. They cannot attribute all the delay to an individual provider. The sample cannot establish long-session rebuffering, physical Chromecast or mobile landscape behavior.

The v1050 candidate keeps the same one-instance limit, five-minute sleep and security settings. Added scheduled uptime is zero. A continuously running basic instance would provision 1 GiB memory and 4 GB disk for 720 hours in a 30-day month. At the rates reviewed during this investigation that is about $6.93 for memory and disk if monthly allowances are otherwise unused, plus CPU, Workers and applicable network charges. Actual incremental cost depends on existing usage. [Cloudflare Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/)

Production is held on v1049 because the measured 2-second median and 3-second P95 release gates remain unmet. Baseline and overlay use different runs with real provider variance. The next performance comparison should isolate source response versus fragment transfer on the same title and provider while retaining full playable-fragment validation. Raw sanitized samples are in `.cache/v1049-rendered.jsonl`, `.cache/v1050-preview-retryfix.jsonl` and `.cache/v1050-preview-optimized.jsonl`.

## December 3 validation

Commit `277fb66` passed [Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/47267262280) and [Cloudflare container integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/47267262313). All 24 simulated cold starts recovered through a presented frame. Minimum was 1.146 s, median 3.364 s and maximum 11.188 s. An isolated AnimeNeon attempt for FX E9 after backend readiness made one source lookup, exceeded its provider deadline and timed out at the 65-second browser assertion. Thus the independent December check did not reproduce earlier successful Neon playback.

The table gives time from click in seconds for the retained warm overlay sample. Each cell contains median / P95 over 20 attempts. Each milestone uses its own distribution. The first video response may contain initialization data.

| Episode | AnimeAV1 source headers | HLS manifest headers | First video headers | Presented frame |
| --- | --- | --- | --- | --- |
| Nia E2 | 0.134 / 0.700 | 0.795 / 1.464 | 1.028 / 1.756 | 3.336 / 5.052 |
| FX E9 | 0.145 / 1.938 | 0.817 / 3.035 | 1.047 / 3.634 | 2.107 / 4.681 |
| Tetsuryou E7 | 0.106 / 0.234 | 0.764 / 1.181 | 1.130 / 1.890 | 2.460 / 3.271 |

Both production hostnames returned HTTP 200 with v1049 assets and reported ready. The next investigation should trace Nia E2 from media headers through the end of the first playable fragment, append to the media buffer and first presentation. Those milestones are needed to distinguish transfer time from player initialization. For FX E9 the P95 manifest header time alone exceeded three seconds.

### Milestone trace and timing comparison

- Instrumented Nia E2 (8 starts in `.cache/v1050-nia-trace.jsonl`, 8/8 rendered, 1.55 MB first fragment) and FX E9 (5 starts in `.cache/v1050-fx-trace.jsonl`, 5/5 rendered, 395 KB first fragment) using `scripts/observe-playback.mjs`:
  - Player initialization through first frame presentation (`playerDocument -> presentationAt`) took **184–326 ms** on Nia E2 (1.55 MB first fragment served from HTTP cache in 4–7 ms, buffered in ~45–56 ms, presented ~17–101 ms later) and **179–362 ms** on FX E9.
  - Pre-player fragment transfer and validation (`inspectPlaybackSourceHealth` / `probeHlsManifest` downloading both `seg0` and `seg1` completely) accounted for ~85–90% of startup latency (`playerDocument` at 1.596–3.664 s on Nia E2; 0.804–4.706 s on FX E9).
- Back-to-back 30-sample comparison (`BENCH_LIMIT=30`):
  - `v1049` (`.cache/v1049-dec3-cmp.jsonl`, 850/3000 timings): 30/30 rendered, 60/60 seeks, 0 errors; median **2.129 s**, P95 **5.040 s**, max **6.471 s**, 12/30 within 2 s.
  - `v1050` with `1800/3800` experiment (`.cache/v1050-dec3-opt.jsonl`): 30/30 rendered, 60/60 seeks, 0 errors; median **2.346 s**, P95 **8.847 s**, max **10.362 s**, 7/30 within 2 s.
  - Reverted `client.js` and `android/app/src/main/assets/client.js` back to the retained `850/3000` timings and rebuilt `dist/` and `public/`.

### Candidate C — Progressive HLS fragment validation (`v1051` candidate)

- Updated `probeHlsManifest` in `client.js` and `android/app/src/main/assets/client.js` to download the first fragment (`index === 0`) completely for cache warming while validating the second consecutive fragment (`index === 1`) with a 64 KB Range continuation check (retaining full-fragment validation for `animeav1.uns.bio` UPN segments in `probeMediaBytes`).
- Added regression tests in `scripts/test-api-cache-efficiency.mjs` covering invalid first fragments, invalid second fragments, and truncated media responses.
- Full 70-sample benchmark (`.cache/v1051-candc-70.jsonl`, `BENCH_DIST=dist`, warm container):
  - **70/70** rendered frames, **140/140** seeks, **0** page errors, **0** failures.
  - Median **1.785 s** (vs `2.290 s` in `v1049`), P95 **3.688 s** (vs `5.031 s`), max **4.392 s** (vs `7.085 s`), **41/70 (59%)** within 2 s (vs `27/70` / `39%`).
  - Per-episode (20 each): Nia E2 median **1.998 s** / P95 **4.184 s** (10/20 <= 2 s); FX E9 median **1.702 s** / P95 **3.092 s** (12/20 <= 2 s); Tetsuryou E7 median **1.360 s** / P95 **2.685 s** (17/20 <= 2 s); other 10 median **2.811 s** / P95 **4.330 s**.
- Commit `9d1ab51` passed [Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/47271728676) and [Cloudflare container integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/47271728698).
- 60-second sustained playback soak test (`BENCH_DIST=dist`) on Nia E2 (`57.34 s` advanced), FX E9 (`57.03 s` advanced), and Tetsuryou E7 (`60.01 s` advanced): **0** stalls, **0** page errors, and **6/6** forward/backward seeks passed.
- Added UPN post-64 KB failure and ignored/mismatched `Range` regression tests in `scripts/test-api-cache-efficiency.mjs` (88/88 passed); `scripts/test-cold-start-e2e.mjs` passed **24/24** simulated cold starts (`min 1.122 s`, `median 3.341 s`, `max 11.161 s`).
- Candidate D note: `seg0` must remain a complete no-Range download in `probeHlsManifest` to satisfy AnimeAV1's CDN policy and avoid duplicate 1.55–1.68 MB transfers between parent validation and the player iframe.
- Release gate status: median (`1.785 s <= 2 s`), rendered frames (`70/70`), seeks (`140/140`), page errors (`0`), 60 s sustained playback (`0` stalls), cold-start simulation (`24/24`), and Linux CI/container integration all pass. Warm P95 (`3.688 s` vs `<= 3 s`) and `<= 2 s` share (`58.6%` vs `>= 80%`) remain gated by upstream `seg0` transfer (`1.55–1.68 MB`) and uncached `other10` provider lookups (`P95 1.383 s`). Production remains on `v1049` pending explicit approval or isolated staging deployment.

## December 4 hosted Candidate C qualification

Candidate `a331d6f306baca9076d0b9f49fa485dee9c6f017` passed [Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/47272859881) and [Docker integration and staging dry run](https://github.com/JSolanoDev/AnimeTV/actions/runs/47272859754). Staging promotion `bf008e4ac30718b681548cf490f35c6f3a794eea` preserves the staging branch history and has exactly the candidate's Git tree, `074d2cecdb4b3c3b88de53bf0c39d0ddfb745a87`. The [staging deployment](https://github.com/JSolanoDev/AnimeTV/actions/runs/47335313835) passed its Linux, Docker, dry-run, publication and hosted readiness steps. The live HTML matches after LF normalization, and the client, service worker, player and utility script match the local build hashes. Candidate C at this commit uses asset generation 1050. A future production release needs a unique asset generation if that generation has previously been served there.

| Resource | Staging | Production at start of qualification |
| --- | --- | --- |
| Worker | zenkaitv-container-staging | zenkaitv |
| Worker version at 100% | a29695ba-4439-4104-9d53-7ce27089c768 | ce120bc6-13e3-4e9c-bc36-f1c79431ae3f |
| Container | zenkai-backend-staging | zenkai-backend-production |
| Live image SHA-256 | f5b84185dc30aa19245e8adddaceffa7a473eb2715275db1e9cf39c3441fc978 | 816a843ded248dc2c11f6fe2a415f141debd0133893c93a14f7ef7c4bcf570ac |
| Durable Object instance name | staging-backend-v1 | production-backend-v1 |

The account API confirmed distinct application IDs and Durable Object namespace IDs. Each Worker binds BACKEND to its own class namespace. Staging has its own workers.dev hostname, one basic instance, and a five-minute inactivity timeout. Its config has no production routes or database/storage bindings. Browser checks use fresh unsigned-in sessions. Both production hostnames served v1049 and reported ready. The first post-deploy staging startup 503 followed by HTTP 200 and zero seconds of backend uptime is recorded separately from the idle-start series.

**Qualification finding.** The second HLS fragment probe requests bytes 0–65535 and accepts a 206 response starting at byte 65536. The matching-offset control passed, and a UPN second fragment that failed after 70000 bytes correctly failed validation with both browser requests issued without Range. The existing mismatched-range test covers a progressive MP4 probe with a nonzero requested start. Its negative HLS fixtures also omit manifest parsing helpers from their VM, allowing rejection before the fragment paths are reached. A follow-up should validate the returned offset on a zero-based 206 and test the normal manifest entry point with known-good controls and observed fragment requests. The frozen candidate was qualified as submitted.

**Production rollout plan, conditional on separate approval.** Bring the reviewed application changes from a331d6f onto current main while preserving catalog publishes, record the exact integration SHA, and rerun Linux CI, Docker integration, asset verification and the staging matrix for the resulting release. Capture the then-live production Worker version, image digest and asset hashes immediately before rollout. The approved main-only workflow executes `npm run cloudflare:production:prepare`, `npm run cloudflare:production:dry-run` and `npm run cloudflare:production:deploy` against wrangler.production.json. Validate both hostnames, release hashes, health, container image and real first-frame plus ±10-second seeks on all three mandatory titles. Monitor fresh-session timeouts, warm median, P95 and two-second share alongside marked startup responses and provider failures. Hold on a new first-frame or seek failure; compare matched samples and provider outcomes. For rollback restore the recorded v1049 Worker to 100%, verify its container independently and restore the paired image on the existing production application if needed. Recheck health, assets, playback and seeking. Reconcile main before the next catalog publish so it retains the corrected release.

**Resource estimate.** One running basic instance uses 1 GiB memory and 4 GB disk. At published marginal rates beyond allowances, memory plus disk is about $0.0100 per active hour, plus at most $0.018 per hour of fully used 0.25 vCPU. Twenty five-minute idle tails alone correspond to roughly 1.67 active hours. Tests add playback time, Worker/DO requests and media egress. Actual incremental cost depends on account allowances and active CPU. No keep-alive or scale increase was introduced. [Cloudflare Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/)

### Paired warm Cloudflare results

Fresh Chrome sessions ran sequentially against the actual hosts. Each pair used the same episode and alternated which host went first. Both backends reported ready and at least five seconds of uptime on all 70 attempts per host. Timings are nearest-rank click-to-presented-frame values.

| Environment | Frames | Successful / planned seeks | Page errors | Median | P95 among starts that rendered | Slowest rendered | Within 2 s, all attempts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Candidate C staging | 69/70 | 138/140 | 0 | 1.157 s | 1.969 s | 6.311 s | 66/70 (94.3%) |
| v1049 production | 70/70 | 140/140 | 0 | 1.110 s | 2.663 s | 7.960 s | 60/70 (85.7%) |

Ranking the staging timeout after all rendered attempts puts P95 at 2.309 s and leaves the maximum a timeout. Both seeks passed on all 69 rendered staging attempts. The missed attempt was Nia E2, with backend uptime 15 s and no marked startup response. AnimeAV1 lookup headers took 8.463 s; the manifest completed 9.575 s after click. Both fragment checks were cancelled before completion. The iframe never presented a frame within the browser deadline. All successful starts on both hosts used AnimeAV1. Independent pipeline traces put median click-to-player-document at 943 ms on staging and 878 ms in production; player-document-to-presentation medians were 212 and 235 ms. The median first HLS fragment was 1.55 MB on Nia and 0.395 MB on FX. On FX the staging gateway typically spent 391 ms awaiting the container response to the first manifest. This includes internal and upstream work. Host placement, cache warmth, provider load and transfer variation limit causal attribution.

Staging recorded 139 partial media responses with status 206 for requests for bytes 0–65535. No UPN media request was identified among these selected playback samples; the UPN request-shape and interrupted-body controls ran separately. Service-worker Resource Timing covered 56/70 attempts per host. Across that coverage the selected first playable fragment was never observed downloading twice. One other repeated network response with the same resource ID and encoded size above 64 KiB occurred per host across startup, observation and seeking. The broader zero-duplicate gate is unproven. No active provider cooldown was observed at teardown in the 56 instrumented warm attempts per host. Sanitized run records are in `.cache/v1051-dec04-stage.jsonl` and `.cache/v1051-dec04-prod.jsonl`. The qualification harness supports a staging-only injected primary failure and extended observation without modifying the deployed application.

### Sustained playback and fallback

On hosted staging, Nia E2, FX E9 and Tetsuryou E7 each advanced 120 seconds, recorded zero waiting events during the observation, then passed both ten-second seeks. First frames arrived at 1.252 s, 1.785 s and 1.498 s respectively. All three selected AnimeAV1 and had zero page exceptions. In a fresh FX E9 session with AnimeNeon as the only enabled provider, a frame was presented at 4.099 s and both seeks passed. This verifies that episode and provider in that session. In a separate staging-only fault test, Chrome intercepted three primary lookup attempts with a synthetic 503. AnimeYT presented a frame at 3.520 s, advanced 120 s without a waiting event, and passed both seeks. That context blocked the service worker for request interception. The teardown snapshot showed no active provider cooldown. [Qualification harness Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/47338412968) and [Docker integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/47338413133) passed.

### Twenty real Cloudflare cold starts

From 22:31 UTC December 4 to 00:10 UTC December 5, each staging playback trial followed the configured idle lifecycle. Read-only control-plane sampling confirmed an inactive placement with no start timestamp before browser traffic. After each trial the placement was running, and its new start or transition timestamp and fresh backend uptime established a real restart. The placement ID can persist across restarts. The controller waited between trials without sending application keep-alives. Cases rotated Nia E2, FX E9, Tetsuryou E7. All 20 rendered, advanced and passed both seeks (40/40). Zero page exceptions, repeated identical provider lookups or active provider cooldowns at teardown were observed.

| Stage | Median | P95 | Maximum |
| --- | ---: | ---: | ---: |
| Detail document request to Worker response headers | 0.170 s | 0.252 s | 0.361 s |
| First observed backend request to control-plane running transition, approximate | 0.529 s | 0.991 s | 1.160 s |
| Page navigation to first successful readiness response completion | 2.235 s | 2.715 s | 31.962 s |
| First successful selected-provider lookup, request to headers | 2.189 s | 2.453 s | 2.650 s |
| Episode click to presented frame | 4.415 s | 5.282 s | 33.497 s |
| Page navigation to presented frame | 6.371 s | 7.214 s | 35.146 s |

The running transition uses two clocks and approximates a lifecycle milestone. Cloudflare's internal allocation, image pull and process initialization intervals were unavailable separately. Fifteen of 20 clicks rendered within five seconds. None of the 20 fresh page visits reached a frame in five seconds. Trial 12 recorded the only marked startup 503 in the measured requests. Its health request started 0.283 s after navigation and reached 503 headers 20.322 s later. The next health request began at 30.608 s and completed ready at 31.962 s. Source lookup followed readiness; both seeks succeeded. The remaining 19 trials had one successful health check each.

Per-trial times below are seconds. All 20 trials rendered, passed forward and backward seeking, and recorded zero page errors. The ready column starts at navigation, and lookup measures request-to-headers for the selected provider.

| Trial | Episode | Worker headers | Ready | Lookup | Click to frame | Visit to frame |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Nia E2 | 0.174 | 2.170 | 2.099 | 4.204 | 6.492 |
| 2 | FX E9 | 0.155 | 2.149 | 2.189 | 4.728 | 6.695 |
| 3 | Tetsuryou E7 | 0.252 | 2.235 | 2.378 | 5.282 | 7.214 |
| 4 | Nia E2 | 0.177 | 2.091 | 2.311 | 4.415 | 6.069 |
| 5 | FX E9 | 0.190 | 2.357 | 2.650 | 5.159 | 6.749 |
| 6 | Tetsuryou E7 | 0.147 | 2.543 | 2.366 | 4.729 | 6.397 |
| 7 | Nia E2 | 0.155 | 2.225 | 2.132 | 3.836 | 5.971 |
| 8 | FX E9 | 0.178 | 2.134 | 2.279 | 4.232 | 6.379 |
| 9 | Tetsuryou E7 | 0.156 | 2.031 | 2.130 | 3.828 | 5.534 |
| 10 | Nia E2 | 0.216 | 2.715 | 2.289 | 5.063 | 6.746 |
| 11 | FX E9 | 0.183 | 1.944 | 2.106 | 3.684 | 5.574 |
| 12 | Tetsuryou E7 | 0.106 | 31.962 | 1.745 | 33.497 | 35.146 |
| 13 | Nia E2 | 0.159 | 2.272 | 2.453 | 4.638 | 6.371 |
| 14 | FX E9 | 0.167 | 2.287 | 2.035 | 3.926 | 5.605 |
| 15 | Tetsuryou E7 | 0.361 | 2.537 | 2.238 | 4.499 | 6.325 |
| 16 | Nia E2 | 0.220 | 2.395 | 2.001 | 4.239 | 5.985 |
| 17 | FX E9 | 0.170 | 2.557 | 2.073 | 4.731 | 6.414 |
| 18 | Tetsuryou E7 | 0.154 | 2.150 | 2.210 | 4.320 | 5.990 |
| 19 | Nia E2 | 0.077 | 2.083 | 2.413 | 5.027 | 6.451 |
| 20 | FX E9 | 0.186 | 2.310 | 1.755 | 3.954 | 5.630 |

**Release decision — category 3, blocked by demonstrated reliability issues.** Candidate C missed the mandatory 70/70 warm frame gate and accepts a misaligned partial response. The staging-only production-sized tests qualify timing and recovery behavior for this sample. They do not authorize a performance exception. Correct the partial response contract and reproduce the slow-provider cancellation case before reconsidering release. Repeat the paired regression and real idle-start qualification on the corrected release.

At the closing production check, both hostnames still returned HTTP 200 with v1049 assets. Independent [main publishing](https://github.com/JSolanoDev/AnimeTV/actions/runs/47437247925) continued during the qualification interval. The final read-only production snapshot was Worker `b216e46e-bc2f-45e8-aad8-739f859c5648` at 100% and production image `sha256:9ba6cfde15c8cf68088364a045005029cbe4b10b2bbec560ba6b10e7287e3085`, cap one. Reconfirm this pair before any future approved rollout. The staging Worker still served the separately deployed Candidate C tree. Sanitized per-attempt evidence and lifecycle snapshots are in the local `.cache/v1051-dec04-cold-*.jsonl` and `.cache/v1051-dec04-cold-proof.jsonl`.

## v1052 staging qualification

The staged application is commit `39378d27eb03eec1f01ace72d4b9e03b93ddcf60`. Promotion `4c363c4cc4a4a88e24452570f503b643fc09e55e` has the same tree. The hosted client SHA-256 is `c3cffb5fb5ebd4b944ee59f4cc7a9d01d1cf21774e348a5634a4f8a0cd073eb5`. Both production hosts served v1049 on December 5. [Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/47482698367), [Docker integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/47482698366) and [staging readiness](https://github.com/JSolanoDev/AnimeTV/actions/runs/47482711363) passed.

Candidate C accepted byte 65536 when it requested byte zero. The new verifier checks the interval, total size, actual body length, time limit and EOF. A complete HLS segment can satisfy an ignored zero-based range. Nonzero progressive seeks require a matching partial response. The first fragment uses no Range header. UPN requires complete fragments.

A deterministic replay exposed a discovery race. When a backup arrived during the primary fragment check, the verifier could return without checking the new source. It now takes a final snapshot and gives an untested backup one bounded verification window. The 850 ms head start and 3000 ms fast pass are unchanged. Historical network timings establish the sequence but cannot identify every abort's owner.

### Controlled Chrome tests

The neutral 32-second fixture exercises the built client and player. The combined replay delivers the primary after 8460 ms and the backup after 9373 ms, delays the manifest by 989 ms and interrupts the primary fragment. The backup rendered and presented frames after seeking to 12 and 2 seconds. Other cases covered a slow healthy primary, delayed readiness, bad ranges, truncation, complete HTTP 200 segments, failed first fragments, cancellation and switching episodes. When all media failed, the error UI offered Retry and recovered on the same page.

Simultaneous adult detail and Play calls now share one lookup. The Episodes tab defers gallery construction until Gallery opens. The 24-episode fixture avoided building 192 hidden thumbnails. Desktop and mobile-sized Chrome each presented the neutral clip and both seeks. These checks exercise the adult UI and player. Physical Android, Chromecast and live adult-provider availability were outside this sample.

Build the static client and run `node scripts/test-playback-recovery-browser.mjs` with Chrome, Playwright and ffmpeg. Set `PLAYWRIGHT_MODULE` and `FFMPEG_PATH` when needed.

### Hosted qualification

All three planned 70-pair rounds completed. Each target rendered 210 frames and passed 420 decoded forward/backward seeks with zero unhandled page errors. One Nia E2 pair encountered fresh backends. The warm comparison replaces that entire pair with the same episode on both targets. Both replacement health responses reported uptime over five seconds. Every warm sample returned a measured uptime and had zero marked startup responses.

| Cohort | Frames | Seeks | Median | P95 | Maximum | Within 2 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1052 warm | 210/210 | 420/420 | 1.176 s | 1.730 s | 4.506 s | 203/210 (96.7%) |
| v1049 warm | 210/210 | 420/420 | 1.177 s | 2.192 s | 4.702 s | 194/210 (92.4%) |
| v1052 original schedule | 210/210 | 420/420 | 1.176 s | 1.791 s | 4.506 s | 202/210 (96.2%) |
| v1049 original schedule | 210/210 | 420/420 | 1.177 s | 2.257 s | 5.143 s | 193/210 (91.9%) |
| v1052 all paired attempts | 212/213 | 424/426 | 1.179 s | 1.948 s | Timeout | 203/213 (95.3%) |
| v1049 all paired attempts | 213/213 | 426/426 | 1.181 s | 2.336 s | 6.400 s | 195/213 (91.5%) |

The first supplemental staging sample was cold and passed at 4.079 s. The second timed out. The third supplied the warm replacement. All three are included in the all-attempt rows, with the timeout ranked last. Individual warm staging rounds started within two seconds on 68, 69 and 66 of 70 attempts. All 210 videos advanced during the short observation window.

The warm client measured a median of 101 ms from buffering to frame presentation on staging and 103 ms on production. The median initial HLS fragment was 762,666 bytes on both. Provider selection, network delivery and cache state varied between samples. The data do not isolate a code-only speed gain. Six staging pairs of apparent duplicate large transfers requested different 128 KiB byte ranges of the same progressive media. No duplicate fragment was confirmed in the captured requests. The bounded request trace cannot establish complete network coverage.

Three two-minute normal trials (Nia E2, FX E9, Tetsuryou E7) advanced and passed both seeks with zero recorded stalls. Independent AnimeNeon and forced-primary-failure AnimeYT playback on FX E9 each passed the same checks, starting in 4.916 s and 4.033 s respectively. Mobile-sized Chrome rendered in 1.322 s and passed both seeks after the benchmark was corrected to use already-visible episode rows.

Three controlled Nia E2 trials delayed the primary by at least 8.46 s. AnimeNeon provided the actual rendered frames in 9.631, 9.196 and 9.192 s. Each passed both seeks. A fourth trial timed out before any provider request. The same failure occurred once without fault injection in the supplemental paired tests. Beginning at 21:32:55 UTC on December 5 and 03:07:31 UTC on December 6, the staged page received four marked readiness 503s over roughly 32 seconds in each case. Neither trial mounted a player. The benchmark now retains Retry-After and the Cloudflare Ray ID for each new health request so that future failures can be correlated with platform diagnostics.

In the subsequent `v1052-cold-1` trace (03:08 UTC), three fast (~570 ms) marked `503` responses with `Retry-After: 10` were followed by `200` at 31.7 s (`firstFrameMs: 31.385 s`). That confirmed why the two 4-503 failures happened: `ensureBackendReady()` in `js/utils.js` capped retries at `retry < 3` (4 checks total = ~32 s), exiting 18 seconds before the 50-second `maxStartupWindowMs` budget elapsed. Raised the safety cap to `retry < 8` (still bounded by `maxStartupWindowMs = 50000`) in `js/utils.js` and `android/app/src/main/assets/js/utils.js`, added a 4-consecutive-503 recovery test in `scripts/test-api-cache-efficiency.mjs` (90/90 passed), verified `npm run check`, `npm run test:pipeline` (233/233), `npm run lint`, `npm run build && npm run build:verify`, and `scripts/test-cold-start-e2e.mjs` (24/24 passed, median 3.352 s, plus `four-503-recover-on-5th` decoded-frame recovery and `exhausted-50s-window` clean terminal failure in `04a3479`).

## v1053 staging promotion and verification

- Commit `04a3479` passed [Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/47605335564) and [Cloudflare container integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/47605335557).
- Promoted exact tree to `cloudflare-staging/container-staging-2026-10-09` (`d71191a551929cef11fad836715f8ea39ab810b5`); [staging deployment](https://github.com/JSolanoDev/AnimeTV/actions/runs/47605354592) passed.
- Verified live staging hashes on `https://zenkaitv-container-staging.juankisantiago.workers.dev` match `dist/` (`/js/utils.js?v=1050` `e941304bb91a6d77`, `/client.js?v=1050` `c3cffb5fb5ebd4b9`, `/service-worker.js` `923dd232a9d1cf76`, `/player/player.js?v=1050` `413fd51a3d8c24da`), `/api/health` returned `200 ready`, and both production hostnames (`zenkaitv.com`, `www.zenkaitv.com`) remain on `v1049`.
- The local shell lacks a Cloudflare token. The connected Cloudflare account provides read-only staging lifecycle snapshots for cold-start qualification.

The staged deployment uses one basic instance and a five-minute inactivity timeout. Observed large media response bodies totaled about 2.19 GB on staging and 2.73 GB on production across the original paired tests. These are browser measurements with partial coverage. Actual billed CPU, egress and account-level allowances are unknown. Beyond included allowances, basic memory and disk are approximately $0.010 per active hour, with up to $0.018 per active hour of CPU. [Cloudflare container pricing](https://developers.cloudflare.com/containers/platform/pricing/)

**Release decision — blocked by an observed readiness failure.** Both production hosts still served HTTP 200 and v1049 at the December 6 03:13 UTC check. The v1049 rollback and smoke procedure above applies after qualification and separate production approval. A rollout requires a fresh snapshot of the live Worker and its paired image because catalog publishing continues.

### December 11 readiness investigation

The historical traces establish why the browser stopped. Four marked 503s consumed all four permitted checks within 32 seconds. Each response arrived in under a second, before the controller's 20-second port deadline. Neither trace recorded a Ray ID or a launch-phase diagnostic. The data cannot distinguish a launch exception, idle-timeout configuration failure, port setup failure or a lifecycle transition. Provider discovery had not started. The production outage rate cannot be estimated from these staging attempts.

The revised controller records a bounded summary on health responses during startup. It records launch outcome, last observed phase, probe count and status, elapsed time, timeout and running state. An opaque ID connects the internal health check to its backend response. A separate browser operation ID spans its retries, each with its own edge Ray ID. The browser keeps only the latest readiness operation in memory. A warm port disconnect or an application health 503 invalidates cached readiness and returns a marked health response. Each caller owns its cancellation while the controller shares the startup probe.

The client keeps the 50-second deadline, honours the server delay, backs off short retry hints, and permits up to eight retries. Automatic calls share the ten-second failure cooldown. Explicit Retry after a readiness failure starts a new shared check immediately. Local web and Android assets use generation 1053. The qualification tree includes the catalog from main at `b01712f641ac334a6d51589016fcd2135b8b7b4d`.

The neutral Chrome player rendered and completed both seeks after four failed launches, a process exit during initialization, two port-readiness failures, an unavailable response from a previously ready backend, and a successful health response around 48 seconds. Switching episodes during recovery mounted the new episode. Two independent Chrome contexts shared one controller launch and both played. A server delay exceeding the remaining budget showed Retry, which recovered on the same page. The earlier persistent-503 fixture exhausted the shared deadline and issued zero provider requests. The regular and adult playback regression fixtures also passed.

Development commit `78dfd07389e3c2af13c1c54ad924154d0bd52d2d` and staging promotion `af16b75b1b43e7909e4e93179794aa2a8a11087d` have identical Git trees. Staging serves generation 1053 and the local SHA-256 hashes for the client, utilities, service worker and player. [Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/48890373315), [Docker integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/48890373180) and [staging deployment](https://github.com/JSolanoDev/AnimeTV/actions/runs/48890406875) passed.

At the December 11 production snapshot, v1049 Worker `57b52b82-464c-4217-8ca4-f62f4110e9c9` served 100% with image `sha256:40a1e883d8af5b348768014de9af4055a2832db3803bf6fa14239fd00ec5f45b`. Client SHA-256 was `0450a7aeb8974a804bb67575335feea38f12787c9686869fa1c925d3e98d354d`, utilities `0b8df328a1ade6fe20bd76fb76387c8180109e97fd38773310a2dbdc8fa6b914`, service worker `2fe6137da1f056c195f2455a8b180e943bac735bdeb3827035b51feddbda9ffe`, and player `413fd51a3d8c24daa47a4ac7c17b42317fabdab747db18de27391f962af35ea4`. Both production hosts returned 200 with v1049. Reconfirm at any approved rollout because catalog publishing can replace the Worker and image.

The first paired Nia E2 trial at 22:39–22:40 UTC produced different outcomes. Production health returned 200 with uptime 251 s. Provider discovery returned two 200s and two 404s; media requests reached the relay but no frame was verified and the final page had no player iframe. That production attempt counts as a failure. The exact player error was unavailable in the original capture.

The staging half was also the first verified cold start. The staging instance transitioned from inactive to running. Its controller reported a stopped container, an accepted launch, two port probes and a correlated backend acknowledgment. Backend uptime was zero. Controller startup took 1.205 s, navigation to readiness 2.419 s, click to frame 5.132 s and navigation to frame 7.005 s. Both seeks passed, with zero page errors and zero provider cooldowns. The control-plane running timestamp preceded the browser request, so a separate provisioning duration is unavailable. This trial is included once in the cold cohort and once in the all-attempt paired results, and excluded from the warm-only cohort.

### Recovered staging startup on December 11

At 22:41:16 UTC the FX E9 staging browser received three marked 503s from health. Response times were 1.437, 0.913 and 0.974 seconds. Each carried a ten-second retry hint. The controller reported an accepted launch followed by interruption during `setting-idle-timeout`, running false at entry and exit, no timeout, and zero health probes. The fourth request found a running instance, verified the application on its first probe and reported uptime of 87 seconds. Playback started 34.933 seconds after the click. Both seeks passed and no provider went into cooldown.

The three Ray IDs were `a687fecc88b34a89-LAX`, `a687ff140fe24a89-LAX`, and `a687ff584b474a89-LAX`. The successful check was `a687ff9cd80d4a89-LAX`. There was no verified inactive transition. This sample stays in the all-attempt results and outside the paired warm and verified cold cohorts. The staging Worker has observability disabled and the instance view gives current state only. The trace cannot establish why idle configuration was interrupted or whether the December 5 and 6 failures shared that cause. No paid telemetry or lifecycle changes were made.

A controller regression reproduces three idle-configuration rejections with concurrent callers and recovery on a running instance. All 30 controller checks passed. The sampler checks for a new lifecycle transition between trials and rejects repeated trial numbers. It permits clock skew only with independent launch evidence and fresh backend uptime. The browser now records a bounded failure category and the player and Retry state on failures.

### December 12 UTC follow-up on the readiness path

The initial comparison stopped after 47 pairs for a gateway correction. Staging rendered 47/47 frames with 94/94 seeks, 39/47 within two seconds, median 1.387 s, P95 4.642 s and maximum 34.933 s. Production rendered 45/47 with 90/94 seeks, 31/47 within two seconds, median 1.582 s and P95 6.992 s with failures ranked last. Both failures remain in these counts. The initial verified cold trial is retained with this build. The corrected build needs its own complete qualification.

In addition to the Nia E2 failure above, production Tetsuryou E7 at 05:24:49 UTC had one unmarked health 502 with Retry-After 10 in 94 ms (Ray `a68a4de94827ae22-SLC`). It showed Retry with no player, provider request or cooldown. An independent health check returned ready with uptime 64 seconds. A production Worker publication at 05:23:50 UTC and a container state change around this time are circumstantial evidence. Both public domains still served v1049. The original cause is unconfirmed.

Two local regressions failed on the prior code. A thrown controller call produced an unmarked 502 that ended readiness immediately. A running instance could also skip idle setup after an earlier rejection. The gateway now marks a failed controller transport for GET /api/health only. Actual upstream HTTP errors, unrelated calls and cancellations retain their behavior. The five-minute idle policy is applied during shared startup, including on reattachment, so interrupted configuration can be retried within the existing deadline. The browser fixture recovered from the controller exception, presented a frame and passed both seeks. All 31 controller checks passed. No changes were made to playback timing or production.

### Corrected staging build and new qualification cohort

Development `4749dcbe6caea405f24ca05c48deeda7a1f2bff6` incorporates main through `0a8f94b863a9d1a3ea757b351c852aa207673e0d`. The local test, check, release, Cloudflare, ESLint 8 and build verification tasks passed, including 57 static files in both build outputs. All 22 browser scenarios passed, including two concurrent contexts, neutral adult desktop and mobile cases, and the new controller-interruption case. [Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/48936733933), [container integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/48936733812) and the [isolated deployment](https://github.com/JSolanoDev/AnimeTV/actions/runs/48937061636) passed.

Staging promotion `430c60eaefa260fc7208ae4ad7ea253b14c40fd1` has the identical tree. Cloudflare reported staging Worker `ea74b438-2690-48af-b290-aa9c69b064d4` at 100%, staging application `zenkai-backend-staging` with a one-instance limit and image `sha256:157b44950aae3ef5082df8a6b043cd9231f4cc7b176027208ed53f9ad406476f`. SHA-256 matched local generation 1053 for all four checked assets. The client, utilities, service worker and player prefixes were `8e70f6422b2042cb`, `66e539923dad7f37`, `e420609c423a6030` and `413fd51a3d8c24da`. Both production domains returned 200 and generation 1049, with ready production health.

The first new staging trial followed confirmed inactivity and ended with a running instance. The backend acknowledged startup at uptime zero with no retry, 1.146 s controller startup, 1.440 s navigation to readiness, 3.188 s click to frame and 4.782 s navigation to frame. Both seeks passed. Provisioning alone could not be timed independently.

### Three interleaved warm rounds on the corrected build

From 05:40 to 06:22 UTC on December 12 each pair tested the same episode on the two hosts, alternating order and rotating the starting index per round. The warm criterion required HTTP 200 health with at least five seconds of uptime and no marked startup response on either side. All scheduled pairs met it. The warm-only and all-attempt paired cohorts are identical, with zero supplemental sessions. The separately scheduled verified cold starts and fault-injection tests have distinct denominators.

| Host and round | Frames | Seeks | Median | P95 | Max | Within 2 s |
| --- | --- | --- | --- | --- | --- | --- |
| Staging 1 | 70/70 | 140/140 | 1.118 s | 1.613 s | 3.804 s | 68/70 |
| Staging 2 | 70/70 | 140/140 | 1.122 s | 1.465 s | 3.526 s | 68/70 |
| Staging 3 | 70/70 | 140/140 | 0.984 s | 1.415 s | 2.898 s | 69/70 |
| Staging combined | 210/210 | 420/420 | 1.085 s | 1.465 s | 3.804 s | 205/210 (97.6%) |
| Production combined | 210/210 | 420/420 | 1.120 s | 2.380 s | 4.372 s | 188/210 (89.5%) |

All warm release criteria passed. Every sampled video advanced. Both hosts had zero page errors and zero recorded waits during short observation. Staging had no provider cooldowns. Production had one AnimeYT cooldown and still played. Two repeated 128 KiB staging transfer sizes on the same resource were different byte ranges. No duplicate fragment was confirmed among 2,022 observed large staging transfers (2.23 GB of bodies). This is partial browser coverage. Four of the five slower staging starts included an initial lookup taking 1.71–2.48 seconds. Upstream lookup, transfer and cache conditions varied, so these comparisons cannot isolate a code-only improvement or guarantee every start within two seconds.

### Sustained playback and forced fallback on staging

Normal Nia E2, FX E9 and Tetsuryou E7 sessions rendered in 0.995, 1.207 and 3.886 seconds, advanced for 120 seconds each and passed all six seeks without recorded stalls. Four injected primary 503 responses on FX E9 led to AnimeYT playback in 5.195 seconds, 120 seconds of progress and both seeks. Delaying the Nia E2 primary by at least 8.46 seconds led to an AnimeNeon frame in 11.409 seconds and both seeks during a short test. The Tetsuryou mobile viewport rendered in 1.224 seconds and passed both seeks.

**One sustained playback failure remains.** At 06:28:34 UTC the isolated AnimeNeon FX E9 run had ready backend health in 139 ms, uptime 2,930 seconds and two successful source lookups. The first frame rendered in 5.101 seconds. Seven MP4 requests returned 206. At click +59.609 s, the same resource requested from byte 13,008,896 returned HTTP 200 with 48 bytes of HTML and no Content-Range. The player context was removed during observation. The 120-second observation and both seeks failed qualification. The old harness reported the exception under “first frame” even though it had recorded the frame. Future captures label observation separately. The trace cannot establish who generated the HTML response. No media URL or response body is included here.

Across these seven sessions all seven rendered, six completed their observation, 12/14 seeks passed and zero unhandled page errors were captured. The failure was after readiness and remains a separate release risk. Provider behavior and playback tuning were left unchanged per the readiness-only scope.

### Cold trial 12 review

The first twelve control-plane verified trials produced 12 frames and 24 successful seeks. At 07:44:40 UTC Tetsuryou E7 reached ready with uptime zero and no startup retry. Its TioAnime request began 3.770 seconds after health completed and returned an unmarked 503. AnimeYT played, advanced, and completed both seeks. The temporary TioAnime cooldown matched provider policy. The sampler initially halted on any cooldown. It now requires a matching unmarked provider failure after readiness for every recorded cooldown. Replay of the twelve original records passed. Negative checks rejected a startup marker, a 404, an early request and the wrong provider. No record was removed or replaced.

### Cold trial 13 failure review

**Release blocked.** At 07:50:19 UTC on December 12 Nia E2 failed to render after verified inactivity. The controller launched and received the backend acknowledgment in 1.735 s after four internal probes. The single browser health request returned 200 with uptime zero, Ray `a68b230b1aff52c1-SLC`, operation `1f93e337-8830-4c87-bb5c-29e014bb3474`, and controller `b802f081-88f6-4513-9c93-6faaa094319b`. Discovery then returned unmarked 503s from AnimeAV1 and TioAnime, 404 from AnimeYT and 200 from AnimeNeon. Both range probes of the same resource (first 128 KiB and 128 KiB at 1 MiB) returned 48 bytes of HTML with HTTP 200 and no Content-Range. The player remained unmounted with Retry visible. No page error or active cooldown was recorded at timeout. This is a post-readiness media failure. Similar HTML was observed during the isolated sustained test, but the emitting service and underlying reason remain unknown.

The failed browser record, both lifecycle snapshots and proof entry are preserved locally. Further trials require an explicit review matching the failed index, UTC, Ray and failure with a finding. A review permits continued measurement while leaving the final qualification gate failed. The 50/50 frame target and 100/100 seek target are unreachable for this build even if all remaining trials pass.

### December 12 final staging decision

**Blocked by demonstrated playback failures. Production remains on v1049.** The corrected build passed the backend readiness and warm performance checks. It missed both cold playback gates and failed one independent sustained provider test. No production rollout is authorized.

[Sanitized cold measurements](v1053-staging-cold-trials.csv) cover 05:39:43 to 23:24:32 UTC across separate windows. Each numbered trial has an inactive snapshot before navigation, a subsequent running transition for the same staging instance and an acknowledged launch with application uptime of zero or one second. Episode indices 0, 1 and 2 correspond to Nia E2, FX E9 and Tetsuryou E7. All 50 controller IDs and initial Ray IDs were distinct. There were no forced stops, scheduled keep-alives or instance increases.

| Corrected staging cohort | Ready | Frames and progress | Seeks passed | Page errors | Click to frame within 2 s |
| --- | --- | --- | --- | --- | --- |
| Fully verified cold | 50/50 | 49/50 | 98/100 | 0 | 0/50 |
| All cold attempts including interrupted capture | 51/51 | 50/51 | 100/102 | 0 | 0/51 |
| All paired warm attempts | 210/210 | 210/210 | 420/420 | 0 | 205/210 |

A desktop restart interrupted evidence collection after the 10:19:05 UTC session. Its saved inactive snapshot, controller acknowledgment, uptime zero, 3.864 s first frame and two seeks are intact. By the time the runner resumed the instance had returned to inactive. The running snapshot was unavailable, so this attempt is shown separately in the CSV and counted in the all-attempt row. No missed time was treated as uptime. The additional fully evidenced trial retained the failure at verified trial 13. The sampler returned a failing exit status as intended.

| Fully verified cold timing | Median | P95 | Maximum |
| --- | --- | --- | --- |
| Controller startup, 50 | 1.449 s | 2.292 s | 2.680 s |
| Navigation to ready, 50 | 1.923 s | 2.670 s | 3.305 s |
| Click to first frame, 49 rendered | 3.789 s | 5.540 s | 6.261 s |
| Navigation to first frame, 49 rendered | 5.504 s | 7.214 s | 7.921 s |
| Click to first frame, 50 with failed trial ranked last | 3.789 s | 5.811 s | Timeout |

All 50 browser checks returned 200 on attempt one, with zero marked startup 503s, zero recovery retries and zero unexplained readiness failures. There was no observed permanent loading state. Trial 12 had the TioAnime cooldown described above. Trial 43 had an unmarked AnimeYT 502 on a request that began after readiness. Both cooldowns matched policy. These clean readiness results cannot establish recovery frequency in production or rule out recurrence. Recovery after four marked failures is supported by the deterministic tests.

The platform transition timestamp preceded the browser health start on 38 trials. On the remaining 12 the interval from health request to reported running state was 616–1,122 ms (nearest-rank median 638 ms). These clocks do not reliably isolate provisioning from transport. The controller duration includes setup and health probes. Backend startup is a material part of cold latency, and the remaining intervals also include provider lookup, media transfer and decoding. Keep the current one basic instance and five-minute idle policy. Added scheduled cost is zero. Actual staging usage and egress charges depend on the account allowances.

### Release record and rollback check

The initial staging image snapshot above captured the outgoing version 8. Cloudflare rollout history confirmed the version 9 target at 100% with digest `sha256:1dcac1b80e3a9c27b359112cc059632214eb69ef98e7ee9aeb868c3783f3c555`. The application update timestamp was 05:39:34 UTC. At final verification the staging Worker was still `ea74b438-2690-48af-b290-aa9c69b064d4` and the four generation 1053 hashes still matched. No per-request image digest was available.

At approximately 23:25 UTC both production domains returned HTTP 200 and v1049. All four production SHA-256 hashes matched the December 11 snapshot. Production Worker `f806cf89-62cf-4f25-92cc-9c1e2ec1d327` and container version 604, image `sha256:954692117e2471de902abc7e1e70f47b38363e9e16bc6af36aa6ccba121df4ea`, each served 100%. Use the paired rollback procedure above only after fresh verification and approval. Catalog publishing changes the active pair. No live rollback was attempted.

Development merge `909630e9be8fa7afd51f50f9ac387520df16ce18` preserves the catalogs from main `bc234b0550ac5111f2455781b17703e0ebcc7da8` without changing the staged runtime. This newer catalog was not deployed. Before reconsidering release, investigate the short HTML responses on progressive media during startup and continuation, verify correct recovery without accepting invalid byte ranges and repeat qualification on the resulting candidate. Retain v1049 until separately approved.
