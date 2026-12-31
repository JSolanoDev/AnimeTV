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
  const $ = require("cheerio").load(directory);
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
  const $ = require("cheerio").load(html);
  const container = $(".episode-player").first();
  const src = container.find("iframe[src]").first().attr("src") || "";
  const externalUrl = /^https:\/\/(?:hentaiplayer|nhplayer)\.com\/v\/[a-zA-Z0-9_-]+\/?$/.test(src) ? src : "";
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

module.exports = { catalog, playbackFor, playbackFromPage, loadCatalog, readPage };

