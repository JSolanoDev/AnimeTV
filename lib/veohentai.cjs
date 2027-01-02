"use strict";

const base = "https://veohentai.com";
const slugPattern = /^(?:[a-z0-9_-]|%[a-f0-9]{2})+$/i;
const seriesKey = slug => slug.replace(/-(?:episodio|episode)-\d+$/i, "");
const cleanTitle = title => title.replace(/\s*:?\s*(?:episodio|episode)\s+\d+$/i, "").trim();

function mediaUrl(path) {
  if (!path || typeof path !== "string") return "";
  try {
    const url = new URL(path, base + "/media/");
    if (url.origin === base && /^\/media\/\d{4}\/\d{2}\/[^/]+\.(?:jpe?g|png|webp|avif)$/i.test(url.pathname)) {
      return url.origin + url.pathname;
    }
  } catch { /* Ignore invalid provider artwork. */ }
  return "";
}

// Only parse the listing data. The provider can split it across script tags.
function listingMetadata(html) {
  const data = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)]
    .map(block => JSON.parse(block[1])).join("");
  const match = data.match(/"initial":(\[[\s\S]*?\]),"page":\d+,"pageCount":(\d+)/);
  if (!match) throw new Error("VeoHentai listing unavailable");
  return { entries: JSON.parse(match[1]), pages: Number(match[2]) };
}

async function loadCatalog(read, previous, { fullListing = false } = {}) {
  const [directory, index] = await Promise.all([read("/directorio-hentai/"), read("/sitemap.xml")]);
  const $ = require("./html.cjs").load(directory);
  const series = new Map();
  for (const link of $('a[href^="/serie/"]')) {
    const directorySlug = $(link).attr("href").split("/")[2];
    const slug = seriesKey(directorySlug);
    const title = cleanTitle($(link).clone().find("span").remove().end().text().trim());
    if (!title || !slugPattern.test(slug)) continue;
    const entry = series.get(slug) || { slug, title, episodes: [], expectedCount: 0, directorySlug };
    entry.expectedCount += Number($(link).find("span").text().replace(/\D/g, "")) || 1;
    series.set(slug, entry);
  }

  const paths = [...index.matchAll(/<loc>https:\/\/veohentai\.com(\/sitemaps\/episodes-\d+\.xml)<\/loc>/g)];
  if (!series.size || !paths.length) throw new Error("VeoHentai index unavailable");
  const unassigned = new Map();
  const episodeSlug = /<url>\s*<loc>https:\/\/veohentai\.com\/ver\/([^/]+)\/<\/loc>([\s\S]*?)<\/url>/g;
  for (const [, path] of paths) {
    const page = await read(path);
    const links = [...page.matchAll(episodeSlug)];
    if (!links.length) throw new Error("Empty VeoHentai episode index");
    for (const [, slug, metadata] of links) {
      if (!slugPattern.test(slug)) throw new Error("Unexpected VeoHentai episode path");
      const number = Number(slug.match(/-(?:episodio|episode)-(\d+)$/i)?.[1] || 1);
      const item = series.get(seriesKey(slug));
      const poster = mediaUrl(metadata.match(/<image:loc>([^<]+)<\/image:loc>/)?.[1]);
      const episode = { number, slug, poster };
      if (item) item.episodes.push(episode);
      else unassigned.set(slug, episode);
    }
  }

  // Some episode links use an older spelling than the series directory.
  // Use the series' own links instead of guessing from a similar title.
  for (const item of series.values()) {
    const count = item.expectedCount;
    if (!unassigned.size) break;
    if (item.episodes.length >= count) continue;
    const html = await read("/serie/" + item.directorySlug + "/");
    for (const [, slug] of html.matchAll(/href="\/ver\/([^/]+)\/"/g)) {
      if (!unassigned.has(slug)) continue;
      item.episodes.push(unassigned.get(slug));
      unassigned.delete(slug);
    }
  }
  if (unassigned.size) throw new Error("Unassigned VeoHentai episodes: " + unassigned.size);
  const known = new Map((previous?.items || []).flatMap(item => item.episodes.map(ep => [ep.slug, ep])));
  const listing = new Map();
  // The first import reads every page. Normal syncs reuse saved artwork and
  // fetch just the latest page, plus any overflow in a large batch of releases.
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    if (page > 1) await new Promise(resolve => setTimeout(resolve, 300));
    try {
      const result = listingMetadata(await read(page === 1 ? "/explorar/" : "/explorar/?pagina=" + page));
      pages = Math.min(result.pages, 150);
      for (const row of result.entries) listing.set(row.slug, row);
      if (!fullListing && result.entries.some(row => known.has(row.slug))) break;
    } catch (error) {
      if (fullListing) throw error;
      break;
    }
  }
  const observedAt = new Date().toISOString();
  const items = Array.from(series.values(), ({ slug, title, episodes }) => {
    for (const ep of episodes) {
      const row = listing.get(ep.slug);
      const prior = known.get(ep.slug);
      const date = Number.isFinite(Date.parse(row?.publishedAt)) ? row.publishedAt
        : prior?.publishedAt || (known.size && !prior ? observedAt : "");
      if (date) ep.publishedAt = date;
      ep.poster = mediaUrl(row?.featured?.path) || ep.poster || prior?.poster || "";
      ep.backdrop = mediaUrl(row?.backdrop?.path) || prior?.backdrop || "";
      const studio = row?.studio?.name || prior?.studio;
      if (studio) ep.studio = studio;
    }
    episodes.sort((a, b) => a.number - b.number);
    return { slug, title, episodes };
  });
  return { source: "VeoHentai", generatedAt: new Date().toISOString(), items };
}

