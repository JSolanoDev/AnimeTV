"use strict";
const $ = (id) => document.getElementById(id);
const token = location.hash.slice(1);
const PLAN = [
  ["Preparar la versión", "Guarda y numera tus cambios"], ["Revisar el código", "Sintaxis, Android y seguridad"],
  ["Pasar las pruebas", "Si algo falla, no se publica"], ["Compilar el sitio", ""], ["Subir a GitHub", ""],
  ["Desplegar en Cloudflare", "Unos 4 minutos"], ["Confirmar en vivo", "Espera a que el sitio responda"]
];
const ANDROID = "android/app/src/main/assets/";
const KIND = { new: "Nuevo", changed: "Modificado", deleted: "Eliminado" };
const ICON = { done: "M4 12.5 9.5 18 20 6.500", failed: "M6 6l12 12M18 6 6 18" };
let state = null;
let connected = true;
let written = "";       // what the AI put in the box, to tell it from what the user typed
let shownDraft = "";    // the draft already taken into the box
let undo = null;        // the user's own text, when the AI replaced it
let publishing = false; // "Publicar" was pressed and is waiting for the AI

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const post = (path, body = {}) => fetch(path, {
  method: "POST", headers: { "content-type": "application/json", "x-deploy-token": token }, body: JSON.stringify(body)
}).catch(() => {});
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}
function ago(iso) {
  const minutes = Math.round((Date.now() - new Date(iso)) / 60000);
  const relative = new Intl.RelativeTimeFormat("es", { numeric: "auto" });
  if (minutes < 1) return "ahora mismo";
  if (minutes < 60) return relative.format(-minutes, "minute");
  if (minutes < 1440) return relative.format(-Math.round(minutes / 60), "hour");
  return relative.format(-Math.round(minutes / 1440), "day");
}

/** Everything the screen says, derived from the engine state. */
function describe() {
  const { phase, mode, repo, repoError, result, live, refreshing } = state;
  const view = { title: "", subtitle: "", note: "", links: [], primary: null, secondary: null, compose: false, files: false };
  if (phase === "running") {
    const step = state.steps.find((s) => s.status === "running");
    const remote = state.steps.find((s) => s.id === "push")?.status === "done";
    view.title = mode === "check" ? "Comprobando tus cambios" : result?.version ? `Publicando v${result.version}` : "Publicando";
    view.subtitle = mode === "check" ? "No se publica nada: solo se revisa, se prueba y se compila."
      : remote ? "Ya está en GitHub. Puedes cerrar esta ventana; el despliegue sigue solo."
        : "Si algo falla antes de subir, tus cambios vuelven a quedar como estaban.";
    view.note = step ? step.title : "";
    if (result?.url) view.links.push(["Ver en GitHub", result.url]);
    view.secondary = state.cancellable ? ["Cancelar", () => post("/cancel")] : null;
    return view;
  }
  if (phase !== "idle") {
    const close = ["Listo", () => post("/dismiss")];
    if (phase === "success" && mode === "publish") {
      view.title = `v${result.version} está en línea`;
      view.subtitle = `Publicada en ${duration(state.steps.at(-1).endedAt - state.steps[0].startedAt)}. Si ya tenías el sitio abierto, recárgalo con Ctrl+Shift+R.`;
      view.links = [["Abrir zenkaitv.com", "https://zenkaitv.com"], ["Ver en GitHub", result.url]];
      view.primary = close;
    } else if (phase === "success") {
      view.title = "Todo en orden";
      view.subtitle = "Pasó la revisión, las pruebas y la compilación. Puedes publicar cuando quieras.";
      view.primary = close;
    } else if (phase === "cancelled") {
      view.title = mode === "check" ? "Comprobación cancelada" : "Publicación cancelada";
      view.subtitle = "No se subió nada. Tus cambios siguen en tu carpeta.";
      view.primary = close;
    } else {
      view.title = result.title;
      view.subtitle = `${result.hint}${mode === "publish" && !result.pushed && result.safe ? " No se publicó nada y tus cambios siguen en tu carpeta." : ""}`.trim();
      if (result.pushed) view.links.push(["Ver en GitHub", result.url || "https://github.com/JSolanoDev/AnimeTV/actions"], ["Abrir zenkaitv.com", "https://zenkaitv.com"]);
      view.primary = close;
    }
    return view;
  }
  view.secondary = ["Solo comprobar", () => post("/start", { mode: "check" }), refreshing && !repo];
  if (repoError) return { ...view, title: repoError.title, subtitle: repoError.hint, secondary: null, primary: ["Reintentar", () => post("/refresh")] };
  if (!repo) return { ...view, title: "Leyendo el proyecto", subtitle: "Comparando tu copia con lo que hay en GitHub.", primary: ["Publicar", null, true] };
  view.files = repo.files.length > 0 || repo.commits.length > 0;
  if (!repo.publishable) {
    return { ...view, title: "Todo está publicado", subtitle: "No hay cambios nuevos en tu carpeta. Cuando hagas un ajuste aparecerá aquí.", primary: ["Publicar", null, true] };
  }
  view.title = `${plural(repo.publishable, "cambio listo", "cambios listos")} para publicar`;
  if (repo.branch !== "main") {
    return { ...view, subtitle: `Estás en la rama ${repo.branch}. Las versiones se publican desde main: pasa tus cambios a main y pulsa Actualizar.`, primary: ["Publicar", null, true] };
  }
  const version = `v${repo.nextVersion}`;
  view.subtitle = repo.web ? `Saldrán como ${version}.${live.version ? ` El sitio está ahora en v${live.version}.` : ""}`
    : `No tocan la parte visible del sitio, así que la versión sigue en ${version}.`;
  if (repo.behind) view.note = `GitHub tiene ${plural(repo.behind, "actualización", "actualizaciones")} más; se incluyen al publicar.`;
  view.compose = repo.files.some((f) => !f.excluded);
  const writing = state.draft.status === "working";
  view.primary = [publishing ? "Preparando" : repo.web ? `Publicar ${version}` : "Publicar", preparePublish, refreshing || writing];
  if (writing && publishing) view.secondary = ["Seguir sin IA", () => post("/draft/cancel")];
  return view;
}

