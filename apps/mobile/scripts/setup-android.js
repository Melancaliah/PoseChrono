#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Installe le code natif de PoseChrono dans le projet Android généré par
 * Capacitor (apps/mobile/android, créé par `npx cap add android`).
 *
 *  1. copie native/android/PoseChronoMediaPlugin.java à côté de MainActivity
 *     (en reprenant le package de MainActivity) ;
 *  2. enregistre le plugin dans MainActivity (registerPlugin avant
 *     super.onCreate, comme le demande la documentation Capacitor).
 *
 * Idempotent : peut être relancé après chaque `cap sync` (npm run android:sync
 * le fait). Ne télécharge rien.
 */
const fs = require("fs");
const path = require("path");

const MOBILE_ROOT = path.resolve(__dirname, "..");
const ANDROID_DIR = path.join(MOBILE_ROOT, "android");
const JAVA_ROOT = path.join(ANDROID_DIR, "app", "src", "main", "java");
const PLUGIN_SOURCE = path.join(MOBILE_ROOT, "native", "android", "PoseChronoMediaPlugin.java");
const PLUGIN_CLASS = "PoseChronoMediaPlugin";
const REGISTER_LINE = `registerPlugin(${PLUGIN_CLASS}.class);`;

function fail(message) {
  console.error(`[mobile:setup-android] ${message}`);
  process.exit(1);
}

function findFile(dir, fileName) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(full, fileName);
      if (found) return found;
    } else if (entry.name === fileName) {
      return full;
    }
  }
  return null;
}

function main() {
  if (!fs.existsSync(ANDROID_DIR)) {
    fail("android/ folder missing: run `npm run android:add` first.");
  }
  if (!fs.existsSync(PLUGIN_SOURCE)) fail(`missing ${PLUGIN_SOURCE}`);

  const mainActivityPath = findFile(JAVA_ROOT, "MainActivity.java");
  if (!mainActivityPath) {
    fail(`MainActivity.java not found under ${JAVA_ROOT} (Kotlin template not supported).`);
  }
  const mainActivity = fs.readFileSync(mainActivityPath, "utf8");
  const packageMatch = mainActivity.match(/^\s*package\s+([\w.]+)\s*;/m);
  if (!packageMatch) fail("cannot read the package of MainActivity.java");
  const packageName = packageMatch[1];

  // 1. Plugin, dans le package de MainActivity.
  const pluginSource = fs
    .readFileSync(PLUGIN_SOURCE, "utf8")
    .replace(/^\s*package\s+[\w.]+\s*;/m, `package ${packageName};`);
  const pluginTarget = path.join(path.dirname(mainActivityPath), `${PLUGIN_CLASS}.java`);
  const previous = fs.existsSync(pluginTarget) ? fs.readFileSync(pluginTarget, "utf8") : null;
  if (previous !== pluginSource) {
    fs.writeFileSync(pluginTarget, pluginSource, "utf8");
    console.log(`[mobile:setup-android] ${previous === null ? "Added" : "Updated"} ${path.relative(MOBILE_ROOT, pluginTarget)}`);
  }

  // 2. Enregistrement dans MainActivity.
  if (mainActivity.includes(REGISTER_LINE)) {
    console.log("[mobile:setup-android] MainActivity already registers the plugin.");
    return;
  }

  let patched = null;
  const superOnCreate = /^(\s*)super\.onCreate\(\s*savedInstanceState\s*\)\s*;/m;
  if (superOnCreate.test(mainActivity)) {
    patched = mainActivity.replace(
      superOnCreate,
      (line, indent) => `${indent}${REGISTER_LINE}\n${line}`,
    );
  } else {
    // Modèle minimal : « public class MainActivity extends BridgeActivity {} ».
    const emptyClass = /public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{\s*\}/;
    if (!emptyClass.test(mainActivity)) {
      fail(
        "unexpected MainActivity.java: add `" +
          REGISTER_LINE +
          "` just before `super.onCreate(savedInstanceState);` by hand.",
      );
    }
    patched = mainActivity.replace(
      emptyClass,
      [
        "public class MainActivity extends BridgeActivity {",
        "    @Override",
        "    public void onCreate(Bundle savedInstanceState) {",
        `        ${REGISTER_LINE}`,
        "        super.onCreate(savedInstanceState);",
        "    }",
        "}",
      ].join("\n"),
    );
    if (!/import\s+android\.os\.Bundle\s*;/.test(patched)) {
      patched = patched.replace(
        /^(\s*package\s+[\w.]+\s*;\s*\n)/m,
        `$1import android.os.Bundle;\n`,
      );
    }
  }

  fs.writeFileSync(mainActivityPath, patched, "utf8");
  console.log(`[mobile:setup-android] Registered ${PLUGIN_CLASS} in ${path.relative(MOBILE_ROOT, mainActivityPath)}`);
}

main();
