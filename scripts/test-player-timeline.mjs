// Unit checks for the v1068 player additions that are pure logic: the timeline
// preview's metadata parsing (WebVTT thumbnail tracks, sprite-sheet maths) and
// the per-receiver codec memory the Cast ladder uses to skip a codec a TV has
// proved it cannot play. Functions are sliced out of player/player.js and run
// in a VM, so these test the shipped code, not a copy.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const src = fs.readFileSync(new URL("../player/player.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function take(signature) {
  const start = src.indexOf(`  ${signature}`);
  assert.ok(start >= 0, `player.js lost ${signature}`);
  const end = src.indexOf("\n  }\n", start);
  return src.slice(start, end + 4);
}

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
  }
}

// ── Timeline preview metadata
const timeline = vm.createContext({ window: { location: { href: "https://zenkaitv.com/player/player.html" } }, URL, URLSearchParams, Number, Math, String });
vm.runInContext([
  "function timelineUrl", "function parseTimelinePreviewSpec", "function parseVttTimestamp",
  "function parseThumbnailVtt", "function spriteCueAt"
].map(take).join("\n"), timeline);
const t = (code) => vm.runInContext(code, timeline);

check("VTT timestamps with and without hours", () => {
  assert.equal(t('parseVttTimestamp("00:01:02.500")'), 62.5);
  assert.equal(t('parseVttTimestamp("01:02.5")'), 62.5);
  assert.equal(t('parseVttTimestamp("1:00:00,000")'), 3600);
  assert.ok(Number.isNaN(t('parseVttTimestamp("soon")')));
});

check("thumbnail VTT: sprite tiles, relative URLs, CRLF, sorted, bad cues skipped", () => {
  const cues = JSON.parse(t(`JSON.stringify(parseThumbnailVtt(
    "WEBVTT\\r\\n\\r\\n00:00:10.000 --> 00:00:20.000\\r\\nsheet.jpg#xywh=160,0,160,90\\r\\n\\r\\n"
    + "1\\r\\n00:00:00.000 --> 00:00:10.000\\r\\nsheet.jpg#xywh=0,0,160,90\\r\\n\\r\\n"
    + "00:00:30.000 --> 00:00:20.000\\r\\nbackwards.jpg\\r\\n\\r\\n"
    + "00:00:40.000 --> 00:00:50.000\\r\\njavascript:alert(1)\\r\\n\\r\\n"
    + "00:00:50.000 --> 00:01:00.000\\r\\nhttps://cdn.example.test/full.jpg\\r\\n",
    "https://cdn.example.test/thumbs/track.vtt"))`));
  assert.equal(cues.length, 3);
  assert.deepEqual(cues[0], { start: 0, end: 10, url: "https://cdn.example.test/thumbs/sheet.jpg", x: 0, y: 0, w: 160, h: 90 });
  assert.equal(cues[1].x, 160);
  assert.deepEqual(cues[2], { start: 50, end: 60, url: "https://cdn.example.test/full.jpg", x: 0, y: 0, w: 0, h: 0 });
});

check("sprite maths: row-major tiles, past-the-end returns nothing", () => {
  const spec = "({ url: 'https://cdn.example.test/s.jpg', cols: 10, rows: 4, interval: 5, width: 160, height: 90 })";
  assert.deepEqual(JSON.parse(t(`JSON.stringify(spriteCueAt(${spec}, 0))`)), { url: "https://cdn.example.test/s.jpg", x: 0, y: 0, w: 160, h: 90 });
  assert.deepEqual(JSON.parse(t(`JSON.stringify(spriteCueAt(${spec}, 57))`)), { url: "https://cdn.example.test/s.jpg", x: 160, y: 90, w: 160, h: 90 });
  assert.equal(t(`spriteCueAt(${spec}, 200)`), null);
  assert.equal(JSON.parse(t(`JSON.stringify(spriteCueAt(${spec}, -3))`)).x, 0);
});

check("preview spec: VTT wins, sprite needs every number, other schemes refused", () => {
  const spec = (query) => JSON.parse(t(`JSON.stringify(parseTimelinePreviewSpec(new URLSearchParams(${JSON.stringify(query)})))`));
  assert.equal(spec("thumbnails=/t.vtt&sprite=/s.jpg").kind, "vtt");
  assert.equal(spec("thumbnails=/t.vtt").url, "https://zenkaitv.com/t.vtt");
  assert.equal(spec("sprite=/s.jpg&spriteCols=10&spriteRows=4&spriteInterval=5&spriteWidth=160&spriteHeight=90").kind, "sprite");
  assert.equal(spec("sprite=/s.jpg&spriteCols=10&spriteRows=4&spriteInterval=5&spriteWidth=160"), null);
  assert.equal(spec("sprite=/s.jpg&spriteCols=2.5&spriteRows=4&spriteInterval=5&spriteWidth=160&spriteHeight=90"), null);
  assert.equal(spec("thumbnails=data:text/vtt,WEBVTT"), null);
  assert.equal(spec(""), null);
  assert.equal(spec("thumbnails="), null);
  assert.equal(t('timelineUrl("")'), "");
});

