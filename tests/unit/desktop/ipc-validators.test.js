import { describe, it, expect } from "vitest";
import path from "path";

// Charger le module CommonJS via createRequire
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const validators = require("../../../apps/desktop/src/ipc-validators.js");

const {
  isPathAllowed,
  isValidStorageKey,
  sanitizeDialogOptions,
  isAllowedUpdateUrl,
  filterAllowedPaths,
  ALLOWED_MESSAGEBOX_KEYS,
  ALLOWED_OPEN_DIALOG_KEYS,
  ALLOWED_SAVE_DIALOG_KEYS,
} = validators;

describe("ipc-validators", () => {
  describe("isPathAllowed", () => {
    const allowedRoots = ["/home/user/data", "/media/photos"];

    it("devrait accepter un path sous un root autorisé", () => {
      expect(isPathAllowed("/home/user/data/file.txt", allowedRoots)).toBe(true);
      expect(isPathAllowed("/home/user/data/sub/deep/file.txt", allowedRoots)).toBe(true);
      expect(isPathAllowed("/media/photos/img.jpg", allowedRoots)).toBe(true);
    });

    it("devrait accepter le root lui-même", () => {
      expect(isPathAllowed("/home/user/data", allowedRoots)).toBe(true);
    });

    it("devrait rejeter un path hors des roots", () => {
      expect(isPathAllowed("/etc/passwd", allowedRoots)).toBe(false);
      expect(isPathAllowed("/home/user/other/file.txt", allowedRoots)).toBe(false);
    });

    it("devrait empêcher le prefix-matching partiel (databaz vs data)", () => {
      // /home/user/databaz ne devrait PAS matcher /home/user/data
      expect(isPathAllowed("/home/user/databaz/file.txt", allowedRoots)).toBe(false);
    });

    it("devrait rejeter les entrées invalides", () => {
      expect(isPathAllowed(null, allowedRoots)).toBe(false);
      expect(isPathAllowed("", allowedRoots)).toBe(false);
      expect(isPathAllowed(undefined, allowedRoots)).toBe(false);
    });

    it("devrait gérer un tableau de roots vide", () => {
      expect(isPathAllowed("/any/path", [])).toBe(false);
    });
  });

  describe("isValidStorageKey", () => {
    it("devrait accepter des clés valides", () => {
      expect(isValidStorageKey("session-mode")).toBe(true);
      expect(isValidStorageKey("user.settings")).toBe(true);
      expect(isValidStorageKey("timeline:data")).toBe(true);
      expect(isValidStorageKey("abc_123")).toBe(true);
    });

    it("devrait rejeter les clés vides ou non-string", () => {
      expect(isValidStorageKey("")).toBe(false);
      expect(isValidStorageKey(null)).toBe(false);
      expect(isValidStorageKey(undefined)).toBe(false);
      expect(isValidStorageKey(42)).toBe(false);
      expect(isValidStorageKey("   ")).toBe(false);
    });

    it("devrait rejeter les clés contenant '..'", () => {
      expect(isValidStorageKey("../secret")).toBe(false);
      expect(isValidStorageKey("path..traversal")).toBe(false);
    });

    it("devrait rejeter les clés trop longues", () => {
      const longKey = "a".repeat(201);
      expect(isValidStorageKey(longKey)).toBe(false);
      const okKey = "a".repeat(200);
      expect(isValidStorageKey(okKey)).toBe(true);
    });

    it("devrait rejeter les clés avec des caractères spéciaux", () => {
      expect(isValidStorageKey("key with spaces")).toBe(false);
      expect(isValidStorageKey("key/path")).toBe(false);
      expect(isValidStorageKey("key\\path")).toBe(false);
      expect(isValidStorageKey("<script>")).toBe(false);
    });
  });

  describe("sanitizeDialogOptions", () => {
    it("devrait filtrer les clés non autorisées", () => {
      const raw = {
        title: "Open",
        defaultPath: "/home",
        properties: ["openFile"],
        dangerous: "value",
        __proto__: "hack",
      };
      const safe = sanitizeDialogOptions(raw, ALLOWED_OPEN_DIALOG_KEYS);
      expect(safe).toEqual({
        title: "Open",
        defaultPath: "/home",
        properties: ["openFile"],
      });
      expect(safe.dangerous).toBeUndefined();
    });

    it("devrait retourner un objet vide pour null/undefined", () => {
      expect(sanitizeDialogOptions(null, ALLOWED_OPEN_DIALOG_KEYS)).toEqual({});
      expect(sanitizeDialogOptions(undefined, ALLOWED_OPEN_DIALOG_KEYS)).toEqual({});
    });

    it("devrait fonctionner avec les clés de messageBox", () => {
      const raw = { type: "info", title: "Test", message: "Hello", extra: "bad" };
      const safe = sanitizeDialogOptions(raw, ALLOWED_MESSAGEBOX_KEYS);
      expect(safe).toEqual({ type: "info", title: "Test", message: "Hello" });
    });

    it("devrait fonctionner avec les clés de saveDialog", () => {
      const raw = { title: "Save", filters: [], extra: "bad" };
      const safe = sanitizeDialogOptions(raw, ALLOWED_SAVE_DIALOG_KEYS);
      expect(safe).toEqual({ title: "Save", filters: [] });
    });
  });

  describe("isAllowedUpdateUrl", () => {
    it("devrait accepter les URLs GitHub valides", () => {
      expect(
        isAllowedUpdateUrl(
          "https://github.com/Melancaliah/PoseChrono/releases/download/v1.0.7/setup.exe",
        ),
      ).toBe(true);
      expect(
        isAllowedUpdateUrl(
          "https://objects.githubusercontent.com/something/release.exe",
        ),
      ).toBe(true);
    });

    it("devrait rejeter les URLs non-HTTPS", () => {
      expect(
        isAllowedUpdateUrl("http://github.com/some/release.exe"),
      ).toBe(false);
    });

    it("devrait rejeter les domaines non autorisés", () => {
      expect(isAllowedUpdateUrl("https://evil.com/malware.exe")).toBe(false);
      expect(isAllowedUpdateUrl("https://github.com.evil.com/file")).toBe(false);
    });

    it("devrait rejeter les entrées invalides", () => {
      expect(isAllowedUpdateUrl(null)).toBe(false);
      expect(isAllowedUpdateUrl("")).toBe(false);
      expect(isAllowedUpdateUrl("not-a-url")).toBe(false);
      expect(isAllowedUpdateUrl(42)).toBe(false);
    });

    it("accepte le CDN de redirection actuel de GitHub (release-assets)", () => {
      // Redirection réelle observée pour PoseChrono_v1.1.3_windows.exe
      expect(
        isAllowedUpdateUrl(
          "https://release-assets.githubusercontent.com/github-production-release-asset/1155930544/3489262e-716c-4b7f-8ef6-47062aefbf71?sp=r",
        ),
      ).toBe(true);
    });

    it("rejette les releases d'un autre dépôt GitHub", () => {
      expect(
        isAllowedUpdateUrl("https://github.com/attacker/repo/releases/download/1.0/PoseChrono_windows.exe"),
      ).toBe(false);
      expect(
        isAllowedUpdateUrl("https://github.com/Melancaliah/PoseChrono-fork/releases/download/1.0/x.exe"),
      ).toBe(false);
      expect(
        isAllowedUpdateUrl("https://github.com/Melancaliah/PoseChrono/archive/refs/heads/main.zip"),
      ).toBe(false);
    });

    it("rejette les sous-domaines non listés et les identifiants dans l'URL", () => {
      expect(isAllowedUpdateUrl("https://gist.github.com/x/y")).toBe(false);
      expect(isAllowedUpdateUrl("https://evil.objects.githubusercontent.com/x.exe")).toBe(false);
      expect(
        isAllowedUpdateUrl("https://user:pass@github.com/Melancaliah/PoseChrono/releases/download/1/x.exe"),
      ).toBe(false);
    });
  });

  describe("isAllowedUpdateDownloadUrl", () => {
    it("accepte uniquement un asset de release du dépôt officiel", () => {
      expect(
        validators.isAllowedUpdateDownloadUrl(
          "https://github.com/Melancaliah/PoseChrono/releases/download/1.1.3/PoseChrono_v1.1.3_windows.exe",
        ),
      ).toBe(true);
      // CDN autorisé pour une redirection, mais pas comme point de départ
      expect(
        validators.isAllowedUpdateDownloadUrl("https://objects.githubusercontent.com/x/release.exe"),
      ).toBe(false);
      expect(
        validators.isAllowedUpdateDownloadUrl("http://github.com/Melancaliah/PoseChrono/releases/download/1/x.exe"),
      ).toBe(false);
    });
  });

  describe("parseSha256Digest", () => {
    const hex = "b68b23edc6d5fc278616de6cc54ceab54f2703310c63377f71cf22767c0e9437";

    it("extrait le hash du format GitHub sha256:<hex>", () => {
      expect(validators.parseSha256Digest(`sha256:${hex}`)).toBe(hex);
      expect(validators.parseSha256Digest(`SHA256:${hex.toUpperCase()}`)).toBe(hex);
    });

    it("retourne null si absent ou invalide", () => {
      expect(validators.parseSha256Digest(undefined)).toBe(null);
      expect(validators.parseSha256Digest(null)).toBe(null);
      expect(validators.parseSha256Digest("sha1:abc")).toBe(null);
      expect(validators.parseSha256Digest(`sha256:${hex.slice(1)}`)).toBe(null);
    });
  });

  describe("isOpenableMediaPath", () => {
    it("accepte les médias du scanner desktop (insensible à la casse)", () => {
      for (const f of ["a.jpg", "a.JPEG", "a.png", "a.webp", "a.gif", "a.heic", "a.mp4", "a.MOV", "a.wmv", "a.m4v"]) {
        expect(validators.isOpenableMediaPath(`/media/photos/${f}`)).toBe(true);
      }
    });

    it("refuse exécutables, scripts et raccourcis", () => {
      for (const f of ["a.exe", "a.bat", "a.cmd", "a.ps1", "a.lnk", "a.vbs", "a.js", "a.html", "a.jpg.exe", "noext"]) {
        expect(validators.isOpenableMediaPath(`/media/photos/${f}`)).toBe(false);
      }
    });
  });

  describe("isSavableBufferPath", () => {
    it("accepte les types reçus en session sync", () => {
      for (const ext of ["jpg", "jpeg", "png", "webp", "mp4", "webm"]) {
        expect(validators.isSavableBufferPath(`/media/out/pose-1.${ext}`)).toBe(true);
      }
    });

    it("refuse tout le reste", () => {
      for (const f of ["x.exe", "x.json", "posechrono-desktop-prefs.json", "x.bat", "x"]) {
        expect(validators.isSavableBufferPath(`/media/out/${f}`)).toBe(false);
      }
    });
  });

  describe("filterAllowedPaths", () => {
    const allowedRoots = ["/media/photos"];

    it("devrait filtrer les chemins non autorisés", () => {
      const paths = ["/media/photos/a.jpg", "/etc/passwd", "/media/photos/b.png"];
      const result = filterAllowedPaths(paths, allowedRoots);
      expect(result).toHaveLength(2);
    });

    it("devrait retourner un tableau vide pour un input non-tableau", () => {
      expect(filterAllowedPaths(null, allowedRoots)).toEqual([]);
      expect(filterAllowedPaths("string", allowedRoots)).toEqual([]);
    });

    it("devrait filtrer les non-strings dans le tableau", () => {
      const paths = ["/media/photos/a.jpg", 42, null, "/media/photos/b.png"];
      const result = filterAllowedPaths(paths, allowedRoots);
      expect(result).toHaveLength(2);
    });
  });
});
