<p align="center">
  <a href="https://zenkaitv.com"><img alt="ZenkaiTV" src="docs/branding/zenkai-banner.png" width="640"></a>
</p>

<p align="center">
  Anime catalog and player for the web, phones, tablets and Android TV.<br>
  One codebase, no frontend framework, in English and Spanish.
</p>

<p align="center">
  <a href="https://github.com/JSolanoDev/AnimeTV/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/JSolanoDev/AnimeTV/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/JSolanoDev/AnimeTV/actions/workflows/cloudflare-production.yml"><img alt="Production deployment status" src="https://github.com/JSolanoDev/AnimeTV/actions/workflows/cloudflare-production.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2479f7"></a>
</p>

<p align="center">
  <a href="https://zenkaitv.com"><strong>Open ZenkaiTV</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="docs/CHANGELOG.md">Changelog</a>
</p>

![Home: a recent release on top and the latest episodes below](install/wide-home.jpg)

## Features

**Find something to watch**

- Search tolerates typos, matches alternate titles and lists the original season before its sequels.
- The weekly schedule shows airings in your local time. The release calendar covers what is coming, by year and month.
- New episodes appear in Latest Episodes while the page is open, without moving what you are looking at.
- Official trailers play muted on the home page, title pages and cards. They can be turned off in Settings.

**Watch it**

- HLS, direct video and embedded players, with automatic failover to the next server when one fails.
- Timeline previews, WebVTT captions, playback speed, a next-episode card and Google Cast.
- Keyboard shortcuts on a computer and D-pad navigation on a TV.

**Pick up where you left off**

- Continue Watching keeps one card per anime, shows the time left and moves on to the next episode.
- Favorites, history and resume positions stay on your device. No account is needed.

**Use it anywhere**

- Installable as a web app, with separate Android builds for phones and for TV.
- The layout adapts from a phone to a television, and respects reduced motion.
- A separate 18+ catalog sits behind an age confirmation and has its own favorites and releases.

<table>
  <tr>
    <td width="74%"><img alt="Title page with synopsis, seasons and an episode list" src="install/wide-anime.jpg"></td>
    <td width="26%"><img alt="Home screen on a phone" src="install/phone-home.jpg"></td>
  </tr>
</table>

## Quick start

You need [Node.js](https://nodejs.org) 20.9 or newer.

```bash
git clone https://github.com/JSolanoDev/AnimeTV.git
cd AnimeTV
npm install
npm run dev
```

Open <http://localhost:4173>. The app starts with its bundled catalog and no configuration. To add artwork keys or other providers, copy [.env.example](.env.example) to `.env.local` and fill in what you need.

## How it works

```mermaid
flowchart LR
    Clients["Web, PWA and Android"] --> Worker["Cloudflare Worker<br>static files and cache"]
    Worker --> Server["Node server<br>in a container"]
    Server --> Metadata["AniList, Jikan, TMDB"]
    Server --> Providers["Playback providers"]
    Actions["GitHub Actions<br>scheduled updates"] --> Catalog["Catalog in this repository"]
    Catalog --> Worker
```

- **The client is plain JavaScript and CSS.** There is no framework. The build only copies and minifies, and every asset carries a version so a release never mixes old and new files.
- **Identical requests are made once.** The server groups simultaneous lookups, caches shared metadata and serves the last good copy when a source is down.
- **The catalog updates itself.** Scheduled workflows refresh titles every day and new-release artwork every hour. An update that fails validation is not published.

| Path | Contents |
| --- | --- |
| `client.js`, `styles.css`, `index.html` | The application |
| `js/` | Routing, search, seasons, artwork and source selection |
| `player/` | Video player |
| `animetv-server.js` | Node server and the `/api` routes |
| `ops/cloudflare/` | Production Worker and container |
| `android/` | Phone and TV apps |
| `scraper/` | Catalog data and the tools that refresh it |
| `scripts/` | Build, checks and tests |
| `tools/deploy/` | ZenkaiTV Deploy, the release app |

## Development

```bash
npm run check     # syntax, asset versions, Android copy, secrets
npm test          # regression tests
npm run build     # production build in dist/
```

CI runs all three on every pull request, plus lint. Read [CONTRIBUTING](.github/CONTRIBUTING.md) before opening one.

To build the Android apps on Windows, with the Android SDK installed:

```powershell
npm run android:build
```

## Releasing

Pushing to `main` publishes to production. On Windows, `ZenkaiTV-Deploy.exe` does it with a window: it lists your changes, runs the checks, publishes, and waits until the site answers with the new version. If a check fails, nothing is published.

![ZenkaiTV Deploy following a release](docs/screenshots/deploy.png)

See the [deployment guide](docs/DEPLOY.md) for the full process, rollback and self-hosting.

## Documentation

| Guide | |
| --- | --- |
| [Installation](docs/INSTALLATION.md) | Local setup and environment variables |
| [Deployment](docs/DEPLOY.md) | Releases, rollback and self-hosting |
| [Android and TV](docs/ANDROID_TV.md) | Building and installing the apps |
| [API](docs/API.md) | Server routes |
| [Sources](docs/SOURCES.md) | Configuring providers |
| [Troubleshooting](docs/TROUBLESHOOTING.md) and [FAQ](docs/FAQ.md) | Common problems |

## Legal

ZenkaiTV does not host video. Playback comes from third-party sources, and whoever runs an instance is responsible for using them lawfully. To report a security problem, follow the [security policy](.github/SECURITY.md).

Metadata comes from [AniList](https://anilist.co), [Jikan](https://jikan.moe) and [TMDB](https://www.themoviedb.org). This product uses the TMDB API but is not endorsed or certified by TMDB.

Released under the [MIT license](LICENSE).