const own = () => { const text = $("message").value.trim(); return text === written ? "" : text; };
const withNews = () => Boolean(state.repo?.news && state.draft.status === "ready" && state.draft.notes && $("newsOn").checked);

/** The AI writes what is missing before asking: the text when the box is empty, and the app's news. */
function preparePublish() {
  const { repo } = state;
  const asked = ["signin", "limit", "nothing"].includes(state.draft.status) && !publishing;
  const needed = repo.files.some((f) => !f.excluded) && (!own() || (repo.news && $("newsOn").checked));
  if (needed && !asked) { publishing = true; post("/draft", { hint: own() }); render(); }
  else askConfirm(repo);
}

function takeDraft() {
  const { draft, repo } = state;
  if (draft.status === "ready" && draft.id !== shownDraft) {
    shownDraft = draft.id;
    // Text typed by the user stays when they only pressed "Publicar".
    if (!publishing || !own()) {
      undo = own() || null;
      written = draft.message;
      $("message").value = draft.message;
    }
  }
  const box = $("message");
  const files = plural(draft.read || 0, "archivo", "archivos");
  const [text, action, run] = {
    working: ["Leyendo tus cambios. Suele tardar menos de un minuto.", publishing ? "" : "Cancelar", () => post("/draft/cancel")],
    ready: [`Escrito con IA a partir de ${files}${draft.partial ? `; ${draft.partial === 1 ? "uno es muy largo y se leyó" : `${draft.partial} son muy largos y se leyeron`} en parte` : ""}. Revísalo antes de publicar.`,
      undo ? "Volver a mi texto" : "", () => { box.value = undo; undo = null; render(); }],
    signin: ["Para que la IA lo escriba, entra con tu cuenta de Cloudflare. Es gratis.", "Iniciar sesión", () => post("/signin")],
    limit: ["Ya usaste los textos gratis de hoy. Mañana podrás pedir más.", "", null],
    nothing: ["Solo hay datos o copias automáticas: no hay nada que contar.", "", null],
    failed: ["La IA no pudo escribirlo. El motivo está en el registro técnico.", "Reintentar", () => post("/draft", { hint: own(), again: true })]
  }[draft.status] || ["", "", null];
  $("draft").className = `draft ${draft.status}`;
  if ($("draftText").textContent !== text) $("draftText").textContent = text;
  setButton($("draftAction"), action ? [action, run] : null);
  $("write").disabled = draft.status === "working" || !repo?.publishable || state.refreshing;
  $("write").textContent = draft.status === "ready" ? "Escribir de nuevo" : "Escribir con IA";

  const notes = draft.status === "ready" && repo?.news ? draft.notes : null;
  $("news").hidden = !notes;
  $("news").classList.toggle("off", !$("newsOn").checked);
  if (notes) {
    const list = el("dl");
    for (const [title, items] of [["Nuevo", notes.added], ["Mejorado", notes.changed], ["Arreglado", notes.fixed]]) {
      items.forEach((item, i) => {
        const line = el("dd", "", `${item.title[1]}. `);
        line.append(el("span", "", item.text[1]));
        list.append(el("dt", "", i ? "" : title), line);
      });
    }
    $("newsList").replaceChildren(list);
  }
  if (publishing && draft.status !== "working" && takeDraft.last === "working") {
    publishing = false;
    if (repo?.publishable && state.phase === "idle") askConfirm(repo);
  }
  takeDraft.last = draft.status;
}

