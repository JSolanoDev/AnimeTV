// client.js was one file of 30,000 lines and is now several (js/*.js, marked in it with
// "// @part"). Tests that look into it read it whole, each part back in its place.
import { readFileSync } from "node:fs";

export function readAppSource(root = new URL("../../", import.meta.url)) {
  const at = (file) => root instanceof URL ? new URL(file, root) : `${String(root).replace(/[\\/]$/, "")}/${file}`;
  return readFileSync(at("client.js"), "utf8")
    .replace(/^\/\/ @part (js\/[\w-]+\.js)\r?$/gm, (_, file) => readFileSync(at(file), "utf8"));
}
