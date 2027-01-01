# Deployment

## Production

<https://zenkaitv.com> runs on Cloudflare: a Worker serves the static files and a container runs the Node server. Every push to `main` starts [Deploy Cloudflare production](../.github/workflows/cloudflare-production.yml), which repeats the checks, builds both parts from the same commit, publishes them and waits for a healthy response. It takes about four minutes. Catalog updates use the same workflow.

### With ZenkaiTV Deploy (Windows)

1. Open `ZenkaiTV-Deploy.exe` in the project folder. Right-click it to create a desktop shortcut; the file itself has to stay in the folder.
2. Review the list of changes. Describe the release, or leave the box empty and let the AI do it.
3. Press **Publicar** and confirm.

It needs Git, Node.js 20 or newer, and a GitHub session that can push to `main`. Before pushing it:

- commits every change except `package-lock.json`, `deploy-vercel.ps1`, files that may hold keys and files over 25 MB, all marked in the list;
- includes whatever reached `main` in the meantime, usually catalog updates;
- raises the asset version when the site changes, and copies changed files to the Android app;
- runs `npm run check`, `npm test` and the production build.

If any of this fails, nothing is published and the changes stay in the folder. After the push it follows the workflow and checks that the site answers with the new version. **Solo comprobar** runs the checks without publishing.

#### Written with AI

With the box empty, **Publicar** first has an AI read the unpublished changes and describe them, and shows the text for approval. **Escribir con IA** does the same at any time; text you already wrote is kept as the starting point. When the site has `js/release-notes.js`, the same request writes its news in English and Spanish, and the release adds them to the app unless you untick them or wrote that file's newest entry yourself.

The model is `gpt-oss-120b` on Cloudflare Workers AI, in the account that hosts the site, so nothing runs on the computer. It stays within the free daily allowance: the app stops at 15 requests a day. It uses the sign-in that wrangler keeps on the computer (`wrangler login`), so the project holds no key. The model gets the new comments, screen texts and test names, and short pieces of code when a change has none: never files marked as possible keys, catalog data, images, Android copies or the adult section. What it says must point to one of those facts, or it is dropped. If it fails or nobody is signed in, the release goes on without it.

On other systems, `node tools/deploy/server.mjs` prints the address of the same window. The code and build steps are in [tools/deploy](../tools/deploy/README.md).

### By hand

```bash
npm run version:bump   # only when site files changed
npm run check
npm test
npm run build && npm run build:verify
git push origin main
```

### Rollback

Revert the commit and publish the revert as a new release. The asset version has to go up, never down: browsers keep each version for a year.

```bash
git revert <commit>
npm run version:bump
```

Copy the reverted files to `android/app/src/main/assets/` if `npm run check` asks for it, commit, and push.

## Alternative: Vercel

Production no longer uses Vercel, but the repository still supports it.

ZenkaiTV is a static application plus one catch-all Node Function. The repository already contains:

- `vercel.json` with SPA rewrites, security headers, and CDN cache policies
- `api/[...path].js` as the serverless adapter
- `scripts/build-static.mjs` as the production build
- `dist/` as the configured output directory

### Deploy from GitHub

1. Import `JSolanoDev/AnimeTV` into Vercel.
2. Keep the framework preset as **Other**.
3. Use the auto-detected `build` script, or `npm run build` as the build command override.
4. Use `dist` as the output directory.
5. Add only the optional environment variables the deployment needs.
6. Deploy. Future pushes to `main` can deploy automatically through the Git integration.

The standard `build` script is required even though `vercel-build` remains available for
existing deploy helpers. Without `build`, a clean Git checkout can select the root
files for static publishing before `dist` exists. The reserved hook uses `--if-needed`
so the API builder reuses hash-verified output instead of rebuilding it a second time.
Minification errors fail the build. Each output directory includes `build-manifest.json`
with the input digest and asset hashes; no runtime Function or API call is added.

### Environment variables

The bundled catalog and base UI do not require a private key. Common optional settings are:

