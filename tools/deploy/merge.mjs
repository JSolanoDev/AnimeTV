// Brings another copy of the app (a worktree of this repository) into this one
// without losing what either side changed. Nothing is committed or published:
// the result is left as pending changes, ready for "Publicar". The other folder
// is only read.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Rebuilt or refreshed by bots: when both sides touched them, this side's copy wins.
const DATA = /^(?:android\/app\/src\/main\/assets\/)?(?:scraper\/[^/]+\.json|homepage-bootstrap\.json)$/;
const NOTES = /^HANDOFF\.md$/;

const neutral = (text) => text.replace(/\?v=\d+/g, "?v=0").replace(/zenkaitv-v\d+/g, "zenkaitv-v0");
const usedVersion = (text) => Number(text.match(/\?v=(\d+)/)?.[1]) || 0;

/**
 * Settles the clashes where one side only added to what the other has, so nothing is
 * lost by taking the longer one. Returns null when a person has to decide.
 */
export function settle(text) {
  let open = false;
  const out = text.replace(/^<<<<<<< .*\n([\s\S]*?)^\|\|\|\|\|\|\| .*\n([\s\S]*?)^=======\r?\n([\s\S]*?)^>>>>>>> .*(?:\n|$)/gm, (all, ours, base, theirs, at) => {
    const inside = (small, big) => {
      const rest = big.split("\n");
      return small.split("\n").every((line) => { const at = rest.indexOf(line); if (at < 0) return false; rest.splice(0, at + 1); return true; });
    };
    if (ours === theirs) return ours;
    // Without the base lines in both, the shorter side deleted something on purpose.
    if (inside(base, ours) && inside(ours, theirs)) return theirs;
    if (inside(base, theirs) && inside(theirs, ours)) return ours;
    // Both only added something at the end of the file: one goes after the other.
    if (!base.trim() && at + all.length >= text.trimEnd().length) return `${ours.trimEnd()}\n\n${theirs}`;
    open = true;
    return all;
  });
  return open ? null : out;
}

