# ZenkaiTV v1063 release assessment (December 19, 2026)

**Status: released to production on December 20, 2026 (main `27aded62`, deploy run 50580231747).** See "Production release" below. Recommendation before the release: GO, pending deployment authorization. On December 20 the owner accepted the cache-disabled P95 latency miss (2.146 s against ≤2.000 s) as minor. Production stays on v1049 until the owner explicitly authorizes deployment.

_Matrix-stage recommendation, before that acceptance: conditional GO._ Production stays on v1049 until you authorize deployment.** The owner chose option 1 (forced-seek recovery accepted as best-effort; run the matrix). The 470-start matrix then passed 470/470 starts and 940/940 seeks, with 0 page errors, 0 cooldowns and 0 duplicate transfers. One gate missed by a small latency margin: cache-disabled P95 2.146 s against ≤2.000 s. GO depends on accepting that miss as minor. Every earlier failure stays on record below.

_Original December 19 recommendation, kept for the record: NO-GO for now. The scheduled hosted retest failed (2 of 5 forced-seek runs passed), so the matrix was not started at that point._

## Identity

| Item | Value |
| --- | --- |
| Candidate | `b1f3fc2d` on `codex/v1036-playback-validation`, asset version 1063 |
| CI / container check | Runs 50477688228 and 50477688245 passed |
| Staging | Promotion `983c2e79` (identical tree), Worker `e61b32e8-bc10-4e11-991e-e4dfdfec90f1`, 25× `?v=1063`, eight assets hash-equal to the local build |
| Production (untouched) | v1049 on both hosts, client `0450a7ae…`. Last deploy: Worker `216c4805-71de-4653-983c-aa3075d983b2`, image `sha256:fe53dcaf…` (catalog publish, main `2383bf93`) |

## What v1063 changes relative to v1062

One runtime defect found by the cooldown suite was fixed: a seek made while the relay reconnect waited out the 15 s cooldown was lost. Now:

- the pending reconnect owns `retargetRecovery`;
- `currentPlaybackTime()` reports its target.

The cooldown, the 20 s budget, the 4 probes and the 30 s limit are unchanged.

## Local qualification: 47/47 passed

- Units, npm test, check (including the security audit), lint, build verify and the Android mirror.
- Layout, backward recovery ×10, resume bench, the MSE session suite, and the MSE player suite on web and Android (34/34 each, including all cooldown cases).
- Standard and extended recovery on web and Android, resumes and resumes-audio.
- mp4-chain: 10 consecutive on web, 5 on Android.
- 30-minute runs: four profiles together, AnimeNeon normal and drop, and AnimeAV1, TioAnime and AnimeYT alone. Max frame gap 0.18–0.73 s, 0 errors, every seek decoded at its target.

**Disclosed test-procedure change (owner-approved).** The four-profile 30-minute run in one headless Chrome failed three times: v1062 twice, v1061 once (`.cache/v1062-hls/`). In each case both HLS decoders froze together, with all segments delivered and the MP4 players in the same Chrome unaffected. Single-profile runs, and pairs in separate browsers, pass on both builds. The isolated HLS runs are counted as qualification evidence. The four-profile failures stay on record. The four-profile run passed on v1063.

## Hosted targeted scenarios on staging (all runs kept, `.cache/v1063-hosted/`)

| Scenario | Result |
| --- | --- |
| AnimeYT unforced (×2), region-direct, region-forced (0.036 s), AnimeNeon (×3) | 7/7 pass |
| **AnimeYT forced seek fault** | **5/13 pass**: 3/8 in the first two passes, then 2/5 in the scheduled retest |

The 8 forced-run failures break down as follows:

- **Deadline (5 runs: 1, 2, 3, 6, 11).** After the synthesized decode error, the player switches to the relay. The relay's first response then arrived in 3.6–7.1 s or not at all, so the switch missed the fixed 8 s direct→relay deadline, and the page replaced the player.
- **Startup (3 runs: 4, 12, 13).** Failed before the fault was even armed. The initial `/api/source` requests got no answer or a 502 in 192 ms from the relay.

The pattern is consistent:

| | Relay first response | Resume after the fault |
| --- | --- | --- |
| Every pass (runs 5, 7, 8, 9, 10) | 1.3–2.3 s | 3.8–7.3 s, positioned within 0.016–0.026 s |
| Every deadline failure (runs 1, 2, 3, 6, 11) | ≥3.6 s, or none | — |
| v1061 on Dec 18 (3/3 pass) | 1.3 s | 3.15 s |

For this source the code path is byte-identical between v1061 and v1063. The relay, server, ops and API code have no diff since v1061. Today's failures track relay/upstream response time, not a code change. They are still a real user-facing outcome when the upstream is slow.

## Release matrix on staging v1063 (December 19–20, 2026, `.cache/v1063-matrix/`)

Same bench (`scripts/benchmark-playback.mjs`), staging origin, episode rotation, pairing and order as the v1055 matrix (`v1055-pairs.cjs`). Statistics use the v1055 definitions (`assess.cjs` reuses `v1055-assess.cjs` stats and the `v1055-audit.cjs` duplicate and cooldown checks). Runtime was not modified.

