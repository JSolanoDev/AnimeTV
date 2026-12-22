// Google's REAL Cast SDK in a browser with no TV on the network: the button must
// be there, usable and explain itself; without the SDK it must not appear.
//   PLAYWRIGHT_MODULE=... CHECK_ORIGIN=... node scripts/browser-check-cast-button.mjs out-dir
import path from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href);
const origin = process.env.CHECK_ORIGIN || "http://localhost:4173";
const outDir = process.argv[2] || ".cache/v1072-check";
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const browser = await chromium.launch({ channel: "chrome" });
const url = `${origin}/player/player.html?src=%2Fplayer%2Fnone.mp4&type=mp4&title=Neutral`;
const look = (page) => page.evaluate(() => {
  document.querySelector(".art-video-player").classList.add("art-control-show");
  const node = document.querySelector("google-cast-launcher"); const box = node?.getBoundingClientRect();
  const state = window.cast?.framework?.CastContext.getInstance().getCastState() || "no SDK";
  return { state, width: box?.width || 0, top: Boolean(box?.width) && node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)), icon: Boolean(node?.shadowRoot?.querySelector("svg")) && getComputedStyle(node.shadowRoot.querySelector("path")).fill === "rgb(255, 255, 255)", right: box?.right, screen: innerWidth };
});
for (const [label, viewport] of [["desktop", { width: 1280, height: 720 }], ["phone", { width: 390, height: 844 }]]) {
  const page = await browser.newPage({ viewport });
  await page.goto(url);
  await page.waitForFunction(() => window.cast?.framework && document.querySelector(".art-control-chromecast.is-cast-available"), null, { timeout: 15000 }).catch(() => {});
  const seen = await look(page);
  check(`${label}: the Cast button is visible with no TV found`, seen.width > 15 && seen.top && seen.icon && seen.right <= seen.screen, JSON.stringify(seen));
  await page.screenshot({ path: `${outDir}/cast-button-${label}.png` });
  await page.evaluate(() => document.querySelector("google-cast-launcher").click());
  check(`${label}: pressing it says why nothing was found`, /No TV found/.test(await page.evaluate(() => document.querySelector(".art-notice-inner")?.textContent || "")));
  await page.close();
}
const blocked = await browser.newPage();
await blocked.route("**/www.gstatic.com/**", (route) => route.abort());
await blocked.goto(url);
await blocked.waitForSelector(".art-control-chromecast", { state: "attached" });
await blocked.waitForTimeout(1500);
check("where the browser cannot cast there is no dead button", (await look(blocked)).width === 0);
await browser.close();
process.exitCode = failed ? 1 : 0;
