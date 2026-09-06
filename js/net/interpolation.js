// Jedna migawka 30Hz wystarcza do interpolacji stabilnego połączenia.
// Stałe 100ms dodawało trzy migawki opóźnienia także na localhost.
export const INTERPOLATION_MS = 1000 / 30;
const newer = (a, b) => ((a - b) | 0) > 0;
const blend = (a, b, alpha) => ({ ...a,
  x: a.x + (b.x - a.x) * alpha, y: a.y + (b.y - a.y) * alpha });

function blendTanks(left, right, alpha) {
  const byId = new Map(right.map(tank => [tank.id, tank]));
  return left.map(tank => byId.has(tank.id) ? blend(tank, byId.get(tank.id), alpha) : { ...tank });
}

// Protokół nie niesie ID pocisku; dopasowanie nie przekracza właściciela ani kierunku.
function blendBullets(left, right, alpha) {
  const unused = new Set(right);
  return left.map(a => {
    let best = null;
    let bestDistance = Infinity;
    for (const b of unused) {
      if (a.ownerId !== b.ownerId || a.dir !== b.dir || a.enemy !== b.enemy || a.power !== b.power) continue;
      const distance = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      if (distance < bestDistance) { best = b; bestDistance = distance; }
    }
    if (!best) return { ...a };
    unused.delete(best);
    return blend(a, best, alpha);
  });
}

/** Oś odbioru jest monotoniczna, ticki są uporządkowane modularnie. Brak ekstrapolacji. */
export function createSnapshotBuffer({ delayMs = INTERPOLATION_MS, maxSnapshots = 8 } = {}) {
  if (!Number.isFinite(delayMs) || delayMs < 0
      || !Number.isInteger(maxSnapshots) || maxSnapshots < 1) {
    throw new RangeError('invalid interpolation limits');
  }
  const items = [];
  return {
    push(snapshot, receivedAtMs) {
      const previous = items.at(-1);
      if (previous && !newer(snapshot.tick, previous.snapshot.tick)) return false;
      items.push({ snapshot: structuredClone(snapshot),
        receivedAtMs: Math.max(receivedAtMs, previous?.receivedAtMs ?? receivedAtMs) });
      if (items.length > maxSnapshots) items.shift();
      return true;
    },
    sample(nowMs) {
      if (!items.length) return null;
      const target = nowMs - delayMs;
      let left = items[0];
      let right = left;
      for (const item of items) {
        if (item.receivedAtMs <= target) left = right = item;
        else { right = item; break; }
      }
      if (target < items[0].receivedAtMs) right = left;
      if (left === right) return { tick: left.snapshot.tick, ...structuredClone(left.snapshot.dynamic) };
      const alpha = (target - left.receivedAtMs) / (right.receivedAtMs - left.receivedAtMs);
      return {
        tick: left.snapshot.tick,
        tanks: blendTanks(left.snapshot.dynamic.tanks, right.snapshot.dynamic.tanks, alpha),
        bullets: blendBullets(left.snapshot.dynamic.bullets, right.snapshot.dynamic.bullets, alpha),
        powerups: structuredClone(left.snapshot.dynamic.powerups),
      };
    },
    clear() { items.length = 0; },
  };
}
