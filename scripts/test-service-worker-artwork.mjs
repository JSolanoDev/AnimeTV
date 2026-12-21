// Runs the real service-worker.js against an in-memory Cache Storage to prove a
// cut-off artwork download is never stored, and one stored by an older worker is
// evicted and refetched instead of being served forever. Fixtures are synthetic
// byte headers, not real artwork.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../service-worker.js", import.meta.url), "utf8");
const ORIGIN = "https://zenkai.example";
const HERO = `${ORIGIN}/api/image?src=https%3A%2F%2Fcdn.example%2Fneutral.jpg&w=2560&q=85`;

function webp(totalLength, declaredTotal = totalLength) {
  const bytes = new Uint8Array(totalLength);
  bytes.set([0x52, 0x49, 0x46, 0x46]);
  new DataView(bytes.buffer).setUint32(4, declaredTotal - 8, true);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  return bytes;
}
const jpeg = (complete) => Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4, ...(complete ? [0xFF, 0xD9] : [5, 6])]);
const png = (complete) => Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10, 0, 0, 0, 0, ...(complete ? [0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82] : [1, 2, 3, 4, 5, 6, 7, 8])]);
const imageResponse = (bytes, headers = {}) => new Response(bytes, { status: 200, headers: { "Content-Type": "image/webp", ...headers } });

function worker({ stored = new Map(), network = () => imageResponse(webp(4096)) } = {}) {
  const listeners = {};
  const fetches = [];
  const cache = {
    match: async (request) => stored.get(request.url || request)?.clone(),
    put: async (request, response) => { stored.set(request.url || request, response); },
    delete: async (request) => stored.delete(request.url || request),
    keys: async () => [...stored.keys()].map((url) => ({ url }))
  };
  const context = vm.createContext({
    self: { location: new URL(`${ORIGIN}/service-worker.js`), addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting() {}, clients: { claim() {} } },
    caches: { open: async () => cache, keys: async () => [], match: async () => undefined, delete: async () => true },
    fetch: async (request, init = {}) => { fetches.push({ url: request.url || request, cache: init.cache || request.cache || "default" }); return network(request, init); },
    Response, Request, Headers, URL, URLSearchParams, Promise, Uint8Array, DataView, String, Number, Math, console
  });
  vm.runInContext(source, context, { filename: "service-worker.js" });
  async function request(url) {
    let responded;
    const pending = [];
    listeners.fetch({
      request: new Request(url),
      respondWith: (value) => { responded = Promise.resolve(value); },
      waitUntil: (value) => pending.push(Promise.resolve(value))
    });
    const response = await responded;
    // waitUntil work may itself register more work (store -> trim).
    for (let i = 0; i < pending.length; i += 1) await pending[i];
    return response;
  }
  return { request, stored, fetches, artworkBytesAreComplete: vm.runInContext("artworkBytesAreComplete", context) };
}

test("artwork completeness follows the RIFF size, end markers and declared length", () => {
  const { artworkBytesAreComplete: complete } = worker();
  assert.equal(complete(webp(4096)), true);
  assert.equal(complete(webp(2048, 4096)), false, "the reported case: a WebP cut off before its declared size");
  assert.equal(complete(jpeg(true)), true);
  assert.equal(complete(jpeg(false)), false);
  assert.equal(complete(png(true)), true);
  assert.equal(complete(png(false)), false);
  assert.equal(complete(webp(4096), "4096"), true);
  assert.equal(complete(webp(4096), "8192"), false, "fewer bytes than Content-Length announced");
  assert.equal(complete(new Uint8Array(0)), false);
});

test("a truncated transcode from an older worker is evicted and refetched, not served", async () => {
  const stored = new Map([[HERO, imageResponse(webp(2048, 4096))]]);
  const sw = worker({ stored, network: () => imageResponse(webp(4096)) });
  const response = await sw.request(HERO);
  assert.equal((await response.arrayBuffer()).byteLength, 4096);
  assert.deepEqual(sw.fetches.map((entry) => entry.url), [HERO]);
  assert.equal((await stored.get(HERO).clone().arrayBuffer()).byteLength, 4096, "the whole file replaces the cut-off one");
});

test("a cut-off network transcode is shown once but never stored", async () => {
  const sw = worker({ network: () => imageResponse(webp(2048, 4096)) });
  const response = await sw.request(HERO);
  assert.equal(response.status, 200);
  assert.equal(sw.stored.has(HERO), false);
  await sw.request(HERO);
  assert.equal(sw.fetches.filter((entry) => entry.cache === "default").length, 2, "the next visit asks the network again");
});

test("a cut-off file held by the HTTP cache is bypassed once with a reload fetch", async () => {
  // The reported case: Chrome's disk cache kept the immutable, cut-off 04:33 copy.
  const sw = worker({ network: (request, init) => imageResponse(init.cache === "reload" ? webp(4096) : webp(2048, 4096)) });
  const response = await sw.request(HERO);
  assert.equal((await response.arrayBuffer()).byteLength, 4096);
  assert.deepEqual(sw.fetches.map((entry) => entry.cache), ["default", "reload"]);
  assert.equal((await sw.stored.get(HERO).clone().arrayBuffer()).byteLength, 4096);
  await sw.request(HERO);
  assert.equal(sw.fetches.length, 2, "the repaired file is then served from Cache Storage");
});

test("a whole network transcode is not fetched twice", async () => {
  const sw = worker({ network: () => imageResponse(webp(4096)) });
  await sw.request(HERO);
  assert.deepEqual(sw.fetches.map((entry) => entry.cache), ["default"]);
});

test("a complete cached transcode is still served without touching the network", async () => {
  const stored = new Map([[HERO, imageResponse(webp(4096))]]);
  const sw = worker({ stored, network: () => { throw new Error("network must not be used"); } });
  const response = await sw.request(HERO);
  assert.equal((await response.arrayBuffer()).byteLength, 4096);
  assert.deepEqual(sw.fetches, []);
  assert.equal(stored.has(HERO), true);
});
