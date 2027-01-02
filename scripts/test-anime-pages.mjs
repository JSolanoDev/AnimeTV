import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { animePage, describeAnime, shardPath } from "../ops/cloudflare/anime-page.mjs";
import { animePageTitle, appSlugify, buildAnimePages, plainText } from "./build-anime-pages.mjs";

const INDEX = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const row = (id, title, extra = {}) => ({ id, title, type: "TV", sourcePlayableEpisodeCount: 12, totalEpisodes: 12, ...extra });
const PAGES = buildAnimePages({ items: [
  row("a", "Frieren"), row("b", "No episodes", { sourcePlayableEpisodeCount: 0 }),
  row("c", "Not for everyone", { genres: ["Hentai"] }), row("d", "Frieren"), row("e", 'The "<b>" & others')
] }, { entries: { a: { tmdbBackdrop: "https://image.tmdb.org/t/p/original/x.jpg",
  meta: { romajiTitle: "Sousou no Frieren", englishTitle: "Frieren: Beyond Journey's End", year: 2023, episodes: 28, genres: ["Fantasy"], description: "An elf.<br><br>A <i>long</i> trip." } } } });

function assets({ facts = true } = {}) {
  const asked = [];
  return { asked, fetch: async (request) => {
    const path = new URL(request.url).pathname;
    asked.push(path);
    if (path.startsWith("/seo/") && facts) {
      return Response.json(Object.fromEntries([...PAGES].filter(([slug]) => shardPath(slug) === path)));
    }
    return new Response(INDEX, { headers: { "Content-Type": "text/html" } });
  } };
}
const ask = (path, init) => new Request(`https://zenkaitv.com${path}`, init);

test("the catalog gives one page to each anime that can be watched, and none to adult titles", () => {
  assert.deepEqual([...PAGES.keys()], ["sousou-no-frieren", "frieren", "the-b-and-others"]);
  const page = PAGES.get("sousou-no-frieren");
  assert.equal(page.title, "Watch Sousou no Frieren (Frieren: Beyond Journey's End) - ZenkaiTV");
  assert.equal(page.description, "An elf. A long trip.");
  assert.equal(page.image, "https://image.tmdb.org/t/p/w1280/x.jpg");
});

test("an anime's page leaves with its own title, address, picture and facts, and the whole app", async () => {
  const response = await animePage(ask("/anime/sousou-no-frieren"), assets());
  const html = await response.text();
  assert.equal(html.match(/<title>/g).length, 1);
  assert.match(html, /<title>Watch Sousou no Frieren \(Frieren: Beyond Journey's End\) - ZenkaiTV<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/zenkaitv\.com\/anime\/sousou-no-frieren">/);
  assert.match(html, /property="og:image" content="https:\/\/image\.tmdb\.org\/t\/p\/w1280\/x\.jpg"/);
  assert.match(html, /property="og:type" content="video\.tv_show"/);
  const data = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
  assert.equal(data["@type"], "TVSeries");
  assert.equal(data.numberOfEpisodes, 28);
  assert.match(html, /<script defer src="client\.js/);
  const again = await animePage(ask("/anime/sousou-no-frieren", { headers: { "If-None-Match": response.headers.get("etag") } }), assets());
  assert.equal(again.status, 304);
});

test("an episode names itself and points to its anime", async () => {
  const html = await (await animePage(ask("/watch/sousou-no-frieren/s1-part-2-e7"), assets())).text();
  assert.match(html, /<title>Sousou no Frieren Episode 7 - ZenkaiTV<\/title>/);
  assert.match(html, /rel="canonical" href="https:\/\/zenkaitv\.com\/anime\/sousou-no-frieren"/);
});

test("a name cannot break out of the page", () => {
  const html = describeAnime(INDEX, { slug: "x", name: '</script><script>alert(1)</script>"$&', title: '"><img src=x>', description: "</noscript><b>" }, { origin: "https://zenkaitv.com" });
  assert.doesNotMatch(html, /<script>alert|<img src=x>|<\/noscript><b>/);
});

test("anything else is answered by the plain app", async () => {
  for (const path of ["/", "/browse", "/anime/", "/anime/player/player.html", "/anime/Not%20A%20Slug", "/anime/constructor", "/anime/unknown-anime"]) {
    assert.equal(await animePage(ask(path), assets()), null, path);
  }
  assert.equal(await animePage(ask("/anime/sousou-no-frieren"), assets({ facts: false })), null);
  assert.equal(await animePage(ask("/anime/sousou-no-frieren"), { fetch: async () => { throw new Error("down"); } }), null);
  assert.equal(await animePage(ask("/anime/sousou-no-frieren", { method: "POST" }), assets()), null);
});

test("the app keeps the same title and address once it runs", () => {
  const source = readFileSync(new URL("../js/routes.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const cut = (name, next) => source.slice(source.indexOf(`function ${name}(`), source.indexOf(`function ${next}(`));
  const context = vm.createContext({});
  vm.runInContext(cut("showPageTitle", "setPageAddress").replace(/\n\/\/ One address[\s\S]*$/, ""), context);
  for (const [name, alt] of [["Sousou no Frieren", "Frieren: Beyond Journey's End"], ["A".repeat(50), "B".repeat(30)], ["Naruto", ""]]) {
    assert.equal(context.showPageTitle({ romajiTitle: name, englishTitle: alt }, name), animePageTitle(name, alt));
  }
  const long = "word ".repeat(80);
  assert.equal(context.shortDescription(long), plainText(long, 155));
  assert.equal(appSlugify()("Demons' Crest & Co."), "demons-crest-and-co");
});
