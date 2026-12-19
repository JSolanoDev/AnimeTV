import test from "node:test";
import assert from "node:assert/strict";
import { relayCode } from "./range-delivery-fixture.mjs";

const url = "https://archive.org/fixture/video.mp4";
const start = 27426816, length = 4194304, end = start + length - 1;
const bytes = Buffer.allocUnsafe(length);
for (let i = 0; i < bytes.length; ++i) bytes[i] = i % 251;
const etag = '"fixed"';
const range = "bytes=" + start + "-" + end;

async function setup(mode, rate = 38000, continuation = "healthy", tag = etag) {
  let now = 100000, canceled = 0;
  const requests = [], ac = new AbortController();
  const response = (at, state) => {
    let cursor = at - start;
    const body = new ReadableStream({
      async pull(c) {
        if (cursor === length) return c.close();
        if (cursor && state === "stuck") return new Promise(() => {});
        if (cursor && state === "short") return c.close();
        if (state === "delay") await new Promise(resolve => setTimeout(resolve, 2));
        const slow = state === "slow" || (state === "drop" && cursor >= 1048576);
        if (slow) now += 500;
        const block = bytes.subarray(cursor, cursor + (slow ? rate / 2 : 65536));
        cursor += block.length;
        c.enqueue(block);
      },
      cancel() { canceled++; }
    }, { highWaterMark: 0 });
    const headers = { "content-length": end - at + 1,
      "content-range": "bytes " + (at + Number(state === "offset")) + "-" + end + "/" + (end + 1 + Number(state === "total")),
      "content-type": "video/mp4", etag: state === "changed" ? '"other"' : tag };
    if (state === "html") return new Response("<html>unavailable", { status: 200 });
    if (state === "disguised") return new Response("<html>".padEnd(128), { status: 206, headers });
    return new Response(body, { status: 206, headers });
  };
  const code = relayCode(async (target, opts) => {
    assert.equal(target, url);
    assert.equal(opts.headers["If-Match"], etag);
    const [at, last] = opts.headers.Range.slice(6).split("-").map(Number);
    assert.equal(last, end);
    requests.push(at);
    assert.ok(at > start);
    return response(at, continuation);
  }, { Date: { now: () => now },
    setTimeout: (fn, ms) => setTimeout(fn, ms === 4000 ? 80 : ms) });
  const valid = await code.validateProgressiveResponse(response(start, mode), range, ac.signal, 12000, []);
  const output = code.watchArchiveRange(valid, url, { Range: range }, ac.signal);
  return { output, requests, abort: () => ac.abort(), cancellations: () => canceled, slowConsumer: () => { now += 6000; } };
}

for (const [state, rate] of [["slow",34000],["slow",35000],["drop",42000],["drop",45000],["stuck",0],["short",0]]) {
  test("single exact suffix after " + state + " at " + rate + " B/s", async () => {
    const s = await setup(state, rate, "delay");
    const data = Buffer.from(await s.output.arrayBuffer());
    assert.equal(s.requests.length, 1);
    assert.ok(data.equals(bytes));
    assert.equal(s.output.headers.get("content-range"), "bytes " + start + "-" + end + "/" + (end+1));
  });
}
for (const state of ["html","disguised","changed","offset","total","short","stuck","slow"]) {
  test("fail closed on " + state + " continuation", async () => {
    const s = await setup("short", 38000, state);
    await assert.rejects(s.output.arrayBuffer());
    assert.equal(s.requests.length, 1);
  });
}
test("no continuation on weak identity or blocked client", async () => {
  const weak = await setup("short", 38000, "healthy", 'W/"fixed"');
  await assert.rejects(weak.output.arrayBuffer());
  assert.deepEqual(weak.requests, []);
  const s = await setup("normal");
  const reader = s.output.body.getReader();
  let total = 0;
  for (;;) {
    const item = await reader.read();
    if (item.done) break;
    total += item.value.length;
    await new Promise(resolve => setImmediate(resolve));
    s.slowConsumer();
  }
  assert.equal(total, length);
  assert.deepEqual(s.requests, []);
});
test("cancel terminates an outstanding read without reopening", async () => {
  const s = await setup("stuck");
  const reader = s.output.body.getReader();
  await reader.read();
  const next = reader.read();
  s.abort();
  await assert.rejects(next);
  assert.equal(s.cancellations(), 1);
  assert.deepEqual(s.requests, []);
});

