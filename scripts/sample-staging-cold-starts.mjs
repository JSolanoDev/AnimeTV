// Read-only Cloudflare staging lifecycle sampler for cold-start qualification.
// Requires CLOUDFLARE_API_TOKEN with "Workers Containers Read" permission.
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const root = "/accounts/82846f471a6cc2b416851facadcd324b/containers/applications/a03fde7e-811b-4c16-acab-0769c989b045";
const origin = "https://zenkaitv-container-staging.juankisantiago.workers.dev";
const token = process.env.CLOUDFLARE_API_TOKEN;
const proofFile = ".cache/v1053-cold-proof.jsonl";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function sampleInstances() {
  const res = await fetch("https://api.cloudflare.com/client/v4" + root + "/instances-v2", {
    headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw Error("Staging lifecycle HTTP " + res.status);
  const body = await res.json();
  assert.ok(body.success && Array.isArray(body.result), "Missing instance list");
  return body.result.map(i => ({ id: i.id, state: i.status.state, updated: i.status.updated_at }));
}

function proof(n, before, after, row) {
  const nav = row.document?.start;
  const ready = row.readiness.find(h => h.status === 200 && Number.isFinite(h.uptimeSeconds));
  const first = row.readiness[0]?.start;
  const trace = ready?.container;
  const freshLaunch = trace?.launch === "accepted" && trace.runningBefore === false && trace.backendAcknowledged === true;
  const running = after.find(i => i.state === "running" && before.some(j =>
    j.id === i.id && Date.parse(i.updated) > Date.parse(j.updated)));
  const correlated = freshLaunch || (running && Date.parse(running.updated) >= nav - 2000
    && Date.parse(running.updated) <= ready?.end + 2000);
  const verified = before.length > 0 && before.every(i => i.state === "inactive" || i.state === "stopped")
    && Boolean(running && correlated && ready && ready.uptimeSeconds <= 2 + (ready.end - nav) / 1000);
  return { n, utc: row.utc, before, after, verified, uptimeSeconds: ready?.uptimeSeconds,
    controllerStartupMs: trace?.elapsedMs ?? null,
    observedProvisioningMs: running && first && Date.parse(running.updated) >= first ? Math.round(Date.parse(running.updated) - first) : null,
    readyMs: ready ? Math.round(ready.end - nav) : null, readiness: row.readiness,
    retries: Math.max(0, row.readiness.length - 1), firstFrameMs: row.firstFrameMs ?? null,
    navigationToFrameMs: row.playback ? Math.round(row.click + row.firstFrameMs - nav) : null,
    seeks: row.seeks, errors: row.errors, cooldowns: row.coolingProviders, failure: row.failure ?? null };
}

// Require independent post-readiness evidence for every provider cooldown.
// A marked controller response must never count against a provider.
function cooldownsSupported(n, trial, row) {
  if (!Array.isArray(trial.cooldowns)) return false;
  if (!trial.cooldowns.length) return true;
  const ready = trial.readiness.find(h => h.status === 200 && Number.isFinite(h.end));
  const source = row ?? JSON.parse(fs.readFileSync(".cache/v1053-cold-" + n + ".jsonl", "utf8").trim());
  return Boolean(ready && source.utc === trial.utc && source.origin === origin
    && trial.cooldowns.every(provider => source.providers.some(p =>
      p.path === "/api/" + provider + "/sources" && p.start >= ready.end && p.starting === false
      && (p.status === 403 || p.status === 429 || (p.status >= 500 && p.status <= 599)))));
}

function finish(n, before, after, row) {
  assert.equal(row.origin, origin, "Expected an isolated staging observation");
  assert.equal(row.index, n % 3, "Unexpected episode rotation");
  const prior = readPrior();
  assert.equal(n, prior.length, "Record trials once in chronological order");
  const last = prior.at(-1);
  if (last) {
    assert.ok(Date.parse(row.utc) > Date.parse(last.utc), "Repeated or out-of-order browser sample");
    const previous = last.after.find(i => i.state === "running");
    assert.ok(before.every(i => Date.parse(i.updated) > Date.parse(previous.updated)), "Missing new idle transition");
  }
  const p = proof(n, before, after, row);
  p.advanced = row.observation?.advanced === true;
  fs.appendFileSync(proofFile, JSON.stringify(p) + "\n");
  assert.ok(p.verified && row.playback && p.advanced && p.seeks.length === 2 && p.seeks.every(Boolean)
    && !p.errors && !p.failure && cooldownsSupported(n, p, row),
    "Inspect the saved trial before continuing");
  if (n === 49) assert.ok(prior.every(passed), "Qualification failed on a prior trial");
}

// An investigation can resume sampling without replacing the failed sample.
// Review never makes a trial successful and cannot waive missing lifecycle proof.
const reviewFile = ".cache/v1053-cold-reviews.jsonl";
function passed(r, i) {
  return !r.failure && !r.errors && r.advanced === true && Number.isFinite(r.firstFrameMs)
    && cooldownsSupported(i, r) && r.seeks?.length === 2 && r.seeks.every(Boolean);
}

function readPrior() {
  const completed = fs.existsSync(proofFile) ? fs.readFileSync(proofFile, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
  const reviews = fs.existsSync(reviewFile) ? fs.readFileSync(reviewFile, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
  for (const [i, r] of completed.entries()) {
    assert.ok(r.n === i && r.verified, "Missing lifecycle proof");
    if (passed(r, i)) continue;
    assert.ok(reviews.some(t => t.n === i && t.utc === r.utc && t.ray && t.ray === r.readiness[0]?.ray
      && t.failure === r.failure && t.finding?.trim()), "Inspect prior incomplete trials");
    console.warn("Retaining reviewed failure at index", i);
  }
  return completed;
}

// This mode accepts read-only control-plane snapshots obtained by the Cloudflare connector.
if (process.argv[2] === "--record") {
  const n = Number(process.argv[3]);
  assert.ok(Number.isInteger(n) && n >= 0 && n < 50);
  const prefix = ".cache/v1053-cold-" + n;
  const { before, after } = JSON.parse(fs.readFileSync(prefix + "-lifecycle.json", "utf8"));
  const row = JSON.parse(fs.readFileSync(prefix + ".jsonl", "utf8").trim());
  finish(n, before, after, row);
} else {
  assert.ok(token, "Use the Cloudflare connector snapshots or an existing read-only container token");
  const completed = readPrior();
  if (completed.length === 50) assert.ok(completed.every(passed), "Qualification failed on a prior trial");
  for (let n = completed.length; n < 50; n++) {
    let before = await sampleInstances();
    while (!before.length || before.some(i => !["inactive", "stopped"].includes(i.state))) {
      await sleep(45000);
      before = await sampleInstances();
    }
    const out = ".cache/v1053-cold-" + n + ".jsonl";
    assert.ok(!fs.existsSync(out), "Prior attempt requires review");
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^(CLOUDFLARE_API_TOKEN$|BENCH_)/i.test(key)) delete env[key];
    }
    const run = spawnSync(process.execPath, ["scripts/benchmark-playback.mjs", out], {
      stdio: "inherit", env: { ...env, BENCH_INDEX: String(n % 3), BENCH_ORIGIN: origin }
    });
    assert.equal(run.status, 0, "Benchmark process failed");
    const row = JSON.parse(fs.readFileSync(out, "utf8").trim());
    let after = await sampleInstances();
    for (let i = 0; i < 5 && !proof(n, before, after, row).verified; i++) {
      await sleep(5000);
      after = await sampleInstances();
    }
    finish(n, before, after, row);
    if (n < 49) await sleep(330000);
  }
}
