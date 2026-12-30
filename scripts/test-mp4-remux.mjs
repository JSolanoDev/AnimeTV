// Verifies player/mp4-remux.js against FFmpeg: the fragments built for a seek
// target must carry exactly the source packets from the chosen keyframe on,
// with identical bytes and timestamps. Generated neutral test patterns only.
// Needs FFmpeg with libx264 (FFMPEG_PATH or PATH). Skips when unavailable.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import test from "node:test";

const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
let available = true;
try { execFileSync(ffmpeg, ["-hide_banner", "-version"], { stdio: "ignore" }); } catch { available = false; }

const context = { TextEncoder, console };
context.globalThis = context;
vm.runInNewContext(readFileSync(new URL("../player/mp4-remux.js", import.meta.url), "utf8"), context);
const R = context.ZenkaiMp4Remux;

const dir = available ? mkdtempSync(join(tmpdir(), "zenkai-remux-")) : null;
process.on("exit", () => { if (dir) rmSync(dir, { recursive: true, force: true }); });
const ff = args => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", ...args], { cwd: dir, maxBuffer: 64e6 });

function make(name, { gop, b, audio, edits = true, faststart = true, seconds = 40, extra = [] }) {
  const inputs = ["-f", "lavfi", "-i", `testsrc2=size=160x90:rate=24:duration=${seconds}`];
  for (let i = 0; i < audio; i++) inputs.push("-f", "lavfi", "-i", `sine=frequency=${440 + i * 220}:sample_rate=48000:duration=${seconds}`);
  const maps = ["-map", "0:v", ...Array.from({ length: audio }, (_, i) => ["-map", `${i + 1}:a`]).flat()];
  ff(["-y", ...inputs, ...maps, "-c:v", "libx264", "-preset", "veryfast", "-g", String(gop * 24), "-bf", String(b),
    "-x264-params", "scenecut=0", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k",
    "-use_editlist", edits ? "1" : "0", ...(faststart ? ["-movflags", "+faststart"] : []), ...extra, name]);
  return readFileSync(join(dir, name));
}

function packets(file) {
  const out = ff(["-copyts", "-i", file, "-map", "0", "-c", "copy", "-f", "framehash", "-hash", "md5", "-"]).toString();
  const rows = [];
  for (const line of out.split(/\r?\n/)) {
    if (!/^\s*\d+,/.test(line)) continue;
    const [stream, dts, pts, , size, hash] = line.split(",").map(s => s.trim());
    rows.push({ stream: +stream, dts: +dts, pts: +pts, size: +size, hash });
  }
  return rows;
}

function remux(data, target, shortOpening = false) {
  const total = data.length;
  let where = R.locateMoov(data.subarray(0, Math.min(total, 65536)), total);
  while (where && where.next !== undefined) {
    const at = where.next;
    where = R.locateMoov(data.subarray(at, Math.min(total, at + 65536)), total, at);
  }
  assert.ok(where && where.at >= 0, "moov located");
  const movie = R.parseMoov(data.subarray(where.at, where.end));
  const pieces = R.plan(movie, shortOpening);
  const first = R.pieceFor(pieces, target);
  const parts = [R.buildInit(movie)];
  for (let k = first, seq = 1; k < pieces.length; k++, seq++) {
    // Read only through the planned spans, as the session does.
    const ranges = R.spans(movie, pieces, k, k + 1);
    const bytes = ranges.map(([s, e]) => ({ s, e, b: data.subarray(s, e) }));
    parts.push(R.buildFragment(movie, pieces[k], seq, (off, size) => {
      const r = bytes.find(x => off >= x.s && off + size <= x.e);
      assert.ok(r, "sample inside fetched span");
      return r.b.subarray(off - r.s, off - r.s + size);
    }));
  }
  return { movie, pieces, first, bytes: Buffer.concat(parts.map(p => Buffer.from(p.buffer, p.byteOffset, p.length))) };
}