test("top-level MP4 metadata inspection respects box boundaries and safe lengths",()=>{
  const code = relayCode(()=>assert.fail("no request"));
  const header = Buffer.alloc(64);
  header.writeUInt32BE(24); header.write("ftyp",4);
  header.writeUInt32BE(8,24); header.write("free",28);
  header.writeUInt32BE(1,32); header.write("moov",36);
  header.writeBigUInt64BE(1150672n,40);
  assert.equal(code.frontMoovEnd(header,3000000),1150704);
  assert.equal(code.frontMoovEnd(header,100000),0);
  assert.equal(code.frontMoovEnd(header.subarray(0,47),3000000),0);
  header.writeBigUInt64BE(9007199254740993n,40);
  assert.equal(code.frontMoovEnd(header,3000000),0);
  for(const length of [0,4,7,15]) {
    header.writeBigUInt64BE(BigInt(length),40);
    assert.equal(code.frontMoovEnd(header,3000000),0);
  }
  header.writeUInt32BE(1150672,32);
  header.write("mdat",28);
  assert.equal(code.frontMoovEnd(header,3000000),0);
});

async function initialRange({extra=16384,invalid="",tag='"same"',signal=new AbortController().signal}={}) {
  const initial=1024*1024, size=initial+extra, total=4*initial;
  const body=Buffer.alloc(initial,0x20);
  body.writeUInt32BE(32);body.write("ftyp",4);
  body.writeUInt32BE(size-32,32);body.write("moov",36);
  const make=(at,end,data,t)=>new Response(data,{status:206,headers:{
    "content-range":"bytes "+at+"-"+end+"/"+total,"content-type":"video/mp4",
    "content-length":end-at+1,etag:t
  }});
  let requests=0;
  const code=relayCode(async (_,opts)=>{
    requests++;
    assert.equal(opts.headers.Range,"bytes="+initial+"-"+(size-1));
    assert.equal(opts.headers["If-Match"],tag);
    const suffix=Buffer.alloc(extra,0x61);
    if(invalid==="html") suffix.write("<html>");
    if(invalid==="cancel") return new Promise((_,reject)=>opts.signal.addEventListener("abort",()=>reject(opts.signal.reason),{once:true}));
    return make(initial+Number(invalid==="offset"),size-1,invalid==="short"?suffix.subarray(1):suffix,invalid==="etag"?'"new"':tag);
  });
  const layout={}, budget=new Map();
  const headers={Range:"bytes=0-1048575"};
  const verified=await code.validateProgressiveResponse(make(0,initial-1,body,tag),headers.Range,signal,12000,[],layout);
  const response=code.watchArchiveRange(verified,url,headers,signal,budget,layout);
  return {response,requests:()=>requests,budget};
}

test("only the verified metadata suffix is appended, without charging a retry",async()=>{
  const {response,requests,budget}=await initialRange();
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get("content-range"),"bytes 0-1064959/4194304");
  assert.equal(bytes.length,1064960);
  assert.equal(bytes[1048575],32);
  assert.ok(bytes.subarray(1048576).every(x=>x===97));
  assert.equal(requests(),1);
  assert.equal(budget.size,0);
});
test("oversized metadata and weak tags retain the unextended initial range",async()=>{
  for(const opts of [{extra:1048577},{tag:'W/"same"'},{extra:0}]) {
    const {response,requests}=await initialRange(opts);
    assert.equal((await response.arrayBuffer()).byteLength,1048576);
    assert.equal(requests(),0);
  }
});
for (const invalid of ["etag","offset","short","html"]) {
  test("metadata suffix fails closed on "+invalid,async()=>{
    const {response,requests}=await initialRange({invalid});
    await assert.rejects(response.arrayBuffer());
    assert.equal(requests(),1);
  });
}
test("cancellation aborts a pending metadata continuation without a third fetch",async()=>{
  const ac=new AbortController();
  const {response,requests}=await initialRange({invalid:"cancel",signal:ac.signal});
  const reader=response.body.getReader();
  await reader.read();
  const read=reader.read();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests(),1);
  ac.abort();
  await assert.rejects(read);
  assert.equal(requests(),1);
});
