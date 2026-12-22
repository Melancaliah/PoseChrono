import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import vm from "vm";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const { transformIndexHtml, isExcludedSourcePath } = require(
  "../../../scripts/sync-mobile-web.js",
);

/**
 * Exécute platform-api.js puis mobile-adapter.js dans un faux navigateur.
 * @param {object} options
 * @param {boolean} [options.marked]  balise <script data-posechrono-mobile="1">
 * @param {object}  [options.capacitor] faux window.Capacitor (mode natif)
 * @param {object}  [options.screen]  dimensions d'écran (dp)
 */
function loadAdapter({ marked = true, capacitor = null, screen = { width: 360, height: 780 } } = {}) {
  const classes = () => {
    const set = new Set();
    return {
      add: (...c) => c.forEach((x) => set.add(x)),
      remove: (...c) => c.forEach((x) => set.delete(x)),
      toggle: (c, force) => (force ? set.add(c) : set.delete(c)),
      contains: (c) => set.has(c),
      toString: () => [...set].join(" "),
    };
  };
  const storage = new Map();
  const listeners = {};
  const fakeWindow = {
    screen,
    innerWidth: screen.width,
    innerHeight: screen.height,
    location: { search: "", href: "http://localhost/" },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    addEventListener: (name, cb) => {
      (listeners[name] = listeners[name] || []).push(cb);
    },
    dispatchEvent: () => true,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    URL,
    URLSearchParams,
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    console,
  };
  if (capacitor) fakeWindow.Capacitor = capacitor;
  fakeWindow.document = {
    currentScript: { dataset: marked ? { posechronoMobile: "1" } : {} },
    documentElement: { classList: classes() },
    body: { classList: classes() },
    readyState: "complete",
    addEventListener: () => {},
  };
  fakeWindow.window = fakeWindow;
  fakeWindow.globalThis = fakeWindow;
  const context = vm.createContext(fakeWindow);
  for (const rel of ["js/platform/platform-api.js", "js/platform/mobile-adapter.js"]) {
    const file = resolve(ROOT, rel);
    vm.runInContext(readFileSync(file, "utf8"), context, { filename: file });
  }
  return { win: fakeWindow, storage };
}

describe("scripts/sync-mobile-web.js", () => {
  const html = readFileSync(resolve(ROOT, "index.html"), "utf8");

  it("remplace l'adaptateur Eagle par l'adaptateur mobile et ajoute mobile.css", () => {
    const out = transformIndexHtml(html);
    expect(out).not.toContain('src="js/platform/eagle-adapter.js"');
    expect(out).toContain(
      '<script src="js/platform/mobile-adapter.js" data-posechrono-mobile="1"></script>',
    );
    expect(out).toContain('<link rel="stylesheet" href="css/mobile.css" />');
    expect(transformIndexHtml(html, "abc123")).toContain('data-locales-id="abc123"');
    expect(out).toMatch(/name="viewport"\s+content="[^"]*viewport-fit=cover/);
    // L'adaptateur mobile doit être chargé avant plugin.js.
    expect(out.indexOf("mobile-adapter.js")).toBeLessThan(out.indexOf('src="js/plugin.js"'));
  });

  it("charge l'interface mobile après plugin.js", () => {
    const out = transformIndexHtml(html);
    expect(out.indexOf("js/platform/mobile-ui.js")).toBeGreaterThan(
      out.indexOf('src="js/plugin.js"'),
    );
    expect(html).not.toContain("mobile-ui.js");
  });

  it("échoue si un repère attendu a disparu", () => {
    expect(() => transformIndexHtml("<html></html>")).toThrow(/eagle-adapter/);
  });

  it("n'embarque ni le module de dessin, ni les copies minifiées", () => {
    expect(isExcludedSourcePath("js/draw.bundle.js")).toBe(true);
    expect(isExcludedSourcePath("js/draw/canvas.js")).toBe(true);
    expect(isExcludedSourcePath("js/plugin.min.js")).toBe(true);
    expect(isExcludedSourcePath("js/plugin.js")).toBe(false);
    expect(isExcludedSourcePath("js/platform/mobile-adapter.js")).toBe(false);
  });

  it("ne touche pas l'index.html racine (Eagle)", () => {
    expect(html).toContain('<script src="js/platform/eagle-adapter.js"></script>');
    expect(html).not.toContain("mobile-adapter.js");
    expect(html).not.toContain("css/mobile.css");
  });
});

