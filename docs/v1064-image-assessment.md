# v1064 image-loading candidate: assessment

Status: **deployed to production on December 21 with the owner's approval.** Details are under "Production rollout" at the end.

- Candidate: branch `codex/v1036-playback-validation` at `82748b06` (the tested tree; later commits only add this document and benchmark-script tooling). That is code commit `90cf3c98`, merged with main's data-only catalog commits up to `1bed31bf`.
- Staging: `2d04cb64`, which has a tree identical to `82748b06`. Deploy run 50722666420 succeeded, and CI and the container verification passed.
- Scope: background and thumbnail loading only. There are no changes to the player, `/api/source`, provider protections, safety exclusions, the Cloudflare gateway or the server image proxy.

## Changes (each one backed by a measurement)

| # | Change | Evidence that motivated it |
|---|---|---|
| 1 | Schedule posters pre-rendered on the home page stay `lazy` and `fetchpriority=auto` unless the schedule route is on screen. | 13 hidden w500 posters rendered at 0×0 (about 1 MB) loaded eagerly at 1.4 s, the first 6 at high priority, competing with the hero. |
| 2 | Carousel strip thumbnails use TMDB w185 when 7.2rem × DPR fits in 185 px (1× desktop). Otherwise they keep w342. The preload and the `<img>` share one URL. | Desktop strip slots are 113 px but were loading w342 (about 45 KB each). TV (2×) and mobile (3×) slots really need w342, so those are unchanged. |
| 3 | Hero WebP quality 92 → 85. | SSIM against the TMDB original at 1920 px: 0.979 → 0.976 and 0.982 → 0.976, with 30–38% fewer bytes. |
| 4 | The next slide's backdrop preload waits for the visible hero to finish loading, for at most 4 s. | The next-slide backdrop (286–498 KB) started at the same moment as the visible hero and shared its connection. |
| 5 | `/api/animeav1/latest`, which is gateway-cached and decides the hero line-up, skips the `/api/health` pre-check (`optimisticRead`). | The feed waited on health (~185 ms) and started at about 640 ms. A marked startup 503 still goes through the existing wait-and-retry path. |

Investigated and rejected:
- **Gateway cache key normalization.** All `Accept-Encoding` variants already HIT the same Cloudflare entry.
- **Removing the 1.5 s provisional carousel hold.** In every sample the latest feed arrived first, so the hold never blocked. Change 5 makes that even more certain. The hold still protects against showing the wrong artwork when the feed is slow, so it stays.

## Method

- Tool: `scripts/benchmark-images.mjs` (Playwright with Chrome and CDP). Each sample runs in a new browser process.
- Profiles:
  - desktop 1920×1080 at 1×;
  - mobile 393×852 at 3× with an Android UA;
  - TV 960×540 at 2× with an Android TV WebView UA.
- Modes:
  - *first-visit / repeat*: service worker allowed;
  - *cache-off*: service worker blocked plus `Network.setCacheDisabled`.
- Each sample measures the home page, a scroll check for blank thumbnails, a detail page, and Back.
- **Identical conditions.** Production v1063 and staging v1064 were interleaved per sample (`IMG_ORIGINS`), 5 runs per profile and mode, so 60 samples. Both hosts served the same `homepage-bootstrap.json` (generated 2026-12-20 18:46 UTC), and all 30 pairs opened the same detail page.
- An earlier paired run was **discarded**. At that point staging was built without main's latest catalog commits, so its home grid held different shows. That run made mobile look 10% heavier, which was a data artifact and not the code.
- Bytes are network `encodedDataLength`.

**Caveat: first-visit bytes are not comparable.** With the service worker active, images are fetched by the worker, and the page-level CDP session doesn't count those bytes. The *first-visit imageKB* column therefore swings between about 5 KB and 323 KB from sample to sample. **Byte claims below use cache-off mode only, which is the true full transfer.** Hero timing is valid in both modes.

## Results (medians of 5 paired samples)

### Hero (visible background) fully loaded

| Profile | v1063 first visit | v1064 first visit | Δ | v1063 cache-off | v1064 cache-off | Δ |
|---|---|---|---|---|---|---|
| Desktop | 2365 ms | 1240 ms | **−48%** | 2408 ms | 1530 ms | **−36%** |
| Mobile | 1781 ms | 1256 ms | **−29%** | 1780 ms | 1384 ms | **−22%** |
| TV | 2508 ms | 1635 ms | **−35%** | 2757 ms | 1844 ms | **−33%** |

### Image bytes transferred (cache-off)

| Profile | Home v1063 | Home v1064 | Δ | First 3 s Δ | Detail Δ | Back to home Δ |
|---|---|---|---|---|---|---|
| Desktop | 2956 KB | 2373 KB | **−20%** | −19% | −24% (1115 → 852 KB) | −30% |
| Mobile | 2599 KB | 2120 KB | **−18%** | −14% | −15% (808 → 687 KB) | −30% |
| TV | 2847 KB | 2132 KB | **−25%** | −45% | −24% (1115 → 852 KB) | −69% |

