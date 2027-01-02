// The remote of a TV: where each arrow goes, what Back closes, and which names are shown whole.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";

const code = readFileSync(new URL("../js/tv.js", import.meta.url), "utf8");
const part = (name) => {
  const start = code.search(new RegExp(`^function ${name}\\(`, "m"));
  assert.ok(start >= 0, `js/tv.js has ${name}`);
  return code.slice(start, code.indexOf("\n}", start) + 2);
};
const load = (names, globals = {}) => vm.runInNewContext(`${names.map(part).join("\n")}\n({${names.join(",")}})`, globals);
const box = (id, left, top, width = 100, height = 100) =>
  ({ id, box: { left, top, width, height, right: left + width, bottom: top + height } });

test("an arrow goes to the nearest thing in that direction", () => {
  const { tvNext } = load(["tvNext"]);
  const at = box("at", 200, 100);
  const all = [box("left", 80, 100), box("right", 320, 100), box("far right", 440, 100), box("below", 200, 220), box("two below", 200, 340), box("out of sight", 1400, 220)];
  const next = (direction) => tvNext(at, direction, all, 960)?.id;
  assert.equal(next("left"), "left");
  assert.equal(next("right"), "right");
  assert.equal(next("down"), "below");
  assert.equal(next("up"), undefined);
});

test("down takes the closest row, even when it only has something further to the side", () => {
  const { tvNext } = load(["tvNext"]);
  const from = box("from", 600, 100);
  assert.equal(tvNext(from, "down", [box("aside", 48, 220), box("under", 600, 500)], 960).id, "aside");
});

test("the name bar is for titles that do not fit, and never under a panel", () => {
  const overlay = { hidden: true };
  const { cutName } = load(["cutName"], { overlay });
  const card = (scrollHeight) => ({ querySelector: (selector) => selector.startsWith(".show-title")
    ? { scrollHeight, clientHeight: 40, scrollWidth: 100, clientWidth: 100, textContent: " A very long name " }
    : { textContent: "TV \n 2026" } });
  assert.equal(cutName(card(40)), null);
  assert.deepEqual({ ...cutName(card(60)) }, { name: "A very long name", note: "TV 2026" });
  overlay.hidden = false;
  assert.equal(cutName(card(60)), null);
});

test("Back closes an open list first, then the seasons, and only then the page", () => {
  const calls = [];
  const list = { nextSibling: "next", parentNode: { insertBefore: (node, place) => calls.push(["back in", node === list, place]) }, remove: () => calls.push(["out"]) };
  const seasons = { click: () => calls.push(["seasons"]) };
  let open = list;
  let grid = true;
  const overlay = { hidden: false };
  const document = { querySelector: (selector) => selector === "select:open" ? open
    : selector.includes("season-card-grid") ? grid
      : selector.includes("data-season-toggle") ? seasons : null };
  const { closeTvLayer } = load(["closeTvLayer"], { document, overlay, CSS: { supports: () => true }, focusElement: () => calls.push(["focus"]) });
  assert.equal(closeTvLayer(), true);
  assert.deepEqual(calls, [["out"], ["back in", true, "next"], ["focus"]]);
  calls.length = 0;
  open = null;
  assert.equal(closeTvLayer(), true);
  assert.deepEqual(calls, [["seasons"], ["focus"]]);
  grid = null;
  assert.equal(closeTvLayer(), false);
});
