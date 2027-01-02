// Settings, the list of sources, terms and privacy.
// Part of client.js: same global scope, loaded before it, and only declarations.

// cssSafeId, escapeHtml, fullDayName are defined in js/utils.js




// A source/connector is "working" if it's enabled and its status doesn't report
// a failure. Non-working ones are hidden from the Sources page.
function isSourceWorking(source) {
  if (!source || !source.enabled) return false;
  const status = String(source.status || "").toLowerCase();
  if (!status) return true;
  return !/(offline|wrong url|unavailable|error|no titles|no playable|no enabled|disabled|quota|degraded|blocked|failed|not found)/.test(status);
}

// Same rows and boxes as Settings: what it is on the left, what can be done on the right.
function buildSourceCardsHtml() {
  const L = playerWords;
  const status = (value) => {
    const word = String(value || "");
    return ({ Online: L("Online", "En línea"), Standby: L("Ready", "Lista"), Ready: L("Ready", "Lista"), Disabled: L("Off", "Apagada"),
      Offline: L("Offline", "Sin conexión"), "Testing...": L("Testing…", "Probando…"), "Server offline or wrong URL": L("No answer. Check the address.", "No responde. Revisa la dirección.") })[word] || word;
  };
  const line = (title, hint, controls) => `
        <div class="settings-line"><span>${title}${hint ? ` <small>${hint}</small>` : ""}</span>${controls}</div>`;
  const group = (title, rows) => `
      <div class="settings-group"><h4 class="settings-group-label">${title}</h4><div class="settings-box">${rows}</div></div>`;
  const toggle = (attribute, id, name, on) => `<button class="settings-switch focusable ${on ? "is-on" : ""}" data-${attribute}="${escapeHtml(id)}" type="button" role="switch" aria-checked="${on}" aria-label="${escapeHtml(name)}"><b></b></button>`;
  const test = (attribute, id, name) => `<button class="secondary-action focusable" data-${attribute}="${escapeHtml(id)}" type="button" aria-label="${escapeHtml(L(`Test ${name}`, `Probar ${name}`))}">${L("Test", "Probar")}</button>`;
  const scraperHints = {
    animeyt: L("Subtitled episodes in the app's own player.", "Episodios con subtítulos en el reproductor de la app."),
    animeneon: L("Main source for Spanish audio and subtitles.", "Fuente principal de audio y subtítulos en español."),
    animeav1: L("Fast, direct playback.", "Reproducción directa y rápida."),
    jkanime: L("Backup, tried when another one fails.", "Respaldo, se prueba cuando otra falla."),
    tioanime: L("Backup, tried when another one fails.", "Respaldo, se prueba cuando otra falla.")
  };
  const own = state.localSources.filter((s) => isSourceWorking(s) && !s.hidden && s.id !== LOCAL_FINDER_SOURCE_ID);
  return group(L("Playback", "Reproducción"), PLAYBACK_SCRAPERS.map((scraper) => line(escapeHtml(scraper.name.replace(/ Backup$/, "")), scraperHints[scraper.id] || escapeHtml(scraper.desc),
    `<div class="source-controls">${test("scraper-test", scraper.id, scraper.name)}${toggle("scraper-toggle", scraper.id, scraper.name, isScraperEnabled(scraper.id))}</div>`)).join(""))
    + group(L("Your sources", "Tus fuentes"), own.map((source) => {
      const name = source.name || L("Unnamed source", "Fuente sin nombre");
      return line(escapeHtml(name), escapeHtml([status(source.status || "Disabled"), resolveSourceEndpoint(source.endpoint)].filter(Boolean).join(" · ")),
        `<div class="source-controls">
          ${source.id === "anime1v-spanish" ? `<input class="focusable" type="password" value="${escapeHtml(getAnime1vApiKey())}" placeholder="${L("API key", "Clave de API")}" aria-label="${L("Anime1v API key", "Clave de API de Anime1v")}" data-anime1v-key>` : ""}
          <button class="secondary-action focusable" data-source-remove="${escapeHtml(source.id)}" type="button">${L("Remove", "Quitar")}</button>
          ${test("source-test", source.id, name)}${toggle("source-toggle", source.id, name, Boolean(source.enabled))}</div>`);
    }).join("") + line(L("Add a source", "Añadir una fuente"), L("The address of a catalog of your own, local or HTTPS.", "La dirección de un catálogo propio, local o HTTPS."),
      `<button class="secondary-action focusable" data-source-add type="button">${L("Add", "Añadir")}</button>`))
    + group(L("Details and artwork", "Datos e imágenes"), line("ZenkaiTV", L("Titles, seasons and artwork.", "Títulos, temporadas e imágenes."), `<span class="settings-stat">${escapeHtml(status(state.apiStatus.metadata))}</span>`)
      + line("AniList · Jikan", L("Schedule, ratings and descriptions.", "Horario, puntuaciones y descripciones."), `<span class="settings-stat">${escapeHtml(status(state.apiStatus.direct))}</span>`));
}

