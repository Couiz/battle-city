import init, { GameCore } from '../pkg/tank_core.js';
import { KILL_POINTS } from './constants.js';

let initialization;

export function initCore(wasmBytes) {
  if (!initialization) {
    const source = wasmBytes === undefined ? undefined : { module_or_path: wasmBytes };
    initialization = init(source);
    initialization.catch(() => { initialization = undefined; });
  }
  return initialization;
}

function refresh(state) {
  const snapshot = state.core.snapshot();
  Object.assign(state, {
    stageIndex: snapshot.stageIndex,
    stageNumber: snapshot.stageNumber,
    score: snapshot.score,
    lives: snapshot.lives,
    eagleAlive: snapshot.eagleAlive,
    elapsedMs: snapshot.elapsedMs,
    phase: snapshot.phase,
    remainingEnemies: snapshot.remainingEnemies,
    pendingPowerup: snapshot.pendingPowerup,
    kills: snapshot.kills,
    level: snapshot.level,
    tanks: snapshot.tanks,
    bullets: snapshot.bullets,
    powerups: snapshot.powerups,
    effects: snapshot.effects,
  });
  state.player = snapshot.tanks.find((tank) => tank.side === 'player');
  state.sounds.length = 0;
  state.sounds.push(...snapshot.sounds);
}

export function createGameState({ stageIndex = 0, seed } = {}) {
  const resolvedSeed = seed ?? (Math.random() * 2 ** 32) >>> 0;
  const state = {
    core: new GameCore(stageIndex >>> 0, resolvedSeed >>> 0),
    controls: { dir: null, shoot: false },
    sounds: [],
  };
  refresh(state);
  return state;
}

export function tick(state, dtMs) {
  state.core.set_controls(state.controls.dir ?? -1, state.controls.shoot);
  state.controls.shoot = false;
  state.core.tick(dtMs);
  refresh(state);
}

export function startStage(state, stageIndex) {
  state.core.start_stage(stageIndex >>> 0);
  refresh(state);
}

export function stageNumber(state) {
  return state.stageNumber;
}

export function stageTally(state) {
  return ['basic', 'fast', 'power', 'armor'].map((kind) => ({
    kind,
    count: state.kills[kind],
    points: state.kills[kind] * KILL_POINTS[kind],
  }));
}

export function totalPoints(state) {
  return stageTally(state).reduce((sum, row) => sum + row.points, 0);
}
