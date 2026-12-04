import { execFileSync, spawnSync } from "node:child_process";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import playback from "../lib/underhentai-embeds.cjs";
import { readHostReview, REVIEW_CODE, unapprovedLuluPlayers } from "./lib/underhentai-host-review.mjs";

const pendingFile = "pending-lulustream-hosts.json";
const githubPath = "repos/JSolanoDev/AnimeTV/contents/lib/lulustream-hosts.json";
const require = createRequire(import.meta.url);

async function readPending(state) {
  return readHostReview(state, pendingFile).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
}

export async function recordReview(state, resultFile) {
  const result = JSON.parse(await readFile(resultFile, "utf8"));
  const destination = resolve(state, pendingFile);
  if (result.status === "fresh" || result.status === "unchanged") {
    await rm(destination, { force: true });
    return;
  }
  if (result.failureCode !== REVIEW_CODE) return;
  const pending = await readHostReview(process.cwd());
  const hosts = pending.map(sample => sample.host);
  if (JSON.stringify(hosts) !== JSON.stringify(result.hostReview)) {
    throw new Error("Playback host review record does not match the validated refresh report.");
  }
  const previous = await readPending(state);
  const notified = new Set(previous.filter(sample => sample.notified).map(sample => sample.host));
  const added = hosts.filter(host => !notified.has(host));
  console.log("LuluStream host approval pending for " + hosts.join(", ") + ". Run zenkaitv-embed-host --list-hosts for details.");
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (added.length && runtimeDir) {
    const notice = spawnSync("notify-send", ["--app-name=ZenkaiTV", "--urgency=critical",
      "Playback host needs approval", added.join(", ") + "\nRun zenkaitv-embed-host --list-hosts for details."],
    { timeout: 5000, stdio: "ignore", env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: "unix:path=" + runtimeDir + "/bus" } });
    if (notice.status === 0) for (const host of added) notified.add(host);
  }
  const review = pending.map(sample => ({ ...sample, notified: notified.has(sample.host) }));
  await writeFile(destination + ".tmp", JSON.stringify(review) + "\n", { mode: 0o600 });
  await rename(destination + ".tmp", destination);
}

function github(args, input) {
  return execFileSync("gh", ["api", ...args], { input, encoding: "utf8", timeout: 60000 });
}

async function verifySample(sample) {
  // Use the production container's public-only dispatcher for this CLI check.
  require("../ops/cloudflare/container-network.cjs").installContainerNetworkPolicy();
  globalThis.fetch = require("undici").fetch;
  const watch = await fetch(sample.watchUrl, { redirect: "manual", signal: AbortSignal.timeout(15000) });
  if (!watch.ok) {
    await watch.body?.cancel();
    throw new Error("The upstream watch page is unavailable. Approval was not published.");
  }
  const live = unapprovedLuluPlayers(await watch.text(), sample.watchUrl).find(candidate => candidate.host === sample.host);
  if (!live) throw new Error("The upstream watch page no longer advertises " + sample.host + ".");
  process.env.ZENKAI_HOSTED_RUNTIME = "1";
  process.env.ANIME1V_AUTO_START = "false";
  return require("../animetv-server.js").verifyLuluStreamAlias(live.embedUrl);
}

export async function approveHost(state, value, { request = github, verify = verifySample } = {}) {
  const host = playback.luluAliasHost(value);
  const sample = (await readPending(state)).find(candidate => candidate.host === host);
  if (!sample) throw new Error("Choose an observed hostname from zenkaitv-embed-host --list-hosts.");
  const remote = JSON.parse(request([githubPath + "?ref=main"]));
  const allowed = JSON.parse(Buffer.from(remote.content, "base64").toString("utf8"));
  if (!Array.isArray(allowed) || !allowed.length || allowed.some(entry => !entry || entry !== playback.luluAliasHost(entry))
      || !/^[a-f0-9]{40}$/.test(remote.sha)) throw new Error("The trusted hostname list is invalid.");
  if (allowed.includes(host)) {
    console.log("LuluStream hostname " + host + " is already approved on main.");
    return;
  }
  if (!await verify(sample)) {
    throw new Error("Direct playback could not be verified on " + host + ". Approval was not published.");
  }
  const content = Buffer.from(JSON.stringify([...allowed, host], null, 2) + "\n").toString("base64");
  request(["--method", "PUT", githubPath, "--input", "-", "--silent"],
    JSON.stringify({ branch: "main", sha: remote.sha, content, message: "Approve LuluStream playback host " + host }));
  console.log("Verified direct playback and approved LuluStream hostname " + host + ".");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, value] = process.argv.slice(2);
  const state = process.env.ZENKAITV_ADULT_STATE_DIR;
  try {
    if (!state) throw new Error("The adult refresher state directory is required.");
    if (action === "record") await recordReview(state, value);
    else if (action === "approve") await approveHost(state, value);
    else if (action === "list") {
      const pending = await readPending(state);
      if (!pending.length) console.log("No LuluStream host approvals pending.");
      for (const { host } of pending) console.log(host + "  zenkaitv-embed-host --approve-host " + host);
    } else throw new Error("Unknown playback host review action.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