function renderSources() {
  if (!sourcesGrid || !sourceSummary) return;
  sourceSummary.textContent = playerWords("Where the episodes and the details come from.", "De dónde vienen los episodios y sus datos.");
  const html = buildSourceCardsHtml();
  if (sourcesGrid._html === html) return;
  // Redrawn while in use: the button that was pressed keeps the focus.
  const held = sourcesGrid.contains(document.activeElement)
    ? [...document.activeElement.attributes].find((item) => item.name.startsWith("data-") && item.name !== "data-tip") : null;
  sourcesGrid._html = html;
  sourcesGrid.innerHTML = html;
  wireSourceButtons(sourcesGrid);
  if (held) [...sourcesGrid.querySelectorAll(`[${held.name}]`)].find((item) => item.getAttribute(held.name) === held.value)?.focus({ preventScroll: true });
}

function renderTermsHtml() {
  return `<div class="settings-legal-section">
    <h4>Terms of Service</h4>
    <p>Last updated: May 2026</p>
    <h4>1. Acceptance of Terms</h4>
    <p>By using ZenkaiTV you agree to these Terms of Service. If you do not agree, please stop using the application immediately.</p>
    <h4>2. Purpose of the Application</h4>
    <p>ZenkaiTV is a personal media organizer and catalog browser. It aggregates publicly available metadata from third-party APIs (AniList, Jikan, and configured external addons) to help you discover, track, and play anime content.</p>
    <h4>3. Content & Copyright</h4>
    <p>ZenkaiTV does not host, store, or distribute any copyrighted video content. All video streams are provided by third-party sources that you configure. You are solely responsible for ensuring that your use of any linked content complies with applicable copyright laws in your jurisdiction.</p>
    <h4>4. Third-Party Sources</h4>
    <p>You may connect external addons and catalog endpoints. ZenkaiTV is not responsible for the content, availability, or legality of any third-party source. By adding a source you confirm that you have the right to access it.</p>
    <h4>5. No Warranty</h4>
    <p>ZenkaiTV is provided "as is" without warranties of any kind. We do not guarantee uninterrupted access, accuracy of metadata, or availability of any streaming endpoint. Catalog data depends entirely on third-party APIs that may change or become unavailable.</p>
    <h4>6. Limitation of Liability</h4>
    <p>To the fullest extent permitted by law, the developers of ZenkaiTV are not liable for any indirect, incidental, or consequential damages arising from your use of this application.</p>
    <h4>7. Changes to Terms</h4>
    <p>These terms may be updated at any time. Continued use of the application after changes are posted constitutes acceptance of the revised terms.</p>
    <h4>8. Governing Law</h4>
    <p>These terms are governed by the laws of the jurisdiction in which the application developer resides, without regard to conflict-of-law principles.</p>
  </div>`;
}

function renderPrivacyHtml() {
  return `<div class="settings-legal-section">
    <h4>Privacy Policy</h4>
    <p>Last updated: May 2026</p>
    <h4>1. Data We Collect</h4>
    <p>ZenkaiTV stores all user data locally on your device using <code>localStorage</code>. This includes:</p>
    <ul>
      <li>Your favorite shows and watch history</li>
      <li>UI preferences (language, theme, volume, motion)</li>
      <li>Configured source endpoints and API keys</li>
      <li>Cached API responses (metadata, episode lists)</li>
    </ul>
    <h4>2. Data We Do NOT Collect</h4>
    <p>We do not collect, transmit, or store any of your personal data on external servers. ZenkaiTV has no analytics, no telemetry, no accounts, and no login system.</p>
    <h4>3. Third-Party API Requests</h4>
    <p>When you use ZenkaiTV, the app makes requests to third-party APIs (AniList, Jikan, and any sources you configure). Official trailers and their thumbnails come from YouTube (privacy-enhanced mode) or Dailymotion; you can turn automatic previews off in Settings → Playback. These services have their own privacy policies. Your IP address may be visible to those services as part of normal internet traffic.</p>
    <h4>4. Local Storage</h4>
    <p>All cached metadata and preferences are stored in your browser's <code>localStorage</code>. You can clear this data at any time from Settings → Data → Clear metadata cache, or through your browser's developer tools. Cache entries expire automatically based on their configured TTL.</p>
    <h4>5. API Keys</h4>
    <p>Any API keys you enter (e.g., for Anime1v) are stored locally in your browser only. They are never transmitted to the ZenkaiTV developers or any third party other than the specific service the key belongs to.</p>
    <h4>6. Children's Privacy</h4>
    <p>ZenkaiTV is not directed at children under 13. We do not knowingly collect information from children. If you believe a child is using the application inappropriately, please refer to your device's parental controls.</p>
    <h4>7. Changes to This Policy</h4>
    <p>We may update this Privacy Policy from time to time. The "last updated" date at the top reflects when changes were last made. Continued use of the application constitutes acceptance.</p>
    <h4>8. Contact</h4>
    <p>For privacy-related questions, please open an issue in the project repository or contact the developer directly.</p>
  </div>`;
}

