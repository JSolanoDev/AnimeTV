/**
 * ZenkaiTV AdultSourceAdapter
 *
 * A pluggable interface for an 18+ content source, shaped to match the existing
 * AnimeAV1 scraper (login / search / getDetails). This file intentionally
 * Adult providers stay behind the explicit 18+ mode gate and are never merged
 * into the regular catalog surface.
 *
 * Contract (mirror of the AnimeAV1 scraper):
 *
 *   class AnimeAV1Scraper {
 *     login(email, password): Promise<boolean>
 *     search(query, page=1):  Promise<ContentItem[]>   // { id, title, thumbnail, url }
 *     getDetails(id):         Promise<ContentDetails | null>
 *   }
 *
 * ContentItem  (what search/listLatest return — flagged so AdultMode filters it):
 *   { id, title, thumbnail, url, isAdult: true, adultSource: <name> }
 *
 * ContentDetails (what getDetails returns):
 *   { id, title, description, thumbnail, episodes: [{ number, title, url }], isAdult: true }
 */
class AdultSourceAdapter {
  /**
   * @param {object} config - e.g. { name, baseUrl, credentials }
   */
  constructor(config = {}) {
    this.name = config.name || "adult-source";
    this.baseUrl = config.baseUrl || "";
    this.config = config;
    this._session = null;
  }

  static titleKey(value = "") {
    return String(value || "").normalize("NFKC").toLowerCase()
      .replace(/\b(?:the\s+)?animation\b/g, " ")
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
  }

