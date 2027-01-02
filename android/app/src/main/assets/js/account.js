// Sign in and the lists kept in an account. Off while the site has no account service.
// Part of client.js: same global scope, loaded before it, and only declarations.

// ── Supabase Authentication & Social Logins ──────────────────────────────────
// Set ENABLE_SUPABASE_AUTH to true to re-enable accounts & cloud sync when the
// database is ready. While false the app runs entirely on local storage.
const ENABLE_SUPABASE_AUTH = false;
let supabaseClient = null;
let supabaseInitPromise = null;
let supabaseUnavailable = !ENABLE_SUPABASE_AUTH; // pre-disabled when flag is false

function loadExternalScript(url, integrity = "") {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    if (integrity) {
      script.integrity = integrity;
      script.crossOrigin = "anonymous";
    }
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Failed to load script: ${url}`));
    document.head.appendChild(script);
  });
}

function hasSupabaseSession() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("sb-") && key.endsWith("-auth-token")) {
        return true;
      }
    }
  } catch (e) {}
  return false;
}

function hasSupabaseCallbackParams() {
  try {
    const hash = new URLSearchParams((location.hash || "").replace(/^#/, ""));
    const query = new URLSearchParams(location.search || "");
    return hash.has("access_token") ||
      hash.has("refresh_token") ||
      query.has("code") ||
      query.has("error") ||
      query.has("error_description");
  } catch (e) {
    return false;
  }
}

async function initSupabase() {
  if (supabaseClient) return supabaseClient;
  if (supabaseUnavailable) return null;
  if (supabaseInitPromise) return supabaseInitPromise;
  supabaseInitPromise = initSupabaseInternal().finally(() => {
    if (!supabaseClient) supabaseInitPromise = null;
  });
  return supabaseInitPromise;
}

async function initSupabaseInternal() {
  try {
    const res = await fetch("/api/config", { cache: "no-store" });
    const config = await res.json();
    if (config.ok && config.supabaseUrl && config.supabaseKey) {
      if (!window.supabase) {
        await loadExternalScript("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.108.1/dist/umd/supabase.js",
          "sha384-EjUdIVmzWliPzdzhxZ9ZoO0etXLKWuUPUftAGxP6qH6Lm4oLwoLaJR0Ba4pIDiDL");
      }
      supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseKey);
      setupSupabaseAuth();
      
      // Check current session to see if user is already logged in
      const { data: { session } } = await supabaseClient.auth.getSession();
      state.user = session?.user || null;
      updateAuthUi();
      
      // Hide login modal if user is logged in
      if (state.user) {
        const authOverlay = document.getElementById("authOverlay");
        if (authOverlay) authOverlay.hidden = true;
      }
    } else {
      console.warn("Supabase configuration is missing or inactive.");
      setupMockAuth();
    }
  } catch (err) {
    console.error("Failed to initialize Supabase:", err);
    setupMockAuth();
  }
  return supabaseClient;
}

function setupSupabaseAuth() {
  if (!supabaseClient) return;
  supabaseClient.auth.onAuthStateChange((event, session) => {
    state.user = session?.user || null;
    updateAuthUi();
    if (event === "SIGNED_IN") {
      syncWatchProgressFromDatabase();
      syncFavoritesFromDatabase();
    }
  });
}

function updateAuthUi() {
  const loginBtn = document.getElementById("authLoginBtn");
  const menuContainer = document.getElementById("userProfileMenuContainer");
  const initials = document.getElementById("userAvatarInitials");
  const avatarImg = document.getElementById("userAvatarImg");

  if (state.user) {
    if (loginBtn) loginBtn.hidden = true;
    if (menuContainer) menuContainer.hidden = false;
    const email = state.user.email || "";
    if (initials) initials.textContent = email.substring(0, 2).toUpperCase();
    
    if (avatarImg) avatarImg.hidden = true; // the initials say it; an address never leaves for a picture
  } else {
    if (loginBtn) loginBtn.hidden = false;
    if (menuContainer) menuContainer.hidden = true;
    if (state.route === "profile" && !hasSupabaseSession() && !hasSupabaseCallbackParams()) {
      showAuthModal("login");
    }
  }
}

function wireAuthEvents() {
  const loginBtn = document.getElementById("authLoginBtn");
  const avatarBtn = document.getElementById("userAvatarBtn");
  const dropdownMenu = document.getElementById("userDropdownMenu");
  const closeBtn = document.getElementById("authCloseBtn");
  const skipBtn = document.getElementById("authSkipBtn");
  const overlay = document.getElementById("authOverlay");
  
  if (loginBtn) loginBtn.onclick = () => showAuthModal("login");
  if (avatarBtn) {
    avatarBtn.onclick = (e) => {
      e.stopPropagation();
      if (dropdownMenu) dropdownMenu.hidden = !dropdownMenu.hidden;
    };
  }
  document.addEventListener("click", () => {
    if (dropdownMenu) dropdownMenu.hidden = true;
  });
  if (closeBtn) {
    closeBtn.onclick = () => {
      if (overlay) { overlay.hidden = true; if (typeof coverPage === "function") coverPage(false); }
      sessionStorage.setItem("auth-skipped", "true");
      const items = getFocusableItems();
      if (items.length) {
        focusElement(initialFocusTarget(items));
      }
    };
  }
  if (skipBtn) {
    skipBtn.onclick = () => {
      if (overlay) { overlay.hidden = true; if (typeof coverPage === "function") coverPage(false); }
      sessionStorage.setItem("auth-skipped", "true");
      const items = getFocusableItems();
      if (items.length) {
        focusElement(initialFocusTarget(items));
      }
    };
  }
  if (overlay) {
    overlay.onclick = (e) => {
      if (e.target === overlay) {
        overlay.hidden = true;
        if (typeof coverPage === "function") coverPage(false);
        sessionStorage.setItem("auth-skipped", "true");
        const items = getFocusableItems();
        if (items.length) {
          focusElement(initialFocusTarget(items));
        }
      }
    };
  }
  
  const gSignup = document.getElementById("goToSignupBtn");
  if (gSignup) gSignup.onclick = () => showAuthView("signup");
  
  const gLogin = document.getElementById("goToLoginBtn");
  if (gLogin) gLogin.onclick = () => showAuthView("login");
  
  const gLogin2 = document.getElementById("goToLoginBtn2");
  if (gLogin2) gLogin2.onclick = () => showAuthView("login");
  
  const gForgot = document.getElementById("goToForgotBtn");
  if (gForgot) gForgot.onclick = () => showAuthView("forgot");
  
  const loginForm = document.getElementById("loginForm");
  if (loginForm) loginForm.onsubmit = (e) => { e.preventDefault(); handleLoginSubmit(); };
  
  const signupForm = document.getElementById("signupForm");
  if (signupForm) signupForm.onsubmit = (e) => { e.preventDefault(); handleSignupSubmit(); };
  
  const forgotForm = document.getElementById("forgotForm");
  if (forgotForm) forgotForm.onsubmit = (e) => { e.preventDefault(); handleForgotSubmit(); };
  
  const mProfile = document.getElementById("menuProfileBtn");
  if (mProfile) mProfile.onclick = () => setRoute("profile");
  
  const mLogout = document.getElementById("menuLogoutBtn");
  if (mLogout) mLogout.onclick = () => handleLogout();
  
  const gOAuth = document.getElementById("googleLoginBtn");
  if (gOAuth) gOAuth.onclick = () => handleSocialLogin("google");
  
  const fOAuth = document.getElementById("facebookLoginBtn");
  if (fOAuth) fOAuth.onclick = () => handleSocialLogin("facebook");

  // Add event listener for the header adult mode toggle button
  const headerToggle = document.querySelector("#adultModeToggleHeader");
  if (headerToggle) {
    headerToggle.addEventListener("click", async () => {
      if (typeof AdultMode === "undefined") return;

      // Toggle the adult mode state
      await AdultMode.toggle({ confirmFn: confirmAdultMode });

      // Update UI to reflect new state
      syncAdultModeChrome();
    });
  }
}

async function ensureSupabaseForAuth() {
  if (supabaseClient) return supabaseClient;
  try {
    return await initSupabase();
  } catch {
    return null;
  }
}

function authRedirectUrl(path = "/profile") {
  const cleanPath = String(path || "/profile").startsWith("/") ? path : `/${path}`;
  return `${window.location.origin}${cleanPath}`;
}

function showAuthModal(viewName) {
  const overlay = document.getElementById("authOverlay");
  if (overlay) {
    overlay.hidden = false;
    if (typeof coverPage === "function") coverPage(true);
    showAuthView(viewName);
    ensureSupabaseForAuth();
    const activeView = document.querySelector(`.auth-view:not([hidden])`);
    const firstInput = activeView ? activeView.querySelector("input") : null;
    if (firstInput) focusElement(firstInput);
  }
}

function showAuthView(viewName) {
  ["loginView", "signupView", "forgotView"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = (id !== `${viewName}View`);
  });
  document.querySelectorAll(".auth-error-msg, .auth-success-msg").forEach((el) => {
    el.hidden = true;
    el.textContent = "";
  });
}

async function handleLoginSubmit() {
  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const errorMsg = document.getElementById("loginErrorMsg");
  const submitBtn = document.querySelector("#loginForm button[type='submit']");
  
  if (!email || !password) {
    showAuthError(errorMsg, "Please enter both email and password.");
    return;
  }
  if (!supabaseClient) await ensureSupabaseForAuth();
  if (!supabaseClient) {
    showAuthError(errorMsg, "Authentication service is not available.");
    return;
  }
  setAuthLoading(submitBtn, true);
  try {
    const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) throw error;
    document.getElementById("authOverlay").hidden = true;
  } catch (err) {
    showAuthError(errorMsg, err.message || "Login failed.");
  } finally {
    setAuthLoading(submitBtn, false);
  }
}

async function handleSignupSubmit() {
  const email = document.getElementById("signupEmail").value.trim();
  const password = document.getElementById("signupPassword").value;
  const errorMsg = document.getElementById("signupErrorMsg");
  const submitBtn = document.querySelector("#signupForm button[type='submit']");
  
  if (!email || !password) {
    showAuthError(errorMsg, "Please enter both email and password.");
    return;
  }
  if (password.length < 6) {
    showAuthError(errorMsg, "Password must be at least 6 characters.");
    return;
  }
  if (!supabaseClient) await ensureSupabaseForAuth();
  if (!supabaseClient) {
    showAuthError(errorMsg, "Authentication service is not available.");
    return;
  }
  setAuthLoading(submitBtn, true);
  try {
    const { error } = await supabaseClient.auth.signUp({ email, password });
    if (error) throw error;
    showAuthSuccess(errorMsg, "Registration successful! Please check your email for confirmation.");
  } catch (err) {
    showAuthError(errorMsg, err.message || "Signup failed.");
  } finally {
    setAuthLoading(submitBtn, false);
  }
}

async function handleForgotSubmit() {
  const email = document.getElementById("forgotEmail").value.trim();
  const errorMsg = document.getElementById("forgotErrorMsg");
  const successMsg = document.getElementById("forgotSuccessMsg");
  const submitBtn = document.querySelector("#forgotForm button[type='submit']");
  
  if (!email) {
    showAuthError(errorMsg, "Please enter your email.");
    return;
  }
  if (!supabaseClient) await ensureSupabaseForAuth();
  if (!supabaseClient) {
    showAuthError(errorMsg, "Authentication service is not available.");
    return;
  }
  setAuthLoading(submitBtn, true);
  try {
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
      redirectTo: authRedirectUrl("/profile")
    });
    if (error) throw error;
    showAuthSuccess(successMsg, "Reset link sent! Check your inbox.");
  } catch (err) {
    showAuthError(errorMsg, err.message || "Failed to reset password.");
  } finally {
    setAuthLoading(submitBtn, false);
  }
}

async function handleLogout() {
  if (supabaseClient) {
    await supabaseClient.auth.signOut();
  }
  state.user = null;
  updateAuthUi();
}

async function handleSocialLogin(provider) {
  if (!supabaseClient) await ensureSupabaseForAuth();
  if (!supabaseClient) {
    showAuthModal("login");
    showAuthError(document.getElementById("loginErrorMsg"), "Authentication service is not available.");
    return;
  }
  try {
    const { error } = await supabaseClient.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: authRedirectUrl("/profile")
      }
    });
    if (error) throw error;
  } catch (err) {
    showAuthModal("login");
    showAuthError(document.getElementById("loginErrorMsg"), `OAuth login failed: ${err.message}`);
  }
}

function showAuthError(element, message) {
  if (element) {
    element.textContent = message;
    element.hidden = false;
  }
}

function showAuthSuccess(element, message) {
  if (element) {
    element.textContent = message;
    element.hidden = false;
  }
}

function setAuthLoading(button, isLoading) {
  if (!button) return;
  const textEl = button.querySelector(".btn-text");
  const spinnerEl = button.querySelector(".btn-spinner");
  button.disabled = isLoading;
  if (isLoading) {
    if (textEl) textEl.style.opacity = "0";
    if (spinnerEl) spinnerEl.hidden = false;
  } else {
    if (textEl) textEl.style.opacity = "1";
    if (spinnerEl) spinnerEl.hidden = true;
  }
}

function setupMockAuth() {
  supabaseClient = null;
  supabaseUnavailable = true;
  supabaseInitPromise = null;
  updateAuthUi();
}

// What this device keeps for the viewer. An account, when there is one, adds its row.
function renderProfile() {
  const grid = document.getElementById("profileGrid");
  if (!grid) return;
  const L = playerWords;
  const saved = state.favorites?.size ?? state.favorites?.length ?? 0;
  const watched = Object.values(getWatchMap()).filter((entry) => entry?.watched || entry?.progress > 0).length;
  const count = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const line = (title, hint, control) => `
        <div class="settings-line"><span>${title}${hint ? ` <small>${hint}</small>` : ""}</span>${control}</div>`;
  const action = (name, label) => `<button class="secondary-action focusable" data-profile="${name}" type="button">${label}</button>`;
  const email = String(state.user?.email || "");
  const html = `
      <div class="settings-group"><div class="settings-box">${email ? line(escapeHtml(email), L("Signed in", "Sesión iniciada"), action("logout", L("Sign out", "Cerrar sesión"))) : ""}
        ${line(L("Favorites", "Favoritos"), count(saved, L("title saved", "título guardado"), L("titles saved", "títulos guardados")), action("favorites", L("Open", "Abrir")))}
        ${line(L("Continue watching", "Seguir viendo"), count(watched, L("episode on this device", "episodio en este dispositivo"), L("episodes on this device", "episodios en este dispositivo")), action("home", L("Open", "Abrir")))}
        ${line(L("Settings", "Ajustes"), L("Language, playback and your data.", "Idioma, reproducción y tus datos."), action("settings", L("Open", "Abrir")))}
      </div></div>`;
  const heading = document.querySelector("#profile h2");
  const intro = document.getElementById("profileIntro");
  if (heading) heading.textContent = L("Profile", "Perfil");
  if (intro) intro.textContent = L("What you keep in ZenkaiTV.", "Lo que guardas en ZenkaiTV.");
  if (grid._html !== html) {
    grid._html = html;
    grid.innerHTML = html;
    grid.querySelectorAll("[data-profile]").forEach((button) => {
      button.onclick = () => (button.dataset.profile === "logout" ? handleLogout() : setRoute(button.dataset.profile));
    });
  }
  if (!state.user) showAuthModal("login");
}

async function syncWatchProgressFromDatabase() {
  if (!supabaseClient || !state.user) return;
  try {
    const { data, error } = await supabaseClient
      .from("watch_progress")
      .select("*")
      .eq("user_id", state.user.id);
    if (error) throw error;
    if (data && data.length) {
      const map = getWatchMap();
      data.forEach((row) => {
        const key = row.episode_id;
        const dur = Number(row.duration_seconds) || 0;
        const pos = Number(row.progress_seconds) || 0;
        const progress = dur > 0 ? Math.min(100, Math.round((pos / dur) * 100)) : 0;
        
        if (!map[key] || (row.updated_at && new Date(row.updated_at).getTime() > (map[key].updatedAt || 0))) {
          const isAdult = Boolean(
            row.anime_id?.startsWith("adult-") ||
            row.episode_id?.startsWith("adult-") ||
            (row.anime_title && typeof AdultMode !== "undefined" && AdultMode.isAdultContent({ title: row.anime_title }))
          );
          map[key] = {
            episodeKey: key,
            animeId: row.anime_id,
            showId: row.anime_id,
            title: row.anime_title || "",
            season: Number(row.episode_id.split(":s")[1]?.split(":e")[0]) || 1,
            episode: Number(row.episode_number) || 1,
            episodeTitle: row.episode_title || "",
            thumb: row.poster_url || "",
            poster: row.poster_url || "",
            progress,
            lastPosition: pos,
            position: pos,
            duration: dur,
            watched: progress >= 90,
            lastWatchedAt: row.updated_at ? new Date(row.updated_at).getTime() : Date.now(),
            updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : Date.now(),
            isAdult
          };
          sanitizeWatchEntry(map[key]);
        }
      });
      persistWatchMap();
      _continueItems = null;
      renderContinueWatching();
    }
  } catch (err) {
    console.warn("Failed to sync progress from database:", err.message);
  }
}

async function syncFavoritesFromDatabase() {
  if (!supabaseClient || !state.user) return;
  try {
    const { data, error } = await supabaseClient
      .from("favorites")
      .select("anime_id")
      .eq("user_id", state.user.id);
    if (error) throw error;
    if (data) {
      const dbFavs = data.map((d) => d.anime_id);
      state.favorites = normalizeFavoriteIds([...state.favorites, ...dbFavs]);
      persistFavoriteIds(state.favorites);
      render();
    }
  } catch (err) {
    console.warn("Failed to sync favorites from database:", err.message);
  }
}
