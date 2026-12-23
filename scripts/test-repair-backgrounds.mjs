import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { repairBackgrounds, selectBackgroundChecks } from "./repair-backgrounds.mjs";

const IMG = "https://image.tmdb.org/t/p/original";
const picture = (width, height) => sharp({ create: { width, height, channels: 3, background: "#315d42" } }).jpeg().toBuffer();
const sizes = { "/good.jpg": [1920, 1080], "/other.jpg": [3840, 2160], "/small.jpg": [1351, 760], "/hd.jpg": [1280, 720], "/strip.jpg": [1900, 400] };
function net({ backdrop = "/other.jpg", name = "Neutral", films = [], down = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("/api/tmdb/tv")) return Response.json({ show: { id: 7, name, backdrop_path: backdrop } });
    if (url.includes("/api/tmdb/search")) return Response.json({ results: films });
    const file = url.slice(IMG.length);
    if (down.includes(file)) return new Response("busy", { status: 503 });
    return sizes[file] ? new Response(await picture(...sizes[file])) : new Response("denied", { status: 403 });
  };
  return { calls, fetchImpl };
}
const entry = (file) => ({ tmdbId: 7, matchedName: "Neutral", tmdbBackdrop: `${IMG}${file}` });
async function run(file, options) {
  const { calls, fetchImpl } = net(options);
  const entries = { a: entry(file) };
  const rows = [{ id: "a", banner: `${IMG}${file}`, poster: "poster.jpg" }];
  const report = await repairBackgrounds({ entries, rows, ids: ["a"], base: "https://site.test", fetchImpl });
  return { entries, rows, report, calls };
}

test("a good background is never touched or looked up again", async () => {
  const { entries, calls, report } = await run("/good.jpg");
  assert.deepEqual(entries.a, entry("/good.jpg"));
  assert.equal(calls.length, 1);
  assert.deepEqual(report, []);
});

test("a deleted or small background is replaced by the same title's current one", async () => {
  for (const file of ["/deleted.jpg", "/small.jpg"]) {
    const { entries, rows } = await run(file);
    assert.equal(entries.a.tmdbBackdrop, `${IMG}/other.jpg`);
    assert.deepEqual(entries.a.carouselArtwork, { version: 1, url: `${IMG}/other.jpg`, width: 3840, height: 2160 });
    assert.deepEqual(rows[0], { id: "a", banner: `${IMG}/other.jpg`, poster: "poster.jpg" });
  }
});

test("a small background stays when the alternative is not clearly better", async () => {
  for (const backdrop of ["/small.jpg", "/hd.jpg", "/strip.jpg", "/deleted.jpg", null, "https://elsewhere.test/x.jpg"]) {
    const { entries } = await run("/small.jpg", { backdrop });
    assert.deepEqual(entries.a, entry("/small.jpg"), String(backdrop));
  }
});

test("an unreachable CDN is not mistaken for a bad background", async () => {
  const { entries, calls } = await run("/good.jpg", { down: ["/good.jpg"] });
  assert.deepEqual(entries.a, entry("/good.jpg"));
  assert.equal(calls.length, 1);
});

test("another title that shares the number is refused, and a film is matched as a film", async () => {
  assert.deepEqual((await run("/small.jpg", { name: "Unrelated" })).entries.a, entry("/small.jpg"));
  const films = [{ id: 8, name: "Neutral", backdrop_path: "/good.jpg" }, { id: 7, name: "Neutral", backdrop_path: "/other.jpg" }];
  assert.equal((await run("/small.jpg", { name: "Unrelated", films })).entries.a.tmdbBackdrop, `${IMG}/other.jpg`);
});

test("hourly checks rotate through every recent title and skip old ones", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const rows = Array.from({ length: 70 }, (_, i) => ({ id: `t${i}`, lastEpisodeAt: "2026-12-20T00:00:00Z" }));
  rows.push({ id: "old", lastEpisodeAt: "2026-01-01T00:00:00Z" }, { id: "undated" });
  const entries = Object.fromEntries(rows.map((row) => [row.id, entry("/good.jpg")]));
  const seen = new Set();
  for (let hour = 0; hour < 3; hour += 1) {
    const ids = selectBackgroundChecks(rows, entries, now + hour * 3600000);
    assert.ok(ids.length <= 30);
    ids.forEach((id) => seen.add(id));
  }
  assert.equal(seen.size, 70);
  assert.ok(!seen.has("old") && !seen.has("undated"));
});