| Run | Pass | Seeks | Median | P95 | Max | Page errors | Cooldowns (unexplained) | Duplicate HLS transfers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Normal warm | 210/210 | 420/420 | **1.009 s** ✅ (≤1.200) | **1.518 s** ✅ (≤2.000) | 2.424 s | 0 | 0 (0) | 0/210 |
| Cache-disabled warm | 210/210 | 420/420 | 1.177 s | **2.146 s ❌** (≤2.000) | 6.070 s | 0 | 0 (0) | 0/210 |
| Cold | 50/50 | 100/100 | **3.968 s** ✅ (≤4.000) | **5.624 s** ✅ (≤6.000) | 14.896 s | 0 | 0 (0) | 0/50 |
| **Total** | **470/470** | **940/940** | | | | **0** | **0** | **0** |

- All 420 warm rows were on a warm container (uptime ≥5 s, no "starting" response), so no supplementary rows were needed. AnimeAV1 (HLS) served all 470 starts.
- Comparison: v1055 was normal 0.998 / 1.539, disabled 1.461 / 2.380, cold 3.880 / 5.481. v1063 cache-disabled P95 is better than v1055's (2.146 vs 2.380) but still misses the gate by 0.146 s. Cold P95 rises from 5.481 to 5.624, and the cold tail is longer (one 14.9 s start; the next slowest are 6.5 s and 5.6 s).
- **Cold-proof procedure difference (disclosed).** The Cloudflare control-plane token that v1053–v1056 used for inactive/running snapshots is not available in this environment. A trial counted as cold only when the controller's first health response reported `runningBefore: false` and `launch: accepted`. The runner waited passively for 6 minutes between trials, so the existing 5-minute idle policy put the container to sleep, with no artificial warming. 52 attempts were made. 2 attempts (13 and 22) found the container already running; they are kept in `cold-proof.jsonl` and not counted. Both played normally.
- **Pre-matrix smoke failure (disclosed, not a matrix row).** One smoke run before the matrix (`smoke.jsonl`) hit a sleeping container. It got three `503 starting` health responses, then providers answered in 6–8 s, and the first frame timed out. That path is HLS, which the v1063 changes don't touch. It is kept as a recorded failure. Its cause was not investigated further, and the 50 cold matrix starts that followed all played.
- The matrix measures start-up, seeks and sustained advance. It does not inject the forced seek fault, so the forced-seek result (5/13) stands as measured and is not superseded.

## v1063 compared with v1049

| Area | v1049 (production) | v1063 |
| --- | --- | --- |
| Decoder error on a seek (forced fault) | No recovery path (`installDirectMediaRecovery`, direct→relay, MSE resume and relay reconnect are absent). The player is replaced, then page failover. The harness cannot arm the fault on v1049, so this is from code inspection, not a measured run. | Recovers in place when the relay answers within about 2.3 s. Otherwise it falls back to the same replacement as v1049. 5/13 today; 3/3 on v1061 yesterday. |
| Transient relay network error mid-playback | Rollback smoke on staging today: AnimeNeon MEDIA_ERR_NETWORK at 12 s, then playback-error and player replacement | Reconnects once at the position. A 15 s relay cooldown is waited out within 20 s. Covered locally on web and Android. Hosted AnimeNeon 3/3 pass. |
| Sustained 30-min playback with seeks | Not measured at 30 min | 47/47 local gates, including 30-min runs |
| Warm start latency | Median 1.261 s / P95 2.782 s (archived 210-start); 1.110 / 2.663 (70 paired) | Normal 1.009 / 1.518; cache-disabled 1.177 / 2.146; cold 3.968 / 5.624 (470/470 starts). Faster than v1049 on normal warm starts. v1049 was not re-measured today; its numbers are the archived baseline. |
| Compatibility | — | Android assets mirrored and passing the Android suites. Native fallback and `?mse=0` covered. MSE only for resumed same-origin MP4. No physical Android TV, Chromecast or iOS testing. |
| Security / media validation | — | `npm run check` security audit passes. Range/media validation units pass. No browser-exposed secrets added. |
| Infrastructure cost | 1 basic instance, 5-minute idle sleep | Unchanged: `max_instances = 1` enforced by both deploy policies, same idle policy, no scheduled warm-up, no new recurring cost. Cooldown probes are one-byte requests, at most 4 per failure. |

## Rollback

Rehearsed on isolated staging only:

1. `main`'s v1049 tree deployed in 83 s.
2. It served 25× `?v=1049` with production's client hash.
3. AnimeYT smoke passed. AnimeNeon smoke failed: the v1049 relay network error noted above.
4. v1063 was re-promoted.

Production rollback: revert the release merge on `main` (normal push). The production workflow redeploys v1049. Verify `?v=1049` and client `0450a7ae…` on both hosts. Take a fresh production snapshot at rollout, because catalog publishes redeploy production.

## Gate status