  async _requestCatalog(endpoint) {
    // A sleeping container may need longer than the catalog's response deadline.
    // Local feeds share the app's bounded readiness check before starting that clock.
    if (typeof ensureBackendReady === "function" && /^https?:$/.test(endpoint.protocol)
      && endpoint.origin === new URL(window.location.href).origin) {
      await ensureBackendReady();
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
      const payload = await response.json();
      if (!response.ok || payload.ok === false) {
        throw new Error(payload.error || `${this.name} request failed`);
      }
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Authenticate, if your source needs it (the AnimeAV1 scraper logs in here).
   * @returns {Promise<boolean>} true on success.
   */
  async login(email, password) {
    void email; void password;
    throw new Error(`AdultSourceAdapter[${this.name}].login is not implemented`);
  }

  /**
   * Search the source. MUST return items flagged `isAdult: true` so the rest of
   * the app keeps them out of the default catalog.
   * @returns {Promise<Array<{id,title,thumbnail,url,isAdult:boolean,adultSource:string}>>}
   */
  async search(query, page = 1) {
    void query; void page;
    return [];
  }

  /**
   * Newest releases for the home rail (optional; mirrors AnimeAV1 "latest").
   * @returns {Promise<Array<object>>}
   */
  async listLatest(page = 1) {
    void page;
    return [];
  }

  /**
   * Full details for one item (episodes/streams).
   * @returns {Promise<object|null>}
   */
  async getDetails(id) {
    void id;
    return null;
  }

  /**
   * Resolve a playable URL for an episode/stream (mirrors the source resolvers).
   * @returns {Promise<{url:string,type:string}|null>}
   */
  async resolveStream(id, episode) {
    void id; void episode;
    return null;
  }
}

/**
 * Default no-op adapter. Lets adult mode run end-to-end (toggle, theme, badge,
 * empty catalog) before any real source is connected — nothing is fetched.
 */
class NullAdultSourceAdapter extends AdultSourceAdapter {
  constructor() { super({ name: "none" }); }
  async login() { return false; }
  async search() { return []; }
  async listLatest() { return []; }
  async getDetails() { return null; }
  async resolveStream() { return null; }
}

class UnderHentaiAdultSourceAdapter extends AdultSourceAdapter {
  constructor(config = {}) {
    super({ name: "UnderHentai", baseUrl: "/api/adult/underhentai", ...config });
  }

  async _request(path, params = {}) {
    const endpoint = new URL(`${this.baseUrl}${path}`, window.location.href);
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") endpoint.searchParams.set(key, value);
    });
    if (path === "/catalog") return this._requestCatalog(endpoint);
    const response = await fetch(endpoint, { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw new Error(payload.error || `${this.name} request failed`);
    }
    return payload;
  }

  _isUnavailableUpload(value = "") {
    try {
      const parsed = new URL(String(value));
      return parsed.hostname.toLowerCase() === "static.underhentai.net"
        && parsed.pathname.toLowerCase().startsWith("/uploads/");
    } catch {
      return false;
    }
  }

  _airedYear(aired = "") {
    const match = String(aired).match(/\b(?:19|20)\d{2}\b/);
    return match ? Number(match[0]) : "";
  }

  _normalizedStatus(status = "", aired = "") {
    const normalized = String(status || "").trim().toUpperCase().replace(/\s+/g, "_");
    if (["RELEASING", "FINISHED", "NOT_YET_RELEASED", "CANCELLED", "HIATUS"].includes(normalized)) return normalized;
    const sourceText = `${status} ${aired}`;
    if (/ongoing|currently airing|releasing/i.test(sourceText)) return "RELEASING";
    if (/upcoming|not yet|tba/i.test(sourceText)) return "NOT_YET_RELEASED";
    return aired ? "FINISHED" : "";
  }

  _description(item = {}) {
    const description = String(item.description || "").trim();
    if (description) return description;
    const officialTitle = String(item.officialTitle || "").trim();
    const brand = String(item.brand || "").trim();
    return [
      officialTitle ? `Official title: ${officialTitle}` : "",
      brand ? `Studio: ${brand}` : ""
    ].filter(Boolean).join(" · ") || "UnderHentai title.";
  }

  _bestImage(item = {}) {
    const screenshots = Array.isArray(item.screenshots) ? item.screenshots : [];
    const candidates = [
      item.mainWallpaper,
      item.image,
      item.poster,
      item.cover,
      item.thumbnail,
      item.banner,
      screenshots[0]
    ].map((value) => String(value || "").trim()).filter(Boolean);
    return candidates.find((value) => !this._isUnavailableUpload(value)) || candidates[0] || "";
  }

  _bestBanner(item = {}, fallback = "") {
    const screenshots = Array.isArray(item.screenshots) ? item.screenshots : [];
    return String(
      screenshots[0] ||
      item.highQualityBackground ||
      item.background ||
      item.backdrop ||
      item.banner ||
      item.mainWallpaper ||
      fallback ||
      ""
    ).trim();
  }

  _catalogItem(item = {}, sourceIndex = 0) {
    const episodeCount = Math.max(0, Number(item.episodeCount || 0));
    const sourceOrder = Number.isFinite(Number(item.sourceOrder))
      ? Number(item.sourceOrder)
      : sourceIndex;
    const image = this._bestImage(item);
    const portrait = String(item.adultPortraitCover || "").trim();
    const banner = this._bestBanner(item, image);
    const aired = String(item.aired || "").trim();
    const year = this._airedYear(aired);
    const status = this._normalizedStatus(item.status, aired);
    const officialTitle = String(item.officialTitle || "").trim();
    const brand = String(item.brand || "").trim();
    return {
      ...(item.underReleases?.length ? { underReleases: item.underReleases } : {}),
      id: `adult-underhentai-${item.slug}`,
      adultId: item.slug,
      slug: item.slug,
      title: item.title || item.slug,
      nativeTitle: officialTitle,
      officialTitle,
      aliases: officialTitle ? [officialTitle] : [],
      thumbnail: image,
      image,
      poster: image,
      cover: image,
      coverImage: image,
      mainWallpaper: image,
      adultPortraitCover: portrait || image,
      banner,
      backdrop: banner,
      highQualityBackground: banner || image,
      adultBackground: banner || image,
      underHentaiImage: image,
      underHentaiBackdrop: banner || image,
      screenshots: Array.isArray(item.screenshots) ? item.screenshots : [],
      images: {
        poster: image,
        cover: image,
        thumbnail: image,
        banner,
        backdrop: banner || image
      },
      url: item.url || "",
      siteUrl: item.url || "",
      description: this._description(item),
      genres: Array.isArray(item.genres) ? item.genres : [],
      genre: item.genres?.[0] || "Hentai",
      episode: episodeCount,
      episodeCount,
      totalEpisodes: episodeCount,
      latestAiredEp: episodeCount,
      releaseCount: Math.max(0, Number(item.releaseCount || 0)),
      aired,
      year,
      startYear: year,
      status,
      format: item.format || "",
      brand,
      studios: brand ? [brand] : [],
      source: item.source || this.name,
      isAdult: true,
      adult: true,
      adultSource: item.adultSource || this.name,
      sourceOrder,
      adultDetailsLoaded: false,
      seasons: [],
      episodes: []
    };
  }

  async search(query, page = 1) {
    const payload = await this._request("/catalog", { q: query, page, artwork: "portrait-v3" });
    return (payload.items || []).map((item, index) => this._catalogItem(item, index));
  }

  async listLatest(page = 1, options = {}) {
    const payload = await this._request("/catalog", {
      page,
      refresh: options.refresh ? 1 : "",
      artwork: "portrait-v3"
    });
    return (payload.items || []).map((item, index) => this._catalogItem(item, index));
  }

  async getDetails(id) {
    const slug = String(id || "").replace(/^adult-underhentai-/, "");
    const payload = await this._request("/details", { slug, artwork: "gallery-v4" });
    const item = payload.item || null;
    if (!item) return null;
    const image = this._bestImage(item);
    const banner = this._bestBanner(item, image);
    const rawEpisodes = (item.episodes || []).map((episode, episodeIndex) => {
      const episodeNumber = Number(episode.episode || episode.number || 1) || 1;
      const sourceOptions = (episode.sourceOptions || []).map((source, index) => {
        const resolver = source.streamResolver || source.resolver || {};
        return {
          ...source,
          id: source.id || `${slug}-e${episodeNumber}-entry-${episodeIndex}-source-${index}`,
          label: source.label || source.provider || source.server || `Adult Source ${index + 1}`,
          type: "resolver",
          streamResolver: {
            type: resolver.type || "underhentai",
            endpoint: resolver.endpoint || `/api/adult/underhentai/stream?slug=${encodeURIComponent(slug)}&episode=${encodeURIComponent(episodeNumber)}&release=${encodeURIComponent(source.releaseIndex ?? index)}${source.watchUrl ? `&watch=${encodeURIComponent(source.watchUrl)}` : ""}`
          }
        };
      }).sort((a, b) => {
        const score = (source = {}) => {
          const text = `${source.id || ""} ${source.label || ""} ${source.provider || ""} ${source.streamResolver?.endpoint || ""}`.toLowerCase();
          if (text.includes("veohentai") || text.includes("hentaiplayer") || text.includes("1hanime")) return 0;
          if (text.includes("underhentai")) return 1;
          if (text.includes("kraken")) return 2;
          return 3;
        };
        // Prefer an MP4 release when the same provider offers several formats.
        const mp4 = source => /\bmp4\b/i.test(source.format || "");
        return score(a) - score(b) || Number(mp4(b)) - Number(mp4(a));
      });
      return {
        ...episode,
        id: `${slug}-s1-e${episodeNumber}`,
        season: 1,
        number: episodeNumber,
        episode: episodeNumber,
        image: this._bestImage(episode) || image,
        thumbnail: this._bestImage(episode) || image,
        banner: this._bestBanner(episode, banner || image),
        adultBackground: this._bestBanner(episode, banner || image),
        underHentaiImage: this._bestImage(episode) || image,
        underHentaiBackdrop: this._bestBanner(episode, banner || image),
        server: this.name,
        locked: !sourceOptions.length,
        sourceOptions
      };
    });
    const episodesByNumber = new Map();
    rawEpisodes.forEach((episode) => {
      const existing = episodesByNumber.get(episode.number);
      if (!existing) {
        episodesByNumber.set(episode.number, episode);
        return;
      }
      const seenSources = new Set();
      existing.sourceOptions = [...existing.sourceOptions, ...episode.sourceOptions].filter((source) => {
        const key = source.id || source.streamResolver?.endpoint;
        if (!key || seenSources.has(key)) return false;
        seenSources.add(key);
        return true;
      });
      existing.screenshots = [...new Set([
        ...(existing.screenshots || []),
        ...(episode.screenshots || [])
      ].filter(Boolean))];
      existing.locked = !existing.sourceOptions.length;
    });
    const episodes = [...episodesByNumber.values()].sort((a, b) => a.number - b.number);
    return {
      ...this._catalogItem(item),
      description: this._description(item),
      officialTitle: item.officialTitle || "",
      brand: item.brand || "",
      episode: episodes.length,
      totalEpisodes: episodes.length,
      episodes,
      seasons: [{
        season: 1,
        title: "Season 1",
        sourceTitle: item.title,
        image,
        banner,
        highQualityBackground: banner || image,
        adultBackground: banner || image,
        underHentaiImage: image,
        underHentaiBackdrop: banner || image,
        screenshots: Array.isArray(item.screenshots) ? item.screenshots : [],
        playable: true,
        episodes
      }],
      adultDetailsLoaded: true
    };
  }

  async resolveStream(id, episode) {
    const payload = await this._request("/stream", { slug: id, episode });
    return payload;
  }
}

class HentaiOceanAdultSourceAdapter extends AdultSourceAdapter {
  constructor(config = {}) {
    super({ name: "Hentai Ocean", baseUrl: "/api/adult/hentaiocean", ...config });
  }

