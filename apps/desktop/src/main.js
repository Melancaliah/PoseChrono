const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  net,
  Notification,
  shell,
} = require("electron");

const crypto = require("crypto");

const {
  isPathAllowed,
  isValidStorageKey,
  sanitizeDialogOptions,
  isAllowedUpdateUrl,
  isAllowedUpdateDownloadUrl,
  parseSha256Digest,
  isOpenableMediaPath,
  isSavableBufferPath,
  filterAllowedPaths,
  ALLOWED_MESSAGEBOX_KEYS,
  ALLOWED_OPEN_DIALOG_KEYS,
  ALLOWED_SAVE_DIALOG_KEYS,
} = require("./ipc-validators");

const APP_ROOT = path.resolve(__dirname, "..", "..", "..");
const ROOT_WEB_ENTRY = path.join(APP_ROOT, "index.html");
const BUNDLED_WEB_ENTRY = path.join(__dirname, "..", "web", "index.html");
const SCAFFOLD_WEB_ENTRY = path.join(__dirname, "renderer", "index.html");
const ROOT_ICON_ICO = path.join(APP_ROOT, "logo.ico");
const ROOT_ICON_PNG = path.join(APP_ROOT, "logo.png");
const BUNDLED_ICON_PNG = path.join(__dirname, "..", "web", "logo.png");
const PREFS_FILE_NAME = "posechrono-desktop-prefs.json";
const STORAGE_LEGACY_FILE_NAME = "posechrono-desktop-storage.json";
const STORAGE_DIR_NAME = "storage";
const DEV_MIGRATION_SENTINEL_FILE = ".posechrono-dev-migration-v1";
const DESKTOP_MEDIA_FOLDER_KEY = "desktop.mediaFolders";
const DESKTOP_MEDIA_FILES_KEY = "desktop.mediaFiles";
const INDIVIDUAL_FILES_VIRTUAL_FOLDER_ID = "desktop-files:individual";
const UPDATE_CHECK_URL =
  "https://api.github.com/repos/Melancaliah/PoseChrono/releases/latest";
const DESKTOP_WINDOW_BOUNDS_KEY = "desktop.windowBounds";
const DESKTOP_WINDOW_MAXIMIZED_KEY = "desktop.windowMaximized";
const WINDOW_STATE_SAVE_DEBOUNCE_MS = 250;
const DEFAULT_WINDOW_CONFIG = Object.freeze({
  width: 1584,
  height: 1357,
  minWidth: 1024,
  minHeight: 700,
});
const MEDIA_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "bmp",
  "tif",
  "tiff",
  "avif",
  "heic",
  "heif",
  "mp4",
  "mov",
  "avi",
  "mkv",
  "webm",
  "wmv",
  "m4v",
]);

const DEFAULT_USER_DATA_PATH = app.getPath("userData");
let DEV_USER_DATA_PATH = null;
const BOOT_TRACE_MAIN_ENABLED = process.env.POSECHRONO_BOOT_TRACE === "1";

if (!app.isPackaged) {
  try {
    DEV_USER_DATA_PATH = path.join(
      app.getPath("appData"),
      "PoseChrono-Desktop-Dev",
    );
    app.setPath("userData", DEV_USER_DATA_PATH);
  } catch (_) {}
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

try {
  const sessionDataPath = path.join(app.getPath("userData"), "SessionData");
  fs.mkdirSync(sessionDataPath, { recursive: true });
  app.setPath("sessionData", sessionDataPath);

  const cacheDir = app.isPackaged
    ? path.join(sessionDataPath, "Cache")
    : path.join(
        app.getPath("temp"),
        "PoseChrono-Desktop-DevCache",
        String(process.pid),
      );
  fs.mkdirSync(cacheDir, { recursive: true });
  app.setPath("cache", cacheDir);

  const diskCacheDir = app.isPackaged
    ? path.join(sessionDataPath, "Cache")
    : path.join(
        app.getPath("temp"),
        "PoseChrono-Desktop-DevDiskCache",
        String(process.pid),
      );
  fs.mkdirSync(diskCacheDir, { recursive: true });
  app.commandLine.appendSwitch(
    "disk-cache-dir",
    diskCacheDir,
  );

} catch (_) {}

let mainWindow = null;
let windowStateSaveTimer = null;
let localSyncRelayProcess = null;
let scanCache = {
  key: "",
  byId: new Map(),
  items: [],
};
// Dossiers choisis par l'utilisateur dans une boîte de dialogue native
// (openDirectory) pendant cette exécution : destinations autorisées pour
// file:saveBuffer, sans toucher aux dossiers de médias configurés.
const userPickedSaveDirectories = new Set();
// Dernier dossier choisi dans une boîte de dialogue : Electron 43+ ouvre sinon
// toujours sur Téléchargements (l'OS ne retient plus le dernier dossier).
let lastDialogDirectory = "";

function rememberDialogSelection(filePaths, isDirectory) {
  const first = Array.isArray(filePaths) ? filePaths[0] : "";
  if (typeof first !== "string" || !first.trim()) return;
  lastDialogDirectory = isDirectory ? first : path.dirname(first);
}

function withLastDialogDirectory(options) {
  const opts = options && typeof options === "object" ? { ...options } : {};
  if (!opts.defaultPath && lastDialogDirectory) {
    opts.defaultPath = lastDialogDirectory;
  }
  return opts;
}
const SAVE_BUFFER_MAX_NAME_ATTEMPTS = 1000;

/** Vrai si le fichier existe et a exactement ce contenu (taille puis octets). */
async function isSameFileContent(filePath, buffer) {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile() || stat.size !== buffer.length) return false;
    const existing = await fsp.readFile(filePath);
    return existing.equals(buffer);
  } catch (_) {
    return false;
  }
}
const bootTraceMainStartMs = Date.now();

function logBootTraceMain(step, details = null) {
  if (!BOOT_TRACE_MAIN_ENABLED) return;
  const delta = Date.now() - bootTraceMainStartMs;
  const suffix =
    details && typeof details === "object"
      ? ` ${JSON.stringify(details)}`
      : details
        ? ` ${String(details)}`
        : "";
  // eslint-disable-next-line no-console
  console.log(`[BootTrace:main +${delta}ms] ${step}${suffix}`);
}

function resolveLocalSyncRelayScript() {
  const candidates = getLocalSyncRelayScriptCandidates();
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) return filePath;
  }
  return "";
}

