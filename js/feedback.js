// Feedback and diagnostics, in Settings.
//
// Nothing leaves the device by itself. The report is written here, shown whole, and the
// viewer copies it or takes it to GitHub, where they read it again and send it.
// It never carries the account, the history, addresses with their parameters or e-mails.
//
// Loaded before client.js. Everything it reads from there is looked up when it runs.
const Feedback = (() => {
  const ISSUES_URL = "https://github.com/JSolanoDev/AnimeTV/issues/new";
  const PROBLEMS_KEY = "zenkaitv-recent-problems";
  const KEEP = 12;
  const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
  const MAX_TEXT = 1000;
  const MAX_URL = 7000;

  const TOPICS = [
    ["video", "The video won't play or stops", "El vídeo no va o se para"],
    ["sound", "Sound", "Sonido"],
    ["subtitles", "Subtitles", "Subtítulos"],
    ["info", "Wrong name, picture or episode", "Nombre, foto o episodio equivocado"],
    ["app", "Something in the app", "Algo de la app"],
    ["other", "Something else", "Otra cosa"]
  ];

  const draft = { kind: "problem", topic: "", text: "", title: true, details: true, watching: "" };
  let checks = null; // the last check, while the page is open
  let checking = false;

  const say = (english, spanish) => (state.appLanguage === "es" ? spanish : english);
  const adult = () => typeof AdultMode !== "undefined" && AdultMode.isEnabled();

  /* ── What went wrong lately ── */

  // An address keeps its site only: the rest may hold a token or what was being watched.
  function clean(text) {
    return String(text ?? "")
      .replace(/\b(?:https?|wss?|blob):(?:\/\/)?[^\s"'<>)]+/gi, (url) => {
        try { return new URL(url.replace(/^blob:/i, "")).host; } catch { return "…"; }
      })
      .replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/gi, "…")
      .replace(/\b[\w-]{28,}\b/g, "…")
      .replace(/\s+/g, " ").trim().slice(0, 180);
  }

  function problems() {
    try {
      const list = JSON.parse(localStorage.getItem(PROBLEMS_KEY) || "[]");
      return Array.isArray(list) ? list.filter((one) => one && typeof one.text === "string" && Date.now() - one.at < KEEP_MS) : [];
    } catch { return []; }
  }

  function note(kind, text) {
    const words = clean(text);
    if (!words || adult()) return;
    const list = problems();
    const same = list.find((one) => one.kind === kind && one.text === words);
    if (same) {
      // Once a minute is enough to know that it goes on.
      if (Date.now() - same.at < 60000 && same.times > 1) return;
      same.at = Date.now();
      same.times = Math.min(999, (Number(same.times) || 1) + 1);
    } else list.push({ kind, text: words, at: Date.now(), times: 1 });
    list.sort((a, b) => b.at - a.at);
    try { localStorage.setItem(PROBLEMS_KEY, JSON.stringify(list.slice(0, KEEP))); } catch { /* full: it is only a help */ }
  }

  function start() {
    window.addEventListener("error", (event) => {
      // A picture that fails is not an error of the app, nor is another site's script.
      if (!event.message || event.message === "Script error.") return;
      const file = String(event.filename || "").split(/[?#]/)[0].split("/").pop();
      note("app", `${event.message}${file ? ` (${file}:${event.lineno || 0})` : ""}`);
    });
    window.addEventListener("unhandledrejection", (event) => {
      const reason = event.reason;
      if (!reason || reason.name === "AbortError" || reason.name === "NotAllowedError") return;
      note("app", reason.message || reason);
    });
  }

  const problemName = (kind) => (kind === "video" ? say("Video", "Vídeo") : say("App", "App"));
  const VIDEO_PROBLEMS = [
    [/^playback-stalled/, "The video stopped", "El vídeo se paró"],
    [/^startup-timeout|timeout/, "The server took too long", "El servidor tardó demasiado"],
    [/^hls|manifest|playback-error/, "The server did not deliver the video", "El servidor no entregó el vídeo"],
    [/^missing-source/, "There was no video", "No había vídeo"],
    [/^library/, "The player did not load", "El reproductor no cargó"]
  ];
  function problemWords(one) {
    const known = one.kind === "video" && VIDEO_PROBLEMS.find(([test]) => test.test(one.text));
    return known ? say(known[1], known[2]) : one.text;
  }

  /* ── This device ── */

  function build() {
    return document.querySelector('script[src*="client.js?v="]')?.src.match(/v=(\d+)/)?.[1] || "";
  }

  function readAgent(agent = "", touchPoints = 0) {
    const first = (pairs) => pairs.find(([test]) => test.test(agent));
    const browser = first([[/Edg(?:A|iOS)?\/(\d+)/, "Edge"], [/OPR\/(\d+)/, "Opera"], [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
      [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"], [/(?:Chrome|CriOS)\/(\d+)/, "Chrome"], [/Version\/(\d+)[\d.]* .*Safari/, "Safari"]]);
    const system = first([[/Android.*(?:TV|AFT|BRAVIA)|GoogleTV/i, "Android TV"], [/Android (\d+)/, "Android"], [/iPhone/, "iPhone"], [/iPad/, "iPad"],
      [/Windows/, "Windows"], [/Mac OS X/, touchPoints > 1 ? "iPad" : "Mac"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]]);
    return { browser: browser ? `${browser[1]} ${agent.match(browser[0])[1]}` : "", system: system?.[1] || "" };
  }

  function device() {
    const { browser, system } = readAgent(navigator.userAgent, navigator.maxTouchPoints);
    const installed = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    return {
      version: `3.0${build() ? ` (${build()})` : ""}`,
      system: [system, browser].filter(Boolean).join(" · ") || "—",
      how: installed ? say("Installed app", "App instalada") : say("Browser", "Navegador"),
      screen: `${window.innerWidth} × ${window.innerHeight}${window.devicePixelRatio > 1 ? ` @${Math.round(window.devicePixelRatio * 100) / 100}x` : ""}`
    };
  }

  const line = (ok, name, text) => ({ ok, name, text });

  async function timed(url, options = {}) {
    const at = performance.now();
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000), ...options });
    if (!response.ok) throw new Error(String(response.status));
    return Math.round(performance.now() - at);
  }

  async function check() {
    const online = navigator.onLine !== false;
    const server = online ? await timed("/api/health").then((ms) => ({ ms }), (error) => ({ failed: clean(error.message) })) : { failed: "" };
    const titles = (state.shows || []).length;
    const room = await navigator.storage?.estimate?.().catch(() => null);
    const full = room?.quota ? room.usage / room.quota : 0;
    return [
      line(online, say("Internet", "Internet"), online ? say("Connected", "Conectado") : say("No connection", "Sin conexión")),
      line(!server.failed && server.ms !== undefined && server.ms < 2500, say("ZenkaiTV server", "Servidor de ZenkaiTV"),
        server.ms === undefined ? say("Not responding", "No responde") : server.ms < 2500 ? `${server.ms} ms` : `${say("Slow", "Lento")} · ${server.ms} ms`),
      line(titles > 0, say("Catalog", "Catálogo"), titles ? `${titles.toLocaleString(state.appLanguage)} ${say("titles", "títulos")}` : say("Not loaded", "Sin cargar")),
      line(full < 0.9, say("Space on this device", "Espacio en el dispositivo"), full < 0.9 ? say("Enough", "Suficiente") : say("Almost full", "Casi lleno"))
    ];
  }

  /* ── The report ── */

  // The last thing watched: only its name, and only if the viewer leaves it switched on.
  function lastWatched() {
    if (adult() || typeof getWatchMap !== "function") return "";
    // A video that never started is not in the history: the player says which it was.
    if (draft.watching) return draft.watching;
    const last = Object.values(getWatchMap() || {}).filter((one) => one?.title && !one.isAdult)
      .sort((a, b) => (b.lastWatchedAt || 0) - (a.lastWatchedAt || 0))[0];
    if (!last) return "";
    const show = (state.shows || []).find((one) => one.id === last.showId);
    if (show && typeof AdultMode !== "undefined" && AdultMode.isAdultContent(show)) return "";
    return episodeName(last.title, last.season, last.episode);
  }
  const episodeName = (title, season, episode) => `${title} · ${say("S", "T")}${season || 1} E${episode || 1}`;

  const topicName = () => {
    const topic = TOPICS.find(([id]) => id === draft.topic);
    return topic ? say(topic[1], topic[2]) : "";
  };

  function report() {
    const idea = draft.kind === "idea";
    const text = draft.text.trim();
    const about = !idea && draft.title ? lastWatched() : "";
    const short = text.split("\n")[0].slice(0, 70);
    const title = idea ? `${say("Idea", "Idea")}: ${short}` : [say("Problem", "Problema"), topicName() || short].filter(Boolean).join(": ");
    const parts = [text || topicName()];
    if (about) parts.push(`${say("Anime", "Anime")}: ${about}`);
    if (!idea && draft.details) {
      const now = device();
      parts.push([`ZenkaiTV ${now.version}`, `${now.system} · ${now.how}`, `${say("Screen", "Pantalla")} ${now.screen}`,
        ...(checks || []).map((one) => `${one.name}: ${one.text}`)].join("\n"));
      const recent = problems().slice(0, 5);
      if (recent.length) {
        parts.push(`${say("Recent problems", "Fallos recientes")}\n${recent.map((one) =>
          `- ${new Date(one.at).toISOString().slice(0, 16).replace("T", " ")} UTC · ${one.kind} · ${one.text}${one.times > 1 ? ` ×${one.times}` : ""}`).join("\n")}`);
      }
    }
    return { title, body: parts.filter(Boolean).join("\n\n"), ready: Boolean(text || (!idea && draft.topic)) };
  }

  function issueUrl({ title, body }) {
    let words = body;
    const make = () => `${ISSUES_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(words)}`;
    // An address has a limit: what was written comes first, so the end is what goes.
    while (make().length > MAX_URL && words.length > 200) words = `${[...words].slice(0, Math.floor([...words].length * 0.85)).join("")}…`;
    return make();
  }

  /* ── On the page ── */

  const at = (time) => new Date(time).toLocaleString(state.appLanguage === "es" ? "es" : "en", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const checkHtml = () => (checking
    ? `<div class="settings-line stat-line"><span>${say("Checking…", "Comprobando…")}</span></div>`
    : (checks || []).map((one) => `<div class="settings-line stat-line"><span>${escapeHtml(one.name)}</span><span class="settings-stat check-result ${one.ok ? "is-ok" : "is-bad"}">${escapeHtml(one.text)}</span></div>`).join(""));

  function html({ group, row }) {
    const idea = draft.kind === "idea";
    const choice = (attribute, value, label, on) => `<button class="settings-choice focusable ${on ? "is-selected" : ""}" data-feedback-${attribute}="${value}" type="button" aria-pressed="${on}">${label}</button>`;
    const onOff = (key, title, hint) => row(title, escapeHtml(hint),
      `<button class="settings-switch focusable ${draft[key] ? "is-on" : ""}" data-feedback-switch="${key}" type="button" role="switch" aria-checked="${draft[key]}" aria-label="${title}"><b></b></button>`);
    const last = idea ? "" : lastWatched();
    const now = device();
    const recent = problems();
    const stat = (text) => `<span class="settings-stat">${escapeHtml(text)}</span>`;
    return group(say("Tell us", "Cuéntanos"), `
          <div class="settings-line feedback-write">
            <div class="settings-row settings-segment">${choice("kind", "problem", say("A problem", "Un problema"), !idea)}${choice("kind", "idea", say("An idea", "Una idea"), idea)}</div>
            ${idea ? "" : `<div class="feedback-topics" role="group" aria-label="${say("What is it about?", "¿De qué se trata?")}">${TOPICS.map(([id, en, es]) => choice("topic", id, say(en, es), draft.topic === id)).join("")}</div>`}
            <label class="feedback-text"><span>${idea ? say("What would you like to see?", "¿Qué te gustaría ver?") : say("What happened?", "¿Qué ha pasado?")}</span>
              <textarea class="focusable" id="feedbackText" rows="4" maxlength="${MAX_TEXT}" placeholder="${idea ? say("Tell us your idea", "Cuéntanos tu idea") : say("What you were doing and what you saw", "Qué estabas haciendo y qué viste")}"></textarea></label>
          </div>`
      + (last ? onOff("title", say("Add the last anime you watched", "Añadir el último anime que viste"), last) : "")
      + (idea ? "" : onOff("details", say("Add technical details", "Añadir datos técnicos"), say("Version, device and recent problems. Never your account or your history.", "Versión, dispositivo y fallos recientes. Nunca tu cuenta ni tu historial.")))
      + `<div class="settings-line feedback-send">
            <div class="feedback-actions">
              <a class="primary-action focusable" data-feedback-send href="${ISSUES_URL}" target="_blank" rel="noopener noreferrer">${say("Continue on GitHub", "Continuar en GitHub")}</a>
              <button class="secondary-action focusable" data-feedback-copy type="button">${say("Copy", "Copiar")}</button>
            </div>
            <p class="feedback-note" role="status">${say("You read it there and send it yourself. It is public and needs a GitHub account.", "Allí lo revisas y lo envías tú. Es público y necesitas una cuenta de GitHub.")}</p>
            <details class="feedback-preview"><summary class="focusable">${say("See the whole message", "Ver el mensaje completo")}</summary><pre></pre></details>
          </div>`)
      + group(say("Diagnostics", "Diagnóstico"),
        row(say("Check everything", "Comprobar todo"), say("Connection, server, catalog and space", "Conexión, servidor, catálogo y espacio"),
          `<button class="secondary-action focusable" data-feedback-check type="button">${checks ? say("Check again", "Repetir") : say("Check", "Comprobar")}</button>`)
        + `<div class="check-list" aria-live="polite">${checkHtml()}</div>`
        + row(say("Version", "Versión"), "", stat(now.version), " stat-line")
        + row(say("Device", "Dispositivo"), "", stat(`${now.system} · ${now.how}`), " stat-line")
        + row(say("Screen", "Pantalla"), "", stat(now.screen), " stat-line"))
      + group(say("Recent problems", "Fallos recientes"), recent.length
        ? recent.slice(0, 5).map((one) => row(escapeHtml(problemWords(one)), `${problemName(one.kind)} · ${at(one.at)}${one.times > 1 ? ` · ${one.times} ${say("times", "veces")}` : ""}`, "", " problem-line")).join("")
          + row(say("Clear the list", "Vaciar la lista"), say("It is kept on this device for a week", "Se guarda una semana en este dispositivo"), `<button class="secondary-action focusable" data-feedback-clear type="button">${say("Clear", "Limpiar")}</button>`)
        : row(say("All good", "Todo en orden"), say("If something fails, it will show up here", "Si algo falla, aparecerá aquí"), ""));
  }

  function refresh(root) {
    const message = report();
    const link = root.querySelector("[data-feedback-send]");
    if (!link) return;
    link.href = issueUrl(message);
    root.querySelector(".feedback-preview pre").textContent = `${message.title}\n\n${message.body}`;
  }

  function wire(root, redraw) {
    const box = root.querySelector("#feedbackText");
    if (!box) return;
    box.value = draft.text;
    refresh(root);
    box.addEventListener("input", () => { draft.text = box.value; box.removeAttribute("aria-invalid"); refresh(root); });
    const on = (selector, action) => root.querySelectorAll(selector).forEach((button) => button.addEventListener("click", (event) => action(button, event)));
    on("[data-feedback-kind]", (button) => { draft.kind = button.dataset.feedbackKind; redraw(`[data-feedback-kind="${draft.kind}"]`); });
    on("[data-feedback-topic]", (button) => {
      const topic = button.dataset.feedbackTopic;
      draft.topic = draft.topic === topic ? "" : topic;
      redraw(`[data-feedback-topic="${topic}"]`);
    });
    on("[data-feedback-switch]", (button) => {
      const key = button.dataset.feedbackSwitch;
      draft[key] = !draft[key];
      redraw(`[data-feedback-switch="${key}"]`);
    });
    const ready = () => {
      refresh(root);
      if (report().ready) return true;
      box.setAttribute("aria-invalid", "true");
      box.focus();
      showToast(draft.kind === "idea" ? say("Write your idea first", "Escribe primero tu idea") : say("Choose what it is about, or write it", "Elige de qué se trata o escríbelo"));
      return false;
    };
    on("[data-feedback-send]", (_button, event) => { if (!ready()) event.preventDefault(); });
    on("[data-feedback-copy]", async () => {
      if (!ready()) return;
      const message = report();
      const copied = await copyTextToClipboard(`${message.title}\n\n${message.body}`);
      showToast(copied ? say("Message copied", "Mensaje copiado") : say("It could not be copied", "No se pudo copiar"));
    });
    on("[data-feedback-clear]", () => {
      try { localStorage.removeItem(PROBLEMS_KEY); } catch { /* nothing to clear */ }
      redraw("[data-feedback-check]");
    });
    on("[data-feedback-check]", async (button) => {
      if (checking) return;
      checking = true;
      button.disabled = true;
      root.querySelector(".check-list").innerHTML = checkHtml();
      checks = await check().catch(() => checks);
      checking = false;
      if (root.querySelector("#feedbackText")?.offsetParent) redraw("[data-feedback-check]");
    });
  }

  // From the player, when a video fails.
  function about(topic, { title = "", season, episode } = {}) {
    draft.kind = "problem";
    draft.watching = title ? episodeName(title, season, episode) : "";
    draft.topic = topic;
  }

  return { start, note, html, wire, about, report, issueUrl, clean, readAgent, draft };
})();
