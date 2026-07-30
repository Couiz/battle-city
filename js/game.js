import { PLAYER_LIVES, PLAYER_SPAWN, DIR } from './constants.js';
import { parseLevel } from './level.js';
import { STAGE_MAPS } from './levels-data.js';
import { createTank, moveTank } from './entities/tank.js';
import { spawnBulletFor, updateBullet } from './entities/bullet.js';

// Ile pocisków gracz może mieć jednocześnie w powietrzu przy danym stopniu.
function maxBullets(tank) {
  if (tank.side !== 'player') return 1;
  return (tank.tier ?? 0) >= 2 ? 2 : 1;
}

export function canShoot(state, tank) {
  const live = state.bullets.filter((b) => !b.dead && b.owner === tank).length;
  return live < maxBullets(tank);
}

export function shoot(state, tank) {
  if (!canShoot(state, tank)) return null;
  const bullet = spawnBulletFor(tank);
  state.bullets.push(bullet);
  return bullet;
}

function applyBulletEvent(state, bullet, event) {
  if (event.type === 'eagle') {
    state.eagleAlive = false;
    state.effects.push({ kind: 'bigboom', x: bullet.rect.x - 8, y: bullet.rect.y - 8, msLeft: 400 });
  } else if (event.type === 'brick' || event.type === 'steel' || event.type === 'bullet') {
    state.effects.push({ kind: 'boom', x: bullet.rect.x - 6, y: bullet.rect.y - 6, msLeft: 150 });
  }
}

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

  if (state.controls.shoot) shoot(state, state.player);

  for (const bullet of state.bullets) {
    const events = updateBullet(bullet, state.level, state.tanks, state.bullets, dtMs);
    for (const event of events) applyBulletEvent(state, bullet, event);
  }
  state.bullets = state.bullets.filter((b) => !b.dead);

  for (const effect of state.effects) effect.msLeft -= dtMs;
  state.effects = state.effects.filter((e) => e.msLeft > 0);
}