function getLocalSyncRelayScriptCandidates() {
  return [
    // Packaged app: relay copié dans web/scripts/ par sync-desktop-web.js
    path.join(__dirname, "..", "web", "scripts", "sync-relay-server.js"),
    // Packaged app: script inside app.asar (legacy path)
    path.join(__dirname, "..", "web", "js", "syncroModule", "sync-server-deploy", "server.js"),
    // Packaged app: explicit asar path fallback
    path.join(
      process.resourcesPath,
      "app.asar",
      "web",
      "js",
      "syncroModule",
      "sync-server-deploy",
      "server.js",
    ),
    // Dev mode: repository script
    path.join(APP_ROOT, "scripts", "sync-relay-server.js"),
    // Dev mirror used by sync:web
    path.join(
      APP_ROOT,
      "apps",
      "desktop",
      "web",
      "js",
      "syncroModule",
      "sync-server-deploy",
      "server.js",
    ),
    // Some packagers may unpack selected assets
    path.join(
      process.resourcesPath,
      "app.asar.unpacked",
      "web",
      "js",
      "syncroModule",
      "sync-server-deploy",
      "server.js",
    ),
  ];
}

function isLocalSyncRelayRunning() {
  return !!localSyncRelayProcess;
}

async function startLocalSyncRelay() {
  if (isLocalSyncRelayRunning()) {
    return {
      ok: true,
      alreadyRunning: true,
      inProcess: true,
    };
  }
  const relayScript = resolveLocalSyncRelayScript();
  if (!relayScript) {
    return {
      ok: false,
      errorCode: "relay-script-not-found",
      candidates: getLocalSyncRelayScriptCandidates(),
    };
  }
  try {
    const resolvedRelayPath = require.resolve(relayScript);
    // Si le module n'est pas en cache, le serveur n'est pas en cours.
    // Tenter de tuer un éventuel serveur orphelin (lancé hors de ce process)
    // avant de démarrer proprement.
    if (!require.cache[resolvedRelayPath]) {
      try {
        const http = require("http");
        await new Promise((resolve) => {
          const req = http.request(
            "http://127.0.0.1:8787/shutdown",
            { method: "POST", timeout: 1000 },
            (res) => {
              res.resume();
              console.log("[sync-relay] killed orphaned server on port 8787");
              setTimeout(resolve, 600);
            },
          );
          req.on("error", () => resolve()); // pas de serveur — normal
          req.on("timeout", () => { req.destroy(); resolve(); });
          req.end();
        });
      } catch (_) {}
      require(resolvedRelayPath);
    }
    localSyncRelayProcess = {
      inProcess: true,
      script: resolvedRelayPath,
      startedAt: Date.now(),
    };
    return {
      ok: true,
      inProcess: true,
    };
  } catch (error) {
    localSyncRelayProcess = null;
    const message = String(error && error.message ? error.message : error);
    // eslint-disable-next-line no-console
    console.error("[sync-relay] desktop start failed:", {
      relayScript,
      error: message,
      stack: error && error.stack ? String(error.stack) : "",
    });
    return {
      ok: false,
      errorCode: "relay-start-failed",
      error: message,
      relayScript,
      stack: error && error.stack ? String(error.stack) : "",
    };
  }
}
async function stopLocalSyncRelay() {
  const running = localSyncRelayProcess;
  localSyncRelayProcess = null;
  if (running && running.inProcess) {
    try {
      const serverModule = require(running.script);
      if (serverModule && typeof serverModule.stopServer === "function") {
        // Attendre la libération du port (stopServer a son propre délai de
        // sécurité) : un redémarrage juste après ne tombe plus sur un port occupé.
        await serverModule.stopServer();
      }
      try { delete require.cache[running.script]; } catch (_) {}
    } catch (_) {}
  }
  return { ok: true };
}
function migrateLegacyDevUserDataIfNeeded() {
  if (app.isPackaged) return;
  if (!DEV_USER_DATA_PATH) return;
  const currentUserDataPath = app.getPath("userData");
  if (
    !currentUserDataPath ||
    path.resolve(currentUserDataPath) === path.resolve(DEFAULT_USER_DATA_PATH)
  ) {
    return;
  }
  const sentinelPath = path.join(currentUserDataPath, DEV_MIGRATION_SENTINEL_FILE);

  try {
    if (fs.existsSync(sentinelPath)) return;
    if (!fs.existsSync(DEFAULT_USER_DATA_PATH)) return;
    fs.mkdirSync(currentUserDataPath, { recursive: true });

    const entriesToMigrate = [
      PREFS_FILE_NAME,
      STORAGE_LEGACY_FILE_NAME,
      STORAGE_DIR_NAME,
    ];

    for (const entryName of entriesToMigrate) {
      const source = path.join(DEFAULT_USER_DATA_PATH, entryName);
      const target = path.join(currentUserDataPath, entryName);
      if (!fs.existsSync(source) || fs.existsSync(target)) continue;

      const stat = fs.statSync(source);
      if (stat.isDirectory()) {
        fs.cpSync(source, target, { recursive: true });
      } else if (stat.isFile()) {
        fs.copyFileSync(source, target);
      }
      logBootTraceMain("devUserData.migrated", entryName);
    }
    fs.writeFileSync(sentinelPath, String(Date.now()), "utf8");
  } catch (error) {
    logBootTraceMain("devUserData.migrationFailed", String(error?.message || error));
  }
}

function getPrefsFilePath() {
  return path.join(app.getPath("userData"), PREFS_FILE_NAME);
}

let _prefsCache = null;

async function readPrefsFile() {
  if (_prefsCache) return _prefsCache;
  const filePath = getPrefsFilePath();
  try {
    const raw = await fsp.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      _prefsCache = { preferences: {} };
      return _prefsCache;
    }
    if (!parsed.preferences || typeof parsed.preferences !== "object") {
      parsed.preferences = {};
    }
    _prefsCache = parsed;
    return _prefsCache;
  } catch (_) {
    _prefsCache = { preferences: {} };
    return _prefsCache;
  }
}

async function writePrefsFile(payload) {
  const filePath = getPrefsFilePath();
  const data = payload && typeof payload === "object" ? payload : {};
  if (!data.preferences || typeof data.preferences !== "object") {
    data.preferences = {};
  }
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
  _prefsCache = data;
}

function getStorageFilePath() {
  return path.join(app.getPath("userData"), STORAGE_LEGACY_FILE_NAME);
}

function getStorageDirPath() {
  return path.join(app.getPath("userData"), STORAGE_DIR_NAME);
}

function normalizeStorageKey(key) {
  return typeof key === "string" ? key.trim() : "";
}

function getStorageEntryPath(storageKey) {
  const normalized = normalizeStorageKey(storageKey);
  const encoded = encodeURIComponent(normalized);
  return path.join(getStorageDirPath(), `${encoded}.json`);
}

async function readStorageFile() {
  const filePath = getStorageFilePath();
  try {
    const raw = await fsp.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { values: {} };
    if (!parsed.values || typeof parsed.values !== "object") {
      parsed.values = {};
    }
    return parsed;
  } catch (_) {
    return { values: {} };
  }
}

