import {
  PLAYER_LIVES, PLAYER_SPAWN, SPAWN_SHIELD_MS, DIR, CELL, TANK_PX,
  STAGE_COUNT, KILL_POINTS,
} from './constants.js';
import { parseLevel, eagleCells } from './level.js';
import { destroyTank } from './kill.js';
import { rectsOverlap } from './collision.js';
import { STAGE_MAPS, STAGE_ENEMY_MIX } from './levels-data.js';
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

// Jedyną bramką jest limit pocisków w locie — jak w oryginale, gdzie strzał
// wyzwala zbocze przycisku ($E122), więc „karabin maszynowy" z trzymania
// nie istnieje i cooldown czasowy nie jest potrzebny.
export function canShoot(state, tank) {
  const live = state.bullets.filter((b) => !b.dead && b.owner === tank).length;
  return live < maxBullets(tank);
}

export function shoot(state, tank) {
  if (!canShoot(state, tank)) return null;
  const bullet = spawnBulletFor(tank);
  state.bullets.push(bullet);
  state.sounds.push('shoot');
  return bullet;
}

function applyBulletEvent(state, bullet, event) {
  if (event.type === 'eagle') {
    state.eagleAlive = false;
    state.effects.push({ kind: 'bigboom', x: bullet.rect.x - 8, y: bullet.rect.y - 8, msLeft: 400 });
    state.sounds.push('base-destroyed');
  } else if (event.type === 'brick' || event.type === 'steel' || event.type === 'bullet') {
    state.effects.push({ kind: 'boom', x: bullet.rect.x - 6, y: bullet.rect.y - 6, msLeft: 150 });
    if (event.type === 'brick') state.sounds.push('hit-brick');
    else if (event.type === 'steel') state.sounds.push('hit-steel');
  } else if (event.type === 'tank') {
    // Trafienie, które nie zabija (tarcza, migotanie po pojawieniu się, pancerz
    // z zapasem wytrzymałości), też musi dać znak — inaczej pocisk znikałby bez
    // śladu i bez dźwięku. Zniszczenie czołgu ma własny wybuch i dźwięk
    // w `destroyTank`, więc dokładamy sprzężenie tylko dla trafień nieśmiertelnych.
    if (!hitTank(state, event.tank)) {
      state.effects.push({ kind: 'boom', x: bullet.rect.x - 6, y: bullet.rect.y - 6, msLeft: 150 });
      state.sounds.push('hit-steel');
    }
  }
}

// Jedna reguła numeru planszy dla całej gry: liczony od 1 i zapętlony po
// STAGE_COUNT. Trzyma `createGameState`, `startStage` i `stageNumber` w zgodzie,
// żeby żadna z nich nie pokazała numeru 36.
function stageLabel(stageIndex) {
  return (stageIndex % STAGE_COUNT) + 1;
}

// Ustawia gracza na pozycji startowej i daje tarczę powitalną. Jedyne miejsce,
// w którym opisujemy „jak wygląda gracz na starcie planszy” — używają go zarówno
// start nowej gry i kolejnej planszy, jak i odrodzenie po stracie życia, żeby te
// ścieżki nie rozjechały się w czasie. Celowo NIE dotyka `tier`: stopień
// ulepszenia znika tylko przy stracie życia, o co dba `respawnPlayer`.
function placePlayerAtSpawn(player) {
  player.dead = false;
  player.armorHits = 1;
  player.rect.x = PLAYER_SPAWN.x;
  player.rect.y = PLAYER_SPAWN.y;
  player.dir = DIR.UP;
  player.moveDir = null;
  player.slide = null;
  // Zerujemy przed nadaniem, bo `giveShield` bierze maksimum — resztka hełmu
  // z poprzedniej planszy nie może przedłużać nietykalności startowej.
  player.shieldMs = 0;
  giveShield(player, SPAWN_SHIELD_MS);
}

export function createGameState({ stageIndex = 0, rng = Math.random } = {}) {
  const mapIndex = stageIndex % STAGE_MAPS.length;
  const player = createTank({
    side: 'player', kind: 'player',
    x: PLAYER_SPAWN.x, y: PLAYER_SPAWN.y, dir: DIR.UP,
  });
  // Pierwsze życie jest chronione tak samo jak każde kolejne.
  placePlayerAtSpawn(player);
  return {
    rng,
    stageIndex,
    level: parseLevel(STAGE_MAPS[mapIndex], stageLabel(stageIndex)),
    spawner: createSpawner(STAGE_ENEMY_MIX[mapIndex], stageLabel(stageIndex), rng),
    score: 0,
    lives: PLAYER_LIVES,
    player,
    tanks: [player],
    bullets: [],
    powerups: [],
    effects: [],
    // Nazwy dźwięków zgłoszone w tym kroku. Pętla główna opróżnia listę po
    // każdym `tick`, więc logika gry nie musi znać modułu audio.
    sounds: [],
    eagleAlive: true,
    freezeMs: 0,
    shovelMs: 0,
    shovelRestore: null,
    pendingPowerup: false,   // zestrzelono błyskającego wroga — bonus czeka na wystawienie
    elapsedMs: 0,
    kills: { basic: 0, fast: 0, power: 0, armor: 0 },
    phase: 'playing',
    phaseMs: 0,
    controls: { dir: null, shoot: false },
    respawnMs: 0,
  };
}

export function stageNumber(state) {
  return stageLabel(state.stageIndex);
}

export function isStageCleared(state) {
  return remainingEnemies(state.spawner, state.tanks) === 0;
}

export function isGameOver(state) {
  return !state.eagleAlive || (state.lives <= 0 && state.player.dead);
}

