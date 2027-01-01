// Release engine behind ZenkaiTV-Deploy.exe. No dependencies, no UI.
//
// Production is published by .github/workflows/cloudflare-production.yml on every
// push to main, so "deploying" here means: commit, catch up with main, run the
// project's own gates, push, then follow that workflow until the site answers
// with the new version. Anything that fails before the push is undone, leaving
// the changes uncommitted in the working tree.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createMerger } from "./merge.mjs";
import { LOGIN_COMMAND, NOTES_FILE, WriterError, askCloudflare, collectChanges, insertNote, topNote } from "./notes.mjs";

const ANDROID = "android/app/src/main/assets/";
const WORKFLOW = "cloudflare-production.yml";
const WORKFLOW_NAME = "Deploy Cloudflare production";
const MAX_FILE_BYTES = 25 * 1024 * 1024;
// `npm run build` rewrites this tracked file; the repo keeps the committed copy.
const GENERATED = ["homepage-bootstrap.json"];
const WEB_ASSET = /^(?:index\.html|offline\.html|client\.js|styles\.css|service-worker\.js|update-manager\.js|manifest\.webmanifest|(?:js|player|mascot|install)\/.+)$/;

const STEPS = {
  publish: [
    ["prepare", "Preparar la versión"],
    ["check", "Revisar el código"],
    ["test", "Pasar las pruebas"],
    ["build", "Compilar el sitio"],
    ["push", "Subir a GitHub"],
    ["deploy", "Desplegar en Cloudflare"],
    ["verify", "Confirmar en vivo"]
  ],
  check: [
    ["check", "Revisar el código"],
    ["test", "Pasar las pruebas"],
    ["build", "Compilar el sitio"]
  ]
};

const REMOTE_STEPS = [
  [/^Install locked/, "Instalando dependencias"],
  [/^Validate app/, "Repitiendo las pruebas en GitHub"],
  [/^Prepare matching/, "Empaquetando la versión"],
  [/^Test Linux image/, "Probando el servidor"],
  [/^Check real local/, "Probando el sitio completo"],
  [/^Restore and check/, "Revisión final del paquete"],
  [/^Publish only/, "Publicando en Cloudflare"],
  [/^Verify deployment/, "Comprobando la respuesta"]
];

export class DeployError extends Error {
  constructor(title, hint = "") {
    super(title);
    this.hint = hint;
  }
}

/** Why a changed file must stay out of the release, or "" when it can go. */
export function exclusionReason(path, size = 0) {
  const name = path.split("/").pop();
  if (path === "package-lock.json" || path === "deploy-vercel.ps1") return "El proyecto no lo publica";
  if (/^\.env/i.test(name) && name !== ".env.example") return "Puede tener claves";
  if (/\.(?:local|pem|key|p12|pfx|jks|keystore)$/i.test(name)) return "Puede tener claves";
  if (size > MAX_FILE_BYTES) return "Pesa más de 25 MB";
  return "";
}

export const isWebAsset = (path) => WEB_ASSET.test(path.startsWith(ANDROID) ? path.slice(ANDROID.length) : path);

export function parseStatus(raw) {
  return raw.split("\0").filter(Boolean).map((entry) => {
    const code = entry.slice(0, 2);
    const kind = code === "??" || code.includes("A") ? "new" : code.includes("D") ? "deleted" : "changed";
    return { path: entry.slice(3), kind, conflict: /U|AA|DD/.test(code) };
  });
}

export const assetVersion = (html) => Number(String(html).match(/\?v=(\d+)/)?.[1]) || 0;

