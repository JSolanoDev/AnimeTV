// A season, special or film without a wide picture of its own takes the one of its series,
// never its identity: the cover stays its own and no episode comes along.

import { startDates } from "./season-artwork.mjs";

const plain = (title) => String(title || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[☆★♪†]/g, " ");
const TAIL = /(?:\b(?:the animation|movie|film|ova|oad|ona|specials?|especial|tv|picture drama|character dvd|prologue)\b.*|\s(?:\d+(?:st|nd|rd|th)?(?:\s*season)?|[ivx]+|s\d)|[!?.\s]+)$/;

export function familyName(title) {
  let name = plain(title).split(/\s*[:(~]|\s+[-–]\s+/)[0].trim();
  for (let next = ""; next !== name;) { next = name; name = name.replace(TAIL, "").trim(); }
  return name.replace(/[^a-z0-9]+/g, " ").trim();
}

// Relations also join different stories of one author or studio: the names have to agree.
function sharesName(left, right) {
  const clean = (title) => plain(title).replace(/precure/g, "").replace(/[^a-z0-9]+/g, "");
  const a = clean(left), b = clean(right);
  const size = Math.min(7, a.length, b.length);
  if (size < 4) return false;
  for (let at = 0; at + size <= a.length; at += 1) if (b.includes(a.slice(at, at + size))) return true;
  return false;
}

export function shareFamilyArtwork(entries, catalog, airing = {}) {
  // New titles get here before the catalog lists them, and related seasons never do.
  const listed = new Set(catalog.map((item) => item.id));
  const items = [...catalog, ...Object.entries(entries).filter(([id]) => !listed.has(id))
    .map(([id, entry]) => ({ id, title: entry.meta?.romajiTitle || entry.meta?.englishTitle || "" })).filter((item) => item.title)];
  const own = (item) => item && entries[item.id]?.tmdbBackdrop && !entries[item.id].tmdbBackdropFrom;
  const idOf = (item) => String(entries[item.id]?.anilistId || item.anilistId || "");
  const byAniList = new Map();
  for (const item of items) if (idOf(item) && (!byAniList.has(idOf(item)) || (own(item) && !own(byAniList.get(idOf(item)))))) byAniList.set(idOf(item), item);
  const year = (item) => Number(entries[item.id]?.meta?.year || item.year) || 9999;
  const side = (item) => Number(/movie|ova|special/i.test(`${entries[item.id]?.meta?.format || ""} ${item.title}`));
  // The closest one: first a series rather than a film, then the nearest in time.
  const dates = startDates(airing);
  const when = (item) => dates.get(String(entries[item.id]?.anilistId || item.anilistId || "")) || (year(item) < 9999 ? Date.UTC(year(item), 6) : 0);
  const apart = (one, other) => (when(one) && when(other) ? Math.abs(when(one) - when(other)) : 1e15);
  const nearest = (item, others) => [...others].sort((a, b) => (side(a) - side(b)) || (apart(item, a) - apart(item, b)) || (year(a) - year(b)))[0];
  const families = new Map();
  for (const item of items) {
    const name = own(item) ? familyName(item.title) : "";
    if (name.length > 4) families.set(name, [...(families.get(name) || []), item]);
  }
  const shared = [];
  for (const item of items) {
    const entry = entries[item.id];
    if (!entry || (entry.tmdbBackdrop && !entry.tmdbBackdropFrom)) continue;
    const chain = (airing[item.id]?.franchiseSeasons || []).map((season) => byAniList.get(String(season.anilistId)));
    const twin = byAniList.get(idOf(item));
    const source = own(twin) ? twin : nearest(item, chain.filter((other) => own(other) && sharesName(other.title, item.title)))
      || nearest(item, families.get(familyName(item.title)) || []);
    if (!source) continue;
    entry.tmdbBackdrop = entries[source.id].tmdbBackdrop;
    // Borrowed until its own arrives: the status still says whether that was looked for.
    entry.tmdbBackdropFrom = source.id;
    shared.push([item.title, source.title]);
  }
  return shared;
}
