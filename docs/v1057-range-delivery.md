# v1057 media delivery qualification | December 13–14, 2026

**NO-GO.** The candidate recovered a controlled single-connection slowdown. Hosted backward seeks still lost the player, the raw recovery-frame gate failed, and the required repeated passes around 185 s were not achieved. Keep production on v1049.

## Scope and controls

- Baseline runtime `7b245da861ec59ad6aa3f8c595ea5ed3f4478cdb`, staging container 16. The subsequent v1056 report commit changed only diagnostics, tests and documents. [Historical trials](v1056-targeted.jsonl).
- Candidate `abdfb78d7188ef45c9fd73e3205c35f4aca63268`. Production v1049 was left untouched. No production probes. One existing isolated staging instance, five-minute idle policy, existing readiness and cooldown controls, no new storage, recurring services, artificial warming or scheduled requests. JKAnime remains disabled by default. Staging traffic and a bounded extra upstream request on qualifying failures can consume existing metered resources.
- No independent FX E9 reference copy was available. Measurements use the approved staging sample tables and bounded range reads. Independent integrity and complete playback controls use generated test patterns. No claim of whole-file or independent source verification for the episode.

## Mapping the failure to samples

The public range returned 154128959 bytes as the representation size. A bounded 1074308-byte metadata read covered the 32-byte ftyp and 1074276-byte moov. The table analysis accounted for media timescales, edit offsets, decoding and composition timestamps, sample sizes, chunk mapping, chunk offsets and video sync samples. It enumerated 34166 video samples at 24000 ticks/s, 1139 sync samples and 66801 audio samples at 48000 ticks/s. Sample indices in the evidence are zero-based.

| Stall time | Start of outstanding request | Nearest video PTS | Video byte start | Nearest audio byte start |
| --- | ---: | ---: | ---: | ---: |
| 184.648 s | 27426816 | 184.642792 | 27943339 | 27942905 |
| 184.910 s | 27394048 | 184.893042 | 28043047 | 28054262 |

The preceding sync point was 183.93375 s at 27728442. The next was 185.185 s at 28146841. That interval consumes 418399 interleaved bytes in 1.25125 s, about 334 kB/s. At 34–42 kB/s that many bytes alone take roughly 10–12 s. This explains why a modest cushion can disappear. It does not prove which frames the decoder already had. At the first v1056 stall, the most recent byte count put the transfer around 27973636, just beyond the frame being displayed. A large estimated TimeRange is weak evidence of ready future video samples. The original capture showed HAVE_CURRENT_DATA, NETWORK_LOADING and no increasing PTS.

## Direct and relayed observations

With the v1056 Worker, both 1 MiB samples at offsets 27394048 and 27426816 had the requested 206 range, correct length and matching direct/relayed SHA-256 within each pair. At offset 27426816 the 4 MiB pair also matched. Direct response headers arrived in 218 ms, complete in 658 ms. Via staging the times were 1270 and 2071 ms, including 1254 ms until gateway headers. These are single sequential measurements. The header timing contains the backend and origin waits. Neither run reproduced a sustained slowdown in isolation.

The new unforced baseline replay started in 5297 ms, recorded Chrome pipeline code 9 on the direct reader and resumed 0.019 s from the backward seek target. A range at 18317312 delivered only 456708 bytes over 15055 ms before cancellation. A reconnect then delivered the full 4194304 bytes at 27131904 in 11680 ms. The original and follow-up seek pairs passed and playback reached 240.157 s. The recurrent symptom can move across offsets, so there is no evidence of a universally corrupt sample at 185 s. Encoding integrity outside the sampled data remains unknown.

## Bounded recovery

The previous relay validated headers and prefix and counted bytes at EOF. Its initial validation deadline ended before streaming. A slow open body could keep the player waiting while valid headers hid incomplete delivery. A 4 MiB response at 34–42 kB/s takes about 100–123 seconds. An early hypothesis that a 60 s gateway timer ended such bodies was disproved by the replay and code inspection. The gateway clears the timer in finally when fetch returns headers. It forwards on pull and propagates cancellation. The new 60 s projection is a local low-throughput policy, independent of the gateway header timer.

