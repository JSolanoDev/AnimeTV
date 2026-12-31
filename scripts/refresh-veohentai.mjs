import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import provider from "../lib/veohentai.cjs";

const web = new URL("../scraper/veohentai_catalog.json", import.meta.url);
const android = new URL("../android/app/src/main/assets/scraper/veohentai_catalog.json", import.meta.url);
const previous = JSON.parse(await readFile(web, "utf8"));

async function readPage(path) {
  try {
    return await provider.readPage(path);
  } catch (error) {
    if (/HTTP 4(?!29)/.test(error.message)) throw error;
    await delay(5000);
    return provider.readPage(path);
  }
}

const snapshot = await provider.loadCatalog(readPage, previous, {
  fullListing: process.argv.includes("--full") || !previous.items.some(item => item.episodes.some(ep => ep.backdrop))
});
const episodeCount = rows => rows.reduce((sum, row) => sum + row.episodes.length, 0);
const count = episodeCount(snapshot.items);
const unique = new Set(snapshot.items.flatMap(row => row.episodes.map(ep => ep.slug)));
if (!count || unique.size !== count || snapshot.items.some(row => !row.episodes.length)) {
  throw new Error("Incomplete or overlapping episode index. Keeping the last catalog.");
}
if (snapshot.items.length < previous.items.length * 0.95 || count < episodeCount(previous.items) * 0.95) {
  throw new Error("Unexpectedly small VeoHentai response. Keeping the last catalog.");
}

const changed = !isDeepStrictEqual(previous.items, snapshot.items);
console.log("VeoHentai: %d titles, %d episodes, %s.", snapshot.items.length, count, changed ? "updated" : "unchanged");
if (changed) {
  const body = JSON.stringify(snapshot, null, 2) + "\n";
  await Promise.all([writeFile(web, body), writeFile(android, body)]);
}

