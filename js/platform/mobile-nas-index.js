/**
 * Index des images d'un NAS (application Android).
 *
 * Deux sortes de sources :
 *  - « folder » : dossier ordinaire, parcouru avec ses sous-dossiers ;
 *  - « eagle »  : bibliothèque Eagle (dossier .library). Chaque image a sa fiche
 *    JSON : elles sont lues une fois, puis seules celles dont la date change
 *    dans mtime.json le sont à nouveau.
 *
 * L'index est gardé dans IndexedDB ; la liste des sources dans localStorage.
 * Lecture seule : rien n'est jamais écrit sur le NAS.
 */
(function initPoseChronoNasIndex(globalScope) {
  "use strict";

  const globalObj = globalScope;
  if (globalObj.poseChronoMobile?.platform !== "mobile") return;

  const SOURCES_KEY = "posechrono-mobile-nas-sources-v1";
  const DB_NAME = "posechrono-mobile-nas";
  const STORE = "indexes";
  const READ_BATCH = 200;
  const SAVE_EVERY = 2000;
  const LIST_BATCH = 24;
  const MAX_DEPTH = 16;
  const MAX_FILES = 100000;
  const THUMBNAIL_SIZE = 512;
  const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

  const VIDEO = new Set(["mp4", "webm", "mov"]);
  const IMAGE = new Set(["jpg", "png", "webp", "gif", "heic", "heif"]);
  // Dossiers techniques des NAS (corbeilles, vignettes).
  const SKIPPED_DIRECTORY = /^[.#@]|^\$recycle\.bin$|^system volume information$/i;

  // --- Fonctions pures -----------------------------------------------------

  function normalizeExt(value) {
    const ext = String(value || "").toLowerCase();
    return ext === "jpeg" ? "jpg" : ext;
  }

  function splitName(fileName) {
    const dot = fileName.lastIndexOf(".");
    return dot > 0
      ? { base: fileName.slice(0, dot), ext: fileName.slice(dot + 1) }
      : { base: fileName, ext: "" };
  }

  function isSupported(ext) {
    const value = normalizeExt(ext);
    return IMAGE.has(value) || VIDEO.has(value);
  }

  /** Arbre des dossiers Eagle, sans les dossiers protégés par mot de passe. */
  function readEagleFolders(metadata) {
    const hidden = new Set();
    const walk = (nodes, parentHidden) => {
      const out = [];
      for (const node of Array.isArray(nodes) ? nodes : []) {
        if (!node?.id) continue;
        const isHidden = parentHidden || !!node.password;
        if (isHidden) hidden.add(node.id);
        const children = walk(node.children, isHidden);
        if (!isHidden) out.push({ id: node.id, name: String(node.name || ""), children });
      }
      return out;
    };
    return { folders: walk(metadata?.folders, false), hidden: [...hidden] };
  }

  /** Fiche Eagle -> entrée compacte. « x » : à ignorer (corbeille, autre format). */
  function compactEagleItem(raw, id, mtime) {
    if (!raw || raw.id !== id) return null; // fiche à moitié écrite : à relire
    const ext = String(raw.ext || "");
    if (raw.isDeleted || !isSupported(ext)) return { i: id, m: mtime, x: 1 };
    const list = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);
    return {
      i: id,
      m: mtime,
      n: String(raw.name || ""),
      e: ext,
      s: Number(raw.size) || 0,
      f: list(raw.folders),
      t: list(raw.tags),
    };
  }

  /** Entrées à garder et identifiants à (re)lire, d'après mtime.json. */
  function diffEagle(items, mtimes) {
    const kept = [];
    const known = new Set();
    for (const item of items) {
      if (mtimes[item.i] === item.m) {
        kept.push(item);
        known.add(item.i);
      }
    }
    const toRead = Object.keys(mtimes).filter((id) => id !== "all" && !known.has(id));
    return { kept, toRead };
  }

  function visibleItems(index) {
    if (index.kind !== "eagle") return index.items;
    const hidden = new Set(index.hidden || []);
    return index.items.filter((item) => !item.x && !item.f.some((id) => hidden.has(id)));
  }

  /** Dossiers choisis, sous-dossiers compris. */
  function expandFolders(folders, selectedIds) {
    const selected = new Set(selectedIds);
    const out = new Set();
    const walk = (nodes, inherited) => {
      for (const node of nodes) {
        const active = inherited || selected.has(node.id);
        if (active) out.add(node.id);
        walk(node.children, active);
      }
    };
    walk(folders, false);
    return out;
  }

  /** Dossiers d'une image : identifiants Eagle, ou sous-dossier du dossier choisi. */
  function itemFolders(item) {
    if (item.p === undefined) return item.f || [];
    const slash = item.p.lastIndexOf("/");
    return slash < 0 ? [] : [item.p.slice(0, slash)];
  }

  /** Arbre des dossiers à proposer (déduit des chemins pour un dossier ordinaire). */
  function getFolders(index) {
    if (index.kind === "eagle") return index.folders || [];
    const nodes = new Map();
    const roots = [];
    const ensure = (path) => {
      if (nodes.has(path)) return nodes.get(path);
      const slash = path.lastIndexOf("/");
      const node = { id: path, name: path.slice(slash + 1), children: [] };
      nodes.set(path, node);
      (slash < 0 ? roots : ensure(path.slice(0, slash)).children).push(node);
      return node;
    };
    for (const item of index.items) itemFolders(item).forEach(ensure);
    return roots;
  }

  /**
   * Images retenues. Plusieurs dossiers (ou plusieurs tags) s'additionnent ;
   * dossiers et tags ensemble se recoupent. Aucun choix = tout. Une image dans
   * un dossier exclu ou portant un tag exclu est toujours écartée.
   */
  function selectItems(index, selection = {}) {
    const items = visibleItems(index);
    const needsTree = selection.folders?.length || selection.excludedFolders?.length;
    const tree = needsTree ? getFolders(index) : [];
    const folderSet = (ids) => (ids?.length ? expandFolders(tree, ids) : null);
    const tagSet = (tags) => (tags?.length ? new Set(tags) : null);
    const inFolders = folderSet(selection.folders);
    const outFolders = folderSet(selection.excludedFolders);
    const inTags = tagSet(selection.tags);
    const outTags = tagSet(selection.excludedTags);
    if (!inFolders && !outFolders && !inTags && !outTags) return items;
    return items.filter((item) => {
      const folders = itemFolders(item);
      const tags = item.t || [];
      return (
        (!inFolders || folders.some((id) => inFolders.has(id))) &&
        (!inTags || tags.some((tag) => inTags.has(tag))) &&
        !(outFolders && folders.some((id) => outFolders.has(id))) &&
        !(outTags && tags.some((tag) => outTags.has(tag)))
      );
    });
  }

  function countTags(items) {
    const counts = new Map();
    for (const item of items) for (const tag of item.t || []) counts.set(tag, (counts.get(tag) || 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  /** Nombre d'images par dossier, sous-dossiers compris et sans doublon. */
  function countFolders(folders, items) {
    const parents = new Map();
    const walk = (nodes, chain) => {
      for (const node of nodes) {
        const next = [...chain, node.id];
        parents.set(node.id, next);
        walk(node.children, next);
      }
    };
    walk(folders, []);
    const counts = new Map();
    for (const item of items) {
      const reached = new Set();
      for (const id of itemFolders(item)) for (const p of parents.get(id) || []) reached.add(p);
      for (const id of reached) counts.set(id, (counts.get(id) || 0) + 1);
    }
    return counts;
  }

  function hash(text) {
    let h1 = 0x811c9dc5;
    let h2 = 0x1b873593;
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ c, 0x01000195) >>> 0;
    }
    return h1.toString(36) + h2.toString(36);
  }

  function itemPath(source, item) {
    return source.kind === "eagle"
      ? `${source.path}/images/${item.i}.info/${item.n}.${item.e}`
      : `${source.path}/${item.p}`;
  }

  /** Image servie par PoseChronoNasPlugin.java (cache sur l'appareil). */
  function mediaUrl(source, item, size) {
    const url = new URL("/_posechrono_nas_", globalObj.location.href);
    url.searchParams.set("path", itemPath(source, item));
    // Change avec le fichier : une image remplacée n'est pas prise dans le cache.
    url.searchParams.set("v", `${item.m || 0}-${item.s || 0}`);
    if (size) url.searchParams.set("size", String(size));
    return url.href;
  }

  function toMediaItem(source, item) {
    const file = source.kind === "eagle" ? null : splitName(item.p.split("/").pop());
    const rawExt = normalizeExt(file ? file.ext : item.e);
    const src = mediaUrl(source, item);
    const thumbnail = mediaUrl(source, item, THUMBNAIL_SIZE);
    const name = file ? file.base : item.n;
    return {
      id: `mobile-nas:${hash(`${source.id}/${file ? item.p : item.i}`)}`,
      name,
      fileName: `${name}.${file ? file.ext : item.e}`,
      filePath: src,
      path: src,
      file: src,
      ext: rawExt === "heic" || rawExt === "heif" ? "jpg" : rawExt,
      folderId: source.id,
      tags: [],
      thumbnailURL: thumbnail,
      thumbnail,
      size: item.s || 0,
      mtime: 0,
      isNas: true,
    };
  }

  // --- Stockage ------------------------------------------------------------

  function withStore(mode, action) {
    return new Promise((resolve, reject) => {
      const open = globalObj.indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(STORE, mode);
        const request = action(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(request.result);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
    });
  }

  const memory = new Map();

  async function loadIndex(id) {
    if (!memory.has(id)) memory.set(id, (await withStore("readonly", (s) => s.get(id))) || null);
    return memory.get(id);
  }

  async function saveIndex(id, index) {
    memory.set(id, index);
    await withStore("readwrite", (s) => s.put(index, id));
  }

  function readSources() {
    try {
      const list = JSON.parse(globalObj.localStorage.getItem(SOURCES_KEY));
      return Array.isArray(list) ? list.filter((s) => s?.id && typeof s.path === "string") : [];
    } catch (_) {
      return [];
    }
  }

  let revision = 0;

  function writeSources(list) {
    revision += 1;
    globalObj.localStorage.setItem(SOURCES_KEY, JSON.stringify(list));
  }

  const sourceId = (kind, path) => `mobile-nas-${kind}:${hash(path)}`;

  function describe(kind, path) {
    const name = path.split("/").pop();
    return {
      id: sourceId(kind, path),
      kind,
      path,
      name: kind === "eagle" ? name.replace(/\.library$/i, "") : name || "NAS",
    };
  }

  // --- Lecture du NAS ------------------------------------------------------

  const call = (method, options) =>
    globalObj.getPoseChronoPlatform().nas.call(method, options);

  async function readEagle(source, previous, onProgress) {
    const { texts } = await call("readTexts", {
      paths: [`${source.path}/metadata.json`, `${source.path}/mtime.json`],
    });
    if (!texts[0] || !texts[1]) throw { code: "NOT_EAGLE" };
    let metadata;
    let mtimes;
    try {
      metadata = JSON.parse(texts[0]);
      mtimes = JSON.parse(texts[1]);
    } catch (_) {
      throw { code: "BUSY" }; // sauvegarde en train d'écrire ces fichiers
    }
    const { folders, hidden } = readEagleFolders(metadata);
    const { kept, toRead } = diffEagle(previous?.items || [], mtimes);
    const index = { kind: "eagle", folders, hidden, items: kept, complete: false };
    const total = kept.length + toRead.length;
    let done = kept.length;
    onProgress?.(done, total);

    let unsaved = 0;
    for (let i = 0; i < toRead.length; i += READ_BATCH) {
      const ids = toRead.slice(i, i + READ_BATCH);
      const result = await call("readTexts", {
        paths: ids.map((id) => `${source.path}/images/${id}.info/metadata.json`),
      });
      ids.forEach((id, k) => {
        let raw = null;
        try {
          raw = JSON.parse(result.texts[k]);
        } catch (_) {}
        const item = compactEagleItem(raw, id, mtimes[id]);
        if (item) index.items.push(item);
      });
      done += ids.length;
      unsaved += ids.length;
      onProgress?.(done, total);
      if (unsaved >= SAVE_EVERY) {
        unsaved = 0;
        await saveIndex(source.id, index); // permet de reprendre après une coupure
      }
    }
    return index;
  }

  async function readFolder(source, _previous, onProgress) {
    const items = [];
    let level = [""];
    for (let depth = 0; level.length && depth < MAX_DEPTH; depth += 1) {
      const next = [];
      for (let i = 0; i < level.length; i += LIST_BATCH) {
        const batch = level.slice(i, i + LIST_BATCH);
        const { listings } = await call("listMany", {
          paths: batch.map((rel) => (rel ? `${source.path}/${rel}` : source.path)),
        });
        batch.forEach((rel, k) => {
          for (const entry of listings[k] || []) {
            const child = rel ? `${rel}/${entry.name}` : entry.name;
            if (entry.directory) {
              if (!SKIPPED_DIRECTORY.test(entry.name) && !/\.library$/i.test(entry.name)) next.push(child);
            } else if (!entry.name.startsWith(".") && isSupported(splitName(entry.name).ext)) {
              items.push({ p: child, s: entry.size || 0 });
            }
          }
        });
        onProgress?.(items.length, 0);
        if (items.length >= MAX_FILES) {
          return { kind: "folder", items: items.slice(0, MAX_FILES) };
        }
      }
      level = next;
    }
    items.sort((a, b) => a.p.localeCompare(b.p, undefined, { numeric: true }));
    return { kind: "folder", items };
  }

  const jobs = new Map();

  /**
   * Lit (ou met à jour) une source. Un seul travail par source : un second
   * appel rejoint celui en cours. job.progress = { done, total }.
   */
  function update(kind, path) {
    const source = describe(kind, path);
    const running = jobs.get(source.id);
    if (running) return running;
    const job = { source, progress: { done: 0, total: 0 }, listeners: new Set() };
    const onProgress = (done, total) => {
      job.progress = { done, total };
      job.listeners.forEach((listener) => listener(job.progress));
    };
    job.promise = (async () => {
      const previous = await loadIndex(source.id).catch(() => null);
      const index = await (kind === "eagle" ? readEagle : readFolder)(source, previous, onProgress);
      index.complete = true;
      index.updatedAt = Date.now();
      await saveIndex(source.id, index);
      revision += 1;
      return index;
    })().finally(() => jobs.delete(source.id));
    job.promise.catch(() => {});
    jobs.set(source.id, job);
    return job;
  }

  // --- Sources utilisées par PoseChrono ------------------------------------

  function useSource(kind, path, selection = { folders: [], tags: [] }) {
    const source = { ...describe(kind, path), selection };
    writeSources([...readSources().filter((s) => s.id !== source.id), source]);
    return source;
  }

  async function removeSource(id) {
    writeSources(readSources().filter((s) => s.id !== id));
    memory.delete(id);
    await withStore("readwrite", (s) => s.delete(id)).catch(() => {});
  }

  /** Après un changement d'adresse : ne garde que les sources présentes sur ce NAS. */
  async function removeMissing() {
    for (const source of readSources()) {
      try {
        await call("list", { path: source.path });
      } catch (error) {
        if (error?.code === "NOT_FOUND") await removeSource(source.id);
      }
    }
  }

  async function removeAll() {
    writeSources([]);
    memory.clear();
    await withStore("readwrite", (s) => s.clear()).catch(() => {});
  }

  /** Images de toutes les sources (ou de celles demandées) pour js/plugin.js. */
  async function getMediaItems(sourceIds = null) {
    const out = [];
    for (const source of readSources()) {
      if (sourceIds && !sourceIds.includes(source.id)) continue;
      const index = await loadIndex(source.id).catch(() => null);
      if (!index) continue;
      for (const item of selectItems(index, source.selection)) out.push(toMediaItem(source, item));
    }
    return out;
  }

  /** Mise à jour discrète des sources anciennes ; vrai si quelque chose a changé. */
  async function refreshStale() {
    let changed = false;
    for (const source of readSources()) {
      const before = await loadIndex(source.id).catch(() => null);
      if (before?.complete && Date.now() - (before.updatedAt || 0) < REFRESH_INTERVAL_MS) continue;
      const count = before?.items.length;
      try {
        const after = await update(source.kind, source.path).promise;
        changed = changed || after.items.length !== count;
      } catch (_) {
        return changed; // NAS absent : l'index existant reste utilisable
      }
    }
    return changed;
  }

  globalObj.PoseChronoNasIndex = {
    // Fonctions pures (testées)
    readEagleFolders,
    compactEagleItem,
    diffEagle,
    selectItems,
    getFolders,
    countTags,
    countFolders,
    toMediaItem,
    describe,
    // Sources
    listSources: () =>
      readSources().map((s) => ({ id: s.id, name: s.name, path: "NAS", uri: s.id })),
    getSource: (id) => readSources().find((s) => s.id === id) || null,
    getSelection: (id) => readSources().find((s) => s.id === id)?.selection || null,
    getRevision: () => revision,
    getMediaItems,
    loadIndex,
    update,
    useSource,
    removeSource,
    removeAll,
    removeMissing,
    refreshStale,
  };
})(typeof window !== "undefined" ? window : globalThis);
