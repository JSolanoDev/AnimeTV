// Runs the release engine against throwaway Git repos, a fake GitHub API and a
// fake site. Nothing here touches the real remote.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createEngine, exclusionReason, isWebAsset } from "../tools/deploy/engine.mjs";
import { settle } from "../tools/deploy/merge.mjs";
import { DAILY_LIMIT, WriterError, askCloudflare, checkDraft, collectChanges, countRequest, insertNote } from "../tools/deploy/notes.mjs";

const ANDROID = "android/app/src/main/assets";
const NOOP = 'node -e ""';
const FAIL = 'node -e "console.log(\'boom\');process.exit(1)"';

function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

async function fixture(t, { gates = {}, conclusions = ["success"], liveLag = 0, files = {}, writer } = {}) {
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
    "homepage-bootstrap.json": "committed\n", ".gitignore": "node_modules/\n", "node_modules/terser/x": "", ...files
  });
  mkdirSync(join(root, "scripts"), { recursive: true });
  cpSync(new URL("./bump-asset-version.mjs", import.meta.url), join(root, "scripts/bump-asset-version.mjs"));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  git(root, "push", "-q", "-u", "origin", "main");
  const bot = join(base, "bot");
  const botPush = (files) => {
    if (!existsSync(bot)) { git(base, "clone", "-q", "-c", "core.autocrlf=false", origin, bot); identify(bot); }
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
    root, writer, liveUrl: url, apiUrl: `${url}/gh`, pollMs: 5, livePollMs: 5,
    gates: { install: NOOP, check: NOOP, test: NOOP, build: NOOP, ...gates }
  });
  return { root, origin, engine, botPush, git, main: (path) => git(origin, "show", `main:${path}`), head: () => git(origin, "rev-parse", "main") };
}

