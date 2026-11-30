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

## Remaining before release

- Push to run Linux CI (`ci.yml`) and Linux container integration (`cloudflare-container-check.yml`, `npm run cloudflare:containers:integration`).
- No paid keep-alive was enabled.
