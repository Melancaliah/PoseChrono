(function initPoseChronoSharedTimerTickUtils(globalScope) {
  "use strict";

  const globalObj = globalScope || (typeof window !== "undefined" ? window : {});
  const sharedRoot = globalObj.PoseChronoShared || {};

  function toNumber(value, fallback = 0) {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
  }

  function isCustomPauseStep(sessionMode, customQueue, currentStepIndex) {
    if (String(sessionMode) !== "custom") return false;
    const queue = Array.isArray(customQueue) ? customQueue : [];
    const index = Math.max(0, Math.round(toNumber(currentStepIndex, 0)));
    return queue[index]?.type === "pause";
  }

  function shouldEnterMemoryHiddenPhase(state) {
    return (
      String(state?.sessionMode) === "memory" &&
      String(state?.memoryType) === "flash" &&
      toNumber(state?.timeRemaining, 0) < 0 &&
      !state?.memoryHidden
    );
  }

  function shouldAdvanceFromMemoryHiddenPhase(state) {
    return (
      String(state?.sessionMode) === "memory" &&
      String(state?.memoryType) === "flash" &&
      !!state?.memoryHidden &&
      toNumber(state?.timeRemaining, 0) < 0
    );
  }

  function getTickSoundDecision(state) {
    if (!state?.soundEnabled) {
      return { playTick: false, volume: 0 };
    }
    const timeRemaining = toNumber(state.timeRemaining, 0);
    const selectedDuration = Math.max(0, toNumber(state.selectedDuration, 0));
    const isCustomPause = !!state.isCustomPause;
    const thresholdOverride = state.thresholdOverride != null
      ? Number(state.thresholdOverride)
      : null;
    const threshold =
      thresholdOverride != null && Number.isFinite(thresholdOverride) && thresholdOverride >= 0
        ? thresholdOverride
        : Math.min(selectedDuration * 0.2, 15);
    if (
      !isCustomPause &&
      threshold > 0 &&
      timeRemaining <= threshold &&
      timeRemaining > 0
    ) {
      return {
        playTick: true,
        volume: (threshold - timeRemaining) / threshold,
      };
    }
    return { playTick: false, volume: 0 };
  }

  function shouldPlayEndSound(state) {
    if (!state?.soundEnabled) return false;
    const isMemoryFlash =
      String(state?.sessionMode) === "memory" &&
      String(state?.memoryType) === "flash";
    return toNumber(state?.timeRemaining, 0) === 0 && !isMemoryFlash;
  }

  function shouldAutoAdvanceOnTimerEnd(state) {
    const isMemoryFlash =
      String(state?.sessionMode) === "memory" &&
      String(state?.memoryType) === "flash";
    return toNumber(state?.timeRemaining, 0) <= 0 && !isMemoryFlash;
  }

  /**
   * Horloge "une fois par seconde" recalée sur le temps réel.
   *
   * Remplace setInterval(fn, 1000) : setInterval accumule du retard dès que le
   * thread principal est occupé (décodage d'image, export, sync) ou que la
   * fenêtre est en arrière-plan (timers ralentis par le navigateur). Ici, chaque
   * déclenchement calcule combien de secondes RÉELLES se sont écoulées et appelle
   * onTick autant de fois (rattrapage), puis se recale sur la prochaine échéance.
   *
   * Garanties :
   * - premier tick exactement intervalMs après start() (comme setInterval) ;
   * - jamais de tick "en avance" ;
   * - si onTick arrête l'horloge (stop) ou la redémarre (start), le rattrapage
   *   en cours s'interrompt immédiatement ;
   * - onTick reçoit { isCatchUp } : true pour les ticks de rattrapage qui ne sont
   *   pas le dernier de la salve (utile pour ne pas jouer N sons d'un coup).
   *
   * @param {Object} options
   * @param {Function} options.onTick - appelé une fois par seconde écoulée
   * @param {number} [options.intervalMs=1000]
   * @param {number} [options.maxCatchUpTicks=3600] - garde-fou anti-boucle
   * @param {Function} [options.now] - horloge monotone (ms)
   * @param {Function} [options.setTimeoutFn]
   * @param {Function} [options.clearTimeoutFn]
   */
  function createSecondTicker(options = {}) {
    const onTick = typeof options.onTick === "function" ? options.onTick : () => {};
    const intervalMs = Math.max(1, toNumber(options.intervalMs, 1000));
    const maxCatchUpTicks = Math.max(1, Math.round(toNumber(options.maxCatchUpTicks, 3600)));
    const now =
      typeof options.now === "function"
        ? options.now
        : () =>
            typeof performance !== "undefined" && typeof performance.now === "function"
              ? performance.now()
              : Date.now();
    const setTimeoutFn =
      typeof options.setTimeoutFn === "function" ? options.setTimeoutFn : setTimeout;
    const clearTimeoutFn =
      typeof options.clearTimeoutFn === "function" ? options.clearTimeoutFn : clearTimeout;

    let handle = null;
    let nextTickAt = 0;
    let running = false;
    let generation = 0;

    function clearHandle() {
      if (handle !== null) {
        clearTimeoutFn(handle);
        handle = null;
      }
    }

    function schedule() {
      clearHandle();
      const delay = Math.max(0, nextTickAt - now());
      handle = setTimeoutFn(fire, delay);
    }

    function fire() {
      handle = null;
      if (!running) return;
      const myGeneration = generation;
      const firedAt = now();

      // Nombre de secondes échues, calculé une seule fois : si onTick est lent,
      // on ne part pas en course-poursuite infinie.
      let due = 0;
      if (firedAt >= nextTickAt) {
        due = Math.floor((firedAt - nextTickAt) / intervalMs) + 1;
      }
      const toRun = Math.min(due, maxCatchUpTicks);

      for (let i = 0; i < toRun; i += 1) {
        if (!running || myGeneration !== generation) return;
        nextTickAt += intervalMs;
        onTick({ isCatchUp: i < toRun - 1 });
      }

      if (!running || myGeneration !== generation) return;
      if (due > maxCatchUpTicks) {
        // Garde-fou : on abandonne le retard résiduel plutôt que de boucler.
        nextTickAt = now() + intervalMs;
      }
      schedule();
    }

    return {
      start() {
        clearHandle();
        running = true;
        generation += 1;
        nextTickAt = now() + intervalMs;
        schedule();
      },
      stop() {
        running = false;
        generation += 1;
        clearHandle();
      },
      isRunning() {
        return running;
      },
    };
  }

  function createTimerTickUtils() {
    return {
      isCustomPauseStep,
      shouldEnterMemoryHiddenPhase,
      shouldAdvanceFromMemoryHiddenPhase,
      getTickSoundDecision,
      shouldPlayEndSound,
      shouldAutoAdvanceOnTimerEnd,
      createSecondTicker,
    };
  }

  sharedRoot.createTimerTickUtils = createTimerTickUtils;
  globalObj.PoseChronoShared = sharedRoot;
})(typeof window !== "undefined" ? window : globalThis);