describe("js/platform/mobile-ui.js", () => {
  const code = readFileSync(resolve(ROOT, "js/platform/mobile-ui.js"), "utf8");
  const load = (poseChronoMobile) => {
    const win = {
      poseChronoMobile,
      document: {
        readyState: "loading",
        addEventListener: () => {},
        querySelector: () => null,
      },
    };
    win.window = win;
    vm.runInContext(code, vm.createContext(win));
    return win.PoseChronoMobileUi;
  };

  it("ne fait rien hors de la version mobile", () => {
    expect(load(undefined)).toBeUndefined();
  });

  it("reconnaît un glissement, pas un appui, un geste vertical ou lent", () => {
    const { resolveSwipe } = load({ platform: "mobile" });
    expect(resolveSwipe(-120, 10, 200)).toBe("next");
    expect(resolveSwipe(120, -10, 200)).toBe("previous");
    expect(resolveSwipe(-20, 0, 100)).toBe("");
    expect(resolveSwipe(-80, 200, 200)).toBe("");
    expect(resolveSwipe(-120, 0, 2000)).toBe("");
  });

  it("règle un nombre finement au début, plus vite au loin", () => {
    const { scrubUnits } = load({ platform: "mobile" });
    expect(scrubUnits(5)).toBe(0);
    expect(scrubUnits(14)).toBe(1);
    expect(scrubUnits(-14)).toBe(-1);
    expect(scrubUnits(300)).toBeGreaterThan(40);
  });

  it("signale une version plus récente seulement si elle a un APK", () => {
    const { findUpdate } = load({ platform: "mobile" });
    const base = "https://github.com/Melancaliah/PoseChrono/releases/download/";
    const release = (tag_name, ...names) => ({
      tag_name,
      assets: names.map((n) => ({ browser_download_url: n.startsWith("http") ? n : base + n })),
    });
    expect(findUpdate(release("1.10.0", "a.exe", "b.apk"), "1.9.3")).toEqual({
      version: "1.10.0",
      url: `${base}b.apk`,
    });
    expect(findUpdate(release("v1.3.0", "b.apk"), "1.2.0")?.version).toBe("1.3.0");
    expect(findUpdate(release("1.3.0", "a.exe", "b.zip"), "1.2.0")).toBeNull();
    expect(findUpdate(release("1.2.0", "b.apk"), "1.2.0")).toBeNull();
    expect(findUpdate(release("1.1.9", "b.apk"), "1.2.0")).toBeNull();
    expect(findUpdate(release("1.3.0", "https://exemple.test/b.apk"), "1.2.0")).toBeNull();
    expect(findUpdate({ ...release("1.3.0", "b.apk"), prerelease: true }, "1.2.0")).toBeNull();
    expect(findUpdate(release("1.3.0", "b.apk"), "")).toBeNull();
    expect(findUpdate({ message: "rate limit" }, "1.2.0")).toBeNull();
  });

  it("zoome autour du point touché, sans passer sous la taille d'origine", () => {
    const { zoomView } = load({ platform: "mobile" });
    const center = { x: 100, y: 200 };
    const point = { x: 150, y: 260 };
    const view = zoomView({ scale: 1, x: 0, y: 0 }, 2, point, point, center);
    expect(view).toEqual({ scale: 2, x: -50, y: -60 });
    const small = zoomView({ scale: 1, x: 0, y: 0 }, 0.4, point, point, center);
    expect(small.scale).toBe(1);
    expect(zoomView(view, 50, point, point, center).scale).toBe(6);
  });
});