async function writeStorageFile(payload) {
  const filePath = getStorageFilePath();
  const data = payload && typeof payload === "object" ? payload : {};
  if (!data.values || typeof data.values !== "object") {
    data.values = {};
  }
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
}

let legacyStorageLoaded = false;
let legacyStorageCache = { values: {} };

async function ensureLegacyStorageLoaded() {
  if (legacyStorageLoaded) return legacyStorageCache;
  legacyStorageCache = await readStorageFile();
  legacyStorageLoaded = true;
  return legacyStorageCache;
}

async function readStorageEntry(storageKey) {
  const key = normalizeStorageKey(storageKey);
  if (!key) return { found: false, value: null };

  const entryPath = getStorageEntryPath(key);
  try {
    const raw = await fsp.readFile(entryPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "value" in parsed) {
      return { found: true, value: parsed.value };
    }
    return { found: true, value: parsed };
  } catch (_) {}

  const legacy = await ensureLegacyStorageLoaded();
  const hasLegacyValue =
    legacy &&
    legacy.values &&
    Object.prototype.hasOwnProperty.call(legacy.values, key);
  if (!hasLegacyValue) {
    return { found: false, value: null };
  }
  const value = legacy.values[key];
  await writeStorageEntry(key, value);
  return { found: true, value };
}

async function writeStorageEntry(storageKey, value) {
  const key = normalizeStorageKey(storageKey);
  if (!key) return false;
  const entryPath = getStorageEntryPath(key);
  await fsp.mkdir(path.dirname(entryPath), { recursive: true });
  const payload = {
    schemaVersion: 1,
    key,
    updatedAt: Date.now(),
    value,
  };
  await fsp.writeFile(entryPath, JSON.stringify(payload), "utf8");
  return true;
}

