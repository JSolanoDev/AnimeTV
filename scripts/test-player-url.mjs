// Guards the player iframe URL against the 431 that a data: URI poster caused.
// Lifts the real playerPosterParam out of client.js so the test tracks shipped
// source rather than restating it.
import { readAppSource } from "./lib/app-source.mjs";
import fs from "node:fs";
import vm from "node:vm";

const ROOT = process.argv[2] || ".";
const src = readAppSource();
const appCss = fs.readFileSync(ROOT + "/styles.css", "utf8");
const playerCss = fs.readFileSync(ROOT + "/player/player.css", "utf8");
const playerJs = fs.readFileSync(ROOT + "/player/player.js", "utf8");
const playerHtml = fs.readFileSync(ROOT + "/player/player.html", "utf8");
const serviceWorker = fs.readFileSync(ROOT + "/service-worker.js", "utf8");

const start = src.indexOf("const PLAYER_POSTER_MAX_LENGTH");
if (start < 0) { console.error("MISS PLAYER_POSTER_MAX_LENGTH"); process.exit(1); }
const end = src.indexOf("\nfunction buildPlayerUrl(", start);
const ctx = vm.createContext({});
vm.runInContext(src.slice(start, end), ctx, { filename: "client.js extract" });
const playerPosterParam = vm.runInContext("playerPosterParam", ctx);
const utils = fs.readFileSync(ROOT + "/js/utils.js", "utf8");
const fullscreenAt = utils.indexOf("function legacyIframeFullscreenAttribute(");
vm.runInContext(utils.slice(fullscreenAt, utils.indexOf("\n}", fullscreenAt) + 2), ctx, { filename: "js/utils.js extract" });

