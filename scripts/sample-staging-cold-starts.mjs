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
  const running = after.find(i => i.state === "running" && before.some(j => j.id === i.id) && Date.parse(i.updated) >= nav - 2000);
  const verified = before.length > 0 && before.every(i => i.state === "inactive" || i.state === "stopped")
    && Boolean(running && ready && ready.uptimeSeconds <= 2 + (ready.end - nav) / 1000);
  return { n, utc: row.utc, before, after, verified, uptimeSeconds: ready?.uptimeSeconds,
    observedProvisioningMs: running && first ? Math.round(Date.parse(running.updated) - first) : null,
    readyMs: ready ? Math.round(ready.end - nav) : null, readiness: row.readiness,
    retries: Math.max(0, row.readiness.length - 1), firstFrameMs: row.firstFrameMs ?? null,
    navigationToFrameMs: row.playback ? Math.round(row.click + row.firstFrameMs - nav) : null,
    seeks: row.seeks, errors: row.errors, cooldowns: row.coolingProviders, failure: row.failure ?? null };
}

function finish(n, before, after, row) {
  const p = proof(n, before, after, row);
  fs.appendFileSync(proofFile, JSON.stringify(p) + "\n");
  assert.ok(p.verified && row.playback && p.seeks.length === 2 && p.seeks.every(Boolean) && !p.errors && !p.failure,
    "Inspect the saved trial before continuing");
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
  const completed = fs.existsSync(proofFile) ? fs.readFileSync(proofFile, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
  assert.ok(completed.every((r, i) => r.n === i && r.verified && !r.failure && !r.errors && r.seeks?.length === 2 && r.seeks.every(Boolean)), "Inspect prior incomplete trials");
  for (let n = completed.length; n < 50; n++) {
    let before = await sampleInstances();
    while (!before.length || before.some(i => !["inactive", "stopped"].includes(i.state))) {
      await sleep(45000);
      before = await sampleInstances();
    }
    const out = ".cache/v1053-cold-" + n + ".jsonl";
    assert.ok(!fs.existsSync(out), "Prior attempt requires review");
    const run = spawnSync(process.execPath, ["scripts/benchmark-playback.mjs", out], {
      stdio: "inherit", env: { ...process.env, BENCH_INDEX: String(n % 3), BENCH_ORIGIN: origin }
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
