import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseReleases, attachReleaseCatalog } from "./lib/underhentai-releases.mjs";
import { createAdultFetcher, isAdultUpstreamUnavailable } from "./lib/adult-upstream.mjs";

const OUTPUTS = ["scraper/underhentai_releases.json", "android/app/src/main/assets/scraper/underhentai_releases.json"];
const currentYear = new Date().getUTCFullYear();
const readJson = path => readFile(path, "utf8").then(JSON.parse);
const previous = await readJson(OUTPUTS[0]).catch(() => ({ years: {} }));
const catalog = await readJson("scraper/underhentai_catalog.json");
const details = await readJson("scraper/underhentai_details.json");
const { fetchText, throwIfUnavailable } = createAdultFetcher({
  headers: { "User-Agent": "ZenkaiTVReleaseCalendar/1.0", Accept: "text/html" }, timeoutMs: 25000
});

async function fetchYear(year) {
  const parsed = parseReleases(await fetchText(`https://www.underhentai.net/releases/${year}/`), year);
  if (!parsed.entries.length) throw new Error(`Release year ${year} returned no dated episodes; retaining the saved calendar.`);
  return parsed;
}

async function main() {
  const latest = await fetchYear(currentYear);
  const firstYear = Math.max(2012, Math.min(...latest.years));
  const lastYear = Math.min(currentYear + 1, Math.max(...latest.years));
  const years = { ...previous.years, [currentYear]: latest.entries };
  for (let year = firstYear; year <= lastYear; year++) {
    if (year === currentYear || (!process.argv.includes("--all") && years[year]?.length && year < currentYear - 1)) continue;
    await new Promise(resolve => setTimeout(resolve, 600));
    try {
      years[year] = (await fetchYear(year)).entries;
    } catch (error) {
      if (isAdultUpstreamUnavailable(error) || !years[year]?.length) throw error;
      console.warn(error.message);
    }
  }
  throwIfUnavailable();
  for (const year of Object.keys(years)) years[year] = attachReleaseCatalog(years[year], catalog.items, details.items);
  const additions = details.items.flatMap(item => (item.episodes || [])
    .filter(ep => ep.firstAvailableAt && ep.sourceOptions?.length)
    .map(ep => ({ slug: item.slug, episode: Number(ep.number || ep.episode), date: ep.firstAvailableAt })));
  const payload = { source: "UnderHentai", generatedAt: new Date().toISOString(), years,
    ...(additions.length ? { additions } : {}) };
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  for (const output of OUTPUTS) {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, body);
  }
  console.log(`Saved ${Object.values(years).reduce((sum, entries) => sum + entries.length, 0)} release dates across ${Object.keys(years).length} years to web and Android.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = isAdultUpstreamUnavailable(error) ? 75 : 1;
});
