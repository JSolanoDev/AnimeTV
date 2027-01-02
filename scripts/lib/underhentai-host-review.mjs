import parser from "../../lib/html.cjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import embeds from "../../lib/underhentai-embeds.cjs";

export const REVIEW_FILE = "artifacts/adult-embed-host-review.json";
export const REVIEW_CODE = "ADULT_EMBED_HOST_REVIEW_REQUIRED";
export const REVIEW_EXIT = 76;

export function isWatchPage(value) {
  try {
    const url = new URL(value);
    return ["https://www.underhentai.net", "https://underhentai.net"].includes(url.origin)
      && url.pathname === "/watch/" && !url.username && !url.password;
  } catch { return false; }
}

export function readLuluPlayer(html, watchUrl) {
  if (!isWatchPage(watchUrl)) return [];
  const $ = parser.load(html);
  const candidates = new Map();
  for (const frame of $(".watch-panel .tab-content #lls.tab-pane iframe[allowfullscreen]")) {
    try {
      const embed = new URL($(frame).attr("src"), watchUrl);
      const host = embeds.luluAliasHost(embed.hostname);
      if (!host || embed.origin === new URL(watchUrl).origin || embed.protocol !== "https:"
          || embed.username || embed.password || embed.port) continue;
      const urls = candidates.get(host) || new Set();
      urls.add(embed.href);
      candidates.set(host, urls);
    } catch { /* Ignore malformed frames. */ }
  }
  return [...candidates].flatMap(([host, urls]) => [...urls].map(embedUrl => ({ host, watchUrl, embedUrl })));
}

export function unapprovedLuluPlayers(html, watchUrl) {
  const candidates = readLuluPlayer(html, watchUrl);
  if (candidates.some(candidate => embeds.isLuluStreamHost(candidate.host))) return [];
  return candidates.filter(candidate => !embeds.isSupportedUnderHentaiEmbed(candidate.embedUrl));
}

export function sampleLuluWatchPages(details) {
  const pages = new Set();
  for (const item of details.items || []) {
    const source = (item.episodes || []).flatMap(episode => episode.sourceOptions || [])
      .find(option => isWatchPage(option.watchUrl) && option.embeds?.some(embeds.isLuluStreamEmbed));
    if (source) pages.add(source.watchUrl);
    if (pages.size >= 2) break;
  }
  return pages;
}

export function validHostReview(sample) {
  if (!sample || sample.host !== embeds.luluAliasHost(sample.host) || !sample.host || !isWatchPage(sample.watchUrl)) return false;
  try {
    const embed = new URL(sample.embedUrl);
    return embed.protocol === "https:" && !embed.username && !embed.password && !embed.port
      && embeds.luluAliasHost(embed.hostname) === sample.host;
  } catch { return false; }
}

export async function readHostReview(root, file = REVIEW_FILE) {
  const report = JSON.parse(await readFile(resolve(root, file), "utf8"));
  if (!Array.isArray(report) || !report.length || !report.every(validHostReview)
      || new Set(report.map(sample => sample.host)).size !== report.length) {
    throw new Error("Playback host review record is invalid.");
  }
  return report;
}

export async function writeHostReview(samples, root = process.cwd()) {
  const report = [...new Map(samples.map(sample => [sample.host, sample])).values()]
    .sort((a, b) => a.host.localeCompare(b.host));
  const path = resolve(root, REVIEW_FILE);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(report) + "\n", { mode: 0o600 });
}
