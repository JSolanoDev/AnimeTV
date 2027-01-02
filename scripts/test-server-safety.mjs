// What the server must never hand out or do for a stranger.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
delete process.env.ZENKAI_HOSTED_RUNTIME;
const { handleRequest } = require("../animetv-server.js");

const server = http.createServer(handleRequest);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
test.after(() => { server.closeAllConnections(); server.close(); });

function ask(path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path, method, headers }, (response) => {
      let text = "";
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, text }));
    });
    request.on("error", reject);
    request.end(body);
  });
}

test("files cannot be replaced from another website or through another host name", async () => {
  const body = JSON.stringify({ manifest: { files: [{ path: "zz-never.txt", url: "https://example.com/" }] } });
  for (const headers of [{ Origin: "https://other.example" }, { Host: "other.example" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }]) {
    assert.equal((await ask("/api/apply-update", { method: "POST", headers, body })).status, 404);
  }
  // From this computer it is allowed, but the list of files is never the caller's.
  assert.equal((await ask("/api/apply-update", { method: "POST", body })).status, 400);
  assert.equal(existsSync("zz-never.txt"), false);
});

test("maintenance routes do not exist for a foreign host name", async () => {
  for (const path of ["/api/refresh-daily", "/api/adult/debug", "/api/anipub/debug-page"]) {
    assert.equal((await ask(path, { headers: { Host: "other.example" } })).status, 404, path);
  }
});

test("server code, settings and tooling are not web pages", async () => {
  for (const path of ["/animetv-server.js", "/animetv-settings.json", "/package.json", "/HANDOFF.md", "/.env", "/.git/config", "/Dockerfile", "/Procfile",
    "/package.json::$DATA", "/package.json.", "/package.json%20", "/animetv-server.js::$DATA", "/ANIMET~1.JS",
    "/scripts/build-static.mjs", "/lib/veohentai.cjs", "/ops/cloudflare/gateway.mjs", "/%2e%2e/%2e%2e/x.txt", "/scripts%5cbuild-static.mjs"]) {
    assert.ok([403, 404].includes((await ask(path)).status), path);
  }
  assert.equal((await ask("/%zz")).status, 400);
  for (const path of ["/", "/client.js", "/player/player.html", "/js/utils.js", "/sources.json", "/logo-mark.png"]) {
    assert.equal((await ask(path)).status, 200, path);
  }
});
