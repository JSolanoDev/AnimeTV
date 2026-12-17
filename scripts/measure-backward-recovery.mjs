// No hosted traffic. Intercept the direct source, use a real HTTP socket for
// Chrome's relay, and fail only new direct reads after the backward seek.
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { baseline, direct, generated, mediaControl } from "./mp4-layout-fixture.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?
  pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const fixtures = generated();
const player = execFileSync("git",["show",baseline+":player/player.js"]);
const browser = await chromium.launch({channel:"chrome"});
async function attempt(original,layout,mode,mobile) {
  const fixture = fixtures[layout], {data} = fixture;
  let backward = false, interrupted = false;
  const result = { original, layout, mode, mobile, reads:[], direct:[], errors:[] };
  const relay = mediaControl(fixture,mode,original,result.reads,145);
  const server = createServer(async (req,res) => {
    const path = new URL(req.url,"http://localhost").pathname;
    try {
      if (path === "/api/source") {
        const abort = new AbortController();
        res.on("close",()=>{ if(!res.writableFinished) abort.abort(); });
        const response = await relay(abort.signal,req.headers.range);
        res.writeHead(response.status,Object.fromEntries(response.headers));
        await pipeline(Readable.fromWeb(response.body),res,{signal:abort.signal});
      } else if (/^\/player\/(?:player\.(?:js|css|html)|mp4-remux\.js|mse-session\.js)$/.test(path)) {
        const mime = {"js":"text/javascript",css:"text/css",html:"text/html"};
        res.writeHead(200,{"content-type":mime[path.split(".").pop()]});
        res.end(original && path.endsWith("/player.js") ? player :
          readFileSync((mobile ? "android/app/src/main/assets" : "dist")+path));
      } else { res.writeHead(404); res.end(); }
    } catch { res.destroy(); }
  });
  await new Promise(done=>server.listen(0,"127.0.0.1",done));
  const origin = "http://127.0.0.1:"+server.address().port;
  const ctx = await browser.newContext({serviceWorkers:"block",...(mobile ?
    {isMobile:true,hasTouch:true,viewport:{width:393,height:852}} : {})});
  const page = await ctx.newPage();
  page.on("pageerror",e=>result.errors.push(e.name));
  let unblock;
  const hold = new Promise(resolve=>{unblock=resolve;});
  try {
    await ctx.route("**/*",async route=>{
      const req=route.request();
      if (req.url().startsWith(origin+"/") ||
        (req.resourceType()==="script" && req.url().startsWith("https://cdn.jsdelivr.net/npm/"))) return route.continue();
      if (req.url() !== direct) return route.abort();
      const from = Number(/^bytes=(\d+)-/.exec(req.headers().range)?.[1] || 0);
      const row = {from,backward};
      result.direct.push(row);
      if (backward) {
        interrupted=true;
        return route.fulfill({status:502,body:"unavailable",contentType:"text/plain"});
      }
      // Leave the center unbuffered. Native seeks cancel these reads.
      if (from>=1250000 && from < data.length*0.86 || result.direct.length>8) {
        row.pending=true; await hold; return route.abort().catch(()=>{});
      }
      const last=Math.min(from+1249999,data.length-1);
      await route.fulfill({status:206,body:data.subarray(from,last+1),headers:{
        "content-type":"video/mp4","accept-ranges":"bytes","cache-control":"no-store",
        "content-range":"bytes "+from+"-"+last+"/"+data.length
      }});
    });
    await page.addInitScript(()=>{
      window.trace=[];
      for (const type of ["play","playing","loadstart","seeking","seeked","loadedmetadata","progress","error","abort"]) {
        document.addEventListener(type,e=>{
          const v=e.target;
          if(v instanceof HTMLVideoElement && trace.length<120)
            trace.push([type,Math.round(performance.now()),v.currentTime,v.readyState,v.error?.code||0,v.dataset.directRecovery]);
        },true);
      }
    });
    const castSrc=origin+"/api/source?url="+encodeURIComponent(direct);
    await page.goto(origin+"/player/player.html?"+new URLSearchParams({src:direct,castSrc,type:"file"}),{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>document.querySelector("video")?.readyState>=2,null,{timeout:8000});
    const seek = async target=>page.evaluate(async target=>{
      const v=window.originalVideo ||= document.querySelector("video");
      if (v!==document.querySelector("video")) throw Error("owner changed");
      v.muted=true;
      v.volume=0.37;
      v.playbackRate=1.25;
      const start=performance.now();
      return new Promise((done,reject)=>{
        let prev,first,visible;
        const t=setTimeout(()=>reject(Error("seek timeout "+target)),12000);
        const next=(_,f)=>{
          const pts=f.mediaTime;
          if (v.dataset.directRecovery!=="armed") {
            first??=pts;
            if (Number(getComputedStyle(v).opacity)>0) visible??=pts;
          }
          if (!v.seeking && !v.paused && f.width && Math.abs(pts-target)<0.5) {
            if (pts>prev && Number(getComputedStyle(v).opacity)>0) {
              clearTimeout(t);
              done({target,pts,first,visible,ms:Math.round(performance.now()-start),state:v.dataset.directRecovery,
                same:v===document.querySelector("video"),volume:v.volume,muted:v.muted,speed:v.playbackRate});
              return;
            }
            prev=pts;
          }
          v.requestVideoFrameCallback(next);
        };
        v.requestVideoFrameCallback(next);
        v.currentTime=target;
        v.play().catch(()=>{});
      });
    },target);
    result.forward=await seek(195);
    backward=true;
    result.back=await seek(120);
    assert.ok(interrupted);
    assert.equal(result.back.state,"relay");
    assert.equal(result.back.same,true);
    assert.equal(result.back.speed,1.25);
    assert.equal(result.back.muted,true);
    assert.equal(result.back.volume,0.37);
    result.after=await seek(130);
    result.returned=await seek(120);
    assert.equal(result.returned.same,true);
    assert.deepEqual(result.errors,[]);
    assert.ok(Math.abs(result.back.first-120)<0.5,"raw position");
    assert.ok(Math.abs(result.back.visible-120)<0.5,"visible position");
    result.pass=true;
  } catch(e) {
    result.failure=e.message.split("\n")[0].slice(0,120);
    process.exitCode=1;
  } finally {
    result.interrupted=interrupted;
    result.trace=await page.evaluate(()=>window.trace).catch(()=>[]);
    unblock();
    await ctx.close();
    server.closeAllConnections();
    server.close();
    console.log(JSON.stringify(result));
  }
}
try {
  const count=Number(process.argv[2]||1);
  if (process.argv.includes("--baseline")) await attempt(true,"large","slow",false);
  if (process.argv.includes("--layouts")) {
    for (const layout of ["small","large","tail"])
      for (const mode of ["normal","slow","interrupt"]) await attempt(false,layout,mode,false);
  }
  for (let i=0;i<count;i++) await attempt(false,"large","slow",Boolean(i%2));
} finally { await browser.close(); }