async function removeStorageEntry(storageKey) {
  const key = normalizeStorageKey(storageKey);
  if (!key) return false;
  const entryPath = getStorageEntryPath(key);
  try {
    await fsp.unlink(entryPath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return true;
}

function toFolderId(folderPath) {
  return `desktop-folder:${Buffer.from(folderPath).toString("base64url")}`;
}

function toItemId(filePath) {
  return `desktop-item:${Buffer.from(filePath).toString("base64url")}`;
}

async function getPreference(key) {
  const prefs = await readPrefsFile();
  return prefs.preferences[key];
}

async function setPreference(key, value) {
  const prefs = await readPrefsFile();
  prefs.preferences[key] = value;
  await writePrefsFile(prefs);
}

function normalizeWindowBounds(bounds) {
  if (!bounds || typeof bounds !== "object") return null;
  const width = Number(bounds.width);
  const height = Number(bounds.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;

  const normalized = {
    width: Math.max(DEFAULT_WINDOW_CONFIG.minWidth, Math.round(width)),
    height: Math.max(DEFAULT_WINDOW_CONFIG.minHeight, Math.round(height)),
  };

  const x = Number(bounds.x);
  const y = Number(bounds.y);
  if (Number.isFinite(x)) normalized.x = Math.round(x);
  if (Number.isFinite(y)) normalized.y = Math.round(y);

  return normalized;
}

async function loadWindowState() {
  const [storedBounds, storedMaximized] = await Promise.all([
    getPreference(DESKTOP_WINDOW_BOUNDS_KEY),
    getPreference(DESKTOP_WINDOW_MAXIMIZED_KEY),
  ]);

  return {
    bounds: normalizeWindowBounds(storedBounds),
    isMaximized: !!storedMaximized,
  };
}

function clearWindowStateSaveTimer() {
  if (!windowStateSaveTimer) return;
  clearTimeout(windowStateSaveTimer);
  windowStateSaveTimer = null;
}

async function persistWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const prefs = await readPrefsFile();
    prefs.preferences[DESKTOP_WINDOW_MAXIMIZED_KEY] = !!win.isMaximized();

    if (!win.isMaximized() && !win.isMinimized()) {
      const bounds = win.getBounds();
      prefs.preferences[DESKTOP_WINDOW_BOUNDS_KEY] = {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      };
    }

    await writePrefsFile(prefs);
  } catch (_) {}
}

function scheduleWindowStateSave(win, immediate = false) {
  if (!win || win.isDestroyed()) return;
  clearWindowStateSaveTimer();
  const delay = immediate ? 0 : WINDOW_STATE_SAVE_DEBOUNCE_MS;
  windowStateSaveTimer = setTimeout(() => {
    windowStateSaveTimer = null;
    void persistWindowState(win);
  }, delay);
}

function normalizeFolderRecords(folderPaths) {
  if (!Array.isArray(folderPaths)) return [];
  return folderPaths
    .filter((folderPath) => typeof folderPath === "string" && folderPath.trim())
    .map((folderPath) => path.resolve(folderPath.trim()))
    .filter((folderPath, idx, arr) => arr.indexOf(folderPath) === idx)
    .map((folderPath) => ({
      id: toFolderId(folderPath),
      name: path.basename(folderPath),
      path: folderPath,
    }));
}

async function getConfiguredMediaFolders() {
  const value = await getPreference(DESKTOP_MEDIA_FOLDER_KEY);
  if (!Array.isArray(value)) return [];
  return normalizeFolderRecords(value);
}

async function setConfiguredMediaFolders(folderPaths) {
  const normalized = normalizeFolderRecords(folderPaths);
  await setPreference(
    DESKTOP_MEDIA_FOLDER_KEY,
    normalized.map((folder) => folder.path),
  );
  return normalized;
}

async function getConfiguredMediaFiles() {
  const value = await getPreference(DESKTOP_MEDIA_FILES_KEY);
  if (!Array.isArray(value)) return [];
  return value
    .filter((fp) => typeof fp === "string" && fp.trim())
    .map((fp) => path.resolve(fp.trim()))
    .filter((fp, idx, arr) => arr.indexOf(fp) === idx);
}

async function setConfiguredMediaFiles(filePaths) {
  const normalized = (Array.isArray(filePaths) ? filePaths : [])
    .filter((fp) => typeof fp === "string" && fp.trim())
    .map((fp) => path.resolve(fp.trim()))
    .filter((fp, idx, arr) => arr.indexOf(fp) === idx);
  await setPreference(DESKTOP_MEDIA_FILES_KEY, normalized);
  return normalized;
}


async function scanMediaFilesInFolder(folderPath, folderId, outItems) {
  let entries = [];
  try {
    entries = await fsp.readdir(folderPath, { withFileTypes: true });
  } catch (_) {
    return;
  }

  const subdirPromises = [];
  for (const entry of entries) {
    const absolute = path.join(folderPath, entry.name);
    if (entry.isDirectory()) {
      subdirPromises.push(scanMediaFilesInFolder(absolute, folderId, outItems));
      continue;
    }
    if (!entry.isFile()) continue;

    const ext = path.extname(entry.name).slice(1).toLowerCase();
    if (!MEDIA_EXTENSIONS.has(ext)) continue;

    outItems.push({
      id: toItemId(absolute),
      name: path.basename(entry.name, path.extname(entry.name)),
      fileName: entry.name,
      filePath: absolute,
      path: absolute,
      file: absolute,
      ext,
      folderId,
      tags: [],
      thumbnailURL: "",
      thumbnail: "",
    });
  }

  if (subdirPromises.length > 0) {
    await Promise.all(subdirPromises);
  }
}

async function scanMediaItems({ folderIds = null } = {}) {
  const scanStartMs = Date.now();
  const allFolders = await getConfiguredMediaFolders();
  const folders =
    Array.isArray(folderIds) && folderIds.length > 0
      ? allFolders.filter((folder) => folderIds.includes(folder.id))
      : allFolders;

  // Fichiers individuels — toujours inclus (pas de filtre par folderIds)
  const individualFiles = await getConfiguredMediaFiles();

  // Clé cache = dossiers + fichiers individuels
  const key = [
    ...folders.map((folder) => folder.path),
    ...individualFiles,
  ]
    .sort()
    .join("|");
  if (key && scanCache.key === key && scanCache.items.length > 0) {
    logBootTraceMain("scanMediaItems.cache-hit", {
      folders: folders.length,
      individualFiles: individualFiles.length,
      items: scanCache.items.length,
      durationMs: Date.now() - scanStartMs,
    });
    return scanCache.items;
  }

  const items = [];
  for (const folder of folders) {
    await scanMediaFilesInFolder(folder.path, folder.id, items);
  }

  // Ajouter les fichiers individuels
  for (const filePath of individualFiles) {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    if (!MEDIA_EXTENSIONS.has(ext)) continue;
    try {
      await fsp.access(filePath, fs.constants.R_OK);
    } catch (_) {
      continue; // Fichier inaccessible — ignorer silencieusement
    }
    items.push({
      id: toItemId(filePath),
      name: path.basename(filePath, path.extname(filePath)),
      fileName: path.basename(filePath),
      filePath,
      path: filePath,
      file: filePath,
      ext,
      folderId: INDIVIDUAL_FILES_VIRTUAL_FOLDER_ID,
      tags: [],
      thumbnailURL: "",
      thumbnail: "",
    });
  }

  items.sort((a, b) => {
    const folderCmp = (a.folderId || "").localeCompare(b.folderId || "");
    if (folderCmp !== 0) return folderCmp;
    return a.filePath.localeCompare(b.filePath);
  });

  const byId = new Map();
  for (const item of items) {
    byId.set(item.id, item);
  }
  const uniqueItems = [...byId.values()];

  scanCache = { key, byId, items: uniqueItems };
  logBootTraceMain("scanMediaItems.full-scan", {
    folders: folders.length,
    individualFiles: individualFiles.length,
    items: uniqueItems.length,
    durationMs: Date.now() - scanStartMs,
  });
  return uniqueItems;
}

function getBrowserWindowFromEvent(event) {
  return BrowserWindow.fromWebContents(event.sender) || mainWindow;
}

/**
 * Retourne les dossiers racine autorisés pour les opérations fichier IPC.
 * Inclut : userData, dossiers médias configurés, fichiers médias individuels.
 */
async function getAllowedFileRoots() {
  const roots = [app.getPath("userData")];
  try {
    const folders = await getConfiguredMediaFolders();
    for (const f of folders) {
      if (f.path) roots.push(f.path);
    }
    const files = await getConfiguredMediaFiles();
    // Ajouter les dossiers parents des fichiers individuels
    const parentDirs = new Set();
    for (const filePath of files) {
      if (typeof filePath === "string") parentDirs.add(path.dirname(filePath));
    }
    for (const dir of parentDirs) roots.push(dir);
  } catch (_) {
    /* keep at least userData */
  }
  return roots;
}

function registerIpcHandlers() {
  ipcMain.handle("posechrono:window:close", (event) => {
    const win = getBrowserWindowFromEvent(event);
    win?.close();
  });

  ipcMain.handle("posechrono:window:hide", (event) => {
    const win = getBrowserWindowFromEvent(event);
    win?.hide();
  });

  ipcMain.handle("posechrono:window:minimize", (event) => {
    const win = getBrowserWindowFromEvent(event);
    win?.minimize();
  });

  ipcMain.handle("posechrono:window:maximize", (event) => {
    const win = getBrowserWindowFromEvent(event);
    win?.maximize();
  });

  ipcMain.handle("posechrono:window:unmaximize", (event) => {
    const win = getBrowserWindowFromEvent(event);
    win?.unmaximize();
  });

  ipcMain.handle("posechrono:window:isMaximized", (event) => {
    const win = getBrowserWindowFromEvent(event);
    return !!win?.isMaximized();
  });

  ipcMain.handle("posechrono:window:isAlwaysOnTop", (event) => {
    const win = getBrowserWindowFromEvent(event);
    return !!win?.isAlwaysOnTop();
  });

  ipcMain.handle("posechrono:window:setAlwaysOnTop", (event, value) => {
    const win = getBrowserWindowFromEvent(event);
    win?.setAlwaysOnTop(!!value);
    return !!win?.isAlwaysOnTop();
  });

  ipcMain.handle("posechrono:preferences:get", async (_, key) => {
    if (!isValidStorageKey(key)) return undefined;
    return getPreference(key);
  });

  ipcMain.handle("posechrono:preferences:set", async (_, key, value) => {
    if (!isValidStorageKey(key)) {
      console.warn("[IPC] preferences:set blocked — invalid key:", key);
      return false;
    }
    await setPreference(key, value);
    return true;
  });

  ipcMain.handle("posechrono:storage:getJson", async (_, key) => {
    if (!isValidStorageKey(key)) return { found: false, value: null };
    return readStorageEntry(key);
  });

  ipcMain.handle("posechrono:storage:setJson", async (_, key, value) => {
    if (!isValidStorageKey(key)) {
      console.warn("[IPC] storage:setJson blocked — invalid key:", key);
      return false;
    }
    return writeStorageEntry(key, value);
  });

  ipcMain.handle("posechrono:storage:remove", async (_, key) => {
    if (!isValidStorageKey(key)) return false;
    return removeStorageEntry(key);
  });

  ipcMain.handle("posechrono:dialogs:showMessageBox", async (event, options) => {
    const win = getBrowserWindowFromEvent(event);
    const safe = sanitizeDialogOptions(options, ALLOWED_MESSAGEBOX_KEYS);
    return dialog.showMessageBox(win, safe);
  });

  ipcMain.handle("posechrono:dialogs:showOpenDialog", async (event, options) => {
    const win = getBrowserWindowFromEvent(event);
    const safe = withLastDialogDirectory(
      sanitizeDialogOptions(options, ALLOWED_OPEN_DIALOG_KEYS),
    );
    const result = await dialog.showOpenDialog(win, safe);
    if (result && !result.canceled) {
      rememberDialogSelection(
        result.filePaths,
        Array.isArray(safe.properties) && safe.properties.includes("openDirectory"),
      );
    }

    // Un dossier choisi ici par l'utilisateur (ex. "Enregistrer les images dans
    // un dossier") devient une destination d'écriture autorisée pour
    // file:saveBuffer. Il ne doit PAS remplacer les dossiers de médias
    // configurés : ceux-ci se gèrent uniquement via posechrono:folders:*.
    if (
      result &&
      !result.canceled &&
      Array.isArray(result.filePaths) &&
      result.filePaths.length > 0 &&
      safe &&
      Array.isArray(safe.properties) &&
      safe.properties.includes("openDirectory")
    ) {
      for (const dirPath of result.filePaths) {
        if (typeof dirPath === "string" && dirPath.trim()) {
          userPickedSaveDirectories.add(path.resolve(dirPath));
        }
      }
    }

    return result;
  });

  ipcMain.handle("posechrono:items:getSelected", async () => {
    const folders = await getConfiguredMediaFolders();
    const individualFiles = await getConfiguredMediaFiles();
    if (!folders.length && !individualFiles.length) return [];
    return scanMediaItems({
      folderIds: folders.map((folder) => folder.id),
    });
  });

  ipcMain.handle("posechrono:folders:getSelected", async () => {
    return getConfiguredMediaFolders();
  });

  ipcMain.handle("posechrono:folders:browseAndAdd", async (event) => {
    const win = getBrowserWindowFromEvent(event);
    const result = await dialog.showOpenDialog(win, withLastDialogDirectory({
      title: "Add media folders",
      properties: ["openDirectory", "multiSelections"],
    }));
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return null;
    }
    rememberDialogSelection(result.filePaths, true);
    const existing = await getConfiguredMediaFolders();
    const existingPaths = existing.map((f) => f.path);
    const merged = [...existingPaths, ...result.filePaths];
    const folders = await setConfiguredMediaFolders(merged);
    scanCache = { key: "", byId: new Map(), items: [] };
    return folders;
  });

  ipcMain.handle("posechrono:folders:removeFolder", async (event, folderId) => {
    const existing = await getConfiguredMediaFolders();
    const filtered = existing.filter((f) => f.id !== folderId).map((f) => f.path);
    const folders = await setConfiguredMediaFolders(filtered);
    scanCache = { key: "", byId: new Map(), items: [] };
    return folders;
  });

  // ---- Individual files management ----

  ipcMain.handle("posechrono:files:browseAndAdd", async (event) => {
    const win = getBrowserWindowFromEvent(event);
    const result = await dialog.showOpenDialog(win, withLastDialogDirectory({
      title: "Add media files",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Media", extensions: [...MEDIA_EXTENSIONS] }],
    }));
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return null;
    }
    rememberDialogSelection(result.filePaths, false);
    const existing = await getConfiguredMediaFiles();
    const merged = [...existing, ...result.filePaths];
    const files = await setConfiguredMediaFiles(merged);
    scanCache = { key: "", byId: new Map(), items: [] };
    return files;
  });

  ipcMain.handle("posechrono:files:removeAll", async () => {
    await setConfiguredMediaFiles([]);
    scanCache = { key: "", byId: new Map(), items: [] };
    return [];
  });

  ipcMain.handle("posechrono:files:getSelected", async () => {
    return getConfiguredMediaFiles();
  });

  ipcMain.handle("posechrono:items:get", async (_, query) => {
    const folders = await getConfiguredMediaFolders();
    const individualFiles = await getConfiguredMediaFiles();
    if (!folders.length && !individualFiles.length) return [];
    const folderIds =
      query && Array.isArray(query.folders) ? query.folders : null;
    return scanMediaItems({ folderIds });
  });

  ipcMain.handle("posechrono:items:getById", async (_, itemId) => {
    if (!itemId || typeof itemId !== "string") return null;
    if (!scanCache.byId || scanCache.byId.size === 0) {
      await scanMediaItems();
    }
    return scanCache.byId.get(itemId) || null;
  });

  ipcMain.handle("posechrono:items:open", async (_, itemId) => {
    if (!itemId) return;
    if (!scanCache.byId || scanCache.byId.size === 0) {
      await scanMediaItems();
    }
    const item = scanCache.byId.get(itemId);
    if (!item || !item.filePath) return;
    await shell.openPath(item.filePath);
  });

  ipcMain.handle("posechrono:items:moveToTrash", async (_, itemIds) => {
    if (!Array.isArray(itemIds) || itemIds.length === 0) return [];
    if (!scanCache.byId || scanCache.byId.size === 0) {
      await scanMediaItems();
    }

    const results = [];
    for (const itemId of itemIds) {
      const item = scanCache.byId.get(itemId);
      if (!item || !item.filePath) {
        results.push(false);
        continue;
      }
      try {
        await shell.trashItem(item.filePath);
        results.push(true);
      } catch (_) {
        results.push(false);
      }
    }
    scanCache = { key: "", byId: new Map(), items: [] };
    return results;
  });

  ipcMain.handle("posechrono:items:showInFolder", async (_, itemId) => {
    if (!itemId) return;
    if (!scanCache.byId || scanCache.byId.size === 0) {
      await scanMediaItems();
    }
    const item = scanCache.byId.get(itemId);
    if (item?.filePath) {
      shell.showItemInFolder(item.filePath);
    }
  });

  ipcMain.handle("posechrono:clipboard:copyFiles", async (_, paths) => {
    if (!Array.isArray(paths) || !paths.length) return false;
    const allowedRoots = await getAllowedFileRoots();
    const valid = filterAllowedPaths(paths, allowedRoots);
    if (!valid.length) return false;
    try {
      // Electron 44+ : API presse-papiers asynchrone (Promise) ; await sans
      // effet sur les versions synchrones.
      await clipboard.writeText(valid.join("\n"));
    } catch (err) {
      console.warn("[IPC] clipboard:copyFiles failed:", err);
      return false;
    }
    return true;
  });

  ipcMain.handle("posechrono:shell:showItemInFolder", async (_, filePath) => {
    if (typeof filePath !== "string" || !filePath.trim()) return false;
    const resolved = path.resolve(filePath);
    const allowedRoots = await getAllowedFileRoots();
    if (!isPathAllowed(resolved, allowedRoots)) {
      console.warn("[IPC] shell:showItemInFolder blocked — path outside allowed roots:", resolved);
      return false;
    }
    shell.showItemInFolder(resolved);
    return true;
  });

  ipcMain.handle("posechrono:shell:openPath", async (_, filePath) => {
    if (typeof filePath !== "string" || !filePath.trim()) return false;
    const resolved = path.resolve(filePath);
    const allowedRoots = await getAllowedFileRoots();
    if (!isPathAllowed(resolved, allowedRoots)) {
      console.warn("[IPC] shell:openPath blocked — path outside allowed roots:", resolved);
      return false;
    }
    // shell.openPath exécute les programmes : n'ouvrir que des dossiers ou des
    // médias, jamais un exécutable/script déposé dans un dossier d'images.
    let isDirectory = false;
    try {
      isDirectory = (await fsp.stat(resolved)).isDirectory();
    } catch (_) {
      return false;
    }
    if (!isDirectory && !isOpenableMediaPath(resolved)) {
      console.warn("[IPC] shell:openPath blocked — not a media file or folder:", resolved);
      return false;
    }
    await shell.openPath(resolved);
    return true;
  });

  ipcMain.handle("posechrono:notification:show", async (_, payload) => {
    const title =
      payload && typeof payload.title === "string" ? payload.title : "PoseChrono";
    const body = payload && typeof payload.body === "string" ? payload.body : "";

    if (Notification.isSupported()) {
      new Notification({ title, body, silent: !!payload?.mute }).show();
      return true;
    }
    return false;
  });

  ipcMain.handle("posechrono:file:saveBuffer", async (_, filePath, base64Data) => {
    if (
      typeof filePath !== "string" ||
      !filePath.trim() ||
      typeof base64Data !== "string"
    ) {
      return false;
    }
    try {
      const resolved = path.resolve(filePath);
      const allowedRoots = [
        ...(await getAllowedFileRoots()),
        ...userPickedSaveDirectories,
      ];
      if (!isPathAllowed(resolved, allowedRoots)) {
        console.warn("[IPC] file:saveBuffer blocked — path outside allowed roots:", resolved);
        return false;
      }
      if (!isSavableBufferPath(resolved)) {
        console.warn("[IPC] file:saveBuffer blocked — file type not allowed:", resolved);
        return false;
      }
      const dir = path.dirname(resolved);
      await fsp.mkdir(dir, { recursive: true });
      const buffer = Buffer.from(base64Data, "base64");
      // Ne jamais écraser un fichier existant : "nom.jpg" -> "nom (2).jpg"...
      // Si un fichier IDENTIQUE existe déjà (même nom ou variante "(n)"),
      // rien n'est écrit : renvoie "exists" (valeur vraie, comptée à part).
      const ext = path.extname(resolved);
      const base = resolved.slice(0, resolved.length - ext.length);
      for (let attempt = 1; attempt <= SAVE_BUFFER_MAX_NAME_ATTEMPTS; attempt += 1) {
        const candidate = attempt === 1 ? resolved : `${base} (${attempt})${ext}`;
        try {
          await fsp.writeFile(candidate, buffer, { flag: "wx" });
          return true;
        } catch (err) {
          if (!err || err.code !== "EEXIST") throw err;
          if (await isSameFileContent(candidate, buffer)) return "exists";
        }
      }
      console.warn("[IPC] file:saveBuffer: no free file name for", resolved);
      return false;
    } catch (err) {
      console.error("[desktop] file:saveBuffer error:", err);
      return false;
    }
  });

  ipcMain.handle("posechrono:dialogs:showSaveDialog", async (event, options) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const safe = sanitizeDialogOptions(options, ALLOWED_SAVE_DIALOG_KEYS);
    return dialog.showSaveDialog(win || BrowserWindow.getFocusedWindow(), safe);
  });

  ipcMain.handle("posechrono:tag:get", async () => []);
  ipcMain.handle("posechrono:tagGroup:get", async () => []);

  // Démarre le serveur relay local via le runtime Node intégré d'Electron.
  // Desktop n'utilise pas le .bat (fragile en app packagée).
  ipcMain.handle("posechrono:sync:startLocalServer", async () => {
    return startLocalSyncRelay();
  });
  ipcMain.handle("posechrono:sync:stopLocalServer", async () => {
    return stopLocalSyncRelay();
  });

  ipcMain.handle("posechrono:update:install", async (_, url) => {
    // On n'installe QUE la mise à jour que le main process a lui-même trouvée
    // via l'API GitHub : l'URL fournie par l'interface doit correspondre
    // exactement, elle ne peut pas désigner un autre fichier.
    const pending = pendingUpdate;
    if (!pending || typeof url !== "string" || url !== pending.url) {
      console.warn("[IPC] update:install blocked — URL does not match the detected update:", url);
      return false;
    }
    if (!isAllowedUpdateDownloadUrl(pending.url)) {
      console.warn("[IPC] update:install blocked — URL not from official releases:", pending.url);
      return false;
    }
    if (updateInstallInProgress) return false;
    updateInstallInProgress = true;
    downloadAndInstallUpdate(pending)
      .catch(() => {})
      .finally(() => {
        updateInstallInProgress = false;
      });
    return true;
  });
}

