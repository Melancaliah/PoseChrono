/**
 * NAS (application Android) : connexion à un NAS par WebDAV et choix d'une
 * bibliothèque Eagle, en lecture seule.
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
    CERTIFICATE: ["mobile.nasErrorCertificate", "The NAS certificate is not recognized. On a home network or VPN, use the http address."],
  };

  function t(key, fallback) {
    const value = globalObj.i18next?.t?.(key, { defaultValue: fallback });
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
      t("mobile.nasAddressHint", "Name or IP address. WebDAV port 5005 is used unless you add another one."),
    );
    address.inputMode = "url";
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
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const url = normalizeNasUrl(address.value);
      if (!url || !username.value.trim()) {
        status.textContent = errorText({ code: "INVALID" });
        return;
      }
      submit.disabled = true;
      status.textContent = "";
      submit.textContent = t("mobile.nasConnecting", "Connecting…");
      try {
        await callNas("connect", {
          url,
          username: username.value.trim(),
          password: password.value,
        });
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

  async function showFolder(body, path) {
    const token = {};
    body.nasToken = token;
    const status = el("p", "mobile-nas-status", t("mobile.nasLoading", "Loading…"));
    body.replaceChildren(status);

    let folders = [];
    let failure = "";
    try {
      const { entries } = await callNas("list", { path: path.join("/") });
      folders = entries
        .filter((e) => e.directory && !e.name.startsWith("."))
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
      el("p", "mobile-nas-help", t("mobile.nasChoose", "Open the folder that contains your Eagle libraries, then choose one.")),
    );

    const list = el("div", "mobile-nas-list");
    const row = (label, className, onClick) => {
      const button = el("button", `mobile-nas-row ${className}`, label);
      button.addEventListener("click", onClick);
      list.appendChild(button);
    };
    if (path.length) {
      row(`‹  ${path[path.length - 1]}`, "is-parent", () => showFolder(body, path.slice(0, -1)));
    }
    for (const { name } of folders) {
      const next = [...path, name];
      if (isLibrary(name)) {
        row(name.replace(/\.library$/i, ""), "is-library", () => showLibrary(body, next));
      } else {
        row(name, "is-folder", () => showFolder(body, next));
      }
    }
    if (failure) list.appendChild(el("p", "mobile-nas-status is-error", failure));
    else if (!folders.length) {
      list.appendChild(el("p", "mobile-nas-status", t("mobile.nasEmpty", "No folder here.")));
    }
    body.appendChild(list);
    appendDisconnect(body);
  }

  function isLibrary(name) {
    return /\.library$/i.test(name) ? 1 : 0;
  }

  function appendDisconnect(body) {
    const button = el("button", "mobile-nas-link", t("mobile.nasChange", "Change NAS or account"));
    button.addEventListener("click", async () => {
      const connection = await nas().call("getConnection").catch(() => ({}));
      showForm(body, connection);
    });
    body.appendChild(button);
  }

  // --- Essai de lecture d'une bibliothèque ---------------------------------
  // Étape provisoire : mesure sur le téléphone avant de construire l'index.
  // Textes en français seulement, à remplacer par l'écran définitif.

  async function showLibrary(body, path) {
    const root = path.join("/");
    const log = el("div", "mobile-nas-report");
    const line = (text) => log.appendChild(el("p", "", text));
    body.replaceChildren(
      el("p", "mobile-nas-help", path[path.length - 1].replace(/\.library$/i, "")),
      log,
    );
    const back = el("button", "mobile-nas-link", "‹ Autres bibliothèques");
    back.addEventListener("click", () => showFolder(body, path.slice(0, -1)));
    body.appendChild(back);

    const timed = async (work) => {
      const start = performance.now();
      const value = await work();
      return [value, performance.now() - start];
    };
    try {
      line("Lecture de la bibliothèque…");
      const [files, headMs] = await timed(() =>
        nas().call("readTexts", { paths: [`${root}/metadata.json`, `${root}/mtime.json`] }),
      );
      if (!files.texts[0]) throw { code: "NOT_FOUND" };
      const metadata = JSON.parse(files.texts[0]);
      line(`Eagle ${metadata.applicationVersion || "?"} — ${Math.round(headMs)} ms`);

      let ids = files.texts[1]
        ? Object.keys(JSON.parse(files.texts[1])).filter((key) => key !== "all")
        : [];
      if (!ids.length) {
        const listing = await nas().call("list", { path: `${root}/images` });
        ids = listing.entries
          .filter((e) => e.directory && e.name.endsWith(".info"))
          .map((e) => e.name.slice(0, -5));
      }
      line(`${ids.length.toLocaleString("fr-FR")} éléments`);
      if (!ids.length) return;

      const step = Math.max(1, Math.floor(ids.length / 1000));
      const sample = ids.filter((_, i) => i % step === 0).slice(0, 1000);
      let read = 0;
      let totalMs = 0;
      const progress = line("Mesure en cours…");
      for (let i = 0; i < sample.length; i += 100) {
        if (!body.isConnected) return;
        const paths = sample.slice(i, i + 100).map((id) => `${root}/images/${id}.info/metadata.json`);
        const [result, ms] = await timed(() => nas().call("readTexts", { paths }));
        totalMs += ms;
        read += result.texts.filter(Boolean).length;
        progress.textContent = `Mesure : ${read} / ${sample.length} fiches`;
      }
      const perItem = totalMs / sample.length;
      const seconds = Math.round((perItem * ids.length) / 1000);
      line(`${perItem.toFixed(1)} ms par fiche`);
      line(`Première lecture complète estimée : ${Math.floor(seconds / 60)} min ${seconds % 60} s`);
      if (read < sample.length) line(`${sample.length - read} fiches illisibles`);
    } catch (error) {
      log.appendChild(el("p", "mobile-nas-status is-error", errorText(error)));
    }
  }

  globalObj.PoseChronoMobileNas = {
    normalizeNasUrl,
    isAvailable: () => !!nas()?.available,
    open: openNasModal,
  };
})(typeof window !== "undefined" ? window : globalThis);
