// Sanity-checks vercel.json against the shape Vercel actually accepts.
//
// vercel.json is schema-validated by Vercel BEFORE the build runs, and it
// supports no comments. A single unknown property - a "_comment" key added to a
// headers entry to explain a caching decision - made the deployment fail
// instantly with status Error and duration "?", never reaching the build step.
// Nothing local caught it: the file was valid JSON, `npm run check` passed,
// `npm run vercel-build` passed, and the push succeeded. Production silently
// stayed on the previous release.
//
// That is the worst failure mode available here - a green local run and a dead
// deploy - so it gets a check.
//
// Run: node scripts/check-vercel-config.mjs   (part of `npm run check`)
import { readFileSync, existsSync } from "node:fs";

const FILE = "vercel.json";

// Properties Vercel allows on each entry of these arrays.
const ENTRY_KEYS = {
  headers: ["source", "headers", "has", "missing"],
  rewrites: ["source", "destination", "has", "missing"],
  redirects: ["source", "destination", "permanent", "statusCode", "has", "missing"]
};

const TOP_LEVEL_KEYS = [
  "$schema", "version", "framework", "buildCommand", "devCommand", "installCommand",
  "ignoreCommand", "outputDirectory", "public", "regions", "functions", "routes",
  "rewrites", "redirects", "headers", "cleanUrls", "trailingSlash", "crons", "images",
  "git", "github"
];

if (!existsSync(FILE)) {
  console.log(`  SKIP  ${FILE} not found`);
  process.exit(0);
}

let config;
try {
  config = JSON.parse(readFileSync(FILE, "utf8"));
} catch (error) {
  console.log(`  FAIL  ${FILE} is not valid JSON: ${error.message}`);
  console.log("\nvercel.json check FAILED.\n");
  process.exit(1);
}

let failed = 0;

for (const key of Object.keys(config)) {
  if (!TOP_LEVEL_KEYS.includes(key)) {
    failed++;
    console.log(`  FAIL  unknown top-level key "${key}" - Vercel rejects the config before building`);
  }
}

for (const [section, allowed] of Object.entries(ENTRY_KEYS)) {
  const entries = config[section];
  if (!Array.isArray(entries)) continue;
  entries.forEach((entry, index) => {
    for (const key of Object.keys(entry)) {
      if (allowed.includes(key)) continue;
      failed++;
      const where = entry.source ? ` (source: ${entry.source})` : "";
      console.log(`  FAIL  ${section}[${index}] has unsupported key "${key}"${where}`);
      if (key.startsWith("_") || /comment|note|todo/i.test(key)) {
        console.log("        vercel.json supports NO comments. Put the explanation in the code it describes.");
      }
    }
    if (section === "headers" && Array.isArray(entry.headers)) {
      entry.headers.forEach((h, hi) => {
        const bad = Object.keys(h).filter((k) => !["key", "value"].includes(k));
        if (bad.length) {
          failed++;
          console.log(`  FAIL  headers[${index}].headers[${hi}] has unsupported key(s): ${bad.join(", ")}`);
        }
      });
    }
  });
}

if (failed) {
  console.log(`\nvercel.json check FAILED (${failed} problem${failed === 1 ? "" : "s"}).`);
  console.log("Vercel validates this file before building; an invalid key fails the deploy with no build log.\n");
  process.exit(1);
}
console.log(`  PASS  ${FILE} keys are all supported by Vercel`);

const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
const standardBuild = String(packageJson.scripts?.build || "").trim();
const reservedBuild = String(packageJson.scripts?.["vercel-build"] || "").trim();
const configuredBuild = String(config.buildCommand || "").trim();
if (!standardBuild || config.buildCommand === "") {
  console.log("  FAIL  a standard build script is required for clean Git deployments");
  console.log("        Without it Vercel selects raw root files before dist exists.");
  process.exit(1);
}
if (reservedBuild && reservedBuild !== `${standardBuild} --if-needed`) {
  console.log("  FAIL  the reserved vercel-build hook must reuse verified static output");
  process.exit(1);
}
if (packageJson.scripts?.["now-build"]) {
  console.log("  FAIL  now-build can cause the API builder to rebuild static output");
  process.exit(1);
}
if (reservedBuild && /(?:^|\s)npm\s+run\s+vercel-build(?:\s|$)/i.test(configuredBuild)) {
  console.log("  FAIL  buildCommand repeats the reserved vercel-build lifecycle script");
  console.log("        Vercel runs both, and the second build can delete dist while the first is uploading it.");
  process.exit(1);
}
console.log("  PASS  clean Git deployments select a build; repeated hooks only reuse verified output");

const adultPortraitMap = "scraper/adult_portrait_map.json";
const serverlessEntry = readFileSync("api/[...path].js", "utf8");
const vercelIgnore = existsSync(".vercelignore") ? readFileSync(".vercelignore", "utf8") : "";
if (!existsSync(adultPortraitMap) || !serverlessEntry.includes("adult_portrait_map.json")) {
  console.log("  FAIL  the adult portrait map must be traced into the serverless bundle");
  process.exit(1);
}
if (vercelIgnore.split(/\r?\n/).some((line) => line.trim() === adultPortraitMap)) {
  console.log("  FAIL  .vercelignore excludes the production adult portrait map");
  process.exit(1);
}
console.log("  PASS  the adult portrait map is included in the serverless bundle");

const animeYTProvider = "lib/animeyt-provider.cjs";
const animeYTIndex = "scraper/animeyt-index.json";
const ignoredPaths = new Set(vercelIgnore.split(/\r?\n/).map(line => line.trim()));
const includeFiles = String(config.functions?.["api/**/*.js"]?.includeFiles || "");
if (!existsSync(animeYTProvider) || !existsSync(animeYTIndex)
  || !packageJson.dependencies?.parse5 || !includeFiles.includes("lib/**")) {
  console.log("  FAIL  the AnimeYT provider, index and HTML parser dependency must be included in the API bundle");
  process.exit(1);
}
for (const path of [animeYTProvider, animeYTIndex]) {
  const parent = path.split("/")[0];
  if ([parent, `${parent}/`, `${parent}/*`, `${parent}/**`, path].some(pattern => ignoredPaths.has(pattern))) {
    console.log(`  FAIL  .vercelignore excludes the required API file ${path}`);
    process.exit(1);
  }
}
console.log("  PASS  the AnimeYT provider and index are included in the API deployment");

const catalogHeaderEntry = (config.headers || []).find((entry) => entry.source === "/api/catalog");
const catalogHeaders = new Map((catalogHeaderEntry?.headers || []).map((entry) => [entry.key.toLowerCase(), entry.value]));
const catalogCacheControl = catalogHeaders.get("cache-control") || "";
if (!/\bs-maxage=\d+\b/.test(catalogCacheControl) || !/\bstale-while-revalidate=\d+\b/.test(catalogCacheControl)) {
  console.log("  FAIL  /api/catalog must use shared CDN caching with stale-while-revalidate");
  process.exit(1);
}
if ((catalogHeaders.get("vary") || "").toLowerCase() !== "accept-encoding") {
  console.log("  FAIL  /api/catalog must vary cached responses by Accept-Encoding");
  process.exit(1);
}
console.log("  PASS  /api/catalog has shared compression-aware CDN caching");