function resolveWebEntryFile() {
  if (fs.existsSync(BUNDLED_WEB_ENTRY)) return BUNDLED_WEB_ENTRY;
  if (fs.existsSync(ROOT_WEB_ENTRY)) return ROOT_WEB_ENTRY;
  return SCAFFOLD_WEB_ENTRY;
}

function resolveNativeIconFile() {
  if (fs.existsSync(BUNDLED_ICON_PNG)) return BUNDLED_ICON_PNG;
  if (fs.existsSync(ROOT_ICON_ICO)) return ROOT_ICON_ICO;
  if (fs.existsSync(ROOT_ICON_PNG)) return ROOT_ICON_PNG;
  return undefined;
}

async function createMainWindow() {
  const windowIcon = resolveNativeIconFile();
  const { bounds, isMaximized } = await loadWindowState();

  const windowOptions = {
    width: bounds?.width ?? DEFAULT_WINDOW_CONFIG.width,
    height: bounds?.height ?? DEFAULT_WINDOW_CONFIG.height,
    minWidth: DEFAULT_WINDOW_CONFIG.minWidth,
    minHeight: DEFAULT_WINDOW_CONFIG.minHeight,
    autoHideMenuBar: true,
    backgroundColor: "#1b1c22",
    frame: false,
    roundedCorners: true,
    ...(windowIcon ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Injection de la version app dans le preload (sandboxé, pas d'accès
      // direct à require arbitraire). app.getVersion() lit automatiquement
      // apps/desktop/package.json.
      additionalArguments: [`--pose-chrono-version=${app.getVersion()}`],
    },
  };

  if (bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
    windowOptions.x = bounds.x;
    windowOptions.y = bounds.y;
  }

  mainWindow = new BrowserWindow({
    ...windowOptions,
    show: false,
  });
  logBootTraceMain("window.created", {
    width: windowOptions.width,
    height: windowOptions.height,
  });

  mainWindow.once("ready-to-show", () => {
    logBootTraceMain("window.ready-to-show");
    mainWindow.show();
    if (isMaximized) {
      mainWindow.maximize();
    }
  });

  mainWindow.on("move", () => {
    scheduleWindowStateSave(mainWindow, false);
  });

  mainWindow.on("resize", () => {
    scheduleWindowStateSave(mainWindow, false);
  });

  mainWindow.on("maximize", () => {
    scheduleWindowStateSave(mainWindow, true);
  });

  mainWindow.on("unmaximize", () => {
    scheduleWindowStateSave(mainWindow, true);
  });

  mainWindow.on("close", () => {
    scheduleWindowStateSave(mainWindow, true);
  });

  mainWindow.on("closed", () => {
    clearWindowStateSaveTimer();
    mainWindow = null;
  });

  mainWindow.webContents.on(
    "console-message",
    // Un seul paramètre déclaré : Electron 35+ émet un avertissement de
    // dépréciation si le listener déclare les anciens arguments positionnels.
    (event, ...legacyArgs) => {
      const [legacyLevel, legacyMessage, legacyLine, legacySourceId] = legacyArgs;
      // Electron 35+ : détails dans l'objet événement (level en texte :
      // "info" | "warning" | "error" | "debug"). Anciennes versions : arguments
      // positionnels (level numérique). On accepte les deux formes.
      const hasDetails =
        event && typeof event === "object" && typeof event.message === "string";
      const level = hasDetails ? event.level : legacyLevel;
      const message = hasDetails ? event.message : legacyMessage;
      const line = hasDetails ? event.lineNumber : legacyLine;
      const sourceId = hasDetails ? event.sourceId : legacySourceId;
      // Electron level mapping can mark console.log as warning depending on runtime.
      // Normalize it so routine renderer logs stay in `log`.
      let levelLabel = "log";
      if (level === "error" || (typeof level === "number" && level >= 3)) {
        levelLabel = "error";
      } else if (level === "warning" || level === 2) {
        levelLabel = "warn";
      }
      // eslint-disable-next-line no-console
      console[levelLabel](
        `[desktop:web:${levelLabel}] ${sourceId || "unknown"}:${line || 0} ${message}`,
      );
    },
  );

  mainWindow.webContents.on("did-fail-load", (_, code, desc, url) => {
    // eslint-disable-next-line no-console
    console.error(`[desktop:web] did-fail-load code=${code} url=${url} desc=${desc}`);
  });

  mainWindow.webContents.on("did-start-loading", () => {
    logBootTraceMain("webContents.did-start-loading");
  });

  mainWindow.webContents.on("dom-ready", () => {
    logBootTraceMain("webContents.dom-ready");
  });

  mainWindow.webContents.on("did-finish-load", () => {
    logBootTraceMain("webContents.did-finish-load");
  });

  // Aucune page distante ne doit s'ouvrir DANS l'application (elle hériterait
  // du preload et donc des API IPC). Les liens http(s) — ex. page de release
  // GitHub proposée par la notification de mise à jour — partent dans le
  // navigateur du système. Les autres cibles (fichiers locaux) gardent le
  // comportement par défaut d'Electron.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    let protocol = "";
    try {
      protocol = new URL(url).protocol;
    } catch (_) {
      return { action: "allow" };
    }
    if (protocol === "https:" || protocol === "http:") {
      shell.openExternal(url).catch(() => {});
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  // Empêche la fenêtre principale de naviguer vers une page distante.
  // Les navigations locales (file:, rechargement) restent inchangées.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    let protocol = "";
    try {
      protocol = new URL(url).protocol;
    } catch (_) {
      return;
    }
    if (protocol === "https:" || protocol === "http:") {
      event.preventDefault();
      shell.openExternal(url).catch(() => {});
    }
  });

  mainWindow.webContents.on("render-process-gone", (_, details) => {
    // eslint-disable-next-line no-console
    console.error("[desktop:web] render-process-gone:", details);
  });

  mainWindow.webContents.on("before-input-event", (event, input) => {
    const key = String(input?.key || "").toUpperCase();
    const isF12 = key === "F12";
    const isDevtoolsShortcut =
      key === "I" && !!input?.control && !!input?.shift;
    if (!isF12 && !isDevtoolsShortcut) return;
    event.preventDefault();
    if (mainWindow.webContents.isDevToolsOpened()) {
      mainWindow.webContents.closeDevTools();
      return;
    }
    mainWindow.webContents.openDevTools({ mode: "detach" });
  });

  const entryFile = resolveWebEntryFile();
  // eslint-disable-next-line no-console
  console.log(`[desktop] Loading web entry: ${entryFile}`);
  logBootTraceMain("loadFile.begin", entryFile);
  mainWindow.loadFile(entryFile);
}

