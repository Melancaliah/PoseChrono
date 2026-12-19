/**
 * IPC Input Validation — Sécurisation des handlers IPC Electron.
 *
 * Valide les entrées du renderer avant traitement dans le main process.
 * Empêche l'accès fichier arbitraire, l'écriture hors périmètre,
 * et le téléchargement depuis des domaines non autorisés.
 */

"use strict";

const path = require("path");

// ================================================================
// PATH VALIDATION
// ================================================================

/**
 * Vérifie qu'un chemin résolu est contenu dans l'un des dossiers autorisés.
 * @param {string} resolvedPath - Chemin absolu résolu (via path.resolve)
 * @param {string[]} allowedRoots - Liste de dossiers racine autorisés
 * @returns {boolean}
 */
function isPathAllowed(resolvedPath, allowedRoots) {
  if (!resolvedPath || typeof resolvedPath !== "string") return false;
  const normalized = path.resolve(resolvedPath);
  return allowedRoots.some((root) => {
    const normalizedRoot = path.resolve(root);
    // Le path doit être sous le dossier root (avec séparateur pour éviter /foo/bar matches /foo/barbaz)
    return (
      normalized === normalizedRoot ||
      normalized.startsWith(normalizedRoot + path.sep)
    );
  });
}

// ================================================================
// KEY VALIDATION (storage / preferences)
// ================================================================

const MAX_STORAGE_KEY_LENGTH = 200;
const STORAGE_KEY_PATTERN = /^[\w\-.:]+$/; // alphanumérique, tirets, points, deux-points

/**
 * Vérifie qu'une clé storage/preferences est valide.
 * @param {*} key
 * @returns {boolean}
 */
function isValidStorageKey(key) {
  if (typeof key !== "string") return false;
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > MAX_STORAGE_KEY_LENGTH) return false;
  if (trimmed.includes("..")) return false; // anti-traversal
  return STORAGE_KEY_PATTERN.test(trimmed);
}

// ================================================================
// DIALOG OPTIONS SANITIZATION
// ================================================================

const ALLOWED_MESSAGEBOX_KEYS = new Set([
  "type",
  "title",
  "message",
  "detail",
  "buttons",
  "defaultId",
  "cancelId",
  "noLink",
  "checkboxLabel",
  "checkboxChecked",
]);

const ALLOWED_OPEN_DIALOG_KEYS = new Set([
  "title",
  "defaultPath",
  "buttonLabel",
  "filters",
  "properties",
  "message",
]);

const ALLOWED_SAVE_DIALOG_KEYS = new Set([
  "title",
  "defaultPath",
  "buttonLabel",
  "filters",
  "message",
  "nameFieldLabel",
  "showsTagField",
]);

/**
 * Filtre un objet d'options pour ne garder que les clés autorisées.
 * @param {Object} options - Options brutes du renderer
 * @param {Set<string>} allowedKeys - Clés autorisées
 * @returns {Object}
 */
function sanitizeDialogOptions(options, allowedKeys) {
  if (!options || typeof options !== "object") return {};
  const out = {};
  for (const key of Object.keys(options)) {
    if (allowedKeys.has(key)) {
      out[key] = options[key];
    }
  }
  return out;
}

// ================================================================
// UPDATE URL VALIDATION
// ================================================================

// Seules les releases du dépôt officiel peuvent servir de mise à jour.
const UPDATE_RELEASE_PATH_PREFIX = "/melancaliah/posechrono/releases/download/";

