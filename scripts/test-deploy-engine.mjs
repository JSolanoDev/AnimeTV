// Runs the release engine against throwaway Git repos, a fake GitHub API and a
// fake site. Nothing here touches the real remote.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createEngine, exclusionReason, isWebAsset } from "../tools/deploy/engine.mjs";

const ANDROID = "android/app/src/main/assets";
const NOOP = 'node -e ""';
const FAIL = 'node -e "console.log(\'boom\');process.exit(1)"';

function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

async function fixture(t, { gates = {}, conclusions = ["success"], liveLag = 0 } = {}) {
  const base = mkdtempSync(join(tmpdir(), "zenkai-deploy-"));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const root = join(base, "work");
  const origin = join(base, "origin.git");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, root);
  const identify = (dir) => {
    for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) git(dir, "config", k, v);
  };
  identify(root);
  git(root, "checkout", "-q", "-B", "main");
  const shell = { "index.html": '<script src="client.js?v=10"></script>\n', "service-worker.js": 'const CACHE_NAME = "zenkaitv-v10";\n', "client.js": "one\n", "js/utils.js": "u\n" };
  write(root, {
    ...shell, ...Object.fromEntries(Object.entries(shell).map(([p, x]) => [`${ANDROID}/${p}`, x])),
    "package.json": '{"dependencies":{}}', "package-lock.json": "{}", "deploy-vercel.ps1": "old\n", "catalog.json": "1\n",
    "homepage-bootstrap.json": "committed\n", ".gitignore": "node_modules/\n", "node_modules/terser/x": ""
  });
  mkdirSync(join(root, "scripts"), { recursive: true });
  cpSync(new URL("./bump-asset-version.mjs", import.meta.url), join(root, "scripts/bump-asset-version.mjs"));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  git(root, "push", "-q", "-u", "origin", "main");
  const bot = join(base, "bot");
  const botPush = (files) => {
    if (!existsSync(bot)) { git(base, "clone", "-q", origin, bot); identify(bot); }
    git(bot, "pull", "-q");
    write(bot, files);
    git(bot, "add", "-A");
    git(bot, "commit", "-qm", "bot");
    git(bot, "push", "-q");
  };

  let lag = liveLag;
  const server = createServer((req, res) => {
    const json = (data) => res.end(JSON.stringify(data));
    const run = (i) => ({ id: i + 1, name: "Deploy Cloudflare production", status: "completed", conclusion: conclusions[i], head_sha: "a".repeat(40), html_url: `http://x/${i + 1}`, event: "push", head_commit: { message: "m" } });
    if (req.url.startsWith("/api/health")) return json({ ok: true });
    if (req.url.startsWith("/gh/actions/workflows")) return json({ workflow_runs: conclusions.map((_, i) => run(i)).reverse() });
    if (req.url.startsWith("/gh/actions/runs?")) return json({ workflow_runs: [{ id: 99, name: "CI" }, run(0)] });
    if (/^\/gh\/actions\/runs\/\d+$/.test(req.url)) return json(run(Number(req.url.split("/").pop()) - 1));
    if (req.url.startsWith("/?")) return res.end(lag-- > 0 ? "client.js?v=10" : git(origin, "show", "main:index.html"));
    res.statusCode = 404;
    return res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); rmSync(base, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const engine = createEngine({
    root, liveUrl: url, apiUrl: `${url}/gh`, pollMs: 5, livePollMs: 5,
    gates: { install: NOOP, check: NOOP, test: NOOP, build: NOOP, ...gates }
  });
  return { root, origin, engine, botPush, git, main: (path) => git(origin, "show", `main:${path}`), head: () => git(origin, "rev-parse", "main") };
}

test("publishes edits with one new version and a matching Android copy, never the protected files", async (t) => {
  const f = await fixture(t, { liveLag: 3 });
  write(f.root, { "client.js": "two\n", "js/new [1].js": "n\n", "package-lock.json": "local", "deploy-vercel.ps1": "local", ".env.local": "KEY=1" });
  await f.engine.start("publish", 'Título con "comillas" & acentos');
  assert.equal(f.engine.state.phase, "success", JSON.stringify(f.engine.state.result));
  assert.equal(f.main("client.js"), "two");
  assert.equal(f.main(`${ANDROID}/client.js`), "two");
  assert.equal(f.main(`${ANDROID}/js/new [1].js`), "n");
  assert.match(f.main("index.html"), /v=11/);
  assert.match(f.main(`${ANDROID}/service-worker.js`), /v11/);
  assert.equal(f.main("package-lock.json"), "{}");
  assert.equal(f.main("deploy-vercel.ps1"), "old");
  assert.throws(() => f.main(".env.local"));
  assert.equal(readFileSync(join(f.root, "deploy-vercel.ps1"), "utf8"), "local");
  assert.equal(f.git(f.origin, "log", "-1", "--format=%s", "main"), 'Título con "comillas" & acentos');
  assert.equal(f.git(f.origin, "rev-list", "--count", "main"), "2");
});

test("includes what the catalog bot pushed meanwhile", async (t) => {
  const f = await fixture(t);
  f.botPush({ "catalog.json": "2\n" });
  write(f.root, { "client.js": "two\n", "package-lock.json": "local" });
  await f.engine.start("publish");
  assert.equal(f.engine.state.phase, "success", JSON.stringify(f.engine.state.result));
  assert.equal(f.main("catalog.json"), "2");
  assert.equal(f.main("client.js"), "two");
  assert.equal(readFileSync(join(f.root, "package-lock.json"), "utf8"), "local");
});

test("a push that loses the race catches up and retries", async (t) => {
  const f = await fixture(t);
  write(f.root, { "client.js": "two\n" });
  let raced = false;
  const wait = setInterval(() => {
    if (!raced && f.engine.state.steps.find((s) => s.id === "test")?.status === "running") { raced = true; f.botPush({ "catalog.json": "3\n" }); }
  }, 1);
  t.after(() => clearInterval(wait));
  await f.engine.start("publish");
  assert.ok(raced);
  assert.equal(f.engine.state.phase, "success", JSON.stringify(f.engine.state.result));
  assert.equal(f.main("catalog.json"), "3");
  assert.equal(f.main("client.js"), "two");
});

test("server-only edits keep the version", async (t) => {
  const f = await fixture(t);
  write(f.root, { "server.js": "x\n" });
  await f.engine.start("publish");
  assert.equal(f.engine.state.phase, "success");
  assert.match(f.main("index.html"), /v=10/);
});

test("a failed gate publishes nothing and gives the edits back", async (t) => {
  for (const gate of ["check", "test", "build"]) {
    const f = await fixture(t, { gates: { [gate]: FAIL } });
    const before = f.head();
    write(f.root, { "client.js": "two\n", "extra.txt": "x" });
    await f.engine.start("publish");
    assert.equal(f.engine.state.phase, "failed");
    assert.equal(f.engine.state.result.safe, true);
    assert.equal(f.head(), before);
    assert.equal(f.git(f.root, "rev-parse", "HEAD"), before);
    assert.equal(readFileSync(join(f.root, "client.js"), "utf8"), "two\n");
    assert.ok(existsSync(join(f.root, "extra.txt")));
  }
});

test("after a failed gate, the corrected file is the one that reaches Android", async (t) => {
  const check = `node -e "process.exit(fs.readFileSync('client.js','utf8').includes('bad')?1:0)"`;
  const f = await fixture(t, { gates: { check } });
  write(f.root, { "client.js": "bad\n", "js/fresh.js": "1\n" });
  await f.engine.start("publish");
  assert.equal(f.engine.state.phase, "failed");
  assert.equal(f.git(f.root, "status", "--porcelain", "-uall"), "M client.js\n?? js/fresh.js");
  write(f.root, { "client.js": "good\n" });
  await f.engine.start("publish");
  assert.equal(f.engine.state.phase, "success", JSON.stringify(f.engine.state.result));
  assert.equal(f.main(`${ANDROID}/client.js`), "good");
  assert.match(f.main("index.html"), /v=11/);
});

test("a conflict with main is rolled back", async (t) => {
  const f = await fixture(t);
  const before = f.git(f.root, "rev-parse", "HEAD");
  f.botPush({ "client.js": "theirs\n" });
  write(f.root, { "client.js": "mine\n", "package-lock.json": "local" });
  await f.engine.start("publish");
  assert.match(f.engine.state.result.title, /chocan/);
  assert.equal(f.git(f.root, "rev-parse", "HEAD"), before);
  assert.equal(readFileSync(join(f.root, "client.js"), "utf8"), "mine\n");
  assert.equal(readFileSync(join(f.root, "package-lock.json"), "utf8"), "local");
});

test("cancelling during the tests gives the edits back", async (t) => {
  const f = await fixture(t, { gates: { test: 'node -e "setTimeout(()=>{},60000)"' } });
  const before = f.head();
  write(f.root, { "client.js": "two\n" });
  const wait = setInterval(() => { if (f.engine.state.steps.find((s) => s.id === "test")?.status === "running") f.engine.cancel(); }, 20);
  t.after(() => clearInterval(wait));
  await f.engine.start("publish");
  assert.equal(f.engine.state.phase, "cancelled");
  assert.equal(f.head(), before);
  assert.equal(readFileSync(join(f.root, "client.js"), "utf8"), "two\n");
});

test("refuses other branches and dependency changes", async (t) => {
  const f = await fixture(t);
  write(f.root, { "package.json": '{"dependencies":{"a":"1"}}' });
  await f.engine.start("publish");
  assert.match(f.engine.state.result.title, /dependencias/);
  f.git(f.root, "checkout", "-q", "-b", "feature");
  await f.engine.start("publish");
  assert.match(f.engine.state.result.title, /rama feature/);
});

test("the build's generated file is restored, the user's own copy is not", async (t) => {
  const build = 'node -e "fs.writeFileSync(\'homepage-bootstrap.json\',\'generated\')"';
  const f = await fixture(t, { gates: { build } });
  await f.engine.start("check");
  assert.equal(readFileSync(join(f.root, "homepage-bootstrap.json"), "utf8"), "committed\n");
  assert.equal(f.engine.state.phase, "success");
});

test("follows the newer deploy that replaced a queued one, and reports real failures", async (t) => {
  const replaced = await fixture(t, { conclusions: ["cancelled", "success"] });
  write(replaced.root, { "client.js": "two\n" });
  await replaced.engine.start("publish");
  assert.equal(replaced.engine.state.phase, "success");
  const failed = await fixture(t, { conclusions: ["failure"] });
  write(failed.root, { "client.js": "two\n" });
  await failed.engine.start("publish");
  assert.equal(failed.engine.state.phase, "failed");
  assert.equal(failed.engine.state.result.pushed, true);
});

test("file rules", () => {
  for (const path of [".env", "a/.env.local", "x.pem", "package-lock.json", "deploy-vercel.ps1"]) assert.ok(exclusionReason(path), path);
  assert.equal(exclusionReason(".env.example"), "");
  assert.ok(exclusionReason("video.mp4", 30 * 1024 * 1024));
  assert.ok(isWebAsset(`${ANDROID}/js/utils.js`) && isWebAsset("styles.css"));
  assert.ok(!isWebAsset("animetv-server.js") && !isWebAsset("scripts/x.js"));
});