// ── Update checker & installer ──────────────────────────────────────

const { spawn: spawnProcess } = require("child_process");
const os = require("os");

function compareVersions(a, b) {
  const pa = String(a || "0").split(".").map(Number);
  const pb = String(b || "0").split(".").map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function cleanVersionTag(tag) {
  // "v1.0.7-stable" → "1.0.7"
  let v = String(tag || "").trim();
  if (v.startsWith("v") || v.startsWith("V")) v = v.slice(1);
  const dashIdx = v.indexOf("-");
  if (dashIdx > 0) v = v.slice(0, dashIdx);
  return v;
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const request = net.request(url);
    request.setHeader("User-Agent", "PoseChrono-Desktop");
    let body = "";
    request.on("response", (response) => {
      response.on("data", (chunk) => { body += chunk.toString(); });
      response.on("end", () => {
        try { resolve(JSON.parse(body)); }
        catch (e) { reject(e); }
      });
    });
    request.on("error", reject);
    request.end();
  });
}

// Mise à jour détectée par le main process (seule source de vérité pour
// update:install) : { version, url, sha256, size }.
let pendingUpdate = null;
let lastNotifiedUpdateVersion = "";
// Nouvelle vérification régulière : une app laissée ouverte (ou lancée juste
// avant une publication, quand l'API GitHub sert encore l'ancienne réponse en
// cache) finit par voir la nouvelle version.
const UPDATE_RECHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
let updateInstallInProgress = false;
const UPDATE_DOWNLOAD_MAX_REDIRECTS = 5;