  async _request(path, params = {}) {
    const endpoint = new URL(`${this.baseUrl}${path}`, window.location.href);
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") endpoint.searchParams.set(key, value);
    });
    if (path === "/catalog") return this._requestCatalog(endpoint);
    const response = await fetch(endpoint, { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) throw new Error(payload.error || `${this.name} request failed`);
    return payload;
  }

  _catalogItem(item = {}, sourceIndex = 0) {
    const slug = String(item.slug || "").trim();
    const image = String(item.image || item.poster || item.cover || item.thumbnail || "").trim();
    const banner = String(item.highQualityBackground || item.backdrop || item.banner || "").trim();
    const episodeCount = Math.max(0, Number(item.episodeCount || 0));
    const year = String(item.year || item.aired || "").match(/\b(?:19|20)\d{2}\b/)?.[0] || "";
    return {
      ...item,
      id: `adult-hentaiocean-${slug}`,
      adultId: `hentaiocean:${slug}`,
      slug,
      title: item.title || slug.replace(/-/g, " "),
      thumbnail: image,
      image,
      poster: image,
      cover: image,
      coverImage: image,
      mainWallpaper: image,
      adultPortraitCover: image,
      banner,
      backdrop: banner,
      highQualityBackground: banner,
      adultBackground: banner,
      adultCinematicBackdrop: banner,
      hentaiOceanImage: image,
      hentaiOceanBackdrop: banner,
      images: { poster: image, cover: image, thumbnail: image, banner, backdrop: banner },
      description: String(item.description || "").trim(),
      genres: Array.isArray(item.genres) && item.genres.length ? item.genres : ["Hentai"],
      genre: item.genres?.[0] || "Hentai",
      episode: episodeCount,
      episodeCount,
      totalEpisodes: episodeCount,
      latestAiredEp: episodeCount,
      year,
      startYear: year,
      source: this.name,
      adultSource: this.name,
      sourceOrder: Number.isFinite(Number(item.sourceOrder)) ? Number(item.sourceOrder) : sourceIndex,
      isAdult: true,
      adult: true,
      adultDetailsLoaded: false,
      seasons: [],
      episodes: []
    };
  }

  async search(query, page = 1) {
    const payload = await this._request("/catalog", { q: query, page });
    return (payload.items || []).map((item, index) => this._catalogItem(item, index));
  }

  async listLatest(page = 1, options = {}) {
    const payload = await this._request("/catalog", { page, refresh: options.refresh ? 1 : "" });
    return (payload.items || []).map((item, index) => this._catalogItem(item, index));
  }

  async getDetails(id) {
    const slug = String(id || "").replace(/^hentaiocean:/, "").replace(/^adult-hentaiocean-/, "");
    const payload = await this._request("/details", { slug });
    const item = payload.item || null;
    if (!item) return null;
    const mapped = this._catalogItem(item);
    const episodes = (item.episodes || []).map((episode) => ({
      ...episode,
      id: `${slug}-s1-e${Number(episode.number || episode.episode || 1) || 1}`,
      season: 1,
      number: Number(episode.number || episode.episode || 1) || 1,
      episode: Number(episode.number || episode.episode || 1) || 1,
      server: this.name,
      locked: false,
      sourceOptions: Array.isArray(episode.sourceOptions) ? episode.sourceOptions : []
    }));
    return {
      ...mapped,
      description: item.description || mapped.description,
      episode: episodes.length,
      episodeCount: episodes.length,
      totalEpisodes: episodes.length,
      episodes,
      seasons: [{
        season: 1,
        title: "Season 1",
        sourceTitle: mapped.title,
        image: mapped.image,
        banner: mapped.banner,
        highQualityBackground: mapped.banner,
        adultBackground: mapped.banner,
        playable: true,
        episodes
      }],
      adultDetailsLoaded: true
    };
  }

