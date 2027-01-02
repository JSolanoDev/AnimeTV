// What's new and Feedback, in Settings.
import { readAppSource } from "./lib/app-source.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function app({ adult = false, watched = {}, stored = {}, agent = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36" } = {}) {
  const store = new Map(Object.entries(stored));
  const nav = { news: null, classList: { toggle(name, on) { nav.news = on; } } };
  const c = vm.createContext({
    console, URL, Date, Math, JSON, Object, Array, String, Number, Promise, encodeURIComponent, AbortSignal, performance, escapeHtml,
    state: { appLanguage: "en", shows: [{ id: "x" }] },
    AdultMode: { isEnabled: () => adult, isAdultContent: (show) => show.adult === true },
    getWatchMap: () => watched,
    localStorage: { getItem: (key) => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, String(value)), removeItem: (key) => store.delete(key) },
    document: { querySelector: () => null, querySelectorAll: () => [nav] },
    navigator: { userAgent: agent, maxTouchPoints: 0, onLine: true },
    window: { matchMedia: () => ({ matches: false }), innerWidth: 1440, innerHeight: 810, devicePixelRatio: 1, addEventListener() {} }
  });
  vm.runInContext(`${read("js/release-notes.js")}\n${read("js/feedback.js")}\nthis.out = { Feedback, ReleaseNotes, RELEASE_NOTES };`, c);
  return { ...c.out, c, store, nav };
}

