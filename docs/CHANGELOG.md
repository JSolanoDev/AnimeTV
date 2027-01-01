# Changelog

Every release has a number, shown in the asset URLs (`?v=1190`). This file lists what viewers and contributors will notice.

## Unreleased

- Added ZenkaiTV Deploy, a Windows app that checks, publishes and confirms a release.
- Rewrote the README and the deployment guide for the current Cloudflare setup.

## v1184 to v1190 (January 2027)

- New look across the app: top navigation on wide screens, one violet accent and one poster size per window.
- New episodes appear in Latest Episodes while the page is open.
- Added the release calendar, with upcoming titles by year and month.
- Added official trailers on the home page, title pages and cards, with a setting to turn them off.
- Continue Watching shows one card per anime, the time left and the next episode. Removing a card can be undone.
- Reorganized Settings into six sections, in English and Spanish.
- Added player shortcuts, a next-episode card and Spanish player controls.
- Fixed standalone WebVTT captions on HLS releases.

## Earlier 3.x releases

- Added responsive web, phone, tablet, Android mobile, and Android TV layouts.
- Added a recent-release carousel with stable high-resolution artwork and blur-until-ready loading.
- Added typo-tolerant search, alternate-title matching, and franchise-aware result ordering.
- Added complete English and Spanish descriptions with expandable detail-page text.
- Added season and episode metadata recovery, thumbnails, long-series filters, and latest-episode routing without autoplay.
- Added AnimeAV1-first playback with preserved provider fallbacks, faster loading feedback, and source reliability checks.
- Added Google Cast source selection, duplicate-device protection, and stop-casting controls.
- Added animated favorites, resilient local persistence, continue watching, history, and resume positions.
- Added stable weekly scheduling with corrected broadcast days and local 12-hour time formatting.
- Added an isolated adult catalog with stable portrait artwork, releases, favorites, and a persistent randomizer.
- Added Vercel CDN caching, stale responses, request coalescing, bounded upstream timeouts, and compact catalog delivery.
- Added separate Android mobile/tablet and Android TV APK build variants.
- Expanded regression coverage for catalog integrity, search, loading, schedule, favorites, seasons, playback, artwork, Cast, and adult-mode behavior.

## 2.0.0

- Added multi-source AnimeTV catalog flow.
- Added AniPub full catalog loading with cached daily refresh.
- Added Anime1v and JIMOV/TioAnime source integrations.
- Added embedded iframe playback and direct-video source switching.
- Added Android TV wrapper and APK build workflow.
- Added Spanish subtitle preference and English-to-Spanish subtitle translation mode for readable direct subtitle tracks.
