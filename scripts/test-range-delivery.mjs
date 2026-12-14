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
