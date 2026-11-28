const LULU_HOSTS = ["luluvdo.com", "lulustream.com", "lplaygo.com"];
const EMBED_HOSTS = new Set(["krakenfiles.com", ...LULU_HOSTS, "gupload.xyz", "hentaiplayer.com"]);
const hostPattern = [...EMBED_HOSTS].map(host => host.replaceAll(".", "\\.")).join("|");
const embedLinks = new RegExp(`https://(?:www\\.)?(?:${hostPattern})/[^"'\\s<>\\\\]+`, "gi");

function isLuluStreamHost(host) {
  return LULU_HOSTS.includes(String(host || "").toLowerCase().replace(/^www\./, ""));
}

function isSupportedUnderHentaiEmbed(value) {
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
  const inlineLinks = [...text.matchAll(embedLinks)].map(match => match[0]);
  for (const candidate of [...iframeSources, ...inlineLinks]) {
    try {
      const url = new URL(decodeHtml(candidate).replace(/\\\//g, "/"), "https://www.underhentai.net").href;
      if (isSupportedUnderHentaiEmbed(url)) embeds.add(url);
    } catch { /* Ignore malformed links. */ }
  }
  return [...embeds];
}

module.exports = { isLuluStreamHost, isLuluStreamEmbed, isSupportedUnderHentaiEmbed, parseUnderHentaiEmbeds };
