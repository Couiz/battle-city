import { PLAYER_LIVES } from './constants.js';
import { parseLevel } from './level.js';
import { STAGE_MAPS } from './levels-data.js';

export function createGameState({ stageIndex = 0, rng = Math.random } = {}) {
  const mapIndex = stageIndex % STAGE_MAPS.length;
  return {
    rng,
    stageIndex,
    level: parseLevel(STAGE_MAPS[mapIndex], stageIndex + 1),
    score: 0,
    lives: PLAYER_LIVES,
    tanks: [],
    bullets: [],
    powerups: [],
    effects: [],
    eagleAlive: true,
    elapsedMs: 0,
    kills: { basic: 0, fast: 0, power: 0, armor: 0 },
    phase: 'playing',
  };
}

// Jeden krok logiki o stałej długości. Kolejne zadania dopisują tu aktualizacje
// czołgów, pocisków i bonusów.
export function tick(state, dtMs) {
  state.elapsedMs += dtMs;
}
