#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Copie l'APK signé produit par Android Studio (Build → Generate Signed App
 * Bundle or APK → release) dans dist/android, sous son nom de publication :
 * PoseChrono_v<version>_androidMobile.apk
 *
 * Usage : npm run android:package
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const RELEASE_DIR = path.join(ROOT, "apps", "mobile", "android", "app", "release");
const OUT_DIR = path.join(ROOT, "dist", "android");

function fail(message) {
  console.error(`[mobile:package-apk] ${message}`);
  process.exit(1);
}

const apkPath = path.join(RELEASE_DIR, "app-release.apk");
const metadataPath = path.join(RELEASE_DIR, "output-metadata.json");
if (!fs.existsSync(apkPath) || !fs.existsSync(metadataPath)) {
  fail("APK signé introuvable : le créer d'abord dans Android Studio (variante release).");
}

const element = JSON.parse(fs.readFileSync(metadataPath, "utf8")).elements?.[0];
const version = String(element?.versionName || "");
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`versionName inattendu : "${version}"`);

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
if (manifest.version !== version) {
  console.warn(
    `[mobile:package-apk] Attention : APK en ${version}, projet en ${manifest.version} (android/app/build.gradle à jour ?)`,
  );
}

const apk = fs.readFileSync(apkPath);
const outPath = path.join(OUT_DIR, `PoseChrono_v${version}_androidMobile.apk`);
if (fs.existsSync(outPath) && !fs.readFileSync(outPath).equals(apk)) {
  fail(
    `${outPath} existe déjà avec un contenu différent. Augmenter la version, ou supprimer ce fichier s'il n'a pas été publié.`,
  );
}
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(outPath, apk);
console.log(`[mobile:package-apk] ${outPath}`);
console.log(`[mobile:package-apk] versionCode ${element.versionCode} | ${(apk.length / 1048576).toFixed(1)} Mo`);
console.log(`[mobile:package-apk] sha256 ${crypto.createHash("sha256").update(apk).digest("hex")}`);