// Another length than "one": git may miss a same-size edit made in the instant of the commit.
test("publishes edits with one new version and a matching Android copy, never the protected files", async (t) => {
  const f = await fixture(t, { liveLag: 3 });
  write(f.root, { "client.js": "second\n", "js/new [1].js": "n\n", "package-lock.json": "local", "deploy-vercel.ps1": "local", ".env.local": "KEY=1" });
  await f.engine.start("publish", 'Título con "comillas" & acentos');
  assert.equal(f.engine.state.phase, "success", JSON.stringify(f.engine.state.result));
  assert.equal(f.main("client.js"), "second");
  assert.equal(f.main(`${ANDROID}/client.js`), "second");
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

// ---------- written with AI ----------
const NOTES = `const RELEASE_NOTES = [
  {
    id: "3.0",
    date: "2027-01",
    name: ["Three", "Tres"], added: []
  }
];
`;
const ANSWER = {
  message: "Mejora el reproductor",
  notes: { name: ["Better player", "Mejor reproductor"], intro: ["Smoother.", "Más fluido."], added: [], changed: [{ title: ["Player", "Reproductor"], text: ["It \"just\" works.", "Va mejor."] }], fixed: [] }
};
const withNotes = { "js/release-notes.js": NOTES, [`${ANDROID}/js/release-notes.js`]: NOTES };

test("the AI reads the changes, and its news reach the app and Android with the release", async (t) => {
  const asked = [];
  const f = await fixture(t, { files: withNotes, writer: async (run, changes, hint) => { asked.push([changes, hint]); return ANSWER; } });
  write(f.root, {
    "client.js": `two\nconst k = 'ghp_${"b".repeat(30)}';\n`, "js/fresh.js": "fresh\n", "js/adult-mode.js": "private\n",
    "scraper/data.json": "data\n", ".env.local": "KEY=1", "package-lock.json": "local", [`${ANDROID}/client.js`]: "two\n"
  });
  await f.engine.refresh();
  assert.equal(f.engine.state.repo.news, true);
  await f.engine.draft("lo mío");
  const [changes, hint] = asked[0];
  assert.equal(hint, "lo mío");
  assert.match(changes.text, /## client\.js \(changed\)[\s\S]*\+two/);
  assert.match(changes.text, /## js\/fresh\.js \(new\)\n\[2\] code:\nfresh/);
  assert.doesNotMatch(changes.text, /ghp_|KEY=1|private|android|scraper|package-lock/);
  assert.equal(changes.read, 2);
  await f.engine.draft("lo mío");
  assert.equal(asked.length, 1, "the same changes are not asked twice");

  await f.engine.start("publish", f.engine.state.draft.message, { news: true });
  assert.equal(f.engine.state.phase, "success", JSON.stringify(f.engine.state.result));
  assert.equal(f.git(f.origin, "log", "-1", "--format=%s", "main"), "Mejora el reproductor");
  const published = f.main("js/release-notes.js");
  assert.equal(published, f.main(`${ANDROID}/js/release-notes.js`));
  const list = runInNewContext(`${published};RELEASE_NOTES`);
  assert.equal(list.length, 2);
  assert.equal(list[0].changed[0].text[0], 'It "just" works.');
  assert.equal(list[1].id, "3.0");
  assert.equal(f.engine.state.draft.status, "idle");
});

test("news are left out when unticked, out of date or already written by hand", async (t) => {
  const f = await fixture(t, { files: withNotes, writer: async () => ANSWER });
  const count = () => runInNewContext(`${f.main("js/release-notes.js")};RELEASE_NOTES.length`);
  write(f.root, { "client.js": "two\n" });
  await f.engine.refresh();
  await f.engine.draft();
  await f.engine.start("publish", "a");
  assert.equal(count(), 1, "unticked");
  write(f.root, { "client.js": "three\n" });
  await f.engine.refresh();
  await f.engine.draft();
  write(f.root, { "client.js": "four\n" });
  await f.engine.start("publish", "b", { news: true });
  assert.equal(count(), 1, "out of date");
  write(f.root, { "client.js": "five\n", "js/release-notes.js": NOTES.replace('"3.0"', '"mine"') });
  await f.engine.refresh();
  assert.equal(f.engine.state.repo.news, false);
});

test("a failed release takes its news back", async (t) => {
  const f = await fixture(t, { files: withNotes, gates: { test: FAIL }, writer: async () => ANSWER });
  write(f.root, { "client.js": "two\n" });
  await f.engine.refresh();
  await f.engine.draft();
  await f.engine.start("publish", "a", { news: true });
  assert.equal(f.engine.state.phase, "failed");
  assert.equal(readFileSync(join(f.root, "js/release-notes.js"), "utf8"), NOTES);
  assert.equal(f.git(f.root, "status", "--porcelain"), "M client.js");
});

test("without the AI the release goes on", async (t) => {
  const f = await fixture(t, { files: withNotes, writer: async () => { throw new WriterError("signin", "Not logged in"); } });
  write(f.root, { "client.js": "two\n" });
  await f.engine.refresh();
  await f.engine.draft();
  assert.equal(f.engine.state.draft.status, "signin");
  await f.engine.start("publish", "", { news: true });
  assert.equal(f.engine.state.phase, "success");
  assert.equal(f.git(f.origin, "log", "-1", "--format=%s", "main"), "Update ZenkaiTV v11");
});

test("stopping the AI ends its process", async (t) => {
  const f = await fixture(t, { writer: async (run) => { await run(process.execPath, ["-e", "setTimeout(()=>{},60000)"]); throw new Error("ended"); } });
  write(f.root, { "client.js": "two\n" });
  await f.engine.refresh();
  const wait = setInterval(() => f.engine.cancelDraft(), 400);
  t.after(() => clearInterval(wait));
  await f.engine.draft();
  assert.equal(f.engine.state.draft.status, "idle");
});

const ITEM = { fact: 1, title_en: "Skip", title_es: "Saltar", text_en: "Skip the opening.", text_es: "Salta el opening." };
const RAW = { headline_en: "Skip openings", headline_es: "Salta los openings.", intro_en: "Less waiting.", intro_es: "Menos espera.", added: [ITEM], changed: [], fixed: [] };
const FACTS = [{ text: "A button that skips the opening.", viewer: true }, { text: "Rows keep the page margin.", viewer: true }, { text: "The build skips copies.", viewer: false }];

test("only complete, clean answers backed by a change are accepted", () => {
  const bad = [{ title_es: "" }, { title_en: "<b>Skip</b>" }, { text_en: "Skip, see https://x.y" }, { text_es: "Modo adulto" }, { title_es: "x".repeat(80) }, { fact: 9 }, { fact: 2 }, { fact: 1 }];
  const { message, notes } = checkDraft({ ...RAW, added: [ITEM], changed: bad.map((b) => ({ ...ITEM, ...b })), fixed: "no" }, FACTS);
  assert.equal(message, "Salta los openings");
  assert.deepEqual(notes, { name: ["Skip openings", "Salta los openings"], intro: ["Less waiting.", "Menos espera."], added: [{ title: ["Skip", "Saltar"], text: ["Skip the opening.", "Salta el opening."] }], changed: [], fixed: [] });

  const internal = checkDraft({ ...RAW, added: [{ ...ITEM, fact: 3 }] }, FACTS);
  assert.equal(internal.message, "Salta los openings");
  assert.equal(internal.notes, null, "what only the developer sees is not news");
  assert.deepEqual(checkDraft(null), { message: "", notes: null });
  assert.equal(insertNote("something else", { id: "a", date: "2027-01", ...ANSWER.notes }), "");
});

test("the writer gets what the changes say, and no secrets or adult section", async () => {
  const diffs = {
    "client.js": `@@ -1 +1,6 @@\n-old();\n+/* The list opens over the video\n+   and keeps full screen. */\n+const t = L("Pick an episode", "Elige un episodio");\n+// Adult section: something else entirely here\n+const key = "ghp_${"a".repeat(30)}";`,
    "scripts/test-a.mjs": `@@ -0,0 +1 @@\n+test("the list shows whole rows", () => {});`
  };
  const files = [...Object.keys(diffs), "js/adult-mode.js", `${ANDROID}/client.js`, "logo.png"].map((path) => ({ path, kind: "changed" }));
  const { text, facts, read } = await collectChanges({ files, commits: ["abc feat: new list", "abc feat: adult rows"], readDiff: async (path) => diffs[path] });
  assert.equal(read, 2);
  assert.equal(facts[0].text, "The list opens over the video and keeps full screen.");
  assert.equal(facts[1].text, "screen text: Elige un episodio");
  assert.ok(facts.some((f) => f.text === "checked: the list shows whole rows" && !f.viewer));
  assert.doesNotMatch(text, /adult|ghp_a/i);
  const big = Array.from({ length: 3000 }, (_, i) => `+// Explains the change number ${i} of this file\n+step();`).join("\n");
  const long = await collectChanges({ files: [{ path: "client.js", kind: "changed" }], commits: [], readDiff: async () => `@@ -1 +1 @@\n${big}` });
  assert.ok(long.text.length < 37000 && long.partial === 1);
  assert.match(long.facts.at(-1).text, /number 29\d\d/, "reaches the end of a long file");
});

test("the request stays free, and its failures say what to do", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "zenkai-ai-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, { "wrangler.production.json": `{ "account_id": "${"a".repeat(32)}" }` });
  const session = async () => ({ code: 0, all: "", stdout: '{"type":"oauth","token":"secret-token"}' });
  const reply = (status, data) => async (url, options) => { assert.match(url, /^https:\/\/api\.cloudflare\.com\//); assert.equal(options.headers.authorization, "Bearer secret-token"); return new Response(JSON.stringify(data), { status }); };
  const ask = (request, run = session, count = () => true) => askCloudflare(run, { text: "x", facts: FACTS }, "", { root, request, count });
  const good = { choices: [{ message: { content: JSON.stringify(RAW) } }] };
  assert.equal((await ask(reply(200, good))).notes.added.length, 1);
  await assert.rejects(ask(reply(200, { choices: [{ message: { content: null } }] })), { kind: "failed" });
  await assert.rejects(ask(reply(403, { errors: [{ message: "no" }] })), { kind: "signin" });
  await assert.rejects(ask(reply(429, {})), { kind: "limit" });
  await assert.rejects(ask(reply(500, {})), { kind: "failed" });
  await assert.rejects(ask(null, async () => ({ code: 1, stdout: "", all: "Not logged in" })), { kind: "signin" });
  await assert.rejects(ask(null, async () => ({ code: 1, stdout: "", all: "getaddrinfo ENOTFOUND" })), { kind: "failed" });
  await assert.rejects(ask(null, session, () => false), { kind: "limit" });

  const file = join(root, "used.json");
  for (let i = 0; i < DAILY_LIMIT; i += 1) assert.ok(countRequest(file, "2027-01-01"));
  assert.equal(countRequest(file, "2027-01-01"), false);
  assert.ok(countRequest(file, "2027-01-02"));
});

test("joining two versions keeps both sides, and asks when they disagree", () => {
  const clash = (ours, base, theirs, after = "") => `start\n<<<<<<< a\n${ours}||||||| b\n${base}=======\n${theirs}>>>>>>> c\n${after}`;
  assert.equal(settle(clash("one\n", "", "one\ntwo\n", "end\n")), "start\none\ntwo\nend\n", "the longer one holds both");
  assert.equal(settle(clash("one\n", "", "two\n")), "start\none\n\ntwo\n", "two additions at the end of a file");
  assert.equal(settle(clash("one\n", "", "two\n", "end\n")), null, "in the middle a person decides");
  assert.equal(settle(clash("new\n", "old\n", "other\n")), null);
  assert.equal(settle(clash("", "old\n", "old\nmore\n", "end\n")), null, "what one side deleted is not brought back");
});