test("short opening fragments preserve timestamps, packets and seek boundaries", { skip: !available && "FFmpeg unavailable" }, () => {
  const data = make("opening.mp4", { gop: 5, b: 3, audio: 1 });
  const normal = remux(data, 0);
  const quick = remux(data, 0, true);
  assert.ok(quick.pieces[1].time < normal.pieces[1].time);
  const keys = out => out.pieces.filter(p => p.sync).map(p => p.pts);
  assert.deepEqual(keys(quick), keys(normal));
  writeFileSync(join(dir, "quick.mp4"), quick.bytes);
  assert.deepEqual(packets("quick.mp4"), packets("opening.mp4"));
  ff(["-xerror", "-i", "quick.mp4", "-f", "null", "-"]);
});

const cases = [
  { name: "plain.mp4", gop: 1, b: 0, audio: 0, edits: false },
  { name: "bframes.mp4", gop: 2, b: 2, audio: 1 },
  { name: "longgop.mp4", gop: 5, b: 3, audio: 2 },
  { name: "tail.mp4", gop: 2, b: 2, audio: 1, faststart: false },
  { name: "tenseconds.mp4", gop: 10, b: 3, audio: 1, seconds: 45 }
];

for (const c of cases) {
  test(`remux ${c.name} matches source packets from the target keyframe`, { skip: !available && "FFmpeg unavailable" }, () => {
    const data = make(c.name, c);
    const source = packets(c.name);
    for (const target of [0, 7.3, 21.05, 33.9]) {
      const out = remux(data, target);
      assert.match(out.movie.mime, /^video\/mp4; codecs="avc1\.[0-9a-f]{6}(,mp4a\.40\.2)?"$/);
      const piece = out.pieces[out.first];
      assert.ok(piece.sync, "starts on a sync piece");
      assert.ok(piece.pts <= target + 0.001, "keyframe at or before target");
      const next = out.pieces.slice(out.first + 1).find(p => p.sync);
      if (next) assert.ok(next.pts > target, "no later keyframe precedes the target");
      const file = `out-${c.name}-${target}.mp4`;
      writeFileSync(join(dir, file), out.bytes);
      const got = packets(file);
      // Stream 0 is video, stream 1 the selected audio (first track).
      for (const stream of c.audio ? [0, 1] : [0]) {
        const want = source.filter(p => p.stream === stream);
        const have = got.filter(p => p.stream === stream);
        const track = stream ? out.movie.audio : out.movie.video;
        const from = stream ? piece.a[0] : piece.v[0];
        assert.equal(have.length, want.length - from, `${c.name}@${target} stream ${stream} count`);
        assert.deepEqual(have.map(p => [p.dts, p.pts, p.size, p.hash]), want.slice(from).map(p => [p.dts, p.pts, p.size, p.hash]),
          `${c.name}@${target} stream ${stream} packets`);
        assert.equal(track.count, want.length);
      }
      // The remuxed stream must also decode cleanly.
      ff(["-xerror", "-i", file, "-f", "null", "-"]);
    }
  });
}

test("rejects fragmented, truncated and non-MP4 input", { skip: !available && "FFmpeg unavailable" }, () => {
  const data = make("frag-src.mp4", { gop: 1, b: 0, audio: 0, seconds: 6 });
  ff(["-y", "-i", "frag-src.mp4", "-c", "copy", "-movflags", "+frag_keyframe+empty_moov", "frag.mp4"]);
  const frag = readFileSync(join(dir, "frag.mp4"));
  const where = R.locateMoov(frag.subarray(0, 65536), frag.length);
  assert.ok(where?.at >= 0);
  assert.throws(() => R.parseMoov(frag.subarray(where.at, where.end)), /fragmented source/);
  const ok = R.locateMoov(data.subarray(0, 65536), data.length);
  assert.throws(() => R.parseMoov(data.subarray(ok.at, ok.end - 9)), e => e.name === "RemuxError");
  assert.equal(R.locateMoov(Buffer.from("<!doctype html><html><body>error</body></html>"), 48), null);
  assert.equal(R.locateMoov(Buffer.from([0, 0, 0, 4, 0x66, 0x74, 0x79, 0x70]), 8), null);
});