async function checkForUpdates() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (updateInstallInProgress) return;

  const localVersion = app.getVersion();
  const release = await fetchJson(UPDATE_CHECK_URL);
  const remoteVersion = cleanVersionTag(release.tag_name);

  if (!remoteVersion || compareVersions(remoteVersion, localVersion) <= 0) return;

  // Repli : page de la release (ouverte dans le navigateur du système).
  let notifyUrl = String(release.html_url || "");
  pendingUpdate = null;

  // L'installation automatique n'existe que sous Windows (installeur NSIS).
  // Sur macOS / Linux on propose seulement la page de téléchargement.
  if (process.platform === "win32" && Array.isArray(release.assets)) {
    const winAsset = release.assets.find(
      (a) => a && /windows/i.test(String(a.name || "")) && /\.exe$/i.test(String(a.name || "")),
    );
    const assetUrl = winAsset ? String(winAsset.browser_download_url || "") : "";
    if (assetUrl && isAllowedUpdateDownloadUrl(assetUrl)) {
      const assetSize = Number(winAsset.size);
      pendingUpdate = {
        version: remoteVersion,
        url: assetUrl,
        sha256: parseSha256Digest(winAsset.digest),
        size: Number.isFinite(assetSize) && assetSize > 0 ? assetSize : null,
      };
      notifyUrl = assetUrl;
    }
  }

  if (!notifyUrl) return;
  // Une même version n'est proposée qu'une fois par lancement (la
  // vérification périodique ne doit pas répéter la notification).
  if (remoteVersion === lastNotifiedUpdateVersion) return;
  lastNotifiedUpdateVersion = remoteVersion;
  mainWindow.webContents.send("posechrono:update:available", {
    version: remoteVersion,
    url: notifyUrl,
  });
}

