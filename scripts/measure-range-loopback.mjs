// Offline, loopback-only comparison. Requires the pinned v1056 commit locally.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { once } from "node:events";
import { handleGateway } from "../ops/cloudflare/gateway.mjs";

const dir = mkdtempSync(join(tmpdir(), "ztv-control-"));
const start = 27426816, end = start + 4194304 - 1;
const target = "https://archive.org/fixture/test.mp4";
const servers = [];
const listen = async handler => {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
};
const hash = data => createHash("sha256").update(data).digest("hex");
try {
  const file = join(dir, "control.mp4");
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
    "testsrc2=size=160x90:rate=15", "-t", "235", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "1200k",
    "-minrate", "1200k", "-maxrate", "1200k", "-bufsize", "2400k", "-x264-params", "nal-hrd=cbr", "-g", "30",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart", file]);
  const data = readFileSync(file);
  const expected = hash(data.subarray(start,end+1));
  let trial;
  const provider = await listen(async (req,res) => {
    const [,a,b] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    const t = trial, from = +a, last = +b;
    const read = { from, last, sent: 0, reuse: req.socket === t.socket, match: req.headers["if-match"] === '"fixture"' };
    t.socket = req.socket;
    t.reads.push(read);
    const began = performance.now();
    res.once("close", () => { read.ms = Math.round(performance.now()-began); read.complete = res.writableFinished; });
    res.writeHead(206, { "Content-Range": "bytes "+from+"-"+last+"/"+data.length,
      "Content-Length": last-from+1, "Content-Type":"video/mp4", "ETag":'"fixture"', "Accept-Ranges":"bytes" });
    const pace = from === start ? t.rate : 0;
    for (let offset=from; offset<=last;) {
      const part = data.subarray(offset, Math.min(last+1,offset+(pace ? 3800 : 65536)));
      if (pace) await wait(Math.max(0, (read.sent+part.length)*1000/pace-(performance.now()-began)));
      if (res.destroyed) return;
      offset += part.length;
      read.sent += part.length;
      if (!res.write(part)) {
        read.backpressure = (read.backpressure || 0)+1;
        await new Promise(done => {
          const finish = () => { res.off("drain", finish); res.off("close", finish); done(); };
          res.once("drain", finish); res.once("close", finish);
        });
        if (res.destroyed) return;
      }
    }
    res.end();
  });
  const filename = fileURLToPath(new URL("../animetv-server.js",import.meta.url));
  const backends = {};
  for (const version of ["baseline","candidate"]) {
    const source = version === "baseline" ? execFileSync("git",["show","7b245da861ec59ad6aa3f8c595ea5ed3f4478cdb:animetv-server.js"],
      {encoding:"utf8",maxBuffer:4000000}) : readFileSync(filename,"utf8");
    const module = { exports: {} };
    compileFunction(source,["exports","require","module","__filename","__dirname","fetch"],{filename})(
      module.exports, createRequire(filename), module, filename, dirname(filename), (url,init) => {
        assert.equal(String(url),target);
        return fetch(provider,init);
      });
    backends[version] = await listen(module.exports);
  }
  for (const rate of [0,38000]) {
    for (const [layer,version] of [["direct","source"],["container","baseline"],["container","candidate"],["gateway","baseline"],["gateway","candidate"]]) {
      trial = { rate,layer,version,reads:[],samples:[] };
      const path = "/api/source?url="+encodeURIComponent(target);
      const request = {headers:{range:"bytes="+start+"-"},signal:AbortSignal.timeout(145000)};
      const began = performance.now(), elapsed=()=>Math.round(performance.now()-began);
      try {
        const response = layer === "direct" ? await fetch(provider,{...request,headers:{range:"bytes="+start+"-"+end}}) :
          layer === "container" ? await fetch(backends[version]+path,request) :
            await handleGateway(new Request("https://stage.invalid"+path,request),{ BACKEND_ORIGIN:"https://container-backend.invalid" },{},
              { containerMedia:true, cache:null,fetchImpl:(_,opts)=>fetch(backends[version]+path,opts) });
        trial.headersMs=elapsed();
        trial.status=response.status;
        trial.range=response.headers.get("content-range");
        trial.bytes=0;
        const parts=[];
        for await(const chunk of response.body) {
          trial.bytes+=chunk.length;parts.push(chunk);
          if (!trial.samples.length || elapsed()-trial.samples.at(-1)[0]>=1000) trial.samples.push([elapsed(),trial.bytes]);
        }
        trial.ms=elapsed();
        trial.sha256=hash(Buffer.concat(parts));
        assert.equal(trial.status,206);
        assert.equal(trial.range,"bytes "+start+"-"+end+"/"+data.length);
        assert.equal(trial.sha256,expected);
        assert.equal(trial.reads.length,rate && version==="candidate"?2:1);
        if(trial.reads.length===2){
          assert.equal(trial.reads[1].from,start+trial.reads[0].sent);
          assert.ok(trial.reads[1].match);
        }
        trial.pass=true;
      } catch(e) {trial.failure=e.name; process.exitCode=1;}
      delete trial.socket;
      console.log(JSON.stringify(trial));
    }
  }
} finally {
  for(const server of servers){server.close();server.closeAllConnections();}
  rmSync(dir,{recursive:true,force:true});
}
