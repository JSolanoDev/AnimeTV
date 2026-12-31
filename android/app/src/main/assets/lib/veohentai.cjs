"use strict";

const base = "https://veohentai.com";
const slugPattern = /^(?:[a-z0-9_-]|%[a-f0-9]{2})+$/i;
const seriesKey = slug => slug.replace(/-(?:episodio|episode)-\d+$/i, "");
const cleanTitle = title => title.replace(/\s*:?\s*(?:episodio|episode)\s+\d+$/i, "").trim();

// The listing carries the original publication time. Sitemap lastmod can
// change on an edit, so it must never promote an old episode.
async function publicationDates(read) {
  const html = await read("/explorar/");
  const dates = new Map();
  for (const block of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    const chunk = JSON.parse(block[1]);
    for (const [, slug, stamp] of chunk.matchAll(/"slug":"([^"]+)","title":(?:[^{}]{1,1500}?)"publishedAt":"([^"]+)"/g)) {
      if (slugPattern.test(slug) && Number.isFinite(Date.parse(stamp))) dates.set(slug, stamp);
    }
  }
  return dates;
}

async function loadCatalog(read, previous) {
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
  const episodeSlug = /<loc>https:\/\/veohentai\.com\/ver\/([^/]+)\/<\/loc>/g;
  for (const [, path] of paths) {
    const page = await read(path);
    const links = [...page.matchAll(episodeSlug)];
    if (!links.length) throw new Error("Empty VeoHentai episode index");
    for (const [, slug] of links) {
      if (!slugPattern.test(slug)) throw new Error("Unexpected VeoHentai episode path");
      const number = Number(slug.match(/-(?:episodio|episode)-(\d+)$/i)?.[1] || 1);
      const item = series.get(seriesKey(slug));
      if (item) item.episodes.push({ number, slug });
      else unassigned.set(slug, { number, slug });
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
  const published = await publicationDates(read).catch(() => new Map());
  const known = new Map((previous?.items || []).flatMap(item => item.episodes.map(ep => [ep.slug, ep.publishedAt])));
  const observedAt = new Date().toISOString();
  const items = Array.from(series.values(), ({ slug, title, episodes }) => {
    for (const ep of episodes) {
      const date = published.get(ep.slug) || known.get(ep.slug)
        || (known.size && !known.has(ep.slug) ? observedAt : "");
      if (date) ep.publishedAt = date;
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

async function playerFor(slug) {
  if (!slugPattern.test(slug)) return "";
  const html = await readPage("/ver/" + slug + "/");
  const src = require("cheerio").load(html)(".episode-player iframe").first().attr("src") || "";
  return /^https:\/\/hentaiplayer\.com\/v\/[a-zA-Z0-9_-]+\/?$/.test(src) ? src : "";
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

module.exports = { catalog, playerFor, loadCatalog, readPage };

