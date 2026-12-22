#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Petit serveur statique (sans dépendance) pour tester la version mobile dans
 * un navigateur de bureau, avant toute compilation Android :
 *
 *   npm run mobile:preview          (synchronise www/ puis sert le dossier)
 *   node scripts/serve-mobile-preview.js [--port 5180]
 *
 * Ouvrir ensuite http://127.0.0.1:5180/ et activer la vue « appareil mobile »
 * des outils de développement (Ctrl+Maj+M dans Chrome/Edge). Paramètre
 * facultatif : ?formFactor=phone ou ?formFactor=tablet pour forcer le format.
 *
 * N'écoute que sur 127.0.0.1 (pas d'exposition sur le réseau local).
 */
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const WEB_DIR = path.join(ROOT, "apps", "mobile", "www");

function readPortArg() {
  const idx = process.argv.indexOf("--port");
  const raw = idx >= 0 ? process.argv[idx + 1] : process.env.PORT;
  const port = Number(raw);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 5180;
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Cache-Control": "no-store", ...headers });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    send(res, 405, "Method Not Allowed");
    return;
  }
  let pathname = "/";
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
  } catch (_) {
    send(res, 400, "Bad Request");
    return;
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const filePath = path.resolve(WEB_DIR, `.${pathname}`);
  const relative = path.relative(WEB_DIR, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    send(res, 403, "Forbidden");
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      send(res, 404, "Not Found");
      return;
    }
    const type = MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Cache-Control": "no-store",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });
});

if (!fs.existsSync(path.join(WEB_DIR, "index.html"))) {
  console.error(
    "[mobile:preview] apps/mobile/www/index.html missing: run `npm run mobile:sync-web` first.",
  );
  process.exit(1);
}

const port = readPortArg();
server.listen(port, "127.0.0.1", () => {
  console.log(`[mobile:preview] Serving ${WEB_DIR}`);
  console.log(`[mobile:preview] http://127.0.0.1:${port}/  (Ctrl+C to stop)`);
});