Only eligible open-ended Archive HTTPS MP4 requests with a validated noninitial 206, strong ETag and bounded size can resume. Time spent awaiting upstream reads is measured separately from downstream demand. After at least 3 s below 96 KiB/s with at least 128 KiB left, a 4 s pending read, or a qualifying early EOF or socket failure, cancel the old reader and request only the missing suffix once. Reuse the host retry allowance. Require If-Match, identical strong ETag, exact Content-Range including the total, accepted media type, prefix, encoding and final byte count. No overlapping downloads are requested by the relay. No partial body is cached. If the replacement is also below 64 KiB/s and projected to miss the delivery budget, fail closed into existing player recovery. The original eligibility checks, seek and provider budgets, visible frame checks and raw PTS assertions remain intact.

## Controlled delivery measurements

[Request-level measurements](v1057-transfers.jsonl) include metadata, bounded range reads, local stream tests, local socket tests and full-duration fixture reads. The control video was generated by FFmpeg. All three transport paths read the same file within each comparison, with no calls to an external media host. Each trial in the table covers bytes 27426816–31621119, exactly 4194304 bytes. The ideal duration at the nominal rate is shorter than the recorded stream test because Windows sleep intervals add overhead. The second experiment uses a paced socket to compensate for that drift.

| Nominal source kB/s | Direct s | Baseline relay s | Candidate relay s | Baseline gateway s | Candidate gateway s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Unrestricted streams | 0.016 | 0.016 | 0.013 | 0.017 | 0.015 |
| 34 | 133.947 | 134.009 | 3.161 | 134.184 | 3.148 |
| 42 | 108.645 | 108.683 | 3.166 | 108.584 | 3.162 |

All 15 stream trials had exact ranges and SHA-256 matches with the generated source. The first transport uses the shipped range validator and gateway functions in-process. Baseline skips the new wrapper. At nominal 34 kB/s the initial read supplied 98600 bytes. At 42 it supplied 121800 bytes. Only the remainder was requested again, starting at 27525416 or 27548616 respectively. The replacement connection was deliberately healthy. The improvements show recovery from an isolated slow read. They cannot be extrapolated to a slow last-mile link or a provider slow on every connection. The 16 focused tests also covered 35 and 45 kB/s, a sudden drop, a silent open reader, truncated bodies, delayed delivery, cancellation, backpressure and failed or changed continuations. The slow replacement test requires failure instead of a second retry.

## Browser evidence

Generated full episodes lasted 1820 s at normal speed, using the progressive player profile labelled AnimeNeon and an Archive fixture behind the local source route. This label does not imply that a live AnimeNeon stream was watched. No rendered frames were saved. Three local processes ran concurrently. The full-duration controls ran before the frontend version bump, using v1056 static assets with the original and candidate relay logic. They establish local control behavior only. Both successful runs used the same player through ended, passed all 30 decoded seeks per run and recorded zero page errors.

| Mode | Result | Presented callbacks | Largest gap ms | Elapsed s |
| --- | --- | ---: | ---: | ---: |
| Normal | Passed | 27309 | 1301.4 | 1820.891 |
| Drop at byte 27426816, original relay | Lost frame context | unknown | unknown | incomplete |
| Drop at byte 27426816, corrected relay | Passed | 27312 | 1057.1 | 1820.909 |

The original read starting at 26214400 ended after 3728016 of 4194304 bytes in 71937 ms. The browser detached its player. This reproduces the failure class, without proving the same failure timestamp or cause in FX. The candidate supplied 1425216 bytes on the first read, switched at 27639616 after 6108 ms and completed the remaining 2769088 bytes in 1543 ms. The initial fast burst overlapped the first monitoring window. The second window detected sustained slow progress.

The mobile Android-asset two-failure case preserved the first position at 30.733 s after 1799 ms. The second handoff submitted PTS zero at opacity zero while seeking, then showed the correct 196.000 s frame after 1839 ms. The raw gate failed. The extended run passed startup, 30 and 60 s cases. After the 90 s fault a hidden zero frame appeared at 1816 ms. The first nontransparent sample at 1846 ms was 90.933 s versus 90.867 s. Preserve that failure. This batch stopped before its chain case. The separate mobile chain above also failed. Opacity is a visibility proxy. Follow-up playback and settings checks do not override first-frame errors.

## Staging identity and attempts

