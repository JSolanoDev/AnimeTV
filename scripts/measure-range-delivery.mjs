// One generated control. No provider network calls or saved video.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { deliveryFixture } from "./range-delivery-fixture.mjs";

const dir = mkdtempSync(join(tmpdir(), "neutral-range-"));
const file = join(dir, "media.mp4");
try {
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
    "testsrc2=size=160x90:rate=15", "-t", "235", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "1200k",
    "-minrate", "1200k", "-maxrate", "1200k", "-bufsize", "2400k", "-x264-params", "nal-hrd=cbr", "-g", "30",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart", file]);
  for (const rate of [0, 34000, 42000]) {
    for (const layer of ["direct", "container", "gateway"]) {
      for (const version of layer === "direct" ? ["source"] : ["baseline","candidate"]) {
        const events = [], start = 27426816;
        const fixture = deliveryFixture(file, !rate ? "normal" : version === "baseline" ? "baseline" : "drop",
          e => events.push(e), rate);
        const row = { rate, layer, version, events, bytes: 0, samples: [] };
        const began = performance.now(), elapsed = () => Math.round(performance.now() - began);
        try {
          const r = await fixture.request("bytes=" + start + "-", AbortSignal.timeout(160000), layer);
          row.headersMs = elapsed();
          row.range = r.headers.get("content-range");
          row.status = r.status;
          const parts = [];
          for await (const p of r.body) {
            parts.push(p);
            row.bytes += p.length;
            if (!row.samples.length || elapsed() - row.samples.at(-1)[0] >= 1000) row.samples.push([elapsed(),row.bytes]);
          }
          row.ms = elapsed();
          row.digest = fixture.hash(Buffer.concat(parts));
          assert.equal(r.status, 206);
          assert.equal(row.bytes, 4194304);
          assert.ok(row.range.startsWith("bytes " + start + "-" + (start+4194303) + "/"));
          assert.equal(row.digest, fixture.expected(start, 4194304));
          assert.equal(events.length, rate && version === "candidate" ? 2 : 1);
          if (events.length === 2) assert.equal(events[1].start, start + events[0].bytes);
          row.complete = true;
        } catch (e) {
          row.ms = elapsed();
          row.failure = e.name;
          process.exitCode = 1;
        }
        console.log(JSON.stringify(row));
      }
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
