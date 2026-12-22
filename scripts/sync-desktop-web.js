#!/usr/bin/env node
/* eslint-disable no-console */
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const DESKTOP_ROOT = path.join(ROOT, "apps", "desktop");
const DESKTOP_WEB_DIR = path.join(DESKTOP_ROOT, "web");

const WEB_RUNTIME_ENTRIES = [
  "index.html",
  "manifest.json",
  "logo.png",
  "GabContainer",
  "_locales",
  "css",
  "js",
  "packages",
  "assets",
  "LICENSE",
];

function runNodeScriptOrThrow(relPath, args = []) {
  const scriptPath = path.join(ROOT, relPath);
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: ROOT,
    stdio: "inherit",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`[desktop:sync-web] Failed running ${relPath}`);
  }
}

async function exists(p) {
  try {
    await fsp.access(p, fs.constants.F_OK);
    return true;
  } catch (_) {
    return false;
  }
}

// Dossiers source jamais embarqués dans l'app desktop :
// - js/shared : ancien emplacement des modules partagés (remplacé par packages/shared) ;
// - js/draw   : sources du module dessin, concaténées dans js/draw.bundle.js
//               (seul le bundle est chargé à l'exécution).
const EXCLUDED_SOURCE_DIRS = ["js/shared", "js/draw"];

// Fichiers propres à la version mobile (Android), chargés uniquement par
// apps/mobile/www (voir scripts/sync-mobile-web.js).
const EXCLUDED_SOURCE_FILES = new Set([
  "js/platform/mobile-adapter.js",
  "js/platform/mobile-ui.js",
  "js/platform/mobile-nas-index.js",
  "js/platform/mobile-nas.js",
  "css/mobile.css",
]);

function isExcludedSourcePath(relFromRoot) {
  if (EXCLUDED_SOURCE_FILES.has(relFromRoot)) return true;
  return EXCLUDED_SOURCE_DIRS.some(
    (dir) => relFromRoot === dir || relFromRoot.startsWith(`${dir}/`),
  );
}

// Fichier ajouté hors WEB_RUNTIME_ENTRIES (voir main()).
const EXTRA_WEB_FILES = ["scripts/sync-relay-server.js"];

const DRY_RUN = process.argv.includes("--dry-run");

function isLockError(err) {
  return !!err && (err.code === "EPERM" || err.code === "EBUSY" || err.code === "EACCES");
}

async function copyRecursive(src, dest) {
  const relFromRoot = path.relative(ROOT, src).split(path.sep).join("/");
  if (isExcludedSourcePath(relFromRoot)) {
    return;
  }

  const stat = await fsp.stat(src);
  if (stat.isDirectory()) {
    await fsp.mkdir(dest, { recursive: true });
    const entries = await fsp.readdir(src, { withFileTypes: true });
    for (const entry of entries) {
      await copyRecursive(path.join(src, entry.name), path.join(dest, entry.name));
    }
    return;
  }
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try {
    await fsp.copyFile(src, dest);
  } catch (err) {
    const lockError =
      err && (err.code === "EPERM" || err.code === "EBUSY" || err.code === "EACCES");
    if (!lockError) throw err;
    if (await exists(dest)) {
      console.warn(
        `[desktop:sync-web] Skipped locked file (keeping existing): ${dest}`,
      );
      return;
    }
    throw err;
  }
}

/**
 * Liste (chemins relatifs, séparateur "/") de tous les fichiers que la copie
 * produit dans web/ : c'est l'inventaire de référence pour le nettoyage.
 */
async function collectExpectedWebFiles() {
  const expected = new Set(EXTRA_WEB_FILES);
  async function walk(src) {
    const relFromRoot = path.relative(ROOT, src).split(path.sep).join("/");
    if (isExcludedSourcePath(relFromRoot)) return;
    const stat = await fsp.stat(src);
    if (stat.isDirectory()) {
      const entries = await fsp.readdir(src, { withFileTypes: true });
      for (const entry of entries) {
        await walk(path.join(src, entry.name));
      }
      return;
    }
    expected.add(relFromRoot);
  }
  for (const relPath of WEB_RUNTIME_ENTRIES) {
    const src = path.join(ROOT, relPath);
    if (await exists(src)) await walk(src);
  }
  return expected;
}

