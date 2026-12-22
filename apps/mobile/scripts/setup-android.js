#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Installe le code natif de PoseChrono dans le projet Android généré par
 * Capacitor (apps/mobile/android, créé par `npx cap add android`).
 *
 *  1. copie les plugins de native/android (*Plugin.java) à côté de MainActivity
 *     (en reprenant le package de MainActivity) ;
 *  2. enregistre chaque plugin dans MainActivity (registerPlugin avant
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
const PLUGINS_DIR = path.join(MOBILE_ROOT, "native", "android");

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

function installPlugin(pluginClass, mainActivityPath, packageName) {
  const source = fs
    .readFileSync(path.join(PLUGINS_DIR, `${pluginClass}.java`), "utf8")
    .replace(/^\s*package\s+[\w.]+\s*;/m, `package ${packageName};`);
  const target = path.join(path.dirname(mainActivityPath), `${pluginClass}.java`);
  const previous = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
  if (previous !== source) {
    fs.writeFileSync(target, source, "utf8");
    console.log(
      `[mobile:setup-android] ${previous === null ? "Added" : "Updated"} ${path.relative(MOBILE_ROOT, target)}`,
    );
  }

  const registerLine = `registerPlugin(${pluginClass}.class);`;
  const mainActivity = fs.readFileSync(mainActivityPath, "utf8");
  if (mainActivity.includes(registerLine)) return;

  let patched = null;
  const superOnCreate = /^([ \t]*)super\.onCreate\(\s*savedInstanceState\s*\)\s*;/m;
  const emptyClass = /public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{\s*\}/;
  if (superOnCreate.test(mainActivity)) {
    patched = mainActivity.replace(
      superOnCreate,
      (line, indent) => `${indent}${registerLine}\n${line}`,
    );
  } else if (emptyClass.test(mainActivity)) {
    patched = mainActivity.replace(
      emptyClass,
      [
        "public class MainActivity extends BridgeActivity {",
        "    @Override",
        "    public void onCreate(Bundle savedInstanceState) {",
        `        ${registerLine}`,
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
  } else {
    fail(
      `unexpected MainActivity.java: add \`${registerLine}\` just before \`super.onCreate(savedInstanceState);\` by hand.`,
    );
  }
  fs.writeFileSync(mainActivityPath, patched, "utf8");
  console.log(`[mobile:setup-android] Registered ${pluginClass}`);
}

function main() {
  if (!fs.existsSync(ANDROID_DIR)) {
    fail("android/ folder missing: run `npm run android:add` first.");
  }
  const mainActivityPath = findFile(JAVA_ROOT, "MainActivity.java");
  if (!mainActivityPath) {
    fail(`MainActivity.java not found under ${JAVA_ROOT} (Kotlin template not supported).`);
  }
  const packageMatch = fs
    .readFileSync(mainActivityPath, "utf8")
    .match(/^\s*package\s+([\w.]+)\s*;/m);
  if (!packageMatch) fail("cannot read the package of MainActivity.java");

  const plugins = fs
    .readdirSync(PLUGINS_DIR)
    .filter((name) => name.endsWith("Plugin.java"))
    .map((name) => path.basename(name, ".java"));
  if (!plugins.length) fail(`no plugin found in ${PLUGINS_DIR}`);
  for (const pluginClass of plugins) installPlugin(pluginClass, mainActivityPath, packageMatch[1]);
  console.log(`[mobile:setup-android] Plugins ready: ${plugins.join(", ")}`);
}

main();