  async resolveStream(id, episode) {
    void id;
    const episodeSlug = typeof episode === "object"
      ? String(episode.slug || "")
      : String(episode || "");
    if (!episodeSlug) return null;
    return this._request("/stream", { episode: episodeSlug });
  }
}

class VeoHentaiAdultSourceAdapter extends AdultSourceAdapter {
  constructor() {
    super({ name: "VeoHentai", baseUrl: "/api/adult/veohentai" });
  }

  async listLatest() {
    const payload = await this._requestCatalog(new URL(this.baseUrl + "/catalog", window.location.href));
    return payload.items.map(({ slug, title, episodes }) => {
      const latest = Math.max(...episodes.map(ep => ep.number));
      const count = new Set(episodes.map(ep => ep.number)).size;
      const card = {
        id: "adult-veohentai-" + slug, adultId: "veohentai:" + slug, slug, title,
        source: this.name, adultSource: this.name, isAdult: true, adult: true,
        genre: "Hentai", genres: ["Hentai"], adultDetailsLoaded: false,
        episode: latest, episodeCount: count, totalEpisodes: count,
        latestAiredEp: latest, veoEpisodes: episodes, episodes: [], seasons: []
      };
      return this.withArtwork(card, episodes);
    });
  }

  withArtwork(show, references) {
    const recent = [...references].sort((a, b) =>
      String(b.publishedAt || "").localeCompare(a.publishedAt || "") || b.number - a.number);
    const veoPoster = recent.find(ep => ep.poster)?.poster || "";
    const veoBackdrop = recent.find(ep => ep.backdrop)?.backdrop || "";
    const studio = recent.find(ep => ep.studio)?.studio;
    const poster = show.adultPortraitCover || show.image || veoPoster;
    const banner = show.highQualityBackground || show.banner || veoBackdrop;
    return {
      ...show, veoPoster, veoBackdrop,
      ...(studio && !show.studios?.length ? { studios: [studio], brand: studio } : {}),
      image: show.image || poster, cover: show.cover || poster, poster: show.poster || poster,
      coverImage: show.coverImage || poster, thumbnail: show.thumbnail || poster,
      mainWallpaper: show.mainWallpaper || poster, adultPortraitCover: poster,
      banner, backdrop: show.backdrop || banner, highQualityBackground: banner,
      adultBackground: show.adultBackground || banner,
      images: { poster, cover: poster, thumbnail: poster, banner, backdrop: banner, ...show.images }
    };
  }

  async search(query) {
    const key = AdultSourceAdapter.titleKey(query);
    return (await this.listLatest()).filter(item => AdultSourceAdapter.titleKey(item.title).includes(key));
  }

  attachEpisodes(show, references) {
    const byNumber = new Map((show.episodes || []).map(ep => [Number(ep.number || ep.episode), ep]));
    show = this.withArtwork(show, references);
    for (const { number, slug, poster, backdrop, edition } of references) {
      const ep = byNumber.get(number) || {
        id: show.slug + "-s1-e" + number, season: 1, number, episode: number,
        title: "Episode " + number, server: this.name
      };
      const endpoint = this.baseUrl + "/stream?episode=" + encodeURIComponent(slug);
      const source = {
        id: "veohentai-" + slug, label: edition ? this.name + " · " + edition : this.name, provider: this.name,
        type: "resolver", streamResolver: { type: "veohentai", endpoint }
      };
      const options = (ep.sourceOptions || []).filter(option => option.id !== source.id);
      const frame = ep.image || backdrop || poster || show.image;
      const firstEdition = options.findIndex(option => option.streamResolver?.type === "veohentai");
      if (edition || firstEdition < 0) options.push(source);
      else options.splice(firstEdition, 0, source);
      byNumber.set(number, {
        ...ep, image: frame, thumbnail: ep.thumbnail || frame,
        banner: ep.banner || backdrop || show.banner,
        screenshots: ep.screenshots?.length ? ep.screenshots : (backdrop ? [backdrop] : []),
        locked: false, sourceOptions: options
      });
    }
    const episodes = [...byNumber.values()].sort((a, b) => a.number - b.number);
    const season = show.seasons?.[0] || { season: 1, title: "Season 1", sourceTitle: show.title };
    return {
      ...show, episodes, veoEpisodes: references, adultDetailsLoaded: true,
      episode: episodes.length, totalEpisodes: episodes.length, episodeCount: episodes.length,
      latestAiredEp: episodes.at(-1)?.number || 0,
      seasons: [{ image: show.image, banner: show.banner, highQualityBackground: show.highQualityBackground,
        ...season, episodes, playable: true }, ...(show.seasons || []).slice(1)]
    };
  }
}