- Image requests on the home page with the cache off: desktop +2%, mobile −9%, TV −18%.
- Repeat visits served 0 network image bytes on both versions. The hero rendered from cache in single-digit milliseconds on both; the 7 → 19 ms change on mobile is timer noise at that scale.

### Against the 30% target

- **Hero load time: met** on desktop (−36% to −48%) and TV (−33% to −35%). Mobile reached −29% on first visit and −22% with the cache off, just short of the target.
- **Transferred bytes: met** for Back navigation (−30% to −69%) and TV's first 3 s (−45%). **Not met** for the full home page (−18% to −25%) or the detail page (−15% to −24%).
- What remains in the home page budget is mostly the 24 Latest-grid posters at TMDB w500. They are already sized correctly by `srcset` (139 css px × 3 DPR on mobile), and TMDB has no size between w342 and w500. Cutting further would mean either serving cards through the transcoding proxy (more container work and wakeups, which the brief rules out) or lowering visible card quality. Neither is justified, so I stopped here rather than start another optimization cycle.

### Visual-correctness guards (all 60 paired samples)

- Same-title hero swaps (flicker): **0**.
- Blank thumbnails 350 ms after a scroll, and after the page settles: **0** on both versions.
- Page errors: **0**. Benchmark failures: **0**.
- Posters fetched and then discarded: **0** under matched data (checked separately on mobile).

## Regression tests

- Every local gate passes on the merged tree:
  - `check`, `test`, `test:loading` (197/197), `test:metadata`, `test:catalog`, `test:pipeline`, `test:build`, `test:cloudflare`, `test:cloudflare:containers`, `test:cloudflare:production`, `check:globals`, `check-asset-versions` (v1064 everywhere, including the Android mirror);
  - ESLint 8 is clean.
- Test changes:
  - two harness stubs added (`state`, `carouselIndicatorDeliveredUrl`);
  - two source-shape patterns updated to the new expressions;
  - three behavioural tests added: strip sizing at 1×/2×/3×, hidden schedule laziness, and the next-slide wait.
  - No other assertion was changed.
- MSE player browser suite: 34/34 on `dist/` and 34/34 on the Android assets.
- Local UI check at desktop, mobile and TV:
  - correct strip sizes (w185 at 1×, w342 at 2× and 3×);
  - hero at q=85;
  - schedule posters load once the schedule route opens (12/12 and 4/4 visible loaded);
  - no console errors.
- Hosted playback smoke on staging v1064: AnimeAV1 ×4 (including mobile and cache-off), AnimeYT ×2, all PASS with both seeks.
- **AnimeNeon fails intermittently on both versions.** The upstream returns 502 through `/api/source`. Interleaved, production v1063 passed 1/3 and staging v1064 passed 2/3, so the failure follows the provider and not the version. v1064 does not touch that path.

## Not verified

- Physical Android TV hardware and the real WebView. TV was covered by viewport and UA emulation.
- Slow mobile networks. The tests ran on this machine's connection, with no throttling.

## Rollout (needs owner authorization)

1. Fast-forward `main` to `82748b06`, merging any newer `origin/main` first, with a normal push. "Deploy Cloudflare production" then runs.
2. Verify production serves `?v=1064` and `CACHE_NAME zenkaitv-v1064`, and rerun one paired image sample.

Rollback: revert the v1064 commit on main with a normal push; the site returns to v1063.

## Production rollout (December 21)

- The owner approved ("Deploy v1064"). `main` was fast-forwarded `1bed31bf..e27e5fb1` with a normal push.
- The "Deploy Cloudflare production" run 50728442777 succeeded, and CI passed. Worker version: `86f221da-08cf-4d0f-841a-1bf4f6b0c06e`.
- Production serves 25× `?v=1064` and `CACHE_NAME zenkaitv-v1064`. The `client.js` sha256 prefix `6a60b104535ab22b` matches the local build.
- Right after the rollout, `/api/health` returned 503 with `x-zenkai-backend-state: starting` while the container restarted. It reached 200 within about 6 s.
- Post-deploy smoke (one sample per profile and mode):
  - no failures and no page errors;
  - cache-off home image bytes: desktop 2721 KB, mobile 2147 KB, TV 2191 KB.
  - The desktop first-visit hero took 5.5 s. That was the first sample, taken during the container restart. Mobile and TV first-visit heroes took 1.1 s and 1.4 s.
- Playback on production: AnimeAV1 desktop, AnimeAV1 mobile and AnimeYT all PASS with both seeks.
- Rollback: `git revert 90cf3c98` on main, then a normal push. That restores the v1063 code.
