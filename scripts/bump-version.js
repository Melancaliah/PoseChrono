#!/usr/bin/env node
/* eslint-disable no-console */
const fsp = require("fs/promises");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const FILES = {
  manifest: path.join(ROOT, "manifest.json"),
  desktop: path.join(ROOT, "apps", "desktop", "package.json"),
  tooling: path.join(ROOT, "package.json"),
  mobile: path.join(ROOT, "apps", "mobile", "package.json"),
  mobileLock: path.join(ROOT, "apps", "mobile", "package-lock.json"),
  gradle: path.join(ROOT, "apps", "mobile", "android", "app", "build.gradle"),
};

function isValidSemver(version) {
  return /^\d+\.\d+\.\d+(\.\d+)?$/.test(String(version || "").trim());
}

function bumpSemver(version, kind) {
  const [major, minor, patch] = String(version)
    .split(".")
    .map((n) => Number.parseInt(n, 10));
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) {
    throw new Error(`Invalid version: ${version}`);
  }
  if (kind === "patch") return `${major}.${minor}.${patch + 1}`;
  if (kind === "minor") return `${major}.${minor + 1}.0`;
  if (kind === "major") return `${major + 1}.0.0`;
  throw new Error(`Unknown bump kind: ${kind}`);
}

async function readJson(filePath) {
  const raw = await fsp.readFile(filePath, "utf8");
  return JSON.parse(raw);
}

async function writeJson(filePath, payload) {
  await fsp.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

/**
 * Android : versionName suit la version commune ; versionCode augmente à chaque
 * nouvelle version, sinon Android refuse la mise à jour.
 */
function bumpGradle(source, nextVersion) {
  const name = source.match(/versionName "([^"]+)"/);
  const code = source.match(/versionCode (\d+)/);
  if (!name || !code) throw new Error("build.gradle: versionName/versionCode not found");
  const nextCode = Number(code[1]) + (name[1] === nextVersion ? 0 : 1);
  return {
    source: source
      .replace(code[0], `versionCode ${nextCode}`)
      .replace(name[0], `versionName "${nextVersion}"`),
    summary: `${name[1]} (${code[1]}) -> ${nextVersion} (${nextCode})`,
  };
}

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.log("Usage:");
    console.log("  node scripts/bump-version.js <x.y.z>");
    console.log("  node scripts/bump-version.js patch|minor|major");
    process.exitCode = 1;
    return;
  }

  const manifest = await readJson(FILES.manifest);
  const desktop = await readJson(FILES.desktop);
  const tooling = await readJson(FILES.tooling);
  const mobile = await readJson(FILES.mobile);
  const mobileLock = await readJson(FILES.mobileLock);
  const gradleSource = await fsp.readFile(FILES.gradle, "utf8");

  const current = String(manifest.version || "").trim();
  const currentDesktop = String(desktop.version || "").trim();
  const currentTooling = String(tooling.version || "").trim();
  if (!isValidSemver(current)) {
    throw new Error(`manifest.json has invalid version: "${current}"`);
  }

  let nextVersion = arg.trim();
  if (["patch", "minor", "major"].includes(nextVersion)) {
    nextVersion = bumpSemver(current, nextVersion);
  }

  if (!isValidSemver(nextVersion)) {
    throw new Error(`Invalid target version: "${nextVersion}"`);
  }

  const gradle = bumpGradle(gradleSource, nextVersion);
  const currentMobile = String(mobile.version || "").trim();
  manifest.version = nextVersion;
  desktop.version = nextVersion;
  tooling.version = nextVersion;
  mobile.version = nextVersion;
  mobileLock.version = nextVersion;
  mobileLock.packages[""].version = nextVersion;

  await writeJson(FILES.manifest, manifest);
  await writeJson(FILES.desktop, desktop);
  await writeJson(FILES.tooling, tooling);
  await writeJson(FILES.mobile, mobile);
  await writeJson(FILES.mobileLock, mobileLock);
  await fsp.writeFile(FILES.gradle, gradle.source, "utf8");

  console.log(`[bump-version] manifest.json: ${current} -> ${nextVersion}`);
  console.log(`[bump-version] apps/desktop/package.json: ${currentDesktop} -> ${nextVersion}`);
  console.log(`[bump-version] package.json: ${currentTooling} -> ${nextVersion}`);
  console.log(`[bump-version] apps/mobile/package.json: ${currentMobile} -> ${nextVersion}`);
  console.log(`[bump-version] Android (versionCode): ${gradle.summary}`);
}

main().catch((err) => {
  console.error("[bump-version] Failed:", err.message || err);
  process.exitCode = 1;
});
