// What each anime page says about itself before the app runs (ops/cloudflare/anime-page.mjs),
// and the list of those pages for search engines. Written into the build, never committed.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { SHARDS, shardPath } from "../ops/cloudflare/anime-page.mjs";

export const ANIME_PAGE_INPUTS = ["scraper/anime_metadata.json", "scraper/artwork-map.json", "js/router.js",
  "ops/cloudflare/anime-page.mjs", "scripts/build-anime-pages.mjs"];
const TITLE_LIMIT = 70;

// The app's own rule for addresses, so that the two can never disagree.
export function appSlugify() {
  const context = vm.createContext({ window: { addEventListener() {} }, location: { pathname: "/", hash: "", search: "" }, history: {}, URL, URLSearchParams });
  return vm.runInContext(`${readFileSync(new URL("../js/router.js", import.meta.url), "utf8")}\n;window.ZenkaiRouter.slugify`, context);
}

export function plainText(value, limit) {
  const text = String(value || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ").replace(/&quot;/gi, '"').replace(/&#0?39;|&rsquo;/gi, "'").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > limit / 2 ? cut.lastIndexOf(" ") : cut.length).replace(/[\s,;:.]+$/, "")}…`;
}

// Same words as showPageTitle() in js/routes.js.
export function animePageTitle(name, alt) {
  const full = `Watch ${name} (${alt}) - ZenkaiTV`;
  return alt && full.length <= TITLE_LIMIT ? full : `Watch ${name} - ZenkaiTV`;
}

export function buildAnimePages(catalog, artwork, slugify = appSlugify()) {
  const pages = new Map();
  for (const row of catalog?.items || []) {
    const art = artwork?.entries?.[row.id] || {};
    const meta = art.meta || {};
    const genres = (meta.genres?.length ? meta.genres : row.genres || []).filter(Boolean);
    if (!row.title || genres.some((genre) => /hentai/i.test(genre))) continue;
    if (!(Number(row.sourcePlayableEpisodeCount) > 0 || Number(row.fallbackPlayableEpisodeCount) > 0)) continue;
    const name = meta.romajiTitle || row.title;
    const slug = slugify(name);
    if (slug === "anime" || pages.has(slug)) continue;
    const other = [meta.englishTitle, row.title].find((title) => title && !slug.includes(slugify(title)) && !slugify(title).includes(slug)) || "";
    const movie = /^movie$/i.test(meta.format || row.type || "");
    const backdrop = String(art.tmdbBackdrop || "").replace("/t/p/original/", "/t/p/w1280/");
    const episodes = Number(meta.episodes || row.totalEpisodes) || 0;
    const anime = {
      slug, name, alt: other, title: animePageTitle(name, other),
      description: plainText(meta.description || row.description, 155) || `Watch ${name} on ZenkaiTV.`,
      image: backdrop || art.anilistBanner || art.anilistCover || "",
      genres: genres.slice(0, 5), year: Number(meta.year || row.year) || 0, studio: meta.studio || "", episodes, movie
    };
    pages.set(slug, Object.fromEntries(Object.entries(anime).filter(([, value]) => value && (!Array.isArray(value) || value.length))));
  }
  return pages;
}

export function writeAnimePages(directory) {
  const source = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
  const pages = buildAnimePages(source("scraper/anime_metadata.json"), source("scraper/artwork-map.json"));
  if (pages.size < 1000) throw new Error(`Only ${pages.size} anime pages: the catalog looks incomplete`);
  const shards = new Map(Array.from({ length: SHARDS }, (_, index) => [`/seo/${index}.json`, {}]));
  for (const [slug, anime] of pages) shards.get(shardPath(slug))[slug] = anime;
  mkdirSync(join(directory, "seo"), { recursive: true });
  for (const [path, entries] of shards) writeFileSync(join(directory, path), JSON.stringify(entries));
  const sitemap = join(directory, "sitemap.xml");
  const urls = [...pages.keys()].sort().map((slug) => `  <url><loc>https://zenkaitv.com/anime/${slug}</loc></url>`).join("\n");
  writeFileSync(sitemap, readFileSync(sitemap, "utf8").replace("</urlset>", () => `${urls}\n</urlset>`));
  return pages.size;
}