// "Source | 10 titles | 20 episodes", without the source and in the app's language.
function settingsCatalogText() {
  const counts = String(state.catalogStatus || "").split(" | ").slice(1).join(" · ");
  if (!counts) return state.appLanguage === "es" ? "Sincronizando…" : "Syncing…";
  return state.appLanguage === "es" ? counts.replace(/titles?/, "títulos").replace(/episodes?/, "episodios") : counts;
}

let _settingsHtml = "";
let _settingsTab = "";

function renderSettings() {
  // Its nodes are replaced without changing height: the stops have to be set again.
  if (typeof scheduleFitScreens === "function") scheduleFitScreens();
  if (!settingsGrid) return;
  refreshCatalogStatus();   // show totals for the currently-active (regular/18+) catalog
  const language = state.appLanguage;
  const preferences = getLanguagePreferences();
  const watchLanguage = state.watchLanguageChoice || (preferences.audio === "spanish" ? "spanish" : "sub");
  const ui = state.uiPreferences;
  const appInstalled = isAppInstallationComplete();
  const installReminderDisabled = isInstallRecommendationPermanentlyDisabled();
  const L = (english, spanish) => (language === "es" ? spanish : english);
  const adultMode = typeof AdultMode !== "undefined" && AdultMode.isEnabled();
  const activeLegalTab = state.activeLegalTab || "terms";
  const icon = (paths) => `<svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  const sections = {
    general: [L("General", "General"), icon('<path d="M4 7h10m4 0h2M4 17h2m4 0h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>')],
    player: [L("Playback", "Reproducción"), icon('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m10.5 9.2 4.5 2.8-4.5 2.8Z"/>')],
    accessibility: [L("Accessibility", "Accesibilidad"), icon('<circle cx="12" cy="4.5" r="1.6"/><path d="M4.5 8.5 12 10l7.5-1.5M12 10v4.5m0 0L8.5 21M12 14.5l3.5 6.5"/>')],
    data: [L("Data", "Datos"), icon('<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.500 6v12c0 1.660 3.360 3 7.500 3s7.500-1.340 7.500-3V6M4.500 12c0 1.660 3.360 3 7.500 3s7.500-1.340 7.500-3"/>')],
    shortcuts: [L("Shortcuts", "Atajos"), icon('<rect x="2.500" y="6" width="19" height="12" rx="2.500"/><path d="M6.500 10h.01M10 10h.01M14 10h.01M17.500 10h.01M8 14h8"/>')],
    ...(typeof ReleaseNotes !== "undefined" ? { news: [L("What's new", "Novedades"), icon('<path d="m12 3.500 1.900 5.100 5.100 1.900-5.100 1.900L12 17.500l-1.900-5.100L5 10.500l5.100-1.900Z"/><path d="M19 16.500v4m-2-2h4"/>')] } : {}),
    ...(typeof Feedback !== "undefined" ? { feedback: [typeof onTv === "function" && onTv() ? L("Diagnostics", "Diagnóstico") : L("Feedback", "Comentarios"), icon('<path d="M20.500 12a7.500 7.500 0 0 1-7.500 7.500H4.500l1.600-2.900A7.500 7.500 0 1 1 20.500 12Z"/><path d="M9 10.500h7M9 13.500h4.500"/>')] } : {}),
    legal: [L("About", "Acerca de"), icon('<circle cx="12" cy="12" r="8.500"/><path d="M12 11v5m0-8.200v.1"/>')]
  };
  const activeTab = sections[state.activeSettingsTab] ? state.activeSettingsTab : "general";
  const row = (title, hint, control, extra = "") => `
        <div class="settings-line${extra}">
          <span>${title}${hint ? ` <small>${hint}</small>` : ""}</span>
          ${control}
        </div>`;
  const toggle = (key, title, hint) => row(title, hint, `<button class="settings-switch focusable ${ui[key] ? "is-on" : ""}" data-toggle-pref="${key}" type="button" role="switch" aria-checked="${Boolean(ui[key])}" aria-label="${escapeHtml(title)}"><b></b></button>`);
  const segment = (attribute, current, options) => `<div class="settings-row settings-segment">${options.map(([value, label]) => `
            <button class="settings-choice focusable ${current === value ? "is-selected" : ""}" data-${attribute}="${value}" type="button" aria-pressed="${current === value}">${label}</button>`).join("")}
          </div>`;
  const group = (title, rows) => `
        <div class="settings-group"><h4 class="settings-group-label">${title}</h4>
        <div class="settings-box">${rows}</div></div>`;
  const keys = (rows) => rows.map(([label, ...combo]) => `
        <div class="settings-shortcut-row"><span>${label}</span><span class="settings-keys">${combo.map((key) => `<kbd>${key}</kbd>`).join("")}</span></div>`).join("");
  const panel = (tab, intro, body) => `
      <section class="settings-panel ${activeTab === tab ? "is-active" : ""}" id="settings-${tab}" data-settings-panel="${tab}" aria-labelledby="settings-title-${tab}" ${activeTab === tab ? "" : "hidden"}>
        <div class="settings-panel-head"><div>
          <h3 id="settings-title-${tab}">${sections[tab][0]}</h3>
          <p>${intro}</p>
        </div></div>${body}
      </section>`;
  const volume = Math.round(Math.max(0, Math.min(1, Number(ui.defaultVolume ?? 0.1))) * 100);
  const quality = Number(ui.playerQuality || 0);

  const html = `
    <nav class="settings-rail" aria-label="${L("Settings sections", "Secciones de ajustes")}">
      ${Object.entries(sections).map(([tab, [label, glyph]]) => `
      <button class="settings-rail-item focusable ${activeTab === tab ? "is-selected" : ""}${tab === "news" && ReleaseNotes.unread() ? " has-news" : ""}" data-settings-nav="${tab}" type="button"${activeTab === tab ? ' aria-current="true"' : ""}>${glyph}<span>${label}</span></button>`).join("")}
    </nav>

    <div class="settings-console">
      ${panel("general", L("Language, content and the app on this device.", "Idioma, contenido y la app en este dispositivo."),
    group(L("Language", "Idioma"),
      row(t("appLanguage"), "", segment("app-language", language, [["en", "English"], ["es", "Español"]]))
      + row(L("Anime titles", "Títulos de anime"), L("How names appear across the app", "Cómo se muestran los nombres en la app"),
        segment("title-language", ui.titleLanguage === "romaji" ? "romaji" : "english", [["english", L("English", "Inglés")], ["romaji", "Romaji"]])))
    + group(L("Home", "Inicio"),
      toggle("autoplayHero", L("Rotate featured anime", "Rotar los destacados"), L("Move to the next title automatically", "Pasa al siguiente título automáticamente"))
      + toggle("videoPreviews", L("Video previews", "Avances en vídeo"), L("Play official trailers, muted, on Home, cards and details. Uses more data.", "Reproduce tráileres oficiales sin sonido en Inicio, tarjetas y fichas. Consume más datos.")))
    + group(L("Content", "Contenido"),
      row(L("18+ mode", "Modo 18+"), L("Show only adult content. Off by default.", "Muestra solo contenido para adultos. Desactivado por defecto."),
        `<button class="settings-switch focusable ${adultMode ? "is-on" : ""}" data-toggle-adult-mode type="button" role="switch" aria-checked="${adultMode}" aria-label="${L("18+ mode", "Modo 18+")}"><b></b></button>`, " adult-mode-highlight"))
    + group(t("installSettingsGroup"),
      row(t("installSettingsTitle"), t(installReminderDisabled ? "installSettingsMessageHidden" : "installSettingsMessage"),
        `<button class="secondary-action focusable" data-install-app type="button" ${appInstalled ? "disabled" : ""}>${t(appInstalled ? "installInstalled" : "installAction")}</button>`)))}

      ${panel("player", L("How episodes start, look and follow one another.", "Cómo empiezan, se ven y se encadenan los episodios."),
    group(L("Episodes", "Episodios"),
      toggle("autoplayNext", L("Autoplay next episode", "Siguiente episodio automático"), L("With a countdown you can cancel", "Con una cuenta atrás que puedes cancelar"))
      + (LATINO_DUB_ENABLED ? row(L("Anime version", "Versión del anime"), L("Preferred language for new episodes", "Idioma preferido para nuevos episodios"),
        segment("watch-language-setting", watchLanguage, [["spanish", "Latino"], ["sub", "Sub Español"]])) : ""))
    + group(L("Picture and sound", "Imagen y sonido"),
      row(L("Picture size", "Tamaño de imagen"), L("Fit shows it whole, Zoom crops the edges, Stretch fills the screen", "Ajustar la muestra completa, Zoom recorta los bordes, Estirar llena la pantalla"),
        segment("player-fit-setting", ui.playerFit || "contain", [["contain", L("Fit", "Ajustar")], ["cover", "Zoom"], ["fill", L("Stretch", "Estirar")]]))
      + row(L("Video quality", "Calidad de vídeo"), L("When the server offers more than one", "Cuando el servidor ofrece más de una"),
        `<select class="language-select focusable settings-select" id="settingsQuality" aria-label="${L("Video quality", "Calidad de vídeo")}">
            ${[[0, L("Automatic", "Automática")], [1, L("Highest", "La más alta")], [2, L("Second highest", "Segunda más alta")], [3, L("Third highest", "Tercera más alta")]].map(([value, label]) => `<option value="${value}" ${quality === value ? "selected" : ""}>${label}</option>`).join("")}
          </select>`)
      + row(L("Starting volume", "Volumen inicial"), L("For every new episode", "Para cada episodio nuevo"),
        `<div class="settings-volume"><input class="focusable" type="range" min="0" max="100" step="5" value="${volume}" data-settings-volume aria-label="${L("Starting volume", "Volumen inicial")}" style="--vol-pct: ${volume}%"><output id="volDisplay">${volume}%</output></div>`))
    + group(L("Subtitles and details", "Subtítulos y detalles"),
      toggle("subtitleTranslation", L("Translate subtitles to Spanish", "Traducir subtítulos al español"), L("When an episode has a subtitle file in another language", "Cuando el episodio trae un archivo de subtítulos en otro idioma"))
      + toggle("metadataDetail", L("Show stream details", "Mostrar detalles del vídeo"), L("Format and resolution while playing", "Formato y resolución durante la reproducción")))
    + (adultMode ? group("MEGA", row("MEGA Fast Start", L("Prepare one episode when its page opens. Uses up to 28 MiB of MEGA transfer before Play. Off with Data Saver.", "Prepara un episodio al abrir su ficha. Usa hasta 28 MiB de MEGA antes de reproducir. Desactivado con Ahorro de datos."),
      `<button type="button" class="settings-switch focusable ${ui.megaFastStart === true ? "is-on" : ""}" data-toggle-pref="megaFastStart" aria-label="MEGA Fast Start" role="switch" aria-checked="${ui.megaFastStart === true}"><b></b></button>`)) : ""))}

      ${panel("accessibility", L("Make ZenkaiTV easier to follow on any screen.", "Haz que ZenkaiTV sea más fácil de seguir en cualquier pantalla."),
    group(L("Display", "Pantalla"),
      toggle("motion", t("motion"), L("Transitions, moving artwork and video previews", "Transiciones, imágenes en movimiento y avances en vídeo"))
      + toggle("focusGlow", L("Focus highlight", "Resaltar la selección"), L("A stronger ring for TV remotes and keyboards", "Un borde más visible para mando de TV y teclado"))))}

      ${panel("data", L("What ZenkaiTV keeps on this device.", "Lo que ZenkaiTV guarda en este dispositivo."),
    group(L("Catalog", "Catálogo"),
      row(L("Available now", "Disponible ahora"), "", `<span class="settings-stat" id="settingsCatalogStatus">${escapeHtml(settingsCatalogText())}</span>`)
      + (adultMode ? row(L("Adult catalog", "Catálogo para adultos"), L("Check for new episodes", "Buscar episodios nuevos"),
        `<button class="secondary-action focusable" data-refresh-adult-catalog type="button">${L("Refresh", "Actualizar")}</button>`) : ""))
    + group(L("Storage", "Almacenamiento"),
      row(t("clearCache"), L("Downloads titles and details again. Favorites and history stay.", "Vuelve a descargar títulos y detalles. Favoritos e historial se conservan."),
        `<button class="secondary-action focusable" data-clear-cache type="button">${L("Clear", "Limpiar")}</button>`)
      + row(t("resetSettings"), L("Back to the original options. Favorites and history stay.", "Vuelve a las opciones originales. Favoritos e historial se conservan."),
        `<button class="secondary-action focusable" data-reset-settings type="button">${L("Reset", "Restablecer")}</button>`)))}

      ${panel("shortcuts", L("For a keyboard or a TV remote.", "Para teclado o mando de TV."),
    group(L("Player", "Reproductor"), keys([
      [L("Play or pause", "Reproducir o pausar"), L("Space", "Espacio"), "K"],
      [L("Back 10 seconds", "Retroceder 10 segundos"), "←", "J"],
      [L("Forward 10 seconds", "Avanzar 10 segundos"), "→", "L"],
      [L("Jump to a part of the episode", "Ir a una parte del episodio"), "0", "9"],
      [L("Volume", "Volumen"), "↑", "↓"],
      [L("Mute", "Silenciar"), "M"],
      [L("Slower or faster", "Más lento o más rápido"), "&lt;", "&gt;"],
      [L("Skip the opening or ending", "Saltar opening o ending"), "S"],
      [L("Full screen", "Pantalla completa"), "F"],
      [L("Next episode", "Siguiente episodio"), "Shift + N"],
      [L("Previous episode", "Episodio anterior"), "Shift + P"],
      [L("Episodes, in full screen", "Episodios, en pantalla completa"), "E"],
      [L("Mark an episode of the list as watched", "Marcar como visto un episodio de la lista"), "W"]
    ]))
    + group(L("Navigation", "Navegación"), keys([
      [L("Move around", "Moverse"), "← ↑ → ↓"],
      [L("Search", "Buscar"), "/", "Ctrl + K"],
      [L("Settings", "Ajustes"), "Ctrl + ,"],
      [L("Back", "Volver"), "Esc"]
    ])))}

      ${sections.news ? panel("news", L("What has changed in ZenkaiTV.", "Lo que ha cambiado en ZenkaiTV."), ReleaseNotes.html({ language, group, row })) : ""}

      ${sections.feedback ? panel("feedback", L("Tell us what fails or what is missing. Nothing is sent by itself.", "Cuéntanos qué falla o qué falta. Nada se envía solo."),
    activeTab === "feedback" ? Feedback.html({ group, row }) : "") : ""}

      ${panel("legal", L("Version, terms and privacy.", "Versión, términos y privacidad."), `
        <div class="settings-about">
          <img src="logo-mark-128.webp?v=1217" alt="" width="56" height="56" decoding="async">
          <div><strong>ZenkaiTV V3</strong><small>${L("Version", "Versión")} 3.0 · Web / Android TV</small></div>
        </div>
        <div class="settings-legal-tabs">
          <button class="settings-choice focusable ${activeLegalTab === "terms" ? "is-selected" : ""}" data-legal-tab="terms" type="button">${t("terms")}</button>
          <button class="settings-choice focusable ${activeLegalTab === "privacy" ? "is-selected" : ""}" data-legal-tab="privacy" type="button">${t("privacy")}</button>
        </div>
        <div class="settings-legal-content" id="legalContent">
          ${activeLegalTab === "terms" ? renderTermsHtml() : renderPrivacyHtml()}
        </div>`)}
    </div>
  `;
  // The catalog keeps loading in the background and asks for a redraw each time.
  // Identical content stays as it is: no lost focus, no closed menu, no flicker.
  if (html === _settingsHtml && settingsGrid.firstElementChild) return;
  const tabChanged = activeTab !== _settingsTab;
  // Nor does it take the page from under someone who is writing.
  if (!tabChanged && document.activeElement?.id === "feedbackText") return;
  _settingsHtml = html;
  _settingsTab = activeTab;
  settingsGrid.innerHTML = html;
  settingsGrid.classList.toggle("is-tab-change", tabChanged);
  const rail = settingsGrid.querySelector?.(".settings-rail");
  const chosen = rail?.querySelector(".is-selected");
  if (chosen) rail.scrollLeft = chosen.offsetLeft - (rail.clientWidth - chosen.offsetWidth) / 2;
  if (tabChanged && typeof scheduleFitScreens === "function") {
    screenStop = 0;
    document.querySelector(".bottom-bar")?.style.removeProperty("margin-top");
    scheduleFitScreens();
  }
  wireSettingsButtons();
  if (activeTab === "news" && sections.news) ReleaseNotes.opened();
}

// The panel is rebuilt after each change. Put the focus back on the control that
// was used, or a keyboard or remote would start again from the top of the page.
function keepSettingsFocus(selector) {
  renderSettings();
  refreshFocusables();
  settingsGrid.querySelector(selector)?.focus({ preventScroll: true });
}

function wireSettingsButtons() {
  if (!settingsGrid) return;

  if (typeof Feedback !== "undefined") Feedback.wire(settingsGrid, keepSettingsFocus);
  settingsGrid.querySelectorAll("[data-news-go]").forEach((button) => button.addEventListener("click", () => setRoute(button.dataset.newsGo)));

  // Tab navigation
  settingsGrid.querySelectorAll("[data-settings-nav]").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeSettingsTab = button.dataset.settingsNav || "general";
      keepSettingsFocus(`[data-settings-nav="${state.activeSettingsTab}"]`);
    });
  });

  // Language picker
  settingsGrid.querySelectorAll("[data-app-language]").forEach((button) => {
    button.addEventListener("click", () => {
      state.appLanguage = button.dataset.appLanguage;
      localStorage.setItem(APP_LANGUAGE_KEY, state.appLanguage);
      applyAppLanguage();
      keepSettingsFocus(`[data-app-language="${state.appLanguage}"]`);
    });
  });

  // Title language toggle (English ↔ Romaji)
  settingsGrid.querySelectorAll("[data-title-language]").forEach((button) => {
    button.addEventListener("click", () => {
      saveUiPreferences({ titleLanguage: button.dataset.titleLanguage });
      render();          // re-render cards, schedule, carousel
      keepSettingsFocus(`[data-title-language="${button.dataset.titleLanguage}"]`);
      showToast(t("settingsSaved"));
    });
  });

  settingsGrid.querySelectorAll("[data-player-engine]").forEach((button) => {
    button.addEventListener("click", () => {
      saveUiPreferences({ playerEngine: button.dataset.playerEngine || "apk" });
      renderSettings();
      showToast(playerWords("Player setting saved", "Ajuste guardado"));
    });
  });

  settingsGrid.querySelectorAll("[data-player-interface]").forEach((button) => {
    button.addEventListener("click", () => {
      saveUiPreferences({ playerInterface: button.dataset.playerInterface || "custom" });
      renderSettings();
      showToast(playerWords("Player controls style saved", "Ajuste guardado"));
    });
  });

  settingsGrid.querySelectorAll("[data-player-fit-setting]").forEach((button) => {
    button.addEventListener("click", () => {
      saveUiPreferences({ playerFit: button.dataset.playerFitSetting || "contain" });
      keepSettingsFocus(`[data-player-fit-setting="${button.dataset.playerFitSetting}"]`);
      showToast(t("settingsSaved"));
    });
  });

  settingsGrid.querySelectorAll("[data-watch-language-setting]").forEach((button) => {
    button.addEventListener("click", () => {
      const selected = saveWatchLanguageChoice(button.dataset.watchLanguageSetting);
      renderSettings();
      showToast(selected === "spanish" ? "Spanish audio preferred" : "Sub Espanol preferred");
    });
  });

  settingsGrid.querySelector("#settingsQuality")?.addEventListener("change", (event) => {
    saveUiPreferences({ playerQuality: Number(event.target.value) || 0 });
    showToast(t("settingsSaved"));
  });

  settingsGrid.querySelector("[data-install-app]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    _settingsHtml = "";
    await openInstallWindow();
    if (state.route === "settings") renderSettings();
  });

  // 18+ adult-mode toggle (first enable requires explicit age confirmation).
  // A real state change fires AdultMode.onChange, which repaints chrome + the
  // whole app (including this Settings panel), so we only handle the messaging
  // and the declined-gate case here to avoid a redundant double render.
  settingsGrid.querySelector("[data-toggle-adult-mode]")?.addEventListener("click", async () => {
    if (typeof AdultMode === "undefined") return;
    const wasOn = AdultMode.isEnabled();
    await AdultMode.setEnabled(!wasOn, { confirmFn: confirmAdultMode });
    const nowOn = AdultMode.isEnabled();
    if (!wasOn && !nowOn) {
      renderSettings();   // user declined the 18+ gate — keep the switch off
      refreshFocusables();
    }
  });

  settingsGrid.querySelector("[data-refresh-adult-catalog]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await loadAdultCatalog(true);
      refreshCatalogStatus();
      showToast("Adult catalog refreshed");
    } catch {
      showToast("Adult catalog refresh is temporarily unavailable");
    } finally {
      button.disabled = false;
      if (state.route === "settings") renderSettings();
    }
  });

  // Boolean pref toggles (switches)
  settingsGrid.querySelectorAll("[data-toggle-pref]").forEach((button) => {
    button.addEventListener("click", () => {
      const key = button.dataset.togglePref;
      saveUiPreferences({ [key]: !state.uiPreferences[key] });
      if (key === "megaFastStart" && !state.uiPreferences.megaFastStart && typeof clearMegaPreparation === "function") clearMegaPreparation();
      if (key === "videoPreviews" || key === "motion") syncVideoPreviews();
      if (key === "autoplayHero") {
        if (state.uiPreferences.autoplayHero) restartCarouselTimer();
        else stopCarouselTimer();
      }
      keepSettingsFocus(`[data-toggle-pref="${key}"]`);
    });
  });

  // Volume slider
  const volSlider = settingsGrid.querySelector("[data-settings-volume]");
  const volDisplay = settingsGrid.querySelector("#volDisplay");
  if (volSlider) {
    const updateVol = () => {
      const pct = Number(volSlider.value);
      const raw = pct / 100;
      volSlider.style.setProperty("--vol-pct", `${pct}%`);
      if (volDisplay) volDisplay.textContent = `${pct}%`;
      saveUiPreferences({ defaultVolume: raw });
      state.sessionVolume = undefined;
      const livePlayer = document.querySelector("#animePlayer");
      if (livePlayer) livePlayer.volume = raw;
    };
    volSlider.addEventListener("input", updateVol);
    volSlider.addEventListener("change", updateVol);
  }

  // Clear cache
  settingsGrid.querySelector("[data-clear-cache]")?.addEventListener("click", () => {
    Object.keys(localStorage)
      .filter((key) => key.startsWith(RESPONSE_CACHE_PREFIX) || key.startsWith(ANIPUB_EPISODE_FALLBACK_PREFIX))
      .forEach((key) => localStorage.removeItem(key));
    anipubCatalogCache = null;
    anipubEpisodesCache.clear();
    showToast(t("cacheCleared"));
  });

  // Reset settings
  settingsGrid.querySelector("[data-reset-settings]")?.addEventListener("click", () => {
    localStorage.removeItem(APP_THEME_KEY);
    localStorage.removeItem(APP_UI_PREFS_KEY);
    localStorage.removeItem(INSTALL_RECOMMENDATION_DISABLED_KEY);
    localStorage.removeItem(WATCH_LANGUAGE_CHOICE_KEY);
    localStorage.removeItem(LANGUAGE_PREFERENCES_KEY);
    installRecommendationDismissedForPage = false;
    state.watchLanguageChoice = "";
    setDefaultLanguage("japanese", "spanish");
    state.theme = "dark";
    state.uiPreferences = readUiPreferences();
    applyUiPreferences();
    renderSettings();
    refreshFocusables();
    showToast(t("settingsSaved"));
  });

  // Legal sub-tabs
  settingsGrid.querySelectorAll("[data-legal-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeLegalTab = button.dataset.legalTab || "terms";
      const content = settingsGrid.querySelector("#legalContent");
      if (content) {
        content.innerHTML = state.activeLegalTab === "terms" ? renderTermsHtml() : renderPrivacyHtml();
      }
      settingsGrid.querySelectorAll("[data-legal-tab]").forEach((btn) => {
        btn.classList.toggle("is-selected", btn.dataset.legalTab === state.activeLegalTab);
      });
    });
  });

  // Source buttons scoped to settings panel
  const settingsSourcesGrid = settingsGrid.querySelector("#settingsSourcesGrid");
  if (settingsSourcesGrid) wireSourceButtons(settingsSourcesGrid);
}

function wireSourceButtons(root = document) {
  root.querySelector("[data-source-add]")?.addEventListener("click", addCustomSource);

  root.querySelectorAll("[data-source-remove]").forEach((button) => {
    button.onclick = () => removeSource(button.dataset.sourceRemove);
  });

  root.querySelectorAll("[data-source-toggle]").forEach((button) => {
    button.onclick = () => {
      const source = state.localSources.find((item) => item.id === button.dataset.sourceToggle);
      if (!source) return;
      saveSourceOverride(source.id, { enabled: !source.enabled });
      state.localSources = state.localSources.map((item) =>
        item.id === source.id ? applySourceOverride({ ...item, enabled: !source.enabled }) : item
      );
      renderSources();
      if (state.route === "settings") renderSettings();
      loadExternalSources();
    };
  });

  root.querySelectorAll("[data-source-test]").forEach((button) => {
    button.onclick = async () => {
      const source = state.localSources.find((item) => item.id === button.dataset.sourceTest);
      if (!source) return;
      button.disabled = true;
      markSourceStatus(source.name, "Testing...");
      try {
        if (source.healthEndpoint) {
          const healthResponse = await fetchWithTimeout(withAnime1vApiKey(resolveSourceEndpoint(source.healthEndpoint), source), { cache: "no-store" }, 9000);
          const health = await healthResponse.json().catch(() => ({}));
          if (!healthResponse.ok || health.ok === false) throw new Error(health.note || health.error || "Health check failed");
          markSourceStatus(source.name, health.sampleCount ? `Ready (${health.sampleCount} sample titles)` : "Ready");
          return;
        }
        const items = await fetchExternalCatalog(source);
        markSourceStatus(source.name, `${items.length} titles`);
      } catch (error) {
        markSourceStatus(source.name, "Server offline or wrong URL");
      } finally {
        button.disabled = false;
      }
    };
  });

  root.querySelector("[data-anime1v-key]")?.addEventListener("change", (event) => {
    const value = event.target.value.trim();
    if (value) localStorage.setItem(ANIME1V_API_KEY_STORAGE, value);
    else localStorage.removeItem(ANIME1V_API_KEY_STORAGE);
    markSourceStatus("Anime1v (Japanese + Spanish Subs)", value ? "API key saved" : "API key cleared");
  });

  // Built-in playback scraper toggles (AnimeAV1 / TioAnime).
  root.querySelectorAll("[data-scraper-toggle]").forEach((button) => {
    button.onclick = () => {
      const id = button.dataset.scraperToggle;
      setScraperEnabled(id, !isScraperEnabled(id));
      renderSources();
      const named = PLAYBACK_SCRAPERS.find((scraper) => scraper.id === id)?.name.replace(/ Backup$/, "") || id;
      showToast(isScraperEnabled(id) ? playerWords(`${named} is on`, `${named} encendida`) : playerWords(`${named} is off`, `${named} apagada`));
    };
  });

  root.querySelectorAll("[data-scraper-test]").forEach((button) => {
    button.onclick = async () => {
      const scraper = PLAYBACK_SCRAPERS.find((s) => s.id === button.dataset.scraperTest);
      if (!scraper) return;
      button.disabled = true;
      const original = button.textContent;
      button.textContent = playerWords("Testing…", "Probando…");
      try {
        const res = await fetchWithTimeout(scraper.health, { cache: "no-store" }, 9000);
        const ok = res.ok;
        showToast(ok ? playerWords(`${scraper.name} works`, `${scraper.name} funciona`) : playerWords(`${scraper.name} is not working right now`, `${scraper.name} no funciona ahora`));
      } catch {
        showToast(playerWords(`${scraper.name} does not answer`, `${scraper.name} no responde`));
      } finally {
        button.disabled = false;
        button.textContent = original;
      }
    };
  });
}
