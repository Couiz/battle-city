import { PLAYER_LIVES, PLAYER_SPAWN, DIR } from './constants.js';
import { parseLevel } from './level.js';
import { STAGE_MAPS } from './levels-data.js';
import { createTank, moveTank } from './entities/tank.js';

export function createGameState({ stageIndex = 0, rng = Math.random } = {}) {
  const mapIndex = stageIndex % STAGE_MAPS.length;
  const player = createTank({
    side: 'player', kind: 'player',
    x: PLAYER_SPAWN.x, y: PLAYER_SPAWN.y, dir: DIR.UP,
  });
  return {
    rng,
    stageIndex,
    level: parseLevel(STAGE_MAPS[mapIndex], stageIndex + 1),
    score: 0,
    lives: PLAYER_LIVES,
    player,
    tanks: [player],
    bullets: [],
    powerups: [],
    effects: [],
    eagleAlive: true,
    elapsedMs: 0,
    kills: { basic: 0, fast: 0, power: 0, armor: 0 },
    phase: 'playing',
    controls: { dir: null, shoot: false },
  };
}

// Jeden krok logiki o stałej długości. Kolejne zadania dopisują tu aktualizacje
// czołgów, pocisków i bonusów.
export function tick(state, dtMs) {
  state.elapsedMs += dtMs;
  state.player.moveDir = state.controls.dir;
  for (const tank of state.tanks) moveTank(tank, state.level, state.tanks, dtMs);
}
