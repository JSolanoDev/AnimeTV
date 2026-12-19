// Local transport only. Use the real validator and gateway without publishing test assets.
import { readFileSync, openSync, readSync, closeSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import vm from "node:vm";
import { setTimeout as wait } from "node:timers/promises";
import { handleGateway } from "../ops/cloudflare/gateway.mjs";
import assert from "node:assert/strict";

export function relayCode(fetchWithTimeout, overrides = {}, original) {
  const source = original ?? readFileSync(new URL("../animetv-server.js", import.meta.url), "utf8");
  const ctx = vm.createContext({ Buffer, URL, Headers, Response, ReadableStream, AbortController, setTimeout, clearTimeout,
    mediaRetryAfter: new Map(), fetchWithTimeout, ...overrides });
  const begin = source.indexOf("const SOURCE_PROGRESSIVE_INITIAL_CHUNK_BYTES");
  const end = source.indexOf("async function handleSourceProxy(", begin);
  assert.ok(begin > 0 && end > begin);
  vm.runInContext(source.slice(begin, end), ctx);
  return ctx;
}

export function deliveryFixture(path, mode, record, rate = 38000) {
  const size = statSync(path).size;
  const fault = 27426816;
  const target = "https://archive.org/fixture/test.mp4";
  let injected = false, number = 0;
  const read = (offset, length) => {
    const fd = openSync(path, "r");
    try {
      const data = Buffer.alloc(length);
      assert.equal(readSync(fd, data, 0, length, offset), length);
      return data;
    } finally { closeSync(fd); }
  };
  const upstream = async (_, { headers, signal }) => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
    const start = Number(from), end = Math.min(+to, size - 1);
    const dropped = mode !== "normal" && !injected && start <= fault && end >= fault;
    if (dropped) injected = true;
    const began = performance.now();
    const log = { request: ++number, start, end, dropped, continuation: Boolean(headers["If-Match"]) };
    if (log.continuation) assert.equal(headers["If-Match"], '"fixture"');
    let pos = start, finished = false;
    const finish = reason => {
      if (finished) return;
      finished = true;
      record({ ...log, bytes: pos - start, ms: Math.round(performance.now() - began), reason });
    };
    return new Response(new ReadableStream({
      async pull(c) {
        if (pos > end) { finish("eof"); c.close(); return; }
        const slow = dropped && pos >= fault;
        const n = Math.min(end - pos + 1, slow ? rate / 10 : 65536, dropped && !slow ? fault - pos : Infinity);
        if (slow) await wait(100);
        if (finished) return;
        if (signal.aborted) { finish("aborted"); c.error(signal.reason); return; }
        c.enqueue(read(pos, n));
        pos += n;
      },
      cancel() { finish("cancel"); }
    }), { status: 206, headers: { etag: '"fixture"', "content-type": "video/mp4",
      "content-range": "bytes " + start + "-" + end + "/" + size, "content-length": String(end-start+1) } });
  };
  const code = relayCode(upstream);
  async function backend(range, signal) {
    const headers = { Range: code.boundedProgressiveRange(range, true) };
    const raw = await upstream(target, { headers, signal });
    const layout = {};
    const valid = await code.validateProgressiveResponse(raw, headers.Range, signal, 12000, [], layout);
    return mode === "baseline" || !range.endsWith("-") ? valid : code.watchArchiveRange(valid, target, headers, signal, undefined, layout);
  }
  async function request(range, signal, layer = "gateway") {
    if (layer === "direct") return upstream(target, { headers: { Range: code.boundedProgressiveRange(range, true) }, signal });
    if (layer === "container") return backend(range, signal);
    return handleGateway(new Request("https://stage.invalid/api/source", { signal, headers: { range } }),
      { BACKEND_ORIGIN: "https://container-backend.invalid" }, {}, {
        fetchImpl: (_, options) => backend(options.headers.get("range"), options.signal),
        containerMedia: true, cache: null
      });
  }
  async function serve(req, res) {
    const abort = new AbortController();
    res.once("close", () => { if (!res.writableFinished) abort.abort(); });
    const range = req.headers.range || "bytes=0-";
    const response = await request(range, abort.signal);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    await pipeline(Readable.fromWeb(response.body), res, { signal: abort.signal });
  }
  const hash = buf => createHash("sha256").update(buf).digest("hex");
  return { request, serve, injected: () => injected, expected: (offset,n) => hash(read(offset,n)), hash };
}