| Variable | Purpose |
| --- | --- |
| `TMDB_API_KEY` or `TMDB_READ_ACCESS_TOKEN` | TMDB artwork and episode stills |
| `SUPABASE_URL` and `SUPABASE_KEY` | Public Supabase authentication configuration |
| `TIOANIME_API` | Hosted TioAnime/AnimeAV1-compatible bridge |
| `ANIME1V_API` and `ANIME1V_API_KEY` | Optional Anime1v provider |
| `CONSUMET_API` | Optional self-hosted Consumet provider |
| `RAPIDAPI_ANIME_HOST` and `RAPIDAPI_ANIME_KEY` | Optional RapidAPI provider |
| `API_PERF_DEBUG` | Local API timing logs; keep disabled in production |

See `.env.example` for the full list and accepted Supabase aliases. Do not put private service-role credentials in browser-readable variables.

## CDN and Function behavior

Shared metadata uses Vercel edge caching where it is safe. In particular, `/api/catalog` is public, cached, and served with stale-while-revalidate so repeated users do not each rebuild the same catalog. AniList, Jikan, TMDB, image, and provider-index routes have route-appropriate cache policies and in-flight request coalescing.

Playback URLs, media relays, resolver calls, mutations, and user-specific data are not broadly shared-cached because they can be short-lived or request-dependent.

Do not increase Function memory or duration to hide slow upstream work. Check caching, duplicate callers, response size, and provider health first. The current route audit is in [vercel-function-audit.md](vercel-function-audit.md).

### Automatic carousel admission

The regular homepage hero admits a release only after the updater verifies the
original TMDB backdrop is a landscape image of at least 1920 by 1080 pixels and
the title has a confirmed airing timestamp or a timezone-aware broadcast slot.
An image URL's size label alone is not proof of native resolution. Both the day
and 12-hour time are formatted from the same confirmed instant in the viewer's
local timezone; provider upload dates do not establish a broadcast schedule.

The existing hourly `refresh-latest-artwork.yml` workflow prepares new releases
and the daily catalog workflow uses the same preparation gate. Each run checks
at most 12 pending titles, shares duplicate image URLs, and retries unchanged
low-resolution artwork no more than daily. An upstream throttle or outage stops
publication without immediate retries. Valid proofs are reused until the image
URL changes. This adds no per-viewer metadata lookups or new Vercel routes.

Titles waiting for artwork or confirmed schedules remain in Latest Episodes and
the catalog, with their episode inventories unchanged. They enter the carousel
automatically after a successful updater publication. Adult carousel behavior is
unchanged because it does not use regular anime broadcast schedules.

## Verification

Before pushing:

```bash
npm run check
npm test
npm run build
npm run build:verify
```

After deployment:

```bash
curl -I https://zenkaitv.com/
curl -I https://zenkaitv.com/api/catalog
curl https://zenkaitv.com/api/health
```

Verify the homepage, search, title details, seasons, episode selection, playback, Cast controls, schedule, favorites, adult-mode isolation, and a mobile viewport. A warm `/api/catalog` request should report an edge cache hit in Vercel response headers.

## Self-hosting

Run the Node server directly or use the included `Dockerfile`:

```bash
npm install
npm start
```

The server binds to `0.0.0.0` and uses `PORT` when supplied, otherwise port `4173`. Put a reverse proxy with HTTPS in front of it for public use. Optional provider bridges may run as separate services and be configured through `.env.local`.

## Android clients

The Android variants currently point at `https://zenkaitv.com` from `MainActivity.java`, keeping mobile and TV clients on the same deployed application and API behavior. Build both with:

```powershell
npm run android:build
```

See [ANDROID_TV.md](ANDROID_TV.md) for output paths and ADB installation.

## Unir otra versión

Si trabajaste en otra copia del proyecto (otro worktree), elígela en **Unir otra versión a esta** y pulsa **Unir**. Sus cambios, también los que no tienen commit, llegan a esta carpeta como cambios pendientes; después pulsa **Publicar**. La otra carpeta no se modifica. Si las dos versiones cambiaron lo mismo de forma distinta, no se toca nada y verás qué archivos hay que resolver a mano.
