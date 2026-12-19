/* eslint-disable no-console */
const fs = require("fs");
const path = require("path");

/** Version Windows à 4 nombres ("1.2.0" -> "1.2.0.0"). */
function toWindowsFileVersion(version) {
  const parts = String(version || "")
    .split(/[.+-]/)
    .map((n) => Number.parseInt(n, 10))
    .filter((n) => Number.isInteger(n) && n >= 0)
    .slice(0, 4);
  while (parts.length < 4) parts.push(0);
  return parts.join(".");
}

module.exports = async function afterPack(context) {
  if (process.platform !== "win32") return;

  const packager = context && context.packager;
  const appInfo = packager && packager.appInfo;
  const projectDir = packager && packager.projectDir;
  const appOutDir = context && context.appOutDir;
  const productFilename = appInfo && appInfo.productFilename;

  if (!projectDir || !appOutDir || !productFilename) return;

  const iconPath = path.join(projectDir, "build", "icon.ico");
  const exePath = path.join(appOutDir, `${productFilename}.exe`);

  if (!fs.existsSync(iconPath)) {
    console.warn(`[afterPack] icon not found: ${iconPath}`);
    return;
  }
  if (!fs.existsSync(exePath)) {
    console.warn(`[afterPack] exe not found: ${exePath}`);
    return;
  }

  // signAndEditExecutable=false (build non signé) : electron-builder ne
  // renseigne pas les informations de l'exécutable, qui gardait celles
  // d'Electron ("Electron", "GitHub, Inc.", version d'Electron) dans les
  // propriétés du fichier et le Gestionnaire des tâches. On les écrit ici.
  const productName = String((appInfo && appInfo.productName) || productFilename);
  const version = String((appInfo && appInfo.version) || "0.0.0");
  const companyName = String((appInfo && appInfo.companyName) || productName);
  const copyright = String(
    (appInfo && appInfo.copyright) || `Copyright (c) ${companyName}`,
  );
  const fileVersion = toWindowsFileVersion(version);

  const rcedit = require("rcedit");
  await rcedit(exePath, {
    icon: iconPath,
    "file-version": fileVersion,
    "product-version": fileVersion,
    "version-string": {
      ProductName: productName,
      FileDescription: productName,
      CompanyName: companyName,
      LegalCopyright: copyright,
      InternalName: productFilename,
      OriginalFilename: `${productFilename}.exe`,
    },
  });
  console.log(
    `[afterPack] Updated executable icon and version info (${productName} ${fileVersion}): ${exePath}`,
  );
};