function askConfirm(repo) {
  const version = `v${repo.nextVersion}`;
  const message = $("message").value.trim();
  $("confirmTitle").textContent = `¿Publicar ${repo.web ? version : "los cambios"} en zenkaitv.com?`;
  $("confirmText").textContent = `${plural(repo.publishable, "archivo", "archivos")} para todos tus usuarios. Primero se revisa y se prueba; si algo falla, no se publica.`;
  $("confirmMessage").textContent = message || (repo.files.some((f) => !f.excluded) ? `Update ZenkaiTV ${version}` : "");
  const why = { signin: "falta iniciar sesión en Cloudflare", limit: "ya usaste los textos gratis de hoy", failed: "la IA no pudo escribirlo" }[state.draft.status];
  $("confirmNews").textContent = withNews() ? "Las novedades de la lista se añadirán también dentro de la app."
    : why && !message ? `Saldrá con un texto genérico: ${why}.` : "";
  $("confirm").showModal();
}

function setButton(button, spec) {
  button.hidden = !spec;
  if (!spec) return;
  [button.textContent, button.onclick] = spec;
  button.disabled = Boolean(spec[2]);
}

function renderRoute() {
  const steps = state.phase === "idle" ? PLAN.map(([title, detail]) => ({ title, detail, status: "pending" })) : state.steps;
  $("routeTitle").textContent = state.phase === "idle" ? "Qué pasará al publicar" : state.mode === "check" ? "Comprobación" : "Publicación";
  $("route").replaceChildren(...steps.map((step) => {
    const item = el("li", step.status);
    const dot = el("span", "dot");
    if (ICON[step.status]) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", ICON[step.status]);
      svg.append(path);
      dot.append(svg);
    }
    const time = el("time", "", "");
    if (step.startedAt) {
      time.dataset.start = step.startedAt;
      time.dataset.end = step.endedAt || "";
      time.textContent = duration((step.endedAt || Date.now()) - step.startedAt);
    }
    item.append(dot, el("span", "", step.title), time);
    if (step.detail) item.append(el("small", "", step.detail));
    return item;
  }));
}

function renderFiles(repo) {
  // The Android copy of a file that is already in the list adds nothing to read.
  const paths = new Set(repo.files.map((f) => f.path));
  const shown = repo.files.filter((f) => !f.path.startsWith(ANDROID) || !paths.has(f.path.slice(ANDROID.length)));
  const rows = shown.map((file) => {
    const row = el("li", file.excluded ? "excluded" : file.kind);
    const cut = file.path.lastIndexOf("/") + 1;
    const path = el("span", "path");
    path.append(el("i", "", file.path.slice(0, cut)), file.path.slice(cut));
    row.append(path, el("span", "tag", file.excluded ? `No se sube: ${file.excluded.toLowerCase()}` : KIND[file.kind]));
    return row;
  });
  for (const commit of repo.commits) {
    const row = el("li");
    row.append(el("span", "path", commit.replace(/^\S+ /, "")), el("span", "tag", "Commit sin publicar"));
    rows.push(row);
  }
  const copies = repo.files.length - shown.length;
  const count = `${rows.length}${copies ? `, más ${plural(copies, "copia", "copias")} para Android` : ""}`;
  const signature = JSON.stringify([repo.files, repo.commits]);
  if (renderFiles.last === signature) return; // keeps the place in a long list
  renderFiles.last = signature;
  $("fileCount").textContent = count;
  $("fileList").replaceChildren(...rows);
  edges();
}

/** Fades the last row only while there is more below, and keeps the keyboard off deploys that do not fit. */
function edges() {
  const list = $("fileList");
  list.classList.toggle("more", list.scrollHeight - list.clientHeight - list.scrollTop > 4);
  const items = [...$("history").children];
  const fits = items.filter((item) => item.offsetLeft === items[0].offsetLeft);
  items.forEach((item) => { item.inert = !fits.includes(item); item.classList.toggle("last", item === fits.at(-1)); });
}

function renderHistory() {
  const items = state.history.map((run) => {
    const item = el("li");
    const link = el("a");
    link.href = run.url; link.target = "_blank"; link.rel = "noreferrer";
    const small = el("small");
    const label = { success: "", running: "En marcha", cancelled: "Cancelado", skipped: "Omitido" }[run.status] ?? "Falló";
    if (label) small.append(el("span", label === "Falló" ? "bad" : label === "En marcha" ? "run" : "", label), " · ");
    small.append(`${ago(run.at)} · ${run.sha}`);
    link.title = run.title;
    const what = run.title.replace(/^\w+(?:\([^)]*\))?!?:\s*/, "");
    link.append(el("span", "what", what.charAt(0).toUpperCase() + what.slice(1)), small);
    item.append(link);
    return item;
  });
  $("history").replaceChildren(...(items.length ? items : [el("li", "none", state.refreshing ? "Cargando" : "No pude leer el historial de GitHub.")]));
}

