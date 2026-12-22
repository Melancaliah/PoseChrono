#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Copie les fichiers web de PoseChrono dans apps/mobile/www (dossier web de
 * l'application Android Capacitor), sur le modèle de scripts/sync-desktop-web.js.
 *
 * Différences avec la copie desktop :
 *  - index.html est adapté pour le mobile : l'adaptateur Eagle est remplacé par
 *    js/platform/mobile-adapter.js (marqué data-posechrono-mobile="1"),
 *    css/mobile.css est ajouté et la balise viewport gagne viewport-fit=cover
 *    (encoches / barres système) ;
 *  - le module de dessin (js/draw.bundle.js) n'est pas embarqué : il est masqué
 *    sur mobile à cette étape ;
 *  - ni le relais local (scripts/sync-relay-server.js), ni les lanceurs .bat /
 *    .sh / .command : le mobile rejoint une session, il n'en héberge pas ;
 *  - les copies minifiées (*.min.js) ne sont pas embarquées (index.html charge
 *    les versions non minifiées, comme le desktop).
 *
 * L'index.html racine (Eagle) et apps/desktop/web ne sont jamais modifiés.
 *
 * Usage : node scripts/sync-mobile-web.js [--dry-run]
 */
const crypto = require("crypto");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const MOBILE_ROOT = path.join(ROOT, "apps", "mobile");
const MOBILE_WEB_DIR = path.join(MOBILE_ROOT, "www");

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

// Chemins (relatifs à la racine, séparateur "/") jamais embarqués.
const EXCLUDED_SOURCE_DIRS = ["js/shared", "js/draw"];
const EXCLUDED_SOURCE_FILES = new Set([
  // Module de dessin : masqué sur mobile à l'étape 1 (voir apps/mobile/README.md).
  "js/draw.bundle.js",
  "js/syncroModule/start_local_sync_server.bat",
  "js/syncroModule/start_local_sync_server.command",
  "js/syncroModule/start_local_sync_server.sh",
]);

function isExcludedSourcePath(relFromRoot) {
  if (EXCLUDED_SOURCE_FILES.has(relFromRoot)) return true;
  if (/\.min\.js$/i.test(relFromRoot)) return true;
  return EXCLUDED_SOURCE_DIRS.some(
    (dir) => relFromRoot === dir || relFromRoot.startsWith(`${dir}/`),
  );
}

const DRY_RUN = process.argv.includes("--dry-run");

function runNodeScriptOrThrow(relPath, args = []) {
  const scriptPath = path.join(ROOT, relPath);
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: ROOT,
    stdio: "inherit",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`[mobile:sync-web] Failed running ${relPath}`);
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

function toRel(absPath) {
  return path.relative(ROOT, absPath).split(path.sep).join("/");
}

/**
 * Adapte le contenu de index.html pour le mobile. Lève une erreur si un repère
 * attendu a disparu : mieux vaut un échec explicite qu'une app mobile qui
 * chargerait l'adaptateur Eagle.
 */
function transformIndexHtml(html, localesId = "") {
  let out = String(html);

  const eagleAdapterTag = '<script src="js/platform/eagle-adapter.js"></script>';
  if (!out.includes(eagleAdapterTag)) {
    throw new Error("[mobile:sync-web] index.html: eagle-adapter script tag not found");
  }
  out = out.replace(
    eagleAdapterTag,
    `<script src="js/platform/mobile-adapter.js" data-posechrono-mobile="1"${
      localesId ? ` data-locales-id="${localesId}"` : ""
    }></script>`,
  );

  const modesCssTag = '<link rel="stylesheet" href="css/modes.css" />';
  if (!out.includes(modesCssTag)) {
    throw new Error("[mobile:sync-web] index.html: css/modes.css link not found");
  }
  out = out.replace(
    modesCssTag,
    `${modesCssTag}\n    <link rel="stylesheet" href="css/mobile.css" />`,
  );

  const pluginTag = '<script src="js/plugin.js"></script>';
  if (!out.includes(pluginTag)) {
    throw new Error("[mobile:sync-web] index.html: js/plugin.js script tag not found");
  }
  out = out.replace(
    pluginTag,
    `${pluginTag}\n    <script src="js/platform/mobile-ui.js"></script>\n    <script src="js/platform/mobile-nas-index.js"></script>\n    <script src="js/platform/mobile-nas.js"></script>`,
  );

  const viewportRe = /(<meta\s+name="viewport"\s+content=")([^"]*)(")/;
  const viewportMatch = out.match(viewportRe);
  if (!viewportMatch) {
    throw new Error("[mobile:sync-web] index.html: viewport meta not found");
  }
  if (!/viewport-fit=/.test(viewportMatch[2])) {
    // minimum-scale : sinon Android dézoome la page dès qu'un élément dépasse.
    out = out.replace(viewportRe, `$1$2, minimum-scale=1, viewport-fit=cover$3`);
  }

  if (!out.includes('src="js/platform/mobile-adapter.js"')) {
    throw new Error("[mobile:sync-web] index.html transform failed");
  }
  return out;
}

