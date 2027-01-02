// The pages and the rule about which code may run must agree (see update-csp.mjs).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { POLICY_FILES, policyOf, scriptPolicy } from "./update-csp.mjs";

const wanted = scriptPolicy();
assert.doesNotMatch(wanted, /unsafe-inline|unsafe-eval|nonce-/);
for (const name of POLICY_FILES) {
  assert.equal(policyOf(readFileSync(name, "utf8")), wanted, `${name}: run node scripts/update-csp.mjs`);
}
// Written as an attribute it would be blocked, and nobody would notice until it was needed.
const code = ["index.html", "offline.html", "player/player.html", "player/player.js", "client.js", ...readdirSync("js").filter((name) => name.endsWith(".js")).map((name) => `js/${name}`)];
for (const name of code) {
  const found = readFileSync(name, "utf8").match(/<[a-z][^<>]*\son[a-z]+=\\?["'][^"']*["']|href=\\?["']javascript:/i);
  assert.equal(found?.[0], undefined, `${name} has code in an attribute`);
}
console.log("code rules OK");
