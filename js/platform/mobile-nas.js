/**
 * NAS (application Android) : connexion par WebDAV, choix d'un dossier d'images
 * ou d'une bibliothèque Eagle, en lecture seule. L'index des images est dans
 * js/platform/mobile-nas-index.js.
 *
 * L'adresse et l'identifiant sont saisis par l'utilisateur et gardés par le
 * plugin natif PoseChronoNas, qui chiffre le mot de passe et ne le renvoie
 * jamais ici. Ne jamais écrire dans ce dépôt (public) l'adresse d'un vrai NAS.
 */
(function initPoseChronoMobileNas(globalScope) {
  "use strict";

  const globalObj = globalScope;
  const doc = globalObj.document;
  if (!doc || globalObj.poseChronoMobile?.platform !== "mobile") return;

  const DEFAULT_WEBDAV_PORT = 5005;
  const MODAL_ID = "mobile-nas-modal";

  /** « mon-nas », « 192.0.2.10:5005 » ou une URL complète -> URL, sinon "". */
  function normalizeNasUrl(input) {
    const text = String(input || "").trim();
    if (!text) return "";
    const hasScheme = /^https?:\/\//i.test(text);
    if (!hasScheme && /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return "";
    try {
      const url = new URL(hasScheme ? text : `http://${text}`);
      if (!hasScheme && !url.port) url.port = String(DEFAULT_WEBDAV_PORT);
      url.username = "";
      url.password = "";
      url.search = "";
      url.hash = "";
      return url.hostname ? url.href : "";
    } catch (_) {
      return "";
    }
  }

  const ERROR_KEYS = {
    INVALID: ["mobile.nasErrorInvalid", "Check the address and the username."],
    AUTH: ["mobile.nasErrorAuth", "Wrong username or password."],
    DIGEST: ["mobile.nasErrorNotWebdav", "WebDAV does not respond at this address."],
    UNREACHABLE: ["mobile.nasErrorUnreachable", "NAS unreachable. Check the address, the Wi-Fi or your VPN."],
    TIMEOUT: ["mobile.nasErrorUnreachable", "NAS unreachable. Check the address, the Wi-Fi or your VPN."],
    NOT_WEBDAV: ["mobile.nasErrorNotWebdav", "WebDAV does not respond at this address."],
    FORBIDDEN: ["mobile.nasErrorForbidden", "This account cannot open this folder."],
    LOCAL_DENIED: [
      "mobile.localNetworkDenied",
      "Android blocks access to the local network. Allow it in the app permissions.",
    ],
    INSECURE: ["mobile.nasErrorInsecure", "This address is on the Internet: use https:// to protect your password."],
    PASSWORD: ["mobile.nasErrorPassword", "Enter the password to use a new address or username."],
    NO_REMOTE: ["mobile.nasErrorNoRemote", "NAS unreachable outside the local network. Add a remote address in + → NAS."],
    NOT_EAGLE: ["mobile.nasErrorNotEagle", "This folder is not a readable Eagle library."],
    BUSY: ["mobile.nasErrorBusy", "This library is being saved. Try again in a few minutes."],
    CERTIFICATE: ["mobile.nasErrorCertificate", "The NAS certificate is not recognized. On a home network or VPN, use the http address."],
  };

  function t(key, fallback, vars = {}) {
    const value = globalObj.i18next?.t?.(key, { defaultValue: fallback, ...vars });
    return value && value !== key ? value : fallback;
  }

  function errorText(error) {
    const code = String(error?.code || error?.message || "");
    const [key, fallback] = ERROR_KEYS[code] || [
      "mobile.nasErrorOther",
      "The NAS did not answer correctly. Try again.",
    ];
    return t(key, fallback);
  }

  const nas = () => globalObj.getPoseChronoPlatform?.().nas;
  const index = globalObj.PoseChronoNasIndex;
  const number = (value) => value.toLocaleString(globalObj.getLocale?.() || undefined);

  /** Demande l'accès au réseau local si besoin, puis appelle le NAS. */
  async function callNas(method, options) {
    const network = globalObj.getPoseChronoPlatform?.().network;
    const allowed = await network.localAccess({ request: true });
    try {
      return await nas().call(method, options);
    } catch (error) {
      const code = String(error?.code || "");
      // Refus sans effet sur une adresse Internet ou passée par un VPN : on ne
      // l'explique que si la connexion échoue.
      if (!allowed && (code === "TIMEOUT" || code === "UNREACHABLE")) {
        throw { code: "LOCAL_DENIED" };
      }
      throw error;
    }
  }

  function el(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    if (tag === "button") node.type = "button";
    return node;
  }

  let currentPath = [];

  function buildModal() {
    const modal = el("div", "modal modal-overlay hidden");
    modal.id = MODAL_ID;
    const content = el("div", "modal-content");
    content.setAttribute("role", "dialog");
    content.setAttribute("aria-modal", "true");
    const header = el("div", "modal-header");
    header.appendChild(el("h2", "", t("mobile.nasTitle", "NAS")));
    const close = el("button", "modal-close-btn", "×");
    close.setAttribute("aria-label", t("titlebar.close", "Close"));
    close.addEventListener("click", () => modal.remove());
    header.appendChild(close);
    const body = el("div", "modal-body mobile-nas-body");
    content.append(header, body);
    modal.appendChild(content);
    doc.body.appendChild(modal);
    return { modal, body };
  }

  async function openNasModal() {
    doc.getElementById(MODAL_ID)?.remove();
    listings.clear();
    const { modal, body } = buildModal();
    modal.classList.remove("hidden");
    try {
      const connection = await nas().call("getConnection");
      if (connection.configured) await showFolder(body, currentPath);
      else showForm(body, connection);
    } catch (error) {
      showForm(body, {}, errorText(error));
    }
  }

  // --- Connexion -----------------------------------------------------------

  function showForm(body, connection = {}, message = "") {
    listings.clear();
    body.classList.remove("is-browsing");
    body.replaceChildren();
    const form = el("form", "mobile-nas-form");
    const field = (labelText, type, value, hint) => {
      const label = el("label", "", labelText);
      const input = el("input", "modal-input");
      input.type = type;
      input.value = value || "";
      input.autocapitalize = "none";
      input.autocomplete = "off";
      input.spellcheck = false;
      label.appendChild(input);
      if (hint) label.appendChild(el("small", "", hint));
      form.appendChild(label);
      return input;
    };
    const address = field(
      t("mobile.nasAddress", "NAS address"),
      "text",
      connection.url,
      t("mobile.nasAddressHint", "Name or IP address. Default port: 5005; otherwise add it at the end (e.g. :5000)."),
    );
    address.inputMode = "url";
    const remote = field(
      t("mobile.nasRemoteAddress", "Remote address (optional)"),
      "text",
      connection.remoteUrl,
      t("mobile.nasRemoteHint", "Tailscale or VPN address, used outside the local network."),
    );
    remote.inputMode = "url";
    const username = field(t("mobile.nasUsername", "Username"), "text", connection.username);
    const password = field(
      t("mobile.nasPassword", "Password"),
      "password",
      "",
      t("mobile.nasPrivacy", "Stays on this device, encrypted. PoseChrono only reads your files."),
    );
    const status = el("p", "mobile-nas-status is-error", message);
    status.setAttribute("aria-live", "polite");
    const submit = el("button", "modal-important-btn", t("mobile.nasConnect", "Connect"));
    submit.type = "submit";
    form.append(status, submit);
    if (connection.configured) {
      const remove = el("button", "mobile-nas-link is-danger", t("mobile.nasRemove", "Remove this NAS"));
      remove.addEventListener("click", async () => {
        await nas().call("disconnect");
        await index.removeAll();
        currentPath = [];
        await globalObj.loadImages?.();
        showForm(body);
      });
      form.appendChild(remove);
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const url = normalizeNasUrl(address.value);
      const remoteUrl = remote.value.trim() ? normalizeNasUrl(remote.value) : "";
      if (!url || remoteUrl === null || (remote.value.trim() && !remoteUrl) || !username.value.trim()) {
        status.textContent = errorText({ code: "INVALID" });
        return;
      }
      submit.disabled = true;
      status.textContent = "";
      submit.textContent = t("mobile.nasConnecting", "Connecting…");
      try {
        const { unreachable } = await callNas("connect", {
          url,
          remoteUrl,
          username: username.value.trim(),
          password: password.value,
        });
        if (unreachable) {
          globalObj.showPoseChronoToast?.({
            type: "warning",
            message:
              unreachable === "remote"
                ? t("mobile.nasRemoteUnchecked", "Remote address saved, but not reachable at the moment.")
                : t("mobile.nasLocalUnchecked", "Local address saved, but not reachable at the moment."),
            duration: 7000,
          });
        }
        // Même NAS sous une autre adresse : les sources restent valables.
        if (connection.url && connection.url !== url) {
          await index.removeMissing();
          await globalObj.loadImages?.();
        }
        password.value = "";
        currentPath = [];
        await showFolder(body, currentPath);
      } catch (error) {
        status.textContent = errorText(error);
      } finally {
        submit.disabled = false;
        submit.textContent = t("mobile.nasConnect", "Connect");
      }
    });
    body.appendChild(form);
  }

  // --- Choix de la bibliothèque --------------------------------------------

  // Dossiers déjà listés depuis l'ouverture de la fenêtre : retour immédiat.
  const listings = new Map();

  async function showFolder(body, path, pressed = null) {
    const token = {};
    body.nasToken = token;
    body.classList.add("is-browsing");
    // La liste précédente reste affichée jusqu'à la suivante (pas de clignotement).
    body.querySelector(".mobile-nas-row.is-loading")?.classList.remove("is-loading");
    if (pressed) pressed.classList.add("is-loading");
    else if (!listings.has(path.join("/"))) {
      body.replaceChildren(el("p", "mobile-nas-status", t("mobile.nasLoading", "Loading…")));
      appendDisconnect(body); // accessible même si le NAS ne répond pas
    }

    let folders = [];
    let hasImages = false;
    let failure = "";
    try {
      const key = path.join("/");
      const entries = listings.get(key) || (await callNas("list", { path: key })).entries;
      listings.set(key, entries);
      hasImages = entries.some((e) => !e.directory && /\.(jpe?g|png|webp|gif|heic|heif|mp4|webm|mov)$/i.test(e.name));
      folders = entries
        .filter((e) => e.directory && !/^[.#@]/.test(e.name))
        .sort((a, b) => {
          const byLibrary = isLibrary(b.name) - isLibrary(a.name);
          return byLibrary || a.name.localeCompare(b.name, undefined, { numeric: true });
        });
    } catch (error) {
      failure = errorText(error);
    }
    if (body.nasToken !== token || !body.isConnected) return;
    currentPath = path;
    body.replaceChildren();
    body.appendChild(
      el("p", "mobile-nas-help", t("mobile.nasChoose", "Open a folder of images or an Eagle library.")),
    );

    const list = el("div", "mobile-nas-list");
    const row = (label, className, onClick) => {
      const button = el("button", `mobile-nas-row ${className}`, label);
      button.addEventListener("click", () => onClick(button));
      list.appendChild(button);
    };
    if (path.length) {
      row(`‹  ${path[path.length - 1]}`, "is-parent", (button) => showFolder(body, path.slice(0, -1), button));
    }
    for (const { name } of folders) {
      const next = [...path, name];
      if (isLibrary(name)) {
        row(name.replace(/\.library$/i, ""), "is-library", () => showReading(body, "eagle", next));
      } else {
        row(name, "is-folder", (button) => showFolder(body, next, button));
      }
    }
    if (failure) list.appendChild(el("p", "mobile-nas-status is-error", failure));
    else if (!folders.length && !hasImages) {
      list.appendChild(el("p", "mobile-nas-status", t("mobile.nasEmpty", "No folder here.")));
    }
    body.appendChild(list);
    // Pas à la racine : ce serait parcourir tout le NAS.
    if (path.length && !failure) {
      const use = el("button", "modal-important-btn mobile-nas-use", t("mobile.nasUseFolder", "Use this folder"));
      use.addEventListener("click", () => showReading(body, "folder", path));
      body.appendChild(use);
    }
    appendDisconnect(body);
  }

  function isLibrary(name) {
    return /\.library$/i.test(name) ? 1 : 0;
  }

  function appendDisconnect(body) {
    const button = el("button", "mobile-nas-link", t("mobile.nasChange", "Change NAS or account"));
    button.addEventListener("click", async () => {
      body.nasToken = {}; // une liste encore attendue ne remplacera pas le formulaire
      const connection = await nas().call("getConnection").catch(() => ({}));
      showForm(body, connection);
    });
    body.appendChild(button);
  }

  // --- Lecture de la source ------------------------------------------------

  async function showReading(body, kind, path) {
    const token = {};
    body.nasToken = token;
    body.classList.add("is-browsing");
    const root = path.join("/");
    const source = index.describe(kind, root);
    const isShown = () => body.nasToken === token && body.isConnected;

    const title = el("p", "mobile-nas-name", source.name);
    const text = el("p", "mobile-nas-status", t("mobile.nasLoading", "Loading…"));
    text.setAttribute("aria-live", "polite");
    const bar = el("div", "mobile-nas-progress");
    const fill = el("div", "");
    bar.appendChild(fill);
    const back = backButton(body, path);
    body.replaceChildren(title, text, bar, back);

    await globalObj.getPoseChronoPlatform?.().network.localAccess({ request: true });
    const previous = await index.loadIndex(source.id).catch(() => null);
    if (kind === "eagle" && !previous?.complete) {
      body.insertBefore(
        el("p", "mobile-nas-help", t("mobile.nasFirstRead", "First reading of this library. It continues if this window is closed; keep the app open.")),
        back,
      );
    }
    const job = index.update(kind, root);
    const show = ({ done, total }) => {
      bar.classList.toggle("is-indeterminate", !total);
      if (total) {
        text.textContent = `${number(done)} / ${number(total)}`;
        fill.style.width = `${Math.round((done / total) * 100)}%`;
      } else {
        text.textContent = t("mobile.nasFound", "Images found: {{count}}", { count: number(done) });
      }
    };
    show(job.progress);
    job.listeners.add(show);
    // Une longue lecture s'arrêterait avec l'écran.
    const screen = globalObj.getPoseChronoPlatform?.().screen;
    void screen?.setKeepAwake?.(true);
    let result = null;
    let failure = null;
    try {
      result = await job.promise;
    } catch (error) {
      failure = error;
    } finally {
      job.listeners.delete(show);
      await screen?.setKeepAwake?.(false);
      globalObj.scheduleScreenWakeLockUpdate?.(); // une session a pu commencer
    }
    if (!isShown()) {
      if (result && !index.getSelection(source.id)) {
        globalObj.showPoseChronoToast?.({
          type: "success",
          message: t("mobile.nasReady", "{{name}} is ready.", { name: source.name }),
          actionLabel: t("mobile.nasOpen", "Open"),
          onAction: () => openReadyLibrary(kind, path),
          duration: 10000,
        });
      }
      return;
    }
    if (failure) {
      bar.remove();
      text.classList.add("is-error");
      text.textContent = errorText(failure);
      // L'index d'une lecture précédente reste utilisable sans le NAS.
      if (previous?.complete) showChoice(body, kind, path, previous, errorText(failure));
      return;
    }
    showChoice(body, kind, path, result);
  }

  async function openReadyLibrary(kind, path) {
    const result = await index.loadIndex(index.describe(kind, path.join("/")).id);
    doc.getElementById(MODAL_ID)?.remove();
    const { modal, body } = buildModal();
    modal.classList.remove("hidden");
    showChoice(body, kind, path, result);
  }

  function backButton(body, path) {
    const back = el("button", "mobile-nas-link", `‹ ${t("mobile.nasBack", "Back")}`);
    back.addEventListener("click", () => showFolder(body, path.slice(0, -1)));
    return back;
  }

  // --- Choix des images ----------------------------------------------------

  function showChoice(body, kind, path, data, warning = "", editing = false) {
    body.nasToken = {};
    body.classList.add("is-browsing");
    const root = path.join("/");
    const source = index.describe(kind, root);
    const items = index.selectItems(data);
    const saved = index.getSelection(source.id);
    const chosen = {};
    for (const key of ["folders", "tags", "excludedFolders", "excludedTags"]) {
      chosen[key] = new Set(saved?.[key] || []);
    }
    const selection = () =>
      Object.fromEntries(Object.entries(chosen).map(([key, set]) => [key, [...set]]));

    const use = el("button", "modal-important-btn mobile-nas-use");
    const refresh = () => {
      const count = index.selectItems(data, selection()).length;
      use.textContent = t("mobile.nasUse", "Use {{count}} images", { count: number(count) });
      use.disabled = count === 0;
    };
    use.addEventListener("click", async () => {
      use.disabled = true;
      index.useSource(kind, root, selection());
      doc.getElementById(MODAL_ID)?.remove();
      await globalObj.loadImages?.();
    });

    const parts = [el("p", "mobile-nas-name", source.name)];
    if (warning) parts.push(el("p", "mobile-nas-status is-error", warning));
    if (!items.length) {
      parts.push(el("p", "mobile-nas-status", t("mobile.nasNoImages", "No image found here.")));
      body.replaceChildren(...parts, backButton(body, path));
      return;
    }
    if (index.getFolders(data).length || index.countTags(items).length) {
      parts.push(buildFilters(data, items, chosen, refresh));
    }
    refresh();
    const footer = el("div", "mobile-nas-footer");
    if (editing) {
      const reread = el("button", "mobile-nas-link", t("mobile.nasRefresh", "Look for new images"));
      reread.addEventListener("click", () => showReading(body, kind, path));
      footer.append(use, reread);
    } else {
      footer.append(use, backButton(body, path));
    }
    body.replaceChildren(...parts, footer);
  }

  function buildFilters(data, items, chosen, onChange) {
    const wrapper = el("div", "mobile-nas-filters");
    const tabs = el("div", "mobile-nas-tabs");
    const search = el("input", "modal-input");
    search.type = "search";
    search.placeholder = t("mobile.nasSearch", "Search");
    const list = el("div", "mobile-nas-options");
    const folders = index.getFolders(data);
    const counts = index.countFolders(folders, items);
    const tags = index.countTags(items);
    let active = folders.length ? "folders" : "tags";

    /** Une ligne : ✓ inclut, − exclut ; retoucher le même bouton annule. */
    const option = (label, count, depth, value, included, excluded) => {
      const row = el("div", "mobile-nas-option");
      row.style.paddingLeft = `${4 + Math.min(depth, 5) * 16}px`;
      const choice = (className, symbol, text, set, other) => {
        const button = el("button", `mobile-nas-choice ${className}`, symbol);
        button.setAttribute("aria-label", `${text} : ${label}`);
        button.addEventListener("click", () => {
          if (!set.delete(value)) set.add(value);
          other.delete(value);
          sync();
          onChange();
          renderTabs();
        });
        return button;
      };
      const include = choice("is-include", "✓", t("mobile.nasInclude", "Include"), included, excluded);
      const exclude = choice("is-exclude", "−", t("mobile.nasExclude", "Exclude"), excluded, included);
      const sync = () => {
        include.setAttribute("aria-pressed", String(included.has(value)));
        exclude.setAttribute("aria-pressed", String(excluded.has(value)));
        row.classList.toggle("is-excluded", excluded.has(value));
      };
      sync();
      row.append(el("span", "", label), el("small", "", number(count)), include, exclude);
      list.appendChild(row);
    };

    const renderList = () => {
      const query = search.value.trim().toLocaleLowerCase();
      list.replaceChildren();
      if (active === "folders") {
        const walk = (nodes, depth) => {
          for (const node of nodes) {
            const count = counts.get(node.id) || 0;
            const matches = !query || node.name.toLocaleLowerCase().includes(query);
            if (count && matches) {
              option(node.name, count, query ? 0 : depth, node.id, chosen.folders, chosen.excludedFolders);
            }
            walk(node.children, depth + 1);
          }
        };
        walk(folders, 0);
      } else {
        // Les tags se comptent parfois en milliers : la recherche atteint le reste.
        // Ceux déjà choisis restent en tête pour être retrouvés.
        const isChosen = ([tag]) => chosen.tags.has(tag) || chosen.excludedTags.has(tag);
        const found = tags.filter(([tag]) => !query || tag.toLocaleLowerCase().includes(query));
        [...found.filter(isChosen), ...found.filter((entry) => !isChosen(entry))]
          .slice(0, 200)
          .forEach(([tag, count]) => option(tag, count, 0, tag, chosen.tags, chosen.excludedTags));
      }
    };
    const renderTabs = () => {
      const entries = [
        ["folders", t("mobile.nasFolders", "Folders"), chosen.folders.size + chosen.excludedFolders.size, folders.length],
        ["tags", t("mobile.nasTags", "Tags"), chosen.tags.size + chosen.excludedTags.size, tags.length],
      ].filter((entry) => entry[3]);
      tabs.hidden = entries.length < 2;
      tabs.replaceChildren(
        ...entries.map(([key, label, size]) => {
          const tab = el("button", key === active ? "is-active" : "", size ? `${label} (${size})` : label);
          tab.setAttribute("aria-pressed", String(key === active));
          tab.addEventListener("click", () => {
            active = key;
            search.value = "";
            renderTabs();
            renderList();
          });
          return tab;
        }),
      );
    };
    search.addEventListener("input", renderList);
    renderTabs();
    renderList();
    wrapper.append(
      el("p", "mobile-nas-help", t("mobile.nasFilterHelp", "✓ include, − exclude. Nothing selected: everything is used.")),
      tabs,
      search,
      list,
    );
    return wrapper;
  }

  // --- Modification depuis l'accueil ---------------------------------------

  async function editSource(id) {
    const source = index.getSource(id);
    if (!source) return;
    const data = await index.loadIndex(id).catch(() => null);
    doc.getElementById(MODAL_ID)?.remove();
    listings.clear();
    const { modal, body } = buildModal();
    modal.classList.remove("hidden");
    const path = source.path.split("/");
    if (data) showChoice(body, source.kind, path, data, "", true);
    else showReading(body, source.kind, path);
  }

  /** Ajoute « Modifier » aux sources NAS de l'accueil (liste écrite par plugin.js). */
  function setupSourceEditing() {
    const list = doc.getElementById("desktop-sources-list");
    if (!list) return;
    const decorate = () => {
      list.querySelectorAll('.desktop-source-remove-btn[data-folder-id^="mobile-nas-"]').forEach((remove) => {
        const row = remove.closest(".desktop-source-item");
        if (!row || row.querySelector(".mobile-nas-edit")) return;
        const button = el("button", "mobile-nas-edit");
        button.type = "button";
        button.setAttribute("aria-label", t("mobile.nasEdit", "Choose folders and tags"));
        // Icône « réglages » du thème Material, comme les autres de l'accueil.
        button.innerHTML =
          '<svg viewBox="0 -960 960 960" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M440-120v-240h80v80h320v80H520v80h-80Zm-320-80v-80h240v80H120Zm160-160v-80H120v-80h160v-80h80v240h-80Zm160-80v-80h400v80H440Zm160-160v-240h80v80h160v80H680v80h-80Zm-480-80v-80h400v80H120Z"/></svg>';
        row.insertBefore(button, remove);
        row.classList.add("is-nas");
        row.addEventListener("click", (event) => {
          if (!event.target.closest(".desktop-source-remove-btn")) editSource(remove.dataset.folderId);
        });
      });
    };
    new MutationObserver(decorate).observe(list, { childList: true, subtree: true });
    decorate();
  }

  // --- Sessions ------------------------------------------------------------

  let checkingImage = false;

  let lostToastUntil = 0;

  function showLostConnection(error, retry) {
    if (Date.now() < lostToastUntil) return; // déjà affiché
    const duration = 12000;
    lostToastUntil = Date.now() + duration;
    const noRemote = error?.code === "NO_REMOTE";
    globalObj.showPoseChronoToast?.({
      type: "error",
      message: errorText(error),
      actionLabel: noRemote ? t("mobile.nasAdd", "Add") : t("mobile.nasRetry", "Retry"),
      onAction: () => {
        lostToastUntil = 0;
        if (noRemote) openConnectionForm();
        else retry();
      },
      duration,
    });
  }

  /** Formulaire de connexion, directement sur l'adresse à distance. */
  async function openConnectionForm() {
    doc.getElementById(MODAL_ID)?.remove();
    const { modal, body } = buildModal();
    modal.classList.remove("hidden");
    showForm(body, await nas().call("getConnection").catch(() => ({})));
    body.querySelectorAll("input")[1]?.focus();
  }

  /**
   * Image du NAS qui ne charge pas : si le NAS répond, on passe à la suivante
   * comme d'habitude ; sinon la session se met en pause.
   * @returns {boolean} true si l'erreur est prise en charge ici.
   */
  function handleImageError(media) {
    if (!media?.isNas) return false;
    if (checkingImage) return true;
    checkingImage = true;
    nas()
      .call("ping")
      .then(
        () => doc.getElementById("next-btn")?.click(),
        (error) => {
          const image = doc.getElementById("current-image");
          image?.classList.add("is-unavailable");
          image?.addEventListener("load", () => image.classList.remove("is-unavailable"), { once: true });
          const paused = !doc.getElementById("pause-badge")?.classList.contains("hidden");
          if (!paused) doc.getElementById("play-pause-btn")?.click();
          showLostConnection(error, () => {
            // Même média, autre adresse : la WebView ne réutilise pas l'échec.
            const target = media.ext && ["mp4", "webm", "mov"].includes(media.ext) ? doc.getElementById("current-video") : image;
            if (target) target.src = `${media.filePath}&retry=${Date.now()}`;
          });
        },
      )
      .finally(() => {
        checkingImage = false;
      });
    return true;
  }

  /** Avant une session : évite de démarrer sur un NAS absent. */
  function guardSessionStart() {
    let verified = false;
    doc.addEventListener(
      "click",
      (event) => {
        const button = event.target?.closest?.("#start-btn");
        if (!button || button.disabled || !index.listSources().length) return;
        if (verified) {
          verified = false;
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        button.classList.add("is-checking");
        callNas("ping")
          .then(
            () => {
              verified = true;
              button.click();
            },
            (error) => showLostConnection(error, () => button.click()),
          )
          .finally(() => button.classList.remove("is-checking"));
      },
      true,
    );
  }

  function scheduleRefresh() {
    const run = async () => {
      if (doc.getElementById("settings-screen")?.classList.contains("hidden")) return;
      const changed = await index.refreshStale();
      const onHome = !doc.getElementById("settings-screen")?.classList.contains("hidden");
      if (changed && onHome) await globalObj.loadImages?.();
    };
    setTimeout(run, 8000);
    globalObj.addEventListener("posechrono:mobile-resume", () => setTimeout(run, 3000));
  }

  globalObj.PoseChronoMobileNas = {
    normalizeNasUrl,
    isAvailable: () => !!nas()?.available,
    open: openNasModal,
    handleImageError,
  };

  if (nas()?.available) {
    guardSessionStart();
    scheduleRefresh();
    setupSourceEditing();
  }
})(typeof window !== "undefined" ? window : globalThis);
