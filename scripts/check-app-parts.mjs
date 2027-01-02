// client.js is split into parts (js/*.js) that share its global scope and load BEFORE it.
// That only works while a part just declares things: a statement that runs on load would
// reach for something client.js has not defined yet, and the app would open blank.
//
// Run: node scripts/check-app-parts.mjs   (part of `npm run check`)
import { existsSync, readFileSync } from "node:fs";
import { parse } from "acorn";

const client = readFileSync("client.js", "utf8");
const html = readFileSync("index.html", "utf8");
// Some parts are only asked for by the pages that use them (data-title-part).
const position = (file) => html.search(new RegExp(`<script (?:defer src|type="text/plain" data-title-part)="${file.replace(/[.]/g, "\\.")}\\?v=`));
const parts = [...client.matchAll(/^\/\/ @part (js\/[\w-]+\.js)\r?$/gm)].map((match) => match[1]);
const problems = [];

if (!parts.length) problems.push("client.js names no parts");
for (const file of parts) {
  if (!existsSync(file)) { problems.push(`${file} does not exist`); continue; }
  const at = position(file);
  if (at < 0 || at > position("client.js")) problems.push(`${file} must be loaded in index.html before client.js`);
  for (const node of parse(readFileSync(file, "utf8"), { ecmaVersion: "latest", sourceType: "script", locations: true }).body) {
    if (!/^(?:Function|Variable|Class)Declaration$/.test(node.type)) {
      problems.push(`${file}:${node.loc.start.line} runs when it loads; keep it in client.js`);
    }
  }
}

problems.forEach((problem) => console.log(`  FAIL  ${problem}`));
if (problems.length) process.exit(1);
console.log(`${parts.length} parts of client.js: declarations only, loaded before it.`);