const rows = [];
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  rows.push(`${ok ? "PASS" : "FAIL"}  ${name}` + (ok ? "" : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`));
};

const TMDB = "https://image.tmdb.org/t/p/original/abc.jpg";
const HTTPS = "https://cdn.example.com/poster.jpg";
const HTTP = "http://cdn.example.com/poster.jpg";
const DATA = "data:image/jpeg;base64," + "A".repeat(40000);
const DATA_SMALL = "data:image/png;base64,iVBORw0KGgo=";

/* ---- modern fullscreen policy without dropping legacy iframe support ---- */
const hasFullscreenFallback = vm.runInContext("typeof legacyIframeFullscreenAttribute === 'function'", ctx);
check("iframe fullscreen compatibility is covered", hasFullscreenFallback, true);
if (hasFullscreenFallback) {
  const fallbackAttribute = vm.runInContext("legacyIframeFullscreenAttribute", ctx);
  check("unknown iframe API keeps the legacy fullscreen attribute", fallbackAttribute(), "allowfullscreen");
  ctx.HTMLIFrameElement = class {};
  check("legacy iframe implementations retain fullscreen", fallbackAttribute(), "allowfullscreen");
  Object.defineProperty(ctx.HTMLIFrameElement.prototype, "allow", { get() { throw new Error("feature detection must not read a permission"); } });
  check("modern iframe implementations use the existing allow policy only", fallbackAttribute(), "");
}
check("player, embed and trailer share the compatibility fallback", (src.match(/\$\{legacyIframeFullscreenAttribute\(\)\}/g) || []).length, 3);

/* ---- allowed ---- */
check("TMDB https poster passes through", playerPosterParam(TMDB), TMDB);
check("ordinary https poster passes through", playerPosterParam(HTTPS), HTTPS);
check("http poster passes through", playerPosterParam(HTTP), HTTP);
check("surrounding whitespace trimmed", playerPosterParam("  " + HTTPS + "  "), HTTPS);

/* ---- the 431 cause: data URIs are dropped ---- */
check("huge data: URI is dropped", playerPosterParam(DATA), "");
check("even a SMALL data: URI is dropped", playerPosterParam(DATA_SMALL), "");
check("blob: URI is dropped", playerPosterParam("blob:https://x/9f2"), "");

/* ---- bounded ---- */
check("an over-long https URL is dropped", playerPosterParam("https://x/" + "a".repeat(2000)), "");
check("a URL just under the bound survives", playerPosterParam("https://x/" + "a".repeat(1000)).length, 1010);

/* ---- empty / invalid ---- */
for (const [label, value] of [["empty string", ""], ["undefined", undefined], ["null", null], ["a relative path", "/img/a.jpg"], ["a bare filename", "poster.jpg"]]) {
  check(`${label} yields no poster param`, playerPosterParam(value), "");
}

/* ---- the call site actually uses it ---- */
check("buildPlayerUrl routes the poster through the guard",
  /const posterParam = playerPosterParam\(options\.poster\);\s*\r?\n\s*if \(posterParam\) playerUrl\.searchParams\.set\("poster", posterParam\);/.test(src), true);
check("no unguarded poster assignment remains",
  /searchParams\.set\("poster", options\.poster\)/.test(src), false);
check("mobile playback stacks the player before episodes",
  /body\.player-cinema-open \.watch-overlay\.cinematic \.watch-stage\s*\{\s*display:\s*none;/.test(appCss), true);
check("portrait playback keeps the compact scrolling panel and visible episodes",
  /@media \(max-width:\s*860px\) and \(orientation:\s*portrait\)[\s\S]*?\.watch-panel\s*\{[\s\S]*?overflow-y:\s*auto;[\s\S]*?\.episode-list\s*\{\s*display:\s*block;/.test(appCss), true);
check("the 16:9 in-flow player override is portrait-only",
  /@media \(max-width:\s*760px\) and \(orientation:\s*portrait\)[\s\S]*?\.vidstream-player\.is-cinema\s*\{[\s\S]*?position:\s*relative;[\s\S]*?aspect-ratio:\s*16\s*\/\s*9;/.test(appCss), true);
check("landscape retains the fixed viewport cinema player",
  /\.vidstream-player\.is-cinema\s*\{\s*position:\s*fixed;[\s\S]*?width:\s*100vw;[\s\S]*?height:\s*100vh;/.test(appCss), true);
check("cinema state locks both the root and body scrollports",
  /function setPlayerCinemaOpen\(enabled\)[\s\S]*?document\.documentElement\?\.classList\.toggle\("player-cinema-open", enabled\);[\s\S]*?document\.body\?\.classList\.toggle\("player-cinema-open", enabled\);/.test(src), true);
check("player Back exits fullscreen before rebuilding the episode browser",
  /function exitPlayerToSources\(\)[\s\S]*?exitApiFullscreenQuietly\(\)[\s\S]*?resetVideoFrame\(\);[\s\S]*?showEpisodeListTab\(\{ skipFullscreenExit: true \}\)/.test(src), true);
check("mobile Latest Episodes does not force a blank viewport",
  /#latest\.is-last-band\s*\{\s*min-height:\s*0;\s*justify-content:\s*flex-start;/.test(appCss), true);
check("compact player labels hug text and obey both corner insets",
  /\.ztv-floating-label\s*\{[\s\S]*?right:\s*auto;[\s\S]*?width:\s*fit-content;[\s\S]*?max-width:\s*calc\(/.test(playerCss), true);
check("narrow controls reserve room for fullscreen",
  /@media \(max-width:\s*560px\)[\s\S]*?\.art-control-rewind-10,[\s\S]*?display:\s*none\s*!important;/.test(playerCss), true);
check("portrait playback never requests fullscreen automatically",
  /enterPortraitFullscreen|art\.on\("play"[\s\S]{0,240}?requestFullscreen/.test(playerJs), false);
check("phone APK playback stays in the shared portrait player",
  /if \(window\.ZenkaiNative && isAndroidTV\(\) && typeof window\.ZenkaiNative\.play === "function"\)/.test(src), true);
check("legacy mobile APKs cannot be mistaken for Android TV",
  /function isAndroidTV\(\)[\s\S]*?if \(\/Mobile\/i\.test\(agent\)\) return false;/.test(src), true);
check("TV-only chrome is gated by Android TV detection",
  /function setupTvTextInputs\(\) \{\s*if \(!window\.ZenkaiNative \|\| !isAndroidTV\(\)\) return;/.test(src), true);
check("orientation changes refresh controls without forcing fullscreen",
  /const onPlaybackOrientationChange = \(\) => \{[\s\S]*?showPlayerControls\(\);/.test(playerJs)
    && !/const onPlaybackOrientationChange = \(\) => \{[\s\S]{0,360}?(?:requestFullscreen|art\.fullscreen)/.test(playerJs), true);
check("orientation changes follow the host page rather than the 16:9 iframe",
  /function getPlayerHostWindow\(\)[\s\S]*?window\.parent[\s\S]*?hostWindow\.addEventListener\("orientationchange"/.test(playerJs), true);
check("explicit fullscreen keeps phone controls visible and locks landscape",
  /const onFullscreenChange = \(\) => \{[\s\S]*?lockLandscape\(\);[\s\S]*?showPlayerControls\(\);/.test(playerJs), true);
check("phone players hide the full title bar and its chevron",
  /\.art-mobile \.ztv-player-topbar,\s*\.art-mobile \.ztv-corner-toggle\s*\{\s*display:\s*none\s*!important;/.test(playerCss), true);
check("phone players always show the compact title pill",
  /\.art-mobile \.ztv-floating-label\s*\{\s*display:\s*flex;[\s\S]*?font-size:\s*0\.7rem;/.test(playerCss), true);
check("landscape phones resync chrome after Artplayer device detection",
  /const onPhone = isPhonePlayer\(\) \|\| Boolean\(phone\?\.matches\);/.test(playerJs)
    && /attachChromeToPlayer\(\);[\s\S]{0,320}?syncChromeForDevice\(\);/.test(playerJs), true);
check("every wait for a video is the same one, without provider copy",
  /function playerWaitLayer\([\s\S]*?class="player-ring"/.test(src)
    && /isLoading \? playerWaitLayer\(\)/.test(src)
    && /useApkPlayer \? playerWaitLayer\("is-over"\)/.test(src)
    && !/ztv-stream-loader|vid-loader-ring|Loading stream\.\.\./.test(src + appCss), true);
check("the wait over the new player lifts when it can play, fails or takes too long",
  /function liftPlayerWait\([\s\S]*?setTimeout\(lift, 8000\)[\s\S]*?\["canplay", "error"\]/.test(src), true);
check("the service worker pre-caches first-play app assets",
  /versioned\("\.\/player\/player\.html"\)[\s\S]*?versioned\("\.\/player\/player\.css"\)[\s\S]*?versioned\("\.\/player\/player\.js"\)/.test(serviceWorker), true);
check("versioned player navigations use the cached shell document",
  /url\.pathname === "\/player\/player\.html"[\s\S]*?readCacheEntry\(CACHE_NAME, versioned\("\.\/player\/player\.html"\)\)[\s\S]*?if \(cached\) return cached/.test(serviceWorker), true);
check("player libraries warm while the anime detail page is open",
  /function prefetchPlayerShell\(\)[\s\S]*?artplayer@5\.4\.0\/dist\/artplayer\.js[\s\S]*?hls\.js@1\.6\.16/.test(src), true);
check("direct files skip the HLS decoder and HLS loads the pinned script",
  !/<script[^>]+src="[^"]*hls\.js@/.test(playerHtml)
  && playerHtml.includes('name="ztv-hls-script" content="https://cdn.jsdelivr.net/npm/hls.js@1.6.16/dist/hls.min.js"')
  && /if \(!sourceIsHls \|\| window\.Hls\) return Promise\.resolve\(\);[\s\S]*?document\.querySelector\('meta\[name="ztv-hls-script"\]'\);\s*script\.src = library\.content;/.test(playerJs), true);
// A changed file at the CDN must not run here: the browser checks the fingerprint.
check("CDN libraries carry a fingerprint in the player and in the page",
  /artplayer\.js" integrity="sha384-[\w+/=]{64}" crossorigin="anonymous"/.test(playerHtml)
  && /hls\.min\.js" data-integrity="(sha384-[\w+/=]{64})"/.test(playerHtml)
  && src.includes('script.integrity = "' + playerHtml.match(/data-integrity="([^"]+)"/)[1] + '"'), true);

/* ---- a realistic URL stays well under the header limit ---- */
{
  const url = new URL("https://zenkaitv.com/player/player.html");
  url.searchParams.set("v", "694");
  url.searchParams.set("src", "/api/source?url=https%3A%2F%2Fplayer.example.com%2Fm3u8%2Fabc123");
  url.searchParams.set("title", "It Didn't Have to Be Magic...");
  url.searchParams.set("episode", "Sousou no Frieren — Season 1 Episode 2");
  const poster = playerPosterParam(DATA);
  if (poster) url.searchParams.set("poster", poster);
  check("player URL stays small when the poster is a data URI", url.href.length < 512, true);
}

console.log(rows.join("\n"));
const failed = rows.filter((r) => r.startsWith("FAIL")).length;
console.log(failed ? `\n${failed} FAILED` : "\nall player-url checks passed");
process.exit(failed ? 1 : 0);