async function readPage(path) {
  const response = await fetch(base + path, { redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("VeoHentai HTTP " + response.status);
  return response.text();
}

// Only use sources published as media for the episode itself. Embedded players
// remain separate browsing contexts. Never treat an iframe URL as a video.
function playbackFromPage(html, slug) {
  if (!slugPattern.test(slug)) return null;
  const $ = require("./html.cjs").load(html);
  const container = $(".episode-player").first();
  const src = container.find("iframe[src]").first().attr("src") || "";
  const externalUrl = /^https:\/\/(?:hentaiplayer|nhplayer)\.com\/v\/[a-zA-Z0-9_-]+(?:\/e)?\/?$/.test(src) ? src : "";
  const video = container.find("video").first();
  const sources = video.attr("src") ? [video[0]] : video.children("source[src]").toArray();
  const candidates = [];
  for (const element of sources) {
    try {
      const url = new URL($(element).attr("src"), base + "/ver/" + slug + "/");
      if (!/^https:\/\/(?:veohentai|hentaiplayer|nhplayer)\.com$/.test(url.origin)
          || url.username || url.password || url.hash || !/\.(?:m3u8|mp4|webm)$/i.test(url.pathname)) continue;
      const height = Number.parseInt($(element).attr("data-height") || $(element).attr("label"), 10);
      candidates.push({ url: url.href, adaptive: /\.m3u8$/i.test(url.pathname), height: height > 0 ? height : 0 });
    } catch { /* Invalid tags cannot displace the embed. */ }
  }
  // Keep the master playlist intact. For fixed renditions use the highest
  // advertised resolution, retaining document order when heights are unknown.
  candidates.sort((a, b) => Number(b.adaptive) - Number(a.adaptive) || b.height - a.height);
  const videoUrl = candidates[0]?.url || "";
  if (!videoUrl && !externalUrl) return null;
  return {
    ...(videoUrl ? { videoUrl, nativePlayer: true } : {}),
    ...(externalUrl ? { externalUrl, externalType: "iframe" } : {})
  };
}

// A details hover, Play and another tab may all request the same release.
// Share in-flight work and briefly cache only stable embed addresses.
const lookups = new Map();
const embeds = new Map();
async function playbackFor(slug, read = readPage) {
  if (!slugPattern.test(slug)) return null;
  const cached = embeds.get(slug);
  if (cached?.until > Date.now()) return cached.result;
  if (lookups.has(slug)) return lookups.get(slug);
  const pending = read("/ver/" + slug + "/").then(html => {
    const result = playbackFromPage(html, slug);
    if (result?.externalUrl && !result.videoUrl) {
      if (embeds.size >= 512) embeds.delete(embeds.keys().next().value);
      embeds.set(slug, { result, until: Date.now() + 300000 });
    }
    return result;
  }).finally(() => lookups.delete(slug));
  lookups.set(slug, pending);
  return pending;
}

// Serve the bundled inventory immediately, including on a cold container.
let inventory;
let refreshAt = 0;
let pending;
function inventoryFor(snapshot) {
  return { snapshot, slugs: new Set(snapshot.items.flatMap(item => item.episodes.map(ep => ep.slug))) };
}

function catalog(readSnapshot) {
  if (!inventory) inventory = inventoryFor(readSnapshot());
  if (!pending && Date.now() >= refreshAt) {
    refreshAt = Date.now() + 6 * 60 * 60 * 1000;
    pending = loadCatalog(readPage, inventory.snapshot).then(snapshot => {
      inventory = inventoryFor(snapshot);
    }).catch(error => {
      refreshAt = Date.now() + 15 * 60 * 1000;
      console.warn("Keeping VeoHentai snapshot:", error.message);
    }).finally(() => { pending = null; });
  }
  return inventory;
}

// Only approved series/episode pairs with an accessible playlist and segment.
// A missing episode or special edition never borrows a neighbouring release.
const alternatives = new Map();
for (const [slug, numbers, series = slug] of [
  ["1-funkan-dake-furete-mo-ii-yo-share-house-no-himitsu-rule", [1, 2, 3]],
  ["3ping-lovers", [1], "3ping-lovers-ippu-nisai-no-sekai-e-youkoso-2"],
  ["aku-no-onna-kanbu-full-moon-night-r", [1, 2]],
  ["ane-jiyoku-tsukushi-nee-san-no-shitagi", [1, 2]],
  ["ane-koi", [1, 2]],
  ["baku-ane-the-animation", [1], "baku-ane-otouto-shibocchau-zo"],
  ["boku-no-pico", [1, 2, 3]],
  ["bubble-de-house-de-the-animation", [1]],
  ["buta-no-gotoki", [1], "buta-no-gotoki-sanzoku-ni-torawarete-shojo-o-ubawareru-kyonyuu-himekishi-onna-senshi"],
  ["eternity-shinya-no-nurekoi-channel", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]],
  ["fela-pure-mitarashi-san-chi-no-jijou", [1], "fela-pure-mitarashi-san-chi-no-jijou-the-animation"],
  ["furifure", [1]],
  ["furueru-kuchibiru-fuzzy-lips", [1, 2], "fuzzy-lips"],
  ["haji-shinchishin", [1, 2]],
  ["hamehara-sore-sekuhara-desu", [1, 2]],
  ["harem-jima-e-youkoso", [1, 2]],
  ["hatsu-inu-2-the-animation", [1, 2], "hatsu-inu-2-a-strange-kind-of-woman-again"],
  ["hyakkiya-tantei-jimusho-hyakkiya-hikari-no-youkai-jikenbo", [1, 2, 3, 4]],
  ["iinari-saimin-kanojo", [1, 2]],
  ["inkou-kyoushi-no-sai-seikatsu-shidouroku", [1, 2]],
  ["iyashite-agerun-saiyuuki-karma-saiyuki", [1], "iyashite-agerun-saiyuuki"],
  ["jitaku-keibiin-2", [1, 2, 3, 4, 5, 6, 7, 8]],
  ["jk-fuuzoku-gakuensai", [1, 2]],
  ["junk-landa", [1], "junk-land-the-animation"],
  ["kanojo-no-tomodachi", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
  ["kateikyoushi-no-onee-san-2", [1, 2]],
  ["kiken-na-mori", [1, 2]],
  ["kisaku-reiwa-edition", [1]],
  ["konokoi-ni-kiduite-the-animation", [1]],
  ["korette-nani", [1, 2]],
  ["kuroinu-2-the-animation", [1]],
  ["kyonyuu-kazoku-saimin", [1]],
  ["lovely-day-boku-to-kanojo-no-nana-nichikan", [1], "lovely-day"],
  ["mama-katsu-midareru-mama-tachi-no-himitsu", [1, 2, 3, 4]],
  ["mayohiga-no-onee-san-the-animation", [1]],
  ["mazome-soap-de-aimashou", [1, 2]],
  ["mou-ichido-shite-mitai", [1]],
  ["muttsuri-do-sukebe-tsuyu-gibo-shimai-no-honshitsu-minuite-sex-sanmai", [1, 2], "muttsuri-do-sukebe"],
  ["naedoko-demons-ground-naraku-no-harami-hime", [1], "naedoko-demons-ground"],
  ["netorare-tanabe-yuuka-no-dokuhaku", [1]],
  ["netorare-zuma", [1], "netorarezuma"],
  ["newmanoid-cam", [1]],
  ["nightmare-x-deathscythe", [1, 2]],
  ["nudist-beach-ni-shuugakuryokou", [1, 2], "nudist-beach-ni-shuugakuryokou-de"],
  ["one-%e2%86%92-shota-%e2%86%90-one-the-animation", [1], "oneshota-the-animation"],
  ["onii-chan-asa-made-zutto-gyutte-shite", [1, 2, 3, 4]],
  ["ore-no-yubi-de-midarero-heitengo-futarikiri-no-salon-de", [1, 2, 3, 4, 5, 6, 7, 8]],
  ["oshaburi-announcer", [1]],
  ["oshikake-bakunyuu-gyaru-harem-seikatsu", [1, 2], "ova-oshikake-bakunyuu-gyaru-harem-seikatsu"],
  ["otoko-no-ko-ojou-sama", [1], "otokonoko-ojou-sama"],
  ["otokonoko-delivery", [1]],
  ["otome-wa-boku-ni-koi-shiteru-trinkle-stars-the-animation-2022", [1, 2]],
  ["ouji-no-honmei-wa-akuyaku-reijou", [1, 2, 3, 4, 5, 6, 7, 8]],
  ["ova-iinchou-wa-saimin-appli-o-shinjiteru", [1], "iinchou-wa-saimin-appli-o-shinjiteru"],
  ["ova-isekai-yarisaa", [1, 2], "isekai-yarisaa"],
  ["ova-jashin-shoukan-inran-kyonyuu-oyako-ikenie-gishiki", [1, 2], "jashin-shoukan-inran-kyonyuu-oyako-ikenie-gishiki"],
  ["ova-yuugao", [1]],
  ["reginetta-san-no-bouken", [1, 2]],
  ["rennyu-order-the-animation", [1]],
  ["runes-pharmacy", [1, 2, 3, 4], "runes-pharmacy-tiarajima-no-okusuriya-san"],
  ["sakuramiya-shimai-no-netorare-kiroku", [1, 2]],
  ["secret-mission-sennyuu-sousakan-wa-zettai-ni-makenai", [1, 2, 3, 4, 5, 6, 7, 8]],
  ["sex-ga-suki-de-suki-de-daisuki-na-classmate-no-ano-musume", [1, 2, 3, 4]],
  ["shiawase-nara-niku-wo-morou", [1], "shiawase-nara-niku-wo-morou-the-animation"],
  ["shiiba-san-no-ura-no-kao", [1], "shiiba-san-no-ura-no-kao-with-imouto-lip"],
  ["shiiku-x-kanojo-tenshi-no-kousoku-hen", [1, 2, 3, 4], "shiiku-x-kanojo"],
  ["shikoyaka-naru-toki-mo-hameru", [1, 2], "shikoyaka-naru-toki-mo-hameru-toki-mo"],
  ["shinsei-futanari-idol-dekatama-kei", [1, 2]],
  ["shishunki-no-obenkyou", [1, 2, 3, 4]],
  ["shoujo-kyouiku-re", [1, 2]],
  ["shoujo-ramune", [1, 2, 3, 4, 5, 6, 7, 8]],
  ["shuumatsu-no-harem", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
  ["so-low-futago-shimai-to-katei-kyoshi", [4], "solow-futago-shimai-to-katei-kyoshi"],
  ["so_low-futago-shimai-to-katei-kyoshi", [1, 2, 3], "solow-futago-shimai-to-katei-kyoshi"],
  ["soredemo-tsuma-wo-aishiteru", [1, 2, 3]],
  ["spocon", [1, 2]],
  ["starless", [1, 2, 3, 4], "starless-hentai"],
  ["succubus-appli-gakuen-sai", [1, 2, 3, 4]],
  ["swamp-stamp", [1]],
  ["toriko-no-kusari", [1, 2]],
  ["toromitsu-musume-no-hitou-service-torottoro-churu-churu-gohoushi-sasete-kudasai", [1]],
  ["toshoshitsu-no-kanojo-the-animation", [1, 2, 3, 4, 5, 6], "toshoshitsu-no-kanojo-seiso-na-kimi-ga-ochiru-made-the-animation"],
  ["tsuma-netori-zero-my-mistake-her-choice", [1]],
  ["xl-joushi", [1, 2, 3, 4, 5, 6, 7, 8]],
  ["yoasobi-gurashi", [1, 2, 3, 4, 5, 6]],
  ["yubisaki-kara-honki-no-netsujou-2-koibito-wa-shouboushi", [1, 2, 3, 4, 5, 6, 7, 8]]
]) {
  for (const number of numbers) alternatives.set(slug + "-episodio-" + number, { series, number });
}

const resolvingAlternatives = new Map();
function alternativeFor(slug, request = fetch) {
  const release = alternatives.get(slug);
  if (!release) return null;
  if (resolvingAlternatives.has(slug)) return resolvingAlternatives.get(slug);
  const endpoint = new URL("https://hentaila.tv/api/public/v1/player/source");
  endpoint.searchParams.set("series", release.series);
  endpoint.searchParams.set("episode", "episodio-" + release.number);
  const promise = request(endpoint, {
    redirect: "error", signal: AbortSignal.timeout(1800), headers: { Accept: "application/json" }
  }).then(async response => {
    if (!response.ok) return null;
    const payload = await response.json();
    if (!payload?.success) return null;
    // Return only the original, public HLS masters. Never forward player
    // configuration, credentials, popups or tracking fields to the client.
    function master(entry) {
      if (!entry?.src) return "";
      try {
        const url = new URL(entry.src);
        return url.origin === "https://octopusmanifest.org" && !url.username && !url.password
          && !url.hash && !url.search && /\.m3u8$/i.test(url.pathname) ? url.href : "";
      } catch { return ""; }
    }
    const videoUrl = master(payload.data?.sources?.[0]);
    if (!videoUrl) return null;
    const vp9 = master(payload.data?.fallbackSources?.find(entry => entry.label === "VP9"));
    return { nativePlayer: true, provider: "HentaiLA", videoUrl, ...(vp9 ? { vp9 } : {}) };
  }).catch(() => null).finally(() => resolvingAlternatives.delete(slug));
  resolvingAlternatives.set(slug, promise);
  return promise;
}

async function episodePlayback(slug) {
  const alt = alternativeFor(slug);
  if (!alt) return playbackFor(slug);
  const [primary, native] = await Promise.all([playbackFor(slug).catch(() => null), alt]);
  if (!native || primary?.videoUrl) return primary;
  return { ...primary, ...native };
}

// Keep the provider's ordering and rounded view labels. The client joins these
// references to the existing catalog, not to a second set of show records.
function rankingEntries(html) {
  const $ = require("./html.cjs").load(html);
  const rows = new Map();
  for (const link of $('a[href^="/ver/"]')) {
    const slug = $(link).attr("href")?.match(/^\/ver\/([^/]+)\/?$/)?.[1];
    if (!slug || !slugPattern.test(slug) || rows.has(slug)) continue;
    const label = $(link).find(".lucide-eye").first().parent().text().replace(/\s*vistas?$/i, "").trim().replace(/\s+/g, " ");
    rows.set(slug, { slug, views: /^\d[\d., ]*(?:mil|M)?$/i.test(label) ? label : "" });
  }
  return [...rows.values()];
}

let rankingCache, rankingRequest;
function rankings(read = readPage) {
  if (rankingCache?.until > Date.now()) return rankingCache.data;
  if (rankingRequest) return rankingRequest;
  rankingRequest = Promise.all(["?orden=vistas-semana", "?orden=vistas", ""].map(async suffix => {
    try { return rankingEntries(await read("/explorar/" + suffix)); }
    catch { return []; }
  })).then(([weekly, popular, recent]) => {
    const previous = rankingCache?.data || {};
    const data = { weekly: weekly.length ? weekly : previous.weekly || [],
      popular: popular.length ? popular : previous.popular || [], recent: recent.length ? recent : previous.recent || [] };
    rankingCache = { data, until: Date.now() + (weekly.length && popular.length ? 1800000 : 60000) };
    return data;
  }).finally(() => { rankingRequest = null; });
  return rankingRequest;
}

module.exports = { catalog, playbackFor, playbackFromPage, episodePlayback, alternativeFor, loadCatalog, readPage, rankings, rankingEntries };
