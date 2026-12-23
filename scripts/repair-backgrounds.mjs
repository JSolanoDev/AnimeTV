// Replaces a title's saved background only when it is provably bad: deleted at
// the CDN, or too small to fill a screen without looking blurry. Good artwork is
// never touched, and nothing is written unless a better image is found.
//
// The replacement is the background TMDB lists today for the SAME saved TMDB id,
// measured before use. There is no title search, so it cannot pick another anime.
//
//   node scripts/repair-backgrounds.mjs [--ids a,b] [--base https://zenkaitv.com]
// Without --ids it checks recently released titles, a slice of them per hour.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const { verifiedCarouselArtwork } = createRequire(import.meta.url)("../js/utils.js");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMDB_IMG = "https://image.tmdb.org/t/p/original";
const HEADER_BYTES = 256 * 1024;
const RECENT_MS = 14 * 24 * 60 * 60 * 1000;
export const CHECKS_PER_RUN = 30;

export const backgroundIsSharp = (size) => Boolean(size) && size.width >= 1440
  && size.width / size.height >= 1.35 && size.width / size.height <= 2.6;

// Recent titles, a different slice each hour. Stateless, so a run that finds
// nothing wrong changes no file and causes no deploy.
export function selectBackgroundChecks(rows, entries, now = Date.now(), limit = CHECKS_PER_RUN) {
  const ids = rows.filter((row) => {
    const age = now - Date.parse(row.lastEpisodeAt || "");
    const art = entries[row.id];
    return age >= 0 && age <= RECENT_MS && art?.tmdbId && String(art.tmdbBackdrop || "").startsWith(`${TMDB_IMG}/`);
  }).map((row) => row.id).sort();
  if (ids.length <= limit) return ids;
  const slices = Math.ceil(ids.length / limit);
  const slice = Math.floor(now / 3600000) % slices;
  return ids.slice(slice * limit, (slice + 1) * limit);
}

// { width, height }, "gone" when the CDN no longer has the file, or null when it
// could not be measured - which is never treated as a reason to replace it.
export async function measureBackground(url, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let response;
  try {
    response = await fetchImpl(url, { signal: controller.signal, redirect: "error",
      headers: { Accept: "image/*", Range: `bytes=0-${HEADER_BYTES - 1}`, "User-Agent": "ZenkaiTV-catalog-artwork/1.0" } });
    // TMDB's CDN answers 403 for a deleted image. A block looks the same, but then
    // the replacement cannot be measured either and nothing changes.
    if ([403, 404, 410].includes(response.status)) return "gone";
    if (!response.ok || !response.body) return null;
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      chunks.push(Buffer.from(chunk));
      bytes += chunk.byteLength;
      if (bytes >= HEADER_BYTES) break;
    }
    const { width, height } = await sharp(Buffer.concat(chunks), { failOn: "none" }).metadata();
    return width && height ? { width, height } : null;
  } catch { return null; } finally {
    clearTimeout(timer);
    controller.abort();
    await response?.body?.cancel().catch(() => {});
  }
}

async function currentBackground(art, { base, fetchImpl }) {
  const read = async (route) => {
    const response = await fetchImpl(`${base}/api/tmdb/${route}`,
      { signal: AbortSignal.timeout(20000), headers: { Accept: "application/json" } });
    return response.ok ? response.json() : null;
  };
  const names = (show) => [show?.name, show?.original_name].filter(Boolean);
  // Films and series are numbered separately, so the name has to agree as well.
  const matches = (show) => Number(show?.id) === Number(art.tmdbId) && names(show).includes(art.matchedName);
  const show = (await read(`tv?id=${art.tmdbId}`))?.show;
  if (matches(show)) return show.backdrop_path || "";
  const films = (await read(`search?type=movie&q=${encodeURIComponent(art.matchedName || "")}`))?.results || [];
  return films.find(matches)?.backdrop_path || "";
}

export async function repairBackgrounds({ entries, rows = [], ids, base = "https://zenkaitv.com", fetchImpl = fetch }) {
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const sizes = new Map();
  const measure = (url) => {
    if (!sizes.has(url)) sizes.set(url, measureBackground(url, fetchImpl));
    return sizes.get(url);
  };
  const report = [];
  for (const id of ids) {
    const art = entries[id];
    const old = art?.tmdbBackdrop;
    if (!old || !art.tmdbId) continue;
    const before = await measure(old);
    if (before === null || backgroundIsSharp(before)) continue;
    const found = await currentBackground(art, { base, fetchImpl }).catch(() => "");
    const url = /^\/[\w-]+\.(?:jpg|png)$/.test(found) ? `${TMDB_IMG}${found}` : "";
    const after = url && url !== old ? await measure(url) : null;
    const proof = after && after !== "gone" ? { version: 1, url, ...after } : null;
    const from = before === "gone" ? "deleted" : `${before.width}x${before.height}`;
    if (!proof || !verifiedCarouselArtwork(proof, url)) { report.push({ id, from, to: "" }); continue; }
    art.tmdbBackdrop = url;
    art.carouselArtwork = proof;
    art.carouselArtworkCheckedAt = new Date().toISOString();
    art.carouselArtworkCheckedUrl = url;
    const row = rowsById.get(id);
    for (const field of ["tmdbBackdrop", "highQualityBackground", "banner", "backdrop"]) {
      if (row?.[field] === old) row[field] = url;
    }
    report.push({ id, from, to: `${after.width}x${after.height}` });
  }
  return report;
}

export async function repairBackgroundFiles({ rootDir = ROOT, ids, base, fetchImpl } = {}) {
  const mapPath = path.join(rootDir, "scraper/artwork-map.json");
  const catalogPath = path.join(rootDir, "scraper/anime_metadata.json");
  const catalogText = fs.readFileSync(catalogPath, "utf8");
  const map = JSON.parse(fs.readFileSync(mapPath, "utf8"));
  const catalog = JSON.parse(catalogText);
  const rows = catalog.items || [];
  const rowsBefore = JSON.stringify(rows);
  const report = await repairBackgrounds({ entries: map.entries, rows, base, fetchImpl,
    ids: ids || selectBackgroundChecks(rows, map.entries) });
  if (report.some((item) => item.to)) {
    const text = JSON.stringify(map);
    fs.writeFileSync(mapPath, text);
    fs.writeFileSync(path.join(rootDir, "android/app/src/main/assets/scraper/artwork-map.json"), text);
    if (JSON.stringify(rows) !== rowsBefore) {
      fs.writeFileSync(catalogPath, /^\{\r?\n/.test(catalogText) ? `${JSON.stringify(catalog, null, 2)}\n` : `${JSON.stringify(catalog)}\n`);
    }
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const value = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
  const report = await repairBackgroundFiles({ base: value("--base"), ids: value("--ids")?.split(",").filter(Boolean) });
  for (const { id, from, to } of report) console.log(`${id}: ${from} -> ${to || "no better image, left as is"}`);
  console.log(`${report.filter((item) => item.to).length} backgrounds replaced.`);
}
