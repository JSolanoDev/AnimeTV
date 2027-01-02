const { isIP } = require("node:net");
const LULU_HOSTS = Object.freeze(require("./lulustream-hosts.json").map(host => {
  if (!host || host !== luluAliasHost(host)) throw new Error("Invalid approved LuluStream hostname.");
  return host;
}));
const EMBED_HOSTS = new Set(["krakenfiles.com", ...LULU_HOSTS, "gupload.xyz", "hentaiplayer.com"]);
const hostPattern = [...EMBED_HOSTS].map(host => host.replaceAll(".", "\\.")).join("|");
const embedLinks = new RegExp(`https://(?:www\\.)?(?:${hostPattern})/[^"'\\s<>\\\\]+`, "gi");

function isLuluStreamHost(host) {
  return LULU_HOSTS.includes(String(host || "").toLowerCase().replace(/^www\./, ""));
}

function luluAliasHost(value) {
  const host = String(value || "").toLowerCase().replace(/^www\./, "");
  if (host.length > 253 || isIP(host) || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
      || /\.(?:local|localhost|internal|invalid|onion)$/.test(host)) return "";
  return host;
}

// Accept the provider's native video player, never file or folder links.
function isUnderHentaiMegaEmbed(value) {
  return /^https:\/\/mega\.nz\/embed\/[A-Za-z0-9_-]{8}#[A-Za-z0-9_-]{43}$/.test(value);
}

// The StreamOrigin player is only trusted in the dedicated UnderHentai tab.
function isStreamOriginEmbed(value) {
  return typeof value === "string" && /^https:\/\/embedorigin\.cc\/e\/[a-z0-9]{12}$/.test(value);
}

function isSupportedUnderHentaiEmbed(value) {
  if (isStreamOriginEmbed(value)) return true;
  if (isUnderHentaiMegaEmbed(value)) return true;
  try {
    const { protocol, hostname } = new URL(value);
    return (protocol === "https:" || protocol === "http:") && EMBED_HOSTS.has(hostname.replace(/^www\./, ""));
  } catch {
    return false;
  }
}

function isLuluStreamEmbed(value) {
  return isSupportedUnderHentaiEmbed(value) && isLuluStreamHost(new URL(value).hostname);
}

function parseUnderHentaiEmbeds(html, decodeHtml) {
  const text = String(html || "");
  const iframeSources = [...text.matchAll(/<iframe\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)]
    .map(match => match[1] || match[2] || match[3]);
  const embeds = new Set();
  // Only trust the designated player tab. Ignore ads, scripts and unrelated frames.
  if (text.includes("mega.nz/embed/") || text.includes("embedorigin.cc/e/")) {
    const $ = require("./html.cjs").load(text);
    for (const frame of $(".watch-panel .tab-content #sto.tab-pane iframe[allowfullscreen]")) {
      const src = $(frame).attr("src");
      if (isStreamOriginEmbed(src)) embeds.add(src);
    }
    for (const frame of $(".watch-panel .tab-content #mga.tab-pane iframe[allowfullscreen]")) {
      const src = $(frame).attr("src");
      if (isUnderHentaiMegaEmbed(src)) embeds.add(src);
    }
  }
  const inlineLinks = [...text.matchAll(embedLinks)].map(match => match[0]);
  for (const candidate of [...iframeSources, ...inlineLinks]) {
    try {
      const url = new URL(decodeHtml(candidate).replace(/\\\//g, "/"), "https://www.underhentai.net").href;
      if (!isUnderHentaiMegaEmbed(url) && !isStreamOriginEmbed(url) && isSupportedUnderHentaiEmbed(url)) embeds.add(url);
    } catch { /* Ignore malformed links. */ }
  }
  return [...embeds];
}

// Accept only a literal, publisher-supplied ad-free media URL. Never load
// player scripts, generate a playback token or guess a CDN path.
async function streamOriginMedia(page, embed) {
  if (!isStreamOriginEmbed(embed) || !page.body) return "";
  const chunks = [];
  let size = 0;
  // The HTTP probe's timeout ends at the headers. A stalled body must
  // not keep a ready MEGA fallback waiting indefinitely.
  const reader = page.body.getReader();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    reader.cancel().catch(() => {});
  }, 1200);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) return "";
      if (done) break;
      size += value.byteLength;
      if (size > 256 * 1024) {
        reader.cancel().catch(() => {});
        return "";
      }
      chunks.push(value);
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  const $ = require("./html.cjs").load(Buffer.concat(chunks).toString("utf8"));
  for (const script of $("script:not([src])")) {
    const text = $(script).text().trim();
    if (!text.startsWith("self.__next_f.push(") || !text.includes("ad_free")) continue;
    try {
      const [kind, record] = JSON.parse(text.slice(text.indexOf("(") + 1, text.lastIndexOf(")")));
      if (kind !== 1 || typeof record !== "string") continue;
      // React text records specify a UTF-8 byte length, not a JS string length.
      const match = record.match(/(?:^|\n)[a-f0-9]+:T([0-9a-f]{1,6}),(\{"data":.*)/);
      if (!match) continue;
      const length = parseInt(match[1], 16);
      const bytes = Buffer.from(match[2]);
      if (length > bytes.length) continue;
      const { data } = JSON.parse(bytes.subarray(0, length).toString("utf8"));
      if (data?.file_code !== embed.split("/").pop() || data.ad_free !== true) return "";
      for (const [value, extension] of [[data.hls, ".m3u8"], [data.mp4, ".mp4"]]) {
        if (typeof value !== "string" || !value.startsWith("https://")) continue;
        let url;
        try { url = new URL(value); } catch { continue; }
        if (url.username || url.password || url.port || url.hash || !url.pathname.toLowerCase().endsWith(extension)) continue;
        if (/^(?:[a-z0-9-]+\.)*streamorigin\.cc$/.test(url.hostname)) return url.href;
      }
      return "";
    } catch { /* Unknown player metadata is not a playable source. */ }
  }
  return "";
}

module.exports = { streamOriginMedia, isStreamOriginEmbed, isUnderHentaiMegaEmbed, LULU_HOSTS, luluAliasHost, isLuluStreamHost, isLuluStreamEmbed, isSupportedUnderHentaiEmbed, parseUnderHentaiEmbeds };
