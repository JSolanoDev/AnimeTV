// The Coming Soon row only announces anime that are still to come and have a video.
// Run: node --test scripts/test-upcoming-trailers.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const { selectUpcomingTrailers, selectUpcomingReleases } = createRequire(import.meta.url)("../animetv-server.js");

const now = new Date("2027-01-15T12:00:00Z");
const show = (id, startDate, trailer = { id: "abcdefghijk", site: "youtube" }) => ({ id, startDate, trailer });
const ids = (media) => selectUpcomingTrailers(media, now).map((item) => item.id);

test("keeps what is still to come, in the order received", () => {
  assert.deepEqual(ids([
    show(1, { year: 2028 }), show(2, { year: 2027, month: 1, day: 15 }), show(3, { year: 2027 }),
    show(4, { year: 2027, month: 1 }), show(5, { year: 2027, month: 4, day: 3 })
  ]), [1, 2, 3, 4, 5]);
});

test("leaves out past dates, unknown dates and entries without a YouTube video", () => {
  assert.deepEqual(ids([
    show(1, { year: 2027, month: 1, day: 14 }), show(2, { year: 2026, month: 12 }), show(3, {}),
    show(4, { year: 2028 }, null), show(5, { year: 2028 }, { id: "abcdefghijk", site: "dailymotion" }),
    show(6, { year: 2028 }, { id: "../x", site: "youtube" })
  ]), []);
  assert.deepEqual(ids(null), []);
});

test("the calendar sorts by date and never invents the missing part", () => {
  const rows = selectUpcomingReleases([
    { ...show(1, { year: 2027 }), title: { romaji: "A" }, season: "SUMMER", seasonYear: 2027 },
    { ...show(2, { year: 2027, month: 4 }), title: { romaji: "B" } },
    { ...show(3, { year: 2027, month: 4, day: 3 }, null), title: { romaji: "C", english: "See" } },
    { ...show(3, { year: 2027, month: 4, day: 3 }, null), title: { romaji: "C" } },
    { ...show(4, { year: 2027, month: 1, day: 2 }), title: { romaji: "Past" } },
    { ...show(5, { year: 2028, month: 1, day: 2 }), title: { romaji: "D" } }
  ], now);
  assert.deepEqual(rows.map((row) => [row.anilistId, row.date, row.season]),
    [[3, "2027-04-03", ""], [2, "2027-04", ""], [1, "2027", "SUMMER"], [5, "2028-01-02", ""]]);
  assert.equal(rows[0].title, "See");
  assert.equal(rows[0].trailerId, "");
});

test("a card shows the season apart from the name", () => {
  const context = vm.createContext({});
  vm.runInContext(readFileSync("js/utils.js", "utf8"), context);
  const split = (title, language) => Object.values(context.splitCardTitle(title, language)).join("|");
  assert.equal(split("Yozakura-san Chi no Daisakusen 2nd Season Part 2"), "Yozakura-san Chi no Daisakusen|S2 Part 2");
  assert.equal(split("Arifureta Shokugyou de Sekai Saikyou Season 3", "es"), "Arifureta Shokugyou de Sekai Saikyou|Temporada 3");
  assert.equal(split("Aggressive Retsuko (ONA) 4th Season"), "Aggressive Retsuko|Season 4");
  assert.equal(split("Ao no Exorcist: Yuki no Hate-hen"), "Ao no Exorcist: Yuki no Hate-hen|");
  assert.equal(split("Season 2"), "Season 2|");
});
