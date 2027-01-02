// What changed, in the words of someone who watches anime. Newest first.
//
// ZenkaiTV Deploy (tools/deploy) adds a note at the top with each release, written by AI from
// the real changes. One added here by hand wins: that release then gets no other. Every note
// needs its own id: everyone who has used the app before gets a small dot on Settings until
// they open it. "go" is a page it can open. Each text is [English, Spanish].
const RELEASE_NOTES = [
  {
    id: "3.0",
    date: "2027-01",
    name: ["ZenkaiTV 3.0", "ZenkaiTV 3.0"],
    intro: ["A new look, a new player and less searching.", "Nuevo diseño, nuevo reproductor y menos buscar."],
    added: [
      { title: ["Episodes in full screen", "Episodios en pantalla completa"], text: ["Choose another episode or season without leaving the video. Key E.", "Elige otro episodio o temporada sin salir del vídeo. Tecla E."] },
      { title: ["I've seen it", "Ya lo vi"], text: ["Mark a season or an episode you watched somewhere else. With Undo.", "Marca la temporada o el episodio que ya viste en otro sitio. Con Deshacer."] },
      { title: ["Cleaner lists", "Listas más limpias"], text: ["The library opens on its titles, with the filters behind a button, and every menu has the look of the app.", "La biblioteca se abre con sus títulos, con los filtros tras un botón, y todos los menús tienen el aspecto de la app."] },
      { title: ["A remote for your TV", "Un mando para tu tele"], text: ["While you cast, the player controls the TV: time, volume, subtitles, next episode and skip opening.", "Mientras transmites, el reproductor maneja la tele: minuto, volumen, subtítulos, siguiente episodio y saltar el opening."] },
      { title: ["Enhance picture", "Mejorar imagen"], text: ["On a computer, cleaner lines and up to 4K for your screen. Choose Natural or Intense in the player's options, and hold Compare to see the difference.", "En el ordenador, líneas más limpias y hasta 4K para tu pantalla. Elige Natural o Intenso en las opciones del reproductor y mantén Comparar para ver la diferencia."] },
      { title: ["Clear voices and night mode", "Voces claras y modo noche"], text: ["In the player's options: hear the dialogue better, or watch at night without sudden loud scenes.", "En las opciones del reproductor: oye mejor los diálogos, o mira de noche sin sustos de volumen."] },
      { title: ["Releases", "Estrenos"], text: ["What comes out each month, with its date and its trailer.", "Lo que sale cada mes, con su fecha y su tráiler."], go: "releases" },
      { title: ["New episodes by themselves", "Episodios nuevos al momento"], text: ["They appear on Home without reloading the page.", "Aparecen en Inicio sin recargar la página."], go: "home" },
      { title: ["Random anime", "Anime al azar"], text: ["For when you don't know what to watch.", "Para cuando no sabes qué ver."] },
      { title: ["What's new and Feedback", "Novedades y Comentarios"], text: ["See what changed here, and tell us what fails or what you would like.", "Mira aquí qué ha cambiado y cuéntanos qué falla o qué te gustaría."] }
    ],
    changed: [
      { title: ["Player", "Reproductor"], text: ["Clearer controls, the same on a phone, a computer and a TV.", "Controles más claros, iguales en el teléfono, el ordenador y la tele."] },
      { title: ["Seasons, films and OVAs", "Temporadas, películas y OVA"], text: ["Each with its own name, and in order.", "Cada una con su nombre y en orden."] },
      { title: ["Weekly schedule", "Calendario semanal"], text: ["What has ended leaves, and what is about to start shows its day.", "Lo que termina desaparece y lo que va a empezar muestra su día."], go: "schedule" },
      { title: ["Pictures and long names", "Fotos y nombres largos"], text: ["Sharper pictures, and titles that fit.", "Fotos más nítidas y títulos que caben."] }
    ],
    fixed: [
      { title: ["Opening an anime", "Abrir un anime"], text: ["It opens sooner, and Back returns you to where you were.", "Se abre antes, y Atrás te deja donde estabas."] },
      { title: ["Faster to open", "Abre más rápido"], text: ["Home downloads less: the trailer waits for you, and its pictures fit your screen.", "Inicio descarga menos: el tráiler te espera y sus fotos se ajustan a tu pantalla."], go: "home" },
      { title: ["Repeated in Continue Watching", "Repetidos en Seguir viendo"], text: ["Each anime has one card, where you left it.", "Cada anime tiene una sola tarjeta, donde lo dejaste."], go: "home" },
      { title: ["Smoother on phones", "Más fluido en el móvil"], text: ["Scrolling is lighter, and you can swipe the banner.", "El scroll va más ligero y puedes deslizar el banner."], go: "home" },
      { title: ["Carousel and posters", "Carrusel y portadas"], text: ["Desktop previews are back. Posters no longer have a dark stripe.", "Vuelven las miniaturas en escritorio. Las portadas ya no tienen una franja oscura."], go: "home" },
      { title: ["Empty posters", "Portadas vacías"], text: ["If a picture fails, the next best one takes its place.", "Si una foto falla, entra la siguiente mejor."] },
      { title: ["Repeated or black thumbnails", "Miniaturas repetidas o en negro"], text: ["Episodes no longer share one picture when there is a better one.", "Los episodios ya no comparten una misma foto si hay otra mejor."] },
      { title: ["Searches that came up empty", "Búsquedas que salían vacías"], text: ["Some well-known titles showed no results.", "Algunos títulos conocidos no daban resultados."] }
    ]
  },
  {
    id: "2026-12",
    date: "2026-12",
    added: [
      { title: ["Send to the TV", "Enviar a la tele"], text: ["Google Cast from the player.", "Google Cast desde el reproductor."] },
      { title: ["Previews on the timeline", "Vista previa en la barra de tiempo"], text: ["See the scene before jumping to it.", "Mira la escena antes de saltar a ella."] }
    ],
    changed: [
      { title: ["Episodes start sooner", "Los episodios empiezan antes"], text: ["The next one gets ready while you choose.", "El siguiente se prepara mientras eliges."] }
    ]
  },
  {
    id: "2026-09",
    date: "2026-09",
    changed: [
      { title: ["Weekly schedule rebuilt", "Calendario semanal renovado"], text: ["Days and times taken from each broadcast.", "Días y horas sacados de cada emisión."] },
      { title: ["Seasons in a row", "Temporadas encadenadas"], text: ["Go from one season to the next on the same page.", "Pasa de una temporada a otra en la misma página."] }
    ]
  }
];

