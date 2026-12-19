import { describe, it, expect, beforeEach } from "vitest";
import { loadSharedModule } from "../../../helpers/load-shared-module.js";

const shared = loadSharedModule("packages/shared/timer-tick-utils.js");
const utils = shared.createTimerTickUtils();

/**
 * Horloge + file de timers entièrement simulées : on contrôle le temps réel
 * (now) indépendamment du moment où les timers se déclenchent, ce qui permet
 * de simuler un thread bloqué ou un onglet ralenti.
 */
function createFakeClock() {
  let t = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimeoutFn: (fn, delay) => {
      seq += 1;
      timers.set(seq, { fn, at: t + Math.max(0, delay) });
      return seq;
    },
    clearTimeoutFn: (id) => {
      timers.delete(id);
    },
    pending: () => timers.size,
    // Avance le temps en déclenchant les timers à l'heure (cas nominal).
    advance(ms) {
      const target = t + ms;
      for (;;) {
        let nextId = null;
        let nextAt = Infinity;
        for (const [id, timer] of timers) {
          if (timer.at < nextAt) {
            nextAt = timer.at;
            nextId = id;
          }
        }
        if (nextId === null || nextAt > target) break;
        t = nextAt;
        const { fn } = timers.get(nextId);
        timers.delete(nextId);
        fn();
      }
      t = target;
    },
    // Le temps passe SANS que les timers ne se déclenchent (thread bloqué),
    // puis le prochain timer en attente se déclenche en retard.
    blockThenFire(ms) {
      t += ms;
      const ids = [...timers.keys()];
      if (!ids.length) return;
      const id = ids[0];
      const { fn } = timers.get(id);
      timers.delete(id);
      fn();
    },
  };
}

describe("timer-tick-utils / createSecondTicker", () => {
  let clock;
  let ticks;
  let ticker;

  beforeEach(() => {
    clock = createFakeClock();
    ticks = [];
    ticker = utils.createSecondTicker({
      onTick: (info) => ticks.push(info),
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
    });
  });

  it("est exposé par createTimerTickUtils", () => {
    expect(typeof utils.createSecondTicker).toBe("function");
  });

  it("ne tique pas avant 1 s puis tique une fois par seconde", () => {
    ticker.start();
    clock.advance(999);
    expect(ticks.length).toBe(0);
    clock.advance(1);
    expect(ticks.length).toBe(1);
    clock.advance(4000);
    expect(ticks.length).toBe(5);
    expect(ticks.every((t) => t.isCatchUp === false)).toBe(true);
  });

  it("rattrape les secondes perdues quand le thread a été bloqué", () => {
    ticker.start();
    clock.blockThenFire(3500); // 3,5 s réelles écoulées, un seul déclenchement
    expect(ticks.length).toBe(3);
    // Seul le dernier tick de la salve n'est pas marqué comme rattrapage.
    expect(ticks.map((t) => t.isCatchUp)).toEqual([true, true, false]);
    // Recalé : le tick suivant tombe à t=4000, pas à t=4500.
    clock.advance(499);
    expect(ticks.length).toBe(3);
    clock.advance(1);
    expect(ticks.length).toBe(4);
  });

  it("ne dérive pas même si chaque timer se déclenche en retard", () => {
    ticker.start();
    // 60 déclenchements chacun 30 ms en retard : setInterval aurait perdu ~1,8 s.
    for (let i = 0; i < 60; i += 1) {
      clock.blockThenFire(i === 0 ? 1030 : 1000);
    }
    expect(ticks.length).toBe(60);
  });

  it("stop() annule tout tick futur", () => {
    ticker.start();
    clock.advance(1000);
    ticker.stop();
    clock.advance(10000);
    expect(ticks.length).toBe(1);
    expect(ticker.isRunning()).toBe(false);
    expect(clock.pending()).toBe(0);
  });

  it("interrompt le rattrapage si onTick arrête l'horloge", () => {
    const local = [];
    const t = utils.createSecondTicker({
      onTick: () => {
        local.push(1);
        if (local.length === 2) t.stop();
      },
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
    });
    t.start();
    clock.blockThenFire(5000);
    expect(local.length).toBe(2);
    expect(clock.pending()).toBe(0);
  });

  it("interrompt le rattrapage si onTick redémarre l'horloge", () => {
    const local = [];
    const t = utils.createSecondTicker({
      onTick: () => {
        local.push(clock.now());
        if (local.length === 1) t.start(); // ex. mode mémoire : nouvelle phase
      },
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
    });
    t.start();
    clock.blockThenFire(5000); // 5 ticks dus, mais restart au 1er
    expect(local.length).toBe(1);
    // La nouvelle phase repart de zéro : prochain tick 1 s après le restart.
    clock.advance(999);
    expect(local.length).toBe(1);
    clock.advance(1);
    expect(local.length).toBe(2);
  });

  it("start() répété ne crée pas de timers en double", () => {
    ticker.start();
    ticker.start();
    ticker.start();
    expect(clock.pending()).toBe(1);
    clock.advance(1000);
    expect(ticks.length).toBe(1);
  });

  it("borne le rattrapage avec maxCatchUpTicks", () => {
    const local = [];
    const t = utils.createSecondTicker({
      onTick: () => local.push(1),
      maxCatchUpTicks: 10,
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
    });
    t.start();
    clock.blockThenFire(100000);
    expect(local.length).toBe(10);
    // Retard résiduel abandonné : prochain tick 1 s après.
    clock.advance(1000);
    expect(local.length).toBe(11);
  });

  it("ne tique jamais en avance si un timer se déclenche un peu tôt", () => {
    ticker.start();
    // Simule un déclenchement 2 ms trop tôt.
    clock.blockThenFire(998);
    expect(ticks.length).toBe(0);
    // Il s'est reprogrammé pour l'échéance exacte.
    clock.advance(2);
    expect(ticks.length).toBe(1);
  });
});

describe("timer-tick-utils / règles existantes (non-régression)", () => {
  it("shouldAutoAdvanceOnTimerEnd à 0, sauf mémoire flash", () => {
    expect(utils.shouldAutoAdvanceOnTimerEnd({ timeRemaining: 0, sessionMode: "classic" })).toBe(true);
    expect(utils.shouldAutoAdvanceOnTimerEnd({ timeRemaining: 1, sessionMode: "classic" })).toBe(false);
    expect(
      utils.shouldAutoAdvanceOnTimerEnd({ timeRemaining: 0, sessionMode: "memory", memoryType: "flash" }),
    ).toBe(false);
  });

  it("getTickSoundDecision joue dans la fenêtre finale uniquement", () => {
    expect(
      utils.getTickSoundDecision({ soundEnabled: true, selectedDuration: 60, timeRemaining: 5 }).playTick,
    ).toBe(true);
    expect(
      utils.getTickSoundDecision({ soundEnabled: true, selectedDuration: 60, timeRemaining: 30 }).playTick,
    ).toBe(false);
    expect(
      utils.getTickSoundDecision({ soundEnabled: false, selectedDuration: 60, timeRemaining: 5 }).playTick,
    ).toBe(false);
  });
});