// Podsumowanie zestrzeleń na ekranie między planszami: ile czołgów każdego typu
// i za ile punktów. Liczone wyłącznie z `state.kills`.
export function stageTally(state) {
  return ['basic', 'fast', 'power', 'armor'].map((kind) => ({
    kind,
    count: state.kills[kind],
    points: state.kills[kind] * KILL_POINTS[kind],
  }));
}

// UWAGA: to NIE jest przyrost wyniku na planszy. Sumuje tylko punkty za
// zestrzelenia z `state.kills` i celowo pomija POWERUP_POINTS za podniesione
// bonusy, które `applyPowerup` dolicza wprost do `state.score`. Ekran
// podsumowania pokazuje właśnie tę sumę — tak jak w oryginale. Kto potrzebuje
// faktycznej różnicy wyniku, musi zapamiętać `state.score` przy `startStage`.
export function totalPoints(state) {
  return stageTally(state).reduce((sum, row) => sum + row.points, 0);
}

// Zwraca true, jeśli czołg zginął od tego trafienia.
export function hitTank(state, tank) {
  if (tank.dead || tank.spawnBlinkMs > 0) return false;
  if (isShielded(tank)) return false;

  tank.armorHits -= 1;
  if (tank.armorHits > 0) return false;

  destroyTank(state, tank);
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

// Odrodzenie po stracie życia. Poza wspólnym ustawieniem na pozycji startowej
// kasuje stopień ulepszenia — to jedyna sytuacja, w której gracz traci gwiazdki.
export function respawnPlayer(state) {
  if (state.lives <= 0) return;
  const player = state.player;
  player.tier = 0;
  placePlayerAtSpawn(player);
  state.respawnMs = 0;
}

// Przygotowuje kolejną planszę, zachowując wynik, życia i stopień ulepszenia.
// Gwiazdki przenoszą się między planszami — traci się je wyłącznie razem
// z życiem, w `respawnPlayer`.
export function startStage(state, stageIndex) {
  const mapIndex = stageIndex % STAGE_MAPS.length;
  state.stageIndex = stageIndex;
  state.level = parseLevel(STAGE_MAPS[mapIndex], (stageIndex % STAGE_COUNT) + 1);
  state.spawner = createSpawner(STAGE_ENEMY_MIX[mapIndex], stageLabel(stageIndex), state.rng);
  state.bullets = [];
  state.powerups = [];
  state.effects = [];
  state.kills = { basic: 0, fast: 0, power: 0, armor: 0 };
  state.tanks = [state.player];
  state.eagleAlive = true;
  state.freezeMs = 0;
  state.shovelMs = 0;
  state.shovelRestore = null;
  state.pendingPowerup = false;
  state.respawnMs = 0;
  state.phase = 'playing';
  state.phaseMs = 0;
  // Mutujemy w miejscu, jak wszystkie pozostałe zapisy do `state.sounds` —
  // podmiana tablicy unieważniłaby referencję trzymaną gdzie indziej.
  state.sounds.length = 0;
  state.sounds.push('stage-start');
  placePlayerAtSpawn(state.player);
}

// Jeden krok logiki o stałej długości. Kolejne zadania dopisują tu aktualizacje
// czołgów, pocisków i bonusów.
export function tick(state, dtMs) {
  // Czyścimy przed sprawdzeniem fazy, żeby dźwięk zgłoszony w kroku kończącym
  // grę nie odtwarzał się w kółko w fazie `gameover`.
  state.sounds.length = 0;
  state.phaseMs += dtMs;
  if (state.phase !== 'playing') return;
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

  // `controls.shoot` to zdarzenie wciśnięcia, nie stan trzymania — zerujemy je
  // po odczycie, żeby jedno wciśnięcie dało dokładnie jeden strzał.
  if (state.controls.shoot && !state.player.dead) shoot(state, state.player);
  state.controls.shoot = false;

  for (const bullet of state.bullets) {
    const events = updateBullet(bullet, state.level, state.tanks, state.bullets, dtMs);
    for (const event of events) applyBulletEvent(state, bullet, event);
  }
  state.bullets = state.bullets.filter((b) => !b.dead);

  // Zgłoszenie gaśnie dopiero po udanym wystawieniu bonusu. Gdy na planszy nie
  // ma akurat wolnego miejsca, próbujemy dalej w kolejnych krokach.
  if (state.pendingPowerup && dropPowerup(state, state.rng)) {
    state.pendingPowerup = false;
    state.sounds.push('powerup-appear');
  }

  if (state.freezeMs > 0) state.freezeMs = Math.max(0, state.freezeMs - dtMs);
  updateShovel(state, dtMs);

  for (const powerup of state.powerups) {
    if (powerup.taken || state.player.dead) continue;
    if (rectsOverlap(powerup.rect, state.player.rect)) {
      powerup.taken = true;
      applyPowerup(state, powerup.kind, powerup.rect.x, powerup.rect.y);
    }
  }
  state.powerups = state.powerups.filter((p) => !p.taken);

  for (const effect of state.effects) effect.msLeft -= dtMs;
  state.effects = state.effects.filter((e) => e.msLeft > 0);

  // Gracz zostaje na liście nawet martwy — czeka na respawn.
  state.tanks = state.tanks.filter((t) => t.side === 'player' || !t.dead);

  // Kolejność ma znaczenie: przegrana ma pierwszeństwo nad zaliczeniem planszy,
  // żeby jednoczesne zniszczenie bazy i ostatniego wroga kończyło grę.
  if (isGameOver(state)) {
    state.phase = 'gameover';
    state.phaseMs = 0;
    state.sounds.push('game-over');
  } else if (isStageCleared(state)) {
    state.phase = 'cleared';
    state.phaseMs = 0;
  }
}