/** Three-way merge of parsed JSON; `clash` collects keys both sides changed differently. */
function mergeJson(base, ours, theirs, path, clash) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (same(ours, theirs) || same(theirs, base)) return ours;
  if (same(ours, base)) return theirs;
  const plain = (v) => v && typeof v === "object" && !Array.isArray(v);
  if (!plain(ours) || !plain(theirs)) { clash.push(path); return ours; }
  const out = {};
  for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    const value = mergeJson(base?.[key], ours[key], theirs[key], `${path}.${key}`, clash);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function createMerger({ root, git, gitOk, exclusionReason, log, fail }) {
  const text = async (args, options) => (await gitOk(args, options)).trim();
  const list = (out) => out.split("\0").filter(Boolean);
  const show = async (ref, path) => {
    const result = await git(["cat-file", "blob", `${ref}:${path}`]);
    return result.code === 0 ? result.stdout : null;
  };

  /** Every other worktree of this repository. */
  async function sources() {
    const out = await gitOk(["worktree", "list", "--porcelain"]);
    const here = resolve(root).toLowerCase();
    return out.split("\n").filter((l) => l.startsWith("worktree "))
      .map((l) => resolve(l.slice(9).trim()))
      .filter((p) => p.toLowerCase() !== here && existsSync(p));
  }

  /** A folder exactly as it is on disk, as a commit. Its own index and files are left alone. */
  async function snapshot(cwd, temp) {
    const env = { GIT_INDEX_FILE: join(temp, `index-${Math.random().toString(36).slice(2)}`) };
    const head = await text(["rev-parse", "HEAD"], { cwd });
    await gitOk(["read-tree", "HEAD"], { cwd, env });
    await gitOk(["add", "-A"], { cwd, env });
    const left = list(await gitOk(["diff", "--cached", "--name-only", "--no-renames", "-z", "HEAD"], { cwd, env }))
      .filter((p) => exclusionReason(p));
    if (left.length) await gitOk(["reset", "--quiet", "HEAD", "--", ...left], { cwd, env });
    const tree = await text(["write-tree"], { cwd, env });
    return { head, tree, commit: await text(["commit-tree", tree, "-p", head, "-m", "zenkaitv snapshot"], { cwd }) };
  }

  /** `resolved` gives the final text of files that were reconciled by hand. */
  async function merge(folder, resolved = new Map()) {
    const source = resolve(String(folder || "").trim().replace(/^"|"$/g, ""));
    const known = (await sources()).find((p) => p.toLowerCase() === source.toLowerCase());
    if (!known) fail("Esa carpeta no es otra copia de este proyecto", "Elige una de la lista.");

    const temp = mkdtempSync(join(tmpdir(), "zenkaitv-merge-"));
    try {
      const ours = await snapshot(root, temp);
      const theirs = await snapshot(known, temp);

      // After a first merge, only what the copy changed since then is new.
      const key = createHash("sha1").update(known.toLowerCase()).digest("hex").slice(0, 12);
      const recordFile = await text(["rev-parse", "--path-format=absolute", "--git-path", `zenkaitv-merge-${key}.json`]);
      let base = "";
      if (existsSync(recordFile)) {
        const record = JSON.parse(readFileSync(recordFile, "utf8"));
        const untouched = await git(["diff", "--quiet", record.before, ours.tree, "--", ...record.paths]);
        if (untouched.code !== 0) base = record.source; // otherwise that merge was thrown away
      }
      base ||= await text(["merge-base", ours.head, theirs.head]);

      const result = await git(["merge-tree", "--write-tree", `--merge-base=${base}`, "--name-only", "--no-messages", "-z", ours.commit, theirs.commit]);
      if (result.code > 1) { log(result.all); fail("Git no pudo comparar las dos versiones", result.all.trim()); }
      const [merged, ...conflicts] = list(result.stdout);

      const versions = [];
      for (const ref of [ours.commit, theirs.commit]) versions.push(usedVersion((await show(ref, "index.html")) || ""));
      const version = Math.max(...versions);

      const env = { GIT_INDEX_FILE: join(temp, "index-result") };
      await gitOk(["read-tree", merged], { env });
      const kept = [];
      const clashes = [];
      for (const path of conflicts) {
        const [b, o, t] = [await show(base, path), await show(ours.commit, path), await show(theirs.commit, path)];
        let content = null;
        if (resolved.has(path)) content = resolved.get(path);
        else if (DATA.test(path) && o !== null) { content = o; kept.push(path); }
        else if (o === null || t === null) clashes.push(path);
        else if (path === "package.json") {
          const bad = [];
          const json = mergeJson(JSON.parse(b || "{}"), JSON.parse(o), JSON.parse(t), "package", bad);
          if (bad.length) clashes.push(path);
          else content = `${JSON.stringify(json, null, 2)}\n`;
        } else {
          const files = [o, b || "", t].map((value, i) => {
            const file = join(temp, `side-${i}`);
            writeFileSync(file, neutral(value));
            return file;
          });
          const three = await git(["merge-file", "-p", ...(NOTES.test(path) ? ["--union"] : ["--diff3"]), ...files]);
          const joined = settle(three.stdout);
          if (three.code > 127 || joined === null) clashes.push(path);
          else content = joined.replace(/\?v=0\b/g, `?v=${version}`).replace(/zenkaitv-v0\b/g, `zenkaitv-v${version}`);
        }
        if (content !== null) {
          const blob = await text(["hash-object", "-w", "--stdin", `--path=${path}`], { input: content });
          await gitOk(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { env });
        }
      }
      if (clashes.length) {
        for (const path of clashes) log(`Choca: ${path}`);
        fail(`Las dos versiones cambiaron lo mismo en ${clashes.length} archivo(s)`, `No se tocó nada. Archivos: ${clashes.join(", ")}`);
      }

      const tree = await text(["write-tree"], { env });
      const changes = list(await gitOk(["diff", "--name-status", "--no-renames", "-z", ours.tree, tree]));
      const write = [];
      const remove = [];
      for (let i = 0; i < changes.length; i += 2) (changes[i] === "D" ? remove : write).push(changes[i + 1]);
      if (write.length) {
        await gitOk(["--literal-pathspecs", "restore", `--source=${tree}`, "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: write.join("\0") });
      }
      for (const path of remove) rmSync(join(root, path), { force: true });

      if (write.length || remove.length) {
        // The ref keeps the snapshot alive until the next merge from this folder.
        await gitOk(["update-ref", `refs/zenkaitv/merged/${key}`, theirs.commit]);
        writeFileSync(recordFile, JSON.stringify({ source: theirs.commit, before: ours.tree, paths: [...write, ...remove] }));
      }
      for (const path of kept) log(`Datos automáticos: se conserva la copia de aquí de ${path}`);
      log(`Unida ${known}: ${write.length} archivos actualizados, ${remove.length} eliminados.`);
      return { files: write.length + remove.length, version };
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }

  return { sources, merge };
}