/**
 * Empreinte des traductions. js/plugin.js les garde en cache par version ; sur
 * mobile on se cale sur leur contenu, pour qu'un texte ajouté ou corrigé
 * apparaisse dès la mise à jour suivante.
 */
async function computeLocalesId() {
  const dir = path.join(ROOT, "_locales");
  const hash = crypto.createHash("sha256");
  for (const name of (await fsp.readdir(dir)).sort()) {
    hash.update(name).update(await fsp.readFile(path.join(dir, name)));
  }
  return hash.digest("hex").slice(0, 12);
}

async function copyRecursive(src, dest) {
  const relFromRoot = toRel(src);
  if (isExcludedSourcePath(relFromRoot)) return;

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
  if (relFromRoot === "index.html") {
    const html = await fsp.readFile(src, "utf8");
    await fsp.writeFile(dest, transformIndexHtml(html, await computeLocalesId()), "utf8");
    return;
  }
  await fsp.copyFile(src, dest);
}

async function collectExpectedWebFiles() {
  const expected = new Set();
  async function walk(src) {
    const relFromRoot = toRel(src);
    if (isExcludedSourcePath(relFromRoot)) return;
    const stat = await fsp.stat(src);
    if (stat.isDirectory()) {
      const entries = await fsp.readdir(src, { withFileTypes: true });
      for (const entry of entries) await walk(path.join(src, entry.name));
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

async function pruneStaleWebFiles(expectedFiles) {
  // Garde-fou : ne jamais nettoyer autre chose que apps/mobile/www.
  if (toRel(MOBILE_WEB_DIR) !== "apps/mobile/www") {
    throw new Error(`[mobile:sync-web] Refusing to prune unexpected folder: ${MOBILE_WEB_DIR}`);
  }
  if (!(await exists(MOBILE_WEB_DIR))) return [];
  const removed = [];
  async function walk(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const relWeb = path.relative(MOBILE_WEB_DIR, full).split(path.sep).join("/");
      if (entry.isDirectory()) {
        await walk(full);
        if (!DRY_RUN) {
          const remaining = await fsp.readdir(full);
          if (remaining.length === 0) await fsp.rmdir(full);
        }
        continue;
      }
      if (expectedFiles.has(relWeb)) continue;
      removed.push(relWeb);
      if (!DRY_RUN) await fsp.unlink(full);
    }
  }
  await walk(MOBILE_WEB_DIR);
  return removed;
}

async function main() {
  if (!(await exists(MOBILE_ROOT))) {
    throw new Error(`[mobile:sync-web] Missing mobile folder: ${MOBILE_ROOT}`);
  }

  if (DRY_RUN) {
    const expected = await collectExpectedWebFiles();
    const removed = await pruneStaleWebFiles(expected);
    console.log(
      `[mobile:sync-web] --dry-run: ${expected.size} file(s) to copy, ${removed.length} stale file(s) would be removed`,
    );
    removed.forEach((f) => console.log(`  - ${f}`));
    return;
  }

  runNodeScriptOrThrow("scripts/build-shared-bundle.js");

  await fsp.mkdir(MOBILE_WEB_DIR, { recursive: true });
  for (const relPath of WEB_RUNTIME_ENTRIES) {
    const src = path.join(ROOT, relPath);
    if (!(await exists(src))) {
      throw new Error(`[mobile:sync-web] Missing runtime entry: ${relPath}`);
    }
    await copyRecursive(src, path.join(MOBILE_WEB_DIR, relPath));
  }

  for (const required of [
    "js/platform/mobile-adapter.js",
    "js/platform/mobile-ui.js",
    "js/platform/mobile-nas-index.js",
    "js/platform/mobile-nas.js",
    "css/mobile.css",
  ]) {
    if (!(await exists(path.join(MOBILE_WEB_DIR, required)))) {
      throw new Error(`[mobile:sync-web] Missing mobile file after copy: ${required}`);
    }
  }

  // Nettoyage APRÈS la copie : si la copie échoue, www/ n'est pas vidé.
  const removed = await pruneStaleWebFiles(await collectExpectedWebFiles());
  if (removed.length) {
    console.log(`[mobile:sync-web] Removed ${removed.length} stale file(s) from www/`);
  }
  console.log(`[mobile:sync-web] Synced runtime web files to: ${MOBILE_WEB_DIR}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("[mobile:sync-web] Failed:", err);
    process.exitCode = 1;
  });
}

module.exports = { transformIndexHtml, isExcludedSourcePath };
