// lib/html.cjs: what the providers ask of a page, and a page made to hurt.
import test from "node:test";
import assert from "node:assert/strict";
import html from "../lib/html.cjs";

test("reads text, attributes and relatives as the providers expect", () => {
  const $ = html.load(`<main><a class="card" href="/serie/x?a=1&amp;b=2"> Title <span>12</span></a>
    <section id="p"><video><source src="a.mp4"><source></video></section>
    <template><i data-row="1">in</i></template><script>const a = "<b>";</script><script src="x"></script></main>`);
  const link = $('a[href^="/serie/"]');
  assert.equal(link.attr("href"), "/serie/x?a=1&b=2");
  assert.equal(link.attr("toString"), undefined);
  assert.equal(link.clone().find("span").remove().end().text().trim(), "Title");
  assert.equal(link.find("span").text(), "12", "a clone is changed, never the page");
  assert.equal($("video").first().children("source[src]").toArray().length, 1);
  assert.equal($("video").parent().attr("id"), "p");
  assert.equal($("source").first().closest("section[id]").attr("id"), "p");
  assert.equal($("script:not([src])").text(), 'const a = "<b>";');
  assert.equal($("[data-row]").text(), "in");
  assert.equal($("nothing").first().attr("href"), undefined);
  assert.equal([...$("span")].length, 1);
  assert.equal($("<span>").html("A &amp; B &#8211; <b>2</b>").text(), "A & B – 2");
  const seen = [];
  $("source").each((index) => { seen.push(index); return false; });
  assert.deepEqual(seen, [0]);
});

test("a page nested without end neither hangs nor breaks the reader", () => {
  const started = Date.now();
  const $ = html.load("<div>".repeat(40000) + "x");
  assert.equal($("div").first().text(), "x");
  assert.equal($("a[href]").length, 0);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});
