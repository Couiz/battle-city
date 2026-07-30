import {
  PLAYER_LIVES, PLAYER_SPAWN, SPAWN_SHIELD_MS, RESPAWN_DELAY_MS, DIR,
} from './constants.js';
import { parseLevel } from './level.js';
import { STAGE_MAPS } from './levels-data.js';
// upgradeTank nie jest jeszcze wywoływane w tym pliku — czeka na obsługę
// bonusu-gwiazdy (podniesienie stopnia gracza) w Zadaniu 11.
import {
  createTank, moveTank, upgradeTank, giveShield, isShielded, updateTimers,
} from './entities/tank.js';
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
  } else if (event.type === 'tank') {
    hitTank(state, event.tank);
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
    respawnMs: 0,
  };
}

// Zwraca true, jeśli czołg zginął od tego trafienia.
export function hitTank(state, tank) {
  if (tank.dead || tank.spawnBlinkMs > 0) return false;
  if (isShielded(tank)) return false;

  tank.armorHits -= 1;
  if (tank.armorHits > 0) return false;

  tank.dead = true;
  state.effects.push({ kind: 'boom', x: tank.rect.x, y: tank.rect.y, msLeft: 150 });
  if (tank.side === 'player') {
    state.lives -= 1;
    state.respawnMs = RESPAWN_DELAY_MS;
  }
  return true;
}

export function respawnPlayer(state) {
  if (state.lives <= 0) return;
  const player = state.player;
  player.dead = false;
  player.tier = 0;
  player.armorHits = 1;
  player.rect.x = PLAYER_SPAWN.x;
  player.rect.y = PLAYER_SPAWN.y;
  player.dir = DIR.UP;
  player.moveDir = null;
  player.slide = null;
  giveShield(player, SPAWN_SHIELD_MS);
  state.respawnMs = 0;
}

// Jeden krok logiki o stałej długości. Kolejne zadania dopisują tu aktualizacje
// czołgów, pocisków i bonusów.
export function tick(state, dtMs) {
  state.elapsedMs += dtMs;
  state.player.moveDir = state.controls.dir;
  for (const tank of state.tanks) moveTank(tank, state.level, state.tanks, dtMs);
  for (const tank of state.tanks) updateTimers(tank, dtMs);

  if (state.player.dead && state.lives > 0) {
    state.respawnMs -= dtMs;
    if (state.respawnMs <= 0) respawnPlayer(state);
  }

  if (state.controls.shoot && !state.player.dead) shoot(state, state.player);

  for (const bullet of state.bullets) {
    const events = updateBullet(bullet, state.level, state.tanks, state.bullets, dtMs);
    for (const event of events) applyBulletEvent(state, bullet, event);
  }
  state.bullets = state.bullets.filter((b) => !b.dead);

  for (const effect of state.effects) effect.msLeft -= dtMs;
  state.effects = state.effects.filter((e) => e.msLeft > 0);
}
