import {
  PLAYER_LIVES, PLAYER_SPAWN, SPAWN_SHIELD_MS, RESPAWN_DELAY_MS, DIR,
  KILL_POINTS, CELL, TANK_PX,
} from './constants.js';
import { parseLevel, eagleCells } from './level.js';
import { rectsOverlap } from './collision.js';
import { STAGE_MAPS, STAGE_ENEMY_MIX } from './levels-data.js';
// remainingEnemies nie jest jeszcze wywoływane w tym pliku — czeka na warunek
// zaliczenia planszy (`stageCleared`) w Zadaniu 12.
import { createSpawner, trySpawn, updateEnemyAI, remainingEnemies } from './enemy-ai.js';
import {
  createTank, moveTank, giveShield, isShielded, updateTimers,
} from './entities/tank.js';
import { spawnBulletFor, updateBullet } from './entities/bullet.js';
import { dropPowerup, applyPowerup, updateShovel } from './entities/powerup.js';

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
    spawner: createSpawner(STAGE_ENEMY_MIX[mapIndex], rng),
    score: 0,
    lives: PLAYER_LIVES,
    player,
    tanks: [player],
    bullets: [],
    powerups: [],
    effects: [],
    eagleAlive: true,
    freezeMs: 0,
    shovelMs: 0,
    shovelRestore: null,
    pendingPowerup: false,   // zestrzelono błyskającego wroga — bonus czeka na wystawienie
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
  if (tank.side === 'enemy') {
    state.kills[tank.kind] += 1;
    state.score += KILL_POINTS[tank.kind];
    if (tank.flashing) state.pendingPowerup = true;
  }
  return true;
}

// Prostokąt bazy — cel zastępczy dla AI, gdy gracz akurat nie żyje.
function eagleRect(state) {
  const cells = eagleCells(state.level);
  if (!cells.length) return state.player.rect;
  const x = Math.min(...cells.map((c) => c.cx)) * CELL;
  const y = Math.min(...cells.map((c) => c.cy)) * CELL;
  return { x, y, w: TANK_PX, h: TANK_PX };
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

  const spawned = trySpawn(state.spawner, state.level, state.tanks, dtMs);
  if (spawned) {
    // Zamrożenie z zegara obejmuje też wrogów pojawiających się w jego trakcie.
    if (state.freezeMs > 0) spawned.frozenMs = state.freezeMs;
    state.tanks.push(spawned);
  }

  const targetRect = state.player.dead ? eagleRect(state) : state.player.rect;
  for (const tank of state.tanks) {
    if (tank.side !== 'enemy') continue;
    const { shoot: wantsShoot } = updateEnemyAI(tank, state.level, targetRect, state.rng, dtMs);
    if (wantsShoot) shoot(state, tank);
  }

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

  if (state.pendingPowerup) {
    state.pendingPowerup = false;
    dropPowerup(state, state.rng);
  }

  if (state.freezeMs > 0) state.freezeMs = Math.max(0, state.freezeMs - dtMs);
  updateShovel(state, dtMs);

  for (const powerup of state.powerups) {
    if (powerup.taken || state.player.dead) continue;
    if (rectsOverlap(powerup.rect, state.player.rect)) {
      powerup.taken = true;
      applyPowerup(state, powerup.kind);
    }
  }
  state.powerups = state.powerups.filter((p) => !p.taken);

  for (const effect of state.effects) effect.msLeft -= dtMs;
  state.effects = state.effects.filter((e) => e.msLeft > 0);

  // Gracz zostaje na liście nawet martwy — czeka na respawn.
  state.tanks = state.tanks.filter((t) => t.side === 'player' || !t.dead);
}