export function createEngine({
  root,
  liveUrl = "https://zenkaitv.com",
  apiUrl = "https://api.github.com/repos/JSolanoDev/AnimeTV",
  webUrl = "https://github.com/JSolanoDev/AnimeTV",
  gates = { install: "npm ci --no-audit --no-fund", check: "npm run check", test: "npm test", build: "npm run build && npm run build:verify" },
  pollMs = 20000,
  livePollMs = 5000,
  deployTimeoutMs = 40 * 60000,
  githubToken = null,
  writer = askCloudflare,
  onState = () => {},
  onLog = () => {}
}) {
  const state = {
    phase: "idle", mode: "", steps: [], repo: null, repoError: null, refreshing: false,
    live: { version: 0, status: "unknown" }, history: [], result: null, cancellable: false,
    draft: { status: "idle" }, sources: [], merge: { status: "idle" }
  };
  let token = githubToken;
  let child = null;
  let cancelled = false;
  let busy = false;
  let drafting = null;

  const publish = () => onState(state);
  const log = (text) => { for (const line of String(text).split(/\r?\n/)) if (line.trim()) onLog(line); };

  // ---------- processes ----------
  function run(command, args, { shell = false, input, quiet = false, timeout = 0, tracked = false, cwd = root, env, onSpawn } = {}) {
    return new Promise((resolve, reject) => {
      if (tracked && cancelled) return reject(new DeployError("Cancelado"));
      const proc = spawn(command, args, {
        cwd, shell, windowsHide: true, detached: process.platform !== "win32",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", FORCE_COLOR: "0", NO_COLOR: "1", ...env }
      });
      if (tracked) child = proc;
      onSpawn?.(proc);
      let stdout = "";
      let all = "";
      let timedOut = false;
      const timer = timeout ? setTimeout(() => { timedOut = true; kill(proc); }, timeout) : null;
      proc.stdout.setEncoding("utf8").on("data", (d) => { stdout += d; all += d; if (!quiet) log(d); });
      proc.stderr.setEncoding("utf8").on("data", (d) => { all += d; if (!quiet) log(d); });
      proc.stdin.on("error", () => {});
      proc.stdin.end(input ?? "");
      proc.on("error", (error) => { clearTimeout(timer); reject(error); });
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (child === proc) child = null;
        if (tracked && cancelled) reject(new DeployError("Cancelado"));
        else resolve({ code: timedOut ? 124 : code, stdout, all, timedOut });
      });
    });
  }

  function kill(proc) {
    if (!proc?.pid) return;
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true }).on("error", () => {});
    else try { process.kill(-proc.pid, "SIGTERM"); } catch { /* already gone */ }
  }

  const git = (args, options = {}) => run("git", ["-c", "core.quotepath=off", ...args], { quiet: true, ...options });
  async function gitOk(args, options) {
    const result = await git(args, options);
    if (result.code !== 0) {
      log(result.all);
      throw new DeployError("Git no pudo completar una operación", result.all.trim().split("\n").pop());
    }
    return result.stdout;
  }
  const lines = (text) => text.split("\n").map((l) => l.trim()).filter(Boolean);

  async function fetchMain() {
    const result = await git(["fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main"], { timeout: 120000 });
    if (result.code !== 0) {
      log(result.all);
      throw new DeployError("No pude conectar con GitHub", "Revisa tu conexión y que hayas iniciado sesión en GitHub en este equipo.");
    }
  }

  const merger = createMerger({
    root, git, gitOk, exclusionReason, log,
    fail: (title, hint) => { throw new DeployError(title, hint); }
  });

  /** Brings another worktree's version into this folder, as pending changes. */
  async function merge(folder, resolved) {
    if (busy || state.phase !== "idle") return false;
    cancelDraft();
    busy = true;
    state.merge = { status: "working" };
    publish();
    try {
      const { files, version } = await merger.merge(folder, resolved);
      if (files) {
        // One version number everywhere, so no file is served stale.
        const bumped = await run(process.execPath, ["scripts/bump-asset-version.mjs", String(version)], {});
        if (bumped.code !== 0) log("No pude igualar el número de versión; la revisión lo comprobará al publicar.");
      }
      state.draft = { status: "idle" };
      state.merge = { status: "done", text: files ? `Unida: ${files} archivos. Revisa la lista y pulsa Publicar.` : "No había nada nuevo que unir." };
    } catch (error) {
      log(error instanceof DeployError ? error.message : error.stack);
      state.merge = { status: "failed", text: `${error.message}. ${error.hint || ""}` };
    }
    busy = false;
    await refresh();
    return true;
  }

  // ---------- network ----------
  async function api(path) {
    const call = () => fetch(apiUrl + path, {
      headers: { accept: "application/vnd.github+json", "user-agent": "zenkaitv-deploy", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(20000)
    });
    let response = await call();
    if (response.status === 401 && token) { token = null; response = await call(); }
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
    return response.json();
  }

  async function readLive() {
    const url = new URL("/", liveUrl);
    url.searchParams.set("deploy-check", Date.now());
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return assetVersion(await response.text());
  }

  // ---------- reading the project ----------
  async function changedFiles() {
    const entries = parseStatus(await gitOk(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]));
    return entries.map((entry) => {
      let size = 0;
      try { size = statSync(join(root, entry.path)).size; } catch { /* deleted */ }
      return { ...entry, excluded: exclusionReason(entry.path, size) };
    }).sort((a, b) => a.path.localeCompare(b.path));
  }

  async function inspect() {
    const branch = (await gitOk(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    for (const marker of ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
      const path = (await gitOk(["rev-parse", "--path-format=absolute", "--git-path", marker])).trim();
      if (existsSync(path)) throw new DeployError("Hay una operación de Git a medias", "Termina o cancela el merge o rebase pendiente y vuelve a intentarlo.");
    }
    await fetchMain();
    const files = await changedFiles();
    if (files.some((f) => f.conflict)) throw new DeployError("Hay archivos en conflicto", "Resuélvelos en tu editor y vuelve a intentarlo.");
    const commits = lines(await gitOk(["log", "--format=%h %s", "origin/main..HEAD"]));
    const committed = lines(await gitOk(["diff", "--name-only", "--no-renames", "origin/main...HEAD"]));
    const behind = Number(await gitOk(["rev-list", "--count", "HEAD..origin/main"]));
    const mainVersion = assetVersion(await gitOk(["show", "origin/main:index.html"]));
    const localVersion = assetVersion(readFileSync(join(root, "index.html"), "utf8"));
    const going = [...committed, ...files.filter((f) => !f.excluded).map((f) => f.path)];
    const web = going.some(isWebAsset);
    return {
      branch, files, commits, behind, mainVersion, localVersion, web,
      nextVersion: web ? (localVersion > mainVersion ? localVersion : mainVersion + 1) : mainVersion,
      publishable: new Set(going).size,
      news: web && await canAddNews()
    };
  }

  // ---------- what changed, in words ----------
  /** The app shows its news, and nobody has already written them by hand for this release. */
  async function canAddNews() {
    const path = join(root, NOTES_FILE);
    if (!existsSync(path)) return false;
    const mine = topNote(readFileSync(path, "utf8"));
    const main = await git(["show", `origin/main:${NOTES_FILE}`]);
    return Boolean(mine) && mine === topNote(main.code === 0 ? main.stdout : "");
  }

  async function readChanges() {
    const base = (await gitOk(["merge-base", "origin/main", "HEAD"])).trim();
    const pending = (await changedFiles()).filter((f) => !f.excluded);
    const files = new Map(lines(await gitOk(["diff", "--name-status", "--no-renames", "origin/main...HEAD"])).map((line) => {
      const [code, path] = line.split("\t");
      return [path, { path, kind: { A: "new", D: "deleted" }[code] || "changed" }];
    }));
    for (const { path, kind } of pending) files.set(path, { path, kind: files.get(path)?.kind === "new" && kind !== "deleted" ? "new" : kind });
    return collectChanges({
      files: [...files.values()],
      commits: lines(await gitOk(["log", "--format=%h %s", "origin/main..HEAD"])),
      readDiff: async (path, kind) => kind === "new" && existsSync(join(root, path))
        ? readFileSync(join(root, path), "utf8")
        : gitOk(["--literal-pathspecs", "diff", "--no-ext-diff", "--no-color", "--no-renames", "--unified=2", base, "--", path])
    });
  }

  /** Has the AI describe the changes. Repeats the last answer while nothing has changed. */
  async function draft(hint = "", again = false) {
    if (busy || drafting || !state.repo?.publishable) return false;
    const job = { proc: null, stopped: false, abort: new AbortController() };
    drafting = job;
    const before = state.draft;
    state.draft = { ...before, status: "working", startedAt: Date.now() };
    publish();
    let next;
    try {
      const changes = await readChanges();
      if (!again && before.key === changes.key && before.hint === hint && before.status === "ready") next = before;
      else {
        if (!changes.read) throw new WriterError("nothing", "Solo hay datos o copias automáticas.");
        const tracked = (command, args, options) => run(command, args, { ...options, onSpawn: (proc) => { job.proc = proc; if (job.stopped) kill(proc); } });
        const { message, notes } = await writer(tracked, changes, hint, { root, signal: job.abort.signal });
        if (!message) throw new WriterError("failed", "La respuesta llegó vacía.");
        next = { status: "ready", id: randomUUID(), key: changes.key, hint, message, notes, read: changes.read, partial: changes.partial };
      }
    } catch (error) {
      if (!job.stopped) log(`IA: ${error.message}`);
      next = { status: job.stopped ? "idle" : error.kind || "failed" };
    }
    if (drafting === job) drafting = null;
    state.draft = next;
    publish();
    return true;
  }

  function cancelDraft() {
    if (!drafting) return false;
    drafting.stopped = true;
    drafting.abort.abort();
    kill(drafting.proc);
    return true;
  }

  /** Opens Cloudflare's own sign-in in a window of its own. The account never passes through here. */
  function signIn() {
    if (process.platform === "win32") {
      spawn("cmd.exe", [`/d /c start "Cloudflare" cmd /d /c "${LOGIN_COMMAND}"`], { windowsVerbatimArguments: true, windowsHide: true, stdio: "ignore" }).on("error", (error) => log(error.message));
    } else log(`Ejecuta en una terminal: ${LOGIN_COMMAND}`);
    state.draft = { status: "idle" };
    publish();
  }

  async function refresh() {
    if (busy || state.refreshing) return;
    state.refreshing = true;
    publish();
    const [repo, live, history] = await Promise.allSettled([
      inspect(), readLive(), api(`/actions/workflows/${WORKFLOW}/runs?branch=main&per_page=6`)
    ]);
    state.sources = await merger.sources().catch(() => []);
    state.repoError = null;
    if (repo.status === "fulfilled") state.repo = repo.value;
    else { state.repo = null; state.repoError = { title: repo.reason.message, hint: repo.reason.hint || "" }; }
    state.live = live.status === "fulfilled" ? { version: live.value, status: "online" } : { version: 0, status: "unreachable" };
    if (history.status === "fulfilled" && Array.isArray(history.value?.workflow_runs)) {
      state.history = history.value.workflow_runs.map((r) => ({
        title: r.event === "workflow_run" ? "Actualización automática del catálogo" : r.head_commit?.message?.split("\n")[0] || r.display_title,
        sha: r.head_sha.slice(0, 7), status: r.status === "completed" ? r.conclusion : "running", at: r.created_at, url: r.html_url
      }));
    }
    state.refreshing = false;
    publish();
  }

  // ---------- pipeline ----------
  const step = (id) => state.steps.find((s) => s.id === id);
  function detail(id, text) { step(id).detail = text; publish(); }

  async function runStep(id, work) {
    if (cancelled) throw new DeployError("Cancelado");
    const current = step(id);
    Object.assign(current, { status: "running", startedAt: Date.now(), detail: "" });
    log(`── ${current.title}`);
    publish();
    try {
      const text = await work();
      Object.assign(current, { status: "done", endedAt: Date.now(), detail: text || current.detail });
    } catch (error) {
      Object.assign(current, { status: "failed", endedAt: Date.now(), detail: error.message });
      throw error;
    } finally { publish(); }
  }

  async function gate(name, title, hint) {
    const result = await run(gates[name], [], { shell: true, tracked: true });
    if (result.code !== 0) throw new DeployError(title, hint);
  }

  const GATE_HINT = "Abre el registro: las últimas líneas dicen qué archivo y qué comprobación fallaron.";

  async function runGates() {
    await runStep("check", async () => {
      if (!existsSync(join(root, "node_modules/terser"))) {
        detail("check", "Instalando dependencias");
        await gate("install", "No pude instalar las dependencias", "Revisa tu conexión e inténtalo de nuevo.");
      }
      detail("check", "Sintaxis, versiones, copia de Android y seguridad");
      await gate("check", "La revisión encontró un problema", GATE_HINT);
      return "Sin problemas";
    });
    await runStep("test", async () => { await gate("test", "Una prueba falló", GATE_HINT); return "Todas pasaron"; });
    const dirty = new Set((await changedFiles()).map((f) => f.path));
    await runStep("build", async () => {
      try { await gate("build", "El sitio no compiló", GATE_HINT); }
      finally {
        // Never restore anything else: another dirty file may be the user's own edit.
        const restore = (await changedFiles()).filter((f) => GENERATED.includes(f.path) && f.kind === "changed" && !dirty.has(f.path));
        if (restore.length) await gitOk(["checkout", "--", ...restore.map((f) => f.path)]);
      }
      return "Compilado y verificado";
    });
  }

  async function catchUp() {
    await fetchMain();
    if (Number(await gitOk(["rev-list", "--count", "HEAD..origin/main"])) === 0) return;
    detail(state.steps.find((s) => s.status === "running").id, "Uniendo tus cambios con lo último de GitHub");
    const result = await git(["rebase", "--autostash", "origin/main"]);
    if (result.code !== 0) {
      log(result.all);
      await git(["rebase", "--abort"]);
      throw new DeployError("Tus cambios chocan con lo último de GitHub", "Actualiza tu copia de main, resuelve las diferencias y vuelve a publicar.");
    }
  }

  const blob = async (ref, path) => {
    const result = await git(["rev-parse", "--verify", "--quiet", `${ref}:${path}`]);
    return result.code === 0 ? result.stdout.trim() : "";
  };

  /** Copies changed files to the Android mirror, only where both sides matched before. */
  async function syncAndroid() {
    const changed = lines(await gitOk(["diff", "--name-only", "--no-renames", "origin/main", "HEAD"]));
    const copied = [];
    for (const path of changed) {
      const mirror = ANDROID + path;
      if (path.startsWith("android/") || changed.includes(mirror) || !existsSync(join(root, path))) continue;
      const [before, mirrorBefore] = [await blob("origin/main", path), await blob("origin/main", mirror)];
      const isNewAsset = !before && !mirrorBefore && /^(?:js|player)\//.test(path);
      if (!isNewAsset && (!before || before !== mirrorBefore)) continue;
      mkdirSync(dirname(join(root, mirror)), { recursive: true });
      copyFileSync(join(root, path), join(root, mirror));
      copied.push(mirror);
    }
    return copied;
  }

  async function bumpVersion() {
    const changed = lines(await gitOk(["diff", "--name-only", "--no-renames", "origin/main", "HEAD"]));
    const mainVersion = assetVersion(await gitOk(["show", "origin/main:index.html"]));
    const version = assetVersion(readFileSync(join(root, "index.html"), "utf8"));
    if (!changed.some(isWebAsset) || version > mainVersion) return version;
    const result = await run(process.execPath, ["scripts/bump-asset-version.mjs", String(mainVersion + 1)], {});
    if (result.code !== 0) throw new DeployError("No pude subir el número de versión", GATE_HINT);
    return mainVersion + 1;
  }

  async function addAndCommit(paths, message, amend = false) {
    if (paths.length) {
      await gitOk(["--literal-pathspecs", "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: paths.join("\0") });
    }
    await gitOk(amend ? ["commit", "--amend", "--no-edit", "--quiet"] : ["commit", "--quiet", "-F", "-"], { input: message });
  }

  /** Adds the news to the app and its Android copy. They are never worth stopping a release. */
  async function addNews({ id, notes }) {
    if (!(await canAddNews())) return;
    const path = join(root, NOTES_FILE);
    const mirror = join(root, ANDROID + NOTES_FILE);
    const before = readFileSync(path, "utf8");
    const now = new Date();
    const after = insertNote(before, { id, date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`, ...notes });
    if (!after) return log("No pude añadir las novedades a la app; la versión sigue sin ellas.");
    const same = existsSync(mirror) && readFileSync(mirror, "utf8") === before;
    writeFileSync(path, after);
    if (same) writeFileSync(mirror, after);
    log("Novedades añadidas a la app.");
  }

  /** Mirrors and versions whatever sits on top of origin/main. Returns {version, committed}. */
  async function finishRelease(own, news) {
    const source = (await gitOk(["rev-parse", "HEAD"])).trim();
    if (news) await addNews(news);
    await syncAndroid();
    const version = await bumpVersion();
    const extra = (await changedFiles()).filter((f) => !f.excluded).map((f) => f.path);
    if (!extra.length) return { version, committed: own, source, automatic: [] };
    await addAndCommit(extra, `chore: release v${version}`, own);
    return { version, committed: true, source, automatic: extra };
  }

  /** Takes back the version bump and Android copies, so a retry redoes them from the corrected files. */
  async function undoAutomatic({ source, automatic }) {
    for (const path of automatic) {
      // Skip anything edited since: that is the user's work, not ours.
      if ((await git(["--literal-pathspecs", "diff", "--quiet", "HEAD", "--", path])).code !== 0) continue;
      if (await blob(source, path)) await gitOk(["--literal-pathspecs", "checkout", source, "--", path]);
      else rmSync(join(root, path), { force: true });
    }
  }

  async function dependencyGuard() {
    const pick = (text) => { const p = JSON.parse(text); return JSON.stringify([p.dependencies, p.devDependencies, p.optionalDependencies, p.overrides]); };
    if (pick(await gitOk(["show", "HEAD:package.json"])) !== pick(readFileSync(join(root, "package.json"), "utf8"))) {
      throw new DeployError("Cambiaste las dependencias en package.json",
        "GitHub necesita también package-lock.json, y las reglas del proyecto no dejan publicarlo desde aquí. Sube ese cambio a mano.");
    }
  }

  async function publishRelease(message, withNews) {
    let own = false;      // the top commit was created by this run and can be undone
    let pushed = false;
    let version = 0;
    let release = null;
    let news = null;
    const finish = async () => { release = await finishRelease(own, news); ({ version, committed: own } = release); };
    try {
      await runStep("prepare", async () => {
        const repo = await inspect();
        if (repo.branch !== "main") throw new DeployError(`Estás en la rama ${repo.branch}`, "Las versiones se publican desde main. Cambia a main e inténtalo de nuevo.");
        if (!repo.publishable) throw new DeployError("No hay cambios por publicar");
        await dependencyGuard();
        await gitOk(["reset", "--quiet"]);
        const { draft: written } = state;
        // Notes about files that changed after they were written could be wrong: leave them out.
        if (withNews && repo.news && written.notes && (await readChanges()).key === written.key) news = written;
        const paths = (await changedFiles()).filter((f) => !f.excluded).map((f) => f.path);
        if (paths.length) {
          await addAndCommit(paths, message || `Update ZenkaiTV v${repo.nextVersion}`);
          own = true;
        }
        await catchUp();
        await finish();
        state.result = { version };
        return `v${version} lista`;
      });
      await runGates();
      await runStep("push", async () => {
        for (let attempt = 1; ; attempt++) {
          if (cancelled) throw new DeployError("Cancelado");
          state.cancellable = false;
          publish();
          const result = await git(["push", "origin", "HEAD:refs/heads/main"], { timeout: 300000 });
          if (result.code === 0) break;
          log(result.all);
          if (attempt === 3 || !/rejected|fetch first|non-fast-forward/i.test(result.all)) {
            // A dropped connection can hide a push that did land.
            await fetchMain();
            if ((await git(["merge-base", "--is-ancestor", "HEAD", "origin/main"])).code === 0) break;
            throw new DeployError("GitHub no aceptó la subida", "Comprueba que tu sesión de GitHub tenga permiso para publicar en main.");
          }
          // The catalog bot pushed meanwhile: catch up and recheck before retrying.
          state.cancellable = true;
          await catchUp();
          const first = release;
          await finish();
          if (!release.automatic.length) release = { ...first, automatic: [] };
          state.result = { version };
          detail("push", "Entró una actualización del catálogo; revisando de nuevo");
          await gate("check", "La revisión encontró un problema", GATE_HINT);
        }
        pushed = true;
        return `main · ${(await gitOk(["rev-parse", "--short", "HEAD"])).trim()}`;
      });
    } catch (error) {
      state.cancellable = false;
      if (pushed) throw error;
      // The push may have landed even though the connection failed afterwards.
      const landed = own && (await git(["merge-base", "--is-ancestor", "HEAD", "origin/main"])).code === 0;
      if (own && !landed && release) await undoAutomatic(release);
      if (own && !landed) await gitOk(["reset", "--mixed", "--quiet", "HEAD~1"]);
      error.safe = !landed;
      throw error;
    }
    const sha = (await gitOk(["rev-parse", "HEAD"])).trim();
    try {
      await runStep("deploy", () => followDeploy(sha));
      await runStep("verify", () => verifyLive(version));
    } catch (error) {
      error.pushed = true;
      throw error;
    }
    return version;
  }

  async function followDeploy(sha) {
    const deadline = Date.now() + deployTimeoutMs;
    let runId = 0;
    detail("deploy", "Esperando a que GitHub empiece");
    while (Date.now() < deadline) {
      try {
        const current = runId
          ? await api(`/actions/runs/${runId}`)
          : (await api(`/actions/runs?head_sha=${sha}&per_page=30`)).workflow_runs.find((r) => r.name === WORKFLOW_NAME);
        if (current) {
          runId = current.id;
          state.result = { ...state.result, url: current.html_url };
          if (current.status === "completed") {
            if (current.conclusion === "success") return "Publicado";
            if (current.conclusion === "cancelled") {
              // GitHub keeps one queued deploy: a newer main (which contains this commit) replaces ours.
              const newer = (await api(`/actions/workflows/${WORKFLOW}/runs?branch=main&per_page=10`)).workflow_runs
                .filter((r) => r.id > runId && r.conclusion !== "cancelled")[0];
              if (newer) { runId = newer.id; detail("deploy", "Incluido en un despliegue más nuevo"); continue; }
            }
            throw new DeployError(
              current.conclusion === "skipped" ? "El despliegue de producción está desactivado en GitHub" : "El despliegue falló en GitHub",
              "El código ya está en main, pero el sitio sigue con la versión anterior. Abre el despliegue en GitHub para ver el motivo.");
          }
          const job = (await api(`/actions/runs/${runId}/jobs`)).jobs?.[0];
          const active = job?.steps?.find((s) => s.status === "in_progress");
          const label = active && REMOTE_STEPS.find(([pattern]) => pattern.test(active.name))?.[1];
          detail("deploy", label || (current.status === "in_progress" ? "En marcha en GitHub" : "En cola en GitHub"));
        }
      } catch (error) {
        if (error instanceof DeployError) throw error;
        log(`No pude consultar GitHub (${error.message}); vuelvo a intentarlo.`);
      }
      // Anonymous GitHub API calls are limited to 60 per hour.
      const elapsed = Date.now() - step("deploy").startedAt;
      await sleep(token || elapsed < 6 * 60000 ? pollMs : pollMs * 4);
    }
    throw new DeployError("No pude confirmar el despliegue", "Está tardando más de lo normal. Míralo en GitHub.");
  }

  async function verifyLive(version) {
    let last = "";
    for (let attempt = 0; attempt < 36; attempt++) {
      if (attempt) await sleep(livePollMs);
      try {
        const live = await readLive();
        state.live = { version: live, status: "online" };
        if (live < version) { last = `El sitio responde con v${live}`; detail("verify", last); continue; }
        const response = await fetch(new URL("/api/health", liveUrl), { cache: "no-store", signal: AbortSignal.timeout(20000) });
        const health = response.ok ? await response.json() : null;
        if (health?.ok === true) return `v${live} en línea, servidor listo`;
        last = `El servidor responde HTTP ${response.status}`;
      } catch (error) { last = `Sin respuesta del sitio (${error.message})`; }
      detail("verify", last);
    }
    throw new DeployError("Se desplegó, pero no pude confirmarlo en el sitio", `${last}. Abre el sitio y compruébalo.`);
  }

  async function start(mode, message = "", { news = false } = {}) {
    if (busy || !STEPS[mode]) return false;
    cancelDraft();
    busy = true;
    cancelled = false;
    Object.assign(state, {
      phase: "running", mode, result: null, cancellable: true,
      steps: STEPS[mode].map(([id, title]) => ({ id, title, status: "pending", detail: "", startedAt: 0, endedAt: 0 }))
    });
    publish();
    try {
      if (mode === "check") await runGates();
      else await publishRelease(String(message).trim().slice(0, 2000), news);
      state.phase = "success";
      if (mode === "publish") state.draft = { status: "idle" };
    } catch (error) {
      log(error.stack && !(error instanceof DeployError) ? error.stack : error.message);
      state.phase = cancelled ? "cancelled" : "failed";
      state.result = { ...state.result, title: error.message, hint: error.hint || "", pushed: Boolean(error.pushed), safe: error.safe !== false };
    }
    busy = false;
    state.cancellable = false;
    await refresh();
    return true;
  }

  function cancel() {
    if (!busy || !state.cancellable) return false;
    cancelled = true;
    kill(child);
    return true;
  }

  function dismiss() {
    if (busy) return;
    Object.assign(state, { phase: "idle", mode: "", steps: [], result: null });
    publish();
  }

  return { state, refresh, start, cancel, dismiss, merge, draft, cancelDraft, signIn, isBusy: () => busy, webUrl, liveUrl };
}