// Verified short names and original titles. Resolve only to a unique existing
// series, leaving numbered sequels, alternate cuts and unmatched episodes alone.
const VEO_SERIES_ALIASES = new Map([
  ["3ping-lovers", "3ping-lovers-ippu-nisai-no-sekai-e-youkoso-the-animation"],
  ["a-beautiful-greed-nulu-nulu", "zton-jingai-animation-a-beautiful-greed-nulu-nulu"],
  ["anata-wa-watashi-no-mono", "anata-wa-watashi-no-mono-do-s-kanojo-to-do-m-kareshi"],
  ["ane-koi", "ane-koi-suki-kirai-daisuki"],
  ["anejiru", "ane-jiru-the-animation-shirakawa-san-shimai-ni-omakase"],
  ["arisa", "moke-moke-taishou-dendou-musume-arisa"],
  ["bichiku-beach", "bi-chiku-beach-nangoku-nyuujoku-satsueikai"],
  ["bondage-game", "bondage-game-shinsou-no-reijou-tachi"],
  ["bubble-de-house-de-the-animation", "bubble-de-house-de-marumarumaru-the-animation"],
  ["buta-no-gotoki", "buta-no-gotoki-sanzoku-ni-torawarete-shojo-o-ubawareru-kyonyuu-himekishi-onna-senshi-zettai-chinpo-nanka-ni-maketari-shinai-the-animation"],
  ["eromanga-mitai-na-koi-shiyou", "eromanga-mitai-na-koi-shiyou-lets-fall-in-love-the-ero-manga"],
  ["furifure", "furifure-the-animation-seifuku-datenshi-no-kagai-jugyou"],
  ["furueru-kuchibiru-fuzzy-lips", "furueru-kuchibiru"],
  ["furyou-ni-hamerarete-jusei-suru-kyonyuu-okaasan", "furyou-ni-hamerarete-jusei-suru-kyonyuu-okaasan-iki-jigoku-ni-ochita-kazoku-no-game-the-animation"],
  ["hamehara-sore-sekuhara-desu", "hamehara"],
  ["hatsu-inu-2-the-animation", "hatsu-inu-2-the-animation-strange-kind-of-woman-again"],
  ["hyakkiya-tantei-jimusho-hyakkiya-hikari-no-youkai-jikenbo", "karada-de-kaiketsu-hyakkiya-tantei-jimusho-hyakkiya-hikari-no-youkai-jikenbo"],
  ["iinari-saimin-kanojo", "iinari-saimin-kanojo-reizoku-sennou-nama-hame-seikatsu"],
  ["iyashite-agerun-saiyuuki-karma-saiyuki", "iyashite-agerun-saiyuuki"],
  ["jitaku-keibiin-2", "jitaku-keibiin-2-haibara-ke-no-ketsuzoku"],
  ["junk-landa", "junk-land-the-animation"],
  ["kateikyoushi-no-onee-san-2", "kateikyoushi-no-onee-san-2-the-animation-h-no-hensachi-agechaimasu"],
  ["kiken-na-mori", "kiken-na-mori-onigokko"],
  ["la-blue-girl", "injuu-gakuen-la-blue-girl"],
  ["makai-kishi-ingrid-re", "makai-kishi-ingrid-re-mesu-buta-dorei-ni-ochita-makai-kishi"],
  ["mama-katsu-midareru-mama-tachi-no-himitsu", "mama-katsu"],
  ["mashou-no-nie-3-hakudaku-no-umi-ni-shizumu-injoku-no-reiki", "mashou-no-nie-3"],
  ["miboujin-nikki", "miboujin-nikki-the-animation-akogare-no-ano-hito-to-hitotsu-yane-no-shita"],
  ["newmanoid-cam", "newmanoid-cam-cam-castin"],
  ["nightmare-x-deathscythe", "nightmare-x-deathscythe-hangyaku-no-resonance"],
  ["nikutai-teni-body-transfer", "nikutai-teni"],
  ["nosewasure", "nosewasure-the-animation-onna-kyoushi-chuuzenji-ayano-no-inutsu-na-kore-kara"],
  ["nudist-beach-ni-shuugakuryokou", "nudist-beach-ni-shuugakuryokou-de-the-animation"],
  ["one-%e2%86%92-shota-%e2%86%90-one-the-animation", "oneshota-the-animation"],
  ["otoko-no-ko-ojou-sama", "otoko-no-ko-ojou-sama-hikaru-to-ayana-no-himitsu"],
  ["otome-chibaku-yuugi", "otome-chibaku-yuugi-kutsujoku-baigaeshi-adv"],
  ["otome-wa-boku-ni-koi-shiteru-trinkle-stars-the-animation-2022", "otome-wa-boku-ni-koi-shiteru-trinkle-stars-the-animation"],
  ["ova-iinchou-wa-saimin-appli-o-shinjiteru", "iinchou-wa-saimin-appli-o-shinjiteru"],
  ["ova-isekai-yarisaa", "isekai-yarisaa"],
  ["ova-jashin-shoukan-inran-kyonyuu-oyako-ikenie-gishiki", "jashin-shoukan-inran-kyonyuu-oyako-ikenie-gishiki"],
  ["ova-oshikake-bakunyuu-gyaru-harem-seikatsu", "oshikake-bakunyuu-gyaru-harem-seikatsu"],
  ["ova-yuugao", "yuugao"],
  ["papa-love", "papa-love-papa-to-icha-ero-shitai-musume-tachi-to-hitotsu-yane-no-shita-de"],
  ["runes-pharmacy", "runes-pharmacy-tiara-tou-no-okusuriya-san"],
  ["saimin-class", "saimin-class-joshi-zenin-shiranai-uchi-ni-ninshin-shitemashita"],
  ["sakuramiya-shimai-no-netorare-kiroku", "sakuramiya-shimai-no-netorare-kiroku-yurisis"],
  ["seito-kaichou-hikaru", "seito-kaichou-hikaru-koukai-shojo-soushitsu"],
  ["shabura-rental-ecchi-na-onee", "shabura-rental-ecchi-na-onee-san-to-no-eroero-rental-obenkyou-the-animation"],
  ["shiiba-san-no-ura-no-kao", "shiiba-san-no-ura-no-kao-with-imouto-lip"],
  ["shiiku-x-kanojo-tenshi-no-kousoku-hen", "shiiku-x-kanojo"],
  ["shikoyaka-naru-toki-mo-hameru", "shikoyaka-naru-toki-mo-hameru-toki-mo"],
  ["shinsei-futanari-idol-dekatama-kei", "shinsei-futanari-idol-dekatama-kei-shasei-no-utage-wa-chouzetsu-max"],
  ["spocon", "spocon-sportswear-complex"],
  ["succubus-appli-gakuen-sai", "succubus-appli-gakuen-saimin"],
  ["taimanin-asagi-3-saikyou-no-taimanin", "taimanin-asagi-3"],
  ["toriko-no-kusari", "toriko-no-kusari-shojo-tachi-o-kegasu-midara-na-kusabi"],
  ["toshoshitsu-no-kanojo-the-animation", "toshoshitsu-no-kanojo-seiso-na-kimi-ga-ochiru-made-the-animation"],
  ["yokujou-bazooka", "yokujou-bazooka-the-animation-tappuri-koi-no-ippatsu-de"]
]);