// The dot of something new, until the notes are opened on this device.
const ReleaseNotes = (() => {
  const SEEN_KEY = "zenkaitv-release-notes-seen";
  const latest = () => RELEASE_NOTES[0]?.id || "";
  const read = () => { try { return localStorage.getItem(SEEN_KEY); } catch { return latest(); } };
  const save = () => { try { localStorage.setItem(SEEN_KEY, latest()); } catch { /* shown again next time */ } };

  // Nothing is "new" to someone who has just arrived.
  function start(isNewHere) {
    if (read() === null && isNewHere) save();
    mark();
  }

  const unread = () => read() !== latest();

  function mark() {
    document.querySelectorAll('.nav-link[data-route="settings"]').forEach((link) => link.classList.toggle("has-news", unread()));
    if (!unread()) document.querySelector(".settings-rail-item.has-news")?.classList.remove("has-news");
  }

  function opened() {
    if (!unread()) return;
    save();
    mark();
  }

  const month = (date, language) => {
    const [year, number] = date.split("-").map(Number);
    const text = new Date(year, number - 1, 15).toLocaleDateString(language === "es" ? "es" : "en", { month: "long", year: "numeric" });
    return text.charAt(0).toUpperCase() + text.slice(1);
  };

  function html({ language, group, row }) {
    const L = (pair) => escapeHtml(pair[language === "es" ? 1 : 0]);
    const list = (items = []) => items.map((item) => row(L(item.title), L(item.text), item.go
      ? `<button class="secondary-action focusable" data-news-go="${item.go}" type="button" aria-label="${L(["Open", "Abrir"])}: ${L(item.title)}">${L(["Open", "Abrir"])}</button>` : "", " news-line")).join("");
    const [now, ...before] = RELEASE_NOTES;
    const KINDS = [[["New", "Nuevo"], "added"], [["Improved", "Mejorado"], "changed"], [["Fixed", "Arreglado"], "fixed"]];
    // Several releases in one month share its heading. A big one keeps its own name, and its
    // three groups, which also lets the two columns end at a similar height.
    const earlier = new Map();
    for (const note of before.slice(0, 24)) {
      const big = /^\d+\.\d+$/.test(note.id);
      for (const [kind, key] of KINDS) {
        const title = big ? `${L(note.name)}: ${L(kind).toLowerCase()}` : month(note.date, language);
        if (note[key]?.length) earlier.set(title, [...(earlier.get(title) || []), ...note[key]]);
      }
    }
    return `
        <div class="news-hero"><div><strong>${L(now.name)}</strong><small>${month(now.date, language)}</small></div><p>${L(now.intro)}</p></div>`
      + KINDS.filter(([, key]) => now[key]?.length).map(([title, key]) => group(L(title), list(now[key]))).join("")
      + [...earlier].map(([title, items]) => group(title, list(items))).join("");
  }

  return { start, unread, opened, html };
})();
