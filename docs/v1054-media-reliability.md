# ZenkaiTV v1054 staging qualification

**Blocked. Do not promote.** The warm P95, sustained playback and duplicate-transfer gates failed. Keep v1049 in production pending a corrected candidate, fresh qualification and separate authorization.

## Scope and reproducibility

- Development candidate `8c515efd7109b44e25c3a2f62c1ff29435ea37bb` includes catalog synchronization through `bc234b05` and the referenced `4749dcb`. [Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/49042441013) and [container validation](https://github.com/JSolanoDev/AnimeTV/actions/runs/49042440991) passed. The identical Git tree was [deployed only to staging](https://github.com/JSolanoDev/AnimeTV/actions/runs/49042744916) under `db6bbf77d5ca034997e9d610b110b4b21e219223`, including dry runs and Docker integration.
- The staging Worker `zenkaitv-container-staging` served version `3e42b84e-a11d-4fde-98ab-83da3db2c736` at 100%. Application `zenkai-backend-staging` version 10 carried 100%. The running instance independently reported `sha256:35a69cc05f19983434b4ea99e226a0b713b8d4f646c1a0bc1f14f314cc5632d6`. The application summary initially still showed the previous digest. The live instance and traffic version agreed before and after qualification.
- Both public production hostnames returned 200 with v1049 before and after. No production push, configuration change, restart or rollback was performed. Routine catalog workflows continued on main, so the production image digest changed independently. Capacity remained one instance per environment. No idle policy changes, keep-alives or forced stops. Tests used ordinary billable staging runtime and media transfers. No recurring resources added.
- Harness-only follow-ups `1c542943` and `a4d5ab8b` observe interrupted playback and support a normal-cache comparison. Development merge `e314d377` brings in the four intervening catalog-only commits through `9581781d`. Only the benchmark and ten catalog files differ from the staging candidate at that merge. Staging remains pinned to the measured release.

### Matched staging SHA-256

Fetched twice, all HTTP 200. HTML matched after converting local CRLF to LF. JavaScript matched byte for byte.

| Asset | SHA-256 |
| --- | --- |
| / | bdff82d617012acf556214221e285f2c77cf01e17c63d12bc6cd3268aaa0f9c1 |
| service-worker.js | 8850ac20e8baea8c46fee673cada110202ff87d126896f07b10ff50964f2b73a |
| client.js | 6e311d79952b5cdd6f04b7be292a20a18b99760e1805e6b6dcad463ebec6e15f |
| player/player.html | 497ca91bbe7a905f19d3e044ff5ea1eef51afd967e9cb1031c45ed797d0c0c07 |
| player/player.js | 413fd51a3d8c24daa47a4ac7c17b42317fabdab747db18de27391f962af35ea4 |
| js/utils.js | 66e539923dad7f372608f80a75065d574012a3d6865e84e81dc2d07bdac5e1dd |

## What failed and where

December 12 v1053 cold trial 13 had acknowledged readiness followed by HTTP 200 HTML at both 128 KiB probe offsets (0 and 1 MiB) on Nia E2. Isolated AnimeNeon FX E9 had seven valid partial responses before HTTP 200 HTML at byte 13,008,896. Both traces measured 48 bytes and lacked Content-Range. The original traces had no relay identification.

The new gateway generates a random media request ID and strips inbound claims. The relay echoes it only for inspected progressive responses. It records upstream status, reason, declared length and cache class before MIME correction. No URLs, signed parameters or bodies are included. On three live Nia tests with delayed AnimeAV1, the relay received **HTTP 200 HTML twice per request** from the upstream media path, before the gateway, with upstream cache class DYNAMIC. The gateway correlated the IDs, bypassed cache and delivered 502. This recurred with and without the service worker. It localizes the live defect upstream of our relay. The media origin and its intermediary cannot be separated with this evidence. Those responses had no declared length and were discarded before reading, so the exact 48-byte length is established only by the earlier captures and deterministic fixtures.

| UTC on Dec 13 | Offset | Correlation ID | Outcome |
| --- | ---: | --- | --- |
| 01:01:19 | 8,814,592 | f7f73dd3-1aa7-48b4-9fef-69ac47262249 | Original frame disappeared. Follow-up measurement unavailable. |
| 01:15:13 | 17,235,968 | bcf26f3a-71ef-4490-9a8a-ab79013d0db2 | AnimeNeon 53.070 s to AnimeAV1 53.042 s, advanced to 58.042 s. |
| 05:58:22 | 8,814,592 | a9921449-9684-4436-9b4f-847da4b48139 | Normal caching. AnimeNeon 22.810 s to AnimeAV1 22.792 s, advanced to 27.792 s. |

The relay checks offsets, response status, total size, encoding, length, recognizable markup and initial MP4 box structure. Complete legitimate zero-based 200 representations can pass the relay. They cannot verify a progressive seek. Verification reads up to 128 KiB are checked through EOF. Larger reads stream with byte counting and fail on truncation or overrun, so a late truncation can interrupt an already-started response. This is structural validation, not a guarantee that arbitrary media bytes decode. Invalid probes are excluded from successful verification. Rejected responses use no-store, and a bounded retry uses the existing media budget. The player passes the current position to the same episode's backup and clears the handoff after the attempt. Readiness, cooldown and cancellation ownership were preserved.

## Qualification results

[Every browser sample](v1054-staging-playback.csv) and [independent cold-start evidence](v1054-staging-cold-trials.csv) use UTC. Cold file numbering starts at one, browser rows at zero. Index 0 is Nia E2, 1 is FX E9 and 2 is Tetsuryou E7. Timings in seconds use the midpoint median and nearest-rank P95. The harness's lower-middle median was 1.221 s staging and 1.260 s production.

| Cohort | Frames | Decoded seeks | Median | P95 | Max | Within 2 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1054 warm | 210/210 | 420/420 | 1.222 | **2.131** | 4.438 | 198/210 (94.3%) |
| v1049 warm | 210/210 | 420/420 | 1.261 | 2.782 | 6.303 | 187/210 (89.0%) |
| v1054 cold | 50/50 | 100/100 | 3.908 | 5.734 | 7.120 | 0/50 |

- Each warm round alternated host order across 70 matching cases. Both hosts had to show uptime of at least five seconds without a marked startup. Production was cold in round 1 index 0 and had a marked startup in round 2 index 55. Both original pairs are preserved alongside two supplemental pairs. All 212 starts and 424 seeks per host passed. Original production maximum including the startup was 24.565 s. Staging warm P95 by round was 2.317, 1.615 and 2.380 s. Warm median also exceeded the recommended 1.2 s. Every qualifying warm selection was AnimeAV1. This sample cannot characterize the entire catalog.
- The slowest warm staging sample spent 2.185 s awaiting the AnimeAV1 lookup headers and 1.186 s awaiting the first media request headers. A subsequent media request ended at 4.138 s, 300 ms before presentation. These end-to-end intervals include network and backend work. The data cannot attribute the difference entirely to the client or the provider.
- All 50 starts had independently observed inactive-to-running transitions, distinct controller and first Ray IDs, acknowledged backend launches and HTTP 200 health on the first browser check. No marked starting responses, readiness retries or unexplained cooldowns. Median navigation-to-ready was **2.141 s** (target 2.0), P95 3.376 s, max 5.129 s. Controller median was 1.704 s. Navigation-to-frame median was 6.166 s. Click-to-frame met both recommended cold latency targets. No failed cold attempts were discarded.
- Zero unhandled page errors and zero unexplained provider cooldowns across the 489 browser samples. No observed invalid progressive response passed validation. The 31 correlated progressive responses in the 212 staging comparisons and 50 cold trials showed no HTML events.
- For first-fragment measurement, match HLS loader identity and full body size to positive network transfers in Resource Timing. Count the larger of worker and page counts to prevent counting one transfer twice. All 212 staging, 212 production and 50 cold samples had a measurable HLS first fragment with one transfer. Eight of 15 sustained/diagnostic samples exposed an HLS first fragment. The other seven had progressive media, no usable fragment trace or no player. No universal duplicate-free claim is possible.
- **Two confirmed duplicate full downloads** occurred on backup startup with request routing and service workers blocked. Verification and playback each transferred 1,620,028 bytes on host-recovery and 1,306,381 bytes on host-slow2, with different gateway IDs. In host-cached, a 65,536-byte partial probe and one 2,228,404-byte full transfer were distinct. These controls differ and the duplicates remain release failures.

### Sustained, recovery and failed attempts

Nine of 15 long or fault-directed runs completed 120 seconds and both seeks. The three regular titles, mobile-sized Chrome, isolated AnimeAV1, AnimeNeon FX E9, TioAnime Tetsuryou E7, AnimeYT Tetsuryou E7 and forced primary failure to AnimeYT FX E9 passed. Isolated AnimeNeon took 8.462 seconds to start. The controlled primary-failure run took 8.715 seconds. All six incomplete attempts are retained below. A replacement frame does not erase an interrupted observation.

| Trial | Outcome |
| --- | --- |
| host-slow | Upstream HTML during observation, no replacement measurement, no seeks. |
| host-yt | Isolated AnimeYT FX E9 advanced 120 seconds and decoded forward. Player context disappeared on backward seek. No correlated HTML evidence for this failure. |
| host-jk | Opt-in JKAnime FX E9 returned provider 503, no frame, Retry visible. Disabled by default. |
| host-recovery | Injected rejected continuation after startup. AnimeNeon at 21.704 s switched to AnimeAV1 at 21.667 s, advanced five seconds. Original observation interrupted. |
| host-slow2 | Natural upstream HTML, recovery measured above. Original observation interrupted. |
| host-cached | Natural upstream HTML with HTTP caching and service worker enabled, recovery measured above. Original observation interrupted. |

### Local verification

- Final candidate check, full test, release, Cloudflare gateway/container/production configuration tests, build, build verification and lint passed. The Windows test command reported 834 passing and 17 skipped Node tests, zero failures. Linux and Docker ran separately in CI. An initial mirror check caught stale Android server assets, corrected before the candidate commit.
- Chrome's 22 standard neutral scenarios passed, including cancellation, readiness and valid HTTP 200. The initial extended harness incorrectly interpreted the case name full-200 as a fault at 200 seconds. The corrected parser only interprets mp4 fault cases. The original assertion was retained.
- With RECOVERY_EXTENDED=1, the local browser recovered at startup and after 30, 60 and 90 s. The final run presented backup frames at 30.267, 61.200 and 90.267 s, then decoded both requested seeks in each case. Mobile-sized Chrome using Android assets recovered at 61.133 s after a 60.037 s fault without saved position storage. This is not a native Android device test.
- The initial relay fixture reproduced an erroneous successful 200. The corrected tests reject 48-byte HTML at startup and continuation, mislabelled markup, bad ranges, offsets, size mismatch and invalid headers. They verify no gateway cache read/write and a valid bounded second attempt. None of the failure cases was used to relax a gate.

### Next qualification

Keep staging pinned and production on v1049. Investigate the isolated AnimeYT backward-seek replacement and the cache-disabled verification-to-player transfer. Establish stable fallback under sustained upstream faults across each supported provider and measure the warm tail again. Require a fresh full matrix on any runtime change. No production rollout or release exception is authorized.