class CompositeAdultSourceAdapter extends AdultSourceAdapter {
  constructor(adapters = []) {
    const usable = adapters.filter((adapter) => adapter instanceof AdultSourceAdapter);
    super({ name: usable.map((adapter) => adapter.name).join(" + ") || "adult-sources" });
    this.adapters = usable;
    this.primary = usable[0] || new NullAdultSourceAdapter();
    this.hentaiOcean = usable.find((adapter) => adapter instanceof HentaiOceanAdultSourceAdapter) || null;
    this.veo = usable.find(adapter => adapter instanceof VeoHentaiAdultSourceAdapter);
    this._veoMatches = new Map();
    this._oceanCatalog = [];
    this._oceanTitleIndex = new Map();
    this._indexedOceanCatalog = null;
    this._catalogsBySource = new Map();
    this.catalogRefreshComplete = false;
  }

  restoreCatalog(items = []) {
    for (const item of items) {
      if (item.veoEpisodes?.length) {
        this._veoMatches.set(item.adultId, item);
        for (const ep of item.veoEpisodes) {
          const slug = ep.slug?.replace(/-(?:episodio|episode)-\d+$/i, "");
          if (slug && VEO_SERIES_ALIASES.get(slug) === item.slug) this._veoMatches.set("veohentai:" + slug, item);
        }
      }
    }
    for (const adapter of this.adapters) {
      if (this._catalogsBySource.has(adapter)) continue;
      const restored = items.filter((item) => item?.isAdult === true && item.adultSource === adapter.name);
      if (restored.length) this._catalogsBySource.set(adapter, restored);
    }
  }


  _keys(item = {}) {
    return [...new Set([
      item.title,
      item.officialTitle,
      item.nativeTitle,
      item.romajiTitle,
      ...(Array.isArray(item.aliases) ? item.aliases : [])
    ].map((value) => AdultSourceAdapter.titleKey(value)).filter(Boolean))];
  }

  _findExactOceanMatch(item = {}) {
    if (this._indexedOceanCatalog !== this._oceanCatalog) {
      this._oceanTitleIndex = new Map();
      this._oceanCanonicalIndex = new Map();
      const index = (map, key, candidate) => {
        if (key) map.set(key, map.has(key) ? null : candidate);
      };
      for (const candidate of this._oceanCatalog) {
        index(this._oceanCanonicalIndex, AdultSourceAdapter.titleKey(candidate.title), candidate);
        for (const key of this._keys(candidate)) index(this._oceanTitleIndex, key, candidate);
      }
      this._indexedOceanCatalog = this._oceanCatalog;
    }
    const keys = this._keys(item);
    const canonical = AdultSourceAdapter.titleKey(item.title);
    if (this._oceanCanonicalIndex.has(canonical)) return this._oceanCanonicalIndex.get(canonical);
    const matches = new Set(keys.filter(key => this._oceanTitleIndex.has(key)).map(key => this._oceanTitleIndex.get(key)));
    return matches.size === 1 ? matches.values().next().value : null;
  }

  _enrich(primary = {}, ocean = null) {
    if (!ocean) return primary;
    const image = String(ocean.image || ocean.poster || ocean.cover || "").trim();
    const banner = String(ocean.hentaiOceanBackdrop || ocean.highQualityBackground || ocean.backdrop || ocean.banner || "").trim();
    const sourceTitle = primary.title;
    return {
      ...primary,
      sourceTitle,
      title: ocean.title || primary.title,
      aliases: [...new Set([...(primary.aliases || []), sourceTitle, ocean.title].filter(Boolean))],
      description: primary.description || ocean.description || "",
      image: image || primary.image,
      poster: image || primary.poster,
      cover: image || primary.cover,
      coverImage: image || primary.coverImage,
      thumbnail: image || primary.thumbnail,
      mainWallpaper: image || primary.mainWallpaper,
      adultPortraitCover: image || primary.adultPortraitCover || primary.image,
      banner: banner || primary.banner,
      backdrop: banner || primary.backdrop,
      highQualityBackground: banner || primary.highQualityBackground,
      adultBackground: banner || primary.adultBackground,
      adultCinematicBackdrop: banner || primary.adultCinematicBackdrop,
      hentaiOceanImage: image,
      hentaiOceanBackdrop: banner,
      hentaiOceanSlug: ocean.slug,
      images: {
        ...(primary.images || {}),
        poster: image || primary.images?.poster || primary.image,
        cover: image || primary.images?.cover || primary.image,
        thumbnail: image || primary.images?.thumbnail || primary.image,
        banner: banner || primary.images?.banner || primary.banner,
        backdrop: banner || primary.images?.backdrop || primary.backdrop
      }
    };
  }

