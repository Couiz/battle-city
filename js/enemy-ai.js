import {
  DIR, DIR_VEC, TANK_PX, CELL, ENEMIES_PER_STAGE, MAX_ENEMIES_ON_FIELD,
  ENEMY_SPAWNS, FLASHING_INDEXES, SPAWN_BLINK_MS, spawnIntervalMs,
  AI_TURN_MIN_MS, AI_TURN_MAX_MS, AI_SHOOT_CHANCE, AI_TARGET_BIAS,
} from './constants.js';
import { createTank } from './entities/tank.js';
import { tankBlocked, firstTankOverlap } from './collision.js';

// Kolejka typów wrogów. Rozkładamy typy równomiernie, ale kolejność mieszamy,
// żeby plansza nie zaczynała się zawsze tym samym czołgiem.
export function buildQueue(mix, rng = Math.random) {
  const queue = [];
  for (const [kind, count] of Object.entries(mix)) {
    for (let i = 0; i < count; i += 1) queue.push(kind);
  }
  // Błąd w danych planszy musi się ujawnić tutaj. Ciche przycięcie kolejki
  // dałoby planszę z inną liczbą wrogów niż zakładają zasady gry.
  if (queue.length !== ENEMIES_PER_STAGE) {
    throw new Error(
      `mieszanka wrogów sumuje się do ${queue.length}, oczekiwano ${ENEMIES_PER_STAGE}`,
    );
  }
  for (let i = queue.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }
  return queue;
}

export function createSpawner(mix, stageNumber, rng = Math.random) {
  // Tempo wjazdu kolejnych wrogów zależy od etapu, jak w oryginale.
  const intervalMs = spawnIntervalMs(stageNumber);
  // Wywołanie starą, dwuargumentową sygnaturą (mix, rng) podstawia funkcję pod
  // numer etapu i daje NaN. `cooldownMs = NaN` nie przechodzi żadnego progu,
  // więc spawner sypałby wrogami co tick, a rng cicho spadałby do Math.random.
  if (!Number.isFinite(intervalMs)) {
    throw new TypeError(`createSpawner: numer etapu musi być liczbą, dostał ${typeof stageNumber}`);
  }
  return {
    rng,
    queue: buildQueue(mix, rng),
    spawnedCount: 0,
    cooldownMs: 0,
    intervalMs,
    // Cykl punktów spawnu jak w oryginale ($E37C): inkrement przed użyciem,
    // start od 0 — pierwszy wróg wyjeżdża więc ze środka planszy.
    spawnPointIndex: 0,
  };
}

export function remainingEnemies(spawner, tanks) {
  const pending = spawner.queue.length - spawner.spawnedCount;
  const alive = tanks.filter((t) => t.side === 'enemy' && !t.dead).length;
  return pending + alive;
}

export function trySpawn(spawner, level, tanks, dtMs) {
  spawner.cooldownMs -= dtMs;
  if (spawner.spawnedCount >= spawner.queue.length) return null;
  if (spawner.cooldownMs > 0) return null;
  const alive = tanks.filter((t) => t.side === 'enemy' && !t.dead).length;
  if (alive >= MAX_ENEMIES_ON_FIELD) return null;

  const nextIndex = (spawner.spawnPointIndex + 1) % ENEMY_SPAWNS.length;
  const point = ENEMY_SPAWNS[nextIndex];
  const rect = { x: point.x, y: point.y, w: TANK_PX, h: TANK_PX };
  // Zajęty punkt startowy — próbujemy ponownie w następnym kroku,
  // nie przesuwając cyklu (oryginał przesuwa indeks dopiero przy udanym spawnie).
  if (tankBlocked(rect, level) || firstTankOverlap(rect, tanks, null)) return null;
  spawner.spawnPointIndex = nextIndex;

  const kind = spawner.queue[spawner.spawnedCount];
  spawner.spawnedCount += 1;
  spawner.cooldownMs = spawner.intervalMs;

  const tank = createTank({ side: 'enemy', kind, x: point.x, y: point.y, dir: DIR.DOWN });
  tank.spawnBlinkMs = SPAWN_BLINK_MS;
  tank.flashing = FLASHING_INDEXES.includes(spawner.spawnedCount);
  tank.aiTurnMs = 0;
  return tank;
}

function canGo(tank, level, tanks, dir) {
  const vec = DIR_VEC[dir];
  const probe = {
    x: tank.rect.x + vec.x * CELL / 2,
    y: tank.rect.y + vec.y * CELL / 2,
    w: TANK_PX,
    h: TANK_PX,
  };
  return !tankBlocked(probe, level) && !firstTankOverlap(probe, tanks, tank);
}

// Preferuje kierunek zbliżający do aktualnego celu — do gracza, dopóki żyje,
// a do bazy dopiero po jego śmierci (`targetRect` wybiera `tick` w game.js) —
// ale z domieszką losowości, tak jak w oryginale wrogowie „ciążą” ku celowi.
export function chooseDirection(tank, level, tanks, targetRect, rng = Math.random) {
  const towards = [];
  if (targetRect.y > tank.rect.y) towards.push(DIR.DOWN);
  if (targetRect.y < tank.rect.y) towards.push(DIR.UP);
  if (targetRect.x > tank.rect.x) towards.push(DIR.RIGHT);
  if (targetRect.x < tank.rect.x) towards.push(DIR.LEFT);

  const all = [DIR.UP, DIR.RIGHT, DIR.DOWN, DIR.LEFT];
  const preferred = towards.filter((dir) => canGo(tank, level, tanks, dir));
  const available = all.filter((dir) => canGo(tank, level, tanks, dir));

  if (preferred.length && rng() < AI_TARGET_BIAS) {
    return preferred[Math.floor(rng() * preferred.length) % preferred.length];
  }
  if (available.length) {
    return available[Math.floor(rng() * available.length) % available.length];
  }
  return tank.dir;
}

export function updateEnemyAI(tank, level, targetRect, rng = Math.random, dtMs = 0) {
  if (tank.dead || tank.frozenMs > 0 || tank.spawnBlinkMs > 0) {
    tank.moveDir = null;
    return { shoot: false };
  }

  tank.aiTurnMs = (tank.aiTurnMs ?? 0) - dtMs;
  const stuck = tank.moveDir !== null && tank.moveDir !== undefined && !tank.moving;
  if (stuck || tank.aiTurnMs <= 0 || tank.moveDir === null || tank.moveDir === undefined) {
    tank.moveDir = chooseDirection(tank, level, [tank], targetRect, rng);
    tank.aiTurnMs = AI_TURN_MIN_MS + rng() * (AI_TURN_MAX_MS - AI_TURN_MIN_MS);
  }

  // Jak w oryginale ($E174): jedno losowanie na klatkę, `random & $1F == 0`,
  // czyli 1/32. Linia ognia nie daje żadnej premii — bez tego wróg przyparty do
  // ściany strzelałby w każdym ticku, bo pocisk ginący od razu zwalnia jedyną
  // bramkę, czyli limit pocisków w locie.
  return { shoot: rng() < AI_SHOOT_CHANCE };
}