| Gate | Status |
| --- | --- |
| Local unit/integration/CI/lint/Docker/build/Android | Pass |
| 10 backward-seek and 10 chain passes | Pass |
| Normal and degraded 30-minute runs | Pass (HLS via the disclosed isolated procedure) |
| Hosted targeted scenarios | **Fail**: forced seek fault 5/13 |
| Hosted targeted scenarios after the policy decision | Forced seek accepted as best-effort by owner decision (option 1); the 5/13 result stays on record |
| Release matrix: 210/210 normal, 210/210 disabled, 50/50 cold, 940/940 seeks | **Pass** |
| Warm median ≤1.200; normal P95 ≤2.000; cold median ≤4.000 and P95 ≤6.000 | **Pass** |
| Cache-disabled P95 ≤2.000 | **Miss: 2.146 s**, accepted by the owner as a minor latency miss on December 20 |
| Recovery position error ≤0.500 | Pass in every successful recovery (≤0.036 s hosted). Failed recoveries fall back to player replacement, as v1049 does. |
| 0 page errors / 0 unexplained cooldowns / 0 duplicate transfers | **Pass** (matrix and hosted) |

## Production release (December 20, 2026)

Deployed on the owner's explicit authorization.

- **Before the release:** at 04:18 UTC both hosts served 25× `?v=1049`, client `0450a7ae…`. The last deploy before the release was run 50564595348 at main `3611e7b6`.
- **Release:** `origin/main` was merged into the branch as `27aded62`. Relative to the qualified `b1f3fc2d`, the merge added catalog data only: `scraper/`, `homepage-bootstrap.json` and their Android asset mirrors. `npm run check`, the asset-version check and `npm test` passed. main was fast-forwarded to `27aded62` with a normal push.
- **Deploy:** run 50580231747 succeeded (04:20–04:23 UTC). Worker version `f8a5d7a6-296a-42dc-8d35-a5d6dc6a2bbe`. main CI run 50580231803 also succeeded.
- **After the release:** both zenkaitv.com and www serve 25× `?v=1063`. Their client.js hash `c3fa68353b09d5d1` matches qualified staging. Health is ready on both hosts; one early 503 on www came while the new container was starting.
- **Production smokes (`.cache/v1063-deploy/`), all passed with 2/2 seeks, 0 errors and advancing playback:**
  - default (AnimeAV1): 10.2 s first start on the newly started container;
  - AnimeYT: 5.1 s;
  - AnimeNeon on www: 7.6 s;
  - two warm AnimeAV1 starts: 1.32 s and 1.72 s.
- **Rollback, if needed:** revert `27aded62`'s v1063 changes on main with a normal push, which redeploys v1049. Then verify 25× `?v=1049` and client `0450a7ae…` on both hosts.
- **Monitoring for the first days:**
  - player-replacement and `playback-error` rates;
  - relay 502 or cooldown responses;
  - forced-seek recovery misses, which are expected under slow relay;
  - cold starts above 6 s.

## Final recommendation (December 20, 2026)

**GO, pending deployment authorization.** The owner accepted the latency miss. The earlier conditional-GO reasoning is kept below.

**Conditional GO.** All reliability gates of the matrix passed: 470/470 starts, 940/940 seeks, 0 page errors, 0 cooldowns and 0 duplicate transfers. Compared with v1049, nothing measured shows a reliability regression. Forced-seek recovery is a best-effort addition that falls back to v1049's behaviour when it misses. The only gate miss is a 0.146 s latency miss on the cache-disabled P95, which is smaller than v1055's miss on the same gate. Release needs two things from you: acceptance of that latency miss, and separate authorization to deploy. Production remains on v1049.

Known limitations carried into a release:
- Forced-seek recovery succeeded in 5/13 hosted runs, depending on relay latency.
- One recorded cold-start first-frame timeout occurred outside the matrix (the smoke run).
- Cold P95 is near its limit (5.624 s), with one 14.9 s outlier.
- Cold proof was in-band rather than from control-plane snapshots.
- No testing on physical Android TV, Chromecast or iOS devices.

## Options considered on December 19 (option 1 chosen)

1. **Accept forced-seek recovery as best-effort and run the matrix.** It never ends worse than v1049, which has no recovery for this fault. The release then depends on the 470-start matrix passing. Today's relay latency also put 3 of 13 forced runs out at startup, so the matrix may show upstream-driven misses.
2. **Approve a scoped v1064.** Make the 8 s direct→relay deadline progress-aware: keep waiting while relay bytes arrive, within a hard cap such as the existing 20 s budget. Then requalify. This is a behaviour change, so it is not made without approval.
3. **Hold.** Keep v1049, and repeat the forced-seek scenario when relay latency is back near yesterday's (about 1.3 s) before deciding.

My preference is option 1, judged by your priorities. v1063 doesn't make playback less reliable than v1049 in any scenario measured. The forced-seek misses end in v1049's own behaviour, and transient relay errors are now recovered instead of replacing the player. Whether that is good enough is your call, and performance stays unverified until the matrix runs.