// CDN vers lesquels GitHub redirige le téléchargement d'un asset de release.
// (Vérifié : en 2026 GitHub redirige vers release-assets.githubusercontent.com.)
const ALLOWED_UPDATE_CDN_HOSTS = new Set([
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);

function parseHttpsUrl(url) {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

/**
 * URL de départ d'une mise à jour : un asset de release du dépôt officiel.
 * @param {string} url
 * @returns {boolean}
 */
function isAllowedUpdateDownloadUrl(url) {
  const parsed = parseHttpsUrl(url);
  if (!parsed) return false;
  if (parsed.hostname.toLowerCase() !== "github.com") return false;
  return parsed.pathname.toLowerCase().startsWith(UPDATE_RELEASE_PATH_PREFIX);
}

/**
 * Vérifie chaque saut (URL initiale ou redirection) d'un téléchargement de
 * mise à jour : dépôt officiel sur github.com, ou CDN de release GitHub.
 * Correspondance exacte des hôtes (pas de sous-domaine joker).
 * @param {string} url
 * @returns {boolean}
 */
function isAllowedUpdateUrl(url) {
  const parsed = parseHttpsUrl(url);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "github.com") return isAllowedUpdateDownloadUrl(url);
  return ALLOWED_UPDATE_CDN_HOSTS.has(host);
}

/**
 * Extrait l'empreinte SHA-256 fournie par l'API GitHub pour un asset
 * (champ `digest` au format "sha256:<64 hex>").
 * @param {*} digest
 * @returns {string|null} hex en minuscules, ou null si absent/invalide
 */
function parseSha256Digest(digest) {
  if (typeof digest !== "string") return null;
  const match = /^sha256:([0-9a-f]{64})$/i.exec(digest.trim());
  return match ? match[1].toLowerCase() : null;
}

// ================================================================
// FILE TYPE VALIDATION (shell:openPath / file:saveBuffer)
// ================================================================

// Médias que l'application sait afficher : strictement la liste du scanner
// desktop (MEDIA_EXTENSIONS dans main.js). Seuls types qu'on accepte d'ouvrir
// avec l'application par défaut du système (jamais un .exe, .bat, .lnk...).
const OPENABLE_MEDIA_EXTENSIONS = new Set([
  ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tif", ".tiff",
  ".avif", ".heic", ".heif",
  ".mp4", ".mov", ".avi", ".mkv", ".webm", ".wmv", ".m4v",
]);

// Fichiers écrits via file:saveBuffer : médias reçus en session sync
// (SYNC_SESSION_MEDIA_ALLOWED_EXTENSIONS dans plugin.js) et images.
const SAVABLE_BUFFER_EXTENSIONS = new Set([
  ".jpg", ".jpeg", ".png", ".webp", ".mp4", ".webm",
]);

function getLowerExtension(filePath) {
  if (typeof filePath !== "string") return "";
  return path.extname(filePath).toLowerCase();
}

/**
 * Un fichier peut être ouvert par shell:openPath s'il s'agit d'un média.
 * (Les dossiers sont gérés à part par l'appelant, via fs.stat.)
 * @param {string} filePath
 * @returns {boolean}
 */
function isOpenableMediaPath(filePath) {
  return OPENABLE_MEDIA_EXTENSIONS.has(getLowerExtension(filePath));
}

/**
 * file:saveBuffer n'écrit que des images.
 * @param {string} filePath
 * @returns {boolean}
 */
function isSavableBufferPath(filePath) {
  return SAVABLE_BUFFER_EXTENSIONS.has(getLowerExtension(filePath));
}

// ================================================================
// CLIPBOARD PATH VALIDATION
// ================================================================

/**
 * Filtre un tableau de chemins pour ne garder que ceux dans les dossiers autorisés.
 * @param {string[]} paths
 * @param {string[]} allowedRoots
 * @returns {string[]}
 */
function filterAllowedPaths(paths, allowedRoots) {
  if (!Array.isArray(paths)) return [];
  return paths.filter(
    (p) =>
      typeof p === "string" &&
      p.trim() &&
      isPathAllowed(path.resolve(p), allowedRoots),
  );
}

module.exports = {
  isPathAllowed,
  isValidStorageKey,
  sanitizeDialogOptions,
  isAllowedUpdateUrl,
  isAllowedUpdateDownloadUrl,
  parseSha256Digest,
  isOpenableMediaPath,
  isSavableBufferPath,
  OPENABLE_MEDIA_EXTENSIONS,
  SAVABLE_BUFFER_EXTENSIONS,
  filterAllowedPaths,
  ALLOWED_MESSAGEBOX_KEYS,
  ALLOWED_OPEN_DIALOG_KEYS,
  ALLOWED_SAVE_DIALOG_KEYS,
  MAX_STORAGE_KEY_LENGTH,
};