  _mergeDetailPlayback(primary = {}, ocean = null) {
    if (!ocean) return primary;
    const oceanByEpisode = new Map((ocean.episodes || []).map((episode) => [
      Number(episode.number || episode.episode || 1),
      episode
    ]));
    const episodes = (primary.episodes || []).map((episode) => {
      const episodeNumber = Number(episode.number || episode.episode || 1);
      const fallback = oceanByEpisode.get(episodeNumber);
      if (!fallback) return episode;
      const seenSources = new Set();
      const sourceOptions = [
        ...(episode.sourceOptions || []),
        ...(fallback.sourceOptions || [])
      ].filter((source) => {
        const key = source.id || source.videoUrl || source.externalUrl || source.streamResolver?.endpoint;
        if (!key || seenSources.has(key)) return false;
        seenSources.add(key);
        return true;
      });
      const screenshots = [...new Set([
        ...(episode.screenshots || []),
        ...(fallback.screenshots || []),
        fallback.banner
      ].filter(Boolean))];
      return { ...episode, sourceOptions, screenshots, locked: !sourceOptions.length };
    });
    const byEpisode = new Map(episodes.map((episode) => [Number(episode.number || episode.episode || 1), episode]));
    return {
      ...primary,
      episodes,
      screenshots: [...new Set([
        ...(primary.screenshots || []),
        ...episodes.flatMap((episode) => episode.screenshots || [])
      ].filter(Boolean))],
      seasons: (primary.seasons || []).map((season) => ({
        ...season,
        episodes: (season.episodes || []).map((episode) => (
          byEpisode.get(Number(episode.number || episode.episode || 1)) || episode
        ))
      }))
    };
  }

  _mergeVeo(items, veoItems) {
    // Keep established IDs for favorites and history. Only use unambiguous
    // aliases, preserving season numbers and other meaningful title suffixes.
    const key = text => AdultSourceAdapter.titleKey(text).replace(/\s+/g, "");
    const canonical = new Map();
    const aliases = new Map();
    const bySlug = new Map();
    const merged = [];
    // An explicitly numbered special cut is an alternate source of the same
    // episode. Preserve real sequels with a number in their series title.
    const baseKeys = new Set(veoItems.map(item => key(item.title)));
    const variants = [];
    const series = veoItems.filter(item => {
      const cut = item.title.match(/^(.+?)\s*:?\s+(?:episode|episodio)\s+(\d+)\s*[-–—:]\s*(.+)$/i);
      if (!cut || !baseKeys.has(key(cut[1])) || item.veoEpisodes.length !== 1) return true;
      variants.push({ ...item, title: cut[1],
        veoEpisodes: [{ ...item.veoEpisodes[0], number: Number(cut[2]), edition: cut[3] }] });
      return false;
    });
    for (const item of [...items, ...series, ...variants]) {
      const title = key(item.title) || item.id;
      const matches = new Set(this._keys(item).map(key).map(k => aliases.get(k)).filter(Boolean));
      let target = canonical.get(title);
      if (!target && item.veoEpisodes && matches.size === 1) target = [...matches][0];
      if (!target && item.veoEpisodes && item.slug) target = bySlug.get(item.slug);
      if (!target && item.veoEpisodes) {
        const alias = VEO_SERIES_ALIASES.get(item.slug);
        const candidate = alias && bySlug.get(alias);
        if (candidate && !candidate.veoEpisodes?.length
            && item.veoEpisodes.every(ep => ep.number > 0 && ep.number <= candidate.episodeCount)) {
          target = candidate;
        }
      }
      // An ellipsis in the directory can be a truncated series name. Only
      // accept one full match, at a word boundary, across existing series.
      if (!target && item.veoEpisodes && /(?:\.{3}|…)$/.test(item.title)) {
        const prefix = AdultSourceAdapter.titleKey(item.title);
        if (prefix.length >= 16) {
          const full = merged.filter(row => this._keys(row).some(name => name.startsWith(prefix + " ")));
          if (full.length === 1) target = full[0];
        }
      }
      if (!target) {
        target = { ...item };
        merged.push(target);
      } else {
        if (item.veoEpisodes && item.adultId) this._veoMatches.set(item.adultId, target);
        target.aliases = [...new Set([...(target.aliases || []), item.title, ...(item.aliases || [])])];
        if (item.adultSource === this.hentaiOcean?.name && !target.hentaiOceanSlug) {
          target.hentaiOceanSlug = item.slug;
        }
        if (item.veoEpisodes) {
          const refs = [...(target.veoEpisodes || []), ...item.veoEpisodes];
          target.veoEpisodes = [...new Map(refs.map(ep => [ep.slug, ep])).values()];
          Object.assign(target, this.veo.withArtwork(target, target.veoEpisodes));
          const count = Math.max(target.episodeCount || 0, new Set(refs.map(ep => ep.number)).size);
          target.episode = target.episodeCount = target.totalEpisodes = target.latestAiredEp = count;
        }
      }
      canonical.set(title, target);
      if (item.slug) bySlug.set(item.slug, bySlug.has(item.slug) && bySlug.get(item.slug) !== target ? null : target);
      for (const alias of this._keys(item).map(key)) {
        if (!alias) continue;
        aliases.set(alias, aliases.has(alias) && aliases.get(alias) !== target ? null : target);
      }
    }
    for (const item of merged) {
      if (item.veoEpisodes?.length) this._veoMatches.set(item.adultId, item);
    }
    return merged;
  }

  _mergeCatalogs(primaryItems = [], oceanItems = [], veoItems = []) {
    this._oceanCatalog = oceanItems;
    const claimedOceanIds = new Set();
    const merged = primaryItems.map((item) => {
      const match = this._findExactOceanMatch(item);
      if (match) claimedOceanIds.add(match.id);
      return this._enrich(item, match);
    });
    oceanItems.forEach((item) => {
      if (!claimedOceanIds.has(item.id)) merged.push(item);
    });
    const catalog = this.veo ? this._mergeVeo(merged, veoItems) : merged;
    return catalog.map((item, sourceOrder) => ({ ...item, sourceOrder }));
  }

