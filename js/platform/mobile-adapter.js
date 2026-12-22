/**
 * Adaptateur de plateforme « mobile » (Android via Capacitor).
 *
 * Ce fichier n'est chargé QUE par la version mobile : scripts/sync-mobile-web.js
 * l'injecte dans apps/mobile/www/index.html avec l'attribut
 * data-posechrono-mobile="1". L'index.html racine (Eagle) et la copie desktop
 * ne le référencent pas : il n'a aucun effet sur ces deux variantes.
 *
 * Deux modes :
 *  - natif   : application Android (Capacitor). Les images viennent du
 *              Storage Access Framework via le plugin natif « PoseChronoMedia »
 *              (apps/mobile/native/android) ; l'accès aux dossiers choisis est
 *              conservé entre deux lancements (permissions persistantes).
 *              Bouton retour, passage en arrière-plan et version : plugin
 *              officiel @capacitor/app (« App »).
 *  - aperçu  : navigateur de bureau (npm run mobile:preview), pour tester
 *              l'interface en vue téléphone / tablette. Les images choisies
 *              restent en mémoire le temps de la page (pas d'accès mémorisé).
 *
 * Il expose :
 *  - window.poseChronoMobile : description du runtime (plateforme, format
 *    d'appareil, mode natif ou aperçu) ; lu par js/plugin.js ;
 *  - un adaptateur enregistré via PoseChronoPlatform.useAdapter(), même forme
 *    que celle de js/platform/eagle-adapter.js (media, item, folder, files,
 *    preferences, storage, capabilities...).
 */