function renderMerge() {
  const merge = state.merge || { status: "idle" };
  const working = merge.status === "working";
  $("merge").hidden = state.phase !== "idle" || !state.sources?.length;
  const signature = JSON.stringify(state.sources);
  if (renderMerge.last !== signature) {
    renderMerge.last = signature;
    $("mergeSources").replaceChildren(...(state.sources || []).map((path) => new Option(path, path)));
  }
  $("mergeGo").disabled = working || !$("mergePath").value.trim();
  $("mergeGo").textContent = working ? "Uniendo" : "Unir";
  $("mergeText").className = merge.status;
  $("mergeText").textContent = working ? "Comparando las dos versiones." : merge.text || "";
}

function render() {
  if (!state) return;
  renderMerge();
  takeDraft();
  const view = describe();
  if ($("title").textContent !== view.title) $("title").textContent = view.title;
  if ($("subtitle").textContent !== view.subtitle) $("subtitle").textContent = view.subtitle;
  document.title = state.phase === "idle" ? "ZenkaiTV Deploy" : `${view.title} · ZenkaiTV Deploy`;
  $("links").replaceChildren(...view.links.filter(([, href]) => href).map(([text, href]) => {
    const link = el("a", "", text);
    link.href = href; link.target = "_blank"; link.rel = "noreferrer";
    return link;
  }));
  $("footnote").textContent = view.note;
  $("compose").hidden = !view.compose;
  $("files").hidden = !view.files;
  if (view.files) renderFiles(state.repo);
  setButton($("primary"), view.primary);
  setButton($("secondary"), view.secondary);
  $("live").className = `live ${state.live.status}`;
  $("live").href = "https://zenkaitv.com";
  $("liveText").textContent = { online: `En línea, v${state.live.version}`, unreachable: "No pude leer el sitio", unknown: "Comprobando el sitio" }[state.live.status];
  $("refresh").disabled = state.refreshing || state.phase === "running";
  $("refresh").textContent = state.refreshing ? "Actualizando" : "Actualizar";
  const working = state.phase !== "idle";
  document.body.classList.toggle("working", working);
  if (working !== render.working) $("logBox").open = working;
  render.working = working;
  if (state.phase === "success" && state.mode === "publish" && render.last === "running") { $("message").value = written = ""; undo = null; }
  render.last = state.phase;
  renderRoute();
  renderHistory();
  edges();
}

$("fileList").onscroll = edges;
$("mergePath").oninput = () => render();
$("mergeGo").onclick = () => post("/merge", { path: $("mergePath").value });
addEventListener("resize", edges);
$("write").onclick = () => post("/draft", { hint: own(), again: true });
$("newsOn").onchange = () => render();
$("refresh").onclick = () => post("/refresh");
$("confirmNo").onclick = () => $("confirm").close();
$("confirmYes").onclick = () => { $("confirm").close(); post("/start", { mode: "publish", message: $("message").value, news: withNews() }); };
$("copyLog").onclick = async (event) => {
  event.preventDefault();
  await navigator.clipboard.writeText($("log").textContent);
  $("copyLog").textContent = "Copiado";
  setTimeout(() => { $("copyLog").textContent = "Copiar"; }, 1500);
};
// Coming back from the editor is when the list of changes is out of date.
let lastFocus = Date.now();
addEventListener("focus", () => {
  if (state?.phase === "idle" && Date.now() - lastFocus > 60000) { lastFocus = Date.now(); post("/refresh"); }
});
setInterval(() => {
  for (const time of document.querySelectorAll("time[data-start]")) {
    if (!time.dataset.end) time.textContent = duration(Date.now() - time.dataset.start);
  }
}, 1000);

const events = new EventSource(`/events?token=${token}`);
events.addEventListener("state", (event) => { connected = true; state = { draft: { status: "idle" }, ...JSON.parse(event.data) }; render(); });
events.addEventListener("logreset", () => { $("log").textContent = ""; });
events.addEventListener("log", (event) => {
  const box = $("log");
  const follow = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const added = JSON.parse(event.data);
  if (added.length) box.append(`${added.join("\n")}\n`);
  if (follow) box.scrollTop = box.scrollHeight;
});
events.onerror = () => {
  if (!connected) return;
  connected = false;
  $("title").textContent = "Se perdió la conexión con la herramienta";
  $("subtitle").textContent = "Cierra esta ventana y abre ZenkaiTV-Deploy otra vez.";
  $("primary").disabled = $("secondary").disabled = true;
};
