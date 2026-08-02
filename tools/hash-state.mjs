const PHASE = { playing: 0, cleared: 1, gameover: 2 };
const SIDE = { player: 0, enemy: 1 };
const TANK_KIND = { player: 0, basic: 1, fast: 2, power: 3, armor: 4 };
const POWERUP_KIND = { star: 0, grenade: 1, helmet: 2, clock: 3, shovel: 4, tank: 5 };
const EFFECT_KIND = { boom: 0, bigboom: 1, score: 2 };

const scratch = new ArrayBuffer(8);
const scratchView = new DataView(scratch);
const scratchBytes = new Uint8Array(scratch);
const encoder = new TextEncoder();

function pushU8(bytes, value) {
  bytes.push(value & 0xff);
}

function pushU32(bytes, value) {
  scratchView.setUint32(0, value, true);
  bytes.push(...scratchBytes.subarray(0, 4));
}

function pushI32(bytes, value) {
  scratchView.setInt32(0, value, true);
  bytes.push(...scratchBytes.subarray(0, 4));
}

function pushF64(bytes, value) {
  if (value === 0) {
    bytes.push(0, 0, 0, 0, 0, 0, 0, 0);
    return;
  }
  scratchView.setFloat64(0, value, true);
  bytes.push(...scratchBytes);
}

function pushString(bytes, value) {
  const encoded = encoder.encode(value);
  if (encoded.length > 0xff) throw new RangeError('canonical strings are limited to 255 bytes');
  pushU8(bytes, encoded.length);
  bytes.push(...encoded);
}

function enumValue(table, value, label) {
  const encoded = table[value];
  if (encoded === undefined) throw new TypeError(`unknown ${label}: ${value}`);
  return encoded;
}

export function stateHash(state) {
  const bytes = [];

  pushU32(bytes, state.score);
  pushI32(bytes, state.lives);
  pushU8(bytes, state.eagleAlive ? 1 : 0);
  pushU8(bytes, enumValue(PHASE, state.phase, 'phase'));
  pushF64(bytes, state.elapsedMs);
  pushF64(bytes, state.phaseMs);
  pushF64(bytes, state.freezeMs);
  pushF64(bytes, state.shovelMs);
  pushU8(bytes, state.pendingPowerup ? 1 : 0);
  pushF64(bytes, state.respawnMs);

  bytes.push(...state.level.cells);

  pushU32(bytes, state.kills.basic);
  pushU32(bytes, state.kills.fast);
  pushU32(bytes, state.kills.power);
  pushU32(bytes, state.kills.armor);

  pushU32(bytes, state.tanks.length);
  for (const tank of state.tanks) {
    pushU8(bytes, enumValue(SIDE, tank.side, 'tank side'));
    pushU8(bytes, enumValue(TANK_KIND, tank.kind, 'tank kind'));
    pushF64(bytes, tank.rect.x);
    pushF64(bytes, tank.rect.y);
    pushU8(bytes, tank.dir);
    pushU8(bytes, tank.moveDir ?? 0xff);
    pushU8(bytes, tank.moving ? 1 : 0);
    pushU8(bytes, tank.treadPhase);
    pushF64(bytes, tank.treadMs);
    pushU8(bytes, tank.slide ? 1 : 0);
    if (tank.slide) {
      pushU8(bytes, tank.slide.dir);
      pushF64(bytes, tank.slide.msLeft);
    }
    pushU8(bytes, tank.dead ? 1 : 0);
    pushU8(bytes, tank.tier);
    pushF64(bytes, tank.shieldMs);
    pushF64(bytes, tank.frozenMs);
    pushI32(bytes, tank.armorHits);
    pushU8(bytes, tank.flashing ? 1 : 0);
    pushF64(bytes, tank.spawnBlinkMs);
    pushF64(bytes, tank.aiTurnMs ?? 0);
  }

  pushU32(bytes, state.bullets.length);
  for (const bullet of state.bullets) {
    pushF64(bytes, bullet.rect.x);
    pushF64(bytes, bullet.rect.y);
    pushU8(bytes, bullet.dir);
    pushU8(bytes, bullet.power);
    pushU8(bytes, enumValue(SIDE, bullet.side, 'bullet side'));
  }

  pushU32(bytes, state.powerups.length);
  for (const powerup of state.powerups) {
    pushU8(bytes, enumValue(POWERUP_KIND, powerup.kind, 'powerup kind'));
    pushF64(bytes, powerup.rect.x);
    pushF64(bytes, powerup.rect.y);
  }

  pushU32(bytes, state.effects.length);
  for (const effect of state.effects) {
    pushU8(bytes, enumValue(EFFECT_KIND, effect.kind, 'effect kind'));
    pushU32(bytes, effect.value ?? 0);
    pushF64(bytes, effect.x);
    pushF64(bytes, effect.y);
    pushF64(bytes, effect.msLeft);
  }

  pushU32(bytes, state.sounds.length);
  for (const sound of state.sounds) pushString(bytes, sound);

  pushU32(bytes, state.spawner.spawnedCount);
  pushF64(bytes, state.spawner.cooldownMs);
  const queue = state.spawner.queue.slice(state.spawner.spawnedCount);
  pushU32(bytes, queue.length);
  for (const kind of queue) pushU8(bytes, enumValue(TANK_KIND, kind, 'spawner kind'));

  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `0x${hash.toString(16)}`;
}