/**
 * Télécharge une mise à jour en vérifiant :
 * - chaque saut de redirection (dépôt officiel ou CDN de release GitHub) ;
 * - la taille annoncée par l'API GitHub (si connue) ;
 * - l'empreinte SHA-256 annoncée par l'API GitHub (si connue).
 * Le fichier est supprimé en cas d'échec.
 */
function downloadUpdateFile(url, destPath, { expectedSha256 = null, expectedSize = null } = {}) {
  return new Promise((resolve, reject) => {
    if (!isAllowedUpdateUrl(url)) {
      reject(new Error("update-url-not-allowed"));
      return;
    }

    let settled = false;
    let file = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      const error = err instanceof Error ? err : new Error(String(err));
      // On ne rejette qu'APRÈS suppression du fichier partiel / invalide :
      // aucun binaire non vérifié ne reste sur le disque.
      const cleanupThenReject = () => {
        fsp.unlink(destPath)
          .catch(() => {})
          .finally(() => reject(error));
      };
      if (file && !file.closed) {
        file.once("close", cleanupThenReject);
        file.destroy();
      } else {
        cleanupThenReject();
      }
    };

    let redirects = 0;
    const request = net.request({ url, redirect: "manual" });
    request.setHeader("User-Agent", "PoseChrono-Desktop");

    // Mode manuel : chaque redirection doit être validée explicitement
    // (sinon net.request les suivrait sans contrôle d'hôte).
    request.on("redirect", (_status, _method, redirectUrl) => {
      redirects += 1;
      if (redirects > UPDATE_DOWNLOAD_MAX_REDIRECTS) {
        request.abort();
        fail(new Error("update-too-many-redirects"));
        return;
      }
      if (!isAllowedUpdateUrl(redirectUrl)) {
        request.abort();
        fail(new Error("update-redirect-not-allowed"));
        return;
      }
      request.followRedirect();
    });

    request.on("response", (response) => {
      if (response.statusCode !== 200) {
        fail(new Error(`Download failed: HTTP ${response.statusCode}`));
        return;
      }
      const hash = crypto.createHash("sha256");
      let receivedBytes = 0;
      file = fs.createWriteStream(destPath);
      file.on("error", fail);
      response.on("error", fail);
      response.on("data", (chunk) => {
        if (settled) return;
        receivedBytes += chunk.length;
        hash.update(chunk);
        file.write(chunk);
      });
      response.on("end", () => {
        if (settled) return;
        file.end(() => {
          if (settled) return;
          if (expectedSize && receivedBytes !== expectedSize) {
            fail(new Error("update-size-mismatch"));
            return;
          }
          const actualSha256 = hash.digest("hex");
          if (expectedSha256 && actualSha256 !== expectedSha256) {
            fail(new Error("update-integrity-check-failed"));
            return;
          }
          settled = true;
          resolve(destPath);
        });
      });
    });

    request.on("error", fail);
    request.end();
  });
}

async function downloadAndInstallUpdate(update) {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const sendProgress = (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("posechrono:update:progress", payload);
    }
  };

  const fileName = "PoseChrono-Update.exe";
  const destPath = path.join(os.tmpdir(), fileName);

  // Notify renderer: download started
  sendProgress({ status: "downloading" });

  try {
    await downloadUpdateFile(update.url, destPath, {
      expectedSha256: update.sha256,
      expectedSize: update.size,
    });
  } catch (err) {
    console.warn("[desktop:update] download failed:", err);
    sendProgress({ status: "error", error: String(err.message || err) });
    return;
  }
  if (!update.sha256) {
    console.warn("[desktop:update] no SHA-256 digest published for this asset; size check only.");
  }

  // Notify renderer: launching installer
  sendProgress({ status: "installing" });

  // Lance l'installeur NSIS en silencieux, puis quitte UNIQUEMENT si le
  // lancement a réussi (sinon on reste ouvert et on signale l'erreur).
  await new Promise((resolve) => {
    let child;
    try {
      child = spawnProcess(destPath, ["/S"], {
        detached: true,
        stdio: "ignore",
      });
    } catch (err) {
      sendProgress({ status: "error", error: String(err.message || err) });
      resolve();
      return;
    }
    child.once("error", (err) => {
      sendProgress({ status: "error", error: String(err.message || err) });
      resolve();
    });
    child.once("spawn", () => {
      child.unref();
      resolve();
      app.quit();
    });
  });
}

// ────────────────────────────────────────────────────────────────────

app.whenReady().then(async () => {
  logBootTraceMain("app.whenReady");
  migrateLegacyDevUserDataIfNeeded();
  const prefsCacheWarm = readPrefsFile();
  registerIpcHandlers();
  logBootTraceMain("ipc.handlers.registered");
  await prefsCacheWarm;
  logBootTraceMain("prefs.cache.warmed");
  await createMainWindow();
  logBootTraceMain("createMainWindow.done");

  // Pre-warm media scan cache in background
  setImmediate(async () => {
    try {
      const folders = await getConfiguredMediaFolders();
      const files = await getConfiguredMediaFiles();
      if (folders.length || files.length) {
        await scanMediaItems({});
        logBootTraceMain("media.cache.warm", {
          items: scanCache.items.length,
        });
      }
    } catch (_) {}
  });

  // Check for updates after a short delay to not slow down startup
  setTimeout(() => checkForUpdates().catch(() => {}), 5000);
  setInterval(() => checkForUpdates().catch(() => {}), UPDATE_RECHECK_INTERVAL_MS);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });

  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
});

app.on("window-all-closed", () => {
  stopLocalSyncRelay();
  if (process.platform !== "darwin") {
    app.quit();
  }
});
