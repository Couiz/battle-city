import {
  CELL, TANK_PX, DIR, DIR_VEC, TILE, SPEED, ICE_SLIDE_MS, SNAP_STEP, TREAD_MS,
} from '../constants.js';
import { tankBlocked, firstTankOverlap } from '../collision.js';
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
  };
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

// Próbuje przesunąć czołg o `distance` px w kierunku `dir`. Zwraca true,
// jeśli udało się przesunąć choć o piksel. Ruch dzielony jest na kroki
// jednopikselowe, żeby czołg zatrzymywał się dokładnie przy przeszkodzie.
function advance(tank, level, tanks, dir, distance) {
  const vec = DIR_VEC[dir];
  const horizontal = vec.x !== 0;
  // Oś prostopadła do ruchu jest dociągana do siatki — jak w oryginale.
  const snapped = { ...tank.rect };
  if (horizontal) snapped.y = snapAxis(tank.rect.y);
  else snapped.x = snapAxis(tank.rect.x);
  if (!tankBlocked(snapped, level) && !firstTankOverlap(snapped, tanks, tank)) {
    tank.rect.x = snapped.x;
    tank.rect.y = snapped.y;
  }

  let moved = 0;
  let remaining = distance;
  while (remaining > 0) {
    const step = Math.min(1, remaining);
    const next = { ...tank.rect, x: tank.rect.x + vec.x * step, y: tank.rect.y + vec.y * step };
    if (tankBlocked(next, level) || firstTankOverlap(next, tanks, tank)) break;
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
