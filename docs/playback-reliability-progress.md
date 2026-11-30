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

## In progress

Original production measurements are in .cache/v1049-rendered.jsonl. The v1050 browser overlay is running against the v1049 production backend with results in .cache/v1050-preview.jsonl. Both changed scripts are checked per sample. Run Linux CI and container integration, aggregate the overlay sample including failures, and compare percentiles before any release. A cold attempt saw two marked 503 responses and never reached a provider. No paid keep-alive was enabled.
