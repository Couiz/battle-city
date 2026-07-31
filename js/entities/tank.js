import {
  CELL, TANK_PX, DIR, DIR_VEC, TILE, SPEED, ICE_SLIDE_MS, SNAP_STEP, TREAD_MS,
  MAX_TIER, ARMOR_HITS,
} from '../constants.js';
import { tankBlocked, firstTankOverlap, rectsOverlap } from '../collision.js';
import { tileAt } from '../level.js';

export function createTank({ side, kind, x, y, dir = DIR.UP }) {
  return {
    side,
    kind,
    rect: { x, y, w: TANK_PX, h: TANK_PX },
    dir,
    moveDir: null,
    moving: false,
    treadPhase: 0,
    treadMs: 0,
    slide: null,
    dead: false,
    tier: 0,
    shieldMs: 0,
    frozenMs: 0,
    armorHits: kind === 'armor' ? ARMOR_HITS : 1,
    flashing: false,     // wróg upuszczający bonus
    spawnBlinkMs: 0,     // migotanie przy pojawieniu się
    shootCooldownMs: 0,  // przerwa do następnego strzału
  };
}

export function upgradeTank(tank) {
  tank.tier = Math.min(MAX_TIER, tank.tier + 1);
}

export function giveShield(tank, ms) {
  tank.shieldMs = Math.max(tank.shieldMs, ms);
}

export function isShielded(tank) {
  return tank.shieldMs > 0;
}

export function updateTimers(tank, dtMs) {
  if (tank.shieldMs > 0) tank.shieldMs = Math.max(0, tank.shieldMs - dtMs);
  if (tank.frozenMs > 0) tank.frozenMs = Math.max(0, tank.frozenMs - dtMs);
  if (tank.spawnBlinkMs > 0) tank.spawnBlinkMs = Math.max(0, tank.spawnBlinkMs - dtMs);
  if (tank.shootCooldownMs > 0) tank.shootCooldownMs = Math.max(0, tank.shootCooldownMs - dtMs);
}

export function tankSpeed(tank) {
  return SPEED[tank.kind] ?? SPEED.basic;
}

export function snapAxis(value) {
  return Math.round(value / SNAP_STEP) * SNAP_STEP;
}

export function standingOnIce(tank, level) {
  const cx = Math.floor((tank.rect.x + TANK_PX / 2) / CELL);
  const cy = Math.floor((tank.rect.y + TANK_PX / 2) / CELL);
  return tileAt(level, cx, cy) === TILE.ICE;
}

// Pozycja kontaktu ze ścianą siatki. Ponieważ TANK_PX jest wielokrotnością
// CELL, krawędź kontaktu zawsze wypada dokładnie na granicy komórek — liczymy
// ją z pozycji `nextPos` (ułamkowej sondy, która wywołała blokadę), a nie
// z ostatniej bezpiecznej pozycji, bo dopiero `nextPos` mówi, do której
// komórki czołg właśnie wjechał.
function wallContact(nextPos, size, forward) {
  // `+ 0` normalizuje ewentualne „-0” z Math.ceil dla wartości bliskich
  // zeru od dołu (np. Math.ceil(-0.1) === -0) na zwykłe 0.
  return forward
    ? Math.floor((nextPos + size) / CELL) * CELL - size + 0
    : Math.ceil(nextPos / CELL) * CELL + 0;
}

// Pozycja kontaktu z innym czołgiem — styk dokładnie przy jego krawędzi.
function tankContact(other, size, axisKey, forward) {
  if (forward) return other.rect[axisKey] - size;
  return axisKey === 'x' ? other.rect.x + other.rect.w : other.rect.y + other.rect.h;
}