[Linux CI](https://github.com/JSolanoDev/AnimeTV/actions/runs/49217418669), [Docker integration](https://github.com/JSolanoDev/AnimeTV/actions/runs/49217418622) and [isolated deployment](https://github.com/JSolanoDev/AnimeTV/actions/runs/49217816621) passed. The deployment used staging commit `2d493ebc814b6b56925628b901c16b4e5b5fae6d`, matching tree `920df94296a1fa902661c61a10d0c3c10504f700`. Staging Worker `75bc00c6-4128-4fa9-aecc-7e69445fd3d8` served 100%. Staging container version 17 was observed running on `sha256:f305cccd4ca4eebb27346bb3c5101394660116629bfdf3adcb816097277b6c9e`. A later check found the same image inactive. Six HTTP 200 assets matched the local dist hashes, with HTML line endings normalized.

```text
index.html 230b01453d3c9ab154d702399923dbd9f31c202208a5eae84f62ce8893441a35
client.js 58bfa91c1ea41a35b96073ee7750a86ec860c1e938e8e110a503b9f4d70b6724
js/utils.js 66e539923dad7f372608f80a75065d574012a3d6865e84e81dc2d07bdac5e1dd
service-worker.js 8b8256c1d9ef9b53eee2357af121fb8c2356281ba5e9bd396b7dcdfbc1f73621
player/player.html 0142850cb8cefce12e392a022d82ae42dda172d59aeaf0004b9ee02242891e0c
player/player.js 265eb5b18ffde80e2b956658e39c872c9102d04efff21eeaf9e09957f9ab2099
```

- Local validation initially caught an unsynchronized Android server file. After mirroring it and bumping asset references, 931 Node test entries passed across the local commands. Both static outputs verified 57 files, lint passed and standard web and mobile-sized Android-asset tests exited successfully. Existing artwork fallback warnings remain. Native Android decoding was not exercised in this round.
- The first loopback experiment wrote its generated fixture to the wrong working directory and stopped before any trials (ENOENT). Its corrected invocation uses the temporary output path. All results below are from the corrected run.
- The report commit adds diagnostics, evidence and an explanatory source comment about the gateway timer. The deployed executable logic remains the candidate above.

[Sanitized browser records](v1057-browser.jsonl) use the [v1056 array schema](v1056-sustained-stability.md). Each media transfer includes request start, byte progress, completion or cancellation and, when captured, the direct or relay route, status, range, strong tag presence, connection reuse flag and gateway header time. Connection reuse describes the browser-facing hop. Canceled requests during seeks are retained. Test case names and timings follow.

| First hosted batch | Start ms | Result |
| --- | ---: | --- |
| FX1 | 4410 | First 120 s and both seeks passed. Did not exercise the 185 s region. |
| FX2 forced | 1866 | Both seeks landed, but the relay ownership check failed before sustained observation. A 4 s metadata timeout returned to direct. |
| FX3 | 1853 | Initial backward seek lost the player. A replacement advanced through 240.073 s after a 17.538 s interruption, with 0.003 s sampled recovery error and both follow-up seeks. |
| Primary failure | 7267 | AnimeYT passed 120 s and both seeks. |
| Neon isolated | 4275 | Two upstream HTML 200 responses rejected as 502. Failure at 59.601 s. No replacement progression under isolation. |
| Mobile viewport | 2257 | AnimeAV1 passed observation and both seeks. |

FX2 exposed an instrumentation omission. The message listener forwarded relay-direct and relay-reconnect events, but the event recorder excluded them. The forced assertion could expect the wrong state after a legitimate return. Retain this failed attempt. The corrected recorder includes both events, captures an explicit error reason and records non-seeking presentation callbacks between 180 and 190 s as [epoch ms, media PTS, video owner, load generation]. Existing ownership, retry and timing assertions are unchanged.

### Loopback socket control

The independent socket test ran the actual Node HTTP handler for v1056 and v1057 and the Worker gateway function locally, with the provider fetch bound to a generated MP4 on loopback. The synthetic limit applied to the first connection only. At 38000 bytes/s the original direct read took 110.386 s, the original relay took 110.394 s, and the original gateway path took 110.391 s. The first headers arrived in 113, 107 and 109 ms respectively. All three were complete. This reproduces **upstream-limited** delivery without measurable extra body delay from relay or gateway. It does not prove that the remote provider or any specific network hop caused the historical failures.

On v1057 the same relay completed in 3.237 s and the local gateway in 3.233 s. In each case exactly 121600 bytes were sent on the canceled connection, then the remaining 4072704 from byte 27548416 on a new connection. The provider received If-Match. All ten socket trials across normal and throttled modes returned the correct range and exact SHA-256. Backpressure counts in the local socket log count writes returning false, not elapsed waiting time. Fixture socket reuse compares sockets within a trial only. Cloudflare's hosted container has no independent public test ingress. No new route, tracing service or log collection was introduced. The local HTTP experiment isolates handler behavior but cannot establish hosted per-hop body timings.

### Hosted region retests

| Trial | First frame ms | Observation | Result |
| --- | ---: | --- | --- |
| Force A | 10879 | 120.047 s | Forward decoded, backward lost ownership. Two handoff gaps of 7209 and 3776 ms. No region callbacks. |
| Direct | 3649 | 195.034 s | Same owner through 185 s, forward decoded, backward lost ownership. |
| Force B | 15600 | 120.019 s | Startup had already selected relay, so the intended direct failure could not be injected. No seek pair or region coverage. |

Force A received 30732 bytes from the first relay before the return to direct at 4000 ms. A media error with code 2 followed. On a replacement, a strong-tag 206 from byte 14286848 promised 4194304 bytes. Chrome reported loadingFinished after 290824 bytes in 7813 ms. The next request began exactly at 14577672 and received a 502 in 162 ms, including 102 ms to gateway headers. A short-lived failure cache could explain the quick rejection. There is no correlated server trace proving that interpretation or which hop ended the previous body.

Direct produced 240 non-seeking presentation callbacks from PTS 180.013167 to 189.981458 s. The maximum interval was 46 ms with no wait in the observation. At the backward seek from 195.017 s the direct range at 30048256 delivered 14337 bytes. The relay delivered 735244 bytes in 4003 ms before the return to direct, followed by code 4 and replacement. There was no successful sustained recovery. In Force B, a complete 4 MiB relay range at 5242880 took 53.031 s, including 1197 ms to headers. This demonstrates long body delivery even with valid headers. The browser cannot distinguish upstream throttling, relay waits, gateway backpressure or downstream pauses from that interval alone.

The player reserves half of its 8 s recovery budget for returning to direct if metadata has not loaded. It makes this decision at 4 s without a byte-progress measurement. The initial 1048576-byte relay range ends 25732 bytes short of the end of this file's moov box. A second request is needed for complete metadata. This creates time pressure even on a moving read. It does not explain all stalls, and the initial range is outside the candidate's suffix recovery guard.

## Release decision and next investigation

- Three of nine hosted v1057 attempts completed their requested checks. Six recorded failures, including the unexercised forced fault and the earlier ownership measurement issue. All nine had zero unhandled page errors and no cooling providers at capture. The final snapshots cannot rule out transient cooldowns. No repeatable success through the target region with both original seeks was demonstrated.
- The mobile HLS trial showed one measured first-fragment transfer. Seven of eight progressive trials recorded multiple offset-zero requests, including canceled reads and reloads around ownership changes. These counts do not establish the number of unnecessary complete duplicates. The controlled socket cases showed no repeated prefix. The hosted zero-duplicate gate remains unverified.
- Both generated full-duration candidate runs passed. The isolated upstream HTML failure, hidden zero-PTS samples at 90 s and on consecutive failures, and lost hosted players block release. No thresholds were changed. No qualification credit was given for replacement playback after a failed original seek.
- The 210 normal-cache starts, 210 cache-disabled starts, 50 independently cold starts and 940 decoded matrix seeks were **not started**. No latency qualification is claimed. Warm median must remain at or below 1.200 s, both warm P95s at or below 2.000 s, cold median at or below 4.000 s and cold P95 at or below 6.000 s. All reliability, recovery, transfer, security and infrastructure gates remain in force.

The next bounded experiment should correlate read waits, bytes forwarded, cancellation and continuation decisions in staging with the player owner and metadata timer. Compare small and large moov controls under identical throttling, including a slow second connection. Check whether metadata can finish within the existing deadline without returning to an already failed direct reader. Trace the first submitted frame separately from the first visible frame on each replacement and retain the raw-frame gate. Require repeated decoded progression through the target region, both seeks on the original player and sustained recovery before running the matrices.
