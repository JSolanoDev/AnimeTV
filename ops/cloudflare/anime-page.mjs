// The page of an anime, already about that anime when it leaves the edge: its own title,
// description, picture, address and facts. The app is the same one; search engines and
// link previews that do not run it no longer see every anime as the home page.
//
// scripts/build-anime-pages.mjs writes the facts (seo/<shard>.json) with each release.
export const SHARDS = 64;

export function hashText(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return hash >>> 0;
}

export const shardPath = (slug) => `/seo/${hashText(slug) % SHARDS}.json`;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/;

export function animeRoute(pathname) {
  const match = /^\/(anime|watch)\/([^/]+)(?:\/([^/]+))?\/?$/.exec(pathname);
  if (!match || !SLUG.test(match[2]) || (match[1] === "anime" && match[3])) return null;
  const episode = match[1] === "watch" ? /^s\d+(?:-part-\d+)?-e(\d+(?:\.\d+)?)$/.exec(match[3] || "")?.[1] : "";
  return { slug: match[2], episode: episode || "" };
}

const escapeHtml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function describeAnime(html, anime, { origin, episode = "" }) {
  const address = `${origin}/anime/${anime.slug}`;
  const title = episode ? `${anime.name} Episode ${episode} - ZenkaiTV` : anime.title;
  const facts = [anime.movie ? "Film" : anime.episodes ? `${anime.episodes} episode${anime.episodes === 1 ? "" : "s"}` : "",
    anime.year, anime.studio, ...(anime.genres || [])].filter(Boolean).join(" · ");
  const description = episode ? `Watch ${anime.name} episode ${episode} on ZenkaiTV.` : anime.description;
  const data = {
    "@context": "https://schema.org", "@type": anime.movie ? "Movie" : "TVSeries",
    name: anime.name, url: address, description: anime.description,
    ...(anime.alt ? { alternateName: anime.alt } : {}), ...(anime.image ? { image: anime.image } : {}),
    ...(anime.genres?.length ? { genre: anime.genres } : {}), ...(anime.year ? { datePublished: String(anime.year) } : {}),
    ...(!anime.movie && anime.episodes ? { numberOfEpisodes: anime.episodes } : {}),
    ...(anime.studio ? { productionCompany: { "@type": "Organization", name: anime.studio } } : {})
  };
  const head = [
    `<link rel="canonical" href="${escapeHtml(address)}">`,
    `<meta property="og:url" content="${escapeHtml(address)}">`,
    '<meta property="og:site_name" content="ZenkaiTV">',
    anime.image ? `<meta property="og:image" content="${escapeHtml(anime.image)}">` : "",
    `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`
  ].join("");
  const words = `<noscript><h1>${escapeHtml(anime.name)}</h1>${anime.alt ? `<p>${escapeHtml(anime.alt)}</p>` : ""}<p>${escapeHtml(facts)}</p><p>${escapeHtml(anime.description)}</p></noscript>`;
  const meta = (name, value) => [new RegExp(`(<meta ${name} content=")[^"]*(">)`), (_, before, after) => before + escapeHtml(value) + after];
  return [
    [/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(title)}</title>`],
    meta('name="description"', description), meta('property="og:title"', title),
    meta('property="og:description"', description), meta('property="og:type"', anime.movie ? "video.movie" : "video.tv_show"),
    [/<\/head>/, () => `${head}</head>`],
    [/<body[^>]*>/, (body) => body + words]
  ].reduce((page, [find, put]) => page.replace(find, put), html);
}

// null: not an anime the catalog knows, or something is missing. The plain app answers then.
export async function animePage(request, assets) {
  const url = new URL(request.url);
  const route = request.method === "GET" || request.method === "HEAD" ? animeRoute(url.pathname) : null;
  if (!route) return null;
  try {
    const facts = await assets.fetch(new Request(url.origin + shardPath(route.slug)));
    if (!facts.ok || !/json/.test(facts.headers.get("content-type") || "")) return null;
    const shard = await facts.json();
    const anime = Object.hasOwn(shard, route.slug) ? shard[route.slug] : null;
    if (!anime) return null;
    const app = await assets.fetch(new Request(url.origin + "/index.html"));
    if (!app.ok) return null;
    const html = describeAnime(await app.text(), anime, { origin: "https://zenkaitv.com", episode: route.episode });
    const etag = `W/"${hashText(html).toString(36)}-${html.length.toString(36)}"`;
    const headers = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=0, must-revalidate", ETag: etag };
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(request.method === "HEAD" ? null : html, { headers });
  } catch {
    return null;
  }
}