/**
 * Supprime de web/ tout fichier qui ne proviendrait plus de la copie
 * (fichiers supprimés/renommés dans les sources, sauvegardes .bak,
 * expérimentations...). Sans ce nettoyage, web/ ne fait que grossir et
 * electron-builder ("web/**\/*") embarque ces restes dans l'installeur.
 * Les fichiers verrouillés (app desktop ouverte) sont signalés et conservés.
 */
async function pruneStaleWebFiles(expectedFiles) {
  // Garde-fou : ne jamais nettoyer autre chose que apps/desktop/web.
  const rel = path.relative(ROOT, DESKTOP_WEB_DIR).split(path.sep).join("/");
  if (rel !== "apps/desktop/web") {
    throw new Error(`[desktop:sync-web] Refusing to prune unexpected folder: ${DESKTOP_WEB_DIR}`);
  }
  if (!(await exists(DESKTOP_WEB_DIR))) return { removed: [], kept: [] };

  const removed = [];
  const kept = [];

  async function walk(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const relWeb = path.relative(DESKTOP_WEB_DIR, full).split(path.sep).join("/");
      if (entry.isDirectory()) {
        await walk(full);
        if (!DRY_RUN) {
          // Supprime le dossier s'il est devenu vide.
          try {
            const remaining = await fsp.readdir(full);
            if (remaining.length === 0) await fsp.rmdir(full);
          } catch (err) {
            if (!isLockError(err)) throw err;
          }
        }
        continue;
      }
      if (expectedFiles.has(relWeb)) continue;
      if (DRY_RUN) {
        removed.push(relWeb);
        continue;
      }
      try {
        await fsp.unlink(full);
        removed.push(relWeb);
      } catch (err) {
        if (!isLockError(err)) throw err;
        kept.push(relWeb);
      }
    }
  }
  await walk(DESKTOP_WEB_DIR);
  return { removed, kept };
}

async function main() {
  if (DRY_RUN) {
    const expected = await collectExpectedWebFiles();
    const { removed } = await pruneStaleWebFiles(expected);
    console.log(
      `[desktop:sync-web] --dry-run: ${removed.length} stale file(s) would be removed from ${DESKTOP_WEB_DIR}`,
    );
    removed.forEach((f) => console.log(`  - ${f}`));
    return;
  }

  runNodeScriptOrThrow("scripts/build-shared-bundle.js");

  if (!(await exists(DESKTOP_ROOT))) {
    console.error(`[desktop:sync-web] Missing desktop folder: ${DESKTOP_ROOT}`);
    process.exitCode = 1;
    return;
  }

  await fsp.mkdir(DESKTOP_WEB_DIR, { recursive: true });

  for (const relPath of WEB_RUNTIME_ENTRIES) {
    const src = path.join(ROOT, relPath);
    if (!(await exists(src))) {
      throw new Error(`[desktop:sync-web] Missing runtime entry: ${relPath}`);
    }
    const dest = path.join(DESKTOP_WEB_DIR, relPath);
    await copyRecursive(src, dest);
  }

  // Copier le relay server pour qu'il soit inclus dans le package Electron.
  // electron-builder inclut web/**/* → web/scripts/sync-relay-server.js sera packagé.
  const relaySrc = path.join(ROOT, "scripts", "sync-relay-server.js");
  const relayDestDir = path.join(DESKTOP_WEB_DIR, "scripts");
  const relayDest = path.join(relayDestDir, "sync-relay-server.js");
  await fsp.mkdir(relayDestDir, { recursive: true });
  await fsp.copyFile(relaySrc, relayDest);

  // Runtime now loads shared modules from packages/shared.
  // Ensure legacy js/shared does not persist from previous syncs.
  const legacySharedDir = path.join(DESKTOP_WEB_DIR, "js", "shared");
  await fsp.rm(legacySharedDir, { recursive: true, force: true });

  // Nettoyage APRÈS la copie : si la copie échoue, web/ n'est pas vidé.
  const expectedFiles = await collectExpectedWebFiles();
  const { removed, kept } = await pruneStaleWebFiles(expectedFiles);
  if (removed.length) {
    console.log(`[desktop:sync-web] Removed ${removed.length} stale file(s) from web/`);
  }
  if (kept.length) {
    console.warn(
      `[desktop:sync-web] ${kept.length} stale file(s) locked, kept for now (close the desktop app and re-run): ${kept.join(", ")}`,
    );
  }

  console.log(`[desktop:sync-web] Synced runtime web files to: ${DESKTOP_WEB_DIR}`);
}

main().catch((err) => {
  console.error("[desktop:sync-web] Failed:", err);
  process.exitCode = 1;
});
