import { execFileSync } from "node:child_process";

export function readPublishedArtworkIds(root) {
  try {
    const read = file => JSON.parse(execFileSync("git", ["show", `HEAD:scraper/${file}`], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]
    }));
    return new Set([...Object.keys(read("artwork-map.json").entries || {}),
      ...(read("anime_metadata.json").items || []).map(item => item.id)]);
  } catch { return null; }
}

export function regularArtworkPriority(item, entries, publishedIds) {
  if (entries[item.id]?.status === "identity-repaired") return 3;
  if (publishedIds && !publishedIds.has(item.id)) return 2;
  // A row that only got its identity ("offline-db") was never looked up at all. Behind
  // the rejected ones, which are tried again every night, its turn never came.
  const { status, tmdbBackdrop, tmdbBackdropFrom } = entries[item.id] || {};
  return !status || ((!tmdbBackdrop || tmdbBackdropFrom) && ["offline-db", "seeded", "error"].includes(status)) ? 1 : 0;
}
