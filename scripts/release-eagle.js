#!/usr/bin/env node
/* eslint-disable no-console */
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const DIST_ROOT = path.join(ROOT, "dist");
const EAGLE_LATEST_DIR = path.join(DIST_ROOT, "eagle-plugin");

// Keep this list explicit to avoid desktop/standalone pollution.
const REQUIRED_ENTRIES = [
  "manifest.json",
  "index.html",
  "logo.png",
  "_locales",
  "css",
  "js",
  "packages",
  "assets",
];

const OPTIONAL_ENTRIES = ["LICENSE", "README.md", "GabContainer"];

// Fichiers supplémentaires copiés individuellement (relay local + dépendance ws)
const EXTRA_FILE_COPIES = [
  { src: "scripts/sync-relay-server.js", dest: "scripts/sync-relay-server.js" },
];
const EXTRA_DIR_COPIES = [
  { src: "node_modules/ws", dest: "node_modules/ws" },
];
const RELEASE_MANIFEST_OVERRIDES = {
  id: "b459df53-4b7c-4116-a996-647c1ef63dc9",
  logo: "/logo.png",
};

function escapePowerShellSingleQuotes(input) {
  return String(input ?? "").replace(/'/g, "''");
}

function runCommand(command, args, options = {}) {
  return spawnSync(command, args, {
    stdio: "inherit",
    ...options,
  });
}

function runNodeScriptOrThrow(relPath, args = []) {
  const scriptPath = path.join(ROOT, relPath);
  const result = runCommand(process.execPath, [scriptPath, ...args], {
    cwd: ROOT,
  });
  if (result.status !== 0) {
    throw new Error(`[release:eagle] Failed running ${relPath}`);
  }
}

function formatArtifactBaseName(version, platform, date = new Date()) {
  const safe = String(version || "0.0.0").trim().replace(/[^0-9A-Za-z._-]/g, "-");
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `PoseChrono_v${safe}_${year}-${month}-${day}_${platform}_T${hours}-${minutes}`;
}

async function createArtifactDir(rootDir, version, platform) {
  await fsp.mkdir(rootDir, { recursive: true });
  const base = formatArtifactBaseName(version, platform);
  for (let index = 1; index < 1000; index += 1) {
    const suffix = String(index).padStart(2, "0");
    const fullName = `${base}_${suffix}`;
    const candidate = path.join(rootDir, fullName);
    try {
      await fsp.mkdir(candidate, { recursive: false });
      return { dirPath: candidate, baseName: fullName };
    } catch (err) {
      if (err && err.code === "EEXIST") {
        continue;
      }
      throw err;
    }
  }
  throw new Error(
    `[release:eagle] Unable to allocate output folder for '${platform}'.`,
  );
}

async function readManifestVersion() {
  const manifestPath = path.join(ROOT, "manifest.json");
  try {
    const raw = await fsp.readFile(manifestPath, "utf8");
    const manifest = JSON.parse(raw);
    const value = manifest?.version;
    if (typeof value === "string" && value.trim()) return value.trim();
  } catch (_) {
    // Fallback below
  }
  return "0.0.0";
}

async function createZipArchive(sourceDir, destinationZipPath) {
  await fsp.mkdir(path.dirname(destinationZipPath), { recursive: true });
  await fsp.rm(destinationZipPath, { force: true });

  if (process.platform === "win32") {
    const sourcePattern = `${path.resolve(sourceDir)}\\*`;
    const command =
      `$ErrorActionPreference='Stop';` +
      `Compress-Archive -Path '${escapePowerShellSingleQuotes(sourcePattern)}' ` +
      `-DestinationPath '${escapePowerShellSingleQuotes(path.resolve(destinationZipPath))}' -Force`;

    const winCandidates = ["powershell.exe", "pwsh.exe"];
    for (const cmd of winCandidates) {
      const result = runCommand(cmd, ["-NoProfile", "-Command", command]);
      if (result.error) continue;
      if (result.status === 0) return;
    }
    throw new Error(
      "Unable to create zip archive on Windows (powershell/pwsh failed).",
    );
  }

  const zipResult = runCommand("zip", ["-r", destinationZipPath, "."], {
    cwd: sourceDir,
  });
  if (zipResult.status !== 0) {
    throw new Error("Unable to create zip archive (zip command failed).");
  }
}

function existsSyncSafe(targetPath) {
  try {
    fs.accessSync(targetPath, fs.constants.F_OK);
    return true;
  } catch (_) {
    return false;
  }
}

// Voir scripts/sync-mobile-web.js : chargés uniquement par apps/mobile/www.
const MOBILE_ONLY_FILES = new Set([
  "js/platform/mobile-adapter.js",
  "js/platform/mobile-ui.js",
  "js/platform/mobile-nas-index.js",
  "js/platform/mobile-nas.js",
  "css/mobile.css",
]);

function toUnixPath(inputPath) {
  return String(inputPath || "").split(path.sep).join("/");
}

async function copyRecursive(src, dest) {
  const relFromRoot = toUnixPath(path.relative(ROOT, src));
  if (relFromRoot === "js/shared" || relFromRoot.startsWith("js/shared/")) {
    return;
  }
  if (relFromRoot === "_fab" || relFromRoot.startsWith("_fab/")) {
    return;
  }
  // Fichiers propres à la version mobile (Android) : jamais dans le plugin Eagle.
  if (MOBILE_ONLY_FILES.has(relFromRoot)) {
    return;
  }

  const stat = await fsp.stat(src);
  if (stat.isDirectory()) {
    await fsp.mkdir(dest, { recursive: true });
    const entries = await fsp.readdir(src);
    for (const entry of entries) {
      const srcEntry = path.join(src, entry);
      const destEntry = path.join(dest, entry);
      await copyRecursive(srcEntry, destEntry);
    }
    return;
  }

  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.copyFile(src, dest);
}

async function listFilesRecursive(baseDir) {
  const out = [];

  async function walk(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        out.push(full);
      }
    }
  }

  await walk(baseDir);
  return out;
}

