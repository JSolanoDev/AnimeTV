import gallery from "../lib/underhentai-gallery.cjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createAdultFetcher, isAdultUpstreamUnavailable } from "./lib/adult-upstream.mjs";
import { isWatchPage, REVIEW_EXIT, sampleLuluWatchPages, unapprovedLuluPlayers, writeHostReview } from "./lib/underhentai-host-review.mjs";
import embeds from "../lib/underhentai-embeds.cjs";

const BASE_URL = "https://www.underhentai.net";
const CATALOG = resolve("scraper", "underhentai_catalog.json");
const OUTPUT = resolve("scraper", "underhentai_details.json");
const ANDROID_OUTPUT = resolve("android", "app", "src", "main", "assets", "scraper", "underhentai_details.json");
const TITLE_CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.UNDERHENTAI_DETAIL_CONCURRENCY || 2)));
const WATCH_CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.UNDERHENTAI_WATCH_CONCURRENCY || 2)));
const REQUEST_INTERVAL_MS = Math.max(250, Number(process.env.UNDERHENTAI_REQUEST_INTERVAL_MS || 550));
const USER_AGENT = "Mozilla/5.0 (compatible; ZenkaiTVAdultCatalog/1.0)";
const { isSupportedUnderHentaiEmbed, parseUnderHentaiEmbeds } = embeds;