(function initPoseChronoMobileAdapter(globalScope) {
  "use strict";

  const globalObj = globalScope || (typeof window !== "undefined" ? window : {});
  const doc = typeof document !== "undefined" ? document : null;

  // ---------------------------------------------------------------------------
  // Activation
  // ---------------------------------------------------------------------------

  function getCapacitor() {
    const cap = globalObj.Capacitor;
    return cap && typeof cap === "object" ? cap : null;
  }

  function isNativeAndroid() {
    const cap = getCapacitor();
    if (!cap) return false;
    try {
      const native =
        typeof cap.isNativePlatform === "function"
          ? !!cap.isNativePlatform()
          : !!cap.isNative;
      const platform =
        typeof cap.getPlatform === "function"
          ? String(cap.getPlatform() || "")
          : String(cap.platform || "");
      return native && platform === "android";
    } catch (_) {
      return false;
    }
  }

  const currentScript = doc ? doc.currentScript : null;
  const markedAsMobileBuild =
    !!currentScript &&
    !!currentScript.dataset &&
    currentScript.dataset.posechronoMobile === "1";

  const NATIVE = isNativeAndroid();
  if (!NATIVE && !markedAsMobileBuild) {
    // Chargé hors de la version mobile : ne rien faire.
    return;
  }

  const registry = globalObj.PoseChronoPlatform;
  if (!registry || typeof registry.useAdapter !== "function") {
    // platform-api.js doit être chargé avant ce fichier.
    // eslint-disable-next-line no-console
    console.error("[mobile-adapter] PoseChronoPlatform registry missing");
    return;
  }

  // ---------------------------------------------------------------------------
  // Format d'appareil : téléphone si le petit côté de l'écran < 600 dp.
  // (Pixels CSS = dp dans la WebView Android.) Pas de détection par user-agent.
  // ---------------------------------------------------------------------------

  const PHONE_MAX_SMALLEST_SIDE_DP = 600;

  function readFormFactorOverride() {
    try {
      const params = new URLSearchParams(globalObj.location?.search || "");
      const value = String(params.get("formFactor") || "").toLowerCase();
      if (value === "phone" || value === "tablet") return value;
    } catch (_) {}
    return "";
  }

  const FORM_FACTOR_OVERRIDE = NATIVE ? "" : readFormFactorOverride();

  function getSmallestSideDp() {
    const candidates = [];
    try {
      const scr = globalObj.screen;
      if (scr && scr.width > 0 && scr.height > 0) {
        candidates.push(Math.min(scr.width, scr.height));
      }
    } catch (_) {}
    if (!candidates.length) {
      const w = Number(globalObj.innerWidth) || 0;
      const h = Number(globalObj.innerHeight) || 0;
      if (w > 0 && h > 0) candidates.push(Math.min(w, h));
    }
    return candidates.length ? candidates[0] : 0;
  }

  function computeFormFactor() {
    if (FORM_FACTOR_OVERRIDE) return FORM_FACTOR_OVERRIDE;
    const smallest = getSmallestSideDp();
    if (!smallest) return "phone";
    return smallest < PHONE_MAX_SMALLEST_SIDE_DP ? "phone" : "tablet";
  }

  function computeOrientation() {
    const w = Number(globalObj.innerWidth) || 0;
    const h = Number(globalObj.innerHeight) || 0;
    return w > h ? "landscape" : "portrait";
  }

  const runtimeInfo = {
    platform: "mobile",
    os: "android",
    native: NATIVE,
    mode: NATIVE ? "native" : "preview",
    formFactor: computeFormFactor(),
    orientation: computeOrientation(),
    version: "",
    // Empreinte des traductions embarquées (voir scripts/sync-mobile-web.js).
    localesId: String(currentScript?.dataset?.localesId || ""),
    // Le dessin sur l'appareil n'est pas proposé à cette étape (ni téléphone
    // ni tablette). Prévu plus tard sur tablette uniquement.
    drawingEnabled: false,
  };

  function applyRuntimeClasses() {
    const targets = [doc && doc.documentElement, doc && doc.body].filter(Boolean);
    for (const el of targets) {
      el.classList.add("pc-mobile");
      el.classList.toggle("pc-mobile-native", runtimeInfo.native);
      el.classList.toggle("pc-mobile-preview", !runtimeInfo.native);
      el.classList.toggle("pc-mobile-phone", runtimeInfo.formFactor === "phone");
      el.classList.toggle("pc-mobile-tablet", runtimeInfo.formFactor === "tablet");
      el.classList.toggle(
        "pc-mobile-landscape",
        runtimeInfo.orientation === "landscape",
      );
      el.classList.toggle(
        "pc-mobile-portrait",
        runtimeInfo.orientation === "portrait",
      );
    }
  }

  function refreshRuntimeShape() {
    const prevFormFactor = runtimeInfo.formFactor;
    const prevOrientation = runtimeInfo.orientation;
    runtimeInfo.formFactor = computeFormFactor();
    runtimeInfo.orientation = computeOrientation();
    applyRuntimeClasses();
    if (
      prevFormFactor !== runtimeInfo.formFactor ||
      prevOrientation !== runtimeInfo.orientation
    ) {
      dispatchMobileEvent("posechrono:mobile-shape-changed", {
        formFactor: runtimeInfo.formFactor,
        orientation: runtimeInfo.orientation,
      });
    }
  }

  function dispatchMobileEvent(name, detail) {
    try {
      globalObj.dispatchEvent(new CustomEvent(name, { detail }));
    } catch (_) {}
  }

  applyRuntimeClasses();
  if (doc && !doc.body) {
    doc.addEventListener("DOMContentLoaded", applyRuntimeClasses, { once: true });
  }
  let shapeTimer = null;
  const scheduleShapeRefresh = () => {
    if (shapeTimer) clearTimeout(shapeTimer);
    shapeTimer = setTimeout(() => {
      shapeTimer = null;
      refreshRuntimeShape();
    }, 120);
  };
  globalObj.addEventListener?.("resize", scheduleShapeRefresh);
  globalObj.addEventListener?.("orientationchange", scheduleShapeRefresh);

  globalObj.poseChronoMobile = runtimeInfo;

  // ---------------------------------------------------------------------------
  // Plugin natif PoseChronoMedia (apps/mobile/native/android)
  // ---------------------------------------------------------------------------

  // Plugin maison (SAF, écran allumé, liens externes) et plugin officiel
  // @capacitor/app. Leurs proxys JS sont injectés par le pont natif de
  // Capacitor dans window.Capacitor.Plugins (pas de bundler côté web).
  const MEDIA_PLUGIN_NAME = "PoseChronoMedia";
  const APP_PLUGIN_NAME = "App";
  const nativePluginProxies = new Map();

  function getNativePlugin(pluginName) {
    if (!NATIVE) return null;
    if (nativePluginProxies.has(pluginName)) return nativePluginProxies.get(pluginName);
    const cap = getCapacitor();
    if (!cap) return null;
    let proxy = null;
    try {
      if (cap.Plugins && cap.Plugins[pluginName]) {
        proxy = cap.Plugins[pluginName];
      } else if (typeof cap.registerPlugin === "function") {
        proxy = cap.registerPlugin(pluginName);
      }
    } catch (_) {}
    if (proxy) nativePluginProxies.set(pluginName, proxy);
    return proxy;
  }

  async function callPlugin(pluginName, method, options = {}) {
    const plugin = getNativePlugin(pluginName);
    if (plugin && typeof plugin[method] === "function") {
      return plugin[method](options);
    }
    const cap = getCapacitor();
    if (cap && typeof cap.nativePromise === "function") {
      return cap.nativePromise(pluginName, method, options);
    }
    throw new Error(`[mobile-adapter] native method unavailable: ${pluginName}.${method}`);
  }

  function callNative(method, options = {}) {
    return callPlugin(MEDIA_PLUGIN_NAME, method, options);
  }

  function callApp(method, options = {}) {
    return callPlugin(APP_PLUGIN_NAME, method, options);
  }

  function addAppListener(eventName, handler) {
    const plugin = getNativePlugin(APP_PLUGIN_NAME);
    if (plugin && typeof plugin.addListener === "function") {
      try {
        return plugin.addListener(eventName, handler);
      } catch (_) {}
    }
    // eslint-disable-next-line no-console
    console.warn(`[mobile-adapter] cannot listen to App.${eventName}`);
    return null;
  }

  // content://... -> http://localhost/_capacitor_content_/... (servi par la
  // WebView Capacitor). L'URL doit rester absolue : js/plugin.js convertit un
  // chemin relatif en file:///, illisible dans la WebView.
  function convertFileSrc(uri) {
    const cap = getCapacitor();
    let converted = "";
    if (cap && typeof cap.convertFileSrc === "function") {
      try {
        converted = String(cap.convertFileSrc(uri) || "");
      } catch (_) {}
    }
    if (!converted) return uri;
    if (/^[a-z][a-z0-9+.-]*:/i.test(converted)) return converted;
    try {
      return new URL(converted, globalObj.location.href).href;
    } catch (_) {
      return converted;
    }
  }

  // ---------------------------------------------------------------------------
  // Petits utilitaires
  // ---------------------------------------------------------------------------

  // Extensions reconnues côté mobile : sous-ensemble lisible par la WebView.
  const MEDIA_EXTENSIONS = new Set([
    "jpg",
    "jpeg",
    "png",
    "webp",
    "gif",
    "bmp",
    "avif",
    "mp4",
    "webm",
    "mov",
    "m4v",
  ]);

  // Photos « haute efficacité » : la WebView ne les affiche pas, le plugin
  // natif les convertit en JPEG à la demande (voir nativeImageUrl). Dans
  // l'aperçu navigateur, elles restent ignorées.
  const CONVERTED_EXTENSIONS = new Set(["heic", "heif"]);
  if (NATIVE) CONVERTED_EXTENSIONS.forEach((ext) => MEDIA_EXTENSIONS.add(ext));
  const THUMBNAIL_SIZE = 512;

  /** Image servie par PoseChronoMediaPlugin.java : réduite et / ou en JPEG. */
  function nativeImageUrl(uri, size) {
    const url = new URL("/_posechrono_image_", globalObj.location.href);
    url.searchParams.set("uri", uri);
    if (size) url.searchParams.set("size", String(size));
    return url.href;
  }

  const MIME_TO_EXT = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/bmp": "bmp",
    "image/avif": "avif",
    "image/heic": "heic",
    "image/heif": "heif",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "video/x-m4v": "m4v",
  };

  const INDIVIDUAL_FILES_VIRTUAL_FOLDER_ID = "desktop-files:individual";

  function hashString(input) {
    // FNV-1a 32 bits ×2 (graines différentes) : identifiant stable et court.
    const str = String(input || "");
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193 ^ 0x9e3779b9;
    for (let i = 0; i < str.length; i += 1) {
      const c = str.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= c;
      h2 = Math.imul(h2, 0x01000193 + 0x2) >>> 0;
    }
    return h1.toString(36) + h2.toString(36);
  }

  function splitFileName(fileName, mime) {
    const name = String(fileName || "").trim();
    const dot = name.lastIndexOf(".");
    let base = name;
    let ext = "";
    if (dot > 0 && dot < name.length - 1) {
      base = name.slice(0, dot);
      ext = name.slice(dot + 1).toLowerCase();
    }
    if (!ext || !MEDIA_EXTENSIONS.has(ext)) {
      const fromMime = MIME_TO_EXT[String(mime || "").toLowerCase()];
      if (fromMime) ext = fromMime;
    }
    if (ext === "jpeg") ext = "jpg";
    return { base: base || name || "image", ext };
  }

  function isSupportedMedia(fileName, mime) {
    const { ext } = splitFileName(fileName, mime);
    return !!ext && MEDIA_EXTENSIONS.has(ext);
  }

  function readJson(key, fallback) {
    try {
      const raw = globalObj.localStorage?.getItem(key);
      if (raw === null || raw === undefined) return fallback;
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      if (value === undefined) {
        globalObj.localStorage?.removeItem(key);
      } else {
        globalObj.localStorage?.setItem(key, JSON.stringify(value));
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function notifyToast(type, message) {
    if (!message) return;
    try {
      if (typeof globalObj.showPoseChronoToast === "function") {
        globalObj.showPoseChronoToast({ type: type || "info", message, duration: 3500 });
        return;
      }
    } catch (_) {}
    // eslint-disable-next-line no-console
    console.info("[mobile]", message);
  }

  function t(key, fallback) {
    try {
      const i18n = globalObj.i18next;
      if (i18n && typeof i18n.t === "function") {
        const value = i18n.t(key, { defaultValue: fallback });
        if (value && value !== key) return value;
      }
    } catch (_) {}
    return fallback;
  }

  // ---------------------------------------------------------------------------
  // Préférences : localStorage de la WebView (persistant jusqu'à la
  // désinstallation ou « Effacer les données » de l'application).
  // ---------------------------------------------------------------------------

  const PREF_PREFIX = "posechrono-mobile-pref:";

  const preferencesApi = {
    set: async (key, value) => {
      if (typeof key !== "string" || !key) return false;
      return writeJson(PREF_PREFIX + key, value);
    },
    get: async (key) => {
      if (typeof key !== "string" || !key) return undefined;
      return readJson(PREF_PREFIX + key, undefined);
    },
  };

  // ---------------------------------------------------------------------------
  // Sources d'images
  // ---------------------------------------------------------------------------

  const SOURCES_STORAGE_KEY = "posechrono-mobile-media-sources-v1";

  /**
   * Natif : { folders: [{ uri, name, displayPath }], files: [{ uri, name, mime }] }
   * Aperçu : même forme, avec en plus des objets File en mémoire.
   */
  let sources = { folders: [], files: [] };
  // Aperçu navigateur uniquement : contenu des dossiers/fichiers choisis.
  const previewFolderEntries = new Map(); // folderUri -> [{ name, mime, url, relativePath }]
  const previewFileEntries = new Map(); // fileUri -> { name, mime, url }

  function normalizeSources(raw) {
    const out = { folders: [], files: [] };
    if (!raw || typeof raw !== "object") return out;
    const seenFolders = new Set();
    for (const f of Array.isArray(raw.folders) ? raw.folders : []) {
      const uri = String(f?.uri || "").trim();
      if (!uri || seenFolders.has(uri)) continue;
      seenFolders.add(uri);
      out.folders.push({
        uri,
        name: String(f?.name || "").trim() || uri,
        displayPath: String(f?.displayPath || f?.name || "").trim(),
      });
    }
    const seenFiles = new Set();
    for (const f of Array.isArray(raw.files) ? raw.files : []) {
      const uri = String(f?.uri || "").trim();
      if (!uri || seenFiles.has(uri)) continue;
      seenFiles.add(uri);
      out.files.push({
        uri,
        name: String(f?.name || "").trim() || "image",
        mime: String(f?.mime || "").trim(),
      });
    }
    return out;
  }

  function loadSources() {
    if (!NATIVE) return; // l'aperçu ne mémorise rien entre deux chargements
    sources = normalizeSources(readJson(SOURCES_STORAGE_KEY, null));
  }

  function saveSources() {
    if (!NATIVE) return;
    writeJson(SOURCES_STORAGE_KEY, sources);
  }

  function toFolderId(uri) {
    return `mobile-folder:${hashString(uri)}`;
  }

  function toItemId(uri) {
    return `mobile-item:${hashString(uri)}`;
  }

  function folderRecord(folder) {
    return {
      id: toFolderId(folder.uri),
      name: folder.name,
      // Affiché comme chemin parent dans le widget des sources.
      path: folder.displayPath || folder.name,
      uri: folder.uri,
    };
  }

  function buildItem({ uri, url, name, mime, folderId, size, lastModified }) {
    const { base, ext } = splitFileName(name, mime);
    const converted = NATIVE && CONVERTED_EXTENSIONS.has(ext);
    const src = url || (converted ? nativeImageUrl(uri) : convertFileSrc(uri));
    // Vignette légère : le bilan et l'historique n'ont pas à charger les
    // photos en taille réelle.
    const thumbnail = NATIVE ? nativeImageUrl(uri, THUMBNAIL_SIZE) : "";
    return {
      id: toItemId(uri),
      name: base,
      fileName: name,
      filePath: src,
      path: src,
      file: src,
      ext: converted ? "jpg" : ext,
      folderId,
      tags: [],
      thumbnailURL: thumbnail,
      thumbnail,
      mobileUri: uri,
      size: Number(size) || 0,
      mtime: Number(lastModified) || 0,
    };
  }

  let scanCache = { key: "", items: [], byId: new Map() };

  function invalidateScanCache() {
    scanCache = { key: "", items: [], byId: new Map() };
  }

  function sourcesKey(folderFilter) {
    const folders = sources.folders
      .filter((f) => !folderFilter || folderFilter.has(toFolderId(f.uri)))
      .map((f) => f.uri);
    const nasRevision = globalObj.PoseChronoNasIndex?.getRevision() || 0;
    return [...folders, "|", ...sources.files.map((f) => f.uri), `nas${nasRevision}`].join("\n");
  }

  async function listFolderEntries(folder) {
    if (!NATIVE) {
      return previewFolderEntries.get(folder.uri) || [];
    }
    const result = await callNative("listFolder", {
      uri: folder.uri,
      recursive: true,
    });
    return Array.isArray(result?.files) ? result.files : [];
  }

  let unreadableWarned = false;

  async function scanItems(folderIds) {
    const folderFilter =
      Array.isArray(folderIds) && folderIds.length > 0 ? new Set(folderIds) : null;
    const key = sourcesKey(folderFilter);
    if (scanCache.key === key && scanCache.items.length > 0) {
      return scanCache.items;
    }

    const items = [];
    const unreadable = [];
    for (const folder of sources.folders) {
      const folderId = toFolderId(folder.uri);
      if (folderFilter && !folderFilter.has(folderId)) continue;
      let entries = [];
      try {
        entries = await listFolderEntries(folder);
      } catch (error) {
        unreadable.push(folder.name);
        // eslint-disable-next-line no-console
        console.warn("[mobile-adapter] folder unreadable:", folder.name, error);
        continue;
      }
      for (const entry of entries) {
        if (!isSupportedMedia(entry?.name, entry?.mime)) continue;
        items.push(
          buildItem({
            uri: entry.uri,
            url: entry.url,
            name: entry.name,
            mime: entry.mime,
            folderId,
            size: entry.size,
            lastModified: entry.lastModified,
          }),
        );
      }
    }

    // Photos choisies une à une.
    for (const file of sources.files) {
      if (!isSupportedMedia(file.name, file.mime)) continue;
      const preview = NATIVE ? null : previewFileEntries.get(file.uri);
      if (!NATIVE && !preview) continue;
      items.push(
        buildItem({
          uri: file.uri,
          url: preview ? preview.url : "",
          name: file.name,
          mime: file.mime,
          folderId: INDIVIDUAL_FILES_VIRTUAL_FOLDER_ID,
        }),
      );
    }

    // Images d'un NAS (js/platform/mobile-nas-index.js), déjà triées.
    const nasItems = (await globalObj.PoseChronoNasIndex?.getMediaItems(folderIds)) || [];

    if (unreadable.length && !unreadableWarned) {
      unreadableWarned = true;
      notifyToast(
        "warning",
        `${t("mobile.folderUnreadable", "Folder no longer accessible")}: ${unreadable.join(", ")}`,
      );
    }

    items.sort((a, b) => {
      const folderCmp = String(a.folderId).localeCompare(String(b.folderId));
      if (folderCmp !== 0) return folderCmp;
      return String(a.fileName).localeCompare(String(b.fileName), undefined, {
        numeric: true,
        sensitivity: "base",
      });
    });

    const byId = new Map();
    for (const item of items) byId.set(item.id, item);
    for (const item of nasItems) byId.set(item.id, item);
    const unique = [...byId.values()];
    scanCache = { key, items: unique, byId };
    return unique;
  }

  async function getItemById(id) {
    if (!id) return null;
    if (!scanCache.byId.size) await scanItems(null);
    return scanCache.byId.get(id) || null;
  }

  // ---- Choix de dossiers / fichiers : natif (SAF) ----

  async function nativePickFolder() {
    const result = await callNative("pickFolder", {});
    if (!result || result.canceled || !result.uri) return null;
    return {
      uri: String(result.uri),
      name: String(result.name || "").trim() || t("mobile.folder", "Folder"),
      displayPath: String(result.displayPath || result.name || "").trim(),
    };
  }

  async function nativePickFiles() {
    const result = await callNative("pickFiles", {
      mimeTypes: ["image/*", "video/*"],
      multiple: true,
    });
    if (!result || result.canceled) return [];
    return (Array.isArray(result.files) ? result.files : [])
      .filter((f) => f && f.uri)
      .map((f) => ({
        uri: String(f.uri),
        name: String(f.name || "image"),
        mime: String(f.mime || ""),
      }));
  }

  // ---- Choix de dossiers / fichiers : aperçu navigateur ----

  function previewPick({ directory }) {
    return new Promise((resolve) => {
      if (!doc || !doc.body) {
        resolve([]);
        return;
      }
      const input = doc.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = "image/*,video/*";
      if (directory) {
        input.setAttribute("webkitdirectory", "");
        input.setAttribute("directory", "");
      }
      input.style.position = "fixed";
      input.style.left = "-10000px";
      input.style.opacity = "0";
      let settled = false;
      const finish = (files) => {
        if (settled) return;
        settled = true;
        try {
          input.remove();
        } catch (_) {}
        resolve(files);
      };
      input.addEventListener("change", () => {
        finish(Array.from(input.files || []));
      });
      input.addEventListener("cancel", () => finish([]));
      doc.body.appendChild(input);
      input.click();
    });
  }

  let previewCounter = 0;

  async function previewPickFolder() {
    const files = await previewPick({ directory: true });
    if (!files.length) return null;
    const first = files[0];
    const rel = String(first.webkitRelativePath || "");
    const folderName = rel.includes("/") ? rel.split("/")[0] : t("mobile.folder", "Folder");
    previewCounter += 1;
    const uri = `preview-folder://${previewCounter}/${encodeURIComponent(folderName)}`;
    const entries = files
      .filter((f) => isSupportedMedia(f.name, f.type))
      .map((f) => ({
        uri: `${uri}/${encodeURIComponent(f.webkitRelativePath || f.name)}`,
        url: URL.createObjectURL(f),
        name: f.name,
        mime: f.type,
        size: f.size,
        lastModified: f.lastModified,
      }));
    previewFolderEntries.set(uri, entries);
    return { uri, name: folderName, displayPath: folderName };
  }

  async function previewPickFiles() {
    const files = await previewPick({ directory: false });
    return files
      .filter((f) => isSupportedMedia(f.name, f.type))
      .map((f) => {
        previewCounter += 1;
        const uri = `preview-file://${previewCounter}/${encodeURIComponent(f.name)}`;
        previewFileEntries.set(uri, {
          name: f.name,
          mime: f.type,
          url: URL.createObjectURL(f),
        });
        return { uri, name: f.name, mime: f.type };
      });
  }

  async function releaseNativeAccess(uri) {
    if (!NATIVE || !uri) return;
    try {
      await callNative("releaseAccess", { uri });
    } catch (_) {}
  }

  function revokePreviewFolder(uri) {
    const entries = previewFolderEntries.get(uri) || [];
    for (const entry of entries) {
      try {
        URL.revokeObjectURL(entry.url);
      } catch (_) {}
    }
    previewFolderEntries.delete(uri);
  }

  function revokePreviewFile(uri) {
    const entry = previewFileEntries.get(uri);
    if (entry) {
      try {
        URL.revokeObjectURL(entry.url);
      } catch (_) {}
    }
    previewFileEntries.delete(uri);
  }

  async function reportPickError(error) {
    // eslint-disable-next-line no-console
    console.error("[mobile-adapter] picker failed:", error);
    notifyToast("error", t("mobile.pickerError", "Unable to open the file picker."));
  }

  const nasSources = () => globalObj.PoseChronoNasIndex?.listSources() || [];
  const allFolders = () => [...sources.folders.map(folderRecord), ...nasSources()];
  const hasSources = () =>
    sources.folders.length + sources.files.length + nasSources().length > 0;

  const folderApi = {
    getSelected: async () => allFolders(),
    getAll: async () => allFolders(),
    getById: async (id) => allFolders().find((f) => f.id === id) || null,
    create: async () => null,
    browseAndAdd: async () => {
      let picked = null;
      try {
        picked = NATIVE ? await nativePickFolder() : await previewPickFolder();
      } catch (error) {
        await reportPickError(error);
        return null;
      }
      if (!picked) return null;
      if (!sources.folders.some((f) => f.uri === picked.uri)) {
        sources.folders.push(picked);
        saveSources();
      }
      invalidateScanCache();
      unreadableWarned = false;
      return allFolders();
    },
    removeFolder: async (id) => {
      if (nasSources().some((s) => s.id === id)) {
        await globalObj.PoseChronoNasIndex.removeSource(id);
        invalidateScanCache();
        return allFolders();
      }
      const removed = sources.folders.filter((f) => toFolderId(f.uri) === id);
      sources.folders = sources.folders.filter((f) => toFolderId(f.uri) !== id);
      saveSources();
      for (const folder of removed) {
        if (NATIVE) await releaseNativeAccess(folder.uri);
        else revokePreviewFolder(folder.uri);
      }
      invalidateScanCache();
      return allFolders();
    },
  };

  const filesApi = {
    browseAndAdd: async () => {
      let picked = [];
      try {
        picked = NATIVE ? await nativePickFiles() : await previewPickFiles();
      } catch (error) {
        await reportPickError(error);
        return null;
      }
      if (!picked.length) return null;
      const known = new Set(sources.files.map((f) => f.uri));
      for (const file of picked) {
        if (known.has(file.uri)) continue;
        known.add(file.uri);
        sources.files.push(file);
      }
      saveSources();
      invalidateScanCache();
      return sources.files.map((f) => f.name);
    },
    removeAll: async () => {
      const removed = sources.files;
      sources.files = [];
      saveSources();
      for (const file of removed) {
        if (NATIVE) await releaseNativeAccess(file.uri);
        else revokePreviewFile(file.uri);
      }
      invalidateScanCache();
      return [];
    },
    getSelected: async () => sources.files.map((f) => f.name),
  };

  const itemApi = {
    getSelected: async () => {
      if (!hasSources()) return [];
      return scanItems(null);
    },
    get: async (query) => {
      if (!hasSources()) return [];
      const folderIds =
        query && Array.isArray(query.folders) ? query.folders : null;
      return scanItems(folderIds);
    },
    getById: async (id) => getItemById(id),
    // Bibliothèque de références en lecture seule : pas d'ouverture externe,
    // pas de suppression des photos de l'utilisateur.
    open: async () => false,
    moveToTrash: async () => false,
    showInFolder: async () => false,
    addFromURL: async () => null,
    addFromBase64: async () => null,
  };

  // ---------------------------------------------------------------------------
  // Écran allumé (complément au Screen Wake Lock de la WebView)
  // ---------------------------------------------------------------------------

  let keepAwakeState = false;

  const screenApi = {
    setKeepAwake: async (enabled) => {
      const wanted = !!enabled;
      if (wanted === keepAwakeState) return true;
      if (!NATIVE) {
        keepAwakeState = wanted;
        return false; // l'aperçu s'appuie uniquement sur navigator.wakeLock
      }
      try {
        await callNative("setKeepAwake", { enabled: wanted });
        keepAwakeState = wanted;
        return true;
      } catch (error) {
        // eslint-disable-next-line no-console
        console.warn("[mobile-adapter] setKeepAwake failed:", error);
        return false;
      }
    },
    isKeepAwake: () => keepAwakeState,
    // Plein écran pendant la session : barre d'état et barre de navigation
    // masquées (plugin SystemBars inclus dans Capacitor). Un glissement depuis
    // le bord de l'écran les fait réapparaître.
    setImmersive: async (enabled) => {
      if (!NATIVE) return false;
      try {
        await callPlugin("SystemBars", enabled ? "hide" : "show", {});
        return true;
      } catch (error) {
        // eslint-disable-next-line no-console
        console.warn("[mobile-adapter] setImmersive failed:", error);
        return false;
      }
    },
  };

  // ---------------------------------------------------------------------------
  // Cycle de vie (même principe que le preload desktop)
  // ---------------------------------------------------------------------------

  const createHandlers = [];
  const runHandlers = [];
  const hideHandlers = [];
  let createCompleted = false;
  let runCompleted = false;

  async function runHandlersSequentially(handlers) {
    for (const handler of handlers) {
      try {
        await handler();
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error("[mobile-adapter] lifecycle handler error:", error);
      }
    }
  }

  async function flushLifecycle() {
    if (!createCompleted) {
      createCompleted = true;
      await runHandlersSequentially(createHandlers.splice(0));
    }
    if (!runCompleted) {
      runCompleted = true;
      await runHandlersSequentially(runHandlers.splice(0));
    }
  }

  function registerLifecycle(list, isDone, handler) {
    if (typeof handler !== "function") return;
    if (isDone()) {
      queueMicrotask(() => {
        Promise.resolve()
          .then(() => handler())
          // eslint-disable-next-line no-console
          .catch((error) => console.error("[mobile-adapter] late handler:", error));
      });
      return;
    }
    list.push(handler);
  }

  if (doc && doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", () => void flushLifecycle(), {
      once: true,
    });
  } else {
    setTimeout(() => void flushLifecycle(), 0);
  }

  globalObj.addEventListener?.("pagehide", () => {
    for (const handler of hideHandlers) {
      try {
        handler();
      } catch (_) {}
    }
  });

  // ---------------------------------------------------------------------------
  // Bouton retour Android : relayé à js/plugin.js sous forme d'événement DOM.
  // Si personne ne le traite (écran d'accueil), l'application passe en
  // arrière-plan au lieu de se fermer.
  // ---------------------------------------------------------------------------

  async function minimizeApp() {
    if (!NATIVE) return false;
    try {
      await callApp("minimizeApp", {});
      return true;
    } catch (_) {
      return false;
    }
  }

  function handleBackButton() {
    let handled = false;
    try {
      const event = new CustomEvent("posechrono:mobile-back", {
        cancelable: true,
        detail: {},
      });
      // preventDefault() par un écouteur = retour traité par l'interface.
      handled = !globalObj.dispatchEvent(event);
    } catch (_) {}
    if (!handled) void minimizeApp();
    return handled;
  }

  if (NATIVE) {
    addAppListener("backButton", () => {
      handleBackButton();
    });
    addAppListener("resume", () => {
      // De nouvelles photos ont pu être ajoutées pendant que l'app dormait.
      invalidateScanCache();
      dispatchMobileEvent("posechrono:mobile-resume", {});
    });
  }

  // ---------------------------------------------------------------------------
  // Adaptateur
  // ---------------------------------------------------------------------------

  loadSources();

  const noopAsync = async () => {};

  const adapter = {
    name: "mobile",
    runtime: {
      onCreate(handler) {
        registerLifecycle(createHandlers, () => createCompleted, handler);
      },
      onRun(handler) {
        registerLifecycle(runHandlers, () => runCompleted, handler);
      },
      onHide(handler) {
        if (typeof handler === "function") hideHandlers.push(handler);
      },
      onLibraryChanged: () => {},
    },
    window: {
      hide: noopAsync,
      minimize: async () => {
        await minimizeApp();
      },
      maximize: noopAsync,
      unmaximize: noopAsync,
      isMaximized: async () => true,
      isAlwaysOnTop: async () => false,
      setAlwaysOnTop: noopAsync,
    },
    notification: {
      show: (payload) => {
        const message =
          typeof payload === "string"
            ? payload
            : String(payload?.body || payload?.description || payload?.title || "");
        notifyToast("info", message);
      },
    },
    preferences: preferencesApi,
    storage: preferencesApi,
    dialogs: {
      showMessageBox: async (options = {}) => {
        const message = [options.message, options.detail].filter(Boolean).join("\n\n");
        const buttons = Array.isArray(options.buttons) ? options.buttons : [];
        if (buttons.length >= 2 && typeof globalObj.confirm === "function") {
          const cancelId = Number.isInteger(options.cancelId)
            ? options.cancelId
            : buttons.length - 1;
          const okId = Number.isInteger(options.defaultId)
            ? options.defaultId
            : cancelId === 0
              ? 1
              : 0;
          return {
            response: globalObj.confirm(message) ? okId : cancelId,
            checkboxChecked: false,
          };
        }
        if (message && typeof globalObj.alert === "function") globalObj.alert(message);
        return { response: 0, checkboxChecked: false };
      },
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    },
    item: itemApi,
    media: {
      getSelected: itemApi.getSelected,
      getById: itemApi.getById,
      query: itemApi.get,
      open: itemApi.open,
      revealItem: async () => false,
      revealPath: async () => false,
    },
    folder: folderApi,
    files: filesApi,
    system: {
      openExternal: async (url) => {
        const target = String(url || "");
        if (!/^https?:\/\//i.test(target)) return false;
        if (NATIVE) {
          try {
            await callNative("openExternal", { url: target });
            return true;
          } catch (_) {
            return false;
          }
        }
        try {
          globalObj.open(target, "_blank", "noopener");
          return true;
        } catch (_) {
          return false;
        }
      },
      showItemInFolder: async () => false,
      getPath: async () => null,
    },
    screen: screenApi,
    // Android 17 bloque le réseau local tant que l'utilisateur ne l'a pas
    // autorisé. Sans cette demande, un NAS ou un PC paraît injoignable.
    network: {
      localAccess: async ({ request = false } = {}) => {
        if (!NATIVE) return true;
        try {
          return !!(await callNative("localNetworkAccess", { request })).granted;
        } catch (_) {
          return true; // laisse la connexion échouer avec sa propre erreur
        }
      },
    },
    // Lecture d'un NAS par WebDAV (PoseChronoNasPlugin.java) : native uniquement.
    nas: {
      available: NATIVE,
      call: (method, options) => callPlugin("PoseChronoNas", method, options),
    },
    library: {
      get path() {
        return "";
      },
      get name() {
        return "";
      },
    },
    capabilities: {
      eagleApi: false,
      windowControls: false,
      notifications: true,
      preferences: true,
      dialogs: true,
      items: true,
      media: true,
      storage: true,
      system: true,
      folders: true,
      tags: false,
      clipboard: false,
      shell: false,
      revealEagle: false,
      pinWindow: false,
      itemAdd: false,
      folderCreate: false,
      libraryInfo: false,
      keepAwake: NATIVE,
      mediaPicker: true,
      persistentMediaAccess: NATIVE,
    },
  };

  registry.useAdapter(adapter);

  // Version de l'application native (affichée dans les réglages).
  if (NATIVE) {
    callApp("getInfo", {})
      .then((info) => {
        if (info && info.version) runtimeInfo.version = String(info.version);
      })
      .catch(() => {});
  }
})(typeof window !== "undefined" ? window : globalThis);