async function copyDirectoryRaw(srcDir, destDir) {
  const stat = await fsp.stat(srcDir);
  if (!stat.isDirectory()) {
    throw new Error(`[release:eagle] copyDirectoryRaw source is not a directory: ${srcDir}`);
  }

  await fsp.mkdir(destDir, { recursive: true });
  const entries = await fsp.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryRaw(srcPath, destPath);
    } else {
      await fsp.mkdir(path.dirname(destPath), { recursive: true });
      await fsp.copyFile(srcPath, destPath);
    }
  }
}

function bytesToHuman(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function isLockError(err) {
  return !!(
    err &&
    (err.code === "EPERM" || err.code === "EACCES" || err.code === "EBUSY")
  );
}


async function main() {
  const args = new Set(process.argv.slice(2));
  const shouldSyncLatestAlias = args.has("--update-latest");

  runNodeScriptOrThrow("scripts/build-shared-bundle.js");
  runNodeScriptOrThrow("scripts/minify-bundles.js");

  const missing = REQUIRED_ENTRIES.filter(
    (entry) => !existsSyncSafe(path.join(ROOT, entry)),
  );
  if (missing.length > 0) {
    console.error(
      `[release:eagle] Missing required entries: ${missing.join(", ")}`,
    );
    process.exitCode = 1;
    return;
  }

  const version = await readManifestVersion();
  const { dirPath: outDir, baseName } = await createArtifactDir(DIST_ROOT, version, "eagle");

  const copied = [];

  for (const entry of REQUIRED_ENTRIES) {
    const src = path.join(ROOT, entry);
    const dest = path.join(outDir, entry);
    await copyRecursive(src, dest);
    copied.push(entry);
  }

  // Patch manifest.json with production values (overrides dev ID and logo).
  const outManifestPath = path.join(outDir, "manifest.json");
  const outManifestRaw = await fsp.readFile(outManifestPath, "utf8");
  const outManifest = JSON.parse(outManifestRaw);
  Object.assign(outManifest, RELEASE_MANIFEST_OVERRIDES);
  await fsp.writeFile(outManifestPath, JSON.stringify(outManifest, null, 2) + "\n", "utf8");

  for (const entry of OPTIONAL_ENTRIES) {
    const src = path.join(ROOT, entry);
    if (!existsSyncSafe(src)) continue;
    const dest = path.join(outDir, entry);
    await copyRecursive(src, dest);
    copied.push(entry);
  }

  // Copier le relay server local + dépendance ws (nécessaires pour le mode Réseau Local)
  for (const { src: relSrc, dest: relDest } of EXTRA_FILE_COPIES) {
    const srcPath = path.join(ROOT, relSrc);
    if (!existsSyncSafe(srcPath)) { console.warn(`[release:eagle] Extra file not found (skipped): ${relSrc}`); continue; }
    const destPath = path.join(outDir, relDest);
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    await fsp.copyFile(srcPath, destPath);
    copied.push(relSrc);
  }
  for (const { src: relSrc, dest: relDest } of EXTRA_DIR_COPIES) {
    const srcPath = path.join(ROOT, relSrc);
    if (!existsSyncSafe(srcPath)) { console.warn(`[release:eagle] Extra dir not found (skipped): ${relSrc}`); continue; }
    const destPath = path.join(outDir, relDest);
    await copyRecursive(srcPath, destPath);
    copied.push(relSrc);
  }

  // Replace bundles with their minified versions in the dist
  const MINIFIED_OVERRIDES = [
    {
      min: path.join(ROOT, "packages", "shared", "shared.bundle.min.js"),
      dest: path.join(outDir, "packages", "shared", "shared.bundle.js"),
    },
    {
      min: path.join(ROOT, "js", "syncroModule", "syncro.module.min.js"),
      dest: path.join(outDir, "js", "syncroModule", "syncro.module.js"),
    },
    {
      min: path.join(ROOT, "js", "plugin.min.js"),
      dest: path.join(outDir, "js", "plugin.js"),
    },
  ];
  let minifiedCount = 0;
  for (const { min, dest } of MINIFIED_OVERRIDES) {
    if (existsSyncSafe(min)) {
      await fsp.copyFile(min, dest);
      minifiedCount++;
    }
  }
  if (minifiedCount > 0) {
    console.log(`[release:eagle] Replaced ${minifiedCount} bundle(s) with minified versions`);
  }

  let latestAliasSynced = false;
  if (shouldSyncLatestAlias) {
    try {
      await fsp.rm(EAGLE_LATEST_DIR, { recursive: true, force: true });
      await copyDirectoryRaw(outDir, EAGLE_LATEST_DIR);
      latestAliasSynced = true;
    } catch (err) {
      if (!isLockError(err)) throw err;
      console.warn(
        `[release:eagle] Latest alias not updated (folder locked): ${EAGLE_LATEST_DIR}`,
      );
      console.warn(
        "[release:eagle] Close Eagle (or release file locks) then rerun: npm run release:eagle:latest",
      );
    }
  }

  const files = await listFilesRecursive(outDir);
  let totalBytes = 0;
  for (const file of files) {
    const stat = await fsp.stat(file);
    totalBytes += stat.size;
  }
  const primaryZipPath = path.join(DIST_ROOT, `${baseName}.zip`);
  let zipPath = primaryZipPath;
  try {
    await createZipArchive(outDir, zipPath);
  } catch (err) {
    if (!isLockError(err)) throw err;
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    zipPath = path.join(DIST_ROOT, `${baseName}-locked-${ts}.zip`);
    await createZipArchive(outDir, zipPath);
    console.warn(
      `[release:eagle] '${primaryZipPath}' is locked. Using fallback zip: ${zipPath}`,
    );
  }

  console.log("[release:eagle] Build complete");
  console.log(`[release:eagle] Output: ${outDir}`);
  if (shouldSyncLatestAlias && latestAliasSynced) {
    console.log(`[release:eagle] Latest alias updated: ${EAGLE_LATEST_DIR}`);
  }
  console.log(`[release:eagle] Entries copied: ${copied.join(", ")}`);
  console.log(
    `[release:eagle] Files: ${files.length} | Size: ${bytesToHuman(totalBytes)}`,
  );
  console.log(`[release:eagle] Zip: ${zipPath}`);
  console.log(
    "[release:eagle] Import this folder in Eagle: Developer Options > Import Local Project",
  );
}

main().catch((err) => {
  console.error("[release:eagle] Failed:", err);
  process.exitCode = 1;
});