test("a report carries neither addresses, nor tokens, nor e-mails", () => {
  const { Feedback } = app();
  const said = Feedback.clean("Failed https://cdn.example.com/a/b.m3u8?token=SECRET for someone@example.com eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
  assert.equal(said, "Failed cdn.example.com for … …");
});

test("recent problems are counted, kept a week, and never noted in adult mode", () => {
  const a = app();
  a.Feedback.note("video", "startup-timeout");
  a.Feedback.note("video", "startup-timeout");
  for (let i = 0; i < 30; i += 1) a.Feedback.note("app", `error ${i}`);
  const list = JSON.parse(a.store.get("zenkaitv-recent-problems"));
  assert.equal(list.length, 12);
  const old = app({ stored: { "zenkaitv-recent-problems": JSON.stringify([{ kind: "app", text: "old one", at: 1, times: 1 }]) } });
  assert.doesNotMatch(old.Feedback.report().body, /old one/);
  const quiet = app({ adult: true });
  quiet.Feedback.note("video", "startup-timeout");
  assert.equal(quiet.store.size, 0);
  const broken = app({ stored: { "zenkaitv-recent-problems": "{not json" } });
  assert.doesNotThrow(() => broken.Feedback.report());
});

test("what is switched off stays out of the report", () => {
  const { Feedback } = app({ watched: { a: { title: "A Show", season: 2, episode: 3, lastWatchedAt: 2, showId: "x" } } });
  assert.equal(Feedback.report().ready, false);
  Feedback.about("video");
  assert.equal(Feedback.report().ready, true);
  assert.match(Feedback.report().body, /A Show · S2 E3[\s\S]*Windows · Chrome 143/);
  Feedback.about("video", { title: "Never Started", season: 1, episode: 7 });
  assert.match(Feedback.report().body, /Never Started · S1 E7/);
  Feedback.draft.title = false;
  Feedback.draft.details = false;
  Feedback.draft.text = "It stops";
  assert.equal(Feedback.report().body, "It stops");
  Feedback.draft.title = true;
  Feedback.draft.details = true;
  Feedback.draft.kind = "idea";
  assert.equal(Feedback.report().body, "It stops");
});

test("an adult title is never offered", () => {
  const a = app({ watched: { a: { title: "Hidden", lastWatchedAt: 2, showId: "x" } } });
  a.c.state.shows[0].adult = true;
  a.Feedback.about("video");
  assert.doesNotMatch(a.Feedback.report().body, /Hidden/);
});

test("the address to GitHub always fits", () => {
  const { Feedback } = app();
  const url = Feedback.issueUrl({ title: "Problem", body: "ñ😀".repeat(3000) });
  assert.ok(url.length <= 7000 && url.startsWith("https://github.com/JSolanoDev/AnimeTV/issues/new?title=Problem&body="));
  assert.doesNotThrow(() => decodeURIComponent(url));
});

test("devices are named as people know them", () => {
  const { Feedback } = app();
  const name = (agent, touch) => Object.values(Feedback.readAgent(agent, touch)).join("|");
  assert.equal(name("Mozilla/5.0 (Windows NT 10.0) Chrome/143.0 Safari/537.36 Edg/143.0"), "Edge 143|Windows");
  assert.equal(name("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1"), "Safari 18|iPhone");
  assert.equal(name("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605", 5), "Safari 18|iPad");
  assert.equal(name("something else"), "|");
});

test("the dot shows once to those who were here, and never to a newcomer", () => {
  const old = app();
  old.ReleaseNotes.start(false);
  assert.equal(old.nav.news, true);
  old.ReleaseNotes.opened();
  assert.equal(old.nav.news, false);
  assert.equal(old.ReleaseNotes.unread(), false);
  const fresh = app();
  fresh.ReleaseNotes.start(true);
  assert.equal(fresh.nav.news, false);
});

test("every note is complete in both languages, newest first", () => {
  const { RELEASE_NOTES, ReleaseNotes } = app();
  const dates = RELEASE_NOTES.map((note) => note.date);
  assert.deepEqual([...dates], [...dates].sort().reverse());
  assert.equal(new Set(RELEASE_NOTES.map((note) => note.id)).size, RELEASE_NOTES.length);
  for (const note of RELEASE_NOTES) for (const item of [...(note.added || []), ...(note.changed || []), ...(note.fixed || [])]) {
    for (const pair of [item.title, item.text]) assert.ok(pair.length === 2 && pair.every((text) => text.trim()), JSON.stringify(item));
  }
  const html = ReleaseNotes.html({ language: "es", group: (title, rows) => title + rows, row: (...parts) => parts.join("") });
  assert.match(html, /Nuevo[\s\S]*Mejorado[\s\S]*Arreglado[\s\S]*Diciembre de 2026/);
});

test("the popup guard lets out only the app's own links, pressed by a person", () => {
  const client = readAppSource();
  const guard = client.slice(client.indexOf("function installAdBlockGuards"), client.indexOf("// TRANSLATIONS is defined"));
  let listen;
  const c = vm.createContext({ console: { info() {}, warn() {} }, window: {}, document: { addEventListener: (_name, fn) => { listen = fn; } } });
  vm.runInContext(`${guard}\ninstallAdBlockGuards();`, c);
  const press = (own, isTrusted) => {
    let stopped = false;
    const link = { matches: () => own, href: "x", getAttribute: () => "x" };
    listen({ isTrusted, target: { closest: () => link }, preventDefault() { stopped = true; }, stopPropagation() {} });
    return stopped;
  };
  assert.equal(press(true, true), false);
  assert.equal(press(true, false), true);
  assert.equal(press(false, true), true);
});

test("releases of the same month share one heading, and a big one keeps its name", () => {
  const { RELEASE_NOTES, ReleaseNotes } = app();
  const small = (id) => ({ id, date: "2027-01", name: ["Small", "Pequeña"], intro: ["a", "b"], fixed: [{ title: ["t", id], text: ["t", "x"] }] });
  RELEASE_NOTES.unshift(small("c"), small("b"), small("a"));
  const html = ReleaseNotes.html({ language: "es", group: (title, body) => `[${title}:${body}]`, row: (title) => `${title};` });
  assert.match(html, /\[Arreglado:c;\]\[Enero de 2027:b;a;\]\[ZenkaiTV 3\.0: nuevo:/);
});
