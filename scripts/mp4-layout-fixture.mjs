// Loopback-only control. Both generations use the same three generated MP4s.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { relayCode } from "./range-delivery-fixture.mjs";

export const identity = '"generated-v1"';
export const direct = "https://archive.org/fixture/control.mp4";
export const limit = 1024 * 1024;
export const baseline = "abdfb78d7188ef45c9fd73e3205c35f4aca63268";
export function generated() {
  const dir = mkdtempSync(join(tmpdir(), "zenkai-layout-"));
  const run = args => execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-loglevel","error", ...args], { cwd: dir });
  try {
    run(["-f","lavfi","-i","testsrc2=size=160x90:rate=15","-t","215","-c:v","libx264","-preset","ultrafast",
      "-g","30","-pix_fmt","yuv420p","tail.mp4"]);
    run(["-i","tail.mp4","-c","copy","-movflags","+faststart","small.mp4"]);
    writeFileSync(join(dir,"tag.txt"), ";FFMETADATA1\ncomment="+"m".repeat(limit+4096)+"\n");
    run(["-i","tail.mp4","-f","ffmetadata","-i","tag.txt","-map_metadata","1","-c","copy","-movflags","+faststart","large.mp4"]);
    return Object.fromEntries(["small","large","tail"].map(name => {
      const data = readFileSync(join(dir, name+".mp4"));
      let at = 0;
      while (at + 8 <= data.length && data.toString("ascii", at+4, at+8) !== "moov") {
        const n = data.readUInt32BE(at);
        assert.ok(n >= 8);
        at += n;
      }
      const end = at + data.readUInt32BE(at);
      assert.ok(end <= data.length);
      if (name === "small") assert.ok(end < limit);
      if (name === "large") assert.ok(at < 64 && end > limit && end < 2*limit);
      if (name === "tail") assert.equal(end, data.length);
      return [name, {data, at, end}];
    }));
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

export function mediaControl({ data }, mode, original, log, slowMs = 0) {
  const fetchMedia = async (url, { headers: h, signal }) => {
    assert.equal(url, direct);
    const [from,requested] = h.Range.slice(6).split("-").map(Number);
    const last = Math.min(requested, data.length-1);
    const continuation = Boolean(h["If-Match"]);
    if (continuation) assert.equal(h["If-Match"], identity);
    const item = {from,last,continuation,sent:0};
    log.push(item);
    const slow = !from && mode === "slow";
    const etag = mode === "weak" ? 'W/"weak"' : continuation && mode === "changed" ? '"changed"' : identity;
    const chunk = 32768;
    return new Response(new ReadableStream({
      async pull(c) {
        if (signal.aborted) return c.error(signal.reason);
        const pos = from+item.sent;
        if (pos > last || (!from && mode === "interrupt" && item.sent >= 262144)) return c.close();
        if (slow) await wait(slowMs);
        if (signal.aborted) return c.error(signal.reason);
        const body = data.subarray(pos, Math.min(last+1, pos+chunk));
        item.sent += body.length;
        c.enqueue(body);
      }, cancel() { item.canceled = true; }
    }, { highWaterMark: 0 }),{status:206, headers: {
      etag, "content-type":"video/mp4","content-length":last-from+1,
      "content-range":"bytes "+from+"-"+last+"/"+data.length
    }});
  };
  const source = original ? execFileSync("git",["show",baseline+":animetv-server.js"],{encoding:"utf8",maxBuffer:4000000}) : undefined;
  const code = relayCode(fetchMedia, {}, source);
  return async (signal, range="bytes=0-") => {
    const headers = { Range: code.boundedProgressiveRange(range,true) };
    const raw = await fetchMedia(direct,{headers,signal});
    const layout = {};
    const valid = await code.validateProgressiveResponse(raw,headers.Range,signal,12000,[],layout);
    if (!range.endsWith("-")) return valid;
    return code.watchArchiveRange(valid,direct,headers,signal,undefined,layout);
  };
}

export const digest = b => createHash("sha256").update(b).digest("hex");