// ── Receiver codec memory
const store = new Map();
let device = { deviceId: "receiver-a", friendlyName: "Living Room TV" };
let now = 1_000_000;
const memory = vm.createContext({
  window: { localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) } },
  castSession: () => ({ getCastDevice: () => device }),
  Date: { now: () => now }, JSON, Object, Number, String, Boolean, Set
});
const constants = src.slice(src.indexOf("  const CAST_RECEIVER_MEMORY_KEY"), src.indexOf("  const CAST_RECOVERY_LIMIT"));
vm.runInContext(constants + [
  "function safeStorage", "function castReceiverKey", "function readReceiverMemory",
  "function rememberReceiverCodec", "function receiverRejectsCodec"
].map(take).join("\n"), memory);
const m = (code) => vm.runInContext(code, memory);

check("one failure is not enough to skip a codec", () => {
  m('rememberReceiverCodec("HEVC", false)');
  assert.equal(m('receiverRejectsCodec("HEVC")'), false);
});
check("two failures on a receiver that never played it skip the codec there only", () => {
  m('rememberReceiverCodec("HEVC", false)');
  assert.equal(m('receiverRejectsCodec("HEVC")'), true);
  device = { deviceId: "receiver-b", friendlyName: "Bedroom TV" };
  assert.equal(m('receiverRejectsCodec("HEVC")'), false);
  device = { deviceId: "receiver-a", friendlyName: "Living Room TV" };
});
check("one success clears the verdict", () => {
  m('rememberReceiverCodec("HEVC", true)');
  m('rememberReceiverCodec("HEVC", false)');
  m('rememberReceiverCodec("HEVC", false)');
  assert.equal(m('receiverRejectsCodec("HEVC")'), false);
});
check("H.264 is never learned, so it is never skipped", () => {
  m('rememberReceiverCodec("H.264", false)');
  m('rememberReceiverCodec("H.264", false)');
  m('rememberReceiverCodec("H.264", false)');
  assert.equal(m('receiverRejectsCodec("H.264")'), false);
  assert.ok(!JSON.stringify([...store.values()]).includes("H.264"));
});
check("verdicts expire after 30 days and are pruned", () => {
  m('rememberReceiverCodec("AV1", false)');
  m('rememberReceiverCodec("AV1", false)');
  assert.equal(m('receiverRejectsCodec("AV1")'), true);
  now += 31 * 24 * 60 * 60 * 1000;
  assert.equal(m('receiverRejectsCodec("AV1")'), false);
  m('rememberReceiverCodec("VP9", true)');
  const saved = JSON.parse(store.get("zenkai-cast-receivers-v1"));
  assert.deepEqual(Object.keys(saved["receiver-a"]), ["VP9"]);
});
check("corrupt storage reads as empty memory", () => {
  store.set("zenkai-cast-receivers-v1", "{not json");
  assert.equal(m('receiverRejectsCodec("HEVC")'), false);
  m('rememberReceiverCodec("HEVC", false)');
  assert.equal(JSON.parse(store.get("zenkai-cast-receivers-v1"))["receiver-a"].HEVC.fail, 1);
});

console.log(process.exitCode ? "player timeline/codec checks FAILED" : `all ${passed} player timeline/codec checks passed`);

{
  const c = vm.createContext({});
  vm.runInContext(take("function directVttTracks("), c);
  const base = "https://octopusmanifest.org/";
  const renditions = [{ lang: "es", url: base + "es.vtt" }, { lang: "fr", url: base + "fr.m3u8" },
    { lang: "en", url: "https://example.invalid/en.vtt" }];
  assert.equal(c.directVttTracks("https://example.invalid/base.m3u8", renditions).length, 0);
  assert.equal(c.directVttTracks(base + "playlist.m3u8", null).length, 0);
  const selected = c.directVttTracks(base + "playlist.m3u8", renditions);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].language, "es");
  assert.equal(selected[0].url, base + "es.vtt");
}
