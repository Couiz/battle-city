import {
  BULLET_PX, TANK_PX, DIR_VEC, TILE, BULLET_SPEED, BULLET_SPEED_FAST,
} from '../constants.js';
import { blocksBullet, destroyCell, tileAt } from '../level.js';
import { gridHits, insideField, rectsOverlap } from '../collision.js';

export function createBullet({ owner, dir, x, y, power = 0, side }) {
  return {
    owner,
    side: side ?? owner?.side ?? 'enemy',
    rect: { x, y, w: BULLET_PX, h: BULLET_PX },
    dir,
    power,
    speed: power >= 1 ? BULLET_SPEED_FAST : BULLET_SPEED,
    dead: false,
  };
}

// Pocisk wylatuje z czoła czołgu, wyśrodkowany na jego osi.
export function spawnBulletFor(tank) {
  const vec = DIR_VEC[tank.dir];
  const centerX = tank.rect.x + TANK_PX / 2 - BULLET_PX / 2;
  const centerY = tank.rect.y + TANK_PX / 2 - BULLET_PX / 2;
  const power = tank.side === 'player' ? (tank.tier ?? 0) : (tank.kind === 'power' ? 1 : 0);
  return createBullet({
    owner: tank,
    dir: tank.dir,
    x: vec.x === 0 ? centerX : (vec.x > 0 ? tank.rect.x + TANK_PX : tank.rect.x - BULLET_PX),
    y: vec.y === 0 ? centerY : (vec.y > 0 ? tank.rect.y + TANK_PX : tank.rect.y - BULLET_PX),
    power,
  });
}

export function updateBullet(bullet, level, tanks, bullets, dtMs) {
  if (bullet.dead) return [];
  const vec = DIR_VEC[bullet.dir];
  let remaining = bullet.speed * dtMs;
  const events = [];

  // Ruch krokami jednopikselowymi — pocisk nie przeskoczy cienkiej ściany.
  while (remaining > 0 && !bullet.dead) {
    const step = Math.min(1, remaining);
    remaining -= step;
    bullet.rect.x += vec.x * step;
    bullet.rect.y += vec.y * step;

    if (!insideField(bullet.rect)) {
      bullet.dead = true;
      events.push({ type: 'bounds' });
      break;
    }

    const other = bullets.find((b) => b !== bullet && !b.dead && rectsOverlap(bullet.rect, b.rect));
    if (other) {
      bullet.dead = true;
      other.dead = true;
      events.push({ type: 'bullet', other });
      break;
    }

    const target = tanks.find((t) => !t.dead && t !== bullet.owner
      && t.side !== bullet.side && rectsOverlap(bullet.rect, t.rect));
    if (target) {
      bullet.dead = true;
      events.push({ type: 'tank', tank: target });
      break;
    }

    const hits = gridHits(bullet.rect, level, blocksBullet);
    if (!hits.length) continue;

    if (hits.some((h) => h.tile === TILE.EAGLE)) {
      bullet.dead = true;
      events.push({ type: 'eagle' });
      break;
    }

    const canBreakSteel = bullet.power >= 3;
    const bricks = hits.filter((h) => h.tile === TILE.BRICK);
    const steels = hits.filter((h) => h.tile === TILE.STEEL);
    if (steels.length) {
      for (const hit of steels) destroyCell(level, hit.cx, hit.cy, canBreakSteel);
      // Trafienie może straddle'ować cegłę i stal jednocześnie (pocisk 4 px na
      // granicy komórek) — zniszczenie cegły musi zostać zgłoszone własnym
      // zdarzeniem 'brick', inaczej efekty/dźwięki nigdy się o nim nie dowiedzą.
      const destroyedBricks = bricks.filter((hit) => destroyCell(level, hit.cx, hit.cy, canBreakSteel));
      bullet.dead = true;
      if (destroyedBricks.length) {
        events.push({ type: 'brick', cells: destroyedBricks.map(({ cx, cy }) => ({ cx, cy })) });
      }
      events.push({ type: 'steel' });
      break;
    }
    const destroyed = bricks.filter((hit) => destroyCell(level, hit.cx, hit.cy, canBreakSteel));
    bullet.dead = true;
    events.push({ type: 'brick', cells: destroyed.map(({ cx, cy }) => ({ cx, cy })) });
    break;
  }

  return events;
}