// Próbuje przesunąć czołg o `distance` px w kierunku `dir`. Zwraca true,
// jeśli udało się przesunąć choć o piksel. Ruch dzielony jest na kroki
// jednopikselowe, żeby czołg zatrzymywał się dokładnie przy przeszkodzie.
function advance(tank, level, tanks, dir, distance) {
  const vec = DIR_VEC[dir];
  const horizontal = vec.x !== 0;
  const axisKey = horizontal ? 'x' : 'y';
  const size = horizontal ? tank.rect.w : tank.rect.h;
  const forward = horizontal ? vec.x > 0 : vec.y > 0;

  // Czołgi, z którymi nakładamy się już na starcie tego ruchu (np. gracz
  // odrodzony na punkcie startowym zajętym przez wroga), nie mogą blokować —
  // inaczej domknięcie kontaktu zawsze cofałoby pozycję sprzed ruchu i oba
  // czołgi zamarzałyby na stałe w nałożeniu. Blokada z contact-clampem działa
  // dalej normalnie wobec czołgów, w które dopiero wjeżdżamy (nienachodzących
  // na starcie) — testy zderzenia na styk (Task 7) mają zostać nienaruszone.
  const blockers = tanks.filter((t) => t === tank || t.dead || !rectsOverlap(tank.rect, t.rect));

  // Oś prostopadła do ruchu jest dociągana do siatki — jak w oryginale.
  const snapped = { ...tank.rect };
  if (horizontal) snapped.y = snapAxis(tank.rect.y);
  else snapped.x = snapAxis(tank.rect.x);
  if (!tankBlocked(snapped, level) && !firstTankOverlap(snapped, blockers, tank)) {
    tank.rect.x = snapped.x;
    tank.rect.y = snapped.y;
  }

  let moved = 0;
  let remaining = distance;
  while (remaining > 0) {
    const step = Math.min(1, remaining);
    const next = { ...tank.rect, x: tank.rect.x + vec.x * step, y: tank.rect.y + vec.y * step };
    const blockedByWall = tankBlocked(next, level);
    const blockingTank = firstTankOverlap(next, blockers, tank);
    if (blockedByWall || blockingTank) {
      // Ostatni pod-krok zwykle nie trafia dokładnie w krawędź przeszkody —
      // zamiast zostawiać czołg z luką rzędu ułamka piksela (co psułoby
      // wjazd w jednokomorowe przejścia i wygląd stania „przy ścianie”),
      // dociągamy go dokładnie do miejsca styku.
      const candidates = [];
      if (blockedByWall) candidates.push(wallContact(next[axisKey], size, forward));
      if (blockingTank) candidates.push(tankContact(blockingTank, size, axisKey, forward));
      const contact = forward ? Math.min(...candidates) : Math.max(...candidates);
      const before = tank.rect[axisKey];
      // Kontakt nigdy nie cofa czołgu za jego ostatnią bezpieczną pozycję.
      const clamped = forward ? Math.max(before, contact) : Math.min(before, contact);
      tank.rect[axisKey] = clamped;
      moved += Math.abs(clamped - before);
      break;
    }
    tank.rect.x = next.x;
    tank.rect.y = next.y;
    moved += step;
    remaining -= step;
  }
  return moved > 0;
}

export function moveTank(tank, level, tanks, dtMs) {
  tank.moving = false;
  if (tank.dead) return;
  if (tank.frozenMs > 0 || tank.spawnBlinkMs > 0) return;

  const speed = tankSpeed(tank);
  const onIce = standingOnIce(tank, level);

  if (tank.moveDir !== null && tank.moveDir !== undefined) {
    tank.dir = tank.moveDir;
    tank.moving = advance(tank, level, tanks, tank.moveDir, speed * dtMs);
    tank.slide = onIce ? { dir: tank.moveDir, msLeft: ICE_SLIDE_MS } : null;
  } else if (tank.slide) {
    const used = Math.min(dtMs, tank.slide.msLeft);
    tank.moving = advance(tank, level, tanks, tank.slide.dir, speed * used);
    tank.slide.msLeft -= dtMs;
    if (tank.slide.msLeft <= 0 || !tank.moving) tank.slide = null;
  }

  if (tank.moving) {
    tank.treadMs += dtMs;
    while (tank.treadMs >= TREAD_MS) {
      tank.treadMs -= TREAD_MS;
      tank.treadPhase = tank.treadPhase === 0 ? 1 : 0;
    }
  }
}