describe("NAS (WebDAV)", () => {
  const read = (rel) => readFileSync(resolve(ROOT, rel), "utf8");

  it("complète l'adresse saisie", () => {
    const win = { poseChronoMobile: { platform: "mobile" }, document: {}, URL };
    win.window = win;
    vm.runInContext(read("js/platform/mobile-nas.js"), vm.createContext(win));
    const { normalizeNasUrl } = win.PoseChronoMobileNas;
    expect(normalizeNasUrl(" mon-nas ")).toBe("http://mon-nas:5005/");
    expect(normalizeNasUrl("192.0.2.10:8080")).toBe("http://192.0.2.10:8080/");
    expect(normalizeNasUrl("https://nas.test:5006/dav")).toBe("https://nas.test:5006/dav");
    expect(normalizeNasUrl("http://moi:secret@nas.test/")).toBe("http://nas.test/");
    expect(normalizeNasUrl("ftp://nas.test")).toBe("");
    expect(normalizeNasUrl("")).toBe("");
  });

  describe("index", () => {
    const load = () => {
      const win = { poseChronoMobile: { platform: "mobile" }, location: { href: "http://localhost/" }, URL };
      win.window = win;
      vm.runInContext(read("js/platform/mobile-nas-index.js"), vm.createContext(win));
      return win.PoseChronoNasIndex;
    };
    const plain = (value) => JSON.parse(JSON.stringify(value));

    it("lit les fiches Eagle : corbeille, formats, fiches abîmées", () => {
      const { compactEagleItem } = load();
      const raw = { id: "A", name: "Pose", ext: "JPG", size: 5, folders: ["f"], tags: ["t", 3] };
      expect(plain(compactEagleItem(raw, "A", 9))).toEqual({
        i: "A", m: 9, n: "Pose", e: "JPG", s: 5, f: ["f"], t: ["t"],
      });
      expect(plain(compactEagleItem({ ...raw, isDeleted: true }, "A", 9))).toEqual({ i: "A", m: 9, x: 1 });
      expect(compactEagleItem({ ...raw, ext: "psd" }, "A", 9).x).toBe(1);
      expect(compactEagleItem(null, "A", 9)).toBeNull();
      expect(compactEagleItem(raw, "B", 9)).toBeNull();
    });

    it("ne relit que les fiches nouvelles ou modifiées", () => {
      const { diffEagle } = load();
      const items = [{ i: "A", m: 1 }, { i: "B", m: 1 }, { i: "C", m: 1 }];
      const { kept, toRead } = diffEagle(items, { A: 1, B: 2, D: 1, all: 3 });
      expect(kept.map((i) => i.i)).toEqual(["A"]);
      expect(plain(toRead)).toEqual(["B", "D"]);
    });

    it("filtre par dossiers (sous-dossiers compris) et par tags, masque les dossiers protégés", () => {
      const { readEagleFolders, selectItems, countFolders } = load();
      const tree = readEagleFolders({
        folders: [
          { id: "p", name: "Poses", children: [{ id: "m", name: "Mains" }] },
          { id: "s", name: "Privé", password: "x", children: [{ id: "s2", name: "Enfant" }] },
        ],
      });
      const item = (i, f, t = []) => ({ i, m: 1, n: i, e: "jpg", f, t });
      const index = {
        kind: "eagle",
        ...tree,
        items: [item("1", ["p"]), item("2", ["m"], ["nu"]), item("3", []), item("4", ["s2"], ["nu"]), { i: "5", m: 1, x: 1 }],
      };
      const ids = (selection) => plain(selectItems(index, selection).map((i) => i.i));
      expect(ids()).toEqual(["1", "2", "3"]);
      expect(ids({ folders: ["p"] })).toEqual(["1", "2"]);
      expect(ids({ folders: ["m"] })).toEqual(["2"]);
      expect(ids({ tags: ["nu"] })).toEqual(["2"]);
      expect(ids({ folders: ["p"], tags: ["autre"] })).toEqual([]);
      expect(ids({ excludedFolders: ["p"] })).toEqual(["3"]);
      expect(ids({ excludedTags: ["nu"] })).toEqual(["1", "3"]);
      expect(ids({ folders: ["p"], excludedFolders: ["m"] })).toEqual(["1"]);
      expect(countFolders(tree.folders, selectItems(index)).get("p")).toBe(2);
    });

    it("propose les sous-dossiers d'un dossier ordinaire", () => {
      const { getFolders, selectItems } = load();
      const index = { kind: "folder", items: [{ p: "a.jpg" }, { p: "x/b.jpg" }, { p: "x/y/c.jpg" }] };
      expect(plain(getFolders(index))).toEqual([
        { id: "x", name: "x", children: [{ id: "x/y", name: "y", children: [] }] },
      ]);
      const paths = (selection) => plain(selectItems(index, selection).map((i) => i.p));
      expect(paths({ folders: ["x"], excludedFolders: ["x/y"] })).toEqual(["x/b.jpg"]);
      expect(paths({ excludedFolders: ["x"] })).toEqual(["a.jpg"]);
    });

    it("construit les adresses d'images", () => {
      const { toMediaItem, describe: describeSource } = load();
      const eagle = describeSource("eagle", "a b/Modèles #1.library");
      expect(eagle.name).toBe("Modèles #1");
      const item = toMediaItem(eagle, { i: "ID1", m: 7, n: "50% & é", e: "HEIC", s: 3, f: [], t: [] });
      const url = new URL(item.filePath);
      expect(url.pathname).toBe("/_posechrono_nas_");
      expect(url.searchParams.get("path")).toBe("a b/Modèles #1.library/images/ID1.info/50% & é.HEIC");
      expect(item.ext).toBe("jpg");
      expect(new URL(item.thumbnailURL).searchParams.get("size")).toBe("512");
      const folder = toMediaItem(describeSource("folder", "photos"), { p: "été/x.y.jpeg", s: 1 });
      expect([folder.name, folder.ext]).toEqual(["x.y", "jpg"]);
      expect(folder.id).not.toBe(item.id);
    });
  });

  it("ne sait que lister et lire : aucune requête d'écriture", () => {
    const java = read("apps/mobile/native/android/PoseChronoNasPlugin.java");
    const code = java.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const verbs = [...code.matchAll(/\.method\(\s*"([A-Z]+)"/g)].map((m) => m[1]);
    expect(verbs.length).toBeGreaterThan(0);
    expect(verbs.every((verb) => verb === "PROPFIND")).toBe(true);
    // (file.delete() ne concerne que le cache de l'appareil.)
    expect(code).not.toMatch(/\.(put|post|patch|delete)\(\s*(RequestBody|body)/);
    expect(code).not.toMatch(/(builder|request\([^)]*\)|Builder\(\))\s*\.(put|post|patch|delete)\(/);
    expect(code).not.toMatch(/"(PUT|POST|PATCH|DELETE|MOVE|COPY|MKCOL|PROPPATCH|LOCK)"/);
    expect(code).not.toMatch(/HttpURLConnection|getOutputStream/);
  });

  it("n'écrit pas les appels natifs (donc le mot de passe) dans le journal", () => {
    expect(JSON.parse(read("apps/mobile/capacitor.config.json")).loggingBehavior).toBe("none");
  });

  it("garde les accès au NAS hors des sauvegardes Android", () => {
    const res = "apps/mobile/android/app/src/main/";
    expect(read(`${res}AndroidManifest.xml`)).toContain("@xml/data_extraction_rules");
    const rules = read(`${res}res/xml/data_extraction_rules.xml`);
    expect(rules.match(/posechrono_nas\.xml/g)).toHaveLength(2);
  });
});

describe("js/platform/mobile-adapter.js", () => {
  it("ne fait rien hors de la version mobile", () => {
    const { win } = loadAdapter({ marked: false });
    expect(win.poseChronoMobile).toBeUndefined();
    expect(win.getPoseChronoPlatform().name).toBe("fallback");
  });

  it("aperçu navigateur : runtime mobile, téléphone si petit côté < 600 dp", () => {
    const { win } = loadAdapter({ screen: { width: 412, height: 915 } });
    expect(win.poseChronoMobile.platform).toBe("mobile");
    expect(win.poseChronoMobile.native).toBe(false);
    expect(win.poseChronoMobile.formFactor).toBe("phone");
    expect(win.poseChronoMobile.drawingEnabled).toBe(false);
    const platform = win.getPoseChronoPlatform();
    expect(platform.name).toBe("mobile");
    expect(platform.capabilities.tags).toBe(false);
    expect(platform.capabilities.revealEagle).toBe(false);
    expect(String(win.document.documentElement.classList)).toContain("pc-mobile-phone");
  });

  it("tablette si petit côté >= 600 dp (paysage compris)", () => {
    const { win } = loadAdapter({ screen: { width: 1280, height: 800 } });
    expect(win.poseChronoMobile.formFactor).toBe("tablet");
    expect(win.poseChronoMobile.orientation).toBe("landscape");
  });

  it("natif : dossiers mémorisés, URL absolues, fichiers non médias ignorés", async () => {
    const calls = [];
    const capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => "android",
      convertFileSrc: (uri) => `/_capacitor_content_/${encodeURIComponent(uri)}`,
      Plugins: {
        PoseChronoMedia: {
          pickFolder: async () => {
            calls.push("pickFolder");
            return { canceled: false, uri: "content://tree/a", name: "Refs", displayPath: "Pictures/Refs" };
          },
          listFolder: async ({ uri }) => {
            calls.push(`listFolder:${uri}`);
            return {
              files: [
                { uri: "content://doc/1", name: "b.JPEG", mime: "image/jpeg" },
                { uri: "content://doc/2", name: "a.png", mime: "image/png" },
                { uri: "content://doc/3", name: "notes.txt", mime: "text/plain" },
                { uri: "content://doc/4", name: "sans-extension", mime: "image/webp" },
                { uri: "content://doc/5", name: "c.HEIC", mime: "image/heic" },
              ],
            };
          },
          releaseAccess: async ({ uri }) => calls.push(`release:${uri}`),
          setKeepAwake: async ({ enabled }) => calls.push(`keepAwake:${enabled}`),
        },
        App: { addListener: () => ({}), getInfo: async () => ({ version: "9.9.9" }) },
      },
    };
    const { win, storage } = loadAdapter({ capacitor, screen: { width: 800, height: 1280 } });
    const platform = win.getPoseChronoPlatform();
    expect(win.poseChronoMobile.native).toBe(true);
    expect(win.poseChronoMobile.formFactor).toBe("tablet");

    const folders = await platform.folder.browseAndAdd();
    expect(folders).toHaveLength(1);
    expect(folders[0].path).toBe("Pictures/Refs");
    expect(JSON.parse(storage.get("posechrono-mobile-media-sources-v1")).folders[0].uri).toBe(
      "content://tree/a",
    );

    const items = await platform.item.getSelected();
    expect(items.map((i) => i.fileName)).toEqual(["a.png", "b.JPEG", "c.HEIC", "sans-extension"]);
    expect(items.map((i) => i.ext)).toEqual(["png", "jpg", "jpg", "webp"]);
    for (const item of items) {
      // HEIC : converti par le plugin natif ; les autres sont lus directement.
      const prefix = item.fileName === "c.HEIC" ? "_posechrono_image_?uri=" : "_capacitor_content_/";
      expect(item.filePath.startsWith(`http://localhost/${prefix}`)).toBe(true);
      const thumb = new URL(item.thumbnailURL);
      expect(thumb.pathname).toBe("/_posechrono_image_");
      expect(thumb.searchParams.get("uri")).toBe(item.mobileUri);
      expect(Number(thumb.searchParams.get("size"))).toBeGreaterThan(0);
      expect(item.folderId).toBe(folders[0].id);
    }
    expect(await platform.item.getById(items[0].id)).toEqual(items[0]);

    // Lecture seule : jamais de suppression.
    expect(await platform.item.moveToTrash([items[0].id])).toBe(false);

    await platform.screen.setKeepAwake(true);
    await platform.screen.setKeepAwake(true); // idempotent
    await platform.screen.setKeepAwake(false);

    await platform.folder.removeFolder(folders[0].id);
    expect(await platform.folder.getSelected()).toEqual([]);
    expect(calls).toEqual([
      "pickFolder",
      "listFolder:content://tree/a",
      "keepAwake:true",
      "keepAwake:false",
      "release:content://tree/a",
    ]);
  });
});
