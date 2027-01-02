// Which code may run in the pages (script-src of the Content-Security-Policy).
//
// 'unsafe-inline' is gone: a piece of text that reaches the page with an onerror="" or a
// <script> in it can no longer run. What is written in our own pages is allowed by its
// hash, and of the public CDN only the exact files the app asks for.
// The nonce is for Cloudflare alone: it puts a script of its own in every page (its check
// for robots) and signs it with the nonce it reads in this header. Nothing of ours uses it.
//
// Any change inside an inline script changes its hash, so bump-asset-version.mjs runs this,
// and test-csp.mjs fails when the three places and the pages do not agree.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PAGES = ["index.html", "offline.html", "player/player.html"];
export const POLICY_FILES = ["vercel.json", "ops/cloudflare/gateway.mjs", "animetv-server.js", "android/app/src/main/assets/animetv-server.js"];
const CODE = ["client.js", "player/player.js", "player/mse-session.js", "player/player.html", "js/account.js", "js/player-page.js", "js/providers.js"];

export function inlineScripts(html) {
  return [...html.replace(/\r\n?/g, "\n").matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attributes, body]) => !/\bsrc\s*=/i.test(attributes) && !/\btype\s*=\s*["']?(?:text\/plain|application\/(?:ld\+)?json)/i.test(attributes) && body)
    .map(([, , body]) => body);
}

export function scriptPolicy(read = (name) => readFileSync(name, "utf8")) {
  const pages = PAGES.map(read);
  const hashes = new Set(pages.flatMap(inlineScripts).map((body) => `'sha256-${createHash("sha256").update(body).digest("base64")}'`));
  const files = new Set(CODE.filter((name) => existsSync(name)).flatMap((name) => read(name).match(/https:\/\/cdn\.jsdelivr\.net\/[^"'`\s)]+\.js\b/g) || []));
  const nonce = createHash("sha256").update(pages.join("\0")).digest("base64url").slice(0, 22);
  return ["script-src 'self'", `'nonce-${nonce}'`, ...hashes, ...[...files].sort(), "https://www.gstatic.com", "https://cdn.vercel-insights.com"].join(" ");
}

export function policyOf(text) {
  return text.match(/script-src 'self'[^;"]*/)?.[0].trim() || "";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const policy = scriptPolicy();
  for (const name of POLICY_FILES) {
    const before = readFileSync(name, "utf8");
    const after = before.replace(policyOf(before), () => policy);
    if (after !== before) { writeFileSync(name, after); console.log(`  script-src updated in ${name}`); }
  }
  console.log(policy);
}
