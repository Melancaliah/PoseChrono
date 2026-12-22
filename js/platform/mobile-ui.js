/**
 * Interface propre à la version mobile (Android), chargée après js/plugin.js
 * uniquement par apps/mobile/www (voir scripts/sync-mobile-web.js).
 *
 *  - icônes synchro / réglages dans les coins de la carte d'accueil (la barre
 *    du haut est supprimée sur mobile, voir css/mobile.css) ;
 *  - bouton « Filtres » qui ouvre / ferme la rangée de filtres en session ;
 *  - glisser à gauche / à droite : image suivante / précédente, en session et
 *    dans l'agrandissement du bilan ; zoom à deux doigts ou double appui ;
 *  - présentation des gestes à la première session ;
 *  - repères personnalisés de la grille déplaçables au doigt ;
 *  - fenêtres déplaçables par leur titre, et transparentes pendant le réglage
 *    d'un curseur pour voir l'image ;
 *  - champs numériques réglables en maintenant puis en glissant ;
 *  - étapes personnalisées réordonnables au doigt ;
 *  - avis de nouvelle version (application Android uniquement) ;
 *  - barres système masquées pendant la session (plein écran).
 *
 * Tout passe par les boutons et raccourcis existants : les restrictions des
 * participants d'une session en ligne s'appliquent donc sans traitement à part.
 */