function decodeHtml(value = "") {
  return String(value)
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

function stripHtml(value = "") {
  return decodeHtml(String(value).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function attr(tag = "", name = "") {
  const match = String(tag).match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return decodeHtml(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

function normalizeImageUrl(value = "") {
  if (!value) return "";
  const url = new URL(value, BASE_URL);
  const pageSpeedMatch = url.pathname.match(/^(.*\/)x?([^/,]+\.(?:jpe?g|png|webp|avif)),[^/]*\.pagespeed\.[^/]+$/i);
  if (pageSpeedMatch) {
    url.pathname = `${pageSpeedMatch[1]}${pageSpeedMatch[2]}`;
  } else {
    const wasPageSpeed = /\.pagespeed\./i.test(url.pathname);
    const path = url.pathname.replace(/\.pagespeed\.[^/]+$/i, "");
    let file = path.split("/").pop() || "";
    file = file.replace(/^\d+x\d+x/i, "");
    if (wasPageSpeed && /^x(?=\d)/i.test(file)) file = file.slice(1);
    url.pathname = `${path.slice(0, Math.max(0, path.lastIndexOf("/") + 1))}${file}`;
  }
  url.search = "";
  url.hash = "";
  return url.toString();
}

function isTitleArtworkUrl(value = "") {
  try {
    const url = new URL(decodeHtml(value), BASE_URL);
    const pathname = url.pathname.toLowerCase();
    if (pathname.endsWith("/no_image_p.jpg")) return true;
    return url.hostname.toLowerCase() === "static.underhentai.net"
      && (pathname.startsWith("/assets/") || pathname.startsWith("/uploads/"))
      && /\.(?:avif|jpe?g|png|webp)$/.test(pathname)
      && !pathname.includes("/themes/");
  } catch {
    return false;
  }
}

function isPlaceholderArtwork(value = "") {
  try {
    const url = new URL(String(value || ""), BASE_URL);
    const pathname = url.pathname.toLowerCase();
    return pathname.endsWith("/no_image_p.jpg")
      || pathname.includes("/themes/")
      || pathname.includes("/logo");
  } catch {
    return true;
  }
}

function uniqueImages(values = []) {
  return values
    .map((value) => String(value || "").trim())
    .filter((value, index, all) => value && all.indexOf(value) === index);
}

function bestArtwork(...values) {
  const candidates = uniqueImages(values);
  return candidates.find((value) => !isPlaceholderArtwork(value)) || candidates[0] || "";
}

const { fetchText, throwIfUnavailable } = createAdultFetcher({
  headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9", Referer: BASE_URL, Connection: "close" },
  intervalMs: REQUEST_INTERVAL_MS
});

async function mapConcurrent(items, concurrency, worker, label) {
  const result = new Array(items.length);
  let next = 0;
  let completed = 0;
  const runners = Array.from({ length: concurrency }, async () => {
    while (next < items.length) {
      const index = next++;
      try {
        result[index] = await worker(items[index], index);
      } catch (error) {
        if (isAdultUpstreamUnavailable(error)) throw error;
        console.warn(`${label} failed for ${items[index]?.url || items[index]?.watchUrl || index}: ${error.message}`);
        result[index] = null;
      }
      completed += 1;
      if (completed % 50 === 0 || completed === items.length) {
        console.log(`${label} ${completed}/${items.length}`);
      }
    }
  });
  await Promise.all(runners);
  return result;
}

function parseTitlePage(html, catalogItem) {
  const originalCover = [...html.matchAll(/<a\b[^>]*class\s*=\s*(?:"[^"]*\bglightbox\b[^"]*"|'[^']*\bglightbox\b[^']*')[^>]*>/gi)]
    .map((match) => attr(match[0], "href"))
    .find(isTitleArtworkUrl) || "";
  const parsedImage = normalizeImageUrl(originalCover || catalogItem.image || "");
  const sectionMatches = [...html.matchAll(/class\s*=\s*(?:"[^"]*\b(?:ep2-header|ep-header)\b[^"]*"|'[^']*\b(?:ep2-header|ep-header)\b[^']*'|(?:ep2-header|ep-header))[^>]*>([\s\S]*?)<\/div>/gi)];
  const episodes = sectionMatches.map((header, sectionIndex) => {
    const number = Number(stripHtml(header[1]).match(/(\d+)/)?.[1] || sectionIndex + 1);
    const sectionStart = header.index + header[0].length;
    const sectionEnd = sectionMatches[sectionIndex + 1]?.index ?? html.length;
    const section = html.slice(sectionStart, sectionEnd);
    const pageImages = [
      ...[...section.matchAll(/\bdata-src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)].map((match) => match[1] || match[2] || match[3] || ""),
      ...[...section.matchAll(/https:\/\/static\.underhentai\.net\/thumbs\/[^"'\s<>]+/gi)].map((match) => match[0])
    ].map(normalizeImageUrl).filter((value, index, values) => value && values.indexOf(value) === index);
    const streamTags = [...section.matchAll(/<a\b[^>]*>/gi)].filter((stream) => {
      const className = attr(stream[0], "class");
      const href = attr(stream[0], "href");
      return /\bep2-stream\b/i.test(className) || /\/watch\/\?/i.test(href);
    });
    const sourceOptions = streamTags.map((stream, releaseIndex) => {
      const before = section.slice(0, stream.index);
      const cardStart = Math.max(
        before.lastIndexOf('class="ep2-card'),
        before.lastIndexOf("class='ep2-card"),
        before.lastIndexOf("class=ep2-card"),
        before.lastIndexOf('class="variant-header'),
        before.lastIndexOf("class='variant-header")
      );
      const card = before.slice(Math.max(0, cardStart));
      const variant = stripHtml(
        card.match(/class\s*=\s*(?:"ep2-vtype"|'ep2-vtype'|ep2-vtype)[^>]*>(?:\s*<span\b[^>]*>[\s\S]*?<\/span>)?\s*([^<]+)/i)?.[1]
        || card.match(/class\s*=\s*(?:"[^"]*\bvariant-label\b[^"]*"|'[^']*\bvariant-label\b[^']*')[^>]*>([\s\S]*?)<\//i)?.[1]
        || "Stream"
      );
      const metadata = {};
      for (const pair of card.matchAll(/<(span|div)\b[^>]*class\s*=\s*(?:"[^"]*\b(?:ep2-meta-label|meta-label)\b[^"]*"|'[^']*\b(?:ep2-meta-label|meta-label)\b[^']*')[^>]*>([\s\S]*?)<\/\1>\s*<(span|div)\b[^>]*class\s*=\s*(?:"[^"]*\b(?:ep2-meta-value|meta-value)\b[^"]*"|'[^']*\b(?:ep2-meta-value|meta-value)\b[^']*')[^>]*>([\s\S]*?)<\/\3>/gi)) {
        metadata[stripHtml(pair[2]).toLowerCase()] = stripHtml(pair[4]).replace(/^[^A-Za-z0-9]+/, "");
      }
      const watchUrl = new URL(attr(stream[0], "href"), catalogItem.url).toString();
      return {
        releaseIndex,
        label: [variant, metadata.subs, metadata.audio].filter(Boolean).join(" · ") || `Stream ${releaseIndex + 1}`,
        variant,
        format: metadata.format || "",
        size: metadata.size || "",
        subtitles: metadata.subs || "",
        audio: metadata.audio || "",
        watchUrl,
        embeds: []
      };
    });
    const screenshots = gallery.episodeGallery(pageImages, sourceOptions, number);
    return {
      episode: number,
      number,
      title: `Episode ${number}`,
      image: screenshots[0] || catalogItem.banner || parsedImage,
      screenshots,
      ...(screenshots.length ? {} : { galleryStatus: "unavailable" }),
      sourceOptions,
      locked: !sourceOptions.length
    };
  });

  const screenshots = uniqueImages(episodes.flatMap((episode) => episode.screenshots || []));
  const titleArtwork = bestArtwork(parsedImage, catalogItem.mainWallpaper, catalogItem.image, screenshots[0]);
  const backgroundArtwork = bestArtwork(screenshots[0], catalogItem.highQualityBackground, catalogItem.backdrop, catalogItem.banner, titleArtwork);
  return {
    ...catalogItem,
    image: titleArtwork,
    mainWallpaper: titleArtwork,
    banner: backgroundArtwork,
    poster: titleArtwork,
    cover: titleArtwork,
    thumbnail: titleArtwork,
    coverImage: titleArtwork,
    backdrop: backgroundArtwork,
    highQualityBackground: backgroundArtwork,
    adultBackground: backgroundArtwork,
    underHentaiBackdrop: backgroundArtwork,
    screenshots,
    images: {
      poster: titleArtwork,
      cover: titleArtwork,
      thumbnail: titleArtwork,
      banner: backgroundArtwork,
      backdrop: backgroundArtwork
    },
    episodeCount: episodes.length || catalogItem.episodeCount || 0,
    episodes
  };
}

function hasPlayableEmbed(sourceOption = {}) {
  return Array.isArray(sourceOption.embeds) && sourceOption.embeds.some(isSupportedUnderHentaiEmbed);
}

function needsDetailRefresh(catalogItem = {}, detail = null) {
  if (!detail) return true;
  const episodes = Array.isArray(detail.episodes) ? detail.episodes : [];
  const expectedEpisodes = Math.max(0, Number(catalogItem.episodeCount || 0));
  const expectedReleases = Math.max(0, Number(catalogItem.releaseCount || 0));
  const actualReleases = episodes.reduce((count, episode) =>
    count + (Array.isArray(episode.sourceOptions) ? episode.sourceOptions.length : 0), 0);
  if (expectedEpisodes && episodes.length < expectedEpisodes) return true;
  if (expectedReleases && actualReleases < expectedReleases) return true;
  return episodes.some((episode) =>
    !Array.isArray(episode.sourceOptions) ||
    !episode.sourceOptions.length ||
    episode.sourceOptions.some((source) => !String(source.watchUrl || "").includes("/watch/?"))
  );
}

async function main() {
  const catalog = JSON.parse(await readFile(CATALOG, "utf8"));
  const items = Array.isArray(catalog.items) ? catalog.items : [];
  let existing = { items: [] };
  try {
    existing = JSON.parse(await readFile(OUTPUT, "utf8"));
  } catch {
    // First build.
  }
  const existingBySlug = new Map((existing.items || []).map((item) => [item.slug, item]));
  const refreshAll = String(process.env.UNDERHENTAI_REFRESH_ALL_DETAILS || "") === "1";
  const itemsToRefresh = refreshAll || existingBySlug.size === 0
    ? items
    : items.filter((item) => {
      const previous = existingBySlug.get(item.slug);
      return Number(item.sourceOrder) < 24 || needsDetailRefresh(item, previous)
        || Date.parse(item.metadataCheckedAt) > Date.parse(previous.metadataCheckedAt || existing.generatedAt);
    });
  console.log(`Loading ${itemsToRefresh.length} detail pages for ${items.length} eligible titles.`);

  const parsed = await mapConcurrent(
    itemsToRefresh,
    TITLE_CONCURRENCY,
    async (item) => parseTitlePage(await fetchText(item.url), item),
    "Title pages"
  );
  throwIfUnavailable();
  const parsedBySlug = new Map(parsed.filter(Boolean).map((item) => [item.slug, item]));
  const observedAt = new Date().toISOString();
  const details = items
    .map((item) => {
      const detail = parsedBySlug.get(item.slug) || existingBySlug.get(item.slug);
      if (!detail) return null;
      const episodes = (detail.episodes || []).map(gallery.cleanSnapshotEpisode);
      // A second release or a new mirror of the same episode is not a premiere.
      const prior = new Map((existingBySlug.get(item.slug)?.episodes || [])
        .filter(ep => ep.sourceOptions?.length)
        .map(ep => [Number(ep.number || ep.episode), ep.firstAvailableAt]));
      for (const ep of episodes) {
        const number = Number(ep.number || ep.episode);
        if (!ep.sourceOptions?.length || !number) continue;
        const firstAvailableAt = prior.get(number) || (existingBySlug.size && !prior.has(number) ? observedAt : "");
        if (firstAvailableAt) ep.firstAvailableAt = firstAvailableAt;
      }
      const screenshots = uniqueImages(episodes.flatMap(episode => episode.screenshots));
      const titleArtwork = bestArtwork(
        item.mainWallpaper,
        item.image,
        detail.mainWallpaper,
        detail.image,
        detail.poster,
        screenshots[0]
      );
      const backgroundArtwork = bestArtwork(
        detail.highQualityBackground,
        detail.adultBackground,
        detail.backdrop,
        detail.banner,
        item.highQualityBackground,
        item.backdrop,
        item.banner,
        screenshots[0],
        titleArtwork
      );
      return {
        ...item,
        ...detail,
        episodes,
        image: titleArtwork,
        mainWallpaper: titleArtwork,
        poster: titleArtwork,
        cover: titleArtwork,
        thumbnail: titleArtwork,
        coverImage: titleArtwork,
        banner: backgroundArtwork,
        backdrop: backgroundArtwork,
        highQualityBackground: backgroundArtwork,
        adultBackground: backgroundArtwork,
        underHentaiBackdrop: backgroundArtwork,
        screenshots,
        images: {
          ...(detail.images || {}),
          poster: titleArtwork,
          cover: titleArtwork,
          thumbnail: titleArtwork,
          banner: backgroundArtwork,
          backdrop: backgroundArtwork
        }
      };
    })
    .filter(Boolean);
  const jobs = [];
  const sampledPages = sampleLuluWatchPages(existing);
  details.forEach((item) => {
    item.episodes.forEach((episode) => {
      episode.sourceOptions.forEach((sourceOption) => {
        if (!Array.isArray(sourceOption.embeds) || !sourceOption.embeds.length || sampledPages.has(sourceOption.watchUrl)) {
          jobs.push({ item, episode, sourceOption });
        }
      });
    });
  });
  console.log(`Resolving embeds for ${jobs.length} release routes.`);

async function resolveKrakenFiles(embedUrl) {
  return null;
}

  const hostReview = [];
  await mapConcurrent(
    jobs,
    WATCH_CONCURRENCY,
    async (job) => {
      try {
        const watchUrl = job.sourceOption.watchUrl;
        const watchHtml = await fetchText(watchUrl, { redirect: isWatchPage(watchUrl) ? "manual" : "follow" });
        hostReview.push(...unapprovedLuluPlayers(watchHtml, watchUrl));
        const embeds = parseUnderHentaiEmbeds(watchHtml, decodeHtml);
        job.sourceOption.embeds = embeds;
      } catch (error) {
        if (isAdultUpstreamUnavailable(error)) throw error;
        if (!Array.isArray(job.sourceOption.embeds)) {
          job.sourceOption.embeds = [];
        }
      }
      return job.sourceOption.embeds?.length || 0;
    },
    "Watch pages"
  );
  throwIfUnavailable();
  if (hostReview.length) {
    await writeHostReview(hostReview);
    console.warn("Unapproved host detected in the LuluStream player tab.");
    process.exitCode = REVIEW_EXIT;
    return;
  }

  const allSourceOptions = details.flatMap((item) => item.episodes.flatMap((episode) => episode.sourceOptions));
  const allEpisodes = details.flatMap((item) => item.episodes);
  const payload = {
    source: "UnderHentai",
    generatedAt: new Date().toISOString(),
    catalogGeneratedAt: catalog.generatedAt || null,
    count: details.length,
    releaseCount: allSourceOptions.length,
    playableReleaseCount: allSourceOptions.filter(hasPlayableEmbed).length,
    episodeCount: allEpisodes.length,
    playableEpisodeCount: allEpisodes.filter((episode) => episode.sourceOptions.some(hasPlayableEmbed)).length,
    items: details
  };
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  await Promise.all([OUTPUT, ANDROID_OUTPUT].map(async (output) => {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, serialized, "utf8");
  }));
  console.log(`Saved ${payload.count} titles and ${payload.playableEpisodeCount}/${payload.episodeCount} playable episodes to the web and Android catalogs.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = isAdultUpstreamUnavailable(error) ? 75 : 1;
});
