// Local window for the release engine. ZenkaiTV-Deploy.exe starts this file;
// it can also be run directly with: node tools/deploy/server.mjs
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createEngine } from "./engine.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const STARTUP_LOG = join(tmpdir(), "zenkaitv-deploy.log"); // the .exe shows this when startup fails
const IDLE_EXIT_MS = 10000;

const ASSETS = {
  "/": ["ui/index.html", "text/html; charset=utf-8"],
  "/app.css": ["ui/app.css", "text/css; charset=utf-8"],
  "/app.js": ["ui/app.js", "text/javascript; charset=utf-8"],
  "/icon.png": ["../../logo-mark-192.png", "image/png"]
};

export function createApp({ engineOptions = {}, token = randomBytes(24).toString("hex"), onIdle = () => {} } = {}) {
  const clients = new Set();
  const logs = [];
  let idleTimer = null;
  const send = (client, event, data) => client.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const engine = createEngine({
    root,
    ...engineOptions,
    onState: (state) => clients.forEach((c) => send(c, "state", state)),
    onLog: (line) => {
      logs.push(line);
      if (logs.length > 4000) logs.shift();
      clients.forEach((c) => send(c, "log", [line]));
    }
  });

  function armIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (clients.size) return;
      if (engine.isBusy()) armIdle(); // closing the window never interrupts a release
      else onIdle();
    }, IDLE_EXIT_MS);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const reply = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    // Other websites can reach localhost: require the exact host and a per-run token.
    if (req.headers.host !== `127.0.0.1:${server.address().port}`) return reply(403, { error: "host" });
    if (req.method === "GET" && ASSETS[url.pathname]) {
      const [file, type] = ASSETS[url.pathname];
      return res.writeHead(200, {
        "content-type": type, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
        "content-security-policy": "default-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'"
      }).end(readFileSync(join(here, file)));
    }
    if ((req.headers["x-deploy-token"] || url.searchParams.get("token")) !== token) return reply(403, { error: "token" });

    if (req.method === "GET" && url.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      clients.add(res);
      clearTimeout(idleTimer);
      send(res, "logreset", []);
      send(res, "log", logs);
      send(res, "state", engine.state);
      req.on("close", () => { clients.delete(res); armIdle(); });
      return undefined;
    }
    if (req.method === "GET" && url.pathname === "/ping") return reply(200, { ok: true });
    if (req.method !== "POST") return reply(404, { error: "not found" });

    let body = "";
    for await (const chunk of req) { body += chunk; if (body.length > 20000) return reply(413, { error: "size" }); }
    let data;
    try { data = body ? JSON.parse(body) : {}; } catch { return reply(400, { error: "json" }); }
    if (url.pathname === "/start") {
      if (engine.isBusy() || !["publish", "check"].includes(data.mode)) return reply(409, { error: "busy" });
      logs.length = 0;
      clients.forEach((c) => send(c, "logreset", []));
      engine.start(data.mode, data.message, { news: data.news === true });
      return reply(202, { ok: true });
    }
    if (url.pathname === "/merge") {
      if (engine.isBusy()) return reply(409, { error: "busy" });
      engine.merge(String(data.path || "").slice(0, 1000));
      return reply(202, { ok: true });
    }
    if (url.pathname === "/draft") { engine.draft(String(data.hint || "").trim().slice(0, 500), data.again === true); return reply(202, { ok: true }); }
    if (url.pathname === "/draft/cancel") return reply(200, { ok: engine.cancelDraft() });
    if (url.pathname === "/signin") { engine.signIn(); return reply(202, { ok: true }); }
    if (url.pathname === "/cancel") return reply(200, { ok: engine.cancel() });
    if (url.pathname === "/refresh") { engine.refresh(); return reply(202, { ok: true }); }
    if (url.pathname === "/dismiss") { engine.dismiss(); return reply(200, { ok: true }); }
    return reply(404, { error: "not found" });
  });
  return { server, engine, token, armIdle };
}

function openWindow(url) {
  const env = process.env;
  const candidates = process.platform === "win32" ? [
    [env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe"],
    [env.ProgramFiles, "Microsoft/Edge/Application/msedge.exe"],
    [env.ProgramFiles, "Google/Chrome/Application/chrome.exe"],
    [env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"]
  ].filter(([base]) => base).map(([base, path]) => join(base, path)) : [];
  const browser = candidates.find(existsSync);
  if (browser) {
    // A profile of its own gives the window a fixed size and keeps it out of the user's tabs.
    const profile = join(env.LOCALAPPDATA || homedir(), "ZenkaiTV-Deploy", "window");
    mkdirSync(profile, { recursive: true });
    spawn(browser, [`--app=${url}`, `--user-data-dir=${profile}`, "--window-size=1180,820", "--no-first-run", "--no-default-browser-check", "--disable-sync"],
      { detached: true, stdio: "ignore" }).unref();
  } else if (process.platform === "win32") {
    spawn("rundll32", ["url.dll,FileProtocolHandler", url], { detached: true, stdio: "ignore" }).unref();
  } else console.log(url);
}

async function main() {
  let gitDir;
  try {
    gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, encoding: "utf8", windowsHide: true }).trim();
  } catch {
    throw new Error("No encuentro Git, o esta carpeta no es una copia del repositorio.");
  }
  // One release at a time per checkout: a second launch reopens the first window.
  const lock = join(gitDir, "zenkaitv-deploy.json");
  try {
    const { port, token } = JSON.parse(readFileSync(lock, "utf8"));
    const response = await fetch(`http://127.0.0.1:${port}/ping`, { headers: { "x-deploy-token": token }, signal: AbortSignal.timeout(1500) });
    if (response.ok) return openWindow(`http://127.0.0.1:${port}/#${token}`);
  } catch { /* no other instance */ }

  let githubToken = null;
  try {
    githubToken = execFileSync("gh", ["auth", "token"], { encoding: "utf8", timeout: 4000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch { /* optional: the repo is public, anonymous reads work */ }

  const { server, engine, token, armIdle } = createApp({
    engineOptions: { githubToken },
    onIdle: () => { rmSync(lock, { force: true }); process.exit(0); }
  });
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    writeFileSync(lock, JSON.stringify({ port, token }), { mode: 0o600 });
    openWindow(`http://127.0.0.1:${port}/#${token}`);
    engine.refresh();
    setTimeout(armIdle, 50000); // time for a slow first browser start
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    writeFileSync(STARTUP_LOG, error.message);
    console.error(error.message);
    process.exit(1);
  });
}