  async listLatest(page = 1, options = {}) {
    const results = await Promise.allSettled(this.adapters.map((adapter) => adapter.listLatest(page, options)));
    // A failed provider must not replace its last good inventory with an empty list.
    const catalogs = results.map((result, index) => {
      const adapter = this.adapters[index];
      if (result.status === "fulfilled" && Array.isArray(result.value) && result.value.length) {
        this._catalogsBySource.set(adapter, result.value);
        return result.value;
      }
      return this._catalogsBySource.get(adapter) || [];
    });
    this.catalogRefreshComplete = results.length > 0 && results.every((result) => (
      result.status === "fulfilled" && Array.isArray(result.value) && result.value.length > 0
    ));
    const primaryItems = catalogs[0] || [];
    const oceanIndex = this.adapters.indexOf(this.hentaiOcean);
    const oceanItems = oceanIndex >= 0 ? catalogs[oceanIndex] || [] : [];
    const veoItems = catalogs[this.adapters.indexOf(this.veo)] || [];
    if (!primaryItems.length && !oceanItems.length && !veoItems.length) {
      const message = results.map((result) => result.status === "rejected" ? result.reason?.message : "").find(Boolean);
      throw new Error(message || "Adult catalogs are unavailable");
    }
    return this._mergeCatalogs(primaryItems, oceanItems, veoItems);
  }

  async search(query, page = 1) {
    const results = await Promise.allSettled(this.adapters.map((adapter) => adapter.search(query, page)));
    const primaryItems = results[0]?.status === "fulfilled" ? results[0].value : [];
    const oceanIndex = this.adapters.indexOf(this.hentaiOcean);
    const oceanItems = oceanIndex >= 0 && results[oceanIndex]?.status === "fulfilled" ? results[oceanIndex].value : [];
    const veoItems = results[this.adapters.indexOf(this.veo)]?.value || [];
    return this._mergeCatalogs(primaryItems, oceanItems, veoItems);
  }

  async getDetails(id, card = null) {
    const rawId = String(id || "");
    const match = this._veoMatches.get(rawId) || (card?.veoEpisodes?.length ? card : null);
    if (!this.veo || !match) return this._existingDetails(rawId);
    const canonicalId = match.adultId || rawId;
    const existing = canonicalId.startsWith("veohentai:") ? null : await this._existingDetails(canonicalId).catch(() => null);
    return this.veo.attachEpisodes(existing || match, match.veoEpisodes);
  }

  async _existingDetails(rawId) {
    if (/^(?:hentaiocean:|adult-hentaiocean-)/.test(rawId) && this.hentaiOcean) {
      return this.hentaiOcean.getDetails(rawId);
    }
    const details = await this.primary.getDetails(rawId);
    if (!details) return null;
    if (!this._oceanCatalog.length && this.hentaiOcean) {
      this._oceanCatalog = await this.hentaiOcean.listLatest(1).catch(() => []);
    }
    const matchedSlug = this._veoMatches.get(rawId)?.hentaiOceanSlug;
    const oceanMatch = this._findExactOceanMatch(details)
      || (matchedSlug && this._oceanCatalog.find(item => item.slug === matchedSlug));
    const enriched = this._enrich(details, oceanMatch);
    if (!oceanMatch || !this.hentaiOcean) return enriched;
    const oceanDetails = await this.hentaiOcean.getDetails(oceanMatch.id).catch(() => null);
    return this._mergeDetailPlayback(enriched, oceanDetails);
  }

  async resolveStream(id, episode) {
    if (/^(?:hentaiocean:|adult-hentaiocean-)/.test(String(id || "")) && this.hentaiOcean) {
      return this.hentaiOcean.resolveStream(id, episode);
    }
    return this.primary.resolveStream(id, episode);
  }
}

/**
 * Tiny registry so the app can hold a single active adult source and swap it
 * later. Defaults to the null adapter — the app shows the empty 18+ catalog
 * until a real adapter is registered.
 */
const AdultSourceRegistry = (function () {
  "use strict";
  let _active = new NullAdultSourceAdapter();

  return {
    /** Register the active adult source adapter (an AdultSourceAdapter instance). */
    register(adapter) {
      if (adapter instanceof AdultSourceAdapter) _active = adapter;
      return _active;
    },
    /** The currently-active adapter (never null — NullAdultSourceAdapter by default). */
    get() { return _active; },
    /** True once a real (non-null) source has been plugged in. */
    isConfigured() { return !(_active instanceof NullAdultSourceAdapter); }
  };
})();

AdultSourceRegistry.register(new CompositeAdultSourceAdapter([
  new UnderHentaiAdultSourceAdapter(),
  new HentaiOceanAdultSourceAdapter(),
  new VeoHentaiAdultSourceAdapter()
]));

if (typeof window !== "undefined") {
  window.AdultSourceAdapter = AdultSourceAdapter;
  window.NullAdultSourceAdapter = NullAdultSourceAdapter;
  window.UnderHentaiAdultSourceAdapter = UnderHentaiAdultSourceAdapter;
  window.HentaiOceanAdultSourceAdapter = HentaiOceanAdultSourceAdapter;
  window.VeoHentaiAdultSourceAdapter = VeoHentaiAdultSourceAdapter;
  window.CompositeAdultSourceAdapter = CompositeAdultSourceAdapter;
  window.AdultSourceRegistry = AdultSourceRegistry;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    AdultSourceAdapter,
    NullAdultSourceAdapter,
    UnderHentaiAdultSourceAdapter,
    HentaiOceanAdultSourceAdapter,
    VeoHentaiAdultSourceAdapter,
    CompositeAdultSourceAdapter,
    AdultSourceRegistry
  };
}
