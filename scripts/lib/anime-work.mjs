// A drama or a live-action film often carries the very same name as the anime. TMDB
// marks animation with genre 16, so a namesake that lacks it never lends its pictures.
const ANIMATION = 16;
const ANIME_LANGUAGES = ["ja", "zh", "ko", "cn"];
const ANIME_COUNTRIES = ["JP", "CN", "KR", "TW"];

const genreIds = (work) => (work?.genre_ids || (work?.genres || []).map((genre) => genre?.id ?? genre)).map(Number);
const isAsian = (work) => ANIME_LANGUAGES.includes(work?.original_language)
  || (work?.origin_country || []).some((country) => ANIME_COUNTRIES.includes(country));

/** The strict reading, for a search that goes by name alone. */
export const isAnimeWork = (work) => genreIds(work).includes(ANIMATION) && isAsian(work);

/** True only when TMDB states what the work is and it is not animation. */
export const isOtherKindOfWork = (work) => {
  const ids = genreIds(work);
  return ids.length > 0 && !ids.includes(ANIMATION);
};