(function initPoseChronoMobileUi(globalScope) {
  "use strict";

  const globalObj = globalScope;
  const doc = globalObj.document;
  if (!doc || globalObj.poseChronoMobile?.platform !== "mobile") return;

  const SWIPE_MIN_DISTANCE = 50; // px CSS
  const SWIPE_MAX_DURATION_MS = 900;
  const FILTERS_OPEN_CLASS = "mobile-filters-open";
  const PEEK_CLASS = "mobile-peek";
  const FLOATING_POPUPS =
    "#grid-config-popup, #silhouette-config-popup, #video-config-popup";
  const WINDOW_HEADERS =
    "#grid-config-header, #silhouette-config-header, #video-config-header, " +
    "#global-settings-modal-header, #tags-modal-header, .sidebar-config-header";
  const FILTERS_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -960 960 960" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M440-120v-240h80v80h320v80H520v80h-80Zm-320-80v-80h240v80H120Zm160-160v-80H120v-80h160v-80h80v240h-80Zm160-80v-80h400v80H440Zm160-160v-240h80v80h160v80H680v80h-80Zm-480-80v-80h400v80H120Z"/></svg>';

  /** Sens d'un geste : "next", "previous" ou "" (pas un glissement). */
  function resolveSwipe(dx, dy, durationMs) {
    if (durationMs > SWIPE_MAX_DURATION_MS) return "";
    if (Math.abs(dx) < SWIPE_MIN_DISTANCE) return "";
    if (Math.abs(dx) < Math.abs(dy) * 1.5) return "";
    return dx < 0 ? "next" : "previous";
  }

  globalObj.PoseChronoMobileUi = { resolveSwipe, zoomView, scrubUnits, findUpdate };

  // --- Accueil : icônes dans les coins de la carte -------------------------

  function moveTitlebarButtonsIntoCard() {
    const card = doc.querySelector("#settings-screen .settings-container");
    if (!card) return;
    for (const id of ["titlebar-sync-btn", "titlebar-settings-btn"]) {
      const btn = doc.getElementById(id);
      if (btn) card.appendChild(btn);
    }
  }

  // --- Historique : la vue Année s'ouvre sur la période actuelle -----------

  function setupHistoryScroll() {
    doc.querySelector(".timeline-toggle-btn")?.addEventListener("click", () => {
      setTimeout(() => {
        const box = doc.querySelector("#timeline-container .timeline-heatmap-container");
        if (!box || box.scrollWidth <= box.clientWidth) return;
        const now = new Date();
        const progress = (now.getMonth() + now.getDate() / 31) / 12;
        box.scrollLeft = progress * box.scrollWidth - box.clientWidth * 0.75;
      }, 450);
    });
  }

  // --- Session : bouton Filtres --------------------------------------------

  function setFiltersOpen(open) {
    doc.body.classList.toggle(FILTERS_OPEN_CLASS, open);
    doc
      .getElementById("mobile-filters-btn")
      ?.setAttribute("aria-expanded", String(open));
  }

  function createFiltersButton() {
    const sidebar = doc.querySelector("#drawing-screen .sidebar");
    if (!sidebar || doc.getElementById("mobile-filters-btn")) return;
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.id = "mobile-filters-btn";
    btn.className = "control-btn-small";
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("data-i18n-aria-label", "sidebar.config.groupFilters");
    btn.setAttribute("aria-label", "Filters");
    btn.innerHTML = FILTERS_ICON;
    btn.addEventListener("click", () => {
      setFiltersOpen(!doc.body.classList.contains(FILTERS_OPEN_CLASS));
    });
    sidebar.appendChild(btn);
  }

  // --- Gestes sur l'image : glisser, zoomer, déplacer ----------------------

  const MAX_ZOOM = 6;
  const DOUBLE_TAP_ZOOM = 2.5;
  const DOUBLE_TAP_MS = 300;
  const MOVE_TOLERANCE = 12;

  /**
   * Nouvelle vue { scale, x, y } pour que le point de l'image situé sous
   * `from` se retrouve sous `to` à l'échelle demandée (origine : centre).
   */
  function zoomView(view, scale, from, to, center) {
    const nextScale = Math.min(Math.max(scale, 1), MAX_ZOOM);
    const ratio = nextScale / view.scale;
    return {
      scale: nextScale,
      x: to.x - center.x - (from.x - center.x - view.x) * ratio,
      y: to.y - center.y - (from.y - center.y - view.y) * ratio,
    };
  }

  function bindImageGestures(root, { isIgnored, getTarget, onSwipe, doubleTap, onZoomEnd }) {
    const IDLE = { scale: 1, x: 0, y: 0 };
    let el = null;
    let view = { ...IDLE };
    let gesture = null;
    let lastTap = null;

    const point = (touch) => ({ x: touch.clientX, y: touch.clientY });

    const apply = (animate, offsetX = 0) => {
      if (!el) return;
      // Propriétés « scale » / « translate » : « transform » sert déjà aux
      // retournements de l'image.
      el.style.transition = animate ? "scale 0.18s ease-out, translate 0.18s ease-out" : "none";
      el.style.scale = view.scale === 1 ? "" : String(view.scale);
      const x = view.x + offsetX;
      el.style.translate = x || view.y ? `${x}px ${view.y}px` : "";
    };

    const reset = (animate = false) => {
      view = { ...IDLE };
      apply(animate);
    };

    const syncTarget = () => {
      const target = getTarget();
      if (target === el) return;
      el = target;
      view = { ...IDLE };
    };

    const imageCenter = () => {
      const rect = el.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2 - view.x,
        y: rect.top + rect.height / 2 - view.y,
      };
    };

    // L'image agrandie ne peut pas sortir de l'écran.
    const clampView = () => {
      const maxX = Math.max(0, (el.offsetWidth * view.scale - globalObj.innerWidth) / 2);
      const maxY = Math.max(0, (el.offsetHeight * view.scale - globalObj.innerHeight) / 2);
      view.x = Math.min(Math.max(view.x, -maxX), maxX);
      view.y = Math.min(Math.max(view.y, -maxY), maxY);
    };

    const pinchState = (touches) => {
      const [a, b] = [point(touches[0]), point(touches[1])];
      return {
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      };
    };

    root.addEventListener(
      "touchstart",
      (event) => {
        syncTarget();
        if (!el) return;
        if (event.touches.length === 2 && gesture) {
          apply(false); // annule un début de glissement
          gesture = {
            type: "pinch",
            view: { ...view },
            center: imageCenter(),
            ...pinchState(event.touches),
          };
          return;
        }
        if (event.touches.length !== 1 || isIgnored(event.target)) {
          gesture = null;
          return;
        }
        gesture = {
          type: "single",
          start: point(event.touches[0]),
          at: Date.now(),
          view: { ...view },
          moved: false,
        };
      },
      { passive: true },
    );

    root.addEventListener(
      "touchmove",
      (event) => {
        if (!gesture || !el) return;
        if (gesture.type === "pinch") {
          if (event.touches.length < 2) return;
          if (event.cancelable) event.preventDefault();
          const now = pinchState(event.touches);
          view = zoomView(
            gesture.view,
            (gesture.view.scale * now.distance) / gesture.distance,
            gesture.mid,
            now.mid,
            gesture.center,
          );
          clampView();
          apply(false);
          return;
        }
        const at = point(event.touches[0]);
        const dx = at.x - gesture.start.x;
        const dy = at.y - gesture.start.y;
        if (!gesture.moved && Math.hypot(dx, dy) < MOVE_TOLERANCE) return;
        gesture.moved = true;
        if (view.scale > 1) {
          view.x = gesture.view.x + dx;
          view.y = gesture.view.y + dy;
          clampView();
          apply(false);
        } else {
          apply(false, Math.abs(dx) > Math.abs(dy) ? Math.round(dx * 0.5) : 0);
        }
      },
      { passive: false },
    );

    const finish = (event, canceled) => {
      if (!gesture || !el) return;
      const ended = gesture;
      gesture = null;

      if (ended.type === "pinch") {
        if (event.cancelable) event.preventDefault();
        if (view.scale < 1.08) reset(true);
        onZoomEnd?.();
        // Le doigt resté posé continue en déplacement.
        if (event.touches.length === 1) {
          gesture = {
            type: "single",
            start: point(event.touches[0]),
            at: 0,
            view: { ...view },
            moved: true,
          };
        }
        return;
      }

      const end = point(event.changedTouches[0]);
      if (ended.moved) {
        // Évite le « clic » qui suivrait (il masquerait les commandes ou
        // fermerait l'agrandissement).
        if (event.cancelable) event.preventDefault();
        if (view.scale > 1) return;
        const direction = canceled
          ? ""
          : resolveSwipe(
              end.x - ended.start.x,
              end.y - ended.start.y,
              Date.now() - ended.at,
            );
        apply(!direction);
        if (direction) onSwipe(direction);
        return;
      }

      if (!doubleTap || canceled) return;
      const now = Date.now();
      const isDouble =
        lastTap &&
        now - lastTap.at < DOUBLE_TAP_MS &&
        Math.hypot(end.x - lastTap.x, end.y - lastTap.y) < 40;
      lastTap = isDouble ? null : { ...end, at: now };
      if (!isDouble) return;
      // Le clic n'est pas bloqué : les deux clics masquent puis réaffichent les
      // commandes, qui restent donc dans leur état de départ.
      if (view.scale > 1) {
        reset(true);
      } else {
        view = zoomView(view, DOUBLE_TAP_ZOOM, end, end, imageCenter());
        clampView();
        apply(true);
      }
      setTimeout(() => onZoomEnd?.(), 220);
    };

    root.addEventListener("touchend", (event) => finish(event, false), { passive: false });
    root.addEventListener("touchcancel", (event) => finish(event, true));

    return { reset };
  }

  /**
   * Commandes vidéo hors de l'image (sinon le zoom à deux doigts les agrandit),
   * et barre de temps à glisser au doigt.
   */
  function setupVideoControls() {
    const bar = doc.getElementById("video-controls-bar");
    const timeline = doc.getElementById("video-timeline");
    const video = doc.getElementById("current-video");
    if (!bar || !timeline || !video) return;
    doc.getElementById("drawing-screen")?.appendChild(bar);

    let wanted = null;
    const seek = (event) => {
      const rect = timeline.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      if (!Number.isFinite(video.duration)) return;
      wanted = ratio * video.duration;
      // Une seule recherche à la fois : utile quand la vidéo vient d'un NAS.
      if (!video.seeking) video.currentTime = wanted;
    };
    video.addEventListener("seeked", () => {
      if (wanted !== null && Math.abs(wanted - video.currentTime) > 0.05) video.currentTime = wanted;
      wanted = null;
    });
    timeline.addEventListener("pointerdown", (event) => {
      timeline.setPointerCapture(event.pointerId);
      seek(event);
    });
    timeline.addEventListener("pointermove", (event) => {
      if (timeline.hasPointerCapture(event.pointerId)) seek(event);
    });

    // Au doigt, la bulle de vitesse n'a pas de « sortie de souris » pour se fermer.
    doc.addEventListener("pointerdown", (event) => {
      if (!event.target?.closest?.("#speed-popup, .video-speed-indicator")) {
        doc.getElementById("speed-popup")?.remove();
      }
    });
  }

  /**
   * Clavier physique (Bluetooth, étui) : les raccourcis ne s'affichent qu'à
   * partir de son utilisation. Le clavier à l'écran n'envoie pas de code.
   */
  function setupKeyboardDetection() {
    const onKey = (event) => {
      if (!event.isTrusted || !/^(Key|Digit|Arrow|Shift|Control|Alt|Space|Tab|Escape|F\d)/.test(event.code)) return;
      doc.documentElement.classList.add("pc-mobile-keyboard");
      doc.removeEventListener("keydown", onKey, true);
    };
    doc.addEventListener("keydown", onKey, true);
  }

  function setupImageGestures() {
    const imageZone = doc.querySelector("#drawing-screen .image-container");
    if (imageZone) {
      const gestures = bindImageGestures(imageZone, {
        isIgnored: (target) =>
          !!target?.closest?.("button, input, .video-controls-bar, .draggable-guide"),
        getTarget: () => imageZone.querySelector(".image-wrapper"),
        doubleTap: true,
        // Les repères de la grille se calent sur la taille affichée.
        onZoomEnd: () => globalObj.updateGridOverlay?.(),
        onSwipe: (direction) => {
          const id = direction === "next" ? "next-btn" : "prev-btn";
          const btn = doc.getElementById(id);
          if (btn && !btn.disabled) btn.click();
        },
      });
      // Nouvelle image : retour à la vue entière.
      const observer = new MutationObserver(() => gestures.reset());
      for (const id of ["current-image", "current-video"]) {
        const media = doc.getElementById(id);
        if (media) observer.observe(media, { attributes: true, attributeFilter: ["src"] });
      }
    }

    // L'agrandissement est recréé à chaque ouverture : écoute au niveau du body.
    bindImageGestures(doc.body, {
      isIgnored: (target) =>
        !target?.closest?.("#zoom-overlay") ||
        !!target.closest("button, input, .zoom-toolbar, .zoom-video-controls-bar"),
      getTarget: () => doc.querySelector("#zoom-overlay img, #zoom-overlay video"),
      onSwipe: (direction) => {
        const key = direction === "next" ? "ArrowRight" : "ArrowLeft";
        doc.dispatchEvent(
          new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }),
        );
      },
    });
  }

  // --- Première session : présentation des gestes --------------------------

  const GESTURES_SEEN_KEY = "posechrono-mobile-gestures-seen-v2";

  function translate(key, fallback) {
    const value = globalObj.i18next?.t?.(key, { defaultValue: fallback });
    return value && value !== key ? value : fallback;
  }

  function showGestureHintOnce() {
    try {
      if (globalObj.localStorage.getItem(GESTURES_SEEN_KEY)) return;
      globalObj.localStorage.setItem(GESTURES_SEEN_KEY, "1");
    } catch (_) {
      return;
    }
    const playButton = doc.getElementById("play-pause-btn");
    const isPaused = () => !doc.getElementById("pause-badge")?.classList.contains("hidden");
    const wasPlaying = !isPaused();
    if (wasPlaying) playButton?.click(); // le temps de lire

    const hint = doc.createElement("div");
    hint.id = "mobile-gesture-hint";
    const rows = [
      [
        '<path d="M7 8l-4 4 4 4M17 8l4 4-4 4M3 12h18"/>',
        "mobile.gestureSwipe",
        "Swipe to change image",
      ],
      [
        '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M10.5 8v5M8 10.5h5"/>',
        "mobile.gesturePinch",
        "Pinch or double-tap to zoom",
      ],
      [
        '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>',
        "mobile.gestureTap",
        "Tap the image to hide or show the controls",
      ],
      [
        '<circle cx="12" cy="12" r="3" fill="currentColor"/><circle cx="12" cy="12" r="8.5" stroke-dasharray="3 3.7"/>',
        "mobile.gestureHold",
        "Hold the image, or a button marked with a dot, for more options",
      ],
    ];
    for (const [icon, key, fallback] of rows) {
      const row = doc.createElement("p");
      const mark = doc.createElement("span");
      mark.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>`;
      row.append(mark, translate(key, fallback));
      hint.appendChild(row);
    }
    const ok = doc.createElement("button");
    ok.type = "button";
    ok.textContent = translate("mobile.gestureOk", "Got it");
    hint.appendChild(ok);
    hint.addEventListener("click", () => {
      hint.remove();
      if (wasPlaying && isPaused()) playButton?.click();
    });
    doc.body.appendChild(hint);
  }

  // --- Repères de la grille au doigt ---------------------------------------
  // js/plugin.js les déplace avec des événements souris : on les traduit.

  function sendMouse(target, type, touch) {
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: touch.clientX,
        clientY: touch.clientY,
      }),
    );
  }

  function setupGuideDragging() {
    // Ajouter un repère ferme la fenêtre de la grille : elle le cacherait.
    doc.addEventListener("click", (event) => {
      if (!event.target?.closest?.("#add-vertical-guide-btn, #add-horizontal-guide-btn")) return;
      setTimeout(() => {
        if (doc.getElementById("grid-config-popup")) globalObj.showGridConfig?.();
      }, 0);
    });

    onSingleTouch(".draggable-guide", (target, touch) => {
      const popup = doc.querySelector(FLOATING_POPUPS);
      popup?.classList.add(PEEK_CLASS);
      dragAsMouse(target, touch, { onEnd: () => popup?.classList.remove(PEEK_CLASS) });
    });
  }

  function onSingleTouch(selector, handler) {
    doc.addEventListener(
      "touchstart",
      (event) => {
        const target = event.target;
        if (event.touches.length !== 1 || !target?.closest?.(selector)) return;
        if (target.closest("button")) return; // ex. croix de fermeture du titre
        event.preventDefault();
        handler(target, event.touches[0]);
      },
      { passive: false },
    );
  }

  function dragAsMouse(target, firstTouch, { onMove, onEnd } = {}) {
    sendMouse(target, "mousedown", firstTouch);
    // L'élément touché peut être redessiné pendant le geste (repères). Il
    // quitte alors la page, mais continue de recevoir les événements : il faut
    // écouter sur lui, pas sur le document.
    const move = (e) => {
      if (e.cancelable) e.preventDefault();
      sendMouse(doc, "mousemove", e.changedTouches[0]);
      onMove?.();
    };
    const end = (e) => {
      target.removeEventListener("touchmove", move);
      target.removeEventListener("touchend", end);
      target.removeEventListener("touchcancel", end);
      sendMouse(doc, "mouseup", e.changedTouches[0]);
      onEnd?.();
    };
    target.addEventListener("touchmove", move, { passive: false });
    target.addEventListener("touchend", end);
    target.addEventListener("touchcancel", end);
  }

  // --- Fenêtres : déplacer par le titre, voir l'image pendant un réglage ----

  /** Garde toujours le titre attrapable (jamais hors de l'écran). */
  function keepPopupReachable(popup) {
    const rect = popup.getBoundingClientRect();
    const minLeft = 80 - rect.width;
    const left = Math.min(Math.max(rect.left, minLeft), globalObj.innerWidth - 80);
    const top = Math.min(Math.max(rect.top, 8), globalObj.innerHeight - 64);
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
  }

  function setupFloatingWindows() {
    onSingleTouch(WINDOW_HEADERS, (target, touch) => {
      const popup = target.closest(FLOATING_POPUPS);
      if (!popup) {
        dragAsMouse(target, touch);
        return;
      }
      dragAsMouse(target, touch, { onMove: () => keepPopupReachable(popup) });
      // Après le mousedown : la position actuelle vient d'être fixée en pixels.
      popup.classList.add("mobile-moved");
    });

    // Pendant qu'on fait glisser un curseur, seule sa ligne reste visible.
    doc.addEventListener(
      "touchstart",
      (event) => {
        const slider = event.target;
        if (!slider?.matches?.('input[type="range"]')) return;
        const popup = slider.closest(FLOATING_POPUPS);
        if (!popup) return;
        const row = slider.parentElement;
        popup.classList.add(PEEK_CLASS);
        row.classList.add("mobile-peek-keep");
        const stop = () => {
          slider.removeEventListener("touchend", stop);
          slider.removeEventListener("touchcancel", stop);
          popup.classList.remove(PEEK_CLASS);
          row.classList.remove("mobile-peek-keep");
        };
        slider.addEventListener("touchend", stop);
        slider.addEventListener("touchcancel", stop);
      },
      { passive: true },
    );
  }

  // --- Champs numériques : maintenir puis glisser verticalement ------------
  // Un appui bref ouvre toujours le clavier, et un glissement rapide fait
  // défiler la page. Le calcul (bornes, enregistrement) reste celui de
  // makeInputScrubbable dans js/plugin.js, piloté à la souris horizontalement.

  const SCRUB_HOLD_MS = 160;

  /** Nombre d'unités pour un déplacement : fin au début, rapide au loin. */
  function scrubUnits(distance) {
    const d = Math.abs(distance);
    return Math.sign(distance) * Math.round(d / 14 + Math.pow(d / 70, 2.2));
  }

  function setupNumberScrubbing() {
    doc.addEventListener(
      "touchstart",
      (event) => {
        const input = event.target;
        if (event.touches.length !== 1 || !input?.matches?.('input[type="number"]')) return;
        if (input.disabled || input.readOnly || !input.dataset.scrubbed) return;
        const first = event.touches[0];
        const x = first.clientX;
        const y = first.clientY;
        let bubble = null;

        const begin = () => {
          input.blur();
          bubble = doc.createElement("div");
          bubble.id = "mobile-scrub-bubble";
          bubble.textContent = input.value || "0";
          const rect = input.getBoundingClientRect();
          const center = rect.left + rect.width / 2;
          bubble.style.left = `${Math.min(Math.max(center, 48), globalObj.innerWidth - 48)}px`;
          bubble.style.top = `${Math.max(rect.top - 14, 100)}px`;
          doc.body.appendChild(bubble);
          input.classList.add("mobile-scrubbing");
          sendMouse(input, "mousedown", { clientX: x, clientY: y });
        };
        const timer = setTimeout(begin, SCRUB_HOLD_MS);

        const pixelsPerUnit =
          typeof UI_CONSTANTS !== "undefined" && Number(UI_CONSTANTS.SCRUB_SENSITIVITY) > 0
            ? Number(UI_CONSTANTS.SCRUB_SENSITIVITY)
            : 1;

        const move = (e) => {
          const touch = e.changedTouches[0];
          if (!bubble) {
            // Mouvement avant la fin de l'appui : c'est un défilement.
            if (Math.hypot(touch.clientX - x, touch.clientY - y) > 8) stop();
            return;
          }
          if (e.cancelable) e.preventDefault();
          sendMouse(doc, "mousemove", {
            clientX: x + scrubUnits(y - touch.clientY) * pixelsPerUnit,
            clientY: y,
          });
          bubble.textContent = input.value || "0";
        };
        const noMenu = (e) => e.preventDefault();
        const stop = () => {
          clearTimeout(timer);
          input.removeEventListener("touchmove", move);
          input.removeEventListener("touchend", end);
          input.removeEventListener("touchcancel", end);
          input.removeEventListener("contextmenu", noMenu);
        };
        const end = (e) => {
          stop();
          if (!bubble) return;
          if (e.cancelable) e.preventDefault(); // pas de clavier après le geste
          bubble.remove();
          input.classList.remove("mobile-scrubbing");
          sendMouse(doc, "mouseup", { clientX: x, clientY: y });
        };
        input.addEventListener("touchmove", move, { passive: false });
        input.addEventListener("touchend", end);
        input.addEventListener("touchcancel", end);
        input.addEventListener("contextmenu", noMenu);
      },
      { passive: true },
    );
  }

  // --- Étapes personnalisées : réordonner par la poignée -------------------
  // Le glisser-déposer HTML ne réagit pas au doigt : on appelle directement
  // les fonctions que js/plugin.js utilise pour la souris.

  function setupStepReordering() {
    onSingleTouch(".step-item-drag-handle", (target) => {
      const handle = target.closest(".step-item-drag-handle");
      const index = handle.dataset.stepIndex;
      const transfer = { setDragImage() {}, setData() {}, getData: () => index };
      const asDragEvent = (touch) => ({
        target: handle,
        clientX: touch?.clientX ?? 0,
        clientY: touch?.clientY ?? 0,
        altKey: false,
        dataTransfer: transfer,
        preventDefault() {},
      });
      const stepUnder = (touch) =>
        doc
          .elementFromPoint(globalObj.innerWidth / 2, touch.clientY)
          ?.closest?.(".step-item[data-step-index]");

      let over = null;
      let lastTouch = null;
      globalObj.dragStep(asDragEvent(null), index);

      const move = (e) => {
        if (e.cancelable) e.preventDefault();
        lastTouch = e.changedTouches[0];
        over = stepUnder(lastTouch) || over;
        if (over) globalObj.handleDragOver(asDragEvent(lastTouch), over);
      };
      const finish = (e) => {
        handle.removeEventListener("touchmove", move);
        handle.removeEventListener("touchend", finish);
        handle.removeEventListener("touchcancel", finish);
        const target = over;
        if (e.type === "touchend" && target && target.dataset.stepIndex !== index) {
          globalObj.dropStep(asDragEvent(lastTouch), target.dataset.stepIndex, target);
        }
        globalObj.handleDragEnd();
      };
      handle.addEventListener("touchmove", move, { passive: false });
      handle.addEventListener("touchend", finish);
      handle.addEventListener("touchcancel", finish);
    });
  }

  // --- Restes de la souris -------------------------------------------------

  function setupMouseLeftovers() {
    // Bulles de l'historique : au tactile, rien ne les fermait.
    doc.addEventListener(
      "touchstart",
      (event) => {
        if (event.target?.closest?.(".heatmap-cell")) return;
        doc
          .querySelectorAll(".timeline-tooltip.visible, .timeline-custom-tooltip.visible")
          .forEach((el) => el.classList.remove("visible"));
      },
      { passive: true },
    );
    // Appui long sur « Accueil » : ouvrait les raccourcis clavier.
    doc.addEventListener(
      "contextmenu",
      (event) => {
        if (!event.target?.closest?.("#settings-btn")) return;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
  }

  // --- Avis de nouvelle version --------------------------------------------
  // Même source que l'app desktop : la dernière version publiée sur GitHub.
  // L'APK s'ouvre dans le navigateur du téléphone ; Android demande toujours de
  // confirmer l'installation.

  const RELEASES_API =
    "https://api.github.com/repos/Melancaliah/PoseChrono/releases/latest";
  const DOWNLOAD_PREFIX =
    "https://github.com/Melancaliah/PoseChrono/releases/download/";
  const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
  const UPDATE_REMINDER_INTERVAL_MS = 24 * 60 * 60 * 1000;
  const UPDATE_REMINDER_KEY = "posechrono-mobile-update-reminder";

  /**
   * Version plus récente avec un APK à télécharger, sinon null. Une version
   * publiée sans APK (Eagle / Windows seulement) ne déclenche pas d'avis.
   */
  function findUpdate(release, currentVersion) {
    const parse = (value) => {
      const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value || "").trim());
      return match ? match.slice(1).map(Number) : null;
    };
    const latest = parse(release?.tag_name);
    const current = parse(currentVersion);
    if (!latest || !current || release.draft || release.prerelease) return null;
    const at = latest.findIndex((part, i) => part !== current[i]);
    if (at < 0 || latest[at] < current[at]) return null;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const url = assets
      .map((asset) => String(asset?.browser_download_url || ""))
      .find((link) => link.startsWith(DOWNLOAD_PREFIX) && /\.apk$/i.test(link));
    return url ? { version: latest.join("."), url } : null;
  }

  function setupUpdateNotice() {
    if (!globalObj.poseChronoMobile.native) return;
    let lastCheckAt = 0;

    const wasRemindedRecently = (version) => {
      try {
        const saved = JSON.parse(globalObj.localStorage.getItem(UPDATE_REMINDER_KEY));
        return (
          saved?.version === version && Date.now() - saved.at < UPDATE_REMINDER_INTERVAL_MS
        );
      } catch (_) {
        return false;
      }
    };

    const check = async () => {
      // Jamais pendant une session ou un bilan : on réessaiera au retour.
      if (doc.getElementById("settings-screen")?.classList.contains("hidden")) return;
      if (Date.now() - lastCheckAt < UPDATE_CHECK_INTERVAL_MS) return;
      lastCheckAt = Date.now();
      let update = null;
      try {
        const response = await fetch(RELEASES_API, {
          headers: { Accept: "application/vnd.github+json" },
        });
        if (!response.ok) return;
        update = findUpdate(await response.json(), globalObj.poseChronoMobile.version);
      } catch (_) {
        lastCheckAt = 0; // hors connexion : nouvel essai au prochain passage
        return;
      }
      if (!update || wasRemindedRecently(update.version)) return;
      try {
        globalObj.localStorage.setItem(
          UPDATE_REMINDER_KEY,
          JSON.stringify({ version: update.version, at: Date.now() }),
        );
      } catch (_) {}
      globalObj.showPoseChronoToast?.({
        type: "info",
        message:
          globalObj.i18next?.t?.("update.available", { version: update.version }) ||
          `PoseChrono v${update.version}`,
        actionLabel: translate("update.download", "Download"),
        onAction: () => {
          void globalObj.getPoseChronoPlatform?.().system.openExternal(update.url);
        },
        duration: 15000,
      });
    };

    setTimeout(check, 5000);
    globalObj.addEventListener("posechrono:mobile-resume", () => setTimeout(check, 1500));
    const home = doc.getElementById("settings-screen");
    if (home) {
      new MutationObserver(() => setTimeout(check, 1500)).observe(home, {
        attributes: true,
        attributeFilter: ["class"],
      });
    }
  }

  // --- Synchro en réseau local : autorisation d'Android 17 -----------------

  function setupLocalNetworkAccess() {
    const network = globalObj.getPoseChronoPlatform?.().network;
    if (!network) return;
    let granted = false;
    network.localAccess().then((value) => {
      granted = value;
    });
    doc.addEventListener(
      "click",
      (event) => {
        const button = event.target?.closest?.(
          "#sync-session-join-btn, #sync-session-relay-url-save-btn",
        );
        if (granted || !button) return;
        if (!doc.getElementById("sync-conn-local-btn")?.classList.contains("active")) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        network.localAccess({ request: true }).then((value) => {
          if (!value) {
            globalObj.showPoseChronoToast?.({
              type: "warning",
              message: translate(
                "mobile.localNetworkDenied",
                "Android blocks access to the local network. Allow it in the app permissions.",
              ),
              duration: 6000,
            });
            return;
          }
          granted = true;
          button.click();
        });
      },
      true,
    );
  }

  // --- Plein écran pendant la session --------------------------------------

  function setupImmersiveSession() {
    const drawingScreen = doc.getElementById("drawing-screen");
    if (!drawingScreen) return;
    let active = false;
    const update = () => {
      const next = !drawingScreen.classList.contains("hidden");
      if (next === active) return;
      active = next;
      if (!active) setFiltersOpen(false);
      const platform = globalObj.getPoseChronoPlatform?.();
      platform?.screen?.setImmersive?.(active);
      globalObj.scheduleScreenWakeLockUpdate?.();
      if (active) setTimeout(showGestureHintOnce, 400);
    };
    new MutationObserver(update).observe(drawingScreen, {
      attributes: true,
      attributeFilter: ["class"],
    });
    update();
  }

  // « Clique pour passer... » : formulation tactile. Fait avant la traduction de
  // la page par js/plugin.js, qui lit cet attribut.
  doc
    .querySelector('[data-i18n="modes.relax.clickToNext"]')
    ?.setAttribute("data-i18n", "mobile.tapToNext");

  function init() {
    moveTitlebarButtonsIntoCard();
    setupHistoryScroll();
    createFiltersButton();
    setupKeyboardDetection();
    setupVideoControls();
    setupImageGestures();
    setupGuideDragging();
    setupFloatingWindows();
    setupNumberScrubbing();
    setupStepReordering();
    setupMouseLeftovers();
    setupUpdateNotice();
    setupLocalNetworkAccess();
    setupImmersiveSession();
  }

  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})(typeof window !== "undefined" ? window : globalThis);
